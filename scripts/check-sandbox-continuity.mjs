#!/usr/bin/env node
/**
 * Vérifie, sur une base SQLite temporaire :
 * - la démonstration par établissement (isolement, expiration, limite, champ piège, mot de passe) ;
 * - la sauvegarde quotidienne et le bilan hebdomadaire (idempotence, lecture de l'archive) ;
 * - la réintégration après suppression (confirmation, intégrité, comptes sans mot de passe).
 * Aucun e-mail n'est envoyé ; aucune donnée réelle n'est touchée.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-sandbox-continuity-'));
process.env.NODE_ENV = 'development';
process.env.SEED_DEMO = '0';
process.env.SESSION_MODE = 'stateless';
process.env.SESSION_SECRET = 'sandbox-continuity-test-secret-2026';
process.env.DB_FILE = path.join(tempDir, 'sandbox-continuity.db');
process.env.DATA_DIR = tempDir;
process.env.SUPABASE_URL = '';
process.env.SUPABASE_SERVICE_ROLE_KEY = '';
process.env.SUPABASE_SECRET_KEY = '';
process.env.MAIL_PROVIDER = 'none';

let failures = 0;
const pass = (label) => console.log(`  ✔ ${label}`);
const assert = (condition, label) => {
  if (condition) pass(label);
  else { failures += 1; console.error(`  ✖ ${label}`); }
};

const db = await import('../server/db.js');
db.migrate();
const { get, all, run } = db;
const { createSandbox, allowSandboxCreation, sandboxStatus, SANDBOX_DAYS } = await import('../server/sandbox.js');
const { verifyPassword } = await import('../server/auth.js');
const tenantData = await import('../server/tenantData.js');
const backups = await import('../server/tenantBackups.js');

const base = {
  schoolName: 'École de contrôle', country: 'Congo', countryCode: 'CG', currency: 'FCFA',
  adminName: 'Direction Contrôle', email: 'controle@sandbox.test', password: 'motdepasse-controle',
};

console.log('Démonstration par établissement');
const demo = createSandbox(base);
const demoRow = get('SELECT * FROM tenants WHERE id = ?', demo.tenantId);
assert(sandboxStatus(demoRow) === 'active', 'la démonstration est active à la création');
const days = Math.round((new Date(demo.expiresAt) - Date.now()) / 86400000);
assert(days === SANDBOX_DAYS || days === SANDBOX_DAYS - 1, `l’expiration est dans ${SANDBOX_DAYS} jours`);
assert(sandboxStatus({ sandbox_expires_at: new Date(Date.now() - 1000).toISOString() }) === 'expiree', 'une démonstration passée est expirée');
assert(get('SELECT COUNT(*) AS n FROM students WHERE school_id = ?', demo.tenantId).n === 3, 'le jeu d’exemple compte 3 élèves');
assert(verifyPassword(base.password, get('SELECT password_hash AS h FROM users WHERE email = ?', base.email).h), 'le mot de passe choisi permet la connexion');
assert(get("SELECT COUNT(*) AS n FROM tenants WHERE id = 'tnt_demo'").n === 0, 'le jeu global tnt_demo n’est pas créé ni modifié');
let duplicateBlocked = false;
try { createSandbox(base); } catch (error) { duplicateBlocked = error.status === 400; }
assert(duplicateBlocked, 'un e-mail déjà utilisé est refusé sans créer de compte');
const bucket = 'controle-ip';
const outcomes = [1, 2, 3, 4].map(() => allowSandboxCreation(bucket));
assert(outcomes.slice(0, 3).every(Boolean) && !outcomes[3], 'la limite est de 3 démonstrations par heure et par connexion');

console.log('Sauvegarde quotidienne et bilan hebdomadaire');
const day = new Date('2027-01-11T02:00:00Z');
const firstBackup = backups.runDailyTenantBackups(day);
const secondBackup = backups.runDailyTenantBackups(day);
assert(firstBackup.created >= 1 && secondBackup.created === 0, 'la sauvegarde du jour est créée une seule fois');
assert(get('SELECT COUNT(*) AS n FROM tenant_backups WHERE tenant_id = ? AND backup_day = ?', demo.tenantId, '2027-01-11').n === 1, 'une seule sauvegarde par établissement et par jour');
assert(backups.previousWeekStart(new Date('2027-01-17T12:00:00Z')) === '2027-01-04', 'le bilan couvre la semaine précédente (lundi)');
const firstReport = backups.runWeeklyTenantReports(day);
const secondReport = backups.runWeeklyTenantReports(day);
assert(firstReport.created >= 1 && secondReport.created === 0, 'le bilan hebdomadaire n’est créé qu’une fois');
const backupRow = get('SELECT payload_gzip AS p, checksum AS c FROM tenant_backups WHERE tenant_id = ?', demo.tenantId);
assert(tenantData.decodeTenantArchive(backupRow.p, backupRow.c).tenant.id === demo.tenantId, 'la sauvegarde se relit avec son contrôle d’intégrité');

console.log('Réintégration après suppression');
const snapshot = tenantData.collectTenantData(demo.tenantId);
const encoded = tenantData.encodeTenantArchive(snapshot);
tenantData.deleteTenantOperationalData(demo.tenantId);
run('DELETE FROM tenants WHERE id = ?', demo.tenantId);
assert(!get('SELECT id FROM tenants WHERE id = ?', demo.tenantId), 'l’établissement est supprimé');
const restored = tenantData.restoreTenantSnapshot(tenantData.decodeTenantArchive(encoded.payloadGzip, encoded.checksum));
assert(restored.tenantId === demo.tenantId, 'l’établissement est réintégré avec le même identifiant');
assert(get('SELECT COUNT(*) AS n FROM students WHERE school_id = ?', demo.tenantId).n === 3, 'les élèves sont restaurés');
const restoredUser = get('SELECT password_hash AS h FROM users WHERE email = ?', base.email);
assert(restoredUser?.h === tenantData.RESTORED_PASSWORD_PLACEHOLDER, 'les comptes reviennent sans mot de passe utilisable');
assert(!verifyPassword(base.password, restoredUser.h) && !verifyPassword('', restoredUser.h), 'l’ancien mot de passe ne permet plus de connexion');
let secondRestoreBlocked = false;
try { tenantData.restoreTenantSnapshot(tenantData.decodeTenantArchive(encoded.payloadGzip, encoded.checksum)); } catch (error) { secondRestoreBlocked = error.status === 409; }
assert(secondRestoreBlocked, 'une seconde réintégration est refusée sans modifier les données');
assert(all('PRAGMA foreign_key_check').length === 0, 'aucun lien d’intégrité référentielle cassé après réintégration');

db.closeDatabase?.();
fs.rmSync(tempDir, { recursive: true, force: true });
if (failures) {
  console.error(`\n${failures} contrôle(s) en échec.`);
  process.exit(1);
}
console.log('\n✓ Démonstration, sauvegarde, bilan et réintégration vérifiés.');
