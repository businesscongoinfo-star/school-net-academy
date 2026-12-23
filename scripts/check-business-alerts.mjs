#!/usr/bin/env node
/**
 * Vérifie les alertes de mouvements métier sur une base SQLite temporaire.
 * Aucun fournisseur externe n'est utilisé : on contrôle la file locale, les
 * destinataires, le périmètre, les filtres de réponse et la livraison différée.
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tempDir = await mkdtemp(join(tmpdir(), 'sna-business-alerts-'));
process.env.NODE_ENV = 'test';
process.env.SEED_DEMO = '0';
process.env.DATA_DIR = tempDir;
process.env.DB_FILE = join(tempDir, 'business-alerts.db');
process.env.APP_URL = 'https://schoolnet.example.test';
process.env.MAIL_PROVIDER = 'none';
process.env.RESEND_API_KEY = '';
process.env.BREVO_API_KEY = '';
process.env.SMTP_HOST = '';
process.env.SMTP_USER = '';
process.env.SMTP_PASS = '';
process.env.MAIL_RELAY_URL = '';
process.env.MAIL_RELAY_SECRET = '';

let closeDatabase = () => {};

class FakeResponse extends EventEmitter {
  statusCode = 200;
  writableEnded = false;
  writableFinished = false;
  finished = false;
  body = undefined;

  json(body) {
    this.body = body;
    this.writableEnded = true;
    this.writableFinished = true;
    this.finished = true;
    this.emit('finish');
    return this;
  }

  disconnect() {
    this.emit('close');
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const settle = async () => {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
};

try {
  const { migrate, run, all, get, now, closeDatabase: close } = await import('../server/db.js');
  closeDatabase = close;
  const { businessMovementMiddleware, captureBusinessMovementContext } = await import('../server/business-alerts.js');
  const { recordAudit } = await import('../server/audit.js');
  migrate();

  const timestamp = now();
  const schools = [
    ['school-a', 'Établissement A'],
    ['school-b', 'Établissement B'],
  ];
  for (const [id, name] of schools) {
    run(`INSERT INTO tenants (id,name,kind,institution_type,country,country_code,currency,status,created_at,updated_at)
      VALUES (?,?, 'ecole','ecole','Congo','CG','XAF','actif',?,?)`, id, name, timestamp, timestamp);
  }

  const addUser = ({ id, email, name, role, staffRole = null, tenantId = null, platformRole = null }) => {
    run(`INSERT INTO users (id,email,password_hash,name,role,created_at,updated_at,staff_role,status,tenant_id,platform_role)
      VALUES (?,?, 'test-hash', ?, ?, ?, ?, ?, 'actif', ?, ?)`,
    id, email, name, role, timestamp, timestamp, staffRole, tenantId, platformRole);
  };

  addUser({ id: 'admin-a', email: 'admin-a@example.test', name: 'Direction A', role: 'admin', tenantId: 'school-a' });
  addUser({ id: 'censeur-a', email: 'censeur-a@example.test', name: 'Censeur A', role: 'staff', staffRole: 'censeur', tenantId: 'school-a' });
  addUser({ id: 'secretary-a', email: 'secretary-a@example.test', name: 'Secrétaire A', role: 'staff', staffRole: 'secretaire', tenantId: 'school-a' });
  addUser({ id: 'accountant-a', email: 'accountant-a@example.test', name: 'Comptable A', role: 'staff', staffRole: 'comptable', tenantId: 'school-a' });
  addUser({ id: 'teacher-a', email: 'teacher-a@example.test', name: 'Professeur Alpha', role: 'teacher', staffRole: 'enseignant', tenantId: 'school-a' });
  addUser({ id: 'teacher-b', email: 'teacher-b@example.test', name: 'Professeur Beta', role: 'teacher', staffRole: 'enseignant', tenantId: 'school-a' });
  addUser({ id: 'parent-a', email: 'parent-a@example.test', name: 'Parent A', role: 'parent', tenantId: 'school-a' });
  addUser({ id: 'admin-b', email: 'admin-b@example.test', name: 'Direction B', role: 'admin', tenantId: 'school-b' });
  addUser({ id: 'platform-owner', email: 'owner@example.test', name: 'Super administration', role: 'admin', platformRole: 'owner' });
  run('UPDATE tenants SET owner_id = ? WHERE id = ?', 'admin-a', 'school-a');
  run('UPDATE tenants SET owner_id = ? WHERE id = ?', 'admin-b', 'school-b');

  for (const [teacherId, userId, firstName, lastName, email] of [
    ['teacher-record-a', 'teacher-a', 'Professeur', 'Alpha', 'teacher-a@example.test'],
    ['teacher-record-b', 'teacher-b', 'Professeur', 'Beta', 'teacher-b@example.test'],
  ]) {
    run(`INSERT INTO teachers (id,first_name,last_name,email,subject,status,school_id,user_id,created_at,updated_at)
      VALUES (?,?,?,?,'Mathématiques','actif','school-a',?,?,?)`,
    teacherId, firstName, lastName, email, userId, timestamp, timestamp);
  }
  for (const [id, name, teacherId] of [
    ['class-a', 'Classe Alpha', 'teacher-record-a'],
    ['class-b', 'Classe Beta', 'teacher-record-b'],
  ]) {
    run(`INSERT INTO classes (id,name,level,teacher_id,school_id,created_at,updated_at)
      VALUES (?,?, 'Primaire', ?, 'school-a', ?,?)`, id, name, teacherId, timestamp, timestamp);
  }
  run(`INSERT INTO students (id,matricule,first_name,last_name,gender,status,class_id,school_id,tenant_id,created_at,updated_at)
    VALUES ('student-a','SNA-TEST-001','Élève','Alpha','F','actif','class-a','school-a','school-a',?,?)`, timestamp, timestamp);

  let checks = 0;
  const check = async (label, fn) => {
    await fn();
    checks += 1;
    console.log(`✓ ${label}`);
  };

  function startRequest({ path, method = 'POST', user = null, body = {}, capture = true }) {
    const req = {
      method,
      path,
      url: path,
      originalUrl: path,
      body,
      params: {},
      headers: {},
      user,
      schoolId: user?.schoolId ?? user?.tenantId ?? null,
    };
    const res = new FakeResponse();
    req.res = res;
    businessMovementMiddleware(req, res, () => {});
    if (capture) captureBusinessMovementContext(req);
    return {
      req,
      res,
      finish(status, responseBody = { ok: true }) {
        res.statusCode = status;
        res.json(responseBody);
      },
      disconnect() { res.disconnect(); },
    };
  }

  const movementRows = () => all(`SELECT to_email AS email,tenant_id AS tenantId,subject,html,text_body AS textBody,status,error
    FROM email_outbox WHERE kind='mouvement-etablissement' ORDER BY rowid`);
  const emailsForTenant = (tenantId) => movementRows().filter((row) => row.tenantId === tenantId);
  const emailsTo = (rows) => new Set(rows.map((row) => row.email));
  const waitForCount = async (count) => {
    const deadline = Date.now() + 2500;
    while (movementRows().length < count && Date.now() < deadline) await sleep(5);
    assert.ok(movementRows().length >= count, `e-mails attendus : ${count}, reçus : ${movementRows().length}`);
  };
  const userA = { id: 'admin-a', name: 'Direction A', email: 'admin-a@example.test', role: 'admin', tenantId: 'school-a', schoolId: 'school-a' };

  await check('L’e-mail attend la fin de réponse et cible le périmètre classe', async () => {
    const request = startRequest({ path: '/api/grades', user: userA, body: {} });
    recordAudit({
      req: request.req,
      action: 'note.ajoutee',
      entity: 'grade',
      entityId: 'grade-test-1',
      after: { studentId: 'student-a', note: 'DONNEE_PERSONNELLE_TEST', amount: 987654 },
    });
    await settle();
    assert.equal(movementRows().length, 0, 'une alerte est partie avant la fin de réponse');
    request.finish(201, { ok: true });
    await waitForCount(3);
    const rows = emailsForTenant('school-a');
    const recipients = emailsTo(rows);
    assert.deepEqual(recipients, new Set([
      'admin-a@example.test',
      'censeur-a@example.test',
      'teacher-a@example.test',
    ]), 'la super-administration ne doit pas recevoir les mouvements de notes');
    assert.equal(rows.length, 3, 'un destinataire ne doit recevoir qu’un seul e-mail par établissement');
    assert.ok(rows.every((row) => row.status === 'en_attente'), 'l’absence de fournisseur doit être tolérée');
    const content = rows.map((row) => `${row.subject}\n${row.html ?? ''}\n${row.textBody ?? ''}`).join('\n');
    assert.ok(!content.includes('DONNEE_PERSONNELLE_TEST'), 'le détail personnel est présent dans l’alerte');
    assert.ok(!content.includes('987654'), 'le détail financier est présent dans l’alerte');
    assert.ok(!recipients.has('teacher-b@example.test'), 'un enseignant hors classe a reçu l’alerte');
    assert.ok(!recipients.has('accountant-a@example.test'), 'un rôle sans accès aux notes a reçu l’alerte');
    assert.ok(!recipients.has('parent-a@example.test'), 'une famille a reçu l’alerte métier');
    assert.ok(!recipients.has('admin-b@example.test'), 'un autre établissement a reçu l’alerte');
    request.disconnect();
    await settle();
    assert.equal(movementRows().length, 3, 'le close postérieur au finish a doublé la livraison');
    assert.equal(get('SELECT COUNT(*) AS count FROM notifications').count, 0, 'une notification in-app a été créée');
  });

  await check('Une action d’audit exclue ne déclenche pas le fallback de route', async () => {
    const before = movementRows().length;
    const request = startRequest({ path: '/api/finance/withdrawals', user: userA });
    recordAudit({
      req: request.req,
      action: 'paiement.rapprochement_echec',
      entity: 'payment',
      entityId: 'payment-failed',
      schoolId: 'school-a',
    });
    request.finish(201);
    await settle();
    assert.equal(movementRows().length, before);
  });

  await check('Les filtres de statut s’appliquent aussi aux événements d’audit', async () => {
    const before = movementRows().length;
    const pending = startRequest({ path: '/api/resource-shop/resources/resource-a/purchase', user: userA });
    recordAudit({
      req: pending.req,
      action: 'boutique.achat_demarre',
      entity: 'resource_purchase',
      entityId: 'purchase-pending',
      schoolId: 'school-a',
    });
    pending.finish(202, { ok: true, pending: true });
    await settle();
    assert.equal(movementRows().length, before, 'une réponse 202 a contourné le filtre onlyStatus');

    const created = startRequest({ path: '/api/resource-shop/resources/resource-a/purchase', user: userA });
    recordAudit({
      req: created.req,
      action: 'boutique.achat_demarre',
      entity: 'resource_purchase',
      entityId: 'purchase-created',
      schoolId: 'school-a',
    });
    created.finish(201, { ok: true });
    await waitForCount(before + 3);
    const newRows = movementRows().slice(before);
    assert.deepEqual(emailsTo(newRows), new Set([
      'admin-a@example.test',
      'teacher-a@example.test',
      'teacher-b@example.test',
    ]), 'un achat de ressource pédagogique ne relève pas des paiements transmis à la super-administration');
  });

  await check('Le prédicat de réponse filtre les événements d’audit idempotents', async () => {
    const before = movementRows().length;
    const duplicate = startRequest({ path: '/api/resource-shop/purchases/purchase-a/confirm', user: userA });
    recordAudit({
      req: duplicate.req,
      action: 'boutique.achat_confirme',
      entity: 'resource_purchase',
      entityId: 'purchase-a',
      schoolId: 'school-a',
    });
    duplicate.finish(200, { ok: true, state: 'paye', alreadyConfirmed: true });
    await settle();
    assert.equal(movementRows().length, before, 'un achat déjà confirmé a déclenché une alerte');

    const confirmed = startRequest({ path: '/api/resource-shop/purchases/purchase-b/confirm', user: userA });
    recordAudit({
      req: confirmed.req,
      action: 'boutique.achat_confirme',
      entity: 'resource_purchase',
      entityId: 'purchase-b',
      schoolId: 'school-a',
    });
    confirmed.finish(200, { ok: true, state: 'paye', alreadyConfirmed: false });
    await waitForCount(before + 3);
    assert.equal(emailsForTenant('school-a').length, before + 3);
  });

  await check('La route non auditée déclenche une alerte uniquement pour ses destinataires autorisés', async () => {
    const before = movementRows().length;
    const request = startRequest({ path: '/api/students', user: userA, body: { classId: 'class-a' } });
    request.finish(201, { student: { id: 'not-persisted-in-test' } });
    await waitForCount(before + 5);
    const newRows = movementRows().slice(before);
    assert.deepEqual(emailsTo(newRows), new Set([
      'admin-a@example.test',
      'censeur-a@example.test',
      'secretary-a@example.test',
      'accountant-a@example.test',
      'teacher-a@example.test',
    ]), 'la super-administration ne doit pas recevoir les mouvements d’élèves');
    assert.ok(newRows.every((row) => row.tenantId === 'school-a'));
  });

  await check('Un import sans création réelle n’émet pas d’alerte', async () => {
    const before = movementRows().length;
    const students = startRequest({ path: '/api/students/import', user: userA, body: { dryRun: false } });
    students.finish(201, { created: 0 });
    const subjects = startRequest({ path: '/api/subjects/import', user: userA, body: {} });
    subjects.finish(200, { created: 0 });
    await settle();
    assert.equal(movementRows().length, before);
  });

  await check('Une admission publique idempotente (200) est ignorée, la création (201) est alertée', async () => {
    const before = movementRows().length;
    const duplicate = startRequest({ path: '/api/public/schools/school-a/admissions', capture: false });
    duplicate.finish(200, { duplicate: true });
    await settle();
    assert.equal(movementRows().length, before, 'une réponse idempotente 200 a créé une alerte');

    const created = startRequest({ path: '/api/public/schools/school-a/admissions', capture: false });
    created.finish(201, { ok: true });
    await waitForCount(before + 3);
    const newRows = movementRows().slice(before);
    assert.deepEqual(emailsTo(newRows), new Set([
      'admin-a@example.test',
      'secretary-a@example.test',
      'owner@example.test',
    ]), 'une demande d’admission en ligne doit être transmise à la super-administration');
    assert.ok(newRows.every((row) => row.tenantId === 'school-a'));
  });

  await check('Les erreurs et les réponses interrompues ne déclenchent aucune alerte', async () => {
    const before = movementRows().length;
    const failure = startRequest({ path: '/api/students', user: userA, body: { classId: 'class-a' } });
    failure.finish(400, { error: 'validation' });
    const disconnected = startRequest({ path: '/api/students', user: userA, body: { classId: 'class-a' } });
    disconnected.res.statusCode = 201;
    disconnected.disconnect();
    await settle();
    assert.equal(movementRows().length, before);
  });

  await check('Super-administration : paiements reçus, autres mouvements exclus', async () => {
    const before = movementRows().length;
    const payment = startRequest({ path: '/api/payments', user: userA, body: {} });
    recordAudit({
      req: payment.req,
      action: 'paiement.encaisse',
      entity: 'payment',
      entityId: 'payment-owner-check',
      schoolId: 'school-a',
      after: { amount: 1000 },
    });
    payment.finish(201, { ok: true });
    await waitForCount(before + 1);
    const newRows = movementRows().slice(before);
    assert.ok(emailsTo(newRows).has('owner@example.test'), 'la super-administration ne reçoit pas un encaissement');
    assert.ok(!emailsTo(newRows).has('teacher-a@example.test'), 'un enseignant a reçu un mouvement financier');
  });

  await check('Un échec SMTP reste non bloquant et est consigné dans la file', async () => {
    const before = movementRows().length;
    process.env.MAIL_PROVIDER = 'smtp';
    process.env.SMTP_HOST = '127.0.0.1';
    process.env.SMTP_PORT = '1';
    process.env.SMTP_USER = 'test@example.test';
    process.env.SMTP_PASS = 'mot-de-passe-invalide';

    const request = startRequest({ path: '/api/grades', user: userA });
    recordAudit({
      req: request.req,
      action: 'note.ajoutee',
      entity: 'grade',
      entityId: 'grade-smtp-failure',
      after: { studentId: 'student-a' },
    });
    request.finish(201, { ok: true });
    assert.equal(request.res.writableFinished, true, 'l’échec d’envoi a empêché la fin de la réponse métier');

    await waitForCount(before + 3);
    const deadline = Date.now() + 3000;
    while (movementRows().slice(before).some((row) => row.status !== 'echec') && Date.now() < deadline) await sleep(10);
    const failedRows = movementRows().slice(before);
    assert.equal(failedRows.length, 3);
    assert.ok(failedRows.every((row) => row.status === 'echec'), 'l’échec du transport n’est pas conservé');
    assert.ok(failedRows.every((row) => /ECONNREFUSED|connect/i.test(row.error ?? '')));

    process.env.MAIL_PROVIDER = 'none';
    process.env.SMTP_HOST = '';
    process.env.SMTP_PORT = '';
    process.env.SMTP_USER = '';
    process.env.SMTP_PASS = '';
  });

  console.log(`\n${checks}/${checks} vérifications d’alertes réussies.`);
} catch (error) {
  console.error(`\n✗ Vérification des alertes métier : ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
} finally {
  try { closeDatabase(); } catch { /* fermeture best-effort */ }
  await rm(tempDir, { recursive: true, force: true });
}
