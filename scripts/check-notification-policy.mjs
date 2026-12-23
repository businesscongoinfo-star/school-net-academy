#!/usr/bin/env node
/**
 * Vérifie la politique SMS parentale, la diffusion annonce/communiqué et les
 * alertes superadmin sur une base temporaire. Les seuls relais sont locaux.
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tempDir = await mkdtemp(join(tmpdir(), 'sna-notification-policy-'));
const mailCalls = [];
const brevoCalls = [];
const resendDomains = [];
const resendDeliveries = [];
const smsDeliveries = [];
const smsTestApiKey = 'local-notification-policy-sms-key';
let resendApiKey = 'local-notification-resend-key-without-domain';
let brevoShouldReject = false;
let brevoFailureStatus = 401;
const actualFetch = globalThis.fetch;
globalThis.fetch = (input, options = {}) => {
  const target = String(input);
  if (target === 'https://api.resend.com/domains') {
    assert.equal(options.headers.Authorization, `Bearer ${resendApiKey}`);
    return Promise.resolve(Response.json({ data: [...resendDomains] }));
  }
  if (target === 'https://api.resend.com/emails') {
    assert.equal(options.headers.Authorization, `Bearer ${resendApiKey}`);
    const message = JSON.parse(String(options.body ?? '{}'));
    resendDeliveries.push(message);
    if (String(message.from).includes('@school-net-academy.com')) {
      return Promise.resolve(Response.json({ message: 'You can only send testing emails to your own email address' }, { status: 403 }));
    }
    return Promise.resolve(Response.json({ id: `local-resend-${resendDeliveries.length}` }));
  }
  if (target === 'https://api.brevo.com/v3/smtp/email') {
    assert.equal(options.headers['api-key'], 'local-notification-brevo-key');
    brevoCalls.push(JSON.parse(String(options.body ?? '{}')));
    return Promise.resolve(brevoShouldReject
      ? Response.json({ message: brevoFailureStatus === 401 ? 'local invalid key' : 'local temporary limit' }, { status: brevoFailureStatus })
      : Response.json({ messageId: `local-brevo-${brevoCalls.length}` }));
  }
  if (target === 'https://api.brevo.com/v3/account') {
    assert.equal(options.headers['api-key'], 'local-notification-brevo-key');
    return Promise.resolve(Response.json({ email: 'local-notification@example.test' }));
  }
  if (target === 'https://sms-gateway.test/messages') {
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.Authorization, `Bearer ${smsTestApiKey}`);
    smsDeliveries.push(JSON.parse(String(options.body ?? '{}')));
    return Promise.resolve(Response.json({ ok: true, messageId: `local-sms-${smsDeliveries.length}` }));
  }
  return actualFetch(input, options);
};
let transientRelayShouldFail = true;
let quotaRelayShouldFail = true;
const mailRelay = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  let message = {};
  try { message = JSON.parse(raw); } catch { /* l'assertion avalera la réponse */ }
  mailCalls.push(message);
  const transientFailure = message.to === 'retry-mail@example.test' && transientRelayShouldFail;
  const permanentFailure = message.to === 'failed@example.test';
  const quotaRecipient = [
    'quota-mail@example.test', 'quota-fallback-mail@example.test', 'quota-fallback-invalid@example.test',
    'quota-fallback-temporary@example.test',
  ].includes(message.to);
  const quotaFailure = quotaRecipient && quotaRelayShouldFail;
  const failed = transientFailure || permanentFailure || quotaFailure;
  const error = transientFailure ? 'Panne temporaire du relais local.'
    : permanentFailure ? 'Refus permanent simulé.'
      : 'Exception: Service invoked too many times for one day: email.';
  const status = transientFailure ? 503 : permanentFailure ? 422 : 200;
  res.writeHead(failed ? status : 200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(failed
    ? { ok: false, error }
    : { ok: true, id: `local-mail-${mailCalls.length}` }));
});
await new Promise((resolve, reject) => {
  mailRelay.once('error', reject);
  mailRelay.listen(0, '127.0.0.1', resolve);
});

Object.assign(process.env, {
  NODE_ENV: 'test',
  DATA_DIR: tempDir,
  DB_FILE: join(tempDir, 'notification-policy.db'),
  SEED_DEMO: '0',
  STUDENT_PORTAL_PILOT: '1',
  SESSION_MODE: 'stateful',
  SESSION_SECRET: 'notification-policy-local-test-session-secret',
  APP_URL: 'https://school-net-academy.test',
  SUPERADMIN_EMAIL: 'owner@example.test',
  SUPERADMIN_EMAIL_ALIASES: '',
  SUPERADMIN_PASSWORD: 'NotificationPolicySuperAdmin2026!',
  SUPERADMIN_NAME: 'Super-administration de test',
  CRON_SECRET: 'notification-policy-cron-secret',
  MAIL_PROVIDER: 'relay',
  MAIL_RELAY_URL: `http://127.0.0.1:${mailRelay.address().port}/mail`,
  MAIL_RELAY_SECRET: 'local-notification-policy-secret',
  MAIL_FROM: 'School Net Academy <no-reply@example.test>',
  MAIL_REPLY_TO: 'support@example.test',
  MAIL_QUOTA_FALLBACK_PROVIDER: 'none',
  MAIL_QUOTA_FALLBACK_FROM: 'School Net Academy <fallback@example.test>',
  RESEND_API_KEY: '',
  BREVO_API_KEY: 'local-notification-brevo-key',
  SMTP_HOST: '',
  SMTP_USER: '',
  SMTP_PASS: '',
  SMS_PROVIDER: 'none',
  SMS_API_URL: '',
  SMS_API_KEY: '',
  SMS_DEVICE_TOKEN: '',
  SMS_SENDER: 'SchoolNet',
  BREVO_SMS_API_KEY: '',
  ESMS_SMS_API_KEY: '',
  ESMS_API_KEY: '',
  TWILIO_ACCOUNT_SID: '',
  TWILIO_AUTH_TOKEN: '',
  TWILIO_API_KEY_SID: '',
  TWILIO_API_KEY_SECRET: '',
  TWILIO_WHATSAPP_ACCOUNT_SID: '',
  TWILIO_WHATSAPP_AUTH_TOKEN: '',
});
delete process.env.VERCEL;
delete process.env.RENDER;

let closeDatabase = () => {};
let appServer = null;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const settle = async () => {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
};
async function waitUntil(predicate, message, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(10);
  }
  assert.ok(predicate(), message);
}

class FakeResponse extends EventEmitter {
  writableEnded = false;
  finished = false;
  finish() {
    this.writableEnded = true;
    this.finished = true;
    this.emit('finish');
  }
}

try {
  const db = await import('../server/db.js');
  closeDatabase = db.closeDatabase;
  db.migrate();
  const { all, get, now, run, uid } = db;
  const settings = await import('../server/settings.js');
  settings.setSetting('mail-secret-redaction-check', {
    brevoApiKey: 'xkeysib-secret-1234', smtpPass: 'local-smtp-pass', relaySecret: 'local-relay-secret',
    nested: { authToken: 'token-in-the-nest' },
  });
  const redactedSecrets = settings.publicSettings().find((entry) => entry.key === 'mail-secret-redaction-check')?.value;
  assert.equal(redactedSecrets.brevoApiKey, '•••1234');
  assert.equal(redactedSecrets.smtpPass, '•••pass');
  assert.equal(redactedSecrets.relaySecret, '•••cret');
  assert.equal(redactedSecrets.nested.authToken, '•••nest');
  assert.doesNotMatch(JSON.stringify(redactedSecrets), /xkeysib-secret|local-smtp-pass|local-relay-secret|token-in-the-nest/);
  settings.deleteSetting('mail-secret-redaction-check');
  const platform = await import('../server/platform.js');
  const notifications = await import('../server/notify.js');
  const alerts = await import('../server/superadmin-alerts.js');
  const mailer = await import('../server/mailer.js');

  // Un expéditeur @resend.dev ne doit jamais être envoyé à un destinataire :
  // Resend limite cette adresse à la boîte du propriétaire de la clé. Les
  // sondes et tentatives externes sont interceptées ici par le test local.
  const previousMailFrom = process.env.MAIL_FROM;
  process.env.MAIL_FALLBACK_FROM = '';
  process.env.MAIL_FROM = 'School Net Academy <onboarding@resend.dev>';
  settings.setSetting('mail', {
    provider: 'resend', apiKey: resendApiKey,
    from: process.env.MAIL_FROM,
    fallbackFrom: 'School Net Academy <onboarding@resend.dev>',
  });
  assert.equal(settings.mailConfig().fallbackFrom, null,
    'un ancien expéditeur de test stocké ne peut pas servir de fallback de production');
  const testOnlySender = await mailer.verifyMailTransport();
  assert.equal(testOnlySender.ok, false, 'une clé valide sans domaine vérifié ne doit pas être annoncée comme prête');
  assert.match(testOnlySender.error, /@resend\.dev.*limitée/i,
    'le diagnostic doit expliquer la restriction du domaine de test Resend');
  const noDomainDelivery = await mailer.sendMail({
    to: 'family-resend@example.test', subject: 'Notification sans domaine',
    html: '<p>Test simulé.</p>', kind: 'test-notification',
  });
  assert.equal(noDomainDelivery.status, 'echec');
  assert.match(noDomainDelivery.error, /@resend\.dev.*ne peut pas servir/i);
  assert.equal(resendDeliveries.length, 0,
    'sans expéditeur de production vérifié, aucun POST e-mail ne doit utiliser onboarding@resend.dev');

  resendDomains.push({ id: 'verified-domain', name: 'verified.example.test', status: 'verified' });
  resendApiKey = 'local-notification-resend-key-with-verified-domain';
  settings.setSetting('mail', { provider: 'resend', apiKey: resendApiKey,
    from: process.env.MAIL_FROM, fallbackFrom: 'School Net Academy <onboarding@resend.dev>' });
  process.env.MAIL_FROM = 'School Net Academy <no-reply@school-net-academy.com>';
  const verifiedResend = await mailer.verifyMailTransport();
  assert.equal(verifiedResend.ok, true);
  assert.equal(verifiedResend.senderFallback, true,
    'la vérification distingue un domaine Resend vérifié de l’expéditeur principal non vérifié');
  assert.equal(verifiedResend.from, 'School Net Academy <noreply@verified.example.test>');
  const resendDelivery = await mailer.sendMail({
    to: 'family-resend@example.test', subject: 'Notification locale', html: '<p>Test simulé.</p>', kind: 'test-notification',
  });
  assert.equal(resendDelivery.status, 'envoye');
  assert.equal(resendDelivery.provider, 'resend-verified');
  assert.deepEqual(resendDeliveries.map((message) => message.from), [
    'School Net Academy <no-reply@school-net-academy.com>',
    'School Net Academy <noreply@verified.example.test>',
  ], 'un expéditeur principal non vérifié retente avec le domaine vérifié');

  const beforeResendTestSender = resendDeliveries.length;
  process.env.MAIL_FROM = 'School Net Academy <onboarding@resend.dev>';
  const verifiedTestSenderDelivery = await mailer.sendMail({
    to: 'family-resend@example.test', subject: 'Notification avec expéditeur de test',
    html: '<p>Test simulé.</p>', kind: 'test-notification',
  });
  assert.equal(verifiedTestSenderDelivery.status, 'envoye');
  assert.equal(verifiedTestSenderDelivery.provider, 'resend-verified');
  assert.deepEqual(resendDeliveries.slice(beforeResendTestSender).map((message) => message.from), [
    'School Net Academy <noreply@verified.example.test>',
  ], 'même avec un domaine Resend de test en configuration, le destinataire reçoit depuis le domaine vérifié');
  settings.deleteSetting('mail');
  process.env.MAIL_FROM = previousMailFrom;

  const future = new Date(Date.now() + 45 * 86_400_000).toISOString();
  const past = new Date(Date.now() - 2 * 86_400_000).toISOString();
  const timestamp = now();
  function addTenant(id, { status = 'actif', trialEndsAt = null, paidUntil = future } = {}) {
    run(`INSERT INTO tenants (id,name,kind,institution_type,country,country_code,currency,status,plan,
          trial_ends_at,seats,created_at,updated_at,paid_until)
        VALUES (?,?,'ecole','ecole','Congo','CG','XAF',?,'essentiel',?,10,?,?,?)`,
    id, `Établissement ${id}`, status, trialEndsAt, timestamp, timestamp, paidUntil);
  }
  function addSubscription(tenantId) {
    run(`INSERT INTO subscriptions (id,reference,tenant_id,plan,amount,amount_fcfa,currency,method,status,
          period_start,period_end,created_at)
        VALUES (?,?,?,'essentiel',15000,15000,'XAF','manuel','paye',?,?,?)`,
    uid('sub'), `SUB-TEST-${tenantId}`, tenantId,
    new Date(Date.now() - 86_400_000).toISOString(), future, timestamp);
  }
  function addUser({ id, email, name, role, phone = null, tenantId, platformRole = null }) {
    run(`INSERT INTO users (id,email,password_hash,name,role,phone,tenant_id,platform_role,status,created_at,updated_at)
        VALUES (?,?,'test-hash',?,?,?,?,?,'actif',?,?)`,
    id, email, name, role, phone, tenantId ?? null, platformRole, timestamp, timestamp);
  }
  function emailRows(kind = null) {
    return kind
      ? all('SELECT * FROM email_outbox WHERE kind = ? ORDER BY rowid', kind)
      : all('SELECT * FROM email_outbox ORDER BY rowid');
  }
  function smsRows() { return all('SELECT * FROM sms_outbox ORDER BY rowid'); }

  addTenant('school-a');
  addSubscription('school-a');
  addTenant('school-b');
  addSubscription('school-b');
  addTenant('attendance-school');
  addSubscription('attendance-school');
  addUser({ id: 'parent-a', email: 'parent@example.test', name: 'Parent Test', role: 'parent', phone: '+24206000001', tenantId: 'school-a' });
  addUser({ id: 'staff-a', email: 'staff@example.test', name: 'Personnel Test', role: 'staff', phone: '+24206000002', tenantId: 'school-a' });
  addUser({ id: 'attendance-parent', email: 'attendance-family@example.test', name: 'Famille Présence', role: 'parent', tenantId: 'attendance-school' });
  addUser({ id: 'attendance-direction', email: 'direction@example.test', name: 'Direction Test', role: 'admin', tenantId: 'attendance-school' });
  addUser({ id: 'attendance-class-teacher-user', email: 'class-teacher@example.test', name: 'Aline Titulaire', role: 'teacher', tenantId: 'attendance-school' });
  addUser({ id: 'attendance-schedule-teacher-user', email: 'subject-teacher@example.test', name: 'Boris Matière', role: 'teacher', tenantId: 'attendance-school' });
  addUser({ id: 'attendance-program-teacher-user', email: 'program-teacher@example.test', name: 'Diane Programme', role: 'teacher', tenantId: 'attendance-school' });
  addUser({ id: 'attendance-unassigned-teacher-user', email: 'unassigned-teacher@example.test', name: 'Claude NonAffecté', role: 'teacher', tenantId: 'attendance-school' });
  addUser({ id: 'attendance-finance-staff-user', email: 'finance-teacher@example.test', name: 'Comptable affecté à tort', role: 'staff', tenantId: 'attendance-school' });
  run("UPDATE users SET staff_role = 'comptable' WHERE id = 'attendance-finance-staff-user'");
  for (const [id, firstName, lastName, email, userId] of [
    ['attendance-class-teacher', 'Aline', 'Titulaire', 'class-teacher@example.test', 'attendance-class-teacher-user'],
    ['attendance-schedule-teacher', 'Boris', 'Matière', 'subject-teacher@example.test', 'attendance-schedule-teacher-user'],
    ['attendance-program-teacher', 'Diane', 'Programme', 'program-teacher@example.test', 'attendance-program-teacher-user'],
    ['attendance-unassigned-teacher', 'Claude', 'NonAffecté', 'unassigned-teacher@example.test', 'attendance-unassigned-teacher-user'],
    ['attendance-finance-teacher', 'Comptable', 'Affecté', 'finance-teacher@example.test', 'attendance-finance-staff-user'],
  ]) {
    run(`INSERT INTO teachers (id,first_name,last_name,email,subject,status,school_id,user_id,created_at,updated_at)
      VALUES (?,?,?,?,'Mathématiques','actif','attendance-school',?,?,?)`,
    id, firstName, lastName, email, userId, timestamp, timestamp);
  }
  run(`INSERT INTO classes (id,name,level,teacher_id,school_id,created_at,updated_at)
      VALUES ('attendance-class','6ème A','6ème','attendance-class-teacher','attendance-school',?,?)`, timestamp, timestamp);
  run(`INSERT INTO programs (id,name,code,created_at,updated_at,school_id)
      VALUES ('attendance-program','Licence test','ATT-LIC',?,?,'attendance-school')`, timestamp, timestamp);
  run(`INSERT INTO schedules (id,title,class_id,program_id,teacher_id,day,start_time,end_time,kind,school_id,created_at,updated_at)
      VALUES ('attendance-class-schedule','Mathématiques','attendance-class',NULL,'attendance-schedule-teacher','Lundi','08:00','09:00','Cours','attendance-school',?,?),
        ('attendance-finance-schedule','Économie','attendance-class',NULL,'attendance-finance-teacher','Mardi','08:00','09:00','Cours','attendance-school',?,?),
        ('attendance-program-schedule','Cours de licence',NULL,'attendance-program','attendance-program-teacher','Mercredi','08:00','09:00','Cours','attendance-school',?,?)`,
  timestamp, timestamp, timestamp, timestamp, timestamp, timestamp);
  run(`INSERT INTO students (id,matricule,first_name,last_name,gender,status,student_type,guardian_name,
        guardian_user_id,guardian_email,school_id,tenant_id,class_id,program_id,created_at,updated_at)
      VALUES ('attendance-student','POLICY-ATT-001','Élève','Test','F','actif','eleve','Famille Présence',
        'attendance-parent','attendance-family@example.test','attendance-school','attendance-school',
        'attendance-class','attendance-program',?,?),
        ('attendance-program-student','POLICY-ATT-002','Étudiant','Licence','M','actif','etudiant','Famille Licence',
        NULL,'program-family@example.test','attendance-school','attendance-school',NULL,'attendance-program',?,?)`,
  timestamp, timestamp, timestamp, timestamp);
  run(`INSERT INTO students (id,matricule,first_name,last_name,gender,status,guardian_name,guardian_phone,
        guardian_email,school_id,tenant_id,created_at,updated_at)
      VALUES ('student-a','POLICY-001','Élève','Test','F','actif','Parent Test','+24206000001',
        'parent@example.test','school-a','school-a',?,?)`, timestamp, timestamp);
  const expectedAttendanceEmailTargets = new Set([
    'attendance-family@example.test', 'class-teacher@example.test', 'subject-teacher@example.test',
    'program-teacher@example.test', 'direction@example.test', 'owner@example.test',
  ]);
  const expectedProgramAttendanceEmailTargets = new Set([
    'program-family@example.test', 'program-teacher@example.test', 'direction@example.test', 'owner@example.test',
  ]);
  addUser({ id: 'university-student-account', email: 'university-student@example.test',
    name: 'Étudiant Universitaire', role: 'student', phone: '+24206000003', tenantId: 'school-a' });
  run(`INSERT INTO students (id,matricule,first_name,last_name,gender,status,student_type,guardian_name,
        guardian_email,student_email,school_id,tenant_id,created_at,updated_at)
      VALUES ('student-university','POLICY-UNI-001','Étudiant','Universitaire','M','actif','etudiant',
        'Parent Universitaire','university-parent@example.test','university-student@example.test',
        'school-a','school-a',?,?)`, timestamp, timestamp);
  run(`INSERT INTO student_accounts (student_id,user_id,school_id,created_at)
      VALUES ('student-university','university-student-account','school-a',?)`, timestamp);
  addUser({ id: 'student-alias-account', email: 'student-alias@students.schoolnet.invalid',
    name: 'Élève par alias', role: 'student', tenantId: 'school-a' });
  run(`INSERT INTO students (id,matricule,first_name,last_name,gender,status,guardian_name,
        school_id,tenant_id,created_at,updated_at)
      VALUES ('student-alias','POLICY-ALIAS-001','Élève','Alias','F','actif','Parent Alias',
        'school-a','school-a',?,?)`, timestamp, timestamp);
  run(`INSERT INTO student_accounts (student_id,user_id,school_id,login_id,created_at)
      VALUES ('student-alias','student-alias-account','school-a','ELEVE-ALIAS',?)`, timestamp);

  const defaults = settings.notificationSettings('school-a');
  for (const [kind, entry] of Object.entries(defaults)) {
    assert.equal(entry.email, true, `l’e-mail doit rester actif pour ${kind}`);
    assert.equal(entry.whatsapp, false, `WhatsApp doit être désactivé par défaut pour ${kind}`);
  }
  for (const kind of ['absence', 'paiement', 'annonce', 'communique']) {
    assert.equal(settings.familySmsEnabled(kind, 'school-a'), true, `catégorie SMS autorisée : ${kind}`);
  }
  assert.equal(settings.familySmsEnabled('presence', 'school-a'), true, 'presence doit se normaliser vers absence');
  assert.equal(settings.familySmsEnabled('inscription', 'school-a'), false, 'inscription ne fait pas partie des catégories SMS autorisées');
  assert.equal(settings.familySmsEnabled('message', 'school-a'), false, 'message ne fait pas partie des catégories SMS autorisées');
  assert.equal(settings.parentSmsDeliveryEnabled('school-a'), true, 'le réglage SMS de l’école est activé par défaut');

  const matrix = settings.saveNotificationSettings({
    paiement: { email: false, sms: false, whatsapp: true },
    inscription: { email: false, sms: true, whatsapp: false },
    message: { email: false, sms: true, whatsapp: false },
  }, 'school-a');
  assert.equal(matrix.paiement.email, true, 'l’e-mail ne peut pas être désactivé');
  assert.equal(matrix.paiement.sms, false, 'la préférence SMS par événement reste modifiable');
  assert.equal(settings.familySmsEnabled('relance', 'school-a'), false,
    'une relance financière doit respecter la préférence SMS des paiements');
  assert.equal(matrix.paiement.whatsapp, true, 'WhatsApp peut être activé explicitement');
  assert.equal(matrix.inscription.sms, false, 'une catégorie non autorisée ne peut pas réactiver les SMS');
  assert.equal(matrix.message.sms, false, 'une réponse de messagerie ne peut pas réactiver les SMS');
  assert.equal(settings.notificationSettings('school-b').paiement.sms, true, 'les préférences sont isolées par établissement');
  assert.equal(settings.parentSmsDeliveryEnabled('school-b'), true, 'l’interrupteur général est isolé par établissement');
  settings.saveNotificationSettings({ annonce: { sms: true, whatsapp: false }, communique: { sms: false, whatsapp: false } }, 'school-a');
  settings.saveParentSmsDeliveryEnabled('school-a', true);

  const beforeAnnouncements = smsRows().length;
  await notifications.notifyAnnouncement({
    schoolId: 'school-a',
    announcement: { id: 'ann-a', title: 'Annonce de test', body: 'Une information destinée aux familles.', category: 'annonce', audience: 'parents' },
  });
  const announcementSms = smsRows().slice(beforeAnnouncements);
  assert.equal(announcementSms.length, 1, 'l’annonce autorisée doit tenter un SMS parent');
  assert.equal(announcementSms[0].recipient_type, 'parent');
  assert.equal(announcementSms[0].notification_kind, 'annonce');
  assert.equal(announcementSms[0].provider, 'journal', 'aucune passerelle SMS réelle ne doit être appelée par le test');
  const announcementEmail = emailRows().find((row) => row.subject === 'Annonce : Annonce de test');
  assert.equal(announcementEmail?.status, 'envoye', 'l’annonce parentale doit aussi être envoyée par e-mail');

  const beforeNoticeSms = smsRows().length;
  await notifications.notifyAnnouncement({
    schoolId: 'school-a',
    announcement: { id: 'comm-a', title: 'Communiqué de test', body: 'Une information officielle destinée aux familles.', category: 'communique', audience: 'parents' },
  });
  assert.equal(smsRows().length, beforeNoticeSms, 'le communiqué suit sa propre préférence SMS');
  assert.ok(emailRows().some((row) => row.subject === 'Communiqué : Communiqué de test' && row.status === 'envoye'),
    'le communiqué est distinct dans l’e-mail envoyé');

  settings.saveNotificationSettings({ message: { email: false, sms: false, whatsapp: false } }, 'school-a');
  const blockedWhatsapp = await platform.sendWhatsApp({
    tenantId: 'school-a', to: '+24206000001', body: 'WhatsApp parent non autorisé',
    recipientType: 'parent', notificationKind: 'message',
  });
  assert.equal(blockedWhatsapp.provider, 'school-whatsapp-policy', 'WhatsApp reste bloqué même si un producteur appelle directement le transport');
  const emailBeforeGuardian = emailRows().length;
  await platform.notifyGuardian('student-a', {
    kind: 'message', title: 'Réponse de test', body: 'Une réponse destinée à la famille.',
    channels: [], email: false, inApp: false,
  });
  const guardianEmails = emailRows().slice(emailBeforeGuardian);
  assert.equal(guardianEmails.length, 1, 'notifyGuardian ignore l’ancien opt-out e-mail et envoie toujours aux parents');
  assert.equal(guardianEmails[0].to_email, 'parent@example.test');
  assert.equal(guardianEmails[0].status, 'envoye');

  const paymentEmailBefore = emailRows().length;
  const paymentDelivery = await platform.notifyGuardian('student-a', {
    kind: 'paiement', title: 'Paiement reçu : 25 000 FCFA',
    body: 'Scolarité — Espèces. Reçu TEST-REC-01.',
    channels: ['email'], inApp: false, returnDelivery: true,
    receipt: { number: 'TEST-REC-01', amount: '25 000 FCFA', total: '25 000 FCFA', method: 'Espèces' },
  });
  const paymentEmails = emailRows().slice(paymentEmailBefore);
  assert.equal(paymentEmails.length, 1, 'un reçu de paiement doit créer un e-mail pour le tuteur');
  assert.equal(paymentEmails[0].to_email, 'parent@example.test');
  assert.equal(paymentEmails[0].status, 'envoye', 'le relais simulé doit accepter le reçu de paiement');
  assert.equal(paymentDelivery.email[0].status, 'envoye');

  const universityRecipients = new Set(['university-parent@example.test', 'university-student@example.test']);
  const beforeUniversityNotice = emailRows().length;
  await notifications.notifyStudent('student-university', {
    kind: 'bibliotheque', title: 'Emprunt universitaire', body: 'Un ouvrage vous a été attribué.',
  });
  const universityNotice = emailRows().slice(beforeUniversityNotice);
  assert.deepEqual(new Set(universityNotice.map((row) => row.to_email)), universityRecipients,
    'une notification à l’étudiant universitaire doit atteindre le compte étudiant et sa famille');
  assert(universityNotice.every((row) => row.status === 'envoye'));
  assert.equal(get(`SELECT COUNT(*) AS count FROM notifications WHERE user_id = ?`, 'university-student-account')?.count, 1,
    'le compte étudiant reçoit aussi la notification dans l’application');

  const beforeStudentAnnouncement = emailRows().length;
  await notifications.notifyAnnouncement({
    schoolId: 'school-a',
    announcement: { id: 'student-announcement', title: 'Annonce aux étudiants', body: 'Information du campus.', category: 'annonce', audience: 'eleves' },
  });
  const studentAnnouncement = emailRows().slice(beforeStudentAnnouncement);
  assert.equal(studentAnnouncement.length, 1,
    'une annonce destinée aux étudiants doit partir par e-mail aux comptes disposant d’une vraie adresse');
  assert.equal(studentAnnouncement[0].to_email, 'university-student@example.test');
  assert.equal(studentAnnouncement[0].status, 'envoye');
  assert.equal(studentAnnouncement.some((row) => row.to_email.endsWith('.invalid')), false,
    'les alias d’accès sans boîte réelle ne reçoivent pas d’e-mail');

  const beforeUniversityGrade = emailRows().length;
  await notifications.notifyGrade({
    studentId: 'student-university', subject: 'Mathématiques', score: 16, term: 'T1', schoolId: 'school-a',
  });
  const universityGrade = emailRows().slice(beforeUniversityGrade);
  assert.deepEqual(new Set(universityGrade.map((row) => row.to_email)), universityRecipients,
    'une nouvelle note notifie le parent et l’étudiant universitaire');

  const beforeUniversityDunning = emailRows().length;
  const dunningDelivery = await platform.notifyGuardian('student-university', {
    kind: 'relance', title: 'Relance de frais', body: 'Un solde reste dû.', channels: ['email'],
    inApp: false, returnDelivery: true,
  });
  const universityDunning = emailRows().slice(beforeUniversityDunning);
  assert.deepEqual(new Set(universityDunning.map((row) => row.to_email)), universityRecipients,
    'les relances de frais atteignent aussi l’étudiant universitaire');
  assert.equal(dunningDelivery.email.length, 2);

  settings.saveNotificationSettings({ paiement: { sms: true, whatsapp: false }, absence: { sms: true, whatsapp: false } }, 'school-a');
  settings.saveParentSmsDeliveryEnabled('school-a', false);
  assert.equal(settings.familySmsEnabled('paiement', 'school-a'), false, 'l’interrupteur général bloque toutes les catégories SMS parentales');
  const blockedByMaster = await platform.sendSms({
    tenantId: 'school-a', to: '+24206000001', body: 'SMS suspendu',
    recipientType: 'parent', notificationKind: 'absence',
  });
  assert.equal(blockedByMaster.provider, 'school-policy');
  assert.equal(blockedByMaster.status, 'simule');

  const sensitive = await platform.sendSms({
    tenantId: 'school-a', to: '+24206000001', body: 'Identifiants confidentiels',
    sensitive: true, recipientType: 'parent', notificationKind: 'parent_credentials',
  });
  assert.notEqual(sensitive.provider, 'school-policy', 'les SMS transactionnels sensibles sont exemptés de l’interrupteur');
  const sensitiveRow = get('SELECT * FROM sms_outbox WHERE id = ?', sensitive.id);
  assert.equal(sensitiveRow.sensitive, 1);
  assert.notEqual(sensitiveRow.body, 'Identifiants confidentiels', 'le contenu sensible ne doit pas être conservé en clair');

  const staffSms = await platform.sendSms({
    tenantId: 'school-a', to: '+24206000002', body: 'SMS au personnel', recipientType: 'staff',
  });
  assert.equal(staffSms.provider, 'journal', 'l’interrupteur parental ne bloque pas le personnel');

  settings.saveParentSmsDeliveryEnabled('school-a', true);
  const inferredParent = await platform.sendSms({
    tenantId: 'school-a', to: '+24206000001', body: 'Réponse non autorisée par SMS', notificationKind: 'message',
  });
  assert.equal(inferredParent.provider, 'school-policy', 'un numéro parental est classifié même sans type explicite');
  const inferredRow = get('SELECT * FROM sms_outbox WHERE id = ?', inferredParent.id);
  assert.equal(inferredRow.recipient_type, 'parent');
  assert.equal(inferredRow.notification_kind, 'message');

  settings.saveNotificationSettings({ absence: { sms: true, whatsapp: false } }, 'school-a');
  const allowedAttendance = await platform.sendSms({
    tenantId: 'school-a', to: '+24206000001', body: 'Présence autorisée',
    recipientType: 'parent', notificationKind: 'absence',
  });
  assert.equal(allowedAttendance.provider, 'journal', 'une catégorie autorisée passe la politique scolaire');

  settings.saveParentSmsDeliveryEnabled('school-a', false);
  const retryId = uid('sms');
  run(`INSERT INTO sms_outbox (id,tenant_id,to_number,body,status,provider,error,created_at,recipient_type,notification_kind)
      VALUES (?,?,?,'relance de test','echec','webhook','test',?,'parent','paiement')`,
  retryId, 'school-a', '+24206000001', now());
  const blockedRetry = await platform.resendSms(get('SELECT * FROM sms_outbox WHERE id = ?', retryId));
  assert.equal(blockedRetry.disabled, true, 'une relance SMS parentale respecte l’interrupteur courant');
  assert.equal(blockedRetry.provider, 'school-policy');

  const pendingDeviceId = uid('sms');
  run(`INSERT INTO sms_outbox (id,tenant_id,to_number,body,status,provider,created_at,recipient_type,notification_kind)
      VALUES (?,?,?,'file de test','en_attente','device',?,'parent','message')`,
  pendingDeviceId, 'school-a', '+24206000001', now());
  const claimed = platform.claimSms({ limit: 10, device: 'notification-policy-test' });
  assert.equal(claimed.some((message) => message.id === pendingDeviceId), false, 'la reprise téléphone ne remet pas un SMS parental interdit');
  const blockedDeviceRow = get('SELECT * FROM sms_outbox WHERE id = ?', pendingDeviceId);
  assert.equal(blockedDeviceRow.status, 'simule');
  assert.equal(blockedDeviceRow.provider, 'school-policy');

  // Le pointage appelle notifyGuardian avec un canal SMS explicitement forcé.
  // Vérifie que cette règle métier survit au second contrôle de la passerelle.
  process.env.SMS_PROVIDER = 'device';
  process.env.SMS_DEVICE_TOKEN = 'local-notification-policy-device-token';
  settings.saveParentSmsDeliveryEnabled('school-a', false);
  assert.equal(settings.familySmsEnabled('presence', 'school-a'), false,
    'le commutateur parental courant est bien désactivé avant le pointage');
  const attendanceEmailBefore = emailRows().length;
  const attendanceSmsBefore = smsRows().length;
  await notifications.notifyAttendance({
    studentId: 'student-a', status: 'absent', date: '2026-11-01',
    session: 'Avant-midi', schoolId: 'school-a',
  });
  const attendanceEmails = emailRows().slice(attendanceEmailBefore);
  assert.equal(attendanceEmails.length, 2,
    'un pointage sans personnel affecté doit prévenir le tuteur et la super-administration');
  const familyAttendanceEmail = attendanceEmails.find((row) => row.to_email === 'parent@example.test');
  assert.equal(familyAttendanceEmail?.subject, 'Présence : absent(e)');
  assert.equal(familyAttendanceEmail?.status, 'envoye', 'le relais simulé doit accepter le message de présence');
  const superAdminAttendanceEmail = attendanceEmails.find((row) => row.to_email === 'owner@example.test');
  assert.equal(superAdminAttendanceEmail?.subject, 'Présence : absent(e) — Élève Test');
  assert.equal(superAdminAttendanceEmail?.kind, 'alerte-superadmin');
  assert.equal(superAdminAttendanceEmail?.tenant_id, 'school-a');
  assert.equal(superAdminAttendanceEmail?.student_id, 'student-a');
  assert.match(superAdminAttendanceEmail?.text_body ?? '', /Établissement : Établissement school-a/);
  assert.match(superAdminAttendanceEmail?.text_body ?? '', /Élève : Élève Test \(student-a\)/);
  assert.match(superAdminAttendanceEmail?.text_body ?? '', /absent\(e\).*2026-11-01/);
  const forcedAttendanceSms = smsRows().slice(attendanceSmsBefore);
  assert.equal(forcedAttendanceSms.length, 1, 'le pointage doit produire un SMS parent malgré le commutateur général');
  assert.equal(forcedAttendanceSms[0].status, 'en_attente');
  assert.equal(forcedAttendanceSms[0].provider, 'device', 'aucun fournisseur tiers n’est appelé par le test');
  assert.equal(forcedAttendanceSms[0].recipient_type, 'parent');
  assert.equal(forcedAttendanceSms[0].notification_kind, 'presence');
  const failedAttendanceId = uid('sms');
  run(`INSERT INTO sms_outbox (id,tenant_id,to_number,body,status,provider,error,created_at,recipient_type,notification_kind)
      VALUES (?,?,?,'pointage à relancer','echec','device','panne locale',?,'parent','presence')`,
  failedAttendanceId, 'school-a', '+24206000001', now());
  const retriedAttendance = await platform.resendSms(get('SELECT * FROM sms_outbox WHERE id = ?', failedAttendanceId));
  assert.equal(retriedAttendance.status, 'en_attente', 'une relance de pointage reste possible malgré l’opt-out général');
  const attendanceClaim = platform.claimSms({ limit: 10, device: 'notification-policy-attendance' });
  assert(attendanceClaim.some((message) => message.id === forcedAttendanceSms[0].id),
    'la reprise par le téléphone ne doit pas rebloquer un pointage explicitement forcé');
  assert(attendanceClaim.some((message) => message.id === failedAttendanceId),
    'le téléphone peut reprendre une relance de pointage après réservation');
  process.env.SMS_PROVIDER = 'none';
  process.env.SMS_DEVICE_TOKEN = '';

  // Mock webhook provider: validate successful parental SMS delivery locally,
  // without making a request to a real gateway or sending a real message.
  process.env.SMS_PROVIDER = 'webhook';
  process.env.SMS_API_URL = 'https://sms-gateway.test/messages';
  process.env.SMS_API_KEY = smsTestApiKey;
  for (const [status, expectedSubject, smsTitle] of [
    ['absent', 'Présence : absent(e)', 'Présence : absent(e)'],
    ['present', 'Présence : présent(e)', 'Présence : présent(e)'],
    ['retard', 'Présence : en retard', 'Présence : en retard'],
    ['excuse', 'Présence : excusé(e)', 'Présence : excusé(e)'],
    ['supprime', 'Pointage supprimé', 'Pointage supprimé'],
  ]) {
    const before = emailRows().length;
    const smsBefore = smsRows().length;
    const providerBefore = smsDeliveries.length;
    await notifications.notifyAttendance({
      studentId: 'student-a', status, date: '2026-11-01', session: 'Après-midi', schoolId: 'school-a',
    });
    const notice = emailRows().slice(before);
    assert.equal(notice.length, 2, `${status} doit prévenir le tuteur et la super-administration`);
    const parentNotice = notice.find((row) => row.to_email === 'parent@example.test');
    const superAdminNotice = notice.find((row) => row.to_email === 'owner@example.test');
    assert.equal(parentNotice?.subject, expectedSubject);
    assert.equal(parentNotice?.status, 'envoye');
    assert.equal(superAdminNotice?.subject, `${expectedSubject} — Élève Test`);
    assert.equal(superAdminNotice?.kind, 'alerte-superadmin');
    assert.equal(superAdminNotice?.student_id, 'student-a');

    const smsNotice = smsRows().slice(smsBefore);
    assert.equal(smsNotice.length, 1, `${status} doit produire un SMS parental`);
    assert.equal(smsNotice[0].status, 'envoye', `${status} doit réussir avec la passerelle simulée`);
    assert.equal(smsNotice[0].provider, 'webhook');
    assert.equal(smsNotice[0].to_number, '+24206000001');
    assert.equal(smsNotice[0].recipient_type, 'parent');
    assert.equal(smsNotice[0].notification_kind, 'presence');
    const smsDelivery = smsDeliveries.slice(providerBefore);
    assert.equal(smsDelivery.length, 1, 'la passerelle simulée ne reçoit qu’un SMS parental par événement');
    assert.equal(smsDelivery[0].to, '+24206000001');
    assert(smsDelivery[0].message.includes(smsTitle), 'le SMS contient le libellé du statut transmis');
    assert.match(smsDelivery[0].message, /2026-11-01/);
  }
  process.env.SMS_PROVIDER = 'none';
  process.env.SMS_API_URL = '';
  process.env.SMS_API_KEY = '';

  const attendanceStaffIds = [
    'attendance-class-teacher-user', 'attendance-schedule-teacher-user',
    'attendance-program-teacher-user', 'attendance-direction',
  ];
  for (const [index, [status, expectedSubject]] of [
    ['absent', 'Présence : absent(e)'],
    ['present', 'Présence : présent(e)'],
    ['retard', 'Présence : en retard'],
  ].entries()) {
    const before = emailRows().length;
    await notifications.notifyAttendance({
      studentId: 'attendance-student', status, date: '2026-11-01', session: 'Avant-midi', schoolId: 'attendance-school',
    });
    const notice = emailRows().slice(before);
    assert.equal(notice.length, expectedAttendanceEmailTargets.size,
      `${status} doit prévenir la famille, les enseignants de la classe/du programme et la direction`);
    assert.deepEqual(new Set(notice.map((row) => row.to_email)), expectedAttendanceEmailTargets,
      `${status} reste limité aux destinataires affectés à l’élève`);
    assert.equal(notice.find((row) => row.to_email === 'attendance-family@example.test')?.subject, expectedSubject);
    const superAdminEmail = notice.find((row) => row.to_email === 'owner@example.test');
    assert.equal(superAdminEmail?.subject, `${expectedSubject} — Élève Test`);
    assert.equal(superAdminEmail?.kind, 'alerte-superadmin');
    assert.equal(superAdminEmail?.tenant_id, 'attendance-school');
    assert.equal(superAdminEmail?.student_id, 'attendance-student');
    assert.match(superAdminEmail?.text_body ?? '', /Élève : Élève Test \(attendance-student\)/);
    const staffEmails = notice.filter((row) => ![
      'attendance-family@example.test', 'owner@example.test',
    ].includes(row.to_email));
    assert(staffEmails.every((row) => row.subject === `${expectedSubject} — Élève Test`));
    assert(staffEmails.every((row) => row.tenant_id === 'attendance-school'
      && row.student_id === 'attendance-student' && row.kind === 'presence'),
    'les e-mails du personnel gardent leur établissement et élève d’origine dans la file');
    assert(notice.every((row) => row.status === 'envoye'));
    for (const userId of attendanceStaffIds) {
      assert.equal(get('SELECT COUNT(*) AS count FROM notifications WHERE user_id = ?', userId)?.count, index + 1,
        `${userId} reçoit l’alerte ${status} dans l’application`);
    }
    assert.equal(get('SELECT COUNT(*) AS count FROM notifications WHERE user_id = ?', 'attendance-unassigned-teacher-user')?.count, 0,
      'un enseignant non affecté ne reçoit pas la notification in-app nominative');
  }
  assert.equal(get('SELECT COUNT(*) AS count FROM email_outbox WHERE to_email = ?', 'unassigned-teacher@example.test')?.count, 0,
    'un enseignant non affecté ne reçoit pas l’e-mail nominatif');
  assert.equal(get('SELECT COUNT(*) AS count FROM email_outbox WHERE to_email = ?', 'finance-teacher@example.test')?.count, 0,
    'un compte financier ne reçoit pas d’alerte de pointage malgré une ancienne fiche enseignant affectée');
  assert.equal(get('SELECT COUNT(*) AS count FROM notifications WHERE user_id = ?', 'attendance-finance-staff-user')?.count, 0);

  const beforeProgramAttendance = emailRows().length;
  await notifications.notifyAttendance({
    studentId: 'attendance-program-student', status: 'retard', date: '2026-11-01',
    session: 'Après-midi', schoolId: 'attendance-school',
  });
  const programAttendanceNotice = emailRows().slice(beforeProgramAttendance);
  assert.deepEqual(new Set(programAttendanceNotice.map((row) => row.to_email)), expectedProgramAttendanceEmailTargets,
    'un étudiant sans classe reçoit l’alerte de son programme et de sa direction, pas des enseignants d’autres classes');
  assert.equal(get('SELECT COUNT(*) AS count FROM notifications WHERE user_id = ?', 'attendance-class-teacher-user')?.count, 3);
  assert.equal(get('SELECT COUNT(*) AS count FROM notifications WHERE user_id = ?', 'attendance-schedule-teacher-user')?.count, 3);
  assert.equal(get('SELECT COUNT(*) AS count FROM notifications WHERE user_id = ?', 'attendance-program-teacher-user')?.count, 4);
  assert.equal(get('SELECT COUNT(*) AS count FROM notifications WHERE user_id = ?', 'attendance-direction')?.count, 4);

  const beforeWrongSchoolAttendance = emailRows().length;
  await notifications.notifyAttendance({
    studentId: 'attendance-student', status: 'present', date: '2026-11-01',
    session: 'Après-midi', schoolId: 'school-a',
  });
  const wrongSchoolAttendance = emailRows().slice(beforeWrongSchoolAttendance);
  assert.deepEqual(new Set(wrongSchoolAttendance.map((row) => row.to_email)),
    new Set(['attendance-family@example.test', 'owner@example.test']),
    'un identifiant d’école incohérent ne doit pas diffuser au personnel, mais reste visible à la super-administration');
  assert.equal(get('SELECT COUNT(*) AS count FROM notifications WHERE user_id = ?', 'attendance-direction')?.count, 4);

  const beforeAttendancePayment = emailRows().length;
  await platform.notifyGuardian('attendance-student', {
    kind: 'paiement', title: 'Paiement reçu : 10 000 FCFA', body: 'Reçu de test.',
    channels: ['email'], inApp: false,
  });
  const attendancePaymentEmails = emailRows().slice(beforeAttendancePayment);
  assert.deepEqual(new Set(attendancePaymentEmails.map((row) => row.to_email)), new Set(['attendance-family@example.test']),
    'un paiement reste familial et ne part pas aux enseignants ni à la direction');

  const blockedWhatsappId = uid('wa');
  run(`INSERT INTO sms_outbox (id,tenant_id,to_number,body,status,provider,error,created_at,recipient_type,notification_kind)
      VALUES (?,?,?,'WhatsApp désactivé','echec','twilio-whatsapp','test',?,'parent','communique')`,
  blockedWhatsappId, 'school-a', '+24206000001', now());
  const blockedWhatsappRetry = await platform.resendSms(get('SELECT * FROM sms_outbox WHERE id = ?', blockedWhatsappId));
  assert.equal(blockedWhatsappRetry.provider, 'school-whatsapp-policy', 'une relance WhatsApp parentale respecte son opt-in par catégorie');
  assert.equal(blockedWhatsappRetry.disabled, true);

  settings.saveNotificationSettings({ annonce: { sms: true, whatsapp: true } }, 'school-a');
  const directWhatsApp = await platform.sendWhatsApp({
    tenantId: 'school-a', to: '+24206000001', body: 'WhatsApp explicitement autorisé',
    recipientType: 'parent', notificationKind: 'annonce',
  });
  assert.equal(directWhatsApp.provider, 'twilio-whatsapp');
  const directWhatsAppRow = get('SELECT * FROM sms_outbox WHERE id = ?', directWhatsApp.id);
  assert.equal(directWhatsAppRow.recipient_type, 'parent');
  assert.equal(directWhatsAppRow.notification_kind, 'annonce');
  const whatsappId = uid('wa');
  run(`INSERT INTO sms_outbox (id,tenant_id,to_number,body,status,provider,error,created_at,recipient_type,notification_kind)
      VALUES (?,?,?,'WhatsApp autorisé','echec','twilio-whatsapp','test',?,'parent','annonce')`,
  whatsappId, 'school-a', '+24206000001', now());
  const whatsappRetry = await platform.resendSms(get('SELECT * FROM sms_outbox WHERE id = ?', whatsappId));
  assert.equal(whatsappRetry.provider, 'twilio-whatsapp', 'la politique SMS générale ne doit pas bloquer une relance WhatsApp opt-in');
  assert.equal(whatsappRetry.status, 'simule', 'le test ne contacte aucune passerelle WhatsApp réelle');

  const suspensionBefore = emailRows('alerte-superadmin').length;
  const response = new FakeResponse();
  alerts.deferUserSuspensionAlert({
    user: { id: 'suspended-user', name: 'Compte test', email: 'suspended@example.test' },
    tenantId: 'school-a', reason: 'vérification de la suspension', response,
  });
  await settle();
  assert.equal(emailRows('alerte-superadmin').length, suspensionBefore, 'l’alerte attend la fin de la réponse HTTP');
  response.finish();
  await waitUntil(() => {
    const rows = emailRows('alerte-superadmin');
    return rows.length === suspensionBefore + 1 && rows.at(-1)?.status === 'envoye';
  }, 'alerte de suspension absente ou non livrée');
  const suspensionMail = emailRows('alerte-superadmin').at(-1);
  assert.equal(suspensionMail.to_email, 'owner@example.test');
  assert.equal(suspensionMail.status, 'envoye');
  assert.match(suspensionMail.subject, /Suspension/);
  assert.match(suspensionMail.text_body, /suspended@example\.test/);
  assert.match(suspensionMail.text_body, /Établissement school-a/);

  const paymentBefore = emailRows('alerte-superadmin').length;
  alerts.deferConfirmedFeePayment({
    tenantId: 'school-a', reference: 'PAY-POLICY-001', amount: 1250, currency: 'XAF',
    studentName: 'Élève Test', source: 'paiement confirmé de test',
  });
  await waitUntil(() => {
    const rows = emailRows('alerte-superadmin');
    return rows.length === paymentBefore + 1 && rows.at(-1)?.status === 'envoye';
  }, 'alerte de paiement confirmé absente ou non livrée');
  assert.equal(emailRows('alerte-superadmin').at(-1).subject, 'Paiement confirmé');
  assert.match(emailRows('alerte-superadmin').at(-1).text_body, /PAY-POLICY-001/);

  const { activateFromIntent } = await import('../server/subscriptions.js');
  addTenant('school-subscription', { status: 'essai', trialEndsAt: future, paidUntil: null });
  const intentId = uid('pmi');
  run(`INSERT INTO payment_intents (id,reference,school_id,provider,amount_minor,currency,status,payload,created_at,updated_at)
      VALUES (?,'ABO-POLICY-001','school-subscription','monerails',15000,'XAF','en_attente',?,?,?)`,
  intentId, JSON.stringify({ kind: 'subscription', planId: 'essentiel', months: 1, amountFcfa: 15000, amountLocal: 15000 }), timestamp, timestamp);
  const subscriptionBefore = emailRows('alerte-superadmin').length;
  const activated = activateFromIntent(get('SELECT * FROM payment_intents WHERE id = ?', intentId));
  assert.equal(activated.ok, true);
  await waitUntil(() => {
    const rows = emailRows('alerte-superadmin');
    return rows.length === subscriptionBefore + 1 && rows.at(-1)?.status === 'envoye';
  }, 'paiement d’abonnement confirmé non signalé ou non livré');
  const duplicate = activateFromIntent(get('SELECT * FROM payment_intents WHERE id = ?', intentId));
  assert.equal(duplicate.alreadyConfirmed, true);
  await settle();
  assert.equal(emailRows('alerte-superadmin').length, subscriptionBefore + 1, 'un webhook rejoué ne double pas l’alerte abonnement');
  assert.match(emailRows('alerte-superadmin').at(-1).text_body, /abonnement confirmé par paiement en ligne/);

  addTenant('trial-expired', { status: 'essai', trialEndsAt: past, paidUntil: null });
  addTenant('subscription-expired', { status: 'actif', trialEndsAt: null, paidUntil: past });
  const expiryBefore = emailRows('alerte-superadmin').length;
  const expiry = await alerts.runSchoolExpiryAlerts();
  assert.equal(expiry.checked, 2);
  assert.equal(expiry.alerted, 2);
  assert.equal(expiry.skipped, 0);
  assert.equal(emailRows('alerte-superadmin').length, expiryBefore + 2);
  const expiryAgain = await alerts.runSchoolExpiryAlerts();
  assert.equal(expiryAgain.alerted, 0);
  assert.equal(expiryAgain.skipped, 2, 'les échéances déjà signalées ne sont pas renvoyées');
  assert.equal(emailRows('alerte-superadmin').length, expiryBefore + 2);

  process.env.SUPERADMIN_EMAIL = 'failed@example.test';
  const mailFailureTenant = 'trial-mail-failure';
  addTenant(mailFailureTenant, { status: 'essai', trialEndsAt: past, paidUntil: null });
  const failedExpiry = await alerts.runSchoolExpiryAlerts();
  assert.equal(failedExpiry.alerted, 0, 'un e-mail refusé ne doit pas être compté comme une alerte envoyée');
  assert.equal(failedExpiry.skipped, failedExpiry.checked);
  assert.equal(get('SELECT 1 AS present FROM app_settings WHERE key LIKE ?', `superadmin_school_expiry:${mailFailureTenant}:%`), null,
    'un échec e-mail libère le marqueur pour permettre une nouvelle tentative');
  const failedCalls = mailCalls.filter((message) => message.to === 'failed@example.test').length;
  await alerts.runSchoolExpiryAlerts();
  assert.equal(mailCalls.filter((message) => message.to === 'failed@example.test').length, failedCalls + 1,
    'l’échec d’acheminement peut être repris au prochain passage du job');

  process.env.SUPERADMIN_EMAIL = 'owner@example.test';
  process.env.SUPERADMIN_EMAIL_ALIASES = 'failed@example.test';
  const mixedDelivery = await alerts.alertSuperAdmins({ title: 'Test de livraison mixte', body: 'Test.' });
  assert.deepEqual(mixedDelivery, { sent: 1, queued: 0, failed: 1, skipped: false },
    'les résultats comptent les livraisons, files et échecs séparément');
  process.env.SUPERADMIN_EMAIL = '';
  process.env.SUPERADMIN_EMAIL_ALIASES = '';
  addTenant('trial-no-recipient', { status: 'essai', trialEndsAt: past, paidUntil: null });
  const noRecipient = await alerts.runSchoolExpiryAlerts();
  assert.ok(noRecipient.checked >= 1);
  assert.equal(noRecipient.skipped, noRecipient.checked);
  assert.equal(get('SELECT 1 AS present FROM app_settings WHERE key LIKE ?', 'superadmin_school_expiry:trial-no-recipient:%'), null,
    'l’absence de destinataire ne consomme pas le marqueur d’échéance');

  process.env.SUPERADMIN_EMAIL = 'owner@example.test';
  process.env.SUPERADMIN_EMAIL_ALIASES = '';
  const appModule = await import('../server/app.js');
  await appModule.ready;
  const { hashPassword } = await import('../server/auth.js');
  addUser({
    id: 'lockout-user', email: 'lockout@example.test', name: 'Compte verrouillé',
    role: 'admin', tenantId: 'school-a',
  });
  run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword('Correct-Login-Password-2026!'), 'lockout-user');
  appServer = appModule.app.listen(0, '127.0.0.1');
  await new Promise((resolve) => appServer.once('listening', resolve));
  const api = `http://127.0.0.1:${appServer.address().port}`;
  const login = async () => fetch(`${api}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'lockout@example.test', password: 'Wrong-Login-Password-2026!' }),
  });
  const lockoutBefore = emailRows('alerte-superadmin').filter((row) => /Verrouillage/.test(row.subject)).length;
  for (let attempt = 1; attempt <= 7; attempt += 1) {
    const result = await login();
    assert.equal(result.status, 401, `échec ${attempt} attendu avant le verrouillage`);
  }
  assert.equal(emailRows('alerte-superadmin').filter((row) => /Verrouillage/.test(row.subject)).length, lockoutBefore,
    'aucune alerte n’est émise avant le seuil de huit échecs');
  const eighthAttempt = await login();
  assert.equal(eighthAttempt.status, 401, 'la huitième tentative échouée déclenche la limite de connexion');
  await waitUntil(() => emailRows('alerte-superadmin').filter((row) => /Verrouillage/.test(row.subject)).length === lockoutBefore + 1,
    'le seuil de verrouillage n’a pas alerté la super-administration');
  const locked = await login();
  assert.equal(locked.status, 429, 'les tentatives suivantes sont verrouillées pendant cinq minutes');
  assert.equal(emailRows('alerte-superadmin').filter((row) => /Verrouillage/.test(row.subject)).length, lockoutBefore + 1,
    'le verrouillage ne produit qu’une alerte au franchissement du seuil');

  // Sans fournisseur, les e-mails du personnel doivent être conservés en file
  // (pas supprimés silencieusement parce que mailReady() est faux).
  addUser({ id: 'notify-admin-queue', email: 'admin-queue@example.test', name: 'Direction en file', role: 'admin', tenantId: 'school-a' });
  addUser({ id: 'notify-teacher-queue', email: 'teacher-queue@example.test', name: 'Enseignant en file', role: 'teacher', tenantId: 'school-a' });
  process.env.MAIL_PROVIDER = 'none';
  const callsBeforeQueue = mailCalls.length;
  const beforeStaffQueue = emailRows().length;
  const staffRecipients = await notifications.notifyStaff({
    schoolId: 'school-a', title: 'Notification à mettre en file', body: 'Test sans fournisseur.', kind: 'test-notification',
  });
  assert.equal(staffRecipients, 3);
  const staffQueue = emailRows().slice(beforeStaffQueue);
  assert.equal(staffQueue.length, 3, 'chaque direction/enseignant doit créer une entrée de file');
  assert.deepEqual(new Set(staffQueue.map((item) => item.to_email)), new Set([
    'admin-queue@example.test', 'teacher-queue@example.test', 'lockout@example.test',
  ]));
  assert(staffQueue.every((item) => item.status === 'en_attente'), 'les e-mails sans fournisseur restent en attente');
  assert.equal(mailCalls.length, callsBeforeQueue, 'le test sans fournisseur ne doit pas appeler le relais local');

  const beforeAnnouncementQueue = emailRows().length;
  await notifications.notifyAnnouncement({
    schoolId: 'school-a',
    announcement: { id: 'announcement-queue', title: 'Annonce en file', body: 'Relais à rétablir.', category: 'annonce', audience: 'enseignants' },
  });
  const announcementQueue = emailRows().slice(beforeAnnouncementQueue);
  assert.equal(announcementQueue.length, 1, 'l’annonce à l’équipe doit aussi être conservée sans fournisseur');
  assert.equal(announcementQueue[0].to_email, 'teacher-queue@example.test');
  assert.equal(announcementQueue[0].status, 'en_attente');

  process.env.MAIL_PROVIDER = 'relay';
  const { flushMailQueue, sendMail, resendEmail, explainMailError, mailerStatus } = await import('../server/mailer.js');
  await flushMailQueue({ limit: 40 });
  for (const queued of [...staffQueue, ...announcementQueue]) {
    assert.equal(get('SELECT status FROM email_outbox WHERE id = ?', queued.id)?.status, 'envoye',
      'la file du personnel doit être vidée après rétablissement du relais');
  }

  const permanentFailure = await sendMail({
    to: 'failed@example.test', subject: 'Refus permanent de test', html: '<p>contenu local</p>', kind: 'retry-test',
  });
  assert.equal(permanentFailure.status, 'echec');
  const permanentRow = get('SELECT attempts, next_attempt_at FROM email_outbox WHERE id = ?', permanentFailure.id);
  assert.equal(permanentRow.attempts, 1, 'un refus permanent ne doit pas être retenté immédiatement');
  assert.equal(permanentRow.next_attempt_at, null, 'un refus permanent ne doit pas entrer dans la reprise automatique');

  const temporaryFailure = await sendMail({
    to: 'retry-mail@example.test', subject: 'Panne temporaire de test', html: '<p>contenu local</p>', kind: 'retry-test',
  });
  assert.equal(temporaryFailure.status, 'echec');
  const temporaryRow = get('SELECT attempts, next_attempt_at FROM email_outbox WHERE id = ?', temporaryFailure.id);
  assert.equal(temporaryRow.attempts, 2, 'la panne temporaire garde le nombre de tentatives immédiates');
  assert.ok(temporaryRow.next_attempt_at, 'la panne temporaire doit programmer une reprise');
  const callsBeforeNotDueFlush = mailCalls.length;
  const notDue = await flushMailQueue({ limit: 40 });
  assert.equal(notDue.tentatives, 0, 'le worker attend l’échéance programmée');
  assert.equal(mailCalls.length, callsBeforeNotDueFlush, 'aucun message n’est renvoyé avant sa prochaine échéance');

  run('UPDATE email_outbox SET next_attempt_at = ? WHERE id = ?',
    new Date(Date.now() - 1_000).toISOString(), temporaryFailure.id);
  transientRelayShouldFail = false;
  const recovered = await flushMailQueue({ limit: 40 });
  assert.equal(recovered.tentatives, 1);
  assert.equal(recovered.envoye, 1);
  const recoveredRow = get('SELECT status, attempts, next_attempt_at FROM email_outbox WHERE id = ?', temporaryFailure.id);
  assert.equal(recoveredRow.status, 'envoye');
  assert.equal(recoveredRow.attempts, 3);
  assert.equal(recoveredRow.next_attempt_at, null);
  assert.equal(mailCalls.filter((message) => message.to === 'retry-mail@example.test').length, 3,
    'deux appels temporaires initiaux et un seul appel après rétablissement');

  const quotaStartedAt = Date.now();
  const quotaFailure = await sendMail({
    to: 'quota-mail@example.test', subject: 'Quota journalier du relais', html: '<p>contenu local</p>', kind: 'retry-test',
  });
  assert.equal(quotaFailure.status, 'echec');
  assert.match(quotaFailure.error, /Service invoked too many times for one day: email/i);
  assert.match(explainMailError(quotaFailure.error), /quota quotidien.*24 h/i);
  const quotaRow = get('SELECT status, attempts, next_attempt_at FROM email_outbox WHERE id = ?', quotaFailure.id);
  assert.equal(quotaRow.status, 'echec');
  assert.equal(quotaRow.attempts, 1, 'un quota journalier ne doit pas déclencher plusieurs tentatives immédiates');
  assert.ok(Date.parse(quotaRow.next_attempt_at) - quotaStartedAt >= 23 * 60 * 60_000,
    'le prochain essai doit attendre la fenêtre de renouvellement Google');
  const quotaCallsBeforeRetry = mailCalls.length;
  const deferredQuotaRetry = await resendEmail(get('SELECT * FROM email_outbox WHERE id = ?', quotaFailure.id));
  assert.equal(deferredQuotaRetry.status, 'en_attente', 'une relance manuelle avant échéance est différée');
  assert.equal(deferredQuotaRetry.deferred, true);
  assert.equal(mailCalls.length, quotaCallsBeforeRetry, 'une relance différée ne rappelle pas le relais');
  const quotaNotDue = await flushMailQueue({ limit: 40 });
  assert.equal(quotaNotDue.tentatives, 0, 'le worker attend la fenêtre de quota avant de retenter');
  assert.equal(mailCalls.length, quotaCallsBeforeRetry);
  run('UPDATE email_outbox SET next_attempt_at = ? WHERE id = ?',
    new Date(Date.now() - 1_000).toISOString(), quotaFailure.id);
  quotaRelayShouldFail = false;
  const quotaRecovered = await flushMailQueue({ limit: 40 });
  assert.equal(quotaRecovered.tentatives, 1);
  assert.equal(quotaRecovered.envoye, 1);
  assert.equal(get('SELECT status FROM email_outbox WHERE id = ?', quotaFailure.id)?.status, 'envoye',
    'le message repart quand la fenêtre de quota est revenue');

  // Si le secours est activé après l'échec, le worker reprend aussitôt la ligne
  // dont l'échéance était à 24 h, et Brevo n'est sollicité qu'après l'erreur quota.
  quotaRelayShouldFail = true;
  const quotaFallbackFailure = await sendMail({
    to: 'quota-fallback-mail@example.test', subject: 'Secours Brevo après quota Google',
    html: '<p>contenu de notification</p>', kind: 'retry-test',
  });
  assert.equal(quotaFallbackFailure.status, 'echec');
  assert.ok(Date.parse(quotaFallbackFailure.retryAt) - Date.now() >= 23 * 60 * 60_000);
  assert.deepEqual(mailerStatus().availableProviders, ['relay'], 'le secours reste inactif sans opt-in');
  const brevoCallsBeforeFailover = brevoCalls.length;
  const quotaRelayCallsBeforeFailover = mailCalls.filter((message) => message.to === 'quota-fallback-mail@example.test').length;
  process.env.MAIL_QUOTA_FALLBACK_PROVIDER = 'brevo';
  assert.deepEqual(mailerStatus().availableProviders, ['relay', 'brevo']);
  const quotaFallbackQueue = await flushMailQueue({ limit: 40 });
  assert.equal(quotaFallbackQueue.tentatives, 1, 'le worker ignore l’attente 24 h quand Brevo est activé');
  assert.equal(quotaFallbackQueue.envoye, 1);
  const quotaFallbackRow = get('SELECT status, provider, next_attempt_at FROM email_outbox WHERE id = ?', quotaFallbackFailure.id);
  assert.equal(quotaFallbackRow.status, 'envoye');
  assert.equal(quotaFallbackRow.provider, 'brevo');
  assert.equal(quotaFallbackRow.next_attempt_at, null);
  assert.equal(brevoCalls.length, brevoCallsBeforeFailover + 1);
  assert.equal(brevoCalls.at(-1).sender.email, 'fallback@example.test');
  assert.equal(mailCalls.filter((message) => message.to === 'quota-fallback-mail@example.test').length,
    quotaRelayCallsBeforeFailover + 1, 'le worker ne doit faire qu’une tentative relais avant le secours Brevo');

  brevoShouldReject = true;
  const invalidFallback = await sendMail({
    to: 'quota-fallback-invalid@example.test', subject: 'Secours Brevo clé invalide',
    html: '<p>contenu de notification</p>', kind: 'retry-test',
  });
  assert.equal(invalidFallback.status, 'echec');
  assert.match(invalidFallback.error, /Brevo 401/i);
  assert.match(explainMailError(invalidFallback.error), /clé API Brevo refusée/i);
  assert.equal(get('SELECT next_attempt_at FROM email_outbox WHERE id = ?', invalidFallback.id)?.next_attempt_at, null,
    'une clé Brevo refusée ne doit pas être reprise automatiquement');
  const invalidCallsBeforeFlush = brevoCalls.length;
  const invalidFallbackFlush = await flushMailQueue({ limit: 40 });
  assert.equal(invalidFallbackFlush.tentatives, 0);
  assert.equal(brevoCalls.length, invalidCallsBeforeFlush, 'une erreur Brevo permanente ne doit pas reboucler');

  brevoFailureStatus = 429;
  const temporaryFallback = await sendMail({
    to: 'quota-fallback-temporary@example.test', subject: 'Secours Brevo temporairement limité',
    html: '<p>contenu de notification</p>', kind: 'retry-test',
  });
  assert.equal(temporaryFallback.status, 'echec');
  assert.match(temporaryFallback.error, /Brevo 429/i);
  const temporaryFallbackRow = get('SELECT attempts, next_attempt_at FROM email_outbox WHERE id = ?', temporaryFallback.id);
  assert.equal(temporaryFallbackRow.attempts, 1);
  assert.ok(Date.parse(temporaryFallbackRow.next_attempt_at) > Date.now(),
    'une limite temporaire Brevo doit garder son délai de reprise');
  const temporaryCallsBeforeFlush = brevoCalls.length;
  const deferredFallbackFlush = await flushMailQueue({ limit: 40 });
  assert.equal(deferredFallbackFlush.tentatives, 0,
    'le quota Google ne doit pas annuler le délai de reprise du secours Brevo');
  assert.equal(brevoCalls.length, temporaryCallsBeforeFlush,
    'une limite temporaire Brevo ne doit pas être sollicitée avant échéance');
  assert.equal(get('SELECT attempts FROM email_outbox WHERE id = ?', temporaryFallback.id)?.attempts, 1);
  brevoShouldReject = false;
  brevoFailureStatus = 401;
  process.env.MAIL_QUOTA_FALLBACK_PROVIDER = 'none';
  quotaRelayShouldFail = false;

  const expiredId = uid('mail');
  run(`INSERT INTO email_outbox
      (id,to_email,subject,kind,status,created_at,html,text_body,attempts)
      VALUES (?, 'expired@example.test', 'Old queued message', 'retry-test', 'en_attente', ?, '<p>old</p>', 'old body', 0)`,
  expiredId, new Date(Date.now() - 31 * 86_400_000).toISOString());
  await flushMailQueue({ limit: 40 });
  const expiredRow = get('SELECT status, error, html, text_body, next_attempt_at FROM email_outbox WHERE id = ?', expiredId);
  assert.equal(expiredRow.status, 'echec', 'un message trop ancien reste visible comme échec, pas en attente silencieuse');
  assert.match(expiredRow.error, /Contenu expiré/);
  assert.equal(expiredRow.html, null);
  assert.equal(expiredRow.text_body, null);
  assert.equal(expiredRow.next_attempt_at, null);

  const textOnlyId = uid('mail');
  run(`INSERT INTO email_outbox
      (id,to_email,subject,kind,status,created_at,text_body,attempts)
      VALUES (?, 'text-only@example.test', 'Text-only queued message', 'retry-test', 'en_attente', ?, 'local body', 0)`,
  textOnlyId, now());
  const textOnlyFlush = await flushMailQueue({ limit: 40 });
  assert.equal(textOnlyFlush.envoye, 1, 'une ancienne ligne en texte brut reste relançable');
  assert.equal(get('SELECT status FROM email_outbox WHERE id = ?', textOnlyId)?.status, 'envoye');
  assert.equal(mailCalls.find((message) => message.to === 'text-only@example.test')?.text, 'local body');

  const noContentId = uid('mail');
  run(`INSERT INTO email_outbox
      (id,to_email,subject,kind,status,created_at,attempts)
      VALUES (?, 'empty-body@example.test', 'Empty queued message', 'retry-test', 'en_attente', ?, 0)`,
  noContentId, now());
  await flushMailQueue({ limit: 40 });
  const noContentRow = get('SELECT status, error FROM email_outbox WHERE id = ?', noContentId);
  assert.equal(noContentRow.status, 'echec', 'une ligne sans contenu ne reste pas bloquée silencieusement en attente');
  assert.match(noContentRow.error, /Contenu non conservé/);

  const unauthenticatedCron = await fetch(`${api}/api/cron/mail`);
  assert.equal(unauthenticatedCron.status, 401, 'le vidage de la file doit être protégé par le secret de cron');
  const authorizedCron = await fetch(`${api}/api/cron/mail`, {
    headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` },
  });
  assert.equal(authorizedCron.status, 200);
  assert.equal((await authorizedCron.json()).ok, true);

  console.log('✓ SMS parental simulé réussi pour présent, absent, retard, excusé et suppression; e-mails parentaux/superadmin et notifications vérifiés.');
  console.log('✓ Resend : expéditeur de test exclu, domaine vérifié simulé en secours, aucun envoi externe');
  console.log('✓ destinataires étudiant/famille : annonces, notes et relances ciblent les comptes concernés');
  console.log('✓ file e-mail : reprises temporaires planifiées, erreurs permanentes visibles et contenu expiré signalé');
  console.log('✓ tâche planifiée de reprise e-mail authentifiée');
} finally {
  if (appServer) await new Promise((resolve) => appServer.close(resolve));
  closeDatabase();
  await new Promise((resolve) => mailRelay.close(resolve));
  await rm(tempDir, { recursive: true, force: true });
}
