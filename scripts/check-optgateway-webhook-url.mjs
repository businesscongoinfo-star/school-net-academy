#!/usr/bin/env node
/**
 * Adresse du webhook OPT Gateway `/webhook_optgateway.php` : elle doit atteindre le
 * gestionnaire signé et jamais renvoyer une page HTML 200 (ce qui ferait croire à
 * OPT Gateway que la livraison a réussi alors que rien n'est traité).
 * Vérifie : réécriture Vercel avant le repli SPA, alias Express, POST seul, réponse JSON.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
Object.assign(process.env, {
  NODE_ENV: 'test', DB_FILE: ':memory:', SEED_DEMO: '0', STUDENT_PORTAL_PILOT: '0',
  SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', SUPABASE_SECRET_KEY: '',
  MAIL_PROVIDER: 'none', MAIL_RELAY_URL: '', MAIL_RELAY_SECRET: '', SMS_PROVIDER: '',
  SUPERADMIN_EMAIL: 'optwh-owner@example.test', SUPERADMIN_PASSWORD: 'OptWhSuperAdmin2026!',
  APP_URL: 'https://schoolnet.local.test', EMAIL_CODE_TEST_BYPASS: '1',
});
const { app, ready } = await import('../server/app.js');
await ready;

let passed = 0;
const step = async (name, fn) => {
  try { await fn(); passed += 1; console.log(`✔ ${name}`); }
  catch (error) { console.error(`✘ ${name} — ${error.message}`); process.exitCode = 1; }
};

// 1) Vercel : la réécriture doit précéder le repli SPA (/((?!api).*) → index.html).
const vercel = JSON.parse(fs.readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
const rewrites = vercel.rewrites ?? [];
const hook = rewrites.findIndex((r) => r.source === '/webhook_optgateway.php');
const spa = rewrites.findIndex((r) => r.destination === '/index.html');
await step('vercel.json : /webhook_optgateway.php → webhooks/optgateway, avant le repli SPA', async () => {
  assert.notEqual(hook, -1, 'réécriture absente');
  assert.equal(rewrites[hook].destination, '/api?__p=webhooks/optgateway');
  assert.ok(spa === -1 || hook < spa, 'réécriture placée après le repli SPA');
});

// 2) Express : l'alias atteint le même gestionnaire que /api/webhooks/optgateway.
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const event = JSON.stringify({ id: 'evt_test_url', type: 'payment.succeeded', data: { object: { id: 'pay_inconnu_url' } } });

const send = (path, method = 'POST') => fetch(`${base}${path}`, {
  method, headers: { 'Content-Type': 'application/json', 'OPTGateway-Signature': 't=1,v1=00' },
  body: method === 'POST' ? event : undefined,
});

await step('POST /webhook_optgateway.php : atteint le gestionnaire (réponse JSON, pas HTML)', async () => {
  const response = await send('/webhook_optgateway.php');
  const type = response.headers.get('content-type') ?? '';
  assert.match(type, /application\/json/, `type ${type}`);
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.received, true);
});

await step('POST /api/webhooks/optgateway : même réponse que l’adresse demandée', async () => {
  const response = await send('/api/webhooks/optgateway');
  assert.equal(response.status, 200);
  assert.equal((await response.json()).received, true);
});

await step('POST /api?__p=webhooks/optgateway (forme Vercel) : atteint le gestionnaire', async () => {
  const response = await send('/api?__p=webhooks/optgateway');
  assert.equal(response.status, 200);
  assert.equal((await response.json()).received, true);
});

await step('GET /webhook_optgateway.php : refusé (405), jamais une page', async () => {
  const response = await send('/webhook_optgateway.php', 'GET');
  assert.equal(response.status, 405);
  assert.match(response.headers.get('allow') ?? '', /POST/);
});

server.close();
console.log(`${passed} vérification(s) réussie(s)${process.exitCode ? ' — ÉCHEC' : ''}`);
process.exit(process.exitCode ?? 0);
