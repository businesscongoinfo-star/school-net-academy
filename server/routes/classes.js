import { Router } from 'express';
import { z } from 'zod';
import { all, get, run, now, uid } from '../db.js';
import { parseBody, asyncHandler, notFound, conflict, forbidden, badRequest, termNow, schoolScope, schoolIdOf } from '../helpers.js';
import { userCanAccessStaffModule, userHasStaffPermission } from '../roles.js';
import { enabledModuleCodesForUser } from '../modules.js';

const router = Router();

function classPermissions(user) {
  const services = enabledModuleCodesForUser(user);
  return {
    canViewStudents: userCanAccessStaffModule(user, 'students'),
    canViewStudentContacts: user?.role === 'admin' || userHasStaffPermission(user, 'students.manage'),
    canViewGrades: services.has('notes') && userCanAccessStaffModule(user, 'grades'),
    canViewFinance: userHasStaffPermission(user, 'finance.manage'),
  };
}

function requireClassReader(user) {
  if (!userCanAccessStaffModule(user, 'classes')) throw forbidden();
}

const schema = z.object({
  name: z.string().min(2, 'Nom de classe requis.').max(40),
  level: z.string().min(1, 'Niveau requis.').max(30),
  room: z.string().max(40).nullable().optional(),
  teacherId: z.string().nullable().optional(),
  capacity: z.coerce.number().int().min(1).max(120).default(40),
  tuitionFee: z.coerce.number().int().min(0).max(10_000_000).default(150000),
  schedule: z.string().max(60).nullable().optional(),
});

const LEVEL_ORDER = ["6ème", "5ème", "4ème", "3ème", "2nde", "1ère", "Terminale"];

router.get('/', asyncHandler(async (req, res) => {
  requireClassReader(req.user);
  const permissions = classPermissions(req.user);
  const school = schoolScope(req.user, 'c');
  const tuitionColumn = permissions.canViewFinance ? 'c.tuition_fee AS tuitionFee' : 'NULL AS tuitionFee';
  const studentCountColumn = permissions.canViewStudents
    ? "(SELECT COUNT(*) FROM students s WHERE s.class_id = c.id AND s.school_id = c.school_id AND s.status = 'actif') AS studentCount"
    : 'NULL AS studentCount';
  const collectedColumn = permissions.canViewFinance
    ? `(SELECT COALESCE(SUM(p.amount), 0) FROM payments p
         JOIN students s2 ON s2.id = p.student_id AND s2.school_id = p.school_id
        WHERE s2.class_id = c.id AND s2.school_id = c.school_id AND p.school_id = c.school_id AND p.status = 'paye') AS collected`
    : 'NULL AS collected';
  const averageColumn = permissions.canViewGrades
    ? `(SELECT ROUND(SUM(g.score * g.coefficient) * 1.0 / NULLIF(SUM(g.coefficient), 0), 2)
         FROM grades g JOIN students s3 ON s3.id = g.student_id AND s3.school_id = g.school_id
        WHERE s3.class_id = c.id AND s3.school_id = c.school_id AND g.school_id = c.school_id AND g.term = ?) AS average`
    : 'NULL AS average';
  const items = all(
    `SELECT c.id, c.name, c.level, c.room, c.teacher_id AS teacherId, c.capacity,
            ${tuitionColumn}, c.schedule, c.created_at AS createdAt,
            t.first_name || ' ' || t.last_name AS teacherName,
            ${studentCountColumn}, ${collectedColumn}, ${averageColumn}
       FROM classes c LEFT JOIN teachers t ON t.id = c.teacher_id AND t.school_id = c.school_id
      WHERE ${school.sql}
      ORDER BY c.name COLLATE NOCASE`,
    ...(permissions.canViewGrades ? [typeof req.query.term === 'string' && req.query.term ? req.query.term : termNow()] : []),
    ...school.params,
  );
  items.sort((a, b) => {
    const ai = LEVEL_ORDER.indexOf(a.level);
    const bi = LEVEL_ORDER.indexOf(b.level);
    return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi) || a.name.localeCompare(b.name);
  });
  res.json({
    items,
    permissions,
    stats: {
      total: items.length,
      students: permissions.canViewStudents ? items.reduce((sum, item) => sum + (Number(item.studentCount) || 0), 0) : null,
      places: permissions.canViewStudents
        ? items.reduce((sum, item) => sum + Math.max(0, item.capacity - (Number(item.studentCount) || 0)), 0)
        : null,
      collected: permissions.canViewFinance
        ? items.reduce((sum, item) => sum + (Number(item.collected) || 0), 0)
        : null,
    },
  });
}));

router.get('/:id', asyncHandler(async (req, res) => {
  requireClassReader(req.user);
  const permissions = classPermissions(req.user);
  const school = schoolScope(req.user, 'c');
  const tuitionColumn = permissions.canViewFinance ? 'c.tuition_fee AS tuitionFee' : 'NULL AS tuitionFee';
  const cls = get(
    `SELECT c.id, c.name, c.level, c.room, c.teacher_id AS teacherId, c.capacity, c.school_id AS schoolId,
            ${tuitionColumn}, c.schedule,
            t.first_name || ' ' || t.last_name AS teacherName
       FROM classes c LEFT JOIN teachers t ON t.id = c.teacher_id AND t.school_id = c.school_id
      WHERE c.id = ? AND ${school.sql}`,
    req.params.id, ...school.params,
  );
  if (!cls) throw notFound('Classe introuvable.');
  const studentSchool = schoolScope(req.user, 's');
  const contactColumns = permissions.canViewStudentContacts
    ? 's.guardian_name AS guardianName, s.guardian_phone AS guardianPhone'
    : 'NULL AS guardianName, NULL AS guardianPhone';
  const students = permissions.canViewStudents ? all(
    `SELECT s.id, s.matricule, s.first_name AS firstName, s.last_name AS lastName, s.status,
            ${contactColumns}
       FROM students s WHERE s.class_id = ? AND s.school_id = ? AND ${studentSchool.sql}
      ORDER BY s.last_name COLLATE NOCASE`,
    cls.id, cls.schoolId, ...studentSchool.params,
  ) : [];
  res.json({
    class: {
      ...cls,
      studentCount: permissions.canViewStudents ? students.filter((student) => student.status === 'actif').length : null,
    },
    students,
    permissions,
  });
}));

router.post('/', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden();
  const data = parseBody(schema, req.body);
  if (data.teacherId && !get(`SELECT id FROM teachers t WHERE t.id = ? AND ${schoolScope(req.user, 't').sql}`,
    data.teacherId, ...schoolScope(req.user, 't').params)) throw badRequest('Enseignant introuvable.');
  const schoolId = schoolIdOf(req.user);
  const id = uid('cls');
  const ts = now();
  run(
    `INSERT INTO classes (id, name, level, room, teacher_id, capacity, tuition_fee, schedule, school_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, data.name, data.level, data.room ?? null, data.teacherId || null, data.capacity, data.tuitionFee,
    data.schedule ?? null, schoolId, ts, ts,
  );
  res.status(201).json({ class: get('SELECT * FROM classes WHERE id = ? AND school_id = ?', id, schoolId) });
}));

router.patch('/:id', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden();
  const school = schoolScope(req.user, 'c');
  if (!get(`SELECT id FROM classes c WHERE c.id = ? AND ${school.sql}`, req.params.id, ...school.params)) {
    throw notFound('Classe introuvable.');
  }
  const data = parseBody(schema.partial(), req.body);
  if (data.teacherId && !get(`SELECT id FROM teachers t WHERE t.id = ? AND ${schoolScope(req.user, 't').sql}`,
    data.teacherId, ...schoolScope(req.user, 't').params)) throw badRequest('Enseignant introuvable.');
  const map = {
    name: 'name', level: 'level', room: 'room', teacherId: 'teacher_id', capacity: 'capacity',
    tuitionFee: 'tuition_fee', schedule: 'schedule',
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
  params.push(now(), req.params.id, schoolIdOf(req.user));
  run(`UPDATE classes SET ${fields.join(', ')} WHERE id = ? AND school_id = ?`, ...params);
  res.json({ class: get('SELECT * FROM classes WHERE id = ? AND school_id = ?', req.params.id, schoolIdOf(req.user)) });
}));

router.delete('/:id', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden();
  const school = schoolScope(req.user, 'c');
  if (!get(`SELECT id FROM classes c WHERE c.id = ? AND ${school.sql}`, req.params.id, ...school.params)) {
    throw notFound('Classe introuvable.');
  }
  const schoolId = schoolIdOf(req.user);
  const count = get("SELECT COUNT(*) AS c FROM students WHERE class_id = ? AND school_id = ? AND status = 'actif'",
    req.params.id, schoolId).c;
  if (count > 0) throw conflict(`Cette classe accueille encore ${count} élève(s). Réaffectez-les avant de la supprimer.`);
  run('DELETE FROM classes WHERE id = ? AND school_id = ?', req.params.id, schoolId);
  res.json({ ok: true });
}));

export default router;
