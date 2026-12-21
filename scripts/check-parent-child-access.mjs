import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-parent-child-access-'));
process.env.NODE_ENV = 'test';
process.env.EMAIL_CODE_TEST_BYPASS = '1';
process.env.DB_FILE = path.join(dir, 'school.sqlite');
process.env.SEED_DEMO = '0';
process.env.STUDENT_PORTAL_PILOT = '1';
process.env.SESSION_SECRET = 'parent-child-access-check-secret';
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
for (const [id, name] of [['school-child-access', 'École des enfants'], ['other-school-child-access', 'Autre école']]) {
  run(`INSERT INTO tenants(id,name,kind,institution_type,country,country_code,currency,status,paid_until,created_at,updated_at)
    VALUES(?,?,'ecole','ecole','Congo','CG','XAF','actif',?,?,?)`, id, name, paidUntil, timestamp, timestamp);
}

function addUser(id, email, name, role, tenantId) {
  run(`INSERT INTO users(id,email,password_hash,name,role,tenant_id,home_tenant_id,status,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,'actif',?,?)`,
  id, email, hashPassword(`Test-${id}-Password-2026!`), name, role, tenantId, tenantId, timestamp, timestamp);
}
addUser('parent-child-access-a', 'parent.a@example.test', 'Parent A', 'parent', 'school-child-access');
addUser('parent-child-access-b', 'parent.b@example.test', 'Parent B', 'parent', 'school-child-access');
addUser('parent-child-access-other', 'parent.other@example.test', 'Parent Other', 'parent', 'other-school-child-access');
addUser('admin-child-access', 'admin.child-access@example.test', 'Direction', 'admin', 'school-child-access');

function addStudent({ id, matricule, firstName, lastName, schoolId, parentId, status = 'actif', type = 'eleve' }) {
  run(`INSERT INTO students(id,matricule,first_name,last_name,gender,status,student_type,guardian_user_id,
      school_id,tenant_id,academic_level,enrolled_at,created_at,updated_at)
    VALUES(?,?,?,?,'F',?,?,?,?,?,'6e','2026-09-01',?,?)`,
  id, matricule, firstName, lastName, status, type, parentId, schoolId, schoolId, timestamp, timestamp);
}
addStudent({ id: 'child-access-one', matricule: 'SNA-2026-901', firstName: 'Amina', lastName: 'A', schoolId: 'school-child-access', parentId: 'parent-child-access-a' });
addStudent({ id: 'child-access-sibling', matricule: 'SNA-2026-902', firstName: 'Basile', lastName: 'A', schoolId: 'school-child-access', parentId: 'parent-child-access-a' });
addStudent({ id: 'child-access-parent-b', matricule: 'SNA-2026-903', firstName: 'Chantal', lastName: 'B', schoolId: 'school-child-access', parentId: 'parent-child-access-b' });
addStudent({ id: 'child-access-other-school', matricule: 'SNA-2026-904', firstName: 'Dany', lastName: 'Autre', schoolId: 'other-school-child-access', parentId: 'parent-child-access-other' });
addStudent({ id: 'child-access-university', matricule: 'SNA-2026-905', firstName: 'Etudiant', lastName: 'Université', schoolId: 'school-child-access', parentId: 'parent-child-access-a', type: 'etudiant' });

const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

async function call(route, { method = 'GET', body, cookie, expected } = {}) {
  const response = await fetch(`${base}/api${route}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(cookie ? { cookie } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null;
  if (expected !== undefined) assert.equal(response.status, expected,
    `${method} ${route}: expected ${expected}, got ${response.status}: ${JSON.stringify(json)}`);
  return { response, json, cookie: response.headers.get('set-cookie')?.split(';')[0] ?? null };
}

async function login(identifier, password, expected = 200) {
  const result = await call('/auth/login', { method: 'POST', body: { email: identifier, password }, expected });
  return result;
}

try {
  const parentLogin = await login('parent.a@example.test', 'Test-parent-child-access-a-Password-2026!');
  const parentCookie = parentLogin.cookie;
  const otherParentLogin = await login('parent.b@example.test', 'Test-parent-child-access-b-Password-2026!');
  const otherParentCookie = otherParentLogin.cookie;
  const adminLogin = await login('admin.child-access@example.test', 'Test-admin-child-access-Password-2026!');
  const adminCookie = adminLogin.cookie;
  assert.equal((await call('/student-portal/status', { cookie: adminCookie, expected: 200 })).json.enabled, true,
    'le portail individuel est disponible aussi pour une école ordinaire');

  const detail = await call('/students/child-access-one', { cookie: parentCookie, expected: 200 });
  assert.equal(detail.json.student.id, 'child-access-one');
  assert.equal(detail.json.childAccess.available, true);
  assert.equal(detail.json.childAccess.schoolName, 'École des enfants');
  assert.equal(detail.json.childAccess.status, 'non_cree');
  assert.equal(detail.json.childAccess.loginId, null, 'aucun identifiant n’est exposé avant création');

  await call('/students/child-access-parent-b/child-access', {
    method: 'POST', cookie: parentCookie, body: {}, expected: 404,
  });
  await call('/students/child-access-other-school/child-access', {
    method: 'POST', cookie: parentCookie, body: {}, expected: 404,
  });
  await call('/students/child-access-university/child-access', {
    method: 'POST', cookie: parentCookie, body: {}, expected: 404,
  });
  await call('/students/child-access-one/child-access', {
    method: 'POST', cookie: adminCookie, body: {}, expected: 403,
  });

  const created = await call('/students/child-access-one/child-access', {
    method: 'POST', cookie: parentCookie, body: {}, expected: 201,
  });
  const credentials = created.json.credentials;
  assert.equal(credentials.loginId, 'ELEVE-SNA-2026-901');
  assert.ok(credentials.password.length >= 12);
  assert.equal(credentials.loginUrl, '/connexion');
  assert.equal(created.json.childAccess.enabled, true);
  assert.equal(created.json.childAccess.schoolName, 'École des enfants');
  assert.equal(created.json.childAccess.loginId, credentials.loginId);
  const linked = get(`SELECT a.student_id,a.school_id,a.login_id,u.role,u.tenant_id,u.home_tenant_id,u.email,u.status
      FROM student_accounts a JOIN users u ON u.id=a.user_id WHERE a.student_id=?`, 'child-access-one');
  assert.deepEqual({
    studentId: linked.student_id, schoolId: linked.school_id, loginId: linked.login_id,
    role: linked.role, tenantId: linked.tenant_id, homeTenantId: linked.home_tenant_id,
    status: linked.status,
  }, {
    studentId: 'child-access-one', schoolId: 'school-child-access', loginId: credentials.loginId,
    role: 'student', tenantId: 'school-child-access', homeTenantId: 'school-child-access', status: 'actif',
  });
  assert.notEqual(linked.email, 'parent.a@example.test', 'le compte enfant ne réutilise pas l’adresse du parent');
  assert.match(linked.email, /@students\.schoolnet\.invalid$/,
    'le compte enfant ne prétend pas posséder une vraie boîte e-mail');
  assert.equal(get('SELECT student_id FROM student_accounts WHERE lower(login_id)=?', credentials.loginId.toLowerCase()).student_id,
    'child-access-one');
  await call('/students/child-access-one/child-access', {
    method: 'POST', cookie: parentCookie, body: {}, expected: 409,
  });

  const childLogin = await login(credentials.loginId, credentials.password);
  const childCookie = childLogin.cookie;
  assert.equal(childLogin.json.user.role, 'student');
  assert.equal(childLogin.json.user.mustChangePassword, true);
  assert.equal(credentials.mustChange, true);
  const blockedPortal = await call('/student-portal/me', { cookie: childCookie, expected: 403 });
  assert.equal(blockedPortal.json.code, 'MUST_CHANGE_PASSWORD');
  const childPermanentPassword = `Child.First.Login-${Date.now()}!`;
  await call('/auth/password', { method: 'POST', cookie: childCookie, body: {
    currentPassword: credentials.password, newPassword: childPermanentPassword,
  }, expected: 200 });
  const changedChild = await call('/auth/me', { cookie: childCookie, expected: 200 });
  assert.equal(changedChild.json.user.mustChangePassword, false);
  await login(credentials.loginId, credentials.password, 401);
  const portal = await call('/student-portal/me', { cookie: childCookie, expected: 200 });
  assert.equal(portal.json.student.id, 'child-access-one');
  assert.equal(portal.json.student.studentType, 'eleve');
  assert.equal(portal.json.student.schoolName, 'École des enfants');
  const history = await call('/student-portal/history', { cookie: childCookie, expected: 200 });
  assert.equal(history.json.student.id, 'child-access-one');
  assert.equal(history.json.schooling.studentType, 'eleve');
  await call('/resource-shop/context', { cookie: childCookie, expected: 403 });
  await call('/students', { cookie: childCookie, expected: 403 });
  await call('/dashboard', { cookie: childCookie, expected: 403 });

  const suspended = await call('/students/child-access-one/child-access', {
    method: 'PATCH', cookie: parentCookie, body: { enabled: false }, expected: 200,
  });
  assert.equal(suspended.json.childAccess.enabled, false);
  assert.equal(suspended.json.childAccess.status, 'suspendu');
  await call('/student-portal/me', { cookie: childCookie, expected: 401 });
  await login(credentials.loginId, childPermanentPassword, 403);
  await call('/students/child-access-one/child-access', {
    method: 'PATCH', cookie: otherParentCookie, body: { enabled: true }, expected: 404,
  });

  const restored = await call('/students/child-access-one/child-access', {
    method: 'PATCH', cookie: parentCookie, body: { enabled: true }, expected: 200,
  });
  assert.equal(restored.json.childAccess.enabled, true);
  const restoredLogin = await login(credentials.loginId, childPermanentPassword);
  assert.equal(restoredLogin.json.user.role, 'student');

  const reset = await call('/students/child-access-one/child-access/reset-password', {
    method: 'POST', cookie: parentCookie, body: {}, expected: 200,
  });
  assert.equal(reset.json.credentials.loginId, credentials.loginId);
  assert.notEqual(reset.json.credentials.password, credentials.password);
  await call('/student-portal/me', { cookie: restoredLogin.cookie, expected: 401 });
  await login(credentials.loginId, credentials.password, 401);
  const resetLogin = await login(reset.json.credentials.loginId, reset.json.credentials.password);
  assert.equal(resetLogin.json.user.role, 'student');
  assert.equal(resetLogin.json.user.mustChangePassword, true);
  assert.equal(reset.json.credentials.mustChange, true);
  const blockedAfterReset = await call('/student-portal/me', { cookie: resetLogin.cookie, expected: 403 });
  assert.equal(blockedAfterReset.json.code, 'MUST_CHANGE_PASSWORD');
  const resetPermanentPassword = `Child.After.Reset-${Date.now()}!`;
  await call('/auth/password', { method: 'POST', cookie: resetLogin.cookie, body: {
    currentPassword: reset.json.credentials.password, newPassword: resetPermanentPassword,
  }, expected: 200 });
  assert.equal((await call('/auth/me', { cookie: resetLogin.cookie, expected: 200 })).json.user.mustChangePassword, false);
  assert.equal((await call('/student-portal/me', { cookie: resetLogin.cookie, expected: 200 })).json.student.id,
    'child-access-one');

  await call('/students/child-access-one/child-access', {
    method: 'PATCH', cookie: parentCookie, body: { enabled: true, ignored: true }, expected: 400,
  });
  await call('/students/child-access-one/child-access/reset-password', {
    method: 'POST', cookie: otherParentCookie, body: {}, expected: 404,
  });

  // Suspension du dossier scolaire bloque aussi le compte, même si le parent
  // ne l'a pas suspendu : l'identité vérifie le statut de la fiche à chaque appel.
  await call('/students/child-access-one', { method: 'PATCH', cookie: adminCookie, body: { status: 'suspendu' }, expected: 200 });
  await call('/student-portal/me', { cookie: resetLogin.cookie, expected: 401 });
  const inactiveDetail = await call('/students/child-access-one', { cookie: parentCookie, expected: 200 });
  assert.equal(inactiveDetail.json.childAccess.enabled, false);
  assert.equal(inactiveDetail.json.childAccess.status, 'fiche_inactive');
  await login(credentials.loginId, resetPermanentPassword, 403);
  await call('/students/child-access-one/child-access', {
    method: 'PATCH', cookie: parentCookie, body: { enabled: true }, expected: 400,
  });
  await call('/students/child-access-one', { method: 'PATCH', cookie: adminCookie, body: { status: 'actif' }, expected: 200 });
  const returnedDetail = await call('/students/child-access-one', { cookie: parentCookie, expected: 200 });
  assert.equal(returnedDetail.json.childAccess.status, 'suspendu',
    'la réactivation du dossier scolaire ne réactive pas seule le compte enfant');
  await login(credentials.loginId, resetPermanentPassword, 403);
  await call('/students/child-access-one/child-access', {
    method: 'PATCH', cookie: parentCookie, body: { enabled: true }, expected: 200,
  });
  const parentReenabled = await login(credentials.loginId, resetPermanentPassword);
  assert.equal(parentReenabled.json.user.role, 'student');

  console.log('✓ Accès individuel enfant : identifiant distinct, liaison fiche/école, contrôle parent, révocation, reset et refus des accès croisés.');
} finally {
  await new Promise((resolve) => server.close(resolve));
  closeDatabase();
  fs.rmSync(dir, { recursive: true, force: true });
}
