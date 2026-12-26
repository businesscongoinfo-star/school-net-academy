/**
 * Contrôle des libellés de colonnes du bulletin : un enregistrement avec les dix libellés
 * doit réussir ; les clés inconnues sont ignorées ; aucune clé inconnue n'est stockée.
 * Lancer avec : node scripts/check-report-headings.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-headings-'));
process.env.NODE_ENV = 'test';
process.env.SEED_DEMO = '0';
process.env.STUDENT_PORTAL_ENABLED = '0';
process.env.DB_FILE = path.join(temp, 'school-net.db');

const { migrate, closeDatabase } = await import('../server/db.js');
const { HEADING_KEYS, saveCountryReportProfile, effectiveCountryProfile } = await import('../server/reportProfiles.js');

let failures = 0;
const check = (label, fn) => {
  try { fn(); console.log(`  ✔ ${label}`); }
  catch (error) { failures += 1; console.error(`  ✘ ${label}: ${error.message}`); }
};

console.log('Libellés de colonnes du bulletin');
migrate();

check('the header list has the ten columns used by the bulletin', () => {
  assert.deepEqual(HEADING_KEYS.slice().sort(), ['appreciation', 'class', 'classAverage', 'coefficient', 'credits', 'matricule', 'rank', 'section', 'student', 'subject'].sort());
});

check('saving the ten headings succeeds and stores them', () => {
  const headings = Object.fromEntries(HEADING_KEYS.map((key) => [key, `${key} CG`]));
  const saved = saveCountryReportProfile('CG', { headings }, { actorId: 'check' });
  const profile = effectiveCountryProfile('CG');
  assert.equal(profile.headings.student, 'student CG', JSON.stringify(profile.headings));
  assert.equal(profile.headings.appreciation, 'appreciation CG');
  assert.ok(saved);
});

check('unknown heading keys are ignored, not stored', () => {
  saveCountryReportProfile('CG', { headings: { class: 'Classe CG', inconnue: 'x' } }, { actorId: 'check' });
  const profile = effectiveCountryProfile('CG');
  assert.equal(profile.headings.class, 'Classe CG');
  assert.equal(Object.prototype.hasOwnProperty.call(profile.headings, 'inconnue'), false);
});

closeDatabase();
fs.rmSync(temp, { recursive: true, force: true });
if (failures) { console.error(`\n${failures} échec(s).`); process.exit(1); }
console.log('\n✓ Libellés de colonnes : OK');
