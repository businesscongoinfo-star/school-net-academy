#!/usr/bin/env node
// OAuth Google simulé : les identités non liées ne créent plus de compte.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const signupPage = fs.readFileSync(new URL('../web/src/pages/Signup.tsx', import.meta.url), 'utf8');
assert.doesNotMatch(signupPage, /Créer avec Google|googleSignup|google-signup|social=google/i,
  'la page d’inscription ne doit plus proposer le parcours Google');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-google-oauth-test-'));
process.env.DB_FILE = path.join(dir, 'test.db');
process.env.SESSION_SECRET = 'test-google-oauth-secret-only-local';
process.env.GOOGLE_CLIENT_ID = 'local-test-client';
process.env.GOOGLE_CLIENT_SECRET = 'local-test-secret';
process.env.NODE_ENV = 'test';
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
    const profiles = {
      unverified: { sub: 'unverified-subject', email: 'unverified@example.com', email_verified: false },
      existing: { sub: 'unlinked-subject', email: 'direction@schoolnet.academy', email_verified: true },
      new: { sub: 'new-unlinked-subject', email: 'new-google@example.com', email_verified: true },
      linked: { sub: 'google-subject-test', email: 'google-login-test@example.com', email_verified: true },
    };
    return Promise.resolve(Response.json({ ...profiles[code], name: 'Compte Test' }));
  }
  return actualFetch(url, options);
};

const { app, ready } = await import('../server/app.js');
const { run } = await import('../server/db.js');
const { generateSecret } = await import('../server/totp.js');
await ready;
const server = await new Promise((resolve) => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
const base = `http://127.0.0.1:${server.address().port}`;
process.env.APP_URL = base;
const call = (url, opts = {}) => actualFetch(base + url, { redirect: 'manual', ...opts });
const firstCookie = (r, name) => r.headers.getSetCookie().find((v) => v.startsWith(name + '='))?.split(';')[0];

async function oauth(code) {
  const start = await call('/api/auth/oauth/google', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(start.status, 200);
  const data = await start.json();
  const state = new URL(data.url).searchParams.get('state');
  const cookie = firstCookie(start, 'sna_oauth');
  assert.ok(cookie);
  return call(`/api/auth/oauth/google/callback?code=${code}&state=${state}`, { headers: { Cookie: cookie } });
}

try {
  const invalidState = await call('/api/auth/oauth/google/callback?code=new&state=wrong', {
    headers: { Cookie: 'sna_oauth=other' },
  });
  assert.equal(invalidState.status, 400, 'état OAuth invalide');
  assert.equal((await oauth('unverified')).status, 502, 'e-mail Google non vérifié');

  const existingEmail = await oauth('existing');
  assert.equal(existingEmail.status, 403, 'rattachement par e-mail interdit');
  assert.match(await existingEmail.text(), /Un compte existe déjà avec cette adresse/);

  const unlinked = await oauth('new');
  assert.equal(unlinked.status, 403, 'une identité Google inconnue ne doit plus créer de compte');
  const unlinkedPage = await unlinked.text();
  assert.match(unlinkedPage, /création de compte par Google n’est plus disponible/);
  assert.match(unlinkedPage, /href="\/inscription"/, 'le parcours classique reste accessible');
  assert.equal(firstCookie(unlinked, 'sna_google_signup'), undefined, 'aucune preuve d’inscription Google ne doit être émise');
  assert.equal((await call('/api/auth/google-signup')).status, 404, 'l’endpoint de profil Google d’inscription est supprimé');

  const signupData = {
    schoolName: 'École test classique', kind: 'ecole', institutionType: 'garderie', country: 'Congo',
    countryCode: 'CG', currency: 'XAF', adminName: 'Compte Test', email: 'google-login-test@example.com',
    password: 'MotDePasseTest2026!', plan: 'pro',
  };
  const created = await call('/api/platform/signup', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(signupData),
  });
  assert.equal(created.status, 201, await created.clone().text());
  const result = await created.json();
  assert.equal(result.user.email, signupData.email, 'le parcours classique conserve son adresse e-mail');
  assert.equal(result.user.tenant.kind, 'ecole', '`kind` conserve sa valeur technique');
  assert.equal(result.user.tenant.institutionType, 'garderie', 'la catégorie descriptive est conservée');
  run('INSERT INTO google_identities (subject, user_id, created_at) VALUES (?, ?, ?)',
    'google-subject-test', result.user.id, new Date().toISOString());

  const login = await oauth('linked');
  assert.equal(login.status, 302);
  assert.equal(login.headers.get('location'), `${base}/app`);
  assert.ok(firstCookie(login, 'sna_session'), 'un compte Google déjà lié peut toujours se connecter');
  assert.equal((await call('/api/auth/me', { headers: { Cookie: firstCookie(login, 'sna_session') } })).status, 200);

  const mfaSecret = generateSecret();
  run('UPDATE users SET mfa_enabled = 1, mfa_secret = ? WHERE id = ?', mfaSecret, result.user.id);
  const mfaLogin = await oauth('linked');
  assert.equal(mfaLogin.status, 302);
  assert.equal(new URL(mfaLogin.headers.get('location')).pathname
    + new URL(mfaLogin.headers.get('location')).search, '/connexion?verification=totp');
  assert.ok(firstCookie(mfaLogin, 'sna_mfa_login'), 'OAuth conserve une étape TOTP distincte');
  assert.equal(firstCookie(mfaLogin, 'sna_session'), undefined, 'la session ne doit pas être ouverte avant le TOTP');
  const mfaPending = await call('/api/auth/mfa/pending', { headers: { Cookie: firstCookie(mfaLogin, 'sna_mfa_login') } });
  assert.equal(mfaPending.status, 200, 'le ticket TOTP OAuth doit pouvoir être repris après redirection');
  const mfaPendingBody = await mfaPending.json();
  assert.equal(mfaPendingBody.ticket.length > 10, true);

  run("UPDATE users SET mfa_enabled = 0, mfa_secret = NULL, status = 'suspendu' WHERE id = ?", result.user.id);
  assert.equal((await oauth('linked')).status, 403, 'compte suspendu');
  console.log('OAuth Google : création désactivée, inscription classique et connexion des identités déjà liées OK.');
} finally {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
}
