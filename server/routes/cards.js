import { Router } from 'express';
import { z } from 'zod';
import { all, db, get, run, now, uid } from '../db.js';
import { parseBody, asyncHandler, forbidden, badRequest, notFound, conflict } from '../helpers.js';
import { redactCard } from '../privacy.js';
import { schoolScope, schoolIdOf } from '../helpers.js';
import { brandingOf } from '../branding.js';
import { deferNotification, notifyAttendance, notifyStudent } from '../notify.js';
import { recordAudit } from '../audit.js';
import { userHasStaffPermission } from '../roles.js';
import { studentFeeAccess, publicStudentFeeAccess } from '../studentAccess.js';
import { schoolLocalDate, schoolLocalTime } from '../attendanceAutomation.js';
import { cardTypeForStudent } from '../cardTypes.js';
import { cardDatesFor, cardDateStatus, defaultCardDates } from '../cardValidity.js';
import { currentAcademicYear } from '../promotions.js';

const router = Router();

const STATUSES = ['present', 'absent', 'retard', 'excuse'];

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Code de carte lisible à voix haute et scannable (Code 128 / QR / NFC). */
export function newCardCode() {
  const year = String(new Date().getFullYear()).slice(2);
  for (let attempt = 0; attempt < 40; attempt += 1) {
    let suffix = '';
    for (let i = 0; i < 6; i += 1) suffix += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
    const code = `SNA-${year}-${suffix}`;
    if (!get('SELECT 1 AS x FROM students WHERE card_code = ?', code)) return code;
  }
  return `SNA-${year}-${Date.now().toString(36).toUpperCase().slice(-6)}`;
}

export function issueCard(studentId) {
  const student = get('SELECT id, card_code AS cardCode, school_id AS schoolId FROM students WHERE id = ?', studentId);
  if (!student) return null;
  const code = student.cardCode || newCardCode();
  const ts = now();
  const defaults = defaultCardDates(schoolLocalDate(student.schoolId));
  run(`UPDATE students SET card_code = ?, card_issued_at = COALESCE(card_issued_at, ?),
       card_valid_from = COALESCE(card_valid_from, ?), card_valid_until = COALESCE(card_valid_until, ?),
       updated_at = ? WHERE id = ?`,
  code, ts, defaults.validFrom, defaults.validUntil, ts, studentId);
  return code;
}

const baseSelect = `SELECT s.id AS studentId, s.first_name AS firstName, s.last_name AS lastName,
       s.matricule, s.gender, s.birth_date AS birthDate, s.status, s.student_type AS studentType,
       s.academic_level AS academicLevel,
       s.card_code AS cardCode, s.nfc_tag AS nfcTag, s.card_issued_at AS issuedAt,
       s.card_valid_from AS cardValidFrom, s.card_valid_until AS cardValidUntil,
       s.photo_url AS photo, s.photo_thumb AS photoThumb,
       s.guardian_name AS guardianName, s.guardian_phone AS guardianPhone,
       s.school_id AS schoolId,
       t.institution_type AS institutionType, t.kind AS institutionKind,
       s.class_id AS classId, c.name AS className, c.level AS level,
       s.program_id AS programId, p.name AS programName
  FROM students s
  LEFT JOIN tenants t ON t.id = s.school_id
  LEFT JOIN classes c ON c.id = s.class_id
  LEFT JOIN programs p ON p.id = s.program_id`;

function ensureStaff(req) {
  if (!['admin', 'teacher', 'staff'].includes(req.user.role)) throw forbidden();
}

export function canManageAccessOverride(user) {
  return user?.role === 'admin'
    || userHasStaffPermission(user, 'finance.manage')
    || userHasStaffPermission(user, 'attendance.access_override');
}

function canRevealFeeAmounts(user) {
  return user?.role === 'admin' || userHasStaffPermission(user, 'finance.manage');
}

function requireAccessOverridePermission(user) {
  if (!canManageAccessOverride(user)) {
    throw forbidden('La dérogation est réservée à la direction, à la finance et au rôle de pointage habilité.');
  }
}

export function financialAccessFor(studentId, schoolId, user) {
  const access = studentFeeAccess(db, {
    studentId, schoolId, today: schoolLocalDate(schoolId),
  });
  return publicStudentFeeAccess(access, {
    revealAmounts: canRevealFeeAmounts(user),
    revealOverrideReason: canRevealFeeAmounts(user),
  });
}

function accessBlockedMessage(access) {
  const categories = access.categories.map((category) => category === 'examen' ? 'frais d’examen' : 'frais scolaires');
  const detail = [...new Set(categories)].join(' et ');
  return `Accès refusé : ${detail || 'des frais scolaires ou d’examen'} restent impayés. Enregistrez le paiement ou demandez une dérogation à la direction, à la finance ou au responsable de pointage habilité.`;
}

function requireCurrentCardValidity(card, schoolId) {
  const today = schoolLocalDate(schoolId);
  const dates = cardDatesFor(card, today);
  const status = cardDateStatus(dates, today);
  if (status === 'not-yet-valid') throw conflict(`Cette carte sera valide à partir du ${dates.validFrom}.`);
  if (status === 'expired') throw conflict(`Cette carte a expiré le ${dates.validUntil}. Demandez à la direction de la renouveler.`);
  return dates;
}

function validCalendarDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/**
 * Enrichit la carte des informations d'affichage.
 *
 * L'établissement n'est pas une valeur figée : on lit son nom, sa ville, son
 * logo, sa signature et son cachet sur `tenants`. Une carte créée avant que
 * l'école ne dépose son logo reste lisible (initiales et nom de la plateforme).
 */
function toCard(row, fallbackSchoolId = null, todayOverride = null) {
  if (!row) return null;
  const schoolId = row.schoolId ?? fallbackSchoolId;
  const today = todayOverride ?? schoolLocalDate(schoolId);
  const year = Number(today.slice(0, 4)) || new Date().getFullYear();
  const birthYear = row.birthDate ? Number(String(row.birthDate).slice(0, 4)) : null;
  const dates = cardDatesFor(row, today);
  const brand = brandingOf(schoolId);
  return {
    ...row,
    cardType: cardTypeForStudent(row),
    cardCode: row.cardCode ?? null,
    nfcTag: row.nfcTag ?? null,
    issuedAt: row.issuedAt ?? null,
    validFrom: dates.validFrom,
    validUntil: dates.validUntil,
    validityStatus: cardDateStatus(dates, today),
    schoolName: brand.schoolName,
    schoolShort: brand.schoolShort,
    city: brand.city ?? 'Brazzaville',
    logo: brand.logo,
    signature: brand.signature,
    stamp: brand.stamp,
    signerName: brand.signerName,
    signerTitle: brand.signerTitle,
    platformName: brand.platformName,
    platformShort: brand.platformShort,
    schoolYear: `${year}-${year + 1}`,
    age: birthYear ? year - birthYear : null,
    // QR code : page publique de vérification (utilisable par tout personnel,
    // même sans compte). Le pointage reste possible depuis cette page.
    scanPath: row.cardCode ? `/verifier/${encodeURIComponent(row.cardCode)}` : null,
    signPath: row.cardCode ? `/app/presences?scan=${encodeURIComponent(row.cardCode)}` : null,
  };
}

/**
 * Retards et absences de l'année scolaire en cours, affichés à chaque passage
 * (même quand l'accès est bloqué) pour que l'agent voie l'historique de l'élève.
 */
export function attendanceSummaryFor(studentId, today) {
  const year = currentAcademicYear(new Date(`${today}T00:00:00Z`));
  const from = `${year.slice(0, 4)}-09-01`;
  const totals = get(`SELECT
      SUM(CASE WHEN status = 'retard' THEN 1 ELSE 0 END) AS lates,
      SUM(CASE WHEN status = 'absent' THEN 1 ELSE 0 END) AS absences,
      MAX(CASE WHEN status = 'retard' THEN date END) AS lastLate
    FROM attendance WHERE student_id = ? AND date >= ? AND date <= ?`, studentId, from, today);
  const recent = all(`SELECT date, status FROM attendance
    WHERE student_id = ? AND status IN ('retard', 'absent') AND date >= ? AND date <= ?
    ORDER BY date DESC, created_at DESC LIMIT 3`, studentId, from, today);
  return {
    schoolYear: year,
    lates: totals?.lates ?? 0,
    absences: totals?.absences ?? 0,
    lastLate: totals?.lastLate ?? null,
    recent,
  };
}

/** Carte créée à l'inscription, sans requête secondaire sur la route des cartes. */
export function cardForStudent(studentId, fallbackSchoolId = null) {
  const row = get(`${baseSelect} WHERE s.id = ?`, studentId);
  return toCard(row, fallbackSchoolId);
}

/** Liste des cartes (recherche, classe, statut de la carte). */
router.get('/', asyncHandler(async (req, res) => {
  ensureStaff(req);
  const { search = '', classId = '', state = '' } = req.query;
  const schoolId = schoolIdOf(req.user);
  const school = schoolScope(req.user);
  const localDate = schoolLocalDate(schoolId);
  const filters = ["s.status IN ('actif','suspendu')", school.sql];
  const params = [...school.params];

  if (search) {
    filters.push('(s.first_name LIKE ? OR s.last_name LIKE ? OR s.matricule LIKE ? OR s.card_code LIKE ?)');
    const q = `%${search}%`;
    params.push(q, q, q, q);
  }
  if (classId) { filters.push('s.class_id = ?'); params.push(classId); }
  if (state === 'issued') filters.push('s.card_code IS NOT NULL');
  if (state === 'missing') filters.push('s.card_code IS NULL');
  if (state === 'nfc') filters.push('s.nfc_tag IS NOT NULL');

  const rows = all(`${baseSelect} WHERE ${filters.join(' AND ')} ORDER BY s.last_name COLLATE NOCASE, s.first_name`, ...params);
  const items = rows.map((row) => redactCard(req.user, toCard(row, schoolIdOf(req.user), localDate)));
  const totals = get(`SELECT COUNT(*) AS total,
      SUM(CASE WHEN card_code IS NOT NULL THEN 1 ELSE 0 END) AS issued,
      SUM(CASE WHEN nfc_tag IS NOT NULL THEN 1 ELSE 0 END) AS nfc
    FROM students s WHERE s.status IN ('actif','suspendu') AND ${school.sql}`, ...school.params);

  const scansToday = get(
    `SELECT COUNT(*) AS c FROM attendance a JOIN students s ON s.id = a.student_id
      WHERE a.date = ? AND a.note LIKE '%carte%' AND ${schoolScope(req.user).sql}`,
    localDate, ...school.params,
  );

  res.json({
    items,
    date: localDate,
    stats: {
      total: totals?.total ?? 0,
      issued: totals?.issued ?? 0,
      missing: (totals?.total ?? 0) - (totals?.issued ?? 0),
      nfc: totals?.nfc ?? 0,
      scansToday: scansToday?.c ?? 0,
    },
  });
}));

/** Détail d'une carte + historique récent de pointages. */
router.get('/:studentId', asyncHandler(async (req, res) => {
  ensureStaff(req);
  const school = schoolScope(req.user);
  const row = get(`${baseSelect} WHERE s.id = ? AND ${school.sql}`, req.params.studentId, ...school.params);
  if (!row) throw notFound('Élève introuvable.');
  const history = all(
    `SELECT a.id, a.date, a.session, a.status, a.note, a.created_at AS createdAt
       FROM attendance a WHERE a.student_id = ? ORDER BY a.date DESC, a.created_at DESC LIMIT 12`,
    req.params.studentId,
  );
  res.json({
    card: redactCard(req.user, toCard(row)),
    history,
    access: financialAccessFor(row.studentId, row.schoolId ?? schoolIdOf(req.user), req.user),
  });
}));

/** Émet (ou réémet) la carte d'un élève — le QR et le code-barres changent. */
router.post('/:studentId/issue', asyncHandler(async (req, res) => {
  ensureStaff(req);
  const school = schoolScope(req.user);
  const row = get(`SELECT s.id, s.school_id AS schoolId FROM students s WHERE s.id = ? AND ${school.sql}`,
    req.params.studentId, ...school.params);
  if (!row) throw notFound('Élève introuvable.');
  const code = newCardCode();
  const ts = now();
  const defaults = defaultCardDates(schoolLocalDate(row.schoolId));
  run(`UPDATE students SET card_code = ?, card_issued_at = ?,
       card_valid_from = COALESCE(card_valid_from, ?), card_valid_until = COALESCE(card_valid_until, ?),
       updated_at = ? WHERE id = ?`,
  code, ts, defaults.validFrom, defaults.validUntil, ts, req.params.studentId);
  void notifyStudent(req.params.studentId, {
    kind: 'carte',
    title: 'Nouvelle carte scolaire',
    body: `Une nouvelle carte scolaire (code ${code}) vient d'être émise. L'ancienne carte et son QR code ne sont plus valables.`,
    sms: `School Net Academy : nouvelle carte scolaire emise (${code}). L'ancienne n'est plus valable.`,
  });
  res.json({ card: toCard(get(`${baseSelect} WHERE s.id = ?`, req.params.studentId)) });
}));

/** Seule la direction peut définir la période pendant laquelle la carte est valide. */
router.patch('/:studentId/validity', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden('Seule la direction peut modifier les dates de validité des cartes.');
  const data = parseBody(z.object({
    validFrom: z.string().refine(validCalendarDate, 'Date de début invalide.'),
    validUntil: z.string().refine(validCalendarDate, 'Date d’expiration invalide.'),
  }).strict(), req.body);
  if (data.validFrom > data.validUntil) throw badRequest('La date de début doit précéder la date d’expiration.');

  const school = schoolScope(req.user);
  const student = get(`SELECT s.id, s.school_id AS schoolId, s.card_code AS cardCode,
      s.card_issued_at AS issuedAt, s.card_valid_from AS cardValidFrom,
      s.card_valid_until AS cardValidUntil
    FROM students s WHERE s.id = ? AND ${school.sql}`,
  req.params.studentId, ...school.params);
  if (!student) throw notFound('Élève introuvable.');
  if (!student.cardCode) throw conflict('Émettez d’abord la carte avant de régler sa période de validité.');

  const today = schoolLocalDate(student.schoolId);
  const before = cardDatesFor(student, today);
  run('UPDATE students SET card_valid_from = ?, card_valid_until = ?, updated_at = ? WHERE id = ?',
    data.validFrom, data.validUntil, now(), student.id);
  recordAudit({
    req, action: 'carte.validite.modifiee', entity: 'student_card', entityId: student.id,
    before, after: { validFrom: data.validFrom, validUntil: data.validUntil },
  });
  res.json({ card: toCard(get(`${baseSelect} WHERE s.id = ?`, student.id)) });
}));

/** Associe (ou retire) le badge NFC physique. */
router.patch('/:studentId/nfc', asyncHandler(async (req, res) => {
  ensureStaff(req);
  const data = parseBody(z.object({
    nfcTag: z.string().trim().min(4).max(64).nullable(),
  }), req.body);
  const school = schoolScope(req.user);
  const row = get(`SELECT id FROM students s WHERE s.id = ? AND ${school.sql}`, req.params.studentId, ...school.params);
  if (!row) throw notFound('Élève introuvable.');
  if (data.nfcTag) {
    const clash = get(`SELECT s.id, s.first_name AS firstName, s.last_name AS lastName
                         FROM students s WHERE s.nfc_tag = ? AND s.id <> ? AND ${school.sql}`,
      data.nfcTag, req.params.studentId, ...school.params);
    if (clash) throw badRequest(`Ce badge est déjà associé à ${clash.firstName} ${clash.lastName}.`);
  }
  run('UPDATE students SET nfc_tag = ?, updated_at = ? WHERE id = ?', data.nfcTag, now(), req.params.studentId);
  void notifyStudent(req.params.studentId, {
    kind: 'carte',
    title: data.nfcTag ? 'Badge de cantine / portail associé' : 'Badge dissocié',
    body: data.nfcTag
      ? 'Un badge NFC a été associé à la carte scolaire : il permet le pointage à l’entrée, à la sortie et à la cantine.'
      : 'Le badge NFC a été retiré de la carte scolaire. Le QR code reste utilisable pour le pointage.',
    link: '/app/cartes',
  });
  res.json({ card: toCard(get(`${baseSelect} WHERE s.id = ?`, req.params.studentId)) });
}));

/** Dérogation financière temporaire : direction, finance ou personnel de pointage habilité. */
router.post('/:studentId/access-override', asyncHandler(async (req, res) => {
  ensureStaff(req);
  requireAccessOverridePermission(req.user);
  const data = parseBody(z.object({
    reason: z.string().trim().min(5, 'Un motif précis est requis.').max(300),
    validUntil: z.string().refine(validCalendarDate, 'Date de validité invalide.'),
  }).strict(), req.body);
  const school = schoolScope(req.user);
  const student = get(`SELECT s.id,s.school_id AS schoolId FROM students s WHERE s.id=? AND ${school.sql}`,
    req.params.studentId, ...school.params);
  if (!student) throw notFound('Élève introuvable.');

  const schoolId = schoolIdOf(req.user) ?? student.schoolId;
  if (!schoolId) throw badRequest('Établissement de l’élève introuvable.');
  const today = schoolLocalDate(schoolId);
  const todayMs = Date.parse(`${today}T00:00:00.000Z`);
  const validUntilMs = Date.parse(`${data.validUntil}T00:00:00.000Z`);
  if (validUntilMs < todayMs) throw badRequest('La dérogation ne peut pas commencer dans le passé.');
  if (validUntilMs > todayMs + 30 * 86_400_000) {
    throw badRequest('Une dérogation est limitée à 30 jours. Vous pourrez la renouveler si nécessaire.');
  }

  const before = studentFeeAccess(db, { studentId: student.id, schoolId, today });
  if (!before.fees.length) throw conflict('Aucun impayé scolaire ou d’examen ne nécessite une dérogation.');

  const id = uid('sao');
  const timestamp = now();
  db.exec('BEGIN IMMEDIATE');
  try {
    run(`UPDATE student_access_overrides SET revoked_at=?,revoked_by=?
      WHERE student_id=? AND school_id=? AND revoked_at IS NULL`,
    timestamp, req.user.id, student.id, schoolId);
    run(`INSERT INTO student_access_overrides
      (id,school_id,student_id,reason,valid_until,created_by,created_at,revoked_at,revoked_by)
      VALUES(?,?,?,?,?,?,?,NULL,NULL)`,
    id, schoolId, student.id, data.reason, data.validUntil, req.user.id, timestamp);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction déjà annulée */ }
    throw error;
  }
  recordAudit({
    req, action: 'eleve.derogation_acces', entity: 'student_access_override', entityId: id,
    before: { autorise: false, categories: before.categories },
    after: { autorise: true, validUntil: data.validUntil, reason: data.reason },
    schoolId, tenantId: schoolId,
  });
  const access = studentFeeAccess(db, { studentId: student.id, schoolId, today });
  res.status(201).json({
    access: publicStudentFeeAccess(access, {
      revealAmounts: canRevealFeeAmounts(req.user), revealOverrideReason: canRevealFeeAmounts(req.user),
    }),
  });
}));

/** Retrait immédiat d'une dérogation, même si sa date de fin est déjà passée. */
router.delete('/:studentId/access-override', asyncHandler(async (req, res) => {
  ensureStaff(req);
  requireAccessOverridePermission(req.user);
  const school = schoolScope(req.user);
  const student = get(`SELECT s.id,s.school_id AS schoolId FROM students s WHERE s.id=? AND ${school.sql}`,
    req.params.studentId, ...school.params);
  if (!student) throw notFound('Élève introuvable.');
  const schoolId = schoolIdOf(req.user) ?? student.schoolId;
  if (!schoolId) throw badRequest('Établissement de l’élève introuvable.');
  const override = get(`SELECT id,valid_until AS validUntil FROM student_access_overrides
    WHERE student_id=? AND school_id=? AND revoked_at IS NULL
    ORDER BY created_at DESC LIMIT 1`, student.id, schoolId);
  if (!override) throw notFound('Aucune dérogation active à retirer.');
  const timestamp = now();
  run('UPDATE student_access_overrides SET revoked_at=?,revoked_by=? WHERE id=?',
    timestamp, req.user.id, override.id);
  recordAudit({
    req, action: 'eleve.derogation_acces_retiree', entity: 'student_access_override', entityId: override.id,
    before: { autorise: true, validUntil: override.validUntil }, after: { autorise: false },
    schoolId, tenantId: schoolId,
  });
  const access = studentFeeAccess(db, {
    studentId: student.id, schoolId, today: schoolLocalDate(schoolId),
  });
  res.json({ ok: true, access: publicStudentFeeAccess(access, {
    revealAmounts: canRevealFeeAmounts(req.user), revealOverrideReason: canRevealFeeAmounts(req.user),
  }) });
}));

/** Pointage : enregistre la présence du jour pour un élève. */
function signPresence(studentId, { status = 'present', source = 'carte', schoolId = null } = {}) {
  const student = get('SELECT id, class_id, program_id, school_id AS schoolId, first_name AS firstName, last_name AS lastName FROM students WHERE id = ?', studentId);
  if (!student) return null;
  const effectiveSchoolId = schoolId ?? student.schoolId ?? null;
  const date = schoolLocalDate(effectiveSchoolId);
  const session = 'Journée';
  const existing = get(
    'SELECT id, status, created_at AS createdAt FROM attendance WHERE student_id = ? AND date = ? AND COALESCE(session, ?) = ?',
    studentId, date, session, session,
  );
  const ts = now();
  const note = `Pointage ${source}`;
  if (existing) {
    run('UPDATE attendance SET status = ?, note = ?, updated_at = ? WHERE id = ?', status, note, ts, existing.id);
  } else {
    run(
      `INSERT INTO attendance (id, student_id, class_id, program_id, date, session, status, note,
         school_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      `att_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
      studentId, student.class_id, student.program_id, date, session, status, note,
      effectiveSchoolId, ts, ts,
    );
  }
  const item = get(
    `SELECT a.id, a.date, a.session, a.status, a.note, a.created_at AS createdAt
       FROM attendance a WHERE a.student_id = ? AND a.date = ? AND COALESCE(a.session, ?) = ?`,
    studentId, date, session, session,
  );
  return {
    item,
    alreadyMarked: Boolean(existing && existing.status === status),
    previousStatus: existing?.status ?? null,
  };
}

/** Un changement de statut par carte déclenche le même e-mail/SMS obligatoire que le pointage manuel. */
function notifyPassage(studentId, result, status, schoolId, response) {
  if (!result || result.alreadyMarked) return;
  deferNotification(() => notifyAttendance({
    studentId, status, date: result.item.date,
    session: result.item.session ?? 'Journée', schoolId,
    localTime: schoolLocalTime(schoolId), source: 'carte',
  }), response);
}

/** Signature de présence depuis la carte (bouton « Signer la présence »). */
router.post('/:studentId/sign', asyncHandler(async (req, res) => {
  ensureStaff(req);
  const data = parseBody(z.object({
    status: z.enum(STATUSES).optional(),
    source: z.string().max(20).optional(),
  }).default({}), req.body ?? {});
  const school = schoolScope(req.user);
  const card = get(`${baseSelect} WHERE s.id = ? AND ${school.sql}`, req.params.studentId, ...school.params);
  if (!card) throw notFound('Élève introuvable.');
  const schoolId = schoolIdOf(req.user) ?? card.schoolId;
  const access = studentFeeAccess(db, { studentId: card.studentId, schoolId, today: schoolLocalDate(schoolId) });
  if (!access.allowed) throw conflict(accessBlockedMessage(access));
  if (!card.cardCode) issueCard(card.studentId);
  const currentCard = get(`${baseSelect} WHERE s.id = ?`, card.studentId);
  requireCurrentCardValidity(currentCard, schoolId);
  const result = signPresence(card.studentId, {
    status: data.status ?? 'present', source: data.source ?? 'carte', schoolId,
  });
  notifyPassage(card.studentId, result, data.status ?? 'present', schoolId, res);
  res.json({
    card: toCard(get(`${baseSelect} WHERE s.id = ?`, card.studentId)),
    attendance: result.item ? { ...result.item, localTime: schoolLocalTime(schoolId) } : null,
    alreadyMarked: result.alreadyMarked,
    previousStatus: result.previousStatus,
    access: publicStudentFeeAccess(access, {
      revealAmounts: canRevealFeeAmounts(req.user),
      revealOverrideReason: canRevealFeeAmounts(req.user),
    }),
  });
}));

/**
 * Scan d'une carte : QR, code-barres (douchette) ou badge NFC.
 * Accepte le code de carte, le tag NFC, le matricule ou l'identifiant interne.
 */
router.post('/scan', asyncHandler(async (req, res) => {
  ensureStaff(req);
  const data = parseBody(z.object({
    code: z.string().trim().min(3, 'Code de carte requis.').max(120),
    status: z.enum(STATUSES).optional(),
    source: z.enum(['qr', 'barcode', 'nfc', 'manuel']).optional(),
    preview: z.boolean().optional(),
  }), req.body);

  const raw = data.code.trim();
  // Un QR peut contenir une URL complète : on extrait le paramètre « scan » ou le dernier segment.
  let code = raw;
  if (/^https?:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);
      code = url.searchParams.get('scan') ?? url.pathname.split('/').filter(Boolean).pop() ?? raw;
    } catch { /* on garde la valeur brute */ }
  }

  const school = schoolScope(req.user);
  const found = get(`SELECT id FROM students s WHERE s.card_code = ? AND ${school.sql}`, code, ...school.params)
    ?? get(`SELECT id FROM students s WHERE s.nfc_tag = ? AND ${school.sql}`, code, ...school.params)
    ?? get(`SELECT id FROM students s WHERE s.matricule = ? AND ${school.sql}`, code.toUpperCase(), ...school.params)
    ?? get(`SELECT id FROM students s WHERE s.id = ? AND ${school.sql}`, code, ...school.params);
  if (!found) throw notFound(`Aucune carte ne correspond à « ${code.slice(0, 40)} ».`);

  const row = get(`${baseSelect} WHERE s.id = ?`, found.id);
  const schoolId = schoolIdOf(req.user) ?? row.schoolId;
  const access = studentFeeAccess(db, {
    studentId: row.studentId, schoolId, today: schoolLocalDate(schoolId),
  });
  const publicAccess = publicStudentFeeAccess(access, {
    revealAmounts: canRevealFeeAmounts(req.user),
    revealOverrideReason: canRevealFeeAmounts(req.user),
  });
  const today = schoolLocalDate(schoolId);
  if (data.preview) {
    res.json({ card: toCard(row), attendance: null, alreadyMarked: false, access: publicAccess, attendanceSummary: attendanceSummaryFor(row.studentId, today) });
    return;
  }
  if (!access.allowed) {
    res.json({ card: toCard(row), attendance: null, alreadyMarked: false, access: publicAccess, attendanceSummary: attendanceSummaryFor(row.studentId, today) });
    return;
  }
  if (!row.cardCode) issueCard(row.studentId);
  const currentCard = get(`${baseSelect} WHERE s.id = ?`, row.studentId);
  requireCurrentCardValidity(currentCard, schoolId);
  const result = signPresence(found.id, {
    status: data.status ?? 'present', source: data.source ?? 'carte', schoolId,
  });
  if (!result.alreadyMarked) req.businessMovementStudentId = found.id;
  notifyPassage(found.id, result, data.status ?? 'present', schoolId, res);
  res.json({
    card: toCard(get(`${baseSelect} WHERE s.id = ?`, found.id)),
    attendance: result.item ? { ...result.item, localTime: schoolLocalTime(schoolId) } : null,
    alreadyMarked: result.alreadyMarked,
    previousStatus: result.previousStatus,
    access: publicAccess,
    attendanceSummary: attendanceSummaryFor(found.id, today),
  });
}));

export default router;
