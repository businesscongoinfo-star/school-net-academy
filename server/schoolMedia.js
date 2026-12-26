import path from 'node:path';
import { all, get, now, run, uid } from './db.js';
import { badRequest, notFound } from './helpers.js';

/**
 * Couvertures et supports rattachés aux ouvrages de la bibliothèque et aux
 * cours en ligne. Les fichiers sont stockés en base64 (comme la boutique de
 * ressources) et vérifiés à l'envoi : type déclaré, taille et signature.
 */

const MB = 1024 * 1024;
export const MEDIA_LIMITS = Object.freeze({
  coverBytes: 1.5 * MB,
  supportBytes: 5 * MB,
  supportsPerOwner: 12,
});

const IMAGE_MIMES = new Map([
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
]);
const SUPPORT_MIMES = new Map([
  ...IMAGE_MIMES,
  ['application/pdf', 'pdf'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx'],
]);
const DATA_URL = /^data:([^;,]+);base64,([A-Za-z0-9+/]+={0,2})$/;
const OWNER_KINDS = new Set(['book', 'course']);

function signatureMatches(mime, bytes) {
  if (mime === 'application/pdf') return bytes.subarray(0, 5).toString('ascii') === '%PDF-';
  if (mime === 'image/png') return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (mime === 'image/jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mime === 'image/webp') return bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP';
  // Documents Office : conteneurs ZIP.
  return bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
}

function cleanText(value, max) {
  return String(value ?? '').replace(/[\r\n\0]/g, ' ').trim().slice(0, max);
}

/** Valide un envoi (`role`, `data` base64, `fileName`, `title` facultatif). */
export function parseMediaUpload(body = {}) {
  const role = body.role;
  if (role !== 'cover' && role !== 'support') throw badRequest('Type de fichier inconnu.');
  const allowed = role === 'cover' ? IMAGE_MIMES : SUPPORT_MIMES;
  const match = typeof body.data === 'string' ? body.data.match(DATA_URL) : null;
  if (!match || !allowed.has(match[1])) {
    throw badRequest(role === 'cover'
      ? 'Image acceptée : JPEG, PNG ou WebP.'
      : 'Support accepté : PDF, Word, PowerPoint, Excel ou image.');
  }
  const max = role === 'cover' ? MEDIA_LIMITS.coverBytes : MEDIA_LIMITS.supportBytes;
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length < 12 || bytes.length > max) {
    throw badRequest(`Fichier trop volumineux : maximum ${role === 'cover' ? '1,5' : '5'} Mo.`);
  }
  if (!signatureMatches(match[1], bytes)) throw badRequest('Le contenu du fichier ne correspond pas à son format.');
  const ext = allowed.get(match[1]);
  const fileName = path.basename(cleanText(body.fileName, 200)).slice(0, 140) || `fichier.${ext}`;
  return {
    role,
    mime: match[1],
    bytes,
    fileName,
    title: cleanText(body.title, 120) || null,
  };
}

/** Enregistre un envoi. Une seule couverture par propriétaire ; plafond de supports. */
export function saveMedia({ ownerKind, ownerId, schoolId, userId, upload }) {
  if (!OWNER_KINDS.has(ownerKind)) throw badRequest('Propriétaire inconnu.');
  if (upload.role === 'cover') {
    run(`DELETE FROM school_media WHERE school_id = ? AND owner_kind = ? AND owner_id = ? AND role = 'cover'`,
      schoolId, ownerKind, ownerId);
  } else {
    const count = get(`SELECT COUNT(*) AS c FROM school_media WHERE school_id = ? AND owner_kind = ? AND owner_id = ? AND role = 'support'`,
      schoolId, ownerKind, ownerId).c;
    if (count >= MEDIA_LIMITS.supportsPerOwner) {
      throw badRequest(`Vous pouvez ajouter au plus ${MEDIA_LIMITS.supportsPerOwner} supports par élément.`);
    }
  }
  const id = uid('med');
  const data = `data:${upload.mime};base64,${upload.bytes.toString('base64')}`;
  run(`INSERT INTO school_media (id, school_id, owner_kind, owner_id, role, title, file_name, mime, file_size,
         file_data, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  id, schoolId, ownerKind, ownerId, upload.role, upload.title, upload.fileName, upload.mime,
  upload.bytes.length, data, userId ?? null, now());
  return id;
}

export function removeMedia({ ownerKind, ownerId, schoolId, mediaId }) {
  const row = get('SELECT id FROM school_media WHERE id = ? AND school_id = ? AND owner_kind = ? AND owner_id = ?',
    mediaId, schoolId, ownerKind, ownerId);
  if (!row) throw notFound('Fichier introuvable.');
  run('DELETE FROM school_media WHERE id = ?', mediaId);
}

/** Métadonnées publiques d'un fichier (sans contenu). */
function publicRow(row, basePath) {
  return {
    id: row.id,
    role: row.role,
    title: row.title ?? null,
    fileName: row.fileName,
    mime: row.mime,
    size: Number(row.size) || 0,
    url: `${basePath}/${encodeURIComponent(row.ownerId)}/media/${encodeURIComponent(row.id)}`,
  };
}

/**
 * Ajoute `coverUrl` et `supports` à chaque élément (ouvrage ou cours) de `items`.
 * Une seule requête, quel que soit le nombre d'éléments.
 */
export function attachMedia(items, { ownerKind, schoolId, basePath, handle = null }) {
  const ids = items.map((item) => item.id);
  const byOwner = new Map();
  const ready = handle
    ? Boolean(handle.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='school_media'").get())
    : true;
  if (ids.length && ready) {
    const sql = `SELECT id, owner_id AS ownerId, role, title, file_name AS fileName, mime, file_size AS size
        FROM school_media WHERE school_id = ? AND owner_kind = ? AND owner_id IN (${ids.map(() => '?').join(',')})
        ORDER BY created_at, rowid`;
    const params = [schoolId, ownerKind, ...ids];
    const rows = handle ? handle.prepare(sql).all(...params) : all(sql, ...params);
    for (const row of rows) {
      if (!byOwner.has(row.ownerId)) byOwner.set(row.ownerId, []);
      byOwner.get(row.ownerId).push(publicRow(row, basePath));
    }
  }
  for (const item of items) {
    const media = byOwner.get(item.id) ?? [];
    const cover = media.find((entry) => entry.role === 'cover') ?? null;
    item.coverId = cover?.id ?? null;
    item.coverUrl = cover?.url ?? null;
    item.supports = media.filter((entry) => entry.role === 'support');
  }
  return items;
}

/** Liste complète (couverture + supports) d'un élément. */
export function mediaOf({ ownerKind, ownerId, schoolId, basePath }) {
  const media = attachMedia([{ id: ownerId }], { ownerKind, schoolId, basePath })[0];
  return { coverUrl: media.coverUrl, supports: media.supports };
}

/** Fichier brut pour l'envoi HTTP, ou `null` si introuvable ou corrompu. */
export function mediaRow({ ownerKind, ownerId, schoolId, mediaId }) {
  return get(`SELECT id, role, title, file_name AS fileName, mime, file_data AS fileData
      FROM school_media WHERE id = ? AND school_id = ? AND owner_kind = ? AND owner_id = ?`,
  mediaId, schoolId, ownerKind, ownerId) ?? null;
}

export function sendMedia(res, row) {
  const match = String(row?.fileData ?? '').match(DATA_URL);
  if (!match || match[1] !== row.mime) throw notFound('Fichier introuvable.');
  const bytes = Buffer.from(match[2], 'base64');
  if (!bytes.length || !signatureMatches(row.mime, bytes)) throw notFound('Fichier introuvable.');
  const fileName = path.basename(cleanText(row.fileName || 'fichier', 200)).slice(0, 140) || 'fichier';
  res.set('Cache-Control', 'private, no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Content-Security-Policy', "default-src 'none'; sandbox");
  res.set('Content-Type', row.mime);
  res.set('Content-Length', String(bytes.length));
  res.set('Content-Disposition', `inline; filename="fichier"; filename*=UTF-8''${encodeURIComponent(fileName)}`);
  res.end(bytes);
}
