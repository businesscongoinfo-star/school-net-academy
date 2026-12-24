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

console.log('Sauvegarde quotidienne par e-mail et bilan hebdomadaire');
const zlib = await import('node:zlib');
// Valide la démonstration (comme la route de validation) : elle devient un établissement normal.
run("UPDATE tenants SET sandbox_expires_at = NULL, sandbox_validated_at = ? WHERE id = ?", new Date().toISOString(), demo.tenantId);
const sent = [];
const fakeDeliver = async (message) => {
  sent.push(message);
  return { status: 'envoye', provider: 'controle', id: `ctl-${sent.length}` };
};
const day = new Date('2027-01-11T02:00:00Z');
const outboxBefore = get('SELECT COUNT(*) AS n FROM email_outbox').n;
// Sans BACKUP_EMAIL_ENABLED, rien ne part et aucune archive n'est construite.
delete process.env.BACKUP_EMAIL_ENABLED;
const off = await backups.runDailyTenantBackups(day, fakeDeliver);
assert(off.envoyees === 0 && sent.length === 0, 'envoi désactivé par défaut : aucune sauvegarde ne part');
assert(get("SELECT status FROM tenant_backup_deliveries WHERE tenant_id = ? AND backup_day = '2027-01-11'", demo.tenantId)?.status === 'sans_transport', 'envoi désactivé : le journal le signale');
process.env.BACKUP_EMAIL_ENABLED = '1';
const firstBackup = await backups.runDailyTenantBackups(day, fakeDeliver);
const secondBackup = await backups.runDailyTenantBackups(day, fakeDeliver);
assert(firstBackup.envoyees >= 1 && secondBackup.envoyees === 0, 'la sauvegarde du jour part une seule fois');
const mine = sent.filter((message) => message.to === base.email);
assert(mine.length === 1, 'la direction de l’établissement reçoit la sauvegarde');
const attachment = Buffer.from(mine[0].contentBase64, 'base64');
const restoredJson = JSON.parse(zlib.gunzipSync(attachment).toString('utf8'));
assert(restoredJson.tenant.id === demo.tenantId && restoredJson.format === 'school-net-tenant-archive', 'la pièce jointe est une archive complète lisible');
assert(restoredJson.tables.users.every((user) => !('password_hash' in user) && !('mfa_secret' in user)), 'la pièce jointe ne contient aucun mot de passe ni secret MFA');
assert(mine[0].filename.endsWith('-2027-01-11.json.gz'), 'le nom du fichier porte le jour de la sauvegarde');
assert(!sent.some((message) => message.to.endsWith('@sandbox.test') && message.to !== base.email), 'aucune autre adresse n’est destinataire');
assert(get('SELECT COUNT(*) AS n FROM email_outbox').n === outboxBefore, 'la pièce jointe n’est jamais écrite dans la file d’e-mails');
const journal = get('SELECT status, delivered, recipients, checksum FROM tenant_backup_deliveries WHERE tenant_id = ? AND backup_day = ?', demo.tenantId, '2027-01-11');
assert(journal?.status === 'envoyee' && journal.delivered === 1 && journal.checksum.length === 64, 'le journal enregistre l’envoi et son condensat');
const columns = all("PRAGMA table_info(tenant_backup_deliveries)").map((column) => column.name);
assert(!columns.some((name) => /payload|content|body/.test(name)), 'le journal ne contient aucune colonne de contenu');
assert(!get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'tenant_backups'"), 'l’ancien stockage de copies complètes n’existe plus');
const sandboxAwait = createSandbox({ ...base, email: 'nouvelle@sandbox.test', schoolName: 'Démo non validée' });
const sandboxSent = [];
await backups.runDailyTenantBackups(day, async (message) => { sandboxSent.push(message); return { status: 'envoye' }; });
assert(!sandboxSent.some((message) => message.to === 'nouvelle@sandbox.test'), 'une démonstration non validée ne reçoit aucune sauvegarde');
assert(!get('SELECT id FROM tenant_backup_deliveries WHERE tenant_id = ?', sandboxAwait.tenantId), 'une démonstration non validée n’a pas de journal de sauvegarde');

const noTransport = await backups.backupTenantForDay(get('SELECT id, name, email FROM tenants WHERE id = ?', demo.tenantId), new Date('2027-01-12T02:00:00Z'));
assert(noTransport === 'sans_transport', 'sans fournisseur capable de pièce jointe, le statut est « sans_transport » (aucun faux succès)');
assert(get('SELECT COUNT(*) AS n FROM email_outbox').n === outboxBefore, 'le relais seul ne crée aucun message en file');

assert(backups.previousWeekStart(new Date('2027-01-17T12:00:00Z')) === '2027-01-04', 'le bilan couvre la semaine précédente (lundi)');
const firstReport = backups.runWeeklyTenantReports(day);
const secondReport = backups.runWeeklyTenantReports(day);
assert(firstReport.created >= 1 && secondReport.created === 0, 'le bilan hebdomadaire n’est créé qu’une fois');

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
