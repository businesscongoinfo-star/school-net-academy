/**
 * Examens nationaux (baccalauréat, BEPC, CEP, etc.) par pays.
 *
 * - Plateforme (propriétaire, gestionnaire) : ouvre les sessions, saisit les
 *   résultats et publie ou retire la publication.
 * - Établissement (direction) et plateforme : inscrivent les candidats à partir
 *   du matricule de la fiche élève ; un code candidat est attribué à
 *   l'inscription.
 * - Public : choisir un pays et une session, puis consulter son résultat avec le
 *   code candidat et le matricule. Tant que la session n'est pas publiée, ou si
 *   le résultat n'est pas saisi, la réponse est identique et ne révèle rien.
 */
import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { all, get, run, now, uid } from '../db.js';
import { AFRICAN_COUNTRY_BY_CODE } from '../africanCountries.js';
import { recordAudit } from '../audit.js';
import { asyncHandler, badRequest, conflict, forbidden, notFound, parseBody } from '../helpers.js';
import { requirePlatform } from '../platform.js';

const UNAVAILABLE = 'Résultats indisponibles pour le moment.';
const PUBLISHED = 'publiee';
const AVAILABLE = 'active';
const HIDDEN = 'desactivee';
const AVAILABILITY = ['active', 'attente', 'desactivee'];

const platformRoleOf = (user) => user?.platformRole ?? user?.platform_role ?? null;
const isPlatform = (user) => Boolean(platformRoleOf(user));
// Lecture des candidats et des résultats : direction plateforme, conformité et centre de correction.
const PLATFORM_READ_ROLES = ['owner', 'manager', 'conformite', 'centre_correction'];
const schoolOf = (user) => user?.schoolId ?? user?.tenantId ?? null;

/** Mention indicative sur 20, au-dessus du seuil de réussite de la session. */
export function mentionOf(average, passing) {
  if (average >= 16) return 'Très bien';
  if (average >= 14) return 'Bien';
  if (average >= 12) return 'Assez bien';
  if (average >= passing) return 'Passable';
  return 'Insuffisant';
}

/** Code candidat : préfixe pays et année, suffixe aléatoire non séquentiel. */
function newCandidateCode(countryCode, examYear) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const digits = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    const code = `EX${countryCode}${String(examYear).slice(-2)}-${digits}`;
    if (!get('SELECT id FROM national_exam_candidates WHERE candidate_code = ?', code)) return code;
  }
  throw conflict('Impossible d’attribuer un code candidat. Réessayez.');
}

function sessionOrThrow(id) {
  const session = get('SELECT * FROM national_exam_sessions WHERE id = ?', id);
  if (!session) throw notFound('Session d’examen introuvable.');
  return session;
}

const sessionPayload = (row) => ({
  id: row.id,
  countryCode: row.country_code,
  countryName: row.country_name,
  examName: row.exam_name,
  examYear: row.exam_year,
  passingAverage: row.passing_average,
  status: row.status,
  availability: row.availability ?? 'attente',
  publishedAt: row.published_at,
});

/** Vue publique d'une session : pas de statut interne, seulement ce que le public peut savoir. */
const publicSessionPayload = (row) => ({
  id: row.id,
  examName: row.exam_name,
  examYear: row.exam_year,
  // « active » : consultation ouverte dès publication ; « attente » : annoncée seulement.
  availability: row.availability ?? 'attente',
  published: row.status === PUBLISHED,
  consultable: row.status === PUBLISHED && (row.availability ?? 'attente') === AVAILABLE,
});

/* --------------------------- Accès public --------------------------- */

const publicRouter = Router();

// Limite simple par adresse : évite l'essai systématique des codes candidats.
const attempts = new Map();
function tooManyAttempts(ip) {
  const nowMs = Date.now();
  const entry = attempts.get(ip) ?? { count: 0, since: nowMs };
  if (nowMs - entry.since > 15 * 60 * 1000) { entry.count = 0; entry.since = nowMs; }
  entry.count += 1;
  attempts.set(ip, entry);
  return entry.count > 30;
}

publicRouter.get('/countries', asyncHandler(async (req, res) => {
  const rows = all(`SELECT DISTINCT country_code AS code, country_name AS name FROM national_exam_sessions
    WHERE availability <> ? ORDER BY country_name COLLATE NOCASE`, HIDDEN);
  res.json({ countries: rows });
}));

publicRouter.get('/sessions', asyncHandler(async (req, res) => {
  const country = String(req.query.country ?? '').toUpperCase();
  if (!AFRICAN_COUNTRY_BY_CODE.has(country)) throw badRequest('Choisissez un pays.');
  const rows = all(`SELECT * FROM national_exam_sessions WHERE country_code = ? AND availability <> ?
    ORDER BY exam_year DESC, exam_name COLLATE NOCASE`, country, HIDDEN);
  res.json({ sessions: rows.map(publicSessionPayload) });
}));

publicRouter.post('/results', asyncHandler(async (req, res) => {
  if (tooManyAttempts(req.ip)) {
    return res.status(429).json({ error: 'Trop de tentatives. Réessayez dans quelques minutes.' });
  }
  const data = parseBody(z.object({
    sessionId: z.string().min(1).max(80),
    candidateCode: z.string().min(4).max(40),
    matricule: z.string().min(1).max(40),
  }), req.body ?? {});
  const row = get(`SELECT c.candidate_code AS candidateCode, s.first_name AS firstName, s.last_name AS lastName,
      t.name AS schoolName, sess.exam_name AS examName, sess.exam_year AS examYear, sess.country_name AS countryName,
      sess.passing_average AS passing, sess.status AS status, sess.availability AS availability, r.average AS average, r.decision AS decision
    FROM national_exam_candidates c
    JOIN national_exam_sessions sess ON sess.id = c.session_id
    JOIN students s ON s.id = c.student_id AND s.school_id = c.school_id
    LEFT JOIN tenants t ON t.id = c.school_id
    LEFT JOIN national_exam_results r ON r.candidate_id = c.id
    WHERE c.session_id = ? AND c.candidate_code = ? AND s.matricule = ?`,
  data.sessionId, data.candidateCode.trim().toUpperCase(), data.matricule.trim());
  if (!row || row.status !== PUBLISHED || row.availability !== AVAILABLE || row.average === null || row.average === undefined) {
    return res.status(404).json({ error: UNAVAILABLE });
  }
  res.json({
    result: {
      candidateCode: row.candidateCode,
      candidateName: `${row.firstName} ${row.lastName}`,
      schoolName: row.schoolName,
      examName: row.examName,
      examYear: row.examYear,
      countryName: row.countryName,
      average: row.average,
      decision: row.decision,
      mention: mentionOf(row.average, row.passing),
    },
  });
}));

/* --------------------------- Espace connecté --------------------------- */

const router = Router();

router.get('/sessions', asyncHandler(async (req, res) => {
  const rows = all('SELECT * FROM national_exam_sessions ORDER BY exam_year DESC, country_name COLLATE NOCASE, exam_name COLLATE NOCASE');
  const school = schoolOf(req.user);
  const counts = new Map(all(`SELECT session_id AS id, COUNT(*) AS count FROM national_exam_candidates
    ${isPlatform(req.user) ? '' : 'WHERE school_id = ?'} GROUP BY session_id`,
  ...(isPlatform(req.user) ? [] : [school])).map((row) => [row.id, row.count]));
  res.json({
    sessions: rows.map((row) => ({ ...sessionPayload(row), candidateCount: counts.get(row.id) ?? 0 })),
  });
}));

const createSessionSchema = z.object({
  countryCode: z.string().length(2),
  examName: z.string().trim().min(2).max(80),
  examYear: z.coerce.number().int().min(2000).max(2100),
  passingAverage: z.coerce.number().min(0).max(20).optional(),
});

router.post('/sessions', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  const data = parseBody(createSessionSchema, req.body ?? {});
  const country = AFRICAN_COUNTRY_BY_CODE.get(data.countryCode.toUpperCase());
  if (!country) throw badRequest('Pays inconnu.');
  const id = uid('nex');
  const at = now();
  try {
    run(`INSERT INTO national_exam_sessions (id, country_code, country_name, exam_name, exam_year, passing_average, status, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'inscriptions', ?, ?, ?)`,
    id, country.code, country.name, data.examName, data.examYear, data.passingAverage ?? 10, req.user.id, at, at);
  } catch (error) {
    if (String(error?.message).includes('UNIQUE')) throw conflict('Cette session existe déjà pour ce pays et cette année.');
    throw error;
  }
  recordAudit({ req, action: 'examen_national.session_creee', entity: 'national_exam_session', entityId: id, after: { country: country.code, examName: data.examName, examYear: data.examYear } });
  res.status(201).json({ session: sessionPayload(sessionOrThrow(id)) });
}));

const statusSchema = z.object({ status: z.enum(['inscriptions', 'fermee', PUBLISHED]) });

router.patch('/sessions/:id/status', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  const session = sessionOrThrow(req.params.id);
  const { status } = parseBody(statusSchema, req.body ?? {});
  if (status === PUBLISHED) {
    const count = get('SELECT COUNT(*) AS count FROM national_exam_results r JOIN national_exam_candidates c ON c.id = r.candidate_id WHERE c.session_id = ?', session.id).count;
    if (!count) throw conflict('Saisissez au moins un résultat avant de publier.');
  }
  const at = now();
  run('UPDATE national_exam_sessions SET status = ?, published_at = ?, updated_at = ? WHERE id = ?',
    status, status === PUBLISHED ? at : null, at, session.id);
  recordAudit({ req, action: 'examen_national.statut', entity: 'national_exam_session', entityId: session.id, before: { status: session.status }, after: { status } });
  res.json({ session: sessionPayload(sessionOrThrow(session.id)) });
}));

const availabilitySchema = z.object({ availability: z.enum(AVAILABILITY, { errorMap: () => ({ message: 'Disponibilité invalide.' }) }) });

/** Disponibilité de la session sur la page publique : active, en attente ou désactivée. */
router.patch('/sessions/:id/availability', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  const session = sessionOrThrow(req.params.id);
  const { availability } = parseBody(availabilitySchema, req.body ?? {});
  run('UPDATE national_exam_sessions SET availability = ?, updated_at = ? WHERE id = ?', availability, now(), session.id);
  recordAudit({ req, action: 'examen_national.disponibilite', entity: 'national_exam_session', entityId: session.id, before: { availability: session.availability ?? 'attente' }, after: { availability } });
  res.json({ session: sessionPayload(sessionOrThrow(session.id)) });
}));

const registerSchema = z.object({ matricule: z.string().trim().min(1).max(40), schoolId: z.string().max(80).optional() });

router.post('/sessions/:id/candidates', asyncHandler(async (req, res) => {
  const session = sessionOrThrow(req.params.id);
  const data = parseBody(registerSchema, req.body ?? {});
  const platform = isPlatform(req.user) && ['owner', 'manager'].includes(platformRoleOf(req.user));
  const schoolId = platform ? data.schoolId : (req.user.role === 'admin' ? schoolOf(req.user) : null);
  if (!schoolId) throw forbidden('Seule la direction de l’établissement peut inscrire un candidat.');
  if (session.status !== 'inscriptions') throw conflict('Les inscriptions de cette session sont fermées.');
  const student = get('SELECT id, first_name AS firstName, last_name AS lastName FROM students WHERE matricule = ? AND school_id = ?', data.matricule, schoolId);
  if (!student) throw notFound('Aucun élève de cet établissement ne porte ce matricule.');
  if (get('SELECT id FROM national_exam_candidates WHERE session_id = ? AND student_id = ?', session.id, student.id)) {
    throw conflict('Cet élève est déjà inscrit à cette session.');
  }
  const id = uid('nec');
  const code = newCandidateCode(session.country_code, session.exam_year);
  run(`INSERT INTO national_exam_candidates (id, session_id, school_id, student_id, candidate_code, registered_by, registered_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`, id, session.id, schoolId, student.id, code, req.user.id, now());
  recordAudit({ req, schoolId, action: 'examen_national.candidat_inscrit', entity: 'national_exam_candidate', entityId: id, after: { sessionId: session.id, studentId: student.id } });
  res.status(201).json({ candidate: { id, candidateCode: code, studentName: `${student.firstName} ${student.lastName}` } });
}));

// Niveaux d'un établissement, avec ses élèves actifs : base de la sélection pour un examen.
// Ordre d'affichage : les niveaux de fin de cycle d'abord.
const LEVEL_ORDER = ['Terminale', 'Première', '1ère', 'Seconde', '2nde', '3ème', '4ème', '5ème', '6ème', 'CM2', 'CM1', 'CE2', 'CE1', 'CP', 'Maternelle'];
const levelRank = (level) => {
  const index = LEVEL_ORDER.indexOf(level);
  return index === -1 ? LEVEL_ORDER.length : index;
};

router.get('/schools/:schoolId/levels', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const school = get('SELECT id, name, country_code AS countryCode FROM tenants WHERE id = ?', req.params.schoolId);
  if (!school) throw notFound('Établissement introuvable.');
  const session = req.query.sessionId ? sessionOrThrow(String(req.query.sessionId)) : null;
  const students = all(`SELECT s.id, s.matricule, s.first_name AS firstName, s.last_name AS lastName,
      cl.name AS className, COALESCE(NULLIF(TRIM(cl.level), ''), 'Sans niveau') AS level
    FROM students s
    LEFT JOIN classes cl ON cl.id = s.class_id AND cl.school_id = s.school_id
    WHERE s.school_id = ? AND s.status = 'actif'
    ORDER BY cl.level COLLATE NOCASE, cl.name COLLATE NOCASE, s.last_name COLLATE NOCASE, s.first_name COLLATE NOCASE`,
  school.id);
  const registered = session
    ? new Map(all('SELECT id, student_id AS studentId, candidate_code AS candidateCode FROM national_exam_candidates WHERE session_id = ? AND school_id = ?',
      session.id, school.id).map((row) => [row.studentId, row]))
    : new Map();
  const byLevel = new Map();
  for (const row of students) {
    if (!byLevel.has(row.level)) byLevel.set(row.level, []);
    const reg = registered.get(row.id);
    byLevel.get(row.level).push({
      id: row.id,
      matricule: row.matricule,
      name: `${row.firstName} ${row.lastName}`,
      className: row.className,
      candidateId: reg?.id ?? null,
      candidateCode: reg?.candidateCode ?? null,
    });
  }
  const levels = [...byLevel.entries()]
    .sort(([a], [b]) => levelRank(a) - levelRank(b) || a.localeCompare(b, 'fr'))
    .map(([level, list]) => ({ level, students: list }));
  res.json({ school: { id: school.id, name: school.name, countryCode: school.countryCode }, session: session ? sessionPayload(session) : null, levels });
}));

const bulkRegisterSchema = z.object({
  schoolId: z.string().trim().min(1).max(80),
  studentIds: z.array(z.string().trim().min(1).max(80)).min(1, 'Sélectionnez au moins un élève.').max(500),
});

// Inscription groupée depuis la liste des niveaux d'un établissement (super-administration seulement).
router.post('/sessions/:id/candidates/bulk', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  const session = sessionOrThrow(req.params.id);
  const data = parseBody(bulkRegisterSchema, req.body ?? {});
  if (!get('SELECT id FROM tenants WHERE id = ?', data.schoolId)) throw notFound('Établissement introuvable.');
  if (session.status !== 'inscriptions') throw conflict('Les inscriptions de cette session sont fermées.');
  const created = [];
  const skipped = [];
  for (const studentId of [...new Set(data.studentIds)]) {
    const student = get('SELECT id, first_name AS firstName, last_name AS lastName FROM students WHERE id = ? AND school_id = ?', studentId, data.schoolId);
    if (!student) { skipped.push({ studentId, reason: 'Élève absent de cet établissement.' }); continue; }
    if (get('SELECT id FROM national_exam_candidates WHERE session_id = ? AND student_id = ?', session.id, student.id)) {
      skipped.push({ studentId, reason: 'Déjà inscrit à cette session.' });
      continue;
    }
    const id = uid('nec');
    const code = newCandidateCode(session.country_code, session.exam_year);
    run(`INSERT INTO national_exam_candidates (id, session_id, school_id, student_id, candidate_code, registered_by, registered_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`, id, session.id, data.schoolId, student.id, code, req.user.id, now());
    created.push({ studentId: student.id, candidateId: id, candidateCode: code, studentName: `${student.firstName} ${student.lastName}` });
  }
  if (created.length) {
    recordAudit({
      req, schoolId: data.schoolId, action: 'examen_national.candidats_inscrits', entity: 'national_exam_session', entityId: session.id,
      after: { count: created.length, sessionId: session.id },
    });
  }
  res.status(201).json({ created, skipped });
}));

router.get('/sessions/:id/candidates', asyncHandler(async (req, res) => {
  const session = sessionOrThrow(req.params.id);
  const platform = isPlatform(req.user) && PLATFORM_READ_ROLES.includes(platformRoleOf(req.user));
  const schoolId = platform ? (req.query.schoolId ? String(req.query.schoolId) : null) : schoolOf(req.user);
  if (!platform && (req.user.role !== 'admin' || !schoolId)) throw forbidden('Réservé à la direction de l’établissement.');
  const rows = all(`SELECT c.id, c.candidate_code AS candidateCode, c.school_id AS schoolId, s.matricule,
      s.first_name AS firstName, s.last_name AS lastName, cl.name AS className, t.name AS schoolName,
      r.average AS average, r.decision AS decision
    FROM national_exam_candidates c
    JOIN students s ON s.id = c.student_id AND s.school_id = c.school_id
    LEFT JOIN classes cl ON cl.id = s.class_id AND cl.school_id = s.school_id
    LEFT JOIN tenants t ON t.id = c.school_id
    LEFT JOIN national_exam_results r ON r.candidate_id = c.id
    WHERE c.session_id = ? ${schoolId ? 'AND c.school_id = ?' : ''}
    ORDER BY t.name COLLATE NOCASE, s.last_name COLLATE NOCASE, s.first_name COLLATE NOCASE`,
  session.id, ...(schoolId ? [schoolId] : []));
  // Les résultats ne sortent de la plateforme qu'après publication.
  const published = session.status === PUBLISHED;
  res.json({
    session: sessionPayload(session),
    candidates: rows.map((row) => ({
      id: row.id,
      candidateCode: row.candidateCode,
      schoolId: row.schoolId,
      schoolName: row.schoolName,
      matricule: row.matricule,
      studentName: `${row.firstName} ${row.lastName}`,
      className: row.className,
      average: platform || published ? row.average : null,
      decision: platform || published ? row.decision : null,
      mention: row.average !== null && row.average !== undefined ? mentionOf(row.average, session.passing_average) : null,
    })),
  });
}));

router.delete('/sessions/:id/candidates/:candidateId', asyncHandler(async (req, res) => {
  const session = sessionOrThrow(req.params.id);
  const candidate = get('SELECT id, school_id AS schoolId FROM national_exam_candidates WHERE id = ? AND session_id = ?', req.params.candidateId, session.id);
  if (!candidate) throw notFound('Candidat introuvable.');
  const platform = isPlatform(req.user) && ['owner', 'manager'].includes(platformRoleOf(req.user));
  if (!platform && (req.user.role !== 'admin' || schoolOf(req.user) !== candidate.schoolId)) {
    throw forbidden('Seule la direction de cet établissement peut retirer ce candidat.');
  }
  if (session.status !== 'inscriptions') throw conflict('Les inscriptions sont closes : le candidat ne peut plus être retiré.');
  run('DELETE FROM national_exam_candidates WHERE id = ?', candidate.id);
  recordAudit({ req, schoolId: candidate.schoolId, action: 'examen_national.candidat_retire', entity: 'national_exam_candidate', entityId: candidate.id });
  res.json({ ok: true });
}));

const resultsSchema = z.object({
  results: z.array(z.object({
    candidateCode: z.string().min(4).max(40),
    average: z.coerce.number().min(0).max(20),
  })).min(1).max(5000),
});

router.put('/sessions/:id/results', requirePlatform('owner', 'manager', 'centre_correction'), asyncHandler(async (req, res) => {
  const session = sessionOrThrow(req.params.id);
  if (session.status === PUBLISHED) throw conflict('Les résultats sont publiés : retirez la publication avant de les modifier.');
  const { results } = parseBody(resultsSchema, req.body ?? {});
  const at = now();
  const seen = new Set();
  const saved = [];
  for (const entry of results) {
    const code = entry.candidateCode.trim().toUpperCase();
    if (seen.has(code)) throw badRequest(`Code candidat en double : ${code}.`);
    seen.add(code);
    const candidate = get('SELECT id FROM national_exam_candidates WHERE session_id = ? AND candidate_code = ?', session.id, code);
    if (!candidate) throw badRequest(`Code candidat inconnu dans cette session : ${code}.`);
    const decision = entry.average >= session.passing_average ? 'admis' : 'ajourne';
    run(`INSERT INTO national_exam_results (candidate_id, average, decision, entered_by, entered_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(candidate_id) DO UPDATE SET average = excluded.average, decision = excluded.decision,
           entered_by = excluded.entered_by, entered_at = excluded.entered_at`,
    candidate.id, entry.average, decision, req.user.id, at);
    saved.push({ candidateCode: code, average: entry.average, decision });
  }
  run('UPDATE national_exam_sessions SET updated_at = ? WHERE id = ?', at, session.id);
  recordAudit({ req, action: 'examen_national.resultats_saisis', entity: 'national_exam_session', entityId: session.id, after: { count: saved.length } });
  res.json({ saved: saved.length, results: saved });
}));

export { publicRouter as publicNationalExamRouter, router as nationalExamRouter };
