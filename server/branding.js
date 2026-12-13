import { get } from './db.js';
import { badRequest } from './helpers.js';

/**
 * Identité visuelle d'un établissement sur les documents officiels.
 *
 * Une école achète la plateforme, mais les cartes et documents qu'elle remet
 * aux familles sont **ses** documents : ils doivent porter son nom, son logo,
 * sa signature et son cachet, à côté du nom de la plateforme qui les édite.
 *
 * Les valeurs sont stockées sur `tenants` (une image = une data URL), ce qui
 * les fait voyager avec l'instantané Supabase : une instance redémarrée les
 * retrouve, comme le reste des données de l'école.
 */

export const PLATFORM_NAME = 'School Net Academy';
export const PLATFORM_SHORT = 'SNA';

/** Taille maximale d'un logo, d'une signature ou d'un cachet (data URL). */
export const IMAGE_MAX = 300_000;

const CACHE_MS = 5_000;
const cache = new Map();

/** Initiales utilisées quand l'école n'a pas encore déposé son logo. */
export function schoolInitials(name) {
  const words = String(name ?? '')
    .replace(/[^\p{L}\p{N} ]/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const letters = words.slice(0, 3).map((word) => word[0]).join('').toUpperCase();
  return letters.slice(0, 3) || PLATFORM_SHORT;
}

/** Une image doit être un fichier image (data URL) ou une adresse https. */
export function cleanImage(value, label = 'Image') {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const image = String(value).trim();
  if (image.length > IMAGE_MAX) {
    throw badRequest(`${label} trop volumineuse (300 Ko maximum). Choisissez une image plus légère.`);
  }
  if (/^data:image\/(png|jpe?g|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(image)) return image;
  if (/^https?:\/\/\S+$/.test(image) && image.length <= 600) return image;
  throw badRequest(`${label} invalide : utilisez une image PNG, JPG, WebP ou SVG.`);
}

/** Vide le cache après une modification (la direction voit tout de suite). */
export function clearBrandingCache(schoolId) {
  if (schoolId) cache.delete(schoolId);
  else cache.clear();
}

/**
 * Identité de l'établissement, prête à être posée sur une carte ou un document.
 * Sans école (agent plateforme, page publique), on retombe sur la plateforme.
 */
export function brandingOf(schoolId) {
  const base = {
    schoolId: schoolId ?? null,
    schoolName: PLATFORM_NAME,
    schoolShort: PLATFORM_SHORT,
    city: null,
    logo: null,
    signature: null,
    stamp: null,
    signerName: null,
    signerTitle: null,
    platformName: PLATFORM_NAME,
    platformShort: PLATFORM_SHORT,
  };
  if (!schoolId) return base;

  const hit = cache.get(schoolId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

  const school = get(
    `SELECT id, name, kind, city, logo_url, signature_url, stamp_url,
            card_signer_name, card_signer_title
       FROM tenants WHERE id = ?`,
    schoolId,
  );
  if (!school) return base;

  // À défaut de signataire désigné, la carte est signée par la direction de
  // l'établissement : c'est le rôle qui engage l'école sur un document.
  let signer = null;
  if (!school.card_signer_name) {
    signer = get(
      `SELECT name, title, role FROM users
        WHERE tenant_id = ? AND role = 'admin'
        ORDER BY created_at LIMIT 1`,
      schoolId,
    );
  }

  const value = {
    ...base,
    schoolId: school.id,
    schoolName: school.name || PLATFORM_NAME,
    schoolShort: schoolInitials(school.name),
    city: school.city ?? null,
    logo: school.logo_url ?? null,
    signature: school.signature_url ?? null,
    stamp: school.stamp_url ?? null,
    signerName: school.card_signer_name || signer?.name || null,
    signerTitle: school.card_signer_title
      || signer?.title
      || (school.kind === 'universite' ? 'Le Recteur' : "Le Chef d'établissement"),
  };
  cache.set(schoolId, { at: Date.now(), value });
  return value;
}
