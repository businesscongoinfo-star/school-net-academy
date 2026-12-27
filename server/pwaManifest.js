import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { get } from './db.js';
import { readContent } from './content.js';

/**
 * Manifeste d'installation de l'application. Le logo de la plateforme, déposé et
 * validé par la super-administration (section « Logo plateforme »), devient l'icône
 * de l'application installée : une variante 512 px (logo) et une variante 192 px
 * (icône). Chaque icône est déclarée avec sa taille réelle, lue dans le fichier.
 * Sans logo validé, les icônes par défaut sont utilisées.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const BASE_PATH = path.join(here, '..', 'web', 'public', 'manifest.webmanifest');
const FALLBACK = { name: 'School Net Academy', short_name: 'School Net', start_url: '/app', display: 'standalone', icons: [] };
const ASSET_URL = /^\/api\/content\/assets\/([a-f0-9]{32})$/;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg']);

let base = FALLBACK;
try { base = JSON.parse(fs.readFileSync(BASE_PATH, 'utf8')); } catch { /* manifeste de secours */ }

/** Largeur et hauteur lues dans l'en-tête du fichier (PNG ou JPEG), ou null. */
export function imageSize(buffer, type) {
  if (type === 'image/png') {
    if (buffer.length < 24 || buffer.subarray(12, 16).toString('latin1') !== 'IHDR') return null;
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  if (type === 'image/jpeg') {
    let offset = 2;
    while (offset + 9 < buffer.length) {
      if (buffer[offset] !== 0xff) return null;
      const marker = buffer[offset + 1];
      // SOF0 à SOF15, sauf DHT (C4), JPG (C8) et DAC (CC) : ce sont les marqueurs de dimensions.
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) };
      }
      offset += 2 + buffer.readUInt16BE(offset + 2);
    }
    return null;
  }
  return null;
}

/** Image validée pour une adresse d'asset donnée : `{ type, buffer, url, width, height }`, ou null. */
function platformImage(url) {
  const match = ASSET_URL.exec(String(url ?? '').trim());
  if (!match) return null;
  const row = get('SELECT value FROM site_content WHERE key = ?', `asset_${match[1]}`);
  if (!row) return null;
  let image;
  try { image = JSON.parse(row.value); } catch { return null; }
  if (!IMAGE_TYPES.has(image?.type) || typeof image.data !== 'string') return null;
  const buffer = Buffer.from(image.data, 'base64');
  const size = imageSize(buffer, image.type);
  // Une icône doit être carrée et d'au moins 192 px : sinon elle n'est pas déclarée.
  if (!size || size.width !== size.height || size.width < 192) return null;
  return { type: image.type, buffer, url: String(url).trim(), width: size.width, height: size.height };
}

/** Logo plateforme validé (variante 512 px) : `{ type, buffer, url, width, height }`, ou null. */
export function platformLogoImage() {
  return platformImage(readContent().content?.branding?.logoUrl);
}

/** Icône installée (variante 192 px) ; à défaut, le logo lui-même. */
export function platformIconImage() {
  const branding = readContent().content?.branding ?? {};
  return platformImage(branding.iconUrl) ?? platformImage(branding.logoUrl);
}

/** Icônes du manifeste issues du logo : chacune déclarée avec sa taille réelle. */
export function platformLogoIcons() {
  const branding = readContent().content?.branding ?? {};
  const seen = new Set();
  const icons = [];
  for (const image of [platformImage(branding.logoUrl), platformImage(branding.iconUrl)]) {
    if (!image) continue;
    const sizes = `${image.width}x${image.height}`;
    if (seen.has(sizes)) continue; // une seule icône par taille
    seen.add(sizes);
    icons.push({ src: image.url, sizes, type: image.type, purpose: 'any' });
  }
  return icons;
}

export function installManifest() {
  const platform = platformLogoIcons();
  const taken = new Set(platform.map((icon) => icon.sizes));
  // Une taille déjà fournie par le logo n'est pas répétée par l'icône par défaut ;
  // l'icône maskable par défaut garde son rôle propre.
  const defaults = (Array.isArray(base.icons) ? base.icons : [])
    .filter((icon) => icon.purpose === 'maskable' || !taken.has(icon.sizes));
  return { ...base, icons: [...platform, ...defaults] };
}
