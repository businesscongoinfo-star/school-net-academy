/**
 * Vérifie qu'un compte créé sur une instance survit **à travers les instances**
 * (deux fonctions serverless qui partagent le même instantané Supabase).
 *
 * C'est exactement le défaut constaté en production : l'inscription répondait
 * « créé », puis une autre instance publiait son état périmé et le compte
 * disparaissait → « identifiants incorrects » au bout de quelques minutes.
 *
 * Le test démarre :
 *   • un faux PostgREST (scripts/mock-supabase.mjs) ;
 *   • deux instances de l'application (A et B) partageant cet état ;
 *   • une troisième (C) après redémarrage, pour vérifier la durabilité réelle.
 *
 * Usage : node scripts/check-durability.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-durability-'));
const MOCK_PORT = 3610;
const SESSION_SECRET = 'durability-secret-0123456789abcdef';

const children = [];
let failures = 0;

function log(message) { console.log(message); }
function ok(name, detail = '') { console.log(`  ✔ ${name}${detail ? ` — ${detail}` : ''}`); }
function ko(name, detail = '') { failures += 1; console.log(`  ✘ ${name}${detail ? ` — ${detail}` : ''}`); }

function startProcess(label, command, args, env = {}) {
  const child = spawn(command, args, {
    cwd: root,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => { if (process.env.VERBOSE) process.stdout.write(`[${label}] ${chunk}`); });
  child.stderr.on('data', (chunk) => {
    const text = String(chunk);
    if (process.env.VERBOSE || /error|échec|impossible|ERR_/i.test(text)) process.stderr.write(`[${label}] ${text}`);
  });
  children.push(child);
  return child;
}

async function waitFor(url, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch { /* pas encore prêt */ }
    if (Date.now() > deadline) throw new Error(`délai dépassé : ${url}`);
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
}

function appEnv(port, name) {
  return {
    NODE_ENV: 'production',
    PORT: String(port),
    SEED_DEMO: '0',
    SESSION_MODE: 'stateless',
    SESSION_SECRET,
    DB_FILE: path.join(tmp, `${name}.db`),
    DATA_DIR: path.join(tmp, name),
    SNAPSHOT_ID: 'main',
    SUPABASE_URL: `http://127.0.0.1:${MOCK_PORT}`,
    SUPABASE_SERVICE_ROLE_KEY: 'test-service-key',
    SUPABASE_TIMEOUT_MS: '8000',
    APP_URL: `http://127.0.0.1:${port}`,
    MAIL_DRIVER: 'journal',
    SUPERADMIN_EMAIL: 'super@example.org',
    SUPERADMIN_PASSWORD: 'SuperSecret123!',
    SUPERADMIN_NAME: 'Super Admin',
  };
}

function launch(name, port) {
  return startProcess(name, process.execPath, ['server/index.js'], appEnv(port, name));
}

async function api(port, route, { method = 'GET', body, cookie } = {}) {
  const res = await fetch(`http://127.0.0.1:${port}${route}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data, cookies: res.headers.getSetCookie?.() ?? [] };
}

/** Compte les comptes présents dans l'instantané publié (diagnostic du test). */
async function remoteSummary(label) {
  const res = await fetch(`http://127.0.0.1:${MOCK_PORT}/__dump`);
  const state = await res.json();
  if (!state.payload) return log(`  · ${label} : instantané vide (v${state.version})`);
  const file = path.join(tmp, `dump-${label}.db`);
  const raw = zlib.gunzipSync(Buffer.from(state.payload, 'base64'));
  fs.writeFileSync(file, raw);
  let users = null;
  let tenants = null;
  try {
    const db = new DatabaseSync(file);
    users = db.prepare('SELECT COUNT(*) AS c FROM users').get()?.c ?? null;
    tenants = db.prepare('SELECT COUNT(*) AS c FROM tenants').get()?.c ?? null;
    db.close();
  } catch { /* schéma absent */ }
  log(`  · ${label} : v${state.version}, ${state.bytes} o compressés / ${raw.length} o bruts, comptes=${users}, établissements=${tenants}`);
}

function sessionCookie(setCookies) {
  const raw = (setCookies ?? []).find((value) => value.startsWith('sna_session='));
  if (!raw) return null;
  return raw.split(';')[0];
}

async function main() {
  log('\nDurabilité inter-instances (inscription → autre instance → redémarrage)\n');

  startProcess('mock', process.execPath, ['scripts/mock-supabase.mjs'], { MOCK_PORT: String(MOCK_PORT) });
  await waitFor(`http://127.0.0.1:${MOCK_PORT}/rest/v1/app_state?select=version`);

  launch('A', 3621);
  launch('B', 3622);
  const healthA = await waitFor('http://127.0.0.1:3621/api/health');
  const healthB = await waitFor('http://127.0.0.1:3622/api/health');
  ok('deux instances démarrées', `persistance ${healthA.persistence}`);
  if (healthA.persistence !== 'supabase') ko('persistance distante active', healthA.persistence);
  if (healthA.persistence === 'supabase' && healthB.persistence === 'supabase') ok('les deux instances partagent l’instantané');

  // --- Inscription sur A ------------------------------------------------------
  const email = `direction+${Date.now()}@ecole-test.cg`;
  const password = 'MotDePasse2026!';
  const schoolName = 'Complexe Scolaire Test Durable';
  const created = await api(3621, '/api/platform/signup', {
    method: 'POST',
    body: {
      schoolName, kind: 'ecole', country: 'Congo', countryCode: 'CG', currency: 'XAF',
      adminName: 'Direction Test', email, password,
    },
  });
  if (created.status >= 200 && created.status < 300) ok('inscription acceptée', `HTTP ${created.status}`);
  else ko('inscription acceptée', `HTTP ${created.status} ${JSON.stringify(created.data).slice(0, 200)}`);

  await remoteSummary('après inscription');

  // --- Connexion sur l'AUTRE instance (état périmé, jamais mise à jour) ------
  const loginB = await api(3622, '/api/auth/login', { method: 'POST', body: { email, password } });
  if (loginB.status === 200) ok('connexion sur l’autre instance', 'compte reconnu');
  else ko('connexion sur l’autre instance', `HTTP ${loginB.status} ${JSON.stringify(loginB.data).slice(0, 200)}`);

  const cookieB = sessionCookie(loginB.cookies);
  if (cookieB) {
    const me = await api(3622, '/api/auth/me', { cookie: cookieB });
    if (me.status === 200 && me.data?.user?.tenant?.name === schoolName) ok('session valide sur l’autre instance', me.data.user.tenant.name);
    else ko('session valide sur l’autre instance', `HTTP ${me.status}`);
  } else {
    ko('session valide sur l’autre instance', 'aucun cookie de session');
  }

  // --- Écriture sur B après l'inscription de A : rien ne doit être perdu -----
  const profile = await api(3622, '/api/school/profile', {
    method: 'PATCH',
    cookie: cookieB,
    body: { name: schoolName, phone: '+242 06 000 00 00' },
  });

  await remoteSummary('après connexion B');
  // --- Redémarrage complet : C part de l'instantané publié ------------------
  for (const child of [...children].slice(1)) child.kill('SIGKILL');
  await new Promise((resolve) => setTimeout(resolve, 800));

  launch('C', 3623);
  const healthC0 = await waitFor('http://127.0.0.1:3623/api/health');
  if (healthC0.boot?.restored?.restored) ok('instantané restauré', `${healthC0.boot.restored.bytes} octets`);
  else ko('instantané restauré', JSON.stringify(healthC0.boot?.restored));
  const loginC = await api(3623, '/api/auth/login', { method: 'POST', body: { email, password } });
  if (loginC.status === 200) ok('connexion après redémarrage', 'compte toujours présent');
  else ko('connexion après redémarrage', `HTTP ${loginC.status} ${JSON.stringify(loginC.data).slice(0, 200)}`);

  const cookieC = sessionCookie(loginC.cookies);
  if (cookieC) {
    const me = await api(3623, '/api/auth/me', { cookie: cookieC });
    const tenant = me.data?.user?.tenant;
    if (me.status === 200 && tenant?.name === schoolName) ok('établissement conservé', tenant.name);
    else ko('établissement conservé', `HTTP ${me.status} ${JSON.stringify(me.data).slice(0, 200)}`);
  } else {
    ko('établissement conservé', 'aucun cookie après redémarrage');
  }

  if (profile.status >= 400 && profile.status !== 404) {
    log(`  · modification de la fiche école sur B : HTTP ${profile.status} (${JSON.stringify(profile.data).slice(0, 120)})`);
  }

  // --- Le verrou d'écriture est bien actif ---------------------------------
  const healthC = await api(3623, '/api/health');
  const lease = healthC.data?.snapshot?.lease ?? null;
  if (lease?.supported === true) ok('verrou d’écriture actif', `bail ${lease.held ? 'pris' : 'libre'} (${lease.holder})`);
  else ko('verrou d’écriture actif', JSON.stringify(lease));

  // Roue de secours : chaque publication laisse une copie d'historique.
  const dump = await (await fetch(`http://127.0.0.1:${MOCK_PORT}/__dump`)).json();
  if (dump.history >= 1) ok('sauvegardes d’historique conservées', `${dump.history} copie(s)`);
  else ko('sauvegardes d’historique conservées', JSON.stringify(dump.history));
}

main()
  .catch((error) => { failures += 1; console.error('\n✘ test interrompu :', error); })
  .finally(async () => {
    for (const child of children) { try { child.kill('SIGKILL'); } catch { /* déjà arrêté */ } }
    await new Promise((resolve) => setTimeout(resolve, 300));
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignoré */ }
    if (failures === 0) console.log(`\n✔ Durabilité inter-instances : OK\n`);
    else console.log(`\n✘ Durabilité inter-instances : ${failures} échec(s)\n`);
    process.exit(failures === 0 ? 0 : 1);
  });
