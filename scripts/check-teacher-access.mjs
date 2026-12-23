#!/usr/bin/env node
/**
 * Parcours isolé de création d'un accès enseignant et de remise des
 * identifiants par e-mail + SMS. Tous les fournisseurs sont simulés localement.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-teacher-access-'));
const emailDeliveries = [];
const smsDeliveries = [];
const smsTestKey = 'teacher-access-local-sms-key';
let failDeliveries = false;

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return {}; }
}

const relay = createServer(async (req, res) => {
  const message = await readJson(req);
  emailDeliveries.push({ authorization: req.headers.authorization, ...message });
  res.writeHead(failDeliveries ? 503 : 200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(failDeliveries
    ? { ok: false, error: message.text ?? '' }
    : { ok: true, id: `teacher-access-email-${emailDeliveries.length}` }));
});
const smsGateway = createServer(async (req, res) => {
  const message = await readJson(req);
  const authorized = req.headers.authorization === `Bearer ${smsTestKey}`;
  const valid = req.method === 'POST' && req.url === '/messages'
    && authorized && typeof message.to === 'string' && typeof message.message === 'string';
  if (valid) smsDeliveries.push(message);
  res.writeHead(valid ? (failDeliveries ? 503 : 200) : 400, { 'content-type': 'application/json' });
  res.end(JSON.stringify(valid
    ? failDeliveries ? { ok: false, error: message.message } : { ok: true, id: `teacher-access-sms-${smsDeliveries.length}` }
    : { ok: false }));
});

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server.address().port;
}

let appServer;
try {
  const relayPort = await listen(relay);
  const smsPort = await listen(smsGateway);
  Object.assign(process.env, {
    NODE_ENV: 'test',
    DB_FILE: path.join(tempDir, 'teacher-access.db'),
    DATA_DIR: tempDir,
    SEED_DEMO: '0',
    SESSION_MODE: 'stateful',
    SESSION_SECRET: 'teacher-access-test-session-secret',
    EMAIL_CODE_TEST_BYPASS: '1',
    SUPERADMIN_EMAIL: 'teacher-access-superadmin@schoolnet.academy',
    SUPERADMIN_PASSWORD: 'TeacherAccessSuperAdmin2026!',
    APP_URL: 'https://schoolnet.local.test',
    SUPABASE_URL: '',
    SUPABASE_SERVICE_ROLE_KEY: '',
    SUPABASE_SECRET_KEY: '',
    SUPABASE_PUBLISHABLE_KEY: '',
    NEXT_PUBLIC_SUPABASE_URL: '',
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: '',
    MAIL_PROVIDER: 'relay',
    MAIL_RELAY_URL: `http://127.0.0.1:${relayPort}/send`,
    MAIL_RELAY_SECRET: 'teacher-access-local-mail-key',
    RESEND_API_KEY: '',
    BREVO_API_KEY: '',
    SMTP_HOST: '',
    SMTP_USER: '',
    SMTP_PASS: '',
    MAIL_FROM: 'School Net Audit <noreply@schoolnet.academy>',
    SMS_PROVIDER: 'webhook',
    SMS_API_URL: `http://127.0.0.1:${smsPort}/messages`,
    SMS_API_KEY: smsTestKey,
    SMS_SENDER: 'SchoolNet',
    BREVO_SMS_API_KEY: '',
    ESMS_SMS_API_KEY: '',
    ESMS_API_KEY: '',
    TWILIO_AUTH_TOKEN: '',
    TWILIO_ACCOUNT_SID: '',
    MONERAILS_API_KEY: '',
    MONERAILS_WEBHOOK_SECRET: '',
    OPENAI_API_KEY: '',
    GOOGLE_CLIENT_ID: '',
    GOOGLE_CLIENT_SECRET: '',
    FACEBOOK_APP_ID: '',
    FACEBOOK_APP_SECRET: '',
  });

  const { app, ready } = await import('../server/app.js');
  await ready;
  appServer = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  const base = `http://127.0.0.1:${appServer.address().port}`;
  const { get, run, now, uid } = await import('../server/db.js');
  const { createSession, hashPassword, verifyPassword, SESSION_COOKIE } = await import('../server/auth.js');

  const schoolId = 'teacher-access-school';
  const adminId = 'teacher-access-admin';
  const adminEmail = 'teacher-access-admin@schoolnet.academy';
  const stamp = now();
  const paidUntil = new Date(Date.now() + 30 * 86_400_000).toISOString();
  run(
    `INSERT INTO tenants (id, name, kind, institution_type, country, country_code, currency, email, phone,
                         status, plan, trial_ends_at, seats, owner_id, created_at, updated_at, paid_until)
     VALUES (?, ?, 'ecole', 'ecole', 'Congo', 'CG', 'XAF', ?, '+242060000000',
             'actif', 'test', NULL, 10, ?, ?, ?, ?)`,
    schoolId, 'École test accès enseignant', adminEmail, adminId, stamp, stamp, paidUntil,
  );
  run(
    `INSERT INTO subscriptions (id, reference, tenant_id, plan, amount, currency, method, status,
                               period_start, period_end, payer_phone, note, created_at)
     VALUES (?, ?, ?, 'test', 1000, 'XAF', 'manuel', 'paye', ?, ?, NULL, NULL, ?)`,
    uid('sub'), `teacher-access-${Date.now()}`, schoolId,
    new Date(Date.now() - 86_400_000).toISOString(), paidUntil, stamp,
  );
  run(
    `INSERT INTO users (id, email, password_hash, name, role, phone, title, avatar_color,
                        platform_role, tenant_id, created_at, updated_at, staff_role, status,
                        created_by, must_change_password)
     VALUES (?, ?, ?, ?, 'admin', NULL, 'Direction', '#0f766e', NULL, ?, ?, ?, 'direction', 'actif', NULL, 0)`,
    adminId, adminEmail, hashPassword('TeacherAccessAdmin2026!'), 'Direction audit', schoolId, stamp, stamp,
  );

  const adminSession = createSession(adminId);
  const admin = { cookie: `${SESSION_COOKIE}=${adminSession.token}` };
  async function request(client, method, route, body) {
    const headers = {};
    if (client?.cookie) headers.Cookie = client.cookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(`${base}${route}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const raw = await response.text();
    let json = null;
    try { json = raw ? JSON.parse(raw) : null; } catch { /* included in assertion details */ }
    const setCookie = response.headers.get('set-cookie');
    if (setCookie && client) client.cookie = setCookie.split(';')[0];
    return { status: response.status, headers: response.headers, raw, json };
  }

  const missingPhoneEmail = `teacher.access.nophone.${Date.now()}@schoolnet.academy`;
  const missingPhone = await request(admin, 'POST', '/api/teachers', {
    firstName: 'Sans', lastName: 'Téléphone', email: missingPhoneEmail, subject: 'Français',
  });
  assert.equal(missingPhone.status, 201, missingPhone.raw);
  assert.deepEqual(missingPhone.json?.access?.delivery, { emailStatus: 'envoye', smsStatus: 'non_envoye' });
  const missingPhoneTeacher = get('SELECT id, user_id, phone FROM teachers WHERE id = ?', missingPhone.json.teacher.id);
  assert(missingPhoneTeacher?.user_id, 'la fiche créée sans téléphone doit être liée à son compte');
  assert.equal(missingPhoneTeacher.phone, null);
  assert.equal(get('SELECT phone FROM users WHERE id = ?', missingPhoneTeacher.user_id)?.phone, null);
  assert.equal(smsDeliveries.length, 0, 'aucun SMS ne part quand le téléphone est facultatif et absent');
  const linkTokenOf = (text) => String(text ?? '').match(/\/invitation\?token=([a-f0-9]+)/)?.[1] ?? null;
  const activateLink = (token, password) => request({ cookie: '' }, 'POST', '/api/auth/invitation', { token, password });
  const missingPhoneMail = emailDeliveries.find((message) => message.to === missingPhoneEmail);
  assert(missingPhoneMail, 'les identifiants sont envoyés par e-mail sans téléphone');
  assert.match(missingPhoneMail.text, new RegExp(`Identifiant\\s*:\\s*${missingPhoneEmail.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}`));
  assert.match(missingPhoneMail.html, /https:\/\/schoolnet\.local\.test\/invitation\?token=/);
  assert.doesNotMatch(missingPhoneMail.text, /Mot de passe\s*(provisoire)?\s*:/i, 'l’e-mail ne contient aucun mot de passe');
  const missingPhoneToken = linkTokenOf(missingPhoneMail.text);
  assert(missingPhoneToken, 'l’e-mail doit contenir un lien d’accès à usage unique');
  const missingPhonePassword = 'Sans-Telephone-2026';
  const missingPhoneActivation = await activateLink(missingPhoneToken, missingPhonePassword);
  assert.equal(missingPhoneActivation.status, 200, missingPhoneActivation.raw);
  const noPhoneClient = { cookie: '' };
  const noPhoneLogin = await request(noPhoneClient, 'POST', '/api/auth/login', {
    email: missingPhoneEmail, password: missingPhonePassword,
  });
  assert.equal(noPhoneLogin.status, 200, noPhoneLogin.raw);
  assert.equal(noPhoneLogin.json?.user?.role, 'teacher');
  assert.equal(noPhoneLogin.json?.user?.mustChangePassword, false, 'le lien remplace le mot de passe provisoire');

  const teamTeacherEmail = `teacher.access.team.${Date.now()}@schoolnet.academy`;
  const teamTeacher = await request(admin, 'POST', '/api/team', {
    name: 'Équipe Enseignant', email: teamTeacherEmail, staffRole: 'enseignant',
  });
  assert.equal(teamTeacher.status, 201, teamTeacher.raw);
  assert.equal(teamTeacher.json?.member?.role, 'teacher');
  assert.equal(teamTeacher.json?.access?.delivery?.emailStatus, 'envoye');
  assert.equal(teamTeacher.json?.accessLink?.url?.includes('/invitation?token='), true, 'la création depuis Équipe renvoie un lien sécurisé');
  assert.equal(teamTeacher.json?.credentials, undefined, 'aucun identifiant ne revient dans la réponse API');
  const teamTeacherMail = emailDeliveries.find((message) => message.to === teamTeacherEmail);
  assert(teamTeacherMail, 'une création d’enseignant depuis Équipe envoie aussi le courriel d’accès');
  assert.doesNotMatch(teamTeacherMail.text, /Mot de passe\s*(provisoire)?\s*:/i, 'l’e-mail ne contient aucun mot de passe');
  assert.match(teamTeacherMail.text, new RegExp(`Identifiant\\s*:\\s*${teamTeacherEmail.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}`));
  assert.match(teamTeacherMail.html, /https:\/\/schoolnet\.local\.test\/invitation\?token=/);
  const teamTeacherOutbox = get(`SELECT html, text_body, status FROM email_outbox
    WHERE to_email = ? AND kind = 'acces-equipe' ORDER BY created_at DESC LIMIT 1`, teamTeacherEmail);
  assert.equal(teamTeacherOutbox?.status, 'envoye');
  assert.equal(teamTeacherOutbox?.html, null, 'l’outbox n’enregistre pas le lien envoyé');
  assert.equal(teamTeacherOutbox?.text_body, null);
  const teamTeacherToken = linkTokenOf(teamTeacher.json.accessLink.url);
  const teamTeacherPassword = 'Equipe-Enseignant-2026';
  assert.equal((await activateLink(teamTeacherToken, teamTeacherPassword)).status, 200);
  const teamTeacherClient = { cookie: '' };
  const teamTeacherLogin = await request(teamTeacherClient, 'POST', '/api/auth/login', {
    email: teamTeacherEmail, password: teamTeacherPassword,
  });
  assert.equal(teamTeacherLogin.status, 200, teamTeacherLogin.raw);
  assert.equal(teamTeacherLogin.json?.user?.role, 'teacher');
  assert.equal(teamTeacherLogin.json?.user?.mustChangePassword, false);
  assert.equal((await activateLink(teamTeacherToken, 'Autre-Mot-2026')).status, 400, 'un lien ne sert qu’une fois');

  const invalidPhoneEmail = `teacher.access.invalidphone.${Date.now()}@schoolnet.academy`;
  const invalidPhone = await request(admin, 'POST', '/api/teachers', {
    firstName: 'Numéro', lastName: 'Invalide', email: invalidPhoneEmail,
    phone: '+242 06 ABC 22 33', subject: 'Français',
  });
  assert.equal(invalidPhone.status, 400, invalidPhone.raw);
  assert.equal(Number(get('SELECT COUNT(*) AS count FROM users WHERE lower(email) = lower(?)', invalidPhoneEmail)?.count), 0);
  assert.equal(Number(get('SELECT COUNT(*) AS count FROM teachers WHERE lower(email) = lower(?)', invalidPhoneEmail)?.count), 0);

  const email = `teacher.access.${Date.now()}@schoolnet.academy`;
  const created = await request(admin, 'POST', '/api/teachers', {
    firstName: 'Aline', lastName: 'Test', email, phone: '+242 06 111 22 33', subject: 'Mathématiques',
  });
  assert.equal(created.status, 201, created.raw);
  assert.match(created.headers.get('cache-control') ?? '', /no-store/i);
  assert.equal(created.json?.access?.mustChangePassword, true);
  assert.deepEqual(created.json?.access?.delivery, { emailStatus: 'envoye', smsStatus: 'envoye' });
  assert.equal(created.json?.password, undefined, 'le mot de passe ne doit jamais revenir dans la réponse API');
  assert.equal(created.json?.credentials, undefined, 'les identifiants ne doivent pas revenir dans la réponse API');

  const teacher = get('SELECT id, user_id, school_id, email FROM teachers WHERE id = ?', created.json.teacher.id);
  assert(teacher?.user_id, 'la fiche doit référencer son compte de connexion');
  assert.equal(teacher.school_id, schoolId);
  const account = get('SELECT * FROM users WHERE id = ?', teacher.user_id);
  assert(account, 'compte utilisateur absent');
  assert.equal(account.role, 'teacher');
  assert.equal(account.staff_role, 'enseignant');
  assert.equal(account.tenant_id, schoolId, 'le compte doit être rattaché à la bonne école');
  assert.equal(Number(account.must_change_password), 1, 'le mot de passe provisoire doit être à usage initial');
  assert.equal(account.status, 'actif');
  assert.equal(account.email, email);

  const teacherAccessMail = emailDeliveries.find((message) => message.to === email);
  assert(teacherAccessMail, 'un e-mail d’accès doit être envoyé au nouvel enseignant');
  assert.doesNotMatch(teacherAccessMail.text, /Mot de passe\s*(provisoire)?\s*:/i, 'aucun mot de passe provisoire n’est envoyé');
  assert.equal(teacherAccessMail.authorization, 'Bearer teacher-access-local-mail-key');
  assert.match(teacherAccessMail.text, new RegExp(`Identifiant\\s*:\\s*${email.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}`));
  assert.match(teacherAccessMail.text, /72 heures/i);
  const teacherEmailToken = linkTokenOf(teacherAccessMail.text);
  assert(teacherEmailToken, 'l’e-mail doit contenir le lien personnel');

  assert.equal(smsDeliveries.length, 1, 'un SMS d’accès doit être envoyé');
  assert.equal(smsDeliveries[0].to, '+242061112233');
  assert.doesNotMatch(smsDeliveries[0].message, /Mot de passe\s*(provisoire)?\s*:/i, 'le SMS ne contient aucun mot de passe');
  assert(smsDeliveries[0].message.includes(email));
  const smsToken = linkTokenOf(smsDeliveries[0].message);
  assert(smsToken, 'le SMS doit contenir le lien personnel');
  assert.equal(smsToken, teacherEmailToken, 'e-mail et SMS donnent le même lien unique');
  const smsPassword = 'Aline-Choisi-2026';
  assert.equal((await activateLink(teacherEmailToken, smsPassword)).status, 200);

  const emailLog = get(
    `SELECT kind, tenant_id, html, text_body, status FROM email_outbox
      WHERE to_email = ? AND kind = 'acces-enseignant' ORDER BY created_at DESC LIMIT 1`, email,
  );
  assert.equal(emailLog?.status, 'envoye');
  assert.equal(emailLog?.tenant_id, schoolId);
  assert.equal(emailLog?.html, null, 'le contenu confidentiel ne doit pas être conservé dans la file e-mail');
  assert.equal(emailLog?.text_body, null, 'le texte confidentiel ne doit pas être conservé dans la file e-mail');
  const smsLog = get('SELECT tenant_id, body, sensitive, status FROM sms_outbox ORDER BY created_at DESC LIMIT 1');
  assert.equal(smsLog?.tenant_id, schoolId);
  assert.equal(Number(smsLog?.sensitive), 1);
  assert.equal(smsLog?.body, 'Contenu sensible masqué', 'le mot de passe ne doit pas être conservé en clair dans la file SMS');
  assert.equal(smsLog?.status, 'envoye');

  // Un second ajout avec la même adresse ne doit créer ni une autre fiche ni un autre compte.
  const duplicate = await request(admin, 'POST', '/api/teachers', {
    firstName: 'Aline', lastName: 'Duplicate', email, phone: '+242 06 111 22 33', subject: 'Mathématiques',
  });
  assert.equal(duplicate.status, 409, duplicate.raw);
  assert.equal(Number(get('SELECT COUNT(*) AS count FROM users WHERE lower(email) = lower(?)', email)?.count), 1);
  assert.equal(Number(get('SELECT COUNT(*) AS count FROM teachers WHERE school_id = ? AND lower(email) = lower(?)', schoolId, email)?.count), 1);

  // Un e-mail déjà rattaché à un autre compte est refusé plutôt que dupliqué ou réinitialisé.
  const existingEmail = 'teacher-access-existing@schoolnet.academy';
  run(
    `INSERT INTO users (id, email, password_hash, name, role, tenant_id, created_at, updated_at, status)
     VALUES (?, ?, ?, 'Compte existant', 'parent', ?, ?, ?, 'actif')`,
    uid('usr'), existingEmail, hashPassword('ExistingTeacherAccess2026!'), schoolId, stamp, stamp,
  );
  const existingAccountConflict = await request(admin, 'POST', '/api/teachers', {
    firstName: 'Compte', lastName: 'Existant', email: existingEmail,
    phone: '+242 06 444 55 66', subject: 'Français',
  });
  assert.equal(existingAccountConflict.status, 409, existingAccountConflict.raw);
  assert.equal(Number(get('SELECT COUNT(*) AS count FROM teachers WHERE school_id = ? AND lower(email) = lower(?)', schoolId, existingEmail)?.count), 0);
  assert.equal(Number(get('SELECT COUNT(*) AS count FROM users WHERE lower(email) = lower(?)', existingEmail)?.count), 1);

  // Vérifie une vraie connexion comme enseignant, le verrou avant changement de mot de passe,
  // puis l'accès au tableau de bord relié à sa fiche après changement.
  // Scénario de verrou : le lien a été consommé, on rétablit l'obligation de changement pour la tester.
  run('UPDATE users SET must_change_password = 1 WHERE id = ?', account.id);
  const teacherClient = { cookie: '' };
  const login = await request(teacherClient, 'POST', '/api/auth/login', {
    email, password: smsPassword,
  });
  assert.equal(login.status, 200, login.raw);
  assert.equal(login.json?.user?.role, 'teacher');
  assert.equal(login.json?.user?.staffRole, 'enseignant');
  assert.equal(login.json?.user?.tenant?.id, schoolId);
  assert.equal(login.json?.user?.mustChangePassword, true);
  assert(teacherClient.cookie, 'cookie de connexion enseignant absent');

  const lockedDashboard = await request(teacherClient, 'GET', '/api/dashboard');
  assert.equal(lockedDashboard.status, 403, lockedDashboard.raw);
  assert.equal(lockedDashboard.json?.code, 'MUST_CHANGE_PASSWORD');
  const newPassword = 'TeacherAccessChanged2026!';
  const changed = await request(teacherClient, 'POST', '/api/auth/password', {
    currentPassword: smsPassword, newPassword,
  });
  assert.equal(changed.status, 200, changed.raw);
  const profile = await request(teacherClient, 'GET', '/api/auth/me');
  assert.equal(profile.status, 200, profile.raw);
  assert.equal(profile.json?.user?.mustChangePassword, false);
  const dashboard = await request(teacherClient, 'GET', '/api/dashboard');
  assert.equal(dashboard.status, 200, dashboard.raw);
  assert.equal(dashboard.json?.teacherDashboard, true);
  assert.equal(dashboard.json?.teacher?.id, teacher.id, 'le tableau de bord doit utiliser la fiche enseignant liée');
  assert.equal(dashboard.json?.school?.id, schoolId);

  const deleted = await request(admin, 'DELETE', `/api/teachers/${teacher.id}`);
  assert.equal(deleted.status, 200, deleted.raw);
  assert.equal(get('SELECT status FROM users WHERE id = ?', account.id)?.status, 'suspendu');
  const revokedDashboard = await request(teacherClient, 'GET', '/api/dashboard');
  assert.equal(revokedDashboard.status, 401, revokedDashboard.raw);
  const suspendedLogin = await request({ cookie: '' }, 'POST', '/api/auth/login', {
    email, password: newPassword,
  });
  assert.equal(suspendedLogin.status, 403, suspendedLogin.raw);

  // Le statut administratif « Parti » suspend l'accès lié et révoque sa session.
  const departedEmail = `teacher.access.departed.${Date.now()}@schoolnet.academy`;
  const departedCreated = await request(admin, 'POST', '/api/teachers', {
    firstName: 'Statut', lastName: 'Départ', email: departedEmail,
    phone: '+242 06 555 66 77', subject: 'Histoire',
  });
  assert.equal(departedCreated.status, 201, departedCreated.raw);
  const departedTeacher = get('SELECT id, user_id FROM teachers WHERE id = ?', departedCreated.json.teacher.id);
  const departedAccount = get('SELECT * FROM users WHERE id = ?', departedTeacher.user_id);
  const departedToken = linkTokenOf(smsDeliveries.at(-1)?.message);
  assert(departedToken, 'le nouveau compte doit recevoir son lien d’accès');
  const departedTemporaryPassword = 'Depart-Choisi-2026';
  assert.equal((await activateLink(departedToken, departedTemporaryPassword)).status, 200);
  const departedClient = { cookie: '' };
  const departedLogin = await request(departedClient, 'POST', '/api/auth/login', {
    email: departedEmail, password: departedTemporaryPassword,
  });
  assert.equal(departedLogin.status, 200, departedLogin.raw);
  assert.equal(departedLogin.json?.user?.mustChangePassword, false);
  const departedPassword = 'TeacherDepartedChanged2026!';
  const departedPasswordChange = await request(departedClient, 'POST', '/api/auth/password', {
    currentPassword: departedTemporaryPassword, newPassword: departedPassword,
  });
  assert.equal(departedPasswordChange.status, 200, departedPasswordChange.raw);
  assert.equal((await request(departedClient, 'GET', '/api/dashboard')).status, 200);
  const markedDeparted = await request(admin, 'PATCH', `/api/teachers/${departedTeacher.id}`, { status: 'parti' });
  assert.equal(markedDeparted.status, 200, markedDeparted.raw);
  assert.equal(markedDeparted.json?.teacher?.status, 'parti');
  assert.equal(get('SELECT status FROM users WHERE id = ?', departedAccount.id)?.status, 'suspendu');
  assert.equal((await request(departedClient, 'GET', '/api/dashboard')).status, 401,
    'une session déjà ouverte doit être révoquée quand la fiche passe à « Parti »');
  const departedLoginAfterSuspension = await request({ cookie: '' }, 'POST', '/api/auth/login', {
    email: departedEmail, password: departedPassword,
  });
  assert.equal(departedLoginAfterSuspension.status, 403);

  // Même quand les fournisseurs renvoient le contenu dans leurs erreurs,
  // aucun mot de passe ne doit être écrit dans les journaux.
  failDeliveries = true;
  const failedEmail = `teacher.access.failed.${Date.now()}@schoolnet.academy`;
  const failedCreate = await request(admin, 'POST', '/api/teachers', {
    firstName: 'Échec', lastName: 'Livraison', email: failedEmail,
    phone: '+242 06 777 88 99', subject: 'Français',
  });
  failDeliveries = false;
  assert.equal(failedCreate.status, 201, failedCreate.raw);
  assert.match(failedCreate.headers.get('cache-control') ?? '', /no-store/i);
  assert.equal(failedCreate.json?.password, undefined);
  assert.equal(failedCreate.json?.credentials, undefined);
  assert.deepEqual(failedCreate.json?.access?.delivery, { emailStatus: 'echec', smsStatus: 'echec' });
  const failedSmsPassword = linkTokenOf(smsDeliveries.at(-1)?.message);
  assert(failedSmsPassword, 'le fournisseur simulé doit avoir reçu le lien avant son échec');
  const failedMailLog = get(
    `SELECT html, text_body, error FROM email_outbox
      WHERE to_email = ? AND kind = 'acces-enseignant' ORDER BY created_at DESC LIMIT 1`, failedEmail,
  );
  assert.equal(failedMailLog?.html, null);
  assert.equal(failedMailLog?.text_body, null);
  assert(!String(failedMailLog?.error ?? '').includes(failedSmsPassword), 'l’erreur e-mail ne doit pas garder le mot de passe');
  const failedSmsLog = get(
    'SELECT body, error, status FROM sms_outbox WHERE to_number = ? ORDER BY created_at DESC LIMIT 1',
    '+242067778899',
  );
  assert.equal(failedSmsLog?.body, 'Contenu sensible masqué');
  assert.equal(failedSmsLog?.status, 'echec');
  assert(!String(failedSmsLog?.error ?? '').includes(failedSmsPassword), 'l’erreur SMS ne doit pas garder le mot de passe');

  console.log('Accès enseignant : création atomique avec ou sans téléphone, connexion par e-mail, SMS facultatif, confidentialité des identifiants, anti-doublon, changement obligatoire du mot de passe, suspension « Parti », révocation après suppression et erreurs sans fuite vérifiés (fournisseurs simulés).');
} finally {
  if (appServer) await new Promise((resolve) => appServer.close(resolve));
  if (relay.listening) await new Promise((resolve) => relay.close(resolve));
  if (smsGateway.listening) await new Promise((resolve) => smsGateway.close(resolve));
  fs.rmSync(tempDir, { recursive: true, force: true });
}
