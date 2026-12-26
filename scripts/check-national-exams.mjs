/**
 * Contrôle des examens nationaux : droits d'écriture, isolement entre
 * établissements, publication et masquage des résultats côté public.
 * Lancer avec : node scripts/check-national-exams.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { fileURLToPath } from 'node:url';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-exams-'));
process.env.NODE_ENV = 'test';
process.env.SEED_DEMO = '0';
process.env.STUDENT_PORTAL_ENABLED = '0';
process.env.DB_FILE = path.join(temp, 'school-net.db');

const { migrate, run, get, all, closeDatabase } = await import('../server/db.js');
const { nationalExamRouter, publicNationalExamRouter, applyScheduledPublications, consultableNationalResultsOf, consultableResultPdfOf } = await import('../server/routes/national-exams.js');
const { partnerNationalExamRouter } = await import('../server/routes/partner-national-exams.js');

let failures = 0;
const checkAsync = async (label, fn) => {
  try { await fn(); console.log(`  ✔ ${label}`); }
  catch (error) { failures += 1; console.error(`  ✘ ${label}: ${error.message}`); }
};

const users = {
  manager: { id: 'pf-manager', role: 'admin', platformRole: 'manager', schoolId: null },
  owner: { id: 'pf-owner', role: 'admin', platformRole: 'owner', schoolId: null },
  support: { id: 'pf-support', role: 'admin', platformRole: 'support', schoolId: null },
  adminA: { id: 'admin-a', role: 'admin', schoolId: 'exam-a', tenantId: 'exam-a' },
  adminB: { id: 'admin-b', role: 'admin', schoolId: 'exam-b', tenantId: 'exam-b' },
  teacherA: { id: 'teacher-a', role: 'teacher', schoolId: 'exam-a', tenantId: 'exam-a' },
};

let server;
try {
  migrate();
  const ts = '2026-06-01T12:00:00.000Z';
  for (const id of ['exam-a', 'exam-b']) {
    run(`INSERT INTO tenants (id, name, kind, institution_type, country, country_code, currency, status, plan, seats, created_at, updated_at)
         VALUES (?, ?, 'ecole', 'ecole', 'Congo', 'CG', 'XAF', 'actif', 'pro', 100, ?, ?)`, id, `École ${id}`, ts, ts);
  }
  run(`INSERT INTO classes (id, name, level, capacity, created_at, updated_at, school_id) VALUES ('exam-cl-a', 'Terminale A', 'Terminale', 40, ?, ?, 'exam-a')`, ts, ts);
  const makeStudent = (id, schoolId, matricule, first) => run(
    `INSERT INTO students (id, matricule, first_name, last_name, gender, class_id, status, student_type, created_at, updated_at, school_id)
     VALUES (?, ?, ?, 'Test', 'F', ?, 'actif', 'eleve', ?, ?, ?)`,
    id, matricule, first, schoolId === 'exam-a' ? 'exam-cl-a' : null, ts, ts, schoolId);
  makeStudent('exam-s1', 'exam-a', 'BAC-A-001', 'Awa');
  makeStudent('exam-s2', 'exam-a', 'BAC-A-002', 'Brice');
  makeStudent('exam-s3', 'exam-b', 'BAC-B-001', 'Chantal');
  run(`INSERT INTO classes (id, name, level, capacity, created_at, updated_at, school_id) VALUES ('exam-cl-a2', 'Première C', 'Première', 40, ?, ?, 'exam-a')`, ts, ts);
  run(`INSERT INTO students (id, matricule, first_name, last_name, gender, class_id, status, student_type, created_at, updated_at, school_id)
       VALUES ('exam-s4', 'BAC-A-003', 'Dorcas', 'Test', 'F', 'exam-cl-a2', 'actif', 'eleve', ?, ?, 'exam-a')`, ts, ts);

  run(`INSERT INTO tenants (id, name, kind, institution_type, country, country_code, currency, status, plan, seats, created_at, updated_at)
       VALUES ('exam-c', 'École exam-c', 'ecole', 'ecole', 'Côte d’Ivoire', 'CI', 'XOF', 'actif', 'pro', 100, ?, ?)`, ts, ts);
  run(`INSERT INTO students (id, matricule, first_name, last_name, gender, class_id, status, student_type, created_at, updated_at, school_id)
       VALUES ('exam-s5', 'BAC-C-001', 'Esther', 'Test', 'F', NULL, 'actif', 'eleve', ?, ?, 'exam-c')`, ts, ts);
  run(`INSERT INTO students (id, matricule, first_name, last_name, gender, class_id, status, student_type, created_at, updated_at, school_id)
       VALUES ('exam-s6', 'BAC-A-004', 'Emile', 'Test', 'M', 'exam-cl-a', 'actif', 'eleve', ?, ?, 'exam-a')`, ts, ts);

  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    const key = req.get('x-test-user');
    if (key && users[key]) req.user = users[key];
    next();
  });
  app.use('/api/national-exams', nationalExamRouter);
  app.use('/api/public/national-exams', publicNationalExamRouter);
  app.use('/api/partner/national-exams', partnerNationalExamRouter);
  app.use((error, req, res, next) => res.status(error.status ?? 500).json({ error: error.message }));
  server = await new Promise((resolve) => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, user = null, body = undefined) => {
    const res = await fetch(base + url, {
      method, headers: { 'content-type': 'application/json', ...(user ? { 'x-test-user': user } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };

  let sessionId;
  let partnerKey = null;
  let partnerKeyId = null;
  await checkAsync('only platform owner or manager opens a session', async () => {
    const denied = await call('POST', '/api/national-exams/sessions', 'adminA', { countryCode: 'CG', examName: 'Baccalauréat', examYear: 2027 });
    assert.equal(denied.status, 403);
    const support = await call('POST', '/api/national-exams/sessions', 'support', { countryCode: 'CG', examName: 'Baccalauréat', examYear: 2027 });
    assert.equal(support.status, 403);
    const ok = await call('POST', '/api/national-exams/sessions', 'manager', { countryCode: 'cg', examName: 'Baccalauréat', examYear: 2027 });
    assert.equal(ok.status, 201, JSON.stringify(ok.json));
    assert.equal(ok.json.session.status, 'inscriptions');
    sessionId = ok.json.session.id;
    const dup = await call('POST', '/api/national-exams/sessions', 'manager', { countryCode: 'CG', examName: 'Baccalauréat', examYear: 2027 });
    assert.equal(dup.status, 409);
  });

  let codeA1;
  await checkAsync('school registers its own student by matricule and receives a candidate code', async () => {
    const ok = await call('POST', `/api/national-exams/sessions/${sessionId}/candidates`, 'adminA', { matricule: 'BAC-A-001' });
    assert.equal(ok.status, 201, JSON.stringify(ok.json));
    assert.match(ok.json.candidate.candidateCode, /^EXCG27-\d{6}$/);
    codeA1 = ok.json.candidate.candidateCode;
    const again = await call('POST', `/api/national-exams/sessions/${sessionId}/candidates`, 'adminA', { matricule: 'BAC-A-001' });
    assert.equal(again.status, 409);
  });

  await checkAsync('a school cannot register another school’s student or a teacher', async () => {
    const other = await call('POST', `/api/national-exams/sessions/${sessionId}/candidates`, 'adminA', { matricule: 'BAC-B-001' });
    assert.equal(other.status, 404);
    const teacher = await call('POST', `/api/national-exams/sessions/${sessionId}/candidates`, 'teacherA', { matricule: 'BAC-A-002' });
    assert.equal(teacher.status, 403);
  });

  await checkAsync('platform manager can register a candidate for a chosen school', async () => {
    const ok = await call('POST', `/api/national-exams/sessions/${sessionId}/candidates`, 'manager', { matricule: 'BAC-B-001', schoolId: 'exam-b' });
    assert.equal(ok.status, 201, JSON.stringify(ok.json));
  });

  await checkAsync('levels of a school list its active students, sorted by level, with registrations', async () => {
    const denied = await call('GET', '/api/national-exams/schools/exam-a/levels', 'adminA');
    assert.equal(denied.status, 403);
    const view = await call('GET', `/api/national-exams/schools/exam-a/levels?sessionId=${sessionId}`, 'manager');
    assert.equal(view.status, 200, JSON.stringify(view.json));
    assert.deepEqual(view.json.levels.map((group) => group.level), ['Terminale', 'Première']);
    const awa = view.json.levels[0].students.find((student) => student.matricule === 'BAC-A-001');
    assert.equal(awa.candidateCode, codeA1);
    const dorcas = view.json.levels[1].students.find((student) => student.matricule === 'BAC-A-003');
    assert.equal(dorcas.candidateCode, null);
    const missing = await call('GET', '/api/national-exams/schools/unknown/levels', 'manager');
    assert.equal(missing.status, 404);
  });

  await checkAsync('bulk registration from the levels list registers the selection only', async () => {
    const denied = await call('POST', `/api/national-exams/sessions/${sessionId}/candidates/bulk`, 'adminA', { schoolId: 'exam-a', studentIds: ['exam-s4'] });
    assert.equal(denied.status, 403);
    const empty = await call('POST', `/api/national-exams/sessions/${sessionId}/candidates/bulk`, 'manager', { schoolId: 'exam-a', studentIds: [] });
    assert.equal(empty.status, 400);
    const done = await call('POST', `/api/national-exams/sessions/${sessionId}/candidates/bulk`, 'manager', {
      schoolId: 'exam-a', studentIds: ['exam-s4', 'exam-s1', 'exam-s3', 'exam-s4'],
    });
    assert.equal(done.status, 201, JSON.stringify(done.json));
    assert.equal(done.json.created.length, 1);
    assert.match(done.json.created[0].candidateCode, /^EXCG27-\d{6}$/);
    assert.equal(done.json.skipped.length, 2);
    const reasons = done.json.skipped.map((entry) => entry.studentId).sort();
    assert.deepEqual(reasons, ['exam-s1', 'exam-s3']);
    const list = await call('GET', `/api/national-exams/sessions/${sessionId}/candidates`, 'manager');
    assert.equal(list.json.candidates.filter((row) => row.matricule === 'BAC-A-003').length, 1);
  });

  await checkAsync('the country pool lists levels and the students of the chosen level, across the country’s schools', async () => {
    const denied = await call('GET', `/api/national-exams/sessions/${sessionId}/pool`, 'adminA');
    assert.equal(denied.status, 403);
    const pool = await call('GET', `/api/national-exams/sessions/${sessionId}/pool?level=Terminale`, 'manager');
    assert.equal(pool.status, 200, JSON.stringify(pool.json));
    assert.equal(pool.json.suggestedLevel, 'Terminale');
    assert.ok(pool.json.levels.some((entry) => entry.level === 'Terminale'));
    assert.ok(pool.json.schools.some((school) => school.id === 'exam-a'));
    const names = pool.json.students.map((student) => student.matricule);
    assert.ok(names.includes('BAC-A-001'));
    assert.ok(!names.includes('BAC-C-001'), 'a student of another country is not in the pool');
    const awa = pool.json.students.find((student) => student.matricule === 'BAC-A-001');
    assert.equal(awa.candidateCode, codeA1);
    const other = await call('GET', `/api/national-exams/sessions/${sessionId}/pool?level=CM2`, 'manager');
    assert.equal(other.json.students.length, 0);
  });

  await checkAsync('matricule search shows the student and whether the country matches the exam', async () => {
    const denied = await call('GET', '/api/national-exams/students/lookup?matricule=BAC-A-001', 'adminA');
    assert.equal(denied.status, 403);
    const found = await call('GET', `/api/national-exams/students/lookup?matricule=BAC-A-001&sessionId=${sessionId}`, 'manager');
    assert.equal(found.status, 200, JSON.stringify(found.json));
    assert.equal(found.json.student.name, 'Awa Test');
    assert.equal(found.json.student.schoolName, 'École exam-a');
    assert.equal(found.json.countryMatches, true);
    assert.equal(found.json.candidateCode, codeA1);
    const foreign = await call('GET', `/api/national-exams/students/lookup?matricule=BAC-C-001&sessionId=${sessionId}`, 'manager');
    assert.equal(foreign.json.countryMatches, false);
    const unknown = await call('GET', '/api/national-exams/students/lookup?matricule=NOPE-000', 'manager');
    assert.equal(unknown.status, 404);
  });

  await checkAsync('import of a matricule list registers the known students and reports the others', async () => {
    const denied = await call('POST', `/api/national-exams/sessions/${sessionId}/candidates/import`, 'adminA', { matricules: ['BAC-A-004'] });
    assert.equal(denied.status, 403);
    const result = await call('POST', `/api/national-exams/sessions/${sessionId}/candidates/import`, 'manager', {
      matricules: ['BAC-A-004', 'BAC-C-001', 'NOPE-000', 'BAC-A-004', 'BAC-A-003'],
    });
    assert.equal(result.status, 201, JSON.stringify(result.json));
    assert.equal(result.json.created.length, 1);
    assert.equal(result.json.created[0].matricule, 'BAC-A-004');
    assert.match(result.json.created[0].candidateCode, /^EXCG27-\d{6}$/);
    const reasons = Object.fromEntries(result.json.skipped.map((entry) => [entry.matricule, entry.reason]));
    assert.equal(reasons['BAC-C-001'], 'Établissement d’un autre pays que l’examen.');
    assert.equal(reasons['NOPE-000'], 'Élève introuvable.');
    assert.equal(reasons['BAC-A-003'], 'Déjà inscrit à cette session.');
    assert.equal(result.json.skipped.length, 3);
  });

  let codeA2;
  await checkAsync('results are entered by code, rejected for unknown codes, and decided against the passing average', async () => {
    const add = await call('POST', `/api/national-exams/sessions/${sessionId}/candidates`, 'adminA', { matricule: 'BAC-A-002' });
    codeA2 = add.json.candidate.candidateCode;
    const bad = await call('PUT', `/api/national-exams/sessions/${sessionId}/results`, 'manager', { results: [{ candidateCode: 'EXCG27-999999', average: 12 }] });
    assert.equal(bad.status, 400);
    const ok = await call('PUT', `/api/national-exams/sessions/${sessionId}/results`, 'manager', {
      results: [{ candidateCode: codeA1, average: 13.5 }, { candidateCode: codeA2, average: 8 }],
    });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.equal(get('SELECT decision FROM national_exam_results r JOIN national_exam_candidates c ON c.id = r.candidate_id WHERE c.candidate_code = ?', codeA2).decision, 'ajourne');
  });

  await checkAsync('public results stay unavailable until the session is published', async () => {
    const hidden = await call('POST', '/api/public/national-exams/results', null, { sessionId, candidateCode: codeA1, matricule: 'BAC-A-001' });
    assert.equal(hidden.status, 404);
    assert.equal(hidden.json.error, 'Résultats indisponibles pour le moment.');
    const empty = await call('GET', '/api/public/national-exams/countries');
    // Une session neuve est « en attente » : annoncée dans la liste, mais jamais consultable.
    assert.equal(empty.json.countries.length, 1);
    const refused = await call('PATCH', `/api/national-exams/sessions/${sessionId}/status`, 'manager', { status: 'publiee' });
    assert.equal(refused.status, 200);
  });

  await checkAsync('publication shows the result to the right candidate only', async () => {
    const activate = await call('PATCH', `/api/national-exams/sessions/${sessionId}/availability`, 'manager', { availability: 'active' });
    assert.equal(activate.status, 200);
    const shown = await call('POST', '/api/public/national-exams/results', null, { sessionId, candidateCode: codeA1, matricule: 'BAC-A-001' });
    assert.equal(shown.status, 200, JSON.stringify(shown.json));
    assert.equal(shown.json.result.average, 13.5);
    assert.equal(shown.json.result.mention, 'Assez bien');
    assert.equal(shown.json.result.decision, 'admis');
    const wrongMatricule = await call('POST', '/api/public/national-exams/results', null, { sessionId, candidateCode: codeA1, matricule: 'BAC-A-002' });
    assert.equal(wrongMatricule.status, 404);
    assert.equal(wrongMatricule.json.error, 'Résultats indisponibles pour le moment.');
    const countries = await call('GET', '/api/public/national-exams/countries');
    assert.equal(countries.json.countries[0].code, 'CG');
    const sessions = await call('GET', '/api/public/national-exams/sessions?country=CG');
    assert.equal(sessions.json.sessions.length, 1);
    const unknown = await call('GET', '/api/public/national-exams/sessions?country=ZZ');
    assert.equal(unknown.status, 400);
  });

  await checkAsync('partner keys need a written agreement, are stored hashed, and are only created by the owner', async () => {
    const byManager = await call('POST', '/api/national-exams/partner-keys', 'manager', { name: 'Partenaire test', organisation: 'Opérateur test', agreementRef: 'ACC-001', agreementDate: '2026-12-01' });
    assert.equal(byManager.status, 403);
    const noAgreement = await call('POST', '/api/national-exams/partner-keys', 'owner', { name: 'Partenaire test', organisation: 'Opérateur test', agreementRef: '', agreementDate: '2026-12-01' });
    assert.equal(noAgreement.status, 400);
    const badDate = await call('POST', '/api/national-exams/partner-keys', 'owner', { name: 'Partenaire test', organisation: 'Opérateur test', agreementRef: 'ACC-001', agreementDate: '01/12/2026' });
    assert.equal(badDate.status, 400);
    const made = await call('POST', '/api/national-exams/partner-keys', 'owner', { name: 'Partenaire test', organisation: 'Opérateur test', agreementRef: 'ACC-001', agreementDate: '2026-12-01' });
    assert.equal(made.status, 201, JSON.stringify(made.json));
    assert.match(made.json.key, /^snapk_/);
    partnerKey = made.json.key;
    partnerKeyId = made.json.record.id;
    assert.equal(made.json.record.agreementRef, 'ACC-001');
    const stored = get('SELECT key_hash FROM partner_api_keys WHERE id = ?', partnerKeyId);
    const { createHash } = await import('node:crypto');
    assert.equal(stored.key_hash, createHash('sha256').update(partnerKey).digest('hex'));
    assert.notEqual(stored.key_hash, partnerKey);
    const listed = await call('GET', '/api/national-exams/partner-keys', 'owner');
    assert.equal(listed.status, 200);
    assert.ok(!JSON.stringify(listed.json).includes(partnerKey), 'the full key is never listed again');
  });

  await checkAsync('partner API answers only with a valid key and the published result', async () => {
    const callKey = async (method, url, key, body) => {
      const res = await fetch(base + url, {
        method, headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, json: await res.json().catch(() => ({})) };
    };
    const anonymous = await callKey('GET', '/api/partner/national-exams/sessions?country=CG', null);
    assert.equal(anonymous.status, 401);
    const wrong = await callKey('GET', '/api/partner/national-exams/sessions?country=CG', 'snapk_inconnue');
    assert.equal(wrong.status, 401);
    const sessionsOk = await callKey('GET', '/api/partner/national-exams/sessions?country=CG', partnerKey);
    assert.equal(sessionsOk.status, 200, JSON.stringify(sessionsOk.json));
    assert.ok(sessionsOk.json.sessions.some((item) => item.examName === 'Baccalauréat'));
    const result = await callKey('POST', '/api/partner/national-exams/results', partnerKey, { sessionId, candidateCode: codeA1, matricule: 'BAC-A-001' });
    assert.equal(result.status, 200, JSON.stringify(result.json));
    assert.equal(result.json.result.average, 13.5);
    const hidden = await callKey('POST', '/api/partner/national-exams/results', partnerKey, { sessionId, candidateCode: codeA1, matricule: 'BAC-A-002' });
    assert.equal(hidden.status, 404);
  });

  await checkAsync('partner calls are logged without personal data, and a revoked key is refused', async () => {
    const calls = await call('GET', `/api/national-exams/partner-keys/${partnerKeyId}/calls`, 'owner');
    assert.equal(calls.status, 200);
    const paths = calls.json.calls.map((row) => `${row.method} ${row.path} ${row.status}`);
    assert.ok(paths.includes('POST /api/partner/national-exams/results 200'), paths.join(' | '));
    assert.ok(paths.includes('GET /api/partner/national-exams/sessions 401') === false, 'unauthenticated calls carry no key and are not logged');
    const dump = JSON.stringify(calls.json);
    assert.ok(!dump.includes('BAC-A-001') && !dump.includes(codeA1), 'the journal keeps no matricule or candidate code');
    const deniedRevoke = await call('POST', `/api/national-exams/partner-keys/${partnerKeyId}/revoke`, 'manager', { reason: 'Test de révocation' });
    assert.equal(deniedRevoke.status, 403);
    const shortReason = await call('POST', `/api/national-exams/partner-keys/${partnerKeyId}/revoke`, 'owner', { reason: 'abc' });
    assert.equal(shortReason.status, 400);
    const revoked = await call('POST', `/api/national-exams/partner-keys/${partnerKeyId}/revoke`, 'owner', { reason: 'Fin du test d’intégration' });
    assert.equal(revoked.status, 200);
    const again = await call('POST', `/api/national-exams/partner-keys/${partnerKeyId}/revoke`, 'owner', { reason: 'Fin du test d’intégration' });
    assert.equal(again.status, 409);
    const after = await fetch(base + '/api/partner/national-exams/sessions?country=CG', { headers: { authorization: `Bearer ${partnerKey}` } });
    assert.equal(after.status, 401);
  });

  await checkAsync('a published session is read-only and the school sees its own results', async () => {
    const locked = await call('PUT', `/api/national-exams/sessions/${sessionId}/results`, 'manager', { results: [{ candidateCode: codeA1, average: 15 }] });
    assert.equal(locked.status, 409);
    const list = await call('GET', `/api/national-exams/sessions/${sessionId}/candidates`, 'adminA');
    assert.equal(list.status, 200);
    assert.equal(list.json.candidates.length, 4); // BAC-A-001, BAC-A-002, BAC-A-003 (groupée) et BAC-A-004 (import)
    assert.ok(list.json.candidates.every((row) => row.schoolId === 'exam-a'), 'pas de candidat d’un autre établissement');
    assert.equal(list.json.candidates.find((row) => row.candidateCode === codeA1).average, 13.5);
    const otherSchool = await call('DELETE', `/api/national-exams/sessions/${sessionId}/candidates/${list.json.candidates[0].id}`, 'adminB');
    assert.equal(otherSchool.status, 403);
  });

  await checkAsync('unpublishing reopens the results and the session cannot be published without results', async () => {
    const back = await call('PATCH', `/api/national-exams/sessions/${sessionId}/status`, 'manager', { status: 'fermee' });
    assert.equal(back.status, 200);
    const hiddenAgain = await call('POST', '/api/public/national-exams/results', null, { sessionId, candidateCode: codeA1, matricule: 'BAC-A-001' });
    assert.equal(hiddenAgain.status, 404);
    const edit = await call('PUT', `/api/national-exams/sessions/${sessionId}/results`, 'manager', { results: [{ candidateCode: codeA1, average: 15 }] });
    assert.equal(edit.status, 200);
    const other = await call('POST', '/api/national-exams/sessions', 'manager', { countryCode: 'BJ', examName: 'BEPC', examYear: 2027 });
    const emptyPublish = await call('PATCH', `/api/national-exams/sessions/${other.json.session.id}/status`, 'manager', { status: 'publiee' });
    assert.equal(emptyPublish.status, 409);
  });

  await checkAsync('availability controls what the public sees', async () => {
    const off = await call('PATCH', `/api/national-exams/sessions/${sessionId}/availability`, 'manager', { availability: 'desactivee' });
    assert.equal(off.status, 200);
    const hiddenOff = await call('POST', '/api/public/national-exams/results', null, { sessionId, candidateCode: codeA1, matricule: 'BAC-A-001' });
    assert.equal(hiddenOff.status, 404);
    const listOff = await call('GET', '/api/public/national-exams/sessions?country=CG');
    assert.equal(listOff.json.sessions.length, 0);

    const wait = await call('PATCH', `/api/national-exams/sessions/${sessionId}/availability`, 'manager', { availability: 'attente' });
    assert.equal(wait.status, 200);
    const listWait = await call('GET', '/api/public/national-exams/sessions?country=CG');
    assert.equal(listWait.json.sessions[0].consultable, false);
    const hiddenWait = await call('POST', '/api/public/national-exams/results', null, { sessionId, candidateCode: codeA1, matricule: 'BAC-A-001' });
    assert.equal(hiddenWait.status, 404);

    const back = await call('PATCH', `/api/national-exams/sessions/${sessionId}/availability`, 'manager', { availability: 'active' });
    assert.equal(back.status, 200);
    const listBack = await call('GET', '/api/public/national-exams/sessions?country=CG');
    assert.equal(listBack.json.sessions[0].consultable, false); // session retirée de la publication plus haut
    const denied = await call('PATCH', `/api/national-exams/sessions/${sessionId}/availability`, 'support', { availability: 'desactivee' });
    assert.equal(denied.status, 403);
    const invalid = await call('PATCH', `/api/national-exams/sessions/${sessionId}/availability`, 'manager', { availability: 'peut-etre' });
    assert.equal(invalid.status, 400);
  });

  await checkAsync('the candidate list keeps results for platform managers', async () => {
    const list = await call('GET', `/api/national-exams/sessions/${sessionId}/candidates`, 'manager');
    assert.equal(list.status, 200);
    assert.equal(list.json.candidates.find((row) => row.candidateCode === codeA1).average, 15);
    const support = await call('GET', `/api/national-exams/sessions/${sessionId}/candidates`, 'support');
    assert.equal(support.status, 403);
  });

  await checkAsync('public lookup shows the student at once and the result only once published', async () => {
    const open = await call('PATCH', `/api/national-exams/sessions/${sessionId}/availability`, 'manager', { availability: 'active' });
    assert.equal(open.status, 200);
    const unpublished = await call('PATCH', `/api/national-exams/sessions/${sessionId}/status`, 'manager', { status: 'fermee' });
    assert.equal(unpublished.status, 200, JSON.stringify(unpublished.json));
    const before = await call('POST', '/api/public/national-exams/lookup', null, { sessionId, candidateCode: codeA1, matricule: 'BAC-A-001' });
    assert.equal(before.status, 200, JSON.stringify(before.json));
    assert.equal(before.json.published, false);
    assert.equal(before.json.result, null);
    assert.equal(typeof before.json.student.candidateName, 'string');
    assert.equal(before.json.student.examName, 'Baccalauréat');
    const wrong = await call('POST', '/api/public/national-exams/lookup', null, { sessionId, candidateCode: codeA1, matricule: 'BAC-A-002' });
    assert.equal(wrong.status, 404);
    assert.equal(wrong.json.error, 'Aucun candidat ne correspond à ces identifiants.');
    const published = await call('PATCH', `/api/national-exams/sessions/${sessionId}/status`, 'manager', { status: 'publiee' });
    assert.equal(published.status, 200, JSON.stringify(published.json));
    const after = await call('POST', '/api/public/national-exams/lookup', null, { sessionId, candidateCode: codeA1, matricule: 'BAC-A-001' });
    assert.equal(after.json.published, true);
    assert.equal(typeof after.json.result.average, 'number');
    const off = await call('PATCH', `/api/national-exams/sessions/${sessionId}/availability`, 'manager', { availability: 'desactivee' });
    assert.equal(off.status, 200);
    const gone = await call('POST', '/api/public/national-exams/lookup', null, { sessionId, candidateCode: codeA1, matricule: 'BAC-A-001' });
    assert.equal(gone.status, 404);
  });

  await checkAsync('publishing from open registrations makes results visible at once; a student without a result is reported as not entered', async () => {
    const reopen = await call('PATCH', `/api/national-exams/sessions/${sessionId}/status`, 'manager', { status: 'inscriptions' });
    assert.equal(reopen.status, 200);
    const list = await call('GET', `/api/national-exams/sessions/${sessionId}/candidates`, 'manager');
    const noResult = list.json.candidates.find((row) => row.matricule === 'BAC-A-004');
    assert.ok(noResult, 'BAC-A-004 is registered');
    const published = await call('PATCH', `/api/national-exams/sessions/${sessionId}/status`, 'manager', { status: 'publiee' });
    assert.equal(published.status, 200, JSON.stringify(published.json));
    assert.equal(published.json.session.availability, 'active');
    const visible = await call('GET', '/api/public/national-exams/sessions?country=CG');
    assert.equal(visible.json.sessions[0].consultable, true);
    const shown = await call('POST', '/api/public/national-exams/lookup', null, { sessionId, candidateCode: codeA1, matricule: 'BAC-A-001' });
    assert.equal(shown.json.published, true);
    assert.equal(shown.json.result.average, 15);
    const pending = await call('POST', '/api/public/national-exams/lookup', null, { sessionId, candidateCode: noResult.candidateCode, matricule: 'BAC-A-004' });
    assert.equal(pending.status, 200);
    assert.equal(pending.json.published, false);
    assert.equal(pending.json.reason, 'saisie');
    const withdrawn = await call('PATCH', `/api/national-exams/sessions/${sessionId}/status`, 'manager', { status: 'fermee' });
    assert.equal(withdrawn.status, 200);
    const hidden = await call('POST', '/api/public/national-exams/lookup', null, { sessionId, candidateCode: codeA1, matricule: 'BAC-A-001' });
    assert.equal(hidden.json.reason, 'publication');
  });

  await checkAsync('scheduled publication is validated, can be cancelled, and applies once at its time', async () => {
    const reopen = await call('PATCH', `/api/national-exams/sessions/${sessionId}/availability`, 'manager', { availability: 'active' });
    assert.equal(reopen.status, 200);
    const status = await call('PATCH', `/api/national-exams/sessions/${sessionId}/status`, 'manager', { status: 'fermee' });
    assert.equal(status.status, 200);
    const soon = new Date(Date.now() + 30_000).toISOString();
    const tooSoon = await call('PATCH', `/api/national-exams/sessions/${sessionId}/schedule`, 'manager', { publishAt: soon });
    assert.equal(tooSoon.status, 400);
    const tooFar = await call('PATCH', `/api/national-exams/sessions/${sessionId}/schedule`, 'manager', { publishAt: new Date(Date.now() + 400 * 86_400_000).toISOString() });
    assert.equal(tooFar.status, 400);
    const bad = await call('PATCH', `/api/national-exams/sessions/${sessionId}/schedule`, 'manager', { publishAt: 'demain matin' });
    assert.equal(bad.status, 400);
    const denied = await call('PATCH', `/api/national-exams/sessions/${sessionId}/schedule`, 'support', { publishAt: new Date(Date.now() + 5 * 3600e3).toISOString() });
    assert.equal(denied.status, 403);
    const at = new Date(Date.now() + 5 * 3600e3).toISOString();
    const set = await call('PATCH', `/api/national-exams/sessions/${sessionId}/schedule`, 'manager', { publishAt: at });
    assert.equal(set.status, 200, JSON.stringify(set.json));
    assert.equal(set.json.session.publishAt, at);
    assert.equal(set.json.session.publishApplied, false);
    const listed = await call('GET', '/api/public/national-exams/sessions?country=CG');
    assert.equal(listed.json.sessions[0].publishAt, at);
    assert.ok(listed.json.serverNow);
    const beforeTime = await call('POST', '/api/public/national-exams/lookup', null, { sessionId, candidateCode: codeA1, matricule: 'BAC-A-001' });
    assert.equal(beforeTime.json.published, false);
    assert.equal(beforeTime.json.reason, 'publication');
    // Le moment venu, la publication s'applique seule (on avance l'horloge de la fonction, pas le serveur).
    applyScheduledPublications(new Date(Date.now() + 6 * 3600e3).toISOString());
    const atTime = await call('POST', '/api/public/national-exams/lookup', null, { sessionId, candidateCode: codeA1, matricule: 'BAC-A-001' });
    assert.equal(atTime.json.published, true);
    const admin = await call('GET', '/api/national-exams/sessions', 'manager');
    const row = admin.json.sessions.find((item) => item.id === sessionId);
    assert.equal(row.status, 'publiee');
    assert.equal(row.availability, 'active');
    assert.equal(row.publishApplied, true);
    assert.equal(row.hasResults, true);
    const late = await call('PATCH', `/api/national-exams/sessions/${sessionId}/schedule`, 'manager', { publishAt: new Date(Date.now() + 5 * 3600e3).toISOString() });
    assert.equal(late.status, 409);
    // Désactivation manuelle après publication : elle tient, la programmation déjà appliquée n'est jamais rejouée.
    const off = await call('PATCH', `/api/national-exams/sessions/${sessionId}/availability`, 'manager', { availability: 'desactivee' });
    assert.equal(off.status, 200);
    applyScheduledPublications(new Date(Date.now() + 48 * 3600e3).toISOString());
    const stillOff = await call('POST', '/api/public/national-exams/lookup', null, { sessionId, candidateCode: codeA1, matricule: 'BAC-A-001' });
    assert.equal(stillOff.status, 404);
    // Annulation d'une programmation en attente.
    const reset = await call('PATCH', `/api/national-exams/sessions/${sessionId}/status`, 'manager', { status: 'fermee' });
    assert.equal(reset.status, 200);
    const again = await call('PATCH', `/api/national-exams/sessions/${sessionId}/schedule`, 'manager', { publishAt: new Date(Date.now() + 5 * 3600e3).toISOString() });
    assert.equal(again.status, 200, JSON.stringify(again.json));
    const cancelled = await call('PATCH', `/api/national-exams/sessions/${sessionId}/schedule`, 'manager', { publishAt: null });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.json.session.publishAt, null);
    const back = await call('PATCH', `/api/national-exams/sessions/${sessionId}/schedule`, 'manager', { publishAt: new Date(Date.now() + 5 * 3600e3).toISOString() });
    assert.equal(back.status, 200);
    const disabling = await call('PATCH', `/api/national-exams/sessions/${sessionId}/availability`, 'manager', { availability: 'attente' });
    assert.equal(disabling.status, 200);
    const cleared = await call('GET', '/api/national-exams/sessions', 'manager');
    assert.equal(cleared.json.sessions.find((item) => item.id === sessionId).publishAt, null, 'mettre en attente annule la programmation');
  });

  await checkAsync('the end of consultation is validated, deactivates the exam at its time, and blocks reactivation until changed', async () => {
    const reset = await call('PATCH', `/api/national-exams/sessions/${sessionId}/status`, 'manager', { status: 'fermee' });
    assert.equal(reset.status, 200);
    const past = await call('PATCH', `/api/national-exams/sessions/${sessionId}/end`, 'manager', { endAt: new Date(Date.now() - 3600e3).toISOString() });
    assert.equal(past.status, 400);
    const bad = await call('PATCH', `/api/national-exams/sessions/${sessionId}/end`, 'manager', { endAt: 'bientôt' });
    assert.equal(bad.status, 400);
    const denied = await call('PATCH', `/api/national-exams/sessions/${sessionId}/end`, 'support', { endAt: new Date(Date.now() + 5 * 3600e3).toISOString() });
    assert.equal(denied.status, 403);
    const endAt = new Date(Date.now() + 2 * 3600e3).toISOString();
    const set = await call('PATCH', `/api/national-exams/sessions/${sessionId}/end`, 'manager', { endAt });
    assert.equal(set.status, 200, JSON.stringify(set.json));
    assert.equal(set.json.session.endAt, endAt);
    const schedPast = await call('PATCH', `/api/national-exams/sessions/${sessionId}/schedule`, 'manager', { publishAt: new Date(Date.now() + 3 * 3600e3).toISOString() });
    assert.equal(schedPast.status, 400, 'la publication programmée doit précéder la fin');
    const on = await call('PATCH', `/api/national-exams/sessions/${sessionId}/availability`, 'manager', { availability: 'active' });
    assert.equal(on.status, 200);
    const published = await call('PATCH', `/api/national-exams/sessions/${sessionId}/status`, 'manager', { status: 'publiee' });
    assert.equal(published.status, 200, JSON.stringify(published.json));
    const open = await call('POST', '/api/public/national-exams/lookup', null, { sessionId, candidateCode: codeA1, matricule: 'BAC-A-001' });
    assert.equal(open.status, 200, JSON.stringify(open.json));
    const listedOpen = await call('GET', '/api/public/national-exams/sessions?country=CG');
    assert.equal(listedOpen.json.sessions[0].consultable, true);
    assert.equal(listedOpen.json.sessions[0].endAt, endAt);
    // À l'échéance (horloge de la fonction avancée), l'examen se désactive seul.
    applyScheduledPublications(new Date(Date.now() + 3 * 3600e3).toISOString());
    const closed = await call('POST', '/api/public/national-exams/lookup', null, { sessionId, candidateCode: codeA1, matricule: 'BAC-A-001' });
    assert.equal(closed.status, 404);
    const adminRow = (await call('GET', '/api/national-exams/sessions', 'manager')).json.sessions.find((item) => item.id === sessionId);
    assert.equal(adminRow.availability, 'desactivee');
    assert.equal(adminRow.endAt, endAt);
    // Réactivation refusée tant que la fin n'est pas modifiée (l'échéance est ramenée dans le passé réel).
    run('UPDATE national_exam_sessions SET end_at = ? WHERE id = ?', new Date(Date.now() - 60_000).toISOString(), sessionId);
    const reopenPast = await call('PATCH', `/api/national-exams/sessions/${sessionId}/availability`, 'manager', { availability: 'active' });
    assert.equal(reopenPast.status, 400);
    // Fin effacée : l'examen peut être réactivé.
    const cleared = await call('PATCH', `/api/national-exams/sessions/${sessionId}/end`, 'manager', { endAt: null });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.json.session.endAt, null);
    const reopen2 = await call('PATCH', `/api/national-exams/sessions/${sessionId}/availability`, 'manager', { availability: 'active' });
    assert.equal(reopen2.status, 200, JSON.stringify(reopen2.json));
    const back = await call('POST', '/api/public/national-exams/lookup', null, { sessionId, candidateCode: codeA1, matricule: 'BAC-A-001' });
    assert.equal(back.status, 200);
    // Retour à un état neutre pour les contrôles suivants.
    const off = await call('PATCH', `/api/national-exams/sessions/${sessionId}/availability`, 'manager', { availability: 'attente' });
    assert.equal(off.status, 200);
  });

  await checkAsync('each published result keeps a PDF, consultable by its student only while the exam is open', async () => {
    const on = await call('PATCH', `/api/national-exams/sessions/${sessionId}/availability`, 'manager', { availability: 'active' });
    assert.equal(on.status, 200);
    const pub = await call('PATCH', `/api/national-exams/sessions/${sessionId}/status`, 'manager', { status: 'publiee' });
    assert.equal(pub.status, 200, JSON.stringify(pub.json));
    const listed = (await call('GET', '/api/national-exams/sessions', 'manager')).json.sessions.find((item) => item.id === sessionId);
    assert.ok(listed.resultPdfCount >= 1, 'un relevé PDF par résultat publié');
    const candidate = get('SELECT c.id, c.student_id AS studentId, c.school_id AS schoolId FROM national_exam_candidates c JOIN national_exam_results r ON r.candidate_id = c.id WHERE c.session_id = ? AND c.candidate_code = ?', sessionId, codeA1);
    assert.ok(candidate, 'candidat avec résultat');
    const items = consultableNationalResultsOf(candidate.studentId, candidate.schoolId);
    assert.equal(items.length, 1);
    assert.equal(items[0].candidateCode, codeA1);
    const pdf = consultableResultPdfOf(candidate.id, candidate.studentId, candidate.schoolId);
    assert.ok(pdf && pdf.data.startsWith('data:application/pdf;base64,JVBER'), 'PDF valide');
    assert.equal(consultableNationalResultsOf('autre-eleve', candidate.schoolId).length, 0, 'un autre élève ne voit rien');
    assert.equal(consultableResultPdfOf(candidate.id, 'autre-eleve', candidate.schoolId), null);
    run('UPDATE national_exam_sessions SET end_at = ? WHERE id = ?', new Date(Date.now() - 60_000).toISOString(), sessionId);
    assert.equal(consultableNationalResultsOf(candidate.studentId, candidate.schoolId).length, 0, 'fin échue : plus consultable');
    assert.equal(consultableResultPdfOf(candidate.id, candidate.studentId, candidate.schoolId), null);
    run('UPDATE national_exam_sessions SET end_at = NULL WHERE id = ?', sessionId);
    const off = await call('PATCH', `/api/national-exams/sessions/${sessionId}/availability`, 'manager', { availability: 'attente' });
    assert.equal(off.status, 200);
  });

  await checkAsync('the national matricule follows the country format, stays unique, and finds the student publicly', async () => {
    const reopen = await call('PATCH', `/api/national-exams/sessions/${sessionId}/availability`, 'manager', { availability: 'active' });
    assert.equal(reopen.status, 200);
    const wrongFormat = await call('PUT', '/api/national-exams/students/exam-s1/national-matricule', 'adminA', { nationalMatricule: '12345' });
    assert.equal(wrongFormat.status, 400, JSON.stringify(wrongFormat.json));
    const otherSchool = await call('PUT', '/api/national-exams/students/exam-s1/national-matricule', 'adminB', { nationalMatricule: '12345678901234' });
    assert.equal(otherSchool.status, 403);
    const teacher = await call('PUT', '/api/national-exams/students/exam-s1/national-matricule', 'teacherA', { nationalMatricule: '12345678901234' });
    assert.equal(teacher.status, 403);
    const saved = await call('PUT', '/api/national-exams/students/exam-s1/national-matricule', 'adminA', { nationalMatricule: '12345678901234' });
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
    const duplicate = await call('PUT', '/api/national-exams/students/exam-s2/national-matricule', 'adminA', { nationalMatricule: '12345678901234' });
    assert.equal(duplicate.status, 409);
    const byNational = await call('POST', '/api/public/national-exams/lookup', null, { sessionId, candidateCode: codeA1, matricule: '12345678901234' });
    assert.equal(byNational.status, 200, JSON.stringify(byNational.json));
    assert.equal(typeof byNational.json.student.candidateName, 'string');
    const byPlatform = await call('POST', '/api/public/national-exams/lookup', null, { sessionId, candidateCode: codeA1, matricule: 'BAC-A-001' });
    assert.equal(byPlatform.status, 200);
    const listed = await call('GET', '/api/public/national-exams/sessions?country=CG');
    assert.equal(listed.json.matriculeRule.label, 'Matricule national');
    assert.equal(listed.json.matriculeRule.strict, true);
    const cleared = await call('PUT', '/api/national-exams/students/exam-s1/national-matricule', 'adminA', { nationalMatricule: null });
    assert.equal(cleared.status, 200);
    const none = await call('POST', '/api/public/national-exams/lookup', null, { sessionId, candidateCode: codeA1, matricule: '12345678901234' });
    assert.equal(none.status, 404);
  });

  const isolated = all('SELECT school_id AS schoolId FROM national_exam_candidates').every((row) => ['exam-a', 'exam-b'].includes(row.schoolId));
  if (!isolated) { failures += 1; console.error('  ✘ isolement des candidats'); } else console.log('  ✔ candidates carry a school boundary');
  await checkAsync('publication moves admitted pupils along the school pathway, keeps the failed in place, and is applied once', async () => {
    run(`INSERT INTO classes (id, name, level, capacity, created_at, updated_at, school_id) VALUES ('exam-cl-term', 'Terminale B', 'Terminale', 40, ?, ?, 'exam-a')`, ts, ts);
    run(`INSERT INTO promotion_paths (id, school_id, source_level, target_level, graduates, updated_at) VALUES ('pp-exam-a', 'exam-a', 'Première', 'Terminale', 0, ?)`, ts);
    const opened = await call('POST', '/api/national-exams/sessions', 'manager', { countryCode: 'CG', examName: 'Essai passage', examYear: 2030 });
    assert.equal(opened.status, 201, JSON.stringify(opened.json));
    const passSession = opened.json.session.id;
    const register = async (matricule) => {
      const res = await call('POST', `/api/national-exams/sessions/${passSession}/candidates`, 'adminA', { matricule });
      assert.equal(res.status, 201, JSON.stringify(res.json));
      return res.json.candidate.candidateCode;
    };
    const admittedFromPremiere = await register('BAC-A-003');
    const failedInTerminale = await register('BAC-A-001');
    const admittedNoPath = await register('BAC-A-002');
    const put = await call('PUT', `/api/national-exams/sessions/${passSession}/results`, 'manager', { results: [
      { candidateCode: admittedFromPremiere, average: 13 },
      { candidateCode: failedInTerminale, average: 7 },
      { candidateCode: admittedNoPath, average: 15 },
    ] });
    assert.equal(put.status, 200, JSON.stringify(put.json));
    const published = await call('PATCH', `/api/national-exams/sessions/${passSession}/status`, 'manager', { status: 'publiee' });
    assert.equal(published.status, 200, JSON.stringify(published.json));

    const decisionOf = (studentId) => get(`SELECT p.decision AS decision, p.status AS status, p.target_class_id AS target FROM national_exam_passages p JOIN national_exam_candidates c ON c.id = p.candidate_id WHERE c.session_id = ? AND c.student_id = ?`, passSession, studentId);
    const moved = decisionOf('exam-s4');
    assert.deepEqual({ decision: moved.decision, status: moved.status, target: moved.target }, { decision: 'promu', status: 'applique', target: 'exam-cl-term' });
    assert.equal(get('SELECT class_id AS classId FROM students WHERE id = ?', 'exam-s4').classId, 'exam-cl-term');
    const kept = decisionOf('exam-s1');
    assert.deepEqual({ decision: kept.decision, status: kept.status }, { decision: 'redoublement', status: 'applique' });
    assert.equal(get('SELECT class_id AS classId FROM students WHERE id = ?', 'exam-s1').classId, 'exam-cl-a');
    const held = decisionOf('exam-s2');
    assert.deepEqual({ decision: held.decision, status: held.status }, { decision: 'a_traiter', status: 'a_traiter' });
    assert.equal(get('SELECT class_id AS classId FROM students WHERE id = ?', 'exam-s2').classId, 'exam-cl-a');

    // Une seconde passe ne doit ni dupliquer ni déplacer une seconde fois.
    const { applyExamPassages } = await import('../server/routes/national-exams.js');
    applyExamPassages();
    assert.equal(get('SELECT COUNT(*) AS n FROM national_exam_passages WHERE session_id = ?', passSession).n, 3);
    assert.equal(get('SELECT class_id AS classId FROM students WHERE id = ?', 'exam-s4').classId, 'exam-cl-term');

    const listed = await call('GET', '/api/national-exams/school/results', 'adminA');
    assert.equal(listed.status, 200, JSON.stringify(listed.json));
    const mine = listed.json.items.filter((item) => item.sessionId === passSession);
    assert.equal(mine.length, 3);
    assert.ok(mine.every((item) => item.level === 'Première' || item.level === 'Terminale'));
    assert.equal(mine.find((item) => item.candidateCode === admittedFromPremiere).passage.targetClassName, 'Terminale B');
    assert.equal(mine.find((item) => item.candidateCode === admittedNoPath).passage.status, 'a_traiter');
    const otherSchool = await call('GET', '/api/national-exams/school/results', 'adminB');
    assert.equal(otherSchool.json.items.filter((item) => item.sessionId === passSession).length, 0);
    const teacher = await call('GET', '/api/national-exams/school/results', 'teacherA');
    assert.equal(teacher.status, 403);

    const pdfOk = await fetch(`${base}${mine[0].pdfUrl}`, { headers: { 'x-test-user': 'adminA' } });
    assert.equal(pdfOk.status, 200);
    assert.match(pdfOk.headers.get('content-type'), /application\/pdf/);
    const pdfOther = await fetch(`${base}/api/national-exams/school/results/${mine[0].candidateId}/pdf`, { headers: { 'x-test-user': 'adminB' } });
    assert.equal(pdfOther.status, 404);
    const archive = await fetch(`${base}/api/national-exams/school/results/archive?sessionId=${passSession}&level=Terminale`, { headers: { 'x-test-user': 'adminA' } });
    assert.equal(archive.status, 200);
    assert.match(archive.headers.get('content-type'), /application\/zip/);
    const zipBytes = Buffer.from(await archive.arrayBuffer());
    assert.equal(zipBytes.subarray(0, 4).toString('hex'), '504b0304');
    assert.ok(zipBytes.includes(Buffer.from('.pdf')));
    const noLevel = await fetch(`${base}/api/national-exams/school/results/archive?sessionId=${passSession}`, { headers: { 'x-test-user': 'adminA' } });
    assert.equal(noLevel.status, 400);
  });

  await checkAsync('publishing one session never moves pupils of sessions already published', async () => {
    const earlier = await call('POST', '/api/national-exams/sessions', 'manager', { countryCode: 'CG', examName: 'Ancien examen', examYear: 2025 });
    assert.equal(earlier.status, 201, JSON.stringify(earlier.json));
    const reg = await call('POST', `/api/national-exams/sessions/${earlier.json.session.id}/candidates`, 'adminA', { matricule: 'BAC-A-004' });
    assert.equal(reg.status, 201, JSON.stringify(reg.json));
    const put = await call('PUT', `/api/national-exams/sessions/${earlier.json.session.id}/results`, 'manager', { results: [{ candidateCode: reg.json.candidate.candidateCode, average: 16 }] });
    assert.equal(put.status, 200, JSON.stringify(put.json));
    // Publiée avant la fonctionnalité : aucune décision de passage ne doit être créée pour elle.
    run("UPDATE national_exam_sessions SET status = 'publiee', published_at = ? WHERE id = ?", '2025-07-01T10:00:00.000Z', earlier.json.session.id);
    const classBefore = get('SELECT class_id AS classId FROM students WHERE id = ?', 'exam-s6').classId;
    const other = await call('POST', '/api/national-exams/sessions', 'manager', { countryCode: 'CG', examName: 'Nouvel examen', examYear: 2031 });
    const otherReg = await call('POST', `/api/national-exams/sessions/${other.json.session.id}/candidates`, 'adminA', { matricule: 'BAC-A-004' });
    await call('PUT', `/api/national-exams/sessions/${other.json.session.id}/results`, 'manager', { results: [{ candidateCode: otherReg.json.candidate.candidateCode, average: 9 }] });
    const published = await call('PATCH', `/api/national-exams/sessions/${other.json.session.id}/status`, 'manager', { status: 'publiee' });
    assert.equal(published.status, 200, JSON.stringify(published.json));
    assert.equal(get('SELECT COUNT(*) AS n FROM national_exam_passages WHERE session_id = ?', earlier.json.session.id).n, 0);
    assert.equal(get('SELECT class_id AS classId FROM students WHERE id = ?', 'exam-s6').classId, classBefore);
    assert.equal(get('SELECT COUNT(*) AS n FROM national_exam_passages WHERE session_id = ?', other.json.session.id).n, 1);
  });

} finally {
  if (server) await new Promise((resolve) => server.close(resolve));
  closeDatabase();
  fs.rmSync(temp, { recursive: true, force: true });
}
if (failures) process.exitCode = 1;
