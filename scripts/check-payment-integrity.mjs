#!/usr/bin/env node
// Vérifie les reçus, les garde-fous d'édition/suppression et le remboursement d'une facture.
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { addMonthsIso } from '../server/finance.js';

assert.equal(addMonthsIso('2024-01-31', 1), '2024-02-29');
assert.equal(addMonthsIso('2023-01-31', 1), '2023-02-28');
assert.equal(addMonthsIso('2024-01-31', 2), '2024-03-31');
assert.equal(addMonthsIso('2024-03-31', -1), '2024-02-29');
assert.throws(() => addMonthsIso('not-a-date', 1), RangeError);
console.log('✓ Échéances mensuelles : fin de mois bornée, années bissextiles et dates invalides contrôlées.');

const reservation = createServer();
await new Promise((resolve) => reservation.listen(0, '127.0.0.1', resolve));
const port = reservation.address().port;
await new Promise((resolve) => reservation.close(resolve));
const dir = await mkdtemp(join(tmpdir(), 'sna-payment-integrity-'));
const child = spawn(process.execPath, ['server/index.js'], {
  env: {
    ...process.env, PORT: String(port), DB_FILE: join(dir, 'test.db'), SEED_DEMO: '1', NODE_ENV: 'development', EMAIL_CODE_TEST_BYPASS: '1',
    SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', OPENAI_API_KEY: '',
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

  async function request(path, method = 'GET', body, cookie = '') {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { 'content-type': 'application/json', cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return {
      status: response.status,
      data: text ? JSON.parse(text) : null,
      text,
      cookie: response.headers.getSetCookie().map((value) => value.split(';')[0]).join('; '),
    };
  }
  async function api(cookie, method, path, body, expected = 200) {
    const result = await request(path, method, body, cookie);
    assert.equal(result.status, expected, `${method} ${path}: ${result.text}`);
    return result.data;
  }

  const login = await request('/api/auth/login', 'POST', {
    email: 'direction@schoolnet.academy', password: 'demo1234',
  });
  assert.equal(login.status, 200, login.text);
  const admin = login.cookie;
  assert(admin, 'Cookie direction absent.');
  const student = (await api(admin, 'GET', '/api/students')).items[0];
  assert(student?.id, 'Élève de démonstration absent.');

  await api(admin, 'POST', '/api/payments', {
    studentId: student.id, amount: 0, type: 'Cantine', method: 'Espèces', status: 'paye',
  }, 400);
  await api(admin, 'POST', '/api/payments', {
    studentId: student.id, amount: 1000, type: 'Cantine', method: 'Espèces', dueDate: '2026-02-31',
  }, 400);

  const pending = await api(admin, 'POST', '/api/payments', {
    studentId: student.id, amount: 1200, type: 'Cantine', method: 'Espèces', status: 'en_attente',
  }, 201);
  assert.equal(pending.payment.receipt_number, null, 'Un reçu a été créé avant encaissement.');
  const paid = await api(admin, 'PATCH', `/api/payments/${pending.payment.id}`, { status: 'paye' });
  const receiptNumber = paid.payment.receipt_number;
  assert.match(receiptNumber ?? '', /^REC-\d{4}-\d{6}$/, 'Le passage à payé ne génère pas de reçu numéroté.');
  const paymentList = await api(admin, 'GET', '/api/payments');
  const listed = paymentList.items.find((item) => item.id === pending.payment.id);
  assert.equal(listed?.receiptNumber, receiptNumber, 'Le reçu n’est pas exposé dans la liste.');
  await api(admin, 'PATCH', `/api/payments/${pending.payment.id}`, { amount: 1300 }, 409);
  await api(admin, 'PATCH', `/api/payments/${pending.payment.id}`, { status: 'en_attente' }, 409);
  await api(admin, 'DELETE', `/api/payments/${pending.payment.id}`, undefined, 409);

  const refunded = await api(admin, 'PATCH', `/api/payments/${pending.payment.id}`, { status: 'rembourse' });
  assert.equal(refunded.payment.status, 'rembourse');
  assert.equal(refunded.payment.receipt_number, receiptNumber, 'Le reçu original doit rester archivé.');
  const idempotentRefund = await api(admin, 'PATCH', `/api/payments/${pending.payment.id}`, { status: 'rembourse' });
  assert.equal(idempotentRefund.payment.receipt_number, receiptNumber);
  await api(admin, 'DELETE', `/api/payments/${pending.payment.id}`, undefined, 409);

  const deletable = await api(admin, 'POST', '/api/payments', {
    studentId: student.id, amount: 900, type: 'Cantine', method: 'Espèces', status: 'en_attente',
  }, 201);
  await api(admin, 'DELETE', `/api/payments/${deletable.payment.id}`);

  const plan = await api(admin, 'POST', '/api/finance/fee-plans', {
    name: `Contrôle reçus ${Date.now() % 100000}`,
    year: '2026-2027', installments: 1,
    items: [{ label: 'Scolarité', amount: 20000, dueOffsetDays: 0 }],
  }, 201);
  const createdInvoice = await api(admin, 'POST', '/api/finance/invoices', {
    studentId: student.id, planId: plan.plan.id,
  }, 201);
  const invoiceId = createdInvoice.invoice.id;
  const invoicePayment = await api(admin, 'POST', '/api/finance/payments', {
    invoiceId, amount: 7000, method: 'Espèces',
  }, 201);
  assert.equal(invoicePayment.invoice.paidMinor, 7000);
  const linked = (await api(admin, 'GET', '/api/payments')).items.find((item) => item.id === invoicePayment.payment.id);
  assert.equal(linked?.invoiceId, invoiceId, 'La facture liée n’est pas exposée.');
  assert(linked?.receiptNumber, 'Le paiement sur facture n’expose pas son reçu.');
  await api(admin, 'PATCH', `/api/payments/${invoicePayment.payment.id}`, { note: 'Correction interdite' }, 409);
  await api(admin, 'DELETE', `/api/payments/${invoicePayment.payment.id}`, undefined, 409);

  const invoiceRefund = await api(admin, 'PATCH', `/api/payments/${invoicePayment.payment.id}`, { status: 'rembourse' });
  assert.equal(invoiceRefund.invoiceId, invoiceId);
  assert.equal(invoiceRefund.payment.receipt_number, linked.receiptNumber);
  const invoiceDetail = await api(admin, 'GET', `/api/finance/invoices/${invoiceId}`);
  assert.equal(invoiceDetail.invoice.paidMinor, 0, 'Le remboursement n’a pas restauré le solde de la facture.');
  assert.equal(invoiceDetail.invoice.status, 'emise');
  assert(invoiceDetail.items.every((item) => item.paidMinor === 0), 'Les échéances gardent un montant payé après remboursement.');
  assert(invoiceDetail.payments.some((item) => item.id === invoicePayment.payment.id && item.status === 'rembourse'), 'Le paiement remboursé a disparu de l’historique de facture.');

  console.log('✓ Paiements : validation, reçu à l’encaissement, historique immuable, remboursement et solde facture vérifiés.');
} finally {
  child.kill('SIGTERM');
  await new Promise((resolve) => child.once('exit', resolve));
  await rm(dir, { recursive: true, force: true });
}
