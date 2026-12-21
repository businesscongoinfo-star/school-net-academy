#!/usr/bin/env node
/**
 * Parcours isolés « mot de passe oublié » et réinitialisation, avec relais
 * e-mail et endpoints Supabase simulés localement. Aucun message Internet.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-password-reset-'));
const emailDeliveries = [];
let relayFailureStatus = 0;
const relay = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  let message = {};
  try { message = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* test assertion below */ }
  emailDeliveries.push(message);
  const status = relayFailureStatus || 200;
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(status >= 400
    ? { error: 'simulated password-reset delivery failure' }
    : { ok: true, id: `local-reset-${emailDeliveries.length}` }));
});
await new Promise((resolve, reject) => {
  relay.once('error', reject);
  relay.listen(0, '127.0.0.1', resolve);
});

const remote = {
  snapshot: null,
  snapshotWrites: 0,
  failSnapshotWrites: false,
  recoveryRequests: [],
  recoveryRedirects: [],
  tokenUpdates: [],
  adminUpdates: [],
  tokenUpdateSucceeds: true,
  adminUpdateSucceeds: true,
};
const SUPABASE_URL = 'https://supabase.mock';
const actualFetch = globalThis.fetch;

function jsonResponse(value, status = 200) {
  return Response.json(value, { status });
}

function emptyResponse(status = 204) {
  return new Response(null, { status });
}

globalThis.fetch = (input, options = {}) => {
  const target = String(input);
  if (!target.startsWith(SUPABASE_URL)) return actualFetch(input, options);

  const url = new URL(target);
  const method = String(options.method ?? 'GET').toUpperCase();
  const pathname = url.pathname;
  const body = (() => {
    try { return JSON.parse(String(options.body ?? '{}')); } catch { return {}; }
  })();

  if (pathname === '/rest/v1/rpc/claim_lock') return Promise.resolve(jsonResponse(true));
  if (pathname === '/rest/v1/rpc/release_lock') return Promise.resolve(jsonResponse(true));
  if (pathname === '/rest/v1/app_state' && method === 'GET') {
    const id = url.searchParams.get('id') ?? '';
    if (id === 'eq.main' && remote.snapshot) return Promise.resolve(jsonResponse([remote.snapshot]));
    return Promise.resolve(jsonResponse([]));
  }
  if (pathname === '/rest/v1/app_state' && method === 'POST') {
    if (body.id === 'main' && remote.failSnapshotWrites) {
      return Promise.resolve(jsonResponse({ message: 'snapshot write temporarily unavailable' }, 503));
    }
    if (body.id === 'main') {
      remote.snapshot = body;
      remote.snapshotWrites += 1;
    }
    return Promise.resolve(emptyResponse());
  }
  if (pathname === '/rest/v1/app_state' && method === 'DELETE') return Promise.resolve(emptyResponse());
  if (pathname === '/rest/v1/access_events' && method === 'POST') return Promise.resolve(emptyResponse());

  if (pathname === '/auth/v1/recover' && method === 'POST') {
    remote.recoveryRequests.push(body.email);
    remote.recoveryRedirects.push(url.searchParams.get('redirect_to'));
    return Promise.resolve(jsonResponse({}));
  }
  if (pathname === '/auth/v1/user' && method === 'GET') {
    const bearer = String(options.headers?.Authorization ?? '').replace(/^Bearer\s+/i, '');
    if (!bearer.startsWith('recovery-token-')) {
      return Promise.resolve(jsonResponse({ message: 'invalid token' }, 401));
    }
    return Promise.resolve(jsonResponse({ id: 'supabase-reset-user', email: 'reset-target@example.test' }));
  }
  if (pathname === '/auth/v1/user' && method === 'PUT') {
    const bearer = String(options.headers?.Authorization ?? '').replace(/^Bearer\s+/i, '');
    remote.tokenUpdates.push({ token: bearer, password: body.password });
    return Promise.resolve(remote.tokenUpdateSucceeds
      ? jsonResponse({ id: 'supabase-reset-user' })
      : jsonResponse({ message: 'token update rejected' }, 401));
  }
  if (pathname === '/auth/v1/admin/users' && method === 'POST') {
    return Promise.resolve(jsonResponse({ id: 'supabase-reset-user' }));
  }
  if (pathname === '/auth/v1/admin/users/supabase-reset-user' && method === 'PUT') {
    remote.adminUpdates.push(body.password);
    return Promise.resolve(remote.adminUpdateSucceeds
      ? jsonResponse({ id: 'supabase-reset-user' })
      : jsonResponse({ message: 'admin update rejected' }, 500));
  }

  return Promise.resolve(jsonResponse({ message: `unexpected mock request ${method} ${pathname}` }, 404));
};

Object.assign(process.env, {
  NODE_ENV: 'test',
  DB_FILE: path.join(tempDir, 'password-reset.db'),
  DATA_DIR: tempDir,
  SEED_DEMO: '0',
  SESSION_MODE: 'stateful',
  SESSION_SECRET: 'password-reset-test-secret-only',
  SUPERADMIN_EMAIL: 'reset-superadmin@schoolnet.academy',
  SUPERADMIN_PASSWORD: 'ResetAdminPass2026!',
  APP_URL: 'https://www.schoolnetacademy.com',
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: 'local-reset-service-key',
  SUPABASE_SECRET_KEY: '',
  SUPABASE_PUBLISHABLE_KEY: '',
  NEXT_PUBLIC_SUPABASE_URL: '',
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: '',
  SUPABASE_TIMEOUT_MS: '5000',
  RESEND_API_KEY: '',
  BREVO_API_KEY: '',
  SMTP_HOST: '',
  SMTP_USER: '',
  SMTP_PASS: '',
  MAIL_PROVIDER: 'relay',
  MAIL_RELAY_URL: `http://127.0.0.1:${relay.address().port}/send`,
  MAIL_RELAY_SECRET: 'local-reset-relay-secret',
  MONERAILS_API_KEY: '',
  MONERAILS_WEBHOOK_SECRET: '',
  GOOGLE_CLIENT_ID: '',
  GOOGLE_CLIENT_SECRET: '',
  FACEBOOK_APP_ID: '',
  FACEBOOK_APP_SECRET: '',
  SMS_PROVIDER: 'none',
  SMS_API_KEY: '',
  OPENAI_API_KEY: '',
});

let appServer;
try {
  // Le callback de Supabase peut revenir à la racine avec les jetons en
  // fragment : la navigation doit conserver ces valeurs en ouvrant le formulaire.
  const { supabaseRecoveryRedirect, readSupabaseRecoveryTokens } = await import('../web/src/lib/supabase-recovery.mjs');
  const callbackHash = '#access_token=test-recovery-token&type=recovery&token_type=bearer';
  assert.equal(supabaseRecoveryRedirect({ pathname: '/', search: '', hash: callbackHash }),
    `/reinitialiser${callbackHash}`);
  assert.equal(supabaseRecoveryRedirect({ pathname: '/mot-de-passe-oublie', search: '', hash: callbackHash }),
    `/reinitialiser${callbackHash}`);
  assert.equal(supabaseRecoveryRedirect({ pathname: '/reinitialiser', search: '', hash: callbackHash }), null,
    'le callback ne doit pas créer de boucle sur le formulaire');
  assert.equal(supabaseRecoveryRedirect({ pathname: '/', search: '?utm_source=mail', hash: '' }), null,
    'une visite ordinaire du site ne doit pas être redirigée');
  const expiredQuery = '?error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired';
  assert.equal(supabaseRecoveryRedirect({ pathname: '/', search: expiredQuery, hash: '' }), null,
    'une confirmation d’inscription expirée ne doit pas être détournée vers le formulaire de mot de passe');
  assert.equal(supabaseRecoveryRedirect({ pathname: '/', search: `${expiredQuery}&type=recovery`, hash: '' }),
    `/reinitialiser${expiredQuery}&type=recovery`);
  assert.deepEqual(readSupabaseRecoveryTokens({ search: '', hash: callbackHash }), {
    accessToken: 'test-recovery-token', type: 'recovery', error: '',
  });
  assert.equal(readSupabaseRecoveryTokens({ search: expiredQuery, hash: '' }).error,
    'Ce lien de réinitialisation est invalide ou expiré. Demandez-en un nouveau.');

  const { app, ready } = await import('../server/app.js');
  await ready;
  appServer = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  const base = `http://127.0.0.1:${appServer.address().port}`;
  process.env.APP_URL = 'https://www.schoolnetacademy.com';

  const { get, run } = await import('../server/db.js');
  const { createSession, digestPasswordResetToken, hashPassword, verifyPassword } = await import('../server/auth.js');
  const { persistNow } = await import('../server/persist.js');

  async function call(route, body) {
    const response = await actualFetch(`${base}${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const raw = await response.text();
    let parsed = null;
    try { parsed = raw ? JSON.parse(raw) : null; } catch { /* include raw in assertion */ }
    return {
      status: response.status, json: parsed, raw,
      cookies: response.headers.getSetCookie?.() ?? [],
    };
  }

  const userId = 'local-password-reset-user';
  const email = 'reset-target@example.test';
  const oldPassword = 'OriginalResetPass2026!';
  const timestamp = new Date().toISOString();
  run(`INSERT INTO users (id,email,password_hash,name,role,status,created_at,updated_at)
    VALUES (?,?,?,?, 'teacher','actif',?,?)`,
  userId, email, hashPassword(oldPassword), 'Compte de récupération', timestamp, timestamp);
  const originalSession = createSession(userId);
  assert(originalSession.token);
  assert.equal(Number(get('SELECT COUNT(*) AS count FROM sessions WHERE user_id = ?', userId)?.count), 1);
  const baseline = await persistNow();
  assert.equal(baseline?.saved, true, 'la fixture distante doit être initialisée avant les tests');

  // Si l’empreinte du lien ne peut pas être publiée, aucun lien ne doit sortir.
  remote.failSnapshotWrites = true;
  const deliveriesBeforeUnavailableSnapshot = emailDeliveries.length;
  const recoveriesBeforeUnavailableSnapshot = remote.recoveryRequests.length;
  const unavailableSnapshot = await call('/api/auth/forgot', { email });
  remote.failSnapshotWrites = false;
  assert.equal(unavailableSnapshot.status, 503, unavailableSnapshot.raw);
  assert.equal(unavailableSnapshot.json.code, 'PERSISTANCE_NON_CONFIRMEE');
  assert.equal(unavailableSnapshot.json.resetPath, undefined,
    'ne pas révéler un lien dont le jeton n’est pas durable');
  assert.equal(emailDeliveries.length, deliveriesBeforeUnavailableSnapshot,
    'ne pas envoyer le lien local quand son empreinte n’a pas été sauvegardée');
  assert.equal(remote.recoveryRequests.length, recoveriesBeforeUnavailableSnapshot,
    'ne pas créer un lien Supabase parallèle si l’état local ne peut pas être publié');
  assert.notEqual(get('SELECT used_at FROM password_resets WHERE user_id = ? ORDER BY created_at DESC LIMIT 1', userId)?.used_at, null,
    'la demande non persistée doit être invalidée');
  assert.equal((await persistNow())?.saved, true, 'l’état de la demande échouée doit pouvoir être resynchronisé ensuite');

  // Un deuxième lien invalide le premier; les secrets ne restent ni en base ni
  // dans l'outbox. Un même mot de passe est refusé sans consommer le lien.
  const firstForgot = await call('/api/auth/forgot', { email });
  assert.equal(firstForgot.status, 200, firstForgot.raw);
  assert.equal(firstForgot.json.channels.mail, true);
  assert.equal(firstForgot.json.channels.supabase, false,
    'ne pas envoyer simultanément le message Supabase générique quand le courriel de marque est livré');
  assert.equal(remote.recoveryRequests.length, recoveriesBeforeUnavailableSnapshot,
    'le lien Supabase doit rester un secours si la livraison de marque échoue');
  const token1 = new URL(firstForgot.json.resetPath, base).searchParams.get('token');
  assert.match(token1 ?? '', /^[A-Za-z0-9_-]{40,}$/);
  const row1 = get('SELECT * FROM password_resets WHERE user_id = ? ORDER BY created_at DESC LIMIT 1', userId);
  assert.equal(row1?.token, digestPasswordResetToken(token1), 'seule l’empreinte du lien local doit être stockée');
  assert.notEqual(row1?.token, token1);
  const resetDelivery = [...emailDeliveries].reverse().find((message) => message.to === email && /réinitialisation/i.test(message.subject));
  assert(resetDelivery?.html?.includes(`https://www.schoolnetacademy.com/reinitialiser?token=${token1}`),
    'le lien e-mail local de réinitialisation doit pointer vers schoolnetacademy.com');
  assert(resetDelivery?.html?.includes('Sécurisons votre compte')
    && resetDelivery?.html?.includes('Un lien privé, à usage unique')
    && resetDelivery?.html?.includes('Créer mon nouveau mot de passe'),
  'le courriel préféré doit présenter un gabarit de marque soigné avec un bouton clair');
  assert(!/vercel\.app/i.test(String(resetDelivery?.html ?? '')),
    'aucun lien de réinitialisation ne doit encore pointer vers Vercel');
  const resetMail = get(`SELECT status, html, text_body FROM email_outbox
    WHERE to_email = ? AND kind = 'reinitialisation' ORDER BY created_at DESC LIMIT 1`, email);
  assert.equal(resetMail?.status, 'envoye');
  assert.equal(resetMail?.html, null, 'le lien de récupération ne doit pas rester dans le journal');
  assert.equal(resetMail?.text_body, null, 'le lien de récupération ne doit pas rester en texte brut');
  assert(emailDeliveries.some((message) => message.to === email && /réinitialisation/i.test(message.subject)),
    'le relais simulé doit accepter le message local de récupération');

  const samePassword = await call('/api/auth/reset', { token: token1, password: oldPassword });
  assert.equal(samePassword.status, 400, samePassword.raw);
  assert.equal(get('SELECT used_at FROM password_resets WHERE token = ?', digestPasswordResetToken(token1))?.used_at, null,
    'un mot de passe inchangé ne doit pas consommer le lien');
  assert.equal(Number(get('SELECT COUNT(*) AS count FROM sessions WHERE user_id = ?', userId)?.count), 1,
    'un refus de validation ne doit pas révoquer la session avant le changement');

  const secondForgot = await call('/api/auth/forgot', { email });
  assert.equal(secondForgot.status, 200, secondForgot.raw);
  const token2 = new URL(secondForgot.json.resetPath, base).searchParams.get('token');
  assert(token2 && token2 !== token1);
  assert(get('SELECT used_at FROM password_resets WHERE token = ?', digestPasswordResetToken(token1))?.used_at,
    'le lien précédent doit être invalidé à la demande du nouveau');
  const staleReset = await call('/api/auth/reset', { token: token1, password: 'StaleResetPass2026!' });
  assert.equal(staleReset.status, 400, 'un ancien lien ne doit pas pouvoir changer le mot de passe');

  const newPassword = 'RecoveredPassword2026!';
  const reset = await call('/api/auth/reset', { token: token2, password: newPassword });
  assert.equal(reset.status, 200, reset.raw);
  assert.equal(verifyPassword(newPassword, get('SELECT password_hash FROM users WHERE id = ?', userId)?.password_hash), true);
  assert.equal(Number(get('SELECT COUNT(*) AS count FROM sessions WHERE user_id = ?', userId)?.count), 0,
    'la réinitialisation doit invalider les sessions existantes');
  assert.equal(get('SELECT used_at FROM password_resets WHERE token = ?', digestPasswordResetToken(token2))?.used_at != null, true);
  const replay = await call('/api/auth/reset', { token: token2, password: 'AnotherResetPass2026!' });
  assert.equal(replay.status, 400, 'un lien ne doit fonctionner qu’une seule fois');

  // Vérification de l'accès retrouvé : après la réinitialisation, le nouveau
  // mot de passe ouvre directement une session, sans code e-mail de connexion.
  const connectionMailCount = emailDeliveries.filter((message) => message.to === email
    && /code de connexion/i.test(message.subject)).length;
  const login = await call('/api/auth/login', { email, password: newPassword });
  assert.equal(login.status, 200, login.raw);
  assert.equal(login.json.emailCodeRequired, undefined);
  assert.equal(login.json.user.email, email);
  const loginSession = login.cookies.find((value) => value.startsWith('sna_session='));
  assert(loginSession, 'la session doit être émise immédiatement après le mot de passe');
  assert.equal(emailDeliveries.filter((message) => message.to === email
    && /code de connexion/i.test(message.subject)).length, connectionMailCount,
  'aucun code e-mail ne doit être envoyé à la connexion');
  const authenticated = await actualFetch(`${base}/api/auth/me`, { headers: { Cookie: loginSession.split(';')[0] } });
  assert.equal(authenticated.status, 200, await authenticated.text());

  // Si le fournisseur de marque échoue, conserver le parcours de secours Supabase.
  const recoveriesBeforeFallback = remote.recoveryRequests.length;
  relayFailureStatus = 503;
  const fallbackForgot = await call('/api/auth/forgot', { email });
  relayFailureStatus = 0;
  assert.equal(fallbackForgot.status, 200, fallbackForgot.raw);
  assert.equal(fallbackForgot.json.channels.mail, false);
  assert.equal(fallbackForgot.json.channels.supabase, true);
  assert.equal(remote.recoveryRequests.length, recoveriesBeforeFallback + 1);
  assert.equal(remote.recoveryRedirects.at(-1), 'https://www.schoolnetacademy.com/reinitialiser',
    'le lien Supabase de secours doit demander la route de réinitialisation du domaine public');

  // La récupération Supabase exige un lien de type recovery, ne modifie jamais
  // la base locale si les deux écritures distantes échouent et reste à usage unique.
  const wrongType = await call('/api/auth/reset-supabase', {
    accessToken: 'recovery-token-wrong-type-000000000000', type: 'signup', password: 'SupabasePassword2026!',
  });
  assert.equal(wrongType.status, 400);
  const currentPassword = newPassword;
  const sameSupabasePassword = await call('/api/auth/reset-supabase', {
    accessToken: 'recovery-token-same-password-000000000000', type: 'recovery', password: currentPassword,
  });
  assert.equal(sameSupabasePassword.status, 400);

  const retryableToken = 'recovery-token-retryable-000000000000';
  const remoteFailurePassword = 'RemoteFailurePass2026!';
  remote.tokenUpdateSucceeds = false;
  remote.adminUpdateSucceeds = false;
  const remoteFailure = await call('/api/auth/reset-supabase', {
    accessToken: retryableToken, type: 'recovery', password: remoteFailurePassword,
  });
  assert.equal(remoteFailure.status, 503, remoteFailure.raw);
  assert.equal(verifyPassword(remoteFailurePassword, get('SELECT password_hash FROM users WHERE id = ?', userId)?.password_hash), false,
    'un échec Supabase ne doit pas écraser le mot de passe local');
  assert.equal(get('SELECT token FROM password_resets WHERE token = ?', digestPasswordResetToken(retryableToken)), null,
    'un échec distant doit libérer la réservation pour pouvoir réessayer');

  remote.adminUpdateSucceeds = true;
  const beforeFallbackAdmin = remote.adminUpdates.length;
  const fallbackResetPassword = 'SupabaseFallbackPass2026!';
  const fallbackReset = await call('/api/auth/reset-supabase', {
    accessToken: retryableToken, type: 'recovery', password: fallbackResetPassword,
  });
  assert.equal(fallbackReset.status, 200, fallbackReset.raw);
  assert.equal(remote.adminUpdates.length, beforeFallbackAdmin + 1,
    'l’API admin ne doit être appelée qu’en secours si la mise à jour avec jeton échoue');
  assert.equal(verifyPassword(fallbackResetPassword, get('SELECT password_hash FROM users WHERE id = ?', userId)?.password_hash), true);
  const supabaseReplay = await call('/api/auth/reset-supabase', {
    accessToken: retryableToken, type: 'recovery', password: 'SupabaseReplayPass2026!',
  });
  assert.equal(supabaseReplay.status, 400, 'un jeton de récupération Supabase ne doit pas être réutilisé');

  const directToken = 'recovery-token-direct-success-000000000000';
  const activeSession = createSession(userId);
  assert(activeSession.token);
  await persistNow();
  remote.tokenUpdateSucceeds = true;
  remote.adminUpdateSucceeds = false;
  const beforeDirectAdmin = remote.adminUpdates.length;
  const beforeSnapshotWrites = remote.snapshotWrites;
  const directResetPassword = 'SupabaseDirectPass2026!';
  const directReset = await call('/api/auth/reset-supabase', {
    accessToken: directToken, type: 'recovery', password: directResetPassword,
  });
  assert.equal(directReset.status, 200, directReset.raw);
  assert.equal(remote.adminUpdates.length, beforeDirectAdmin,
    'une mise à jour réussie avec le lien n’a pas besoin de l’API admin');
  assert.equal(verifyPassword(directResetPassword, get('SELECT password_hash FROM users WHERE id = ?', userId)?.password_hash), true);
  assert.equal(Number(get('SELECT COUNT(*) AS count FROM sessions WHERE user_id = ?', userId)?.count), 0,
    'la réinitialisation Supabase doit aussi invalider les sessions locales');
  assert(remote.snapshotWrites > beforeSnapshotWrites,
    'le changement de mot de passe doit être publié dans la persistance avant la réponse');

  console.log('Mot de passe : lien local haché, remplacement/usage unique, sessions révoquées, connexion rétablie, jeton Supabase et persistance vérifiés (services simulés).');
} finally {
  globalThis.fetch = actualFetch;
  if (appServer) await new Promise((resolve) => appServer.close(resolve));
  await new Promise((resolve) => relay.close(resolve));
  fs.rmSync(tempDir, { recursive: true, force: true });
}
