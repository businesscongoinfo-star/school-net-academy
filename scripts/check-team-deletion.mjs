#!/usr/bin/env node
/**
 * Vérifie le retrait permanent d'un accès d'équipe sans perdre l'historique.
 * Aucun fournisseur externe n'est configuré; les données restent dans une DB temporaire.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-team-deletion-'));
Object.assign(process.env, {
  NODE_ENV: 'test',
  DB_FILE: path.join(tempDir, 'team-deletion.db'),
  DATA_DIR: tempDir,
  SEED_DEMO: '0',
  STUDENT_PORTAL_PILOT: '0',
  SESSION_MODE: 'stateful',
  SESSION_SECRET: 'team-deletion-local-test-session-secret',
  EMAIL_CODE_TEST_BYPASS: '1',
  SUPERADMIN_EMAIL: 'team-deletion-superadmin@schoolnet.academy',
  SUPERADMIN_PASSWORD: 'TeamDeletionSuperAdmin2026!',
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
const { schoolDesk } = await import('../server/messaging.js');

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
  uid('sub'), `team-deletion-${id}`, id,
  new Date(Date.now() - 86_400_000).toISOString(), paidUntil, timestamp);
}

function addAdmin(id, email, tenantId, name = 'Direction de test') {
  const timestamp = now();
  run(`INSERT INTO users (id, email, password_hash, name, role, platform_role, tenant_id,
        home_tenant_id, created_at, updated_at, staff_role, status, must_change_password)
      VALUES (?, ?, ?, ?, 'admin', NULL, ?, ?, ?, ?, 'direction', 'actif', 0)`,
  id, email, hashPassword(`TeamDeletion-${id}-Password-2026!`), name,
  tenantId, tenantId, timestamp, timestamp);
}

function clientFor(userId) {
  const session = createSession(userId);
  return { cookie: `${SESSION_COOKIE}=${session.token}` };
}

async function createTeamMember(admin, { name, email, staffRole }) {
  const result = await request(admin, 'POST', '/api/team', { name, email, staffRole }, 201);
  assert.ok(result.json?.member?.id, 'le membre doit être créé');
  assert.equal(result.json?.accessLink?.url?.includes('/invitation?token='), true, 'un lien sécurisé remplace le mot de passe provisoire');
  assert.equal(result.json?.credentials, undefined, 'aucun identifiant ne revient dans la réponse');
  // Le membre choisit lui-même son mot de passe via le lien à usage unique.
  const password = `Team-Delete-${email.split('@')[0]}-2026`;
  const token = new URL(result.json.accessLink.url).searchParams.get('token');
  const activated = await request({ cookie: '' }, 'POST', '/api/auth/invitation', { token, password });
  assert.equal(activated.status, 200, activated.raw);
  return { ...result.json, credentials: { email, password } };
}

const schoolId = 'team-deletion-school';
const ownerId = 'team-deletion-owner';
const ownerEmail = 'team-deletion-owner@schoolnet.academy';
let owner;
let otherAdmin;
let otherAdminClient;
let target;
let targetClient;
let targetPasswordHash;
let reviewer;
let reviewerClient;
let teacher;
let teacherClient;

try {
  addTenant(schoolId, ownerId, 'Établissement test retrait équipe');
  addAdmin(ownerId, ownerEmail, schoolId);
  owner = clientFor(ownerId);
  otherAdmin = await createTeamMember(owner, {
    name: 'Direction secondaire', email: 'team-delete-admin@schoolnet.academy', staffRole: 'direction',
  });
  otherAdminClient = clientFor(otherAdmin.member.id);
  target = await createTeamMember(owner, {
    name: 'Comptable historique', email: 'team-delete-target@schoolnet.academy', staffRole: 'comptable',
  });
  targetClient = clientFor(target.member.id);
  targetPasswordHash = get('SELECT password_hash FROM users WHERE id = ?', target.member.id)?.password_hash;
  reviewer = await createTeamMember(owner, {
    name: 'Bibliothécaire test', email: 'team-delete-reviewer@schoolnet.academy', staffRole: 'bibliothecaire',
  });
  reviewerClient = clientFor(reviewer.member.id);
  teacher = await createTeamMember(owner, {
    name: 'Enseignant historique', email: 'team-delete-teacher@schoolnet.academy', staffRole: 'enseignant',
  });
  teacherClient = clientFor(teacher.member.id);

  // Les protections d'accès couvrent les comptes d'autres rôles et d'autres écoles.
  await request(reviewerClient, 'DELETE', `/api/team/${target.member.id}`, undefined, 403);
  await request(owner, 'DELETE', `/api/team/${ownerId}`, undefined, 400);
  await request(otherAdminClient, 'DELETE', `/api/team/${ownerId}`, undefined, 403);

  const foreignSchoolId = 'team-deletion-foreign-school';
  const foreignOwnerId = 'team-deletion-foreign-owner';
  addTenant(foreignSchoolId, foreignOwnerId, 'Autre établissement test');
  addAdmin(foreignOwnerId, 'team-deletion-foreign@schoolnet.academy', foreignSchoolId, 'Autre direction');
  const foreignOwner = clientFor(foreignOwnerId);
  await request(foreignOwner, 'DELETE', `/api/team/${target.member.id}`, undefined, 404);

  // Les données relationnelles de l'équipe doivent survivre à la suppression du rôle.
  const timestamp = now();
  const leaveId = uid('leave');
  run(`INSERT INTO personnel_leave_requests (id, school_id, user_id, kind, start_date, end_date,
        reason, status, created_at, updated_at)
      VALUES (?, ?, ?, 'conge', '2026-11-02', '2026-11-03', 'Historique de test', 'approuve', ?, ?)`,
  leaveId, schoolId, target.member.id, timestamp, timestamp);
  run(`INSERT INTO learning_tutor_conversations (id, tenant_id, user_id, title, status, created_at, updated_at)
      VALUES (?, ?, ?, 'Historique conservé', 'ended', ?, ?)`,
  'team-delete-conversation', schoolId, target.member.id, timestamp, timestamp);
  run(`INSERT INTO learning_tutor_messages (id, conversation_id, role, content, created_at)
      VALUES (?, ?, 'user', 'Question historique conservée', ?)`,
  'team-delete-message', 'team-delete-conversation', timestamp);
  run(`INSERT INTO login_events (id, user_id, email, method, ip, user_agent, status, created_at)
      VALUES (?, ?, ?, 'mot de passe', '127.0.0.1', 'team-deletion-check', 'succes', ?)`,
  'team-delete-login-event', target.member.id, target.credentials.email, timestamp);
  run(`INSERT INTO password_resets (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)`,
  'team-delete-reset-token', target.member.id, new Date(Date.now() + 60_000).toISOString(), timestamp);
  run(`INSERT INTO email_code_challenges (id, user_id, purpose, tenant_id, recipient_hash,
        context_hash, code_hash, created_at, expires_at)
      VALUES (?, ?, 'login', ?, 'recipient-hash', 'context-hash', 'code-hash', ?, ?)`,
  'team-delete-email-code', target.member.id, schoolId, timestamp, new Date(Date.now() + 60_000).toISOString());
  run(`INSERT INTO impersonation_tokens (token, user_id, created_by, tenant_id, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`,
  'team-delete-impersonation-token', target.member.id, ownerId, schoolId,
  new Date(Date.now() + 60_000).toISOString(), timestamp);
  run(`INSERT INTO google_identities (subject, user_id, created_at) VALUES (?, ?, ?)`,
  'team-delete-google-subject', target.member.id, timestamp);
  run(`INSERT INTO notifications (id, user_id, tenant_id, kind, title, body, created_at)
      VALUES (?, ?, ?, 'test', 'Notification privée', 'À retirer avec le compte', ?)`,
  'team-delete-notification', target.member.id, schoolId, timestamp);

  // Créer un profil enseignant séparé : son dossier, ses présences et ses évaluations restent historiques.
  const teacherProfileId = 'team-delete-teacher-profile';
  run(`INSERT INTO teachers (id, first_name, last_name, email, subject, status, created_at, updated_at, school_id, user_id)
      VALUES (?, 'Enseignant', 'Historique', ?, 'Français', 'actif', ?, ?, ?, ?)`,
  teacherProfileId, teacher.credentials.email, timestamp, timestamp, schoolId, teacher.member.id);
  run(`INSERT INTO teacher_attendance (id, school_id, teacher_id, date, action, source, actor_id, created_at)
      VALUES (?, ?, ?, '2026-10-30', 'arrivee', 'manuel', ?, ?)`,
  'team-delete-teacher-attendance', schoolId, teacherProfileId, ownerId, timestamp);
  const teacherLeaveId = uid('leave');
  run(`INSERT INTO personnel_leave_requests (id, school_id, user_id, teacher_id, kind, start_date,
        end_date, reason, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'absence', '2026-11-04', '2026-11-04', 'Historique enseignant', 'approuve', ?, ?)`,
  teacherLeaveId, schoolId, teacher.member.id, teacherProfileId, timestamp, timestamp);

  const accessLink = await request(owner, 'POST', `/api/team/${target.member.id}/access-link`, {}, 201);
  assert.match(accessLink.json.link, /\/invitation\?token=/);
  const beforeDelete = await request(owner, 'GET', '/api/team', undefined, 200);
  assert.ok(beforeDelete.json.items.some((member) => member.id === target.member.id));

  const removed = await request(owner, 'DELETE', `/api/team/${target.member.id}`, undefined, 200);
  assert.deepEqual(removed.json, { ok: true, historyRetained: true });

  const tombstone = get(`SELECT id, email, password_hash, name, role, phone, title, avatar_color,
      profile_photo, staff_role, status, deleted_at, session_epoch
    FROM users WHERE id = ?`, target.member.id);
  assert.ok(tombstone, 'le profil-témoin doit préserver les références historiques');
  assert.equal(tombstone.email, `deleted+${target.member.id}@deleted.invalid`);
  assert.notEqual(tombstone.password_hash, targetPasswordHash);
  assert.equal(verifyPassword(target.credentials.password, tombstone.password_hash), false);
  assert.equal(tombstone.name, target.member.name, 'le nom historique reste disponible pour attribuer les actes passés');
  assert.equal(tombstone.role, 'staff', 'le rôle de direction/personnel est effacé');
  assert.equal(tombstone.phone, null);
  assert.equal(tombstone.title, null);
  assert.equal(tombstone.avatar_color, null);
  assert.equal(tombstone.profile_photo, null);
  assert.equal(tombstone.staff_role, null);
  assert.equal(tombstone.status, 'suspendu');
  assert.ok(tombstone.deleted_at);

  assert.equal(Number(get('SELECT COUNT(*) AS count FROM sessions WHERE user_id = ?', target.member.id)?.count), 0);
  assert.equal(Number(get('SELECT COUNT(*) AS count FROM access_links WHERE user_id = ?', target.member.id)?.count), 0);
  assert.equal(Number(get('SELECT COUNT(*) AS count FROM password_resets WHERE user_id = ?', target.member.id)?.count), 0);
  assert.equal(Number(get('SELECT COUNT(*) AS count FROM email_code_challenges WHERE user_id = ?', target.member.id)?.count), 0);
  assert.equal(Number(get('SELECT COUNT(*) AS count FROM impersonation_tokens WHERE user_id = ?', target.member.id)?.count), 0);
  assert.equal(Number(get('SELECT COUNT(*) AS count FROM google_identities WHERE user_id = ?', target.member.id)?.count), 0);
  assert.equal(Number(get('SELECT COUNT(*) AS count FROM notifications WHERE user_id = ?', target.member.id)?.count), 0);

  assert.equal(get('SELECT id FROM personnel_leave_requests WHERE id = ?', leaveId)?.id, leaveId);
  assert.equal(get('SELECT id FROM learning_tutor_conversations WHERE id = ?', 'team-delete-conversation')?.id, 'team-delete-conversation');
  assert.equal(get('SELECT id FROM learning_tutor_messages WHERE id = ?', 'team-delete-message')?.id, 'team-delete-message');
  assert.equal(get('SELECT email FROM login_events WHERE id = ?', 'team-delete-login-event')?.email, null,
    'l’évènement de connexion reste, sans conserver l’adresse e-mail');

  const audit = get(`SELECT action, entity_id, before_json, after_json FROM audit_log
    WHERE action = 'equipe.membre_supprime' AND entity_id = ? ORDER BY created_at DESC LIMIT 1`, target.member.id);
  assert.equal(audit?.action, 'equipe.membre_supprime');
  assert.equal(audit?.entity_id, target.member.id);
  assert.match(audit?.before_json ?? '', /Comptable historique/);
  assert.match(audit?.before_json ?? '', /Comptable/);
  assert.match(audit?.after_json ?? '', /conserve/);

  assert.equal((await request(targetClient, 'GET', '/api/auth/me')).status, 401,
    'une session active doit être révoquée immédiatement');
  assert.equal((await request(reviewerClient, 'GET', '/api/auth/me')).status, 200,
    'les autres membres gardent leur accès');
  await request(owner, 'POST', `/api/team/${target.member.id}/password`, {}, 404);
  await request(owner, 'POST', `/api/team/${target.member.id}/access-link`, {}, 404);
  await request(owner, 'PATCH', `/api/team/${target.member.id}`, { status: 'actif' }, 404);
  const afterDelete = await request(owner, 'GET', '/api/team', undefined, 200);
  assert.ok(!afterDelete.json.items.some((member) => member.id === target.member.id));
  assert.ok(!schoolDesk(schoolId).some((member) => member.name === target.member.name),
    'le profil supprimé ne doit plus apparaître parmi les interlocuteurs de l’école');
  assert.ok(afterDelete.json.summary.active < beforeDelete.json.summary.active);

  const oldEmailLogin = await request(null, 'POST', '/api/auth/login', {
    email: target.credentials.email, password: target.credentials.password,
  }, 401);
  assert.equal(oldEmailLogin.json?.user, undefined);

  // L’adresse de connexion libérée peut être réattribuée à un nouveau compte.
  const replacement = await createTeamMember(owner, {
    name: 'Nouvel agent après retrait', email: target.credentials.email, staffRole: 'surveillant',
  });
  assert.notEqual(replacement.member.id, target.member.id);

  // Toutes les catégories de rôle sont supprimables, sauf le propriétaire et le compte de l’administrateur connecté.
  const teacherRemoval = await request(owner, 'DELETE', `/api/team/${teacher.member.id}`, undefined, 200);
  assert.equal(teacherRemoval.json.historyRetained, true);
  const teacherTombstone = get('SELECT role, deleted_at FROM users WHERE id = ?', teacher.member.id);
  assert.equal(teacherTombstone?.role, 'staff');
  assert.ok(teacherTombstone?.deleted_at);
  const teacherProfile = get('SELECT status FROM teachers WHERE id = ?', teacherProfileId);
  assert.equal(teacherProfile?.status, 'parti');
  assert.equal(get('SELECT id FROM teacher_attendance WHERE id = ?', 'team-delete-teacher-attendance')?.id,
    'team-delete-teacher-attendance');
  assert.equal(get('SELECT id FROM personnel_leave_requests WHERE id = ?', teacherLeaveId)?.id, teacherLeaveId);

  const adminRemoval = await request(owner, 'DELETE', `/api/team/${otherAdmin.member.id}`, undefined, 200);
  assert.equal(adminRemoval.json.historyRetained, true);
  assert.equal(get('SELECT role FROM users WHERE id = ?', otherAdmin.member.id)?.role, 'staff');
  assert.equal((await request(otherAdminClient, 'GET', '/api/auth/me')).status, 401,
    'une session direction révoquée ne doit plus fonctionner');

  console.log('Suppression d’équipe : permissions admin, cloisonnement, protection du propriétaire/de soi-même, retrait de tous les rôles, libération de l’adresse, révocation des sessions/jetons et conservation de l’historique vérifiés.');
} finally {
  await new Promise((resolve) => server.close(resolve));
  closeDatabase();
  fs.rmSync(tempDir, { recursive: true, force: true });
}
