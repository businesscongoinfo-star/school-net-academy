#!/usr/bin/env node
/**
 * Portée des jetons signés (Lot sécurité) :
 *   1. Un jeton de code e-mail (OTP) renvoyé dans une réponse JSON ne doit JAMAIS
 *      être accepté comme cookie de session (`sna_session`).
 *   2. Le parcours normal de vérification e-mail (code reçu puis saisi) ouvre bien
 *      la session — le durcissement ne casse pas la confirmation d'inscription.
 *   3. Changer l'adresse e-mail du compte exige le mot de passe actuel.
 *   4. Changer le mot de passe révoque les sessions existantes (jeton volé invalidé).
 *
 * Base jetable, sans Supabase, relais e-mail local pour relire le code.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-token-scope-'));
const deliveries = [];
const relay = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  let data = {};
  try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* assert plus bas */ }
  if (req.method === 'POST') deliveries.push(data);
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: true, id: `local-${deliveries.length}` }));
});
await new Promise((resolve) => relay.listen(0, '127.0.0.1', resolve));
const relayPort = relay.address().port;

Object.assign(process.env, {
  NODE_ENV: 'test',
  EMAIL_CODE_TEST_BYPASS: '',
  DB_FILE: path.join(tempDir, 'token-scope.db'),
  DATA_DIR: tempDir,
  SEED_DEMO: '1',
  SESSION_MODE: 'stateless',
  SESSION_SECRET: 'token-scope-test-secret-only-000000',
  SUPERADMIN_EMAIL: 'superadmin@schoolnet.academy',
  SUPERADMIN_PASSWORD: 'demo1234',
  APP_URL: 'http://127.0.0.1',
  SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', SUPABASE_SECRET_KEY: '',
  SUPABASE_PUBLISHABLE_KEY: '', NEXT_PUBLIC_SUPABASE_URL: '', NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: '',
  RESEND_API_KEY: '', BREVO_API_KEY: '', SMTP_HOST: '', SMTP_USER: '', SMTP_PASS: '',
  MAIL_RELAY_URL: `http://127.0.0.1:${relayPort}/send`,
  MAIL_RELAY_SECRET: 'local-test-relay-secret',
  MAIL_PROVIDER: '', MONERAILS_API_KEY: '', MONERAILS_WEBHOOK_SECRET: '',
  SMS_PROVIDER: 'none', SMS_API_KEY: '', OPENAI_API_KEY: '',
});

function codeFor(email) {
  const message = [...deliveries].reverse().find((item) => item.to === email
    && String(item.subject ?? '').includes('code de connexion'));
  const code = String(message?.text ?? '').match(/est (\d{6})\./)?.[1]
    ?? String(message?.html ?? '').match(/>(\d{6})</)?.[1];
  if (!code) throw new Error(`aucun code e-mail local pour ${email}`);
  return code;
}

let appServer;
let failures = 0;
const ok = (name, detail = '') => console.log(`  \u2713 ${name}${detail ? ` \u2014 ${detail}` : ''}`);
const ko = (name, detail = '') => { failures += 1; console.log(`  \u2717 ${name}${detail ? ` \u2014 ${detail}` : ''}`); };

try {
  const { app, ready } = await import('../server/app.js');
  await ready;
  appServer = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  const base = `http://127.0.0.1:${appServer.address().port}`;

  const call = async (method, route, body, cookie = '') => {
    const res = await fetch(`${base}${route}`, {
      method,
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, json, setCookie: res.headers.getSetCookie?.() ?? [] };
  };
  const named = (cookies, name) => (cookies ?? []).find((c) => c.startsWith(`${name}=`))?.split(';')[0] ?? null;

  console.log('Portée des jetons de session');

  // 1. Un jeton OTP d'inscription ne doit pas ouvrir de session.
  const signup = await call('POST', '/api/platform/signup', {
    schoolName: 'École Jeton Test', country: 'Congo', countryCode: 'CG', currency: 'XAF',
    adminName: 'Dir Test', email: 'otp-signup@test.local', password: 'motdepasse9',
  });
  assert.equal(signup.status, 201, `signup -> ${signup.status}`);
  assert.ok(signup.json.emailCodeRequired && signup.json.ticket, 'le signup doit exiger un code e-mail');
  const otpAsSession = await call('GET', '/api/auth/me', null, `sna_session=${signup.json.ticket}`);
  otpAsSession.status === 401
    ? ok('jeton OTP d\u2019inscription refusé comme session', `/auth/me -> ${otpAsSession.status}`)
    : ko('jeton OTP d\u2019inscription accepté comme session', `/auth/me -> ${otpAsSession.status}`);
  const otpClasses = await call('GET', '/api/classes', null, `sna_session=${signup.json.ticket}`);
  otpClasses.status >= 400 ? ok('jeton OTP sans accès aux données', `/api/classes -> ${otpClasses.status}`)
    : ko('jeton OTP donne accès aux données', `/api/classes -> ${otpClasses.status}`);

  // 2. Le parcours normal (code saisi) ouvre bien la session.
  const code = codeFor('otp-signup@test.local');
  const verify = await call('POST', '/api/auth/email-code/verify', { ticket: signup.json.ticket, code });
  const session = named(verify.setCookie, 'sna_session');
  if (verify.status === 200 && session) {
    const me = await call('GET', '/api/auth/me', null, session);
    me.status === 200 ? ok('code e-mail valide ouvre la session', `/auth/me -> 200 (${me.json.user?.role})`)
      : ko('session ouverte invalide', `/auth/me -> ${me.status}`);
  } else {
    ko('le code e-mail valide n\u2019ouvre pas la session', `verify -> ${verify.status}`);
  }

  // 3. Un jeton OTP de /join (enseignant non approuvé) ne lit pas les données de l'école.
  const schools = await call('GET', '/api/public/schools');
  const demo = schools.json.items?.[0];
  if (demo) {
    const join = await call('POST', '/api/public/join', {
      schoolId: demo.id, role: 'teacher', name: 'Pirate Inconnu',
      email: 'otp-join@test.local', password: 'motdepasse9', subject: 'Maths', consent: true,
    });
    if (join.json.ticket) {
      const probe = await call('GET', '/api/students?limit=1', null, `sna_session=${join.json.ticket}`);
      probe.status >= 400 ? ok('jeton OTP de /join sans accès élèves', `/api/students -> ${probe.status}`)
        : ko('jeton OTP de /join lit les élèves', `/api/students -> ${probe.status}`);
    } else ok('join sans ticket exploitable', `statut ${join.status}`);
  }

  // 4. Changement d'e-mail du compte : mot de passe exigé.
  const login = await call('POST', '/api/auth/login', { email: 'direction@schoolnet.academy', password: 'demo1234' });
  const dirCookie = named(login.setCookie, 'sna_session');
  assert.ok(dirCookie, 'connexion direction');
  const noPwd = await call('PATCH', '/api/auth/profile', { email: 'detourne@test.local' }, dirCookie);
  noPwd.status >= 400 ? ok('changement d\u2019e-mail refusé sans mot de passe', `-> ${noPwd.status}`)
    : ko('changement d\u2019e-mail accepté sans mot de passe', `-> ${noPwd.status} (${noPwd.json.user?.email})`);
  const withName = await call('PATCH', '/api/auth/profile', { name: 'Direction Révisée' }, dirCookie);
  withName.status === 200 ? ok('changement de nom toujours possible sans mot de passe') : ko('changement de nom cassé', `-> ${withName.status}`);

  // 5. Changement de mot de passe : les autres sessions sont révoquées.
  const stolen = await call('POST', '/api/auth/login', { email: 'direction@schoolnet.academy', password: 'demo1234' });
  const stolenCookie = named(stolen.setCookie, 'sna_session');
  const pwd = await call('POST', '/api/auth/password', { currentPassword: 'demo1234', newPassword: 'nouveau-mdp-123' }, dirCookie);
  assert.equal(pwd.status, 200, `changement mdp -> ${pwd.status}`);
  const stolenAfter = await call('GET', '/api/auth/me', null, stolenCookie);
  stolenAfter.status === 401 ? ok('session concurrente révoquée après changement de mot de passe', `-> ${stolenAfter.status}`)
    : ko('session concurrente toujours valide après changement de mot de passe', `-> ${stolenAfter.status}`);

  console.log(failures ? `\n\u2717 ${failures} échec(s)` : '\n\u2713 Portée des jetons : tout est conforme');
} finally {
  appServer?.close();
  relay.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
}
process.exit(failures ? 1 : 0);
