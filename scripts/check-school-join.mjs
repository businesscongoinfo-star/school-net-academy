#!/usr/bin/env node
/** Parcours d'auto-inscription, vérification e-mail, approbation et cloisonnement multi-écoles. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-school-join-'));
const emailDeliveries = [];
const relay = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  let body = {};
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* assertion après la réponse */ }
  if (req.method !== 'POST' || req.headers.authorization !== 'Bearer school-join-test-secret'
      || typeof body.to !== 'string' || typeof body.subject !== 'string') {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: false }));
    return;
  }
  emailDeliveries.push(body);
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: true, id: `school-join-mail-${emailDeliveries.length}` }));
});
await new Promise((resolve, reject) => {
  relay.once('error', reject);
  relay.listen(0, '127.0.0.1', resolve);
});

Object.assign(process.env, {
  NODE_ENV: 'test',
  DB_FILE: path.join(tempDir, 'school-join.db'),
  DATA_DIR: tempDir,
  SEED_DEMO: '1',
  SESSION_MODE: 'stateful',
  SESSION_SECRET: 'school-join-test-session-secret-only',
  SUPERADMIN_EMAIL: 'school-join-superadmin@schoolnet.academy',
  SUPERADMIN_PASSWORD: 'SchoolJoinSuperAdmin2026!',
  APP_URL: 'http://127.0.0.1',
  SUPABASE_URL: '',
  SUPABASE_SERVICE_ROLE_KEY: '',
  SUPABASE_SECRET_KEY: '',
  SUPABASE_PUBLISHABLE_KEY: '',
  NEXT_PUBLIC_SUPABASE_URL: '',
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: '',
  MAIL_PROVIDER: 'relay',
  MAIL_RELAY_URL: `http://127.0.0.1:${relay.address().port}/send`,
  MAIL_RELAY_SECRET: 'school-join-test-secret',
  RESEND_API_KEY: '',
  BREVO_API_KEY: '',
  SMTP_HOST: '',
  SMTP_USER: '',
  SMTP_PASS: '',
  MONERAILS_API_KEY: '',
  MONERAILS_WEBHOOK_SECRET: '',
  SMS_PROVIDER: 'none',
  SMS_API_KEY: '',
  OPENAI_API_KEY: '',
  GOOGLE_CLIENT_ID: '',
  GOOGLE_CLIENT_SECRET: '',
  FACEBOOK_APP_ID: '',
  FACEBOOK_APP_SECRET: '',
});

const actualFetch = globalThis.fetch;
let appServer;
let closeDatabase;
try {
  const { app, ready } = await import('../server/app.js');
  const database = await import('../server/db.js');
  const { hashPassword } = await import('../server/auth.js');
  const { run, get } = database;
  closeDatabase = database.closeDatabase;
  await ready;
  appServer = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  const base = `http://127.0.0.1:${appServer.address().port}`;
  process.env.APP_URL = base;
  let testIp = 10;

  async function call(method, route, body, cookie = '', forwardedFor = '') {
    const response = await actualFetch(`${base}${route}`, {
      method,
      redirect: 'manual',
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
        ...(forwardedFor ? { 'X-Forwarded-For': forwardedFor } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const raw = await response.text();
    let json = null;
    try { json = raw ? JSON.parse(raw) : null; } catch { /* assertion below */ }
    return { status: response.status, raw, json, cookies: response.headers.getSetCookie?.() ?? [] };
  }

  function cookieFrom(result, name) {
    return result.cookies.map((value) => value.split(';')[0])
      .find((value) => value.startsWith(`${name}=`)) ?? null;
  }

  function testAddress() {
    const value = testIp++;
    return `198.51.100.${value}`;
  }

  function codeFor(email) {
    const message = [...emailDeliveries].reverse().find((item) =>
      item.to === email && item.subject === 'Votre code de connexion — School Net Academy');
    assert(message, `aucun code de vérification envoyé à ${email}`);
    const code = String(message.text ?? '').match(/est (\d{6})\./)?.[1]
      ?? String(message.html ?? '').match(/>(\d{6})</)?.[1];
    assert.match(code ?? '', /^\d{6}$/, 'le relais local doit recevoir le code à six chiffres');
    return code;
  }

  async function makeJoin({ schoolId, role, email, name = 'Demandeur de test', password = 'JoinPass2026!', ...details }) {
    const result = await call('POST', '/api/public/join', {
      schoolId, role, name, email, phone: '+242 06 123 45 67', password, consent: true, ...details,
    }, '', testAddress());
    assert.equal(result.status, 201, result.raw);
    assert.equal(result.json.emailCodeRequired, true, 'la création ne doit pas donner d’accès avant le code e-mail');
    assert.equal(cookieFrom(result, 'sna_session'), null, 'aucune session avant confirmation e-mail');
    assert(cookieFrom(result, 'sna_email_login'), 'le défi e-mail doit rester dans un cookie HttpOnly');
    const account = get('SELECT id,email,status,role,tenant_id FROM users WHERE lower(email)=?', email.toLowerCase());
    assert.equal(account?.status, 'a_confirmer');
    assert.equal(account?.tenant_id, schoolId);
    assert.equal(get('SELECT status FROM school_join_requests WHERE user_id=?', account.id)?.status, 'en_attente');
    return { result, account, emailCookie: cookieFrom(result, 'sna_email_login') };
  }

  async function verifyJoin(joined) {
    const pending = await call('GET', '/api/auth/email-code/pending', undefined, joined.emailCookie);
    assert.equal(pending.status, 200, pending.raw);
    assert.equal(pending.json.ticket, joined.result.json.ticket);
    const verified = await call('POST', '/api/auth/email-code/verify', {
      ticket: joined.result.json.ticket,
      code: codeFor(joined.account.email),
    }, joined.emailCookie);
    assert.equal(verified.status, 200, verified.raw);
    return verified;
  }

  function createSchoolAndAdmin({ id, name, kind = 'ecole', institutionType = 'ecole', email }) {
    const timestamp = new Date().toISOString();
    const adminId = `${id}_admin`;
    run(`INSERT INTO tenants (id,name,kind,institution_type,country,country_code,currency,email,
        status,plan,trial_ends_at,seats,owner_id,public_listing,created_at,updated_at)
      VALUES (?,?,?,?,?,'CG','XAF',?,'actif','pro',?,20,?,1,?,?)`,
    id, name, kind, institutionType, 'Congo', email, new Date(Date.now() + 30 * 86400_000).toISOString(),
    adminId, timestamp, timestamp);
    run(`INSERT INTO users (id,email,password_hash,name,role,tenant_id,home_tenant_id,status,created_at,updated_at)
      VALUES (?,?,?,?,'admin',?,?,'actif',?,?)`,
    adminId, email, hashPassword('OtherSchoolPass2026!'), `Direction ${name}`, id, id, timestamp, timestamp);
    run('UPDATE tenants SET owner_id=? WHERE id=?', adminId, id);
    return { id, adminId, email, password: 'OtherSchoolPass2026!' };
  }

  function createStudent({ id, schoolId, matricule, firstName, lastName, guardianEmail, guardianUserId = null, studentType = 'eleve' }) {
    const timestamp = new Date().toISOString();
    run(`INSERT INTO students (id,matricule,first_name,last_name,gender,guardian_name,guardian_email,
        guardian_user_id,status,student_type,created_at,updated_at,tenant_id,school_id)
      VALUES (?,?,?,?, 'F','Parent existant',?,?, 'actif',?,?,?,?,?)`,
    id, matricule, firstName, lastName, guardianEmail, guardianUserId,
    studentType, timestamp, timestamp, schoolId, schoolId);
  }

  async function login(email, password) {
    const result = await call('POST', '/api/auth/login', { email, password });
    assert.equal(result.status, 200, result.raw);
    const sessionCookie = cookieFrom(result, 'sna_session');
    assert(sessionCookie, `session attendue pour ${email}`);
    return { result, sessionCookie };
  }

  const schoolId = 'tnt_demo';
  const schools = await call('GET', '/api/public/schools');
  assert.equal(schools.status, 200, schools.raw);
  assert(schools.json.items.some((school) => school.id === schoolId), 'l’établissement de test doit être visible dans l’annuaire');

  // Aucun rôle administratif ou plateforme n'est accepté dans le formulaire public.
  const forbiddenRole = await call('POST', '/api/public/join', {
    schoolId, role: 'admin', name: 'Fausse direction', email: 'forbidden-role@example.test',
    password: 'JoinPass2026!', consent: true,
  }, '', testAddress());
  assert.equal(forbiddenRole.status, 400, forbiddenRole.raw);
  assert.equal(get('SELECT id FROM users WHERE lower(email)=?', 'forbidden-role@example.test'), null);

  // Le limiteur conserve bien ses compteurs et bloque la septième demande d'une même IP.
  const rateLimitedIp = '203.0.113.200';
  for (let index = 0; index < 6; index += 1) {
    const allowed = await call('POST', '/api/public/join', {
      schoolId, role: 'staff', name: `Demande limitée ${index}`, email: `rate-limit-${index}@example.test`,
      password: 'JoinPass2026!', consent: true,
    }, '', rateLimitedIp);
    assert.equal(allowed.status, 201, allowed.raw);
  }
  const rateLimited = await call('POST', '/api/public/join', {
    schoolId, role: 'staff', name: 'Demande bloquée', email: 'rate-limited-7@example.test',
    password: 'JoinPass2026!', consent: true,
  }, '', rateLimitedIp);
  assert.equal(rateLimited.status, 400, rateLimited.raw);
  assert.equal(get('SELECT id FROM users WHERE lower(email)=?', 'rate-limited-7@example.test'), null);

  // Un parent n'est lié automatiquement qu'après confirmation, au dossier de la même école.
  createStudent({ id: 'join_parent_auto_student', schoolId, matricule: 'SNA-JOIN-AUTO-001',
    firstName: 'Aline', lastName: 'Mabiala', guardianEmail: 'auto.parent@example.test' });
  const autoParent = await makeJoin({ schoolId, role: 'parent', email: 'auto.parent@example.test',
    name: 'Parent Automatique', studentName: 'Aline Mabiala', studentCode: 'SNA-JOIN-AUTO-001' });
  assert.equal(get('SELECT guardian_user_id FROM students WHERE id=?', 'join_parent_auto_student').guardian_user_id, null,
    'le dossier ne doit pas être rattaché avant confirmation du code');
  const unconfirmedLogin = await call('POST', '/api/auth/login', { email: autoParent.account.email, password: 'JoinPass2026!' });
  assert.equal(unconfirmedLogin.status, 403, unconfirmedLogin.raw);
  assert.equal(cookieFrom(unconfirmedLogin, 'sna_session'), null);
  const autoVerified = await verifyJoin(autoParent);
  assert(autoVerified.json.user, autoVerified.raw);
  assert.equal(autoVerified.json.user.role, 'parent');
  assert(cookieFrom(autoVerified, 'sna_session'));
  assert.equal(get('SELECT status FROM users WHERE id=?', autoParent.account.id).status, 'actif');
  assert.equal(get('SELECT guardian_user_id FROM students WHERE id=?', 'join_parent_auto_student').guardian_user_id, autoParent.account.id);
  assert.equal(get('SELECT status FROM school_join_requests WHERE user_id=?', autoParent.account.id).status, 'approuve');
  assert.equal(get('SELECT reviewed_by FROM school_join_requests WHERE user_id=?', autoParent.account.id).reviewed_by, 'auto-email');

  // Un compte parent existant garde son accès; il ne peut pas être écrasé par une nouvelle inscription.
  const duplicateExisting = await call('POST', '/api/public/join', {
    schoolId, role: 'parent', name: 'Parent existant', email: 'parent.ondongo@schoolnet.academy',
    password: 'JoinPass2026!', studentName: 'Enfant existant', consent: true,
  }, '', testAddress());
  assert.equal(duplicateExisting.status, 409, duplicateExisting.raw);
  assert.equal(get('SELECT status FROM users WHERE id=?', 'usr_demo_parent').status, 'actif');

  // Deuxième établissement universitaire : l'adresse identique ailleurs ne suffit pas au rattachement.
  const otherSchool = createSchoolAndAdmin({ id: 'tnt_school_join_other', name: 'Université de contrôle',
    kind: 'universite', institutionType: 'universite', email: 'direction-other-join@example.test' });
  const oldParentId = 'join_existing_guardian';
  run(`INSERT INTO users (id,email,password_hash,name,role,tenant_id,home_tenant_id,status,created_at,updated_at)
    VALUES (?,?,?,?, 'parent',?,?,'actif',?,?)`,
  oldParentId, 'old.guardian@example.test', hashPassword('OldGuardianPass2026!'), 'Ancien tuteur', schoolId, schoolId,
  new Date().toISOString(), new Date().toISOString());
  createStudent({ id: 'join_parent_manual_student', schoolId, matricule: 'SNA-JOIN-MANUAL-001',
    firstName: 'Léa', lastName: 'Mabiala', guardianEmail: 'old.guardian@example.test', guardianUserId: oldParentId });
  createStudent({ id: 'join_parent_other_school_student', schoolId: otherSchool.id, matricule: 'SNA-JOIN-OTHER-001',
    firstName: 'Léa', lastName: 'Mabiala', guardianEmail: 'manual.parent@example.test' });
  const manualParent = await makeJoin({ schoolId, role: 'parent', email: 'manual.parent@example.test',
    name: 'Parent à vérifier', studentName: 'Léa Mabiala', studentCode: 'SNA-JOIN-MANUAL-001' });
  const manualParentVerified = await verifyJoin(manualParent);
  assert.equal(manualParentVerified.json.joinPending, true, manualParentVerified.raw);
  assert.equal(cookieFrom(manualParentVerified, 'sna_session'), null, 'la demande en attente ne doit pas ouvrir de session');
  assert.equal(get('SELECT status FROM users WHERE id=?', manualParent.account.id).status, 'en_attente');
  assert.equal(get('SELECT guardian_user_id FROM students WHERE id=?', 'join_parent_other_school_student').guardian_user_id, null,
    'une correspondance dans un autre établissement ne doit jamais être utilisée');
  assert.equal(get('SELECT guardian_user_id FROM students WHERE id=?', 'join_parent_manual_student').guardian_user_id, oldParentId,
    'aucun transfert n’est fait pendant la confirmation d’adresse');

  const demoAdmin = await login('direction@schoolnet.academy', 'demo1234');
  const schoolTeacher = await login('prof.mbemba@schoolnet.academy', 'demo1234');
  const otherAdmin = await login(otherSchool.email, otherSchool.password);
  const parentsForOtherSchool = await call('GET', '/api/parents', undefined, otherAdmin.sessionCookie);
  assert.equal(parentsForOtherSchool.status, 200, parentsForOtherSchool.raw);
  assert.equal(parentsForOtherSchool.json.joinRequests.length, 0, 'la direction secondaire ne voit pas la demande de l’autre école');
  const crossSchoolParentApproval = await call('POST', `/api/parents/join-requests/${manualParent.result.json.requestId}/approve`, {
    studentIds: ['join_parent_other_school_student'], transferExisting: true,
  }, otherAdmin.sessionCookie);
  assert.equal(crossSchoolParentApproval.status, 404, crossSchoolParentApproval.raw);

  const parentsAsTeacher = await call('GET', '/api/parents', undefined, schoolTeacher.sessionCookie);
  assert.equal(parentsAsTeacher.status, 403, parentsAsTeacher.raw);
  const parentList = await call('GET', '/api/parents', undefined, demoAdmin.sessionCookie);
  assert.equal(parentList.status, 200, parentList.raw);
  const visibleParentRequest = parentList.json.joinRequests.find((request) => request.id === manualParent.result.json.requestId);
  assert.equal(visibleParentRequest?.email, manualParent.account.email);
  assert.equal(visibleParentRequest?.verifiedAt != null, true);

  const crossSchoolStudent = await call('POST', `/api/parents/join-requests/${manualParent.result.json.requestId}/approve`, {
    studentIds: ['join_parent_other_school_student'], transferExisting: true,
  }, demoAdmin.sessionCookie);
  assert.equal(crossSchoolStudent.status, 400, crossSchoolStudent.raw);
  const transferNotExplicit = await call('POST', `/api/parents/join-requests/${manualParent.result.json.requestId}/approve`, {
    studentIds: ['join_parent_manual_student'], transferExisting: false,
  }, demoAdmin.sessionCookie);
  assert.equal(transferNotExplicit.status, 409, transferNotExplicit.raw);
  assert.equal(get('SELECT status FROM users WHERE id=?', manualParent.account.id).status, 'en_attente');
  const parentApproval = await call('POST', `/api/parents/join-requests/${manualParent.result.json.requestId}/approve`, {
    studentIds: ['join_parent_manual_student'], transferExisting: true,
  }, demoAdmin.sessionCookie);
  assert.equal(parentApproval.status, 200, parentApproval.raw);
  assert.equal(parentApproval.json.linkedChildren, 1);
  assert.equal(parentApproval.json.emailDelivery?.status, 'envoye');
  const parentApprovalMail = emailDeliveries.filter((message) => message.to === manualParent.account.email
    && message.subject.startsWith('Votre accès parent est confirmé')).at(-1);
  assert(parentApprovalMail, 'l’approbation parentale envoie une confirmation par e-mail');
  assert(parentApprovalMail.text.includes(`Identifiant de connexion : ${manualParent.account.email}`));
  assert(parentApprovalMail.text.includes('mot de passe habituel reste inchangé'));
  assert(parentApprovalMail.text.includes('Léa Mabiala'));
  assert(parentApprovalMail.html.includes('/connexion'));
  assert(!parentApprovalMail.text.includes('JoinPass2026!'), 'l’e-mail de rattachement n’expose jamais le mot de passe choisi');
  assert.equal(get('SELECT status FROM users WHERE id=?', manualParent.account.id).status, 'actif');
  assert.equal(get('SELECT guardian_user_id FROM students WHERE id=?', 'join_parent_manual_student').guardian_user_id, manualParent.account.id);
  assert.equal(get('SELECT guardian_user_id FROM students WHERE id=?', 'join_parent_other_school_student').guardian_user_id, null);
  assert.equal(get('SELECT status FROM school_join_requests WHERE user_id=?', manualParent.account.id).status, 'approuve');

  // Les parents et le personnel refusés restent sans accès, avec une décision auditée.
  const rejectedParent = await makeJoin({ schoolId, role: 'parent', email: 'rejected.parent@example.test',
    name: 'Parent refusé', studentName: 'Dossier introuvable' });
  assert.equal((await verifyJoin(rejectedParent)).json.joinPending, true);
  const parentReject = await call('POST', `/api/parents/join-requests/${rejectedParent.result.json.requestId}/reject`, {
    note: 'Aucun dossier correspondant après vérification.',
  }, demoAdmin.sessionCookie);
  assert.equal(parentReject.status, 200, parentReject.raw);
  assert.equal(get('SELECT status FROM users WHERE id=?', rejectedParent.account.id).status, 'suspendu');
  assert.equal(get('SELECT status FROM school_join_requests WHERE user_id=?', rejectedParent.account.id).status, 'refuse');

  // Une fiche enseignant existante ne se rattache qu'après l'e-mail vérifié.
  const timestamp = new Date().toISOString();
  run(`INSERT INTO teachers (id,first_name,last_name,email,phone,subject,status,school_id,
      user_id,employee_number,created_at,updated_at)
    VALUES ('join_teacher_auto','Émile','Mbemba','auto.teacher@example.test',NULL,'Mathématiques','actif',?,NULL,'JOIN-AUTO-2026',?,?)`,
  schoolId, timestamp, timestamp);
  const autoTeacher = await makeJoin({ schoolId, role: 'teacher', email: 'auto.teacher@example.test',
    name: 'Émile Mbemba', subject: 'Mathématiques' });
  assert.equal(get('SELECT user_id FROM teachers WHERE id=?', 'join_teacher_auto').user_id, null,
    'la fiche ne doit pas être revendiquée avant confirmation');
  const autoTeacherVerified = await verifyJoin(autoTeacher);
  assert.equal(autoTeacherVerified.json.user.role, 'teacher');
  assert.equal(get('SELECT status FROM users WHERE id=?', autoTeacher.account.id).status, 'actif');
  assert.equal(get('SELECT user_id FROM teachers WHERE id=?', 'join_teacher_auto').user_id, autoTeacher.account.id);
  assert.equal(get('SELECT status FROM school_join_requests WHERE user_id=?', autoTeacher.account.id).status, 'approuve');

  // Sans fiche active correspondante, un enseignant reste en attente et seule sa direction peut l'activer.
  const pendingTeacher = await makeJoin({ schoolId, role: 'teacher', email: 'pending.teacher@example.test',
    name: 'Enseignant à examiner', subject: 'Physique' });
  const pendingTeacherVerified = await verifyJoin(pendingTeacher);
  assert.equal(pendingTeacherVerified.json.joinPending, true);
  assert.equal(get('SELECT status FROM users WHERE id=?', pendingTeacher.account.id).status, 'en_attente');
  const teacherDeniedRequests = await call('GET', '/api/team/join-requests', undefined, schoolTeacher.sessionCookie);
  assert.equal(teacherDeniedRequests.status, 403, teacherDeniedRequests.raw);
  const teacherCannotApprove = await call('POST', `/api/team/join-requests/${pendingTeacher.result.json.requestId}/approve`, {
    staffRole: 'enseignant', subject: 'Physique',
  }, schoolTeacher.sessionCookie);
  assert.equal(teacherCannotApprove.status, 403, teacherCannotApprove.raw);
  const otherTeamRequests = await call('GET', '/api/team/join-requests', undefined, otherAdmin.sessionCookie);
  assert.equal(otherTeamRequests.status, 200, otherTeamRequests.raw);
  assert.equal(otherTeamRequests.json.items.length, 0, 'la direction d’une autre école ne doit pas voir ces demandes');
  const crossSchoolTeamApproval = await call('POST', `/api/team/join-requests/${pendingTeacher.result.json.requestId}/approve`, {
    staffRole: 'enseignant', subject: 'Physique',
  }, otherAdmin.sessionCookie);
  assert.equal(crossSchoolTeamApproval.status, 404, crossSchoolTeamApproval.raw);

  const wrongTeacherRole = await call('POST', `/api/team/join-requests/${pendingTeacher.result.json.requestId}/approve`, {
    staffRole: 'censeur', subject: 'Physique',
  }, demoAdmin.sessionCookie);
  assert.equal(wrongTeacherRole.status, 400, wrongTeacherRole.raw);
  const publicDirectionRole = await call('POST', `/api/team/join-requests/${pendingTeacher.result.json.requestId}/approve`, {
    staffRole: 'direction', subject: 'Physique',
  }, demoAdmin.sessionCookie);
  assert.equal(publicDirectionRole.status, 400, publicDirectionRole.raw);
  const teacherApproval = await call('POST', `/api/team/join-requests/${pendingTeacher.result.json.requestId}/approve`, {
    staffRole: 'enseignant', subject: 'Physique',
  }, demoAdmin.sessionCookie);
  assert.equal(teacherApproval.status, 200, teacherApproval.raw);
  const teacherApprovalMail = emailDeliveries.filter((message) => message.to === pendingTeacher.account.email
    && message.subject.startsWith('Votre accès à ')).at(-1);
  assert(teacherApprovalMail, 'l’approbation d’un enseignant envoie l’identifiant et la page de connexion');
  assert(teacherApprovalMail.text.includes(`Identifiant de connexion : ${pendingTeacher.account.email}`));
  assert(teacherApprovalMail.html.includes('/connexion'));
  assert(teacherApprovalMail.text.includes('Aucun mot de passe n’a été réinitialisé'));
  assert(!teacherApprovalMail.text.includes('JoinPass2026!'));
  assert.equal(teacherApproval.json.member.role, 'teacher');
  assert.equal(get('SELECT status FROM users WHERE id=?', pendingTeacher.account.id).status, 'actif');
  const createdTeacher = get('SELECT id,subject,user_id,employee_number FROM teachers WHERE user_id=?', pendingTeacher.account.id);
  assert(createdTeacher, 'une fiche enseignant doit être créée lors de l’approbation');
  assert.equal(createdTeacher.subject, 'Physique');
  assert.match(createdTeacher.employee_number, /^ENS-\d{4}-\d{3,}$/);
  assert.equal(get('SELECT status FROM school_join_requests WHERE user_id=?', pendingTeacher.account.id).status, 'approuve');

  // Les rôles de personnel sont choisis par la direction, pas par le formulaire public.
  const pendingStaff = await makeJoin({ schoolId, role: 'staff', email: 'pending.staff@example.test',
    name: 'Personnel à examiner', requestedTitle: 'Comptabilité' });
  assert.equal((await verifyJoin(pendingStaff)).json.joinPending, true);
  const staffApproval = await call('POST', `/api/team/join-requests/${pendingStaff.result.json.requestId}/approve`, {
    staffRole: 'comptable',
  }, demoAdmin.sessionCookie);
  assert.equal(staffApproval.status, 200, staffApproval.raw);
  assert.equal(staffApproval.json.member.role, 'staff');
  assert.equal(get('SELECT staff_role FROM users WHERE id=?', pendingStaff.account.id).staff_role, 'comptable');
  assert.equal(get('SELECT id FROM teachers WHERE user_id=?', pendingStaff.account.id), null,
    'un rôle de personnel ne doit pas créer une fiche enseignant');

  const rejectedStaff = await makeJoin({ schoolId, role: 'staff', email: 'rejected.staff@example.test',
    name: 'Personnel refusé', requestedTitle: 'Poste non confirmé' });
  assert.equal((await verifyJoin(rejectedStaff)).json.joinPending, true);
  const staffReject = await call('POST', `/api/team/join-requests/${rejectedStaff.result.json.requestId}/reject`, {
    note: 'Veuillez contacter la direction.',
  }, demoAdmin.sessionCookie);
  assert.equal(staffReject.status, 200, staffReject.raw);
  assert.equal(get('SELECT status FROM users WHERE id=?', rejectedStaff.account.id).status, 'suspendu');
  assert.equal(get('SELECT status FROM school_join_requests WHERE user_id=?', rejectedStaff.account.id).status, 'refuse');

  // L’approbation universitaire conserve le rôle enseignant spécialisé du catalogue institutionnel.
  const universityTeacher = await makeJoin({ schoolId: otherSchool.id, role: 'teacher', email: 'university.teacher@example.test',
    name: 'Enseignant universitaire', subject: 'Informatique' });
  assert.equal((await verifyJoin(universityTeacher)).json.joinPending, true);
  const universityRequests = await call('GET', '/api/team/join-requests', undefined, otherAdmin.sessionCookie);
  assert.equal(universityRequests.status, 200, universityRequests.raw);
  const researcherRole = universityRequests.json.roles.find((role) => role.id === 'enseignant_chercheur');
  assert.equal(researcherRole?.accountRole, 'teacher', 'le rôle universitaire doit rester un compte enseignant');
  const universityApproval = await call('POST', `/api/team/join-requests/${universityTeacher.result.json.requestId}/approve`, {
    staffRole: 'enseignant_chercheur', subject: 'Informatique',
  }, otherAdmin.sessionCookie);
  assert.equal(universityApproval.status, 200, universityApproval.raw);
  assert.equal(universityApproval.json.member.role, 'teacher');
  assert.equal(get('SELECT staff_role FROM users WHERE id=?', universityTeacher.account.id).staff_role, 'enseignant_chercheur');
  assert(get('SELECT id FROM teachers WHERE user_id=? AND school_id=?', universityTeacher.account.id, otherSchool.id));

  const refusedLogin = await call('POST', '/api/auth/login', { email: rejectedParent.account.email, password: 'JoinPass2026!' });
  assert.equal(refusedLogin.status, 403, refusedLogin.raw);
  assert.equal(cookieFrom(refusedLogin, 'sna_session'), null);
  const activeSchoolRequests = await call('GET', '/api/team/join-requests', undefined, demoAdmin.sessionCookie);
  assert.equal(activeSchoolRequests.status, 200, activeSchoolRequests.raw);
  assert.equal(activeSchoolRequests.json.items.length, 0, 'les demandes approuvées/refusées sortent de la file en attente');

  console.log('Rattachements : e-mail avant accès, auto-match même école, approbation parentale explicite, rôles équipe, refus et isolation inter-écoles validés.');
} finally {
  globalThis.fetch = actualFetch;
  if (appServer) await new Promise((resolve) => appServer.close(resolve));
  if (closeDatabase) closeDatabase();
  await new Promise((resolve) => relay.close(resolve));
  fs.rmSync(tempDir, { recursive: true, force: true });
}
