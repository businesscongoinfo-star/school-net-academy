#!/usr/bin/env node
// Test local avec Google simulé. Aucun appel Google et aucun envoi réel.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-google-test-'));
process.env.DB_FILE = path.join(dir, 'test.db');
process.env.SESSION_SECRET = 'test-google-signup-secret-only-local';
process.env.GOOGLE_CLIENT_ID = 'local-test-client';
process.env.GOOGLE_CLIENT_SECRET = 'local-test-secret';
process.env.NODE_ENV = 'test';
// Ce script conserve les assertions de création Google historiques; le flux OTP
// et l'ouverture de session après code sont exercés par check-email-verification.
process.env.EMAIL_CODE_TEST_BYPASS = '1';
process.env.SUPABASE_URL = '';
process.env.SUPABASE_SERVICE_ROLE_KEY = '';
process.env.APP_URL = 'http://127.0.0.1:3318';
const actualFetch = globalThis.fetch;
globalThis.fetch = (url, options = {}) => {
  const target = String(url);
  if (target === 'https://oauth2.googleapis.com/token') {
    const code = new URLSearchParams(options.body).get('code');
    return Promise.resolve(Response.json({ access_token: code }));
  }
  if (target === 'https://www.googleapis.com/oauth2/v3/userinfo') {
    const code = options.headers.Authorization.replace('Bearer ', '');
    return Promise.resolve(Response.json(code === 'unverified'
      ? { sub: 'not-verified', email: 'unverified@example.com', email_verified: false }
      : code === 'existing'
        ? { sub: 'other-subject', email: 'direction@schoolnet.academy', email_verified: true }
        : { sub: 'google-subject-test', email: 'google-signup-test@example.com', email_verified: true, name: 'Compte Test' }));
  }
  return actualFetch(url, options);
};
const { app, ready } = await import('../server/app.js');
const { run } = await import('../server/db.js');
const { generateSecret } = await import('../server/totp.js');
await ready;
const server = await new Promise((resolve) => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
const base = `http://127.0.0.1:${server.address().port}`;
const call = (url, opts = {}) => actualFetch(base + url, { redirect: 'manual', ...opts });
const firstCookie = (r, name) => r.headers.getSetCookie().find((v) => v.startsWith(name + '='))?.split(';')[0];
async function oauth(code) {
  const start = await call('/api/auth/oauth/google', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(start.status, 200);
  const data = await start.json();
  const state = new URL(data.url).searchParams.get('state');
  const cookie = firstCookie(start, 'sna_oauth');
  const callback = await call(`/api/auth/oauth/google/callback?code=${code}&state=${state}`, { headers: { Cookie: cookie } });
  return callback;
}
const signupData = { schoolName: 'École test Google', kind: 'ecole', institutionType: 'garderie', country: 'Congo', countryCode: 'CG', currency: 'XAF', adminName: 'Compte Test', email: 'intrus@example.com', password: 'MotDePasseTest2026!', googleSignup: true, accepted: true, plan: 'pro' };
async function signup(cookie, data = signupData) { return call('/api/platform/signup', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(data) }); }
try {
  assert.equal((await signup('')).status, 400, 'inscription sans preuve');
  assert.equal((await call('/api/auth/oauth/google/callback?code=new&state=wrong', { headers: { Cookie: 'sna_oauth=other' } })).status, 400, 'état OAuth invalide');
  assert.equal((await oauth('unverified')).status, 502, 'email Google non vérifié');
  assert.equal((await oauth('existing')).status, 403, 'rattachement par e-mail interdit');
  const callback = await oauth('new');
  assert.equal(callback.status, 302);
  assert.equal(callback.headers.get('location'), '/inscription?social=google');
  const cookie = firstCookie(callback, 'sna_google_signup');
  assert.ok(cookie);
  assert.equal((await signup(cookie + 'x')).status, 400, 'preuve modifiée');
  const body = Buffer.from(JSON.stringify({ sub: 'expired', email: 'expired@example.com', exp: Date.now() - 1000 })).toString('base64url');
  const mac = crypto.createHmac('sha256', process.env.SESSION_SECRET).update(`google-signup:${body}`).digest('base64url');
  assert.equal((await signup(`sna_google_signup=${body}.${mac}`)).status, 400, 'preuve expirée');
  assert.equal((await signup(cookie, { ...signupData, accepted: false })).status, 400, 'consentement requis');
  const created = await signup(cookie);
  assert.equal(created.status, 201, await created.clone().text());
  const result = await created.json();
  assert.equal(result.user.email, 'google-signup-test@example.com', 'adresse issue de Google, pas du formulaire');
  assert.equal(result.user.tenant.kind, 'ecole', '`kind` conserve sa valeur technique');
  assert.equal(result.user.tenant.institutionType, 'garderie', 'la catégorie descriptive est enregistrée séparément');
  const directoryResponse = await call('/api/public/schools?institutionType=garderie');
  assert.equal(directoryResponse.status, 200);
  const directory = await directoryResponse.json();
  assert(directory.items.some((school) => school.id === result.user.tenant.id && school.institutionType === 'garderie'),
    'la catégorie descriptive est publiée dans l’annuaire et son filtre');
  const session = firstCookie(created, 'sna_session');
  assert.ok(session);
  assert.equal((await call('/api/auth/me', { headers: { Cookie: session } })).status, 200);
  assert.equal((await signup(cookie)).status, 400, 'réutilisation');
  const login = await oauth('new');
  assert.equal(login.status, 302);
  assert.ok(firstCookie(login, 'sna_session'), 'connexion avec sujet lié');
  const mfaSecret = generateSecret();
  run('UPDATE users SET mfa_enabled = 1, mfa_secret = ? WHERE id = ?', mfaSecret, result.user.id);
  const mfaLogin = await oauth('new');
  assert.equal(mfaLogin.status, 302);
  assert.equal(new URL(mfaLogin.headers.get('location'), base).pathname
    + new URL(mfaLogin.headers.get('location'), base).search, '/connexion?verification=totp');
  assert.ok(firstCookie(mfaLogin, 'sna_mfa_login'), 'OAuth conserve une étape TOTP distincte');
  assert.equal(firstCookie(mfaLogin, 'sna_session'), undefined, 'la session ne doit pas être ouverte avant le TOTP');
  const mfaPending = await call('/api/auth/mfa/pending', { headers: { Cookie: firstCookie(mfaLogin, 'sna_mfa_login') } });
  assert.equal(mfaPending.status, 200, 'le ticket TOTP OAuth doit pouvoir être repris après redirection');
  const mfaPendingBody = await mfaPending.json();
  assert.equal(mfaPendingBody.ticket.length > 10, true);
  run("UPDATE users SET mfa_enabled = 0, mfa_secret = NULL, status = 'suspendu' WHERE id = ?", result.user.id);
  assert.equal((await oauth('new')).status, 403, 'compte suspendu');
  console.log('Google simulé : preuve, expiration, consentement, création, identité liée, connexion directe et 2FA TOTP OK.');
} finally {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
}
