import { Router } from 'express';
import { z } from 'zod';
import { all, db, get, run, now, uid } from '../db.js';
import {
  parseBody, asyncHandler, notFound, forbidden, badRequest, schoolIdOf, requireSchool,
} from '../helpers.js';
import { recordAudit } from '../audit.js';
import { studentIdentity } from '../studentPortal.js';
import {
  CATEGORIES, CATEGORY_IDS, CATEGORY_LABEL, threadVisibleTo, notifyThreadMessage, unreadThreads, schoolDesk,
} from '../messaging.js';

/**
 * Messagerie de l'école.
 *
 * Une famille écrit à l'école (support, scolarité, sécurité, santé, paiement) ;
 * la direction et les enseignants répondent depuis leur espace. Chaque message
 * prévient l'autre partie : e-mail + SMS pour la famille, in-app + e-mail pour
 * l'équipe.
 *
 * Cloisonnement : un parent ne voit que ses propres fils (jamais ceux d'une
 * autre famille, même établissement) ; l'école ne voit que les fils de son
 * établissement. Une tentative hors périmètre renvoie 404, pour ne rien révéler.
 */
const router = Router();

const threadRow = (row) => ({
  id: row.id,
  subject: row.subject,
  category: row.category,
  categoryLabel: CATEGORY_LABEL[row.category] ?? row.category,
  status: row.status,
  studentId: row.student_id,
  studentName: row.student_name ?? null,
  createdBy: row.created_by,
  createdByName: row.created_by_name,
  createdByRole: row.created_by_role,
  lastMessageAt: row.last_message_at,
  lastMessagePreview: row.last_message_preview,
  lastAuthorRole: row.last_author_role,
  staffUnread: row.staff_unread ?? 0,
  parentUnread: row.parent_unread ?? 0,
  createdAt: row.created_at,
  messageCount: row.message_count ?? 0,
});

const STUDENT_NAME = `(SELECT TRIM(COALESCE(s.first_name, '') || ' ' || COALESCE(s.last_name, '')) FROM students s WHERE s.id = t.student_id)`;

function loadThread(id, user) {
  const thread = get(
    `SELECT t.*, ${STUDENT_NAME} AS student_name FROM message_threads t WHERE t.id = ?`,
    id,
  );
  if (!thread || !threadVisibleTo(thread, user)) throw notFound('Conversation introuvable.');
  return thread;
}

const messagesOf = (threadId) => all(
  'SELECT * FROM message_thread_messages WHERE thread_id = ? ORDER BY created_at ASC',
  threadId,
).map((row) => ({
  id: row.id,
  body: row.body,
  authorId: row.author_id,
  authorName: row.author_name,
  authorRole: row.author_role,
  mine: false,
  createdAt: row.created_at,
}));

/** GET /api/messages — les conversations visibles pour l'utilisateur. */
router.get('/', asyncHandler(async (req, res) => {
  const schoolId = schoolIdOf(req.user);
  const isParent = req.user.role === 'parent';
  const isStudent = req.user.role === 'student';
  const isFamily = isParent || isStudent;
  const student = isStudent ? studentIdentity(db, req.user.id) : null;
  if (isStudent && !student) throw forbidden();
  const filters = [];
  const params = [];
  if (isStudent) {
    filters.push("t.tenant_id = ? AND t.student_id = ? AND t.created_by_role = 'student' AND t.created_by = ?");
    params.push(student.school_id, student.id, req.user.id);
  } else if (isParent) {
    filters.push(`t.tenant_id = ? AND ((t.student_id IS NULL AND t.created_by = ?) OR (t.created_by_role <> 'student' AND t.student_id IN (
      SELECT s.id FROM students s WHERE s.guardian_user_id = ? AND s.school_id = ?)))`);
    params.push(schoolId ?? '', req.user.id, req.user.id, schoolId ?? '');
  } else {
    filters.push('t.tenant_id = ?');
    params.push(schoolId ?? '');
  }
  const { category = '', status = '' } = req.query;
  if (typeof category === 'string' && CATEGORY_IDS.includes(category)) {
    filters.push('t.category = ?');
    params.push(category);
  }
  if (typeof status === 'string' && ['ouvert', 'ferme'].includes(status)) {
    filters.push('t.status = ?');
    params.push(status);
  }

  const rows = all(
    `SELECT t.*, ${STUDENT_NAME} AS student_name,
            (SELECT COUNT(*) FROM message_thread_messages m WHERE m.thread_id = t.id) AS message_count
       FROM message_threads t
      WHERE ${filters.join(' AND ')}
      ORDER BY COALESCE(t.last_message_at, t.created_at) DESC
      LIMIT 120`,
    ...params,
  );
  const items = rows.map(threadRow);
  const children = isParent
    ? all(
      `SELECT s.id, TRIM(COALESCE(s.first_name, '') || ' ' || COALESCE(s.last_name, '')) AS name,
              c.name AS className
         FROM students s LEFT JOIN classes c ON c.id = s.class_id
        WHERE s.guardian_user_id = ? AND s.school_id = ?
        ORDER BY s.last_name, s.first_name`,
      req.user.id, schoolId ?? '',
    ).map((row) => ({ id: row.id, name: row.name, className: row.className }))
    : [];
  res.json({
    items,
    children,
    categories: CATEGORIES,
    unread: unreadThreads(req.user),
    mine: isFamily,
    desk: isFamily && schoolId ? schoolDesk(schoolId) : [],
    stats: {
      total: items.length,
      ouverts: items.filter((item) => item.status === 'ouvert').length,
      nonLus: items.filter((item) => (isFamily ? item.parentUnread : item.staffUnread) > 0).length,
      securite: items.filter((item) => item.category === 'securite').length,
    },
  });
}));

const createSchema = z.object({
  subject: z.string().min(4, 'Indiquez un objet (4 caractères minimum).').max(160),
  category: z.enum(CATEGORY_IDS).default('support'),
  body: z.string().min(5, 'Écrivez votre message.').max(4000),
  studentId: z.string().max(60).nullable().optional(),
  priority: z.enum(['normale', 'haute', 'urgente']).default('normale'),
});

/** POST /api/messages — ouvrir une conversation (parent ou école). */
router.post('/', asyncHandler(async (req, res) => {
  const data = parseBody(createSchema, req.body);
  const schoolId = requireSchool(req.user) ?? schoolIdOf(req.user);
  if (!schoolId) throw badRequest('Aucun établissement rattaché à votre compte.');
  const isParent = req.user.role === 'parent';
  const isStudent = req.user.role === 'student';
  const isFamily = isParent || isStudent;

  let studentId = data.studentId || null;
  if (isStudent) {
    const student = studentIdentity(db, req.user.id);
    if (!student || (studentId && studentId !== student.id)) throw notFound('Étudiant introuvable.');
    studentId = student.id;
  }
  if (isParent && studentId) {
    const owned = get(
      "SELECT id FROM students WHERE id = ? AND guardian_user_id = ? AND school_id = ?",
      studentId, req.user.id, schoolId,
    );
    if (!owned) throw notFound('Élève introuvable.');
  }
  if (isParent && !studentId) {
    // Un parent sans élève précis : le fil reste rattaché au premier enfant
    // qu'il suit, ce qui permet à l'école de répondre à la bonne famille.
    const first = get(
      "SELECT id FROM students WHERE guardian_user_id = ? AND school_id = ? ORDER BY last_name LIMIT 1",
      req.user.id, schoolId,
    );
    studentId = first?.id ?? null;
  }

  if (!isParent && studentId && !get('SELECT id FROM students WHERE id = ? AND school_id = ?', studentId, schoolId)) throw notFound('Élève introuvable.');

  const id = uid('thr');
  const ts = now();
  const body = data.body.trim();
  run(
    `INSERT INTO message_threads (id, tenant_id, subject, category, status, student_id, created_by,
       created_by_role, created_by_name, last_message_at, last_message_preview, last_author_role,
       staff_unread, parent_unread, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'ouvert', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, schoolId, data.subject.trim(), data.category, studentId, req.user.id, req.user.role,
    req.user.name ?? null, ts, body.slice(0, 160), req.user.role,
    isFamily ? 1 : 0, isFamily ? 0 : 1, ts, ts,
  );
  run(
    `INSERT INTO message_thread_messages (id, thread_id, tenant_id, author_id, author_name, author_role, body, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    uid('msg'), id, schoolId, req.user.id, req.user.name ?? null, req.user.role, body, ts,
  );

  const thread = get('SELECT * FROM message_threads WHERE id = ?', id);
  await notifyThreadMessage({
    thread, message: { author_id: req.user.id, author_name: req.user.name, body },
    from: isStudent ? 'student' : isParent ? 'parent' : 'staff', schoolId,
  });
  recordAudit({
    req, action: 'message.ouverture', entity: 'message_thread', entityId: id,
    after: { subject: data.subject.trim(), category: data.category, studentId },
  });
  res.status(201).json({ thread: threadRow({ ...thread, message_count: 1 }) });
}));

/** GET /api/messages/:id — la conversation et ses messages (marque comme lu). */
router.get('/:id', asyncHandler(async (req, res) => {
  const thread = loadThread(req.params.id, req.user);
  const isParent = req.user.role === 'parent';
  const isFamily = isParent || req.user.role === 'student';
  const field = isFamily ? 'parent_unread' : 'staff_unread';
  if ((thread[field] ?? 0) > 0) {
    run(`UPDATE message_threads SET ${field} = 0 WHERE id = ?`, thread.id);
  }
  const messages = messagesOf(thread.id).map((message) => ({ ...message, mine: message.authorId === req.user.id }));
  res.json({
    thread: threadRow(thread),
    messages,
    canReply: thread.status === 'ouvert',
    canClose: !isFamily && thread.status === 'ouvert',
    categories: CATEGORIES,
  });
}));

const replySchema = z.object({ body: z.string().min(1, 'Message vide.').max(4000) });

/** POST /api/messages/:id/messages — répondre dans la conversation. */
router.post('/:id/messages', asyncHandler(async (req, res) => {
  const thread = loadThread(req.params.id, req.user);
  if (thread.status !== 'ouvert') throw badRequest('Cette conversation est close. Ouvrez-en une nouvelle.');
  const data = parseBody(replySchema, req.body);
  const isParent = req.user.role === 'parent';
  const isStudent = req.user.role === 'student';
  const isFamily = isParent || isStudent;
  const ts = now();
  const body = data.body.trim();
  run(
    `INSERT INTO message_thread_messages (id, thread_id, tenant_id, author_id, author_name, author_role, body, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    uid('msg'), thread.id, thread.tenant_id, req.user.id, req.user.name ?? null, req.user.role, body, ts,
  );
  run(
    `UPDATE message_threads
        SET last_message_at = ?, last_message_preview = ?, last_author_role = ?,
            staff_unread = ?, parent_unread = ?, updated_at = ?
      WHERE id = ?`,
    ts, body.slice(0, 160), req.user.role,
    isFamily ? (thread.staff_unread ?? 0) + 1 : 0,
    isFamily ? 0 : (thread.parent_unread ?? 0) + 1,
    ts, thread.id,
  );

  await notifyThreadMessage({
    thread, message: { author_id: req.user.id, author_name: req.user.name, body },
    from: isStudent ? 'student' : isParent ? 'parent' : thread.created_by_role === 'student' ? 'studentDesk' : 'staff',
    schoolId: thread.tenant_id,
  });
  res.status(201).json({
    message: {
      id: null, body, authorId: req.user.id, authorName: req.user.name ?? null,
      authorRole: req.user.role, mine: true, createdAt: ts,
    },
  });
}));

/** POST /api/messages/:id/close — l'école clôt la conversation. */
router.post('/:id/close', asyncHandler(async (req, res) => {
  const thread = loadThread(req.params.id, req.user);
  if (req.user.role === 'parent' || req.user.role === 'student') throw forbidden('Seule l’école peut clôturer la conversation.');
  if (thread.status === 'ferme') return res.json({ thread: threadRow(thread) });
  run("UPDATE message_threads SET status = 'ferme', updated_at = ? WHERE id = ?", now(), thread.id);
  recordAudit({
    req, action: 'message.cloture', entity: 'message_thread', entityId: thread.id,
    after: { subject: thread.subject, status: 'ferme' },
  });
  res.json({ thread: threadRow({ ...thread, status: 'ferme' }) });
}));

export default router;
