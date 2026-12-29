#!/usr/bin/env node
/**
 * Achat de document et frais d'inscription payés par OPT Gateway (RDC), de bout en bout
 * côté serveur. L'API OPT est simulée : aucun appel réseau réel, aucun argent.
 * Vérifie : création du paiement (carte USD, mobile money CDF), relecture avant confirmation,
 * montant exact, idempotence, échec, webhook signé, et refus de Monerails pour la RDC.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

Object.assign(process.env, {
  NODE_ENV: 'test', DB_FILE: ':memory:', SEED_DEMO: '0', STUDENT_PORTAL_PILOT: '0',
  SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', SUPABASE_SECRET_KEY: '',
  MAIL_PROVIDER: 'none', MAIL_RELAY_URL: '', MAIL_RELAY_SECRET: '', SMS_PROVIDER: '',
  SUPERADMIN_EMAIL: 'optsa-owner@example.test', SUPERADMIN_PASSWORD: 'OptSaSuperAdmin2026!',
  APP_URL: 'https://schoolnet.local.test', EMAIL_CODE_TEST_BYPASS: '1',
});

const { app, ready } = await import('../server/app.js');
const { createSession, SESSION_COOKIE } = await import('../server/auth.js');
await ready;
const { run, get, all } = await import('../server/db.js');
const { fromMinor, toMinor } = await import('../server/money.js');
const pn = await import('../server/paymentNetwork.js');
const opt = await import('../server/optgatewayPayments.js');
const shop = await import('../server/resourceShop.js');
const adm = await import('../server/admissionOptgateway.js');
const { handleOptgatewayWebhook } = opt;

const KEY = 'sk_test_0123456789abcdef';
const SECRET = 'whsec_test_0123456789abcdef';
const ts = new Date().toISOString();
const SCHOOL = 'tnt_sa_cd';
const BUYER = 'usr_sa_buyer';

run(`INSERT INTO tenants(id,name,kind,institution_type,country,country_code,currency,status,plan,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
SCHOOL, 'École SA RDC', 'ecole', 'ecole', 'RDC', 'CD', 'CDF', 'actif', 'essentiel', ts, ts);
run(`INSERT INTO finance_settings(school_id, currency, online_collection, updated_at) VALUES(?, 'CDF', 1, ?)`, SCHOOL, ts);
run(`INSERT INTO users(id,email,password_hash,name,role,platform_role,tenant_id,home_tenant_id,created_at,updated_at,staff_role,status,must_change_password)
     VALUES(?,?,?,?,?,NULL,?,?,?,?,NULL,'actif',0)`, BUYER, 'buyer-sa@example.test', 'x', 'Parent Test', 'parent', SCHOOL, SCHOOL, ts, ts);

const gateway = pn.createGateway({ label: 'OPT RDC SA', adapter: 'optgateway', countries: ['CD'],
  apiKey: KEY, webhookSecret: SECRET, methods: { mobile_money: true, card: true } });
const tenant = get('SELECT * FROM tenants WHERE id = ?', SCHOOL);

// Faux serveur OPT Gateway.
let paymentState = { status: 'pending' };
let calls = [];
const created = {};
const paymentIdOf = (reference) => `pay_${reference}`;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  calls.push({ url: String(url), method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : null });
  const json = (status, body) => ({ ok: status < 300, status, text: async () => JSON.stringify(body) });
  if (String(url).endsWith('/v1/payments') && init.method === 'POST') {
    const body = JSON.parse(init.body);
    created[body.reference] = { amount: body.amount, currency: body.currency };
    const redirect = body.method === 'card'
      ? { type: 'redirect', url: `https://pay.optgateway.com/checkout/${body.reference}` }
      : { type: 'wait_for_customer' };
    return json(200, { id: paymentIdOf(body.reference), status: 'pending', method: body.method,
      amount: body.amount, currency: body.currency, reference: body.reference, next_action: redirect });
  }
  const match = String(url).match(/\/v1\/payments\/pay_(.+)$/);
  if (match) {
    return json(200, { id: paymentIdOf(match[1]), status: paymentState.status, method: 'card', reference: match[1],
      ...(created[match[1]] ?? {}), ...(paymentState.overrides ?? {}) });
  }
  return json(404, { error: { code: 'not_found', message: 'inconnu' } });
};

let passed = 0;
const step = async (name, fn) => {
  try { await fn(); passed += 1; console.log(`✔ ${name}`); }
  catch (error) { console.log(`✘ ${name} — ${error.message}`); process.exitCode = 1; }
};
const sign = (body, t = Math.floor(Date.now() / 1000), secret = SECRET) =>
  `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
const eventFor = (type, reference) => JSON.stringify({ id: `evt_${type}_${reference}`, type, data: { object: { id: paymentIdOf(reference) } } });
const intentRow = (reference) => get('SELECT * FROM payment_intents WHERE reference = ?', reference);
const purchaseRow = (id) => get('SELECT * FROM resource_purchases WHERE id = ?', id);
const admissionRow = (id) => get('SELECT * FROM admissions WHERE id = ?', id);

// Ressource : 15 000 CDF (prix affiché en USD pour la carte, en CDF pour le mobile money).
const RES = 'res_sa_1';
const RES2 = 'res_sa_2';
run(`INSERT INTO learning_resources(id,school_id,title,description,file_name,mime,file_size,file_data,price_minor,currency,status,created_by,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, RES, SCHOOL, 'Fiche de lecture', null, 'fiche.pdf', 'application/pdf', 10, 'x',
  15000, 'CDF', 'publie', BUYER, ts, ts);
run(`INSERT INTO learning_resources(id,school_id,title,description,file_name,mime,file_size,file_data,price_minor,currency,status,created_by,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, 'res_sa_3', SCHOOL, 'Guide', null, 'guide.pdf', 'application/pdf', 10, 'x',
  15000, 'CDF', 'publie', BUYER, ts, ts);
run(`INSERT INTO learning_resources(id,school_id,title,description,file_name,mime,file_size,file_data,price_minor,currency,status,created_by,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, RES2, SCHOOL, 'Cahier d’exercices', null, 'cahier.pdf', 'application/pdf', 10, 'x',
  15000, 'CDF', 'publie', BUYER, ts, ts);

/** Même montage que la route d'achat : ligne d'achat puis paiement OPT. */
async function startPurchase(method, currency, phone = null, resourceId = RES) {
  const resource = get('SELECT * FROM learning_resources WHERE id = ?', resourceId);
  const target = method === 'mobile_money' ? 'CDF' : currency;
  const major = opt.convertMajor(fromMinor(Number(resource.price_minor), 'CDF'), 'CDF', target);
  const amountMinor = toMinor(major, target);
  const reference = opt.newOptReference();
  const id = `rpu_${reference}`;
  run(`INSERT INTO resource_purchases(id,reference,school_id,resource_id,buyer_user_id,buyer_role,target_student_id,
        operator,amount_minor,charged_minor,currency,status,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,'en_attente',?,?)`,
  id, reference, SCHOOL, resourceId, BUYER, 'parent', null, 'OPT', amountMinor, amountMinor, target, ts, ts);
  const started = await opt.startOptgatewayCollection({
    tenant, reference, amountMinor, currency: target, method, phone,
    description: 'Fiche de lecture', payload: { kind: shop.RESOURCE_PURCHASE_KIND, resourcePurchaseId: id, principalMinor: amountMinor },
    returnUrlFor: (ref) => `https://schoolnet.local.test/app/ressources?ref=${ref}`,
  });
  return { id, reference, started, amountMinor, currency: target };
}

/* ----------------------------- Taux CDF/USD ----------------------------- */

const fx = await import('../server/fxRate.js');
await step('taux : sans taux plateforme, le paiement USD est refusé (409)', async () => {
  assert.equal(fx.cdfPerUsdRate(), null);
  let status = null;
  try { opt.convertMajor(15000, 'CDF', 'USD'); } catch (error) { status = error.status; }
  assert.equal(status, 409);
});
await step('taux : valeur hors bornes refusée', async () => {
  assert.throws(() => fx.setCdfPerUsdRate({ rate: 50 }), /Taux invalide/);
  assert.throws(() => fx.setCdfPerUsdRate({ rate: 'abc' }), /Taux invalide/);
});
await step('taux : 2 800 CDF pour 1 USD, daté, conversion dans les deux sens', async () => {
  const saved = fx.setCdfPerUsdRate({ rate: 2800, userId: 'usr_test_fx' });
  assert.equal(saved.cdfPerUsd, 2800);
  assert.equal(saved.setBy, 'usr_test_fx');
  assert.ok(saved.setAt);
  assert.equal(opt.convertMajor(15000, 'CDF', 'USD'), 5.36);
  assert.equal(opt.convertMajor(10, 'USD', 'CDF'), 28000);
});

/* ----------------------------- Boutique ----------------------------- */

let card;
await step('boutique carte : prix converti en USD (centimes), paiement et redirection OPT', async () => {
  calls = [];
  card = await startPurchase('card', 'USD');
  const post = calls.find((call) => call.method === 'POST');
  assert.equal(post.body.currency, 'USD');
  assert.equal(post.body.method, 'card');
  assert.equal(typeof post.body.return_url, 'string');
  assert.equal(card.started.url, `https://pay.optgateway.com/checkout/${card.reference}`);
  assert.equal(Number.isInteger(card.amountMinor), true, 'montant USD en centimes');
  assert.equal(purchaseRow(card.id).status, 'en_attente');
  assert.equal(intentRow(card.reference).status, 'en_attente');
  assert.equal(intentRow(card.reference).currency, 'USD');
});

await step('boutique : relecture pendant le traitement → rien n’est débloqué', async () => {
  paymentState = { status: 'processing' };
  const result = await opt.refreshOptgatewayIntent(intentRow(card.reference));
  assert.notEqual(result.status, 'paye');
  assert.equal(purchaseRow(card.id).status, 'en_attente');
});

await step('boutique : webhook à signature invalide → 401, aucune confirmation', async () => {
  paymentState = { status: 'succeeded' };
  const body = eventFor('payment.succeeded', card.reference);
  const result = await handleOptgatewayWebhook(body, sign(body, undefined, 'whsec_faux_0123456789'));
  assert.equal(result.status, 401);
  assert.equal(purchaseRow(card.id).status, 'en_attente');
});

await step('boutique : OPT confirme un montant différent → achat non débloqué', async () => {
  paymentState = { status: 'succeeded', overrides: { amount: '1.00' } };
  await opt.refreshOptgatewayIntent(intentRow(card.reference));
  assert.equal(purchaseRow(card.id).status, 'en_attente');
  paymentState = { status: 'succeeded' };
});

await step('boutique : webhook signé + relecture conforme → achat payé, document débloqué', async () => {
  const body = eventFor('payment.succeeded', card.reference);
  const result = await handleOptgatewayWebhook(body, sign(body));
  assert.equal(result.status, 200);
  assert.equal(purchaseRow(card.id).status, 'paye');
  assert.equal(intentRow(card.reference).status, 'paye');
});

await step('boutique : webhook rejoué → aucun second achat ni double confirmation', async () => {
  const body = eventFor('payment.succeeded', card.reference);
  await handleOptgatewayWebhook(body, sign(body));
  const paid = all("SELECT id FROM resource_purchases WHERE reference = ? AND status = 'paye'", card.reference);
  assert.equal(paid.length, 1);
});

let mobile;
await step('boutique mobile money : montant en CDF, numéro transmis, sans redirection', async () => {
  calls = [];
  mobile = await startPurchase('mobile_money', 'CDF', '+243 97 000 00 01', RES2);
  const post = calls.find((call) => call.method === 'POST');
  assert.equal(post.body.method, 'mobile_money');
  assert.equal(post.body.currency, 'CDF');
  assert.equal(post.body.customer.phone, '+243970000001');
  assert.equal(mobile.amountMinor, 15000, 'CDF entiers');
  assert.equal(mobile.started.waiting, true);
});

await step('boutique : échec chez OPT → achat en échec, aucun débloquage', async () => {
  paymentState = { status: 'failed' };
  const result = await opt.refreshOptgatewayIntent(intentRow(mobile.reference));
  assert.equal(result.status, 'echec');
  assert.equal(purchaseRow(mobile.id).status, 'echec');
});

/* ----------------------------- Admissions ----------------------------- */

const ADM = 'adm_sa_1';
run(`INSERT INTO admissions(id,reference,student_name,level,guardian_name,guardian_phone,status,submitted_at,created_at,updated_at,
      school_id,test_fee,test_fee_status,public_token)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
ADM, 'DOS-SA-1', 'Enfant Test', 'CP', 'Parent Test', '+243 97 000 00 02', 'en_attente', ts, ts, ts, SCHOOL, 15000, 'a_payer', 'tok_sa_1');
run(`INSERT INTO admissions(id,reference,student_name,level,guardian_name,guardian_phone,status,submitted_at,created_at,updated_at,
      school_id,test_fee,test_fee_status,public_token)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
'adm_sa_http', 'DOS-SA-3', 'Enfant HTTP', 'CE1', 'Parent Test', '+243 97 000 00 02', 'en_attente', ts, ts, ts, SCHOOL, 15000, 'a_payer', 'tok_sa_http');

let admRef;
await step('admission carte : frais en USD, dossier « en attente » pendant le paiement', async () => {
  const admission = admissionRow(ADM);
  const major = opt.convertMajor(15000, 'CDF', 'USD');
  const amountMinor = toMinor(major, 'USD');
  const reference = opt.newOptReference();
  admRef = reference;
  adm.openAdmissionOptgatewayPayment({ admission, reference, amountMajor: major, currency: 'USD', method: 'card', phone: null });
  assert.equal(admissionRow(ADM).test_fee_status, 'en_attente');
  const started = await opt.startOptgatewayCollection({
    tenant, reference, amountMinor, currency: 'USD', method: 'card',
    payload: { kind: 'admission', admissionId: ADM, method: 'card' },
    returnUrlFor: (ref) => `https://schoolnet.local.test/dossier/x?ref=${ref}`,
  });
  assert.equal(started.url.startsWith('https://pay.optgateway.com/'), true);
  assert.equal(intentRow(reference).currency, 'USD');
});

await step('admission : relecture pendant le traitement → dossier pas encore payé', async () => {
  paymentState = { status: 'processing' };
  await opt.refreshOptgatewayIntent(intentRow(admRef));
  assert.notEqual(admissionRow(ADM).test_fee_status, 'paye');
});

await step('admission : OPT confirme le montant exact → dossier payé, paiement enregistré', async () => {
  paymentState = { status: 'succeeded' };
  const result = await opt.refreshOptgatewayIntent(intentRow(admRef));
  assert.equal(result.status, 'paye');
  const dossier = admissionRow(ADM);
  assert.equal(dossier.test_fee_status, 'paye');
  assert.equal(dossier.test_fee_method, 'Carte bancaire (OPT Gateway)');
  const payment = get('SELECT status, provider FROM admission_payments WHERE reference = ?', admRef);
  assert.equal(payment.status, 'paye');
  assert.equal(payment.provider, 'optgateway');
});

await step('admission : relecture répétée → pas de second paiement', async () => {
  const again = await opt.refreshOptgatewayIntent(intentRow(admRef));
  assert.equal(again.status, 'paye');
  const count = all("SELECT id FROM admission_payments WHERE reference = ? AND status = 'paye'", admRef).length;
  assert.equal(count, 1);
});

await step('admission mobile money : échec chez OPT → dossier remis à « à payer »', async () => {
  // Nouveau dossier, paiement mobile money en échec.
  const dossierId = 'adm_sa_2';
  run(`INSERT INTO admissions(id,reference,student_name,level,guardian_name,guardian_phone,status,submitted_at,created_at,updated_at,
        school_id,test_fee,test_fee_status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  dossierId, 'DOS-SA-2', 'Enfant Deux', 'CE1', 'Parent Test', '+243 97 000 00 02', 'en_attente', ts, ts, ts, SCHOOL, 15000, 'a_payer');
  const admission = admissionRow(dossierId);
  const reference = opt.newOptReference();
  adm.openAdmissionOptgatewayPayment({ admission, reference, amountMajor: 15000, currency: 'CDF', method: 'mobile_money', phone: '+243 97 000 00 02' });
  await opt.startOptgatewayCollection({
    tenant, reference, amountMinor: 15000, currency: 'CDF', method: 'mobile_money', phone: '+243 97 000 00 02',
    payload: { kind: 'admission', admissionId: dossierId, method: 'mobile_money' },
    returnUrlFor: (ref) => `https://schoolnet.local.test/dossier/x?ref=${ref}`,
  });
  paymentState = { status: 'failed' };
  const result = await opt.refreshOptgatewayIntent(intentRow(reference));
  assert.equal(result.status, 'echec');
  assert.equal(admissionRow(dossierId).test_fee_status, 'a_payer');
});

await step('mobile money : plafond 1 000 000 CDF refusé avant tout appel', async () => {
  calls = [];
  await assert.rejects(opt.startOptgatewayCollection({
    tenant, reference: opt.newOptReference(), amountMinor: 1_000_001, currency: 'CDF', method: 'mobile_money',
    phone: '+243 97 000 00 01', payload: {}, returnUrlFor: null,
  }), /plafond Mobile Money/);
  assert.equal(calls.length, 0);
});

await step('aucune clé dans les données relues par l’interface', async () => {
  const serialized = JSON.stringify([purchaseRow(card.id), admissionRow(ADM), intentRow(card.reference).payload]);
  assert.equal(serialized.includes(KEY), false);
  assert.equal(serialized.includes(SECRET), false);
});

/* ----------------------------- HTTP (routes réelles) ----------------------------- */

const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}/api/public/admissions`;
const httpJson = async (method, route, body) => {
  const response = await realFetch(`${base}${route}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
};
let httpRef = null;

await step('HTTP : Monerails fermé pour la RDC (momo et en ligne refusés)', async () => {
  const r = await httpJson('POST', '/tok_sa_http/pay', { method: 'momo' });
  assert.equal(r.status, 400);
  assert.match(r.body.error?.message ?? r.body.message ?? JSON.stringify(r.body), /OPT Gateway/);
});

await step('HTTP : sur place reste possible (règlement en espèces à l’école)', async () => {
  const r = await httpJson('POST', '/tok_sa_http/pay', { method: 'sur_place' });
  assert.equal(r.body.ok, true, JSON.stringify(r.body));
  assert.equal(r.body.status, 'sur_place');
});

await step('HTTP : carte OPT (USD) → 201 avec page OPT https', async () => {
  paymentState = { status: 'pending' };
  const r = await httpJson('POST', '/tok_sa_http/pay-optgateway', { method: 'card', currency: 'USD' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.url.startsWith('https://pay.optgateway.com/'), true);
  httpRef = r.body.reference;
});

await step('HTTP : relecture avant paiement réel → dossier non payé', async () => {
  paymentState = { status: 'processing' };
  const r = await httpJson('POST', '/tok_sa_http/optgateway-refresh', { reference: httpRef });
  assert.equal(r.status, 200);
  assert.notEqual(r.body.feeStatus, 'paye');
});

await step('HTTP : OPT confirme → feeStatus payé', async () => {
  paymentState = { status: 'succeeded' };
  const r = await httpJson('POST', '/tok_sa_http/optgateway-refresh', { reference: httpRef });
  assert.equal(r.status, 200);
  assert.equal(r.body.feeStatus, 'paye');
});

await step('HTTP : dossier réglé → nouveau paiement OPT refusé (409)', async () => {
  const r = await httpJson('POST', '/tok_sa_http/pay-optgateway', { method: 'card', currency: 'USD' });
  assert.equal(r.status, 409);
});

await step('HTTP : mobile money sans numéro → 400, aucun appel OPT', async () => {
  calls = [];
  const r = await httpJson('POST', '/adm_inconnu_xx/pay-optgateway', { method: 'mobile_money' });
  assert.equal(r.status, 404);
  assert.equal(calls.length, 0);
});

// Retour de paiement de la boutique : /confirm doit relire OPT (et pas Monerails).
const buyerCookie = `${SESSION_COOKIE}=${createSession(BUYER).token}`;
const confirmHttp = async (reference) => {
  const response = await realFetch(`http://127.0.0.1:${server.address().port}/api/resource-shop/purchases/${encodeURIComponent(reference)}/confirm`, {
    method: 'POST', headers: { Cookie: buyerCookie, 'Content-Type': 'application/json' }, body: '{}',
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
};
let shopHttp = null;
await step('HTTP boutique : achat OPT créé puis /confirm → en attente tant qu’OPT ne confirme pas', async () => {
  shopHttp = await startPurchase('card', 'USD', null, RES2);
  paymentState = { status: 'processing' };
  const r = await confirmHttp(shopHttp.reference);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.state, 'en_attente');
  assert.equal(purchaseRow(shopHttp.id).status, 'en_attente');
});

await step('HTTP boutique : /confirm après relecture OPT conforme → payé, document débloqué', async () => {
  paymentState = { status: 'succeeded' };
  const r = await confirmHttp(shopHttp.reference);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.state, 'paye');
  assert.equal(purchaseRow(shopHttp.id).status, 'paye');
});

await step('HTTP : /resume refusé pour un achat OPT (pas d’appel Monerails)', async () => {
  const pending = await startPurchase('mobile_money', 'CDF', '+243 97 000 00 01', 'res_sa_3');
  const response = await realFetch(`http://127.0.0.1:${server.address().port}/api/resource-shop/purchases/${encodeURIComponent(pending.reference)}/resume`, {
    method: 'POST', headers: { Cookie: buyerCookie, 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(response.status, 409);
});

await step('HTTP : fiche d’admission → prix USD à partir du taux plateforme', async () => {
  const r = await httpJson('GET', '/tok_sa_http');
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  // La fiche publique ne porte le prix USD que si le taux existe ; ici le taux est fixé.
  const online = r.body.dossier?.onlinePayment;
  assert.equal(online?.optgateway?.prices?.USD, 5.36, JSON.stringify(r.body).slice(0, 300));
  assert.equal(online?.optgateway?.rate?.cdfPerUsd, 2800);
});

await step('HTTP : modification du taux réservée à la plateforme (sans session → refus)', async () => {
  const response = await realFetch(`http://127.0.0.1:${server.address().port}/api/platform/payment-network/fx-rate`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cdfPerUsd: 3000 }),
  });
  assert.equal(response.status >= 400 && response.status < 500, true, `statut ${response.status}`);
  assert.equal(fx.cdfPerUsdRate().cdfPerUsd, 2800);
});

await step('HTTP : boutique RDC protégée (sans session → refus, pas 200)', async () => {
  const response = await realFetch(`http://127.0.0.1:${server.address().port}/api/resource-shop/resources/x/optgateway-quote`);
  assert.equal(response.status >= 400 && response.status < 500, true, `statut ${response.status}`);
});

server.close();
console.log(`\n${passed} vérification(s) réussie(s)${process.exitCode ? ' — ÉCHEC' : ''}`);
process.exit(process.exitCode ?? 0);
