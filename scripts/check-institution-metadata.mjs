#!/usr/bin/env node
// Vérifie les métadonnées libres, les suggestions par type et l'isolation tenant.
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-institution-meta-'));
process.env.NODE_ENV = 'test';
process.env.SEED_DEMO = '0';
process.env.MODULES_ENFORCE = '0';
process.env.DB_FILE = path.join(dir, 'school.sqlite');

const { migrate, run, now, closeDatabase } = await import('../server/db.js');
const { default: metaRoutes } = await import('../server/routes/meta.js');
const { isHigherEducationInstitution } = await import('../server/institution-types.js');

let server;
try {
  migrate();
  const timestamp = now();
  const tenants = [
    ['meta-school', 'ecole', 'ecole'],
    ['meta-preschool', 'ecole', 'creche'],
    ['meta-university', 'universite', 'universite'],
    ['meta-legacy-university', 'universite', 'ecole'],
    ['meta-institute', 'ecole', 'institut'],
    ['meta-training', 'ecole', 'centre_formation'],
    ['meta-mixed', 'mixte', 'groupe_mixte'],
    ['meta-other', 'ecole', 'ecole'],
  ];
  for (const [id, kind, institutionType] of tenants) {
    run(`INSERT INTO tenants
      (id, name, kind, institution_type, country, country_code, currency, status, plan, seats, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'Congo', 'CG', 'XAF', 'actif', 'pro', 100, ?, ?)`,
    id, id, kind, institutionType, timestamp, timestamp);
  }

  assert.equal(isHigherEducationInstitution({ kind: 'ecole', institution_type: 'institut' }), true);
  assert.equal(isHigherEducationInstitution({ kind: 'ecole', institutionType: 'centre_formation' }), true);
  assert.equal(isHigherEducationInstitution({ kind: 'universite', institution_type: 'ecole' }), true);
  assert.equal(isHigherEducationInstitution({ kind: 'mixte', institution_type: 'groupe_mixte' }), false);

  const app = express();
  app.use((req, _res, next) => {
    const tenantId = req.header('x-tenant-id');
    req.user = { id: 'meta-admin', name: 'Direction test', role: 'admin', tenantId, schoolId: tenantId };
    next();
  });
  app.use('/api/meta', metaRoutes);
  app.use((error, _req, res, _next) => res.status(error.status ?? 500).json({ error: error.message }));
  server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  const base = `http://127.0.0.1:${server.address().port}/api/meta`;
  async function metadata(tenantId) {
    const response = await fetch(base, { headers: { 'x-tenant-id': tenantId } });
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    return body;
  }

  const school = await metadata('meta-school');
  assert.equal(school.higherEducation, false);
  assert(school.subjects.includes('Mathématiques'));
  assert.deepEqual(school.levels, [], 'aucun niveau scolaire prédéfini n’est imposé à un nouvel établissement');
  assert.deepEqual(school.academicLevels, [], 'aucun niveau académique prédéfini n’est imposé');

  const preschool = await metadata('meta-preschool');
  assert.equal(preschool.higherEducation, false);
  assert.deepEqual(preschool.subjects, [], 'une crèche ne reçoit pas un catalogue de matières scolaires par défaut');
  assert.deepEqual(preschool.levels, []);

  for (const tenantId of ['meta-university', 'meta-legacy-university', 'meta-institute', 'meta-training']) {
    const higher = await metadata(tenantId);
    assert.equal(higher.higherEducation, true, `${tenantId} est traité comme enseignement supérieur`);
    assert.deepEqual(higher.subjects, [], `${tenantId} commence sans matières imposées`);
    assert.deepEqual(higher.levels, [], `${tenantId} commence sans niveaux imposés`);
    assert.deepEqual(higher.academicLevels, [], `${tenantId} commence sans niveaux académiques imposés`);
  }

  const mixed = await metadata('meta-mixed');
  assert.equal(mixed.higherEducation, false);
  assert(mixed.subjects.includes('Mathématiques'), 'un groupe mixte garde des suggestions scolaires');
  assert.deepEqual(mixed.levels, [], 'les niveaux d’un groupe mixte restent libres');

  run(`INSERT INTO teachers (id, first_name, last_name, email, subject, status, created_at, updated_at, school_id)
       VALUES ('meta-teacher', 'Aline', 'Test', 'aline@example.test', 'Électronique de puissance', 'actif', ?, ?, 'meta-training')`,
  timestamp, timestamp);
  run(`INSERT INTO classes (id, name, level, capacity, created_at, updated_at, school_id)
       VALUES ('meta-class', 'Promotion Alpha', 'Cycle professionnel A', 40, ?, ?, 'meta-training')`,
  timestamp, timestamp);
  run(`INSERT INTO students (id, matricule, first_name, last_name, status, student_type, academic_level, created_at, updated_at, school_id)
       VALUES ('meta-student', 'META-001', 'Jean', 'Test', 'actif', 'etudiant', 'Semestre spécialisé', ?, ?, 'meta-training')`,
  timestamp, timestamp);
  run(`INSERT INTO courses (id, title, subject, level, status, created_at, updated_at, school_id)
       VALUES ('meta-course', 'Analyse appliquée', 'Analyse des données', 'Parcours avancé', 'brouillon', ?, ?, 'meta-training')`,
  timestamp, timestamp);
  run(`INSERT INTO admissions (id, reference, student_name, level, guardian_name, submitted_at, created_at, updated_at, school_id)
       VALUES ('meta-admission', 'META-ADM-001', 'Apprenant Test', 'Cohorte spéciale', 'Tuteur Test', ?, ?, ?, 'meta-training')`,
  timestamp, timestamp, timestamp);
  run(`INSERT INTO subjects (id, school_id, name, coefficient, credits, level, active, created_at, updated_at)
       VALUES ('meta-subject', 'meta-training', 'Droit du numérique', 1, 4, 'Cycle recherche', 1, ?, ?)`,
  timestamp, timestamp);
  run(`INSERT INTO grades (id, student_id, subject, term, score, created_at, updated_at, school_id)
       VALUES ('meta-grade', 'meta-student', 'Méthodes de recherche', 'Session 1', 16, ?, ?, 'meta-training')`,
  timestamp, timestamp);
  run(`INSERT INTO student_promotions
       (id, school_id, student_id, academic_year, source_academic_level, target_academic_level,
        passing_threshold, decision, method, decided_at, created_at, updated_at)
       VALUES ('meta-promotion', 'meta-training', 'meta-student', '2025-2026', 'Semestre spécialisé',
        'Cycle doctoral', 10, 'promoted', 'manual', ?, ?, ?)`,
  timestamp, timestamp, timestamp);
  run(`INSERT INTO classes (id, name, level, capacity, created_at, updated_at, school_id)
       VALUES ('meta-other-class', 'Privé', 'NIVEAU NE DOIT PAS FUIR', 40, ?, ?, 'meta-other')`,
  timestamp, timestamp);

  const configuredTraining = await metadata('meta-training');
  for (const subject of [
    'Électronique de puissance', 'Analyse des données', 'Droit du numérique', 'Méthodes de recherche',
  ]) assert(configuredTraining.subjects.includes(subject), `la matière « ${subject} » est proposée depuis les données du tenant`);
  for (const level of [
    'Cycle professionnel A', 'Parcours avancé', 'Semestre spécialisé', 'Cohorte spéciale',
    'Cycle recherche', 'Cycle doctoral',
  ]) assert(configuredTraining.levels.includes(level), `le niveau « ${level} » est proposé depuis les données du tenant`);
  for (const level of ['Semestre spécialisé', 'Parcours avancé', 'Cycle recherche', 'Cycle doctoral']) {
    assert(configuredTraining.academicLevels.includes(level), `le niveau académique « ${level} » est proposé`);
  }
  assert.equal(configuredTraining.levels.includes('NIVEAU NE DOIT PAS FUIR'), false,
    'les suggestions de niveaux restent cloisonnées par établissement');
  assert.equal(configuredTraining.higherEducation, true);
  console.log('✓ Métadonnées : niveaux libres, matières adaptées au type et suggestions cloisonnées par établissement.');
} finally {
  if (server) await new Promise((resolve) => server.close(resolve));
  closeDatabase();
  fs.rmSync(dir, { recursive: true, force: true });
}
