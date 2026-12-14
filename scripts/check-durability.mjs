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

/** Compte les éléments renvoyés par un point d'API de liste. */
function listCount(data) {
  if (Array.isArray(data)) return data.length;
  if (data && Array.isArray(data.items)) return data.items.length;
  const arrays = Object.values(data ?? {}).filter(Array.isArray);
  return arrays.length ? arrays[0].length : null;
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
  await waitFor('http://127.0.0.1:3621/api/health');
  await waitFor('http://127.0.0.1:3622/api/health');
  const superA = sessionCookie((await api(3621, '/api/auth/login', { method: 'POST', body: { email: 'super@example.org', password: 'SuperSecret123!' } })).cookies);
  const superB = sessionCookie((await api(3622, '/api/auth/login', { method: 'POST', body: { email: 'super@example.org', password: 'SuperSecret123!' } })).cookies);
  const healthA = (await api(3621, '/api/health', { cookie: superA })).data;
  const healthB = (await api(3622, '/api/health', { cookie: superB })).data;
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

  // Huit échecs répartis entre serveurs doivent bloquer aussi l'autre instance.
  const unknown = `absent+${Date.now()}@example.test`;
  let failed = true;
  for (let i = 0; i < 8; i++) {
    const r = await api(i % 2 ? 3622 : 3621, '/api/auth/login', { method: 'POST', body: { email: unknown, password: 'incorrect' } });
    if (r.status !== 401) failed = false;
  }
  const blocked = await api(3622, '/api/auth/login', { method: 'POST', body: { email: unknown, password: 'incorrect' } });
  if (failed && blocked.status === 429) ok('limite de connexion partagée entre instances');
  else ko('limite de connexion partagée entre instances', `dernier statut ${blocked.status}`);

  await remoteSummary('après inscription');

  // --- Vie réelle de l'établissement : on saisit des données comme le ferait
  //     une direction (classes, enseignants, élèves, notes, présences, paiement).
  const adminCookie = sessionCookie(created.cookies);
  const need = async (label, route, body) => {
    const res = await api(3621, route, { method: 'POST', cookie: adminCookie, body });
    if (res.status >= 200 && res.status < 300) return res.data;
    ko(`saisie : ${label}`, `HTTP ${res.status} ${JSON.stringify(res.data).slice(0, 160)}`);
    return null;
  };

  const klass = await need('classe', '/api/classes', {
    name: '6ème A', level: '6ème', capacity: 40, tuitionFee: 150000,
  });
  const classId = klass?.class?.id ?? null;
  if (classId) ok('classe créée', '6ème A');

  const teacher = await need('enseignant', '/api/teachers', {
    firstName: 'Aline', lastName: 'Ngoma', email: `aline.ngoma.${Date.now()}@ecole-test.cg`,
    subject: 'Mathématiques', status: 'actif',
  });
  if (teacher?.teacher?.id) ok('enseignant créé', 'Aline Ngoma');

  const studentIds = [];
  for (const [firstName, lastName, gender] of [['Merveille', 'Ondongo', 'F'], ['Jason', 'Mabiala', 'M'], ['Sarah', 'Loemba', 'F']]) {
    const student = await need(`élève ${firstName}`, '/api/students', {
      firstName, lastName, gender, classId, guardianName: 'Tuteur Test', guardianPhone: '+242 06 000 00 00',
    });
    const id = student?.student?.id ?? null;
    if (id) studentIds.push(id);
  }
  if (studentIds.length === 3) ok('trois élèves inscrits', '6ème A');

  if (studentIds.length) {
    const grade = await need('note', '/api/grades', {
      studentId: studentIds[0], subject: 'Mathématiques', term: 'Trimestre 1',
      score: 15.5, coefficient: 2, kind: 'devoir',
    });
    if (grade?.grade?.id || grade?.id) ok('note saisie', 'Mathématiques 15,5/20');

    const attendance = await need('présences', '/api/attendance/bulk', {
      date: new Date().toISOString().slice(0, 10), status: 'present', studentIds,
    });
    if (attendance) ok('présences pointées', `${studentIds.length} élèves`);

    const payment = await need('paiement', '/api/payments', {
      studentId: studentIds[0], amount: 50000, type: 'Scolarité', method: 'Espèces', status: 'paye',
    });
    if (payment?.payment?.id || payment?.id) ok('paiement encaissé', '50 000 FCFA');
  }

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
  await waitFor('http://127.0.0.1:3623/api/health');
  const superC = sessionCookie((await api(3623, '/api/auth/login', { method: 'POST', body: { email: 'super@example.org', password: 'SuperSecret123!' } })).cookies);
  const healthC0 = (await api(3623, '/api/health', { cookie: superC })).data;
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

  // --- Après redémarrage : chaque donnée saisie doit être intacte ----------
  const expected = [
    ['classes', '/api/classes', 1],
    ['enseignants', '/api/teachers', 1],
    ['élèves', '/api/students', 3],
    ['présences', `/api/attendance?date=${new Date().toISOString().slice(0, 10)}`, 3],
    ['paiements', '/api/payments', 1],
    ['notes', '/api/grades', 1],
  ];
  for (const [label, route, want] of expected) {
    const res = await api(3623, route, { cookie: cookieC });
    const count = listCount(res.data);
    if (res.status === 200 && count !== null && count >= want) ok(`${label} conservés après redémarrage`, `${count}`);
    else ko(`${label} conservés après redémarrage`, `HTTP ${res.status} · ${count}`);
  }

  if (profile.status >= 400 && profile.status !== 404) {
    log(`  · modification de la fiche école sur B : HTTP ${profile.status} (${JSON.stringify(profile.data).slice(0, 120)})`);
  }

  // --- Le verrou d'écriture est bien actif ---------------------------------
  const healthC = await api(3623, '/api/health', { cookie: superC });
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
