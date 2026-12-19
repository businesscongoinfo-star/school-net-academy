import { Router } from 'express';
import { z } from 'zod';
import { all, get, run, now, uid } from '../db.js';
import { parseBody, asyncHandler, notFound, forbidden, badRequest, conflict, schoolScope, schoolIdOf } from '../helpers.js';
import { notifyClassParents } from '../notify.js';
import { userHasStaffPermission } from '../roles.js';

const router = Router();

function requireScheduleManager(user) {
  if (user?.role !== 'teacher' && !userHasStaffPermission(user, 'timetable.manage')) {
    throw forbidden('Votre rôle ne permet pas de modifier l’emploi du temps.');
  }
}

const DAYS = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];

const schema = z.object({
  title: z.string().min(2, 'Intitulé de la séance requis.').max(160),
  classId: z.string().nullable().optional(),
  programId: z.string().nullable().optional(),
  teacherId: z.string().nullable().optional(),
  room: z.string().max(60).nullable().optional(),
  day: z.enum(DAYS),
  startTime: z.string().regex(/^\d{2}:\d{2}$/, 'Heure attendue au format HH:MM.'),
  endTime: z.string().regex(/^\d{2}:\d{2}$/, 'Heure attendue au format HH:MM.'),
  kind: z.enum(['Cours', 'TD', 'TP', 'Examen', 'Soutenance']).default('Cours'),
});

const SELECT = `SELECT s.id, s.title, s.class_id AS classId, s.program_id AS programId,
       s.teacher_id AS teacherId, s.room, s.day, s.start_time AS startTime, s.end_time AS endTime,
       s.kind, s.created_at AS createdAt,
       c.name AS className, p.name AS programName, p.degree,
       t.first_name || ' ' || t.last_name AS teacherName
  FROM schedules s
  LEFT JOIN classes c ON c.id = s.class_id
  LEFT JOIN programs p ON p.id = s.program_id
  LEFT JOIN teachers t ON t.id = s.teacher_id`;

const toMinutes = (time) => {
  const [hours, minutes] = String(time ?? '0:0').split(':').map(Number);
  return (hours || 0) * 60 + (minutes || 0);
};

/**
 * Vérifie qu'aucune séance existante ne chevauche la nouvelle, sur la même
 * classe, la même filière, le même enseignant ou la même salle. Renvoie une
 * erreur 409 explicite plutôt que de laisser créer un double emploi du temps.
 */
function ensureNoConflict(data, excludeId = '', user = null) {
  const start = toMinutes(data.startTime);
  const end = toMinutes(data.endTime);
  const sameRoom = (a, b) => Boolean(a && b) && a.trim().toLowerCase() === b.trim().toLowerCase();

  const rows = all(
    `SELECT s.id, s.title, s.class_id AS classId, s.program_id AS programId, s.teacher_id AS teacherId,
            s.room, s.start_time AS startTime, s.end_time AS endTime,
            c.name AS className, p.name AS programName,
            t.first_name || ' ' || t.last_name AS teacherName
       FROM schedules s
       LEFT JOIN classes c ON c.id = s.class_id
       LEFT JOIN programs p ON p.id = s.program_id
       LEFT JOIN teachers t ON t.id = s.teacher_id
      WHERE s.day = ? AND s.id <> ? AND ${schoolScope(user).sql}`,
    data.day, excludeId || '', ...schoolScope(user).params,
  );

  for (const row of rows) {
    const overlaps = start < toMinutes(row.endTime) && end > toMinutes(row.startTime);
    if (!overlaps) continue;

    let subject = '';
    if (data.classId && row.classId === data.classId) subject = `La classe ${row.className}`;
    else if (data.programId && row.programId === data.programId) subject = `La filière ${row.programName}`;
    else if (data.teacherId && row.teacherId === data.teacherId) subject = `L'enseignant ${row.teacherName}`;
    else if (sameRoom(data.room, row.room)) subject = `La salle ${row.room}`;

    if (subject) {
      throw conflict(
        `${data.day} de ${row.startTime} à ${row.endTime} : ${subject} a déjà « ${row.title} ». `
        + 'Choisissez un autre créneau, une autre salle ou un autre intervenant.',
      );
    }
  }
}

router.get('/', asyncHandler(async (req, res) => {
  const { day = '', classId = '', programId = '', teacherId = '' } = req.query;
  const school = schoolScope(req.user, 's');
  const filters = [school.sql];
  const params = [...school.params];
  if (day) { filters.push('s.day = ?'); params.push(day); }
  if (classId) { filters.push('s.class_id = ?'); params.push(classId); }
  if (programId) { filters.push('s.program_id = ?'); params.push(programId); }
  if (teacherId) { filters.push('s.teacher_id = ?'); params.push(teacherId); }

  const items = all(`${SELECT} WHERE ${filters.join(' AND ')} ORDER BY s.start_time`, ...params);
  const byDay = DAYS.reduce((acc, label) => {
    acc[label] = items.filter((item) => item.day === label).length;
    return acc;
  }, {});

  res.json({
    items,
    days: DAYS,
    stats: { total: items.length, byDay, rooms: new Set(items.map((item) => item.room).filter(Boolean)).size },
  });
}));

router.post('/', asyncHandler(async (req, res) => {
  requireScheduleManager(req.user);
  const data = parseBody(schema, req.body);
  if (!data.classId && !data.programId) throw badRequest('Sélectionnez une classe ou une filière.');
  if (data.endTime <= data.startTime) throw badRequest("L'heure de fin doit être postérieure à l'heure de début.");
  ensureNoConflict(data, '', req.user);
  const id = uid('sch');
  const ts = now();
  run(
    `INSERT INTO schedules (id, title, class_id, program_id, teacher_id, room, day, start_time, end_time,
       kind, school_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, data.title, data.classId || null, data.programId || null, data.teacherId || null,
    data.room ?? null, data.day, data.startTime, data.endTime, data.kind, schoolIdOf(req.user), ts, ts,
  );
  void notifyClassParents({
    schoolId: schoolIdOf(req.user), classId: data.classId || null, programId: data.programId || null,
    kind: 'emploi_temps',
    title: `Emploi du temps : nouvelle séance de ${data.title}`,
    body: `Une séance « ${data.title} » (${data.kind}) a été ajoutée le ${data.day} de ${data.startTime} à ${data.endTime}`
      + `${data.room ? ` en salle ${data.room}` : ''}.`,
    link: '/app/emploi-du-temps',
  });
  res.status(201).json({ schedule: get(`${SELECT} WHERE s.id = ?`, id) });
}));

router.patch('/:id', asyncHandler(async (req, res) => {
  requireScheduleManager(req.user);
  const school = schoolScope(req.user);
  const existing = get(`${SELECT} WHERE s.id = ? AND ${school.sql}`, req.params.id, ...school.params);
  if (!existing) throw notFound('Séance introuvable.');
  const data = parseBody(schema.partial(), req.body);

  const merged = { ...existing, ...data };
  if (merged.endTime <= merged.startTime) {
    throw badRequest("L'heure de fin doit être postérieure à l'heure de début.");
  }
  ensureNoConflict(merged, req.params.id, req.user);

  const map = {
    title: 'title', classId: 'class_id', programId: 'program_id', teacherId: 'teacher_id',
    room: 'room', day: 'day', startTime: 'start_time', endTime: 'end_time', kind: 'kind',
  };
  const fields = [];
  const params = [];
  for (const [key, column] of Object.entries(map)) {
    if (data[key] !== undefined) {
      const nullable = ['classId', 'programId', 'teacherId'].includes(key);
      fields.push(`${column} = ?`);
      params.push(nullable ? data[key] || null : data[key] ?? null);
    }
  }
  if (!fields.length) throw badRequest('Aucune modification fournie.');
  fields.push('updated_at = ?');
  params.push(now(), req.params.id);
  run(`UPDATE schedules SET ${fields.join(', ')} WHERE id = ?`, ...params);
  const schedule = get(`${SELECT} WHERE s.id = ?`, req.params.id);
  void notifyClassParents({
    schoolId: schoolIdOf(req.user), classId: schedule.classId || null, programId: schedule.programId || null,
    kind: 'emploi_temps',
    title: `Emploi du temps modifié : ${schedule.title}`,
    body: `La séance « ${schedule.title} » est désormais fixée le ${schedule.day} de ${schedule.startTime} à ${schedule.endTime}`
      + `${schedule.room ? ` en salle ${schedule.room}` : ''}.`,
    link: '/app/emploi-du-temps',
  });
  res.json({ schedule });
}));

router.delete('/:id', asyncHandler(async (req, res) => {
  requireScheduleManager(req.user);
  const school = schoolScope(req.user);
  if (!get(`SELECT id FROM schedules s WHERE s.id = ? AND ${school.sql}`, req.params.id, ...school.params)) {
    throw notFound('Séance introuvable.');
  }
  const removed = get(`${SELECT} WHERE s.id = ?`, req.params.id);
  run('DELETE FROM schedules WHERE id = ?', req.params.id);
  if (removed) {
    void notifyClassParents({
      schoolId: schoolIdOf(req.user), classId: removed.classId || null, programId: removed.programId || null,
      kind: 'emploi_temps',
      title: `Emploi du temps : séance annulée (${removed.title})`,
      body: `La séance « ${removed.title} » prévue le ${removed.day} de ${removed.startTime} à ${removed.endTime} est annulée.`,
      link: '/app/emploi-du-temps',
    });
  }
  res.json({ ok: true });
}));

export default router;
