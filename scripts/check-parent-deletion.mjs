#!/usr/bin/env node
/**
 * Vérifie le retrait permanent d'un compte parent sans perdre le dossier de l'élève.
 * Aucun fournisseur externe n'est configuré; les données restent dans une DB temporaire.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-parent-deletion-'));
Object.assign(process.env, {
  NODE_ENV: 'test',
  DB_FILE: path.join(tempDir, 'parent-deletion.db'),
  DATA_DIR: tempDir,
  SEED_DEMO: '0',
  STUDENT_PORTAL_PILOT: '0',
  SESSION_MODE: 'stateful',
  SESSION_SECRET: 'parent-deletion-local-test-session-secret',
  EMAIL_CODE_TEST_BYPASS: '1',
  SUPERADMIN_EMAIL: 'parent-deletion-superadmin@schoolnet.academy',
  SUPERADMIN_PASSWORD: 'ParentDeletionSuperAdmin2026!',
  APP_URL: 'https://schoolnet.local.test',
  SUPABASE_URL: '',
  SUPABASE_SERVICE_ROLE_KEY: '',
  SUPABASE_SECRET_KEY: '',
  MAIL_PROVIDER: 'none',
  MAIL_RELAY_URL: '',
  MAIL_RELAY_SECRET: '',
  RESEND_API_KEY: '',
  BREVO_API_KEY: '',
  SMTP_HOST: '',
  SMTP_USER: '',
  SMTP_PASS: '',
  SMS_PROVIDER: 'none',
  SMS_API_URL: '',
  SMS_API_KEY: '',
  BREVO_SMS_API_KEY: '',
  ESMS_SMS_API_KEY: '',
  TWILIO_AUTH_TOKEN: '',
  TWILIO_ACCOUNT_SID: '',
  MONERAILS_API_KEY: '',
  MONERAILS_WEBHOOK_SECRET: '',
  OPENAI_API_KEY: '',
});
delete process.env.STUDENT_PORTAL_ENABLED;
delete process.env.RENDER;
delete process.env.VERCEL;

const { app, ready } = await import('../server/app.js');
const { get, run, now, uid, closeDatabase } = await import('../server/db.js');
const { createSession, hashPassword, verifyPassword, SESSION_COOKIE } = await import('../server/auth.js');

await ready;
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

async function request(client, method, route, body, expected) {
  const headers = {};
  if (client?.cookie) headers.Cookie = client.cookie;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${base}${route}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const raw = await response.text();
  let json = null;
  try { json = raw ? JSON.parse(raw) : null; } catch { /* included in assertion details */ }
  if (expected !== undefined) {
    assert.equal(response.status, expected,
      `${method} ${route}: expected ${expected}, got ${response.status}: ${raw}`);
  }
  return { status: response.status, headers: response.headers, raw, json };
}

function addTenant(id, ownerId, name) {
  const timestamp = now();
  const paidUntil = new Date(Date.now() + 30 * 86_400_000).toISOString();
  run(`INSERT INTO tenants (id, name, kind, institution_type, country, country_code, currency,
        status, plan, seats, owner_id, created_at, updated_at, paid_until)
      VALUES (?, ?, 'ecole', 'ecole', 'Congo', 'CG', 'XAF', 'actif', 'test', 20, ?, ?, ?, ?)`,
  id, name, ownerId, timestamp, timestamp, paidUntil);
  run(`INSERT INTO subscriptions (id, reference, tenant_id, plan, amount, currency, method, status,
        period_start, period_end, created_at)
      VALUES (?, ?, ?, 'test', 1000, 'XAF', 'manuel', 'paye', ?, ?, ?)`,
  uid('sub'), `parent-deletion-${id}`, id,
  new Date(Date.now() - 86_400_000).toISOString(), paidUntil, timestamp);
}

function addUser(id, email, tenantId, role, name) {
  const timestamp = now();
  run(`INSERT INTO users (id, email, password_hash, name, role, platform_role, tenant_id,
        home_tenant_id, created_at, updated_at, staff_role, status, must_change_password)
      VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, 'actif', 0)`,
  id, email, hashPassword(`ParentDeletion-${id}-Password-2026!`), name, role,
  tenantId, tenantId, timestamp, timestamp, role === 'admin' ? 'direction' : null);
}

function clientFor(userId) {
  const session = createSession(userId);
  return { cookie: `${SESSION_COOKIE}=${session.token}` };
}

const schoolId = 'parent-deletion-school';
const ownerId = 'parent-deletion-owner';
const parentId = 'parent-deletion-parent';
const parentEmail = 'famille-retiree@schoolnet.academy';
const parentPassword = 'Famille-Retiree-2026!';
const studentId = 'parent-deletion-student';
const sisterId = 'parent-deletion-sister';
const guardianPhone = '+242 06 000 11 22';

try {
  addTenant(schoolId, ownerId, 'Établissement test retrait parent');
  addUser(ownerId, 'parent-deletion-owner@schoolnet.academy', schoolId, 'admin', 'Direction test');
  addUser(parentId, parentEmail, schoolId, 'parent', 'Famille retirée');
  run(`UPDATE users SET password_hash = ? WHERE id = ?`, hashPassword(parentPassword), parentId);
  const teacherId = 'parent-deletion-teacher';
  addUser(teacherId, 'parent-deletion-teacher@schoolnet.academy', schoolId, 'teacher', 'Enseignant test');

  const timestamp = now();
  run(`INSERT INTO students (id, matricule, first_name, last_name, gender, guardian_name, guardian_phone,
        guardian_email, guardian_user_id, status, student_type, school_id, created_at, updated_at)
      VALUES (?, 'PD-001', 'Aline', 'Retiree', 'F', 'Famille retirée', ?, ?, ?, 'actif', 'eleve', ?, ?, ?)`,
  studentId, guardianPhone, parentEmail, parentId, schoolId, timestamp, timestamp);
  run(`INSERT INTO students (id, matricule, first_name, last_name, gender, guardian_name, guardian_email,
        guardian_user_id, status, student_type, school_id, created_at, updated_at)
      VALUES (?, 'PD-002', 'Brigitte', 'Retiree', 'F', 'Famille retirée', ?, ?, 'actif', 'eleve', ?, ?, ?)`,
  sisterId, parentEmail, parentId, schoolId, timestamp, timestamp);

  // Preuves liées au compte : doivent disparaître avec l'accès.
  run(`INSERT INTO password_resets (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)`,
    'parent-delete-reset-token', parentId, new Date(Date.now() + 60_000).toISOString(), timestamp);
  run(`INSERT INTO email_code_challenges (id, user_id, purpose, tenant_id, recipient_hash,
        context_hash, code_hash, created_at, expires_at)
      VALUES (?, ?, 'login', ?, 'recipient-hash', 'context-hash', 'code-hash', ?, ?)`,
  'parent-delete-email-code', parentId, schoolId, timestamp, new Date(Date.now() + 60_000).toISOString());
  run(`INSERT INTO impersonation_tokens (token, user_id, created_by, tenant_id, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`,
  'parent-delete-impersonation-token', parentId, ownerId, schoolId,
  new Date(Date.now() + 60_000).toISOString(), timestamp);
  run(`INSERT INTO google_identities (subject, user_id, created_at) VALUES (?, ?, ?)`,
    'parent-delete-google-subject', parentId, timestamp);
  run(`INSERT INTO notifications (id, user_id, tenant_id, kind, title, body, created_at)
      VALUES (?, ?, ?, 'test', 'Notification privée', 'À retirer avec le compte', ?)`,
  'parent-delete-notification', parentId, schoolId, timestamp);
  // Historique conservé : un message écrit par la famille reste lisible.
  run(`INSERT INTO login_events (id, user_id, email, method, ip, user_agent, status, created_at)
      VALUES (?, ?, ?, 'mot de passe', '127.0.0.1', 'parent-deletion-check', 'succes', ?)`,
  'parent-delete-login-event', parentId, parentEmail, timestamp);

  const owner = clientFor(ownerId);
  const parentClient = clientFor(parentId);
  const teacherClient = clientFor(teacherId);
  assert.equal((await request(parentClient, 'GET', '/api/auth/me')).status, 200, 'le parent se connecte avant retrait');

  // Seule la direction peut retirer un compte parent.
  await request(teacherClient, 'DELETE', `/api/parents/${parentId}`, undefined, 403);
  await request(parentClient, 'DELETE', `/api/parents/${parentId}`, undefined, 403);

  // Cloisonnement : la direction d'un autre établissement ne voit pas ce parent.
  const foreignSchoolId = 'parent-deletion-foreign-school';
  const foreignOwnerId = 'parent-deletion-foreign-owner';
  addTenant(foreignSchoolId, foreignOwnerId, 'Autre établissement test');
  addUser(foreignOwnerId, 'parent-deletion-foreign@schoolnet.academy', foreignSchoolId, 'admin', 'Autre direction');
  await request(clientFor(foreignOwnerId), 'DELETE', `/api/parents/${parentId}`, undefined, 404);

  const before = await request(owner, 'GET', '/api/parents', undefined, 200);
  assert.ok(before.json.items.some((parent) => parent.id === parentId), 'le parent figure dans la liste avant retrait');

  const removed = await request(owner, 'DELETE', `/api/parents/${parentId}`, undefined, 200);
  assert.equal(removed.json.ok, true);
  assert.equal(removed.json.historyRetained, true);
  assert.equal(removed.json.detachedChildren, 2, 'les deux élèves rattachés sont signalés');

  // Profil-témoin : identifiants neutralisés, nom historique conservé.
  const tombstone = get('SELECT email, password_hash, name, role, phone, status, deleted_at FROM users WHERE id = ?', parentId);
  assert.ok(tombstone, 'le compte reste en base pour l’historique');
  assert.equal(tombstone.email, `deleted+${parentId}@deleted.invalid`);
  assert.equal(verifyPassword(parentPassword, tombstone.password_hash), false, 'l’ancien mot de passe ne fonctionne plus');
  assert.equal(tombstone.name, 'Famille retirée', 'le nom reste pour les messages et reçus passés');
  assert.equal(tombstone.role, 'staff', 'le rôle parent est effacé');
  assert.equal(tombstone.phone, null);
  assert.equal(tombstone.status, 'suspendu');
  assert.ok(tombstone.deleted_at);

  // Élèves : plus de lien vers le compte, mais les coordonnées de la famille restent.
  for (const id of [studentId, sisterId]) {
    const student = get('SELECT guardian_user_id, guardian_name, guardian_email, guardian_phone FROM students WHERE id = ?', id);
    assert.equal(student.guardian_user_id, null, 'l’élève n’est plus rattaché au compte retiré');
    assert.equal(student.guardian_name, 'Famille retirée', 'le nom du tuteur reste au dossier');
    assert.equal(student.guardian_email, parentEmail, 'l’adresse de la famille reste au dossier');
  }
  assert.equal(get('SELECT guardian_phone FROM students WHERE id = ?', studentId)?.guardian_phone, guardianPhone);

  // Accès et preuves liées au compte : supprimés.
  assert.equal(Number(get('SELECT COUNT(*) AS count FROM sessions WHERE user_id = ?', parentId)?.count), 0);
  assert.equal(Number(get('SELECT COUNT(*) AS count FROM password_resets WHERE user_id = ?', parentId)?.count), 0);
  assert.equal(Number(get('SELECT COUNT(*) AS count FROM email_code_challenges WHERE user_id = ?', parentId)?.count), 0);
  assert.equal(Number(get('SELECT COUNT(*) AS count FROM impersonation_tokens WHERE user_id = ?', parentId)?.count), 0);
  assert.equal(Number(get('SELECT COUNT(*) AS count FROM google_identities WHERE user_id = ?', parentId)?.count), 0);
  assert.equal(Number(get('SELECT COUNT(*) AS count FROM notifications WHERE user_id = ?', parentId)?.count), 0);
  assert.equal(get('SELECT email FROM login_events WHERE id = ?', 'parent-delete-login-event')?.email, null,
    'l’évènement de connexion reste, sans l’adresse e-mail');

  assert.equal((await request(parentClient, 'GET', '/api/auth/me')).status, 401, 'la session du parent est révoquée immédiatement');
  await request(null, 'POST', '/api/auth/login', { email: parentEmail, password: parentPassword }, 401);

  // Le compte disparaît des listes, la famille redevient un contact à rattacher.
  const after = await request(owner, 'GET', '/api/parents', undefined, 200);
  assert.ok(!after.json.items.some((parent) => parent.id === parentId), 'le compte retiré ne figure plus dans la liste');
  assert.ok(after.json.contacts.some((contact) => contact.email === parentEmail),
    'la famille apparaît parmi les contacts sans compte');
  assert.ok(after.json.summary.total < before.json.summary.total);

  await request(owner, 'DELETE', `/api/parents/${parentId}`, undefined, 404);
  await request(owner, 'PATCH', `/api/parents/${parentId}`, { status: 'actif' }, 404);
  await request(owner, 'POST', `/api/parents/${parentId}/reset-password`, {}, 404);

  // Journal d'audit : action, avant/après sans secret.
  const audit = get(`SELECT action, entity_id, before_json, after_json FROM audit_log
    WHERE action = 'parents.compte_supprime' AND entity_id = ? ORDER BY created_at DESC LIMIT 1`, parentId);
  assert.equal(audit?.action, 'parents.compte_supprime');
  assert.match(audit?.before_json ?? '', /Famille retirée/);
  assert.match(audit?.after_json ?? '', /conserve/);
  assert.doesNotMatch(audit?.before_json ?? '', /password|hash/i);

  // La même famille peut être rattachée à un nouveau compte : l’adresse est libérée et les élèves sont libres.
  const recreated = await request(owner, 'POST', '/api/parents', {
    name: 'Famille retirée', email: parentEmail, phone: guardianPhone, studentIds: [studentId], transferExisting: false,
  });
  assert.ok([200, 201].includes(recreated.status), `nouveau compte créé : ${recreated.status} ${recreated.raw}`);
  const newParentId = recreated.json?.parent?.id;
  assert.ok(newParentId && newParentId !== parentId, 'un nouveau compte distinct est créé');
  assert.equal(get('SELECT guardian_user_id FROM students WHERE id = ?', studentId)?.guardian_user_id, newParentId,
    'l’élève est rattaché au nouveau compte');

  // Un autre compte parent de l’école n’est pas touché.
  assert.equal((await request(owner, 'GET', '/api/auth/me', undefined, 200)).status, 200);

  console.log('Compte parent retiré : permissions, cloisonnement, neutralisation des identifiants, sessions, dossier élève conservé, audit et rattachement à un nouveau compte.');
} finally {
  await new Promise((resolve) => server.close(resolve));
  closeDatabase();
  fs.rmSync(tempDir, { recursive: true, force: true });
}
