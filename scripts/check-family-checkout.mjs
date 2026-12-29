#!/usr/bin/env node
// Parcours isolé avec prestataire simulé : aucune transaction réelle.
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmac } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { familyPaymentQuote, feeOperatorsFor, maxPayoutAmountFromBalance, toMonerailsMinor } from '../server/monerailsFees.js';
import { matchesLegacyCgMobileMoneyPhone, parseMobileMoneyPhone } from '../server/countries.js';

const renderBlueprint = await readFile(new URL('../render.yaml', import.meta.url), 'utf8');
assert.match(renderBlueprint, /key: APP_URL\s+value: https:\/\/www\.schoolnetacademy\.com/,
  'Render doit annoncer le domaine public canonique utilisé pour les paiements Monerails');

assert.equal(toMonerailsMinor(72_000, 'CDF'), 7_200_000);
assert.equal(toMonerailsMinor(216_000, 'CDF'), 21_600_000);
assert.equal(toMonerailsMinor(15_000, 'XAF'), 15_000);
assert.equal(toMonerailsMinor(375, 'GHS'), 37_500);
assert.equal(toMonerailsMinor(100, 'XXX'), null);
console.log('✓ Unités Monerails : conversion explicite des devises à 0 et 2 décimales.');

const cgInternational = parseMobileMoneyPhone('+242 06 123 45 67', 'CG');
assert.equal(cgInternational?.msisdn, '242061234567', 'le 0 national congolais reste dans le MSISDN envoyé à Monerails');
assert.equal(parseMobileMoneyPhone('061234567', 'CG')?.e164, '+242061234567', 'le numéro local CG devient le même E.164');
assert.equal(parseMobileMoneyPhone('+24261234567', 'CG'), null, 'un numéro sans le 0 national ne passe pas la validation');
assert.equal(parseMobileMoneyPhone('+242222123456', 'CG'), null, 'un numéro fixe congolais n’est pas accepté pour Mobile Money');
assert.equal(parseMobileMoneyPhone('+243812345678', 'CG')?.country.code, 'CD', 'le pays international réel est identifié avant un payout');
assert.equal(matchesLegacyCgMobileMoneyPhone('242061234567', '24261234567'), true,
  'un ancien intent CG avec le zéro perdu reste rapprochable sans autoriser une nouvelle demande tronquée');
assert.equal(matchesLegacyCgMobileMoneyPhone('+242061234567', '24261234567'), true,
  'le webhook au format corrigé peut rapprocher un ancien intent CG');
assert.equal(matchesLegacyCgMobileMoneyPhone('+242222123456', '24222123456'), false,
  'la compatibilité historique ne transforme pas un numéro fixe en numéro mobile');
console.log('✓ Congo-Brazzaville : zéro national conservé, numéro tronqué rejeté, rapprochement des anciennes collectes préservé.');

// Le rendu d’e-mail lit les réglages de contact : utiliser un schéma temporaire
// plutôt que dépendre d’une base locale déjà migrée dans le répertoire du clone.
const templateDir = await mkdtemp(join(tmpdir(), 'sna-family-mail-template-'));
process.env.DB_FILE = join(templateDir, 'template.db');
const templateDatabase = await import('../server/db.js');
templateDatabase.migrate();
const { newsletterEmail, renderEmail, resetEmail, welcomeEmail } = await import('../server/mailer.js');

const welcomeHtml = welcomeEmail({ name: '<img src=x>', tenantName: 'École <script>alert(1)</script>',
  email: 'test<script>@example.test', temporaryPassword: '<b>&secret' }).html;
assert(welcomeHtml.includes('École &lt;script&gt;alert(1)&lt;/script&gt;'));
assert(welcomeHtml.includes('test&lt;script&gt;@example.test'));
assert(welcomeHtml.includes('&lt;b&gt;&amp;secret'));
assert(!welcomeHtml.includes('<script>'), 'les valeurs dynamiques du courriel ne peuvent pas injecter de balisage');
const resetHtml = resetEmail({ name: 'Direction', link: 'https://school-net-academy.test/reinitialiser?token=secret' }).html;
assert(resetHtml.includes('Un lien privé, à usage unique'));
assert(resetHtml.includes('30 MIN'));
assert(!resetHtml.includes('&lt;strong&gt;'));
const escapedTemplate = renderEmail({ title: 'Test', intro: '<img src=x>', blocks: [{ list: ['<script>bad()</script>'] }], footnote: '<b>texte</b>' });
assert(escapedTemplate.includes('&lt;img src=x&gt;'));
assert(escapedTemplate.includes('&lt;script&gt;bad()&lt;/script&gt;'));
assert(escapedTemplate.includes('&lt;b&gt;texte&lt;/b&gt;'));
const newsletterHtml = newsletterEmail({ subject: 'Conseils école', body: '<script>alert(1)</script>',
  unsubscribeUrl: 'https://school-net-academy.test/desabonnement?email=a%40example.test&source=newsletter' }).html;
assert(newsletterHtml.includes('<a href="https://school-net-academy.test/desabonnement?email=a%40example.test&amp;source=newsletter"'));
assert(newsletterHtml.includes('Se désinscrire'));
assert(newsletterHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
assert(!newsletterHtml.includes('<script>'), 'le corps HTML de la newsletter reste du texte échappé');
console.log('✓ Gabarits e-mail : texte brut échappé, liens HTML explicites uniquement.');
templateDatabase.closeDatabase();
await rm(templateDir, { recursive: true, force: true });

const mtnQuote = familyPaymentQuote({ principalMinor: 4000, country: 'CG', currency: 'XAF', operator: 'MTN' });
assert.equal(mtnQuote.totalMinor, 4315);
assert.equal(familyPaymentQuote({ principalMinor: 4000, country: 'CG', currency: 'XAF', operator: 'AIRTEL' }).totalMinor, 4360);
assert.equal(feeOperatorsFor('CM', 'XAF').length, 0, 'aucun taux inventé pour le Cameroun');
assert.equal(maxPayoutAmountFromBalance({ balanceMinor: 4120, country: 'CG', currency: 'XAF', operator: 'MTN' }), 4000);
assert.equal(feeOperatorsFor('TD', 'XAF').find((item) => item.code === 'MOOV').collectionBps, 500);
console.log('✓ Barèmes publics : variables par pays/opérateur, arrondis prudents, pays sans tarif bloqué.');

const collectionCalls = [];
const directCollectionCalls = [];
const directCollections = new Map();
const collectionAuthorizations = [];
const mailCalls = [];
const smsCalls = [];
const checkoutSessions = new Map();
const payoutCalls = [];
const payouts = new Map();
let webhookEventNumber = 0;
let collectionStatus = 'pending';
let collectionAction = { type: 'customer_approval', message: 'Confirmez la demande sur votre téléphone.', ussd_code: '*126#' };
let loseNextCollectionResponse = false;
let payoutStatus = 'processing';
let loseNextCheckoutResponse = false;
let invalidNextCheckoutUrl = false;
let untrustedNextCheckoutUrl = false;
let wrapNextCheckoutResponse = false;
let failingMailRecipient = null;
let failingSmsRecipient = null;
let createdCheckoutSessions = 0;
let createdCollections = 0;
const mock = createServer(async (req, res) => {
  res.setHeader('content-type', 'application/json');
  if (req.method === 'GET' && req.url.startsWith('/checkout/sessions/')) {
    const id = decodeURIComponent(req.url.slice('/checkout/sessions/'.length));
    const session = checkoutSessions.get(id);
    if (!session) { res.writeHead(404); res.end(JSON.stringify({ error: { code: 'resource_missing' } })); return; }
    res.writeHead(200);
    res.end(JSON.stringify({ id: session.id, status: session.status, amount: session.amount,
      currency: session.currency, client_reference: session.client_reference, url: session.url,
      payment_status: session.payment_status ?? (session.status === 'complete' ? 'paid' : undefined),
      payment: session.status === 'complete' || session.payment_status === 'paid'
        ? { collection: `collection-${id}`, amount: session.amount, fee: 195,
          currency: session.currency, status: session.payment_status ?? 'paid' } : null }));
    return;
  }
  if (req.method === 'GET' && req.url.startsWith('/collections/')) {
    const id = decodeURIComponent(req.url.slice('/collections/'.length));
    const collection = directCollections.get(id);
    res.writeHead(collection ? 200 : 404);
    res.end(JSON.stringify(collection ?? { error: { code: 'resource_missing' } }));
    return;
  }
  if (req.method === 'GET' && req.url.startsWith('/collections?')) {
    const url = new URL(req.url, 'http://127.0.0.1');
    const found = [...directCollections.values()].filter((item) => item.client_reference === url.searchParams.get('client_reference'));
    res.writeHead(200);
    res.end(JSON.stringify({ object: 'list', data: found, has_more: false }));
    return;
  }
  if (req.method === 'GET' && req.url.startsWith('/payouts/')) {
    const payout = payouts.get(decodeURIComponent(req.url.slice('/payouts/'.length)));
    res.writeHead(payout ? 200 : 404);
    res.end(JSON.stringify(payout ?? { error: { code: 'resource_missing', message: 'Not found' } }));
    return;
  }
  if (req.method === 'GET' && req.url.startsWith('/payouts?')) {
    const url = new URL(req.url, 'http://127.0.0.1');
    const found = [...payouts.values()].filter((item) => item.client_reference === url.searchParams.get('client_reference'));
    res.writeHead(200);
    res.end(JSON.stringify({ object: 'list', data: found, has_more: false }));
    return;
  }
  let raw = ''; for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw || '{}');
  const authorizeMatch = req.url.match(/^\/collections\/([^/]+)\/authorize$/);
  if (req.method === 'POST' && req.url === '/sms') {
    smsCalls.push(body);
    if (body.to === failingSmsRecipient) {
      res.writeHead(503);
      res.end(JSON.stringify({ ok: false, message: `Relais SMS indisponible. ${body.message ?? ''}` }));
      return;
    }
    res.writeHead(200);
    res.end(JSON.stringify({ ok: true, id: `sms-${smsCalls.length}` }));
    return;
  }
  if (req.method === 'POST' && authorizeMatch) {
    collectionAuthorizations.push({ id: decodeURIComponent(authorizeMatch[1]), body });
    const collection = directCollections.get(decodeURIComponent(authorizeMatch[1]));
    if (!collection) {
      res.writeHead(404);
      res.end(JSON.stringify({ error: { code: 'resource_missing' } }));
      return;
    }
    collection.status = 'processing';
    collection.next_action = null;
    collection.updated_at = new Date().toISOString();
    res.writeHead(200);
    res.end(JSON.stringify(collection));
    return;
  }
  if (req.method === 'POST' && req.url === '/collections') {
    const idempotencyKey = String(req.headers['idempotency-key'] ?? '');
    directCollectionCalls.push({ body, idempotencyKey });
    let collection = [...directCollections.values()].find((item) => item.client_reference === body.client_reference);
    if (!collection) {
      createdCollections += 1;
      const id = `collection-${createdCollections}`;
      collection = { id, object: 'collection', status: collectionStatus, amount: body.amount,
        currency: body.currency, fee: null, net: null, customer: { ...body.customer, phone: body.phone },
        operator: body.operator, client_reference: body.client_reference, metadata: body.metadata,
        next_action: collectionAction, failure_code: null, failure_message: null };
      directCollections.set(id, collection);
    }
    collectionStatus = 'pending';
    collectionAction = { type: 'customer_approval', message: 'Confirmez la demande sur votre téléphone.', ussd_code: '*126#' };
    if (loseNextCollectionResponse) {
      loseNextCollectionResponse = false;
      res.destroy();
      return;
    }
    res.writeHead(201);
    res.end(JSON.stringify(collection));
    return;
  }
  if (req.method === 'POST' && req.url === '/mail') {
    mailCalls.push(body);
    if (body.to === failingMailRecipient) {
      res.writeHead(503);
      res.end(JSON.stringify({ ok: false, error: 'Relais temporairement indisponible.' }));
      return;
    }
    res.writeHead(200);
    res.end(JSON.stringify({ ok: true, id: `mail-${mailCalls.length}` }));
    return;
  }
  if (req.method === 'POST' && req.url === '/payouts') {
    payoutCalls.push({ body, idempotencyKey: req.headers['idempotency-key'] });
    const payout = { id: `payout-${payoutCalls.length}`, object: 'payout', status: payoutStatus,
      amount: body.amount, fee: 120, currency: body.currency, recipient: body.recipient,
      client_reference: body.client_reference, failure_code: null, failure_message: null };
    payouts.set(payout.id, payout);
    if (payoutCalls.length === 1) {
      // Simule la réponse perdue après acceptation: la référence idempotente
      // permet de retrouver le payout sans en créer un second.
      res.destroy();
      return;
    }
    res.writeHead(201);
    res.end(JSON.stringify(payout));
    return;
  }
  if (req.method === 'POST' && req.url === '/checkout/sessions') {
    const idempotencyKey = String(req.headers['idempotency-key'] ?? '');
    collectionCalls.push({ body, idempotencyKey });
    const useUntrustedCheckoutHost = untrustedNextCheckoutUrl;
    let session = [...checkoutSessions.values()].find((item) => item.idempotencyKey === idempotencyKey);
    if (!session) {
      createdCheckoutSessions += 1;
      const id = createdCheckoutSessions === 1 ? 'mock-session' : `mock-session-${createdCheckoutSessions}`;
      session = { id, status: 'open', amount: body.amount, currency: body.currency,
        client_reference: body.client_reference,
        url: useUntrustedCheckoutHost ? `https://attacker.example/checkout/${id}` : `https://testmode.monerails.com/c/${id}`,
        idempotencyKey };
      checkoutSessions.set(id, session);
    }
    if (loseNextCheckoutResponse) {
      loseNextCheckoutResponse = false;
      res.destroy();
      return;
    }
    const checkoutUrl = invalidNextCheckoutUrl ? 'http://testmode.monerails.com/insecure-checkout' : session.url;
    invalidNextCheckoutUrl = false;
    untrustedNextCheckoutUrl = false;
    res.writeHead(201);
    // Le scénario renvoie les champs d’une session Checkout hébergée Monerails.
    const sessionResponse = { id: session.id, checkout_url: checkoutUrl, status: session.status,
      amount: session.amount, currency: session.currency, client_reference: session.client_reference };
    if (wrapNextCheckoutResponse) {
      wrapNextCheckoutResponse = false;
      res.end(JSON.stringify({ data: { object: sessionResponse } }));
    } else res.end(JSON.stringify(sessionResponse));
    return;
  }
  res.writeHead(404);
  res.end(JSON.stringify({ error: { code: 'not_found' } }));
});
await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
const reservation = createServer();
await new Promise((resolve) => reservation.listen(0, '127.0.0.1', resolve));
const port = reservation.address().port;
await new Promise((resolve) => reservation.close(resolve));
const dir = await mkdtemp(join(tmpdir(), 'sna-family-checkout-'));
function openTestDb() {
  const database = new DatabaseSync(join(dir, 'test.db'));
  database.exec('PRAGMA busy_timeout=5000');
  return database;
}
const secret = 'whsec_integration_test_only';
const child = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(port),
  DB_FILE: join(dir, 'test.db'), SEED_DEMO: '1', NODE_ENV: 'development', EMAIL_CODE_TEST_BYPASS: '1',
  MONERAILS_API_KEY: 'mr_test_mock', MONERAILS_WEBHOOK_SECRET: '',
  MONERAILS_BASE_URL: `http://127.0.0.1:${mock.address().port}`,
  MAIL_RELAY_URL: `http://127.0.0.1:${mock.address().port}/mail`, MAIL_RELAY_SECRET: 'mail-test-secret',
  SMS_PROVIDER: 'webhook', SMS_API_URL: `http://127.0.0.1:${mock.address().port}/sms`, SMS_API_KEY: 'sms-test-secret',
  APP_URL: 'https://school-net-academy.test',
  SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '',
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
    return { status: response.status, json, cookie: response.headers.getSetCookie().map((c) => c.split(';')[0]).join('; '), text, headers: response.headers };
  }
  async function login(email, password = 'demo1234') {
    const result = await request('/api/auth/login', { method: 'POST', body: { email, password } });
    assert.equal(result.status, 200, result.text);
    assert.match(result.headers.get('cache-control') ?? '', /no-store/i, 'les réponses de connexion ne sont pas mises en cache');
    return result.cookie;
  }
  async function api(cookie, method, path, body, status = 200) {
    const result = await request(path, { method, body, cookie });
    assert.equal(result.status, status, result.text);
    const exposedPassword = result.json?.parentAccess?.credentials?.password
      ?? result.json?.credentials?.password
      ?? result.json?.temporaryPassword;
    if (exposedPassword) {
      assert.match(result.headers.get('cache-control') ?? '', /no-store/i,
        `la réponse ${method} ${path} contient des identifiants et doit être no-store`);
    }
    return result.json;
  }
  // Le lien sécurisé remplace le mot de passe provisoire : la personne le choisit elle-même.
  async function activateAccessLink(url, email, newPassword) {
    const token = new URL(url).searchParams.get('token');
    const activation = await request('/api/auth/invitation', { method: 'POST', body: { token, password: newPassword } });
    assert.equal(activation.status, 200, activation.text);
    const cookie = await login(email, newPassword);
    const me = await request('/api/auth/me', { cookie });
    assert.equal(me.status, 200, me.text);
    assert.equal(me.json.user.mustChangePassword, false, 'le lien d’accès remplace le mot de passe provisoire');
    return cookie;
  }
  async function completeTemporaryPasswordChange(email, temporaryPassword, newPassword) {
    const cookie = await login(email, temporaryPassword);
    const pending = await request('/api/auth/me', { cookie });
    assert.equal(pending.status, 200, pending.text);
    assert.equal(pending.json.user.mustChangePassword, true, 'le compte signale son mot de passe provisoire');
    assert.match(pending.headers.get('cache-control') ?? '', /no-store/i, 'le profil authentifié ne doit pas être mis en cache');
    const blocked = await request('/api/students', { cookie });
    assert.equal(blocked.status, 403, blocked.text);
    assert.equal(blocked.json.code, 'MUST_CHANGE_PASSWORD', 'le serveur bloque les autres API avant le changement');
    const unchanged = await request('/api/auth/password', { method: 'POST', cookie, body: {
      currentPassword: temporaryPassword, newPassword: temporaryPassword,
    } });
    assert.equal(unchanged.status, 400, 'le mot de passe provisoire ne peut pas être conservé');
    const changed = await request('/api/auth/password', { method: 'POST', cookie, body: {
      currentPassword: temporaryPassword, newPassword,
    } });
    assert.equal(changed.status, 200, changed.text);
    const confirmed = await request('/api/auth/me', { cookie });
    assert.equal(confirmed.status, 200, confirmed.text);
    assert.equal(confirmed.json.user.mustChangePassword, false, 'le changement retire le verrou serveur');
    return cookie;
  }
  // Une devise non intégrée ne doit pas être remplacée silencieusement par XAF.
  const unsupported = await request('/api/platform/signup', { method: 'POST', body: {
    schoolName: 'École test devise', kind: 'ecole', country: 'Gambie', countryCode: 'GM', currency: 'GMD',
    adminName: 'Direction Test', email: 'unsupported.currency@example.test', password: 'demo12345', plan: 'pro', payNow: true,
  } });
  assert.equal(unsupported.status, 201, unsupported.text);
  assert.equal(unsupported.json.checkoutUrl, null);
  // Le site public ne lance plus de paiement d'abonnement : aucune erreur de devise à produire ici.
  assert.equal(unsupported.json.checkoutError, null);
  assert.equal(collectionCalls.length, 0, 'aucune requête prestataire attendue pour une devise non prise en charge');
  console.log('✓ Abonnement : aucune substitution silencieuse de devise.');
  const admin = await login('direction@schoolnet.academy');
  const parent = await login('parent.ondongo@schoolnet.academy');
  const superAdmin = await login('superadmin@schoolnet.academy');
  const smsAccessDb = openTestDb();
  const smsTenantId = smsAccessDb.prepare("SELECT tenant_id FROM users WHERE lower(email)='direction@schoolnet.academy'").get()?.tenant_id;
  assert(smsTenantId, 'Le compte de direction doit être rattaché à une école de test.');
  const paidFrom = new Date(Date.now() - 60_000).toISOString();
  const paidUntil = new Date(Date.now() + 30 * 86_400_000).toISOString();
  smsAccessDb.prepare("UPDATE tenants SET status='actif', paid_until=? WHERE id=?").run(paidUntil, smsTenantId);
  smsAccessDb.prepare(`INSERT INTO subscriptions
    (id, reference, tenant_id, plan, amount, currency, method, status, period_start, period_end, created_at)
    VALUES (?, ?, ?, 'pro', 10000, 'XAF', 'test', 'paye', ?, ?, ?)`)
    .run(`sms-test-${Date.now()}`, `SMS-TEST-${Date.now()}`, smsTenantId, paidFrom, paidUntil, new Date().toISOString());
  smsAccessDb.close();
  const typeSuffix = String(Date.now());
  const platformCreated = await api(superAdmin, 'POST', '/api/platform/tenants', {
    name: `Institut plateforme ${typeSuffix}`, kind: 'universite', institutionType: 'institut',
    country: 'Congo', countryCode: 'CG', currency: 'XAF', ownerName: 'Direction test',
    email: `institution.platform.${typeSuffix}@example.test`, plan: 'pro', sendEmail: false,
  }, 201);
  assert.equal(platformCreated.tenant.kind, 'universite');
  assert.equal(platformCreated.tenant.institutionType, 'institut');
  const platformOwnerPassword = `platform-owner-${typeSuffix}`;
  assert.equal(platformCreated.temporaryPassword, undefined, 'aucun mot de passe provisoire dans la réponse plateforme');
  const platformOwnerSession = await activateAccessLink(
    platformCreated.accessLink.url, platformCreated.owner.email, platformOwnerPassword,
  );
  assert.equal((await api(platformOwnerSession, 'GET', '/api/students')).items.length, 0,
    'le propriétaire créé par la plateforme doit remplacer son mot de passe provisoire avant l’accès normal');
  const schoolRequest = await api(admin, 'POST', '/api/schools/requests', {
    name: `Garderie multi-école ${typeSuffix}`, kind: 'ecole', institutionType: 'garderie',
    country: 'Congo', countryCode: 'CG', currency: 'XAF', city: 'Brazzaville',
  }, 201);
  assert.equal(schoolRequest.request.status, 'en_attente');
  assert.equal(schoolRequest.request.schoolId, null, 'le nouvel espace doit attendre une décision plateforme');
  const schoolCreated = await api(superAdmin, 'PATCH',
    `/api/platform/school-addition-requests/${schoolRequest.request.id}`, { decision: 'approuve' });
  assert.equal(schoolCreated.tenant.kind, 'ecole');
  assert.equal(schoolCreated.tenant.institutionType, 'garderie');
  const children = await api(parent, 'GET', '/api/students');
  const students = await api(admin, 'GET', '/api/students');
  assert(students.items.length >= 2, 'au moins deux élèves de démonstration requis');
  const markKey = 'attendance-mark-offline-check-001';
  const markDate = '2099-01-11';
  const markBody = { studentId: students.items[0].id, date: markDate, session: 'Journée',
    status: 'present', note: 'saisie locale', clientMutationId: markKey };
  const marked = await api(admin, 'POST', '/api/attendance/mark', markBody);
  const markReplay = await api(admin, 'POST', '/api/attendance/mark', { ...markBody, status: 'absent', note: 'rejeu modifié' });
  assert.deepEqual(markReplay, marked, 'une reprise restitue la réponse initiale sans réappliquer le pointage');
  const markRows = await api(admin, 'GET', `/api/attendance?${new URLSearchParams({ date: markDate, session: 'Journée' })}`);
  assert.equal(markRows.items.filter((item) => item.studentId === markBody.studentId).length, 1);
  assert.equal(markRows.items[0].status, 'present');
  const wrongOperation = await request('/api/attendance/bulk', { method: 'POST', cookie: admin,
    body: { date: markDate, session: 'Journée', status: 'present', studentIds: [students.items[0].id], clientMutationId: markKey } });
  assert.equal(wrongOperation.status, 409, 'une clé ne peut pas servir à deux opérations');

  const bulkKey = 'attendance-bulk-offline-check-001';
  const bulkDate = '2099-01-12';
  const bulkBody = { date: bulkDate, session: 'Journée', status: 'present',
    studentIds: [students.items[0].id, students.items[1].id], clientMutationId: bulkKey };
  const bulkResult = await api(admin, 'POST', '/api/attendance/bulk', bulkBody);
  const bulkReplay = await api(admin, 'POST', '/api/attendance/bulk', { ...bulkBody, status: 'absent', studentIds: [...bulkBody.studentIds].reverse() });
  assert.deepEqual(bulkReplay, bulkResult, 'le pointage collectif rejoué renvoie la réponse mémorisée');
  const bulkRows = await api(admin, 'GET', `/api/attendance?${new URLSearchParams({ date: bulkDate, session: 'Journée' })}`);
  assert.equal(bulkRows.items.length, 2);
  assert(bulkRows.items.every((item) => item.status === 'present'));
  console.log('✓ Pointages simples et collectifs : clé stable, réponse mémorisée et absence de doublons.');

  const other = students.items.find((s) => !children.items.some((c) => c.id === s.id));
  assert(other);
  const plan = await api(admin, 'POST', '/api/finance/fee-plans', { name: 'Test frais', year: '2026-2027', installments: 1,
    items: [{ label: 'Scolarité', amount: 10000, dueOffsetDays: 0 }] }, 201);
  const create = async (studentId) => (await api(admin, 'POST', '/api/finance/invoices', { studentId, planId: plan.plan.id }, 201)).invoice;
  const invoice = await create(children.items[0].id);
  const foreign = await create(other.id);
  await api(admin, 'PUT', '/api/finance/settings', { onlineCollection: true });
  const url = `/api/finance/invoices/${invoice.id}/checkout`;
  const operatorOptions = await api(parent, 'GET', '/api/finance/payment-operators');
  assert.deepEqual(operatorOptions.operators.map((item) => item.code), ['MTN', 'AIRTEL']);
  assert(operatorOptions.phoneCountries.some((item) => item.code === 'BF' && item.currency === 'XOF'));
  assert.equal(operatorOptions.fxRates.XAF, 1);
  assert.equal(operatorOptions.fxRates.XOF, 1, 'le taux XOF est uniquement indicatif');
  assert.equal(operatorOptions.fxRateKind, 'indicative');
  const quote = await api(parent, 'GET', `/api/finance/family/payment-quote?${new URLSearchParams({ invoiceId: invoice.id, amountMinor: '4000', operator: 'MTN' })}`);
  assert.equal(quote.quote.totalMinor, 4315);
  await api(parent, 'POST', `/api/finance/invoices/${foreign.id}/checkout`, { amountMinor: 1000, operator: 'MTN', msisdn: '+242061234567' }, 404);
  await api(parent, 'POST', url, { amountMinor: 10001, operator: 'MTN', msisdn: '+242061234567' }, 400);
  await api(parent, 'POST', url, { amountMinor: 4000, operator: 'MTN' }, 400);
  const missingWebhook = await request(url, { method: 'POST', cookie: parent,
    body: { amountMinor: 4000, operator: 'MTN', msisdn: '+242061234567' } });
  assert.equal(missingWebhook.status, 400);
  assert.match(missingWebhook.json.error, /webhook/i);
  assert.equal(directCollectionCalls.length, 0, 'aucune collecte avant configuration du webhook signé');
  assert.equal(collectionCalls.length, 0, 'aucune session Checkout créée pour une facture familiale');
  await api(superAdmin, 'PUT', '/api/platform/integration/payments', { apiKey: 'mr_test_mock', webhookSecret: secret });
  const paymentIntegration = await api(superAdmin, 'GET', '/api/platform/integration/payments');
  assert.equal(paymentIntegration.webhookUrl, 'https://school-net-academy.test/api/webhooks/monerails',
    'l’écran d’intégration affiche l’URL publique calculée depuis APP_URL');
  const foreignPhone = await request(url, { method: 'POST', cookie: parent,
    body: { amountMinor: 4000, operator: 'MTN', msisdn: '+226 70 00 00 00' } });
  assert.equal(foreignPhone.status, 400);
  assert.match(foreignPhone.json.error, /Burkina Faso/i);
  assert.equal(directCollectionCalls.length, 0, 'une devise/tarification non compatible ne déclenche aucune collecte');

  const paymentBody = { amountMinor: 4000, operator: 'MTN', msisdn: '+242 06 123 45 67' };
  const [first, duplicate] = await Promise.all([request(url, { method: 'POST', cookie: parent, body: paymentBody }),
    request(url, { method: 'POST', cookie: parent, body: paymentBody })]);
  assert.deepEqual([first.status, duplicate.status].sort(), [201, 409]);
  const result = first.status === 201 ? first.json : duplicate.json;
  assert.equal(directCollectionCalls.length, 1);
  const collectionCall = directCollectionCalls[0];
  assert.equal(collectionCall.body.amount, 4315);
  assert.equal(collectionCall.body.currency, 'XAF');
  assert.equal(collectionCall.body.phone, '242061234567');
  assert.equal(collectionCall.body.operator, 'MTN');
  assert.equal(collectionCall.body.customer.country, 'CG');
  assert.equal(collectionCall.body.client_reference, result.intent.reference);
  assert.equal(collectionCall.idempotencyKey, result.intent.reference);
  assert.equal(result.intent.quote.principalMinor, 4000);
  assert.equal(result.intent.quote.collectionFeeMinor, 195);
  assert.equal(result.intent.quote.payoutFeeMinor, 120);
  assert.equal(result.intent.quote.totalMinor, 4315);
  assert.equal(result.intent.collectionStatus, 'pending');
  assert.equal(result.intent.nextAction.type, 'customer_approval');
  assert.equal(result.intent.nextAction.ussdCode, '*126#');
  assert.equal(result.intent.checkoutUrl, undefined, 'les factures familiales utilisent la collection directe, pas Checkout sans numéro');
  const reference = result.intent.reference;
  async function signedWebhook(type, object) {
    const body = JSON.stringify({ id: `evt-${Date.now()}-${++webhookEventNumber}`, object: 'event', type,
      created_at: new Date().toISOString(), data: { object } });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
    return request('/api/webhooks/monerails', { method: 'POST', body, headers: { 'monerail-signature': `t=${timestamp},v1=${signature}` } });
  }
  const invalidSignatureBody = JSON.stringify({ id: 'evt-invalid-signature', type: 'checkout.session.completed',
    data: { object: { id: 'cs-invalid-signature', client_reference: 'SELFTEST-invalid-signature' } } });
  const invalidSignatureTime = String(Math.floor(Date.now() / 1000));
  const invalidSignature = await request('/api/webhooks/monerails', { method: 'POST', body: invalidSignatureBody,
    headers: { 'monerail-signature': `t=${invalidSignatureTime},v1=${'0'.repeat(64)}` } });
  assert.equal(invalidSignature.status, 401, 'le webhook Monerails rejette une signature HMAC invalide');
  assert.equal(invalidSignature.json.error, 'signature_invalide');

  const collectionWebhook = (amount, currency = 'XAF', phone = '242061234567') => signedWebhook('collection.succeeded', {
    id: 'collection-1', object: 'collection', status: 'succeeded', client_reference: reference,
    amount, currency, fee: 195, net: amount - 195,
    customer: { name: 'Parent Ondongo', phone, country: 'CG' }, operator: 'MTN',
  });
  const pending = await api(parent, 'POST', `/api/finance/family/payment-intents/${reference}/confirm`, {});
  assert.equal(pending.state, 'en_attente', 'une collecte non réglée reste en attente');
  assert.equal(pending.collectionStatus, 'pending');
  assert.equal((await collectionWebhook(5000)).status, 400, 'un montant supérieur est refusé');
  assert.equal((await collectionWebhook(4315, 'XOF')).status, 400, 'une devise incohérente est refusée');
  assert.equal((await collectionWebhook(4315, 'XAF', '242061234568')).status, 400, 'un numéro différent est refusé');
  const paidCollection = directCollections.get('collection-1');
  paidCollection.status = 'succeeded';
  paidCollection.fee = 195;
  paidCollection.net = 4120;
  paidCollection.next_action = null;
  const confirmed = await api(parent, 'POST', `/api/finance/family/payment-intents/${reference}/confirm`, {});
  assert.equal(confirmed.state, 'paye', 'la vérification API rapproche une collecte réussie');
  const legacyPhoneDb = openTestDb();
  legacyPhoneDb.prepare('UPDATE payment_intents SET msisdn = ? WHERE reference = ?').run('24261234567', reference);
  legacyPhoneDb.close();
  assert.equal((await collectionWebhook(4315, 'XAF', '24261234567')).status, 200,
    'un webhook déjà en vol pour un ancien intent CG reste rapprochable');
  assert.equal((await collectionWebhook(4315)).status, 200,
    'un webhook au format CG corrigé rapproche également un ancien intent');
  const detail = await api(admin, 'GET', `/api/finance/invoices/${invoice.id}`);
  assert.equal(detail.invoice.paidMinor, 4000); assert.equal(detail.payments.length, 1);
  const history = await api(parent, 'GET', '/api/finance/family/payment-intents');
  assert(history.items.some((item) => item.reference === reference && item.status === 'paye'));
  assert.equal(history.items.find((item) => item.reference === reference).msisdn, undefined, 'le numéro ne fuit pas dans l’historique parent');
  const familyReceipts = await api(parent, 'GET', '/api/finance/family/receipts');
  const familyReceipt = familyReceipts.items.find((item) => item.invoiceReference === invoice.reference);
  assert(familyReceipt, 'le reçu de paiement confirmé apparaît dans l’espace parent');
  assert.equal(familyReceipt.amountMinor, 4000);
  assert.equal(familyReceipt.feeMinor, 315);
  assert.equal(familyReceipt.totalMinor, 4315);
  assert.equal(typeof familyReceipt.verificationToken, 'string');
  const publicReceipt = await request(`/api/verify/receipt/${encodeURIComponent(familyReceipt.verificationToken)}`);
  assert.equal(publicReceipt.status, 200, publicReceipt.text);
  assert.equal(publicReceipt.json.verified, true);
  assert.equal(publicReceipt.json.receipt.number, familyReceipt.receiptNumber);
  assert.equal(publicReceipt.json.receipt.totalMinor, 4315);
  assert.equal(publicReceipt.json.receipt.studentName, undefined, 'le QR ne révèle aucune identité familiale');
  assert.equal((await request('/api/verify/receipt/invalide')).status, 404, 'un jeton de reçu falsifié est rejeté');
  assert.equal((await request('/api/finance/family/receipts', { cookie: admin })).status, 403,
    'les reçus familiaux ne sont pas accessibles aux comptes direction via la route parent');
  const wallet = await api(admin, 'GET', '/api/finance/wallet');
  assert(wallet.wallet.movements.some((item) => item.reference === reference && item.invoiceReference === invoice.reference));
  assert.equal(wallet.wallet.providerNetMinor, 4120, 'net Monerails rapproché après collecte');
  assert.equal(wallet.wallet.availableMinor, 4000, 'retrait limité au principal couvert par la réserve payout');

  await api(superAdmin, 'PUT', '/api/platform/payment-network/withdrawal', { minMinor: 1000 });
  const truncatedCgPayout = await api(admin, 'POST', '/api/finance/withdrawals', {
    amountMinor: 4000, method: 'mobile_money', recipientName: 'Direction Test',
    operator: 'MTN', destination: '+24261234567',
  }, 400);
  assert.match(truncatedCgPayout.error, /conservez le 0/i);
  const foreignCountryPayout = await api(admin, 'POST', '/api/finance/withdrawals', {
    amountMinor: 4000, method: 'mobile_money', recipientName: 'Direction Test',
    operator: 'MTN', destination: '+243812345678',
  }, 400);
  assert.match(foreignCountryPayout.error, /RD Congo/i);
  assert.equal(payoutCalls.length, 0, 'un numéro raccourci ou d’un autre pays est bloqué avant la réservation et l’appel fournisseur');

  const payoutOne = await api(admin, 'POST', '/api/finance/withdrawals', {
    amountMinor: 4000, method: 'mobile_money', recipientName: 'Direction Test',
    operator: 'MTN', destination: '+242061234567',
  }, 201);
  assert.equal(payoutOne.withdrawal.status, 'demandee');
  assert.equal(payoutOne.withdrawal.feeMinor, 120);
  assert.equal(payoutOne.withdrawal.netMinor, 4000);
  assert.equal(payoutOne.withdrawal.destination, '+242061234567', 'le zéro national reste affiché dans la destination');
  assert.equal(payoutOne.withdrawal.externalRef, null, 'réponse de création volontairement perdue');
  assert.equal(payoutCalls.length, 1);
  assert.equal(payoutCalls[0].body.amount, 4000);
  assert.equal(payoutCalls[0].body.recipient.name, 'Direction Test');
  assert.equal(payoutCalls[0].body.recipient.operator, 'MTN');
  assert.equal(payoutCalls[0].body.recipient.phone, '242061234567');
  assert.equal(payoutCalls[0].body.recipient.country, 'CG');
  assert.equal(payoutCalls[0].idempotencyKey, payoutOne.withdrawal.reference);
  const pendingWallet = await api(admin, 'GET', '/api/finance/wallet');
  assert.equal(pendingWallet.wallet.availableMinor, 0, 'un payout en cours réserve le principal et son frais');

  const refreshedPayout = await api(admin, 'POST', `/api/finance/withdrawals/${payoutOne.withdrawal.id}/refresh`, {});
  assert.equal(refreshedPayout.withdrawal.status, 'demandee', 'la vérification API laisse le payout en cours');
  assert.equal(refreshedPayout.withdrawal.externalRef, 'payout-1', 'recherche API par référence après réponse perdue');
  const failedPayoutEvent = await signedWebhook('payout.failed', {
    id: 'payout-1', object: 'payout', status: 'failed', amount: 4000, fee: 120, currency: 'XAF',
    client_reference: payoutOne.withdrawal.reference, failure_code: 'provider_declined',
    failure_message: 'Invalid phone number',
  });
  assert.equal(failedPayoutEvent.status, 200, failedPayoutEvent.text);
  const releasedWallet = await api(admin, 'GET', '/api/finance/wallet');
  const refusedPayout = releasedWallet.wallet.withdrawals.find((item) => item.reference === payoutOne.withdrawal.reference);
  assert.equal(refusedPayout.status, 'refusee');
  assert.equal(refusedPayout.failureCode, 'provider_declined');
  assert.match(refusedPayout.note, /Invalid phone number/i, 'le motif Monerails reste visible, sans être masqué');
  assert.equal(releasedWallet.wallet.availableMinor, 4000, 'un payout échoué libère le solde réservé');

  const payoutTwo = await api(admin, 'POST', '/api/finance/withdrawals', {
    amountMinor: 4000, method: 'mobile_money', recipientName: 'Direction Test',
    operator: 'MTN', destination: '+242061234568',
  }, 201);
  assert.equal(payoutTwo.withdrawal.status, 'demandee');
  assert.equal(payoutCalls[1].body.recipient.phone, '242061234568', 'un numéro corrigé est soumis comme une nouvelle demande');
  assert.notEqual(payoutCalls[1].idempotencyKey, payoutCalls[0].idempotencyKey, 'la reprise après refus utilise une nouvelle clé idempotente');
  payoutStatus = 'processing';
  const succeededPayoutEvent = await signedWebhook('payout.succeeded', {
    id: 'payout-2', object: 'payout', status: 'succeeded', amount: 4000, fee: 120, currency: 'XAF',
    client_reference: payoutTwo.withdrawal.reference,
  });
  assert.equal(succeededPayoutEvent.status, 200, succeededPayoutEvent.text);
  const paidWallet = await api(admin, 'GET', '/api/finance/wallet');
  assert.equal(paidWallet.wallet.withdrawals.find((item) => item.reference === payoutTwo.withdrawal.reference).status, 'payee');
  assert.equal(paidWallet.wallet.availableMinor, 0, 'un payout réussi consomme le principal et les frais réseau');
  assert.equal(payoutCalls.length, 2);

  const otpQuote = await api(parent, 'GET', `/api/finance/family/payment-quote?${new URLSearchParams({
    invoiceId: invoice.id, amountMinor: '1000', operator: 'MTN',
  })}`);
  collectionStatus = 'requires_otp';
  collectionAction = { type: 'otp', message: 'Saisissez le code reçu par SMS.', ussd_code: null };
  const otpIntent = await api(parent, 'POST', `/api/finance/invoices/${invoice.id}/checkout`, {
    amountMinor: 1000, operator: 'MTN', msisdn: '+242061234567',
  }, 201);
  assert.equal(otpIntent.intent.collectionStatus, 'requires_otp');
  assert.equal(otpIntent.intent.nextAction.type, 'otp');
  const invalidOtp = await request(`/api/finance/family/payment-intents/${otpIntent.intent.reference}/authorize`, {
    method: 'POST', cookie: parent, body: { otp: '12ab' },
  });
  assert.equal(invalidOtp.status, 400, 'un code mal formé n’est pas transmis au prestataire');
  const authorizedCollection = await api(parent, 'POST',
    `/api/finance/family/payment-intents/${otpIntent.intent.reference}/authorize`, { otp: '123456' });
  assert.equal(authorizedCollection.collectionStatus, 'processing');
  assert.equal(collectionAuthorizations.at(-1).body.otp, '123456');
  const otpCollection = [...directCollections.values()].find((item) => item.client_reference === otpIntent.intent.reference);
  otpCollection.status = 'succeeded';
  otpCollection.fee = otpQuote.quote.collectionFeeMinor;
  otpCollection.net = otpCollection.amount - otpCollection.fee;
  const otpConfirmed = await api(parent, 'POST',
    `/api/finance/family/payment-intents/${otpIntent.intent.reference}/confirm`, {});
  assert.equal(otpConfirmed.state, 'paye', 'une collecte après OTP est rapprochée par vérification serveur');

  const lostQuote = await api(parent, 'GET', `/api/finance/family/payment-quote?${new URLSearchParams({
    invoiceId: invoice.id, amountMinor: '1000', operator: 'MTN',
  })}`);
  loseNextCollectionResponse = true;
  const uncertainCollection = await request(`/api/finance/invoices/${invoice.id}/checkout`, {
    method: 'POST', cookie: parent,
    body: { amountMinor: 1000, operator: 'MTN', msisdn: '+242061234567' },
  });
  assert.equal(uncertainCollection.status, 502, uncertainCollection.text);
  const uncertainReference = directCollectionCalls.at(-1).body.client_reference;
  const uncertainRow = [...directCollections.values()].find((item) => item.client_reference === uncertainReference);
  assert(uncertainRow, 'la collection créée malgré une réponse perdue reste retrouvable par référence');
  const pendingRecovered = await api(parent, 'POST',
    `/api/finance/family/payment-intents/${uncertainReference}/confirm`, {});
  assert.equal(pendingRecovered.state, 'en_attente', 'une collecte incertaine est retrouvée sans en créer une seconde');
  const collectionCountAfterLoss = directCollectionCalls.length;
  uncertainRow.status = 'succeeded';
  uncertainRow.fee = lostQuote.quote.collectionFeeMinor;
  uncertainRow.net = uncertainRow.amount - uncertainRow.fee;
  const paidRecovered = await api(parent, 'POST',
    `/api/finance/family/payment-intents/${uncertainReference}/confirm`, {});
  assert.equal(paidRecovered.state, 'paye');
  assert.equal(directCollectionCalls.length, collectionCountAfterLoss, 'le rétablissement ne crée pas de double débit');

  const schoolProfile = await api(admin, 'GET', '/api/school/profile');
  await api(admin, 'PATCH', '/api/school/profile', { publicListing: true, admissionsOpen: true, testFee: 4000,
    testFeeNote: 'Frais de test simulés', testFeeRequired: true });
  await api(admin, 'PUT', '/api/finance/admission-fee', { amountMinor: 4000, note: 'Frais de test simulés', required: true });
  const unique = String(Date.now());
  const photoData = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==';
  const pdfData = `data:application/pdf;base64,${'A'.repeat(48)}`;
  const admissionBody = {
    studentName: `Test Hors Ligne ${unique}`, birthDate: '2018-03-14', gender: 'F', level: 'CP1',
    guardianName: 'Parent Test', guardianPhone: `+2420612${unique.slice(-6)}`,
    guardianEmail: `admission.${unique}@example.test`, previousSchool: 'École précédente',
    notes: 'Parcours public rejouable', consent: true, photo: photoData, photoThumb: photoData,
    documents: [{ kind: 'bulletin', label: 'Bulletin initial', fileName: 'bulletin.pdf', data: pdfData }],
    clientMutationId: 'public-admission-offline-check-001',
  };
  const admissionPath = `/api/public/schools/${schoolProfile.school.id}/admissions`;
  const missingEmail = await request(admissionPath, { method: 'POST', body: {
    ...admissionBody, guardianEmail: null, clientMutationId: 'public-admission-no-email-001',
  } });
  assert.equal(missingEmail.status, 400, 'une candidature publique doit fournir l’adresse e-mail du parent');
  assert.match(missingEmail.json.error, /adresse e-mail valide/i);
  const createdAdmission = await request(admissionPath, { method: 'POST', body: admissionBody });
  assert.equal(createdAdmission.status, 201, createdAdmission.text);
  const replayedAdmission = await request(admissionPath, { method: 'POST', body: { ...admissionBody, notes: 'contenu modifié au rejeu' } });
  assert.equal(replayedAdmission.status, 200, replayedAdmission.text);
  assert.deepEqual(replayedAdmission.json, createdAdmission.json, 'la reprise publique restitue la demande et son token');
  const admissionToken = createdAdmission.json.token;
  assert(admissionToken);
  const dossierBeforeDocs = await request(`/api/public/admissions/${admissionToken}`);
  assert.equal(dossierBeforeDocs.status, 200, dossierBeforeDocs.text);
  assert.equal(dossierBeforeDocs.json.dossier.photoThumb, photoData);
  assert.equal(dossierBeforeDocs.json.dossier.documents.length, 1);

  const docsPath = `/api/public/admissions/${admissionToken}/documents`;
  const extraDocument = { kind: 'acte', label: 'Acte de naissance', fileName: 'acte.pdf', data: pdfData };
  const addedDocument = await request(docsPath, { method: 'POST', body: {
    documents: [extraDocument], clientMutationId: 'public-admission-docs-offline-check-001',
  } });
  assert.equal(addedDocument.status, 201, addedDocument.text);
  const replayedDocument = await request(docsPath, { method: 'POST', body: {
    documents: [{ ...extraDocument, fileName: 'autre.pdf' }], clientMutationId: 'public-admission-docs-offline-check-001',
  } });
  assert.equal(replayedDocument.status, 200, replayedDocument.text);
  assert.deepEqual(replayedDocument.json, addedDocument.json, 'une pièce jointe rejouée n’est pas dupliquée');
  assert.equal(replayedDocument.json.dossier.documents.length, 2);

  const admissionPayPath = `/api/public/admissions/${admissionToken}/pay`;
  const payBody = { method: 'en_ligne', operator: 'MTN' };
  loseNextCheckoutResponse = true;
  const uncertainCheckout = await request(admissionPayPath, { method: 'POST', body: payBody });
  assert.equal(uncertainCheckout.status, 202, uncertainCheckout.text);
  assert.equal(uncertainCheckout.json.uncertain, true);
  assert.equal(uncertainCheckout.json.checkoutUrl, null, 'aucun lien incertain n’est exposé');
  const recoveredCheckout = await request(admissionPayPath, { method: 'POST', body: payBody });
  assert.equal(recoveredCheckout.status, 200, recoveredCheckout.text);
  assert.equal(recoveredCheckout.json.reference, uncertainCheckout.json.reference, 'reprise sur la même référence Monerails');
  assert.match(recoveredCheckout.json.checkoutUrl, /^https:\/\//);
  assert.equal(createdCheckoutSessions, 1, 'un rejeu après réponse perdue ne crée pas une deuxième session');
  const admissionCheckoutCall = collectionCalls[1];
  assert.equal(admissionCheckoutCall.body.amount, 4315);
  assert.equal(admissionCheckoutCall.body.currency, 'XAF');
  assert.equal(admissionCheckoutCall.body.countries[0], 'CG');
  assert.deepEqual(admissionCheckoutCall.body.operators, ['MTN']);
  assert.equal(admissionCheckoutCall.body.client_reference, recoveredCheckout.json.reference);
  assert.equal(new URL(admissionCheckoutCall.body.success_url).searchParams.get('paiement'), 'succes');
  assert.equal(new URL(admissionCheckoutCall.body.cancel_url).searchParams.get('paiement'), 'annule');
  assert.equal(admissionCheckoutCall.idempotencyKey, recoveredCheckout.json.reference);

  const admissionSession = checkoutSessions.get('mock-session');
  admissionSession.status = 'complete';
  admissionSession.amount = 5000;
  const incoherentSession = await request(`/api/public/admissions/${admissionToken}/confirm`, { method: 'POST', body: {} });
  assert.equal(incoherentSession.status, 200, incoherentSession.text);
  assert.equal(incoherentSession.json.check, 'incoherent', 'un montant de session différent ne confirme pas le dossier');
  assert.equal(incoherentSession.json.dossier.testFeeStatus, 'en_attente');
  const wrongAdmissionWebhook = await signedWebhook('checkout.session.completed', {
    client_reference: recoveredCheckout.json.reference, status: 'complete', amount: 5000, currency: 'XAF',
    payment: { amount: 5000, fee: 195 },
  });
  assert.equal(wrongAdmissionWebhook.status, 400, 'webhook admission : montant exact obligatoire');
  const correctAdmissionWebhook = await signedWebhook('checkout.session.completed', {
    client_reference: recoveredCheckout.json.reference, status: 'complete', amount: 4315, currency: 'XAF',
    payment: { amount: 4315, fee: 195 },
  });
  assert.equal(correctAdmissionWebhook.status, 200, correctAdmissionWebhook.text);
  const paidAdmission = await request(`/api/public/admissions/${admissionToken}`);
  assert.equal(paidAdmission.json.dossier.testFeeStatus, 'paye');
  const admissionPaymentReturn = await request(`/api/public/admissions/${admissionToken}/confirm`, { method: 'POST', body: {} });
  assert.equal(admissionPaymentReturn.status, 200, admissionPaymentReturn.text);
  assert.equal(admissionPaymentReturn.json.check, 'paye', 'le retour reste positif même si le webhook est arrivé en premier');

  const secondAdmissionBody = {
    studentName: `Test Checkout URL ${unique}`, level: 'CP2', guardianName: 'Parent Test Deux',
    guardianPhone: `+2420613${unique.slice(-6)}`, guardianEmail: `admission.url.${unique}@example.test`, consent: true,
    clientMutationId: 'public-admission-url-check-001',
  };
  const secondAdmission = await request(admissionPath, { method: 'POST', body: secondAdmissionBody });
  assert.equal(secondAdmission.status, 201, secondAdmission.text);
  invalidNextCheckoutUrl = true;
  const rejectedUrl = await request(`/api/public/admissions/${secondAdmission.json.token}/pay`, { method: 'POST', body: payBody });
  assert.equal(rejectedUrl.status, 202, rejectedUrl.text);
  assert.equal(rejectedUrl.json.checkoutUrl, null, 'un lien HTTP ne doit jamais être transmis à la famille');
  const validatedUrl = await request(`/api/public/admissions/${secondAdmission.json.token}/pay`, { method: 'POST', body: payBody });
  assert.equal(validatedUrl.status, 200, validatedUrl.text);
  assert.match(validatedUrl.json.checkoutUrl, /^https:\/\//);
  assert.equal(validatedUrl.json.reference, rejectedUrl.json.reference);
  assert.equal(createdCheckoutSessions, 2, 'la réponse invalide est reprise avec la même référence idempotente');

  // Parcours complet famille : email requis, admission acceptée, compte parent,
  // facture disponible, connexion et rattachement d'un deuxième enfant.
  const familyEmail = `family.${unique}@example.test`;
  const firstName = `Enfant A ${unique}`;
  const cp1Level = `CP1-${unique}`;
  const cp2Level = `CP2-${unique}`;
  const ce1Level = `CE1-${unique}`;
  const familyClass = await api(admin, 'POST', '/api/classes', {
    name: `Famille ${unique} A`, level: cp1Level, capacity: 20, tuitionFee: 0,
  }, 201);
  const parallelFamilyClass = await api(admin, 'POST', '/api/classes', {
    name: `Famille ${unique} B`, level: cp1Level.toLowerCase(), capacity: 20, tuitionFee: 0,
  }, 201);
  const familyClassCp2 = await api(admin, 'POST', '/api/classes', {
    name: `Famille ${unique} CP2`, level: cp2Level, capacity: 20, tuitionFee: 0,
  }, 201);
  const familyClassCe1 = await api(admin, 'POST', '/api/classes', {
    name: `Famille ${unique} CE1`, level: ce1Level, capacity: 20, tuitionFee: 0,
  }, 201);
  assert.equal(familyClassCp2.class.level, cp2Level, 'une classe d’un autre niveau reste distincte pour l’affectation automatique');
  const directParentEmail = `student.signup.${unique}@example.test`;
  const directStudentRequest = {
    firstName: `Inscription directe ${unique}`, lastName: 'Famille', gender: 'F', classId: familyClass.class.id,
    guardianName: 'Parent Inscription', guardianPhone: '+242069112233', guardianEmail: directParentEmail,
    clientMutationId: `direct-parent-${unique}`,
  };
  const missingParentEmail = await request('/api/students', {
    method: 'POST', cookie: admin, body: { ...directStudentRequest, guardianEmail: '' },
  });
  assert.equal(missingParentEmail.status, 400, missingParentEmail.text);
  assert.match(missingParentEmail.json.error, /e-mail du tuteur est obligatoire/i);
  const invalidParentEmail = await request('/api/students', {
    method: 'POST', cookie: admin, body: { ...directStudentRequest, guardianEmail: 'adresse-invalide' },
  });
  assert.equal(invalidParentEmail.status, 400);
  assert.match(invalidParentEmail.json.error, /e-mail du tuteur est invalide/i);
  const directStudent = await api(admin, 'POST', '/api/students', directStudentRequest, 201);
  assert.equal(directStudent.parentAccess.status, 'created');
  assert.equal(directStudent.parentAccess.emailDelivery.status, 'envoye');
  assert.equal(directStudent.parentAccess.smsDelivery.status, 'envoye');
  const directCredentialsSms = smsCalls.find((message) => message.to === '+242069112233'
    && String(message.message).includes(directParentEmail));
  assert(directCredentialsSms?.message.includes(directStudent.parentAccess.accessLink.url),
    'la création directe d’un élève envoie aussi le lien d’accès parent par SMS');
  assert.equal(directStudent.parentAccess.credentials, null, 'aucun identifiant n’est renvoyé à l’interface');
  assert.doesNotMatch(directCredentialsSms.message, /Mot de passe\s*(provisoire)?\s*:/i);
  const directSmsCount = smsCalls.filter((message) => message.to === '+242069112233'
    && String(message.message).includes(directParentEmail)).length;
  const replayedDirectStudent = await api(admin, 'POST', '/api/students', directStudentRequest, 200);
  assert.equal(replayedDirectStudent.replayed, true);
  assert.equal(replayedDirectStudent.parentAccess.accessLink, null, 'une reprise ne réexpose pas de lien d’accès');
  assert.equal(smsCalls.filter((message) => message.to === '+242069112233'
    && String(message.message).includes(directParentEmail)).length, directSmsCount,
  'la reprise idempotente ne renvoie pas un SMS d’identifiants supplémentaire');
  const directPermanentPassword = `direct-parent-${unique}`;
  const directParentSession = await activateAccessLink(
    directStudent.parentAccess.accessLink.url, directParentEmail, directPermanentPassword,
  );
  const directParentChildren = await api(directParentSession, 'GET', '/api/students');
  assert.deepEqual(directParentChildren.items.map((student) => student.id), [directStudent.student.id],
    'le nouveau compte parent peut immédiatement consulter les données de son enfant');
  const directReset = await api(admin, 'POST', `/api/students/${directStudent.student.id}/parent-access`, { reset: true });
  assert.equal(directReset.parentAccess.smsDelivery.status, 'envoye');
  assert.notEqual(directReset.parentAccess.accessLink.url, directStudent.parentAccess.accessLink.url, 'un nouveau lien remplace l’ancien');
  assert([401, 403].includes((await request('/api/students', { cookie: directParentSession })).status),
    'la réinitialisation depuis la fiche élève révoque la session parent précédente');
  const directResetPermanentPassword = `direct-reset-${unique}`;
  const directResetSession = await activateAccessLink(
    directReset.parentAccess.accessLink.url, directParentEmail, directResetPermanentPassword,
  );
  assert.equal((await api(directResetSession, 'GET', '/api/students')).items.length, 1);
  const directResetSms = smsCalls.filter((message) => message.to === '+242069112233'
    && String(message.message).includes(directParentEmail)).at(-1);
  assert(directResetSms?.message.includes(directReset.parentAccess.accessLink.url));

  const firstApplication = await request(admissionPath, { method: 'POST', body: {
    studentName: firstName, level: cp1Level, guardianName: 'Parent Parcours',
    guardianEmail: familyEmail, guardianPhone: '+242061234567', consent: true,
    clientMutationId: 'family-enrollment-first-001',
  } });
  assert.equal(firstApplication.status, 201, firstApplication.text);
  const findApplication = async (studentName) => {
    const result = await api(admin, 'GET', `/api/admissions?search=${encodeURIComponent(studentName)}`);
    return result.items.find((item) => item.studentName === studentName);
  };
  const directInscriteStatus = await request('/api/admissions', {
    method: 'POST', cookie: admin, body: {
      studentName: `Inscription contournee ${unique}`, level: cp1Level, guardianName: 'Parent Admission',
      guardianEmail: `bypass.inscrite.${unique}@example.test`, status: 'inscrite',
    },
  });
  assert.equal(directInscriteStatus.status, 400);
  assert.match(directInscriteStatus.json.error, /action « Inscrire »/i,
    'un nouveau dossier ne peut pas être marqué inscrit sans créer l’élève et affecter sa classe');
  const noEmailAdmissionName = `Admission sans e-mail ${unique}`;
  const noEmailAdmissionResponse = await api(admin, 'POST', '/api/admissions', {
    studentName: noEmailAdmissionName, level: cp1Level, guardianName: 'Parent Admission',
    guardianPhone: '', guardianEmail: '',
  }, 201);
  const noEmailAdmission = noEmailAdmissionResponse.admission;
  await api(admin, 'PATCH', `/api/admissions/${noEmailAdmission.id}`, { status: 'acceptee' });
  const acceptedWithoutEnrollment = await api(admin, 'PATCH', `/api/admissions/${noEmailAdmission.id}`, { status: 'inscrite' }, 400);
  assert.match(acceptedWithoutEnrollment.error, /action « Inscrire »/i,
    'un changement de statut ne peut contourner la conversion automatique en élève');
  const noEmailConversion = await request(`/api/admissions/${noEmailAdmission.id}/enroll`, {
    method: 'POST', cookie: admin, body: {},
  });
  assert.equal(noEmailConversion.status, 400, 'une conversion d’admission sans adresse parent doit être refusée');
  assert.match(noEmailConversion.json.error, /e-mail du tuteur est obligatoire/i);
  const missingClassName = `Niveau absent ${unique}`;
  const missingClassAdmission = (await api(admin, 'POST', '/api/admissions', {
    studentName: missingClassName, level: `Inexistant-${unique}`, guardianName: 'Parent Niveau',
    guardianEmail: `missing.class.${unique}@example.test`,
  }, 201)).admission;
  await api(admin, 'PATCH', `/api/admissions/${missingClassAdmission.id}`, { status: 'acceptee' });
  const missingClassEnrollment = await request(`/api/admissions/${missingClassAdmission.id}/enroll`, {
    method: 'POST', cookie: admin, body: {},
  });
  assert.equal(missingClassEnrollment.status, 400);
  assert.match(missingClassEnrollment.json.error, /aucune classe n’est configurée/i,
    'l’affectation ne retombe jamais silencieusement sur une classe d’un autre niveau');
  const mismatchedClassAdmission = (await api(admin, 'POST', '/api/admissions', {
    studentName: `Classe incompatible ${unique}`, level: cp1Level, guardianName: 'Parent Niveau',
    guardianEmail: `mismatched.class.${unique}@example.test`,
  }, 201)).admission;
  await api(admin, 'PATCH', `/api/admissions/${mismatchedClassAdmission.id}`, { status: 'acceptee' });
  const mismatchedClass = await request(`/api/admissions/${mismatchedClassAdmission.id}/enroll`, {
    method: 'POST', cookie: admin, body: { classId: familyClassCe1.class.id },
  });
  assert.equal(mismatchedClass.status, 400);
  assert.match(mismatchedClass.json.error, /ne correspond pas au niveau demandé/i);
  const noEmailAdmissionNameParts = noEmailAdmissionName.split(/\s+/);
  const noEmailVerifyDb = openTestDb();
  const noEmailStudentCount = noEmailVerifyDb.prepare(`SELECT COUNT(*) AS count FROM students
    WHERE school_id=? AND lower(first_name)=lower(?) AND lower(last_name)=lower(?)`)
    .get(smsTenantId, noEmailAdmissionNameParts[0], noEmailAdmissionNameParts.slice(1).join(' ')).count;
  noEmailVerifyDb.close();
  assert.equal(noEmailStudentCount, 0, 'le refus ne laisse ni fiche élève ni accès partiel');
  const repairedAdmissionEmail = `admission.emailonly.${unique}@example.test`;
  await api(admin, 'PATCH', `/api/admissions/${noEmailAdmission.id}`, { guardianEmail: repairedAdmissionEmail });
  const emailOnlyEnrollment = await api(admin, 'POST', `/api/admissions/${noEmailAdmission.id}/enroll`, {}, 201);
  assert.equal(emailOnlyEnrollment.parentAccess.emailDelivery.status, 'envoye');
  assert.equal(emailOnlyEnrollment.parentAccess.smsDelivery.status, 'non_envoye');
  assert.equal(emailOnlyEnrollment.parentAccess.email, repairedAdmissionEmail);
  assert.equal(emailOnlyEnrollment.student.classId, parallelFamilyClass.class.id,
    'la conversion sans classId choisit la classe de même niveau la moins remplie');
  assert.equal(emailOnlyEnrollment.student.classLevel, cp1Level.toLowerCase(),
    'la correspondance de niveau ignore la casse mais conserve le niveau de la classe');
  assert.equal(smsCalls.filter((message) => String(message.message).includes(repairedAdmissionEmail)).length, 0,
    'la conversion sans numéro n’envoie aucun SMS d’identifiants');

  const firstAdmission = await findApplication(firstName);
  assert(firstAdmission, 'le dossier public doit être visible par l’établissement');
  const prematureEnrollment = await request(`/api/admissions/${firstAdmission.id}/enroll`, {
    method: 'POST', cookie: admin, body: {},
  });
  assert.equal(prematureEnrollment.status, 400, 'un dossier doit être accepté avant sa conversion');
  await api(admin, 'PATCH', `/api/admissions/${firstAdmission.id}`, { status: 'acceptee' });
  const firstEnrollment = await api(admin, 'POST', `/api/admissions/${firstAdmission.id}/enroll`, {}, 201);
  assert.equal(firstEnrollment.parentAccess.status, 'created');
  assert.equal(firstEnrollment.parentAccess.email, familyEmail);
  assert.equal(firstEnrollment.student.classId, familyClass.class.id,
    'en cas d’égalité, la classe de même niveau est choisie de façon déterministe par son nom');
  assert.equal(firstEnrollment.student.classLevel, cp1Level);
  assert.equal(firstEnrollment.parentAccess.emailDelivery.status, 'envoye');
  assert.equal(firstEnrollment.parentAccess.smsDelivery.status, 'envoye');
  assert.equal(firstEnrollment.parentAccess.loginUrl, 'https://school-net-academy.test/connexion');
  assert.equal(firstEnrollment.invoice.itemLabel, "Frais d'inscription");
  assert.equal(firstEnrollment.invoice.balance, 25000);
  const admissionCredentialSmsCount = smsCalls.filter((message) => String(message.message).includes(familyEmail)).length;
  const duplicateEnrollment = await request(`/api/admissions/${firstAdmission.id}/enroll`, {
    method: 'POST', cookie: admin, body: {},
  });
  assert.equal(duplicateEnrollment.status, 409, 'une reprise de conversion ne doit pas créer une nouvelle facture');
  assert.equal(smsCalls.filter((message) => String(message.message).includes(familyEmail)).length, admissionCredentialSmsCount,
    'une conversion rejouée ne renvoie pas un second SMS d’identifiants');
  const conversionDb = openTestDb();
  const legacyPaymentCount = conversionDb.prepare('SELECT COUNT(*) AS count FROM payments WHERE student_id = ?').get(firstEnrollment.student.id).count;
  conversionDb.close();
  assert.equal(legacyPaymentCount, 0, 'les frais d’inscription ne doivent pas être recréés comme paiement legacy');

  const accessEmails = () => mailCalls.filter((mail) => mail.to === familyEmail && mail.subject.startsWith('Votre accès School Net Academy'));
  assert.equal(accessEmails().length, 1, 'un seul mot de passe provisoire envoyé pour le compte parent');
  const welcome = accessEmails()[0];
  assert(welcome.html.includes('https://school-net-academy.test/connexion'), 'l’e-mail doit pointer sur l’URL de connexion');
  assert.doesNotMatch(welcome.text, /Mot de passe\s*(provisoire)?\s*:/i, 'le courriel ne contient aucun mot de passe');
  const firstLinkUrl = welcome.text.match(/https?:\/\/\S+\/invitation\?token=[a-f0-9]+/)?.[0];
  assert(firstLinkUrl, 'le courriel contient un lien d’accès à usage unique');
  assert.equal(firstEnrollment.parentAccess.accessLink.url, firstLinkUrl);
  assert(firstEnrollment.parentAccess.accessLink?.url, 'un lien d’accès à usage unique est créé');
  const classNotice = mailCalls.filter((message) => message.to === familyEmail && message.subject === 'Inscription confirmée').at(-1);
  assert(classNotice, 'une notification d’inscription accompagne l’e-mail d’identifiants');
  assert(classNotice.text.includes(`Affectation automatique : ${familyClass.class.name} (niveau ${cp1Level})`));
  const initialCredentialSms = smsCalls.find((message) => message.to === '+242061234567'
    && String(message.message).includes(familyEmail));
  assert(initialCredentialSms, 'un SMS doit être envoyé automatiquement au téléphone du tuteur');
  assert(initialCredentialSms.message.includes(firstLinkUrl), 'le SMS contient le même lien d’accès que l’e-mail');
  assert(initialCredentialSms.message.includes('https://school-net-academy.test/connexion'), 'le SMS contient la page de connexion');
  const smsDb = openTestDb();
  const credentialSmsLog = smsDb.prepare(`SELECT status, provider, body, sensitive, body_encrypted, error
    FROM sms_outbox WHERE tenant_id = ? AND to_number = ? AND sensitive = 1 ORDER BY created_at DESC LIMIT 1`)
    .get(smsTenantId, '+242061234567');
  assert.equal(credentialSmsLog?.status, 'envoye');
  assert.equal(credentialSmsLog?.provider, 'webhook');
  assert.equal(credentialSmsLog?.body, 'Contenu sensible masqué');
  assert.equal(credentialSmsLog?.sensitive, 1);
  assert.equal(credentialSmsLog?.body_encrypted, null, 'un SMS direct ne conserve pas de copie chiffrée inutile');
  assert.equal(credentialSmsLog?.error, null);
  smsDb.close();
  const mailDb = openTestDb();
  const credentialLog = mailDb.prepare("SELECT html, text_body FROM email_outbox WHERE kind = 'acces-parent' AND lower(to_email) = lower(?) ORDER BY created_at DESC LIMIT 1").get(familyEmail);
  assert(credentialLog, 'le statut du courriel parent doit être journalisé');
  assert.equal(credentialLog.html, null, 'le mot de passe ne doit pas être stocké dans le journal e-mail');
  assert.equal(credentialLog.text_body, null, 'le mot de passe ne doit pas être stocké dans le texte du journal');
  mailDb.close();
  const firstFamilyPassword = `family-first-${unique}`;
  const firstFamilySession = await activateAccessLink(firstLinkUrl, familyEmail, firstFamilyPassword);
  assert.equal((await api(firstFamilySession, 'GET', '/api/students')).items.length, 1);

  const secondName = `Enfant B ${unique}`;
  const siblingApplication = await request(admissionPath, { method: 'POST', body: {
    studentName: secondName, level: ce1Level, guardianName: 'Parent Parcours',
    guardianEmail: familyEmail, guardianPhone: '+242061234567', consent: true,
    clientMutationId: 'family-enrollment-sibling-001',
  } });
  assert.equal(siblingApplication.status, 201, siblingApplication.text);
  const siblingAdmission = await findApplication(secondName);
  assert(siblingAdmission);
  await api(admin, 'PATCH', `/api/admissions/${siblingAdmission.id}`, { status: 'acceptee' });
  const secondEnrollment = await api(admin, 'POST', `/api/admissions/${siblingAdmission.id}/enroll`, {}, 201);
  assert.equal(secondEnrollment.parentAccess.status, 'existing');
  assert.equal(secondEnrollment.parentAccess.credentials, null, 'un compte parent existant ne reçoit pas un nouveau mot de passe');
  assert.equal(secondEnrollment.parentAccess.emailDelivery?.status, 'envoye', 'l’adresse de connexion est renvoyée sans modifier le mot de passe parent');
  assert.equal(secondEnrollment.student.classId, familyClassCe1.class.id,
    'un dossier CE1 est ajouté à une classe CE1, jamais aux classes CP1 voisines');
  assert.equal(secondEnrollment.student.classLevel, ce1Level);
  assert.equal(accessEmails().length, 1, 'le mot de passe existant n’est pas réinitialisé pour un frère ou une sœur');
  const siblingNotice = mailCalls.filter((message) => message.to === familyEmail && message.subject === 'Inscription confirmée').at(-1);
  assert(siblingNotice?.text.includes(`Affectation automatique : ${familyClassCe1.class.name} (niveau ${ce1Level})`));
  assert(siblingNotice?.text.includes(`Identifiant de connexion : ${familyEmail}`));
  assert(siblingNotice?.text.includes('mot de passe habituel reste inchangé'));
  assert(!siblingNotice?.text.includes(firstFamilyPassword), 'la notification ne dévoile ni ne remplace le secret parent existant');

  // Une autre école réelle, créée via l'API, a son propre parent et son élève.
  // La direction courante ne doit ni les lister ni pouvoir rattacher cet élève.
  const isolationAdminEmail = `isolation.admin.${unique}@example.test`;
  const isolationParentEmail = `isolation.parent.${unique}@example.test`;
  const isolationSignup = await request('/api/platform/signup', { method: 'POST', body: {
    schoolName: `École isolée ${unique}`, kind: 'ecole', country: 'Congo', countryCode: 'CG', currency: 'XAF',
    adminName: 'Direction autre école', email: isolationAdminEmail, password: 'isolation12345', plan: 'pro', payNow: false,
  } });
  assert.equal(isolationSignup.status, 201, isolationSignup.text);
  const isolationAdmin = await login(isolationAdminEmail, 'isolation12345');
  const isolationStudent = await api(isolationAdmin, 'POST', '/api/students', {
    firstName: 'Élève', lastName: 'Autre école', gender: 'F', guardianName: 'Parent autre école',
    guardianPhone: '+242060001122', guardianEmail: isolationParentEmail,
  }, 201);
  const isolationStudentId = isolationStudent.student.id;
  const isolationParentId = (await api(isolationAdmin, 'GET', '/api/parents')).items
    .find((item) => item.email === isolationParentEmail)?.id;
  assert(isolationParentId, 'le compte parent de l’autre école doit être créé avec l’élève');

  // Espace dédié direction : retrouver le parent existant et ses deux enfants,
  // rattacher sans écraser son mot de passe, puis lui remettre un accès connu.
  const parentsForSchool = await api(admin, 'GET', '/api/parents');
  assert(!parentsForSchool.items.some((item) => item.id === isolationParentId), 'la liste des parents est cloisonnée par établissement');
  const managedFamily = parentsForSchool.items.find((item) => item.email === familyEmail);
  assert(managedFamily, 'la direction retrouve le compte parent de son établissement');
  assert.deepEqual(new Set(managedFamily.children.map((child) => child.id)), new Set([firstEnrollment.student.id, secondEnrollment.student.id]));
  assert.equal(parentsForSchool.summary.children, parentsForSchool.items.reduce((sum, item) => sum + item.children.length, 0));
  const priorFamilySession = await login(familyEmail, firstFamilyPassword);
  const parentDeniedManagement = await request('/api/parents', { cookie: priorFamilySession });
  assert.equal(parentDeniedManagement.status, 403, 'un parent ne peut pas ouvrir l’espace de gestion réservé à la direction');
  const existingParentLink = await api(admin, 'POST', '/api/parents', {
    name: 'Parent Parcours', email: familyEmail, phone: '+242061234567',
    studentIds: [firstEnrollment.student.id, secondEnrollment.student.id],
  }, 200);
  assert.equal(existingParentLink.created, false);
  assert.equal(existingParentLink.parentAccess.credentials, null, 'le rattachement d’un compte existant conserve son mot de passe');
  const unlinkedExistingChild = await api(admin, 'POST', '/api/students', {
    firstName: `Ajout manuel ${unique}`, lastName: 'Famille', gender: 'F',
    classId: familyClass.class.id, studentType: 'etudiant',
  }, 201);
  const unlinkedExistingChildDb = openTestDb();
  unlinkedExistingChildDb.prepare(`UPDATE students SET student_type='eleve', guardian_name='Parent Parcours',
    guardian_phone='+242061234567', guardian_email=?, guardian_user_id=NULL WHERE id=? AND school_id=?`)
    .run(familyEmail, unlinkedExistingChild.student.id, smsTenantId);
  unlinkedExistingChildDb.close();
  const linkedExistingChild = await api(admin, 'POST', `/api/parents/${managedFamily.id}/children`, {
    studentIds: [unlinkedExistingChild.student.id],
  });
  assert.equal(linkedExistingChild.linkedChildren, 1);
  assert.equal(linkedExistingChild.emailDelivery?.status, 'envoye');
  const existingLinkMail = mailCalls.filter((message) => message.to === familyEmail
    && message.subject.startsWith('Un enfant a été rattaché')).at(-1);
  assert(existingLinkMail, 'l’ajout manuel d’un enfant à un compte existant envoie une confirmation');
  assert(existingLinkMail.text.includes(`Identifiant de connexion : ${familyEmail}`));
  assert(existingLinkMail.text.includes(`Ajout manuel ${unique} Famille`));
  assert(existingLinkMail.text.includes('mot de passe habituel reste inchangé'));
  assert(!existingLinkMail.text.includes(firstFamilyPassword), 'la confirmation ne révèle ni ne change le mot de passe parent');
  assert.equal((await api(await login(familyEmail, firstFamilyPassword), 'GET', '/api/students')).items.length, 3,
    'le compte parent garde son mot de passe et voit le nouvel enfant');
  const rotatedParentAccess = await api(admin, 'POST', `/api/parents/${managedFamily.id}/reset-password`);
  assert.equal(rotatedParentAccess.parentAccess.emailDelivery.status, 'envoye');
  assert.equal(rotatedParentAccess.parentAccess.smsDelivery.status, 'envoye');
  assert(rotatedParentAccess.parentAccess.accessLink.url);
  assert.notEqual(rotatedParentAccess.parentAccess.accessLink.url, firstLinkUrl);
  const resetCredentialSms = smsCalls.filter((message) => message.to === '+242061234567'
    && String(message.message).includes(familyEmail)).at(-1);
  assert(resetCredentialSms?.message.includes(rotatedParentAccess.parentAccess.accessLink.url),
    'les nouveaux identifiants sont transmis par SMS lors de la réinitialisation');
  const expiredFamilySession = await request('/api/students', { cookie: priorFamilySession });
  assert([401, 403].includes(expiredFamilySession.status), 'la réinitialisation révoque aussi les sessions parent déjà ouvertes');
  const staleParentLogin = await request('/api/auth/login', { method: 'POST', body: { email: familyEmail, password: firstFamilyPassword } });
  assert.equal(staleParentLogin.status, 401, 'la réinitialisation invalide l’ancien mot de passe');
  assert(rotatedParentAccess.parentAccess.accessLink?.url, 'un lien d’accès à usage unique est créé');
  const usableParentPassword = `family-after-reset-${unique}`;
  assert.equal(accessEmails().length, 2, 'un nouvel accès n’est envoyé que sur demande de la direction');
  const rotatedFamilySession = await activateAccessLink(
    rotatedParentAccess.parentAccess.accessLink.url, familyEmail, usableParentPassword,
  );
  const managedChildrenAfterReset = await api(rotatedFamilySession, 'GET', '/api/students');
  assert.deepEqual(new Set(managedChildrenAfterReset.items.map((student) => student.id)), new Set([firstEnrollment.student.id, secondEnrollment.student.id, unlinkedExistingChild.student.id]));

  const emailOnly = `email.only.${unique}@example.test`;
  const emailOnlyStudent = await api(admin, 'POST', '/api/students', {
    firstName: `Inscription sans SMS ${unique}`, lastName: 'Famille', gender: 'F',
    guardianName: 'Parent E-mail', guardianEmail: emailOnly,
  }, 201);
  assert.equal(emailOnlyStudent.parentAccess.emailDelivery.status, 'envoye');
  assert.equal(emailOnlyStudent.parentAccess.smsDelivery.status, 'non_envoye');
  assert(emailOnlyStudent.parentAccess.accessLink?.url, 'un lien d’accès à usage unique est créé');
  assert.equal(smsCalls.filter((message) => String(message.message).includes(emailOnly)).length, 0,
    'aucun SMS d’identifiants n’est envoyé sans numéro de téléphone');
  const emailOnlyCredential = mailCalls.find((mail) => mail.to === emailOnly
    && mail.subject.startsWith('Votre accès School Net Academy'));
  assert(emailOnlyCredential?.html.includes('https://school-net-academy.test/connexion'),
    'l’e-mail seul contient le lien officiel de connexion');

  const importEmail = `import.parent.${unique}@example.test`;
  const importRows = [
    { firstName: `Importé ${unique}`, lastName: 'Parent', gender: 'M', studentType: 'eleve',
      guardianName: 'Parent Import', guardianEmail: importEmail, guardianPhone: '' },
    { firstName: `Sans adresse ${unique}`, lastName: 'Parent', gender: 'F', studentType: 'eleve',
      guardianName: 'Parent Sans Adresse', guardianEmail: '' },
    { firstName: `Adresse invalide ${unique}`, lastName: 'Parent', gender: 'F', studentType: 'eleve',
      guardianName: 'Parent Invalide', guardianEmail: 'pas-une-adresse' },
  ];
  const importPreview = await api(admin, 'POST', '/api/students/import', {
    rows: importRows, dryRun: true, notify: false,
  });
  assert.equal(importPreview.ready, 1);
  assert.equal(importPreview.skipped.length, 2);
  assert.match(importPreview.skipped[0].reason, /e-mail du tuteur obligatoire/i);
  assert.match(importPreview.skipped[1].reason, /adresse e-mail du tuteur invalide/i);
  assert.equal(importPreview.created, 0);
  const importedFamily = await api(admin, 'POST', '/api/students/import', {
    rows: importRows, notify: false,
  }, 201);
  assert.equal(importedFamily.created, 1);
  assert.equal(importedFamily.accountsOpened, 1);
  assert.deepEqual(importedFamily.credentialDelivery, {
    emailSent: 1, emailFailed: 0, smsSent: 0, smsFailed: 0, smsNotSent: 1,
  });
  assert.equal(importedFamily.parentAccessIssues.length, 0);
  assert.equal(smsCalls.filter((message) => String(message.message).includes(importEmail)).length, 0,
    'l’import CSV n’envoie aucun SMS d’identifiants sans téléphone');
  assert(mailCalls.some((mail) => mail.to === importEmail
    && mail.subject.startsWith('Votre accès School Net Academy')),
  'l’import CSV envoie automatiquement les identifiants par e-mail');

  const failedImportEmail = `import.delivery.fail.${unique}@example.test`;
  const failedImportPhone = '+242069876599';
  failingMailRecipient = failedImportEmail;
  failingSmsRecipient = failedImportPhone;
  const failedImport = await api(admin, 'POST', '/api/students/import', {
    rows: [{ firstName: `Échec import ${unique}`, lastName: 'Parent', gender: 'F',
      guardianEmail: failedImportEmail, guardianPhone: failedImportPhone }],
    notify: false,
  }, 201);
  assert.deepEqual(failedImport.credentialDelivery, {
    emailSent: 0, emailFailed: 1, smsSent: 0, smsFailed: 1, smsNotSent: 0,
  });
  const failedImportIssue = failedImport.parentAccessIssues[0];
  assert.equal(failedImportIssue.status, 'delivery-failed');
  assert.equal(failedImportIssue.emailStatus, 'echec');
  assert.equal(failedImportIssue.smsStatus, 'echec');
  assert.match(failedImportIssue.emailError, /message confidentiel/i);
  const failedImportSms = smsCalls.find((message) => message.to === failedImportPhone
    && String(message.message).includes(failedImportEmail));
  const failedImportPassword = String(failedImportSms?.message ?? '').match(/https?:\/\/\S+\/invitation\?token=[a-f0-9]+/)?.[0];
  assert(failedImportPassword, 'le SMS simulé contient le lien d’accès');
  assert(!JSON.stringify(failedImport).includes(failedImportPassword),
    'l’import ne renvoie jamais le lien d’accès dans son résultat');
  const failedImportDb = openTestDb();
  const failedImportMailLog = failedImportDb.prepare(`SELECT html,text_body FROM email_outbox
    WHERE kind='acces-parent' AND lower(to_email)=lower(?) ORDER BY created_at DESC LIMIT 1`)
    .get(failedImportEmail);
  assert.equal(failedImportMailLog.html, null);
  assert.equal(failedImportMailLog.text_body, null);
  const failedImportSmsLog = failedImportDb.prepare(`SELECT body,error FROM sms_outbox
    WHERE tenant_id=? AND to_number=? AND sensitive=1 ORDER BY created_at DESC LIMIT 1`)
    .get(smsTenantId, failedImportPhone);
  assert.equal(failedImportSmsLog.body, 'Contenu sensible masqué');
  assert(!JSON.stringify(failedImportIssue).includes(failedImportPassword));
  failedImportDb.close();
  failingMailRecipient = null;
  failingSmsRecipient = null;

  // Le parcours Parents sait encore rattacher des dossiers historiques sans
  // adresse; le flux d’inscription scolaire, lui, exige l’e-mail avant l’accès.
  const unassignedA = await api(admin, 'POST', '/api/students', {
    firstName: `Orphelin A ${unique}`, lastName: 'Famille', gender: 'F', classId: familyClass.class.id,
    studentType: 'etudiant',
  }, 201);
  const unassignedB = await api(admin, 'POST', '/api/students', {
    firstName: `Orphelin B ${unique}`, lastName: 'Famille', gender: 'M', classId: familyClass.class.id,
    studentType: 'etudiant',
  }, 201);
  assert.equal(unassignedA.parentAccess, null);
  assert.equal(unassignedB.parentAccess, null);
  const legacyStudentDb = openTestDb();
  for (const student of [unassignedA.student, unassignedB.student]) {
    legacyStudentDb.prepare(`UPDATE students SET student_type='eleve', guardian_name='Parent Manuel',
      guardian_phone='+242069876543', guardian_email=NULL WHERE id=? AND school_id=?`)
      .run(student.id, smsTenantId);
  }
  legacyStudentDb.close();
  const manualParentEmail = `manual.parent.${unique}@example.test`;
  const createdManualParent = await api(admin, 'POST', '/api/parents', {
    name: 'Parent Manuel', email: manualParentEmail, phone: '+242069876543',
    studentIds: [unassignedA.student.id, unassignedB.student.id],
  }, 201);
  assert.equal(createdManualParent.created, true);
  assert.equal(createdManualParent.linkedChildren, 2);
  assert.equal(createdManualParent.parentAccess.emailDelivery.status, 'envoye');
  assert.equal(createdManualParent.parentAccess.smsDelivery.status, 'envoye');
  const manualPassword = createdManualParent.parentAccess.accessLink.url;
  const manualCredentialSms = smsCalls.find((message) => message.to === '+242069876543'
    && String(message.message).includes(manualParentEmail));
  assert(manualCredentialSms?.message.includes(manualPassword), 'l’accès parent créé par la direction est aussi transmis par SMS');
  assert(createdManualParent.parentAccess.accessLink?.url, 'un lien d’accès à usage unique est créé');
  const manualPermanentPassword = `manual-parent-${unique}`;
  const manualParent = await activateAccessLink(createdManualParent.parentAccess.accessLink.url, manualParentEmail, manualPermanentPassword);
  const manualChildren = await api(manualParent, 'GET', '/api/students');
  assert.deepEqual(new Set(manualChildren.items.map((student) => student.id)), new Set([unassignedA.student.id, unassignedB.student.id]),
    'le nouveau parent ne voit que les enfants choisis et associés');
  const refreshedParents = await api(admin, 'GET', '/api/parents');
  const manualParentRow = refreshedParents.items.find((item) => item.email === manualParentEmail);
  assert(manualParentRow);
  assert.equal(manualParentRow.children.length, 2);
  const invalidChildLink = await request(`/api/parents/${manualParentRow.id}/children`, {
    method: 'POST', cookie: admin, body: { studentIds: [isolationStudentId] },
  });
  assert.equal(invalidChildLink.status, 400, 'un élève d’un autre établissement ne peut pas être rattaché');
  const suspended = await api(admin, 'PATCH', `/api/parents/${manualParentRow.id}`, { status: 'suspendu' });
  assert.equal(suspended.parent.status, 'suspendu');
  const suspendedSession = await request('/api/students', { cookie: manualParent });
  assert([401, 403].includes(suspendedSession.status), 'la suspension coupe immédiatement une session parent déjà ouverte');
  const suspendedLogin = await request('/api/auth/login', { method: 'POST', body: { email: manualParentEmail, password: manualPermanentPassword } });
  assert.equal(suspendedLogin.status, 403, 'un parent suspendu ne peut plus ouvrir de session');
  const reactivated = await api(admin, 'PATCH', `/api/parents/${manualParentRow.id}`, { status: 'actif' });
  assert.equal(reactivated.parent.status, 'actif');
  const reactivatedParent = await login(manualParentEmail, manualPermanentPassword);
  assert.equal((await api(reactivatedParent, 'GET', '/api/students')).items.length, 2);

  const failedEmail = `delivery.fail.${unique}@example.test`;
  const failedPhone = '+242069887766';
  failingMailRecipient = failedEmail;
  failingSmsRecipient = failedPhone;
  const failedName = `Enfant Email KO ${unique}`;
  const failedApplication = await request(admissionPath, { method: 'POST', body: {
    studentName: failedName, level: cp1Level, guardianName: 'Parent Envoi',
    guardianEmail: failedEmail, guardianPhone: failedPhone, consent: true,
    clientMutationId: 'family-enrollment-email-failure-001',
  } });
  assert.equal(failedApplication.status, 201, failedApplication.text);
  const failedAdmission = await findApplication(failedName);
  assert(failedAdmission);
  await api(admin, 'PATCH', `/api/admissions/${failedAdmission.id}`, { status: 'acceptee' });
  const failedDeliveryEnrollment = await api(admin, 'POST', `/api/admissions/${failedAdmission.id}/enroll`, {}, 201);
  assert.equal(failedDeliveryEnrollment.parentAccess.emailDelivery.status, 'echec', 'un relais en erreur ne doit pas être annoncé comme envoyé');
  assert.match(failedDeliveryEnrollment.parentAccess.emailDelivery.error, /Échec de livraison du message confidentiel/);
  assert(!failedDeliveryEnrollment.parentAccess.emailDelivery.error.includes(failedDeliveryEnrollment.parentAccess.accessLink.url),
    'le détail d’erreur e-mail ne doit jamais conserver le mot de passe provisoire');
  assert.equal(failedDeliveryEnrollment.parentAccess.smsDelivery.status, 'echec', 'un relais SMS en erreur est signalé sans bloquer l’inscription');
  assert(failedDeliveryEnrollment.parentAccess.accessLink.url, 'les identifiants restent visibles à la direction si un canal échoue');
  assert(!failedDeliveryEnrollment.parentAccess.smsDelivery.error.includes(failedDeliveryEnrollment.parentAccess.accessLink.url),
    'le message de panne SMS ne révèle jamais le mot de passe');
  const failedMailDb = openTestDb();
  const failedCredentialLog = failedMailDb.prepare("SELECT status, html, text_body FROM email_outbox WHERE kind = 'acces-parent' AND lower(to_email) = lower(?) ORDER BY created_at DESC LIMIT 1").get(failedEmail);
  assert.equal(failedCredentialLog.status, 'echec');
  assert.equal(failedCredentialLog.html, null);
  assert.equal(failedCredentialLog.text_body, null);
  const failedSmsLog = failedMailDb.prepare(`SELECT status, body, sensitive, body_encrypted, error
    FROM sms_outbox WHERE tenant_id = ? AND to_number = ? AND sensitive = 1 ORDER BY created_at DESC LIMIT 1`)
    .get(smsTenantId, failedPhone);
  assert.equal(failedSmsLog.status, 'echec');
  assert.equal(failedSmsLog.body, 'Contenu sensible masqué');
  assert.equal(failedSmsLog.sensitive, 1);
  assert.equal(failedSmsLog.body_encrypted, null);
  assert(!String(failedSmsLog.error).includes(failedDeliveryEnrollment.parentAccess.accessLink.url),
    'une réponse fournisseur qui réémet le message reste expurgée du journal');
  failedMailDb.close();
  failingMailRecipient = null;
  failingSmsRecipient = null;

  const family = await login(familyEmail, usableParentPassword);
  const familyChildren = await api(family, 'GET', '/api/students');
  assert.deepEqual(new Set(familyChildren.items.map((student) => student.id)), new Set([firstEnrollment.student.id, secondEnrollment.student.id, unlinkedExistingChild.student.id]));
  const familyInvoices = await api(family, 'GET', '/api/finance/invoices');
  const firstFamilyInvoice = familyInvoices.items.find((invoice) => invoice.id === firstEnrollment.invoice.id);
  assert(firstFamilyInvoice, 'la facture d’inscription est visible par le compte parent');
  assert.equal(familyInvoices.items.filter((invoice) => invoice.studentId === firstEnrollment.student.id).length, 1,
    'la reprise de conversion ne doit pas doubler les factures de ce nouvel élève');
  assert.equal(firstFamilyInvoice.itemLabel, "Frais d'inscription");
  assert(!familyInvoices.items.some((invoice) => invoice.studentId === foreign.id), 'le parent ne voit pas la facture d’un autre élève');
  const familyDashboard = await api(family, 'GET', '/api/dashboard');
  assert.equal(familyDashboard.kpis.children, 3);
  assert.equal(familyDashboard.kpis.pending, 50000, 'les factures récentes entrent dans le suivi familial');
  assert.equal(familyDashboard.kpis.paid, 0, 'les paiements legacy d’autres familles ne sont pas mélangés');
  const enrollmentQuote = await api(family, 'GET', `/api/finance/family/payment-quote?${new URLSearchParams({
    invoiceId: firstFamilyInvoice.id, amountMinor: String(firstFamilyInvoice.balanceMinor), operator: 'MTN',
  })}`);
  assert(enrollmentQuote.quote.totalMinor > firstFamilyInvoice.balanceMinor);
  const enrollmentCheckout = await api(family, 'POST', `/api/finance/invoices/${firstFamilyInvoice.id}/checkout`, {
    amountMinor: firstFamilyInvoice.balanceMinor, operator: 'MTN', msisdn: '+242 06 123 45 67',
  }, 201);
  assert.equal(enrollmentCheckout.intent.collectionStatus, 'pending');
  assert.equal(enrollmentCheckout.intent.checkoutUrl, undefined);
  const pendingNotificationDb = openTestDb();
  const pendingStudentContact = pendingNotificationDb.prepare('SELECT school_id,guardian_phone FROM students WHERE id=?')
    .get(firstEnrollment.student.id);
  assert.equal(pendingNotificationDb.prepare("SELECT COUNT(*) AS count FROM email_outbox WHERE student_id=? AND kind='paiement'")
    .get(firstEnrollment.student.id).count, 0, 'une collecte en attente ne déclenche aucun e-mail de paiement');
  assert.equal(pendingNotificationDb.prepare("SELECT COUNT(*) AS count FROM sms_outbox WHERE tenant_id=? AND to_number=? AND lower(body) LIKE '%paiement de%'")
    .get(pendingStudentContact.school_id, pendingStudentContact.guardian_phone).count, 0, 'une collecte en attente ne déclenche aucun SMS de paiement');
  pendingNotificationDb.close();
  const enrollmentCollection = [...directCollections.values()].find((item) => item.client_reference === enrollmentCheckout.intent.reference);
  assert(enrollmentCollection, 'une collecte Monerails a été créée pour la facture de la famille');
  enrollmentCollection.status = 'succeeded';
  enrollmentCollection.fee = 195;
  enrollmentCollection.net = enrollmentCollection.amount - 195;
  enrollmentCollection.next_action = null;
  const confirmedEnrollmentPayment = await api(family, 'POST',
    `/api/finance/family/payment-intents/${enrollmentCheckout.intent.reference}/confirm`, {});
  assert.equal(confirmedEnrollmentPayment.state, 'paye');
  const paidNotificationDb = openTestDb();
  const paymentMailRows = paidNotificationDb.prepare("SELECT to_email,subject,status FROM email_outbox WHERE student_id=? AND kind='paiement'")
    .all(firstEnrollment.student.id);
  assert.equal(paymentMailRows.length, 1, 'la première confirmation envoie un seul e-mail de paiement à la famille');
  assert.equal(paymentMailRows[0].to_email, familyEmail.toLowerCase());
  assert.match(paymentMailRows[0].subject, /^Paiement reçu/);
  const paymentSmsRows = paidNotificationDb.prepare("SELECT to_number,body,status FROM sms_outbox WHERE tenant_id=? AND to_number=? AND lower(body) LIKE '%paiement de%'")
    .all(pendingStudentContact.school_id, pendingStudentContact.guardian_phone);
  assert.equal(paymentSmsRows.length, 1, 'la première confirmation met un seul SMS de paiement en file pour la famille');
  assert.match(paymentSmsRows[0].body, /reçu/i);
  assert.equal(mailCalls.filter((mail) => mail.to.toLowerCase() === familyEmail.toLowerCase() && mail.subject.startsWith('Paiement reçu')).length, 1);
  const receiptMail = mailCalls.find((mail) => mail.to.toLowerCase() === familyEmail.toLowerCase()
    && mail.subject.startsWith('Paiement reçu'));
  assert.match(receiptMail.html, /[Cc]ode-barres Code 128/);
  assert.match(receiptMail.html, new RegExp(confirmedEnrollmentPayment.receipt.number));
  assert.match(receiptMail.html, /Voir et imprimer mon reçu/);
  paidNotificationDb.close();
  const replayedEnrollmentPayment = await api(family, 'POST',
    `/api/finance/family/payment-intents/${enrollmentCheckout.intent.reference}/confirm`, {});
  assert.equal(replayedEnrollmentPayment.state, 'paye');
  const retryNotificationDb = openTestDb();
  assert.equal(retryNotificationDb.prepare("SELECT COUNT(*) AS count FROM email_outbox WHERE student_id=? AND kind='paiement'")
    .get(firstEnrollment.student.id).count, 1, 'une reprise ne redouble pas l’e-mail de paiement');
  assert.equal(retryNotificationDb.prepare("SELECT COUNT(*) AS count FROM sms_outbox WHERE tenant_id=? AND to_number=? AND lower(body) LIKE '%paiement de%'")
    .get(pendingStudentContact.school_id, pendingStudentContact.guardian_phone).count, 1, 'une reprise ne redouble pas le SMS de paiement');
  retryNotificationDb.close();
  assert.equal(mailCalls.filter((mail) => mail.to.toLowerCase() === familyEmail.toLowerCase() && mail.subject.startsWith('Paiement reçu')).length, 1);
  const refreshedFamilyDashboard = await api(family, 'GET', '/api/dashboard');
  assert.equal(refreshedFamilyDashboard.kpis.pending, 25000, 'le solde familial baisse après confirmation Monerails');
  assert.equal(refreshedFamilyDashboard.kpis.paid, 25000, 'un paiement rattaché à une facture est compté une seule fois');
  assert.equal(refreshedFamilyDashboard.children.find((child) => child.id === firstEnrollment.student.id).paid, 25000);

  const legacyCheckoutInvoice = await create(children.items[0].id);
  const legacyCheckout = await api(admin, 'POST', '/api/finance/momo/intents', {
    invoiceId: legacyCheckoutInvoice.id, provider: 'monerails', operator: 'MTN', amountMinor: 1000,
    msisdn: '+242061234567',
  }, 201);
  assert.match(legacyCheckout.intent.checkoutUrl, /^https:\/\//);
  const legacyDb = openTestDb();
  const legacyIntentRow = legacyDb.prepare('SELECT payload FROM payment_intents WHERE reference = ?')
    .get(legacyCheckout.intent.reference);
  const legacyPayload = JSON.parse(legacyIntentRow.payload);
  legacyPayload.checkoutUrl = 'http://insecure.example/checkout';
  legacyDb.prepare('UPDATE payment_intents SET payload = ? WHERE reference = ?')
    .run(JSON.stringify(legacyPayload), legacyCheckout.intent.reference);
  legacyDb.close();
  const legacyHistoryWithoutSafeLink = await api(parent, 'GET', '/api/finance/family/payment-intents');
  assert.equal(legacyHistoryWithoutSafeLink.items.find((item) => item.reference === legacyCheckout.intent.reference).checkoutUrl,
    null, 'un lien de paiement HTTP n’est jamais exposé à la famille');
  const resumedLegacyCheckout = await api(parent, 'POST',
    `/api/finance/family/payment-intents/${legacyCheckout.intent.reference}/confirm`, {});
  assert.equal(resumedLegacyCheckout.state, 'en_attente');
  assert.equal(resumedLegacyCheckout.checkoutUrl, legacyCheckout.intent.checkoutUrl,
    'la session Checkout Monerails encore ouverte peut être reprise');
  const legacyHistoryWithSafeLink = await api(parent, 'GET', '/api/finance/family/payment-intents');
  assert.equal(legacyHistoryWithSafeLink.items.find((item) => item.reference === legacyCheckout.intent.reference).checkoutUrl,
    legacyCheckout.intent.checkoutUrl, 'le lien de reprise vérifié reste visible dans l’historique parent');

  const liveMonerailsCannotBeAbandoned = await request(
    `/api/finance/family/payment-intents/${legacyCheckout.intent.reference}/abandon`,
    { method: 'POST', cookie: parent, body: { confirmNoDebit: true } });
  assert.equal(liveMonerailsCannotBeAbandoned.status, 409,
    'une session Monerails récupérable doit être vérifiée, jamais clôturée manuellement');
  const legacyInvoiceBeforeClosure = await api(admin, 'GET', `/api/finance/invoices/${legacyCheckoutInvoice.id}`);
  const retiredPayload = { paymentFlow: 'retired-momo', principalMinor: 1000, operator: 'MTN',
    collectionStatus: 'requires_otp', checkoutUrl: 'https://old-provider.example/pay',
    nextAction: { type: 'redirect', url: 'https://old-provider.example/pay', message: 'ancienne page' } };
  const retiredIntentDb = openTestDb();
  retiredIntentDb.prepare(`UPDATE payment_intents SET provider = ?, external_ref = NULL, payload = ?,
    status = 'en_attente', confirmed_at = NULL WHERE reference = ?`)
    .run('momo', JSON.stringify(retiredPayload), legacyCheckout.intent.reference);
  retiredIntentDb.close();
  const retiredConfirm = await request(
    `/api/finance/family/payment-intents/${legacyCheckout.intent.reference}/confirm`,
    { method: 'POST', cookie: parent, body: {} });
  assert.equal(retiredConfirm.status, 409, 'une intention avec ancien prestataire n’est pas vérifiée auprès du mauvais service');
  const retiredHistory = await api(parent, 'GET', '/api/finance/family/payment-intents');
  const retiredHistoryItem = retiredHistory.items.find((item) => item.reference === legacyCheckout.intent.reference);
  assert.equal(retiredHistoryItem.provider, 'momo');
  assert.equal(retiredHistoryItem.legacyAbandoned, false);
  assert.equal(retiredHistoryItem.checkoutUrl, null, 'aucune URL d’un prestataire retiré n’est exposée');
  assert.equal(retiredHistoryItem.nextAction, null, 'aucune ancienne action de paiement n’est proposée');
  assert.equal(retiredHistoryItem.collectionStatus, null, 'aucun OTP Monerails n’est demandé pour un ancien prestataire');
  const falseNoDebit = await request(
    `/api/finance/family/payment-intents/${legacyCheckout.intent.reference}/abandon`,
    { method: 'POST', cookie: parent, body: { confirmNoDebit: false } });
  assert.equal(falseNoDebit.status, 400, 'la clôture exige une confirmation explicite d’absence de débit');
  const nonParentClosure = await request(
    `/api/finance/family/payment-intents/${legacyCheckout.intent.reference}/abandon`,
    { method: 'POST', cookie: admin, body: { confirmNoDebit: true } });
  assert.equal(nonParentClosure.status, 403, 'seul le parent associé à la facture peut clôturer sa demande');

  const closedLegacyIntent = await api(parent, 'POST',
    `/api/finance/family/payment-intents/${legacyCheckout.intent.reference}/abandon`, { confirmNoDebit: true });
  assert.equal(closedLegacyIntent.state, 'echec');
  assert.equal(closedLegacyIntent.legacyAbandoned, true);
  assert.match(closedLegacyIntent.message, /aucun paiement n’a été enregistré/i);
  const closedLegacyDb = openTestDb();
  const closedLegacyRow = closedLegacyDb.prepare('SELECT id, provider, status, payload FROM payment_intents WHERE reference = ?')
    .get(legacyCheckout.intent.reference);
  assert.equal(closedLegacyRow.provider, 'momo');
  assert.equal(closedLegacyRow.status, 'echec');
  assert.equal(JSON.parse(closedLegacyRow.payload).legacyAbandonment.confirmedNoDebit, true);
  const legacyClosureAudit = closedLegacyDb.prepare(`SELECT COUNT(*) AS count FROM audit_log
    WHERE action = 'paiement.ancienne_demande_cloturee' AND entity_id = ?`).get(closedLegacyRow.id);
  assert.equal(legacyClosureAudit.count, 1, 'la clôture parent est auditée');
  closedLegacyDb.close();
  const legacyInvoiceAfterClosure = await api(admin, 'GET', `/api/finance/invoices/${legacyCheckoutInvoice.id}`);
  assert.equal(legacyInvoiceAfterClosure.invoice.paidMinor, legacyInvoiceBeforeClosure.invoice.paidMinor,
    'clôturer une ancienne demande ne marque jamais la facture payée');
  const closureReplay = await api(parent, 'POST',
    `/api/finance/family/payment-intents/${legacyCheckout.intent.reference}/abandon`, { confirmNoDebit: true });
  assert.equal(closureReplay.legacyAbandoned, true, 'la clôture répétée est idempotente');

  const resumedAfterLegacyClosure = await request(`/api/finance/invoices/${legacyCheckoutInvoice.id}/checkout-session`, {
    method: 'POST', cookie: parent, body: { amountMinor: 1000, operator: 'MTN' },
  });
  assert.equal(resumedAfterLegacyClosure.status, 201, resumedAfterLegacyClosure.text);
  assert.equal(resumedAfterLegacyClosure.json.intent.status, 'en_attente', 'la facture peut reprendre un paiement Monerails');
  const createdSessionCountAfterLegacyResume = createdCheckoutSessions;
  const duplicateAfterLegacyClosure = await request(`/api/finance/invoices/${legacyCheckoutInvoice.id}/checkout-session`, {
    method: 'POST', cookie: parent, body: { amountMinor: 1000, operator: 'MTN' },
  });
  assert.equal(duplicateAfterLegacyClosure.status, 409, 'la nouvelle demande en attente empêche un double Checkout');
  assert.equal(createdCheckoutSessions, createdSessionCountAfterLegacyResume);
  const invoiceAfterNewSession = await api(admin, 'GET', `/api/finance/invoices/${legacyCheckoutInvoice.id}`);
  assert.equal(invoiceAfterNewSession.invoice.paidMinor, legacyInvoiceBeforeClosure.invoice.paidMinor,
    'créer la nouvelle session ne marque pas la facture payée sans confirmation serveur');

  // Parcours familial via Checkout hébergé : aucune URL n’est fabriquée, et une
  // réponse de création perdue est récupérée avec la même clé idempotente.
  const hostedFamilyInvoice = await create(children.items[0].id);
  const hostedFamilyQuote = await api(parent, 'GET', `/api/finance/family/payment-quote?${new URLSearchParams({
    invoiceId: hostedFamilyInvoice.id, amountMinor: '3000', operator: 'MTN',
  })}`);
  loseNextCheckoutResponse = true;
  const lostHostedFamilyResponse = await request(`/api/finance/invoices/${hostedFamilyInvoice.id}/checkout-session`, {
    method: 'POST', cookie: parent, body: { amountMinor: 3000, operator: 'MTN' },
  });
  assert.equal(lostHostedFamilyResponse.status, 202, lostHostedFamilyResponse.text);
  assert.equal(lostHostedFamilyResponse.json.intent.checkoutUrl, null, 'aucun lien n’est exposé avant vérification');
  const hostedFamilyReference = lostHostedFamilyResponse.json.intent.reference;
  const hostedFamilySessionCount = createdCheckoutSessions;
  const resumedHostedFamilyCheckout = await api(parent, 'POST',
    `/api/finance/family/payment-intents/${hostedFamilyReference}/confirm`, {});
  assert.equal(resumedHostedFamilyCheckout.state, 'en_attente');
  assert.match(resumedHostedFamilyCheckout.checkoutUrl, /^https:\/\/testmode\.monerails\.com\/c\//,
    'la page hébergée provient de l’URL Checkout HTTPS renvoyée par Monerails');
  assert.equal(createdCheckoutSessions, hostedFamilySessionCount,
    'la reprise avec la même référence idempotente ne crée pas une autre session');
  const hostedFamilyCall = collectionCalls.at(-1);
  assert.equal(hostedFamilyCall.body.amount, hostedFamilyQuote.quote.totalMinor);
  assert.equal(hostedFamilyCall.body.currency, 'XAF');
  assert.deepEqual(hostedFamilyCall.body.countries, ['CG']);
  assert.deepEqual(hostedFamilyCall.body.operators, ['MTN']);
  assert.equal(hostedFamilyCall.body.client_reference, hostedFamilyReference);
  assert.equal(hostedFamilyCall.idempotencyKey, hostedFamilyReference);
  const hostedFamilyHistory = await api(parent, 'GET', '/api/finance/family/payment-intents');
  assert.equal(hostedFamilyHistory.items.find((item) => item.reference === hostedFamilyReference).checkoutUrl,
    resumedHostedFamilyCheckout.checkoutUrl, 'le lien vérifié reste disponible pour reprendre le paiement');
  let hostedSession = [...checkoutSessions.values()].find((item) => item.client_reference === hostedFamilyReference);
  assert(hostedSession);
  const beforeHostedConfirmation = await api(admin, 'GET', `/api/finance/invoices/${hostedFamilyInvoice.id}`);
  assert.equal(beforeHostedConfirmation.invoice.paidMinor, 0, 'le solde ne baisse pas à la création ou à la reprise de session');
  hostedSession.status = 'complete';
  const hostedFamilyConfirmed = await api(parent, 'POST',
    `/api/finance/family/payment-intents/${hostedFamilyReference}/confirm`, {});
  assert.equal(hostedFamilyConfirmed.state, 'paye', 'la session est rapprochée côté serveur avant de solder la facture');
  const afterHostedConfirmation = await api(admin, 'GET', `/api/finance/invoices/${hostedFamilyInvoice.id}`);
  assert.equal(afterHostedConfirmation.invoice.paidMinor, 3000);

  const immediateHostedPage = await request(`/api/finance/invoices/${hostedFamilyInvoice.id}/checkout-session`, {
    method: 'POST', cookie: parent, body: { amountMinor: 1000, operator: 'MTN' },
  });
  assert.equal(immediateHostedPage.status, 201, immediateHostedPage.text);
  assert.match(immediateHostedPage.json.intent.checkoutUrl, /^https:\/\/testmode\.monerails\.com\/c\//,
    'la réponse initiale expose l’URL HTTPS vérifiée de Checkout');
  const immediateHostedReference = immediateHostedPage.json.intent.reference;
  const immediateHostedSession = [...checkoutSessions.values()].find((item) => item.client_reference === immediateHostedReference);
  assert(immediateHostedSession);
  const beforeImmediateHostedConfirmation = await api(admin, 'GET', `/api/finance/invoices/${hostedFamilyInvoice.id}`);
  assert.equal(beforeImmediateHostedConfirmation.invoice.paidMinor, 3000,
    'la création de la page Checkout seule ne marque pas la facture payée');
  immediateHostedSession.status = 'complete';
  const immediateHostedConfirmation = await api(parent, 'POST',
    `/api/finance/family/payment-intents/${immediateHostedReference}/confirm`, {});
  assert.equal(immediateHostedConfirmation.state, 'paye');
  const afterImmediateHostedConfirmation = await api(admin, 'GET', `/api/finance/invoices/${hostedFamilyInvoice.id}`);
  assert.equal(afterImmediateHostedConfirmation.invoice.paidMinor, 4000);

  untrustedNextCheckoutUrl = true;
  const untrustedHostedPage = await request(`/api/finance/invoices/${hostedFamilyInvoice.id}/checkout-session`, {
    method: 'POST', cookie: parent, body: { amountMinor: 1000, operator: 'MTN' },
  });
  assert.equal(untrustedHostedPage.status, 202, untrustedHostedPage.text);
  assert.equal(untrustedHostedPage.json.intent.checkoutUrl, null, 'une URL HTTPS hors domaine Monerails n’est pas ouverte');
  const rejectedHostedPage = await api(parent, 'POST',
    `/api/finance/family/payment-intents/${untrustedHostedPage.json.intent.reference}/confirm`, {});
  assert.equal(rejectedHostedPage.state, 'en_attente');
  assert.equal(rejectedHostedPage.checkoutUrl, null, 'la reprise refuse aussi un hôte tiers non vérifié');
  const afterRejectedHostedPage = await api(admin, 'GET', `/api/finance/invoices/${hostedFamilyInvoice.id}`);
  assert.equal(afterRejectedHostedPage.invoice.paidMinor, 4000, 'aucun solde n’est modifié sans confirmation serveur cohérente');

  const publicBeforeDisable = await request(`/api/public/admissions/${secondAdmission.json.token}`);
  assert.equal(publicBeforeDisable.json.dossier.onlinePayment.available, true,
    'la famille voit le paiement en ligne tant que la direction l’autorise');
  const settingDisabled = await api(admin, 'PUT', '/api/finance/settings', { onlineCollection: false });
  assert.equal(settingDisabled.settings.onlineCollection, false, 'la direction peut désactiver l’encaissement en ligne');
  assert.equal((await api(admin, 'GET', '/api/finance/settings')).settings.onlineCollection, false,
    'le choix est persisté dans les réglages financiers');
  await api(parent, 'PUT', '/api/finance/settings', { onlineCollection: true }, 403);
  assert.equal((await api(parent, 'GET', '/api/finance/payment-operators')).onlineCollection, false,
    'le parcours familial reflète le blocage');
  const publicAfterDisable = await request(`/api/public/admissions/${secondAdmission.json.token}`);
  assert.equal(publicAfterDisable.json.dossier.onlinePayment.available, false,
    'le dossier public masque le paiement en ligne après désactivation');

  const disabledSessionCount = createdCheckoutSessions;
  const disabledCheckoutCalls = collectionCalls.length;
  const disabledDirectCalls = directCollectionCalls.length;
  const blockedAdmissionPayment = await request(`/api/public/admissions/${secondAdmission.json.token}/pay`, {
    method: 'POST', body: payBody,
  });
  assert.equal(blockedAdmissionPayment.status, 400, blockedAdmissionPayment.text);
  assert.match(blockedAdmissionPayment.json.error, /pas activé/i);
  const blockedHostedPayment = await request(`/api/finance/invoices/${hostedFamilyInvoice.id}/checkout-session`, {
    method: 'POST', cookie: parent, body: { amountMinor: 1000, operator: 'MTN' },
  });
  assert.equal(blockedHostedPayment.status, 400, blockedHostedPayment.text);
  const blockedDirectPayment = await request(`/api/finance/invoices/${invoice.id}/checkout`, {
    method: 'POST', cookie: parent, body: { amountMinor: 1000, operator: 'MTN', msisdn: '+242061234567' },
  });
  assert.equal(blockedDirectPayment.status, 400, blockedDirectPayment.text);
  const blockedAdminPayment = await request('/api/finance/momo/intents', {
    method: 'POST', cookie: admin,
    body: { invoiceId: invoice.id, provider: 'monerails', operator: 'MTN', amountMinor: 1000, msisdn: '+242061234567' },
  });
  assert.equal(blockedAdminPayment.status, 400, blockedAdminPayment.text);
  assert.equal(createdCheckoutSessions, disabledSessionCount, 'aucune nouvelle session prestataire après désactivation');
  assert.equal(collectionCalls.length, disabledCheckoutCalls, 'aucun Checkout externe créé après désactivation');
  assert.equal(directCollectionCalls.length, disabledDirectCalls, 'aucune collecte Mobile Money créée après désactivation');
  await api(admin, 'PUT', '/api/finance/settings', { onlineCollection: true });
  console.log('✓ Paiement en ligne : la direction peut désactiver/réactiver; l’API bloque les nouvelles sessions et collectes.');

  const subscriptionSuffix = String(Date.now());
  const cmsPricing = structuredClone((await api(superAdmin, 'GET', '/api/platform/content')).content.pricing);
  cmsPricing.plans.find((plan) => plan.id === 'essentiel').price = 17_000;
  cmsPricing.plans.find((plan) => plan.id === 'pro').price = 47_000;
  cmsPricing.plans.find((plan) => plan.id === 'universite').price = 2_000_000;
  await api(superAdmin, 'PUT', '/api/platform/content', { pricing: cmsPricing });
  const publicPricing = (await request('/api/content')).json.content.pricing.plans;
  // Le site public n'expose plus aucun montant d'abonnement (tarifs dans l'espace privé).
  for (const plan of publicPricing) assert.equal(Object.hasOwn(plan, 'price'), false, 'aucun montant d’abonnement sur le site public');
  const publicCatalog = await request('/api/platform/catalog?currency=KES');
  for (const plan of publicCatalog.json.plans) {
    assert.equal(Object.hasOwn(plan, 'localPrice'), false, 'le catalogue public n’affiche pas de prix');
    assert.equal(Object.hasOwn(plan, 'priceFcfa'), false);
  }
  assert.deepEqual(publicCatalog.json.plans.map((plan) => plan.id), ['essentiel', 'pro'],
    'le catalogue public ne propose que les offres Essentiel et Pro');
  const universityAdminCatalog = await api(superAdmin, 'GET', '/api/platform/catalog/admin?currency=KES');
  assert.equal(universityAdminCatalog.plans.find((plan) => plan.id === 'universite').priceFcfa, 2_000_000);
  assert.equal(universityAdminCatalog.plans.find((plan) => plan.id === 'universite').localPrice, 440_000);
  const mrrBeforeSubscriptionScenarios = (await api(superAdmin, 'GET', '/api/platform/overview')).kpis.mrr;
  const kesSignup = await request('/api/platform/signup', { method: 'POST', body: {
    schoolName: `École KES ${subscriptionSuffix}`, kind: 'ecole', country: 'Kenya', countryCode: 'KE', currency: 'KES',
    adminName: 'Direction KES', email: `kes.subscription.${subscriptionSuffix}@example.test`, password: 'kes-test-12345',
    plan: 'essentiel', payNow: true,
  } });
  assert.equal(kesSignup.status, 201, kesSignup.text);
  // L'inscription publique ne lance plus de paiement, même si l'ancien champ payNow est envoyé.
  assert.equal(kesSignup.json.checkoutUrl, null, 'l’inscription publique n’ouvre aucune session de paiement');
  assert.equal(kesSignup.json.checkoutError, null);
  // Le paiement en ligne de l'abonnement se fait depuis l'espace privé de l'établissement.
  wrapNextCheckoutResponse = true;
  const kesCheckout = await request('/api/platform/billing/checkout', { method: 'POST', cookie: kesSignup.cookie, body: { plan: 'essentiel' } });
  assert.equal(kesCheckout.status, 201, kesCheckout.text);
  assert.match(kesCheckout.json.url, /^https:\/\/testmode\.monerails\.com\/c\//,
    'une session enveloppée dans data.object est normalisée et son URL validée');
  // Garde RDC : les encaissements en ligne de la RDC passent par OPT Gateway, jamais
  // par Monerails. Le flux OPT complet (carte/mobile, webhook, conversion USD-CDF) est
  // couvert par scripts/check-optgateway-subscription.mjs ; ici on vérifie seulement que
  // la route Monerails refuse une école de RDC et renvoie vers OPT Gateway.
  const rdcSignup = await request('/api/platform/signup', { method: 'POST', body: {
    schoolName: `École RDC ${subscriptionSuffix}`, kind: 'ecole', country: 'RD Congo', countryCode: 'CD', currency: 'CDF',
    adminName: 'Direction RDC', email: `rdc.subscription.${subscriptionSuffix}@example.test`, password: 'rdc-test-12345',
  } });
  assert.equal(rdcSignup.status, 201, rdcSignup.text);
  const rdcCheckout = await request('/api/platform/billing/checkout', { method: 'POST', cookie: rdcSignup.cookie, body: { plan: 'essentiel' } });
  assert.equal(rdcCheckout.status, 400, rdcCheckout.text);
  assert.match(rdcCheckout.text, /OPT Gateway/, 'la RDC est renvoyée vers OPT Gateway, pas vers Monerails');
  const kesBilling = await api(kesSignup.cookie, 'GET', '/api/platform/billing');
  assert.equal(kesBilling.plans.find((plan) => plan.id === 'essentiel').localPrice, 3_740,
    'la facturation de l’école reprend le tarif CMS converti');
  assert.equal(kesBilling.plans.find((plan) => plan.id === 'pro').localPrice, 10_340);
  const billingUniversity = kesBilling.plans.find((plan) => plan.id === 'universite');
  assert.equal(billingUniversity.manualOnly, true);
  for (const field of ['priceFcfa', 'price', 'localPrice', 'localCurrency']) {
    assert.equal(Object.hasOwn(billingUniversity, field), false, `la facturation publique ne divulgue pas le prix Université (${field})`);
  }
  const offlineProPayment = await request('/api/platform/billing/pay', {
    method: 'POST', cookie: kesSignup.cookie, body: { plan: 'pro', method: 'virement' },
  });
  assert.equal(offlineProPayment.status, 202, offlineProPayment.text);
  const billingTicketDb = openTestDb();
  const billingTicket = billingTicketDb.prepare('SELECT subject FROM support_tickets WHERE id = ?')
    .get(offlineProPayment.json.ticketId);
  const billingMessage = billingTicketDb.prepare('SELECT body FROM support_messages WHERE ticket_id = ?')
    .get(offlineProPayment.json.ticketId);
  assert(billingTicket.subject.replace(/\s/g, '').includes('10340KESparmois'),
    'le ticket hors ligne reprend le prix Pro CMS converti dans la devise de l’école');
  assert(billingMessage.body.includes('47000 FCFA par mois'),
    'le message hors ligne enregistre le tarif FCFA modifié par l’administration');
  billingTicketDb.close();
  const kesSubscriptionCall = collectionCalls.at(-1);
  assert.equal(kesSubscriptionCall.body.amount, 374_000, 'le tarif Essentiel de 17 000 XAF devient 3 740 KES puis 374 000 unités mineures');
  assert.equal(kesSubscriptionCall.body.currency, 'KES');
  assert.equal(kesSubscriptionCall.body.metadata.months, '1');
  assert.equal(kesSubscriptionCall.body.client_reference, kesCheckout.json.reference);
  assert.equal(kesSubscriptionCall.idempotencyKey, kesCheckout.json.reference);
  const kesReference = kesCheckout.json.reference;
  const kesSession = [...checkoutSessions.values()].find((item) => item.client_reference === kesReference);
  assert(kesSession);
  cmsPricing.plans.find((plan) => plan.id === 'essentiel').price = 19_000;
  await api(superAdmin, 'PUT', '/api/platform/content', { pricing: cmsPricing });
  const pendingKesState = await request(`/api/public/subscription/${encodeURIComponent(kesReference)}`);
  assert.equal(pendingKesState.json.status, 'en_attente');
  const badKesAmount = await signedWebhook('checkout.session.completed', {
    id: kesSession.id, client_reference: kesReference, status: 'complete', amount: 3_740, currency: 'KES',
  });
  assert.equal(badKesAmount.status, 400, 'le webhook rejette le montant majeur au lieu des centimes attendus');
  const badKesCurrency = await signedWebhook('checkout.session.completed', {
    id: kesSession.id, client_reference: kesReference, status: 'complete', amount: 374_000, currency: 'XAF',
  });
  assert.equal(badKesCurrency.status, 400, 'le webhook rejette une devise différente');
  const badKesReference = await signedWebhook('checkout.session.completed', {
    id: kesSession.id, client_reference: kesReference, status: 'complete', amount: 374_000, currency: 'KES',
    metadata: { kind: 'subscription', reference: 'ABO-OTHER' },
  });
  assert.equal(badKesReference.status, 400, 'les références client et metadata doivent correspondre');
  const badKesSession = await signedWebhook('checkout.session.completed', {
    id: 'wrong-session', client_reference: kesReference, status: 'complete', amount: 374_000, currency: 'KES',
  });
  assert.equal(badKesSession.status, 400, 'le webhook doit correspondre à la session enregistrée');
  assert.equal((await request(`/api/public/subscription/${encodeURIComponent(kesReference)}`)).json.status, 'en_attente',
    'un événement incohérent ne modifie pas l’état de l’abonnement');
  const validKesWebhook = await signedWebhook('checkout.session.completed', {
    id: kesSession.id, client_reference: kesReference, status: 'complete', amount: 374_000, currency: 'KES',
    metadata: { kind: 'subscription', reference: kesReference },
  });
  assert.equal(validKesWebhook.status, 200, validKesWebhook.text);
  const duplicateKesWebhook = await signedWebhook('checkout.session.completed', {
    id: kesSession.id, status: 'complete',
    payment: { amount: 374_000, currency: 'KES' },
    metadata: { kind: 'subscription', client_reference: kesReference },
  });
  assert.equal(duplicateKesWebhook.status, 200, 'metadata.client_reference et les montants dans payment sont rapprochés');
  assert.equal(duplicateKesWebhook.json.alreadyConfirmed, true, 'un webhook valide rejoué reste idempotent');
  const kesDb = openTestDb();
  const kesTenant = kesDb.prepare('SELECT id, paid_until FROM tenants WHERE lower(email) = lower(?)')
    .get(`kes.subscription.${subscriptionSuffix}@example.test`);
  const kesSub = kesDb.prepare('SELECT amount, amount_fcfa, currency, period_start, period_end FROM subscriptions WHERE tenant_id = ?')
    .get(kesTenant.id);
  assert.equal(kesSub.amount, 3_740, 'l’historique reste exprimé en unités majeures KES selon le nouveau tarif');
  assert.equal(kesSub.amount_fcfa, 17_000);
  assert.equal(kesSub.currency, 'KES');
  assert.equal(kesDb.prepare('SELECT COUNT(*) AS count FROM subscriptions WHERE tenant_id = ?').get(kesTenant.id).count, 1);
  const kesMonthDays = (Date.parse(kesSub.period_end) - Date.parse(kesSub.period_start)) / 86_400_000;
  assert(kesMonthDays >= 27 && kesMonthDays <= 32, 'un abonnement Essentiel paie un mois et ouvre un mois');
  kesDb.close();
  assert.equal(kesSub.amount_fcfa, 17_000,
    'une intention en attente conserve le tarif du checkout même si le CMS change avant le webhook');
  cmsPricing.plans.find((plan) => plan.id === 'essentiel').price = 17_000;
  await api(superAdmin, 'PUT', '/api/platform/content', { pricing: cmsPricing });

  const universityPublicCatalogResponse = await request('/api/platform/catalog?currency=KES');
  assert.deepEqual(universityPublicCatalogResponse.json.plans.map((item) => item.id), ['essentiel', 'pro'],
    'le catalogue public ne propose que les offres Essentiel et Pro');
  const universityKesSuffix = `university-kes-${subscriptionSuffix}`;
  const deniedUniversityEmail = `${universityKesSuffix}@example.test`;
  const collectionCountBeforeUniversitySignup = collectionCalls.length;
  const universityPublicSignup = await request('/api/platform/signup', { method: 'POST', body: {
    schoolName: `Université Kenya ${subscriptionSuffix}`, kind: 'universite', institutionType: 'universite',
    country: 'Kenya', countryCode: 'KE', currency: 'KES',
    adminName: 'Direction Université Kenya', email: deniedUniversityEmail, password: 'kes-university-12345',
    plan: 'universite', payNow: true,
  } });
  assert.equal(universityPublicSignup.status, 400, universityPublicSignup.text);
  assert.match(universityPublicSignup.text, /support|universitaire/i);
  assert.equal(universityPublicSignup.cookie, '', 'aucune session n’est créée pour une inscription universitaire refusée');
  const universityPlanSpoof = await request('/api/platform/signup', { method: 'POST', body: {
    schoolName: `Université sans offre ${subscriptionSuffix}`, kind: 'universite', institutionType: 'universite',
    country: 'Kenya', countryCode: 'KE', currency: 'KES',
    adminName: 'Direction Université Kenya', email: `plan-spoof-${universityKesSuffix}@example.test`, password: 'kes-university-12345',
    plan: 'pro', payNow: true,
  } });
  assert.equal(universityPlanSpoof.status, 400, universityPlanSpoof.text,
    'le type universitaire est refusé même si un plan public Essentiel/Pro est forcé dans la requête');
  for (const [institutionType, label] of [
    ['institut', 'institut'], ['centre_formation', 'centre de formation'],
  ]) {
    const higherEducationSignup = await request('/api/platform/signup', { method: 'POST', body: {
      schoolName: `${label} public ${subscriptionSuffix}`, kind: 'ecole', institutionType,
      country: 'Congo-Brazzaville', countryCode: 'CG', currency: 'XAF',
      adminName: 'Direction Enseignement Supérieur',
      email: `${institutionType}-${universityKesSuffix}@example.test`, password: 'higher-education-12345',
      plan: 'pro', payNow: true,
    } });
    assert.equal(higherEducationSignup.status, 400, higherEducationSignup.text,
      `un type supérieur (${institutionType}) ne peut pas contourner le parcours d’ouverture support`);
    assert.match(higherEducationSignup.text, /support|supérieur/i);
    assert.equal(higherEducationSignup.cookie, '', 'aucune session n’est créée pour un type supérieur refusé');
  }
  assert.equal(collectionCalls.length, collectionCountBeforeUniversitySignup,
    'aucun compte universitaire ni paiement public n’est créé depuis le parcours public');
  // Le support ouvre l’espace via l’interface interne, sans paiement public.
  const universityManualEmail = `university-manual-${universityKesSuffix}@example.test`;
  const universityCreatedBySupport = await api(superAdmin, 'POST', '/api/platform/tenants', {
    name: `Université Kenya ${subscriptionSuffix}`, kind: 'universite', institutionType: 'universite',
    country: 'Kenya', countryCode: 'KE', currency: 'KES', ownerName: 'Direction Université Kenya',
    email: universityManualEmail, plan: 'universite', sendEmail: false,
  }, 201);
  const universityTenant = universityCreatedBySupport.tenant;
  assert.equal(universityTenant.plan, 'universite');

  const universityOwnerPassword = `university-owner-${subscriptionSuffix}`;
  assert.equal(universityCreatedBySupport.temporaryPassword, undefined);
  const universityOwnerCookie = await activateAccessLink(
    universityCreatedBySupport.accessLink.url, universityManualEmail, universityOwnerPassword,
  );
  const universityBilling = await api(universityOwnerCookie, 'GET', '/api/platform/billing');
  const universityBillingPlan = universityBilling.plans.find((item) => item.id === 'universite');
  assert.equal(universityBillingPlan.manualOnly, true);
  for (const field of ['priceFcfa', 'price', 'localPrice', 'localCurrency']) {
    assert.equal(Object.hasOwn(universityBillingPlan, field), false, `la facturation publique ne divulgue pas ${field}`);
  }
  const blockedUniversityCheckout = await request('/api/platform/billing/checkout', {
    method: 'POST', cookie: universityOwnerCookie, body: { plan: 'universite' },
  });
  assert.equal(blockedUniversityCheckout.status, 400, blockedUniversityCheckout.text);
  assert.match(blockedUniversityCheckout.text, /sur demande|manuelle/i);
  const blockedUniversityOfflinePayment = await request('/api/platform/billing/pay', {
    method: 'POST', cookie: universityOwnerCookie, body: { plan: 'universite', method: 'virement' },
  });
  assert.equal(blockedUniversityOfflinePayment.status, 400, blockedUniversityOfflinePayment.text);
  assert.match(blockedUniversityOfflinePayment.text, /contactez|manuellement/i);
  assert.equal(collectionCalls.length, collectionCountBeforeUniversitySignup,
    'aucun flux public de paiement Université ne contacte le prestataire');
  const universityDb = openTestDb();
  assert.equal(universityDb.prepare('SELECT 1 FROM tenants WHERE lower(email) = lower(?)').get(deniedUniversityEmail), undefined,
    'le refus public ne crée ni compte ni espace Université');
  universityDb.close();
  await api(superAdmin, 'POST', `/api/platform/tenants/${universityTenant.id}/subscribe`,
    { plan: 'universite', method: 'virement' }, 400);

  const activeCheckoutCount = collectionCalls.length;
  const duplicateRenewal = await request('/api/platform/billing/checkout', {
    method: 'POST', cookie: kesSignup.cookie, body: { plan: 'pro', months: 3 },
  });
  assert.equal(duplicateRenewal.status, 409, duplicateRenewal.text);
  assert.match(duplicateRenewal.text, /abonnement est déjà actif/i);
  assert.equal(collectionCalls.length, activeCheckoutCount,
    'un abonnement déjà actif ne crée aucun nouveau paiement ni achat en doublon');

  const threeMonthEmail = `three-month-${subscriptionSuffix}@example.test`;
  const threeMonthSignup = await request('/api/platform/signup', { method: 'POST', body: {
    schoolName: `École trois mois ${subscriptionSuffix}`, kind: 'ecole', country: 'Kenya', countryCode: 'KE', currency: 'KES',
    adminName: 'Direction Trois Mois', email: threeMonthEmail, password: 'three-month-12345',
    plan: 'pro', payNow: false,
  } });
  assert.equal(threeMonthSignup.status, 201, threeMonthSignup.text);
  const threeMonthCheckout = await request('/api/platform/billing/checkout', {
    method: 'POST', cookie: threeMonthSignup.cookie, body: { plan: 'pro', months: 3 },
  });
  assert.equal(threeMonthCheckout.status, 201, threeMonthCheckout.text);
  const threeMonthCall = collectionCalls.at(-1);
  assert.equal(threeMonthCall.body.amount, 3_102_000, 'le tarif Pro de 47 000 FCFA pour trois mois devient 31 020 KES puis 3 102 000 unités mineures');
  assert.equal(threeMonthCall.body.currency, 'KES');
  assert.equal(threeMonthCall.body.metadata.months, '3');
  assert.match(threeMonthCall.body.description, /3 mois/);
  const threeMonthSession = [...checkoutSessions.values()].find((item) => item.client_reference === threeMonthCheckout.json.reference);
  assert(threeMonthSession);
  threeMonthSession.status = 'open';
  threeMonthSession.payment_status = 'paid';
  const threeMonthConfirmation = await request(`/api/public/subscription/${encodeURIComponent(threeMonthCheckout.json.reference)}/confirm`, { method: 'POST', body: {} });
  assert.equal(threeMonthConfirmation.status, 200, threeMonthConfirmation.text);
  assert.equal(threeMonthConfirmation.json.check, 'paye');
  const renewalDb = openTestDb();
  const threeMonthTenant = renewalDb.prepare('SELECT id, paid_until FROM tenants WHERE lower(email) = lower(?)')
    .get(threeMonthEmail);
  const renewal = renewalDb.prepare('SELECT amount, amount_fcfa, currency, period_start, period_end FROM subscriptions WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(threeMonthTenant.id);
  assert.equal(renewal.amount, 31_020);
  assert.equal(renewal.amount_fcfa, 141_000);
  assert.equal(renewal.currency, 'KES');
  const renewalDays = (Date.parse(renewal.period_end) - Date.parse(renewal.period_start)) / 86_400_000;
  assert(renewalDays >= 89 && renewalDays <= 93, 'un paiement de trois mois ouvre bien une période de trois mois');
  assert.equal(threeMonthTenant.paid_until, renewal.period_end);
  renewalDb.close();

  const manualAnnualActivation = await api(superAdmin, 'POST',
    `/api/platform/tenants/${universityTenant.id}/activate-manual`,
    { plan: 'universite', months: 1, method: 'especes', amount: null });
  assert.equal(manualAnnualActivation.subscription.months, 12,
    'l’activation manuelle impose bien l’engagement annuel');
  assert.equal(manualAnnualActivation.subscription.amount, 440_000,
    'l’activation manuelle convertit le tarif interne de 2 000 000 FCFA en KES');
  assert.equal(manualAnnualActivation.subscription.currency, 'KES');
  const manualAnnualDb = openTestDb();
  const manualAnnualSubscription = manualAnnualDb.prepare(
    'SELECT amount, amount_fcfa, currency, period_start, period_end FROM subscriptions WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 1',
  ).get(universityTenant.id);
  assert.equal(manualAnnualSubscription.amount, 440_000);
  assert.equal(manualAnnualSubscription.amount_fcfa, 2_000_000);
  assert.equal(manualAnnualSubscription.currency, 'KES');
  const manualAnnualDays = (Date.parse(manualAnnualSubscription.period_end)
    - Date.parse(manualAnnualSubscription.period_start)) / 86_400_000;
  assert(manualAnnualDays >= 364 && manualAnnualDays <= 367,
    'l’activation manuelle ouvre bien douze mois calendaires');
  manualAnnualDb.close();
  const mrrAfterSubscriptionScenarios = (await api(superAdmin, 'GET', '/api/platform/overview')).kpis.mrr;
  assert.equal(mrrAfterSubscriptionScenarios - mrrBeforeSubscriptionScenarios, 230_667,
    'le MRR tient compte de l’offre Essentiel, du paiement Pro trois mois et du tarif annuel Université réparti sur 12 mois');
  console.log('✓ Abonnements : tarifs CMS synchronisés au checkout et à la facturation, Université privée sans paiement public, activation manuelle annuelle et MRR actualisé.');

  console.log('✓ Checkout parent : URL hébergée HTTPS vérifiée, reprise idempotente et facture rapprochée côté serveur seulement après paiement.');
  console.log('✓ Admissions publiques : photo et pièces jointes persistées, reprises sans doublon, Checkout Monerails récupéré après réponse perdue et rapprochement strict.');
  console.log('✓ Parcours parent : connexion, gestion des familles, enfants cloisonnés, remise/réinitialisation des identifiants, suspension et réactivation.');
  console.log('✓ Facturation familiale : page Checkout sécurisée, collecte OTP historique, reprise des sessions et solde réduit après confirmation serveur seulement.');
  console.log('✓ Portefeuille : payout Monerails idempotent, webhook signé, échec libéré et succès rapproché (prestataire simulé).');
} finally {
  child.kill('SIGTERM'); await new Promise((resolve) => child.once('exit', resolve));
  await new Promise((resolve) => mock.close(resolve)); await rm(dir, { recursive: true, force: true });
}
