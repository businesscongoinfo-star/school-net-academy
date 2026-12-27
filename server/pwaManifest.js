import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { get } from './db.js';
import { readContent } from './content.js';

/**
 * Manifeste d'installation de l'application. Le logo de la plateforme, déposé et
 * validé par la super-administration (section « Logo plateforme »), devient l'icône
 * de l'application installée. Sans logo validé, les icônes par défaut sont utilisées.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const BASE_PATH = path.join(here, '..', 'web', 'public', 'manifest.webmanifest');
const FALLBACK = { name: 'School Net Academy', short_name: 'School Net', start_url: '/app', display: 'standalone', icons: [] };
const ASSET_URL = /^\/api\/content\/assets\/([a-f0-9]{32})$/;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg']);

let base = FALLBACK;
try { base = JSON.parse(fs.readFileSync(BASE_PATH, 'utf8')); } catch { /* manifeste de secours */ }

/**
 * Image du logo plateforme validé : `{ type, buffer }`, ou null si aucun logo
 * utilisable n'est enregistré. Même source pour l'en-tête, le manifeste et
 * l'icône iPhone : l'icône installée reste identique au logo affiché.
 */
export function platformLogoImage() {
  const logoUrl = String(readContent().content?.branding?.logoUrl ?? '').trim();
  const match = ASSET_URL.exec(logoUrl);
  if (!match) return null;
  const row = get('SELECT value FROM site_content WHERE key = ?', `asset_${match[1]}`);
  if (!row) return null;
  let image;
  try { image = JSON.parse(row.value); } catch { return null; }
  if (!IMAGE_TYPES.has(image?.type) || typeof image.data !== 'string') return null;
  return { type: image.type, buffer: Buffer.from(image.data, 'base64'), url: logoUrl };
}

/** Icônes du manifeste issues du logo validé ; vide si aucun logo utilisable n'est enregistré. */
export function platformLogoIcons() {
  const logo = platformLogoImage();
  if (!logo) return [];
  return ['192x192', '512x512'].map((sizes) => ({ src: logo.url, sizes, type: logo.type, purpose: 'any' }));
}

export function installManifest() {
  const defaults = Array.isArray(base.icons) ? base.icons : [];
  return { ...base, icons: [...platformLogoIcons(), ...defaults] };
}
