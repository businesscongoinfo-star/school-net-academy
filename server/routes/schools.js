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
import { asyncHandler, parseBody, badRequest, conflict, forbidden, notFound, schoolIdOf } from '../helpers.js';
import { toUser } from '../auth.js';
import { accessState, trialEndsAt, TRIAL_DAYS, notify, planCanAddSchools, getPlanCatalog } from '../platform.js';
import { sendEmailCode, consumeEmailCode } from '../emailAuth.js';
import { recordAudit } from '../audit.js';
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

function ownedSchool(req, schoolId) {
  const target = get('SELECT * FROM tenants WHERE id = ?', schoolId);
  if (!target) throw notFound('Établissement introuvable.');
  const isLegacyCurrentAdmin = !target.owner_id && target.id === schoolIdOf(req.user);
  if (target.owner_id !== req.user.id && !isLegacyCurrentAdmin) {
    throw forbidden('Vous ne gérez pas cet établissement.');
  }
  return target;
}

function ownedSchoolCount(userId, currentTenantId) {
  const ids = new Set(all('SELECT id FROM tenants WHERE owner_id = ?', userId).map((row) => row.id));
  if (currentTenantId) {
    const current = get('SELECT owner_id FROM tenants WHERE id = ?', currentTenantId);
    if (current && (!current.owner_id || current.owner_id === userId)) ids.add(currentTenantId);
  }
  return ids.size;
}

function additionRequestPublic(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    institutionType: row.institution_type,
    country: row.country,
    countryCode: row.country_code,
    currency: row.currency,
    email: row.email ?? null,
    phone: row.phone ?? null,
    city: row.city ?? null,
    sourcePlan: row.source_plan,
    status: row.status,
    schoolId: row.resulting_tenant_id ?? null,
    reviewNote: row.review_note ?? null,
    reviewedAt: row.reviewed_at ?? null,
    createdAt: row.created_at,
  };
}

function closureCodeContext(tenantId, action, reason = '') {
  return { tenantId, action, reason: action === 'request' ? String(reason ?? '').trim() : null };
}

function supportTicketReference() {
  const year = new Date().getFullYear();
  let sequence = Number(get('SELECT COUNT(*) AS c FROM support_tickets')?.c ?? 0) + 1;
  let reference = `TCK-${year}-${String(sequence).padStart(4, '0')}`;
  while (get('SELECT 1 AS present FROM support_tickets WHERE reference = ?', reference)) {
    sequence += 1;
    reference = `TCK-${year}-${String(sequence).padStart(4, '0')}`;
  }
  return reference;
}

router.get('/mine', asyncHandler(async (req, res) => {
  const items = schoolsOf(req.user);
  const active = items.find((item) => item.active) ?? null;
  const currentTenant = active ? get('SELECT plan FROM tenants WHERE id = ?', active.id) : null;
  const requests = all(`SELECT * FROM tenant_addition_requests WHERE requester_id = ?
    ORDER BY created_at DESC LIMIT 20`, req.user.id).map(additionRequestPublic);
  const pending = requests.some((item) => item.status === 'en_attente');
  const count = ownedSchoolCount(req.user.id, active?.id ?? null);
  const planEligible = planCanAddSchools(currentTenant?.plan ?? '');
  // Offres qui incluent l'ajout d'établissements (standards et créées par la super-administration).
  const eligiblePlans = getPlanCatalog().filter((plan) => plan.canAddSchools).map((plan) => plan.name);
  res.json({
    items,
    active: active?.id ?? null,
    canRequest: req.user.role === 'admin' && planEligible && count < MAX_SCHOOLS && !pending,
    planEligible,
    eligiblePlans,
    requestLimitReached: count >= MAX_SCHOOLS,
    requestPending: pending,
    limit: MAX_SCHOOLS,
    total: items.length,
    requests,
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

async function submitAdditionRequest(req, res) {
  requireDirection(req);
  const data = parseBody(createSchema, req.body ?? {});
  const sourceTenantId = schoolIdOf(req.user);
  if (!sourceTenantId) throw forbidden('Votre compte doit être rattaché à un établissement.');
  const source = ownedSchool(req, sourceTenantId);
  if (!planCanAddSchools(source.plan ?? '')) {
    throw forbidden("L’ajout d’un établissement n’est pas inclus dans votre offre. Demandez à la super-administration de l’activer.");
  }
  if (ownedSchoolCount(req.user.id, sourceTenantId) >= MAX_SCHOOLS) {
    throw badRequest(`Un compte peut gérer ${MAX_SCHOOLS} établissements au maximum.`);
  }
  if (get("SELECT id FROM tenant_addition_requests WHERE requester_id=? AND status='en_attente' LIMIT 1", req.user.id)) {
    throw conflict('Une demande d’ajout est déjà en attente de validation.');
  }

  const name = data.name.trim();
  const duplicate = get(`SELECT id FROM tenants WHERE (owner_id=? OR id=?) AND lower(name)=lower(?) LIMIT 1`,
    req.user.id, sourceTenantId, name);
  if (duplicate) throw badRequest('Vous gérez déjà un établissement portant ce nom.');
  const duplicateRequest = get(`SELECT id FROM tenant_addition_requests WHERE requester_id=?
    AND lower(name)=lower(?) AND status IN ('en_attente','approuve') LIMIT 1`, req.user.id, name);
  if (duplicateRequest) throw badRequest('Une demande portant déjà ce nom existe.');

  const id = uid('sar');
  const ts = now();
  run(`INSERT INTO tenant_addition_requests (id,requester_id,requester_name,requester_email,source_tenant_id,source_plan,
      name,kind,institution_type,country,country_code,currency,email,phone,city,status,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'en_attente',?,?)`,
  id, req.user.id, req.user.name, req.user.email ?? null, source.id, source.plan,
  name, data.kind, normalizeInstitutionType(data.institutionType, data.kind), data.country.trim(),
  data.countryCode.toUpperCase(), data.currency.toUpperCase(), data.email ? data.email.toLowerCase().trim() : (req.user.email ?? null),
  data.phone?.trim() || null, data.city?.trim() || null, ts, ts);

  recordAudit({
    req, action: 'etablissement.ajout_demande', entity: 'tenant_addition_request', entityId: id,
    after: { name, sourceTenantId: source.id, sourcePlan: source.plan },
    schoolId: source.id, tenantId: source.id,
  });
  for (const agent of all("SELECT id FROM users WHERE platform_role IN ('owner','manager') LIMIT 50")) {
    try {
      notify({ userId: agent.id, tenantId: source.id, kind: 'support',
        title: `Nouvelle demande d’établissement — ${name}`,
        body: `${req.user.name} · ${source.name}`,
        link: '/plateforme?tab=tenants' });
    } catch { /* la notification interne ne bloque pas la demande */ }
  }
  const created = get('SELECT * FROM tenant_addition_requests WHERE id=?', id);
  res.status(201).json({ request: additionRequestPublic(created), message: 'Demande transmise pour validation. Aucun nouvel espace ni envoi SMS n’a été créé.' });
}

// Les deux chemins historiques/nouveaux passent par la demande : aucun client
// ne peut créer directement un tenant et contourner la validation plateforme.
router.post('/', asyncHandler(submitAdditionRequest));
router.post('/requests', asyncHandler(submitAdditionRequest));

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

/** Envoie le code requis avant toute demande de fermeture ou retrait d'espace vide. */
router.post('/:id/closure-code', asyncHandler(async (req, res) => {
  requireDirection(req);
  const data = parseBody(z.object({
    action: z.enum(['request', 'remove-empty']),
    reason: z.string().trim().max(1000).optional(),
  }), req.body);
  const target = ownedSchool(req, req.params.id);

  if (data.action === 'remove-empty') {
    if (target.id === schoolIdOf(req.user) || target.id === homeOf(req.user)) {
      throw badRequest("Impossible de retirer votre établissement d'origine ou celui sur lequel vous travaillez.");
    }
    const counts = countsOf(target.id);
    const filled = Object.entries(counts).filter(([, n]) => Number(n) > 0);
    if (filled.length) {
      throw badRequest(`Cet établissement contient des données (${filled.map(([key, count]) => `${count} ${key}`).join(', ')}) : il ne peut pas être retiré.`);
    }
    const others = all('SELECT id FROM users WHERE tenant_id = ? AND id <> ?', target.id, req.user.id);
    if (others.length) throw badRequest('Des comptes sont encore rattachés à cet établissement.');
  } else {
    const existing = get(`SELECT reference FROM support_tickets
      WHERE tenant_id = ? AND category = 'facturation'
        AND subject LIKE 'Résiliation établissement — %'
        AND status NOT IN ('resolu','ferme')
      ORDER BY created_at DESC LIMIT 1`, target.id);
    if (existing) throw badRequest(`Une demande de résiliation est déjà ouverte (${existing.reference}).`);
  }

  const reason = data.action === 'request' ? data.reason ?? '' : '';
  const challenge = await sendEmailCode({
    req, user: req.user, purpose: 'closure', tenantId: target.id,
    context: closureCodeContext(target.id, data.action, reason),
  });
  res.setHeader('Cache-Control', 'no-store');
  res.json({ emailCodeRequired: true, action: data.action, ...challenge });
}));

/** Demande de résiliation enregistrée comme ticket support, après validation du code. */
router.post('/:id/closure-request', asyncHandler(async (req, res) => {
  requireDirection(req);
  const data = parseBody(z.object({
    ticket: z.string().min(10, 'Session de vérification invalide.'),
    code: z.string().regex(/^\d{6}$/, 'Saisissez les 6 chiffres reçus par e-mail.'),
    reason: z.string().trim().max(1000).optional(),
  }), req.body);
  const target = ownedSchool(req, req.params.id);
  const reason = data.reason ?? '';
  const existing = get(`SELECT reference FROM support_tickets
    WHERE tenant_id = ? AND category = 'facturation'
      AND subject LIKE 'Résiliation établissement — %'
      AND status NOT IN ('resolu','ferme')
    ORDER BY created_at DESC LIMIT 1`, target.id);
  if (existing) throw badRequest(`Une demande de résiliation est déjà ouverte (${existing.reference}).`);

  consumeEmailCode({
    ticket: data.ticket, code: data.code, purpose: 'closure', userId: req.user.id,
    tenantId: target.id, context: closureCodeContext(target.id, 'request', reason),
  });

  const id = uid('tkt');
  const ts = now();
  const reference = supportTicketReference();
  const subject = `Résiliation établissement — ${target.name}`.slice(0, 160);
  const message = [
    `La direction confirme par code e-mail sa demande de résiliation ou de fermeture de « ${target.name} ».`,
    reason ? `Motif : ${reason}` : null,
    'La demande est à traiter par l’équipe School Net Academy. Aucune donnée ni aucun accès n’a été supprimé automatiquement.',
  ].filter(Boolean).join('\n\n');
  run(`INSERT INTO support_tickets (id, reference, tenant_id, subject, category, priority, status,
      requester_name, requester_email, assignee_id, created_by, created_at, updated_at, closed_at)
    VALUES (?, ?, ?, ?, 'facturation', 'normale', 'ouvert', ?, ?, NULL, ?, ?, ?, NULL)`,
  id, reference, target.id, subject, req.user.name, req.user.email ?? null, req.user.id, ts, ts);
  run(`INSERT INTO support_messages (id, ticket_id, author_id, author_name, author_kind, body, created_at)
    VALUES (?, ?, ?, ?, 'ecole', ?, ?)`, uid('msg'), id, req.user.id, req.user.name, message, ts);

  recordAudit({
    req, action: 'etablissement.resiliation_demandee', entity: 'support_ticket', entityId: id,
    after: { reference, tenantId: target.id, verifiedByEmail: true },
    schoolId: target.id, tenantId: target.id,
  });
  const agents = all('SELECT id FROM users WHERE platform_role IS NOT NULL LIMIT 10');
  for (const agent of agents) {
    try {
      notify({ userId: agent.id, tenantId: target.id, kind: 'support',
        title: `Demande de résiliation — ${reference}`,
        body: `${target.name} · ${req.user.name}`,
        link: '/plateforme?tab=support' });
    } catch { /* la notification ne bloque pas l'enregistrement du ticket */ }
  }

  res.setHeader('Cache-Control', 'no-store');
  res.status(201).json({
    request: { id, reference, tenantId: target.id, status: 'ouvert', createdAt: ts },
    message: 'Votre demande a été transmise à l’équipe School Net Academy. L’établissement et ses données restent accessibles jusqu’à son traitement.',
  });
}));

/**
 * Retrait d'un établissement vide (erreur de saisie) : code e-mail obligatoire.
 * Un établissement qui contient la moindre donnée ne peut pas être retiré.
 */
router.delete('/:id', asyncHandler(async (req, res) => {
  requireDirection(req);
  const data = parseBody(z.object({
    ticket: z.string().min(10, 'Session de vérification invalide.'),
    code: z.string().regex(/^\d{6}$/, 'Saisissez les 6 chiffres reçus par e-mail.'),
  }), req.body ?? {});
  const target = ownedSchool(req, req.params.id);
  if (target.id === schoolIdOf(req.user) || target.id === homeOf(req.user)) {
    throw badRequest("Impossible de retirer votre établissement d'origine ou celui sur lequel vous travaillez.");
  }
  const counts = countsOf(target.id);
  const filled = Object.entries(counts).filter(([, n]) => Number(n) > 0);
  if (filled.length) {
    throw badRequest(`Cet établissement contient des données (${filled.map(([key, count]) => `${count} ${key}`).join(', ')}) : il ne peut pas être retiré.`);
  }
  const others = all('SELECT id FROM users WHERE tenant_id = ? AND id <> ?', target.id, req.user.id);
  if (others.length) throw badRequest('Des comptes sont encore rattachés à cet établissement.');

  consumeEmailCode({
    ticket: data.ticket, code: data.code, purpose: 'closure', userId: req.user.id,
    tenantId: target.id, context: closureCodeContext(target.id, 'remove-empty'),
  });
  recordAudit({
    req, action: 'etablissement.vide_retire', entity: 'tenant', entityId: target.id,
    after: { name: target.name, verifiedByEmail: true }, schoolId: target.id, tenantId: target.id,
  });
  run('DELETE FROM tenants WHERE id = ?', target.id);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, removed: target.id });
}));

export default router;
