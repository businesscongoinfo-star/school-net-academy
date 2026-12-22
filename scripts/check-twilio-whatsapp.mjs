#!/usr/bin/env node
// Vérifie la configuration Twilio WhatsApp avec une passerelle HTTP simulée.
// Aucun appel à Twilio ni aucun SMS/WhatsApp réel n'est effectué.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const mockRequests = [];
const mockTwilio = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
  mockRequests.push({
    method: req.method,
    path: req.url,
    authorization: req.headers.authorization,
    contentType: req.headers['content-type'],
    form,
  });
  if (form.get('Body') === 'Simulate Twilio compliance block.') {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      message: 'Primary compliance profile is not approved. Please refer to documentation and complete the KYC process in Trust Hub to gain access.',
    }));
    return;
  }
  res.writeHead(201, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ sid: `SM${String(mockRequests.length).padStart(32, '0')}`, status: 'queued' }));
});
await new Promise((resolve) => mockTwilio.listen(0, '127.0.0.1', resolve));
const mockPort = mockTwilio.address().port;

const reservation = createServer();
await new Promise((resolve) => reservation.listen(0, '127.0.0.1', resolve));
const port = reservation.address().port;
await new Promise((resolve) => reservation.close(resolve));

const dir = await mkdtemp(join(tmpdir(), 'sna-twilio-whatsapp-'));
const databaseFile = join(dir, 'test.db');
const child = spawn(process.execPath, ['server/index.js'], {
  env: {
    ...process.env,
    PORT: String(port),
    DB_FILE: databaseFile,
    SEED_DEMO: '1',
    NODE_ENV: 'development',
    EMAIL_CODE_TEST_BYPASS: '1',
    SUPABASE_URL: '',
    SUPABASE_SERVICE_ROLE_KEY: '',
    OPENAI_API_KEY: '',
    TWILIO_WHATSAPP_MESSAGES_URL: `http://127.0.0.1:${mockPort}/2010-04-01/Accounts/mock/Messages.json`,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let output = '';
child.stdout.on('data', (chunk) => { output += String(chunk); });
child.stderr.on('data', (chunk) => { output += String(chunk); });

try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Démarrage trop long.\n${output}`)), 30_000);
    child.stdout.on('data', (chunk) => {
      if (String(chunk).includes('School Net Academy —')) { clearTimeout(timer); resolve(); }
    });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Serveur arrêté : ${code}\n${output}`)); });
  });

  async function request(path, method = 'GET', body, cookie = '') {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* diagnostic texte */ }
    return { status: response.status, text, data, cookie: response.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ') };
  }
  async function api(cookie, method, path, body, expected = 200) {
    const result = await request(path, method, body, cookie);
    assert.equal(result.status, expected, `${method} ${path}: ${result.text}`);
    return result.data;
  }
  async function login(email) {
    const result = await request('/api/auth/login', 'POST', { email, password: 'demo1234' });
    assert.equal(result.status, 200, result.text);
    assert(result.cookie, `Session absente pour ${email}.`);
    return result.cookie;
  }

  const owner = await login('superadmin@schoolnet.academy');
  const schoolAdmin = await login('direction@schoolnet.academy');
  const initialSmsState = await api(owner, 'GET', '/api/platform/sms');
  assert.equal(initialSmsState.messagingEnabled, true, 'Le nouvel interrupteur doit conserver le comportement actif par défaut.');
  const accountSid = `AC${'a'.repeat(32)}`;
  const apiKeySid = `SK${'b'.repeat(32)}`;
  const secret = 'simulated-whatsapp-api-key-secret';
  const sender = '+242061234567';
  const contentSid = `HX${'c'.repeat(32)}`;
  const recipient = '+242065551234';

  // La configuration SMS Twilio (API Key) utilise elle aussi le serveur simulé.
  await api(owner, 'PUT', '/api/platform/integration/sms', {
    provider: 'twilio',
    url: `http://127.0.0.1:${mockPort}/2010-04-01/Accounts/mock/Messages.json`,
    username: accountSid,
    authMode: 'api_key',
    apiKeySid,
    apiKeySecret: secret,
    sender,
  });
  const smsTest = await api(owner, 'POST', '/api/platform/integration/sms/test', {
    to: recipient,
    body: 'SMS Twilio simulé.',
  });
  assert.equal(smsTest.ok, true);
  assert.equal(mockRequests.length, 1);
  assert.equal(mockRequests[0].authorization, `Basic ${Buffer.from(`${apiKeySid}:${secret}`).toString('base64')}`);
  assert.equal(mockRequests[0].form.get('To'), recipient);
  assert.equal(mockRequests[0].form.get('From'), sender);
  assert.equal(mockRequests[0].form.get('Body'), 'SMS Twilio simulé.');

  await api(owner, 'PUT', '/api/platform/integration/whatsapp', {
    useSmsCredentials: false,
    accountSid,
    authMode: 'api_key',
    apiKeySid,
    apiKeySecret: secret,
    from: sender,
    contentSid,
  });
  const publicConfig = await api(owner, 'GET', '/api/platform/integration/whatsapp');
  assert.equal(publicConfig.whatsapp.configured, true);
  assert.equal(publicConfig.whatsapp.from, `whatsapp:${sender}`);
  assert.equal(publicConfig.whatsapp.apiKeySid, apiKeySid);
  assert.equal(publicConfig.whatsapp.contentSid, contentSid);
  assert.equal(publicConfig.whatsapp.hint, `••••${secret.slice(-4)}`);
  assert(!JSON.stringify(publicConfig).includes(secret), 'Le secret API est renvoyé par la route GET.');
  assert.equal((await request('/api/platform/integration/whatsapp', 'GET', undefined, schoolAdmin)).status, 403,
    'La configuration WhatsApp doit rester réservée aux rôles plateforme autorisés.');
  assert.equal((await request('/api/platform/integration/whatsapp', 'PUT', { from: sender }, schoolAdmin)).status, 403,
    'Un établissement ne doit pas pouvoir modifier la configuration globale.');

  const test = await api(owner, 'POST', '/api/platform/integration/whatsapp/test', {
    to: recipient,
    body: 'Message de test simulé — aucune livraison réelle.',
  });
  assert.equal(test.ok, true);
  assert.equal(mockRequests.length, 2, 'Le test WhatsApp doit passer par le fournisseur simulé.');
  assert.equal(mockRequests[1].authorization, `Basic ${Buffer.from(`${apiKeySid}:${secret}`).toString('base64')}`);
  assert.equal(mockRequests[1].form.get('To'), `whatsapp:${recipient}`);
  assert.equal(mockRequests[1].form.get('From'), `whatsapp:${sender}`);
  assert.equal(mockRequests[1].form.get('ContentSid'), contentSid);
  assert.deepEqual(JSON.parse(mockRequests[1].form.get('ContentVariables')), {
    1: 'Message de test simulé — aucune livraison réelle.',
  });
  assert.equal(mockRequests[1].form.get('Body'), null);

  const journal = await api(owner, 'GET', '/api/platform/sms');
  const whatsappRow = journal.items.find((item) => item.provider === 'twilio-whatsapp');
  assert(whatsappRow, 'Le message WhatsApp doit apparaître dans le journal commun.');
  await api(owner, 'POST', `/api/platform/sms/${whatsappRow.id}/retry`, {});
  assert.equal(mockRequests.length, 3, 'La relance doit réutiliser la passerelle WhatsApp, pas la passerelle SMS.');

  const notificationSettings = await api(schoolAdmin, 'GET', '/api/notifications/settings');
  assert.equal(notificationSettings.matrix.absence.whatsapp, false, 'WhatsApp doit être désactivé par défaut.');
  assert.equal(notificationSettings.channels.whatsapp.ready, true);
  const saved = await api(schoolAdmin, 'PUT', '/api/notifications/settings', {
    matrix: { absence: { email: false, sms: false, whatsapp: true } },
  });
  assert.equal(saved.matrix.absence.email, true, 'les e-mails de pointage restent obligatoires');
  assert.equal(saved.matrix.absence.sms, true, 'les SMS de pointage restent obligatoires');
  assert.equal(saved.matrix.absence.whatsapp, true, 'L’établissement doit pouvoir choisir WhatsApp par événement.');
  const teamSettings = await api(schoolAdmin, 'GET', '/api/team');
  const settingsDb = new DatabaseSync(databaseFile);
  const tenantPreferences = settingsDb.prepare('SELECT value FROM app_settings WHERE key = ?').get(`notifications:${teamSettings.school.id}`);
  const legacyGlobalPreferences = settingsDb.prepare("SELECT value FROM app_settings WHERE key = 'notifications'").get();
  settingsDb.close();
  assert(tenantPreferences, 'Les préférences doivent être sauvegardées sous la clé propre à l’établissement.');
  assert.equal(legacyGlobalPreferences, undefined, 'La modification de l’école ne doit pas écraser les préférences globales/anciennes.');

  // Le scénario « payant » doit disposer d'une échéance active et d'une vraie
  // ligne d'abonnement payée, pas seulement du compte de démonstration actif.
  const schoolId = teamSettings.school.id;
  const paidPeriodStart = new Date(Date.now() - 86_400_000).toISOString();
  const paidPeriodEnd = new Date(Date.now() + 30 * 86_400_000).toISOString();
  const subscriptionDb = new DatabaseSync(databaseFile);
  subscriptionDb.prepare('DELETE FROM subscriptions WHERE tenant_id = ?').run(schoolId);
  subscriptionDb.prepare("UPDATE tenants SET status = 'actif', plan = 'pro', paid_until = ?, trial_ends_at = NULL WHERE id = ?")
    .run(paidPeriodEnd, schoolId);
  subscriptionDb.prepare(`INSERT INTO subscriptions
    (id, reference, tenant_id, plan, amount, amount_fcfa, currency, method, status, period_start, period_end, payer_phone, note, created_at)
    VALUES (?, ?, ?, 'pro', 45000, 45000, 'XAF', 'mobile_money', 'paye', ?, ?, NULL, ?, ?)`)
    .run('sub_sms_gate_test', 'SUB-SMS-GATE-TEST', schoolId, paidPeriodStart, paidPeriodEnd,
      'Paiement simulé pour le test d’éligibilité SMS.', new Date().toISOString());
  subscriptionDb.close();

  const students = await api(schoolAdmin, 'GET', '/api/students');
  const student = students.items.find((item) => item.status === 'actif' && item.guardianPhone);
  assert(student, 'Le jeu de démonstration doit contenir un élève actif avec téléphone de tuteur.');
  await api(schoolAdmin, 'POST', '/api/attendance/mark', {
    studentId: student.id,
    date: '2099-11-01',
    session: 'WA test',
    status: 'absent',
  });
  for (let attempt = 0; attempt < 40 && mockRequests.length < 5; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(mockRequests.length, 5, 'Un événement absence opt-in doit déclencher SMS et WhatsApp vers le tuteur.');
  assert.equal(mockRequests[3].form.get('To'), student.guardianPhone.replace(/[^+\d]/g, ''));
  assert.equal(mockRequests[4].form.get('To'), `whatsapp:${student.guardianPhone.replace(/[^+\d]/g, '')}`);

  // Vérifie aussi l'option Auth Token et le partage d'identifiants Twilio SMS.
  const authToken = 'simulated-account-auth-token';
  await api(owner, 'PUT', '/api/platform/integration/sms', {
    provider: 'twilio',
    username: accountSid,
    authMode: 'auth_token',
    apiKey: authToken,
    sender,
  });
  await api(owner, 'PUT', '/api/platform/integration/whatsapp', {
    useSmsCredentials: true,
    from: sender,
  });
  const sharedConfig = await api(owner, 'GET', '/api/platform/integration/whatsapp');
  assert.equal(sharedConfig.whatsapp.configured, true);
  assert.equal(sharedConfig.whatsapp.useSmsCredentials, true);
  assert(!JSON.stringify(sharedConfig).includes(authToken), 'L’Auth Token ne doit jamais être renvoyé.');
  await api(owner, 'POST', '/api/platform/integration/whatsapp/test', { to: recipient });
  assert.equal(mockRequests[5].authorization, `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`);
  assert.equal(mockRequests[5].form.get('From'), `whatsapp:${sender}`);

  const complianceResponse = await request('/api/platform/integration/sms/test', 'POST', {
    to: recipient,
    body: 'Simulate Twilio compliance block.',
  }, owner);
  assert.equal(complianceResponse.status, 502);
  assert.equal(complianceResponse.data.ok, false);
  assert.match(complianceResponse.data.error, /HTTP 401 Primary compliance profile is not approved/);
  assert.match(complianceResponse.data.error, /complete the KYC process in Trust Hub/);
  assert.equal(mockRequests.length, 7, 'La réponse Trust Hub simulée ne doit nécessiter qu’un seul appel Twilio.');
  const journalAfterCompliance = await api(owner, 'GET', '/api/platform/sms');
  const failedComplianceTest = journalAfterCompliance.items.find((item) => item.body === 'Simulate Twilio compliance block.');
  assert.equal(failedComplianceTest?.status, 'echec', 'Le refus KYC doit aussi apparaître comme échec dans le journal SMS.');
  assert.match(failedComplianceTest?.error ?? '', /Primary compliance profile is not approved/);

  const nonOwnerToggle = await request('/api/platform/integration/messaging-service', 'PUT', { enabled: false }, schoolAdmin);
  assert.equal(nonOwnerToggle.status, 403, 'Seul le super-administrateur doit pouvoir couper la messagerie globale.');
  const paused = await api(owner, 'PUT', '/api/platform/integration/messaging-service', { enabled: false });
  assert.equal(paused.enabled, false);
  assert.equal(paused.smsConfigured, true, 'La désactivation ne doit pas supprimer les identifiants SMS.');
  assert.equal(paused.whatsappConfigured, true, 'La désactivation ne doit pas supprimer les identifiants WhatsApp.');
  const smsWhilePaused = await request('/api/platform/integration/sms/test', 'POST', { to: recipient }, owner);
  const whatsappWhilePaused = await request('/api/platform/integration/whatsapp/test', 'POST', { to: recipient }, owner);
  assert.equal(smsWhilePaused.status, 409);
  assert.equal(whatsappWhilePaused.status, 409);
  assert.equal(mockRequests.length, 7, 'Aucun SMS ou WhatsApp ne doit joindre Twilio tant que le service est en pause.');
  const retryWhilePaused = await request(`/api/platform/sms/${failedComplianceTest.id}/retry`, 'POST', {}, owner);
  const retryAllWhilePaused = await request('/api/platform/sms/retry-failed', 'POST', {}, owner);
  assert.equal(retryWhilePaused.status, 409);
  assert.equal(retryAllWhilePaused.status, 409);

  const pausedPreferences = await api(schoolAdmin, 'GET', '/api/notifications/settings');
  assert.equal(pausedPreferences.channels.sms.ready, false);
  assert.equal(pausedPreferences.channels.whatsapp.ready, false);
  assert.equal(pausedPreferences.channels.sms.serviceEnabled, false);

  await api(schoolAdmin, 'POST', '/api/attendance/mark', {
    studentId: student.id,
    date: '2099-11-02',
    session: 'WA test paused',
    status: 'absent',
  });
  let pausedJournal = null;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    pausedJournal = await api(owner, 'GET', '/api/platform/sms');
    const smsSkipped = pausedJournal.items.some((item) => item.provider === 'messaging-paused' && item.status === 'simule');
    const whatsappSkipped = pausedJournal.items.some((item) => item.provider === 'twilio-whatsapp' && item.status === 'simule' && /suspendus/.test(item.error ?? ''));
    if (smsSkipped && whatsappSkipped) break;
  }
  assert.equal(mockRequests.length, 7, 'Les notifications automatiques ne doivent pas envoyer pendant la pause globale.');
  assert.equal(pausedJournal?.messagingEnabled, false);
  assert(pausedJournal.items.some((item) => item.provider === 'messaging-paused' && item.status === 'simule'),
    'Les SMS ignorés pendant la pause doivent être journalisés sans être mis en file pour plus tard.');
  assert(pausedJournal.items.some((item) => item.provider === 'twilio-whatsapp' && item.status === 'simule' && /suspendus/.test(item.error ?? '')),
    'Les WhatsApp ignorés pendant la pause doivent également être journalisés sans appel Twilio.');

  const reenabled = await api(owner, 'PUT', '/api/platform/integration/messaging-service', { enabled: true });
  assert.equal(reenabled.enabled, true, 'Le super-administrateur doit pouvoir réactiver les SMS et WhatsApp.');
  assert.equal(mockRequests.length, 7, 'La réactivation ne doit pas envoyer les messages créés pendant la pause.');

  // L'éligibilité SMS est indépendante du canal WhatsApp et exige une période payée.
  const gateDb = new DatabaseSync(databaseFile);
  const schoolHasPaidPeriod = (state) => {
    gateDb.prepare('DELETE FROM subscriptions WHERE tenant_id = ?').run(schoolId);
    gateDb.prepare(`UPDATE tenants SET status = ?, plan = ?, paid_until = ?, trial_ends_at = ? WHERE id = ?`)
      .run(state.status, state.plan ?? null, state.paidUntil ?? null, state.trialEndsAt ?? null, schoolId);
    if (state.subscription) {
      gateDb.prepare(`INSERT INTO subscriptions
        (id, reference, tenant_id, plan, amount, amount_fcfa, currency, method, status, period_start, period_end, payer_phone, note, created_at)
        VALUES (?, ?, ?, 'pro', 45000, 45000, 'XAF', 'mobile_money', ?, ?, ?, NULL, ?, ?)`)
        .run(
          `sub_sms_gate_${state.name}`, `SUB-SMS-GATE-${state.name.toUpperCase()}`, schoolId,
          state.subscription.status ?? 'paye', state.subscription.periodStart, state.subscription.periodEnd,
          `Paiement simulé : ${state.name}.`, new Date().toISOString(),
        );
    }
  };
  const dateInFuture = (days) => new Date(Date.now() + days * 86_400_000).toISOString();
  const dateInPast = (days) => new Date(Date.now() - days * 86_400_000).toISOString();
  const eligibilityCases = [
    {
      name: 'essai',
      state: { status: 'essai', trialEndsAt: dateInFuture(3) },
    },
    {
      name: 'sans-echeance-payee',
      state: { status: 'actif', plan: 'pro' },
    },
    {
      name: 'echeance-invalide',
      state: {
        status: 'actif', plan: 'pro', paidUntil: 'not-a-date',
        subscription: { periodStart: dateInPast(1), periodEnd: dateInFuture(30) },
      },
    },
    {
      name: 'paiement-en-attente',
      state: {
        status: 'actif', plan: 'pro', paidUntil: dateInFuture(30),
        subscription: {
          status: 'en_attente', periodStart: dateInPast(1), periodEnd: dateInFuture(30),
        },
      },
    },
  ];
  let blockedIds = new Set();
  for (const [index, testCase] of eligibilityCases.entries()) {
    schoolHasPaidPeriod({ ...testCase.state, name: testCase.name });
    const before = mockRequests.length;
    await api(schoolAdmin, 'POST', '/api/attendance/mark', {
      studentId: student.id,
      date: `2099-11-${String(10 + index).padStart(2, '0')}`,
      session: `Gate ${index} ${testCase.name.slice(0, 12)}`,
      status: 'absent',
    });
    for (let attempt = 0; attempt < 40 && mockRequests.length < before + 1; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(mockRequests.length, before + 1,
      `Pour ${testCase.name}, le SMS doit être bloqué tandis que WhatsApp reste autorisé.`);
    assert.equal(mockRequests[before].form.get('To'), `whatsapp:${student.guardianPhone.replace(/[^+\d]/g, '')}`);

    const journal = await api(owner, 'GET', '/api/platform/sms');
    const newlyBlocked = journal.items.find((item) => item.provider === 'subscription-gate' && !blockedIds.has(item.id));
    assert(newlyBlocked, `Le SMS de ${testCase.name} doit être marqué comme bloqué dans le journal.`);
    assert.equal(newlyBlocked.status, 'bloque_abonnement');
    assert.match(newlyBlocked.error, /abonnement payé et actif est requis/);
    blockedIds = new Set(journal.items
      .filter((item) => item.provider === 'subscription-gate' && item.status === 'bloque_abonnement')
      .map((item) => item.id));

    if (testCase.name === 'essai') {
      const trialSettings = await api(schoolAdmin, 'GET', '/api/notifications/settings');
      assert.equal(trialSettings.channels.sms.subscriptionActive, false);
      assert.equal(trialSettings.channels.sms.ready, false);
      assert.equal(trialSettings.channels.whatsapp.ready, true,
        'Le blocage SMS ne doit pas affecter WhatsApp.');
      const retry = await request(`/api/platform/sms/${newlyBlocked.id}/retry`, 'POST', {}, owner);
      assert.equal(retry.status, 409, 'Un SMS bloqué par abonnement ne doit pas être relançable.');
      const failedSmsId = 'sms_retry_ineligible_trial';
      gateDb.prepare(`INSERT INTO sms_outbox
        (id, tenant_id, to_number, body, status, provider, error, created_at, sent_at)
        VALUES (?, ?, ?, ?, 'echec', 'twilio', NULL, ?, NULL)`)
        .run(failedSmsId, schoolId, student.guardianPhone, 'Relance scolaire simulée.', new Date().toISOString());
      const retryFailed = await request(`/api/platform/sms/${failedSmsId}/retry`, 'POST', {}, owner);
      assert.equal(retryFailed.status, 409, 'Une ancienne erreur SMS ne doit pas pouvoir être relancée hors abonnement.');
      assert.equal(mockRequests.length, before + 1, 'Aucune relance hors abonnement ne doit contacter un fournisseur.');
    }
  }

  // Les écoles expirées ou suspendues peuvent être arrêtées plus tôt par les
  // routes métier; on exerce directement le point central d'envoi SMS.
  process.env.DB_FILE = databaseFile;
  const { ackSms, claimSms, sendSms } = await import('../server/platform.js');
  for (const testCase of [
    {
      name: 'periode-expiree',
      state: {
        status: 'expire', plan: 'pro', paidUntil: dateInPast(1),
        subscription: { periodStart: dateInPast(31), periodEnd: dateInPast(1) },
      },
    },
    {
      name: 'suspendu',
      state: {
        status: 'suspendu', plan: 'pro', paidUntil: dateInFuture(30),
        subscription: { periodStart: dateInPast(1), periodEnd: dateInFuture(30) },
      },
    },
  ]) {
    schoolHasPaidPeriod({ ...testCase.state, name: testCase.name });
    const before = mockRequests.length;
    const blocked = await sendSms({
      tenantId: schoolId,
      to: student.guardianPhone,
      body: `SMS gate ${testCase.name}`,
    });
    assert.equal(blocked.status, 'bloque_abonnement', `Une école ${testCase.name} ne doit transmettre aucun SMS.`);
    assert.equal(mockRequests.length, before, 'Un état expiré ou suspendu ne doit joindre aucun fournisseur SMS.');
  }

  // Un SMS en attente sur le téléphone est revalidé au moment où celui-ci le réclame.
  schoolHasPaidPeriod({
    name: 'device-paid', status: 'actif', plan: 'pro', paidUntil: dateInFuture(30),
    subscription: { periodStart: dateInPast(1), periodEnd: dateInFuture(30) },
  });
  const deviceConfig = await api(owner, 'PUT', '/api/platform/integration/sms', {
    provider: 'device', deviceName: 'Téléphone test abonnement',
  });
  assert(deviceConfig.deviceToken, 'Le jeton de test du téléphone doit être créé.');
  const sensitiveBody = 'School Net Academy — Identifiant: parent@example.test; mot de passe provisoire: Sna-ABCD-2345.';
  const sensitiveQueued = await sendSms({
    tenantId: schoolId,
    to: student.guardianPhone,
    body: sensitiveBody,
    sensitive: true,
  });
  assert.equal(sensitiveQueued.status, 'en_attente');
  const encryptedDb = new DatabaseSync(databaseFile);
  const encryptedRow = encryptedDb.prepare(`SELECT body, sensitive, body_encrypted, sensitive_expires_at
    FROM sms_outbox WHERE id = ?`).get(sensitiveQueued.id);
  encryptedDb.close();
  assert.equal(encryptedRow.body, 'Contenu sensible masqué');
  assert.equal(encryptedRow.sensitive, 1);
  assert.match(encryptedRow.body_encrypted, /^v1:/, 'le message en file est chiffré avec AES-GCM');
  assert(!encryptedRow.body_encrypted.includes('parent@example.test')
    && !encryptedRow.body_encrypted.includes('Sna-ABCD-2345'), 'la charge utile chiffrée ne révèle ni e-mail ni mot de passe');
  assert(encryptedRow.sensitive_expires_at, 'la charge utile sensible doit expirer automatiquement');
  const sensitiveClaim = claimSms({ limit: 10, device: 'test parent credentials' })
    .find((message) => message.id === sensitiveQueued.id);
  assert.equal(sensitiveClaim?.body, sensitiveBody, 'la passerelle autorisée déchiffre le SMS uniquement au retrait');
  ackSms(sensitiveQueued.id, { status: 'envoye' });
  const deliveredDb = new DatabaseSync(databaseFile);
  const deliveredSensitive = deliveredDb.prepare('SELECT status, body, body_encrypted, sensitive_expires_at FROM sms_outbox WHERE id = ?')
    .get(sensitiveQueued.id);
  deliveredDb.close();
  assert.equal(deliveredSensitive.status, 'envoye');
  assert.equal(deliveredSensitive.body, 'Contenu sensible masqué');
  assert.equal(deliveredSensitive.body_encrypted, null, 'la charge utile chiffrée est supprimée après confirmation');
  assert.equal(deliveredSensitive.sensitive_expires_at, null);
  const sensitiveRetry = await api(owner, 'POST', `/api/platform/sms/${sensitiveQueued.id}/retry`, {});
  assert.equal(sensitiveRetry.ok, false, 'un mot de passe confidentiel n’est jamais relancé depuis le journal');
  assert.match(sensitiveRetry.error, /Réinitialisez les identifiants/);

  const expiringSensitive = await sendSms({
    tenantId: schoolId, to: student.guardianPhone, body: 'Secret qui doit expirer.', sensitive: true,
  });
  const expiryDb = new DatabaseSync(databaseFile);
  expiryDb.prepare('UPDATE sms_outbox SET sensitive_expires_at = ? WHERE id = ?')
    .run(dateInPast(1), expiringSensitive.id);
  expiryDb.close();
  const expiredClaim = claimSms({ limit: 10, device: 'test expired credentials' });
  assert(!expiredClaim.some((message) => message.id === expiringSensitive.id), 'un SMS confidentiel expiré n’est jamais remis à la passerelle');
  const expiredDb = new DatabaseSync(databaseFile);
  const expiredRow = expiredDb.prepare('SELECT status, body_encrypted FROM sms_outbox WHERE id = ?').get(expiringSensitive.id);
  expiredDb.close();
  assert.equal(expiredRow.status, 'echec');
  assert.equal(expiredRow.body_encrypted, null);

  const queuedResult = await sendSms({
    tenantId: schoolId,
    to: student.guardianPhone,
    body: 'SMS gate device queue',
    recipientType: 'parent', notificationKind: 'absence',
  });
  assert.equal(queuedResult.status, 'en_attente', 'Une école payée peut placer un SMS dans la file du téléphone.');
  const queuedDb = new DatabaseSync(databaseFile);
  const queuedSms = queuedDb.prepare('SELECT id FROM sms_outbox WHERE id = ? AND tenant_id = ? AND provider = ? AND status = ?')
    .get(queuedResult.id, schoolId, 'device', 'en_attente');
  queuedDb.close();
  assert(queuedSms, 'Le SMS payé doit rester en attente avant sa récupération par le téléphone.');

  schoolHasPaidPeriod({ name: 'device-expired', status: 'essai', trialEndsAt: dateInFuture(3) });
  gateDb.close();
  const gatewayResponse = await fetch(`http://127.0.0.1:${port}/api/gateway/sms?limit=10`, {
    headers: { 'x-gateway-token': deviceConfig.deviceToken },
  });
  assert.equal(gatewayResponse.status, 200);
  const deviceClaim = await gatewayResponse.json();
  assert(!deviceClaim.messages.some((message) => message.id === queuedSms.id),
    'Le téléphone ne doit pas recevoir un SMS mis en attente avant l’expiration.');
  const blockedQueuedDb = new DatabaseSync(databaseFile);
  const blockedQueuedSms = blockedQueuedDb.prepare('SELECT status, provider FROM sms_outbox WHERE id = ?').get(queuedSms.id);
  blockedQueuedDb.close();
  assert.equal(blockedQueuedSms?.status, 'bloque_abonnement');
  assert.equal(blockedQueuedSms?.provider, 'subscription-gate');

  console.log('✓ SMS/WhatsApp : passerelle simulée, secrets, contrôle global, abonnement payé actif, essais/expiration/suspension, relances, file du téléphone et WhatsApp indépendant vérifiés.');
} finally {
  child.kill('SIGTERM');
  await new Promise((resolve) => child.once('exit', resolve));
  await rm(dir, { recursive: true, force: true });
  await new Promise((resolve) => mockTwilio.close(resolve));
}
