/**
 * Clés d'accès des partenaires (API des résultats d'examens nationaux).
 *  - La clé complète n'est montrée qu'une fois, à la création ; seul son empreinte SHA-256 est stockée.
 *  - Une clé ne peut être créée qu'avec la référence et la date d'un accord écrit sur les données partagées.
 *  - Chaque appel authentifié est journalisé (méthode, chemin, statut, durée) sans contenu ni données personnelles.
 *  - Limite par clé : 300 requêtes par 15 minutes.
 */
import crypto from 'node:crypto';
import { all, get, run, now, uid } from './db.js';

export const PARTNER_SCOPES = Object.freeze(['national-exams:read']);
const KEY_PREFIX = 'snapk_';
const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_MAX = 300;
const buckets = new Map();

export const hashPartnerKey = (raw) => crypto.createHash('sha256').update(String(raw)).digest('hex');

function withinRateLimit(keyId) {
  const nowMs = Date.now();
  const entry = buckets.get(keyId) ?? { count: 0, since: nowMs };
  if (nowMs - entry.since > RATE_WINDOW_MS) {
    entry.count = 0;
    entry.since = nowMs;
  }
  entry.count += 1;
  buckets.set(keyId, entry);
  return entry.count <= RATE_MAX;
}

/** Crée une clé. Renvoie la clé en clair une seule fois. */
export function createPartnerKey({ name, organisation, agreementRef, agreementDate, actorId }) {
  const plain = `${KEY_PREFIX}${crypto.randomBytes(24).toString('base64url')}`;
  const id = uid('pak');
  run(`INSERT INTO partner_api_keys (id, name, organisation, key_prefix, key_hash, scopes, agreement_ref, agreement_date, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  id, name, organisation, plain.slice(0, 12), hashPartnerKey(plain), PARTNER_SCOPES.join(' '), agreementRef, agreementDate, actorId, now());
  return { id, key: plain };
}

export function findActivePartnerKey(raw) {
  if (typeof raw !== 'string' || !raw.startsWith(KEY_PREFIX)) return null;
  return get('SELECT * FROM partner_api_keys WHERE key_hash = ? AND revoked_at IS NULL', hashPartnerKey(raw)) ?? null;
}

export function partnerKeyView(row, since) {
  const calls = get('SELECT COUNT(*) AS n FROM partner_api_calls WHERE key_id = ? AND created_at >= ?', row.id, since)?.n ?? 0;
  const errors = get('SELECT COUNT(*) AS n FROM partner_api_calls WHERE key_id = ? AND status >= 400 AND created_at >= ?', row.id, since)?.n ?? 0;
  return {
    id: row.id,
    name: row.name,
    organisation: row.organisation,
    keyPrefix: row.key_prefix,
    scopes: row.scopes.split(' '),
    agreementRef: row.agreement_ref,
    agreementDate: row.agreement_date,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
    revokedReason: row.revoked_reason,
    calls7d: calls,
    errors7d: errors,
  };
}

export function recentPartnerCalls(keyId, limit = 50) {
  return all(`SELECT method, path, status, duration_ms AS durationMs, created_at AS createdAt
    FROM partner_api_calls WHERE key_id = ? ORDER BY created_at DESC LIMIT ?`, keyId, limit);
}

/** Vérifie la clé du partenaire, son périmètre et sa limite, puis journalise l'appel une fois la réponse envoyée. */
export function requirePartnerKey(scope) {
  return (req, res, next) => {
    const header = req.get('authorization') ?? '';
    const raw = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const key = findActivePartnerKey(raw);
    if (!key) return res.status(401).json({ error: 'Clé partenaire absente, invalide ou révoquée.' });
    if (!key.scopes.split(' ').includes(scope)) {
      return res.status(403).json({ error: 'Cette clé n’a pas accès à cette ressource.' });
    }
    if (!withinRateLimit(key.id)) {
      return res.status(429).json({ error: 'Trop de requêtes pour cette clé. Réessayez dans quelques minutes.' });
    }
    const started = Date.now();
    res.on('finish', () => {
      try {
        run('UPDATE partner_api_keys SET last_used_at = ? WHERE id = ?', now(), key.id);
        run(`INSERT INTO partner_api_calls (id, key_id, method, path, status, duration_ms, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
        uid('pac'), key.id, req.method, `${req.baseUrl}${req.path}`, res.statusCode, Date.now() - started, now());
      } catch {
        // Le journal ne doit jamais faire échouer la réponse au partenaire.
      }
    });
    req.partnerKey = { id: key.id, name: key.name };
    next();
  };
}
