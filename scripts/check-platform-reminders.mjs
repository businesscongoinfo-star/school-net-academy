#!/usr/bin/env node
// Vérifie la campagne de relance en environnement isolé avec des relais HTTP locaux.
// Aucun e-mail ou SMS n'est envoyé à un fournisseur réel.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const calls = { email: [], sms: [] };
const mock = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  let body = {};
  try { body = raw ? JSON.parse(raw) : {}; } catch { /* signalé par le statut du mock */ }
  if (req.url === '/mail') {
    calls.email.push(body);
    const fail = body.to === 'failed@example.test';
    res.writeHead(fail ? 422 : 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(fail ? { ok: false, error: 'Échec volontaire du relais de test.' } : { ok: true, id: `mock-mail-${calls.email.length}` }));
    return;
  }
  if (req.url === '/sms') {
    calls.sms.push(body);
    const fail = body.to === '+24206000002';
    res.writeHead(fail ? 422 : 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(fail ? { ok: false, error: 'Échec volontaire de la passerelle de test.' } : { ok: true }));
    return;
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end('{"ok":false}');
});
await new Promise((resolve, reject) => {
  mock.once('error', reject);
  mock.listen(0, '127.0.0.1', resolve);
});

const reservation = createServer();
await new Promise((resolve, reject) => {
  reservation.once('error', reject);
  reservation.listen(0, '127.0.0.1', resolve);
});
const port = reservation.address().port;
await new Promise((resolve) => reservation.close(resolve));
const directory = await mkdtemp(join(tmpdir(), 'sna-platform-reminders-'));
const databaseFile = join(directory, 'test.db');
const mockBase = `http://127.0.0.1:${mock.address().port}`;
const child = spawn(process.execPath, ['server/index.js'], {
  env: {
    ...process.env,
    PORT: String(port),
    DB_FILE: databaseFile,
    DATA_DIR: directory,
    SEED_DEMO: '0',
    NODE_ENV: 'development',
    EMAIL_CODE_TEST_BYPASS: '1',
    MODULES_ENFORCE: '0',
    SESSION_MODE: 'stateful',
    SESSION_SECRET: 'platform-reminder-check-session-secret',
    SUPERADMIN_EMAIL: 'owner@example.test',
    SUPERADMIN_PASSWORD: 'test-superadmin-password',
    APP_URL: 'https://school-net-academy.test',
    VERCEL: '',
    RENDER: '',
    SUPABASE_URL: '',
    SUPABASE_SERVICE_ROLE_KEY: '',
    SUPABASE_SECRET_KEY: '',
    RESEND_API_KEY: '',
    BREVO_API_KEY: '',
    SMTP_HOST: '',
    SMTP_USER: '',
    SMTP_PASS: '',
    MAIL_RELAY_URL: `${mockBase}/mail`,
    MAIL_RELAY_SECRET: 'local-reminder-check-only',
    MAIL_FROM: 'School Net Academy <no-reply@example.test>',
    MAIL_REPLY_TO: 'support@example.test',
    SMS_PROVIDER: 'webhook',
    SMS_API_URL: `${mockBase}/sms`,
    SMS_API_KEY: 'local-reminder-check-only',
    SMS_SENDER: 'SchoolNet',
    BREVO_SMS_API_KEY: '',
    ESMS_SMS_API_KEY: '',
    ESMS_API_KEY: '',
    TWILIO_AUTH_TOKEN: '',
    TWILIO_API_KEY_SECRET: '',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let closeTestDatabase = null;

try {
  let output = '';
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Démarrage serveur trop long. ${output.slice(-800)}`)), 30_000);
    child.stdout.on('data', (chunk) => {
      output += String(chunk);
      if (output.includes('School Net Academy —')) { clearTimeout(timer); resolve(); }
    });
    child.stderr.on('data', (chunk) => { output += String(chunk); });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Serveur arrêté (${code}). ${output.slice(-800)}`)); });
  });

  const base = `http://127.0.0.1:${port}`;
  async function request(method, path, body, cookie = '') {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* inclus dans l'erreur d'assertion */ }
    const setCookies = response.headers.getSetCookie().map((value) => value.split(';')[0]);
    return { status: response.status, text, data, cookie: setCookies.join('; '), headers: response.headers };
  }
  async function api(cookie, method, path, body, expectedStatus = 200) {
    const response = await request(method, path, body, cookie);
    assert.equal(response.status, expectedStatus, `${method} ${path} → ${response.status}: ${response.text.slice(0, 240)}`);
    return response.data;
  }
  async function login(email, password) {
    const response = await request('POST', '/api/auth/login', { email, password });
    assert.equal(response.status, 200, `Connexion ${email}: ${response.text}`);
    assert(response.cookie, `Session absente pour ${email}.`);
    return response.cookie;
  }

  const owner = await login('owner@example.test', 'test-superadmin-password');

  const generatedStaff = await request('POST', '/api/platform/staff', {
    name: 'Agent provisoire test', email: `generated.${Date.now()}@example.test`, platformRole: 'support',
  }, owner);
  assert.equal(generatedStaff.status, 201, generatedStaff.text);
  assert(generatedStaff.data.temporaryPassword, 'Un agent sans mot de passe fourni doit recevoir un secret temporaire.');
  assert.match(generatedStaff.headers.get('cache-control') ?? '', /no-store/i,
    'la création plateforme ne doit pas mettre en cache le mot de passe généré');
  const generatedLogin = await request('POST', '/api/auth/login', {
    email: generatedStaff.data.member.email, password: generatedStaff.data.temporaryPassword,
  });
  assert.equal(generatedLogin.status, 200, generatedLogin.text);
  assert.equal(generatedLogin.data.user.mustChangePassword, true,
    'un agent créé avec un mot de passe généré doit le remplacer à sa première connexion');
  assert.match(generatedLogin.headers.get('cache-control') ?? '', /no-store/i);
  const blockedBeforeChange = await request('GET', '/api/platform/workspace', undefined, generatedLogin.cookie);
  assert.equal(blockedBeforeChange.status, 403);
  assert.equal(blockedBeforeChange.data.code, 'MUST_CHANGE_PASSWORD');
  const firstPermanentPassword = 'generated-agent-personal-password';
  const firstChange = await request('POST', '/api/auth/password', {
    currentPassword: generatedStaff.data.temporaryPassword, newPassword: firstPermanentPassword,
  }, generatedLogin.cookie);
  assert.equal(firstChange.status, 200, firstChange.text);
  assert.match(firstChange.headers.get('cache-control') ?? '', /no-store/i);
  const unlockedProfile = await request('GET', '/api/auth/me', undefined, generatedLogin.cookie);
  assert.equal(unlockedProfile.data.user.mustChangePassword, false);
  assert.equal((await request('GET', '/api/platform/workspace', undefined, generatedLogin.cookie)).status, 200);

  const replacementPassword = 'administrator-replaced-agent-password';
  const replaced = await request('PATCH', `/api/platform/staff/${generatedStaff.data.member.id}`,
    { password: replacementPassword }, owner);
  assert.equal(replaced.status, 200, replaced.text);
  assert.match(replaced.headers.get('cache-control') ?? '', /no-store/i);
  assert.equal((await request('GET', '/api/platform/workspace', undefined, generatedLogin.cookie)).status, 401,
    'le remplacement administrateur doit révoquer la session déjà ouverte');
  const stalePasswordLogin = await request('POST', '/api/auth/login', {
    email: generatedStaff.data.member.email, password: firstPermanentPassword,
  });
  assert.equal(stalePasswordLogin.status, 401, 'le remplacement invalide aussi l’ancien mot de passe');
  const replacementLogin = await request('POST', '/api/auth/login', {
    email: generatedStaff.data.member.email, password: replacementPassword,
  });
  assert.equal(replacementLogin.status, 200, replacementLogin.text);
  assert.equal(replacementLogin.data.user.mustChangePassword, true,
    'un mot de passe imposé par l’administrateur redevient provisoire');
  const blockedAfterReplacement = await request('GET', '/api/platform/workspace', undefined, replacementLogin.cookie);
  assert.equal(blockedAfterReplacement.status, 403);
  assert.equal(blockedAfterReplacement.data.code, 'MUST_CHANGE_PASSWORD');
  const afterResetPassword = 'generated-agent-after-reset-password';
  assert.equal((await request('POST', '/api/auth/password', {
    currentPassword: replacementPassword, newPassword: afterResetPassword,
  }, replacementLogin.cookie)).status, 200);
  assert.equal((await request('GET', '/api/auth/me', undefined, replacementLogin.cookie)).data.user.mustChangePassword, false);

  const explicitStaff = await request('POST', '/api/platform/staff', {
    name: 'Gestionnaire test', email: 'manager@example.test', platformRole: 'manager', password: 'manager-test-password',
  }, owner);
  assert.equal(explicitStaff.status, 201, explicitStaff.text);
  assert.match(explicitStaff.headers.get('cache-control') ?? '', /no-store/i);
  const explicitLogin = await request('POST', '/api/auth/login', {
    email: 'manager@example.test', password: 'manager-test-password',
  });
  assert.equal(explicitLogin.status, 200, explicitLogin.text);
  assert.equal(explicitLogin.data.user.mustChangePassword, false,
    'un mot de passe choisi explicitement à la création ne doit pas être traité comme temporaire');
  const manager = explicitLogin.cookie;
  calls.email.length = 0;
  calls.sms.length = 0;

  const now = new Date().toISOString();
  const db = new DatabaseSync(databaseFile);
  db.exec('PRAGMA busy_timeout = 5000;');
  const insertTenant = db.prepare(`
    INSERT INTO tenants (
      id, name, kind, institution_type, country, country_code, currency, email, phone,
      status, plan, trial_ends_at, seats, owner_id, created_at, updated_at
    ) VALUES (?, ?, 'ecole', 'ecole', 'Congo-Brazzaville', 'CG', 'XAF', ?, ?, ?, 'pro', ?, 10, ?, ?, ?)
  `);
  const trialEnd = new Date(Date.now() + 5 * 86400000).toISOString();
  insertTenant.run('reminder_trial', 'Relance Essai', 'trial@example.test', '+242061234501', 'essai', trialEnd, null, now, now);
  insertTenant.run('reminder_expired', 'Relance Expirée', 'failed@example.test', null, 'expire', null, null, now, now);

  const fallbackUserId = 'reminder_active_owner';
  db.prepare(`
    INSERT INTO users (
      id, email, password_hash, name, role, phone, title, avatar_color,
      platform_role, tenant_id, created_at, updated_at
    ) VALUES (?, ?, 'test-only-hash', ?, 'admin', ?, 'Direction', '#0f766e', NULL, ?, ?, ?)
  `).run(fallbackUserId, 'fallback@example.test', 'Responsable actif', '+242061234503', 'reminder_active', now, now);
  insertTenant.run('reminder_active', 'Relance Active sans paiement', null, null, 'actif', null, fallbackUserId, now, now);
  insertTenant.run('reminder_sms_only', 'Relance SMS uniquement', null, '+24206000002', 'suspendu', null, null, now, now);
  insertTenant.run('reminder_no_contact', 'Relance sans contact', null, null, 'essai', trialEnd, null, now, now);
  db.close();

  const anonymousPreview = await request('POST', '/api/platform/tenants/reminders/bulk', { dryRun: true });
  assert.equal(anonymousPreview.status, 401, 'La prévisualisation doit exiger une session.');
  await api(manager, 'POST', '/api/platform/tenants/reminders/bulk', { dryRun: true }, 403);
  await api(manager, 'POST', '/api/platform/tenants/reminders/bulk', { dryRun: false }, 403);
  assert.equal(calls.email.length, 0, 'Un refus d’accès ne doit rien envoyer.');
  assert.equal(calls.sms.length, 0, 'Un refus d’accès ne doit rien envoyer.');

  const preview = await api(owner, 'POST', '/api/platform/tenants/reminders/bulk', { dryRun: true });
  assert.equal(preview.preview, true);
  assert.equal(preview.totalTenants, 5);
  assert.equal(preview.eligibleTenants, 4);
  assert.equal(preview.withoutContact, 1);
  assert.deepEqual(preview.recipients, { email: 3, sms: 3, both: 2, emailOnly: 1, smsOnly: 1 });
  assert.equal(preview.byAccessStatus.essai, 2);
  assert.equal(preview.byAccessStatus.expire, 1);
  assert.equal(preview.byAccessStatus.actif, 1);
  assert.equal(preview.byAccessStatus.suspendu, 1);
  assert.equal(calls.email.length, 0, 'La prévisualisation ne doit jamais envoyer d’e-mail.');
  assert.equal(calls.sms.length, 0, 'La prévisualisation ne doit jamais envoyer de SMS.');

  const campaign = await api(owner, 'POST', '/api/platform/tenants/reminders/bulk', { dryRun: false });
  assert.equal(campaign.preview, false);
  assert.equal(campaign.eligibleTenants, 4);
  assert.equal(campaign.withoutContact, 1);
  assert.equal(campaign.delivery.email.total, 3);
  assert.equal(campaign.delivery.email.envoye, 2);
  assert.equal(campaign.delivery.email.echec, 1);
  assert.equal(campaign.delivery.sms.total, 3);
  assert.equal(campaign.delivery.sms.envoye, 2);
  assert.equal(campaign.delivery.sms.echec, 1);
  assert.equal(campaign.delivery.sms.bloque_abonnement ?? 0, 0,
    'Les relances SMS plateforme doivent atteindre les comptes sans abonnement payé.');
  assert.equal(calls.email.length, 3, 'Le mock e-mail doit recevoir un appel par établissement avec e-mail.');
  assert.equal(calls.sms.length, 3, 'Le mock SMS doit recevoir un appel par établissement avec téléphone.');
  assert(calls.email.every((message) => message.to?.endsWith('@example.test')), 'Un e-mail est sorti du relais local de test.');
  assert(calls.sms.every((message) => message.to?.startsWith('+242')), 'Un SMS est sorti de la passerelle locale de test.');

  const resultByTenant = new Map(campaign.details.map((item) => [item.tenantId, item]));
  assert.equal(resultByTenant.get('reminder_expired')?.email, 'echec', 'L’échec e-mail doit figurer dans les résultats.');
  assert.equal(resultByTenant.get('reminder_sms_only')?.sms, 'echec', 'L’échec SMS doit figurer dans les résultats.');
  assert.equal(resultByTenant.get('reminder_active')?.email, 'envoye', 'Le contact e-mail de secours du responsable est pris en compte.');
  assert.equal(resultByTenant.get('reminder_active')?.sms, 'envoye', 'Le téléphone du responsable est pris en compte.');
  assert.equal(resultByTenant.get('reminder_no_contact'), undefined, 'Un établissement sans contact ne doit pas être ciblé.');
  assert.equal(resultByTenant.get('reminder_trial')?.accessStatus, 'essai');
  assert.equal(resultByTenant.get('reminder_expired')?.accessStatus, 'expire');

  const sql = new DatabaseSync(databaseFile);
  const storedEmailFailure = sql.prepare(`SELECT status FROM email_outbox WHERE tenant_id = 'reminder_expired' AND kind = 'relance' ORDER BY created_at DESC LIMIT 1`).get();
  const storedSmsFailure = sql.prepare(`SELECT status FROM sms_outbox WHERE tenant_id = 'reminder_sms_only' ORDER BY created_at DESC LIMIT 1`).get();
  assert.equal(storedEmailFailure?.status, 'echec', 'L’échec e-mail reste consultable dans la file.');
  assert.equal(storedSmsFailure?.status, 'echec', 'L’échec SMS reste consultable dans le journal.');
  sql.close();

  // Le scope plateforme ne doit pas assouplir les SMS métier envoyés au nom d'une école.
  process.env.DB_FILE = databaseFile;
  process.env.SMS_PROVIDER = 'webhook';
  process.env.SMS_API_URL = `${mockBase}/sms`;
  process.env.SMS_API_KEY = 'local-reminder-check-only';
  process.env.SMS_SENDER = 'SchoolNet';
  const platform = await import('../server/platform.js');
  const database = await import('../server/db.js');
  closeTestDatabase = database.closeDatabase;
  const smsCallsBeforeTenantGate = calls.sms.length;
  const tenantSms = await platform.sendSms({ tenantId: 'reminder_trial', to: '+242069999999', body: 'Contrôle abonnement de test.' });
  assert.equal(tenantSms.status, 'bloque_abonnement', 'Le SMS métier impayé doit toujours être bloqué.');
  assert.equal(calls.sms.length, smsCallsBeforeTenantGate, 'Le SMS métier bloqué ne doit pas atteindre la passerelle.');

  console.log('✓ Accès plateforme : mot de passe provisoire remplacé, API verrouillée avant changement, réinitialisation avec sessions révoquées, mot de passe fourni explicitement non forcé.');
  console.log('✓ Relance groupée : aperçu sans envoi, owner-only, contacts e-mail/SMS de repli, essais/impayés inclus, résultats et journaux vérifiés via relais locaux.');
  console.log('✓ Garde-fou SMS métier inchangé : un tenant sans abonnement payé reste bloqué hors campagne plateforme.');
} finally {
  closeTestDatabase?.();
  if (child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGTERM');
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5000))]);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
  await rm(directory, { recursive: true, force: true });
  await new Promise((resolve) => mock.close(resolve));
}
