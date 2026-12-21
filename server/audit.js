import { all, get, run, now, uid } from './db.js';

/**
 * Journal d'audit — mémoire de toutes les actions sensibles.
 *
 * Chaque entrée conserve : l'auteur (identifiant, nom, rôle), l'établissement,
 * l'action, l'entité touchée, la valeur avant / après, l'adresse IP, le
 * navigateur et la date. Le journal est en lecture seule côté API : aucune
 * route ne permet de le modifier ou de le supprimer.
 *
 * Les valeurs sont stockées en JSON *déjà élagué* (voir `snapshot`) : on ne
 * conserve jamais un mot de passe, un jeton, une image ou une donnée bancaire.
 */

const SENSITIVE_KEYS = [
  'password', 'passwordhash', 'newpassword', 'currentpassword', 'temporarypassword',
  'token', 'secret', 'apikey', 'api_key', 'authorization', 'cookie', 'photourl',
  'photo_url', 'photothumb', 'photo_thumb', 'photo', 'signature', 'privatekey',
];

const MAX_JSON = 4000;

function isSensitive(key) {
  const flat = String(key).toLowerCase().replace(/[_-]/g, '');
  return SENSITIVE_KEYS.some((needle) => flat.includes(needle.replace(/[_-]/g, '')));
}

function scrub(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (depth > 3) return '[…]';
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => scrub(item, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (isSensitive(key)) { out[key] = '[masqué]'; continue; }
      out[key] = scrub(item, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string' && value.length > 400) return `${value.slice(0, 400)}…`;
  return value;
}

function toJson(value) {
  if (value === undefined) return null;
  if (value === null) return null;
  const text = JSON.stringify(scrub(value));
  if (text === undefined) return null;
  return text.length > MAX_JSON ? `${text.slice(0, MAX_JSON)}…` : text;
}

function valueFromAuditJson(text) {
  if (!text) return null;
  try { return JSON.parse(text); } catch { return text; }
}

/** Adresse réelle du client (derrière le proxy Vercel). */
export function clientIp(req) {
  const header = req?.headers?.['x-forwarded-for'];
  if (typeof header === 'string' && header.length) return header.split(',')[0].trim().slice(0, 60);
  const real = req?.headers?.['x-real-ip'];
  if (typeof real === 'string' && real.length) return real.slice(0, 60);
  return String(req?.ip ?? req?.socket?.remoteAddress ?? '').slice(0, 60) || null;
}

/**
 * Enregistre une action sensible.
 *
 * @param {object} params
 * @param {object} params.req        requête Express (auteur + IP + agent)
 * @param {string} params.action     verbe métier (« paiement.modifie », …)
 * @param {string} [params.entity]   type d'entité (« payment », « student »…)
 * @param {string} [params.entityId] identifiant de l'entité
 * @param {any}    [params.before]   valeur avant modification
 * @param {any}    [params.after]    valeur après modification
 * @param {string} [params.schoolId] école concernée (par défaut celle de l'auteur)
 * @param {string} [params.tenantId] établissement concerné
 */
export function recordAudit({
  req = null, action, entity = null, entityId = null, before = null, after = null,
  schoolId = null, tenantId = null,
}) {
  if (!action) return null;
  const user = req?.user ?? null;
  const id = uid('aud');
  const resolvedSchool = schoolId ?? req?.schoolId ?? user?.schoolId ?? null;
  const resolvedTenant = tenantId ?? user?.tenantId ?? resolvedSchool ?? null;
  const actionText = String(action).slice(0, 80);
  const entityText = entity ? String(entity).slice(0, 60) : null;
  const entityIdText = entityId ? String(entityId).slice(0, 80) : null;
  const beforeJson = toJson(before);
  const afterJson = toJson(after);
  try {
    run(
      `INSERT INTO audit_log (id, tenant_id, school_id, user_id, user_name, user_role, action,
         entity, entity_id, before_json, after_json, ip, user_agent, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      resolvedTenant,
      resolvedSchool,
      user?.id ?? null,
      user?.name ?? 'Système',
      user?.platformRole ? `plateforme:${user.platformRole}` : (user?.role ?? null),
      actionText,
      entityText,
      entityIdText,
      beforeJson,
      afterJson,
      clientIp(req),
      String(req?.headers?.['user-agent'] ?? '').slice(0, 240) || null,
      now(),
    );
  } catch {
    // Le journal ne doit jamais faire échouer l'action métier.
    return null;
  }
  if (req) {
    if (!Array.isArray(req.businessAuditEvents)) req.businessAuditEvents = [];
    if (req.businessAuditEvents.length < 100) {
      req.businessAuditEvents.push({
        id, action: actionText, entity: entityText, entityId: entityIdText,
        schoolId: resolvedSchool, tenantId: resolvedTenant,
        before: valueFromAuditJson(beforeJson), after: valueFromAuditJson(afterJson),
      });
    }
  }
  return id;
}

const parseJson = (value) => {
  if (!value) return null;
  try { return JSON.parse(value); } catch { return value; }
};

export function auditRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    action: row.action,
    entity: row.entity,
    entityId: row.entity_id,
    userName: row.user_name,
    userId: row.user_id,
    userRole: row.user_role,
    schoolId: row.school_id,
    tenantId: row.tenant_id,
    before: parseJson(row.before_json),
    after: parseJson(row.after_json),
    ip: row.ip,
    userAgent: row.user_agent,
    createdAt: row.created_at,
  };
}

/**
 * Liste paginée du journal.
 * Le périmètre est fourni par l'appelant : une école ne voit que son journal,
 * la plateforme voit tout (ou un établissement précis).
 */
export function listAudit({
  scopeSql = '1 = 1', scopeParams = [], search = '', action = '', entity = '',
  from = '', to = '', limit = 100, offset = 0,
} = {}) {
  const filters = [scopeSql];
  const params = [...scopeParams];
  if (search) {
    filters.push('(action LIKE ? OR user_name LIKE ? OR entity LIKE ? OR entity_id LIKE ?)');
    const q = `%${search}%`;
    params.push(q, q, q, q);
  }
  if (action) { filters.push('action LIKE ?'); params.push(`${action}%`); }
  if (entity) { filters.push('entity = ?'); params.push(entity); }
  if (from) { filters.push('created_at >= ?'); params.push(from); }
  if (to) { filters.push('created_at <= ?'); params.push(`${to}T23:59:59.999Z`); }

  const where = filters.join(' AND ');
  const total = get(`SELECT COUNT(*) AS c FROM audit_log WHERE ${where}`, ...params)?.c ?? 0;
  const rows = all(
    `SELECT * FROM audit_log WHERE ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    ...params, Math.min(Number(limit) || 100, 500), Math.max(Number(offset) || 0, 0),
  );
  const actions = all(`SELECT DISTINCT action FROM audit_log WHERE ${scopeSql} ORDER BY action`, ...scopeParams)
    .map((row) => row.action);
  return { items: rows.map(auditRow), total, actions };
}
