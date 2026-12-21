#!/usr/bin/env node
// Parcours isolé de la boutique : fichiers privés, comptes séparés, paiement
// Monerails simulé côté serveur, lien e-mail temporaire et crédit du portefeuille.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const sessions = new Map();
const emails = [];
const webhookSecret = 'whsec_resource_shop_test';
let checkoutSequence = 0;
const mock = createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (req.method === 'GET' && url.pathname.startsWith('/checkout/sessions/')) {
    const session = sessions.get(decodeURIComponent(url.pathname.slice('/checkout/sessions/'.length)));
    if (!session) {
      res.writeHead(404); res.end(JSON.stringify({ error: { code: 'resource_missing' } })); return;
    }
    const paid = session.status === 'complete';
    res.writeHead(200);
    res.end(JSON.stringify({
      id: session.id, status: session.status, amount: session.amount,
      currency: session.currency, client_reference: session.client_reference,
      url: session.url, payment_status: paid ? 'paid' : null,
      payment: paid ? {
        amount: session.amount, fee: session.fee, net: session.amount - session.fee,
        currency: session.currency, status: 'paid',
      } : null,
    }));
    return;
  }
  if (req.method === 'POST' && url.pathname === '/checkout/sessions') {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || '{}');
    const metadata = body.metadata;
    if (metadata !== undefined && (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)
        || Object.keys(metadata).length > 20 || Object.values(metadata).some((value) => typeof value !== 'string'))) {
      res.writeHead(400);
      res.end(JSON.stringify({ error: { code: 'parameter_invalid', message: 'metadata must be a JSON object with at most 20 keys and string values' } }));
      return;
    }
    const idempotencyKey = String(req.headers['idempotency-key'] ?? '');
    let session = [...sessions.values()].find((item) => item.idempotencyKey === idempotencyKey);
    if (!session) {
      checkoutSequence += 1;
      const id = `resource-session-${checkoutSequence}`;
      session = {
        id, status: 'open', amount: body.amount, currency: body.currency,
        client_reference: body.client_reference,
        url: `https://testmode.monerails.com/c/${id}`,
        idempotencyKey, fee: 195, metadata,
      };
      sessions.set(id, session);
    }
    res.writeHead(201);
    res.end(JSON.stringify({
      id: session.id, status: session.status, amount: session.amount,
      currency: session.currency, client_reference: session.client_reference,
      checkout_url: session.url,
    }));
    return;
  }
  if (req.method === 'POST' && url.pathname === '/mail') {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    emails.push(JSON.parse(raw || '{}'));
    res.writeHead(200); res.end(JSON.stringify({ ok: true, id: `mail-${emails.length}` }));
    return;
  }
  res.writeHead(404); res.end(JSON.stringify({ error: { code: 'not_found' } }));
});
await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));

const reservation = createServer();
await new Promise((resolve) => reservation.listen(0, '127.0.0.1', resolve));
const port = reservation.address().port;
await new Promise((resolve) => reservation.close(resolve));
const dir = await mkdtemp(join(tmpdir(), 'sna-resource-shop-'));
function openTestDatabase() {
  const db = new DatabaseSync(join(dir, 'test.db'));
  db.exec('PRAGMA busy_timeout=5000');
  return db;
}
const child = spawn(process.execPath, ['server/index.js'], {
  env: {
    ...process.env,
    PORT: String(port), DB_FILE: join(dir, 'test.db'), SEED_DEMO: '1', NODE_ENV: 'development', EMAIL_CODE_TEST_BYPASS: '1',
    STUDENT_PORTAL_ENABLED: '1',
    MONERAILS_API_KEY: 'mr_test_resource_shop', MONERAILS_WEBHOOK_SECRET: webhookSecret,
    MONERAILS_BASE_URL: `http://127.0.0.1:${mock.address().port}`,
    MAIL_RELAY_URL: `http://127.0.0.1:${mock.address().port}/mail`, MAIL_RELAY_SECRET: 'resource-shop-test-secret',
    APP_URL: 'https://school-net-academy.test', SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let serverOutput = '';
child.stdout.on('data', (chunk) => { serverOutput += String(chunk); });
child.stderr.on('data', (chunk) => { serverOutput += String(chunk); });

try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Démarrage trop long.\n${serverOutput.slice(-3000)}`)), 30_000);
    child.stdout.on('data', (chunk) => {
      if (String(chunk).includes('School Net Academy —')) { clearTimeout(timer); resolve(); }
    });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Serveur arrêté (${code}).\n${serverOutput.slice(-3000)}`)); });
  });
  const base = `http://127.0.0.1:${port}`;

  async function request(path, { method = 'GET', body, cookie, headers = {} } = {}) {
    const response = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* réponse fichier */ }
    return {
      status: response.status, json, text, bytes: Buffer.from(text),
      headers: response.headers,
      cookie: response.headers.getSetCookie().map((value) => value.split(';')[0]).join('; '),
    };
  }
  async function api(cookie, method, path, body, expected = 200) {
    const result = await request(path, { method, body, cookie });
    assert.equal(result.status, expected, `${method} ${path}: ${result.text.slice(0, 800)}`);
    return result.json;
  }
  async function signedWebhook(event) {
    const rawBody = JSON.stringify(event);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', webhookSecret)
      .update(`${timestamp}.${rawBody}`).digest('hex');
    const response = await fetch(`${base}/api/webhooks/monerails`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'monerail-signature': `t=${timestamp},v1=${signature}` },
      body: rawBody,
    });
    const text = await response.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* réponse invalide vérifiée par le statut */ }
    return { status: response.status, json, text };
  }
  async function login(email, password = 'demo1234') {
    const result = await request('/api/auth/login', { method: 'POST', body: { email, password } });
    assert.equal(result.status, 200, result.text);
    return result.cookie;
  }
  async function fileRequest(path, cookie = '') {
    return fetch(base + path, { headers: cookie ? { cookie } : {} });
  }
  function emailToken(email) {
    const message = emails.findLast((item) => String(item.to).toLowerCase() === email.toLowerCase());
    assert(message?.html, `E-mail de document absent pour ${email}.`);
    const match = message.html.match(/\/api\/resource-shop\/email-download\/([a-f0-9]{64})/);
    assert(match, 'Le lien e-mail sécurisé ne contient pas un jeton hexadécimal valide.');
    return match[1];
  }

  // Le renouvellement est déjà actif dans le fixture, mais on fixe une échéance
  // future pour rendre le test indépendant de la date de régénération des données.
  {
    const db = openTestDatabase();
    db.prepare("UPDATE tenants SET paid_until=? WHERE id='tnt_demo'")
      .run(new Date(Date.now() + 86_400_000).toISOString());
    db.close();
  }

  const platformOwner = await login('superadmin@schoolnet.academy');
  const admin = await login('direction@schoolnet.academy');
  const parent = await login('parent.ondongo@schoolnet.academy');
  await api(admin, 'PUT', '/api/finance/settings', { onlineCollection: true });

  // Crée un profil étudiant individuel et le rattache à une famille existante.
  const studentEmail = 'resource-shop.student@example.test';
  const createdStudent = await api(admin, 'POST', '/api/students', {
    firstName: 'Aline', lastName: 'Étudiante Boutique', gender: 'F',
    studentEmail, guardianEmail: 'parent.ondongo@schoolnet.academy',
    status: 'actif', studentType: 'etudiant', academicLevel: 'L1',
  }, 201);
  const studentId = createdStudent.student.id;
  assert.equal(createdStudent.studentAccess.email, studentEmail);
  const invitationToken = new URL(createdStudent.studentAccess.link, base).searchParams.get('token');
  assert.equal(invitationToken?.length, 64);
  {
    const db = openTestDatabase();
    const parentId = db.prepare("SELECT id FROM users WHERE lower(email)=lower(?)").get('parent.ondongo@schoolnet.academy')?.id;
    assert(parentId, 'Compte parent de démonstration absent.');
    db.prepare('UPDATE students SET guardian_user_id=? WHERE id=?').run(parentId, studentId);
    db.close();
  }
  await api('', 'POST', '/api/student-portal/activation', {
    token: invitationToken, password: 'Secure-Student-Shop-2026!',
  }, 201);
  const student = await login(studentEmail, 'Secure-Student-Shop-2026!');

  const parentContext = await api(parent, 'GET', '/api/resource-shop/context');
  assert(parentContext.students.some((item) => item.id === studentId), 'Le parent ne voit pas le profil étudiant lié.');
  const studentContext = await api(student, 'GET', '/api/resource-shop/context');
  assert.equal(studentContext.student.id, studentId);
  assert.deepEqual(studentContext.operators.map((item) => item.code), ['MTN', 'AIRTEL']);

  const level = await api(admin, 'POST', '/api/resource-shop/levels', {
    name: 'L1', kind: 'niveau', matchValue: 'L1',
  }, 201);
  const pdf = Buffer.from('%PDF-1.4\nSchool Net private learning resource\n%%EOF\n');
  const title = `Support de test L1 ${Date.now()}`;
  const createdResource = await api(admin, 'POST', '/api/resource-shop/resources', {
    title, description: 'Document réservé aux comptes acheteurs après confirmation.',
    fileName: 'support-l1.pdf', data: `data:application/pdf;base64,${pdf.toString('base64')}`,
    priceMinor: 4000, levelIds: [level.level.id], status: 'publie',
  }, 201);
  const resourceId = createdResource.resource.id;
  assert.equal(createdResource.resource.priceMinor, 4000);
  assert.equal(createdResource.resource.targets[0].name, 'L1');
  await api(parent, 'POST', '/api/resource-shop/levels', { name: 'Interdit', kind: 'niveau' }, 403);
  await api(parent, 'GET', '/api/resource-shop/levels', undefined, 403);
  await api(admin, 'DELETE', `/api/resource-shop/levels/${encodeURIComponent(level.level.id)}`, undefined, 409);
  await api(parent, 'GET', '/api/resource-shop/resources', undefined, 400);

  const parentCatalogue = await api(parent, 'GET', `/api/resource-shop/resources?studentId=${encodeURIComponent(studentId)}`);
  assert(parentCatalogue.items.some((item) => item.id === resourceId));
  const studentCatalogue = await api(student, 'GET', '/api/resource-shop/resources');
  assert(studentCatalogue.items.some((item) => item.id === resourceId));
  const studentBeforeParentPurchase = studentCatalogue.items.find((item) => item.id === resourceId);
  assert.equal(studentBeforeParentPurchase.purchase, null);

  const quote = await api(parent, 'GET', `/api/resource-shop/resources/${resourceId}/quote?${new URLSearchParams({ studentId, operator: 'MTN' })}`);
  assert.equal(quote.quote.principalMinor, 4000);
  assert.equal(quote.quote.totalMinor, 4315);
  const parentCheckout = await api(parent, 'POST', `/api/resource-shop/resources/${resourceId}/purchase`, { studentId, operator: 'MTN' }, 201);
  assert.equal(parentCheckout.purchase.status, 'en_attente');
  assert.match(parentCheckout.purchase.checkoutUrl, /^https:\/\/testmode\.monerails\.com\//);
  assert.equal(sessions.size, 1, 'une seule session Monerails est créée');
  const parentSession = sessions.get(`resource-session-1`);
  assert.equal(parentSession.amount, 4315, 'les frais estimés sont inclus dans le total autorisé');
  assert.equal(parentSession.currency, 'XAF');
  assert.equal(parentSession.client_reference, parentCheckout.purchase.reference);
  assert.equal(parentSession.metadata, undefined,
    'le Checkout boutique omet metadata pour éviter le rejet du fournisseur; client_reference identifie la session');
  {
    const db = openTestDatabase();
    const rawPayload = db.prepare('SELECT payload FROM payment_intents WHERE reference=?')
      .get(parentCheckout.purchase.reference)?.payload;
    db.close();
    const intentPayload = JSON.parse(rawPayload || '{}');
    assert.equal(intentPayload.kind, 'resource_purchase');
    assert.equal(intentPayload.resourcePurchaseId, parentCheckout.purchase.id,
      'la référence d’achat et son type restent dans l’intention locale de confiance');
    assert.equal(intentPayload.totalMinor, quote.quote.totalMinor);
    assert.equal(intentPayload.payoutFeeMinor, quote.quote.payoutFeeMinor,
      'la ventilation complète reste conservée côté serveur sans gonfler metadata chez Monerails');
  }

  const privatePath = `/api/resource-shop/resources/${encodeURIComponent(resourceId)}/download`;
  assert.equal((await fileRequest(privatePath, parent)).status, 404, 'un checkout en attente ne donne aucun accès fichier');
  assert.equal((await fileRequest(privatePath, student)).status, 404, 'l’achat parent ne donne aucun droit au compte étudiant');
  const pendingCheck = await api(parent, 'POST', `/api/resource-shop/purchases/${parentCheckout.purchase.reference}/confirm`, {});
  assert.equal(pendingCheck.state, 'en_attente', 'le retour navigateur ne suffit pas à débloquer le document');
  assert.equal((await fileRequest(privatePath, parent)).status, 404);
  await api(parent, 'POST', `/api/resource-shop/purchases/${parentCheckout.purchase.reference}/resume`, {});
  assert.equal(sessions.size, 1, 'la reprise réutilise la session Monerails idempotente');

  // Même une session terminée avec le mauvais montant est rejetée côté serveur.
  parentSession.status = 'complete';
  parentSession.amount += 1;
  const incoherent = await api(parent, 'POST', `/api/resource-shop/purchases/${parentCheckout.purchase.reference}/confirm`, {});
  assert.equal(incoherent.state, 'incoherent');
  assert.equal((await fileRequest(privatePath, parent)).status, 404);
  parentSession.amount -= 1;
  const webhook = await signedWebhook({
    type: 'checkout.session.completed',
    data: { object: {
      id: parentSession.id,
      amount: parentSession.amount,
      currency: parentSession.currency,
      status: 'complete',
      payment_status: 'paid',
      metadata: parentSession.metadata,
      payment: {
        amount: parentSession.amount, fee: parentSession.fee,
        net: parentSession.amount - parentSession.fee, currency: parentSession.currency, status: 'paid',
      },
      // Aucun champ de référence n’est renvoyé : le serveur retrouve l’intention
      // uniquement avec l’identifiant de session conservé lors du Checkout.
      client_reference: undefined,
    } },
  });
  assert.equal(webhook.status, 200, webhook.text);
  assert.equal(webhook.json.purchase.status, 'paye');
  assert.equal(webhook.json.purchase.reference, parentCheckout.purchase.reference);
  const parentConfirmed = await api(parent, 'POST', `/api/resource-shop/purchases/${parentCheckout.purchase.reference}/confirm`, {});
  assert.equal(parentConfirmed.state, 'paye');
  const parentFile = await fileRequest(privatePath, parent);
  assert.equal(parentFile.status, 200);
  assert.deepEqual(Buffer.from(await parentFile.arrayBuffer()), pdf);
  assert.equal((await fileRequest(privatePath, student)).status, 404);

  const emailRow = (() => {
    const db = openTestDatabase();
    const row = db.prepare("SELECT status,html,text_body FROM email_outbox WHERE kind='ressource-pedagogique' ORDER BY created_at DESC LIMIT 1").get();
    db.close(); return row;
  })();
  assert.equal(emailRow.status, 'envoye');
  assert.equal(emailRow.html, null, 'le corps contenant le jeton sécurisé n’est pas conservé en base');
  assert.equal(emailRow.text_body, null, 'le lien sensible n’est pas conservé en texte brut');
  const parentPurchaseMail = emails.findLast((item) => item.to === 'parent.ondongo@schoolnet.academy');
  assert.match(parentPurchaseMail.html, /Code-barres Code 128/);
  assert.match(parentPurchaseMail.html, /Voir et imprimer mon reçu/);
  assert.match(parentPurchaseMail.html, new RegExp(parentCheckout.purchase.reference));
  const firstParentToken = emailToken('parent.ondongo@schoolnet.academy');
  const emailPath = `/api/resource-shop/email-download/${firstParentToken}`;
  const emailFile = await fileRequest(emailPath);
  assert.equal(emailFile.status, 200, 'le lien e-mail fonctionne sans session');
  assert.deepEqual(Buffer.from(await emailFile.arrayBuffer()), pdf);
  await api(parent, 'POST', `/api/resource-shop/purchases/${parentCheckout.purchase.reference}/email-link`, {});
  const replacementToken = emailToken('parent.ondongo@schoolnet.academy');
  assert.notEqual(replacementToken, firstParentToken);
  assert.equal((await fileRequest(emailPath)).status, 404, 'le renvoi révoque le lien précédent');
  assert.equal((await fileRequest(`/api/resource-shop/email-download/${replacementToken}`)).status, 200);

  // L’achat confirmé du parent ne remplit pas l’historique étudiant : l’étudiant
  // doit payer dans son propre compte pour obtenir ses droits de téléchargement.
  const independentCatalogue = await api(student, 'GET', '/api/resource-shop/resources');
  assert.equal(independentCatalogue.items.find((item) => item.id === resourceId).purchase, null);
  const studentQuote = await api(student, 'GET', `/api/resource-shop/resources/${resourceId}/quote?${new URLSearchParams({ operator: 'MTN' })}`);
  assert.equal(studentQuote.quote.totalMinor, 4315);
  const studentCheckout = await api(student, 'POST', `/api/resource-shop/resources/${resourceId}/purchase`, { operator: 'MTN' }, 201);
  assert.equal(studentCheckout.purchase.status, 'en_attente');
  assert.equal(sessions.size, 2);
  const studentSession = sessions.get('resource-session-2');
  assert.equal(studentSession.client_reference, studentCheckout.purchase.reference);
  assert.equal((await fileRequest(privatePath, student)).status, 404);
  studentSession.status = 'complete';
  const studentConfirmed = await api(student, 'POST', `/api/resource-shop/purchases/${studentCheckout.purchase.reference}/confirm`, {});
  assert.equal(studentConfirmed.state, 'paye');
  assert.equal(studentConfirmed.result.emailDeliveryStatus, 'envoye');
  assert.equal((await fileRequest(privatePath, student)).status, 200);
  assert.equal((await fileRequest(privatePath, parent)).status, 200, 'chaque compte conserve ses droits propres');

  const studentToken = emailToken(studentEmail);
  assert.equal((await fileRequest(`/api/resource-shop/email-download/${studentToken}`)).status, 200);
  const parentPurchases = await api(parent, 'GET', '/api/resource-shop/purchases');
  const studentPurchases = await api(student, 'GET', '/api/resource-shop/purchases');
  assert.equal(parentPurchases.items.length, 1);
  assert.equal(studentPurchases.items.length, 1);
  assert.equal(parentPurchases.items[0].buyerRole, 'parent');
  assert.equal(studentPurchases.items[0].buyerRole, 'student');
  assert.equal(typeof parentPurchases.items[0].verificationToken, 'string');
  assert.equal(parentPurchases.items[0].studentName, parentContext.students.find((item) => item.id === studentId)?.name);
  const publicResourceReceipt = await request(`/api/verify/receipt/${encodeURIComponent(parentPurchases.items[0].verificationToken)}`);
  assert.equal(publicResourceReceipt.status, 200, publicResourceReceipt.text);
  assert.equal(publicResourceReceipt.json.verified, true);
  assert.equal(publicResourceReceipt.json.receipt.number, parentPurchases.items[0].reference);
  assert.equal(publicResourceReceipt.json.receipt.totalMinor, 4315);
  assert.equal(publicResourceReceipt.json.receipt.studentName, undefined, 'la vérification publique n’expose pas l’identité du bénéficiaire');
  await api(parent, 'GET', '/api/resource-shop/sales', undefined, 403);
  const sales = await api(admin, 'GET', '/api/resource-shop/sales?limit=1&offset=0');
  const saleItems = sales.items.filter((item) => item.resourceTitle === title && item.status === 'paye');
  assert.equal(sales.summary.totalPurchases, 2);
  assert.equal(sales.summary.paidCount, 2);
  assert.equal(sales.summary.pendingCount, 0);
  assert.equal(saleItems.length, 1, 'les transactions sont paginées côté serveur');
  assert.equal(sales.pagination.hasMore, true);
  assert.equal(sales.pagination.total, 2);
  const salesCurrency = sales.summary.byCurrency.find((item) => item.currency === 'XAF');
  assert.equal(salesCurrency.paidPrincipalMinor, 8000, 'le principal confirmé est le crédit de l’établissement');
  assert.equal(salesCurrency.paidChargedMinor, 8630, 'le total facturé inclut les frais Mobile Money');
  assert.equal(salesCurrency.paidFeesMinor, 630);
  const allSales = await api(admin, 'GET', '/api/resource-shop/sales?limit=100&offset=0');
  const parentSale = allSales.items.find((item) => item.reference === parentCheckout.purchase.reference);
  assert.equal(parentSale.buyerRole, 'parent');
  assert.equal(parentSale.beneficiaryId, studentId);
  assert.equal(parentSale.beneficiaryName, parentContext.students.find((item) => item.id === studentId)?.name);
  assert.equal(parentSale.buyerEmail, 'parent.ondongo@schoolnet.academy');
  const studentSale = allSales.items.find((item) => item.reference === studentCheckout.purchase.reference);
  assert.equal(studentSale.buyerRole, 'student');
  assert.equal(studentSale.beneficiaryId, studentId);
  assert.equal(allSales.students.find((item) => item.studentId === studentId).purchaseCount, 2);
  assert.equal(allSales.students.find((item) => item.studentId === studentId).paidPrincipalMinor, 8000);

  const wallet = await api(admin, 'GET', '/api/finance/wallet');
  assert.equal(wallet.wallet.creditsMinor, 8000, 'le principal des deux achats crédite le portefeuille de l’établissement');
  assert.equal(wallet.wallet.providerNetMinor, 8240, 'le net Monerails confirmé est rapproché');
  assert.equal(wallet.wallet.availableMinor, 8000, 'le solde retirable reste limité au principal et aux réserves de frais');
  const movements = wallet.wallet.movements.filter((item) => item.resourceTitle === title);
  assert.equal(movements.length, 2);
  assert(movements.every((item) => item.label === 'Document pédagogique vendu' && item.amountMinor === 4000));

  const schoolId = parentContext.school.id;
  assert.equal(parentContext.shopEnabled, true);
  await api(platformOwner, 'PUT', `/api/platform/tenants/${schoolId}/modules`, {
    module: 'boutique_ressources', enabled: false,
  });
  await api(parent, 'GET', `/api/resource-shop/resources?studentId=${encodeURIComponent(studentId)}`, undefined, 403);
  assert.equal((await api(parent, 'GET', '/api/resource-shop/context')).shopEnabled, false);
  const purchasesWhileDisabled = await api(parent, 'GET', '/api/resource-shop/purchases');
  assert.equal(purchasesWhileDisabled.items.length, 1, 'l’historique d’achat reste consultable après fermeture de la boutique');
  assert.equal((await fileRequest(privatePath, parent)).status, 200,
    'un document confirmé reste accessible après la fermeture du service');
  const salesWhileDisabled = await api(admin, 'GET', '/api/resource-shop/sales');
  assert.equal(salesWhileDisabled.summary.paidCount, 2, 'la direction garde l’accès à l’historique des ventes');
  await api(platformOwner, 'PUT', `/api/platform/tenants/${schoolId}/modules`, { reset: true });

  console.log('✓ Boutique pédagogique : paiement, acheteur/bénéficiaire, ventes agrégées, portefeuille et maintien des achats après désactivation vérifiés.');
} finally {
  child.kill('SIGTERM');
  await new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.once('exit', resolve);
  });
  await new Promise((resolve) => mock.close(resolve));
  await rm(dir, { recursive: true, force: true });
}
