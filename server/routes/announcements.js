import { Router } from 'express';
import { z } from 'zod';
import { all, get, run, now, uid } from '../db.js';
import { parseBody, asyncHandler, notFound, forbidden, badRequest, schoolScope, schoolIdOf } from '../helpers.js';
import { notifyAnnouncement } from '../notify.js';
import { userHasStaffPermission } from '../roles.js';

const router = Router();

const schema = z.object({
  title: z.string().min(4, "Titre de l'annonce requis.").max(160),
  body: z.string().min(10, 'Le message doit contenir au moins 10 caractères.').max(4000),
  category: z.enum(['annonce', 'communique']).default('annonce'),
  audience: z.enum(['tous', 'parents', 'enseignants', 'eleves']).default('tous'),
  status: z.enum(['publie', 'brouillon']).default('publie'),
});

const AUDIENCE_FOR_ROLE = {
  parent: ['tous', 'parents'],
  teacher: ['tous', 'enseignants'],
  staff: ['tous', 'enseignants'],
};

const canManageAnnouncements = (user) => user?.role === 'admin'
  || userHasStaffPermission(user, 'announcements.manage');

router.get('/', asyncHandler(async (req, res) => {
  const { search = '', status = '' } = req.query;
  const school = schoolScope(req.user, 'a');
  const filters = [school.sql];
  const params = [...school.params];
  if (search) {
    filters.push('(a.title LIKE ? OR a.body LIKE ?)');
    const q = `%${search}%`;
    params.push(q, q);
  }
  const canManage = canManageAnnouncements(req.user);
  if (status && canManage) { filters.push('a.status = ?'); params.push(status); }

  const allowed = canManage ? null : AUDIENCE_FOR_ROLE[req.user.role];
  if (allowed) {
    filters.push(`a.status = 'publie' AND a.audience IN (${allowed.map(() => '?').join(',')})`);
    params.push(...allowed);
  } else if (!canManage) {
    filters.push("a.status = 'publie'");
  }

  const items = all(
    `SELECT a.id, a.title, a.body, a.category, a.audience, a.status, a.published_at AS publishedAt,
            a.created_at AS createdAt, u.name AS authorName, u.avatar_color AS authorColor
       FROM announcements a LEFT JOIN users u ON u.id = a.author_id
      WHERE ${filters.join(' AND ')}
      ORDER BY COALESCE(a.published_at, a.created_at) DESC`,
    ...params,
  );

  res.json({
    items,
    canManage,
    stats: {
      total: items.length,
      publies: items.filter((a) => a.status === 'publie').length,
      brouillons: items.filter((a) => a.status === 'brouillon').length,
    },
  });
}));

router.post('/', asyncHandler(async (req, res) => {
  if (!canManageAnnouncements(req.user)) throw forbidden();
  const data = parseBody(schema, req.body);
  const id = uid('ann');
  const ts = now();
  run(
    `INSERT INTO announcements (id, title, body, category, audience, status, author_id, published_at,
       school_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, data.title, data.body, data.category, data.audience, data.status, req.user.id,
    data.status === 'publie' ? ts : null, schoolIdOf(req.user), ts, ts,
  );
  const created = get('SELECT * FROM announcements WHERE id = ?', id);
  if (created.status === 'publie') {
    void notifyAnnouncement({ announcement: created, schoolId: schoolIdOf(req.user), excludeUserId: req.user.id });
  }
  res.status(201).json({ announcement: created });
}));

router.patch('/:id', asyncHandler(async (req, res) => {
  if (!canManageAnnouncements(req.user)) throw forbidden();
  const school = schoolScope(req.user, 'a');
  const existing = get(`SELECT * FROM announcements a WHERE a.id = ? AND ${school.sql}`, req.params.id, ...school.params);
  if (!existing) throw notFound('Annonce introuvable.');
  const data = parseBody(schema.partial(), req.body);
  const fields = [];
  const params = [];
  for (const key of ['title', 'body', 'category', 'audience', 'status']) {
    if (data[key] !== undefined) { fields.push(`${key} = ?`); params.push(data[key]); }
  }
  if (data.status === 'publie' && !existing.published_at) { fields.push('published_at = ?'); params.push(now()); }
  if (data.status === 'brouillon') { fields.push('published_at = ?'); params.push(null); }
  if (!fields.length) throw badRequest('Aucune modification fournie.');
  fields.push('updated_at = ?');
  params.push(now(), req.params.id);
  run(`UPDATE announcements SET ${fields.join(', ')} WHERE id = ?`, ...params);
  const updated = get('SELECT * FROM announcements WHERE id = ?', req.params.id);
  // Diffusion uniquement au moment de la publication (brouillon → publié).
  if (updated.status === 'publie' && (existing.status !== 'publie' || data.status === 'publie')) {
    void notifyAnnouncement({ announcement: updated, schoolId: schoolIdOf(req.user), excludeUserId: req.user.id });
  }
  res.json({ announcement: updated });
}));

router.delete('/:id', asyncHandler(async (req, res) => {
  if (!canManageAnnouncements(req.user)) throw forbidden();
  const school = schoolScope(req.user, 'a');
  if (!get(`SELECT id FROM announcements a WHERE a.id = ? AND ${school.sql}`, req.params.id, ...school.params)) {
    throw notFound('Annonce introuvable.');
  }
  run('DELETE FROM announcements WHERE id = ?', req.params.id);
  res.json({ ok: true });
}));

export default router;
