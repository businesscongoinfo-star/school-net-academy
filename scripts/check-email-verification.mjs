#!/usr/bin/env node
/**
 * Vérifie la confirmation d'inscription et les codes des actions sensibles,
 * ainsi que la connexion sans OTP e-mail et la 2FA TOTP distincte. Relais local.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-email-code-'));
const deliveries = [];
const brevoDeliveries = [];
let relayFailureMode = '';
const relay = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  let data = {};
  try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* assertion ci-dessous */ }
  const relayError = relayFailureMode === 'quota'
    ? 'Exception: Service invoked too many times for one day: email.'
    : 'relais temporairement indisponible';
  if (req.method === 'GET') {
    res.writeHead(relayFailureMode ? 503 : 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(relayFailureMode ? { ok: false, error: relayError } : { ok: true }));
    return;
  }
  assert.equal(req.method, 'POST', 'le relais doit recevoir un POST');
  assert.equal(req.headers.authorization, 'Bearer local-test-relay-secret');
  deliveries.push(data);
  if (relayFailureMode) {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: relayError }));
    return;
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: true, id: `local-${deliveries.length}` }));
});
await new Promise((resolve, reject) => {
  relay.once('error', reject);
  relay.listen(0, '127.0.0.1', resolve);
});
const relayPort = relay.address().port;

Object.assign(process.env, {
  NODE_ENV: 'test',
  EMAIL_CODE_TEST_BYPASS: '',
  DB_FILE: path.join(tempDir, 'email-code.db'),
  DATA_DIR: tempDir,
  SEED_DEMO: '1',
  STUDENT_PORTAL_PILOT: '1',
  SESSION_MODE: 'stateful',
  SESSION_SECRET: 'email-verification-test-secret-only',
  SUPERADMIN_EMAIL: 'superadmin@schoolnet.academy',
  SUPERADMIN_PASSWORD: 'demo1234',
  APP_URL: 'http://127.0.0.1',
  SUPABASE_URL: '',
  SUPABASE_SERVICE_ROLE_KEY: '',
  SUPABASE_SECRET_KEY: '',
  SUPABASE_PUBLISHABLE_KEY: '',
  NEXT_PUBLIC_SUPABASE_URL: '',
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: '',
  RESEND_API_KEY: '',
  BREVO_API_KEY: 'local-test-brevo-key',
  SMTP_HOST: '',
  SMTP_USER: '',
  SMTP_PASS: '',
  MAIL_RELAY_URL: `http://127.0.0.1:${relayPort}/send`,
  MAIL_RELAY_SECRET: 'local-test-relay-secret',
  MAIL_PROVIDER: '',
  MAIL_QUOTA_FALLBACK_PROVIDER: 'none',
  MAIL_QUOTA_FALLBACK_FROM: 'School Net Academy <local-test@schoolnet.academy>',
  MONERAILS_API_KEY: '',
  MONERAILS_WEBHOOK_SECRET: '',
  GOOGLE_CLIENT_ID: 'local-test-google-client',
  GOOGLE_CLIENT_SECRET: 'local-test-google-secret',
  FACEBOOK_APP_ID: '',
  FACEBOOK_APP_SECRET: '',
  SMS_PROVIDER: 'none',
  SMS_API_KEY: '',
  OPENAI_API_KEY: '',
});

const actualFetch = globalThis.fetch;
globalThis.fetch = (input, options = {}) => {
  const target = String(input);
  if (target === 'https://api.brevo.com/v3/smtp/email') {
    assert.equal(options.headers['api-key'], 'local-test-brevo-key');
    const data = JSON.parse(String(options.body ?? '{}'));
    brevoDeliveries.push(data);
    return Promise.resolve(Response.json({ messageId: `local-brevo-${brevoDeliveries.length}` }));
  }
  if (target === 'https://api.brevo.com/v3/account') {
    assert.equal(options.headers['api-key'], 'local-test-brevo-key');
    return Promise.resolve(Response.json({ email: 'local-test@schoolnet.academy' }));
  }
  if (target === 'https://oauth2.googleapis.com/token') {
    const code = new URLSearchParams(options.body).get('code');
    return Promise.resolve(Response.json({ access_token: code }));
  }
  if (target === 'https://www.googleapis.com/oauth2/v3/userinfo') {
    const code = options.headers.Authorization.replace('Bearer ', '');
    const profiles = {
      'new-google-user': { sub: 'new-google-subject', email: 'new-google@example.test', email_verified: true },
      'existing-google-email': { sub: 'unlinked-google-subject', email: 'otp-direction@example.test', email_verified: true },
      'linked-google-user': { sub: 'email-code-google-subject', email: 'email-code-google@example.test', email_verified: true },
      unverified: { sub: 'unverified-google-subject', email: 'unverified@example.test', email_verified: false },
    };
    return Promise.resolve(Response.json({ ...profiles[code], name: 'Direction Google OTP' }));
  }
  return actualFetch(input, options);
};

let appServer;
try {
  const { app, ready } = await import('../server/app.js');
  const { get, run } = await import('../server/db.js');
  const { hashPassword, authFingerprint } = await import('../server/auth.js');
  const { generateSecret, totp } = await import('../server/totp.js');
  const { mailerStatus, verifyMailTransport } = await import('../server/mailer.js');
  await ready;
  appServer = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  const base = `http://127.0.0.1:${appServer.address().port}`;
  process.env.APP_URL = base;

  async function call(method, route, body, cookie = '') {
    const response = await actualFetch(`${base}${route}`, {
      method,
      redirect: 'manual',
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const raw = await response.text();
    let json = null;
    try { json = raw ? JSON.parse(raw) : null; } catch { /* pages OAuth */ }
    return { response, status: response.status, raw, json, cookies: response.headers.getSetCookie?.() ?? [] };
  }

  function cookieFrom(result, name) {
    return result.cookies.map((value) => value.split(';')[0]).find((value) => value.startsWith(`${name}=`)) ?? null;
  }

  function challengePayload(ticket) {
    return JSON.parse(Buffer.from(ticket.split('.')[0], 'base64url').toString('utf8'));
  }

  async function waitFor(predicate, message, timeoutMs = 3000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(predicate(), message);
  }

  function codeFor(email, subject = 'Votre code de connexion — School Net Academy') {
    const delivery = [...deliveries, ...brevoDeliveries].reverse().find((item) => {
      const recipient = Array.isArray(item.to) ? item.to[0]?.email : item.to;
      return recipient === email && item.subject === subject;
    });
    assert(delivery, `aucun e-mail « ${subject} » envoyé à ${email}`);
    const text = delivery.text ?? delivery.textContent ?? '';
    const html = delivery.html ?? delivery.htmlContent ?? '';
    const code = String(text).match(/est (\d{6})\./)?.[1]
      ?? String(html).match(/>(\d{6})</)?.[1];
    assert.match(code ?? '', /^\d{6}$/, 'le message local doit contenir un code à six chiffres');
    return code;
  }

  async function verifiedSignup({ email, schoolName }) {
    const signup = await call('POST', '/api/platform/signup', {
      schoolName,
      kind: 'ecole',
      country: 'Congo',
      countryCode: 'CG',
      currency: 'XAF',
      adminName: 'Direction de test',
      email,
      password: 'MotDePasseOTP2026!',
      plan: 'pro',
    });
    assert.equal(signup.status, 201, signup.raw);
    assert.equal(signup.json.emailCodeRequired, true, 'l’inscription doit demander une confirmation e-mail');
    assert.equal('user' in signup.json, false, 'aucune identité de session ne doit être renvoyée avant le code');
    assert.equal(cookieFrom(signup, 'sna_session'), null, 'aucun cookie de session avant confirmation');
    const emailCookie = cookieFrom(signup, 'sna_email_login');
    assert(emailCookie, 'le ticket de vérification doit être conservé dans un cookie HttpOnly');
    const ticketPayload = challengePayload(signup.json.ticket);
    const challenge = get('SELECT purpose, tenant_id FROM email_code_challenges WHERE id = ?', ticketPayload.cid);
    assert.equal(challenge?.purpose, 'login');
    assert.equal(challenge?.tenant_id, ticketPayload.tenantId, 'le ticket d’inscription doit être lié au tenant');
    assert(challenge?.tenant_id, 'le défi d’inscription doit avoir un tenant');
    const meBefore = await call('GET', '/api/auth/me', undefined, emailCookie);
    assert.equal(meBefore.status, 401, 'le cookie du défi ne doit pas autoriser une route protégée');

    const code = codeFor(email);
    const result = await call('POST', '/api/auth/email-code/verify', { ticket: signup.json.ticket, code }, emailCookie);
    assert.equal(result.status, 200, result.raw);
    assert.equal(result.json.user.email, email);
    const sessionCookie = cookieFrom(result, 'sna_session');
    assert(sessionCookie, 'la session ne doit apparaître qu’après confirmation du code');
    const meAfter = await call('GET', '/api/auth/me', undefined, sessionCookie);
    assert.equal(meAfter.status, 200, meAfter.raw);
    assert.equal(meAfter.json.user.email, email);
    const replay = await call('POST', '/api/auth/email-code/verify', { ticket: signup.json.ticket, code }, emailCookie);
    assert.equal(replay.status, 401, 'le code d’inscription ne doit servir qu’une fois');

    const privateMail = get(`SELECT html, text_body FROM email_outbox
      WHERE to_email = ? AND kind = 'code-securite' ORDER BY created_at DESC LIMIT 1`, email);
    assert.equal(privateMail?.html, null, 'le code ne doit pas être conservé dans le journal e-mail');
    assert.equal(privateMail?.text_body, null, 'le code ne doit pas être conservé en texte brut');
    return { sessionCookie, tenantId: ticketPayload.tenantId, userId: result.json.user.id };
  }

  // Connexion par mot de passe : ouverture immédiate sans dépendance e-mail,
  // pour un compte d'établissement comme pour un compte administrateur.
  const directionEmail = 'direction@schoolnet.academy';
  const directionCodeMailCount = [...deliveries, ...brevoDeliveries].filter((item) => {
    const recipient = Array.isArray(item.to) ? item.to[0]?.email : item.to;
    return recipient === directionEmail && /code de connexion/i.test(String(item.subject ?? ''));
  }).length;
  const passwordLogin = await call('POST', '/api/auth/login', {
    email: directionEmail, password: 'demo1234',
  });
  assert.equal(passwordLogin.status, 200, passwordLogin.raw);
  assert.equal(passwordLogin.json.emailCodeRequired, undefined);
  assert.equal(passwordLogin.json.user.email, directionEmail);
  assert(cookieFrom(passwordLogin, 'sna_session'), 'la session doit être créée immédiatement après le mot de passe');
  assert.equal(cookieFrom(passwordLogin, 'sna_email_login'), 'sna_email_login=', 'aucun ticket e-mail de connexion');
  const directionCodeMailCountAfter = [...deliveries, ...brevoDeliveries].filter((item) => {
    const recipient = Array.isArray(item.to) ? item.to[0]?.email : item.to;
    return recipient === directionEmail && /code de connexion/i.test(String(item.subject ?? ''));
  }).length;
  assert.equal(directionCodeMailCountAfter, directionCodeMailCount, 'la connexion ne doit pas envoyer de code e-mail');
  const directionSession = cookieFrom(passwordLogin, 'sna_session');
  const directionMe = await call('GET', '/api/auth/me', undefined, directionSession);
  assert.equal(directionMe.status, 200, directionMe.raw);

  // Si l'administrateur a activé TOTP, cette seconde étape reste obligatoire
  // mais ne passe jamais par l'e-mail. Un ticket 2FA n'est pas une session.
  const directionSecret = generateSecret();
  run('UPDATE users SET mfa_enabled = 1, mfa_secret = ?, mfa_recovery = ? WHERE id = ?',
    directionSecret, '[]', passwordLogin.json.user.id);
  const mfaLogin = await call('POST', '/api/auth/login', {
    email: directionEmail, password: 'demo1234',
  });
  assert.equal(mfaLogin.status, 200, mfaLogin.raw);
  assert.equal(mfaLogin.json.emailCodeRequired, undefined);
  assert.equal(mfaLogin.json.mfaRequired, true);
  assert.equal(cookieFrom(mfaLogin, 'sna_session'), null);
  const mfaTicketCookie = cookieFrom(mfaLogin, 'sna_mfa_login');
  assert(mfaTicketCookie);
  const mfaCookieHeader = mfaLogin.cookies.find((value) => value.startsWith('sna_mfa_login='));
  assert.match(mfaCookieHeader ?? '', /Path=\/api\/auth\/mfa/);
  const mfaPending = await call('GET', '/api/auth/mfa/pending', undefined, mfaTicketCookie);
  assert.equal(mfaPending.status, 200, mfaPending.raw);
  assert.equal(mfaPending.json.ticket, mfaLogin.json.ticket);
  const forgedSession = await call('GET', '/api/auth/me', undefined, `sna_session=${encodeURIComponent(mfaLogin.json.ticket)}`);
  assert.equal(forgedSession.status, 401, 'un ticket TOTP ne peut pas être utilisé comme session');
  const mfaVerified = await call('POST', '/api/auth/mfa/verify', {
    ticket: mfaLogin.json.ticket, code: totp(directionSecret),
  }, mfaTicketCookie);
  assert.equal(mfaVerified.status, 200, mfaVerified.raw);
  assert.equal(mfaVerified.json.user.email, directionEmail);
  assert(cookieFrom(mfaVerified, 'sna_session'));
  assert.equal([...deliveries, ...brevoDeliveries].filter((item) => {
    const recipient = Array.isArray(item.to) ? item.to[0]?.email : item.to;
    return recipient === directionEmail && /code de connexion/i.test(String(item.subject ?? ''));
  }).length, directionCodeMailCount, 'TOTP ne doit pas réintroduire de code e-mail');

  // Inscription classique suivie d'une suppression vide protégée, d'une demande
  // de résiliation et d'un essai de réutilisation du code sur un autre tenant.
  const main = await verifiedSignup({ email: 'otp-direction@example.test', schoolName: 'École OTP principale' });
  await waitFor(() => deliveries.some((item) => item.to === 'superadmin@schoolnet.academy'
    && item.subject === 'Nouvel établissement inscrit'),
  'le superadmin doit recevoir l’alerte e-mail de nouvelle inscription');
  const establishmentAlert = [...deliveries].reverse().find((item) => item.to === 'superadmin@schoolnet.academy'
    && item.subject === 'Nouvel établissement inscrit');
  const establishmentAlertText = `${establishmentAlert?.text ?? ''} ${establishmentAlert?.html ?? ''}`;
  assert.match(establishmentAlertText, /École OTP principale/);
  assert.match(establishmentAlertText, /vérifiée|confirmée/i);
  assert.doesNotMatch(establishmentAlertText, /otp-direction@example\.test|MotDePasseOTP2026!|sna-[0-9a-f]{8}/i,
    'l’alerte au superadmin ne doit contenir aucun identifiant ni mot de passe');

  // La clé Brevo n'active aucun secours tant que l'option quota n'est pas
  // explicitement choisie. Une panne ordinaire du relais ne transmet pas les codes.
  assert.deepEqual(mailerStatus().availableProviders, ['relay']);
  const commercialCallsBefore = brevoDeliveries.length;
  relayFailureMode = 'unavailable';
  const localRelayCheck = await verifyMailTransport();
  assert.equal(localRelayCheck.ok, false);
  assert.equal(localRelayCheck.provider, 'relay');
  assert.deepEqual(localRelayCheck.attemptedFailures.map((failure) => failure.provider), ['relay']);
  assert.equal(brevoDeliveries.length, commercialCallsBefore, 'le diagnostic ne doit jamais sonder Brevo en secours');

  const blockedSignup = await call('POST', '/api/platform/signup', {
    schoolName: 'École OTP relais indisponible', kind: 'ecole', country: 'Congo', countryCode: 'CG',
    currency: 'XAF', adminName: 'Direction OTP relais', email: 'otp-local-failure@example.test',
    password: 'MotDePasseOTP2026!', plan: 'pro',
  });
  assert.equal(blockedSignup.status, 503, 'une inscription échoue si le relais local ne peut envoyer le code');
  assert.equal(cookieFrom(blockedSignup, 'sna_session'), null, 'aucune session n’est créée après un échec e-mail');
  const blockedMail = get(`SELECT status, provider, html, text_body FROM email_outbox
    WHERE to_email = ? AND kind = 'code-securite' ORDER BY created_at DESC LIMIT 1`, 'otp-local-failure@example.test');
  assert.equal(blockedMail?.status, 'echec');
  assert.equal(blockedMail?.provider, 'relay');
  assert.equal(blockedMail?.html, null, 'le code de sécurité reste absent de l’outbox après l’échec');
  assert.equal(blockedMail?.text_body, null, 'le code de sécurité reste absent du texte journalisé');
  assert.equal(brevoDeliveries.length, commercialCallsBefore, 'aucun code n’est envoyé à un fournisseur tiers');

  const blockedChallenge = get(`SELECT c.consumed_at FROM email_code_challenges c
    JOIN users u ON u.id = c.user_id WHERE u.email = ? AND c.purpose = 'login'
    ORDER BY c.created_at DESC LIMIT 1`, 'otp-local-failure@example.test');
  assert(blockedChallenge?.consumed_at, 'un code non livré doit être révoqué immédiatement');

  relayFailureMode = '';
  const recoveredSignup = await call('POST', '/api/platform/signup', {
    schoolName: 'École OTP relais rétabli', kind: 'ecole', country: 'Congo', countryCode: 'CG',
    currency: 'XAF', adminName: 'Direction OTP relais', email: 'otp-local-recovered@example.test',
    password: 'MotDePasseOTP2026!', plan: 'pro',
  });
  assert.equal(recoveredSignup.status, 201, recoveredSignup.raw);
  assert.equal(recoveredSignup.json.emailCodeRequired, true);
  const recoveredMail = get(`SELECT status, provider FROM email_outbox
    WHERE to_email = ? AND kind = 'code-securite' ORDER BY created_at DESC LIMIT 1`, 'otp-local-recovered@example.test');
  assert.equal(recoveredMail?.status, 'envoye');
  assert.equal(recoveredMail?.provider, 'relay', 'le code doit repartir par le relais local rétabli');
  const recoveredVerify = await call('POST', '/api/auth/email-code/verify', {
    ticket: recoveredSignup.json.ticket, code: codeFor('otp-local-recovered@example.test'),
  }, cookieFrom(recoveredSignup, 'sna_email_login'));
  assert.equal(recoveredVerify.status, 200, recoveredVerify.raw);
  assert.equal(brevoDeliveries.length, commercialCallsBefore, 'le relais rétabli garde la priorité sur Brevo');

  // L'opt-in explicite n'active Brevo que sur l'erreur quota précise et couvre
  // aussi le code de sécurité, sans jamais enregistrer son contenu en base.
  process.env.MAIL_QUOTA_FALLBACK_PROVIDER = 'brevo';
  assert.deepEqual(mailerStatus().availableProviders, ['relay', 'brevo']);
  const brevoBeforeGenericFailure = brevoDeliveries.length;
  relayFailureMode = 'unavailable';
  const genericFallbackSignup = await call('POST', '/api/platform/signup', {
    schoolName: 'École OTP panne non quota', kind: 'ecole', country: 'Congo', countryCode: 'CG',
    currency: 'XAF', adminName: 'Direction OTP panne', email: 'otp-generic-no-fallback@example.test',
    password: 'MotDePasseOTP2026!', plan: 'pro',
  });
  assert.equal(genericFallbackSignup.status, 503, 'une panne autre que le quota ne doit pas activer Brevo');
  assert.equal(brevoDeliveries.length, brevoBeforeGenericFailure);
  relayFailureMode = 'quota';
  const quotaBackupCheck = await verifyMailTransport();
  assert.equal(quotaBackupCheck.ok, true, 'la clé Brevo de secours est vérifiée sans message réel');
  assert.equal(quotaBackupCheck.provider, 'brevo');
  assert.equal(quotaBackupCheck.fallback, true);
  assert.equal(brevoDeliveries.length, commercialCallsBefore, 'la vérification Brevo lit le compte sans envoyer de mail');

  const quotaSignupEmail = 'otp-quota-fallback@example.test';
  const quotaSignup = await call('POST', '/api/platform/signup', {
    schoolName: 'École OTP secours quota', kind: 'ecole', country: 'Congo', countryCode: 'CG',
    currency: 'XAF', adminName: 'Direction OTP secours', email: quotaSignupEmail,
    password: 'MotDePasseOTP2026!', plan: 'pro',
  });
  assert.equal(quotaSignup.status, 201, quotaSignup.raw);
  assert.equal(quotaSignup.json.emailCodeRequired, true);
  assert(brevoDeliveries.some((item) => item.to?.[0]?.email === quotaSignupEmail),
    'le code sensible doit être transmis par le fournisseur de secours');
  const quotaCodeMail = get(`SELECT status, provider, html, text_body FROM email_outbox
    WHERE to_email = ? AND kind = 'code-securite' ORDER BY created_at DESC LIMIT 1`, quotaSignupEmail);
  assert.equal(quotaCodeMail?.status, 'envoye');
  assert.equal(quotaCodeMail?.provider, 'brevo');
  assert.equal(quotaCodeMail?.html, null, 'le code transmis par Brevo ne doit pas être conservé');
  assert.equal(quotaCodeMail?.text_body, null, 'le texte du code transmis par Brevo ne doit pas être conservé');
  const quotaSignupVerify = await call('POST', '/api/auth/email-code/verify', {
    ticket: quotaSignup.json.ticket, code: codeFor(quotaSignupEmail),
  }, cookieFrom(quotaSignup, 'sna_email_login'));
  assert.equal(quotaSignupVerify.status, 200, quotaSignupVerify.raw);
  assert.equal(brevoDeliveries.at(-1)?.sender?.email, 'local-test@schoolnet.academy');
  relayFailureMode = '';
  process.env.MAIL_QUOTA_FALLBACK_PROVIDER = 'none';
  assert.deepEqual(mailerStatus().availableProviders, ['relay']);

  async function createSecondarySchool(name) {
    // Ces établissements sont des fixtures déjà approuvées : ce test porte sur
    // le cloisonnement des tickets e-mail entre espaces, pas sur la demande
    // d’ajout (couverte par check:school-addition-requests.mjs).
    const id = `tnt_otp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const timestamp = new Date().toISOString();
    run(`INSERT INTO tenants (id,name,kind,institution_type,country,country_code,currency,status,plan,
        trial_ends_at,seats,owner_id,created_at,updated_at)
      VALUES (?,?, 'ecole','ecole','Congo','CG','XAF','essai','pro',?,12,?,?,?)`,
    id, name, new Date(Date.now() + 7 * 24 * 60 * 60_000).toISOString(), main.userId, timestamp, timestamp);
    return id;
  }
  const emptyTarget = await createSecondarySchool('École OTP vide');
  const otherEmptyTarget = await createSecondarySchool('École OTP autre espace');

  // Un élève utilisant son identifiant scolaire ouvre aussi sa session avec
  // son mot de passe uniquement; aucun code n'est adressé au parent.
  const parentDeliveryEmail = 'parent.delivery@example.test';
  const parentDeliveryId = 'otp-parent-delivery';
  const studentUserId = 'otp-student-delivery';
  const studentId = 'otp-student-record';
  const studentLoginId = 'ELEVE-OTP-DELIVERY-001';
  const studentPassword = 'StudentPass2026!';
  const createdAt = new Date().toISOString();
  run(`INSERT INTO users (id,email,password_hash,name,role,tenant_id,home_tenant_id,status,created_at,updated_at)
    VALUES (?,?,?,?, 'parent',?,?, 'actif',?,?)`,
  parentDeliveryId, parentDeliveryEmail, hashPassword('ParentDeliveryPass2026!'), 'Parent de test',
  main.tenantId, main.tenantId, createdAt, createdAt);
  run(`INSERT INTO users (id,email,password_hash,name,role,tenant_id,home_tenant_id,status,created_at,updated_at)
    VALUES (?,?,?,?, 'student',?,?, 'actif',?,?)`,
  studentUserId, 'student-otp@students.schoolnet.invalid', hashPassword(studentPassword), 'Élève de test',
  main.tenantId, main.tenantId, createdAt, createdAt);
  run(`INSERT INTO students (id,matricule,first_name,last_name,gender,guardian_name,guardian_email,
      guardian_user_id,status,student_type,created_at,updated_at,tenant_id,school_id,student_email)
    VALUES (?,?,?,?, 'M',?,?,?, 'actif','eleve',?,?,?,?,NULL)`,
  studentId, 'OTP-DELIVERY-001', 'Élève', 'Destinataire', 'Parent de test', parentDeliveryEmail,
  parentDeliveryId, createdAt, createdAt, main.tenantId, main.tenantId);
  run(`INSERT INTO student_accounts (student_id,user_id,school_id,login_id,created_at)
    VALUES (?,?,?,?,?)`, studentId, studentUserId, main.tenantId, studentLoginId, createdAt);
  const studentMessagesBefore = deliveries.length + brevoDeliveries.length;
  const studentLogin = await call('POST', '/api/auth/login', { email: studentLoginId, password: studentPassword });
  assert.equal(studentLogin.status, 200, studentLogin.raw);
  assert.equal(studentLogin.json.emailCodeRequired, undefined);
  assert.equal(studentLogin.json.user.id, studentUserId);
  assert(cookieFrom(studentLogin, 'sna_session'));
  assert.equal(cookieFrom(studentLogin, 'sna_email_login'), 'sna_email_login=');
  assert.equal(deliveries.length + brevoDeliveries.length, studentMessagesBefore,
    'aucun code ne doit être envoyé au parent ou à l’alias élève');
  assert.equal(get("SELECT id FROM email_code_challenges WHERE user_id = ? AND purpose = 'login'", studentUserId), null,
    'une connexion élève ne doit créer aucun défi e-mail');
  const studentMe = await call('GET', '/api/auth/me', undefined, cookieFrom(studentLogin, 'sna_session'));
  assert.equal(studentMe.status, 200, studentMe.raw);
  assert.equal(studentMe.json.user.id, studentUserId);

  const closureChallenge = await call('POST', `/api/schools/${emptyTarget}/closure-code`, {
    action: 'remove-empty',
  }, main.sessionCookie);
  assert.equal(closureChallenge.status, 200, closureChallenge.raw);
  assert.equal(closureChallenge.json.emailCodeRequired, true);
  const closureCode = codeFor('otp-direction@example.test', 'Confirmez votre demande de résiliation — School Net Academy');
  const closureTicket = closureChallenge.json.ticket;
  const noCodeDelete = await call('DELETE', `/api/schools/${emptyTarget}`, {}, main.sessionCookie);
  assert.equal(noCodeDelete.status, 400, 'un établissement ne doit pas être supprimable sans code');
  const crossTenantDelete = await call('DELETE', `/api/schools/${otherEmptyTarget}`, {
    ticket: closureTicket, code: closureCode,
  }, main.sessionCookie);
  assert.equal(crossTenantDelete.status, 401, 'un ticket de fermeture ne doit pas fonctionner sur un autre tenant');
  const confirmedDelete = await call('DELETE', `/api/schools/${emptyTarget}`, {
    ticket: closureTicket, code: closureCode,
  }, main.sessionCookie);
  assert.equal(confirmedDelete.status, 200, confirmedDelete.raw);
  assert.equal(get('SELECT id FROM tenants WHERE id = ?', emptyTarget), null);
  assert(get('SELECT id FROM tenants WHERE id = ?', otherEmptyTarget), 'le tenant voisin doit rester intact');

  const closureRequestTarget = await createSecondarySchool('École OTP résiliation');
  const closureReason = 'Fin d’activité de l’établissement';
  const requestChallenge = await call('POST', `/api/schools/${closureRequestTarget}/closure-code`, {
    action: 'request', reason: closureReason,
  }, main.sessionCookie);
  assert.equal(requestChallenge.status, 200, requestChallenge.raw);
  const requestCode = codeFor('otp-direction@example.test', 'Confirmez votre demande de résiliation — School Net Academy');
  const requestBase = { ticket: requestChallenge.json.ticket, code: requestCode };
  const tamperedReason = await call('POST', `/api/schools/${closureRequestTarget}/closure-request`, {
    ...requestBase, reason: 'Autre motif',
  }, main.sessionCookie);
  assert.equal(tamperedReason.status, 401, 'le code de résiliation doit être lié au motif confirmé');
  const closureRequest = await call('POST', `/api/schools/${closureRequestTarget}/closure-request`, {
    ...requestBase, reason: closureReason,
  }, main.sessionCookie);
  assert.equal(closureRequest.status, 201, closureRequest.raw);
  const closureTicketRecord = get('SELECT tenant_id, status FROM support_tickets WHERE reference = ?', closureRequest.json.request.reference);
  assert.equal(closureTicketRecord?.tenant_id, closureRequestTarget);
  assert.equal(closureTicketRecord?.status, 'ouvert');
  assert(get('SELECT id FROM tenants WHERE id = ?', closureRequestTarget), 'une demande ne doit pas supprimer les données ni l’accès');

  // Retrait : le défi est lié au tenant courant, au montant et au bénéficiaire.
  const withdrawalPayload = {
    amountMinor: 1000,
    method: 'mobile_money',
    recipientName: 'Direction OTP',
    operator: 'MTN',
    destination: '+242061234567',
    note: 'Test de vérification',
  };
  const withdrawalChallenge = await call('POST', '/api/finance/withdrawals/challenge', withdrawalPayload, main.sessionCookie);
  assert.equal(withdrawalChallenge.status, 200, withdrawalChallenge.raw);
  assert.equal(withdrawalChallenge.json.emailCodeRequired, true);
  assert.equal(withdrawalChallenge.json.emailProvider, 'relay');
  assert.ok(withdrawalChallenge.json.emailHint);
  assert.doesNotMatch(withdrawalChallenge.json.emailHint, /otp-direction@example\.test/i,
    'la réponse masque l’adresse e-mail complète du compte');
  const withdrawalDelivery = [...deliveries].reverse().find((item) => item.to === 'otp-direction@example.test'
    && item.subject === 'Confirmez votre demande de retrait — School Net Academy');
  assert.ok(withdrawalDelivery, 'le relais accepte le code à l’adresse associée au compte');
  assert.match(String(withdrawalDelivery.text ?? ''), /\b\d{6}\b/);
  const withdrawalOutbox = get(`SELECT status, provider, html, text_body FROM email_outbox
    WHERE to_email = ? AND subject = ? ORDER BY rowid DESC LIMIT 1`,
  'otp-direction@example.test', withdrawalDelivery.subject);
  assert.equal(withdrawalOutbox?.status, 'envoye');
  assert.equal(withdrawalOutbox?.provider, 'relay');
  assert.equal(withdrawalOutbox?.html, null, 'le code de retrait n’est pas conservé en HTML');
  assert.equal(withdrawalOutbox?.text_body, null, 'le code de retrait n’est pas conservé en clair');
  const withdrawalTicketPayload = challengePayload(withdrawalChallenge.json.ticket);
  const withdrawalChallengeRow = get('SELECT purpose, tenant_id FROM email_code_challenges WHERE id = ?', withdrawalTicketPayload.cid);
  assert.equal(withdrawalChallengeRow?.purpose, 'withdrawal');
  assert.equal(withdrawalChallengeRow?.tenant_id, main.tenantId);
  const withdrawalCode = codeFor('otp-direction@example.test', 'Confirmez votre demande de retrait — School Net Academy');
  const beforeWithdrawals = Number(get('SELECT COUNT(*) AS count FROM withdrawals')?.count ?? 0);
  const noWithdrawalCode = await call('POST', '/api/finance/withdrawals', withdrawalPayload, main.sessionCookie);
  assert.equal(noWithdrawalCode.status, 400, 'une demande de retrait sans ticket/code doit être rejetée');
  const switchTenant = await call('POST', `/api/schools/${otherEmptyTarget}/activate`, {}, main.sessionCookie);
  assert.equal(switchTenant.status, 200, switchTenant.raw);
  const crossTenantWithdrawal = await call('POST', '/api/finance/withdrawals', {
    ...withdrawalPayload, ticket: withdrawalChallenge.json.ticket, code: withdrawalCode,
  }, main.sessionCookie);
  assert.equal(crossTenantWithdrawal.status, 401, 'un code de retrait ne doit pas fonctionner sur un autre tenant');
  assert.equal(Number(get('SELECT COUNT(*) AS count FROM withdrawals')?.count ?? 0), beforeWithdrawals,
    'aucun retrait ne doit être créé avant une confirmation valable');
  const restoreTenant = await call('POST', `/api/schools/${main.tenantId}/activate`, {}, main.sessionCookie);
  assert.equal(restoreTenant.status, 200, restoreTenant.raw);

  // Une identité Google non liée ne peut plus s'inscrire; les identités déjà
  // associées gardent la connexion OAuth sans code e-mail supplémentaire.
  async function googleCallback(code) {
    const start = await call('POST', '/api/auth/oauth/google', {});
    assert.equal(start.status, 200, start.raw);
    const state = new URL(start.json.url).searchParams.get('state');
    const oauthCookie = cookieFrom(start, 'sna_oauth');
    assert(oauthCookie);
    return call('GET', `/api/auth/oauth/google/callback?code=${code}&state=${state}`, undefined, oauthCookie);
  }
  const userCountBeforeGoogle = Number(get('SELECT COUNT(*) AS count FROM users')?.count ?? 0);
  const unlinkedGoogle = await googleCallback('new-google-user');
  assert.equal(unlinkedGoogle.status, 403, unlinkedGoogle.raw);
  assert.match(unlinkedGoogle.raw, /création de compte par Google n’est plus disponible/);
  assert.match(unlinkedGoogle.raw, /href="\/inscription"/);
  assert.equal(cookieFrom(unlinkedGoogle, 'sna_google_signup'), null);
  assert.equal(Number(get('SELECT COUNT(*) AS count FROM users')?.count ?? 0), userCountBeforeGoogle,
    'un retour OAuth non lié ne doit pas créer de compte');
  const existingGoogleEmail = await googleCallback('existing-google-email');
  assert.equal(existingGoogleEmail.status, 403, 'une adresse existante ne doit pas être rattachée automatiquement');
  assert.match(existingGoogleEmail.raw, /rattachement Google des comptes existants n’est pas encore disponible/);
  assert.equal((await call('GET', '/api/auth/google-signup')).status, 404, 'l’endpoint de pré-inscription Google est supprimé');

  run('INSERT INTO google_identities (subject, user_id, created_at) VALUES (?, ?, ?)',
    'email-code-google-subject', main.userId, new Date().toISOString());
  const googleCodeMailCount = [...deliveries, ...brevoDeliveries].filter((item) => {
    const recipient = Array.isArray(item.to) ? item.to[0]?.email : item.to;
    return recipient === 'otp-direction@example.test' && /code de connexion/i.test(String(item.subject ?? ''));
  }).length;
  const oauthLogin = await googleCallback('linked-google-user');
  assert.equal(oauthLogin.status, 302, oauthLogin.raw);
  assert.equal(new URL(oauthLogin.response.headers.get('location')).pathname, '/app');
  const oauthSession = cookieFrom(oauthLogin, 'sna_session');
  assert(oauthSession, 'OAuth doit ouvrir directement la session si TOTP n’est pas activée');
  const oauthMe = await call('GET', '/api/auth/me', undefined, oauthSession);
  assert.equal(oauthMe.status, 200, oauthMe.raw);
  assert.equal(oauthMe.json.user.email, 'otp-direction@example.test');
  assert.equal([...deliveries, ...brevoDeliveries].filter((item) => {
    const recipient = Array.isArray(item.to) ? item.to[0]?.email : item.to;
    return recipient === 'otp-direction@example.test' && /code de connexion/i.test(String(item.subject ?? ''));
  }).length, googleCodeMailCount, 'OAuth ne doit pas envoyer de code e-mail avant la session');

  const googleUserId = main.userId;
  const googleSecret = generateSecret();
  run('UPDATE users SET mfa_enabled = 1, mfa_secret = ?, mfa_recovery = ? WHERE id = ?',
    googleSecret, '[]', googleUserId);
  const oauthMfa = await googleCallback('linked-google-user');
  assert.equal(oauthMfa.status, 302, oauthMfa.raw);
  assert.equal(new URL(oauthMfa.response.headers.get('location')).pathname
    + new URL(oauthMfa.response.headers.get('location')).search, '/connexion?verification=totp');
  assert.equal(cookieFrom(oauthMfa, 'sna_session'), null, 'OAuth avec TOTP ne doit pas ouvrir la session avant le code');
  const oauthMfaCookie = cookieFrom(oauthMfa, 'sna_mfa_login');
  assert(oauthMfaCookie);
  const oauthMfaPending = await call('GET', '/api/auth/mfa/pending', undefined, oauthMfaCookie);
  assert.equal(oauthMfaPending.status, 200, oauthMfaPending.raw);
  const oauthMfaVerify = await call('POST', '/api/auth/mfa/verify', {
    ticket: oauthMfaPending.json.ticket, code: totp(googleSecret),
  }, oauthMfaCookie);
  assert.equal(oauthMfaVerify.status, 200, oauthMfaVerify.raw);
  assert(cookieFrom(oauthMfaVerify, 'sna_session'));
  run('UPDATE users SET mfa_enabled = 0, mfa_secret = NULL, mfa_recovery = NULL WHERE id = ?', googleUserId);

  // La super-administration se connecte aussi sans code e-mail préalable.
  // L'impersonation, action sensible, conserve en revanche sa confirmation dédiée.
  const superadminEmail = 'superadmin@schoolnet.academy';
  const ownerCodeMailCount = [...deliveries, ...brevoDeliveries].filter((item) => {
    const recipient = Array.isArray(item.to) ? item.to[0]?.email : item.to;
    return recipient === superadminEmail && /code de connexion/i.test(String(item.subject ?? ''));
  }).length;
  const ownerLogin = await call('POST', '/api/auth/login', {
    email: superadminEmail, password: 'demo1234',
  });
  assert.equal(ownerLogin.status, 200, ownerLogin.raw);
  assert.equal(ownerLogin.json.emailCodeRequired, undefined);
  assert.equal(ownerLogin.json.user.email, superadminEmail);
  const ownerSession = cookieFrom(ownerLogin, 'sna_session');
  assert(ownerSession, 'le superadministrateur doit ouvrir sa session immédiatement');
  assert.equal([...deliveries, ...brevoDeliveries].filter((item) => {
    const recipient = Array.isArray(item.to) ? item.to[0]?.email : item.to;
    return recipient === superadminEmail && /code de connexion/i.test(String(item.subject ?? ''));
  }).length, ownerCodeMailCount, 'la connexion superadmin ne doit pas envoyer de code e-mail');
  const tokensBefore = Number(get('SELECT COUNT(*) AS count FROM impersonation_tokens')?.count ?? 0);
  const impersonation = await call('POST', `/api/platform/tenants/${main.tenantId}/impersonate`, {}, ownerSession);
  assert.equal(impersonation.status, 200, impersonation.raw);
  assert.equal(impersonation.json.emailCodeRequired, true);
  assert.equal('url' in impersonation.json, false, 'aucun lien d’impersonation avant confirmation');
  assert.equal(Number(get('SELECT COUNT(*) AS count FROM impersonation_tokens')?.count ?? 0), tokensBefore);
  const impersonationCode = codeFor('superadmin@schoolnet.academy', 'Confirmez l’accès de support — School Net Academy');
  const wrongImpersonation = impersonationCode === '000000' ? '000001' : '000000';
  const refusedImpersonation = await call('POST', `/api/platform/tenants/${main.tenantId}/impersonate/confirm`, {
    ticket: impersonation.json.ticket, code: wrongImpersonation,
  }, ownerSession);
  assert.equal(refusedImpersonation.status, 401);
  assert.equal(Number(get('SELECT COUNT(*) AS count FROM impersonation_tokens')?.count ?? 0), tokensBefore);
  const confirmedImpersonation = await call('POST', `/api/platform/tenants/${main.tenantId}/impersonate/confirm`, {
    ticket: impersonation.json.ticket, code: impersonationCode,
  }, ownerSession);
  assert.equal(confirmedImpersonation.status, 200, confirmedImpersonation.raw);
  const impersonationToken = new URL(confirmedImpersonation.json.url, base).searchParams.get('token');
  assert(impersonationToken);
  const openedImpersonation = await call('GET', `/api/auth/impersonate?token=${encodeURIComponent(impersonationToken)}`);
  assert.equal(openedImpersonation.status, 302);
  const impersonatedSession = cookieFrom(openedImpersonation, 'sna_session');
  assert(impersonatedSession);
  const impersonatedMe = await call('GET', '/api/auth/me', undefined, impersonatedSession);
  assert.equal(impersonatedMe.status, 200, impersonatedMe.raw);
  assert.equal(impersonatedMe.json.user.id, main.userId);

  console.log('Authentification : connexion directe, TOTP distinct, inscription, OAuth; codes e-mail de retrait, fermeture/résiliation et impersonation vérifiés avec des relais simulés.');
} finally {
  globalThis.fetch = actualFetch;
  if (appServer) await new Promise((resolve) => appServer.close(resolve));
  await new Promise((resolve) => relay.close(resolve));
  fs.rmSync(tempDir, { recursive: true, force: true });
}
