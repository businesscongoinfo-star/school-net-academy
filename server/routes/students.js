import { Router } from 'express';
import { z } from 'zod';
import { all, get, run, now, uid, db } from '../db.js';
import { parseBody, asyncHandler, notFound, conflict, parentScope, schoolScope, schoolIdOf, termNow, forbidden, badRequest } from '../helpers.js';
import { issueCard } from './cards.js';
import { notifyGuardian } from '../platform.js';
import { notifyStudent } from '../notify.js';
import {
  emailParentCredentials, ensureParentAccess, parentAccessSummary,
} from '../parentAccess.js';
import { redactStudent } from '../privacy.js';

const router = Router();

const studentSchema = z.object({
  firstName: z.string().min(2, 'Prénom requis.').max(60),
  lastName: z.string().min(2, 'Nom requis.').max(60),
  gender: z.enum(['F', 'M']).default('F'),
  birthDate: z.string().max(10).nullable().optional(),
  classId: z.string().nullable().optional(),
  guardianName: z.string().max(120).nullable().optional(),
  guardianPhone: z.string().max(40).nullable().optional(),
  guardianEmail: z.string().max(160).nullable().optional(),
  address: z.string().max(240).nullable().optional(),
  status: z.enum(['actif', 'suspendu', 'diplome', 'parti']).default('actif'),
  studentType: z.enum(['eleve', 'etudiant']).default('eleve'),
  programId: z.string().nullable().optional(),
  academicLevel: z.string().max(10).nullable().optional(),
  notes: z.string().max(600).nullable().optional(),
  matricule: z.string().max(40).optional(),
  // Photo : data URL JPEG/PNG produite par le navigateur (≤ 400 ko) ou URL externe.
  photo: z.string().max(400_000).nullable().optional(),
  photoThumb: z.string().max(80_000).nullable().optional(),
});

const toRow = (s, enrolledAt, ts) => [
  s.firstName, s.lastName, s.gender, s.birthDate ?? null, s.classId || null,
  s.guardianName ?? null, s.guardianPhone ?? null, s.guardianEmail ?? null,
  s.address ?? null, s.status, s.studentType ?? 'eleve', s.programId || null,
  s.academicLevel || null, enrolledAt, s.notes ?? null,
  s.photo ?? null, s.photoThumb ?? null, ts, ts,
];

/** Une photo doit être une image (data URL ou URL http) : on refuse le reste. */
export function cleanPhoto(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const photo = String(value).trim();
  if (/^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/.test(photo)) return photo;
  if (/^https?:\/\/\S+$/.test(photo) && photo.length <= 600) return photo;
  throw badRequest('Photo invalide : utilisez une image JPG, PNG ou WebP.');
}

export function nextMatricule() {
  // Le matricule reste unique au niveau de la plateforme (contrainte UNIQUE) :
  // la séquence est donc commune à toutes les écoles, sans jamais réutiliser
  // un numéro déjà attribué.
  const year = new Date().getFullYear();
  const row = get('SELECT COUNT(*) AS c FROM students WHERE matricule LIKE ?', `SNA-${year}-%`);
  let n = (row?.c ?? 0) + 1;
  let code = `SNA-${year}-${String(n).padStart(3, '0')}`;
  while (get('SELECT 1 AS x FROM students WHERE matricule = ?', code)) {
    n += 1;
    code = `SNA-${year}-${String(n).padStart(3, '0')}`;
  }
  return code;
}

router.get('/', asyncHandler(async (req, res) => {
  const { search = '', classId = '', status = '', level = '', type = '', programId = '' } = req.query;
  const scope = parentScope(req.user);
  const school = schoolScope(req.user);
  const filters = [scope.sql, school.sql];
  const params = [...scope.params, ...school.params];

  if (search) {
    filters.push('(s.first_name LIKE ? OR s.last_name LIKE ? OR s.matricule LIKE ? OR s.guardian_name LIKE ?)');
    const q = `%${search}%`;
    params.push(q, q, q, q);
  }
  if (classId) { filters.push('s.class_id = ?'); params.push(classId); }
  if (status) { filters.push('s.status = ?'); params.push(status); }
  if (level) { filters.push('c.level = ?'); params.push(level); }
  if (type) { filters.push('s.student_type = ?'); params.push(type); }
  if (programId) { filters.push('s.program_id = ?'); params.push(programId); }

  const term = typeof req.query.term === 'string' && req.query.term ? req.query.term : termNow();
  const items = all(
    `SELECT s.id, s.matricule, s.first_name AS firstName, s.last_name AS lastName, s.gender,
            s.birth_date AS birthDate, s.class_id AS classId, s.guardian_name AS guardianName,
            s.guardian_phone AS guardianPhone, s.guardian_email AS guardianEmail, s.address,
            s.status, s.enrolled_at AS enrolledAt, s.notes, s.created_at AS createdAt,
            s.student_type AS studentType, s.program_id AS programId, s.academic_level AS academicLevel,
            s.photo_thumb AS photoThumb,
            c.name AS className, c.level, c.tuition_fee AS tuitionFee,
            p.name AS programName, p.tuition_fee AS programFee,
            COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.student_id = s.id AND p.status = 'paye'), 0) AS paidTotal,
            COALESCE((SELECT ROUND(SUM(g.score * g.coefficient) * 1.0 / NULLIF(SUM(g.coefficient), 0), 2)
                        FROM grades g WHERE g.student_id = s.id AND g.term = ?), NULL) AS average
       FROM students s LEFT JOIN classes c ON c.id = s.class_id
       LEFT JOIN programs p ON p.id = s.program_id
      WHERE ${filters.join(' AND ')}
      ORDER BY s.last_name COLLATE NOCASE, s.first_name COLLATE NOCASE`,
    term, ...params,
  );

  const visible = items.map((item) => redactStudent(req.user, item));

  const stats = {
    total: items.length,
    actifs: items.filter((s) => s.status === 'actif').length,
    eleves: items.filter((s) => s.studentType !== 'etudiant').length,
    etudiants: items.filter((s) => s.studentType === 'etudiant').length,
    nouveaux: items.filter((s) => s.enrolledAt && s.enrolledAt > new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10)).length,
    soldeDu: items.reduce((sum, s) => sum + Math.max(0, (s.tuitionFee ?? s.programFee ?? 0) + 25000 - s.paidTotal), 0),
  };

  res.json({ items: visible, stats, term });
}));

/**
 * Journal des informations envoyées à la famille d'un élève : e-mails réellement
 * transmis au tuteur + notifications reçues dans l'espace parent.
 */
router.get('/:id/family-notifications', asyncHandler(async (req, res) => {
  if (!['admin', 'parent'].includes(req.user.role)) throw forbidden();
  const school = schoolScope(req.user);
  const family = parentScope(req.user);
  const student = get(
    `SELECT s.id, s.first_name AS firstName, s.last_name AS lastName,
            s.guardian_email AS guardianEmail, s.guardian_phone AS guardianPhone,
            s.guardian_user_id AS guardianUserId
       FROM students s WHERE s.id = ? AND ${school.sql} AND ${family.sql}`,
    req.params.id, ...school.params, ...family.params,
  );
  if (!student) throw notFound('Élève introuvable.');

  const targets = new Set();
  const add = (value) => {
    const address = String(value ?? '').trim().toLowerCase();
    if (address) targets.add(address);
  };
  add(student.guardianEmail);
  if (student.guardianUserId) {
    const owner = get('SELECT email FROM users WHERE id = ?', student.guardianUserId);
    add(owner?.email);
  }
  const linked = student.guardianEmail
    ? all("SELECT id, email FROM users WHERE role = 'parent' AND lower(email) = lower(?)", student.guardianEmail)
    : [];
  linked.forEach((user) => add(user.email));

  const addresses = [...targets];
  const emails = addresses.length
    ? all(
      `SELECT id, to_email AS recipient, subject, kind, status, error, created_at AS createdAt, sent_at AS sentAt
         FROM email_outbox WHERE lower(to_email) IN (${addresses.map(() => '?').join(', ')})
        ORDER BY created_at DESC LIMIT 25`,
      ...addresses,
    )
    : [];

  let userIds = [student.guardianUserId, ...linked.map((user) => user.id)].filter(Boolean);
  if (!userIds.length) {
    // Même repli que `notifyGuardian`, limité aux établissements qui n'ont
    // qu'un seul compte parent (démonstration).
    const tenantId = get('SELECT COALESCE(school_id, tenant_id) AS tenantId FROM students WHERE id = ?', req.params.id)?.tenantId ?? '';
    const parents = all(
      "SELECT id, email FROM users WHERE role = 'parent' AND tenant_id = ? ORDER BY created_at LIMIT 2",
      tenantId,
    );
    if (parents.length === 1) {
      userIds = [parents[0].id];
      add(parents[0].email);
    }
  }
  const inApp = userIds.length
    ? all(
      `SELECT id, kind, title, body, link, read_at AS readAt, created_at AS createdAt
         FROM notifications WHERE user_id IN (${userIds.map(() => '?').join(', ')})
        ORDER BY created_at DESC LIMIT 25`,
      ...userIds,
    )
    : [];

  res.json({
    guardian: {
      email: addresses[0] ?? null,
      emails: addresses,
      phone: student.guardianPhone ?? null,
      hasAccount: userIds.length > 0,
    },
    emails,
    notifications: inApp,
    stats: {
      envoyes: emails.filter((mail) => mail.status === 'envoye').length,
      enAttente: emails.filter((mail) => mail.status === 'en_attente').length,
      echecs: emails.filter((mail) => mail.status === 'echec').length,
    },
  });
}));

router.get('/:id', asyncHandler(async (req, res) => {
  const scope = parentScope(req.user);
  const school = schoolScope(req.user);
  const student = get(
    `SELECT s.photo_url AS photo, s.photo_thumb AS photoThumb, s.*,
            c.name AS className, c.level, c.tuition_fee AS tuitionFee,
            p.name AS programName, p.degree, p.tuition_fee AS programFee, f.name AS facultyName,
            t.first_name || ' ' || t.last_name AS mainTeacher
       FROM students s
       LEFT JOIN classes c ON c.id = s.class_id
       LEFT JOIN programs p ON p.id = s.program_id
       LEFT JOIN faculties f ON f.id = p.faculty_id
       LEFT JOIN teachers t ON t.id = c.teacher_id
      WHERE s.id = ? AND ${scope.sql} AND ${school.sql}`,
    req.params.id, ...scope.params, ...school.params,
  );
  if (!student) throw notFound('Élève introuvable.');

  const payments = all(
    `SELECT id, reference, amount, currency, type, method, status, paid_at AS paidAt,
            due_date AS dueDate, term, note
       FROM payments WHERE student_id = ? ORDER BY COALESCE(paid_at, due_date) DESC LIMIT 50`,
    student.id,
  );
  const grades = all(
    `SELECT g.id, g.subject, g.term, g.score, g.max_score AS maxScore, g.coefficient,
            g.evaluated_at AS evaluatedAt, g.comment,
            t.first_name || ' ' || t.last_name AS teacherName
       FROM grades g LEFT JOIN teachers t ON t.id = g.teacher_id
      WHERE g.student_id = ? ORDER BY g.term DESC, g.subject`,
    student.id,
  );
  const paidTotal = payments.filter((p) => p.status === 'paye').reduce((s, p) => s + p.amount, 0);
  const outstanding = payments.filter((p) => p.status === 'en_attente' || p.status === 'retard')
    .reduce((s, p) => s + p.amount, 0);

  const byTerm = {};
  for (const g of grades) {
    byTerm[g.term] ??= { subjects: {}, total: 0, coef: 0 };
    const bucket = byTerm[g.term].subjects[g.subject] ?? (byTerm[g.term].subjects[g.subject] = { scores: [], coef: 0 });
    bucket.scores.push(g.score);
    bucket.coef = g.coefficient;
    byTerm[g.term].total += g.score * g.coefficient;
    byTerm[g.term].coef += g.coefficient;
  }
  const averages = Object.entries(byTerm).map(([term, value]) => ({
    term,
    average: value.coef ? Math.round((value.total / value.coef) * 100) / 100 : null,
    subjects: Object.entries(value.subjects).map(([subject, b]) => ({
      subject,
      average: Math.round((b.scores.reduce((s, x) => s + x, 0) / b.scores.length) * 100) / 100,
      count: b.scores.length,
      coefficient: b.coef,
    })),
  }));

  res.json({
    student: redactStudent(req.user, {
      ...student,
      paidTotal,
      outstanding,
      annualFee: (student.tuitionFee ?? student.programFee ?? 0) + 25000,
    }),
    // Les écritures financières ne sortent jamais pour un profil enseignant.
    payments: req.user.role === 'teacher' ? [] : payments,
    grades,
    averages,
  });
}));

/* ------------------------------ Import CSV ------------------------------- */

const importRow = z.object({
  firstName: z.string().min(1).max(60),
  lastName: z.string().min(1).max(60),
  gender: z.string().max(12).optional(),
  birthDate: z.string().max(20).optional(),
  className: z.string().max(80).optional(),
  classId: z.string().max(60).optional(),
  guardianName: z.string().max(120).optional(),
  guardianPhone: z.string().max(40).optional(),
  guardianEmail: z.string().max(160).optional(),
  address: z.string().max(240).optional(),
  status: z.string().max(20).optional(),
  studentType: z.string().max(20).optional(),
  photo: z.string().max(400_000).optional(),
  photoThumb: z.string().max(80_000).optional(),
});

const importSchema = z.object({
  rows: z.array(z.record(z.string(), z.unknown())).min(1, 'Aucune ligne à importer.').max(500, '500 lignes maximum par import.'),
  dryRun: z.boolean().optional(),
  notify: z.boolean().optional(),
});

const STATUSES = ['actif', 'suspendu', 'diplome', 'parti'];
const normalize = (value) => String(value ?? '').trim();

/** « 6eme a », « 6ème A », « 6e » … → classe existante si possible. */
function resolveClass(classId, className, user = null) {
  const sc = schoolScope(user, 'c');
  const allClasses = all(`SELECT id, name, level FROM classes c WHERE ${sc.sql}`, ...sc.params);
  if (classId && allClasses.some((row) => row.id === classId)) {
    return { id: classId, name: allClasses.find((row) => row.id === classId).name };
  }
  const needle = normalize(className).toLowerCase().replace(/[èéê]/g, 'e').replace(/\s+/g, ' ');
  if (!needle) return { id: null, name: null };
  const found = allClasses.find((row) => {
    const name = normalize(row.name).toLowerCase().replace(/[èéê]/g, 'e').replace(/\s+/g, ' ');
    const level = normalize(row.level).toLowerCase().replace(/[èéê]/g, 'e');
    return name === needle || level === needle;
  });
  return found ? { id: found.id, name: found.name } : { id: null, name: null };
}

/** Accepte 2010-05-12, 12/05/2010 et 12-05-2010. */
function normalizeDate(value) {
  const text = normalize(value);
  if (!text) return null;
  const iso = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (iso) return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
  const french = text.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (french) return `${french[3]}-${french[2].padStart(2, '0')}-${french[1].padStart(2, '0')}`;
  return null;
}

const normalizeGender = (value) => {
  const text = normalize(value).toLowerCase();
  if (['f', 'femme', 'fille', 'féminin', 'feminin'].includes(text)) return 'F';
  if (['m', 'homme', 'garçon', 'garcon', 'masculin'].includes(text)) return 'M';
  return 'F';
};

router.post('/import', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden();
  const { rows, dryRun = false, notify = true } = parseBody(importSchema, req.body);

  const prepared = [];
  const skipped = [];
  const seen = new Set();

  rows.forEach((raw, index) => {
    const line = index + 1;
    const parsed = importRow.safeParse({
      firstName: normalize(raw.firstName ?? raw.prenom ?? raw['prénom']),
      lastName: normalize(raw.lastName ?? raw.nom),
      gender: normalize(raw.gender ?? raw.sexe ?? raw['sexe']),
      birthDate: normalize(raw.birthDate ?? raw.naissance ?? raw['date de naissance']),
      className: normalize(raw.className ?? raw.classe ?? raw.level),
      classId: normalize(raw.classId),
      guardianName: normalize(raw.guardianName ?? raw.tuteur ?? raw['nom du tuteur']),
      guardianPhone: normalize(raw.guardianPhone ?? raw.telephone ?? raw['téléphone']),
      guardianEmail: normalize(raw.guardianEmail ?? raw.email),
      address: normalize(raw.address ?? raw.adresse),
      status: normalize(raw.status ?? raw.statut),
      studentType: normalize(raw.studentType ?? raw.type),
      photo: raw.photo,
      photoThumb: raw.photoThumb,
    });
    if (!parsed.success) {
      skipped.push({ line, name: `${normalize(raw.firstName ?? raw.lastName)}`, reason: 'Prénom et nom obligatoires.' });
      return;
    }
    const row = parsed.data;
    const klass = resolveClass(row.classId, row.className, req.user);
    const birthDate = normalizeDate(row.birthDate ?? '');
    const key = `${row.firstName.toLowerCase()}|${row.lastName.toLowerCase()}|${birthDate ?? ''}`;
    if (seen.has(key)) {
      skipped.push({ line, name: `${row.firstName} ${row.lastName}`, reason: 'Ligne en double dans le fichier.' });
      return;
    }
    seen.add(key);
    const duplicate = get(
      `SELECT id FROM students
        WHERE lower(first_name) = lower(?) AND lower(last_name) = lower(?)
          AND COALESCE(birth_date, '') = ? AND school_id = ?`,
      row.firstName, row.lastName, birthDate ?? '', schoolIdOf(req.user),
    );
    if (duplicate) {
      skipped.push({ line, name: `${row.firstName} ${row.lastName}`, reason: 'Élève déjà enregistré.' });
      return;
    }
    const status = STATUSES.includes((row.status ?? '').toLowerCase()) ? (row.status ?? '').toLowerCase() : 'actif';
    prepared.push({
      line,
      firstName: row.firstName,
      lastName: row.lastName,
      gender: normalizeGender(row.gender),
      birthDate,
      classId: klass.id,
      className: klass.name ?? normalize(row.className) ?? null,
      guardianName: row.guardianName || null,
      guardianPhone: row.guardianPhone || null,
      guardianEmail: row.guardianEmail || null,
      address: row.address || null,
      status,
      studentType: (row.studentType ?? '').toLowerCase() === 'etudiant' ? 'etudiant' : 'eleve',
      photo: row.photo ?? null,
      photoThumb: row.photoThumb ?? null,
    });
  });

  if (dryRun) {
    return res.json({
      dryRun: true,
      received: rows.length,
      ready: prepared.length,
      created: 0,
      skipped,
      preview: prepared.slice(0, 12).map((row) => ({
        line: row.line,
        name: `${row.firstName} ${row.lastName}`,
        className: row.className ?? 'Sans classe',
        guardianPhone: row.guardianPhone,
        status: row.status,
      })),
    });
  }

  const created = [];
  const ts = now();
  const today = new Date().toISOString().slice(0, 10);
  const insert = (row) => {
    const id = uid('stu');
    run(
      `INSERT INTO students (id, matricule, first_name, last_name, gender, birth_date, class_id,
         guardian_name, guardian_phone, guardian_email, address, status, student_type, program_id,
         academic_level, enrolled_at, notes, photo_url, photo_thumb, school_id, tenant_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, ?, ?, ?, ?, ?, ?)`,
      id, nextMatricule(req.user), row.firstName, row.lastName, row.gender, row.birthDate, row.classId,
      row.guardianName, row.guardianPhone, row.guardianEmail, row.address, row.status, row.studentType,
      today, row.photo, row.photoThumb, schoolIdOf(req.user), req.user.tenantId ?? null, ts, ts,
    );
    // Carte scolaire (QR + code-barres + badge NFC) émise immédiatement.
    issueCard(id);
    const stored = get('SELECT id, matricule, first_name AS firstName, last_name AS lastName FROM students WHERE id = ?', id);
    created.push(stored);
    return stored;
  };

  try {
    db.exec('BEGIN');
    for (const row of prepared) insert(row);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw badRequest(`Import interrompu : ${error.message}`);
  }

  /*
   * Chaque élève importé ouvre aussi l'accès de sa famille. Les identifiants ne
   * sont envoyés par e-mail que pour un lot raisonnable, afin de ne pas vider
   * le quota du jour sur un fichier de rentrée.
   */
  let accountsOpened = 0;
  for (const student of created) {
    const access = ensureParentAccess(student.id, { actorId: req.user.id });
    if (!access?.credentials) continue;
    accountsOpened += 1;
    if (created.length <= 50) {
      await emailParentCredentials(access, `${student.firstName} ${student.lastName}`).catch(() => null);
    }
  }

  if (notify && created.length <= 50) {
    for (const student of created) {
      await notifyGuardian(student.id, {
        kind: 'inscription',
        title: `Nouvelle inscription : ${student.firstName} ${student.lastName}`,
        body: `La fiche de ${student.firstName} ${student.lastName} a été importée. Sa carte scolaire est disponible.`,
        sms: `School Net Academy : ${student.firstName} ${student.lastName} est inscrit(e). Carte scolaire disponible.`,
      }).catch(() => undefined);
    }
  }

  res.status(201).json({
    dryRun: false,
    received: rows.length,
    ready: prepared.length,
    created: created.length,
    skipped,
    accountsOpened,
    students: created.slice(0, 50),
  });
}));

/**
 * Compare la fiche avant/après modification et prévient le tuteur par e-mail
 * de chaque changement qui compte : classe, statut, coordonnées, notes…
 */
async function notifyStudentChanges(before, patch, after, req) {
  const events = [];
  const className = (classId) => (classId
    ? get('SELECT name FROM classes WHERE id = ?', classId)?.name ?? 'une autre classe'
    : 'aucune classe');

  if (patch.classId !== undefined && (before.class_id ?? null) !== (after.class_id ?? null)) {
    events.push({
      kind: 'scolarite',
      title: `${after.first_name} change de classe`,
      body: `${after.first_name} ${after.last_name} passe de ${className(before.class_id)} à ${className(after.class_id)} `
        + `à compter de maintenant. Les notes et paiements restent attachés à sa fiche.`,
      sms: `School Net Academy : ${after.first_name} passe en ${className(after.class_id)}.`,
    });
  }
  if (patch.status !== undefined && (before.status ?? null) !== (after.status ?? null)) {
    const labels = { actif: 'Inscrit(e)', inactif: 'Suspendu(e)', parti: 'Parti(e)', diplome: 'Diplômé(e)' };
    events.push({
      kind: 'scolarite',
      title: `Statut de ${after.first_name} mis à jour`,
      body: `Le statut de ${after.first_name} ${after.last_name} est désormais : ${labels[after.status] ?? after.status}.`,
      sms: `School Net Academy : statut de ${first(after.first_name)} : ${labels[after.status] ?? after.status}.`,
    });
  }
  if (patch.guardianEmail !== undefined && (before.guardian_email ?? '') !== (after.guardian_email ?? '')) {
    events.push({
      kind: 'scolarite',
      title: `Coordonnées du tuteur de ${after.first_name} mises à jour`,
      body: `L'adresse e-mail de contact pour ${after.first_name} ${after.last_name} a été mise à jour `
        + `(${after.guardian_email || 'aucune adresse'}). Les informations de scolarité seront envoyées à cette adresse.`,
    });
  }
  if (patch.guardianPhone !== undefined && (before.guardian_phone ?? '') !== (after.guardian_phone ?? '')) {
    events.push({
      kind: 'scolarite',
      title: `Téléphone du tuteur de ${after.first_name} mis à jour`,
      body: `Le numéro de contact de ${after.first_name} ${after.last_name} est désormais ${after.guardian_phone || 'non renseigné'}.`,
    });
  }
  for (const event of events) {
    await notifyStudent(after.id, event);
  }
  return events.length;
}

const first = (name = '') => String(name).trim().split(/\s+/)[0] || '';

router.post('/', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden();
  const data = parseBody(studentSchema, req.body);
  data.photo = cleanPhoto(data.photo);
  data.photoThumb = cleanPhoto(data.photoThumb);
  const school = schoolScope(req.user);
  const clsScope = schoolScope(req.user, 'c');
  if (data.classId && !get(`SELECT id FROM classes c WHERE c.id = ? AND ${clsScope.sql}`, data.classId, ...clsScope.params)) {
    throw badRequest('La classe sélectionnée est introuvable.');
  }
  const id = uid('stu');
  const ts = now();
  run(
    `INSERT INTO students (id, matricule, first_name, last_name, gender, birth_date, class_id,
       guardian_name, guardian_phone, guardian_email, address, status, student_type, program_id,
       academic_level, enrolled_at, notes, photo_url, photo_thumb, created_at, updated_at, school_id, tenant_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, data.matricule?.trim() || nextMatricule(req.user), ...toRow(data, new Date().toISOString().slice(0, 10), ts),
    schoolIdOf(req.user), req.user.tenantId ?? null,
  );
  // Chaque nouvel élève reçoit immédiatement sa carte (QR + code-barres + badge NFC).
  issueCard(id);
  /*
   * Espace parent automatique : l'e-mail du tuteur saisi sur la fiche suffit à
   * ouvrir son accès. Il reçoit ses identifiants (affichés à la direction et
   * envoyés par e-mail), puis voit son enfant dans « Mes enfants ».
   */
  const access = ensureParentAccess(id, { actorId: req.user.id });
  if (access?.credentials) {
    await emailParentCredentials(access, `${data.firstName} ${data.lastName}`).catch(() => null);
  }
  // Les parents sont prévenus par notification et par SMS.
  notifyGuardian(id, {
    kind: 'inscription',
    title: `Nouvelle inscription : ${data.firstName} ${data.lastName}`,
    body: `La fiche de ${data.firstName} ${data.lastName} vient d'être créée. Sa carte scolaire est disponible.`,
    sms: `School Net Academy : ${data.firstName} ${data.lastName} est bien inscrit(e). Consultez l'espace parent pour la suite.`,
  }).catch(() => undefined);
  const created = get('SELECT * FROM students WHERE id = ?', id);
  res.status(201).json({ student: created, parentAccess: parentAccessSummary(access) });
}));

router.patch('/:id', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden();
  const school = schoolScope(req.user);
  const existing = get(`SELECT * FROM students s WHERE s.id = ? AND ${school.sql}`, req.params.id, ...school.params);
  if (!existing) throw notFound('Élève introuvable.');
  const data = parseBody(studentSchema.partial(), req.body);
  if (data.photo !== undefined) data.photo = cleanPhoto(data.photo);
  if (data.photoThumb !== undefined) data.photoThumb = cleanPhoto(data.photoThumb);
  const clsScope = schoolScope(req.user, 'c');
  if (data.classId && !get(`SELECT id FROM classes c WHERE c.id = ? AND ${clsScope.sql}`, data.classId, ...clsScope.params)) {
    throw badRequest('La classe sélectionnée est introuvable.');
  }
  const fields = [];
  const params = [];
  const map = {
    firstName: 'first_name', lastName: 'last_name', gender: 'gender', birthDate: 'birth_date',
    classId: 'class_id', guardianName: 'guardian_name', guardianPhone: 'guardian_phone',
    guardianEmail: 'guardian_email', address: 'address', status: 'status', notes: 'notes',
    matricule: 'matricule', studentType: 'student_type', programId: 'program_id',
    academicLevel: 'academic_level', photo: 'photo_url', photoThumb: 'photo_thumb',
  };
  for (const [key, column] of Object.entries(map)) {
    if (data[key] !== undefined) {
      fields.push(`${column} = ?`);
      const nullable = ['classId', 'programId'].includes(key);
      params.push(nullable ? data[key] || null : data[key] ?? null);
    }
  }
  if (!fields.length) throw badRequest('Aucune modification fournie.');
  fields.push('updated_at = ?');
  params.push(now(), req.params.id);
  run(`UPDATE students SET ${fields.join(', ')} WHERE id = ?`, ...params);
  const updated = get('SELECT * FROM students WHERE id = ?', req.params.id);
  notifyStudentChanges(existing, data, updated, req).catch(() => undefined);

  /*
   * Renseigner (ou corriger) l'e-mail du tuteur ouvre son espace : le compte
   * est créé avec un mot de passe provisoire, ou rattaché s'il existe déjà.
   */
  let access = null;
  const emailChanged = data.guardianEmail !== undefined
    && String(data.guardianEmail ?? '').trim().toLowerCase() !== String(existing.guardian_email ?? '').trim().toLowerCase();
  if (emailChanged || (!existing.guardian_user_id && updated.guardian_email)) {
    access = ensureParentAccess(req.params.id, { actorId: req.user.id });
    if (access?.credentials) {
      await emailParentCredentials(access, `${updated.first_name} ${updated.last_name}`).catch(() => null);
    }
  }
  res.json({ student: updated, parentAccess: parentAccessSummary(access) });
}));

/**
 * Accès parent d'un élève : création, rattachement, ou nouveau mot de passe
 * provisoire. La direction récupère les identifiants une seule fois et peut les
 * renvoyer par e-mail au tuteur.
 */
router.post('/:id/parent-access', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden("Seule la direction peut ouvrir un accès parent.");
  const school = schoolScope(req.user);
  const student = get(
    `SELECT s.id, s.first_name AS firstName, s.last_name AS lastName FROM students s WHERE s.id = ? AND ${school.sql}`,
    req.params.id, ...school.params,
  );
  if (!student) throw notFound('Élève introuvable.');
  const reset = Boolean(req.body?.reset);

  const access = ensureParentAccess(req.params.id, { resetPassword: reset, actorId: req.user.id });
  if (!access) throw notFound('Élève introuvable.');
  if (access.status === 'other-role') {
    throw conflict("Cette adresse e-mail appartient déjà à un compte du personnel : renseignez une autre adresse pour le parent.");
  }
  if (access.status === 'no-email') {
    throw badRequest("Renseignez d'abord l'e-mail du tuteur sur la fiche de l'élève.");
  }
  if (access.credentials) {
    await emailParentCredentials(access, `${student.firstName} ${student.lastName}`).catch(() => null);
  }
  res.json({ parentAccess: parentAccessSummary(access), studentId: req.params.id });
}));

router.delete('/:id', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden();
  const school = schoolScope(req.user);
  const existing = get(
    `SELECT s.id, s.first_name AS firstName, s.last_name AS lastName FROM students s WHERE s.id = ? AND ${school.sql}`,
    req.params.id, ...school.params,
  );
  if (!existing) throw notFound('Élève introuvable.');

  // Supprimer une fiche effacerait en cascade les paiements, notes, présences et
  // emprunts : on refuse et on propose l'archivage (statut « Parti »).
  const counts = {
    paiements: get('SELECT COUNT(*) AS c FROM payments WHERE student_id = ?', req.params.id).c,
    notes: get('SELECT COUNT(*) AS c FROM grades WHERE student_id = ?', req.params.id).c,
    présences: get('SELECT COUNT(*) AS c FROM attendance WHERE student_id = ?', req.params.id).c,
    emprunts: get('SELECT COUNT(*) AS c FROM loans WHERE student_id = ?', req.params.id).c,
  };
  const history = Object.entries(counts)
    .filter(([, count]) => count > 0)
    .map(([label, count]) => `${count} ${label}`);

  if (history.length) {
    throw conflict(
      `La fiche de ${existing.firstName} ${existing.lastName} contient un historique (${history.join(', ')}). `
      + 'Pour la conserver, passez son statut à « Parti » au lieu de la supprimer.',
    );
  }

  void notifyStudent(req.params.id, {
    kind: 'scolarite',
    title: `Fiche de ${existing.firstName} ${existing.lastName} retirée`,
    body: `La fiche de ${existing.firstName} ${existing.lastName} a été retirée du registre de l'établissement. `
      + 'Contactez le secrétariat pour toute question.',
    sms: `School Net Academy : la fiche de ${existing.firstName} ${existing.lastName} a ete retiree du registre.`,
  });
  run('DELETE FROM students WHERE id = ?', req.params.id);
  res.json({ ok: true });
}));

export default router;
