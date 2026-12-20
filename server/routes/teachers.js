import { Router } from 'express';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { all, get, run, now, uid } from '../db.js';
import {
  parseBody, asyncHandler, notFound, conflict, forbidden, badRequest, schoolScope, schoolIdOf,
} from '../helpers.js';
import { recordAudit } from '../audit.js';
import { toMinor, fromMinor } from '../money.js';
import { cleanPhoto } from './students.js';
import { notifyTeacher } from '../notify.js';

/**
 * Enseignants — fiche complète.
 *
 * Outre l'identité administrative (nom, e-mail, téléphone, matière), la fiche
 * conserve l'état civil, la pièce d'identité, le diplôme, le contrat, la
 * rémunération, les coordonnées bancaires, un contact d'urgence et la photo.
 *
 * Confidentialité : la rémunération, le compte bancaire et le numéro de pièce
 * d'identité ne sont renvoyés qu'à la direction. Les autres profils reçoivent
 * `null` sur ces champs, même s'ils peuvent consulter l'annuaire.
 */
const router = Router();

const schema = z.object({
  firstName: z.string().min(2, 'Prénom requis.').max(60),
  lastName: z.string().min(2, 'Nom requis.').max(60),
  email: z.string().min(5, 'E-mail requis.').max(160),
  phone: z.string().max(40).nullable().optional(),
  subject: z.string().min(2, 'Matière requise.').max(60),
  status: z.enum(['actif', 'conge', 'parti']).default('actif'),
  hiredAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date attendue au format AAAA-MM-JJ.').nullable().optional(),
  notes: z.string().max(1200).nullable().optional(),

  // État civil
  gender: z.enum(['M', 'F']).nullable().optional(),
  birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date attendue au format AAAA-MM-JJ.').nullable().optional(),
  birthPlace: z.string().max(120).nullable().optional(),
  nationality: z.string().max(60).nullable().optional(),
  maritalStatus: z.enum(['celibataire', 'marie', 'divorce', 'veuf']).nullable().optional(),

  // Coordonnées
  address: z.string().max(240).nullable().optional(),
  city: z.string().max(80).nullable().optional(),

  // Pièce d'identité et diplôme
  idType: z.enum(['CNI', 'passeport', 'permis', 'autre']).nullable().optional(),
  idNumber: z.string().max(60).nullable().optional(),
  diploma: z.string().max(120).nullable().optional(),
  specialty: z.string().max(120).nullable().optional(),

  // Contrat et rémunération
  contractType: z.enum(['CDI', 'CDD', 'vacation', 'stage', 'benevolat']).nullable().optional(),
  salary: z.coerce.number().min(0).max(1_000_000_000).nullable().optional(),
  bankName: z.string().max(120).nullable().optional(),
  bankAccount: z.string().max(60).nullable().optional(),

  // Contact d'urgence
  emergencyName: z.string().max(120).nullable().optional(),
  emergencyPhone: z.string().max(40).nullable().optional(),

  // Photo (data URL JPG/PNG/WebP ≤ 400 ko, ou URL courte) + vignette
  photo: z.string().max(400_000).nullable().optional(),
  photoThumb: z.string().max(80_000).nullable().optional(),
});

const COLUMNS = {
  firstName: 'first_name', lastName: 'last_name', email: 'email', phone: 'phone',
  subject: 'subject', status: 'status', hiredAt: 'hired_at', notes: 'notes',
  gender: 'gender', birthDate: 'birth_date', birthPlace: 'birth_place',
  nationality: 'nationality', maritalStatus: 'marital_status',
  address: 'address', city: 'city', idType: 'id_type', idNumber: 'id_number',
  diploma: 'diploma', specialty: 'specialty', contractType: 'contract_type',
  bankName: 'bank_name', bankAccount: 'bank_account',
  emergencyName: 'emergency_name', emergencyPhone: 'emergency_phone',
  photo: 'photo_url', photoThumb: 'photo_thumb',
};

/** Devise de l'école (les rémunérations sont stockées en unités mineures). */
const currencyOf = (schoolId) =>
  get('SELECT currency FROM tenants WHERE id = ?', schoolId)?.currency ?? 'XAF';

/** Matricule enseignant lisible et unique dans l'école : ENS-2026-001. */
function nextEmployeeNumber(schoolId) {
  const year = new Date().getFullYear();
  const prefix = `ENS-${year}-`;
  const row = get(
    'SELECT COUNT(*) AS c FROM teachers WHERE school_id = ? AND employee_number LIKE ?',
    schoolId, `${prefix}%`,
  );
  let n = (Number(row?.c) || 0) + 1;
  let code = `${prefix}${String(n).padStart(3, '0')}`;
  while (get('SELECT 1 AS x FROM teachers WHERE school_id = ? AND employee_number = ?', schoolId, code)) {
    n += 1;
    code = `${prefix}${String(n).padStart(3, '0')}`;
  }
  return code;
}

/** Code lisible du badge enseignant; le code n'est pas un secret d'authentification. */
function newTeacherCardCode() {
  const year = String(new Date().getFullYear()).slice(-2);
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const code = `TCH-${year}-${randomBytes(4).toString('hex').toUpperCase()}`;
    if (!get('SELECT 1 AS x FROM teachers WHERE card_code = ?', code)) return code;
  }
  throw new Error('Impossible de générer un code de carte unique.');
}

/** Ligne SQL → objet public, avec masquage des données sensibles. */
function teacherPublic(row, { isAdmin, currency }) {
  if (!row) return null;
  const currencyCode = row.school_currency || currency || 'XAF';
  const salaryMinor = Number(row.salary_minor) || 0;
  return {
    id: row.id,
    employeeNumber: row.employee_number ?? null,
    firstName: row.first_name,
    lastName: row.last_name,
    fullName: `${row.first_name} ${row.last_name}`,
    gender: row.gender ?? null,
    birthDate: row.birth_date ?? null,
    birthPlace: row.birth_place ?? null,
    nationality: row.nationality ?? null,
    maritalStatus: row.marital_status ?? null,
    email: row.email,
    phone: row.phone ?? null,
    address: row.address ?? null,
    city: row.city ?? null,
    subject: row.subject,
    specialty: row.specialty ?? null,
    diploma: row.diploma ?? null,
    idType: row.id_type ?? null,
    // Pièce d'identité : direction uniquement.
    idNumber: isAdmin ? row.id_number ?? null : null,
    contractType: row.contract_type ?? null,
    status: row.status,
    hiredAt: row.hired_at ?? null,
    notes: row.notes ?? null,
    emergencyName: row.emergency_name ?? null,
    emergencyPhone: row.emergency_phone ?? null,
    photo: row.photo_url ?? null,
    photoThumb: row.photo_thumb ?? null,
    cardCode: isAdmin ? row.card_code ?? null : null,
    cardNfcTag: isAdmin ? row.card_nfc_tag ?? null : null,
    cardIssuedAt: row.card_issued_at ?? null,
    schoolName: row.school_name ?? 'School Net Academy',
    // Rémunération et coordonnées bancaires : direction uniquement.
    salaryMinor: isAdmin ? salaryMinor : null,
    salary: isAdmin ? fromMinor(salaryMinor, currencyCode) : null,
    currency: isAdmin ? currencyCode : null,
    bankName: isAdmin ? row.bank_name ?? null : null,
    bankAccount: isAdmin ? row.bank_account ?? null : null,
    classCount: Number(row.class_count) || 0,
    courseCount: Number(row.course_count) || 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const SELECT_COLUMNS = `t.*,
  (SELECT COUNT(*) FROM classes c WHERE c.teacher_id = t.id) AS class_count,
  (SELECT COUNT(*) FROM courses co WHERE co.teacher_id = t.id) AS course_count,
  (SELECT name FROM tenants school WHERE school.id = t.school_id) AS school_name`;

router.get('/', asyncHandler(async (req, res) => {
  if (req.user.role === 'parent') throw forbidden();
  const { search = '', status = '', subject = '', contract = '', gender = '' } = req.query;
  const school = schoolScope(req.user, 't');
  const filters = [school.sql];
  const params = [...school.params];
  if (search) {
    filters.push('(t.first_name LIKE ? OR t.last_name LIKE ? OR t.email LIKE ? OR t.employee_number LIKE ? OR t.phone LIKE ?)');
    const q = `%${search}%`;
    params.push(q, q, q, q, q);
  }
  if (status) { filters.push('t.status = ?'); params.push(status); }
  if (subject) { filters.push('t.subject = ?'); params.push(subject); }
  if (contract) { filters.push('t.contract_type = ?'); params.push(contract); }
  if (gender === 'F' || gender === 'M') { filters.push('t.gender = ?'); params.push(gender); }
  else if (gender === 'unknown') filters.push("(t.gender IS NULL OR trim(t.gender) = '')");

  const rows = all(
    `SELECT ${SELECT_COLUMNS} FROM teachers t WHERE ${filters.join(' AND ')}
      ORDER BY t.last_name COLLATE NOCASE, t.first_name COLLATE NOCASE`,
    ...params,
  );
  const isAdmin = req.user.role === 'admin';
  const currency = currencyOf(schoolIdOf(req.user));
  const items = rows.map((row) => teacherPublic(row, { isAdmin, currency }));
  const directoryStats = get(`SELECT COUNT(*) AS total,
      COALESCE(SUM(CASE WHEN t.status='actif' THEN 1 ELSE 0 END),0) AS actifs,
      COALESCE(SUM(CASE WHEN t.status='conge' THEN 1 ELSE 0 END),0) AS conge,
      COALESCE(SUM(CASE WHEN t.gender='F' THEN 1 ELSE 0 END),0) AS femmes,
      COALESCE(SUM(CASE WHEN t.gender='M' THEN 1 ELSE 0 END),0) AS hommes,
      COALESCE(SUM(CASE WHEN t.gender IS NULL OR trim(t.gender)='' THEN 1 ELSE 0 END),0) AS nonRenseigne
    FROM teachers t WHERE ${school.sql}`,
  ...school.params);

  const payroll = isAdmin
    ? items.reduce((sum, teacher) => sum + (teacher.salaryMinor ?? 0), 0)
    : null;

  res.json({
    items,
    currency,
    canManage: isAdmin,
    directoryStats,
    stats: {
      total: items.length,
      actifs: items.filter((t) => t.status === 'actif').length,
      conge: items.filter((t) => t.status === 'conge').length,
      partis: items.filter((t) => t.status === 'parti').length,
      matieres: new Set(items.map((t) => t.subject)).size,
      contrats: items.filter((t) => t.contractType).length,
      avecPhoto: items.filter((t) => Boolean(t.photo)).length,
      // Masse salariale mensuelle estimée (direction uniquement).
      masseSalarialeMinor: payroll,
      masseSalariale: payroll === null ? null : fromMinor(payroll, currency),
    },
  });
}));

router.get('/:id', asyncHandler(async (req, res) => {
  if (req.user.role === 'parent') throw forbidden();
  const school = schoolScope(req.user, 't');
  const row = get(`SELECT ${SELECT_COLUMNS} FROM teachers t WHERE t.id = ? AND ${school.sql}`,
    req.params.id, ...school.params);
  if (!row) throw notFound('Enseignant introuvable.');
  const currency = currencyOf(schoolIdOf(req.user));

  const classes = all(
    'SELECT id, name, level, room, capacity FROM classes WHERE teacher_id = ? ORDER BY name',
    row.id,
  );
  const courses = all(
    `SELECT c.id, c.title, c.subject, c.level, c.status, c.lessons_count AS lessonsCount,
            c.enrolled_count AS enrolledCount
       FROM courses c WHERE c.teacher_id = ? ORDER BY c.updated_at DESC`,
    row.id,
  );

  res.json({
    teacher: teacherPublic(row, { isAdmin: req.user.role === 'admin', currency }),
    classes,
    courses,
  });
}));

router.post('/', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden();
  const data = parseBody(schema, req.body);
  const schoolId = schoolIdOf(req.user);
  const currency = currencyOf(schoolId);
  const email = data.email.toLowerCase();
  if (get('SELECT id FROM teachers WHERE school_id = ? AND lower(email) = ?', schoolId, email)) {
    throw conflict('Un enseignant utilise déjà cette adresse e-mail.');
  }

  const id = uid('tch');
  const ts = now();
  const salaryMinor = data.salary === undefined || data.salary === null ? null : toMinor(data.salary, currency);
  const employeeNumber = nextEmployeeNumber(schoolId);
  const cardCode = newTeacherCardCode();

  run(
    `INSERT INTO teachers (id, first_name, last_name, email, phone, subject, status, hired_at, notes,
       school_id, employee_number, gender, birth_date, birth_place, nationality, marital_status,
       address, city, id_type, id_number, diploma, specialty, contract_type, salary_minor,
       bank_name, bank_account, emergency_name, emergency_phone, photo_url, photo_thumb,
       card_code, card_issued_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, data.firstName, data.lastName, email, data.phone ?? null, data.subject, data.status,
    data.hiredAt ?? null, data.notes ?? null, schoolId, employeeNumber,
    data.gender ?? null, data.birthDate ?? null, data.birthPlace ?? null, data.nationality ?? null,
    data.maritalStatus ?? null, data.address ?? null, data.city ?? null, data.idType ?? null,
    data.idNumber ?? null, data.diploma ?? null, data.specialty ?? null, data.contractType ?? null,
    salaryMinor, data.bankName ?? null, data.bankAccount ?? null, data.emergencyName ?? null,
    data.emergencyPhone ?? null, cleanPhoto(data.photo) ?? null, cleanPhoto(data.photoThumb) ?? null,
    cardCode, ts, ts, ts,
  );

  recordAudit({
    req, action: 'enseignant.cree', entity: 'teacher', entityId: id,
    after: {
      nom: `${data.firstName} ${data.lastName}`, matricule: employeeNumber, matiere: data.subject,
      contrat: data.contractType ?? null, salaireMinor: salaryMinor,
    },
  });

  const created = get(`SELECT ${SELECT_COLUMNS} FROM teachers t WHERE t.id = ?`, id);
  // Accueil du nouvel enseignant : e-mail + SMS avec son matricule.
  void notifyTeacher(created, {
    title: 'Bienvenue dans l’équipe pédagogique',
    body: `Votre fiche enseignant a été créée (matricule ${employeeNumber}, matière ${data.subject}). `
      + 'La direction peut la compléter à tout moment : identité, contrat, rémunération et photo.',
    sms: `School Net : bienvenue ! Votre matricule enseignant est ${employeeNumber}.`,
    kind: 'enseignant',
  });
  res.status(201).json({ teacher: teacherPublic(created, { isAdmin: true, currency }) });
}));

router.post('/:id/card', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden();
  const school = schoolScope(req.user, 't');
  const existing = get(`SELECT ${SELECT_COLUMNS} FROM teachers t WHERE t.id = ? AND ${school.sql}`,
    req.params.id, ...school.params);
  if (!existing) throw notFound('Enseignant introuvable.');
  const data = parseBody(z.object({ reissue: z.boolean().optional() }).strict(), req.body);
  const cardCode = existing.card_code && !data.reissue ? existing.card_code : newTeacherCardCode();
  const ts = now();
  const issuedAt = existing.card_code && !data.reissue ? existing.card_issued_at ?? ts : ts;
  run('UPDATE teachers SET card_code = ?, card_issued_at = ?, updated_at = ? WHERE id = ?',
    cardCode, issuedAt, ts, existing.id);
  recordAudit({
    req, action: existing.card_code && data.reissue ? 'enseignant.carte.renouvelee' : 'enseignant.carte.emise',
    entity: 'teacher', entityId: existing.id,
    before: { cardCode: existing.card_code ?? null }, after: { cardCode },
  });
  const teacher = get(`SELECT ${SELECT_COLUMNS} FROM teachers t WHERE t.id = ?`, existing.id);
  res.json({ teacher: teacherPublic(teacher, { isAdmin: true, currency: currencyOf(schoolIdOf(req.user)) }) });
}));

router.patch('/:id', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden();
  const school = schoolScope(req.user, 't');
  const existing = get(`SELECT ${SELECT_COLUMNS} FROM teachers t WHERE t.id = ? AND ${school.sql}`,
    req.params.id, ...school.params);
  if (!existing) throw notFound('Enseignant introuvable.');

  const data = parseBody(schema.partial(), req.body);
  const schoolId = schoolIdOf(req.user);
  const currency = currencyOf(schoolId);

  if (data.email) {
    const email = data.email.toLowerCase();
    const clash = get('SELECT id FROM teachers WHERE school_id = ? AND lower(email) = ?', schoolId, email);
    if (clash && clash.id !== existing.id) throw conflict('Un enseignant utilise déjà cette adresse e-mail.');
    data.email = email;
  }

  const fields = [];
  const params = [];
  for (const [key, column] of Object.entries(COLUMNS)) {
    if (data[key] === undefined) continue;
    fields.push(`${column} = ?`);
    if (key === 'photo' || key === 'photoThumb') params.push(cleanPhoto(data[key]) ?? null);
    else params.push(data[key] ?? null);
  }
  if (data.salary !== undefined) {
    fields.push('salary_minor = ?');
    params.push(data.salary === null ? null : toMinor(data.salary, currency));
  }
  if (!fields.length) throw badRequest('Aucune modification fournie.');
  fields.push('updated_at = ?');
  params.push(now(), existing.id);
  run(`UPDATE teachers SET ${fields.join(', ')} WHERE id = ?`, ...params);

  const updated = get(`SELECT ${SELECT_COLUMNS} FROM teachers t WHERE t.id = ?`, existing.id);
  recordAudit({
    req, action: 'enseignant.modifie', entity: 'teacher', entityId: existing.id,
    before: {
      nom: `${existing.first_name} ${existing.last_name}`, statut: existing.status,
      salaireMinor: existing.salary_minor, contrat: existing.contract_type,
    },
    after: {
      nom: `${updated.first_name} ${updated.last_name}`, statut: updated.status,
      salaireMinor: updated.salary_minor, contrat: updated.contract_type,
      champs: Object.keys(data),
    },
  });

  if (data.status && data.status !== existing.status) {
    const message = data.status === 'conge'
      ? { title: 'Votre congé est enregistré', body: 'Votre statut est passé à « En congé ». Bon repos !', sms: 'School Net : statut mis a jour (conge).' }
      : data.status === 'parti'
        ? { title: 'Fin de votre collaboration', body: 'Votre fiche passe en « Parti ». Merci pour votre engagement auprès des élèves.', sms: 'School Net : statut mis a jour (fin de collaboration).' }
        : { title: 'Votre statut est mis à jour', body: 'Votre statut est de nouveau « En poste ». Bonne reprise !', sms: 'School Net : statut mis a jour (en poste).' };
    void notifyTeacher(updated, { ...message, kind: 'enseignant' });
  }
  res.json({ teacher: teacherPublic(updated, { isAdmin: true, currency }) });
}));

router.delete('/:id', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden();
  const school = schoolScope(req.user, 't');
  const existing = get(`SELECT t.* FROM teachers t WHERE t.id = ? AND ${school.sql}`,
    req.params.id, ...school.params);
  if (!existing) throw notFound('Enseignant introuvable.');
  const cls = get('SELECT COUNT(*) AS c FROM classes WHERE teacher_id = ?', req.params.id).c;
  if (cls > 0) throw conflict(`Cet enseignant est titulaire de ${cls} classe(s). Désignez un remplaçant d'abord.`);
  run('DELETE FROM teachers WHERE id = ?', req.params.id);
  recordAudit({
    req, action: 'enseignant.supprime', entity: 'teacher', entityId: existing.id,
    before: {
      nom: `${existing.first_name} ${existing.last_name}`,
      matricule: existing.employee_number, matiere: existing.subject,
    },
  });
  res.json({ ok: true });
}));

export default router;
