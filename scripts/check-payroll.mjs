#!/usr/bin/env node
/** Parcours paie tenant-scoped : comptable et direction autorisés séparément, code e-mail, paiements simulés et suivi externe. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-payroll-'));
const mailDeliveries = [];
const payouts = [];
const remotePayouts = new Map();

async function bodyOf(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return {}; }
}

const relay = createServer(async (req, res) => {
  const body = await bodyOf(req);
  assert.equal(req.method, 'POST');
  assert.equal(req.headers.authorization, 'Bearer payroll-local-mail-secret');
  mailDeliveries.push(body);
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: true, id: `mail-${mailDeliveries.length}` }));
});
const monerails = createServer(async (req, res) => {
  if (req.method === 'POST' && req.url === '/v1/payouts') {
    const body = await bodyOf(req);
    assert.equal(req.headers.authorization, 'Bearer mr_test_payroll_key');
    assert.ok(req.headers['idempotency-key']);
    assert.equal(body.recipient.type, 'mobile_money');
    payouts.push({ headers: req.headers, body });
    const payout = {
      id: `mock-payout-${payouts.length}`,
      client_reference: body.client_reference,
      amount: body.amount,
      currency: body.currency,
      fee: Math.ceil(body.amount * 300 / 10_000),
      status: 'succeeded',
    };
    remotePayouts.set(payout.id, payout);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: { object: payout } }));
    return;
  }
  if (req.method === 'GET' && req.url.startsWith('/v1/payouts/')) {
    const payout = remotePayouts.get(decodeURIComponent(req.url.slice('/v1/payouts/'.length)));
    res.writeHead(payout ? 200 : 404, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payout ? { data: { object: payout } } : { error: { code: 'not_found' } }));
    return;
  }
  if (req.method === 'GET' && req.url.startsWith('/v1/payouts?')) {
    const url = new URL(req.url, 'http://localhost');
    const payout = [...remotePayouts.values()].find((item) => item.client_reference === url.searchParams.get('client_reference'));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: payout ? [payout] : [] }));
    return;
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: { code: 'not_found' } }));
});

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server.address().port;
}

let appServer;
try {
  const relayPort = await listen(relay);
  const monerailsPort = await listen(monerails);
  Object.assign(process.env, {
    NODE_ENV: 'test',
    DB_FILE: path.join(tempDir, 'payroll.sqlite'),
    DATA_DIR: tempDir,
    SEED_DEMO: '0',
    STUDENT_PORTAL_PILOT: '0',
    SESSION_MODE: 'stateful',
    SESSION_SECRET: 'payroll-local-test-session-secret',
    EMAIL_CODE_TEST_BYPASS: '',
    SUPERADMIN_EMAIL: 'payroll-superadmin@schoolnet.academy',
    SUPERADMIN_PASSWORD: 'PayrollSuperAdmin2026!',
    APP_URL: 'https://schoolnet.local.test',
    SUPABASE_URL: '',
    SUPABASE_SERVICE_ROLE_KEY: '',
    SUPABASE_SECRET_KEY: '',
    SUPABASE_PUBLISHABLE_KEY: '',
    NEXT_PUBLIC_SUPABASE_URL: '',
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: '',
    MAIL_PROVIDER: 'relay',
    MAIL_RELAY_URL: `http://127.0.0.1:${relayPort}/send`,
    MAIL_RELAY_SECRET: 'payroll-local-mail-secret',
    MAIL_FROM: 'School Net Test <noreply@schoolnet.academy>',
    RESEND_API_KEY: '',
    BREVO_API_KEY: '',
    SMTP_HOST: '', SMTP_USER: '', SMTP_PASS: '',
    SMS_PROVIDER: 'none', SMS_API_URL: '', SMS_API_KEY: '',
    BREVO_SMS_API_KEY: '', ESMS_SMS_API_KEY: '', TWILIO_AUTH_TOKEN: '', TWILIO_ACCOUNT_SID: '',
    MONERAILS_API_KEY: 'mr_test_payroll_key',
    MONERAILS_WEBHOOK_SECRET: 'whsec_payroll_local_test',
    MONERAILS_BASE_URL: `http://127.0.0.1:${monerailsPort}/v1`,
    OPENAI_API_KEY: '',
  });
  delete process.env.STUDENT_PORTAL_ENABLED;
  delete process.env.RENDER;
  delete process.env.VERCEL;

  const { app, ready } = await import('../server/app.js');
  await ready;
  appServer = await new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
  const base = `http://127.0.0.1:${appServer.address().port}`;
  const { get, run, now, uid, closeDatabase, SCHOOL_TABLES } = await import('../server/db.js');
  const { createSession, hashPassword, SESSION_COOKIE } = await import('../server/auth.js');

  async function request(client, method, route, body, expected) {
    const headers = {};
    if (client?.cookie) headers.Cookie = client.cookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(`${base}${route}`, {
      method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const raw = await response.text();
    let json = null;
    try { json = raw ? JSON.parse(raw) : null; } catch { /* assertion includes raw body */ }
    if (expected !== undefined) assert.equal(response.status, expected,
      `${method} ${route}: expected ${expected}, got ${response.status}: ${raw}`);
    return { status: response.status, raw, json };
  }

  function addTenant(id, ownerId, name) {
    const timestamp = now();
    const paidUntil = new Date(Date.now() + 30 * 86_400_000).toISOString();
    run(`INSERT INTO tenants (id,name,kind,institution_type,country,country_code,currency,status,plan,seats,owner_id,created_at,updated_at,paid_until)
      VALUES (?,?,'ecole','ecole','Congo','CG','XAF','actif','test',30,?,?,?,?)`,
    id, name, ownerId, timestamp, timestamp, paidUntil);
    run(`INSERT INTO subscriptions (id,reference,tenant_id,plan,amount,currency,method,status,period_start,period_end,created_at)
      VALUES (?,?,?,'test',1000,'XAF','manuel','paye',?,?,?)`,
    uid('sub'), `payroll-sub-${id}`, id,
    new Date(Date.now() - 86_400_000).toISOString(), paidUntil, timestamp);
  }

  function addUser({ id, schoolId, email, name, role, staffRole = null }) {
    const timestamp = now();
    run(`INSERT INTO users (id,email,password_hash,name,role,phone,title,platform_role,tenant_id,home_tenant_id,
        created_at,updated_at,staff_role,status,created_by,must_change_password)
      VALUES (?,?,?,?,?,NULL,NULL,NULL,?,?,?,?,?,'actif',NULL,0)`,
    id, email, hashPassword(`Payroll-${id}-Password-2026!`), name, role, schoolId, schoolId,
    timestamp, timestamp, staffRole);
    return { cookie: `${SESSION_COOKIE}=${createSession(id).token}` };
  }

  async function saveProfile(client, employeeKey, body) {
    return request(client, 'PUT', `/api/finance/payroll/team/${encodeURIComponent(employeeKey)}`, body, 200);
  }

  async function confirmationCode(client, runId, expectedEmail) {
    const challenge = await request(client, 'POST', `/api/finance/payroll/runs/${runId}/challenge`, {}, 200);
    assert.equal(challenge.json.emailCodeRequired, true);
    assert.equal(challenge.json.emailProvider, 'relay', 'le défi indique le fournisseur ayant accepté l’envoi');
    assert.ok(challenge.json.ticket);
    const delivery = mailDeliveries.at(-1);
    assert.equal(delivery?.to, expectedEmail, 'le code va à l’adresse du compte qui confirme le lot');
    assert.match(delivery?.subject ?? '', /Confirmez le lot de paie/);
    const match = String(delivery?.text ?? '').match(/\b\d{6}\b/);
    assert.ok(match, 'le relais local doit recevoir le code à six chiffres');
    const outbox = get(`SELECT status, provider, html, text_body FROM email_outbox
      WHERE to_email = ? AND subject = ? ORDER BY rowid DESC LIMIT 1`, expectedEmail, delivery.subject);
    assert.equal(outbox?.status, 'envoye');
    assert.equal(outbox?.provider, 'relay');
    assert.equal(outbox?.html, null, 'le code n’est jamais conservé dans le journal e-mail');
    assert.equal(outbox?.text_body, null, 'le code n’est jamais conservé en clair');
    return { ticket: challenge.json.ticket, code: match[0] };
  }

  const schoolId = 'payroll-school';
  const ownerId = 'payroll-owner';
  const ownerEmail = 'payroll-owner@schoolnet.academy';
  const foreignSchoolId = 'payroll-foreign-school';
  const foreignOwnerId = 'payroll-foreign-owner';
  addTenant(schoolId, ownerId, 'Établissement paie test');
  addTenant(foreignSchoolId, foreignOwnerId, 'Autre établissement paie');
  const owner = addUser({ id: ownerId, schoolId, email: ownerEmail, name: 'Direction Paie', role: 'admin', staffRole: 'direction' });
  const foreignOwner = addUser({ id: foreignOwnerId, schoolId: foreignSchoolId, email: 'payroll-foreign@schoolnet.academy', name: 'Direction étrangère', role: 'admin', staffRole: 'direction' });
  const teacherId = 'payroll-teacher';
  const teacher = addUser({ id: teacherId, schoolId, email: 'teacher-payroll@schoolnet.academy', name: 'Mireille Enseignante', role: 'teacher', staffRole: 'enseignant' });
  const staffId = 'payroll-staff';
  const staff = addUser({ id: staffId, schoolId, email: 'staff-payroll@schoolnet.academy', name: 'Comptable Paie', role: 'staff', staffRole: 'comptable' });
  const cashierId = 'payroll-cashier';
  const cashier = addUser({ id: cashierId, schoolId, email: 'cashier-payroll@schoolnet.academy', name: 'Caissière Paie', role: 'staff', staffRole: 'caissier' });
  const parentId = 'payroll-parent';
  addUser({ id: parentId, schoolId, email: 'parent-payroll@schoolnet.academy', name: 'Parent Test', role: 'parent' });
  const timestamp = now();
  run(`INSERT INTO teachers (id,first_name,last_name,email,phone,subject,status,school_id,user_id,employee_number,
        salary_minor,bank_name,bank_account,created_at,updated_at)
      VALUES (?,'Mireille','Enseignante','teacher-payroll@schoolnet.academy','+242060999999','Mathématiques','actif',?,?,?,120000,'UBA Congo','CG-LEGACY-TEACHER-42',?,?)`,
  'payroll-teacher-record', schoolId, teacherId, 'ENS-PAY-01', timestamp, timestamp);
  const teacherRecordId = 'payroll-teacher-record';

  assert.ok(SCHOOL_TABLES.includes('payroll_profiles') && SCHOOL_TABLES.includes('payroll_runs') && SCHOOL_TABLES.includes('payroll_items'));
  assert.match(get("SELECT sql FROM sqlite_master WHERE type='table' AND name='email_code_challenges'")?.sql ?? '', /'payroll'/);
  assert.ok(get("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_payroll_items_school'"));

  const team = await request(owner, 'GET', '/api/finance/payroll/team', undefined, 200);
  const listedKeys = team.json.employees.map((item) => item.employeeKey);
  assert.ok(listedKeys.includes(`user:${ownerId}`), 'direction incluse');
  assert.ok(listedKeys.includes(`user:${teacherId}`), 'enseignant inclus');
  assert.ok(listedKeys.includes(`user:${staffId}`), 'personnel inclus');
  assert.ok(listedKeys.includes(`user:${cashierId}`), 'le caissier reste un bénéficiaire potentiel');
  assert.ok(!listedKeys.some((key) => key.includes(parentId)), 'parent exclu');
  assert.equal(team.json.employees.find((item) => item.employeeKey === `user:${teacherId}`).baseAmountMinor, 120000,
    'le salaire enseignant existant sert de montant indicatif modifiable');
  await request(staff, 'GET', '/api/finance/payroll/team', undefined, 200);
  await request(teacher, 'GET', '/api/finance/payroll/team', undefined, 403);
  await request(cashier, 'GET', '/api/finance/payroll/team', undefined, 403);
  await request(cashier, 'POST', '/api/finance/payroll/runs', {
    period: 'Accès caissier interdit', fundingSource: 'external', employees: [
      { employeeKey: `user:${staffId}`, amountMinor: 1000, method: 'cash' },
    ],
  }, 403);

  const teacherProfile = await saveProfile(owner, `user:${teacherId}`, {
    baseAmountMinor: 120000, mobileMoneyOperator: 'MTN', mobileMoneyPhone: '+242060123456',
    bankName: 'UBA Congo', bankAccount: 'CG-TEST-TEACHER-7777',
  });
  assert.equal(teacherProfile.json.employee.mobileMoneyPhoneHint, '•••• 3456');
  assert.equal(teacherProfile.json.employee.bankAccountHint, '•••• 7777');
  assert.ok(!JSON.stringify(teacherProfile.json).includes('+242060123456'));
  assert.ok(!JSON.stringify(teacherProfile.json).includes('CG-TEST-TEACHER-7777'));
  const savedProfile = get('SELECT * FROM payroll_profiles WHERE school_id=? AND employee_key=?', schoolId, `user:${teacherId}`);
  assert.ok(savedProfile.mobile_money_phone_encrypted.startsWith('v1:'));
  assert.ok(savedProfile.bank_account_encrypted.startsWith('v1:'));
  assert.ok(!savedProfile.mobile_money_phone_encrypted.includes('+242060123456'));
  assert.ok(!savedProfile.bank_account_encrypted.includes('CG-TEST-TEACHER-7777'));

  await saveProfile(staff, `user:${staffId}`, {
    baseAmountMinor: 85000, mobileMoneyOperator: 'MTN', mobileMoneyPhone: '+242060123457',
    bankName: null, bankAccount: null,
  });
  await saveProfile(owner, `user:${ownerId}`, {
    baseAmountMinor: 200000, mobileMoneyOperator: 'MTN', mobileMoneyPhone: '+242060123458',
    bankName: null, bankAccount: null,
  });

  const externalDraft = await request(owner, 'POST', '/api/finance/payroll/runs', {
    period: 'Virement et espèces test', fundingSource: 'external', employees: [
      { employeeKey: `user:${teacherId}`, amountMinor: 120000, method: 'bank' },
      { employeeKey: `user:${staffId}`, amountMinor: 85000, method: 'cash' },
    ],
  }, 201);
  const externalRun = externalDraft.json.run;
  assert.equal(externalRun.status, 'draft');
  assert.equal(externalDraft.json.readiness.ready, true);
  assert.ok(!JSON.stringify(externalRun).includes('CG-TEST-TEACHER-7777'));
  const foreignRead = await request(foreignOwner, 'GET', `/api/finance/payroll/runs/${externalRun.id}`, undefined, 404);
  assert.equal(foreignRead.status, 404);

  const externalConfirmation = await confirmationCode(owner, externalRun.id, ownerEmail);
  const externalPaidResult = await request(owner, 'POST', `/api/finance/payroll/runs/${externalRun.id}/confirm`, {
    confirmed: true, ...externalConfirmation,
  }, 200);
  assert.equal(externalPaidResult.json.run.status, 'authorized');
  assert.equal(externalPaidResult.json.run.items[0].status, 'manual_pending');
  assert.equal(payouts.length, 0, 'un lot de fonds externes ne déclenche aucun payout Monerails');

  const bankItem = externalPaidResult.json.run.items.find((item) => item.method === 'bank');
  const cashItem = externalPaidResult.json.run.items.find((item) => item.method === 'cash');
  await request(owner, 'POST', `/api/finance/payroll/items/${bankItem.id}/paid`, { confirmed: true }, 400);
  const bankPaid = await request(owner, 'POST', `/api/finance/payroll/items/${bankItem.id}/paid`, {
    confirmed: true, transferReference: 'BANK-REF-2026-0001', note: 'Virement rapproché hors plateforme',
  }, 200);
  assert.equal(bankPaid.json.run.status, 'partial');
  const cashPaid = await request(owner, 'POST', `/api/finance/payroll/items/${cashItem.id}/paid`, {
    confirmed: true, note: 'Espèces remises et confirmées',
  }, 200);
  assert.equal(cashPaid.json.run.status, 'paid');
  assert.equal(cashPaid.json.run.items.find((item) => item.id === cashItem.id).status, 'paid');

  const totalOnline = 1_000_000;
  run(`INSERT INTO payment_intents (id,reference,school_id,provider,amount_minor,currency,status,payload,created_at,updated_at,confirmed_at)
      VALUES ('payroll-wallet-credit','PAYROLL-CREDIT',?,'monerails',?,'XAF','paye',?,?,?,?)`,
  schoolId, totalOnline,
  JSON.stringify({ principalMinor: totalOnline, providerFee: { collectionNetMinor: totalOnline } }), timestamp, timestamp, timestamp);
  const walletDraft = await request(staff, 'POST', '/api/finance/payroll/runs', {
    period: 'Prime spéciale novembre 2026', fundingSource: 'wallet', employees: [
      { employeeKey: `user:${ownerId}`, amountMinor: 30000, method: 'mobile_money' },
      { employeeKey: `user:${teacherId}`, amountMinor: 25000, method: 'mobile_money' },
      { employeeKey: `user:${staffId}`, amountMinor: 18000, method: 'mobile_money' },
    ],
  }, 201);
  const walletRun = walletDraft.json.run;
  assert.equal(walletDraft.json.readiness.ready, true);
  assert.equal(walletRun.items.length, 3, 'la direction, l’enseignant et le personnel sont admissibles');
  await request(staff, 'POST', `/api/finance/payroll/runs/${walletRun.id}/confirm`, { confirmed: true }, 400);
  assert.equal(payouts.length, 0, 'aucun payout ne part sans code de confirmation e-mail');
  assert.equal(get('SELECT status FROM payroll_runs WHERE school_id=? AND id=?', schoolId, walletRun.id)?.status, 'draft');
  const firstConfirmation = await confirmationCode(staff, walletRun.id, 'staff-payroll@schoolnet.academy');
  const wrongConfirmation = {
    ...firstConfirmation,
    code: firstConfirmation.code === '000000' ? '000001' : '000000',
  };
  await request(staff, 'POST', `/api/finance/payroll/runs/${walletRun.id}/confirm`, {
    confirmed: true, ...wrongConfirmation,
  }, 401);
  assert.equal(payouts.length, 0, 'un code incorrect ne déclenche aucun transfert');
  assert.equal(get('SELECT status FROM payroll_runs WHERE school_id=? AND id=?', schoolId, walletRun.id)?.status, 'draft');
  const firstPayout = await request(staff, 'POST', `/api/finance/payroll/runs/${walletRun.id}/confirm`, {
    confirmed: true, ...firstConfirmation,
  }, 200);
  assert.equal(firstPayout.json.item.status, 'paid');
  let result = firstPayout.json;
  while (result.remainingAuthorized > 0) {
    result = (await request(staff, 'POST', `/api/finance/payroll/runs/${walletRun.id}/process-next`, {
      confirmed: true,
    }, 200)).json;
  }
  assert.equal(result.run.status, 'paid');
  assert.equal(result.run.items.filter((item) => item.status === 'paid').length, 3);
  assert.equal(payouts.length, 3, 'un payout simulé est envoyé par bénéficiaire après la confirmation');
  assert.ok(payouts.every((item) => item.headers['idempotency-key']));
  assert.ok(result.run.items.every((item) => !JSON.stringify(item).includes('+242060')),
    'le détail public du lot ne révèle jamais les numéros complets');
  const payoutHistory = get(`SELECT w.destination FROM withdrawals w JOIN payroll_items i
    ON i.withdrawal_id=w.id AND i.school_id=w.school_id WHERE i.school_id=? AND i.run_id=? LIMIT 1`,
  schoolId, walletRun.id);
  assert.match(payoutHistory?.destination ?? '', /^•••• \d{4}$/, 'l’historique des retraits masque aussi les numéros de paie');

  const adminWalletDraft = await request(owner, 'POST', '/api/finance/payroll/runs', {
    period: 'Rappel administratif décembre 2026', fundingSource: 'wallet', employees: [
      { employeeKey: `user:${ownerId}`, amountMinor: 5000, method: 'mobile_money' },
    ],
  }, 201);
  assert.equal(adminWalletDraft.json.readiness.ready, true);
  const adminWalletConfirmation = await confirmationCode(owner, adminWalletDraft.json.run.id, ownerEmail);
  const adminWalletPayout = await request(owner, 'POST', `/api/finance/payroll/runs/${adminWalletDraft.json.run.id}/confirm`, {
    confirmed: true, ...adminWalletConfirmation,
  }, 200);
  assert.equal(adminWalletPayout.json.item.status, 'paid');
  assert.equal(adminWalletPayout.json.run.status, 'paid');
  assert.equal(payouts.length, 4, 'la direction peut aussi valider un payout simulé autorisé');

  const duplicate = await request(owner, 'POST', '/api/finance/payroll/runs', {
    period: 'Prime spéciale novembre 2026', fundingSource: 'wallet', employees: [
      { employeeKey: `user:${ownerId}`, amountMinor: 30000, method: 'mobile_money' },
    ],
  }, 409);
  assert.equal(duplicate.status, 409, 'une ligne déjà payée empêche un doublon pour la même période');

  const parentAccess = await request({ cookie: `${SESSION_COOKIE}=${createSession(parentId).token}` },
    'GET', '/api/finance/payroll/team', undefined, 403);
  assert.equal(parentAccess.status, 403);
  assert.ok(get('SELECT status FROM payroll_runs WHERE school_id=? AND id=?', schoolId, walletRun.id));
  const adminAudit = get(`SELECT user_id FROM audit_log WHERE school_id=? AND action='finance.paie.lot_confirme' AND entity_id=?`,
    schoolId, externalRun.id);
  const managerAudit = get(`SELECT user_id FROM audit_log WHERE school_id=? AND action='finance.paie.lot_confirme' AND entity_id=?`,
    schoolId, walletRun.id);
  const adminWalletAudit = get(`SELECT user_id FROM audit_log WHERE school_id=? AND action='finance.paie.lot_confirme' AND entity_id=?`,
    schoolId, adminWalletDraft.json.run.id);
  const externalPaymentAudit = get(`SELECT user_id FROM audit_log WHERE school_id=? AND action='finance.paie.paiement_externe_confirme' AND entity_id=?`,
    schoolId, bankItem.id);
  assert.equal(adminAudit?.user_id, ownerId, 'la validation administrative du lot externe est attribuée à la direction');
  assert.equal(managerAudit?.user_id, staffId, 'la validation Mobile Money est attribuée au gestionnaire financier');
  assert.equal(adminWalletAudit?.user_id, ownerId, 'la validation du payout administratif est auditée par la direction');
  assert.equal(externalPaymentAudit?.user_id, ownerId, 'la confirmation de paiement manuel est auditée par son auteur');
  assert.equal(get('SELECT COUNT(*) AS n FROM payroll_items WHERE school_id=? AND teacher_id=?', schoolId, teacherRecordId)?.n, 2,
    'les références enseignant restent liées aux fiches de l’établissement');

  console.log('✓ Paie : validations séparées direction/comptable, refus caissier, codes incorrects sans transfert, paiements externes manuels, payouts Monerails simulés et isolation tenant.');
} finally {
  if (appServer) await new Promise((resolve) => appServer.close(resolve));
  await new Promise((resolve) => relay.close(resolve));
  await new Promise((resolve) => monerails.close(resolve));
  try {
    const { closeDatabase } = await import('../server/db.js');
    closeDatabase();
  } catch { /* import interrompu avant initialisation */ }
  fs.rmSync(tempDir, { recursive: true, force: true });
}
