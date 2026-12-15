#!/usr/bin/env node
// Parcours isolé avec prestataire simulé : aucune transaction réelle.
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmac } from 'node:crypto';
import assert from 'node:assert/strict';

let calls = [];
let sessionStatus = 'open';
const mock = createServer(async (req, res) => {
  res.setHeader('content-type', 'application/json');
  if (req.method === 'GET' && req.url === '/checkout/sessions/mock-session') {
    res.writeHead(200);
    res.end(JSON.stringify({ id: 'mock-session', status: sessionStatus, amount: 4000, currency: 'XAF' }));
    return;
  }
  let raw = ''; for await (const chunk of req) raw += chunk;
  calls.push(JSON.parse(raw));
  res.writeHead(200);
  // Accepte aussi le nom snake_case couramment renvoyé pour une URL hébergée.
  res.end(JSON.stringify({ id: 'mock-session', checkout_url: 'https://example.com/checkout' }));
});
await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
const reservation = createServer();
await new Promise((resolve) => reservation.listen(0, '127.0.0.1', resolve));
const port = reservation.address().port;
await new Promise((resolve) => reservation.close(resolve));
const dir = await mkdtemp(join(tmpdir(), 'sna-family-checkout-'));
const secret = 'whsec_integration_test_only';
const child = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(port),
  DB_FILE: join(dir, 'test.db'), SEED_DEMO: '1', NODE_ENV: 'development',
  MONERAILS_API_KEY: 'mr_test_mock', MONERAILS_WEBHOOK_SECRET: '',
  MONERAILS_BASE_URL: `http://127.0.0.1:${mock.address().port}`, SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '',
  SUPERADMIN_EMAIL: 'superadmin@schoolnet.academy', SUPERADMIN_PASSWORD: 'demo1234' }, stdio: ['ignore', 'pipe', 'pipe'] });
try {
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Démarrage serveur trop long')), 30000);
    child.stdout.on('data', (chunk) => { if (String(chunk).includes('School Net Academy —')) { clearTimeout(timeout); resolve(); } });
    child.once('exit', (code) => { clearTimeout(timeout); reject(new Error(`Serveur arrêté : ${code}`)); });
  });
  const base = `http://127.0.0.1:${port}`;
  async function request(path, { method = 'GET', body, cookie, headers = {} } = {}) {
    const response = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    const text = await response.text(); let json; try { json = JSON.parse(text); } catch { json = {}; }
    return { status: response.status, json, cookie: response.headers.getSetCookie().map((c) => c.split(';')[0]).join('; '), text };
  }
  async function login(email) {
    const result = await request('/api/auth/login', { method: 'POST', body: { email, password: 'demo1234' } });
    assert.equal(result.status, 200, result.text); return result.cookie;
  }
  async function api(cookie, method, path, body, status = 200) {
    const result = await request(path, { method, body, cookie });
    assert.equal(result.status, status, result.text); return result.json;
  }
  // Une devise non intégrée ne doit pas être remplacée silencieusement par XAF.
  const unsupported = await request('/api/platform/signup', { method: 'POST', body: {
    schoolName: 'École test devise', kind: 'ecole', country: 'Gambie', countryCode: 'GM', currency: 'GMD',
    adminName: 'Direction Test', email: 'unsupported.currency@example.test', password: 'demo12345', plan: 'pro', payNow: true,
  } });
  assert.equal(unsupported.status, 201, unsupported.text);
  assert.equal(unsupported.json.checkoutUrl, null);
  assert.match(unsupported.json.checkoutError, /devise/i);
  assert.equal(calls.length, 0, 'aucune requête prestataire attendue pour une devise non prise en charge');
  console.log('✓ Abonnement : aucune substitution silencieuse de devise.');
  const admin = await login('direction@schoolnet.academy');
  const parent = await login('parent.ondongo@schoolnet.academy');
  const superAdmin = await login('superadmin@schoolnet.academy');
  const children = await api(parent, 'GET', '/api/students');
  const students = await api(admin, 'GET', '/api/students');
  const other = students.items.find((s) => !children.items.some((c) => c.id === s.id));
  assert(other);
  const plan = await api(admin, 'POST', '/api/finance/fee-plans', { name: 'Test frais', year: '2026-2027', installments: 1,
    items: [{ label: 'Scolarité', amount: 10000, dueOffsetDays: 0 }] }, 201);
  const create = async (studentId) => (await api(admin, 'POST', '/api/finance/invoices', { studentId, planId: plan.plan.id }, 201)).invoice;
  const invoice = await create(children.items[0].id);
  const foreign = await create(other.id);
  await api(admin, 'PUT', '/api/finance/settings', { onlineCollection: true });
  const url = `/api/finance/invoices/${invoice.id}/checkout`;
  await api(parent, 'POST', `/api/finance/invoices/${foreign.id}/checkout`, { amountMinor: 1000 }, 404);
  await api(parent, 'POST', url, { amountMinor: 10001 }, 400);
  const missingWebhook = await request(url, { method: 'POST', cookie: parent, body: { amountMinor: 4000 } });
  assert.equal(missingWebhook.status, 400);
  assert.match(missingWebhook.json.error, /webhook/i);
  assert.equal(calls.length, 0, 'aucune session créée avant configuration du webhook signé');
  await api(superAdmin, 'PUT', '/api/platform/integration/payments', { apiKey: 'mr_test_mock', webhookSecret: secret });
  const [first, duplicate] = await Promise.all([request(url, { method: 'POST', cookie: parent, body: { amountMinor: 4000 } }), request(url, { method: 'POST', cookie: parent, body: { amountMinor: 4000 } })]);
  assert.deepEqual([first.status, duplicate.status].sort(), [201, 409]);
  const result = first.status === 201 ? first.json : duplicate.json;
  assert.equal(calls.length, 1); assert.equal(calls[0].amount, 4000); assert.equal(calls[0].countries[0], 'CG');
  assert.equal(result.intent.checkoutUrl, 'https://example.com/checkout');
  const reference = result.intent.reference;
  async function webhook(amount, currency = 'XAF') {
    const body = JSON.stringify({ type: 'checkout.session.completed', data: { object: { client_reference: reference, status: 'complete', amount, currency } } });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
    return request('/api/webhooks/monerails', { method: 'POST', body, headers: { 'monerail-signature': `t=${timestamp},v1=${signature}` } });
  }
  const pending = await api(parent, 'POST', `/api/finance/family/payment-intents/${reference}/confirm`, {});
  assert.equal(pending.state, 'en_attente', 'une session non payée reste en attente');
  assert.equal((await webhook(5000)).status, 400);
  assert.equal((await webhook(4000, 'XOF')).status, 400);
  sessionStatus = 'complete';
  const confirmed = await api(parent, 'POST', `/api/finance/family/payment-intents/${reference}/confirm`, {});
  assert.equal(confirmed.state, 'paye', 'le retour famille vérifie Monerails côté serveur');
  assert.equal((await webhook(4000)).status, 200);
  assert.equal((await webhook(4000)).status, 200);
  const detail = await api(admin, 'GET', `/api/finance/invoices/${invoice.id}`);
  assert.equal(detail.invoice.paidMinor, 4000); assert.equal(detail.payments.length, 1);
  const history = await api(parent, 'GET', '/api/finance/family/payment-intents');
  assert(history.items.some((item) => item.reference === reference && item.status === 'paye'));
  const wallet = await api(admin, 'GET', '/api/finance/wallet');
  assert(wallet.wallet.movements.some((item) => item.reference === reference && item.invoiceReference === invoice.reference));
  console.log('✓ Paiement familial partiel : cloisonnement, doublon, webhook signé, reçu et portefeuille (prestataire simulé).');
} finally {
  child.kill('SIGTERM'); await new Promise((resolve) => child.once('exit', resolve));
  await new Promise((resolve) => mock.close(resolve)); await rm(dir, { recursive: true, force: true });
}
