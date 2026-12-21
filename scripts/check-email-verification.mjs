#!/usr/bin/env node
/**
 * Parcours réels des codes e-mail à usage unique, avec un relais HTTP local.
 * Aucun message n'est envoyé sur Internet et le bypass de test reste désactivé.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-email-code-'));
const deliveries = [];
const brevoDeliveries = [];
let relayShouldFail = false;
const relay = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  let data = {};
  try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* assertion ci-dessous */ }
  if (req.method === 'GET') {
    res.writeHead(relayShouldFail ? 503 : 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(relayShouldFail ? { ok: false, error: 'relais temporairement indisponible' } : { ok: true }));
    return;
  }
  assert.equal(req.method, 'POST', 'le relais doit recevoir un POST');
  assert.equal(req.headers.authorization, 'Bearer local-test-relay-secret');
  deliveries.push(data);
  if (relayShouldFail) {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'relais temporairement indisponible' }));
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
    return Promise.resolve(Response.json({
      sub: 'email-code-google-subject',
      email: 'email-code-google@example.test',
      email_verified: code !== 'unverified',
      name: 'Direction Google OTP',
    }));
  }
  return actualFetch(input, options);
};

let appServer;
try {
  const { app, ready } = await import('../server/app.js');
  const { get, run } = await import('../server/db.js');
  const { hashPassword, authFingerprint } = await import('../server/auth.js');
  const { maskEmail } = await import('../server/emailAuth.js');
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
      accepted: true,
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

  // Connexion par mot de passe : challenge tenant-bound, aucun cookie de session
  // et aucune route protégée avant l’usage correct du code.
  const passwordLogin = await call('POST', '/api/auth/login', {
    email: 'direction@schoolnet.academy', password: 'demo1234',
  });
  assert.equal(passwordLogin.status, 200, passwordLogin.raw);
  assert.equal(passwordLogin.json.emailCodeRequired, true);
  assert.equal('user' in passwordLogin.json, false);
  assert.equal(cookieFrom(passwordLogin, 'sna_session'), null);
  const loginTicketCookie = cookieFrom(passwordLogin, 'sna_email_login');
  assert(loginTicketCookie);
  const loginPayload = challengePayload(passwordLogin.json.ticket);
  const loginChallenge = get('SELECT tenant_id FROM email_code_challenges WHERE id = ?', loginPayload.cid);
  assert.equal(loginChallenge?.tenant_id, loginPayload.tenantId);
  assert(loginChallenge?.tenant_id, 'la connexion doit lier son ticket à l’établissement');
  const pending = await call('GET', '/api/auth/email-code/pending', undefined, loginTicketCookie);
  assert.equal(pending.status, 200, pending.raw);
  assert.equal(pending.json.ticket, passwordLogin.json.ticket);
  const wrongCode = codeFor('direction@schoolnet.academy') === '000000' ? '000001' : '000000';
  const failedLogin = await call('POST', '/api/auth/email-code/verify', {
    ticket: passwordLogin.json.ticket, code: wrongCode,
  }, loginTicketCookie);
  assert.equal(failedLogin.status, 401, 'un code incorrect ne doit pas ouvrir la session');
  assert.equal(cookieFrom(failedLogin, 'sna_session'), null);
  const sessionForLogin = await call('POST', '/api/auth/email-code/verify', {
    ticket: passwordLogin.json.ticket, code: codeFor('direction@schoolnet.academy'),
  }, loginTicketCookie);
  assert.equal(sessionForLogin.status, 200, sessionForLogin.raw);
  assert(cookieFrom(sessionForLogin, 'sna_session'));
  const replayLogin = await call('POST', '/api/auth/email-code/verify', {
    ticket: passwordLogin.json.ticket, code: codeFor('direction@schoolnet.academy'),
  }, loginTicketCookie);
  assert.equal(replayLogin.status, 401, 'un code de connexion consommé ne doit pas être réutilisable');

  // Inscription classique suivie d'une suppression vide protégée, d'une demande
  // de résiliation et d'un essai de réutilisation du code sur un autre tenant.
  const main = await verifiedSignup({ email: 'otp-direction@example.test', schoolName: 'École OTP principale' });

  // Un fournisseur primaire en panne ne doit pas bloquer le code si un secours
  // configuré fonctionne. Le test remplace Brevo par un faux endpoint local :
  // aucune boîte réelle ne reçoit de message.
  assert.deepEqual(mailerStatus().availableProviders, ['relay', 'brevo']);
  relayShouldFail = true;
  const fallbackCheck = await verifyMailTransport();
  assert.equal(fallbackCheck.ok, true);
  assert.equal(fallbackCheck.provider, 'brevo');
  assert.equal(fallbackCheck.fallback, true, 'le diagnostic doit signaler que le fournisseur principal est indisponible');
  const fallbackLogin = await call('POST', '/api/auth/login', {
    email: 'otp-direction@example.test', password: 'MotDePasseOTP2026!',
  });
  relayShouldFail = false;
  assert.equal(fallbackLogin.status, 200, fallbackLogin.raw);
  assert.equal(fallbackLogin.json.emailCodeRequired, true, 'un relais en panne doit utiliser le fournisseur de secours');
  const fallbackMail = get(`SELECT status, provider FROM email_outbox
    WHERE to_email = ? AND kind = 'code-securite' ORDER BY created_at DESC LIMIT 1`, 'otp-direction@example.test');
  assert.equal(fallbackMail?.status, 'envoye');
  assert.equal(fallbackMail?.provider, 'brevo', 'le journal doit identifier le secours réellement utilisé');
  const fallbackCookie = cookieFrom(fallbackLogin, 'sna_email_login');
  const fallbackVerify = await call('POST', '/api/auth/email-code/verify', {
    ticket: fallbackLogin.json.ticket, code: codeFor('otp-direction@example.test'),
  }, fallbackCookie);
  assert.equal(fallbackVerify.status, 200, fallbackVerify.raw);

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

  // Les élèves qui se connectent avec un identifiant n'ont pas forcément de
  // boîte propre : le code doit suivre l'adresse parent liée, pas l'alias du compte.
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
  const studentLogin = await call('POST', '/api/auth/login', { email: studentLoginId, password: studentPassword });
  assert.equal(studentLogin.status, 200, studentLogin.raw);
  assert.equal(studentLogin.json.emailCodeRequired, true);
  assert.equal(studentLogin.json.emailHint, maskEmail(parentDeliveryEmail), 'l’interface doit montrer l’adresse de livraison réelle, masquée');
  const studentPayload = challengePayload(studentLogin.json.ticket);
  const studentChallenge = get('SELECT recipient_hash FROM email_code_challenges WHERE id = ?', studentPayload.cid);
  assert(studentChallenge?.recipient_hash, 'le défi doit être lié au destinataire effectif');
  assert(deliveries.some((item) => item.to === parentDeliveryEmail), 'le code doit arriver au parent associé à la fiche');
  const firstStudentCode = codeFor(parentDeliveryEmail);
  assert(!deliveries.some((item) => item.to === 'student-otp@students.schoolnet.invalid'), 'ne pas envoyer à l’alias interne sans boîte');
  const pendingStudent = await call('GET', '/api/auth/email-code/pending', undefined,
    cookieFrom(studentLogin, 'sna_email_login'));
  assert.equal(pendingStudent.status, 200, pendingStudent.raw);
  assert.equal(pendingStudent.json.emailHint, maskEmail(parentDeliveryEmail));

  // Une tentative de renvoi avant 30 s ne consomme pas le quota; après l'attente,
  // un nouveau ticket/code remplace bien l'ancien et repart vers la même adresse.
  const tooSoonKey = authFingerprint(`email-code-send:user:${studentUserId}:login`);
  const sendLimitBefore = Number(get('SELECT count FROM auth_attempt_limits WHERE key = ?', tooSoonKey)?.count ?? 0);
  const tooSoonResend = await call('POST', '/api/auth/email-code/resend', {
    ticket: studentLogin.json.ticket,
  }, cookieFrom(studentLogin, 'sna_email_login'));
  assert.equal(tooSoonResend.status, 429);
  assert.equal(Number(get('SELECT count FROM auth_attempt_limits WHERE key = ?', tooSoonKey)?.count ?? 0), sendLimitBefore,
    'un renvoi prématuré ne doit pas augmenter le quota d’envoi');
  run('UPDATE email_code_challenges SET created_at = ? WHERE id = ?',
    new Date(Date.now() - 31_000).toISOString(), studentPayload.cid);
  const resentStudent = await call('POST', '/api/auth/email-code/resend', {
    ticket: studentLogin.json.ticket,
  }, cookieFrom(studentLogin, 'sna_email_login'));
  assert.equal(resentStudent.status, 200, resentStudent.raw);
  assert.equal(resentStudent.json.emailHint, maskEmail(parentDeliveryEmail));
  assert(get('SELECT consumed_at FROM email_code_challenges WHERE id = ?', studentPayload.cid)?.consumed_at,
    'le renvoi doit révoquer le code précédent');
  const oldStudentCode = await call('POST', '/api/auth/email-code/verify', {
    ticket: studentLogin.json.ticket, code: firstStudentCode,
  }, cookieFrom(studentLogin, 'sna_email_login'));
  assert.equal(oldStudentCode.status, 401, 'l’ancien ticket ne doit plus fonctionner après le renvoi');
  const verifiedStudent = await call('POST', '/api/auth/email-code/verify', {
    ticket: resentStudent.json.ticket, code: codeFor(parentDeliveryEmail),
  }, cookieFrom(resentStudent, 'sna_email_login'));
  assert.equal(verifiedStudent.status, 200, verifiedStudent.raw);
  assert.equal(verifiedStudent.json.user.id, studentUserId);

  // Si l'adresse liée au parent change pendant la vérification, la reprise
  // signale le changement et autorise un nouveau code — jamais l'ancien.
  const changedParentEmail = 'parent.changed@example.test';
  const currentParentEmail = 'parent.current@example.test';
  run('UPDATE users SET email = ?, updated_at = ? WHERE id = ?', changedParentEmail, new Date().toISOString(), parentDeliveryId);
  const changedRecipientLogin = await call('POST', '/api/auth/login', {
    email: studentLoginId, password: studentPassword,
  });
  assert.equal(changedRecipientLogin.status, 200, changedRecipientLogin.raw);
  assert.equal(changedRecipientLogin.json.emailHint, maskEmail(changedParentEmail));
  const changedRecipientPayload = challengePayload(changedRecipientLogin.json.ticket);
  const codeBeforeAddressChange = codeFor(changedParentEmail);
  run('UPDATE users SET email = ?, updated_at = ? WHERE id = ?', currentParentEmail, new Date().toISOString(), parentDeliveryId);
  const changedPending = await call('GET', '/api/auth/email-code/pending', undefined,
    cookieFrom(changedRecipientLogin, 'sna_email_login'));
  assert.equal(changedPending.status, 200, changedPending.raw);
  assert.equal(changedPending.json.recipientChanged, true);
  assert.equal(changedPending.json.emailHint, maskEmail(currentParentEmail));
  const refusedOldRecipientCode = await call('POST', '/api/auth/email-code/verify', {
    ticket: changedRecipientLogin.json.ticket, code: codeBeforeAddressChange,
  }, cookieFrom(changedRecipientLogin, 'sna_email_login'));
  assert.equal(refusedOldRecipientCode.status, 401, 'un code envoyé à l’ancienne adresse ne doit plus fonctionner');
  run('UPDATE email_code_challenges SET created_at = ? WHERE id = ?',
    new Date(Date.now() - 31_000).toISOString(), changedRecipientPayload.cid);
  const changedRecipientResend = await call('POST', '/api/auth/email-code/resend', {
    ticket: changedRecipientLogin.json.ticket,
  }, cookieFrom(changedRecipientLogin, 'sna_email_login'));
  assert.equal(changedRecipientResend.status, 200, changedRecipientResend.raw);
  assert.equal(changedRecipientResend.json.emailHint, maskEmail(currentParentEmail));
  assert(deliveries.some((item) => item.to === currentParentEmail), 'le nouveau code doit aller à la nouvelle adresse liée');
  const changedRecipientVerify = await call('POST', '/api/auth/email-code/verify', {
    ticket: changedRecipientResend.json.ticket, code: codeFor(currentParentEmail),
  }, cookieFrom(changedRecipientResend, 'sna_email_login'));
  assert.equal(changedRecipientVerify.status, 200, changedRecipientVerify.raw);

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

  // Création Google et connexion OAuth : les deux passent par la même étape OTP.
  async function googleCallback(code) {
    const start = await call('POST', '/api/auth/oauth/google', {});
    assert.equal(start.status, 200, start.raw);
    const state = new URL(start.json.url).searchParams.get('state');
    const oauthCookie = cookieFrom(start, 'sna_oauth');
    assert(oauthCookie);
    return call('GET', `/api/auth/oauth/google/callback?code=${code}&state=${state}`, undefined, oauthCookie);
  }
  const googleSignupRedirect = await googleCallback('new-google-user');
  assert.equal(googleSignupRedirect.status, 302, googleSignupRedirect.raw);
  assert.equal(new URL(googleSignupRedirect.response.headers.get('location'), base).pathname
    + new URL(googleSignupRedirect.response.headers.get('location'), base).search, '/inscription?social=google');
  const googleSignupCookie = cookieFrom(googleSignupRedirect, 'sna_google_signup');
  assert(googleSignupCookie);
  const googleSignup = await call('POST', '/api/platform/signup', {
    schoolName: 'École OTP Google', kind: 'ecole', country: 'Congo', countryCode: 'CG', currency: 'XAF',
    adminName: 'Direction Google OTP', email: 'adresse-ignoree@example.test', password: 'MotDePasseOTP2026!',
    googleSignup: true, accepted: true, plan: 'pro',
  }, googleSignupCookie);
  assert.equal(googleSignup.status, 201, googleSignup.raw);
  assert.equal(googleSignup.json.emailCodeRequired, true);
  assert.equal('user' in googleSignup.json, false);
  const googleCode = codeFor('email-code-google@example.test');
  const googleVerify = await call('POST', '/api/auth/email-code/verify', {
    ticket: googleSignup.json.ticket, code: googleCode,
  }, cookieFrom(googleSignup, 'sna_email_login'));
  assert.equal(googleVerify.status, 200, googleVerify.raw);
  assert.equal(googleVerify.json.user.email, 'email-code-google@example.test');

  const oauthLogin = await googleCallback('linked-google-user');
  assert.equal(oauthLogin.status, 302, oauthLogin.raw);
  assert.equal(new URL(oauthLogin.response.headers.get('location')).pathname
    + new URL(oauthLogin.response.headers.get('location')).search, '/connexion?verification=email');
  assert.equal(cookieFrom(oauthLogin, 'sna_session'), null, 'OAuth ne doit pas ouvrir une session avant le code');
  const oauthTicketCookie = cookieFrom(oauthLogin, 'sna_email_login');
  assert(oauthTicketCookie);
  const oauthPending = await call('GET', '/api/auth/email-code/pending', undefined, oauthTicketCookie);
  assert.equal(oauthPending.status, 200, oauthPending.raw);
  const oauthCode = codeFor('email-code-google@example.test');
  const oauthVerify = await call('POST', '/api/auth/email-code/verify', {
    ticket: oauthPending.json.ticket, code: oauthCode,
  }, oauthTicketCookie);
  assert.equal(oauthVerify.status, 200, oauthVerify.raw);
  assert.equal(oauthVerify.json.user.email, 'email-code-google@example.test');
  assert(cookieFrom(oauthVerify, 'sna_session'));

  // L'impersonation de support est également bloquée tant que le code de l'agent
  // plateforme n'est pas confirmé; le jeton d'accès n'existe qu'après.
  const ownerLogin = await call('POST', '/api/auth/login', {
    email: 'superadmin@schoolnet.academy', password: 'demo1234',
  });
  assert.equal(ownerLogin.status, 200, ownerLogin.raw);
  const ownerTicketCookie = cookieFrom(ownerLogin, 'sna_email_login');
  assert(ownerTicketCookie);
  const ownerCode = codeFor('superadmin@schoolnet.academy');
  const ownerVerify = await call('POST', '/api/auth/email-code/verify', {
    ticket: ownerLogin.json.ticket, code: ownerCode,
  }, ownerTicketCookie);
  assert.equal(ownerVerify.status, 200, ownerVerify.raw);
  const ownerSession = cookieFrom(ownerVerify, 'sna_session');
  assert(ownerSession);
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

  console.log('Codes e-mail : fournisseur de secours, reprise/renvoi, changement de destinataire, inscription, OAuth, retraits, fermeture/résiliation et impersonation vérifiés avec des relais simulés.');
} finally {
  globalThis.fetch = actualFetch;
  if (appServer) await new Promise((resolve) => appServer.close(resolve));
  await new Promise((resolve) => relay.close(resolve));
  fs.rmSync(tempDir, { recursive: true, force: true });
}
