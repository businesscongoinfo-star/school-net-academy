import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prepareStudentRole } from '../server/studentRoleMigration.js';

const db = new DatabaseSync(':memory:');
db.exec(`PRAGMA foreign_keys=ON;
  CREATE TABLE users (
    id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL CHECK(role IN ('admin','teacher','parent','staff')),
    custom TEXT DEFAULT 'conservé', doubled TEXT GENERATED ALWAYS AS (custom || custom) VIRTUAL
  );
  CREATE INDEX custom_index ON users(custom);
  CREATE TABLE audit_log (value TEXT);
  CREATE TRIGGER custom_trigger AFTER UPDATE ON users BEGIN INSERT INTO audit_log VALUES(NEW.custom); END;
  CREATE TABLE sessions (id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id));
  INSERT INTO users (id,email,role,custom) VALUES ('u1','parent@example.test','parent','ancienne');
  INSERT INTO sessions VALUES ('session','u1');`);
assert.equal(prepareStudentRole(db), true);
assert.equal(prepareStudentRole(db), false);
assert.deepEqual({ ...db.prepare('SELECT * FROM users WHERE id = ?').get('u1') }, {
  id: 'u1', email: 'parent@example.test', role: 'parent', custom: 'ancienne', doubled: 'ancienneancienne',
});
assert.equal(db.prepare('SELECT user_id FROM sessions').get().user_id, 'u1');
assert.match(db.prepare("SELECT sql FROM sqlite_master WHERE name='sessions'").get().sql, /REFERENCES users\(id\)/);
assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE name='custom_index'").get());
db.exec("UPDATE users SET custom='nouvelle' WHERE id='u1'");
assert.equal(db.prepare('SELECT value FROM audit_log').get().value, 'nouvelle');
db.exec("INSERT INTO users (id,email,role) VALUES ('u2','student@example.test','student')");
assert.throws(() => db.exec("INSERT INTO sessions VALUES ('wrong','unknown')"));
assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
assert.equal(db.prepare('PRAGMA legacy_alter_table').get().legacy_alter_table, 0);
db.close();

const unknown = new DatabaseSync(':memory:');
unknown.exec("CREATE TABLE users (id TEXT PRIMARY KEY, role TEXT CHECK(role IN ('admin','parent'))); INSERT INTO users VALUES ('u','parent')");
assert.throws(() => prepareStudentRole(unknown), /inattendue/);
assert.equal(unknown.prepare('SELECT count(*) AS n FROM users').get().n, 1);
unknown.close();
console.log('✓ Migration du rôle étudiant : données, colonnes, index, déclencheurs, sessions, clés étrangères et idempotence vérifiés sur copies temporaires.');

// Reproduit aussi le schéma réel, avec les comptes de démonstration et toutes
// les tables de l'application, dans une base provisoire indépendante.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-student-role-'));
try {
  const file = path.join(dir, 'test.sqlite');
  const child = spawnSync(process.execPath, ['--input-type=module', '-e',
    "const d=await import('./server/db.js'); d.migrate(); const s=await import('./server/seed.js'); s.seed(); d.closeDatabase();"],
  { cwd: process.cwd(), env: { ...process.env, DB_FILE: file }, encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  const real = new DatabaseSync(file);
  real.exec('PRAGMA foreign_keys=ON');
  const before = real.prepare('SELECT * FROM users ORDER BY id').all().map((row) => ({ ...row }));
  assert.ok(before.length > 0);
  assert.deepEqual(real.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(prepareStudentRole(real), true);
  assert.deepEqual(real.prepare('SELECT * FROM users ORDER BY id').all().map((row) => ({ ...row })), before);
  assert.deepEqual(real.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(prepareStudentRole(real), false);
  real.close();
  console.log(`✓ Schéma réel et ${before.length} comptes de démonstration conservés dans une base temporaire.`);
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
