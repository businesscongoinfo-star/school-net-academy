import { Router } from 'express';
import { z } from 'zod';
import { all, get, run, now, uid } from '../db.js';
import { parseBody, asyncHandler, notFound, forbidden, badRequest } from '../helpers.js';
import { recordAudit } from '../audit.js';
import { notify } from '../platform.js';

/**
 * Support vu depuis l'école : une école ouvre un ticket, suit les réponses de
 * l'équipe et y répond. Tout est rattaché à `school_id` : une école ne peut ni
 * lister ni lire les tickets d'une autre (404 et non 403, pour ne rien révéler).
 */
const router = Router();

const CATEGORIES = ['technique', 'facturation', 'formation', 'donnees', 'autre'];
const PRIORITIES = ['basse', 'normale', 'haute', 'urgente'];

function ticketReference() {
  const year = new Date().getFullYear();
  const row = get('SELECT COUNT(*) AS c FROM support_tickets');
  let n = (row?.c ?? 0) + 1;
  let reference = `TCK-${year}-${String(n).padStart(4, '0')}`;
  while (get('SELECT 1 AS x FROM support_tickets WHERE reference = ?', reference)) {
    n += 1;
    reference = `TCK-${year}-${String(n).padStart(4, '0')}`;
  }
  return reference;
}

const student = (row) => ({
  id: row.id,
  reference: row.reference,
  subject: row.subject,
  category: row.category,
  priority: row.priority,
  status: row.status,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  closedAt: row.closed_at,
  messageCount: row.message_count ?? 0,
});

const MESSAGE_SELECT = `SELECT * FROM support_messages WHERE ticket_id = ? ORDER BY created_at ASC`;
const messagesOf = (ticketId) => all(MESSAGE_SELECT, ticketId).map((row) => ({
  id: row.id,
  authorName: row.author_name,
  authorKind: row.author_kind,
  body: row.body,
  createdAt: row.created_at,
}));

router.get('/tickets', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden();
  const schoolId = req.schoolId ?? req.user.schoolId;
  const items = all(
    `SELECT t.*, (SELECT COUNT(*) FROM support_messages m WHERE m.ticket_id = t.id) AS message_count
       FROM support_tickets t WHERE t.tenant_id = ?
      ORDER BY t.updated_at DESC LIMIT 100`,
    schoolId,
  );
  res.json({
    items: items.map(student),
    stats: {
      total: items.length,
      ouverts: items.filter((t) => t.status === 'ouvert').length,
      enCours: items.filter((t) => t.status === 'en_cours').length,
      resolus: items.filter((t) => ['resolu', 'ferme'].includes(t.status)).length,
    },
  });
}));

router.post('/tickets', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden();
  const data = parseBody(z.object({
    subject: z.string().min(4, 'Objet requis.').max(160),
    category: z.enum(CATEGORIES).default('autre'),
    priority: z.enum(PRIORITIES).default('normale'),
    message: z.string().min(5, 'Décrivez votre demande.').max(4000),
  }), req.body);

  const schoolId = req.schoolId ?? req.user.schoolId;
  const id = uid('tkt');
  const ts = now();
  const reference = ticketReference();
  run(
    `INSERT INTO support_tickets (id, reference, tenant_id, subject, category, priority, status,
       requester_name, requester_email, assignee_id, created_by, created_at, updated_at, closed_at)
     VALUES (?, ?, ?, ?, ?, ?, 'ouvert', ?, ?, NULL, ?, ?, ?, NULL)`,
    id, reference, schoolId, data.subject, data.category, data.priority,
    req.user.name, req.user.email ?? null, req.user.id, ts, ts,
  );
  run(
    `INSERT INTO support_messages (id, ticket_id, author_id, author_name, author_kind, body, created_at)
     VALUES (?, ?, ?, ?, 'ecole', ?, ?)`,
    uid('msg'), id, req.user.id, req.user.name, data.message, ts,
  );
  recordAudit({
    req, action: 'support.ouverture', entity: 'ticket', entityId: id,
    after: { reference, subject: data.subject, categorie: data.category, priorite: data.priority },
  });
  res.status(201).json({ ticket: student(get(
    `SELECT t.*, 1 AS message_count FROM support_tickets t WHERE t.id = ?`, id,
  )) });
}));

router.get('/tickets/:id', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden();
  const schoolId = req.schoolId ?? req.user.schoolId;
  const ticket = get('SELECT * FROM support_tickets WHERE id = ? AND tenant_id = ?', req.params.id, schoolId);
  if (!ticket) throw notFound('Ticket introuvable.');
  res.json({ ticket: { ...student(ticket), messages: messagesOf(ticket.id) } });
}));

router.post('/tickets/:id/messages', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden();
  const schoolId = req.schoolId ?? req.user.schoolId;
  const ticket = get('SELECT * FROM support_tickets WHERE id = ? AND tenant_id = ?', req.params.id, schoolId);
  if (!ticket) throw notFound('Ticket introuvable.');
  if (ticket.status === 'ferme') throw badRequest('Ce ticket est fermé : ouvrez-en un nouveau.');
  const data = parseBody(z.object({ body: z.string().min(1, 'Message requis.').max(4000) }), req.body);
  const ts = now();
  run(
    `INSERT INTO support_messages (id, ticket_id, author_id, author_name, author_kind, body, created_at)
     VALUES (?, ?, ?, ?, 'ecole', ?, ?)`,
    uid('msg'), ticket.id, req.user.id, req.user.name, data.body, ts,
  );
  run("UPDATE support_tickets SET status = CASE WHEN status IN ('resolu','en_attente') THEN 'en_cours' ELSE status END, updated_at = ? WHERE id = ?", ts, ticket.id);
  recordAudit({
    req, action: 'support.message', entity: 'ticket', entityId: ticket.id,
    after: { reference: ticket.reference, extrait: data.body.slice(0, 120) },
  });
  // L'équipe plateforme est prévenue dans son centre de notifications.
  const staff = all("SELECT id FROM users WHERE platform_role IS NOT NULL LIMIT 5");
  for (const member of staff) {
    notify({
      userId: member.id,
      tenantId: schoolId,
      kind: 'support',
      title: `Nouveau message — ${ticket.reference}`,
      body: data.body.slice(0, 160),
      link: '/app/plateforme?tab=support',
    });
  }
  res.status(201).json({ ticket: { ...student(ticket), messages: messagesOf(ticket.id) } });
}));

export default router;
