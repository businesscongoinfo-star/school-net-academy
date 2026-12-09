import { Router } from 'express';
import { z } from 'zod';
import { all, get, run, now, uid } from '../db.js';
import { parseBody, asyncHandler, notFound, forbidden, badRequest, conflict, schoolScope, schoolIdOf } from '../helpers.js';
import { recordAudit } from '../audit.js';
import { notifyCoursePublished, notifyClassParents } from '../notify.js';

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

router.get('/', asyncHandler(async (req, res) => {
  const { search = '', status = '', level = '' } = req.query;
  const school = schoolScope(req.user, 'c');
  const filters = [school.sql];
  const params = [...school.params];
  const isTeacher = req.user.role === 'teacher';
  if (search) {
    filters.push('(c.title LIKE ? OR c.subject LIKE ?)');
    const q = `%${search}%`;
    params.push(q, q);
  }
  if (status) { filters.push('c.status = ?'); params.push(status); }
  if (level) { filters.push('c.level = ?'); params.push(level); }

  const items = all(
    `SELECT c.id, c.title, c.subject, c.level, c.teacher_id AS teacherId, c.status,
            c.lessons_count AS lessonsCount, c.duration_hours AS durationHours,
            c.enrolled_count AS enrolledCount, c.description, c.color, c.created_at AS createdAt,
            c.updated_at AS updatedAt,
            t.first_name || ' ' || t.last_name AS teacherName,
            (SELECT COUNT(*) FROM course_lessons l WHERE l.course_id = c.id) AS outlineCount,
            (SELECT COALESCE(SUM(l.duration_minutes), 0) FROM course_lessons l WHERE l.course_id = c.id) AS outlineMinutes
       FROM courses c LEFT JOIN teachers t ON t.id = c.teacher_id
      WHERE ${filters.join(' AND ')}
      ORDER BY c.updated_at DESC`,
    ...params,
  ).map((course) => ({
    ...course,
    /** Nombre de leçons saisies dans le programme détaillé (0 = non renseigné). */
    outlineCount: Number(course.outlineCount) || 0,
    outlineMinutes: Number(course.outlineMinutes) || 0,
    effectiveLessons: Number(course.outlineCount) || course.lessonsCount,
    effectiveHours: Number(course.outlineMinutes)
      ? Math.round((Number(course.outlineMinutes) / 60) * 10) / 10
      : course.durationHours,
  }));

  res.json({
    items,
    canManage: req.user.role === 'admin' || isTeacher,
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
  return user.role === 'admin' || user.role === 'teacher';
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
      link: '/app/cours',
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
  res.json({ ok: true });
}));

/* --------------------------- Programme détaillé --------------------------- */

const lessonSchema = z.object({
  title: z.string().min(2, 'Titre de la leçon requis.').max(140),
  kind: z.enum(['chapitre', 'lecon', 'exercice', 'quiz', 'ressource']).default('lecon'),
  durationMinutes: z.coerce.number().int().min(0).max(600).default(60),
  status: z.enum(['publie', 'brouillon']).default('publie'),
  resourceUrl: z.string().max(400).nullable().optional(),
  summary: z.string().max(600).nullable().optional(),
  position: z.coerce.number().int().min(0).max(500).optional(),
});

const lessonPublic = (row) => ({
  id: row.id,
  title: row.title,
  kind: row.kind,
  durationMinutes: Number(row.duration_minutes) || 0,
  status: row.status,
  resourceUrl: row.resource_url,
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
  const course = get(
    `SELECT c.*, t.first_name || ' ' || t.last_name AS teacher_name
       FROM courses c LEFT JOIN teachers t ON t.id = c.teacher_id
      WHERE c.id = ? AND ${school.sql}`,
    req.params.id, ...school.params,
  );
  if (!course) throw notFound('Cours introuvable.');

  const lessons = all(
    'SELECT * FROM course_lessons WHERE course_id = ? ORDER BY position, rowid',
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
      lessonsCount: Number(course.lessons_count) || 0,
      durationHours: Number(course.duration_hours) || 0,
      enrolledCount: Number(course.enrolled_count) || 0,
      description: course.description,
      color: course.color,
      createdAt: course.created_at,
      updatedAt: course.updated_at,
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

router.post('/:id/lessons', asyncHandler(async (req, res) => {
  if (!canEdit(req.user)) throw forbidden();
  const school = schoolScope(req.user, 'c');
  const course = get(`SELECT c.id, c.title FROM courses c WHERE c.id = ? AND ${school.sql}`,
    req.params.id, ...school.params);
  if (!course) throw notFound('Cours introuvable.');
  const data = parseBody(lessonSchema, req.body);
  const max = get('SELECT COALESCE(MAX(position), 0) AS last FROM course_lessons WHERE course_id = ?', course.id);
  const position = (Number(max?.last) || 0) + 1;
  const id = uid('les');
  const ts = now();
  run(
    `INSERT INTO course_lessons (id, course_id, school_id, title, kind, duration_minutes, position,
       status, resource_url, summary, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, course.id, schoolIdOf(req.user), data.title, data.kind, data.durationMinutes, position,
    data.status, data.resourceUrl ?? null, data.summary ?? null, ts, ts,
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
  const data = parseBody(lessonSchema.partial(), req.body);
  const map = {
    title: 'title', kind: 'kind', durationMinutes: 'duration_minutes', status: 'status',
    resourceUrl: 'resource_url', summary: 'summary',
  };
  const fields = [];
  const params = [];
  for (const [key, column] of Object.entries(map)) {
    if (data[key] !== undefined) { fields.push(`${column} = ?`); params.push(data[key] ?? null); }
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
      link: '/app/cours',
    });
  }
  res.json({ course: { id: course.id, status: next } });
}));

export default router;
