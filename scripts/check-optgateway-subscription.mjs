#!/usr/bin/env node
/**
 * Abonnement d'une école payé par la PAGE DE PAIEMENT HÉBERGÉE OPT Gateway (« Méthode 2 »),
 * de bout en bout. L'API OPT Gateway est simulée : aucun appel réseau réel, aucun argent.
 * On crée une session de paiement (/v1/checkout/sessions) proposant les moyens actifs du
 * pays, on redirige vers son `url`, puis on confirme par le webhook signé
 * `checkout.session.completed` suivi d'une relecture (GET /v1/checkout/sessions/{id}).
 * Vérifie : garde pays, moyens proposés, montant exact (USD en centimes, CDF entier),
 * relecture avant activation, webhook signé, idempotence, refus d'un montant différent,
 * échec, fenêtre d'attente, course, délai dépassé, règle pays.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

Object.assign(process.env, {
  NODE_ENV: 'test', DB_FILE: ':memory:', SEED_DEMO: '0', STUDENT_PORTAL_PILOT: '0',
  SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', SUPABASE_SECRET_KEY: '',
  MAIL_PROVIDER: 'none', MAIL_RELAY_URL: '', MAIL_RELAY_SECRET: '', SMS_PROVIDER: '',
  SUPERADMIN_EMAIL: 'optsub-owner@example.test', SUPERADMIN_PASSWORD: 'OptSubSuperAdmin2026!',
  APP_URL: 'https://schoolnet.local.test', EMAIL_CODE_TEST_BYPASS: '1',
});

const { ready } = await import('../server/app.js');
await ready;
const { run, get, all } = await import('../server/db.js');
const pn = await import('../server/paymentNetwork.js');
const sub = await import('../server/subscriptions.js');
const opt = await import('../server/optgatewayPayments.js');
const { planById } = await import('../server/platform.js');

const KEY = 'sk_test_0123456789abcdef';
const SECRET = 'whsec_test_0123456789abcdef';
const ts = new Date().toISOString();
const insertTenant = (id, country, currency, paidUntil = null) => run(
  `INSERT INTO tenants(id,name,kind,institution_type,country,country_code,currency,status,plan,paid_until,created_at,updated_at)
   VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
  id, `École ${id}`, 'school', 'primaire', country === 'CD' ? 'RDC' : 'Congo-Brazzaville', country, currency,
  'actif', 'essentiel', paidUntil, ts, ts,
);
insertTenant('tnt_sub_cd', 'CD', 'CDF');
insertTenant('tnt_sub_cd2', 'CD', 'USD');
insertTenant('tnt_sub_cg', 'CG', 'XAF');
insertTenant('tnt_sub_stale', 'CD', 'USD');
insertTenant('tnt_sub_race', 'CD', 'USD');
insertTenant('tnt_sub_timeout', 'CD', 'USD');

// Sessions simulées : identifiant cs_<référence>, statut et moyen pilotés par le test.
// Statuts d'une session hébergée : open · completed · expired · cancelled.
let state = { status: 'open', method: 'card' };
let calls = [];
const created = {};
const sessionIdOf = (reference) => `cs_${reference}`;
const paymentIdOf = (reference) => `pay_${reference}`;
// La vraie API ne met PAS le moyen sur la session : elle expose payment_id (une fois
// « completed »), et le moyen se relit sur le paiement lié (GET /v1/payments/{id}).
const sessionFor = (reference, overrides = {}) => ({
  id: sessionIdOf(reference),
  object: 'checkout.session',
  url: `https://pay.optgateway.com/pay/${sessionIdOf(reference)}`,
  status: state.status,
  amount: created[reference]?.amount ?? '0',
  currency: created[reference]?.currency ?? 'USD',
  reference,
  methods: ['card', 'mobile_money'],
  payment_id: state.status === 'completed' ? paymentIdOf(reference) : null,
  completed_at: state.status === 'completed' ? new Date().toISOString() : null,
  ...overrides,
});
globalThis.fetch = async (url, init = {}) => {
  calls.push({ url: String(url), method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : null });
  const json = (status, body) => ({ ok: status < 300, status, text: async () => JSON.stringify(body) });
  if (String(url).endsWith('/v1/checkout/sessions') && init.method === 'POST') {
    const body = JSON.parse(init.body);
    created[body.reference] = { amount: body.amount, currency: body.currency };
    // Une session créée est « open » quel que soit l'état de suivi du test.
    return json(201, sessionFor(body.reference, { status: 'open', payment_id: null, completed_at: null }));
  }
  const session = String(url).match(/\/v1\/checkout\/sessions\/cs_(.+)$/);
  if (session) return json(200, sessionFor(session[1], { ...(state.overrides ?? {}) }));
  const payment = String(url).match(/\/v1\/payments\/pay_(.+)$/);
  if (payment) return json(200, {
    id: paymentIdOf(payment[1]), object: 'payment', status: 'succeeded',
    method: state.method, reference: payment[1],
    amount: created[payment[1]]?.amount ?? '0', currency: created[payment[1]]?.currency ?? 'USD',
  });
  return json(404, { error: { code: 'not_found', message: 'inconnu' } });
};

let passed = 0;
const step = async (name, fn) => {
  try { await fn(); passed += 1; console.log(`✔ ${name}`); }
  catch (error) { console.log(`✘ ${name} — ${error.message}`); process.exitCode = 1; }
};
const sign = (body, t = Math.floor(Date.now() / 1000), secret = SECRET) =>
  `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
const eventFor = (type, reference) => JSON.stringify({ id: `evt_${type}_${reference}`, type, data: { object: { id: sessionIdOf(reference) } } });
const completedEvent = (reference) => eventFor('checkout.session.completed', reference);
const tenantRow = (id) => get('SELECT * FROM tenants WHERE id = ?', id);
const intentRow = (ref) => get('SELECT * FROM payment_intents WHERE reference = ?', ref);
const subsOf = (tenantId) => all('SELECT * FROM subscriptions WHERE tenant_id = ?', tenantId);
const returnUrlFor = (reference) => `https://schoolnet.local.test/paiement/succes?ref=${encodeURIComponent(reference)}`;
const plan = planById('essentiel');

await step('pays sans passerelle OPT configurée : paiement refusé, aucun appel réseau', async () => {
  calls = [];
  const result = await sub.startOptgatewaySubscriptionCheckout({
    tenant: tenantRow('tnt_sub_cg'), plan: 'essentiel', currency: 'USD', returnUrlFor,
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 409);
  assert.match(result.error, /pas encore activé pour votre pays/);
  assert.equal(calls.length, 0);
  assert.equal(sub.optgatewayCardAvailable(tenantRow('tnt_sub_cg')), false);
});

await step('RDC sans passerelle OPT prête : refus clair, aucun appel réseau', async () => {
  calls = [];
  const result = await sub.startOptgatewaySubscriptionCheckout({
    tenant: tenantRow('tnt_sub_cd'), plan: 'essentiel', currency: 'USD', returnUrlFor,
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 409);
  assert.equal(calls.length, 0);
  assert.equal(sub.optgatewayCardAvailable(tenantRow('tnt_sub_cd')), false);
});

// Passerelle complète pour la RDC : clé, secret, carte + mobile money.
const gateway = pn.createGateway({ label: 'OPT RDC', adapter: 'optgateway', countries: ['CD'],
  apiKey: KEY, webhookSecret: SECRET, methods: { mobile_money: true, card: true } });

await step('passerelle prête : OPT offert en RDC, prix en USD (centimes) et CDF (entier)', async () => {
  assert.equal(sub.optgatewayCardAvailable(tenantRow('tnt_sub_cd')), true);
  assert.equal(sub.optgatewayCardAvailable(tenantRow('tnt_sub_cg')), false, 'hors RDC : indisponible');
  const usd = sub.optgatewayCardQuote(plan, 'USD', 1);
  const cdf = sub.optgatewayCardQuote(plan, 'CDF', 1);
  assert.equal(usd.currency, 'USD');
  assert.equal(usd.amountMinor, Math.round(usd.amountMajor * 100), 'USD en centimes');
  assert.equal(cdf.currency, 'CDF');
  assert.equal(Number.isInteger(cdf.amountMajor), true, 'CDF entier');
  assert.equal(cdf.amountMinor, cdf.amountMajor, 'CDF sans décimales');
  assert.equal(sub.optgatewayCardQuote(plan, 'EUR', 1), null, 'devise non proposée');
});

let started;
await step('USD : session hébergée créée, tous les moyens actifs proposés, redirection OPT', async () => {
  calls = [];
  state = { status: 'open', method: 'card' };
  started = await sub.startOptgatewaySubscriptionCheckout({
    tenant: tenantRow('tnt_sub_cd'), plan: 'essentiel', currency: 'USD', months: 1, returnUrlFor,
  });
  assert.equal(started.ok, true, started.error);
  assert.equal(started.url, `https://pay.optgateway.com/pay/cs_${started.reference}`, 'redirection vers la page hébergée');
  assert.ok(started.reference.startsWith('ABO-'));
  const post = calls.find((call) => call.method === 'POST');
  assert.equal(post.url, 'https://pay.optgateway.com/v1/checkout/sessions');
  assert.equal(post.body.currency, 'USD');
  assert.equal(post.body.amount, sub.optgatewayCardQuote(plan, 'USD', 1).amountMajor.toFixed(2));
  assert.deepEqual([...post.body.methods].sort(), ['card', 'mobile_money'], 'moyens actifs proposés sur la page');
  assert.equal(post.body.return_url, returnUrlFor(started.reference), 'page de retour du site');
  const intent = intentRow(started.reference);
  assert.equal(intent.status, 'en_attente');
  assert.equal(intent.provider, 'optgateway');
  assert.equal(intent.invoice_id, null, 'aucune facture d’élève');
  assert.equal(intent.external_ref, sessionIdOf(started.reference), 'la session cs_… est mémorisée');
  assert.equal(intent.currency, 'USD');
  assert.equal(JSON.parse(intent.payload).kind, 'subscription');
  assert.equal(JSON.parse(intent.payload).flow, 'checkout_session');
});

await step('une seconde demande est refusée tant que la première est en attente', async () => {
  const again = await sub.startOptgatewaySubscriptionCheckout({
    tenant: tenantRow('tnt_sub_cd'), plan: 'essentiel', currency: 'CDF', returnUrlFor,
  });
  assert.equal(again.ok, false);
  assert.equal(again.status, 409);
});

await step('relecture pendant que la session est ouverte : rien n’est activé', async () => {
  state = { status: 'open', method: 'card' };
  const before = tenantRow('tnt_sub_cd').paid_until;
  const outcome = await sub.reconcileSubscription(started.reference);
  assert.equal(outcome.state, 'en_attente');
  assert.equal(tenantRow('tnt_sub_cd').paid_until, before);
  assert.equal(subsOf('tnt_sub_cd').length, 0);
});

await step('webhook à signature invalide : 401, aucune activation', async () => {
  state = { status: 'completed', method: 'card' };
  const body = completedEvent(started.reference);
  const result = await opt.handleOptgatewayWebhook(body, sign(body, undefined, 'whsec_faux_0123456789'));
  assert.equal(result.status, 401);
  assert.equal(subsOf('tnt_sub_cd').length, 0);
});

await step('webhook signé, session « completed » mais montant différent : refusé', async () => {
  state = { status: 'completed', method: 'card', overrides: { amount: '1.00' } };
  const body = completedEvent(started.reference);
  await opt.handleOptgatewayWebhook(body, sign(body));
  assert.equal(intentRow(started.reference).status, 'en_attente');
  assert.equal(subsOf('tnt_sub_cd').length, 0, 'aucun abonnement créé sur un montant faux');
  state = { status: 'completed', method: 'card' };
});

await step('webhook signé, session conforme : abonnement activé en USD (moyen « carte »)', async () => {
  const body = completedEvent(started.reference);
  const result = await opt.handleOptgatewayWebhook(body, sign(body));
  assert.equal(result.status, 200);
  assert.equal(intentRow(started.reference).status, 'paye');
  const subs = subsOf('tnt_sub_cd');
  assert.equal(subs.length, 1);
  assert.equal(subs[0].currency, 'USD', 'la devise payée est enregistrée');
  assert.equal(subs[0].method, 'carte', 'le moyen relu chez OPT est enregistré');
  assert.equal(subs[0].plan, 'essentiel');
  assert.ok(tenantRow('tnt_sub_cd').paid_until, 'la période est ouverte');
  assert.equal(tenantRow('tnt_sub_cd').status, 'actif');
});

await step('webhook rejoué et relecture ensuite : aucun second abonnement', async () => {
  const body = completedEvent(started.reference);
  await opt.handleOptgatewayWebhook(body, sign(body));
  const outcome = await sub.reconcileSubscription(started.reference);
  assert.equal(outcome.state, 'paye');
  assert.equal(outcome.alreadyConfirmed, true);
  assert.equal(subsOf('tnt_sub_cd').length, 1);
});

await step('page de retour : statut public sans donnée sensible', async () => {
  const pub = sub.publicSubscriptionState(started.reference);
  assert.equal(pub.found, true);
  assert.equal(pub.status, 'paye');
  assert.equal(pub.currency, 'USD');
  assert.equal(JSON.stringify(pub).includes(KEY), false);
  assert.equal(JSON.stringify(pub).includes('whsec_'), false);
});

await step('paiement en CDF : montant entier, activation sur relecture de la session', async () => {
  state = { status: 'open', method: 'mobile_money' };
  const cdf = await sub.startOptgatewaySubscriptionCheckout({
    tenant: tenantRow('tnt_sub_cd2'), plan: 'essentiel', currency: 'CDF', returnUrlFor,
  });
  assert.equal(cdf.ok, true, cdf.error);
  assert.equal(Number.isInteger(cdf.amount), true);
  assert.equal(intentRow(cdf.reference).currency, 'CDF');
  state = { status: 'completed', method: 'mobile_money' };
  const outcome = await sub.reconcileSubscription(cdf.reference);
  assert.equal(outcome.state, 'paye');
  const subs = subsOf('tnt_sub_cd2');
  assert.equal(subs.length, 1);
  assert.equal(subs[0].currency, 'CDF', 'francs congolais même si l’école est réglée en USD');
  assert.equal(subs[0].method, 'mobile_money', 'moyen réellement utilisé relu chez OPT');
});

await step('session refusée chez OPT (expired) : échec noté, aucun nouvel abonnement', async () => {
  state = { status: 'open', method: 'card' };
  const failing = await sub.startOptgatewaySubscriptionCheckout({
    tenant: tenantRow('tnt_sub_cd2'), plan: 'essentiel', currency: 'USD', returnUrlFor,
  });
  assert.equal(failing.ok, true, failing.error);
  state = { status: 'expired', method: 'card' };
  const outcome = await sub.reconcileSubscription(failing.reference);
  assert.equal(outcome.state, 'echec');
  assert.equal(intentRow(failing.reference).status, 'echec');
  assert.equal(subsOf('tnt_sub_cd2').length, 1, 'toujours un seul abonnement (le précédent)');
});

await step('offre Université : jamais payable en ligne', async () => {
  const result = await sub.startOptgatewaySubscriptionCheckout({
    tenant: tenantRow('tnt_sub_cd'), plan: 'universite', currency: 'USD', returnUrlFor,
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 400);
});

await step('aucune clé ni secret exposés dans les réponses publiques', async () => {
  const serialized = JSON.stringify([started, sub.publicSubscriptionState(started.reference)]);
  assert.equal(serialized.includes(KEY), false);
  assert.equal(serialized.includes(SECRET), false);
});

/* ----- RDC : routage, disponibilité, affichage USD ----- */
await step('RDC : le routage ne choisit que OPT Gateway, jamais Monerails', async () => {
  const target = pn.collectionTarget(tenantRow('tnt_sub_cd'));
  assert.equal(target.ok, true);
  assert.equal(target.provider.adapter, 'optgateway');
});

await step('RDC : mobile money OPT disponible ; Congo-Brazzaville : indisponible', async () => {
  assert.equal(sub.optgatewayMobileMoneyAvailable(tenantRow('tnt_sub_cd')), true);
  assert.equal(sub.optgatewayMobileMoneyAvailable(tenantRow('tnt_sub_cg')), false);
});

await step('affichage : prix en USD pour la RDC, devise locale ailleurs', async () => {
  assert.equal(sub.displayCurrencyOf(tenantRow('tnt_sub_cd')), 'USD');
  assert.equal(sub.displayCurrencyOf(tenantRow('tnt_sub_cg')), 'XAF');
});

await step('demande en attente chez OPT : refus qui cite la référence, rien de nouveau', async () => {
  state = { status: 'open', method: 'card' };
  const first = await sub.startOptgatewaySubscriptionCheckout({
    tenant: tenantRow('tnt_sub_stale'), plan: 'essentiel', currency: 'USD', returnUrlFor,
  });
  assert.equal(first.ok, true, first.error);
  const again = await sub.startOptgatewaySubscriptionCheckout({
    tenant: tenantRow('tnt_sub_stale'), plan: 'essentiel', currency: 'USD', returnUrlFor,
  });
  assert.equal(again.status, 409);
  assert.ok(again.error.includes(first.reference), 'la référence en attente est citée');
  assert.equal(intentRow(first.reference).status, 'en_attente');
});

await step('session expirée chez OPT : libérée, puis une nouvelle demande est acceptée', async () => {
  state = { status: 'expired', method: 'card' };
  const retry = await sub.startOptgatewaySubscriptionCheckout({
    tenant: tenantRow('tnt_sub_stale'), plan: 'essentiel', currency: 'USD', returnUrlFor,
  });
  assert.equal(retry.ok, true, retry.error);
  assert.equal(intentRow(retry.reference).status, 'en_attente');
  const previous = all("SELECT status FROM payment_intents WHERE provider = 'optgateway' AND school_id = 'tnt_sub_stale' AND payload LIKE '%subscription%' ORDER BY created_at");
  assert.equal(previous[0].status, 'echec', 'la première demande expirée est fermée');
  state = { status: 'open', method: 'card' };
});

await step('session payée mais non reçue : la relecture active l’abonnement', async () => {
  state = { status: 'completed', method: 'card' };
  const before = subsOf('tnt_sub_stale').length;
  const outcomes = await sub.releaseWaitingOptgatewaySubscriptions('tnt_sub_stale');
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].state, 'paye');
  assert.equal(subsOf('tnt_sub_stale').length, before + 1, 'un seul abonnement ajouté');
  assert.ok(tenantRow('tnt_sub_stale').paid_until, 'échéance renseignée');
});

await step('course : paiement réussi pendant une nouvelle tentative → refus, aucune seconde session', async () => {
  state = { status: 'open', method: 'card' };
  const first = await sub.startOptgatewaySubscriptionCheckout({
    tenant: tenantRow('tnt_sub_race'), plan: 'essentiel', currency: 'USD', returnUrlFor,
  });
  assert.equal(first.ok, true, first.error);
  const countBefore = all("SELECT id FROM payment_intents WHERE school_id = 'tnt_sub_race'").length;
  state = { status: 'completed', method: 'card' };
  const again = await sub.startOptgatewaySubscriptionCheckout({
    tenant: tenantRow('tnt_sub_race'), plan: 'essentiel', currency: 'USD', returnUrlFor,
  });
  assert.equal(again.status, 409);
  assert.match(again.error, /vient d’être activé/);
  assert.equal(all("SELECT id FROM payment_intents WHERE school_id = 'tnt_sub_race'").length, countBefore);
  assert.equal(subsOf('tnt_sub_race').length, 1, 'un seul abonnement');
});

await step('délai dépassé sans confirmation d’OPT : demande fermée, nouvelle demande acceptée', async () => {
  state = { status: 'open', method: 'card' };
  const first = await sub.startOptgatewaySubscriptionCheckout({
    tenant: tenantRow('tnt_sub_timeout'), plan: 'essentiel', currency: 'USD', returnUrlFor,
  });
  assert.equal(first.ok, true, first.error);
  const blocked = await sub.startOptgatewaySubscriptionCheckout({
    tenant: tenantRow('tnt_sub_timeout'), plan: 'essentiel', currency: 'USD', returnUrlFor,
  });
  assert.equal(blocked.status, 409, 'avant le délai : toujours bloquée');
  run('UPDATE payment_intents SET created_at = ? WHERE reference = ?',
    new Date(Date.now() - 2 * 3600 * 1000).toISOString(), first.reference);
  const retry = await sub.startOptgatewaySubscriptionCheckout({
    tenant: tenantRow('tnt_sub_timeout'), plan: 'essentiel', currency: 'USD', returnUrlFor,
  });
  assert.equal(retry.ok, true, retry.error);
  const closed = intentRow(first.reference);
  assert.equal(closed.status, 'echec');
  assert.equal(JSON.parse(closed.payload).failure.code, 'delai_depasse');
});

await step('paiement confirmé par OPT après fermeture : encore activé (rien n’est perdu)', async () => {
  state = { status: 'completed', method: 'card' };
  const before = subsOf('tnt_sub_timeout').length;
  const first = all("SELECT reference FROM payment_intents WHERE school_id = 'tnt_sub_timeout' ORDER BY created_at LIMIT 1")[0];
  const outcome = await sub.reconcileSubscription(first.reference);
  assert.equal(outcome.state, 'paye');
  assert.equal(subsOf('tnt_sub_timeout').length, before + 1);
});

await step('règle pays : OPT assignée à un autre pays → disponible automatiquement', async () => {
  assert.equal(sub.optgatewayCardAvailable(tenantRow('tnt_sub_cg')), false, 'avant config : indisponible');
  pn.createGateway({ label: 'OPT CG', adapter: 'optgateway', countries: ['CG'],
    apiKey: KEY, webhookSecret: SECRET, methods: { mobile_money: true, card: true } });
  assert.equal(sub.optgatewayCardAvailable(tenantRow('tnt_sub_cg')), true, 'après config : disponible');
  assert.equal(sub.optgatewayMobileMoneyAvailable(tenantRow('tnt_sub_cg')), true);
});

console.log(`\n${passed} vérification(s) réussie(s)${process.exitCode ? ' — ÉCHEC' : ''}`);
process.exit(process.exitCode ?? 0);
