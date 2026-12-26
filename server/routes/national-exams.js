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
import { createPartnerKey, partnerKeyView, recentPartnerCalls, PARTNER_SCOPES } from '../partnerApi.js';
import { matriculeRuleFor, nationalMatriculeError } from '../countryMatricule.js';
import { renderResultPdfDataUrl } from '../nationalResultPdf.js';
import { buildZip } from '../zipStore.js';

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
  publishAt: row.publish_at ?? null,
  publishApplied: Boolean(row.publish_applied),
  endAt: row.end_at ?? null,
});

const MAX_SCHEDULE_DAYS = 366;

/**
 * Publication automatique : à l'heure programmée, la session passe « publiée » et « active »,
 * uniquement si au moins un résultat est saisi. Appelée avant chaque lecture, sans tâche de fond.
 * Une désactivation manuelle annule la programmation en attente ; une fois appliquée,
 * elle n'est jamais rejouée.
 */
const DUE_SCHEDULE_SQL = `publish_at IS NOT NULL AND publish_applied = 0 AND publish_at <= ? AND status <> ?
      AND EXISTS (SELECT 1 FROM national_exam_results r JOIN national_exam_candidates c ON c.id = r.candidate_id WHERE c.session_id = national_exam_sessions.id)`;

export function applyScheduledPublications(at = new Date().toISOString()) {
  const due = all(`SELECT id FROM national_exam_sessions WHERE ${DUE_SCHEDULE_SQL}`, at, PUBLISHED);
  run(`UPDATE national_exam_sessions SET status = ?, availability = ?, published_at = ?, publish_applied = 1, updated_at = ?
    WHERE ${DUE_SCHEDULE_SQL}`,
  PUBLISHED, AVAILABLE, at, at, at, PUBLISHED);
  applyScheduledEnds(at);
  ensureNationalResultPdfs();
  // Le passage ne concerne que les sessions qui viennent de devenir publiées.
  for (const { id } of due) applyExamPassagesSafely(id);
}

/**
 * Crée le relevé PDF de chaque résultat publié, une seule fois par candidat.
 * Appelée à chaque publication (manuelle ou programmée) ; un échec ne bloque jamais la lecture.
 */
export function ensureNationalResultPdfs(at = new Date()) {
  const rows = all(`SELECT c.id AS candidateId, c.candidate_code AS candidateCode, c.session_id AS sessionId,
      c.school_id AS schoolId, s.id AS studentId, s.first_name AS firstName, s.last_name AS lastName,
      s.matricule AS matricule, s.national_matricule AS nationalMatricule, cl.name AS className, t.name AS schoolName,
      sess.exam_name AS examName, sess.exam_year AS examYear, sess.country_name AS countryName,
      sess.passing_average AS passing, r.average AS average, r.decision AS decision
    FROM national_exam_results r
    JOIN national_exam_candidates c ON c.id = r.candidate_id
    JOIN national_exam_sessions sess ON sess.id = c.session_id AND sess.status = ?
    JOIN students s ON s.id = c.student_id AND s.school_id = c.school_id
    LEFT JOIN classes cl ON cl.id = s.class_id AND cl.school_id = s.school_id
    LEFT JOIN tenants t ON t.id = c.school_id
    WHERE NOT EXISTS (SELECT 1 FROM national_exam_result_pdfs p WHERE p.candidate_id = c.id)`, PUBLISHED);
  for (const row of rows) {
    try {
      const data = renderResultPdfDataUrl({
        countryName: row.countryName,
        examName: row.examName,
        examYear: row.examYear,
        schoolName: row.schoolName,
        className: row.className,
        studentName: `${row.firstName} ${row.lastName}`,
        matricule: row.matricule,
        nationalMatricule: row.nationalMatricule,
        candidateCode: row.candidateCode,
        average: row.average,
        mention: mentionOf(row.average, row.passing),
        decision: row.decision,
        passing: row.passing,
      }, { issuedAt: at });
      const fileName = `resultat-${row.examName}-${row.examYear}-${row.candidateCode}.pdf`.replace(/[^A-Za-z0-9._-]+/g, '-');
      run(`INSERT OR IGNORE INTO national_exam_result_pdfs(candidate_id, session_id, school_id, student_id, file_name, data, created_at)
        VALUES(?,?,?,?,?,?,?)`, row.candidateId, row.sessionId, row.schoolId, row.studentId, fileName, data, now());
    } catch (error) {
      console.error('[examens] relevé PDF non généré', row.candidateCode, error?.message);
    }
  }
}

/** Résultats consultables par un élève : examen publié, actif et non échu, avec son relevé PDF. */
export function consultableNationalResultsOf(studentId, schoolId) {
  applyScheduledPublications();
  return all(`SELECT c.id AS candidateId, c.candidate_code AS candidateCode, sess.exam_name AS examName,
      sess.exam_year AS examYear, sess.country_name AS countryName, sess.end_at AS endAt,
      sess.passing_average AS passing, r.average AS average, r.decision AS decision
    FROM national_exam_candidates c
    JOIN national_exam_sessions sess ON sess.id = c.session_id
    JOIN national_exam_results r ON r.candidate_id = c.id
    JOIN national_exam_result_pdfs p ON p.candidate_id = c.id
    WHERE c.student_id = ? AND c.school_id = ? AND sess.status = ? AND sess.availability = ?
      AND (sess.end_at IS NULL OR sess.end_at > ?)
    ORDER BY sess.exam_year DESC, sess.exam_name COLLATE NOCASE`,
  studentId, schoolId, PUBLISHED, AVAILABLE, now())
    .map((row) => ({ ...row, mention: mentionOf(row.average, row.passing) }));
}

/** Relevé PDF d'un candidat de l'élève, seulement si le résultat est encore consultable. */
export function consultableResultPdfOf(candidateId, studentId, schoolId) {
  applyScheduledPublications();
  return get(`SELECT p.file_name AS fileName, p.data AS data
    FROM national_exam_result_pdfs p
    JOIN national_exam_candidates c ON c.id = p.candidate_id
    JOIN national_exam_sessions sess ON sess.id = c.session_id
    WHERE p.candidate_id = ? AND c.student_id = ? AND c.school_id = ? AND sess.status = ? AND sess.availability = ?
      AND (sess.end_at IS NULL OR sess.end_at > ?)`,
  candidateId, studentId, schoolId, PUBLISHED, AVAILABLE, now()) ?? null;
}

const PASSAGE_DONE = 'applique';
const PASSAGE_TO_DO = 'a_traiter';

/**
 * Décision de passage d'un candidat publié. Seuls les admis changent de classe, et
 * seulement quand le parcours du niveau est configuré par l'établissement, qu'il ne
 * mène pas à une fin de cycle, et qu'une place est libre dans la classe cible.
 * Tout autre cas est signalé « à traiter » : rien n'est déplacé à l'aveugle.
 */
export function passageOutcomeFor(row) {
  if (row.decision !== 'admis') {
    return { decision: 'redoublement', status: PASSAGE_DONE, targetClassId: null, reason: 'Ajourné : reste dans sa classe.' };
  }
  const hold = (reason) => ({ decision: 'a_traiter', status: PASSAGE_TO_DO, targetClassId: null, reason });
  if (row.studentType === 'etudiant') return hold('Niveau universitaire : passage à décider par la direction.');
  const sourceLevel = String(row.sourceLevel ?? '').trim();
  if (!sourceLevel) return hold('Aucune classe enregistrée pour cet élève.');
  const path = get('SELECT target_level AS targetLevel, graduates FROM promotion_paths WHERE school_id = ? AND source_level = ?', row.schoolId, sourceLevel);
  if (!path) return hold(`Parcours de passage non configuré pour ${sourceLevel}.`);
  if (path.graduates) return hold('Fin de cycle : décision à prendre par la direction.');
  const target = String(path.targetLevel ?? '').trim();
  const classes = all(`SELECT c.id, c.name, c.level, c.capacity,
      (SELECT COUNT(*) FROM students s WHERE s.class_id = c.id AND s.school_id = c.school_id AND s.status = 'actif') AS active
    FROM classes c WHERE c.school_id = ? ORDER BY c.name COLLATE NOCASE`, row.schoolId)
    .filter((item) => String(item.level ?? '').trim() === target);
  if (!classes.length) return hold(`Aucune classe de destination en ${target}.`);
  // Même répartition que le passage annuel : la classe la moins remplie d'abord.
  const seat = [...classes]
    .sort((left, right) => Number(left.active) - Number(right.active) || String(left.name).localeCompare(String(right.name), 'fr'))
    .find((item) => !(Number(item.capacity) > 0) || Number(item.active) < Number(item.capacity));
  if (!seat) return hold(`Aucune place disponible en ${target}.`);
  return { decision: 'promu', status: PASSAGE_DONE, targetClassId: seat.id, reason: `Admis à l’examen national : passage en ${target}.` };
}

/**
 * Crée une décision de passage pour chaque candidat publié, une seule fois.
 * Appelée au moment de la publication ; un échec ne bloque jamais la publication.
 */
export function applyExamPassages(sessionId) {
  if (!sessionId) return;
  const rows = all(`SELECT c.id AS candidateId, c.session_id AS sessionId, c.school_id AS schoolId,
      s.id AS studentId, s.student_type AS studentType, s.class_id AS classId, cl.level AS sourceLevel, r.decision AS decision
    FROM national_exam_results r
    JOIN national_exam_candidates c ON c.id = r.candidate_id
    JOIN national_exam_sessions sess ON sess.id = c.session_id AND sess.status = ?
    JOIN students s ON s.id = c.student_id AND s.school_id = c.school_id AND s.status = 'actif'
    LEFT JOIN classes cl ON cl.id = s.class_id AND cl.school_id = s.school_id
    WHERE c.session_id = ? AND NOT EXISTS (SELECT 1 FROM national_exam_passages p WHERE p.candidate_id = c.id)
    ORDER BY c.id`, PUBLISHED, sessionId);
  for (const row of rows) {
    const at = now();
    const outcome = passageOutcomeFor(row);
    run(`INSERT OR IGNORE INTO national_exam_passages(candidate_id, session_id, school_id, student_id, decision, status,
        source_class_id, target_class_id, reason, applied_at) VALUES(?,?,?,?,?,?,?,?,?,?)`,
    row.candidateId, row.sessionId, row.schoolId, row.studentId, outcome.decision, outcome.status,
    row.classId ?? null, outcome.targetClassId, outcome.reason, at);
    if (outcome.targetClassId) {
      run('UPDATE students SET class_id = ?, updated_at = ? WHERE id = ? AND school_id = ?', outcome.targetClassId, at, row.studentId, row.schoolId);
    }
    recordAudit({
      schoolId: row.schoolId, tenantId: row.schoolId, action: 'examen_national.passage', entity: 'national_exam_candidate',
      entityId: row.candidateId, after: { decision: outcome.decision, status: outcome.status, targetClassId: outcome.targetClassId },
    });
  }
}

export function applyExamPassagesSafely(sessionId) {
  try {
    applyExamPassages(sessionId);
  } catch (error) {
    console.error('[examens] passage non appliqué', error?.message);
  }
}

/**
 * Fin de consultation : à l'échéance, un examen « active » passe « desactivee ».
 * Même principe que la publication : appliqué à chaque lecture, sans tâche de fond.
 * Un examen désactivé ou en attente n'est pas touché ; sa réactivation exige une nouvelle fin.
 */
export function applyScheduledEnds(at = new Date().toISOString()) {
  run('UPDATE national_exam_sessions SET availability = ?, updated_at = ? WHERE end_at IS NOT NULL AND end_at <= ? AND availability = ?',
    HIDDEN, at, at, AVAILABLE);
}

/** Annule une programmation qui n'a pas encore été appliquée. */
function cancelPendingSchedule(sessionId) {
  run('UPDATE national_exam_sessions SET publish_at = NULL, updated_at = ? WHERE id = ? AND publish_applied = 0', now(), sessionId);
}

/** Vue publique d'une session : pas de statut interne, seulement ce que le public peut savoir. */
const publicSessionPayload = (row) => ({
  id: row.id,
  examName: row.exam_name,
  examYear: row.exam_year,
  // « active » : consultation ouverte dès publication ; « attente » : annoncée seulement.
  availability: row.availability ?? 'attente',
  published: row.status === PUBLISHED,
  consultable: row.status === PUBLISHED && (row.availability ?? 'attente') === AVAILABLE,
  publishAt: row.publish_at && !row.publish_applied ? row.publish_at : null,
  endAt: row.availability === AVAILABLE && row.end_at ? row.end_at : null,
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
  applyScheduledPublications();
  const rows = all(`SELECT DISTINCT country_code AS code, country_name AS name FROM national_exam_sessions
    WHERE availability <> ? ORDER BY country_name COLLATE NOCASE`, HIDDEN);
  res.json({ countries: rows });
}));

publicRouter.get('/sessions', asyncHandler(async (req, res) => {
  const country = String(req.query.country ?? '').toUpperCase();
  if (!AFRICAN_COUNTRY_BY_CODE.has(country)) throw badRequest('Choisissez un pays.');
  applyScheduledPublications();
  const rows = all(`SELECT * FROM national_exam_sessions WHERE country_code = ? AND availability <> ?
    ORDER BY exam_year DESC, exam_name COLLATE NOCASE`, country, HIDDEN);
  res.json({ serverNow: now(), matriculeRule: matriculeRuleFor(country), sessions: rows.map(publicSessionPayload) });
}));

/**
 * Recherche publique d'un candidat (code candidat + matricule).
 * Renvoie toujours l'identité de l'élève si l'examen est visible ; le résultat n'est joint
 * qu'une fois la session publiée et consultable. Renvoie null si rien ne correspond.
 */
export function candidateLookupOf({ sessionId, candidateCode, matricule }) {
  applyScheduledPublications();
  const row = get(`SELECT c.candidate_code AS candidateCode, s.first_name AS firstName, s.last_name AS lastName,
      t.name AS schoolName, cl.name AS className, sess.exam_name AS examName, sess.exam_year AS examYear, sess.country_name AS countryName,
      sess.passing_average AS passing, sess.status AS status, sess.availability AS availability, r.average AS average, r.decision AS decision
    FROM national_exam_candidates c
    JOIN national_exam_sessions sess ON sess.id = c.session_id
    JOIN students s ON s.id = c.student_id AND s.school_id = c.school_id
    LEFT JOIN classes cl ON cl.id = s.class_id
    LEFT JOIN tenants t ON t.id = c.school_id
    LEFT JOIN national_exam_results r ON r.candidate_id = c.id
    WHERE c.session_id = ? AND c.candidate_code = ? AND (s.matricule = ? OR s.national_matricule = ?)`,
  sessionId, candidateCode.trim().toUpperCase(), matricule.trim(), matricule.trim());
  if (!row || row.availability === HIDDEN) return null;
  const student = {
    candidateCode: row.candidateCode,
    candidateName: `${row.firstName} ${row.lastName}`,
    schoolName: row.schoolName,
    className: row.className ?? null,
    examName: row.examName,
    examYear: row.examYear,
    countryName: row.countryName,
  };
  const sessionOpen = row.status === PUBLISHED && row.availability === AVAILABLE;
  const hasResult = row.average !== null && row.average !== undefined;
  const published = sessionOpen && hasResult;
  // reason : 'saisie' = note pas encore entrée pour cet élève ; 'publication' = examen pas encore publié.
  const reason = published ? null : (sessionOpen ? 'saisie' : 'publication');
  return {
    student,
    published,
    reason,
    result: published ? { ...student, average: row.average, decision: row.decision, mention: mentionOf(row.average, row.passing) } : null,
  };
}

/** Résultat publié d'un candidat, ou null. Même règle pour la page publique et pour l'API partenaire. */
export function publishedResultOf(input) {
  return candidateLookupOf(input)?.result ?? null;
}

/** Sessions visibles du public pour un pays (sans statut interne). */
export function publicSessionsOf(countryCode) {
  applyScheduledPublications();
  const rows = all(`SELECT * FROM national_exam_sessions WHERE country_code = ? AND availability <> ?
    ORDER BY exam_year DESC, exam_name COLLATE NOCASE`, countryCode, HIDDEN);
  return rows.map(publicSessionPayload);
}

publicRouter.post('/lookup', asyncHandler(async (req, res) => {
  if (tooManyAttempts(req.ip)) {
    return res.status(429).json({ error: 'Trop de tentatives. Réessayez dans quelques minutes.' });
  }
  const data = parseBody(z.object({
    sessionId: z.string().min(1).max(80),
    candidateCode: z.string().min(4).max(40),
    matricule: z.string().min(1).max(40),
  }), req.body ?? {});
  const found = candidateLookupOf(data);
  if (!found) return res.status(404).json({ error: 'Aucun candidat ne correspond à ces identifiants.' });
  res.json(found);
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
  const result = publishedResultOf(data);
  if (!result) return res.status(404).json({ error: UNAVAILABLE });
  res.json({ result });
}));

/* --------------------------- Espace connecté --------------------------- */

const router = Router();

/** Résultats de l'établissement : réservés à la direction, uniquement après publication. */
function schoolResultsScope(req) {
  const schoolId = req.user?.role === 'admin' ? schoolOf(req.user) : null;
  if (!schoolId) throw forbidden('Réservé à la direction de l’établissement.');
  return schoolId;
}

const SCHOOL_RESULT_SELECT = `SELECT c.id AS candidateId, c.candidate_code AS candidateCode, c.session_id AS sessionId,
    sess.exam_name AS examName, sess.exam_year AS examYear, sess.country_name AS countryName, sess.passing_average AS passing,
    s.first_name AS firstName, s.last_name AS lastName, s.matricule AS matricule, s.national_matricule AS nationalMatricule,
    COALESCE(sc.level, cl.level) AS level, COALESCE(sc.name, cl.name) AS className,
    r.average AS average, r.decision AS decision,
    p.decision AS passageDecision, p.status AS passageStatus, p.reason AS passageReason, tc.name AS targetClassName,
    (SELECT COUNT(*) FROM national_exam_result_pdfs pd WHERE pd.candidate_id = c.id) AS pdfCount
  FROM national_exam_results r
  JOIN national_exam_candidates c ON c.id = r.candidate_id
  JOIN national_exam_sessions sess ON sess.id = c.session_id AND sess.status = ?
  JOIN students s ON s.id = c.student_id AND s.school_id = c.school_id
  LEFT JOIN classes cl ON cl.id = s.class_id AND cl.school_id = s.school_id
  LEFT JOIN national_exam_passages p ON p.candidate_id = c.id
  LEFT JOIN classes sc ON sc.id = p.source_class_id AND sc.school_id = c.school_id
  LEFT JOIN classes tc ON tc.id = p.target_class_id AND tc.school_id = c.school_id
  WHERE c.school_id = ?`;

function schoolResultItem(row) {
  return {
    candidateId: row.candidateId,
    candidateCode: row.candidateCode,
    sessionId: row.sessionId,
    examName: row.examName,
    examYear: row.examYear,
    countryName: row.countryName,
    level: row.level ?? null,
    className: row.className ?? null,
    studentName: `${row.firstName} ${row.lastName}`.trim(),
    matricule: row.matricule,
    nationalMatricule: row.nationalMatricule ?? null,
    average: row.average,
    mention: mentionOf(row.average, row.passing),
    decision: row.decision,
    hasPdf: row.pdfCount > 0,
    pdfUrl: row.pdfCount > 0 ? `/api/national-exams/school/results/${row.candidateId}/pdf` : null,
    passage: row.passageDecision ? {
      decision: row.passageDecision,
      status: row.passageStatus,
      reason: row.passageReason ?? null,
      targetClassName: row.targetClassName ?? null,
    } : null,
  };
}

const pdfBytesOf = (data) => {
  const match = String(data ?? '').match(/^data:application\/pdf;base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!match) throw notFound('Relevé introuvable.');
  return Buffer.from(match[1], 'base64');
};

router.get('/school/results', asyncHandler(async (req, res) => {
  const schoolId = schoolResultsScope(req);
  const rows = all(`${SCHOOL_RESULT_SELECT}
    ORDER BY sess.exam_year DESC, sess.exam_name COLLATE NOCASE, COALESCE(sc.level, cl.level) COLLATE NOCASE,
      s.last_name COLLATE NOCASE, s.first_name COLLATE NOCASE`, PUBLISHED, schoolId);
  res.set('Cache-Control', 'private, no-store');
  res.json({ items: rows.map(schoolResultItem) });
}));

router.get('/school/results/archive', asyncHandler(async (req, res) => {
  const schoolId = schoolResultsScope(req);
  const sessionId = String(req.query.sessionId ?? '').trim();
  const level = String(req.query.level ?? '').trim();
  if (!sessionId || !level) throw badRequest('Choisissez une session et un niveau.');
  const rows = all(`${SCHOOL_RESULT_SELECT} AND c.session_id = ?`, PUBLISHED, schoolId, sessionId)
    .filter((row) => String(row.level ?? '').trim() === level);
  const entries = [];
  for (const row of rows) {
    const doc = get('SELECT data FROM national_exam_result_pdfs WHERE candidate_id = ? AND school_id = ?', row.candidateId, schoolId);
    if (!doc) continue;
    const safe = `${row.lastName}-${row.firstName}`.normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
    entries.push({ name: `${safe || 'eleve'}-${row.candidateCode}.pdf`, data: pdfBytesOf(doc.data) });
  }
  if (!entries.length) throw notFound('Aucun relevé disponible pour ce niveau.');
  const first = rows[0];
  const fileName = `releves-${first.examName}-${first.examYear}-${level}.zip`.replace(/[^A-Za-z0-9._-]+/g, '-');
  res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${fileName}"`, 'Cache-Control': 'private, no-store' });
  res.send(buildZip(entries));
}));

router.get('/school/results/:candidateId/pdf', asyncHandler(async (req, res) => {
  const schoolId = schoolResultsScope(req);
  const doc = get(`SELECT pd.file_name AS fileName, pd.data AS data FROM national_exam_result_pdfs pd
    JOIN national_exam_candidates c ON c.id = pd.candidate_id
    JOIN national_exam_sessions sess ON sess.id = c.session_id AND sess.status = ?
    WHERE pd.candidate_id = ? AND pd.school_id = ?`, PUBLISHED, req.params.candidateId, schoolId);
  if (!doc) throw notFound('Relevé introuvable.');
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${doc.fileName.replace(/"/g, '')}"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
  res.send(pdfBytesOf(doc.data));
}));

router.get('/sessions', asyncHandler(async (req, res) => {
  applyScheduledPublications();
  const rows = all('SELECT * FROM national_exam_sessions ORDER BY exam_year DESC, country_name COLLATE NOCASE, exam_name COLLATE NOCASE');
  const school = schoolOf(req.user);
  const counts = new Map(all(`SELECT session_id AS id, COUNT(*) AS count FROM national_exam_candidates
    ${isPlatform(req.user) ? '' : 'WHERE school_id = ?'} GROUP BY session_id`,
  ...(isPlatform(req.user) ? [] : [school])).map((row) => [row.id, row.count]));
  const withResults = new Set(all(`SELECT DISTINCT c.session_id AS id FROM national_exam_results r
    JOIN national_exam_candidates c ON c.id = r.candidate_id`).map((row) => row.id));
  const pdfCounts = new Map(all('SELECT session_id AS id, COUNT(*) AS count FROM national_exam_result_pdfs GROUP BY session_id')
    .map((row) => [row.id, row.count]));
  res.json({
    serverNow: now(),
    sessions: rows.map((row) => ({
      ...sessionPayload(row),
      candidateCount: counts.get(row.id) ?? 0,
      hasResults: withResults.has(row.id),
      resultPdfCount: pdfCounts.get(row.id) ?? 0,
    })),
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
  cancelPendingSchedule(session.id);
  // Publier rend les résultats consultables tout de suite : l'examen passe « active ».
  const availability = status === PUBLISHED ? AVAILABLE : (session.availability ?? 'attente');
  run('UPDATE national_exam_sessions SET status = ?, published_at = ?, availability = ?, updated_at = ? WHERE id = ?',
    status, status === PUBLISHED ? at : null, availability, at, session.id);
  applyScheduledEnds(at);
  ensureNationalResultPdfs();
  if (status === PUBLISHED) applyExamPassagesSafely(session.id);
  recordAudit({ req, action: 'examen_national.statut', entity: 'national_exam_session', entityId: session.id,
    before: { status: session.status, availability: session.availability ?? 'attente' }, after: { status, availability } });
  res.json({ session: sessionPayload(sessionOrThrow(session.id)) });
}));

const scheduleSchema = z.object({ publishAt: z.string().nullable() });

/** Programme la publication automatique (ou annule la programmation en attente). */
router.patch('/sessions/:id/schedule', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  const session = sessionOrThrow(req.params.id);
  const { publishAt } = parseBody(scheduleSchema, req.body ?? {});
  if (publishAt === null) {
    if (session.publish_applied) throw conflict('La publication programmée a déjà été effectuée. Retirez la publication pour l’annuler.');
    cancelPendingSchedule(session.id);
    recordAudit({ req, action: 'examen_national.programmation', entity: 'national_exam_session', entityId: session.id, before: { publishAt: session.publish_at ?? null }, after: { publishAt: null } });
    return res.json({ session: sessionPayload(sessionOrThrow(session.id)) });
  }
  if (session.status === PUBLISHED) throw conflict('Les résultats sont déjà publiés.');
  const when = new Date(publishAt);
  if (Number.isNaN(when.getTime())) throw badRequest('Date de publication invalide.');
  const nowMs = Date.now();
  if (when.getTime() <= nowMs + 60_000) throw badRequest('La publication doit être programmée au moins une minute à l’avance.');
  if (when.getTime() > nowMs + MAX_SCHEDULE_DAYS * 86_400_000) throw badRequest('La publication ne peut pas être programmée au-delà d’un an.');
  if (session.end_at && when.getTime() >= Date.parse(session.end_at)) throw badRequest('La publication doit avoir lieu avant la fin de consultation.');
  run('UPDATE national_exam_sessions SET publish_at = ?, publish_applied = 0, updated_at = ? WHERE id = ?', when.toISOString(), now(), session.id);
  recordAudit({ req, action: 'examen_national.programmation', entity: 'national_exam_session', entityId: session.id, before: { publishAt: session.publish_at ?? null }, after: { publishAt: when.toISOString() } });
  res.json({ session: sessionPayload(sessionOrThrow(session.id)) });
}));

const endSchema = z.object({ endAt: z.string().nullable() });

/** Fin de consultation programmée : à l'échéance, l'examen se désactive seul. */
router.patch('/sessions/:id/end', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  const session = sessionOrThrow(req.params.id);
  const { endAt } = parseBody(endSchema, req.body ?? {});
  if (endAt === null) {
    run('UPDATE national_exam_sessions SET end_at = NULL, updated_at = ? WHERE id = ?', now(), session.id);
    recordAudit({ req, action: 'examen_national.fin_programmee', entity: 'national_exam_session', entityId: session.id, before: { endAt: session.end_at ?? null }, after: { endAt: null } });
    return res.json({ session: sessionPayload(sessionOrThrow(session.id)) });
  }
  const when = new Date(endAt);
  if (Number.isNaN(when.getTime())) throw badRequest('Date de fin invalide.');
  const nowMs = Date.now();
  if (when.getTime() <= nowMs + 60_000) throw badRequest('La fin de consultation doit être au moins une minute après maintenant.');
  if (when.getTime() > nowMs + MAX_SCHEDULE_DAYS * 86_400_000) throw badRequest('La fin de consultation ne peut pas dépasser un an.');
  if (session.publish_at && !session.publish_applied && when.getTime() <= Date.parse(session.publish_at)) throw badRequest('La fin doit être après la publication programmée.');
  run('UPDATE national_exam_sessions SET end_at = ?, updated_at = ? WHERE id = ?', when.toISOString(), now(), session.id);
  recordAudit({ req, action: 'examen_national.fin_programmee', entity: 'national_exam_session', entityId: session.id, before: { endAt: session.end_at ?? null }, after: { endAt: when.toISOString() } });
  res.json({ session: sessionPayload(sessionOrThrow(session.id)) });
}));

const availabilitySchema = z.object({ availability: z.enum(AVAILABILITY, { errorMap: () => ({ message: 'Disponibilité invalide.' }) }) });

/** Disponibilité de la session sur la page publique : active, en attente ou désactivée. */
router.patch('/sessions/:id/availability', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  const session = sessionOrThrow(req.params.id);
  const { availability } = parseBody(availabilitySchema, req.body ?? {});
  if (availability === AVAILABLE && session.end_at && Date.parse(session.end_at) <= Date.now()) {
    throw badRequest('La fin de consultation est passée : modifiez-la avant d’activer l’examen.');
  }
  if (availability !== AVAILABLE) cancelPendingSchedule(session.id);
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

/* ----------------- Matricule national de l'élève ----------------- */

// Saisie par la direction de l'établissement de l'élève (ou par l'administration de la plateforme).
router.put('/students/:studentId/national-matricule', asyncHandler(async (req, res) => {
  const student = get('SELECT id, school_id AS schoolId, national_matricule AS nationalMatricule FROM students WHERE id = ?', req.params.studentId);
  if (!student) throw notFound('Élève introuvable.');
  const platform = isPlatform(req.user) && ['owner', 'manager'].includes(platformRoleOf(req.user));
  if (!platform && !(req.user.role === 'admin' && schoolOf(req.user) === student.schoolId)) {
    throw forbidden('Seule la direction de l’établissement de l’élève peut saisir son matricule national.');
  }
  const { nationalMatricule } = parseBody(z.object({ nationalMatricule: z.string().trim().max(40).nullable() }), req.body ?? {});
  const value = nationalMatricule || null;
  if (value) {
    const tenant = get('SELECT country_code AS countryCode FROM tenants WHERE id = ?', student.schoolId);
    const error = nationalMatriculeError(tenant?.countryCode, value);
    if (error) throw badRequest(error);
    const taken = get('SELECT id FROM students WHERE national_matricule = ? AND id <> ?', value, student.id);
    if (taken) throw conflict('Ce matricule national est déjà attribué à un autre élève.');
  }
  run('UPDATE students SET national_matricule = ? WHERE id = ?', value, student.id);
  recordAudit({ req, action: 'examen_national.matricule_national', entity: 'student', entityId: student.id,
    before: { nationalMatricule: student.nationalMatricule ?? null }, after: { nationalMatricule: value } });
  res.json({ nationalMatricule: value });
}));

/* ----------------- Clés partenaires (accord écrit obligatoire) ----------------- */

const partnerKeySchema = z.object({
  name: z.string().trim().min(3, 'Nom du partenaire requis.').max(120),
  organisation: z.string().trim().min(2, 'Organisation requise.').max(160),
  agreementRef: z.string().trim().min(3, 'Référence de l’accord écrit requise.').max(120),
  agreementDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date de l’accord invalide.'),
});

// Réservé au propriétaire : une clé ne se crée pas sans accord écrit sur les données partagées.
router.get('/partner-keys', requirePlatform('owner'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const since = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
  const rows = all('SELECT * FROM partner_api_keys ORDER BY created_at DESC');
  res.json({ keys: rows.map((row) => partnerKeyView(row, since)), scopes: PARTNER_SCOPES });
}));

router.post('/partner-keys', requirePlatform('owner'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const data = parseBody(partnerKeySchema, req.body ?? {});
  const created = createPartnerKey({ ...data, actorId: req.user.id });
  recordAudit({
    req, action: 'partenaire.cle_creee', entity: 'partner_api_key', entityId: created.id,
    after: { name: data.name, organisation: data.organisation, agreementRef: data.agreementRef, agreementDate: data.agreementDate },
  });
  const row = get('SELECT * FROM partner_api_keys WHERE id = ?', created.id);
  res.status(201).json({ key: created.key, record: partnerKeyView(row, new Date(0).toISOString()) });
}));

router.post('/partner-keys/:id/revoke', requirePlatform('owner'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const row = get('SELECT * FROM partner_api_keys WHERE id = ?', req.params.id);
  if (!row) throw notFound('Clé introuvable.');
  if (row.revoked_at) throw conflict('Cette clé est déjà révoquée.');
  const { reason } = parseBody(z.object({
    reason: z.string().trim().min(5, 'Indiquez le motif de la révocation (5 caractères minimum).').max(300),
  }), req.body ?? {});
  run('UPDATE partner_api_keys SET revoked_at = ?, revoked_reason = ? WHERE id = ?', now(), reason, row.id);
  recordAudit({ req, action: 'partenaire.cle_revoquee', entity: 'partner_api_key', entityId: row.id, before: { revoked: false }, after: { revoked: true, motif: reason } });
  res.json({ revoked: true });
}));

router.get('/partner-keys/:id/calls', requirePlatform('owner'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const row = get('SELECT id FROM partner_api_keys WHERE id = ?', req.params.id);
  if (!row) throw notFound('Clé introuvable.');
  res.json({ calls: recentPartnerCalls(row.id) });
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

/** Niveau requis par un examen national (BEPC, Bac, CEPE) : sert de sélection automatique. */
function examLevelFor(examName = '') {
  const name = String(examName).toLowerCase();
  if (/bac|baccalau/.test(name)) return 'Terminale';
  if (/bepc/.test(name)) return '3ème';
  if (/cepe|\bcep\b/.test(name)) return 'CM2';
  return null;
}

const STUDENT_LEVEL_SQL = "COALESCE(NULLIF(TRIM(cl.level), ''), 'Sans niveau')";

/** Élève éligible à un examen : actif, rattaché à un établissement du même pays. */
function studentForExam(session, { studentId = null, matricule = null }) {
  const where = studentId ? 's.id = ?' : 's.matricule = ?';
  const key = studentId ?? matricule;
  return get(`SELECT s.id, s.matricule, s.status, s.first_name AS firstName, s.last_name AS lastName,
      s.school_id AS schoolId, t.name AS schoolName, t.country_code AS countryCode
    FROM students s JOIN tenants t ON t.id = s.school_id
    WHERE ${where}`, key);
}

/** Inscrit un élève et attribue son code candidat. Renvoie une raison de refus au lieu de lever une erreur. */
function enrollStudent(session, student, user, req) {
  if (!student) return { refused: 'Élève introuvable.' };
  if (student.status !== 'actif') return { refused: 'Élève non actif.' };
  if (student.countryCode !== session.country_code) return { refused: 'Établissement d’un autre pays que l’examen.' };
  if (get('SELECT id FROM national_exam_candidates WHERE session_id = ? AND student_id = ?', session.id, student.id)) {
    return { refused: 'Déjà inscrit à cette session.' };
  }
  const id = uid('nec');
  const code = newCandidateCode(session.country_code, session.exam_year);
  run(`INSERT INTO national_exam_candidates (id, session_id, school_id, student_id, candidate_code, registered_by, registered_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`, id, session.id, student.schoolId, student.id, code, user.id, now());
  recordAudit({ req, schoolId: student.schoolId, action: 'examen_national.candidat_inscrit', entity: 'national_exam_candidate', entityId: id, after: { sessionId: session.id, studentId: student.id } });
  return {
    created: { studentId: student.id, candidateId: id, candidateCode: code, studentName: `${student.firstName} ${student.lastName}`, schoolName: student.schoolName, matricule: student.matricule },
  };
}

const bulkRegisterSchema = z.object({
  studentIds: z.array(z.string().trim().min(1).max(80)).min(1, 'Sélectionnez au moins un élève.').max(1000),
});

// Inscription groupée : élèves choisis par niveau, par établissement ou par recherche (super-administration).
router.post('/sessions/:id/candidates/bulk', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  const session = sessionOrThrow(req.params.id);
  const data = parseBody(bulkRegisterSchema, req.body ?? {});
  if (session.status !== 'inscriptions') throw conflict('Les inscriptions de cette session sont fermées.');
  const created = [];
  const skipped = [];
  for (const studentId of [...new Set(data.studentIds)]) {
    const outcome = enrollStudent(session, studentForExam(session, { studentId }), req.user, req);
    if (outcome.created) created.push(outcome.created);
    else skipped.push({ studentId, reason: outcome.refused });
  }
  res.status(201).json({ created, skipped });
}));

const importSchema = z.object({
  matricules: z.array(z.string().trim().min(1).max(40)).min(1, 'Ajoutez au moins un matricule.').max(1000),
});

// Import d'une liste de matricules (collée ou fichier CSV/TXT) : inscrit les élèves reconnus, signale les autres.
router.post('/sessions/:id/candidates/import', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  const session = sessionOrThrow(req.params.id);
  const data = parseBody(importSchema, req.body ?? {});
  if (session.status !== 'inscriptions') throw conflict('Les inscriptions de cette session sont fermées.');
  const created = [];
  const skipped = [];
  for (const matricule of [...new Set(data.matricules)]) {
    const outcome = enrollStudent(session, studentForExam(session, { matricule }), req.user, req);
    if (outcome.created) created.push(outcome.created);
    else skipped.push({ matricule, reason: outcome.refused });
  }
  res.status(201).json({ created, skipped });
}));

// Élèves du pays de l'examen, par niveau et par établissement. Le niveau suggéré suit l'examen (BEPC, Bac, CEPE).
router.get('/sessions/:id/pool', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const session = sessionOrThrow(req.params.id);
  const level = req.query.level ? String(req.query.level).trim().slice(0, 40) : '';
  const counts = all(`SELECT ${STUDENT_LEVEL_SQL} AS level, t.id AS schoolId, t.name AS schoolName, COUNT(*) AS count
    FROM students s
    JOIN tenants t ON t.id = s.school_id AND t.country_code = ?
    LEFT JOIN classes cl ON cl.id = s.class_id AND cl.school_id = s.school_id
    WHERE s.status = 'actif'
    GROUP BY level, t.id ORDER BY t.name COLLATE NOCASE`, session.country_code);
  const levelTotals = new Map();
  for (const row of counts) levelTotals.set(row.level, (levelTotals.get(row.level) ?? 0) + row.count);
  const levels = [...levelTotals.entries()]
    .sort(([a], [b]) => levelRank(a) - levelRank(b) || a.localeCompare(b, 'fr'))
    .map(([name, count]) => ({ level: name, count }));
  const schools = [...new Map(counts.map((row) => [row.schoolId, { id: row.schoolId, name: row.schoolName }])).values()];
  let students = [];
  if (level) {
    students = all(`SELECT s.id, s.matricule, s.first_name AS firstName, s.last_name AS lastName, cl.name AS className,
        t.id AS schoolId, t.name AS schoolName, c.candidate_code AS candidateCode
      FROM students s
      JOIN tenants t ON t.id = s.school_id AND t.country_code = ?
      LEFT JOIN classes cl ON cl.id = s.class_id AND cl.school_id = s.school_id
      LEFT JOIN national_exam_candidates c ON c.student_id = s.id AND c.session_id = ?
      WHERE s.status = 'actif' AND ${STUDENT_LEVEL_SQL} = ?
      ORDER BY t.name COLLATE NOCASE, s.last_name COLLATE NOCASE, s.first_name COLLATE NOCASE
      LIMIT 1000`, session.country_code, session.id, level).map((row) => ({
      id: row.id,
      matricule: row.matricule,
      name: `${row.firstName} ${row.lastName}`,
      className: row.className,
      schoolId: row.schoolId,
      schoolName: row.schoolName,
      candidateCode: row.candidateCode ?? null,
    }));
  }
  res.json({
    session: sessionPayload(session),
    suggestedLevel: examLevelFor(session.exam_name),
    levels,
    schools,
    level: level || null,
    students,
  });
}));

// Recherche d'un élève par matricule : données, établissement, niveau et statut dans la session.
router.get('/students/lookup', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const matricule = String(req.query.matricule ?? '').trim();
  if (matricule.length < 2) throw badRequest('Saisissez un matricule.');
  const row = get(`SELECT s.id, s.matricule, s.status, s.first_name AS firstName, s.last_name AS lastName,
      s.school_id AS schoolId, t.name AS schoolName, t.country_code AS countryCode,
      cl.name AS className, ${STUDENT_LEVEL_SQL} AS level
    FROM students s
    JOIN tenants t ON t.id = s.school_id
    LEFT JOIN classes cl ON cl.id = s.class_id AND cl.school_id = s.school_id
    WHERE s.matricule = ?`, matricule);
  if (!row) throw notFound('Aucun élève ne porte ce matricule.');
  let candidateCode = null;
  let countryMatches = null;
  if (req.query.sessionId) {
    const session = sessionOrThrow(String(req.query.sessionId));
    countryMatches = session.country_code === row.countryCode;
    const candidate = get('SELECT candidate_code AS candidateCode FROM national_exam_candidates WHERE session_id = ? AND student_id = ?', session.id, row.id);
    candidateCode = candidate?.candidateCode ?? null;
  }
  res.json({
    student: {
      id: row.id, matricule: row.matricule, name: `${row.firstName} ${row.lastName}`, status: row.status,
      schoolId: row.schoolId, schoolName: row.schoolName, countryCode: row.countryCode, className: row.className, level: row.level,
    },
    candidateCode,
    countryMatches,
  });
}));

router.get('/sessions/:id/candidates', asyncHandler(async (req, res) => {
  const session = sessionOrThrow(req.params.id);
  const platform = isPlatform(req.user) && PLATFORM_READ_ROLES.includes(platformRoleOf(req.user));
  const schoolId = platform ? (req.query.schoolId ? String(req.query.schoolId) : null) : schoolOf(req.user);
  if (!platform && (req.user.role !== 'admin' || !schoolId)) throw forbidden('Réservé à la direction de l’établissement.');
  const rows = all(`SELECT c.id, c.candidate_code AS candidateCode, c.school_id AS schoolId, s.matricule,
      s.id AS studentId, s.national_matricule AS nationalMatricule,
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
      studentId: row.studentId,
      nationalMatricule: row.nationalMatricule ?? null,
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
