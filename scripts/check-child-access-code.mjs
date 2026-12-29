import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Code d'accès donné par le parent : génération, connexion de l'enfant,
// usage unique, expiration, nouveau code, suspension et refus des accès croisés.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-child-access-code-'));
process.env.NODE_ENV = 'test';
process.env.EMAIL_CODE_TEST_BYPASS = '1';
process.env.DB_FILE = path.join(dir, 'school.sqlite');
process.env.SEED_DEMO = '0';
process.env.STUDENT_PORTAL_PILOT = '1';
process.env.SESSION_SECRET = 'child-access-code-check-secret';
delete process.env.STUDENT_PORTAL_ENABLED;
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;
delete process.env.RENDER;
delete process.env.VERCEL;

const { app, ready } = await import('../server/app.js');
const { get, run, now, closeDatabase } = await import('../server/db.js');
const { hashPassword } = await import('../server/auth.js');
await ready;

const timestamp = now();
const paidUntil = '2099-01-01T00:00:00.000Z';
run(`INSERT INTO tenants(id,name,kind,institution_type,country,country_code,currency,status,paid_until,created_at,updated_at)
  VALUES('school-code','École des codes','ecole','ecole','Congo','CG','XAF','actif',?,?,?)`, paidUntil, timestamp, timestamp);

function addUser(id, email, name, role, tenantId) {
  run(`INSERT INTO users(id,email,password_hash,name,role,tenant_id,home_tenant_id,status,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,'actif',?,?)`,
  id, email, hashPassword(`Test-${id}-Password-2026!`), name, role, tenantId, tenantId, timestamp, timestamp);
}
addUser('code-parent-a', 'parent.code.a@example.test', 'Parent A', 'parent', 'school-code');
addUser('code-parent-b', 'parent.code.b@example.test', 'Parent B', 'parent', 'school-code');
addUser('code-admin', 'admin.code@example.test', 'Direction', 'admin', 'school-code');

function addStudent({ id, matricule, firstName, parentId, type = 'eleve' }) {
  run(`INSERT INTO students(id,matricule,first_name,last_name,gender,status,student_type,guardian_user_id,
      school_id,tenant_id,academic_level,enrolled_at,created_at,updated_at)
    VALUES(?,?,?,'Test','F','actif',?,?,'school-code','school-code','6e','2026-09-01',?,?)`,
  id, matricule, firstName, type, parentId, timestamp, timestamp);
}
addStudent({ id: 'code-child', matricule: 'SNA-2026-950', firstName: 'Nadia', parentId: 'code-parent-a' });
addStudent({ id: 'code-child-b', matricule: 'SNA-2026-951', firstName: 'Olivier', parentId: 'code-parent-b' });
addStudent({ id: 'code-univ', matricule: 'SNA-2026-952', firstName: 'Universitaire', parentId: 'code-parent-a', type: 'etudiant' });

const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

async function call(route, { method = 'GET', body, cookie, expected } = {}) {
  const response = await fetch(`${base}/api${route}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(cookie ? { cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null;
  if (expected !== undefined) assert.equal(response.status, expected,
    `${method} ${route}: expected ${expected}, got ${response.status}: ${JSON.stringify(json)}`);
  return { response, json, cookie: response.headers.get('set-cookie')?.split(';')[0] ?? null };
}
const login = (identifier, password, expected = 200) => call('/auth/login', { method: 'POST', body: { email: identifier, password }, expected });
const CODE_FORMAT = /^[A-HJ-KM-NP-Z2-9]{4}-[A-HJ-KM-NP-Z2-9]{4}$/;

try {
  const parentA = (await login('parent.code.a@example.test', 'Test-code-parent-a-Password-2026!')).cookie;
  const parentB = (await login('parent.code.b@example.test', 'Test-code-parent-b-Password-2026!')).cookie;
  const admin = (await login('admin.code@example.test', 'Test-code-admin-Password-2026!')).cookie;

  const before = await call('/students/code-child', { cookie: parentA, expected: 200 });
  assert.equal(before.json.childAccess.status, 'non_cree');

  // Refus : autre parent, direction, enfant universitaire, élève connecté.
  await call('/students/code-child/child-access/code', { method: 'POST', cookie: parentB, body: {}, expected: 404 });
  await call('/students/code-child/child-access/code', { method: 'POST', cookie: admin, body: {}, expected: 403 });
  await call('/students/code-univ/child-access/code', { method: 'POST', cookie: parentA, body: {}, expected: 404 });

  // 1. Le parent génère le code.
  const issued = await call('/students/code-child/child-access/code', { method: 'POST', cookie: parentA, body: {}, expected: 201 });
  const code1 = issued.json.code;
  assert.match(code1, CODE_FORMAT, 'code lisible : 8 caractères sans ambiguïté, avec tiret');
  assert.equal(issued.json.loginId, 'ELEVE-SNA-2026-950');
  const ttl = Date.parse(issued.json.expiresAt) - Date.now();
  assert.ok(ttl > 47 * 3600e3 && ttl <= 48 * 3600e3 + 5000, 'validité de 48 heures');
  assert.equal(issued.json.childAccess.status, 'actif');
  assert.equal(issued.json.childAccess.loginId, 'ELEVE-SNA-2026-950');
  const stored = get('SELECT password_hash, must_change_password FROM users u JOIN student_accounts a ON a.user_id=u.id WHERE a.student_id=?', 'code-child');
  assert.equal(stored.must_change_password, 1);
  assert.ok(!stored.password_hash.includes(code1), 'le code n’est jamais stocké en clair');
  const linkedAccount = get('SELECT access_code_used_at AS usedAt FROM student_accounts WHERE student_id=?', 'code-child');
  assert.equal(linkedAccount.usedAt, null);

  // 2. Mauvais code refusé.
  await login('ELEVE-SNA-2026-950', 'ZZZZ-ZZZZ', 401);

  // 3. Première connexion de l'enfant avec le code.
  const child1 = await login('ELEVE-SNA-2026-950', code1);
  assert.equal(child1.json.user.role, 'student');
  assert.equal(child1.json.user.mustChangePassword, true);
  const childCookie = child1.cookie;
  await call('/student-portal/me', { cookie: childCookie, expected: 403 });

  // 4. Usage unique : une seconde connexion avec le même code est refusée.
  await login('ELEVE-SNA-2026-950', code1, 401);

  // 5. L'enfant choisit son mot de passe ; le code ne sert plus.
  const permanent = `Nadia.Choisi-${Date.now()}!`;
  // Le changement de mot de passe révoque les sessions ouvertes et renvoie un
  // cookie frais pour l'onglet courant : l'ancien cookie n'est plus valable.
  const afterChildPassword = await call('/auth/password', { method: 'POST', cookie: childCookie, body: { currentPassword: code1, newPassword: permanent }, expected: 200 });
  await call('/auth/me', { cookie: childCookie, expected: 401 });
  assert.equal((await call('/auth/me', { cookie: afterChildPassword.cookie, expected: 200 })).json.user.mustChangePassword, false);
  await login('ELEVE-SNA-2026-950', code1, 401);
  const relogin = await login('ELEVE-SNA-2026-950', permanent);
  assert.equal(relogin.json.user.mustChangePassword, false);
  await call('/student-portal/me', { cookie: relogin.cookie, expected: 200 });

  // 6. Nouveau code : l'ancien accès de session est révoqué.
  const second = await call('/students/code-child/child-access/code', { method: 'POST', cookie: parentA, body: {}, expected: 201 });
  await call('/student-portal/me', { cookie: relogin.cookie, expected: 401 });
  await login('ELEVE-SNA-2026-950', permanent, 401);
  const code2 = second.json.code;
  assert.notEqual(code2, code1);

  // 7. Code expiré refusé même s'il est exact.
  run('UPDATE student_accounts SET access_code_expires_at=? WHERE student_id=?', '2020-01-01T00:00:00.000Z', 'code-child');
  await login('ELEVE-SNA-2026-950', code2, 401);

  // 8. Un nouveau code remplace l'expiration et redonne une connexion unique.
  const third = await call('/students/code-child/child-access/code', { method: 'POST', cookie: parentA, body: {}, expected: 201 });
  const child3 = await login('ELEVE-SNA-2026-950', third.json.code);
  assert.equal(child3.json.user.mustChangePassword, true);
  await login('ELEVE-SNA-2026-950', third.json.code, 401);

  // 9. Accès suspendu : le code ne peut pas être généré tant qu'il est suspendu.
  await call('/students/code-child/child-access', { method: 'PATCH', cookie: parentA, body: { enabled: false }, expected: 200 });
  await call('/students/code-child/child-access/code', { method: 'POST', cookie: parentA, body: {}, expected: 409 });
  await call('/students/code-child/child-access', { method: 'PATCH', cookie: parentA, body: { enabled: true }, expected: 200 });
  const fourth = await call('/students/code-child/child-access/code', { method: 'POST', cookie: parentA, body: {}, expected: 201 });
  assert.match(fourth.json.code, CODE_FORMAT);

  // 10. Le compte de l'autre famille n'a pas bougé.
  const sibling = get("SELECT access_code_expires_at AS e FROM student_accounts a JOIN students s ON s.id=a.student_id WHERE s.id='code-child-b'");
  assert.equal(sibling, null, 'aucun compte pour l’enfant de l’autre parent');

  console.log('✓ Code d’accès parent : génération, connexion unique, mot de passe choisi par l’enfant, expiration, nouveau code, suspension et refus des accès croisés.');
} finally {
  await new Promise((resolve) => server.close(resolve));
  closeDatabase();
  fs.rmSync(dir, { recursive: true, force: true });
}
