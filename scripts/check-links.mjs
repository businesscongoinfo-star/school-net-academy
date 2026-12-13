/**
 * Vérifie que chaque lien interne de l'application mène à une page qui existe.
 *
 * Un menu, un raccourci de tableau de bord ou une notification qui pointe vers
 * une adresse inconnue affiche la page 404 : l'utilisateur croit que la
 * fonctionnalité a disparu. Ce contrôle lit les routes déclarées dans
 * `web/src/App.tsx`, puis tous les liens `/app/...` et `/plateforme/...` du
 * code (interface **et** serveur, qui envoie des liens dans les notifications).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = process.cwd();

function walk(dir, filter) {
  const files = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist' || entry.startsWith('.')) continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) files.push(...walk(path, filter));
    else if (filter(entry)) files.push(path);
  }
  return files;
}

/* ------------------------------- Routes ---------------------------------- */

const appSource = readFileSync(join(ROOT, 'web/src/App.tsx'), 'utf8');
const routes = new Set();
for (const match of appSource.matchAll(/path="([^"{}]+)"/g)) {
  const path = match[1].replace(/\/+$/, '');
  // Les routes imbriquées de l'application sont déclarées sans préfixe
  // (`path="eleves"` sous `/app`).
  routes.add(path.startsWith('/') ? path || '/' : `/app/${path}`);
}

/* -------------------------------- Liens ---------------------------------- */

const files = [
  ...walk(join(ROOT, 'web/src'), (name) => /\.(tsx?|jsx?)$/.test(name)),
  ...walk(join(ROOT, 'server'), (name) => name.endsWith('.js')),
];
const links = new Map(); // lien → fichiers
for (const file of files) {
  const source = readFileSync(file, 'utf8');
  for (const match of source.matchAll(/['"`](\/(?:app|plateforme)(?:\/[\w-]+)*)(?:\?[^'"`]*)?['"`]/g)) {
    const link = match[1].replace(/\/+$/, '') || '/';
    if (!links.has(link)) links.set(link, new Set());
    links.get(link).add(relative(ROOT, file));
  }
}

const isKnown = (link) => [...routes].some((route) => (
  route === link
  || (route.includes(':') && link.startsWith(route.split('/:')[0]))
));

const broken = [...links.entries()].filter(([link]) => !isKnown(link));

/* ------------------------------- Rapport --------------------------------- */

console.log(`\n🔗 Liens internes — ${links.size} adresse(s) vérifiée(s) contre ${routes.size} route(s)\n`);
if (broken.length) {
  for (const [link, where] of broken) {
    console.log(`  ✗ ${link}`);
    for (const file of where) console.log(`      ${file}`);
  }
  console.log(`\n${broken.length} lien(s) sans page : corrigez l'adresse ou créez la route.\n`);
  process.exit(1);
}
console.log('  ✓ Aucun lien mort : menus, raccourcis, notifications et pages ciblent des routes existantes.\n');
