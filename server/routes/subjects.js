import { Router } from 'express';
import { z } from 'zod';
import { all, get, run, now, uid } from '../db.js';
import { parseBody, asyncHandler, forbidden, notFound, badRequest, schoolIdOf } from '../helpers.js';
import { recordAudit } from '../audit.js';

/**
 * Catalogue des matières : c'est lui qui porte le **coefficient officiel** et
 * les **crédits** utilisés dans la moyenne générale et le bulletin. Les notes
 * restent libres : une matière notée sans être au catalogue prend un
 * coefficient 1, et l'on peut l'ajouter au catalogue en un clic.
 */
const router = Router();

const schema = z.object({
  name: z.string().trim().min(2, 'Nom de matière requis.').max(60),
  code: z.string().max(20).nullable().optional(),
  coefficient: z.coerce.number().int().min(1, 'Coefficient entre 1 et 10.').max(10).default(1),
  credits: z.coerce.number().int().min(0).max(60).default(0),
  level: z.string().trim().max(30).nullable().optional(),
  active: z.coerce.boolean().optional(),
});

const row = (item) => ({
  id: item.id, name: item.name, code: item.code, coefficient: item.coefficient,
  credits: item.credits, level: item.level, active: Boolean(item.active),
});

router.get('/', asyncHandler(async (req, res) => {
  const schoolId = schoolIdOf(req.user);
  const items = all(
    'SELECT * FROM subjects WHERE school_id = ? ORDER BY name COLLATE NOCASE, level',
    schoolId,
  ).map(row);
  const known = new Set(items.map((item) => `${item.name.toLowerCase()}|${item.level ?? ''}`));
  const knownNames = new Set(items.map((item) => item.name.toLowerCase()));
  const used = all(
    `SELECT DISTINCT g.subject AS name, COUNT(*) AS count FROM grades g
      WHERE g.school_id = ? GROUP BY g.subject ORDER BY g.subject COLLATE NOCASE`,
    schoolId,
  );
  const missing = used
    .filter((entry) => !knownNames.has(entry.name.toLowerCase()))
    .map((entry) => ({ name: entry.name, count: entry.count }));
  res.json({
    items,
    missing,
    totalCoefficients: items.filter((i) => i.active).reduce((sum, i) => sum + i.coefficient, 0),
    totalCredits: items.filter((i) => i.active).reduce((sum, i) => sum + i.credits, 0),
    knownKeys: [...known],
  });
}));

/** Ajout (ou mise à jour si le couple matière/niveau existe déjà). */
router.post('/', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden();
  const data = parseBody(schema, req.body);
  const schoolId = schoolIdOf(req.user);
  const existing = get(
    'SELECT * FROM subjects WHERE school_id = ? AND lower(name) = lower(?) AND COALESCE(level, \'\') = COALESCE(?, \'\')',
    schoolId, data.name, data.level ?? null,
  );
  const ts = now();
  if (existing) {
    run(
      `UPDATE subjects SET coefficient = ?, credits = ?, code = COALESCE(?, code), active = 1, updated_at = ?
        WHERE id = ?`,
      data.coefficient, data.credits, data.code ?? null, ts, existing.id,
    );
    return res.json({ subject: row(get('SELECT * FROM subjects WHERE id = ?', existing.id)), updated: true });
  }
  const id = uid('sub');
  run(
    `INSERT INTO subjects (id, school_id, name, code, coefficient, credits, level, active, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    id, schoolId, data.name, data.code ?? null, data.coefficient, data.credits, data.level ?? null, ts, ts,
  );
  recordAudit({
    req, action: 'matiere.ajoutee', entity: 'subject', entityId: id,
    after: { matiere: data.name, coefficient: data.coefficient, credits: data.credits },
  });
  res.status(201).json({ subject: row(get('SELECT * FROM subjects WHERE id = ?', id)) });
}));

router.patch('/:id', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden();
  const schoolId = schoolIdOf(req.user);
  const existing = get('SELECT * FROM subjects WHERE id = ? AND school_id = ?', req.params.id, schoolId);
  if (!existing) throw notFound('Matière introuvable.');
  const data = parseBody(schema.partial(), req.body);
  const fields = [];
  const params = [];
  for (const [key, column] of Object.entries({
    name: 'name', code: 'code', coefficient: 'coefficient', credits: 'credits', level: 'level', active: 'active',
  })) {
    if (data[key] !== undefined) {
      fields.push(`${column} = ?`);
      params.push(typeof data[key] === 'boolean' ? Number(data[key]) : data[key] ?? null);
    }
  }
  if (!fields.length) throw badRequest('Aucune modification fournie.');
  fields.push('updated_at = ?');
  params.push(now(), req.params.id);
  run(`UPDATE subjects SET ${fields.join(', ')} WHERE id = ?`, ...params);
  const updated = get('SELECT * FROM subjects WHERE id = ?', req.params.id);
  recordAudit({
    req, action: 'matiere.modifiee', entity: 'subject', entityId: req.params.id,
    before: { coefficient: existing.coefficient, credits: existing.credits, actif: existing.active },
    after: { coefficient: updated.coefficient, credits: updated.credits, actif: updated.active },
  });
  res.json({ subject: row(updated) });
}));

router.delete('/:id', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden();
  const schoolId = schoolIdOf(req.user);
  const existing = get('SELECT * FROM subjects WHERE id = ? AND school_id = ?', req.params.id, schoolId);
  if (!existing) throw notFound('Matière introuvable.');
  run('DELETE FROM subjects WHERE id = ?', req.params.id);
  recordAudit({ req, action: 'matiere.supprimee', entity: 'subject', entityId: req.params.id, before: { matiere: existing.name } });
  res.json({ ok: true });
}));

/** Importe en une fois toutes les matières notées mais absentes du catalogue. */
router.post('/import', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden();
  const schoolId = schoolIdOf(req.user);
  const used = all('SELECT DISTINCT subject AS name FROM grades WHERE school_id = ?', schoolId);
  const known = new Set(
    all('SELECT name FROM subjects WHERE school_id = ?', schoolId).map((entry) => entry.name.toLowerCase()),
  );
  const ts = now();
  let created = 0;
  for (const entry of used) {
    if (known.has(String(entry.name).toLowerCase())) continue;
    run(
      `INSERT INTO subjects (id, school_id, name, code, coefficient, credits, level, active, created_at, updated_at)
       VALUES (?, ?, ?, NULL, 1, 0, NULL, 1, ?, ?)`,
      uid('sub'), schoolId, entry.name, ts, ts,
    );
    created += 1;
  }
  res.json({ created });
}));

export default router;
