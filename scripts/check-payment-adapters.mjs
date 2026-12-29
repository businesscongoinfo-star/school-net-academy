// Contrôle des clients OPTGateway et PawaPay (sans appel réseau réel : faux fetch).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import * as opt from '../server/gateways/optgateway.js';
import * as pp from '../server/gateways/pawapay.js';

let passed = 0;
const check = (name, fn) => {
  try { fn(); passed += 1; console.log(`✔ ${name}`); }
  catch (error) { console.log(`✘ ${name} — ${error.message}`); process.exitCode = 1; }
};
const checkAsync = async (name, fn) => {
  try { await fn(); passed += 1; console.log(`✔ ${name}`); }
  catch (error) { console.log(`✘ ${name} — ${error.message}`); process.exitCode = 1; }
};
const jsonResponse = (status, body) => ({
  ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body),
});
const SECRET = 'whsec_test_0123456789abcdef';
const KEY = 'sk_test_0123456789abcdef';
const TOKEN = 'pp_sandbox_token_0123456789';
const sign = (body, t, secret = SECRET) =>
  `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;

// --- OPTGateway : paiement direct (POST /v1/payments)
await checkAsync('paiement OPT : mobile money, requête correcte (method, customer.phone, Bearer)', async () => {
  let seen = null;
  const fetchImpl = async (url, init) => {
    seen = { url, init, json: JSON.parse(init.body) };
    return jsonResponse(200, { id: 'pay_abc123', status: 'pending', method: 'mobile_money', amount: '150000.00', currency: 'CDF', reference: 'FACT-1', next_action: { type: 'wait_for_customer' } });
  };
  const payment = await opt.createPayment({ apiKey: KEY, amount: 150000, currency: 'CDF', reference: 'FACT-1', method: 'mobile_money', phone: '+243 97 000 00 01', description: 'Frais', fetchImpl });
  assert.equal(seen.url, 'https://pay.optgateway.com/v1/payments');
  assert.equal(seen.init.headers.Authorization, `Bearer ${KEY}`);
  assert.equal(seen.json.method, 'mobile_money');
  assert.equal(seen.json.customer.phone, '+243970000001');
  assert.equal(seen.json.amount, '150000');
  assert.equal(payment.nextAction.type, 'wait_for_customer');
});
await checkAsync('paiement OPT : carte exige une adresse de retour HTTPS, sans numéro', async () => {
  let seen = null;
  const fetchImpl = async (url, init) => { seen = JSON.parse(init.body); return jsonResponse(200, { id: 'pay_card1', status: 'requires_action', next_action: { type: 'redirect', url: 'https://pay.optgateway.com/x' } }); };
  await assert.rejects(opt.createPayment({ apiKey: KEY, amount: 5, currency: 'USD', reference: 'C-1', method: 'card', returnUrl: 'http://insecure', fetchImpl }));
  const payment = await opt.createPayment({ apiKey: KEY, amount: 5, currency: 'USD', reference: 'C-1', method: 'card', returnUrl: 'https://ecole.cd/retour', fetchImpl });
  assert.equal(seen.return_url, 'https://ecole.cd/retour');
  assert.equal('customer' in seen, false);
  assert.equal(payment.nextAction.type, 'redirect');
});
await checkAsync('paiement OPT : illicocash et mobile money sans numéro valide refusés sans appel', async () => {
  let called = false;
  const fetchImpl = async () => { called = true; return jsonResponse(200, {}); };
  await assert.rejects(opt.createPayment({ apiKey: KEY, amount: 1000, currency: 'CDF', reference: 'X', method: 'illicocash', phone: '0970000001', fetchImpl }));
  await assert.rejects(opt.createPayment({ apiKey: KEY, amount: 1000, currency: 'CDF', reference: 'X', method: 'bitcoin', phone: '+243970000001', fetchImpl }));
  assert.equal(called, false);
});
await checkAsync('paiement OPT : erreur API lisible, clé jamais affichée', async () => {
  const fetchImpl = async () => jsonResponse(400, { error: { code: 'method_not_available', message: 'Moyen non actif', details: { available_methods: ['card'] } } });
  try {
    await opt.createPayment({ apiKey: KEY, amount: 1000, currency: 'CDF', reference: 'X', method: 'mobile_money', phone: '+243970000001', fetchImpl });
    assert.fail('aurait dû échouer');
  } catch (error) {
    assert.match(error.message, /method_not_available/);
    assert.equal(error.message.includes(KEY), false);
  }
});
await checkAsync('paiement OPT : relecture réussie = reconnu ; autre référence, montant ou statut refusés', async () => {
  const make = (payload) => async () => jsonResponse(200, payload);
  const expected = { reference: 'FACT-1', currency: 'CDF', amount: 150000 };
  const ok = await opt.retrievePayment({ apiKey: KEY, paymentId: 'pay_abc123', fetchImpl: make({ id: 'pay_abc123', status: 'succeeded', amount: '150000.00', currency: 'CDF', reference: 'FACT-1' }) });
  assert.equal(opt.paymentSucceeded(ok, expected), true);
  const pending = await opt.retrievePayment({ apiKey: KEY, paymentId: 'pay_abc123', fetchImpl: make({ id: 'pay_abc123', status: 'processing', amount: '150000.00', currency: 'CDF', reference: 'FACT-1' }) });
  assert.equal(opt.paymentSucceeded(pending, expected), false);
  const otherRef = await opt.retrievePayment({ apiKey: KEY, paymentId: 'pay_abc123', fetchImpl: make({ id: 'pay_abc123', status: 'succeeded', amount: '150000.00', currency: 'CDF', reference: 'FACT-2' }) });
  assert.equal(opt.paymentSucceeded(otherRef, expected), false);
  const lower = await opt.retrievePayment({ apiKey: KEY, paymentId: 'pay_abc123', fetchImpl: make({ id: 'pay_abc123', status: 'succeeded', amount: '1000.00', currency: 'CDF', reference: 'FACT-1' }) });
  assert.equal(opt.paymentSucceeded(lower, expected), false);
});
check('identifiant de paiement extrait d\'un webhook', () => {
  assert.equal(opt.paymentIdFromEvent({ type: 'payment.succeeded', data: { object: { id: 'pay_abc123' } } }), 'pay_abc123');
  assert.equal(opt.paymentIdFromEvent({ type: 'payment.succeeded' }), null);
});

check('événements webhook : confirmer, échouer ou ignorer', () => {
  assert.equal(opt.decideOptgatewayEvent('payment.succeeded'), 'confirm');
  assert.equal(opt.decideOptgatewayEvent('checkout.session.completed'), 'confirm');
  assert.equal(opt.decideOptgatewayEvent('payment.failed'), 'fail');
  assert.equal(opt.decideOptgatewayEvent('payment.expired'), 'fail');
  assert.equal(opt.decideOptgatewayEvent('payout.succeeded'), 'ignore');
  assert.equal(opt.decideOptgatewayEvent('payment.review_required'), 'ignore');
});

// --- OPTGateway : signature des webhooks
const now = 1_790_000_000;
const body = JSON.stringify({ id: 'evt_1', type: 'payment.succeeded', data: { object: { id: 'pay_abc123' } } });
check('webhook OPT : signature valide acceptée', () => assert.equal(opt.verifyWebhookSignature(body, sign(body, now), SECRET, now), true));
check('webhook OPT : corps modifié refusé', () => assert.equal(opt.verifyWebhookSignature(body.replace('pay_abc123', 'pay_zzz999'), sign(body, now), SECRET, now), false));
check('webhook OPT : mauvais secret refusé', () => assert.equal(opt.verifyWebhookSignature(body, sign(body, now, 'whsec_autre_0123456789'), SECRET, now), false));
check('webhook OPT : horodatage de plus de 5 min refusé', () => assert.equal(opt.verifyWebhookSignature(body, sign(body, now - 400), SECRET, now), false));
check('webhook OPT : en-tête absent ou incomplet refusé', () => {
  assert.equal(opt.verifyWebhookSignature(body, '', SECRET, now), false);
  assert.equal(opt.verifyWebhookSignature(body, `t=${now}`, SECRET, now), false);
  assert.equal(opt.verifyWebhookSignature(body, sign(body, now), '', now), false);
});
check('webhook OPT : corps brut (Buffer) accepté tel quel', () => assert.equal(opt.verifyWebhookSignature(Buffer.from(body), sign(body, now), SECRET, now), true));

// --- OPTGateway : montants
check('montant CDF entier accepté, décimales refusées', () => {
  assert.equal(opt.formatAmount(150000, 'CDF'), '150000');
  assert.throws(() => opt.formatAmount(1500.5, 'CDF'));
});
check('montant USD à deux décimales', () => {
  assert.equal(opt.formatAmount(12.5, 'USD'), '12.50');
  assert.throws(() => opt.formatAmount(12.345, 'USD'));
});
check('devise hors CDF/USD refusée', () => assert.throws(() => opt.formatAmount(10, 'EUR')));

// --- PawaPay : initiation
const DEP = crypto.randomUUID();
await checkAsync('dépôt PawaPay : requête sandbox correcte (MMO, numéro sans +)', async () => {
  let seen = null;
  const fetchImpl = async (url, init) => { seen = { url, init, json: JSON.parse(init.body) }; return jsonResponse(200, { depositId: DEP, status: 'ACCEPTED' }); };
  const result = await pp.initiateDeposit({
    token: TOKEN, environment: 'sandbox', depositId: DEP, phone: '+242 06 123 4567', provider: 'MTN_MOMO_COG',
    amount: '5000', currency: 'XAF', clientReferenceId: 'INV-2026-0001', customerMessage: 'Frais scolaires', fetchImpl,
  });
  assert.equal(seen.url, 'https://api.sandbox.pawapay.io/v2/deposits');
  assert.equal(seen.init.headers.Authorization, `Bearer ${TOKEN}`);
  assert.deepEqual(seen.json.payer, { type: 'MMO', accountDetails: { phoneNumber: '242061234567', provider: 'MTN_MOMO_COG' } });
  assert.equal(result.status, 'ACCEPTED');
});
await checkAsync('dépôt PawaPay : identifiant non UUID v4 et message trop court refusés sans appel', async () => {
  let called = false;
  const fetchImpl = async () => { called = true; return jsonResponse(200, {}); };
  await assert.rejects(pp.initiateDeposit({ token: TOKEN, environment: 'sandbox', depositId: 'pas-un-uuid', phone: '242061234567', provider: 'X', amount: '10', currency: 'XAF', clientReferenceId: 'R', customerMessage: 'Bonjour', fetchImpl }));
  await assert.rejects(pp.initiateDeposit({ token: TOKEN, environment: 'sandbox', depositId: DEP, phone: '242061234567', provider: 'X', amount: '10', currency: 'XAF', clientReferenceId: 'R', customerMessage: 'ab', fetchImpl }));
  assert.equal(called, false);
});

// --- PawaPay : statut réel
await checkAsync('statut PawaPay : COMPLETED conforme = payé ; FAILED ou introuvable = non payé', async () => {
  const make = (payload) => async () => jsonResponse(200, payload);
  const expected = { depositId: DEP, currency: 'XAF', amount: '5000', clientReferenceId: 'INV-2026-0001' };
  const data = (status, extra = {}) => ({ status: 'FOUND', data: { depositId: DEP, status, amount: '5000.00', currency: 'XAF', clientReferenceId: 'INV-2026-0001', ...extra } });
  const done = await pp.getDeposit({ token: TOKEN, environment: 'sandbox', depositId: DEP, fetchImpl: make(data('COMPLETED')) });
  assert.equal(pp.depositPaid(done, expected), true);
  const failed = await pp.getDeposit({ token: TOKEN, environment: 'sandbox', depositId: DEP, fetchImpl: make(data('FAILED')) });
  assert.equal(pp.depositPaid(failed, expected), false);
  const missing = await pp.getDeposit({ token: TOKEN, environment: 'sandbox', depositId: DEP, fetchImpl: make({ status: 'NOT_FOUND' }) });
  assert.equal(pp.depositPaid(missing, expected), false);
  const wrongAmount = await pp.getDeposit({ token: TOKEN, environment: 'sandbox', depositId: DEP, fetchImpl: make(data('COMPLETED', { amount: '1000.00' })) });
  assert.equal(pp.depositPaid(wrongAmount, expected), false);
});

// --- Numéros
check('numéro PawaPay : chiffres seulement, 8 à 15', () => {
  assert.equal(pp.normalizeMsisdn('+242 06-123 45 67'), '242061234567');
  assert.throws(() => pp.normalizeMsisdn('12'));
  assert.throws(() => pp.normalizeMsisdn('abc'));
});

console.log(`\n${passed} vérification(s) réussie(s)${process.exitCode ? ' — ÉCHEC' : ''}`);
