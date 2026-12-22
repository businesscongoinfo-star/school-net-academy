#!/usr/bin/env node
// Vérifie le comptage agrégé des vues et les contrôles d’accès superadmin.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isPublicContentPage, shouldCountPublicView } from '../web/src/lib/page-view-scope.mjs';

for (const pathname of ['/', '/ecoles', '/ecoles/ecole-demo', '/conditions', '/confidentialite']) {
  assert.equal(isPublicContentPage(pathname), true, `${pathname} doit être une page publique de contenu`);
}
for (const pathname of [
  '/connexion', '/inscription', '/mot-de-passe-oublie', '/reinitialiser', '/invitation', '/activation-etudiant',
  '/espace-etudiant', '/desabonnement', '/paiement/succes', '/paiement/annule', '/dossier/abc', '/verifier/abc',
  '/app/paiements', '/plateforme', '/autre-page',
]) {
  assert.equal(isPublicContentPage(pathname), false, `${pathname} ne doit pas entrer dans les vues publiques`);
}
assert.equal(shouldCountPublicView('/', null, false), true);
assert.equal(shouldCountPublicView('/', { role: 'admin' }, false), true,
  'une direction reste comptée si elle ouvre une page publique');
assert.equal(shouldCountPublicView('/', null, true), false, 'attendre le chargement du rôle avant de compter');
for (const platformRole of ['owner', 'manager', 'support', 'finance', 'marketing', 'closer']) {
  assert.equal(shouldCountPublicView('/', { platformRole }, false), false,
    `les visites du rôle plateforme ${platformRole} doivent être exclues`);
}

const reservation = createServer();
await new Promise((resolve, reject) => {
  reservation.once('error', reject);
  reservation.listen(0, '127.0.0.1', resolve);
});
const port = reservation.address().port;
await new Promise((resolve) => reservation.close(resolve));

const directory = await mkdtemp(join(tmpdir(), 'sna-page-views-'));
const databaseFile = join(directory, 'page-views.db');
const child = spawn(process.execPath, ['server/index.js'], {
  env: {
    ...process.env,
    PORT: String(port),
    DB_FILE: databaseFile,
    DATA_DIR: directory,
    SEED_DEMO: '1',
    NODE_ENV: 'development',
    EMAIL_CODE_TEST_BYPASS: '1',
    MODULES_ENFORCE: '0',
    SESSION_MODE: 'stateful',
    SESSION_SECRET: 'page-views-check-secret',
    VERCEL: '',
    RENDER: '',
    SUPABASE_URL: '',
    SUPABASE_SERVICE_ROLE_KEY: '',
    SUPABASE_SECRET_KEY: '',
    OPENAI_API_KEY: '',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let output = '';
try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Démarrage du serveur trop long. ${output.slice(-1000)}`)), 30_000);
    child.stdout.on('data', (chunk) => {
      output += String(chunk);
      if (output.includes('School Net Academy —')) { clearTimeout(timer); resolve(); }
    });
    child.stderr.on('data', (chunk) => { output += String(chunk); });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Serveur arrêté (${code}). ${output.slice(-1000)}`)); });
  });

  const base = `http://127.0.0.1:${port}`;
  async function request(path, method = 'GET', body, cookie = '') {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(cookie ? { cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* réponse non JSON */ }
    return {
      status: response.status,
      data,
      text,
      cookies: response.headers.getSetCookie(),
      cacheControl: response.headers.get('cache-control'),
    };
  }
  async function login(email) {
    const result = await request('/api/auth/login', 'POST', { email, password: 'demo1234' });
    assert.equal(result.status, 200, result.text);
    const session = result.cookies.find((cookie) => cookie.startsWith('sna_session='));
    assert(session, `Cookie de session absente pour ${email}.`);
    return session.split(';')[0];
  }

  for (let index = 0; index < 4; index += 1) {
    const result = await request('/api/page-views', 'POST', {});
    assert.equal(result.status, 204, result.text);
    assert.equal(result.cookies.length, 0, 'le compteur ne crée pas de cookie de suivi ou de session');
  }
  const rejectedBody = await request('/api/page-views', 'POST', { path: '/app/eleves' });
  assert.equal(rejectedBody.status, 400, 'une URL de page envoyée dans le corps doit être refusée');

  const owner = await login('superadmin@schoolnet.academy');
  const manager = await login('gestion@schoolnet.academy');
  const schoolAdmin = await login('direction@schoolnet.academy');
  assert.equal((await request('/api/platform/page-views')).status, 401, 'la lecture anonyme doit être interdite');
  assert.equal((await request('/api/platform/page-views', 'GET', undefined, manager)).status, 403,
    'un gestionnaire plateforme ne doit pas voir le compteur réservé au superadmin');
  assert.equal((await request('/api/platform/page-views', 'GET', undefined, schoolAdmin)).status, 403,
    'une direction ne doit pas voir le compteur plateforme');

  const summary = await request('/api/platform/page-views', 'GET', undefined, owner);
  assert.equal(summary.status, 200, summary.text);
  assert.equal(summary.data.periods.day[0].views, 4, 'le total du jour doit compter chaque ouverture');
  assert.equal(summary.data.periods.week[0].views, 4, 'le total de la semaine doit agréger le même jour');
  assert.equal(summary.data.periods.month[0].views, 4, 'le total du mois doit agréger le même jour');
  assert.equal(summary.data.periods.day.length, 90);
  assert.equal(summary.data.periods.week.length, 53);
  assert.equal(summary.data.periods.month.length, 36);
  for (const points of Object.values(summary.data.periods)) {
    for (const point of points) {
      assert.deepEqual(Object.keys(point).sort(), ['period', 'views']);
      assert.equal(typeof point.views, 'number');
    }
  }
  assert.doesNotMatch(JSON.stringify(summary.data), /\/api\/|\/app\/|path|identity|ipAddress|cookie/i,
    'la réponse ne doit contenir aucune URL, identité, IP ou information de cookie');
  assert.match(summary.cacheControl ?? '', /no-store/i);

  const diagnostics = await request('/api/diagnostics', 'GET', undefined, owner);
  assert.equal(diagnostics.status, 200);
  assert(!diagnostics.data.requests.some((entry) => entry.path.includes('page-views')),
    'les appels de collecte et de lecture du compteur ne doivent pas être conservés dans les diagnostics');
  const monitor = await request('/api/platform/monitor', 'GET', undefined, owner);
  assert.equal(monitor.status, 200, monitor.text);
  assert(!JSON.stringify(monitor.data.metrics).includes('page-views'),
    'la collecte et la lecture du compteur ne doivent pas apparaître dans les métriques HTTP techniques');

  const db = new DatabaseSync(databaseFile);
  try {
    const columns = db.prepare('PRAGMA table_info(page_view_counts)').all().map((column) => column.name);
    assert.deepEqual(columns, ['day', 'views'], 'le stockage local ne doit contenir que le jour et le total');
    const count = db.prepare('SELECT SUM(views) AS views FROM page_view_counts').get()?.views;
    assert.equal(Number(count), 4, 'le corps invalide ne doit pas créer de vue');
  } finally {
    db.close();
  }

  const rpcCalls = [];
  const supabaseMock = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    rpcCalls.push({ path: req.url, body: raw ? JSON.parse(raw) : null, cookie: req.headers.cookie ?? null });
    res.setHeader('content-type', 'application/json');
    if (req.url === '/rest/v1/rpc/record_page_view') {
      res.writeHead(204);
      return res.end();
    }
    if (req.url === '/rest/v1/rpc/get_page_view_totals') {
      res.writeHead(200);
      return res.end(JSON.stringify([
        { period: 'day', bucket: new Date().toISOString().slice(0, 10), views: 42 },
        { period: 'week', bucket: '2026-W44', views: 99 },
        { period: 'month', bucket: '2026-11', views: 345 },
      ]));
    }
    res.writeHead(404);
    return res.end('{}');
  });
  await new Promise((resolve, reject) => {
    supabaseMock.once('error', reject);
    supabaseMock.listen(0, '127.0.0.1', resolve);
  });
  try {
    process.env.DB_FILE = databaseFile;
    process.env.DATA_DIR = directory;
    process.env.NODE_ENV = 'test';
    process.env.SUPABASE_URL = `http://127.0.0.1:${supabaseMock.address().port}`;
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'page-view-test-service-key';
    process.env.SUPABASE_SECRET_KEY = '';
    const { pageViewTotals, recordPageView } = await import('../server/page-views.js');
    await recordPageView();
    const sharedSummary = await pageViewTotals();
    assert.equal(sharedSummary.periods.day[0].views, 42);
    assert.equal(sharedSummary.periods.week[0].views, 99);
    assert.equal(sharedSummary.periods.month[0].views, 345);
    assert.deepEqual(rpcCalls.map(({ path, body, cookie }) => ({ path, body, cookie })), [
      { path: '/rest/v1/rpc/record_page_view', body: {}, cookie: null },
      { path: '/rest/v1/rpc/get_page_view_totals', body: {}, cookie: null },
    ], 'le stockage partagé ne reçoit que les appels d’agrégation sans cookie ni donnée de page');
  } finally {
    await new Promise((resolve) => supabaseMock.close(resolve));
  }

  console.log('✓ Vues agrégées : comptage partagé et local, périodes jour/semaine/mois, sans donnée de page, lecture réservée au superadmin.');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  child.kill('SIGTERM');
  await new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.once('exit', resolve);
    setTimeout(resolve, 2_000).unref?.();
  });
  await rm(directory, { recursive: true, force: true });
}
