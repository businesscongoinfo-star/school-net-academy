import { staffByCardCode } from '../staffCards.js';
import { Router } from 'express';
import { z } from 'zod';
import { all, get, run, now, uid, db } from '../db.js';
import { parseBody, asyncHandler, forbidden, badRequest, notFound, conflict, schoolScope, schoolIdOf } from '../helpers.js';
import {
  findClientMutation, clientMutationId as normalizeClientMutationId,
  saveClientMutation, savedMutationResponse,
} from '../clientMutations.js';
import { deferNotification, notifyAttendance } from '../notify.js';
import { userHasStaffPermission } from '../roles.js';
import { recordAudit } from '../audit.js';
import {
  attendanceAutomationConfig, attendancePeriodForSession, schoolLocalDate, schoolLocalTime, attendanceTimeZoneOptions,
  isFullDayAttendanceSession, saveAttendanceAutomationConfig,
} from '../attendanceAutomation.js';

const router = Router();

function requireAttendanceManager(user) {
  if (user?.role !== 'teacher' && !userHasStaffPermission(user, 'attendance.manage')) {
    throw forbidden('Votre rôle ne permet pas de gérer les présences.');
  }
}

const STATUSES = ['present', 'absent', 'retard', 'excuse'];

const baseSelect = `SELECT a.id, a.student_id AS studentId, a.class_id AS classId, a.program_id AS programId,
       a.date, a.session, a.status, a.note, a.created_at AS createdAt,
       s.first_name AS firstName, s.last_name AS lastName, s.matricule,
       s.first_name || ' ' || s.last_name AS studentName,
       c.name AS className, p.name AS programName
  FROM attendance a
  JOIN students s ON s.id = a.student_id
  LEFT JOIN classes c ON c.id = a.class_id
  LEFT JOIN programs p ON p.id = a.program_id`;

function replayAttendanceMutation(record, operation, res) {
  if (record.operation !== operation) throw conflict('Cette clé de reprise a déjà servi à une autre opération.');
  const response = savedMutationResponse(record);
  if (!response) throw conflict('La reprise de ce pointage nécessite une vérification manuelle.');
  return res.status(200).json(response);
}

function normalizedMutationId(data) {
  const mutationId = normalizeClientMutationId(data.clientMutationId);
  if (data.clientMutationId && !mutationId) throw badRequest('Clé de reprise invalide.');
  return mutationId;
}

function dismissAutomaticMarker(marker, timestamp) {
  run(`UPDATE attendance_auto_markers SET status='dismissed', notified_at=COALESCE(notified_at,?),
      notification_claimed_at=NULL, notification_claimed_by=NULL, updated_at=?
    WHERE school_id=? AND student_id=? AND date=? AND session=? AND status='created'`,
  timestamp, timestamp, marker.schoolId, marker.studentId, marker.date, marker.session);
}

function dismissAutomaticDay(schoolId, studentId, date, timestamp) {
  const markers = all(`SELECT school_id AS schoolId,student_id AS studentId,date,session,
      attendance_id AS attendanceId,notified_at AS notifiedAt
    FROM attendance_auto_markers WHERE school_id=? AND student_id=? AND date=? AND status='created'`,
  schoolId, studentId, date);
  for (const marker of markers) {
    dismissAutomaticMarker(marker, timestamp);
    if (marker.attendanceId) run('DELETE FROM attendance WHERE id=? AND student_id=?', marker.attendanceId, studentId);
  }
  return { count: markers.length, alreadyNotified: markers.some((marker) => Boolean(marker.notifiedAt)) };
}

function automaticMarkerForSession(schoolId, studentId, date, session) {
  const period = attendancePeriodForSession(session);
  if (!period) return null;
  return get(`SELECT school_id AS schoolId,student_id AS studentId,date,session,
      attendance_id AS attendanceId,notified_at AS notifiedAt
    FROM attendance_auto_markers
    WHERE school_id=? AND student_id=? AND date=? AND session=? AND status='created'`,
  schoolId, studentId, date, period);
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TEAM_ACTIONS = ['arrivee', 'depart'];

function validDate(value) {
  if (!DATE_PATTERN.test(String(value ?? ''))) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function canManageTeamAttendance(user) {
  return user?.role === 'admin'
    || (user?.role === 'staff' && userHasStaffPermission(user, 'attendance.manage'));
}

function requireTeamAttendanceReader(user) {
  if (!['admin', 'teacher', 'staff'].includes(user?.role)) throw forbidden();
}

const TEAM_TEACHER_SELECT = `SELECT t.id, t.first_name AS firstName, t.last_name AS lastName,
    t.employee_number AS employeeNumber, t.card_code AS cardCode, t.photo_thumb AS photo,
    t.subject, t.status, t.school_id AS schoolId,
    (SELECT name FROM tenants school WHERE school.id = t.school_id) AS schoolName
  FROM teachers t`;

function teacherForUser(user) {
  if (!user?.id) return null;
  const school = schoolScope(user, 't');
  const teacher = get(`${TEAM_TEACHER_SELECT}
      WHERE (t.user_id = ? OR lower(trim(t.email)) = lower(trim(?))) AND ${school.sql}
      ORDER BY CASE WHEN t.user_id = ? THEN 0 ELSE 1 END LIMIT 1`,
  user.id, user.email ?? '', ...school.params, user.id);
  if (!teacher) return null;
  const schoolId = schoolIdOf(user);
  const date = schoolLocalDate(schoolId);
  const approvedLeave = get(`SELECT 1 AS found FROM personnel_leave_requests
    WHERE school_id=? AND teacher_id=? AND status='approuve' AND start_date<=? AND end_date>=? LIMIT 1`,
  schoolId, teacher.id, date, date);
  return approvedLeave ? { ...teacher, status: 'conge' } : teacher;
}

function calendarClosure(schoolId, date) {
  if (!schoolId) return null;
  return get(`SELECT id,kind,title,start_date AS startDate,end_date AS endDate
    FROM school_calendar_events WHERE school_id=? AND start_date<=? AND end_date>=?
    ORDER BY start_date LIMIT 1`, schoolId, date, date);
}

function teacherAttendanceRow(id, schoolId) {
  return get(`SELECT a.id,a.teacher_id AS teacherId,a.date,a.action,a.source,
      a.actor_id AS actorId,a.created_at AS createdAt,
      t.first_name AS firstName,t.last_name AS lastName,t.employee_number AS employeeNumber
    FROM teacher_attendance a JOIN teachers t ON t.id=a.teacher_id
    WHERE a.id=? AND a.school_id=?`, id, schoolId);
}

function signTeacherAttendance({ req, teacher, action, source }) {
  const schoolId = schoolIdOf(req.user);
  const date = schoolLocalDate(schoolId);
  const approvedLeave = get(`SELECT kind FROM personnel_leave_requests
    WHERE school_id=? AND teacher_id=? AND status='approuve' AND start_date<=? AND end_date>=? LIMIT 1`,
  schoolId, teacher.id, date, date);
  if (approvedLeave) {
    throw conflict(approvedLeave.kind === 'conge'
      ? 'Votre congé est approuvé pour cette date ; le pointage est désactivé.'
      : 'Votre absence est approuvée pour cette date ; le pointage est désactivé.');
  }
  const existing = get(`SELECT id FROM teacher_attendance
    WHERE school_id=? AND teacher_id=? AND date=? AND action=?`, schoolId, teacher.id, date, action);
  if (existing) {
    return { record: teacherAttendanceRow(existing.id, schoolId), alreadyMarked: true };
  }
  if (action === 'depart' && !get(`SELECT id FROM teacher_attendance
      WHERE school_id=? AND teacher_id=? AND date=? AND action='arrivee'`, schoolId, teacher.id, date)) {
    throw badRequest("Enregistrez d'abord l'arrivée avant le départ.");
  }

  const timestamp = now();
  const id = uid('tatt');
  db.exec('BEGIN IMMEDIATE');
  try {
    const raced = get(`SELECT id FROM teacher_attendance
      WHERE school_id=? AND teacher_id=? AND date=? AND action=?`, schoolId, teacher.id, date, action);
    if (raced) {
      db.exec('COMMIT');
      return { record: teacherAttendanceRow(raced.id, schoolId), alreadyMarked: true };
    }
    if (action === 'depart' && !get(`SELECT id FROM teacher_attendance
        WHERE school_id=? AND teacher_id=? AND date=? AND action='arrivee'`, schoolId, teacher.id, date)) {
      throw badRequest("Enregistrez d'abord l'arrivée avant le départ.");
    }
    run(`INSERT INTO teacher_attendance
        (id,school_id,teacher_id,date,action,source,actor_id,created_at)
      VALUES (?,?,?,?,?,?,?,?)`,
    id, schoolId, teacher.id, date, action, source, req.user.id, timestamp);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction déjà annulée */ }
    throw error;
  }
  recordAudit({
    req, action: `enseignant.presence.${action}`, entity: 'teacher_attendance', entityId: id,
    after: { teacherId: teacher.id, date, action, source },
  });
  return { record: teacherAttendanceRow(id, schoolId), alreadyMarked: false };
}

function staffAttendanceRow(id, schoolId) {
  const row = get(`SELECT a.id, a.user_id AS userId, a.date, a.action, a.source,
      a.actor_id AS actorId, a.created_at AS createdAt, u.name AS fullName
    FROM staff_attendance a JOIN users u ON u.id=a.user_id
    WHERE a.id=? AND a.school_id=?`, id, schoolId);
  if (!row) return null;
  const parts = String(row.fullName ?? '').trim().split(/\s+/);
  return { ...row, teacherId: null, firstName: parts[0] ?? '', lastName: parts.slice(1).join(' '), employeeNumber: null };
}

function signStaffAttendance({ req, staff, action, source }) {
  const schoolId = schoolIdOf(req.user);
  const date = schoolLocalDate(schoolId);
  const approvedLeave = get(`SELECT kind FROM personnel_leave_requests
    WHERE school_id=? AND user_id=? AND status='approuve' AND start_date<=? AND end_date>=? LIMIT 1`,
  schoolId, staff.id, date, date);
  if (approvedLeave) {
    throw conflict(approvedLeave.kind === 'conge'
      ? 'Le congé est approuvé pour cette date ; le pointage est désactivé.'
      : 'L’absence est approuvée pour cette date ; le pointage est désactivé.');
  }
  const existing = get(`SELECT id FROM staff_attendance WHERE school_id=? AND user_id=? AND date=? AND action=?`,
    schoolId, staff.id, date, action);
  if (existing) return { record: staffAttendanceRow(existing.id, schoolId), alreadyMarked: true };
  if (action === 'depart' && !get(`SELECT id FROM staff_attendance
      WHERE school_id=? AND user_id=? AND date=? AND action='arrivee'`, schoolId, staff.id, date)) {
    throw badRequest("Enregistrez d'abord l'arrivée avant le départ.");
  }
  const id = uid('satt');
  try {
    run(`INSERT INTO staff_attendance (id,school_id,user_id,date,action,source,actor_id,created_at)
      VALUES (?,?,?,?,?,?,?,?)`,
    id, schoolId, staff.id, date, action, source, req.user.id, now());
  } catch (error) {
    // Scan simultané : l'index unique garde un seul pointage par jour et par action.
    const raced = get(`SELECT id FROM staff_attendance WHERE school_id=? AND user_id=? AND date=? AND action=?`,
      schoolId, staff.id, date, action);
    if (raced) return { record: staffAttendanceRow(raced.id, schoolId), alreadyMarked: true };
    throw error;
  }
  recordAudit({
    req, action: `personnel.presence.${action}`, entity: 'staff_attendance', entityId: id,
    after: { userId: staff.id, date, action, source },
  });
  return { record: staffAttendanceRow(id, schoolId), alreadyMarked: false };
}

function withLocalTime(record, schoolId) {
  return record ? { ...record, localTime: schoolLocalTime(schoolId, record.createdAt) } : null;
}

function normalizeTeacherCode(raw) {
  const value = String(raw ?? '').trim();
  if (!/^https?:\/\//i.test(value)) return value;
  try {
    const url = new URL(value);
    return url.searchParams.get('personnel')
      ?? url.searchParams.get('badge')
      ?? url.searchParams.get('scan')
      ?? url.searchParams.get('teacher')
      ?? url.pathname.split('/').filter(Boolean).pop()
      ?? value;
  } catch { return value; }
}

router.get('/team', asyncHandler(async (req, res) => {
  requireTeamAttendanceReader(req.user);
  const schoolId = schoolIdOf(req.user);
  if (!schoolId && !req.user.platformRole) throw forbidden("Votre compte n'est rattaché à aucun établissement.");
  const date = String(req.query.date ?? '').trim() || schoolLocalDate(schoolId);
  if (!validDate(date)) throw badRequest('Date invalide.');
  const manager = canManageTeamAttendance(req.user);
  const self = req.user.role === 'teacher' ? teacherForUser(req.user) : null;
  const teacherRows = manager
    ? all(`${TEAM_TEACHER_SELECT} WHERE t.status <> 'parti' AND ${schoolScope(req.user, 't').sql}
        ORDER BY t.last_name COLLATE NOCASE,t.first_name COLLATE NOCASE`, ...schoolScope(req.user, 't').params)
    : [];
  const approvedLeaveTeachers = manager ? new Set(all(`SELECT teacher_id AS teacherId FROM personnel_leave_requests
      WHERE school_id=? AND teacher_id IS NOT NULL AND status='approuve' AND start_date<=? AND end_date>=?`, schoolId, date, date)
    .map((row) => row.teacherId)) : new Set();
  const teachers = teacherRows.map((teacher) => ({
    ...teacher,
    status: approvedLeaveTeachers.has(teacher.id) ? 'conge' : teacher.status,
  }));
  const recordScope = manager
    ? { sql: '1=1', params: [] }
    : self ? { sql: 'a.teacher_id=?', params: [self.id] } : { sql: '1=0', params: [] };
  const records = all(`SELECT a.id,a.teacher_id AS teacherId,a.date,a.action,a.source,
      a.actor_id AS actorId,a.created_at AS createdAt,
      t.first_name AS firstName,t.last_name AS lastName,t.employee_number AS employeeNumber
    FROM teacher_attendance a JOIN teachers t ON t.id=a.teacher_id
    WHERE a.school_id=? AND a.date=? AND ${recordScope.sql}
    ORDER BY t.last_name COLLATE NOCASE,t.first_name COLLATE NOCASE,a.created_at`,
  schoolId, date, ...recordScope.params).map((record) => withLocalTime(record, schoolId));
  const closure = calendarClosure(schoolId, date);
  res.json({
    date,
    self: self ? { ...self, fullName: `${self.firstName} ${self.lastName}` } : null,
    teachers: teachers.map((teacher) => ({ ...teacher, fullName: `${teacher.firstName} ${teacher.lastName}` })),
    records,
    canScan: manager && req.user.role !== 'teacher',
    canManageCalendar: req.user.role === 'admin',
    isSchoolClosed: Boolean(closure),
    closure,
  });
}));

router.post('/team/self', asyncHandler(async (req, res) => {
  if (req.user.role !== 'teacher') throw forbidden('Ce pointage est réservé à votre compte enseignant.');
  const data = parseBody(z.object({
    action: z.enum(TEAM_ACTIONS),
    code: z.string().trim().min(3).max(180).optional(),
    source: z.enum(['qr','barcode','nfc']).optional(),
  }).strict(), req.body);
  const teacher = teacherForUser(req.user);
  if (!teacher) throw notFound("Aucune fiche enseignant n'est reliée à ce compte. Contactez la direction.");
  if (teacher.status !== 'actif') throw conflict('Votre fiche enseignant doit être « En poste » pour pointer.');
  if (data.code) {
    const code = normalizeTeacherCode(data.code);
    const school = schoolScope(req.user, 't');
    const scanned = get(`${TEAM_TEACHER_SELECT}
        WHERE ${school.sql} AND (upper(t.card_code)=upper(?) OR upper(t.card_nfc_tag)=upper(?)
          OR upper(t.employee_number)=upper(?) OR t.id=?) LIMIT 1`,
    ...school.params, code, code, code, code);
    if (!scanned || scanned.id !== teacher.id) {
      throw forbidden('Cette carte ne correspond pas à votre fiche enseignant.');
    }
  }
  const result = signTeacherAttendance({
    req, teacher, action: data.action, source: data.source ?? (data.code ? 'qr' : 'espace_enseignant'),
  });
  res.json({ ...result, record: withLocalTime(result.record, schoolIdOf(req.user)) });
}));

router.post('/team/scan', asyncHandler(async (req, res) => {
  if (!canManageTeamAttendance(req.user) || req.user.role === 'teacher') {
    throw forbidden("Le scan des cartes du personnel est réservé à la direction et au personnel autorisé.");
  }
  const data = parseBody(z.object({
    code: z.string().trim().min(3).max(180),
    action: z.enum(TEAM_ACTIONS),
    source: z.enum(['qr','barcode','nfc','manuel']).optional(),
  }).strict(), req.body);
  const code = normalizeTeacherCode(data.code);
  const school = schoolScope(req.user, 't');
  const teacher = get(`${TEAM_TEACHER_SELECT}
      WHERE t.status <> 'parti' AND ${school.sql}
        AND (upper(t.card_code)=upper(?) OR upper(t.card_nfc_tag)=upper(?)
          OR upper(t.employee_number)=upper(?) OR t.id=?) LIMIT 1`,
  ...school.params, code, code, code, code);
  if (!teacher) {
    // Pas de fiche enseignant : carte ou badge du personnel de l'établissement.
    const staff = staffByCardCode(schoolIdOf(req.user), code);
    if (!staff) throw notFound(`Aucune carte ne correspond à « ${code.slice(0, 40)} ».`);
    if (staff.status !== 'actif') throw conflict(`${staff.name} est suspendu(e) ; le pointage est désactivé.`);
    const staffResult = signStaffAttendance({ req, staff, action: data.action, source: data.source ?? 'manuel' });
    return res.json({ ...staffResult, record: withLocalTime(staffResult.record, schoolIdOf(req.user)) });
  }
  if (teacher.status !== 'actif') throw conflict(`${teacher.firstName} ${teacher.lastName} est enregistré(e) en congé.`);
  const result = signTeacherAttendance({ req, teacher, action: data.action, source: data.source ?? 'manuel' });
  res.json({ ...result, record: withLocalTime(result.record, schoolIdOf(req.user)) });
}));

function canRequestPersonnelLeave(user) {
  return Boolean(schoolIdOf(user)) && ['teacher', 'staff'].includes(user?.role);
}

router.get('/team/leaves', asyncHandler(async (req, res) => {
  requireTeamAttendanceReader(req.user);
  const school = schoolScope(req.user, 'l');
  const manager = req.user.role === 'admin';
  if (!manager && !canRequestPersonnelLeave(req.user)) throw forbidden();
  const filters = [school.sql];
  const params = [...school.params];
  if (!manager) {
    filters.push('l.user_id=?');
    params.push(req.user.id);
  }
  const rows = all(`SELECT l.id,l.user_id AS userId,l.teacher_id AS teacherId,l.kind,
      l.start_date AS startDate,l.end_date AS endDate,l.reason,l.status,
      l.decision_note AS decisionNote,l.decided_at AS decidedAt,l.created_at AS createdAt,
      u.name AS requesterName,u.role AS requesterRole,t.employee_number AS employeeNumber
    FROM personnel_leave_requests l
    JOIN users u ON u.id=l.user_id
    LEFT JOIN teachers t ON t.id=l.teacher_id
    WHERE ${filters.join(' AND ')}
    ORDER BY CASE l.status WHEN 'en_attente' THEN 0 ELSE 1 END,l.start_date DESC LIMIT 200`, ...params);
  const items = rows.map((row) => ({
    ...row,
    reason: manager || row.userId === req.user.id ? row.reason : null,
    decisionNote: manager || row.userId === req.user.id ? row.decisionNote : null,
  }));
  res.json({ items, canReview: manager, canRequest: canRequestPersonnelLeave(req.user) });
}));

router.post('/team/leaves', asyncHandler(async (req, res) => {
  if (!canRequestPersonnelLeave(req.user)) {
    throw forbidden('Les demandes de congé sont réservées aux membres du personnel de l’établissement.');
  }
  const data = parseBody(z.object({
    kind: z.enum(['conge','absence']),
    startDate: z.string().regex(DATE_PATTERN),
    endDate: z.string().regex(DATE_PATTERN),
    reason: z.string().trim().max(300).nullable().optional(),
  }).strict(), req.body);
  if (!validDate(data.startDate) || !validDate(data.endDate) || data.startDate > data.endDate) {
    throw badRequest('Vérifiez les dates de début et de fin.');
  }
  const schoolId = schoolIdOf(req.user);
  const teacher = teacherForUser(req.user);
  const id = uid('leave');
  const timestamp = now();
  db.exec('BEGIN IMMEDIATE');
  try {
    const overlap = get(`SELECT id FROM personnel_leave_requests
        WHERE school_id=? AND user_id=? AND status IN ('en_attente','approuve')
          AND start_date<=? AND end_date>=? LIMIT 1`,
    schoolId, req.user.id, data.endDate, data.startDate);
    if (overlap) throw conflict('Une demande en attente ou approuvée chevauche déjà ces dates.');
    run(`INSERT INTO personnel_leave_requests
        (id,school_id,user_id,teacher_id,kind,start_date,end_date,reason,status,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,'en_attente',?,?)`,
    id, schoolId, req.user.id, teacher?.id ?? null, data.kind,
    data.startDate, data.endDate, data.reason?.trim() || null, timestamp, timestamp);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction déjà annulée */ }
    throw error;
  }
  recordAudit({
    req, action: 'personnel.conge.demande', entity: 'personnel_leave_request', entityId: id,
    after: { personnelId: req.user.id, teacherId: teacher?.id ?? null, kind: data.kind, startDate: data.startDate, endDate: data.endDate },
  });
  res.status(201).json({ ok: true, id });
}));

router.patch('/team/leaves/:id', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden('La décision sur les congés revient à la direction.');
  const data = parseBody(z.object({
    status: z.enum(['approuve','refuse']),
    decisionNote: z.string().trim().max(300).nullable().optional(),
  }).strict(), req.body);
  const school = schoolScope(req.user, 'l');
  const existing = get(`SELECT l.* FROM personnel_leave_requests l WHERE l.id=? AND ${school.sql}`,
    req.params.id, ...school.params);
  if (!existing) throw notFound('Demande introuvable.');
  if (existing.status !== 'en_attente') throw conflict('Cette demande a déjà reçu une décision.');
  if (data.status === 'approuve') {
    const overlap = get(`SELECT id FROM personnel_leave_requests
        WHERE school_id=? AND user_id=? AND id<>? AND status='approuve'
          AND start_date<=? AND end_date>=? LIMIT 1`,
    existing.school_id, existing.user_id, existing.id, existing.end_date, existing.start_date);
    if (overlap) throw conflict('Une autre demande approuvée chevauche déjà cette période.');
  }
  const timestamp = now();
  run(`UPDATE personnel_leave_requests
      SET status=?,decision_note=?,decided_by=?,decided_at=?,updated_at=?
    WHERE id=? AND status='en_attente'`,
  data.status, data.decisionNote?.trim() || null, req.user.id, timestamp, timestamp, existing.id);
  recordAudit({
    req, action: `personnel.conge.${data.status}`, entity: 'personnel_leave_request', entityId: existing.id,
    before: { status: existing.status }, after: { status: data.status, personnelId: existing.user_id, teacherId: existing.teacher_id },
  });
  res.json({ ok: true, status: data.status });
}));

router.delete('/team/leaves/:id', asyncHandler(async (req, res) => {
  if (!canRequestPersonnelLeave(req.user)) throw forbidden();
  const school = schoolScope(req.user, 'l');
  const existing = get(`SELECT l.* FROM personnel_leave_requests l
      WHERE l.id=? AND l.user_id=? AND ${school.sql}`,
  req.params.id, req.user.id, ...school.params);
  if (!existing) throw notFound('Demande introuvable.');
  if (existing.status !== 'en_attente') throw conflict('Seule une demande en attente peut être annulée.');
  const timestamp = now();
  run("UPDATE personnel_leave_requests SET status='annule',updated_at=? WHERE id=?", timestamp, existing.id);
  recordAudit({
    req, action: 'personnel.conge.annule', entity: 'personnel_leave_request', entityId: existing.id,
    before: { status: existing.status }, after: { status: 'annule', personnelId: req.user.id, teacherId: existing.teacher_id },
  });
  res.json({ ok: true, status: 'annule' });
}));

router.get('/team/calendar', asyncHandler(async (req, res) => {
  requireTeamAttendanceReader(req.user);
  const schoolId = schoolIdOf(req.user);
  const from = String(req.query.from ?? '').trim() || schoolLocalDate(schoolId);
  if (!validDate(from)) throw badRequest('Date de début invalide.');
  const school = schoolScope(req.user, 'e');
  const items = all(`SELECT e.id,e.kind,e.title,e.start_date AS startDate,e.end_date AS endDate,
      e.description,e.created_at AS createdAt
    FROM school_calendar_events e WHERE ${school.sql} AND e.end_date>=?
    ORDER BY e.start_date,e.title LIMIT 100`, ...school.params, from);
  res.json({ items, canManage: req.user.role === 'admin' });
}));

router.post('/team/calendar', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden('Seule la direction peut modifier le calendrier scolaire.');
  const data = parseBody(z.object({
    kind: z.enum(['ferie','vacances']),
    title: z.string().trim().min(2).max(120),
    startDate: z.string().regex(DATE_PATTERN),
    endDate: z.string().regex(DATE_PATTERN),
    description: z.string().trim().max(500).nullable().optional(),
  }).strict(), req.body);
  if (!validDate(data.startDate) || !validDate(data.endDate) || data.startDate > data.endDate) {
    throw badRequest('Vérifiez les dates de début et de fin.');
  }
  const id = uid('cal');
  const timestamp = now();
  const schoolId = schoolIdOf(req.user);
  run(`INSERT INTO school_calendar_events
      (id,school_id,kind,title,start_date,end_date,description,created_by,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`,
  id, schoolId, data.kind, data.title.trim(), data.startDate, data.endDate,
  data.description?.trim() || null, req.user.id, timestamp, timestamp);
  recordAudit({
    req, action: 'calendrier.fermeture.cree', entity: 'school_calendar_event', entityId: id,
    after: { kind: data.kind, title: data.title.trim(), startDate: data.startDate, endDate: data.endDate },
  });
  res.status(201).json({ ok: true, id });
}));

router.delete('/team/calendar/:id', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden('Seule la direction peut modifier le calendrier scolaire.');
  const school = schoolScope(req.user, 'e');
  const existing = get(`SELECT e.* FROM school_calendar_events e WHERE e.id=? AND ${school.sql}`,
    req.params.id, ...school.params);
  if (!existing) throw notFound('Événement introuvable.');
  run('DELETE FROM school_calendar_events WHERE id=?', existing.id);
  recordAudit({
    req, action: 'calendrier.fermeture.supprime', entity: 'school_calendar_event', entityId: existing.id,
    before: { kind: existing.kind, title: existing.title, startDate: existing.start_date, endDate: existing.end_date },
  });
  res.json({ ok: true });
}));

router.get('/automation', asyncHandler(async (req, res) => {
  requireAttendanceManager(req.user);
  const schoolId = schoolIdOf(req.user);
  if (!schoolId) throw forbidden("Votre compte n'est rattaché à aucun établissement.");
  res.json({
    config: attendanceAutomationConfig(schoolId),
    ...attendanceTimeZoneOptions(schoolId),
    sessions: ['Avant-midi', 'Après-midi', 'Soir'],
  });
}));

router.put('/automation', asyncHandler(async (req, res) => {
  requireAttendanceManager(req.user);
  const schoolId = schoolIdOf(req.user);
  if (!schoolId) throw forbidden("Votre compte n'est rattaché à aucun établissement.");
  const data = parseBody(z.object({
    enabled: z.boolean(),
    graceMinutes: z.number().int().min(0).max(120),
    timeZone: z.string().trim().min(3).max(80),
  }).strict(), req.body);
  try {
    res.json({
      ok: true,
      config: saveAttendanceAutomationConfig(schoolId, data),
      ...attendanceTimeZoneOptions(schoolId),
    });
  } catch (error) {
    throw badRequest(String(error?.message ?? 'Réglage invalide.'));
  }
}));

router.get('/', asyncHandler(async (req, res) => {
  if (req.user.role === 'parent') throw forbidden();
  const schoolId = schoolIdOf(req.user);
  const date = String(req.query.date ?? '').trim() || schoolLocalDate(schoolId);
  const { classId = '', programId = '', session = '', status = '' } = req.query;
  const school = schoolScope(req.user, 'a');
  const filters = ['a.date = ?', school.sql];
  const params = [date, ...school.params];
  if (classId) { filters.push('a.class_id = ?'); params.push(classId); }
  if (programId) { filters.push('a.program_id = ?'); params.push(programId); }
  if (session) { filters.push('a.session = ?'); params.push(session); }
  if (status) { filters.push('a.status = ?'); params.push(status); }

  const items = all(`${baseSelect} WHERE ${filters.join(' AND ')} ORDER BY s.last_name COLLATE NOCASE`, ...params);
  const counts = STATUSES.reduce((acc, key) => {
    acc[key] = items.filter((item) => item.status === key).length;
    return acc;
  }, {});
  const total = items.length;

  res.json({
    date,
    items,
    stats: {
      total,
      ...counts,
      tauxPresence: total ? Math.round(((counts.present + counts.retard) / total) * 100) : null,
    },
  });
}));

/** Pointage d'un élève (création ou mise à jour pour une date + séance). */
router.post('/mark', asyncHandler(async (req, res) => {
  requireAttendanceManager(req.user);
  const data = parseBody(z.object({
    studentId: z.string().min(1, 'Élève requis.'),
    date: z.string().min(8).max(10),
    session: z.string().max(20).nullable().optional(),
    status: z.enum(STATUSES),
    note: z.string().max(300).nullable().optional(),
    clientMutationId: z.string().trim().min(8).max(100).optional(),
  }), req.body);
  const mutationId = normalizedMutationId(data);
  const schoolId = schoolIdOf(req.user);
  const actorId = String(req.user.id ?? '');
  const operation = 'attendance.mark';

  if (mutationId) {
    const prior = findClientMutation({ schoolId, actorId, mutationId });
    if (prior) {
      req.businessMovementSkip = true;
      return replayAttendanceMutation(prior, operation, res);
    }
  }

  const school = schoolScope(req.user);
  const session = data.session || 'Journée';
  const ts = now();
  let item;
  let previousStatus = null;
  let previousNote = null;
  let previousSession = null;
  let hadExisting = false;
  let suppressAbsentNotification = false;
  let replayRecord = null;
  const studentId = data.studentId;

  db.exec('BEGIN IMMEDIATE');
  try {
    // Recheck while holding the SQLite write lock: even simultaneous retries
    // cannot apply the same offline mutation twice.
    const prior = mutationId ? findClientMutation({ schoolId, actorId, mutationId }) : null;
    if (prior) {
      db.exec('COMMIT');
      replayRecord = prior;
    } else {
      const student = get(`SELECT id, class_id, program_id FROM students s WHERE s.id = ? AND ${school.sql}`,
        data.studentId, ...school.params);
      if (!student) throw badRequest('Élève introuvable.');
      if (isFullDayAttendanceSession(session)) {
        const dismissed = dismissAutomaticDay(schoolId, studentId, data.date, ts);
        suppressAbsentNotification = data.status === 'absent' && dismissed.alreadyNotified;
      }
      let existing = get(
        'SELECT id, status, note, session FROM attendance WHERE student_id = ? AND date = ? AND school_id = ? AND COALESCE(session, ?) = ?',
        studentId, data.date, schoolId, session, session,
      );
      const marker = automaticMarkerForSession(schoolId, studentId, data.date, session);
      if (!existing && marker?.attendanceId) {
        existing = get('SELECT id,status,note,session FROM attendance WHERE id=? AND student_id=? AND school_id=?',
          marker.attendanceId, studentId, schoolId);
      }
      hadExisting = Boolean(existing);
      previousStatus = existing?.status ?? null;
      previousNote = existing?.note ?? null;
      previousSession = existing?.session ?? null;

      if (existing) {
        run('UPDATE attendance SET status = ?, note = ?, session = ?, updated_at = ? WHERE id = ?',
          data.status, data.note ?? null, session, ts, existing.id);
      } else {
        run(
          `INSERT INTO attendance (id, student_id, class_id, program_id, date, session, status, note,
             school_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          uid('att'), studentId, student.class_id, student.program_id, data.date, session,
          data.status, data.note ?? null, schoolId, ts, ts,
        );
      }
      if (marker && data.status !== 'absent') dismissAutomaticMarker(marker, ts);

      item = get(`${baseSelect} WHERE a.student_id = ? AND a.date = ? AND a.school_id = ? AND COALESCE(a.session, ?) = ?`,
        studentId, data.date, schoolId, session, session);
      if (!item) throw new Error('Le pointage enregistré est introuvable.');
      if (mutationId) saveClientMutation({
        schoolId, actorId, mutationId, operation, entityId: item.id, response: { item },
      });
      db.exec('COMMIT');
    }
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  if (replayRecord) {
    req.businessMovementSkip = true;
    return replayAttendanceMutation(replayRecord, operation, res);
  }
  if (hadExisting && data.status === previousStatus && (data.note ?? null) === previousNote
      && (previousSession === null || previousSession === session)) {
    req.businessMovementSkip = true;
  }
  if (data.status !== previousStatus
      && !(data.status === 'absent' && suppressAbsentNotification)) {
    deferNotification(() => notifyAttendance({
      studentId, status: data.status, date: data.date, session, schoolId,
    }), res);
  }
  res.json({ item });
}));

/** Pointage en masse (« tout le monde présent »). */
router.post('/bulk', asyncHandler(async (req, res) => {
  requireAttendanceManager(req.user);
  const data = parseBody(z.object({
    date: z.string().min(8).max(10),
    session: z.string().max(20).nullable().optional(),
    status: z.enum(STATUSES),
    studentIds: z.array(z.string()).min(1, 'Aucun élève sélectionné.'),
    clientMutationId: z.string().trim().min(8).max(100).optional(),
  }), req.body);
  const mutationId = normalizedMutationId(data);
  const schoolId = schoolIdOf(req.user);
  const actorId = String(req.user.id ?? '');
  const operation = 'attendance.bulk';
  if (mutationId) {
    const prior = findClientMutation({ schoolId, actorId, mutationId });
    if (prior) {
      req.businessMovementSkip = true;
      return replayAttendanceMutation(prior, operation, res);
    }
  }

  const session = data.session || 'Journée';
  const ts = now();
  const school = schoolScope(req.user);
  const studentIds = [...new Set(data.studentIds)];
  let updated = 0;
  let businessChanged = false;
  const toNotify = [];
  let responseBody;
  let replayRecord = null;

  db.exec('BEGIN IMMEDIATE');
  try {
    const prior = mutationId ? findClientMutation({ schoolId, actorId, mutationId }) : null;
    if (prior) {
      db.exec('COMMIT');
      replayRecord = prior;
    } else {
      for (const studentId of studentIds) {
        const student = get(`SELECT id, class_id, program_id FROM students s WHERE s.id = ? AND ${school.sql}`,
          studentId, ...school.params);
        if (!student) continue;
        let suppressAbsentNotification = false;
        if (isFullDayAttendanceSession(session)) {
          const dismissed = dismissAutomaticDay(schoolId, studentId, data.date, ts);
          suppressAbsentNotification = data.status === 'absent' && dismissed.alreadyNotified;
        }
        let existing = get(
          'SELECT id, status, note, session FROM attendance WHERE student_id = ? AND date = ? AND school_id = ? AND COALESCE(session, ?) = ?',
          studentId, data.date, schoolId, session, session,
        );
        const marker = automaticMarkerForSession(schoolId, studentId, data.date, session);
        if (!existing && marker?.attendanceId) {
          existing = get('SELECT id,status,note,session FROM attendance WHERE id=? AND student_id=? AND school_id=?',
            marker.attendanceId, studentId, schoolId);
        }
        const previousStatus = existing?.status ?? null;
        if (!existing || data.status !== previousStatus || (existing.note ?? null) !== null
            || (existing.session !== null && existing.session !== session)) businessChanged = true;
        if (existing) {
          run('UPDATE attendance SET status = ?, note = NULL, session = ?, updated_at = ? WHERE id = ?',
            data.status, session, ts, existing.id);
        } else {
          run(
            `INSERT INTO attendance (id, student_id, class_id, program_id, date, session, status, note,
               school_id, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
            uid('att'), studentId, student.class_id, student.program_id, data.date, session, data.status,
            schoolId, ts, ts,
          );
        }
        if (marker && data.status !== 'absent') dismissAutomaticMarker(marker, ts);
        updated += 1;
        if (data.status !== previousStatus
            && !(data.status === 'absent' && suppressAbsentNotification)) {
          toNotify.push(studentId);
        }
      }
      responseBody = { ok: true, updated };
      if (mutationId) saveClientMutation({
        schoolId, actorId, mutationId, operation, entityId: null, response: responseBody,
      });
      db.exec('COMMIT');
    }
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  if (replayRecord) {
    req.businessMovementSkip = true;
    return replayAttendanceMutation(replayRecord, operation, res);
  }
  if (!businessChanged) req.businessMovementSkip = true;
  if (toNotify.length) {
    deferNotification(async () => {
      for (let i = 0; i < toNotify.length; i += 8) {
        const batch = toNotify.slice(i, i + 8);
        await Promise.all(batch.map((studentId) => notifyAttendance({
          studentId, status: data.status, date: data.date, session, schoolId,
        })));
      }
    }, res);
  }
  res.json(responseBody);
}));

router.patch('/:id', asyncHandler(async (req, res) => {
  requireAttendanceManager(req.user);
  const school = schoolScope(req.user, 'a');
  if (!get(`SELECT id FROM attendance a WHERE a.id = ? AND ${school.sql}`, req.params.id, ...school.params)) {
    throw notFound('Pointage introuvable.');
  }
  const data = parseBody(z.object({
    status: z.enum(STATUSES).optional(),
    note: z.string().max(300).nullable().optional(),
  }), req.body);
  const fields = [];
  const params = [];
  if (data.status !== undefined) { fields.push('status = ?'); params.push(data.status); }
  if (data.note !== undefined) { fields.push('note = ?'); params.push(data.note ?? null); }
  if (!fields.length) throw badRequest('Aucune modification fournie.');
  fields.push('updated_at = ?');
  params.push(now(), req.params.id);
  const before = get('SELECT student_id AS studentId, status FROM attendance WHERE id = ?', req.params.id);
  run(`UPDATE attendance SET ${fields.join(', ')} WHERE id = ?`, ...params);
  if (data.status !== undefined && data.status !== 'absent') {
    const timestamp = now();
    run(`UPDATE attendance_auto_markers SET status='dismissed', notified_at=COALESCE(notified_at,?),
        notification_claimed_at=NULL, notification_claimed_by=NULL, updated_at=?
      WHERE attendance_id=? AND status='created'`, timestamp, timestamp, req.params.id);
  }
  const item = get(`${baseSelect} WHERE a.id = ?`, req.params.id);
  if (data.status !== undefined && before && data.status !== before.status && item) {
    deferNotification(() => notifyAttendance({
      studentId: before.studentId, status: data.status, date: item.date,
      session: item.session ?? 'Journée', schoolId: schoolIdOf(req.user), source: 'corrigé',
    }), res);
  }
  res.json({ item });
}));

router.delete('/:id', asyncHandler(async (req, res) => {
  requireAttendanceManager(req.user);
  const school = schoolScope(req.user, 'a');
  const existing = get(`SELECT a.id,a.student_id AS studentId,a.status,a.date,a.session
    FROM attendance a WHERE a.id = ? AND ${school.sql}`, req.params.id, ...school.params);
  if (!existing) throw notFound('Pointage introuvable.');
  // Une suppression explicite d'une absence automatique est une décision
  // humaine : garder sa marque de rejet empêche le planificateur de la recréer.
  run(`UPDATE attendance_auto_markers SET status='dismissed', attendance_id=NULL,
       notification_claimed_at=NULL, notification_claimed_by=NULL, updated_at=?
       WHERE attendance_id=? AND status='created'`, now(), req.params.id);
  run('DELETE FROM attendance WHERE id = ?', req.params.id);
  deferNotification(() => notifyAttendance({
    studentId: existing.studentId, status: 'supprime', date: existing.date,
    session: existing.session ?? 'Journée', schoolId: schoolIdOf(req.user), source: 'corrigé',
  }), res);
  res.json({ ok: true });
}));

export default router;
