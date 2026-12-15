import { Router } from 'express';
import { z } from 'zod';
import { all, get, run, now, uid, db } from '../db.js';
import { parseBody, asyncHandler, forbidden, badRequest, notFound, conflict, schoolScope, schoolIdOf } from '../helpers.js';
import {
  findClientMutation, clientMutationId as normalizeClientMutationId,
  saveClientMutation, savedMutationResponse,
} from '../clientMutations.js';
import { notifyAttendance, notifyStudent } from '../notify.js';

const router = Router();

const STATUSES = ['present', 'absent', 'retard', 'excuse'];
const today = () => new Date().toISOString().slice(0, 10);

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

router.get('/', asyncHandler(async (req, res) => {
  if (req.user.role === 'parent') throw forbidden();
  const { date = today(), classId = '', programId = '', session = '', status = '' } = req.query;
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
  if (req.user.role === 'parent') throw forbidden();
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
    if (prior) return replayAttendanceMutation(prior, operation, res);
  }

  const school = schoolScope(req.user);
  const session = data.session || 'Journée';
  const ts = now();
  let item;
  let previousStatus = null;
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
      const existing = get(
        'SELECT id, status FROM attendance WHERE student_id = ? AND date = ? AND COALESCE(session, ?) = ?',
        data.studentId, data.date, session, session,
      );
      previousStatus = existing?.status ?? null;

      if (existing) {
        run('UPDATE attendance SET status = ?, note = ?, updated_at = ? WHERE id = ?',
          data.status, data.note ?? null, ts, existing.id);
      } else {
        run(
          `INSERT INTO attendance (id, student_id, class_id, program_id, date, session, status, note,
             school_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          uid('att'), data.studentId, student.class_id, student.program_id, data.date, session,
          data.status, data.note ?? null, schoolId, ts, ts,
        );
      }

      item = get(`${baseSelect} WHERE a.student_id = ? AND a.date = ? AND COALESCE(a.session, ?) = ?`,
        data.studentId, data.date, session, session);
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

  if (replayRecord) return replayAttendanceMutation(replayRecord, operation, res);
  if (['absent', 'retard'].includes(data.status) && data.status !== previousStatus) {
    void notifyAttendance({
      studentId, status: data.status, date: data.date, session, schoolId,
    });
  }
  res.json({ item });
}));

/** Pointage en masse (« tout le monde présent »). */
router.post('/bulk', asyncHandler(async (req, res) => {
  if (req.user.role === 'parent') throw forbidden();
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
    if (prior) return replayAttendanceMutation(prior, operation, res);
  }

  const session = data.session || 'Journée';
  const ts = now();
  const school = schoolScope(req.user);
  const studentIds = [...new Set(data.studentIds)];
  let updated = 0;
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
        const existing = get(
          'SELECT id, status FROM attendance WHERE student_id = ? AND date = ? AND COALESCE(session, ?) = ?',
          studentId, data.date, session, session,
        );
        const previousStatus = existing?.status ?? null;
        if (existing) {
          run('UPDATE attendance SET status = ?, updated_at = ? WHERE id = ?', data.status, ts, existing.id);
        } else {
          run(
            `INSERT INTO attendance (id, student_id, class_id, program_id, date, session, status, note,
               school_id, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
            uid('att'), studentId, student.class_id, student.program_id, data.date, session, data.status,
            schoolId, ts, ts,
          );
        }
        updated += 1;
        if (['absent', 'retard'].includes(data.status) && data.status !== previousStatus) {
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

  if (replayRecord) return replayAttendanceMutation(replayRecord, operation, res);
  if (toNotify.length) {
    void (async () => {
      for (let i = 0; i < toNotify.length; i += 8) {
        const batch = toNotify.slice(i, i + 8);
        await Promise.all(batch.map((studentId) => notifyAttendance({
          studentId, status: data.status, date: data.date, session, schoolId,
        })));
      }
    })().catch(() => {});
  }
  res.json(responseBody);
}));

router.patch('/:id', asyncHandler(async (req, res) => {
  if (req.user.role === 'parent') throw forbidden();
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
  const item = get(`${baseSelect} WHERE a.id = ?`, req.params.id);
  if (data.status !== undefined && before && data.status !== before.status && item) {
    const labels = { present: 'présent(e)', absent: 'absent(e)', retard: 'en retard', excuse: 'excusé(e)' };
    void notifyStudent(before.studentId, {
      kind: 'presence',
      title: `Présence corrigée : ${labels[data.status] ?? data.status}`,
      body: `Le pointage du ${item.date} (${item.session ?? 'Journée'}) est désormais : ${labels[data.status] ?? data.status}.`,
      link: '/app/mes-enfants',
    });
  }
  res.json({ item });
}));

router.delete('/:id', asyncHandler(async (req, res) => {
  if (req.user.role === 'parent') throw forbidden();
  const school = schoolScope(req.user, 'a');
  if (!get(`SELECT id FROM attendance a WHERE a.id = ? AND ${school.sql}`, req.params.id, ...school.params)) {
    throw notFound('Pointage introuvable.');
  }
  run('DELETE FROM attendance WHERE id = ?', req.params.id);
  res.json({ ok: true });
}));

export default router;
