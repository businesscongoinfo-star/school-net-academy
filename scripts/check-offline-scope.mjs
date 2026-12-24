#!/usr/bin/env node
/**
 * Scénarios hors ligne : ce qui peut être lu sans réseau, ce qui peut être mis
 * en file d'attente, et ce qui ne quitte jamais l'appareil. Le module est chargé
 * directement ; la liste de lecture (non exportée) est relue dans le source.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const offlineSource = fs.readFileSync(path.join(root, 'web/src/lib/offline.ts'), 'utf8');
const swSource = fs.readFileSync(path.join(root, 'web/public/sw.js'), 'utf8');

let failures = 0;
const assert = (condition, label) => {
  if (condition) console.log(`  ✔ ${label}`);
  else { failures += 1; console.error(`  ✖ ${label}`); }
};

const { isOfflineQueueablePath, offlineScopeForPath } = await import(
  pathToFileURL(path.join(root, 'web/src/lib/offline.ts')).href
);

console.log('Saisies hors ligne (file d’attente)');
// Seules les routes dont le rejeu est idempotent (clientMutationId côté serveur) sont en file.
const queued = ['/students', '/attendance/mark', '/attendance/bulk',
  '/public/schools/ecole-1/admissions', '/public/admissions/dossier-1/documents'];
assert(queued.every((p) => isOfflineQueueablePath(p)), 'les saisies protégées par l’idempotence sont en file');
const notQueued = ['/finance/payments', '/payments', '/grades', '/messages', '/finance/invoices', '/students/abc/child-access'];
assert(notQueued.every((p) => !isOfflineQueueablePath(p)), 'paiements, notes, messages et accès ne sont jamais mis en file');

console.log('Lecture hors ligne (cache de l’appareil)');
const listMatch = offlineSource.match(/const OFFLINE_READ_PATHS = \[([\s\S]*?)\];/);
assert(Boolean(listMatch), 'la liste de lecture hors ligne est déclarée');
const readPaths = [...(listMatch?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]);
for (const expected of ['/dashboard', '/school/profile', '/modules', '/subjects', '/team', '/students', '/attendance']) {
  assert(readPaths.includes(expected), `${expected} est lisible hors ligne`);
}
for (const forbidden of ['/finance/invoices', '/finance/payments', '/payments', '/learning/tutor/conversations']) {
  assert(!readPaths.includes(forbidden), `${forbidden} n’est jamais gardé sur l’appareil`);
}
assert(offlineScopeForPath('/learning/tutor/conversations/1') === null, 'les échanges du tuteur ne sont pas mis en cache');

console.log('Service worker');
assert(/url\.pathname\.startsWith\('\/api\/'\)\)\s*return;/.test(swSource), 'le service worker ne met jamais /api en cache');

console.log('Synchronisation');
assert(/if \(response\.status === 409\)[\s\S]*?status: 'conflict'/.test(offlineSource), 'un conflit (409) est signalé et jamais écrasé');
assert(/response\.status === 401 \|\| response\.status === 402 \|\| response\.status === 403[\s\S]*?status: 'blocked'/.test(offlineSource), 'un refus d’accès bloque la file sans perte');

if (failures) {
  console.error(`\n${failures} scénario(s) hors ligne en échec.`);
  process.exit(1);
}
console.log('\n✓ Scénarios hors ligne vérifiés.');
