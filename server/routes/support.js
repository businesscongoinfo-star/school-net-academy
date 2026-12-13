import { Router } from 'express';
import { z } from 'zod';
import { all, get, run, now, uid } from '../db.js';
import { parseBody, asyncHandler, notFound, forbidden, badRequest, schoolIdOf } from '../helpers.js';
import { recordAudit } from '../audit.js';
import { notify } from '../platform.js';
import { notifyStaff, notifyTicketCreator } from '../notify.js';

/**
 * Support vu depuis l'établissement : la direction, les parents (et
 * l'équipe) peuvent ouvrir une demande d'assistance, suivre les réponses de
 * l'équipe School Net Academy ou de la direction, et y répondre.
 *
 * Cloisonnement :
 * - une école ne voit jamais les tickets d'une autre (404) ;
 * - un parent (ou enseignant/personnel) ne voit **que** ses propres tickets
 *   (jamais ceux d'une autre famille ni les tickets internes de la direction) ;
 * - la direction voit les tickets de son établissement et peut répondre aux
 *   demandes de ses familles.
 */
const router = Router();

const CATEGORIES = ['technique', 'acces', 'facturation', 'formation', 'donnees', 'autre'];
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

const ticketOut = (row) => ({
  id: row.id,
  reference: row.reference,
  subject: row.subject,
  category: row.category,
  priority: row.priority,
  status: row.status,
  requesterName: row.requester_name ?? null,
  requesterEmail: row.requester_email ?? null,
  requesterRole: row.requester_role ?? null,
  createdBy: row.created_by ?? null,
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

function resolveSchoolId(req) {
  const id = req.schoolId ?? schoolIdOf(req.user);
  if (!id) throw forbidden("Votre compte n'est rattaché à aucun établissement.");
  return id;
}

function loadTicket(id, req) {
  const schoolId = resolveSchoolId(req);
  const isAdmin = req.user.role === 'admin';
  const ticket = isAdmin
    ? get(
      `SELECT t.*, req_u.role AS requester_role
         FROM support_tickets t
         LEFT JOIN users req_u ON req_u.id = t.created_by
        WHERE t.id = ? AND t.tenant_id = ?`,
      id, schoolId,
    )
    : get(
      `SELECT t.*, req_u.role AS requester_role
         FROM support_tickets t
         LEFT JOIN users req_u ON req_u.id = t.created_by
        WHERE t.id = ? AND t.tenant_id = ? AND t.created_by = ?`,
      id, schoolId, req.user.id,
    );
  if (!ticket) throw notFound('Ticket introuvable.');
  return { ticket, schoolId };
}

function notifyPlatformAgents({ tenantId, title, body }) {
  const staff = all('SELECT id FROM users WHERE platform_role IS NOT NULL LIMIT 5');
  for (const member of staff) {
    try {
      notify({ userId: member.id, tenantId, kind: 'support', title, body, link: '/plateforme?tab=support' });
    } catch { /* notification non bloquante */ }
  }
}

router.get('/tickets', asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req);
  const isAdmin = req.user.role === 'admin';
  const items = isAdmin
    ? all(
      `SELECT t.*, req_u.role AS requester_role,
              (SELECT COUNT(*) FROM support_messages m WHERE m.ticket_id = t.id) AS message_count
         FROM support_tickets t
         LEFT JOIN users req_u ON req_u.id = t.created_by
        WHERE t.tenant_id = ?
        ORDER BY t.updated_at DESC LIMIT 100`,
      schoolId,
    )
    : all(
      `SELECT t.*, req_u.role AS requester_role,
              (SELECT COUNT(*) FROM support_messages m WHERE m.ticket_id = t.id) AS message_count
         FROM support_tickets t
         LEFT JOIN users req_u ON req_u.id = t.created_by
        WHERE t.tenant_id = ? AND t.created_by = ?
        ORDER BY t.updated_at DESC LIMIT 100`,
      schoolId, req.user.id,
    );

  res.json({
    items: items.map(ticketOut),
    stats: {
      total: items.length,
      ouverts: items.filter((t) => t.status === 'ouvert').length,
      enCours: items.filter((t) => t.status === 'en_cours').length,
      resolus: items.filter((t) => ['resolu', 'ferme'].includes(t.status)).length,
    },
  });
}));

router.post('/tickets', asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req);
  const data = parseBody(z.object({
    subject: z.string().min(4, 'Objet requis.').max(160),
    category: z.enum(CATEGORIES).default('autre'),
    priority: z.enum(PRIORITIES).default('normale'),
    message: z.string().min(5, 'Décrivez votre demande.').max(4000),
  }), req.body);

  const id = uid('tkt');
  const ts = now();
  const reference = ticketReference();
  const authorKind = req.user.role === 'parent' ? 'parent' : 'ecole';

  run(
    `INSERT INTO support_tickets (id, reference, tenant_id, subject, category, priority, status,
       requester_name, requester_email, assignee_id, created_by, created_at, updated_at, closed_at)
     VALUES (?, ?, ?, ?, ?, ?, 'ouvert', ?, ?, NULL, ?, ?, ?, NULL)`,
    id, reference, schoolId, data.subject, data.category, data.priority,
    req.user.name, req.user.email ?? null, req.user.id, ts, ts,
  );
  run(
    `INSERT INTO support_messages (id, ticket_id, author_id, author_name, author_kind, body, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    uid('msg'), id, req.user.id, req.user.name, authorKind, data.message, ts,
  );
  recordAudit({
    req, action: 'support.ouverture', entity: 'ticket', entityId: id,
    after: { reference, subject: data.subject, categorie: data.category, priorite: data.priority, role: req.user.role },
  });

  notifyPlatformAgents({
    tenantId: schoolId,
    title: `Nouveau ticket — ${reference}`,
    body: `${req.user.name} : ${data.subject}`.slice(0, 160),
  });
  if (req.user.role !== 'admin') {
    void notifyStaff({
      schoolId,
      roles: ['admin'],
      kind: 'support',
      title: `Ticket d’assistance (${req.user.name}) — ${reference}`,
      body: `${data.subject} : ${data.message.slice(0, 160)}`,
      link: '/app/assistance',
      ctaLabel: 'Répondre au ticket',
    }).catch(() => null);
  }

  res.status(201).json({
    ticket: ticketOut(get(
      `SELECT t.*, req_u.role AS requester_role, 1 AS message_count
         FROM support_tickets t LEFT JOIN users req_u ON req_u.id = t.created_by
        WHERE t.id = ?`,
      id,
    )),
  });
}));

router.get('/tickets/:id', asyncHandler(async (req, res) => {
  const { ticket } = loadTicket(req.params.id, req);
  res.json({ ticket: { ...ticketOut(ticket), messages: messagesOf(ticket.id) } });
}));

router.post('/tickets/:id/messages', asyncHandler(async (req, res) => {
  const { ticket, schoolId } = loadTicket(req.params.id, req);
  if (ticket.status === 'ferme') throw badRequest('Ce ticket est fermé : ouvrez-en un nouveau.');
  const data = parseBody(z.object({ body: z.string().min(1, 'Message requis.').max(4000) }), req.body);
  const ts = now();
  const authorKind = req.user.role === 'parent' ? 'parent' : 'ecole';

  run(
    `INSERT INTO support_messages (id, ticket_id, author_id, author_name, author_kind, body, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    uid('msg'), ticket.id, req.user.id, req.user.name, authorKind, data.body, ts,
  );
  run("UPDATE support_tickets SET status = CASE WHEN status IN ('resolu','en_attente') THEN 'en_cours' ELSE status END, updated_at = ? WHERE id = ?", ts, ticket.id);
  recordAudit({
    req, action: 'support.message', entity: 'ticket', entityId: ticket.id,
    after: { reference: ticket.reference, extrait: data.body.slice(0, 120) },
  });

  notifyPlatformAgents({
    tenantId: schoolId,
    title: `Nouveau message — ${ticket.reference}`,
    body: data.body.slice(0, 160),
  });

  if (req.user.role !== 'admin') {
    void notifyStaff({
      schoolId,
      roles: ['admin'],
      kind: 'support',
      title: `Réponse sur ticket (${req.user.name}) — ${ticket.reference}`,
      body: data.body.slice(0, 200),
      link: '/app/assistance',
      ctaLabel: 'Lire la suite',
    }).catch(() => null);
  } else if (ticket.created_by && ticket.created_by !== req.user.id) {
    // La direction répond à un ticket ouvert par un parent ou un membre de l'équipe.
    void notifyTicketCreator(ticket, {
      title: `Réponse du support de l’école — ${ticket.reference}`,
      body: data.body.slice(0, 300),
      sms: `School Net : le support de l'école a répondu à votre demande ${ticket.reference}. Consultez votre espace.`,
      link: '/app/assistance',
    }).catch(() => null);
  }

  const updated = get(
    `SELECT t.*, req_u.role AS requester_role,
            (SELECT COUNT(*) FROM support_messages m WHERE m.ticket_id = t.id) AS message_count
       FROM support_tickets t LEFT JOIN users req_u ON req_u.id = t.created_by
      WHERE t.id = ?`,
    ticket.id,
  );
  res.status(201).json({ ticket: { ...ticketOut(updated), messages: messagesOf(ticket.id) } });
}));

export default router;
