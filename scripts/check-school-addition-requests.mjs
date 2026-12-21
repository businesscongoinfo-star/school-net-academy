#!/usr/bin/env node
// Requests for additional schools must stay pending until a platform reviewer approves them.
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

const reservation = createServer();
await new Promise((resolve) => reservation.listen(0, '127.0.0.1', resolve));
const port = reservation.address().port;
await new Promise((resolve) => reservation.close(resolve));
const dir = await mkdtemp(join(tmpdir(), 'sna-school-addition-'));
const databaseFile = join(dir, 'test.db');
const child = spawn(process.execPath, ['server/index.js'], {
  env: {
    ...process.env,
    PORT: String(port),
    DB_FILE: databaseFile,
    SEED_DEMO: '1',
    NODE_ENV: 'development',
    MODULES_ENFORCE: '0',
    EMAIL_CODE_TEST_BYPASS: '1',
    SUPABASE_URL: '',
    SUPABASE_SERVICE_ROLE_KEY: '',
    OPENAI_API_KEY: '',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Démarrage trop long')), 30000);
    child.stdout.on('data', (data) => {
      if (String(data).includes('School Net Academy —')) { clearTimeout(timer); resolve(); }
    });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Serveur arrêté : ${code}`)); });
  });

  const db = new DatabaseSync(databaseFile);
  db.exec('PRAGMA busy_timeout=5000');
  const direction = db.prepare("SELECT id,tenant_id FROM users WHERE email='direction@schoolnet.academy'").get();
  assert(direction?.id && direction?.tenant_id, 'la direction de démonstration doit être rattachée à un établissement');
  db.prepare("UPDATE tenants SET plan='pro' WHERE id=?").run(direction.tenant_id);
  db.close();

  async function request(path, method = 'GET', body, cookie = '') {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { 'content-type': 'application/json', cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return {
      status: response.status,
      text,
      data: text ? JSON.parse(text) : null,
      cookie: response.headers.getSetCookie().map((value) => value.split(';')[0]).join('; '),
    };
  }
  async function api(cookie, method, path, body, expected = 200) {
    const result = await request(path, method, body, cookie);
    assert.equal(result.status, expected, `${method} ${path}: ${result.text}`);
    return result.data;
  }
  async function login(email) {
    const result = await request('/api/auth/login', 'POST', { email, password: 'demo1234' });
    assert.equal(result.status, 200, result.text);
    assert(result.cookie, `Session absente pour ${email}.`);
    return result.cookie;
  }
  function dbCounts() {
    const handle = new DatabaseSync(databaseFile);
    handle.exec('PRAGMA busy_timeout=5000');
    const result = {
      tenants: handle.prepare('SELECT COUNT(*) AS n FROM tenants').get().n,
      sms: handle.prepare('SELECT COUNT(*) AS n FROM sms_outbox').get().n,
      pending: handle.prepare("SELECT COUNT(*) AS n FROM tenant_addition_requests WHERE status='en_attente'").get().n,
    };
    handle.close();
    return result;
  }

  const schoolAdmin = await login('direction@schoolnet.academy');
  const owner = await login('superadmin@schoolnet.academy');
  const manager = await login('gestion@schoolnet.academy');
  const finance = await login('finance@schoolnet.academy');
  const seatUpdate = await api(owner, 'PATCH', `/api/platform/tenants/${direction.tenant_id}`, { seats: 750 });
  assert.equal(seatUpdate.tenant.seats, 750, 'the platform owner can configure a limit above 500');
  await api(manager, 'PATCH', `/api/platform/tenants/${direction.tenant_id}`, { seats: 751 }, 403);
  const before = dbCounts();

  const mine = await api(schoolAdmin, 'GET', '/api/schools/mine');
  assert.equal(mine.planEligible, true);
  assert.equal(mine.canRequest, true);
  const payload = {
    name: `École en attente ${Date.now()}`,
    kind: 'ecole', institutionType: 'ecole', country: 'Congo', countryCode: 'CG', currency: 'XAF',
    city: 'Brazzaville', phone: '+242060000001', email: `addition-${Date.now()}@example.test`,
  };
  const createdRequest = await api(schoolAdmin, 'POST', '/api/schools/requests', payload, 201);
  assert.equal(createdRequest.request.status, 'en_attente');
  assert.equal(createdRequest.request.schoolId, null);
  assert.match(createdRequest.message, /Aucun nouvel espace ni envoi SMS/);
  let counts = dbCounts();
  assert.equal(counts.tenants, before.tenants, 'a pending request must not create a tenant');
  assert.equal(counts.sms, before.sms, 'submitting a request must not enqueue an SMS');
  assert.equal(counts.pending, before.pending + 1);
  await api(schoolAdmin, 'POST', '/api/schools', { ...payload, name: `${payload.name} voie historique` }, 409);
  await api(schoolAdmin, 'POST', '/api/schools/requests', { ...payload, name: `${payload.name} bis` }, 409);
  assert.equal((await api(schoolAdmin, 'GET', '/api/schools/mine')).requestPending, true);

  await api(schoolAdmin, 'GET', '/api/platform/school-addition-requests', undefined, 403);
  await api(finance, 'GET', '/api/platform/school-addition-requests', undefined, 403);
  const visibleToManager = await api(manager, 'GET', '/api/platform/school-addition-requests');
  const listed = visibleToManager.items.find((item) => item.id === createdRequest.request.id);
  assert.equal(listed?.requesterEmail, 'direction@schoolnet.academy');
  assert.equal(listed?.sourcePlan, 'pro');
  assert.equal(listed?.status, 'en_attente');

  const approved = await api(manager, 'PATCH', `/api/platform/school-addition-requests/${createdRequest.request.id}`, {
    decision: 'approuve', note: 'Vérification terminée',
  });
  assert.equal(approved.request.status, 'approuve');
  assert.equal(approved.request.schoolId, approved.tenant.id);
  assert.equal(approved.tenant.status, 'essai');
  assert.equal(approved.tenant.plan, 'pro');
  const createdTenant = dbCounts();
  assert.equal(createdTenant.tenants, before.tenants + 1, 'approval creates exactly one tenant');
  assert.equal(createdTenant.sms, before.sms, 'approval does not send or enqueue an SMS');
  const approvedDb = new DatabaseSync(databaseFile);
  const linked = approvedDb.prepare('SELECT owner_id,plan,seats FROM tenants WHERE id=?').get(approved.tenant.id);
  assert.equal(linked.owner_id, direction.id, 'the extra workspace is attached to the existing director account');
  assert.equal(linked.plan, 'pro');
  assert.equal(linked.seats, 12);
  approvedDb.close();
  const ownRequests = await api(schoolAdmin, 'GET', '/api/schools/mine');
  assert.equal(ownRequests.requests.find((item) => item.id === createdRequest.request.id)?.schoolId, approved.tenant.id);
  assert.equal(ownRequests.items.some((item) => item.id === approved.tenant.id), true);
  await api(manager, 'PATCH', `/api/platform/school-addition-requests/${createdRequest.request.id}`, { decision: 'refuse' }, 409);

  const secondPayload = { ...payload, name: `Demande à refuser ${Date.now()}` };
  const declinedRequest = await api(schoolAdmin, 'POST', '/api/schools', secondPayload, 201);
  const beforeDecline = dbCounts();
  const declined = await api(owner, 'PATCH', `/api/platform/school-addition-requests/${declinedRequest.request.id}`, {
    decision: 'refuse', note: 'Informations à compléter',
  });
  assert.equal(declined.request.status, 'refuse');
  assert.equal(declined.request.reviewNote, 'Informations à compléter');
  assert.equal(declined.tenant, null);
  const afterDecline = dbCounts();
  assert.equal(afterDecline.tenants, beforeDecline.tenants, 'rejection must not create a tenant');
  assert.equal(afterDecline.sms, beforeDecline.sms, 'rejection must not enqueue an SMS');

  const universityDb = new DatabaseSync(databaseFile);
  universityDb.prepare("UPDATE tenants SET plan='universite' WHERE id=?").run(direction.tenant_id);
  universityDb.close();
  const universityRequest = await api(schoolAdmin, 'POST', '/api/schools/requests', {
    ...payload, name: `Campus universitaire ${Date.now()}`,
  }, 201);
  assert.equal(universityRequest.request.sourcePlan, 'universite');
  const universityApproval = await api(manager, 'PATCH', `/api/platform/school-addition-requests/${universityRequest.request.id}`, {
    decision: 'approuve',
  });
  assert.equal(universityApproval.request.status, 'approuve');
  assert.equal(universityApproval.tenant.plan, 'pro', 'an approved second workspace starts as a separate Pro trial');

  const updateDb = new DatabaseSync(databaseFile);
  updateDb.prepare("UPDATE tenants SET plan='essentiel' WHERE id=?").run(direction.tenant_id);
  updateDb.close();
  const essential = await api(schoolAdmin, 'GET', '/api/schools/mine');
  assert.equal(essential.planEligible, false);
  assert.equal(essential.canRequest, false);
  await api(schoolAdmin, 'POST', '/api/schools/requests', { ...payload, name: `Refus Essentiel ${Date.now()}` }, 403);

  console.log('✓ Demandes d’établissement : aucune création/SMS avant validation, Pro uniquement, approbation et refus audités, espace rattaché au compte existant.');
} finally {
  child.kill('SIGTERM');
  await new Promise((resolve) => child.once('exit', resolve));
  await rm(dir, { recursive: true, force: true });
}
