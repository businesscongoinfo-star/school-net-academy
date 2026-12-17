/**
 * Établissements d'un même compte.
 *
 * Une direction peut gérer plusieurs établissements (une école primaire et son
 * collège, deux campus, une école et une université) avec **un seul compte** :
 * chaque établissement garde ses élèves, ses classes, son personnel et ses
 * finances, et l'on passe de l'un à l'autre sans se reconnecter.
 *
 * Rien n'est déplacé : ajouter un établissement crée un espace vide, et changer
 * d'établissement actif ne fait que changer le point de vue du compte
 * (`users.tenant_id`). Les données de l'établissement quitté restent intactes.
 */
import { Router } from 'express';
import { z } from 'zod';
import { all, get, run, now, uid } from '../db.js';
import { asyncHandler, parseBody, badRequest, forbidden, notFound, schoolIdOf } from '../helpers.js';
import { toUser } from '../auth.js';
import { accessState, trialEndsAt, TRIAL_DAYS } from '../platform.js';
import { INSTITUTION_TYPE_IDS, normalizeInstitutionType } from '../institution-types.js';

const router = Router();

const KINDS = ['ecole', 'universite', 'mixte'];
const MAX_SCHOOLS = 12;

/**
 * Colonne de rattachement d'une table : certaines portent `school_id` et
 * `tenant_id`, d'autres une seule des deux.
 */
function scopeColumn(table) {
  try {
    const columns = all(`PRAGMA table_info(${table})`).map((column) => column.name);
    if (columns.includes('school_id') && columns.includes('tenant_id')) {
      return 'COALESCE(school_id, tenant_id)';
    }
    if (columns.includes('school_id')) return 'school_id';
    if (columns.includes('tenant_id')) return 'tenant_id';
  } catch { /* table absente */ }
  return null;
}

/** Nombre de lignes rattachées à un établissement, sans donnée personnelle. */
function countsOf(schoolId) {
  const count = (table) => {
    const column = scopeColumn(table);
    if (!column) return 0;
    try {
      return get(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`, schoolId)?.n ?? 0;
    } catch {
      return 0;
    }
  };
  return {
    students: count('students'),
    classes: count('classes'),
    teachers: count('teachers'),
    payments: count('payments'),
  };
}

/**
 * Établissements du compte : ceux qu'il possède, plus celui où il est
 * actuellement rattaché (direction historique dont il n'est pas propriétaire).
 */
function schoolsOf(user) {
  const active = schoolIdOf(user);
  const home = homeOf(user);
  const rows = all(
    `SELECT * FROM tenants WHERE owner_id = ? OR id = ? OR id = ? ORDER BY created_at ASC`,
    user.id, active ?? '__none__', home ?? '__none__',
  );
  const seen = new Set();
  return rows
    .filter((row) => (seen.has(row.id) ? false : seen.add(row.id)))
    .map((row) => {
      const access = accessState(row);
      return {
        id: row.id,
        name: row.name,
        kind: row.kind,
        institutionType: normalizeInstitutionType(row.institution_type, row.kind),
        country: row.country,
        countryCode: row.country_code,
        currency: row.currency,
        email: row.email ?? null,
        phone: row.phone ?? null,
        city: row.city ?? null,
        status: row.status,
        plan: row.plan ?? null,
        trialEndsAt: row.trial_ends_at ?? null,
        createdAt: row.created_at,
        active: row.id === active,
        owned: row.owner_id === user.id,
        access,
        counts: countsOf(row.id),
      };
    });
}

/** Établissement d'origine du compte (point de retour après une bascule). */
function homeOf(user) {
  return user.homeTenantId || user.tenantId || user.schoolId || null;
}

/** Le compte peut-il gérer les établissements ? (direction uniquement) */
function requireDirection(req) {
  if (req.user?.role !== 'admin') {
    throw forbidden("Seule la direction peut gérer les établissements de son compte.");
  }
}

router.get('/mine', asyncHandler(async (req, res) => {
  const items = schoolsOf(req.user);
  const active = items.find((item) => item.active) ?? null;
  res.json({
    items,
    active: active?.id ?? null,
    canAdd: req.user.role === 'admin' && items.filter((item) => item.owned).length < MAX_SCHOOLS,
    limit: MAX_SCHOOLS,
    total: items.length,
  });
}));

const createSchema = z.object({
  name: z.string().min(3, "Nom de l'établissement requis.").max(120),
  kind: z.enum(KINDS).default('ecole'),
  institutionType: z.enum(INSTITUTION_TYPE_IDS).optional(),
  country: z.string().min(2, 'Pays requis.').max(80),
  countryCode: z.string().min(2).max(3),
  currency: z.string().min(3).max(3),
  city: z.string().max(80).nullable().optional(),
  phone: z.string().max(40).nullable().optional(),
  email: z.string().email('Adresse e-mail invalide.').max(160).nullable().optional(),
});

router.post('/', asyncHandler(async (req, res) => {
  requireDirection(req);
  const data = parseBody(createSchema, req.body ?? {});

  const owned = all('SELECT id FROM tenants WHERE owner_id = ?', req.user.id);
  if (owned.length >= MAX_SCHOOLS) {
    throw badRequest(`Un compte peut gérer ${MAX_SCHOOLS} établissements au maximum.`);
  }
  const name = data.name.trim();
  const duplicate = get(
    'SELECT id FROM tenants WHERE owner_id = ? AND lower(name) = ?',
    req.user.id, name.toLowerCase(),
  );
  if (duplicate) throw badRequest('Vous avez déjà un établissement portant ce nom.');

  const id = uid('tnt');
  const ts = now();
  run(
    `INSERT INTO tenants (id, name, kind, institution_type, country, country_code, currency, email, phone, status, plan,
       trial_ends_at, seats, owner_id, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'essai', 'pro', ?, 12, ?, ?, ?, ?)`,
    id, name, data.kind, normalizeInstitutionType(data.institutionType, data.kind),
    data.country.trim(), data.countryCode.toUpperCase(), data.currency.toUpperCase(),
    data.email ? data.email.toLowerCase().trim() : (req.user.email ?? null), data.phone ?? null,
    trialEndsAt(TRIAL_DAYS), req.user.id,
    `Établissement ajouté par ${req.user.name} — essai de ${TRIAL_DAYS} jours`,
    ts, ts,
  );
  if (data.city) {
    try { run('UPDATE tenants SET city = ? WHERE id = ?', data.city.trim(), id); } catch { /* colonne absente */ }
  }

  // Le compte reste sur son établissement courant : rien ne disparaît de son
  // écran tant qu'il n'a pas explicitement ouvert le nouveau.
  const created = schoolsOf(req.user).find((item) => item.id === id);
  res.status(201).json({ school: created ?? null, activeBefore: schoolIdOf(req.user) });
}));

router.post('/:id/activate', asyncHandler(async (req, res) => {
  requireDirection(req);
  const target = get('SELECT * FROM tenants WHERE id = ?', req.params.id);
  if (!target) throw notFound('Établissement introuvable.');
  const current = schoolIdOf(req.user);
  const home = homeOf(req.user);
  const allowed = target.owner_id === req.user.id || target.id === current || target.id === home;
  if (!allowed) {
    throw forbidden("Cet établissement n'est pas rattaché à votre compte.");
  }
  if (target.id !== current) {
    run('UPDATE users SET tenant_id = ?, updated_at = ? WHERE id = ?', target.id, now(), req.user.id);
  }
  const row = get('SELECT * FROM users WHERE id = ?', req.user.id);
  res.json({
    user: row ? toUser(row) : null,
    school: { id: target.id, name: target.name },
    access: accessState(target),
  });
}));

/**
 * Retrait d'un établissement **vide** (erreur de saisie). Un établissement qui
 * contient la moindre donnée ne peut pas être retiré : il faut d'abord le
 * traiter depuis l'interface, jamais par un effacement silencieux.
 */
router.delete('/:id', asyncHandler(async (req, res) => {
  requireDirection(req);
  const target = get('SELECT * FROM tenants WHERE id = ?', req.params.id);
  if (!target) throw notFound('Établissement introuvable.');
  if (target.owner_id !== req.user.id) throw forbidden('Vous ne gérez pas cet établissement.');
  if (target.id === schoolIdOf(req.user) || target.id === homeOf(req.user)) {
    throw badRequest("Impossible de retirer votre établissement d'origine ou celui sur lequel vous travaillez.");
  }
  const counts = countsOf(target.id);
  const filled = Object.entries(counts).filter(([, n]) => Number(n) > 0);
  if (filled.length) {
    throw badRequest(
      `Cet établissement contient des données (${filled.map(([k, n]) => `${n} ${k}`).join(', ')}) : il ne peut pas être retiré.`,
    );
  }
  const others = all('SELECT id FROM users WHERE tenant_id = ? AND id <> ?', target.id, req.user.id);
  if (others.length) throw badRequest('Des comptes sont encore rattachés à cet établissement.');

  run('DELETE FROM tenants WHERE id = ?', target.id);
  res.json({ ok: true, removed: target.id });
}));

export default router;
