/**
 * Vérifie la réparation du schéma après la migration des rôles du personnel.
 *
 * Incident constaté en production (instance Render restaurée depuis Supabase) :
 * la connexion répondait « Une erreur interne est survenue ». En cause,
 * `ensureStaffRoleSupport()` renommait `users` en `users_legacy_migration` ;
 * depuis SQLite 3.25 ce RENAME réécrit les références des autres tables, donc
 * `sessions` gardait `REFERENCES users_legacy_migration(id)` — une table
 * supprimée juste après. Toute ouverture de session échouait alors avec
 * « no such table: main.users_legacy_migration ».
 *
 * Le test reproduit une base abîmée puis vérifie que `migrate()` la répare.
 *
 * Usage : node scripts/check-schema-repair.mjs
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-schema-'));
const file = path.join(tmp, 'school-net.db');

let failures = 0;
const ok = (name, detail = '') => console.log(`  ✔ ${name}${detail ? ` — ${detail}` : ''}`);
const ko = (name, detail = '') => { failures += 1; console.log(`  ✘ ${name}${detail ? ` — ${detail}` : ''}`); };

function migrate() {
  const result = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', "const m = await import('./server/db.js'); m.migrate();"],
    { cwd: root, env: { ...process.env, DB_FILE: file, SESSION_MODE: 'stateful' }, encoding: 'utf8' },
  );
  if (result.status !== 0) {
    throw new Error(`migrate() a échoué : ${(result.stderr || result.stdout || '').trim().split('\n').slice(-3).join(' | ')}`);
  }
}

/** Ramène la base à l'état d'une instance touchée par l'ancienne migration. */
function corrompre(db) {
  const usersSql = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'users'").get().sql;
  const oldSql = usersSql.replace("'staff'", "'jamais_utilise'").replace('CREATE TABLE users', 'CREATE TABLE users_old');
  const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  const liste = cols.map((c) => `"${c}"`).join(', ');
  const valeurs = cols.map((c) => (c === 'role' ? "CASE WHEN role = 'staff' THEN 'admin' ELSE role END" : `"${c}"`)).join(', ');
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('PRAGMA legacy_alter_table = ON');
  db.exec(oldSql);
  db.exec(`INSERT INTO users_old (${liste}) SELECT ${valeurs} FROM users`);
  const total = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  db.exec('DROP TABLE users');
  db.exec('ALTER TABLE users_old RENAME TO users');
  // Référence cassée laissée par l'ancienne migration.
  db.exec('DROP TABLE IF EXISTS sessions');
  db.exec(`CREATE TABLE sessions (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users_legacy_migration(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  )`);
  const ts = new Date().toISOString();
  const insertTenant = db.prepare(`INSERT INTO tenants
    (id, name, kind, country, country_code, currency, created_at, updated_at)
    VALUES (?, ?, ?, 'Congo', 'CG', 'XAF', ?, ?)`);
  insertTenant.run('legacy-type-ecole', 'Ancienne école', 'ecole', ts, ts);
  insertTenant.run('legacy-type-universite', 'Ancienne université', 'universite', ts, ts);
  insertTenant.run('legacy-type-mixte', 'Ancien groupe mixte', 'mixte', ts, ts);
  db.exec('ALTER TABLE tenants DROP COLUMN institution_type');
  const sessionsSql = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'sessions'").get().sql;
  const lessonColumnsBefore = db.prepare('PRAGMA table_info(course_lessons)').all().map((column) => column.name);
  for (const column of ['meeting_url', 'live_at']) {
    if (lessonColumnsBefore.includes(column)) db.exec(`ALTER TABLE course_lessons DROP COLUMN ${column}`);
  }
  // Simule une base qui a déjà commencé à utiliser les défis, mais qui avait
  // une contrainte purpose historique n'autorisant pas fermeture/impersonation.
  db.exec('DROP TABLE email_code_challenges');
  db.exec(`CREATE TABLE email_code_challenges (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    purpose TEXT NOT NULL CHECK (purpose IN ('login','withdrawal')),
    tenant_id TEXT,
    recipient_hash TEXT NOT NULL,
    context_hash TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    consumed_at TEXT
  )`);
  db.prepare(`INSERT INTO email_code_challenges
    (id, user_id, purpose, tenant_id, recipient_hash, context_hash, code_hash, attempts, created_at, expires_at, consumed_at)
    VALUES (?, ?, 'login', ?, ?, ?, ?, 0, ?, ?, NULL)`)
    .run('legacy-email-challenge', 'legacy-user', 'legacy-tenant', 'recipient-hash', 'context-hash', 'code-hash', ts, '2099-01-01T00:00:00.000Z');
  db.close();
  return { total, sessionsSql, lessonColumnsBefore };
}

console.log('Schéma — réparation après migration des rôles :');

migrate();
let total = 0;
{
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  const etat = corrompre(db);
  total = etat.total;
  if (etat.sessionsSql.includes('users_legacy_migration')) ok('base de test bien abîmée', 'sessions → users_legacy_migration');
  else ko('base de test non abîmée', 'fixture invalide');
  if (['live_at', 'meeting_url'].every((column) => etat.lessonColumnsBefore.includes(column))) {
    ok('schéma ancien simulé', 'colonnes de séance en direct retirées avant la migration');
  } else ko('schéma de séance en direct incomplet', etat.lessonColumnsBefore.join(', '));
}

try {
  migrate();
} catch (error) {
  ko('migrate() sur base abîmée', error.message);
}

{
  const db = new DatabaseSync(file);
  const sessionsSql = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'sessions'").get().sql;
  const cible = sessionsSql.match(/REFERENCES\s+(\w+)/)?.[1];
  if (cible === 'users') ok('clé étrangère de sessions réparée', '→ users');
  else ko('clé étrangère de sessions', `→ ${cible ?? 'aucune'}`);

  if (db.prepare("SELECT name FROM sqlite_master WHERE name = 'users_legacy_migration'").get()) {
    ko('table de migration supprimée', 'users_legacy_migration existe encore');
  } else ok('table de migration supprimée');

  const usersSql = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'users'").get().sql;
  if (usersSql.includes("'staff'")) ok('rôle staff accepté', 'migration des rôles appliquée');
  else ko('rôle staff refusé');

  const emailCodeSql = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'email_code_challenges'").get()?.sql ?? '';
  if (emailCodeSql.includes("'closure'") && emailCodeSql.includes("'impersonation'")) {
    ok('contrainte de vérification e-mail migrée', 'closure et impersonation autorisés');
  } else ko('contrainte de vérification e-mail non migrée', emailCodeSql);
  const retainedChallenge = db.prepare('SELECT tenant_id, purpose FROM email_code_challenges WHERE id = ?')
    .get('legacy-email-challenge');
  if (retainedChallenge?.tenant_id === 'legacy-tenant' && retainedChallenge?.purpose === 'login') {
    ok('défi historique conservé', 'tenant et usage préservés');
  } else ko('défi historique perdu', JSON.stringify(retainedChallenge));
  try {
    const ts = new Date().toISOString();
    db.prepare(`INSERT INTO email_code_challenges
      (id, user_id, purpose, tenant_id, recipient_hash, context_hash, code_hash, attempts, created_at, expires_at, consumed_at)
      VALUES (?, ?, 'closure', ?, ?, ?, ?, 0, ?, ?, NULL)`)
      .run('closure-purpose-migration-check', 'closure-user', 'legacy-tenant', 'recipient-hash', 'context-hash', 'code-hash', ts, '2099-01-01T00:00:00.000Z');
    ok('purpose fermeture accepté après migration');
  } catch (error) {
    ko('purpose fermeture refusé après migration', error.message);
  }

  const lessonColumns = db.prepare('PRAGMA table_info(course_lessons)').all().map((column) => column.name);
  if (lessonColumns.includes('live_at') && lessonColumns.includes('meeting_url')) {
    ok('colonnes de séance en direct restaurées', 'migration douce de course_lessons');
  } else ko('colonnes de séance en direct manquantes', lessonColumns.join(', '));

  const apres = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  if (apres === total) ok('aucun compte perdu', `${apres} compte(s)`);
  else ko('comptes perdus', `${apres} au lieu de ${total}`);

  const institutionTypeColumn = db.prepare('PRAGMA table_info(tenants)').all()
    .some((column) => column.name === 'institution_type');
  if (!institutionTypeColumn) ko('type descriptif ajouté', 'colonne institution_type absente');
  else {
    const migratedTypes = db.prepare(`SELECT id, kind, institution_type FROM tenants
      WHERE id LIKE 'legacy-type-%' ORDER BY id`).all();
    const expectedTypes = new Map([
      ['legacy-type-ecole', ['ecole', 'ecole']],
      ['legacy-type-universite', ['universite', 'universite']],
      ['legacy-type-mixte', ['mixte', 'groupe_mixte']],
    ]);
    const correct = migratedTypes.length === expectedTypes.size && migratedTypes.every((row) => {
      const expected = expectedTypes.get(row.id);
      return expected && row.kind === expected[0] && row.institution_type === expected[1];
    });
    if (correct) ok('type descriptif migré sans modifier kind', 'école, université et groupe mixte conservés');
    else ko('migration du type descriptif', JSON.stringify(migratedTypes));
  }

  db.exec('PRAGMA foreign_keys = ON');
  // Base neuve : on crée un compte minimal pour tester l'ouverture de session.
  if (!db.prepare('SELECT id FROM users LIMIT 1').get()) {
    const infos = db.prepare('PRAGMA table_info(users)').all();
    const colonnes = [];
    const valeurs = [];
    for (const c of infos) {
      if (c.name === 'id') { colonnes.push('id'); valeurs.push("'test-user'"); continue; }
      if (c.name === 'role') { colonnes.push('role'); valeurs.push("'admin'"); continue; }
      if (!c.notnull || c.dflt_value != null) continue;
      colonnes.push(`"${c.name}"`);
      valeurs.push("'test-" + c.name + "'");
    }
    db.prepare(`INSERT INTO users (${colonnes.join(', ')}) VALUES (${valeurs.join(', ')})`).run();
  }
  const row = db.prepare('SELECT id FROM users LIMIT 1').get();
  try {
    db.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run('jeton-de-test', row.id, '2026-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z');
    ok('ouverture de session possible', 'connexion débloquée');
  } catch (error) {
    ko('ouverture de session impossible', error.message);
  }
  db.close();
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures ? `\n${failures} vérification(s) en échec.` : '\nSchéma : OK (connexion rétablie sur les bases abîmées).');
process.exit(failures ? 1 : 0);
