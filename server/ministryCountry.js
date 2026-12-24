/**
 * Espace pays d'un ministère : dossiers des établissements, numéros d'arrêté, enregistrement,
 * suspension motivée, consultation des élèves et enseignants, examens nationaux et annonces.
 *
 * Toutes les fonctions reçoivent le périmètre lu en base (`scopeOf` ou `platformScope`) :
 * un établissement hors périmètre est introuvable (404), jamais révélé.
 * Chaque écriture est tracée dans le journal d'audit.
 */
import { randomBytes } from 'node:crypto';
import { all, get, run, now, uid, db } from './db.js';
import { badRequest, conflict, forbidden, notFound, todayISO } from './helpers.js';
import { recordAudit } from './audit.js';
import { issueAccessLink, deliverAccessLink } from './access-links.js';
import { onlineCountry } from './countries.js';
import { AFRICAN_COUNTRY_BY_CODE } from './africanCountries.js';
import { requirePermission, schoolInScope, schoolsInScope } from './ministries.js';
import { nextMatricule } from './routes/students.js';
import { issueCard } from './routes/cards.js';
import { ensureParentAccess, emailParentCredentials, smsParentCredentials } from './parentAccess.js';

const ESTABLISHMENT_ACCESS_KIND = 'etablissement-ministere';
const ESTABLISHMENT_TRIAL_DAYS = 30;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const cleanText = (value, max) => {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text ? text.slice(0, max) : null;
};

function validDate(value, label) {
  if (value === null || value === undefined || value === '') return null;
  const text = String(value).trim();
  // Aller-retour strict : JavaScript fait déborder 2027-02-30 sur le 2 mars sans erreur.
  const parsed = DATE_RE.test(text) ? new Date(`${text}T00:00:00Z`) : null;
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) {
    throw badRequest(`${label} : date invalide (format AAAA-MM-JJ).`);
  }
  return text;
}

function validEmail(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const text = String(value).trim().toLowerCase();
  if (!EMAIL_RE.test(text) || text.length > 160) throw badRequest('Adresse e-mail invalide.');
  return text;
}

/** Un numéro d'arrêté est unique dans un pays (comparaison sans casse). */
function assertArreteFree(countryCode, number, exceptTenantId = null) {
  if (!number) return;
  const taken = get(
    'SELECT id FROM tenants WHERE country_code = ? AND lower(arrete_number) = lower(?) AND id IS NOT ?',
    countryCode, number, exceptTenantId,
  );
  if (taken) throw conflict('Ce numéro d’arrêté est déjà attribué à un établissement de ce pays.');
}

function tenantRow(tenantId) {
  return get('SELECT * FROM tenants WHERE id = ?', tenantId);
}

function assertInScope(scope, tenantId) {
  schoolInScope(scope, tenantId);
  const row = tenantRow(tenantId);
  if (!row) throw notFound('Établissement introuvable.');
  return row;
}

function countsBy(table, tenantId) {
  const rows = all(`SELECT status, COUNT(*) AS n FROM ${table} WHERE school_id = ? GROUP BY status`, tenantId);
  const counts = { total: 0 };
  for (const row of rows) {
    counts[row.status] = row.n;
    counts.total += row.n;
  }
  return counts;
}

function dossierView(row, scope) {
  const control = get(
    `SELECT status, note, created_at FROM ministry_controls WHERE ministry_id = ? AND tenant_id = ?
     ORDER BY created_at DESC LIMIT 1`, scope.ministry.id, row.id,
  );
  const units = all(
    `SELECT u.id, u.name FROM ministry_unit_schools l JOIN ministry_units u ON u.id = l.unit_id
     WHERE l.tenant_id = ? AND u.ministry_id = ?`, row.id, scope.ministry.id,
  );
  return {
    id: row.id,
    name: row.name,
    email: row.email ?? null,
    phone: row.phone ?? null,
    city: row.city ?? null,
    country: row.country,
    countryCode: row.country_code,
    status: row.status,
    plan: row.plan ?? null,
    trialEndsAt: row.trial_ends_at ?? null,
    paidUntil: row.paid_until ?? null,
    createdAt: row.created_at,
    arrete: {
      number: row.arrete_number ?? null,
      date: row.arrete_date ?? null,
      authority: row.arrete_authority ?? null,
    },
    units,
    counts: {
      students: countsBy('students', row.id),
      teachers: countsBy('teachers', row.id),
      classes: get('SELECT COUNT(*) AS n FROM classes WHERE school_id = ?', row.id)?.n ?? 0,
    },
    lastControl: control ? { status: control.status, note: control.note ?? '', at: control.created_at } : null,
  };
}

/** Liste des établissements du périmètre, avec dossier administratif (arrêté, statut, effectifs). */
export function dossierList(scope) {
  requirePermission(scope, 'voir');
  return schoolsInScope(scope).map((school) => dossierView(tenantRow(school.id), scope));
}

export function dossierDetail(scope, tenantId) {
  requirePermission(scope, 'voir');
  return dossierView(assertInScope(scope, tenantId), scope);
}

/** Met à jour le dossier administratif et l'identité d'un établissement. */
export function updateDossier(scope, tenantId, patch, { req = null } = {}) {
  requirePermission(scope, 'gerer_etablissements');
  const current = assertInScope(scope, tenantId);
  const next = {
    name: patch.name !== undefined ? cleanText(patch.name, 120) : current.name,
    email: patch.email !== undefined ? validEmail(patch.email) : current.email,
    phone: patch.phone !== undefined ? cleanText(patch.phone, 40) : current.phone,
    city: patch.city !== undefined ? cleanText(patch.city, 80) : current.city,
    arrete_number: patch.arreteNumber !== undefined ? cleanText(patch.arreteNumber, 60) : current.arrete_number,
    arrete_date: patch.arreteDate !== undefined ? validDate(patch.arreteDate, 'Date d’arrêté') : current.arrete_date,
    arrete_authority: patch.arreteAuthority !== undefined ? cleanText(patch.arreteAuthority, 160) : current.arrete_authority,
  };
  if (!next.name || next.name.length < 2) throw badRequest('Nom de l’établissement trop court.');
  if (next.arrete_number !== current.arrete_number) assertArreteFree(current.country_code, next.arrete_number, current.id);
  run(
    `UPDATE tenants SET name = ?, email = ?, phone = ?, city = ?, arrete_number = ?, arrete_date = ?,
       arrete_authority = ?, updated_at = ? WHERE id = ?`,
    next.name, next.email, next.phone, next.city, next.arrete_number, next.arrete_date, next.arrete_authority, now(), tenantId,
  );
  recordAudit({
    req, action: 'ministere.dossier_modifie', entity: 'tenant', entityId: tenantId, tenantId,
    before: { nom: current.name, arrete: current.arrete_number, dateArrete: current.arrete_date },
    after: { nom: next.name, arrete: next.arrete_number, dateArrete: next.arrete_date },
  });
  return dossierView(tenantRow(tenantId), scope);
}

/** Enregistre un établissement du pays, avec son administrateur invité par lien sécurisé. */
export async function registerEstablishment(scope, data, { req = null } = {}) {
  requirePermission(scope, 'gerer_etablissements');
  const code = scope.ministry.country_code;
  const country = AFRICAN_COUNTRY_BY_CODE.get(code);
  if (!country) throw badRequest('Pays de l’espace ministère non reconnu.');
  const name = cleanText(data.name, 120);
  if (!name || name.length < 2) throw badRequest('Nom de l’établissement requis.');
  const adminEmail = validEmail(data.adminEmail);
  if (!adminEmail) throw badRequest('Adresse e-mail de l’administrateur requise.');
  const adminName = cleanText(data.adminName, 80);
  if (!adminName || adminName.length < 2) throw badRequest('Nom de l’administrateur requis.');
  if (get('SELECT id FROM users WHERE lower(email) = ?', adminEmail)) {
    throw badRequest('Cette adresse est déjà utilisée par un compte.');
  }
  const arreteNumber = cleanText(data.arreteNumber, 60);
  assertArreteFree(code, arreteNumber);
  const arreteDate = validDate(data.arreteDate, 'Date d’arrêté');
  const currency = (cleanText(data.currency, 8) ?? onlineCountry(code)?.currency ?? 'XAF').toUpperCase();
  if (!scope.isSpace && data.unitId && data.unitId !== scope.unitId) {
    throw forbidden('Votre ministère ne peut pas rattacher un établissement à une autre unité.');
  }
  const unitId = scope.isSpace ? (data.unitId || null) : scope.unitId;
  if (unitId && !get('SELECT id FROM ministry_units WHERE id = ? AND ministry_id = ?', unitId, scope.ministry.id)) {
    throw notFound('Ministère introuvable.');
  }

  const tenantId = uid('tnt');
  const userId = uid('usr');
  const ts = now();
  const trialEnds = new Date(Date.now() + ESTABLISHMENT_TRIAL_DAYS * 86400000).toISOString();
  db.exec('BEGIN');
  try {
    run(
      `INSERT INTO tenants (id, name, kind, institution_type, country, country_code, currency, email, phone, city,
         status, plan, trial_ends_at, notes, arrete_number, arrete_date, arrete_authority, created_at, updated_at)
       VALUES (?, ?, 'ecole', 'ecole', ?, ?, ?, ?, ?, ?, 'essai', 'pro', ?, ?, ?, ?, ?, ?, ?)`,
      tenantId, name, country.name, code, currency, cleanText(data.email, 160)?.toLowerCase() ?? null,
      cleanText(data.phone, 40), cleanText(data.city, 80), trialEnds,
      `Enregistré par l’espace ministère (${scope.ministry.country_name})`,
      arreteNumber, arreteDate, cleanText(data.arreteAuthority, 160), ts, ts,
    );
    run(
      `INSERT INTO users (id, email, password_hash, name, role, phone, title, avatar_color, platform_role,
         tenant_id, status, must_change_password, created_at, updated_at)
       VALUES (?, ?, '!invitation', ?, 'admin', ?, 'Direction', '#0f766e', NULL, ?, 'actif', 0, ?, ?)`,
      userId, adminEmail, adminName, cleanText(data.adminPhone, 40), tenantId, ts, ts,
    );
    run('UPDATE tenants SET owner_id = ? WHERE id = ?', userId, tenantId);
    if (unitId) {
      run('INSERT INTO ministry_unit_schools (unit_id, tenant_id, linked_by, linked_at) VALUES (?, ?, ?, ?)',
        unitId, tenantId, req?.user?.id ?? null, ts);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  recordAudit({
    req, action: 'ministere.etablissement_enregistre', entity: 'tenant', entityId: tenantId, tenantId,
    after: { nom: name, pays: country.name, arrete: arreteNumber, administrateur: adminEmail },
  });
  const accessLink = issueAccessLink({ userId, tenantId, createdBy: req?.user?.id ?? null, kind: ESTABLISHMENT_ACCESS_KIND });
  const delivery = await deliverAccessLink({
    accessLink, toEmail: adminEmail, toPhone: cleanText(data.adminPhone, 40), tenantId,
    name: adminName, schoolName: name, roleLabel: 'Direction', loginIdentifier: adminEmail,
    recipientType: 'staff',
  }).catch(() => ({ emailDelivery: { status: 'echec' }, smsDelivery: null }));
  return {
    school: dossierView(tenantRow(tenantId), scope),
    accessLink,
    emailStatus: delivery.emailDelivery?.status ?? 'echec',
    smsStatus: delivery.smsDelivery?.status ?? null,
  };
}

/** Distribue des numéros d'arrêté à plusieurs établissements, en un seul lot (tout ou rien). */
export function distributeArretes(scope, rows, { req = null } = {}) {
  requirePermission(scope, 'gerer_etablissements');
  if (!Array.isArray(rows) || rows.length === 0) throw badRequest('Aucune ligne à enregistrer.');
  if (rows.length > 200) throw badRequest('Lot trop volumineux : 200 lignes au maximum.');
  const prepared = rows.map((row) => {
    const current = assertInScope(scope, row.tenantId);
    const number = cleanText(row.arreteNumber, 60);
    return {
      tenantId: row.tenantId, current, number,
      date: validDate(row.arreteDate, 'Date d’arrêté'),
      authority: cleanText(row.arreteAuthority, 160),
    };
  });
  const seen = new Set();
  for (const item of prepared) {
    if (!item.number) continue;
    const key = `${item.current.country_code}:${item.number.toLowerCase()}`;
    if (seen.has(key)) throw conflict(`Numéro d’arrêté en double dans le lot : ${item.number}.`);
    seen.add(key);
    assertArreteFree(item.current.country_code, item.number, item.tenantId);
  }
  const ts = now();
  db.exec('BEGIN');
  try {
    for (const item of prepared) {
      run('UPDATE tenants SET arrete_number = ?, arrete_date = ?, arrete_authority = ?, updated_at = ? WHERE id = ?',
        item.number, item.date, item.authority, ts, item.tenantId);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  for (const item of prepared) {
    recordAudit({
      req, action: 'ministere.arrete_attribue', entity: 'tenant', entityId: item.tenantId, tenantId: item.tenantId,
      before: { arrete: item.current.arrete_number }, after: { arrete: item.number, dateArrete: item.date },
    });
  }
  return { updated: prepared.length };
}

/** Suspend ou réactive un établissement. La suspension exige un motif, tracé dans le journal. */
export function setEstablishmentStatus(scope, tenantId, { status, reason }, { req = null } = {}) {
  requirePermission(scope, 'gerer_etablissements');
  const current = assertInScope(scope, tenantId);
  if (status === 'suspendu') {
    const motive = cleanText(reason, 300);
    if (!motive || motive.length < 5) throw badRequest('Indiquez le motif de la suspension (5 caractères minimum).');
  } else if (status !== 'actif') {
    throw badRequest('Statut inconnu.');
  }
  run('UPDATE tenants SET status = ?, updated_at = ? WHERE id = ?', status, now(), tenantId);
  recordAudit({
    req, action: status === 'suspendu' ? 'ministere.etablissement_suspendu' : 'ministere.etablissement_reactive',
    entity: 'tenant', entityId: tenantId, tenantId,
    before: { statut: current.status }, after: { statut: status, motif: status === 'suspendu' ? cleanText(reason, 300) : null },
  });
  return dossierView(tenantRow(tenantId), scope);
}

/** Élèves d'un établissement du périmètre. Sans coordonnées des familles. */
export function dossierStudents(scope, tenantId, { q = '', status = null, limit = 200 } = {}) {
  requirePermission(scope, 'voir');
  assertInScope(scope, tenantId);
  const needle = `%${String(q).trim().toLowerCase()}%`;
  const rows = all(
    `SELECT s.id, s.matricule, s.first_name AS firstName, s.last_name AS lastName, s.gender, s.status,
            s.student_type AS studentType, s.class_id AS classId, c.name AS className, s.enrolled_at AS enrolledAt
       FROM students s LEFT JOIN classes c ON c.id = s.class_id
      WHERE s.school_id = ?
        AND (? IS NULL OR s.status = ?)
        AND (lower(s.first_name || ' ' || s.last_name || ' ' || s.matricule) LIKE ?)
      ORDER BY s.last_name, s.first_name LIMIT ?`,
    tenantId, status, status, needle, Math.min(Math.max(Number(limit) || 200, 1), 500),
  );
  return { items: rows };
}

/** Enseignants d'un établissement du périmètre. Sans coordonnées personnelles. */
export function dossierTeachers(scope, tenantId) {
  requirePermission(scope, 'voir');
  assertInScope(scope, tenantId);
  return {
    items: all(
      `SELECT id, first_name AS firstName, last_name AS lastName, subject, status, hired_at AS hiredAt
         FROM teachers WHERE school_id = ? ORDER BY last_name, first_name`,
      tenantId,
    ),
  };
}

/* ───────────── Examens nationaux ───────────── */

const EXAM_STATUSES = ['brouillon', 'publie', 'annule'];

function examView(row) {
  let centres = [];
  try { centres = JSON.parse(row.centre_ids ?? '[]'); } catch { centres = []; }
  return {
    id: row.id, title: row.title, sessionLabel: row.session_label, level: row.level ?? null,
    examDate: row.exam_date, startTime: row.start_time ?? null,
    durationMinutes: row.duration_minutes ?? null, centreIds: centres,
    notes: row.notes ?? null, status: row.status, publishedAt: row.published_at ?? null,
    updatedAt: row.updated_at,
  };
}

function assertCentres(scope, ids) {
  const allowed = new Set(schoolsInScope(scope).map((school) => school.id));
  for (const id of ids) {
    if (!allowed.has(id)) throw badRequest('Un centre d’examen est hors de votre périmètre.');
  }
  return [...new Set(ids)];
}

export function listNationalExams(scope) {
  requirePermission(scope, 'voir');
  return all('SELECT * FROM national_exams WHERE ministry_id = ? ORDER BY exam_date, start_time', scope.ministry.id).map(examView);
}

function examFields(scope, data, current = null) {
  const title = data.title !== undefined ? cleanText(data.title, 140) : current?.title;
  const sessionLabel = data.sessionLabel !== undefined ? cleanText(data.sessionLabel, 80) : current?.session_label;
  if (!title || title.length < 3) throw badRequest('Intitulé de l’examen requis.');
  if (!sessionLabel) throw badRequest('Session requise (ex. « Session 2027 »).');
  const examDate = data.examDate !== undefined ? validDate(data.examDate, 'Date d’examen') : current?.exam_date;
  if (!examDate) throw badRequest('Date d’examen requise.');
  const startTime = data.startTime !== undefined ? (data.startTime || null) : (current?.start_time ?? null);
  if (startTime && !TIME_RE.test(startTime)) throw badRequest('Heure de début invalide (HH:MM).');
  const duration = data.durationMinutes !== undefined ? data.durationMinutes : current?.duration_minutes;
  if (duration !== null && duration !== undefined && (!Number.isInteger(duration) || duration < 15 || duration > 600)) {
    throw badRequest('Durée invalide (15 à 600 minutes).');
  }
  const centres = data.centreIds !== undefined ? assertCentres(scope, data.centreIds ?? []) : JSON.parse(current?.centre_ids ?? '[]');
  const level = data.level !== undefined ? (cleanText(data.level, 60) ?? null) : (current?.level ?? null);
  const notes = data.notes !== undefined ? (cleanText(data.notes, 500) ?? null) : (current?.notes ?? null);
  const status = data.status ?? current?.status ?? 'brouillon';
  if (!EXAM_STATUSES.includes(status)) throw badRequest('Statut d’examen inconnu.');
  return {
    title, sessionLabel, examDate, startTime, duration: duration ?? null, centres,
    level, notes, status,
  };
}

export function createNationalExam(scope, data, { req = null } = {}) {
  requirePermission(scope, 'examens_nationaux');
  const f = examFields(scope, data);
  const id = uid('nex');
  const ts = now();
  run(
    `INSERT INTO national_exams (id, ministry_id, title, session_label, level, exam_date, start_time, duration_minutes,
       centre_ids, notes, status, published_at, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, scope.ministry.id, f.title, f.sessionLabel, f.level, f.examDate, f.startTime, f.duration,
    JSON.stringify(f.centres), f.notes, f.status, f.status === 'publie' ? ts : null, req?.user?.id ?? null, ts, ts,
  );
  recordAudit({ req, action: 'ministere.examen_cree', entity: 'national_exam', entityId: id, after: { titre: f.title, date: f.examDate, statut: f.status } });
  return examView(get('SELECT * FROM national_exams WHERE id = ?', id));
}

export function updateNationalExam(scope, examId, data, { req = null } = {}) {
  requirePermission(scope, 'examens_nationaux');
  const current = get('SELECT * FROM national_exams WHERE id = ? AND ministry_id = ?', examId, scope.ministry.id);
  if (!current) throw notFound('Examen introuvable.');
  const f = examFields(scope, data, current);
  const ts = now();
  const publishedAt = f.status === 'publie' ? (current.published_at ?? ts) : null;
  run(
    `UPDATE national_exams SET title = ?, session_label = ?, level = ?, exam_date = ?, start_time = ?, duration_minutes = ?,
       centre_ids = ?, notes = ?, status = ?, published_at = ?, updated_at = ? WHERE id = ?`,
    f.title, f.sessionLabel, f.level, f.examDate, f.startTime, f.duration, JSON.stringify(f.centres), f.notes,
    f.status, publishedAt, ts, examId,
  );
  recordAudit({
    req, action: 'ministere.examen_modifie', entity: 'national_exam', entityId: examId,
    before: { statut: current.status, date: current.exam_date }, after: { statut: f.status, date: f.examDate },
  });
  return examView(get('SELECT * FROM national_exams WHERE id = ?', examId));
}

/* ───────────── Annonces du pays ───────────── */

const ANNOUNCEMENT_STATUSES = ['brouillon', 'publie', 'archive'];

function announcementView(row) {
  return {
    id: row.id, title: row.title, body: row.body, status: row.status,
    publishedAt: row.published_at ?? null, updatedAt: row.updated_at,
  };
}

export function listCountryAnnouncements(scope) {
  requirePermission(scope, 'voir');
  return all('SELECT * FROM country_announcements WHERE ministry_id = ? ORDER BY created_at DESC', scope.ministry.id)
    .map(announcementView);
}

function announcementFields(data, current = null) {
  const title = data.title !== undefined ? cleanText(data.title, 140) : current?.title;
  const body = data.body !== undefined ? cleanText(data.body, 4000) : current?.body;
  if (!title || title.length < 3) throw badRequest('Titre de l’annonce requis.');
  if (!body || body.length < 10) throw badRequest('Texte de l’annonce trop court.');
  const status = data.status ?? current?.status ?? 'brouillon';
  if (!ANNOUNCEMENT_STATUSES.includes(status)) throw badRequest('Statut d’annonce inconnu.');
  return { title, body, status };
}

export function createCountryAnnouncement(scope, data, { req = null } = {}) {
  requirePermission(scope, 'annonces_pays');
  const f = announcementFields(data);
  const id = uid('ann');
  const ts = now();
  run(
    `INSERT INTO country_announcements (id, ministry_id, title, body, status, published_at, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, scope.ministry.id, f.title, f.body, f.status, f.status === 'publie' ? ts : null, req?.user?.id ?? null, ts, ts,
  );
  recordAudit({ req, action: 'ministere.annonce_creee', entity: 'country_announcement', entityId: id, after: { titre: f.title, statut: f.status } });
  return announcementView(get('SELECT * FROM country_announcements WHERE id = ?', id));
}

export function updateCountryAnnouncement(scope, annId, data, { req = null } = {}) {
  requirePermission(scope, 'annonces_pays');
  const current = get('SELECT * FROM country_announcements WHERE id = ? AND ministry_id = ?', annId, scope.ministry.id);
  if (!current) throw notFound('Annonce introuvable.');
  const f = announcementFields(data, current);
  const ts = now();
  const publishedAt = f.status === 'publie' ? (current.published_at ?? ts) : current.published_at;
  run('UPDATE country_announcements SET title = ?, body = ?, status = ?, published_at = ?, updated_at = ? WHERE id = ?',
    f.title, f.body, f.status, publishedAt, ts, annId);
  recordAudit({ req, action: 'ministere.annonce_modifiee', entity: 'country_announcement', entityId: annId, before: { statut: current.status }, after: { statut: f.status } });
  return announcementView(get('SELECT * FROM country_announcements WHERE id = ?', annId));
}

/** Publications visibles du public : examens et annonces publiés d'un pays, sans centres ni données internes. */
export function publicCountryPublications(codeInput) {
  const code = String(codeInput ?? '').toUpperCase();
  const ministry = get("SELECT id, country_name AS countryName, name FROM ministries WHERE country_code = ? AND status = 'actif'", code);
  if (!ministry) throw notFound('Aucune publication pour ce pays.');
  const exams = all(
    `SELECT title, session_label AS sessionLabel, level, exam_date AS examDate, start_time AS startTime, duration_minutes AS durationMinutes
       FROM national_exams WHERE ministry_id = ? AND status = 'publie' ORDER BY exam_date, start_time`,
    ministry.id,
  );
  const announcements = all(
    `SELECT title, body, published_at AS publishedAt FROM country_announcements
      WHERE ministry_id = ? AND status = 'publie' ORDER BY published_at DESC LIMIT 50`,
    ministry.id,
  );
  return { country: ministry.countryName, ministry: ministry.name, today: todayISO(), exams, announcements };
}

/* ───────────── Élèves et étudiants : inscription et dossier ───────────── */

const STUDENT_STATUSES = ['actif', 'suspendu', 'diplome', 'parti'];
const GENDERS = ['F', 'M'];

function studentFields(data) {
  const firstName = cleanText(data.firstName, 60);
  const lastName = cleanText(data.lastName, 60);
  if (!firstName || firstName.length < 2) throw badRequest('Prénom de l’élève requis.');
  if (!lastName || lastName.length < 2) throw badRequest('Nom de l’élève requis.');
  const gender = data.gender ?? 'F';
  if (!GENDERS.includes(gender)) throw badRequest('Sexe invalide.');
  const studentType = data.studentType ?? 'eleve';
  if (!['eleve', 'etudiant'].includes(studentType)) throw badRequest('Type d’inscription invalide.');
  const guardianEmail = data.guardianEmail ? validEmail(data.guardianEmail) : null;
  if (data.guardianEmail && !guardianEmail) throw badRequest('L’e-mail du tuteur est invalide.');
  if (studentType === 'eleve' && !guardianEmail) {
    throw badRequest('L’e-mail du tuteur est obligatoire pour créer son accès parent et lui envoyer ses identifiants.');
  }
  return {
    firstName, lastName, gender, studentType,
    birthDate: validDate(data.birthDate, 'Date de naissance'),
    guardianName: cleanText(data.guardianName, 80),
    guardianPhone: cleanText(data.guardianPhone, 40),
    guardianEmail,
    classId: data.classId || null,
  };
}

/** Inscrit un élève ou un étudiant dans un établissement du périmètre (carte et accès parent inclus). */
export async function registerStudent(scope, tenantId, data, { req = null } = {}) {
  requirePermission(scope, 'gerer_inscriptions');
  const school = schoolInScope(scope, tenantId);
  const f = studentFields(data);
  if (f.classId && !get('SELECT id FROM classes WHERE id = ? AND school_id = ?', f.classId, school.id)) {
    throw badRequest('La classe choisie n’appartient pas à cet établissement.');
  }
  const id = uid('stu');
  const matricule = nextMatricule();
  const ts = now();
  let access = null;
  db.exec('BEGIN IMMEDIATE');
  try {
    run(
      `INSERT INTO students (id, matricule, first_name, last_name, gender, birth_date, class_id,
         guardian_name, guardian_phone, guardian_email, status, student_type, enrolled_at, created_at, updated_at,
         school_id, tenant_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'actif', ?, ?, ?, ?, ?, ?)`,
      id, matricule, f.firstName, f.lastName, f.gender, f.birthDate, f.classId,
      f.guardianName, f.guardianPhone, f.guardianEmail, f.studentType, ts.slice(0, 10), ts, ts, school.id, school.id,
    );
    // Carte et accès parent partagent la transaction : aucune fiche sans carte ni accès.
    issueCard(id);
    if (f.studentType === 'eleve') access = ensureParentAccess(id, { actorId: req?.user?.id ?? null });
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  recordAudit({
    req, action: 'ministere.eleve_inscrit', entity: 'student', entityId: id, tenantId: school.id,
    after: { matricule, nom: `${f.firstName} ${f.lastName}`, type: f.studentType },
  });
  let parentDelivery = null;
  if (access?.accessLink) {
    const [emailDelivery, smsDelivery] = await Promise.all([
      emailParentCredentials(access, `${f.firstName} ${f.lastName}`).catch(() => ({ status: 'echec' })),
      smsParentCredentials(access).catch(() => ({ status: 'echec' })),
    ]);
    parentDelivery = { email: emailDelivery?.status ?? null, sms: smsDelivery?.status ?? null };
  }
  return { student: { id, matricule, firstName: f.firstName, lastName: f.lastName, studentType: f.studentType }, parentDelivery };
}

const STUDENT_STATUS_ACTIONS = { actif: 'ministere.eleve_reactive', suspendu: 'ministere.eleve_suspendu', diplome: 'ministere.eleve_diplome', parti: 'ministere.eleve_parti' };

/** Change le statut d'un élève (actif, suspendu, diplômé, parti) : motif de suspension obligatoire. */
export function setStudentStatus(scope, studentId, { status, reason = null }, { req = null } = {}) {
  requirePermission(scope, 'gerer_inscriptions');
  if (!STUDENT_STATUSES.includes(status)) throw badRequest('Statut d’élève inconnu.');
  const student = get('SELECT id, status, school_id AS schoolId, matricule FROM students WHERE id = ?', studentId);
  if (!student) throw notFound('Élève introuvable.');
  schoolInScope(scope, student.schoolId);
  const note = cleanText(reason, 300);
  if (status === 'suspendu' && (!note || note.length < 5)) throw badRequest('Indiquez le motif de la suspension (5 caractères minimum).');
  run('UPDATE students SET status = ?, updated_at = ? WHERE id = ?', status, now(), studentId);
  recordAudit({
    req, action: STUDENT_STATUS_ACTIONS[status], entity: 'student', entityId: studentId, tenantId: student.schoolId,
    before: { statut: student.status }, after: { statut: status, motif: note },
  });
  return { id: studentId, status };
}

/* ───────────── Cartes des membres du ministère ───────────── */

function memberCardCode() {
  const year = String(new Date().getFullYear()).slice(-2);
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const hex = randomBytes(4).toString('hex').toUpperCase();
    const code = `MIN-${year}-${hex}`;
    if (!get('SELECT 1 AS x FROM users WHERE ministry_card_code = ?', code)) return code;
  }
  throw new Error('Impossible de générer un code de carte unique.');
}

/** Membres du périmètre avec l'état de leur carte (espace pays : tous ; unité : son unité). */
export function memberCards(scope) {
  requirePermission(scope, 'voir');
  const unitClause = scope.isSpace ? '' : ' AND u.ministry_unit_id = ?';
  const params = scope.isSpace ? [scope.ministry.id] : [scope.ministry.id, scope.unitId];
  return all(
    `SELECT u.id, u.name, u.email, u.title, u.status, u.ministry_card_code AS cardCode,
            u.ministry_card_issued_at AS cardIssuedAt, r.label AS roleLabel, un.name AS unitName
       FROM users u
       LEFT JOIN ministry_roles r ON r.id = u.ministry_role_id
       LEFT JOIN ministry_units un ON un.id = u.ministry_unit_id
      WHERE u.ministry_id = ? AND u.deleted_at IS NULL${unitClause}
      ORDER BY u.name`,
    ...params,
  );
}

/** Émet (ou renouvelle) la carte d'un membre, uniquement pour un membre du périmètre. */
export function issueMemberCard(scope, userId, { reissue = false } = {}, { req = null } = {}) {
  requirePermission(scope, 'gerer_membres');
  const member = get('SELECT id, name, status, ministry_unit_id AS unitId, ministry_card_code AS cardCode FROM users WHERE id = ? AND ministry_id = ? AND deleted_at IS NULL', userId, scope.ministry.id);
  if (!member) throw notFound('Membre introuvable.');
  if (!scope.isSpace && member.unitId !== scope.unitId) throw notFound('Membre introuvable.');
  if (member.status !== 'actif') throw badRequest('Seul un membre actif reçoit une carte.');
  const keep = member.cardCode && !reissue;
  const code = keep ? member.cardCode : memberCardCode();
  const ts = now();
  run('UPDATE users SET ministry_card_code = ?, ministry_card_issued_at = ?, updated_at = ? WHERE id = ?',
    code, keep ? get('SELECT ministry_card_issued_at AS d FROM users WHERE id = ?', userId).d : ts, ts, userId);
  recordAudit({
    req, action: member.cardCode && reissue ? 'ministere.carte_membre_renouvelee' : 'ministere.carte_membre_emise',
    entity: 'user', entityId: userId, before: { carte: member.cardCode ?? null }, after: { carte: code },
  });
  return { id: userId, name: member.name, cardCode: code };
}

/** Vérification publique d'une carte de membre (code seulement, aucune donnée personnelle hors nom et rôle). */
export function publicMemberCard(code) {
  const clean = String(code ?? '').trim().toUpperCase();
  if (!/^MIN-\d{2}-[0-9A-F]{8}$/.test(clean)) return null;
  const row = get(
    `SELECT u.name, u.title, u.status, m.country_name AS country, m.name AS ministry, r.label AS roleLabel
       FROM users u
       JOIN ministries m ON m.id = u.ministry_id
       LEFT JOIN ministry_roles r ON r.id = u.ministry_role_id
      WHERE u.ministry_card_code = ? AND u.deleted_at IS NULL`,
    clean,
  );
  return row ? { name: row.name, role: row.roleLabel ?? row.title ?? null, ministry: row.ministry, country: row.country, active: row.status === 'actif' } : null;
}
