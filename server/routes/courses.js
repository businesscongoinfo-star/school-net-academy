import { Router } from 'express';
import { z } from 'zod';
import { all, db, get, run, now, uid } from '../db.js';
import { userHasStaffPermission } from '../roles.js';
import { studentFeeAccess } from '../studentAccess.js';
import { schoolLocalDate } from '../attendanceAutomation.js';
import { parseBody, asyncHandler, notFound, forbidden, badRequest, conflict, schoolScope, schoolIdOf } from '../helpers.js';
import { recordAudit } from '../audit.js';
import { notifyCoursePublished, notifyClassParents } from '../notify.js';
import { attachMedia, mediaOf, mediaRow, parseMediaUpload, removeMedia, saveMedia, sendMedia } from '../schoolMedia.js';

const COURSE_MEDIA_BASE = '/api/courses';

const router = Router();

const schema = z.object({
  title: z.string().min(4, 'Titre du cours requis.').max(140),
  subject: z.string().min(2, 'Matière requise.').max(60),
  level: z.string().min(1, 'Niveau requis.').max(30),
  teacherId: z.string().nullable().optional(),
  status: z.enum(['publie', 'brouillon', 'archive']).default('brouillon'),
  lessonsCount: z.coerce.number().int().min(0).max(300).default(0),
  durationHours: z.coerce.number().int().min(0).max(500).default(0),
  description: z.string().max(1000).nullable().optional(),
  color: z.string().max(20).nullable().optional(),
});

// Les familles ne peuvent voir que les cours publiés correspondant au niveau
// d'un enfant actif rattaché à leur compte dans le même établissement.
function readerScope(user, alias = 'c') {
  if (user.role === 'admin' || user.role === 'teacher' || user.role === 'staff') return { sql: '1 = 1', params: [] };
  if (user.role !== 'parent') throw forbidden();
  return {
    sql: `${alias}.status = 'publie' AND EXISTS (
      SELECT 1 FROM students pupil
      LEFT JOIN classes class ON class.id = pupil.class_id AND class.school_id = ${alias}.school_id
      WHERE pupil.school_id = ${alias}.school_id AND pupil.guardian_user_id = ? AND pupil.status = 'actif'
        AND lower(trim(COALESCE(NULLIF(trim(class.level), ''), pupil.academic_level))) = lower(trim(${alias}.level))
    )`,
    params: [user.id],
  };
}

function parentCourseLevels(user, schoolId) {
  if (user.role !== 'parent' || !schoolId) return null;
  const today = schoolLocalDate(schoolId);
  const students = all(`SELECT s.id,COALESCE(NULLIF(trim(c.level),''),NULLIF(trim(s.academic_level),'')) AS level
    FROM students s LEFT JOIN classes c ON c.id=s.class_id AND c.school_id=s.school_id
    WHERE s.school_id=? AND s.guardian_user_id=? AND s.status='actif'`, schoolId, user.id);
  return new Set(students.filter((student) => String(student.level ?? '').trim()
    && studentFeeAccess(db, { studentId: student.id, schoolId, today }).allowed)
    .map((student) => String(student.level).trim().toLocaleLowerCase()));
}

router.get('/', asyncHandler(async (req, res) => {
  const { search = '', status = '', level = '' } = req.query;
  const school = schoolScope(req.user, 'c');
  const reader = readerScope(req.user, 'c');
  const filters = [school.sql, reader.sql];
  const params = [...school.params, ...reader.params];
  const visibleLesson = req.user.role === 'parent' ? " AND l.status = 'publie'" : '';
  const isTeacher = req.user.role === 'teacher';
  if (search) {
    filters.push('(c.title LIKE ? OR c.subject LIKE ?)');
    const q = `%${search}%`;
    params.push(q, q);
  }
  if (status) { filters.push('c.status = ?'); params.push(status); }
  if (level) { filters.push('c.level = ?'); params.push(level); }

  const eligibleLevels = parentCourseLevels(req.user, schoolIdOf(req.user));
  const items = all(
    `SELECT c.id, c.title, c.subject, c.level, c.teacher_id AS teacherId, c.status,
            c.lessons_count AS lessonsCount, c.duration_hours AS durationHours,
            c.enrolled_count AS enrolledCount, c.description, c.color, c.created_at AS createdAt,
            c.updated_at AS updatedAt,
            t.first_name || ' ' || t.last_name AS teacherName,
            (SELECT COUNT(*) FROM course_lessons l WHERE l.course_id = c.id${visibleLesson}) AS outlineCount,
            (SELECT COALESCE(SUM(l.duration_minutes), 0) FROM course_lessons l WHERE l.course_id = c.id${visibleLesson}) AS outlineMinutes
       FROM courses c LEFT JOIN teachers t ON t.id = c.teacher_id AND t.school_id = c.school_id
      WHERE ${filters.join(' AND ')}
      ORDER BY c.updated_at DESC`,
    ...params,
  ).map((course) => ({
    ...course,
    enrolledCount: req.user.role === 'parent' ? 0 : course.enrolledCount,
    lessonsCount: req.user.role === 'parent' ? Number(course.outlineCount) : course.lessonsCount,
    durationHours: req.user.role === 'parent' ? Math.round(Number(course.outlineMinutes) / 6) / 10 : course.durationHours,
    /** Nombre de leçons saisies dans le programme détaillé (0 = non renseigné). */
    outlineCount: Number(course.outlineCount) || 0,
    outlineMinutes: Number(course.outlineMinutes) || 0,
    effectiveLessons: req.user.role === 'parent' ? Number(course.outlineCount) : (Number(course.outlineCount) || course.lessonsCount),
    effectiveHours: req.user.role === 'parent'
      ? Math.round((Number(course.outlineMinutes) / 60) * 10) / 10
      : Number(course.outlineMinutes) ? Math.round((Number(course.outlineMinutes) / 60) * 10) / 10 : course.durationHours,
  })).filter((course) => !eligibleLevels
    || eligibleLevels.has(String(course.level ?? '').trim().toLocaleLowerCase()));

  attachMedia(items, { ownerKind: 'course', schoolId: schoolIdOf(req.user), basePath: COURSE_MEDIA_BASE });
  res.json({
    items,
    canManage: canEdit(req.user),
    stats: {
      total: items.length,
      publies: items.filter((c) => c.status === 'publie').length,
      brouillons: items.filter((c) => c.status === 'brouillon').length,
      archives: items.filter((c) => c.status === 'archive').length,
      apprenants: items.filter((c) => c.status === 'publie').reduce((sum, c) => sum + c.enrolledCount, 0),
      lecons: items.reduce((sum, c) => sum + c.effectiveLessons, 0),
      heures: Math.round(items.reduce((sum, c) => sum + c.effectiveHours, 0) * 10) / 10,
      programmes: items.filter((c) => c.outlineCount > 0).length,
    },
    levels: [...new Set(items.map((c) => c.level))].sort(),
    subjects: [...new Set(items.map((c) => c.subject))].sort(),
  });
}));

function canEdit(user) {
  return user.role === 'teacher' || userHasStaffPermission(user, 'courses.manage');
}

router.post('/', asyncHandler(async (req, res) => {
  if (!canEdit(req.user)) throw forbidden();
  const data = parseBody(schema, req.body);
  const school = schoolScope(req.user, 't');
  let teacherId = data.teacherId || null;
  if (!teacherId && req.user.role === 'teacher') {
    const owner = get(
      `SELECT id FROM teachers t WHERE t.first_name || ' ' || t.last_name = ? AND ${school.sql} LIMIT 1`,
      req.user.name, ...school.params,
    );
    teacherId = owner?.id ?? null;
  }
  const id = uid('crs');
  const ts = now();
  const palette = ['#0f766e', '#b45309', '#2563eb', '#7c3aed', '#15803d', '#0891b2', '#be123c', '#ca8a04'];
  run(
    `INSERT INTO courses (id, title, subject, level, teacher_id, status, lessons_count, duration_hours,
       enrolled_count, description, color, school_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
    id, data.title, data.subject, data.level, teacherId, data.status,
    data.lessonsCount, data.durationHours, data.description ?? null,
    data.color || palette[Math.floor(Math.random() * palette.length)], schoolIdOf(req.user), ts, ts,
  );
  recordAudit({
    req, action: 'cours.cree', entity: 'course', entityId: id,
    after: { titre: data.title, matiere: data.subject, niveau: data.level, statut: data.status },
  });
  if (data.status === 'publie') {
    const owner = teacherId ? get('SELECT * FROM teachers WHERE id = ?', teacherId) : null;
    void notifyCoursePublished({
      course: { title: data.title, subject: data.subject, level: data.level },
      teacher: owner, schoolId: schoolIdOf(req.user), excludeUserId: req.user.id,
    });
    // Les familles savent ce qui est mis à disposition de leur enfant.
    void notifyClassParents({
      schoolId: schoolIdOf(req.user), level: data.level,
      kind: 'cours',
      title: `Nouveau cours en ligne : ${data.title}`,
      body: `Un cours de ${data.subject} (niveau ${data.level}) vient d'être publié : « ${data.title} ». `
        + 'Votre enfant peut le consulter dès maintenant depuis son espace.',
      link: '/app/apprendre',
    });
  }
  res.status(201).json({ course: get('SELECT * FROM courses WHERE id = ?', id) });
}));

router.patch('/:id', asyncHandler(async (req, res) => {
  if (!canEdit(req.user)) throw forbidden();
  const school = schoolScope(req.user, 'c');
  if (!get(`SELECT id FROM courses c WHERE c.id = ? AND ${school.sql}`, req.params.id, ...school.params)) {
    throw notFound('Cours introuvable.');
  }
  const data = parseBody(schema.partial(), req.body);
  const map = {
    title: 'title', subject: 'subject', level: 'level', teacherId: 'teacher_id', status: 'status',
    lessonsCount: 'lessons_count', durationHours: 'duration_hours', description: 'description',
    color: 'color',
  };
  const fields = [];
  const params = [];
  for (const [key, column] of Object.entries(map)) {
    if (data[key] !== undefined) {
      fields.push(`${column} = ?`);
      params.push(key === 'teacherId' ? data[key] || null : data[key] ?? null);
    }
  }
  if (!fields.length) throw badRequest('Aucune modification fournie.');
  fields.push('updated_at = ?');
  params.push(now(), req.params.id);
  run(`UPDATE courses SET ${fields.join(', ')} WHERE id = ?`, ...params);
  res.json({ course: get('SELECT * FROM courses WHERE id = ?', req.params.id) });
}));

router.delete('/:id', asyncHandler(async (req, res) => {
  if (!canEdit(req.user)) throw forbidden();
  const school = schoolScope(req.user, 'c');
  if (!get(`SELECT id FROM courses c WHERE c.id = ? AND ${school.sql}`, req.params.id, ...school.params)) {
    throw notFound('Cours introuvable.');
  }
  run('DELETE FROM courses WHERE id = ?', req.params.id);
  run("DELETE FROM school_media WHERE school_id = ? AND owner_kind = 'course' AND owner_id = ?", schoolIdOf(req.user), req.params.id);
  res.json({ ok: true });
}));

/* --------------------------- Programme détaillé --------------------------- */

const lessonTitleSchema = z.string().min(2, 'Titre de la leçon requis.').max(140);
const lessonKindSchema = z.enum(['chapitre', 'lecon', 'exercice', 'quiz', 'ressource', 'live']);
const lessonDurationSchema = z.coerce.number().int().min(0).max(600);
const lessonStatusSchema = z.enum(['publie', 'brouillon']);
const lessonResourceUrlSchema = z.string().max(400)
  .refine((value) => !value || Boolean(safeResourceUrl(value)), 'Utilisez un lien HTTPS valide.').nullable();
const lessonLiveAtSchema = z.string().max(40)
  .refine((value) => !value || (Number.isFinite(Date.parse(value)) && /(?:Z|[+-]\d{2}:\d{2})$/.test(value)), 'Date de séance invalide.').nullable();
const lessonSummarySchema = z.string().max(600).nullable();
const lessonPositionSchema = z.coerce.number().int().min(0).max(500);

const lessonSchema = z.object({
  title: lessonTitleSchema,
  kind: lessonKindSchema.default('lecon'),
  durationMinutes: lessonDurationSchema.default(60),
  status: lessonStatusSchema.default('publie'),
  resourceUrl: lessonResourceUrlSchema.optional(),
  meetingUrl: lessonResourceUrlSchema.optional(),
  liveAt: lessonLiveAtSchema.optional(),
  summary: lessonSummarySchema.optional(),
  position: lessonPositionSchema.optional(),
});

const lessonUpdateSchema = z.object({
  title: lessonTitleSchema.optional(),
  kind: lessonKindSchema.optional(),
  durationMinutes: lessonDurationSchema.optional(),
  status: lessonStatusSchema.optional(),
  resourceUrl: lessonResourceUrlSchema.optional(),
  meetingUrl: lessonResourceUrlSchema.optional(),
  liveAt: lessonLiveAtSchema.optional(),
  summary: lessonSummarySchema.optional(),
  position: lessonPositionSchema.optional(),
});

function safeResourceUrl(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

function safeLiveAt(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

const lessonPublic = (row) => ({
  id: row.id,
  title: row.title,
  kind: row.kind,
  durationMinutes: Number(row.duration_minutes) || 0,
  status: row.status,
  resourceUrl: safeResourceUrl(row.resource_url),
  meetingUrl: safeResourceUrl(row.meeting_url),
  liveAt: safeLiveAt(row.live_at),
  summary: row.summary,
  position: Number(row.position) || 0,
});

/** Recalcule le nombre de leçons et la durée affichés sur la carte du cours. */
function refreshCourseTotals(courseId) {
  const totals = get(
    `SELECT COUNT(*) AS count, COALESCE(SUM(duration_minutes), 0) AS minutes
       FROM course_lessons WHERE course_id = ?`,
    courseId,
  );
  const count = Number(totals?.count) || 0;
  const minutes = Number(totals?.minutes) || 0;
  if (count === 0) return;
  run(
    'UPDATE courses SET lessons_count = ?, duration_hours = ?, updated_at = ? WHERE id = ?',
    count, Math.max(1, Math.round(minutes / 60)), now(), courseId,
  );
}

/** Détail d'un cours : informations, enseignant et programme. */
router.get('/:id', asyncHandler(async (req, res) => {
  const school = schoolScope(req.user, 'c');
  const reader = readerScope(req.user, 'c');
  const course = get(
    `SELECT c.*, t.first_name || ' ' || t.last_name AS teacher_name
       FROM courses c LEFT JOIN teachers t ON t.id = c.teacher_id AND t.school_id = c.school_id
      WHERE c.id = ? AND ${school.sql} AND ${reader.sql}`,
    req.params.id, ...school.params, ...reader.params,
  );
  if (!course) throw notFound('Cours introuvable.');
  if (req.user.role === 'parent') {
    const eligibleLevels = parentCourseLevels(req.user, schoolIdOf(req.user));
    if (!eligibleLevels?.has(String(course.level ?? '').trim().toLocaleLowerCase())) {
      throw notFound('Cours introuvable.');
    }
  }

  const lessons = all(
    `SELECT * FROM course_lessons WHERE course_id = ?${req.user.role === 'parent' ? " AND status = 'publie'" : ''} ORDER BY position, rowid`,
    course.id,
  ).map(lessonPublic);

  res.json({
    course: {
      id: course.id,
      title: course.title,
      subject: course.subject,
      level: course.level,
      teacherId: course.teacher_id,
      teacherName: course.teacher_name ?? null,
      status: course.status,
      lessonsCount: req.user.role === 'parent' ? lessons.length : Number(course.lessons_count) || 0,
      durationHours: req.user.role === 'parent' ? Math.round(lessons.reduce((sum, item) => sum + item.durationMinutes, 0) / 6) / 10 : Number(course.duration_hours) || 0,
      enrolledCount: req.user.role === 'parent' ? 0 : Number(course.enrolled_count) || 0,
      description: course.description,
      color: course.color,
      createdAt: course.created_at,
      updatedAt: course.updated_at,
      ...mediaOf({ ownerKind: 'course', ownerId: course.id, schoolId: course.school_id, basePath: COURSE_MEDIA_BASE }),
    },
    lessons,
    canManage: canEdit(req.user),
    totals: {
      lessons: lessons.length,
      minutes: lessons.reduce((sum, lesson) => sum + lesson.durationMinutes, 0),
      publies: lessons.filter((lesson) => lesson.status === 'publie').length,
    },
  });
}));

// Couverture et supports d'un cours en ligne.
function courseInSchool(req) {
  const school = schoolScope(req.user, 'c');
  const course = get(`SELECT c.id, c.school_id FROM courses c WHERE c.id = ? AND ${school.sql}`, req.params.id, ...school.params);
  if (!course) throw notFound('Cours introuvable.');
  return course;
}

router.post('/:id/media', asyncHandler(async (req, res) => {
  if (!canEdit(req.user)) throw forbidden();
  const course = courseInSchool(req);
  const upload = parseMediaUpload(req.body);
  saveMedia({ ownerKind: 'course', ownerId: course.id, schoolId: course.school_id, userId: req.user.id, upload });
  res.status(201).json(mediaOf({ ownerKind: 'course', ownerId: course.id, schoolId: course.school_id, basePath: COURSE_MEDIA_BASE }));
}));

router.delete('/:id/media/:mediaId', asyncHandler(async (req, res) => {
  if (!canEdit(req.user)) throw forbidden();
  const course = courseInSchool(req);
  removeMedia({ ownerKind: 'course', ownerId: course.id, schoolId: course.school_id, mediaId: req.params.mediaId });
  res.json(mediaOf({ ownerKind: 'course', ownerId: course.id, schoolId: course.school_id, basePath: COURSE_MEDIA_BASE }));
}));

// Lecture : mêmes règles que le détail du cours (parents : cours publiés du niveau de leurs enfants).
router.get('/:id/media/:mediaId', asyncHandler(async (req, res) => {
  const school = schoolScope(req.user, 'c');
  const reader = readerScope(req.user, 'c');
  const course = get(`SELECT c.id, c.level, c.school_id FROM courses c WHERE c.id = ? AND ${school.sql} AND ${reader.sql}`,
    req.params.id, ...school.params, ...reader.params);
  if (!course) throw notFound('Cours introuvable.');
  if (req.user.role === 'parent') {
    const eligibleLevels = parentCourseLevels(req.user, schoolIdOf(req.user));
    if (!eligibleLevels?.has(String(course.level ?? '').trim().toLocaleLowerCase())) throw notFound('Cours introuvable.');
  }
  const row = mediaRow({ ownerKind: 'course', ownerId: course.id, schoolId: course.school_id, mediaId: req.params.mediaId });
  if (!row) throw notFound('Fichier introuvable.');
  sendMedia(res, row);
}));

router.post('/:id/lessons', asyncHandler(async (req, res) => {
  if (!canEdit(req.user)) throw forbidden();
  const school = schoolScope(req.user, 'c');
  const course = get(`SELECT c.id, c.title FROM courses c WHERE c.id = ? AND ${school.sql}`,
    req.params.id, ...school.params);
  if (!course) throw notFound('Cours introuvable.');
  const data = parseBody(lessonSchema, req.body);
  if (data.kind === 'live' && (!data.liveAt || !data.meetingUrl)) {
    throw badRequest('Une séance en direct doit avoir une date et un lien HTTPS.');
  }
  const max = get('SELECT COALESCE(MAX(position), 0) AS last FROM course_lessons WHERE course_id = ?', course.id);
  const position = (Number(max?.last) || 0) + 1;
  const id = uid('les');
  const ts = now();
  run(
    `INSERT INTO course_lessons (id, course_id, school_id, title, kind, duration_minutes, position,
       status, resource_url, summary, live_at, meeting_url, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, course.id, schoolIdOf(req.user), data.title, data.kind, data.durationMinutes, position,
    data.status, data.resourceUrl ?? null, data.summary ?? null,
    data.kind === 'live' ? safeLiveAt(data.liveAt) : null,
    data.kind === 'live' ? safeResourceUrl(data.meetingUrl) : null,
    ts, ts,
  );
  refreshCourseTotals(course.id);
  recordAudit({
    req, action: 'cours.lecon_creee', entity: 'course_lesson', entityId: id,
    after: { cours: course.title, titre: data.title, type: data.kind, duree: data.durationMinutes },
  });
  const lesson = get('SELECT * FROM course_lessons WHERE id = ?', id);
  const updated = get('SELECT lessons_count, duration_hours FROM courses WHERE id = ?', course.id);
  res.status(201).json({
    lesson: lessonPublic(lesson),
    course: { lessonsCount: Number(updated?.lessons_count) || 0, durationHours: Number(updated?.duration_hours) || 0 },
  });
}));

router.patch('/:id/lessons/:lessonId', asyncHandler(async (req, res) => {
  if (!canEdit(req.user)) throw forbidden();
  const school = schoolScope(req.user, 'c');
  const course = get(`SELECT c.id FROM courses c WHERE c.id = ? AND ${school.sql}`,
    req.params.id, ...school.params);
  if (!course) throw notFound('Cours introuvable.');
  const existing = get('SELECT * FROM course_lessons WHERE id = ? AND course_id = ?', req.params.lessonId, course.id);
  if (!existing) throw notFound('Leçon introuvable.');
  const data = parseBody(lessonUpdateSchema, req.body);
  const nextKind = data.kind ?? existing.kind;
  const nextLiveAt = data.liveAt === undefined ? safeLiveAt(existing.live_at) : safeLiveAt(data.liveAt);
  const nextMeetingUrl = data.meetingUrl === undefined ? safeResourceUrl(existing.meeting_url) : safeResourceUrl(data.meetingUrl);
  if (nextKind === 'live' && (!nextLiveAt || !nextMeetingUrl)) {
    throw badRequest('Une séance en direct doit avoir une date et un lien HTTPS.');
  }
  const map = {
    title: 'title', kind: 'kind', durationMinutes: 'duration_minutes', status: 'status',
    resourceUrl: 'resource_url', summary: 'summary',
  };
  const fields = [];
  const params = [];
  for (const [key, column] of Object.entries(map)) {
    if (data[key] !== undefined) { fields.push(`${column} = ?`); params.push(data[key] ?? null); }
  }
  if (nextKind === 'live') {
    if (data.liveAt !== undefined) { fields.push('live_at = ?'); params.push(nextLiveAt); }
    if (data.meetingUrl !== undefined) { fields.push('meeting_url = ?'); params.push(nextMeetingUrl); }
  } else if (existing.kind === 'live' || data.liveAt !== undefined || data.meetingUrl !== undefined) {
    fields.push('live_at = NULL', 'meeting_url = NULL');
  }
  if (data.position !== undefined) { fields.push('position = ?'); params.push(Number(data.position) || 0); }
  if (!fields.length) throw badRequest('Aucune modification fournie.');
  fields.push('updated_at = ?');
  params.push(now(), existing.id);
  run(`UPDATE course_lessons SET ${fields.join(', ')} WHERE id = ?`, ...params);
  refreshCourseTotals(course.id);
  recordAudit({
    req, action: 'cours.lecon_modifiee', entity: 'course_lesson', entityId: existing.id,
    before: { titre: existing.title, duree: existing.duration_minutes, statut: existing.status },
    after: { titre: data.title ?? existing.title, duree: data.durationMinutes ?? existing.duration_minutes },
  });
  const lesson = get('SELECT * FROM course_lessons WHERE id = ?', existing.id);
  res.json({ lesson: lessonPublic(lesson) });
}));

router.delete('/:id/lessons/:lessonId', asyncHandler(async (req, res) => {
  if (!canEdit(req.user)) throw forbidden();
  const school = schoolScope(req.user, 'c');
  const course = get(`SELECT c.id FROM courses c WHERE c.id = ? AND ${school.sql}`,
    req.params.id, ...school.params);
  if (!course) throw notFound('Cours introuvable.');
  const existing = get('SELECT * FROM course_lessons WHERE id = ? AND course_id = ?', req.params.lessonId, course.id);
  if (!existing) throw notFound('Leçon introuvable.');
  run('DELETE FROM course_lessons WHERE id = ?', existing.id);
  const remaining = get('SELECT COUNT(*) AS c FROM course_lessons WHERE course_id = ?', course.id);
  if ((Number(remaining?.c) || 0) === 0) {
    run('UPDATE courses SET lessons_count = 0, duration_hours = 0, updated_at = ? WHERE id = ?', now(), course.id);
  } else {
    refreshCourseTotals(course.id);
  }
  recordAudit({
    req, action: 'cours.lecon_supprimee', entity: 'course_lesson', entityId: existing.id,
    before: { titre: existing.title, duree: existing.duration_minutes },
  });
  res.json({ ok: true });
}));

/** Publication / dépublication rapide (optimiste côté interface). */
router.post('/:id/publish', asyncHandler(async (req, res) => {
  if (!canEdit(req.user)) throw forbidden();
  const school = schoolScope(req.user, 'c');
  const course = get(`SELECT c.* FROM courses c WHERE c.id = ? AND ${school.sql}`,
    req.params.id, ...school.params);
  if (!course) throw notFound('Cours introuvable.');
  const data = parseBody(z.object({ status: z.enum(['publie', 'brouillon', 'archive']).optional() }), req.body ?? {});
  const next = data.status ?? (course.status === 'publie' ? 'brouillon' : 'publie');
  if (next === course.status) throw conflict('Le cours est déjà dans cet état.');
  run('UPDATE courses SET status = ?, updated_at = ? WHERE id = ?', next, now(), course.id);
  recordAudit({
    req, action: 'cours.statut', entity: 'course', entityId: course.id,
    before: { statut: course.status }, after: { statut: next, titre: course.title },
  });
  if (next === 'publie') {
    const owner = course.teacher_id ? get('SELECT * FROM teachers WHERE id = ?', course.teacher_id) : null;
    void notifyCoursePublished({
      course: { title: course.title, subject: course.subject, level: course.level },
      teacher: owner, schoolId: schoolIdOf(req.user), excludeUserId: req.user.id,
    });
    void notifyClassParents({
      schoolId: schoolIdOf(req.user), level: course.level,
      kind: 'cours',
      title: `Nouveau cours en ligne : ${course.title}`,
      body: `Un cours de ${course.subject} (niveau ${course.level}) vient d'être publié : « ${course.title} ». `
        + 'Votre enfant peut le consulter dès maintenant depuis son espace.',
      link: '/app/apprendre',
    });
  }
  res.json({ course: { id: course.id, status: next } });
}));

export default router;
