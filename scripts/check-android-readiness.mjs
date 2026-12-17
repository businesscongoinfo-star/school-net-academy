/**
 * Préflight local des éléments PWA utilisés par l'emballage Android TWA.
 * Ne contacte aucun domaine et ne prétend pas valider un déploiement hébergé.
 */
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PUBLIC = resolve(ROOT, 'web/public');
const errors = [];
const passed = [];

function readText(path) {
  try {
    return readFileSync(resolve(ROOT, path), 'utf8');
  } catch {
    errors.push(`Fichier absent ou illisible : ${path}`);
    return '';
  }
}

let manifest;
try {
  manifest = JSON.parse(readText('web/public/manifest.webmanifest'));
} catch (error) {
  errors.push(`Le manifeste PWA n'est pas un JSON valide : ${error.message}`);
}

if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
  errors.push('Le manifeste PWA doit être un objet JSON.');
} else {
  for (const field of ['name', 'short_name', 'start_url', 'scope', 'display']) {
    if (typeof manifest[field] !== 'string' || !manifest[field].trim()) {
      errors.push(`Le champ manifest.${field} est requis.`);
    }
  }

  if (manifest.display !== 'standalone') {
    errors.push('Le manifeste PWA doit déclarer display="standalone" pour le parcours TWA prévu.');
  } else {
    passed.push('mode d’affichage standalone');
  }

  try {
    const manifestUrl = new URL('/manifest.webmanifest', 'https://pwa-preflight.invalid');
    const scopeUrl = new URL(manifest.scope || './', manifestUrl);
    const startUrl = new URL(manifest.start_url, manifestUrl);
    if (scopeUrl.origin !== manifestUrl.origin || startUrl.origin !== manifestUrl.origin) {
      errors.push('Le scope et le start_url doivent rester sur l’origine du manifeste.');
    } else {
      const scopePath = scopeUrl.pathname.endsWith('/') ? scopeUrl.pathname : `${scopeUrl.pathname}/`;
      const startUrlInScope = startUrl.pathname === scopeUrl.pathname || startUrl.pathname.startsWith(scopePath);
      if (!startUrlInScope) {
        errors.push(`Le start_url ${startUrl.pathname} n’est pas inclus dans le scope ${scopeUrl.pathname}.`);
      } else {
        passed.push(`start_url ${startUrl.pathname} inclus dans le scope ${scopeUrl.pathname}`);
      }
    }
  } catch {
    errors.push('Les valeurs manifest.start_url / manifest.scope sont des URL invalides.');
  }

  const icons = Array.isArray(manifest.icons) ? manifest.icons : [];
  if (!Array.isArray(manifest.icons)) errors.push('manifest.icons doit être un tableau.');

  const parsedPngs = [];
  for (const icon of icons) {
    if (!icon || typeof icon.src !== 'string') {
      errors.push('Chaque icône du manifeste doit déclarer un src.');
      continue;
    }

    let url;
    try {
      url = new URL(icon.src, 'https://pwa-preflight.invalid/manifest.webmanifest');
    } catch {
      errors.push(`URL d’icône invalide : ${icon.src}`);
      continue;
    }
    if (url.origin !== 'https://pwa-preflight.invalid') {
      errors.push(`L’icône ${icon.src} doit être hébergée sur la même origine que le manifeste.`);
      continue;
    }

    const relativePath = decodeURIComponent(url.pathname).replace(/^\/+/, '');
    const iconPath = resolve(PUBLIC, relativePath);
    const fromPublic = relative(PUBLIC, iconPath);
    if (fromPublic === '..' || fromPublic.startsWith(`..${sep}`) || isAbsolute(fromPublic)) {
      errors.push(`Chemin d’icône hors de web/public : ${icon.src}`);
      continue;
    }
    if (!existsSync(iconPath)) {
      errors.push(`Fichier d’icône absent : web/public/${relativePath}`);
      continue;
    }

    if (icon.type === 'image/png') {
      const bytes = readFileSync(iconPath);
      const validPng = bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      if (!validPng) {
        errors.push(`Le fichier annoncé comme PNG n’est pas un PNG valide : web/public/${relativePath}`);
        continue;
      }
      const width = bytes.readUInt32BE(16);
      const height = bytes.readUInt32BE(20);
      const declaredSizes = String(icon.sizes || '').split(/\s+/).filter(Boolean);
      if (declaredSizes.includes(`${width}x${height}`)) {
        parsedPngs.push({ icon, width, height });
      } else {
        errors.push(`Dimensions PNG incohérentes pour ${relativePath} : ${width}x${height}, manifest=${declaredSizes.join(' ') || 'absent'}.`);
      }
    }
  }

  const hasPngIcon = (size, purpose) => parsedPngs.some(({ icon, width, height }) => {
    const purposes = String(icon.purpose || 'any').split(/\s+/);
    return width === size && height === size && purposes.includes(purpose);
  });

  if (!hasPngIcon(192, 'any')) errors.push('Une icône PNG 192x192 purpose="any" est requise.');
  else passed.push('icône PNG 192x192');
  if (!hasPngIcon(512, 'any')) errors.push('Une icône PNG 512x512 purpose="any" est requise.');
  else passed.push('icône PNG 512x512');
  if (!hasPngIcon(512, 'maskable')) errors.push('Une icône PNG 512x512 purpose="maskable" est requise.');
  else passed.push('icône PNG maskable 512x512');
}

const html = readText('web/index.html');
if (html.includes('href="/manifest.webmanifest"')) passed.push('index.html référence le manifeste PWA');
else errors.push('web/index.html ne référence pas /manifest.webmanifest.');

const entry = readText('web/src/main.tsx');
if (entry.includes("navigator.serviceWorker.register('/sw.js')")) passed.push('service worker enregistré en production');
else errors.push('L’enregistrement de /sw.js n’a pas été trouvé dans web/src/main.tsx.');

const routes = readText('web/src/App.tsx');
const legal = readText('web/src/pages/Legal.tsx');
if (/path="\/confidentialite"/.test(routes) && /export function Privacy\s*\(/.test(legal)) {
  passed.push('route publique de politique de confidentialité présente');
} else {
  errors.push('La route publique /confidentialite ou sa page Privacy est absente.');
}

console.log('\n📱 Préflight PWA pour préparation Android / TWA\n');
for (const item of passed) console.log(`  ✓ ${item}`);
for (const error of errors) console.error(`  ✗ ${error}`);

if (errors.length) {
  console.error(`\n${errors.length} contrôle(s) à corriger.\n`);
  process.exitCode = 1;
} else {
  console.log('\n  ℹ Contrôle local uniquement : domaine, Digital Asset Links, signature, SDK Android et Play Console restent à configurer/valider.\n');
}
