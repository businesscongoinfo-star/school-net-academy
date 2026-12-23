import { Router } from 'express';
import { z } from 'zod';
import { all, get, run, now, uid, db } from '../db.js';
import {
  parseBody, asyncHandler, notFound, forbidden, badRequest, makeReference, conflict, stamp,
  schoolScope, schoolIdOf,
} from '../helpers.js';
import { notifyApplicant, notifyStaff } from '../notify.js';
import { nextMatricule } from './students.js';
import {
  emailParentCredentials, ensureParentAccess, parentAccessSummary, smsParentCredentials,
} from '../parentAccess.js';
import { createInvoice, invoicePublic, settingsOf } from '../finance.js';
import { toMinor } from '../money.js';
import { userCanAccessStaffModule, userHasStaffPermission } from '../roles.js';
import { deferConfirmedFeePayment } from '../superadmin-alerts.js';

const router = Router();

// Certains parcours renvoient exceptionnellement un nouveau mot de passe provisoire.
router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

function admissionPermissions(user) {
  const canManage = userHasStaffPermission(user, 'admissions.manage');
  const canManageFees = userHasStaffPermission(user, 'admissions.finance_manage')
    || userHasStaffPermission(user, 'finance.manage');
  const canViewFinance = canManageFees
    || userHasStaffPermission(user, 'admissions.finance_view');
  return { canManage, canViewFinance, canManageFees };
}

function requireAdmissionsViewer(user) {
  if (!userCanAccessStaffModule(user, 'admissions')) {
    throw forbidden('Votre rôle ne permet pas de consulter les dossiers d’admission.');
  }
}

function requireAdmissionsManager(user) {
  if (!admissionPermissions(user).canManage) {
    throw forbidden('Votre rôle ne permet pas de gérer les dossiers d’admission.');
  }
}

function requireAdmissionFinanceManager(user) {
  if (!admissionPermissions(user).canManageFees) {
    throw forbidden('La gestion des frais d’admission est réservée au service financier.');
  }
}

function admissionPublic(row, permissions = { canViewFinance: false }) {
  const output = { ...row };
  if (!permissions.canViewFinance) {
    for (const field of ['test_fee', 'test_fee_status', 'test_fee_method', 'test_fee_paid_at', 'test_fee_currency']) {
      delete output[field];
    }
  }
  return {
    ...output,
    studentName: row.student_name ?? row.studentName,
    birthDate: row.birth_date ?? row.birthDate,
    guardianName: row.guardian_name ?? row.guardianName,
    guardianPhone: row.guardian_phone ?? row.guardianPhone,
    guardianEmail: row.guardian_email ?? row.guardianEmail,
    previousSchool: row.previous_school ?? row.previousSchool,
    submittedAt: row.submitted_at ?? row.submittedAt,
    decisionAt: row.decision_at ?? row.decisionAt,
    photoThumb: row.photo_thumb ?? row.photoThumb,
    testFee: permissions.canViewFinance ? row.test_fee ?? row.testFee ?? null : null,
    testFeeStatus: permissions.canViewFinance ? row.test_fee_status ?? row.testFeeStatus ?? null : null,
    testFeeMethod: permissions.canViewFinance ? row.test_fee_method ?? row.testFeeMethod ?? null : null,
    testDate: row.test_date ?? row.testDate,
    testTime: row.test_time ?? row.testTime,
    testPlace: row.test_place ?? row.testPlace,
    testNote: row.test_note ?? row.testNote,
    decisionNote: row.decision_note ?? row.decisionNote,
  };
}

const STATUSES = ['en_attente', 'en_revue', 'acceptee', 'refusee', 'inscrite'];
const guardianEmailSchema = z.string().trim().email('Adresse e-mail du tuteur invalide.').max(160);

/**
 * Niveau identique malgré les accents, la casse ou les espaces saisis.
 * La sélection reste une correspondance exacte du libellé normalisé : aucune
 * affectation de secours vers une classe d'un autre niveau n'est autorisée.
 */
function normalizeAdmissionLevel(value) {
  return String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .trim().replace(/\s+/g, ' ').toLocaleLowerCase('fr-FR');
}

/**
 * Affectation lors de POST /:id/enroll (après acceptation du dossier), pas au
 * simple changement de statut `acceptee`. Le niveau demandé sur l'admission
 * désigne les classes candidates; parmi elles, la classe ayant le plus faible
 * taux de remplissage est choisie, puis le nom et l'id départagent à égalité.
 * Un classId fourni par un ancien client ne sert que de préférence au même
 * niveau. Les places sont vérifiées dans la transaction de conversion.
 */
function admissionClass(admission, schoolId, preferredClassId = null) {
  const requestedLevel = normalizeAdmissionLevel(admission.level);
  if (!requestedLevel) throw badRequest('Le niveau demandé est requis pour affecter une classe.');
  const classes = all(
    `SELECT c.id, c.name, c.level, c.capacity,
            (SELECT COUNT(*) FROM students s WHERE s.class_id = c.id AND s.school_id = c.school_id
              AND s.status = 'actif') AS studentCount
       FROM classes c WHERE c.school_id = ?
      ORDER BY c.name COLLATE NOCASE, c.id`,
    schoolId,
  ).map((row) => ({ ...row, capacity: Number(row.capacity) || 0, studentCount: Number(row.studentCount) || 0 }));
  const matching = classes.filter((row) => normalizeAdmissionLevel(row.level) === requestedLevel);
  if (!matching.length) {
    throw badRequest(`Aucune classe n’est configurée pour le niveau « ${admission.level} ». Créez une classe de ce niveau avant de finaliser l’inscription.`);
  }

  let target;
  if (preferredClassId) {
    target = matching.find((row) => row.id === preferredClassId);
    if (!target) {
      const other = classes.find((row) => row.id === preferredClassId);
      if (!other) throw badRequest('Classe introuvable dans cet établissement.');
      throw badRequest(`La classe ${other.name} ne correspond pas au niveau demandé « ${admission.level} ».`);
    }
  } else {
    target = [...matching].filter((row) => row.capacity > row.studentCount).sort((left, right) => {
      const loadDifference = (left.studentCount / left.capacity) - (right.studentCount / right.capacity);
      if (loadDifference) return loadDifference;
      if (left.studentCount !== right.studentCount) return left.studentCount - right.studentCount;
      const leftName = String(left.name ?? '').toLocaleLowerCase('fr-FR');
      const rightName = String(right.name ?? '').toLocaleLowerCase('fr-FR');
      return leftName.localeCompare(rightName, 'fr-FR') || String(left.id).localeCompare(String(right.id));
    })[0];
    if (!target) throw conflict(`Toutes les classes du niveau « ${admission.level} » sont complètes.`);
  }

  if (target.studentCount >= target.capacity) {
    throw conflict(`La classe ${target.name} est complète (${target.capacity} places).`);
  }
  return target;
}

const schema = z.object({
  studentName: z.string().min(3, "Nom de l'élève requis.").max(120),
  birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date attendue au format AAAA-MM-JJ.').nullable().optional(),
  gender: z.enum(['F', 'M']).default('F'),
  level: z.string().min(1, 'Niveau souhaité requis.').max(30),
  guardianName: z.string().min(2, 'Nom du parent/tuteur requis.').max(120),
  guardianPhone: z.string().max(40).nullable().optional(),
  guardianEmail: z.string().max(160).nullable().optional(),
  previousSchool: z.string().max(160).nullable().optional(),
  status: z.enum(STATUSES).default('en_attente'),
  source: z.string().max(60).nullable().optional(),
  notes: z.string().max(600).nullable().optional(),
  decisionNote: z.string().trim().max(400).nullable().optional(),
});
const patchSchema = schema.extend({
  gender: z.enum(['F', 'M']).optional(),
  status: z.enum(STATUSES).optional(),
}).partial();

router.get('/', asyncHandler(async (req, res) => {
  requireAdmissionsViewer(req.user);
  const { search = '', status = '' } = req.query;
  const permissions = admissionPermissions(req.user);
  const school = schoolScope(req.user, 'a');
  const filters = [school.sql];
  const params = [...school.params];
  if (search) {
    filters.push('(a.student_name LIKE ? OR a.reference LIKE ? OR a.guardian_name LIKE ?)');
    const q = `%${search}%`;
    params.push(q, q, q);
  }
  if (status) { filters.push('a.status = ?'); params.push(status); }

  const feeColumns = permissions.canViewFinance
    ? 'a.test_fee AS testFee, a.test_fee_status AS testFeeStatus'
    : 'NULL AS testFee, NULL AS testFeeStatus';
  const items = all(
    `SELECT a.id, a.reference, a.student_name AS studentName, a.birth_date AS birthDate, a.gender,
            a.level, a.guardian_name AS guardianName, a.guardian_phone AS guardianPhone,
            a.guardian_email AS guardianEmail, a.previous_school AS previousSchool, a.status,
            a.source, a.submitted_at AS submittedAt, a.decision_at AS decisionAt, a.notes,
            a.photo_thumb AS photoThumb, a.public_token AS publicToken,
            ${feeColumns}, a.test_date AS testDate,
            a.test_time AS testTime, a.test_place AS testPlace, a.decision_note AS decisionNote,
            (SELECT COUNT(*) FROM admission_documents d WHERE d.admission_id = a.id
               AND COALESCE(d.school_id, a.school_id) = a.school_id) AS documentCount
       FROM admissions a WHERE ${filters.join(' AND ')}
      ORDER BY a.submitted_at DESC`,
    ...params,
  );

  const stats = STATUSES.reduce((acc, s) => {
    acc[s] = items.filter((i) => i.status === s).length;
    return acc;
  }, {});

  res.json({
    items,
    canManage: permissions.canManage,
    canViewFinance: permissions.canViewFinance,
    canManageFees: permissions.canManageFees,
    stats: {
      ...stats,
      total: items.length,
      traitees: items.filter((i) => ['acceptee', 'refusee', 'inscrite'].includes(i.status)).length,
      enCours: items.filter((i) => ['en_attente', 'en_revue'].includes(i.status)).length,
    },
  });
}));

/** Dossier complet : identité, pièces jointes, frais de test, convocation. */
router.get('/:id', asyncHandler(async (req, res) => {
  requireAdmissionsViewer(req.user);
  const permissions = admissionPermissions(req.user);
  const school = schoolScope(req.user, 'a');
  const admission = get(`SELECT a.* FROM admissions a WHERE a.id = ? AND ${school.sql}`, req.params.id, ...school.params);
  if (!admission) throw notFound('Dossier introuvable.');

  const documents = all(
    `SELECT d.id, d.kind, d.label, d.file_name AS fileName, d.mime, d.size, d.created_at AS createdAt
       FROM admission_documents d
      WHERE d.admission_id = ? AND COALESCE(d.school_id, ?) = ? ORDER BY d.created_at`,
    admission.id, admission.school_id, admission.school_id,
  );
  const payments = permissions.canViewFinance ? all(
    `SELECT reference, amount, currency, method, provider, phone, status,
            created_at AS createdAt, confirmed_at AS confirmedAt
       FROM admission_payments WHERE admission_id = ? AND COALESCE(school_id, ?) = ? ORDER BY created_at DESC`,
    admission.id, admission.school_id, admission.school_id,
  ) : [];

  res.json({
    admission: admissionPublic({ ...admission, photo: admission.photo_url }, permissions),
    documents,
    payments,
    canManage: permissions.canManage,
    canViewFinance: permissions.canViewFinance,
    canManageFees: permissions.canManageFees,
  });
}));

/** Pièce jointe d'un dossier : réservée à l'établissement. */
router.get('/:id/documents/:documentId', asyncHandler(async (req, res) => {
  requireAdmissionsViewer(req.user);
  const school = schoolScope(req.user, 'a');
  const row = get(
    `SELECT d.* FROM admission_documents d
       JOIN admissions a ON a.id = d.admission_id
      WHERE d.id = ? AND a.id = ? AND COALESCE(d.school_id, a.school_id) = a.school_id AND ${school.sql}`,
    req.params.documentId, req.params.id, ...school.params,
  );
  if (!row) throw notFound('Pièce introuvable.');

  const base64 = String(row.data).slice(String(row.data).indexOf(',') + 1);
  res.setHeader('Content-Type', row.mime || 'application/octet-stream');
  res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(row.file_name ?? 'document')}"`);
  res.setHeader('Cache-Control', 'private, max-age=60');
  res.send(Buffer.from(base64, 'base64'));
}));

router.post('/', asyncHandler(async (req, res) => {
  requireAdmissionsManager(req.user);
  const permissions = admissionPermissions(req.user);
  const data = parseBody(schema, req.body);
  if (data.status === 'inscrite') {
    throw badRequest('Utilisez l’action « Inscrire » pour créer la fiche élève et affecter sa classe automatiquement.');
  }
  const id = uid('adm');
  const { createdAt, updatedAt } = stamp();
  const isDecided = ['acceptee', 'refusee', 'inscrite'].includes(data.status);
  run(
    `INSERT INTO admissions (id, reference, student_name, birth_date, gender, level, guardian_name,
       guardian_phone, guardian_email, previous_school, status, source, submitted_at, decision_at, notes,
       school_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, makeReference('INS', 'admissions'), data.studentName, data.birthDate ?? null, data.gender,
    data.level, data.guardianName, data.guardianPhone ?? null, data.guardianEmail ?? null,
    data.previousSchool ?? null, data.status, data.source ?? 'Site web', now(),
    isDecided ? now() : null, data.notes ?? null, schoolIdOf(req.user), createdAt, updatedAt,
  );
  const createdAdmission = get('SELECT * FROM admissions WHERE id = ? AND school_id = ?', id, schoolIdOf(req.user));
  // La direction est prévenue de chaque nouveau dossier (in-app + e-mail).
  void notifyStaff({
    schoolId: schoolIdOf(req.user),
    roles: ['admin'],
    excludeUserId: req.user.id,
    kind: 'admission',
    title: 'Nouveau dossier d’inscription',
    body: `${createdAdmission.student_name} postule en ${createdAdmission.level} (réf. ${createdAdmission.reference}).`,
    link: '/app/inscriptions',
  });
  if (createdAdmission.guardian_email || createdAdmission.guardian_phone) {
    void notifyApplicant(createdAdmission, {
      title: 'Votre dossier a bien été reçu',
      body: `Le dossier de ${createdAdmission.student_name} en ${createdAdmission.level} est enregistré `
        + `sous la référence ${createdAdmission.reference}. Vous serez informé de la décision.`,
      sms: `School Net : dossier ${createdAdmission.reference} recu pour ${createdAdmission.student_name}.`,
    });
  }
  res.status(201).json({
    admission: admissionPublic(createdAdmission, permissions),
    canManage: permissions.canManage,
    canViewFinance: permissions.canViewFinance,
    canManageFees: permissions.canManageFees,
  });
}));

router.patch('/:id', asyncHandler(async (req, res) => {
  requireAdmissionsManager(req.user);
  const permissions = admissionPermissions(req.user);
  const directFeeFields = ['testFee', 'testFeeStatus', 'testFeeMethod', 'test_fee', 'test_fee_status', 'test_fee_method'];
  if (directFeeFields.some((field) => Object.hasOwn(req.body ?? {}, field))) {
    if (!permissions.canManageFees) requireAdmissionFinanceManager(req.user);
    throw badRequest('Les frais de test se gèrent via l’action financière dédiée.');
  }
  const school = schoolScope(req.user, 'a');
  const existing = get(`SELECT * FROM admissions a WHERE a.id = ? AND ${school.sql}`, req.params.id, ...school.params);
  if (!existing) throw notFound('Dossier introuvable.');
  const data = parseBody(patchSchema, req.body);
  if (data.status === 'inscrite' && existing.status !== 'inscrite') {
    throw badRequest('Finalisez la conversion via l’action « Inscrire » afin de créer la fiche élève et sa classe automatiquement.');
  }
  const map = {
    studentName: 'student_name', birthDate: 'birth_date', gender: 'gender', level: 'level',
    guardianName: 'guardian_name', guardianPhone: 'guardian_phone', guardianEmail: 'guardian_email',
    previousSchool: 'previous_school', status: 'status', source: 'source', notes: 'notes',
    decisionNote: 'decision_note',
  };
  const fields = [];
  const params = [];
  for (const [key, column] of Object.entries(map)) {
    if (data[key] !== undefined) {
      fields.push(`${column} = ?`);
      params.push(data[key] ?? null);
    }
  }
  if (data.status && data.status !== existing.status) {
    fields.push('decision_at = ?');
    params.push(['acceptee', 'refusee', 'inscrite'].includes(data.status) ? now() : null);
  }
  if (!fields.length) throw badRequest('Aucune modification fournie.');
  fields.push('updated_at = ?');
  params.push(now(), req.params.id);
  if (schoolIdOf(req.user)) {
    params.push(schoolIdOf(req.user));
    run(`UPDATE admissions SET ${fields.join(', ')} WHERE id = ? AND school_id = ?`, ...params);
  } else {
    run(`UPDATE admissions SET ${fields.join(', ')} WHERE id = ?`, ...params);
  }
  const updated = get(`SELECT a.* FROM admissions a WHERE a.id = ? AND ${school.sql}`, req.params.id, ...school.params);
  if (data.status && data.status !== existing.status) {
    const decision = {
      acceptee: {
        title: 'Dossier accepté',
        body: `Bonne nouvelle : le dossier de ${updated.student_name} en ${updated.level} est accepté. `
          + (updated.test_date
            ? `Test d’admission le ${updated.test_date}${updated.test_time ? ` à ${updated.test_time}` : ''}`
              + `${updated.test_place ? ` — ${updated.test_place}` : ''}. `
            : '')
          + 'Présentez-vous à l’établissement pour finaliser l’inscription.',
        sms: `School Net : dossier ${updated.reference} accepte. Bienvenue !`,
      },
      refusee: {
        title: 'Décision sur votre dossier',
        body: `Le dossier de ${updated.student_name} en ${updated.level} n’a pas été retenu cette fois-ci. `
          + (updated.decision_note ? `Motif indiqué par l’établissement : ${updated.decision_note}. ` : '')
          + 'L’établissement reste à votre disposition pour la prochaine rentrée.',
        sms: `School Net : dossier ${updated.reference} non retenu.`,
      },
      inscrite: {
        title: 'Inscription confirmée',
        body: `L’inscription de ${updated.student_name} est confirmée. Un matricule et une carte scolaire ont été générés.`,
        sms: `School Net : inscription confirmee (${updated.reference}).`,
      },
    }[data.status];
    if (decision) void notifyApplicant(updated, decision);
  }
  res.json({
    admission: admissionPublic(updated, permissions),
    canManage: permissions.canManage,
    canViewFinance: permissions.canViewFinance,
    canManageFees: permissions.canManageFees,
  });
}));

/** Convocation au test d'admission : la famille reçoit date, heure et lieu. */
router.post('/:id/test', asyncHandler(async (req, res) => {
  requireAdmissionsManager(req.user);
  const permissions = admissionPermissions(req.user);
  if (Object.hasOwn(req.body ?? {}, 'feeStatus')) {
    if (!permissions.canManageFees) requireAdmissionFinanceManager(req.user);
    throw badRequest('Le statut financier se met à jour via l’action financière dédiée.');
  }
  const school = schoolScope(req.user, 'a');
  const admission = get(`SELECT * FROM admissions a WHERE a.id = ? AND ${school.sql}`, req.params.id, ...school.params);
  if (!admission) throw notFound('Dossier introuvable.');

  const data = parseBody(z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date attendue au format AAAA-MM-JJ.'),
    time: z.string().trim().max(10).nullable().optional(),
    place: z.string().trim().max(160).nullable().optional(),
    note: z.string().trim().max(400).nullable().optional(),
  }), req.body);

  const ts = now();
  const fields = ['test_date = ?', 'test_time = ?', 'test_place = ?', 'test_note = ?', 'updated_at = ?'];
  const params = [data.date, data.time ?? null, data.place ?? null, data.note ?? null, ts];
  if (schoolIdOf(req.user)) {
    params.push(admission.id, schoolIdOf(req.user));
    run(`UPDATE admissions SET ${fields.join(', ')} WHERE id = ? AND school_id = ?`, ...params);
  } else {
    run(`UPDATE admissions SET ${fields.join(', ')} WHERE id = ?`, ...params, admission.id);
  }

  const updated = get(`SELECT a.* FROM admissions a WHERE a.id = ? AND ${school.sql}`,
    admission.id, ...school.params);
  void notifyApplicant(updated, {
    title: 'Convocation au test d’admission',
    body: `${updated.student_name} est convoqué(e) le ${data.date}${data.time ? ` à ${data.time}` : ''}`
      + `${data.place ? ` — ${data.place}` : ''}. `
      + (data.note ? `${data.note} ` : '')
      + (Number(updated.test_fee ?? 0) > 0
        ? `Frais de test : ${updated.test_fee} ${updated.test_fee_currency ?? 'FCFA'}`
          + `${updated.test_fee_status === 'paye' ? ' (réglés)' : ' à régler'}.`
        : ''),
    sms: `School Net : ${updated.student_name} convoque(e) le ${data.date}${data.time ? ` ${data.time}` : ''}. Dossier ${updated.reference}.`,
  });

  res.json({
    admission: admissionPublic(updated, permissions),
    canManage: permissions.canManage,
    canViewFinance: permissions.canViewFinance,
    canManageFees: permissions.canManageFees,
  });
}));

/** Frais de test encaissés sur place (ou exonération) par l'établissement. */
router.post('/:id/fee', asyncHandler(async (req, res) => {
  requireAdmissionsManager(req.user);
  requireAdmissionFinanceManager(req.user);
  const permissions = admissionPermissions(req.user);
  const school = schoolScope(req.user, 'a');
  const data = parseBody(z.object({
    status: z.enum(['paye', 'exonere', 'a_payer']),
    method: z.string().trim().max(40).nullable().optional(),
  }).strict(), req.body);

  let admission;
  let updated;
  let shouldNotify = false;
  const ts = now();
  db.exec('BEGIN IMMEDIATE');
  try {
    admission = get(`SELECT * FROM admissions a WHERE a.id = ? AND ${school.sql}`, req.params.id, ...school.params);
    if (!admission) throw notFound('Dossier introuvable.');

    const paidPayment = get(
      `SELECT id, method, confirmed_at AS confirmedAt FROM admission_payments
        WHERE admission_id = ? AND COALESCE(school_id, ?) = ? AND status = 'paye'
        ORDER BY created_at LIMIT 1`,
      admission.id, admission.school_id, admission.school_id,
    );
    if (data.status === 'paye') {
      if (admission.test_fee_status === 'paye' || paidPayment) {
        if (admission.test_fee_status !== 'paye') {
          run(
            'UPDATE admissions SET test_fee_status = ?, test_fee_method = COALESCE(?, ?), test_fee_paid_at = COALESCE(?, ?), updated_at = ? WHERE id = ? AND school_id = ?',
            'paye', data.method ?? null, paidPayment?.method ?? null, paidPayment?.confirmedAt ?? null, ts,
            ts, admission.id, admission.school_id,
          );
        }
        updated = get(`SELECT a.* FROM admissions a WHERE a.id = ? AND ${school.sql}`, admission.id, ...school.params);
        db.exec('COMMIT');
        res.json({
          admission: admissionPublic(updated, permissions),
          canManage: permissions.canManage,
          canViewFinance: permissions.canViewFinance,
          canManageFees: permissions.canManageFees,
          alreadyRecorded: true,
        });
        return;
      }
      if (Number(admission.test_fee ?? 0) <= 0) {
        throw badRequest('Aucun frais de test positif n’est configuré pour ce dossier.');
      }
      if (admission.test_fee_status === 'exonere') {
        throw conflict('Les frais ont été exonérés. Réactivez-les en statut « à payer » avant tout encaissement.');
      }
    } else if (admission.test_fee_status === 'paye' || paidPayment) {
      throw conflict('Ces frais sont déjà enregistrés comme réglés; utilisez une procédure de remboursement plutôt qu’une réouverture.');
    }

    const pendingPayment = get(
      `SELECT id FROM admission_payments
        WHERE admission_id = ? AND COALESCE(school_id, ?) = ? AND status = 'en_attente'
        ORDER BY created_at LIMIT 1`,
      admission.id, admission.school_id, admission.school_id,
    );
    if (pendingPayment) {
      throw conflict('Une demande de paiement est encore en attente. Attendez sa confirmation avant de modifier le statut des frais.');
    }

    run(
      `UPDATE admissions SET test_fee_status = ?, test_fee_method = COALESCE(?, test_fee_method),
         test_fee_paid_at = ?, updated_at = ? WHERE id = ? AND school_id = ?`,
      data.status, data.method ?? null, data.status === 'paye' ? ts : null, ts, admission.id, admission.school_id,
    );
    if (data.status === 'paye') {
      run(
        `INSERT INTO admission_payments (id, admission_id, school_id, reference, amount, currency, method, status, created_at, confirmed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'paye', ?, ?)`,
        uid('adp'), admission.id, admission.school_id, makeReference('FRT', 'admission_payments'),
        Number(admission.test_fee), admission.test_fee_currency ?? settingsOf(admission.school_id).currency,
        data.method ?? 'Espèces', ts, ts,
      );
    }
    updated = get(`SELECT a.* FROM admissions a WHERE a.id = ? AND ${school.sql}`, admission.id, ...school.params);
    shouldNotify = data.status !== 'a_payer';
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  if (data.status === 'paye') deferConfirmedFeePayment({
    tenantId: updated.school_id, reference: updated.reference,
    amount: Number(updated.test_fee), currency: updated.test_fee_currency ?? settingsOf(updated.school_id).currency,
    studentName: updated.student_name, source: 'frais de test d’admission confirmés', response: res,
  });
  if (shouldNotify) {
    void notifyApplicant(updated, {
      title: data.status === 'paye' ? 'Frais de test réglés' : 'Frais de test exonérés',
      body: data.status === 'paye'
        ? `Les frais de test de ${updated.student_name} (${updated.test_fee} ${updated.test_fee_currency ?? 'FCFA'}) sont bien enregistrés. `
          + 'Merci, vous pouvez vous présenter au test.'
        : `L’établissement n’attend pas de frais de test pour le dossier de ${updated.student_name}.`,
      sms: `School Net : frais de test ${updated.reference} ${data.status === 'paye' ? 'regles' : 'exoneres'}.`,
    });
  }

  res.json({
    admission: admissionPublic(updated, permissions),
    canManage: permissions.canManage,
    canViewFinance: permissions.canViewFinance,
    canManageFees: permissions.canManageFees,
    alreadyRecorded: false,
  });
}));

router.delete('/:id', asyncHandler(async (req, res) => {
  requireAdmissionsManager(req.user);
  const school = schoolScope(req.user, 'a');
  const admission = get(`SELECT a.* FROM admissions a WHERE a.id = ? AND ${school.sql}`, req.params.id, ...school.params);
  if (!admission) throw notFound('Dossier introuvable.');
  const paymentHistory = get(
    'SELECT COUNT(*) AS total FROM admission_payments WHERE admission_id = ? AND COALESCE(school_id, ?) = ?',
    admission.id, admission.school_id, admission.school_id,
  );
  if (Number(paymentHistory?.total ?? 0) > 0 || admission.test_fee_status === 'paye') {
    throw conflict('Ce dossier possède un historique financier. Il ne peut pas être supprimé afin de préserver le registre des paiements.');
  }
  run(
    'DELETE FROM admission_documents WHERE admission_id = ? AND COALESCE(school_id, ?) = ?',
    admission.id, admission.school_id, admission.school_id,
  );
  run('DELETE FROM admissions WHERE id = ? AND school_id = ?', admission.id, admission.school_id);
  res.json({ ok: true });
}));

/** Transforme un dossier accepté en élève inscrit. */
router.post('/:id/enroll', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  requireAdmissionsManager(req.user);
  const permissions = admissionPermissions(req.user);
  const school = schoolScope(req.user, 'a');
  const { classId: preferredClassId } = parseBody(z.object({
    // Compatibilité API : la préférence doit toujours être du niveau de l'admission.
    classId: z.string().trim().min(1).max(100).optional(),
  }), req.body ?? {});
  const schoolId = schoolIdOf(req.user);
  let admission;
  let studentId;
  let student;
  let invoice;
  let access;
  let firstName;
  let lastName;
  let target;
  const ts = now();

  // La fiche élève, la facture et le lien parent forment une seule conversion :
  // deux validations simultanées ne peuvent pas créer deux enfants/factures.
  db.exec('BEGIN IMMEDIATE');
  try {
    admission = get(`SELECT * FROM admissions a WHERE a.id = ? AND ${school.sql}`, req.params.id, ...school.params);
    if (!admission) throw notFound('Dossier introuvable.');
    if (admission.status === 'inscrite') throw conflict('Ce dossier a déjà été converti en inscription.');
    if (admission.status !== 'acceptee') throw badRequest('Acceptez le dossier avant de finaliser l’inscription.');

    const rawGuardianEmail = String(admission.guardian_email ?? '').trim();
    if (!rawGuardianEmail) {
      throw badRequest('L’e-mail du tuteur est obligatoire pour finaliser l’inscription et créer son accès parent.');
    }
    const validatedGuardianEmail = guardianEmailSchema.safeParse(rawGuardianEmail);
    if (!validatedGuardianEmail.success) {
      throw badRequest('L’e-mail du tuteur est invalide. Corrigez-le dans le dossier avant la conversion.');
    }
    admission.guardian_email = validatedGuardianEmail.data.toLowerCase();

    target = admissionClass(admission, schoolId, preferredClassId);

    const names = admission.student_name.trim().split(/\s+/);
    firstName = names[0];
    lastName = names.slice(1).join(' ') || names[0];
    studentId = uid('stu');
    const year = new Date().getFullYear();
    const matricule = nextMatricule(req.user);

    run(
      `INSERT INTO students (id, matricule, first_name, last_name, gender, birth_date, class_id, academic_level,
         guardian_name, guardian_phone, guardian_email, address, status, enrolled_at, notes,
         school_id, tenant_id, created_at, updated_at, photo_url, photo_thumb)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'actif', ?, ?, ?, ?, ?, ?, ?, ?)`,
      studentId, matricule, firstName, lastName, admission.gender, admission.birth_date,
      target.id, admission.level, admission.guardian_name, admission.guardian_phone, admission.guardian_email,
      null, new Date().toISOString().slice(0, 10), `Converti depuis le dossier ${admission.reference}`,
      schoolId, req.user.tenantId ?? null, ts, ts,
      admission.photo_url ?? null, admission.photo_thumb ?? null,
    );

    // Les pièces jointes du dossier restent rattachées à l'élève créé.
    run(
      'UPDATE admission_documents SET student_id = ?, school_id = COALESCE(school_id, ?) WHERE admission_id = ? AND COALESCE(school_id, ?) = ?',
      studentId, schoolId, admission.id, schoolId, schoolId,
    );

    // La facture fixe d’inscription est émise uniquement si le rôle a le droit
    // financier; la conversion du dossier reste possible pour le secrétariat.
    if (permissions.canManageFees) {
      const currency = settingsOf(schoolId).currency;
      const dueDate = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
      invoice = createInvoice({
        schoolId,
        studentId,
        year: String(year),
        firstDueDate: dueDate,
        customItems: [{ label: "Frais d'inscription", amountMinor: toMinor(25_000, currency), dueDate }],
        notes: `Frais d'inscription — à encaisser · dossier ${admission.reference}`,
      });
    }

    run("UPDATE admissions SET status = 'inscrite', guardian_email = ?, decision_at = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      admission.guardian_email, ts, ts, admission.id, schoolId);

    // Un parent existant garde son mot de passe; seul un nouveau compte reçoit
    // des identifiants provisoires. Les frères/sœurs de la même école sont liés.
    access = ensureParentAccess(studentId, { actorId: req.user.id });
    student = get(`SELECT s.id, s.matricule, s.first_name AS firstName, s.last_name AS lastName,
        s.class_id AS classId, c.name AS className, c.level AS classLevel
      FROM students s LEFT JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
      WHERE s.id = ? AND s.school_id = ?`, studentId, schoolId);
    admission = get(`SELECT a.* FROM admissions a WHERE a.id = ? AND ${school.sql}`, admission.id, ...school.params);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  let emailDelivery = null;
  let smsDelivery = null;
  let enrollmentNoticeDelivery = null;
  if (access?.credentials) {
    [emailDelivery, smsDelivery] = await Promise.all([
      emailParentCredentials(access, `${firstName} ${lastName}`),
      smsParentCredentials(access),
    ]);
  }
  if (admission.guardian_email || admission.guardian_phone) {
    const existingParent = access?.status === 'existing';
    enrollmentNoticeDelivery = await notifyApplicant(admission, {
      title: 'Inscription confirmée',
      body: `L’inscription de ${firstName} ${lastName} est finalisée. Affectation automatique : ${target.name} (niveau ${target.level}).`
        + (existingParent
          ? ` Identifiant de connexion : ${access.user.email}. Connectez-vous à l’espace parent; votre mot de passe habituel reste inchangé.`
          : access?.status === 'created'
            ? ' Un e-mail séparé contient vos identifiants de connexion.'
            : ' Contactez l’établissement pour vérifier les modalités de connexion à l’espace famille.'),
      sms: `School Net : inscription confirmee pour ${firstName} ${lastName} - classe ${target.name}.`,
      ctaPath: ['created', 'existing'].includes(access?.status) ? '/connexion'
        : admission.public_token ? `/dossier/${admission.public_token}` : '/ecoles',
      ctaLabel: ['created', 'existing'].includes(access?.status) ? 'Ouvrir mon espace parent'
        : admission.public_token ? 'Suivre mon dossier' : 'Contacter l’établissement',
    }).catch(() => null);
  }

  const publicInvoice = invoice ? invoicePublic(invoice) : null;
  res.status(201).json({
    student,
    admission: admissionPublic(admission, permissions),
    invoice: permissions.canViewFinance
      ? publicInvoice
      : publicInvoice ? { id: publicInvoice.id, reference: publicInvoice.reference } : null,
    canManage: permissions.canManage,
    canViewFinance: permissions.canViewFinance,
    canManageFees: permissions.canManageFees,
    parentAccess: parentAccessSummary(
      access,
      emailDelivery ?? enrollmentNoticeDelivery?.emailDelivery ?? null,
      smsDelivery ?? enrollmentNoticeDelivery?.smsDelivery ?? null,
    ),
  });
}));

export default router;
