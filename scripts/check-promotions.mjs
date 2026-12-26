/**
 * Checks annual promotion rules, tenant isolation, closure atomicity and grade lock.
 * Run with: node scripts/check-promotions.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-promotions-'));
process.env.NODE_ENV = 'test';
process.env.SEED_DEMO = '0';
process.env.STUDENT_PORTAL_ENABLED = '0';
process.env.DB_FILE = path.join(temp, 'school-net.db');

const { migrate, run, get, all, closeDatabase } = await import('../server/db.js');
const {
  academicYearRange, academicYearForDate, promotionResult,
  termPeriodIndex, universityLevelProgression,
} = await import('../server/promotions.js');

let server;
let failures = 0;
const check = (label, fn) => {
  try { fn(); console.log(`  ✔ ${label}`); }
  catch (error) { failures += 1; console.error(`  ✘ ${label}: ${error.message}`); }
};
const checkAsync = async (label, fn) => {
  try { await fn(); console.log(`  ✔ ${label}`); }
  catch (error) { failures += 1; console.error(`  ✘ ${label}: ${error.message}`); }
};

try {
  check('annual year validation and date attribution', () => {
    assert.equal(academicYearRange('2025-2026')?.year, '2025-2026');
    assert.equal(academicYearRange('2025-2027'), null);
    assert.equal(academicYearForDate('2025-08-31T12:00:00Z'), '2024-2025');
    assert.equal(academicYearForDate('2025-09-01T00:00:00Z'), '2025-2026');
  });
  check('term extraction and configured thresholds', () => {
    assert.equal(termPeriodIndex('Trimestre 2', 3), 2);
    assert.equal(termPeriodIndex('T-IV', 4), 4);
    assert.equal(termPeriodIndex('Séquence 6', 6), 6);
    assert.equal(termPeriodIndex('Trimestre', 3), null);
    assert.equal(promotionResult(10, { scale: 20, passing: 10 }).decision, 'promoted');
    assert.equal(promotionResult(9.99, { scale: 20, passing: 10 }).decision, 'repeat');
    assert.equal(promotionResult(12, { scale: 100, passing: 60 }).decision, 'promoted');
  });
  check('university progression follows the configured degree; custom tracks stay unresolved', () => {
    assert.deepEqual(universityLevelProgression('L1', 'Licence'), { sourceLevel: 'L1', targetLevel: 'L2', graduates: false });
    assert.deepEqual(universityLevelProgression('L2', 'Licence'), { sourceLevel: 'L2', targetLevel: 'L3', graduates: false });
    assert.deepEqual(universityLevelProgression('M2', 'Master'), { sourceLevel: 'M2', targetLevel: null, graduates: true });
    assert.equal(universityLevelProgression('L2', 'Certificat'), null);
    assert.equal(universityLevelProgression('LD', 'Licence'), null);
  });

  migrate();
  const ts = '2026-06-01T12:00:00.000Z';
  const schoolIds = ['promotion-auto-test', 'promotion-manual-test', 'promotion-configured-test'];
  for (const id of schoolIds) {
    run(`INSERT INTO tenants (id, name, kind, institution_type, country, country_code, currency, status, plan, seats, created_at, updated_at)
         VALUES (?, ?, 'ecole', 'ecole', 'Congo', 'CG', 'XAF', 'actif', 'pro', 100, ?, ?)`,
      id, id, ts, ts);
    run(`INSERT INTO report_settings (school_id, country_code, scale, period_label, periods, updated_at)
         VALUES (?, 'CG', 20, 'Trimestre', 3, ?)`, id, ts);
  }

  const makeClass = (id, schoolId, name, level, capacity = 40) => run(
    `INSERT INTO classes (id, name, level, capacity, created_at, updated_at, school_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`, id, name, level, capacity, ts, ts, schoolId,
  );
  const makeStudent = (id, schoolId, name, classId, studentType = 'eleve', academicLevel = null, programId = null) => run(
    `INSERT INTO students (id, matricule, first_name, last_name, gender, class_id, status,
        student_type, academic_level, program_id, created_at, updated_at, school_id)
     VALUES (?, ?, ?, ?, 'F', ?, 'actif', ?, ?, ?, ?, ?, ?)`,
    id, `M-${id}`, name, 'Test', classId, studentType, academicLevel, programId, ts, ts, schoolId,
  );
  const makeGrade = (id, schoolId, studentId, term, score, year = '2025-2026') => run(
    `INSERT INTO grades (id, student_id, subject, term, score, max_score, coefficient, kind,
        evaluated_at, academic_year, school_id, created_at, updated_at)
     VALUES (?, ?, 'Mathématiques', ?, ?, 20, 1, 'examen', ?, ?, ?, ?, ?)`,
    id, studentId, term, score, `${year.slice(0, 4)}-10-15T12:00:00.000Z`, year, schoolId, ts, ts,
  );

  makeClass('auto-6e', schoolIds[0], '6ème A', '6ème');
  makeClass('auto-5e', schoolIds[0], '5ème A', '5ème', 10);
  makeStudent('auto-pass', schoolIds[0], 'Admis', 'auto-6e');
  makeStudent('auto-repeat', schoolIds[0], 'Redouble', 'auto-6e');
  makeStudent('auto-incomplete', schoolIds[0], 'Incomplet', 'auto-6e');
  for (const [id, scores] of [
    ['auto-pass', [14, 12, 13]],
    ['auto-repeat', [9, 8, 9]],
    ['auto-incomplete', [12, 10]],
  ]) {
    scores.forEach((score, index) => makeGrade(`${id}-t${index + 1}`, schoolIds[0], id, `Trimestre ${index + 1}`, score));
  }

  makeClass('manual-alpha', schoolIds[1], 'Niveau alpha', 'Niveau alpha');
  makeClass('manual-beta', schoolIds[1], 'Niveau beta', 'Niveau beta');
  makeStudent('manual-student', schoolIds[1], 'Direction', 'manual-alpha');
  [12, 13, 12].forEach((score, index) => makeGrade(`manual-t${index + 1}`, schoolIds[1], 'manual-student', `Trimestre ${index + 1}`, score));

  makeClass('configured-5e', schoolIds[2], 'Groupe 5e', '5e');
  makeClass('configured-6e', schoolIds[2], 'Groupe 6e', '6e');
  makeStudent('configured-pass', schoolIds[2], 'Parcours personnalisé', 'configured-5e');
  makeStudent('configured-grad', schoolIds[2], 'Parcours diplômant', 'configured-6e');
  [14, 13, 15].forEach((score, index) => makeGrade(`configured-pass-t${index + 1}`, schoolIds[2], 'configured-pass', `Trimestre ${index + 1}`, score));
  [14, 15, 16].forEach((score, index) => makeGrade(`configured-grad-t${index + 1}`, schoolIds[2], 'configured-grad', `Trimestre ${index + 1}`, score));

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const schoolId = req.header('x-school-id') || schoolIds[0];
    req.user = { id: `admin-${schoolId}`, name: 'Admin test', role: 'admin', schoolId, tenantId: schoolId };
    next();
  });
  const { default: gradeRoutes } = await import('../server/routes/grades.js');
  app.use('/api/grades', gradeRoutes);
  app.use((error, _req, res, _next) => res.status(error.status ?? 500).json({ error: error.message }));
  server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  const base = `http://127.0.0.1:${server.address().port}/api/grades`;
  const request = async (path, { schoolId = schoolIds[0], method = 'GET', body } = {}) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-school-id': schoolId },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  };

  await checkAsync('automatic mode refuses an incomplete annual record and reveals only its school', async () => {
    const paths = await request('/promotions/paths', {
      method: 'PUT', body: { paths: [{ sourceLevel: '6ème', targetLevel: '5ème', graduates: false }] },
    });
    assert.equal(paths.status, 200, paths.body.error);
    const mode = await request('/promotions/settings', { method: 'PATCH', body: { mode: 'automatic' } });
    assert.equal(mode.status, 200);
    const result = await request('/promotions?academicYear=2025-2026');
    assert.equal(result.status, 200);
    assert.equal(result.body.items.length, 3);
    assert.equal(result.body.items.some((item) => item.studentId === 'manual-student'), false);
    assert.equal(result.body.items.find((item) => item.studentId === 'auto-incomplete').state, 'blocked');
    const close = await request('/promotions/close', { method: 'POST', body: { academicYear: '2025-2026' } });
    assert.equal(close.status, 400);
    assert.equal(get('SELECT COUNT(*) AS count FROM student_promotions WHERE school_id = ?', schoolIds[0]).count, 0);
  });

  await checkAsync('annual automatic promotion applies pass, repeat and records decisions atomically', async () => {
    makeGrade('auto-incomplete-t3', schoolIds[0], 'auto-incomplete', 'Trimestre 3', 10);
    const preview = await request('/promotions?academicYear=2025-2026');
    assert.equal(preview.status, 200);
    const passed = preview.body.items.find((item) => item.studentId === 'auto-pass');
    assert.equal(passed.average, 13);
    assert.equal(passed.suggestedDecision, 'promoted');
    assert.equal(passed.targetClassId, 'auto-5e');
    assert.equal(preview.body.items.find((item) => item.studentId === 'auto-repeat').suggestedDecision, 'repeat');
    const closed = await request('/promotions/close', { method: 'POST', body: { academicYear: '2025-2026' } });
    assert.equal(closed.status, 200, closed.body.error);
    assert.equal(closed.body.closure.mode, 'automatic');
    assert.equal(get('SELECT class_id AS classId FROM students WHERE id = ?', 'auto-pass').classId, 'auto-5e');
    assert.equal(get('SELECT class_id AS classId FROM students WHERE id = ?', 'auto-repeat').classId, 'auto-6e');
    assert.equal(get('SELECT decision, method FROM student_promotions WHERE student_id = ?', 'auto-pass').decision, 'promoted');
    assert.equal(get('SELECT decision, method FROM student_promotions WHERE student_id = ?', 'auto-pass').method, 'automatic');
    const history = await request('/promotions?academicYear=2025-2026');
    assert.equal(history.body.closure.studentCount, 3);
    assert.equal(history.body.items.find((item) => item.studentId === 'auto-pass').decision, 'promoted');
    const secondClose = await request('/promotions/close', { method: 'POST', body: { academicYear: '2025-2026' } });
    assert.equal(secondClose.status, 400);
    const lockedGrade = await request('/', {
      method: 'POST', body: {
        studentId: 'auto-pass', subject: 'Mathématiques', term: 'Trimestre 1',
        academicYear: '2025-2026', score: 15, coefficient: 1,
      },
    });
    assert.equal(lockedGrade.status, 400);
  });

  await checkAsync('a school-specific pathway sends a successful 5e student to its configured 6e and stays tenant-scoped', async () => {
    const schoolId = schoolIds[2];
    const mode = await request('/promotions/settings', { schoolId, method: 'PATCH', body: { mode: 'automatic' } });
    assert.equal(mode.status, 200);
    const before = await request('/promotions?academicYear=2025-2026', { schoolId });
    const beforeItem = before.body.items.find((item) => item.studentId === 'configured-pass');
    assert.equal(beforeItem.state, 'blocked');
    assert.match(beforeItem.reason, /Parcours automatique non configuré/);

    const invalidPath = await request('/promotions/paths', {
      schoolId, method: 'PUT', body: { paths: [{ sourceLevel: '5e', targetLevel: 'Niveau absent', graduates: false }] },
    });
    assert.equal(invalidPath.status, 400);

    const configuredPaths = [
      { sourceLevel: '5e', targetLevel: '6e', graduates: false },
      { sourceLevel: '6e', targetLevel: null, graduates: true },
    ];
    const saved = await request('/promotions/paths', { schoolId, method: 'PUT', body: { paths: configuredPaths } });
    assert.equal(saved.status, 200, saved.body.error);
    assert.deepEqual(saved.body.paths, configuredPaths);
    const preview = await request('/promotions?academicYear=2025-2026', { schoolId });
    const item = preview.body.items.find((row) => row.studentId === 'configured-pass');
    const graduate = preview.body.items.find((row) => row.studentId === 'configured-grad');
    assert.equal(item.suggestedDecision, 'promoted');
    assert.equal(item.targetLevel, '6e');
    assert.equal(item.targetClassId, 'configured-6e');
    assert.equal(item.canPromoteAutomatically, true);
    assert.equal(graduate.suggestedDecision, 'graduated');
    assert.equal(graduate.targetLevel, null);
    assert.equal(graduate.canPromoteAutomatically, true);
    assert.deepEqual(preview.body.paths, configuredPaths);

    const closed = await request('/promotions/close', { schoolId, method: 'POST', body: { academicYear: '2025-2026' } });
    assert.equal(closed.status, 200, closed.body.error);
    assert.equal(get('SELECT class_id AS classId FROM students WHERE id = ?', 'configured-pass').classId, 'configured-6e');
    assert.equal(get('SELECT status FROM students WHERE id = ?', 'configured-grad').status, 'diplome');
    assert.equal(get('SELECT target_level AS targetLevel FROM student_promotions WHERE student_id = ?', 'configured-pass').targetLevel, '6e');
    const otherSchool = await request('/promotions?academicYear=2025-2026', { schoolId: schoolIds[1] });
    assert.deepEqual(otherSchool.body.paths, []);
  });

  await checkAsync('manual mode supports custom levels, rejects a cross-school destination, and applies the director choice', async () => {
    const preview = await request('/promotions?academicYear=2025-2026', { schoolId: schoolIds[1] });
    assert.equal(preview.status, 200);
    assert.equal(preview.body.settings.mode, 'manual');
    const item = preview.body.items.find((row) => row.studentId === 'manual-student');
    assert.equal(item.canDecide, true);
    assert.equal(item.suggestedDecision, 'promoted');
    const invalid = await request('/promotions/close', {
      schoolId: schoolIds[1], method: 'POST', body: {
        academicYear: '2025-2026',
        decisions: [{ studentId: 'manual-student', decision: 'promoted', targetClassId: 'auto-5e' }],
      },
    });
    assert.equal(invalid.status, 400);
    assert.equal(get('SELECT COUNT(*) AS count FROM promotion_closures WHERE school_id = ?', schoolIds[1]).count, 0);
    const valid = await request('/promotions/close', {
      schoolId: schoolIds[1], method: 'POST', body: {
        academicYear: '2025-2026',
        decisions: [{ studentId: 'manual-student', decision: 'promoted', targetClassId: 'manual-beta' }],
      },
    });
    assert.equal(valid.status, 200, valid.body.error);
    assert.equal(get('SELECT class_id AS classId FROM students WHERE id = ?', 'manual-student').classId, 'manual-beta');
    assert.equal(get('SELECT decision, method FROM student_promotions WHERE student_id = ?', 'manual-student').method, 'manual');
  });

  const tableIsolated = all('SELECT school_id AS schoolId FROM student_promotions').every((row) => schoolIds.includes(row.schoolId));
  const pathsIsolated = all('SELECT school_id AS schoolId FROM promotion_paths').every((row) => schoolIds.includes(row.schoolId));
  check('promotion decisions and configured paths carry a school boundary', () => {
    assert.equal(tableIsolated, true);
    assert.equal(pathsIsolated, true);
  });
  // Clôture automatique de fin d'année : garde-fou, puis passage une seule fois.
  const { runYearEndPromotionJob, yearToCloseOn } = await import('../server/yearEndPromotion.js');
  check('year-end job closes the academic year that ended on 1 September', () => {
    assert.equal(yearToCloseOn(new Date('2026-11-01T10:00:00Z')), '2025-2026');
    assert.equal(yearToCloseOn(new Date('2026-08-31T10:00:00Z')), '2024-2025');
  });
  const yeSchool = 'yearend-auto-test';
  run(`INSERT INTO tenants (id, name, kind, institution_type, country, country_code, currency, status, plan, seats, created_at, updated_at)
       VALUES (?, ?, 'ecole', 'ecole', 'Congo', 'CG', 'XAF', 'actif', 'pro', 100, ?, ?)`, yeSchool, yeSchool, ts, ts);
  run(`INSERT INTO report_settings (school_id, country_code, scale, period_label, periods, updated_at)
       VALUES (?, 'CG', 20, 'Trimestre', 3, ?)`, yeSchool, ts);
  run(`INSERT INTO users (id, email, password_hash, name, role, status, created_at, updated_at, tenant_id)
       VALUES ('ye-admin', 'ye-admin@test.local', 'x', 'Direction test', 'admin', 'actif', ?, ?, ?)`, ts, ts, yeSchool);
  run(`INSERT INTO promotion_settings (school_id, mode, updated_by, updated_at) VALUES (?, 'automatic', 'ye-admin', ?)`, yeSchool, ts);
  run(`INSERT INTO promotion_paths (id, school_id, source_level, target_level, graduates, updated_by, updated_at) VALUES ('ye-path-6e', ?, '6ème', '5ème', 0, 'ye-admin', ?)`, yeSchool, ts);
  makeClass('ye-6e', yeSchool, '6ème A', '6ème');
  makeClass('ye-5e', yeSchool, '5ème A', '5ème');
  makeStudent('ye-pass', yeSchool, 'Complet', 'ye-6e');
  makeStudent('ye-late', yeSchool, 'Incomplet', 'ye-6e');
  [14, 12, 13].forEach((score, index) => makeGrade(`ye-pass-t${index + 1}`, yeSchool, 'ye-pass', `Trimestre ${index + 1}`, score));
  [12, 10].forEach((score, index) => makeGrade(`ye-late-t${index + 1}`, yeSchool, 'ye-late', `Trimestre ${index + 1}`, score));
  const juneDate = new Date('2026-11-01T10:00:00Z');
  await checkAsync('year-end job holds closure while a grade is missing and warns the director', async () => {
    const report = await runYearEndPromotionJob({ date: juneDate });
    const entry = report.schools.find((item) => item.schoolId === yeSchool);
    assert.equal(entry?.status, 'bloquee', JSON.stringify(entry));
    assert.equal(get('SELECT COUNT(*) AS count FROM promotion_closures WHERE school_id = ?', yeSchool).count, 0);
    assert.equal(get('SELECT COUNT(*) AS count FROM student_promotions WHERE school_id = ?', yeSchool).count, 0);
    assert.equal(get('SELECT COUNT(*) AS count FROM notifications WHERE user_id = ? AND title LIKE ?', 'ye-admin', '%clôture automatique bloquée%').count >= 1, true);
  });
  makeGrade('ye-late-t3', yeSchool, 'ye-late', 'Trimestre 3', 7);
  await checkAsync('year-end job closes once complete and never recalculates a closed year', async () => {
    const first = await runYearEndPromotionJob({ date: juneDate });
    assert.equal(first.schools.find((item) => item.schoolId === yeSchool)?.status, 'cloturee', JSON.stringify(first.schools.find((item) => item.schoolId === yeSchool)));
    assert.equal(get('SELECT decision FROM student_promotions WHERE student_id = ?', 'ye-pass').decision, 'promoted');
    assert.equal(get('SELECT decision FROM student_promotions WHERE student_id = ?', 'ye-late').decision, 'repeat');
    assert.equal(get('SELECT class_id AS classId FROM students WHERE id = ?', 'ye-late').classId, 'ye-6e');
    const second = await runYearEndPromotionJob({ date: juneDate });
    assert.equal(second.schools.find((item) => item.schoolId === yeSchool)?.status, 'deja_cloturee');
  });
} finally {
  if (server) await new Promise((resolve) => server.close(resolve));
  closeDatabase();
  fs.rmSync(temp, { recursive: true, force: true });
}

if (failures) process.exitCode = 1;
