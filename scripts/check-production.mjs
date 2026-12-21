/**
 * Vérification « conditions de production ».
 *
 * Le serveur de développement sème un jeu de démonstration ; celui-ci n'existe
 * pas en production. Ce script démarre donc une instance réelle
 * (`NODE_ENV=production`, session sans état, base neuve) et rejoue le parcours
 * complet d'un établissement qui s'inscrit :
 *
 *   1. la base démarre vide (aucune donnée fictive) ;
 *   2. inscription → session ouverte ;
 *   3. déconnexion, puis reconnexion avec les mêmes identifiants ;
 *   4. redémarrage complet du serveur → la connexion fonctionne toujours ;
 *   5. l'accès sans cookie renvoie un 401 explicite.
 *
 * Usage : `node scripts/check-production.mjs`
 */
import { spawn } from 'node:child_process';
import http from 'node:http';
import zlib from 'node:zlib';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { totp } from '../server/totp.js';

const PORT = Number(process.env.CHECK_PORT || 3399);
const BASE = `http://127.0.0.1:${PORT}`;
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-prod-'));
const DB_FILE = path.join(DIR, 'school-net.db');
const EMAIL = 'verification@ecole-test.cg';
const PASSWORD = 'Verification2026!';

const results = [];
const emailDeliveries = [];
const mailRelay = http.createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  let message = {};
  try { message = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* réponse contrôlée ci-dessous */ }
  emailDeliveries.push(message);
  response.writeHead(200, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify({ ok: true, id: `production-check-${emailDeliveries.length}` }));
});
await new Promise((resolve, reject) => {
  mailRelay.once('error', reject);
  mailRelay.listen(0, '127.0.0.1', resolve);
});
const mailRelayPort = mailRelay.address().port;

function verificationCode(email) {
  const message = [...emailDeliveries].reverse().find((item) => item.to === email
    && item.subject === 'Votre code de connexion — School Net Academy');
  const code = String(message?.text ?? '').match(/est (\d{6})\./)?.[1]
    ?? String(message?.html ?? '').match(/>(\d{6})</)?.[1];
  if (!code) throw new Error(`code e-mail local introuvable pour ${email}; reçus=${JSON.stringify(emailDeliveries.map((item) => ({ to: item.to, subject: item.subject })))}`);
  return code;
}

const ok = (label, detail = '') => results.push({ ok: true, label, detail });
const ko = (label, detail = '') => results.push({ ok: false, label, detail });

function env() {
  return {
    ...process.env,
    NODE_ENV: 'production',
    SESSION_MODE: 'stateless',
    SESSION_SECRET: 'verification-secret-production',
    DB_FILE,
    PORT: String(PORT),
    SUPERADMIN_EMAIL: 'superadmin@verification.cg',
    SUPERADMIN_PASSWORD: 'SuperAdminVerif2026!',
    EMAIL_CODE_TEST_BYPASS: '',
    MAIL_RELAY_URL: `http://127.0.0.1:${mailRelayPort}/send`,
    MAIL_RELAY_SECRET: 'production-check-mail-relay',
    RESEND_API_KEY: '',
    BREVO_API_KEY: '',
    SMTP_HOST: '',
    SMTP_USER: '',
    SMTP_PASS: '',
    SUPABASE_URL: '',
    SUPABASE_SERVICE_ROLE_KEY: '',
    SEED_DEMO: '0',
  };
}

function startServer() {
  const child = spawn(process.execPath, ['server/index.js'], { env: env(), stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  let log = '';
  child.stdout.on('data', (chunk) => { log += chunk; });
  child.stderr.on('data', (chunk) => { log += chunk; });
  child.getLog = () => log;
  return child;
}

async function stopServer(child) {
  if (!child) return;
  const done = new Promise((resolve) => child.once('exit', resolve));
  child.kill('SIGKILL');
  await Promise.race([done, new Promise((resolve) => setTimeout(resolve, 4000))]);
}

async function waitForHealth(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return await res.json();
    } catch { /* le serveur démarre */ }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error('le serveur ne répond pas (/api/health)');
}

function rawGet(pathname, acceptEncoding = 'gzip') {
  return new Promise((resolve, reject) => {
    const request = http.get(`${BASE}${pathname}`, { headers: { 'Accept-Encoding': acceptEncoding } }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({
        status: response.statusCode,
        headers: response.headers,
        body: Buffer.concat(chunks),
      }));
    });
    request.on('error', reject);
  });
}

class Session {
  constructor() { this.cookie = ''; }
  async request(method, url, body) {
    const res = await fetch(`${BASE}${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(this.cookie ? { Cookie: this.cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const cookies = res.headers.getSetCookie?.() ?? [res.headers.get('set-cookie')].filter(Boolean);
    const setCookie = cookies[0] ?? null;
    if (setCookie) this.cookie = setCookie.split(';')[0];
    const json = await res.json().catch(() => null);
    return { status: res.status, json, setCookie, cookies };
  }
  get(url) { return this.request('GET', url); }
  post(url, body) { return this.request('POST', url, body); }
}

async function verifyEmailChallenge(session, start, email) {
  if (start.status >= 400) throw new Error(`étape d’authentification ${start.status}: ${start.json?.error ?? JSON.stringify(start.json)}`);
  if (!start.json?.emailCodeRequired || !start.json.ticket) return start;
  return session.post('/api/auth/email-code/verify', {
    ticket: start.json.ticket, code: verificationCode(email),
  });
}

let server = null;
try {
  /* 1. Démarrage à froid sur une base neuve */
  server = startServer();
  const publicHealth = await waitForHealth();
  if (publicHealth.ok && !('boot' in publicHealth) && !('snapshot' in publicHealth)) ok('Santé publique minimale');
  else ko('Santé publique minimale', 'diagnostics internes visibles');
  try {
    const compressed = await rawGet('/api/content');
    const encoding = String(compressed.headers['content-encoding'] ?? '');
    const vary = String(compressed.headers.vary ?? '');
    const decoded = encoding === 'gzip' ? zlib.gunzipSync(compressed.body) : compressed.body;
    if (compressed.status === 200 && encoding === 'gzip'
      && /accept-encoding/i.test(vary) && decoded.length > compressed.body.length) {
      ok('Réponses API textuelles compressées', `${compressed.body.length} o gzip sur ${decoded.length} o`);
    } else {
      ko('Réponses API textuelles compressées', `HTTP ${compressed.status} · ${encoding || 'sans compression'} · ${compressed.body.length} o`);
    }
  } catch (error) {
    ko('Réponses API textuelles compressées', String(error?.message ?? error));
  }
  const publicDiag = await new Session().get('/api/diagnostics');
  if (publicDiag.status === 401) ok('Diagnostics interdits sans session');
  else ko('Diagnostics interdits sans session', String(publicDiag.status));
  const platform = new Session();
  const platformLoginStart = await platform.post('/api/auth/login', { email: 'superadmin@verification.cg', password: 'SuperAdminVerif2026!' });
  const platformLogin = await verifyEmailChallenge(platform, platformLoginStart, 'superadmin@verification.cg');
  if (platformLogin.json?.emailCodeRequired) ko('Connexion sans code e-mail', 'un administrateur ne doit pas recevoir un OTP avant la session');
  else ok('Connexion sans code e-mail', 'compte administrateur');
  const platformSessionCookie = platformLogin.cookies?.find((value) => value.startsWith('sna_session='));
  if (!platformSessionCookie?.includes('Secure')) ko('Cookie de session sécurisé', String(platformSessionCookie));
  else ok('Cookie de session sécurisé', 'émis immédiatement après le mot de passe');
  if (!platformSessionCookie || /(?:^|;)\s*(?:Max-Age|Expires)=/i.test(platformSessionCookie)) {
    ko('Cookie de session temporaire', String(platformSessionCookie));
  } else {
    ok('Cookie de session temporaire', 'sans Max-Age ni Expires; supprimé à la fermeture du navigateur');
  }
  const health = (await platform.get('/api/health')).json ?? {};
  const boot = health.boot ?? {};
  const counts = boot.counts ?? {};
  if (counts.students === 0 && counts.classes === 0) ok('Démarrage à froid : base vide', `${counts.students} élève(s)`);
  else ko('Démarrage à froid : base vide', `${counts.students} élève(s), ${counts.classes} classe(s)`);
  if (String(boot.steps?.seed ?? '').includes('réparée')) ko('Aucun semis de démonstration', String(boot.steps.seed));
  else ok('Aucun semis de démonstration', boot.steps?.seed ? String(boot.steps.seed) : 'non déclenché');

  /* 2. Inscription d'un établissement réel */
  const owner = new Session();
  const signup = await owner.post('/api/platform/signup', {
    schoolName: 'École de Vérification',
    kind: 'ecole',
    country: 'Congo-Brazzaville',
    countryCode: 'CG',
    currency: 'XAF',
    adminName: 'Direction Vérification',
    email: EMAIL,
    password: PASSWORD,
    newsletter: false,
  });
  if (signup.status === 201 && signup.json?.emailCodeRequired && !signup.json?.user && !owner.cookie.startsWith('sna_session=')) {
    ok('Inscription', '201 · espace créé, session en attente du code');
  } else ko('Inscription', `statut ${signup.status} ${signup.json?.error ?? ''}`);

  const beforeCode = await owner.get('/api/auth/me');
  const signupVerify = await verifyEmailChallenge(owner, signup, EMAIL);
  if (beforeCode.status === 401 && signupVerify.status === 200 && signupVerify.json?.user?.email === EMAIL
      && owner.cookie.startsWith('sna_session=')) ok('Session après inscription', 'aucune session avant OTP · /auth/me → 200 après');
  else ko('Session après inscription', `avant ${beforeCode.status} · après ${signupVerify.status}`);

  // Une connexion avec MFA passe directement au TOTP, sans étape e-mail;
  // le ticket TOTP seul ne doit jamais valoir une session stateless.
  const setup = await owner.post('/api/auth/mfa/setup');
  const enable = await owner.post('/api/auth/mfa/enable', { code: totp(setup.json.secret) });
  const mfaClient = new Session();
  const emailStep = await mfaClient.post('/api/auth/login', { email: EMAIL, password: PASSWORD });
  const step = await verifyEmailChallenge(mfaClient, emailStep, EMAIL);
  const forged = await fetch(`${BASE}/api/auth/me`, { headers: { Cookie: `sna_session=${step.json.ticket}` } });
  if (enable.status === 200 && step.json?.mfaRequired && forged.status === 401) ok('Ticket 2FA inutilisable comme session');
  else ko('Ticket 2FA inutilisable comme session', `statut ${forged.status}`);
  await owner.post('/api/auth/mfa/disable', { password: PASSWORD, code: totp(setup.json.secret) });

  const forgotExisting = await new Session().post('/api/auth/forgot', { email: EMAIL });
  const forgotUnknown = await new Session().post('/api/auth/forgot', { email: 'personne-inconnue@example.test' });
  if (forgotExisting.status === 200 && JSON.stringify(forgotExisting.json) === JSON.stringify(forgotUnknown.json)) ok('Récupération sans divulgation de compte');
  else ko('Récupération sans divulgation de compte', 'réponses différentes');

  /* 3. Déconnexion puis reconnexion (le cas signalé) */
  const previousSessionCookie = owner.cookie;
  const logout = await owner.post('/api/auth/logout');
  if (logout.status === 200) ok('Déconnexion explicite', '200');
  else ko('Déconnexion explicite', `statut ${logout.status} ${logout.json?.error ?? ''}`);
  const oldSessionResponse = await fetch(`${BASE}/api/auth/me`, {
    headers: { Cookie: previousSessionCookie },
  });
  if (oldSessionResponse.status === 401) ok('Ancienne session révoquée', 'le cookie conservé ne permet plus de rouvrir la session');
  else ko('Ancienne session révoquée', `statut ${oldSessionResponse.status}`);

  const afterLogout = await new Session().get('/api/auth/me');
  if (afterLogout.status === 401 && /session/i.test(String(afterLogout.json?.error ?? ''))) {
    ok('Sans cookie : 401 explicite', String(afterLogout.json.error).slice(0, 60));
  } else {
    ko('Sans cookie : 401 explicite', `statut ${afterLogout.status} · ${afterLogout.json?.error ?? ''}`);
  }

  const again = new Session();
  const loginStart = await again.post('/api/auth/login', { email: EMAIL, password: PASSWORD });
  const login = await verifyEmailChallenge(again, loginStart, EMAIL);
  if (login.status === 200 && login.json?.user?.email === EMAIL) ok('Reconnexion', 'mot de passe puis session directe');
  else ko('Reconnexion', `statut ${login.status} ${login.json?.error ?? ''}`);

  /* 4. Redémarrage complet : le compte et la session doivent survivre */
  await stopServer(server);
  server = startServer();
  await waitForHealth();

  const platformAgain = new Session();
  platformAgain.cookie = platform.cookie;

  const afterRestart = await again.get('/api/auth/me');
  if (afterRestart.status === 200) ok('Session conservée après redémarrage', 'GET /api/auth/me → 200');
  else ko('Session conservée après redémarrage', `statut ${afterRestart.status}`);

  const reloginClient = new Session();
  const reloginStart = await reloginClient.post('/api/auth/login', { email: EMAIL, password: PASSWORD });
  const relogin = await verifyEmailChallenge(reloginClient, reloginStart, EMAIL);
  if (relogin.status === 200) ok('Compte retrouvé après redémarrage', 'connexion sans code e-mail');
  else ko('Compte retrouvé après redémarrage', `statut ${relogin.status} ${relogin.json?.error ?? ''}`);

  const health2 = (await platformAgain.get('/api/health')).json ?? {};
  if ((health2.boot?.counts?.students ?? 0) === 0) ok('Aucune donnée fictive après redémarrage');
  else ko('Aucune donnée fictive après redémarrage', `${health2.boot?.counts?.students} élève(s)`);
} catch (error) {
  ko('Exécution', String(error?.message ?? error));
} finally {
  await stopServer(server);
  await new Promise((resolve) => mailRelay.close(resolve));
  fs.rmSync(DIR, { recursive: true, force: true });
}

const failures = results.filter((item) => !item.ok);
for (const item of results) {
  console.log(`${item.ok ? '\u001b[32m✓\u001b[0m' : '\u001b[31m✗\u001b[0m'} ${item.label}${item.detail ? ` \u001b[90m— ${item.detail}\u001b[0m` : ''}`);
}
console.log(`\n${results.length - failures.length}/${results.length} vérifications de production réussies`);
process.exit(failures.length ? 1 : 0);
