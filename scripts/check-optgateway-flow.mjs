#!/usr/bin/env node
/**
 * Parcours OPT Gateway (paiement direct) de bout en bout, sur une base temporaire.
 * L'API OPT Gateway est simulée : aucun appel réseau réel, aucun argent.
 * Vérifie : création, webhook signé, relecture avant confirmation, montant exact,
 * idempotence, refus de signature invalide, et libellé du moyen sur la facture.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

Object.assign(process.env, {
  NODE_ENV: 'test', DB_FILE: ':memory:', SEED_DEMO: '0', STUDENT_PORTAL_PILOT: '0',
  SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', SUPABASE_SECRET_KEY: '',
  MAIL_PROVIDER: 'none', MAIL_RELAY_URL: '', MAIL_RELAY_SECRET: '', SMS_PROVIDER: '',
  SUPERADMIN_EMAIL: 'optgw-owner@example.test', SUPERADMIN_PASSWORD: 'OptgwSuperAdmin2026!',
  APP_URL: 'https://schoolnet.local.test', EMAIL_CODE_TEST_BYPASS: '1',
});

const { ready } = await import('../server/app.js');
await ready;
const { run, get } = await import('../server/db.js');
const pn = await import('../server/paymentNetwork.js');
const opt = await import('../server/optgatewayPayments.js');
const { setSetting } = await import('../server/settings.js');

const KEY = 'sk_test_0123456789abcdef';
const SECRET = 'whsec_test_0123456789abcdef';
const SCHOOL = 'tnt_optgw';
const ts = new Date().toISOString();
run(`INSERT INTO tenants(id,name,kind,institution_type,country,country_code,currency,status,created_at,updated_at)
  VALUES(?,?,?,?,?,?,?,?,?,?)`, SCHOOL, 'École OPT', 'school', 'primaire', 'Congo-Brazzaville', 'CG', 'CDF', 'active', ts, ts);
run(`INSERT INTO students(id,matricule,first_name,last_name,gender,status,student_type,school_id,created_at,updated_at)
  VALUES('stu_optgw','OPT-1','Ada','Test','F','actif','eleve',?,?,?)`, SCHOOL, ts, ts);

function makeInvoice(id, currency, netMinor) {
  run(`INSERT INTO invoices(id,reference,school_id,student_id,currency,gross_minor,discount_minor,net_minor,paid_minor,status,issued_at,due_date,created_at,updated_at)
    VALUES(?,?,?,?,?,?,0,?,0,'emise',?,?,?,?)`, id, `FACT-${id}`, SCHOOL, 'stu_optgw', currency, netMinor, netMinor, ts, '2026-12-31', ts, ts);
  run(`INSERT INTO invoice_items(id,invoice_id,label,amount_minor,position) VALUES(?,?,?,?,0)`, `it_${id}`, id, 'Scolarité', netMinor);
  return get('SELECT * FROM invoices WHERE id = ?', id);
}

// Passerelle OPT Gateway non prête (sans secret) : refusée.
const incomplete = pn.createGateway({ label: 'OPT incomplète', adapter: 'optgateway', countries: ['CG'], apiKey: KEY });
let calls = [];
let paymentState = { status: 'pending' };
// Identifiant unique par paiement, comme chez OPT Gateway : pay_<référence>.
const paymentIdOf = (reference) => `pay_${reference}`;
const paymentFor = (reference, overrides = {}) => ({
  id: paymentIdOf(reference), status: paymentState.status, method: 'mobile_money',
  amount: '150000.00', currency: 'CDF', reference,
  next_action: { type: 'wait_for_customer' }, ...overrides,
});
globalThis.fetch = async (url, init = {}) => {
  calls.push({ url: String(url), method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : null });
  const json = (status, body) => ({ ok: status < 300, status, text: async () => JSON.stringify(body) });
  if (String(url).endsWith('/v1/payments') && init.method === 'POST') {
    const body = JSON.parse(init.body);
    return json(200, paymentFor(body.reference, { method: body.method, amount: body.amount + '.00', currency: body.currency }));
  }
  const match = String(url).match(/\/v1\/payments\/pay_(.+)$/);
  if (match) return json(200, paymentFor(match[1]));
  return json(404, { error: { code: 'not_found', message: 'inconnu' } });
};

let passed = 0;
const step = async (name, fn) => {
  try { await fn(); passed += 1; console.log(`✔ ${name}`); }
  catch (error) { console.log(`✘ ${name} — ${error.message}`); console.log(error.stack.split('\n').slice(0,4).join(' | ')); process.exitCode = 1; }
};
const sign = (body, t = Math.floor(Date.now() / 1000), secret = SECRET) =>
  `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
const eventFor = (type, reference) => JSON.stringify({ id: `evt_${type}_${reference}`, type, data: { object: { id: paymentIdOf(reference) } } });
const invoiceRow = (id) => get('SELECT * FROM invoices WHERE id = ?', id);
const intentRow = (ref) => get('SELECT * FROM payment_intents WHERE reference = ?', ref);

await step('passerelle sans secret du webhook : paiement refusé, aucun appel réseau', async () => {
  calls = [];
  const invoice = makeInvoice('inv_a', 'CDF', 150000);
  await assert.rejects(opt.startOptgatewayInvoicePayment({ schoolId: SCHOOL, tenant: { country_code: 'CG' }, invoice,
    amountMinor: 150000, method: 'mobile_money', phone: '+242 06 123 4567' }), /Aucune passerelle OPT Gateway/);
  assert.equal(calls.length, 0);
  pn.deleteGateway(incomplete.id);
});

// Passerelle complète : clé + secret + pays Congo-Brazzaville + moyens mobile money et carte.
const gateway = pn.createGateway({ label: 'OPT Congo', adapter: 'optgateway', countries: ['CG'],
  apiKey: KEY, webhookSecret: SECRET, methods: { mobile_money: true, card: true } });
const tenant = { country_code: 'CG' };
let started;

await step('mobile money : intention créée, moyen et numéro envoyés à OPT Gateway', async () => {
  calls = [];
  const invoice = makeInvoice('inv_mm', 'CDF', 150000);
  started = await opt.startOptgatewayInvoicePayment({ schoolId: SCHOOL, tenant, invoice,
    amountMinor: 150000, method: 'mobile_money', phone: '+242 06 123 4567', description: 'Frais' });
  assert.equal(started.nextAction.type, 'wait_for_customer');
  const post = calls.find((call) => call.method === 'POST');
  assert.equal(post.url, 'https://pay.optgateway.com/v1/payments');
  assert.equal(post.body.method, 'mobile_money');
  assert.equal(post.body.amount, '150000');
  assert.equal(post.body.customer.phone, '+242061234567');
  assert.ok(started.reference.startsWith('OPT-'), 'référence préfixée OPT-');
  const intent = intentRow(started.reference);
  assert.equal(intent.status, 'en_attente');
  assert.equal(intent.external_ref, 'pay_' + started.reference);
  assert.equal(intent.provider, 'optgateway');
});

await step('une seconde tentative sur la même facture est refusée tant que la première est en attente', async () => {
  await assert.rejects(opt.startOptgatewayInvoicePayment({ schoolId: SCHOOL, tenant, invoice: invoiceRow('inv_mm'),
    amountMinor: 150000, method: 'mobile_money', phone: '+242061234567' }), /déjà en attente/);
});

await step('webhook à signature invalide : 401, aucune confirmation', async () => {
  paymentState = { status: 'succeeded', reference: started.reference };
  const body = eventFor('payment.succeeded', started.reference);
  const result = await opt.handleOptgatewayWebhook(body, sign(body, undefined, 'whsec_faux_0123456789'));
  assert.equal(result.status, 401);
  assert.equal(invoiceRow('inv_mm').paid_minor, 0);
});

await step('webhook signé mais paiement encore en cours chez OPT Gateway : pas de confirmation', async () => {
  paymentState = { status: 'processing', reference: started.reference };
  const body = eventFor('payment.succeeded', started.reference);
  const result = await opt.handleOptgatewayWebhook(body, sign(body));
  assert.equal(result.status, 200);
  assert.equal(invoiceRow('inv_mm').paid_minor, 0);
  assert.equal(intentRow(started.reference).status, 'en_attente');
});

await step('webhook signé, paiement réussi mais montant différent : refusé', async () => {
  paymentState = { status: 'succeeded', reference: started.reference };
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/v1/payments/pay_')) return { ok: true, status: 200, text: async () => JSON.stringify(paymentFor(started.reference, { amount: '1000.00' })) };
    return original(url, init);
  };
  const body = eventFor('payment.succeeded', started.reference);
  await opt.handleOptgatewayWebhook(body, sign(body));
  globalThis.fetch = original;
  assert.equal(invoiceRow('inv_mm').paid_minor, 0);
  assert.equal(intentRow(started.reference).status, 'en_attente');
});

await step('webhook signé, paiement réussi et conforme : facture payée, moyen « Mobile Money »', async () => {
  const body = eventFor('payment.succeeded', started.reference);
  paymentState = { status: 'succeeded', reference: started.reference };
  const result = await opt.handleOptgatewayWebhook(body, sign(body));
  assert.equal(result.status, 200);
  assert.equal(invoiceRow('inv_mm').paid_minor, 150000);
  assert.equal(intentRow(started.reference).status, 'paye');
  const payment = get('SELECT * FROM payments WHERE invoice_id = ?', 'inv_mm');
  assert.equal(payment.method, 'Mobile Money');
  assert.equal(payment.provider_ref, 'pay_' + started.reference, 'référence fournisseur conservée');
});

await step('webhook rejoué : aucun second encaissement', async () => {
  const body = eventFor('payment.succeeded', started.reference);
  const result = await opt.handleOptgatewayWebhook(body, sign(body));
  assert.equal(result.status, 200);
  assert.equal(invoiceRow('inv_mm').paid_minor, 150000);
  assert.equal(get('SELECT COUNT(*) AS c FROM payments WHERE invoice_id = ?', 'inv_mm').c, 1);
});

await step('événement inconnu ou paiement inconnu : ignoré sans effet', async () => {
  const body = JSON.stringify({ id: 'evt_x', type: 'payout.succeeded', data: { object: { id: 'pay_inconnu' } } });
  const result = await opt.handleOptgatewayWebhook(body, sign(body));
  assert.equal(result.body.ignored, 'paiement_inconnu');
});

await step('carte en dollars : montant en centimes, libellé « Carte bancaire », adresse de retour requise', async () => {
  calls = [];
  paymentState = { status: 'requires_action', reference: null };
  const invoice = makeInvoice('inv_card', 'USD', 1250);
  await assert.rejects(opt.startOptgatewayInvoicePayment({ schoolId: SCHOOL, tenant, invoice,
    amountMinor: 1250, method: 'card', returnUrlFor: () => 'http://pas-https' }), /HTTPS/);
  const cardIntent = await opt.startOptgatewayInvoicePayment({ schoolId: SCHOOL, tenant, invoice,
    amountMinor: 1250, method: 'card', returnUrlFor: (ref) => `https://schoolnet.local.test/app/paiements?paiement=reussi&ref=${encodeURIComponent(ref)}` })
    .catch((error) => ({ error }));
  if (cardIntent.error) throw cardIntent.error;
  assert.notEqual(cardIntent.reference, started.reference, 'deux paiements n’ont jamais la même référence');
  const post = calls.filter((call) => call.method === 'POST').at(-1);
  assert.equal(post.body.amount, '12.50');
  assert.equal(post.body.currency, 'USD');
  assert.equal(post.body.method, 'card');
  assert.equal('customer' in post.body, false);
  assert.ok(post.body.return_url.includes(`ref=${encodeURIComponent(cardIntent.reference)}`), 'retour de carte porte la référence');
  assert.equal(JSON.parse(intentRow(cardIntent.reference).payload).methodLabel, 'Carte bancaire');
  const body = eventFor('payment.succeeded', cardIntent.reference);
  paymentState = { status: 'succeeded', reference: cardIntent.reference, currency: 'USD' };
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/v1/payments/pay_')) return { ok: true, status: 200, text: async () => JSON.stringify(paymentFor(cardIntent.reference, { amount: '12.50', currency: 'USD' })) };
    return original(url, init);
  };
  await opt.handleOptgatewayWebhook(body, sign(body));
  globalThis.fetch = original;
  assert.equal(invoiceRow('inv_card').paid_minor, 1250);
  const payment = get('SELECT * FROM payments WHERE invoice_id = ?', 'inv_card');
  assert.equal(payment.method, 'Carte bancaire');
});

await step('carte encaissée en francs : converted_from (prix USD d’origine) → facture payée', async () => {
  calls = [];
  paymentState = { status: 'requires_action', reference: null };
  const invoice = makeInvoice('inv_conv', 'USD', 150); // prix d’origine : 1,50 USD
  const conv = await opt.startOptgatewayInvoicePayment({ schoolId: SCHOOL, tenant, invoice,
    amountMinor: 150, method: 'card',
    returnUrlFor: (ref) => `https://schoolnet.local.test/app/paiements?ref=${encodeURIComponent(ref)}` });
  const body = eventFor('payment.succeeded', conv.reference);
  paymentState = { status: 'succeeded', reference: conv.reference };
  const original = globalThis.fetch;
  // OPT Gateway renvoie le total en CDF, et le prix d’origine (1,50 USD) dans converted_from.
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/v1/payments/pay_')) {
      return { ok: true, status: 200, text: async () => JSON.stringify(paymentFor(conv.reference, {
        amount: '4200.00', currency: 'CDF',
        converted_from: { amount: '1.50', currency: 'USD', rate: 2800 },
      })) };
    }
    return original(url, init);
  };
  await opt.handleOptgatewayWebhook(body, sign(body));
  globalThis.fetch = original;
  assert.equal(invoiceRow('inv_conv').paid_minor, 150, 'facture USD soldée malgré l’encaissement en CDF');
  assert.equal(intentRow(conv.reference).status, 'paye');
});

await step('disponibilité : ouverte pour le Congo-Brazzaville (mobile money et carte)', async () => {
  const availability = opt.optgatewayAvailability(tenant);
  assert.equal(availability.available, true);
  assert.equal(availability.methods.mobile_money, true);
  assert.equal(availability.methods.card, true);
  assert.equal(opt.optgatewayAvailability({ country_code: 'FR' }).available, false, 'pays sans passerelle : indisponible');
});

// Les identifiants ne sortent jamais : la vue des intentions n'expose ni clé ni secret.
await step('vue facture : aucune clé ni secret exposé', async () => {
  const views = opt.optgatewayIntentsOfInvoice('inv_mm', SCHOOL);
  const text = JSON.stringify(views);
  assert.equal(text.includes(KEY), false);
  assert.equal(text.includes(SECRET), false);
  assert.equal(views.length, 1);
});

console.log(`\n${passed} vérification(s) réussie(s)${process.exitCode ? ' — ÉCHEC' : ''}`);
process.exit(process.exitCode ?? 0);
