import { Router } from 'express';
import { z } from 'zod';
import { all, get, run, now, uid, db } from '../db.js';
import {
  parseBody, asyncHandler, notFound, forbidden, badRequest, makeReference, conflict, stamp,
  schoolScope, schoolIdOf,
} from '../helpers.js';
import { notifyApplicant, notifyStaff } from '../notify.js';
import { nextMatricule } from './students.js';
import { emailParentCredentials, ensureParentAccess, parentAccessSummary } from '../parentAccess.js';
import { createInvoice, invoicePublic, settingsOf } from '../finance.js';
import { toMinor } from '../money.js';
import { userHasStaffPermission } from '../roles.js';

const router = Router();

function requireAdmissionsManager(user) {
  if (!userHasStaffPermission(user, 'admissions.manage')) {
    throw forbidden('Votre rôle ne permet pas de gérer les dossiers d’admission.');
  }
}

const STATUSES = ['en_attente', 'en_revue', 'acceptee', 'refusee', 'inscrite'];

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
  testFeeStatus: z.enum(['a_payer', 'en_attente', 'paye', 'exonere']).optional(),
  testFeeMethod: z.string().trim().max(40).nullable().optional(),
});

router.get('/', asyncHandler(async (req, res) => {
  if (req.user.role === 'parent') throw forbidden();
  const { search = '', status = '' } = req.query;
  const school = schoolScope(req.user, 'a');
  const filters = [school.sql];
  const params = [...school.params];
  if (search) {
    filters.push('(a.student_name LIKE ? OR a.reference LIKE ? OR a.guardian_name LIKE ?)');
    const q = `%${search}%`;
    params.push(q, q, q);
  }
  if (status) { filters.push('a.status = ?'); params.push(status); }

  const items = all(
    `SELECT a.id, a.reference, a.student_name AS studentName, a.birth_date AS birthDate, a.gender,
            a.level, a.guardian_name AS guardianName, a.guardian_phone AS guardianPhone,
            a.guardian_email AS guardianEmail, a.previous_school AS previousSchool, a.status,
            a.source, a.submitted_at AS submittedAt, a.decision_at AS decisionAt, a.notes,
            a.photo_thumb AS photoThumb, a.public_token AS publicToken,
            a.test_fee AS testFee, a.test_fee_status AS testFeeStatus, a.test_date AS testDate,
            a.test_time AS testTime, a.test_place AS testPlace, a.decision_note AS decisionNote,
            (SELECT COUNT(*) FROM admission_documents d WHERE d.admission_id = a.id) AS documentCount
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
  if (req.user.role === 'parent') throw forbidden();
  const school = schoolScope(req.user, 'a');
  const admission = get(`SELECT a.* FROM admissions a WHERE a.id = ? AND ${school.sql}`, req.params.id, ...school.params);
  if (!admission) throw notFound('Dossier introuvable.');

  const documents = all(
    `SELECT id, kind, label, file_name AS fileName, mime, size, created_at AS createdAt
       FROM admission_documents WHERE admission_id = ? ORDER BY created_at`,
    admission.id,
  );
  const payments = all(
    `SELECT reference, amount, currency, method, provider, phone, status,
            created_at AS createdAt, confirmed_at AS confirmedAt
       FROM admission_payments WHERE admission_id = ? ORDER BY created_at DESC`,
    admission.id,
  );

  res.json({
    admission: {
      ...admission,
      studentName: admission.student_name,
      birthDate: admission.birth_date,
      guardianName: admission.guardian_name,
      guardianPhone: admission.guardian_phone,
      guardianEmail: admission.guardian_email,
      previousSchool: admission.previous_school,
      submittedAt: admission.submitted_at,
      decisionAt: admission.decision_at,
      photoThumb: admission.photo_thumb,
      photo: admission.photo_url,
      publicToken: admission.public_token,
      testFee: admission.test_fee,
      testFeeStatus: admission.test_fee_status,
      testFeeMethod: admission.test_fee_method,
      testDate: admission.test_date,
      testTime: admission.test_time,
      testPlace: admission.test_place,
      testNote: admission.test_note,
      decisionNote: admission.decision_note,
    },
    documents,
    payments,
  });
}));

/** Pièce jointe d'un dossier : réservée à l'établissement. */
router.get('/:id/documents/:documentId', asyncHandler(async (req, res) => {
  if (req.user.role === 'parent') throw forbidden();
  const school = schoolScope(req.user, 'a');
  const row = get(
    `SELECT d.* FROM admission_documents d
       JOIN admissions a ON a.id = d.admission_id
      WHERE d.id = ? AND a.id = ? AND ${school.sql}`,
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
  const data = parseBody(schema, req.body);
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
  const createdAdmission = get('SELECT * FROM admissions WHERE id = ?', id);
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
  res.status(201).json({ admission: createdAdmission });
}));

router.patch('/:id', asyncHandler(async (req, res) => {
  requireAdmissionsManager(req.user);
  const school = schoolScope(req.user, 'a');
  const existing = get(`SELECT * FROM admissions a WHERE a.id = ? AND ${school.sql}`, req.params.id, ...school.params);
  if (!existing) throw notFound('Dossier introuvable.');
  const data = parseBody(schema.partial(), req.body);
  const map = {
    studentName: 'student_name', birthDate: 'birth_date', gender: 'gender', level: 'level',
    guardianName: 'guardian_name', guardianPhone: 'guardian_phone', guardianEmail: 'guardian_email',
    previousSchool: 'previous_school', status: 'status', source: 'source', notes: 'notes',
    decisionNote: 'decision_note', testFeeStatus: 'test_fee_status', testFeeMethod: 'test_fee_method',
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
  if (data.testFeeStatus === 'paye' && existing.test_fee_status !== 'paye') {
    fields.push('test_fee_paid_at = ?');
    params.push(now());
  }
  if (!fields.length) throw badRequest('Aucune modification fournie.');
  fields.push('updated_at = ?');
  params.push(now(), req.params.id);
  run(`UPDATE admissions SET ${fields.join(', ')} WHERE id = ?`, ...params);
  const updated = get('SELECT * FROM admissions WHERE id = ?', req.params.id);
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
  res.json({ admission: updated });
}));

/** Convocation au test d'admission : la famille reçoit date, heure et lieu. */
router.post('/:id/test', asyncHandler(async (req, res) => {
  requireAdmissionsManager(req.user);
  const school = schoolScope(req.user, 'a');
  const admission = get(`SELECT * FROM admissions a WHERE a.id = ? AND ${school.sql}`, req.params.id, ...school.params);
  if (!admission) throw notFound('Dossier introuvable.');

  const data = parseBody(z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date attendue au format AAAA-MM-JJ.'),
    time: z.string().trim().max(10).nullable().optional(),
    place: z.string().trim().max(160).nullable().optional(),
    note: z.string().trim().max(400).nullable().optional(),
    feeStatus: z.enum(['a_payer', 'paye', 'exonere']).nullable().optional(),
  }), req.body);

  const ts = now();
  const fields = ['test_date = ?', 'test_time = ?', 'test_place = ?', 'test_note = ?', 'updated_at = ?'];
  const params = [data.date, data.time ?? null, data.place ?? null, data.note ?? null, ts];
  if (data.feeStatus) {
    fields.push('test_fee_status = ?');
    params.push(data.feeStatus);
    if (data.feeStatus === 'paye') {
      fields.push('test_fee_paid_at = ?');
      params.push(ts);
    }
  }
  run(`UPDATE admissions SET ${fields.join(', ')} WHERE id = ?`, ...params, admission.id);

  const updated = get('SELECT * FROM admissions WHERE id = ?', admission.id);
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

  res.json({ admission: updated });
}));

/** Frais de test encaissés sur place (ou exonération) par l'établissement. */
router.post('/:id/fee', asyncHandler(async (req, res) => {
  requireAdmissionsManager(req.user);
  const school = schoolScope(req.user, 'a');
  const admission = get(`SELECT * FROM admissions a WHERE a.id = ? AND ${school.sql}`, req.params.id, ...school.params);
  if (!admission) throw notFound('Dossier introuvable.');

  const data = parseBody(z.object({
    status: z.enum(['paye', 'exonere', 'a_payer']),
    method: z.string().trim().max(40).nullable().optional(),
  }), req.body);

  const ts = now();
  run(
    'UPDATE admissions SET test_fee_status = ?, test_fee_method = COALESCE(?, test_fee_method), test_fee_paid_at = ?, updated_at = ? WHERE id = ?',
    data.status, data.method ?? null, data.status === 'paye' ? ts : null, ts, admission.id,
  );
  if (data.status === 'paye') {
    run(
      `INSERT INTO admission_payments (id, admission_id, school_id, reference, amount, currency, method, status, created_at, confirmed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'paye', ?, ?)`,
      uid('adp'), admission.id, admission.school_id, makeReference('FRT', 'admission_payments'),
      Number(admission.test_fee ?? 0), 'FCFA', data.method ?? 'Espèces', ts, ts,
    );
  }

  const updated = get('SELECT * FROM admissions WHERE id = ?', admission.id);
  if (data.status !== 'a_payer') {
    void notifyApplicant(updated, {
      title: data.status === 'paye' ? 'Frais de test réglés' : 'Frais de test exonérés',
      body: data.status === 'paye'
        ? `Les frais de test de ${updated.student_name} (${updated.test_fee} FCFA) sont bien enregistrés. `
          + 'Merci, vous pouvez vous présenter au test.'
        : `L’établissement n’attend pas de frais de test pour le dossier de ${updated.student_name}.`,
      sms: `School Net : frais de test ${updated.reference} ${data.status === 'paye' ? 'regles' : 'exoneres'}.`,
    });
  }

  res.json({ admission: updated });
}));

router.delete('/:id', asyncHandler(async (req, res) => {
  requireAdmissionsManager(req.user);
  const school = schoolScope(req.user, 'a');
  if (!get(`SELECT id FROM admissions a WHERE a.id = ? AND ${school.sql}`, req.params.id, ...school.params)) {
    throw notFound('Dossier introuvable.');
  }
  run('DELETE FROM admission_documents WHERE admission_id = ?', req.params.id);
  run('DELETE FROM admission_payments WHERE admission_id = ?', req.params.id);
  run('DELETE FROM admissions WHERE id = ?', req.params.id);
  res.json({ ok: true });
}));

/** Transforme un dossier accepté en élève inscrit. */
router.post('/:id/enroll', asyncHandler(async (req, res) => {
  requireAdmissionsManager(req.user);
  const school = schoolScope(req.user, 'a');
  const classScope = schoolScope(req.user, 'c');
  const { classId } = parseBody(z.object({ classId: z.string().min(1, 'Classe requise.') }), req.body);
  const schoolId = schoolIdOf(req.user);
  let admission;
  let studentId;
  let student;
  let invoice;
  let access;
  let firstName;
  let lastName;
  const ts = now();

  // La fiche élève, la facture et le lien parent forment une seule conversion :
  // deux validations simultanées ne peuvent pas créer deux enfants/factures.
  db.exec('BEGIN IMMEDIATE');
  try {
    admission = get(`SELECT * FROM admissions a WHERE a.id = ? AND ${school.sql}`, req.params.id, ...school.params);
    if (!admission) throw notFound('Dossier introuvable.');
    if (admission.status === 'inscrite') throw conflict('Ce dossier a déjà été converti en inscription.');
    if (admission.status !== 'acceptee') throw badRequest('Acceptez le dossier avant de finaliser l’inscription.');

    const target = get(`SELECT * FROM classes c WHERE c.id = ? AND ${classScope.sql}`, classId, ...classScope.params);
    if (!target) throw badRequest('Classe introuvable.');
    const count = get("SELECT COUNT(*) AS c FROM students WHERE class_id = ? AND status = 'actif'", classId).c;
    if (count >= target.capacity) throw conflict(`La classe ${target.name} est complète (${target.capacity} places).`);

    const names = admission.student_name.trim().split(/\s+/);
    firstName = names[0];
    lastName = names.slice(1).join(' ') || names[0];
    studentId = uid('stu');
    const year = new Date().getFullYear();
    const matricule = nextMatricule(req.user);

    run(
      `INSERT INTO students (id, matricule, first_name, last_name, gender, birth_date, class_id,
         guardian_name, guardian_phone, guardian_email, address, status, enrolled_at, notes,
         school_id, tenant_id, created_at, updated_at, photo_url, photo_thumb)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'actif', ?, ?, ?, ?, ?, ?, ?, ?)`,
      studentId, matricule, firstName, lastName, admission.gender, admission.birth_date,
      classId, admission.guardian_name, admission.guardian_phone, admission.guardian_email,
      null, new Date().toISOString().slice(0, 10), `Converti depuis le dossier ${admission.reference}`,
      schoolId, req.user.tenantId ?? null, ts, ts,
      admission.photo_url ?? null, admission.photo_thumb ?? null,
    );

    // Les pièces jointes du dossier restent rattachées à l'élève créé.
    run('UPDATE admission_documents SET student_id = ? WHERE admission_id = ?', studentId, admission.id);

    // Une facture de scolarité standard rend l'échéance immédiatement visible
    // et payable depuis l'espace famille (contrairement à l'ancien paiement libre).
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

    run("UPDATE admissions SET status = 'inscrite', decision_at = ?, updated_at = ? WHERE id = ?", ts, ts, admission.id);

    // Un parent existant garde son mot de passe; seul un nouveau compte reçoit
    // des identifiants provisoires. Les frères/sœurs de la même école sont liés.
    access = ensureParentAccess(studentId, { actorId: req.user.id });
    student = get('SELECT id, matricule, first_name AS firstName, last_name AS lastName FROM students WHERE id = ?', studentId);
    admission = get('SELECT * FROM admissions WHERE id = ?', admission.id);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  let emailDelivery = null;
  if (access?.credentials) {
    emailDelivery = await emailParentCredentials(access, `${firstName} ${lastName}`);
  } else if (admission.guardian_email || admission.guardian_phone) {
    const existingParent = access?.status === 'existing';
    void notifyApplicant(admission, {
      title: 'Inscription confirmée',
      body: `L’inscription de ${firstName} ${lastName} est finalisée.`
        + (existingParent
          ? ` Connectez-vous à l’espace parent avec ${access.user.email} pour suivre la scolarité et régler les factures.`
          : ' Contactez l’établissement pour vérifier les modalités de connexion à l’espace famille.'),
      sms: `School Net : inscription confirmee pour ${firstName} ${lastName}.`,
      ctaPath: existingParent ? '/connexion' : admission.public_token ? `/dossier/${admission.public_token}` : '/ecoles',
      ctaLabel: existingParent ? 'Ouvrir mon espace parent' : admission.public_token ? 'Suivre mon dossier' : 'Contacter l’établissement',
    });
  }

  res.status(201).json({
    student,
    admission,
    invoice: invoicePublic(invoice),
    parentAccess: parentAccessSummary(access, emailDelivery),
  });
}));

export default router;
