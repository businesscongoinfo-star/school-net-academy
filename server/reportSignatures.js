/**
 * Signature en ligne des bulletins.
 *
 * Déroulé retenu :
 *  1. le professeur titulaire de la classe signe le bulletin de l'élève (trimestre et année) ;
 *  2. une fois le bulletin publié aux familles, le parent ou tuteur signe « pris connaissance » ;
 *  3. après la signature de l'enseignant, les notes de ce bulletin sont figées : toute
 *     modification est refusée (409) tant que la direction n'a pas annulé la signature.
 *
 * Signature simple : nom saisi, case « je confirme » cochée, dessin manuscrit, compte, date,
 * adresse IP et navigateur. Rien n'est créé avant que l'utilisateur ait confirmé.
 */
import { z } from 'zod';
import { all, get, run, now, uid } from './db.js';
import { badRequest, conflict, forbidden, notFound, parentScope, parseBody, schoolIdOf, schoolScope } from './helpers.js';
import { userHasStaffPermission } from './roles.js';
import { assertImageDataUrl } from './reportProfiles.js';
import { recordAudit } from './audit.js';

export const SIGNATURE_IMAGE_MAX_CHARS = 120_000;
export const SIGNATURE_ROLES = {
  enseignant: 'Professeur titulaire',
  parent: 'Parent ou tuteur',
};

const normalize = (value) => String(value ?? '').trim().toLowerCase();

/** Enseignant connecté : même rattachement que le module de présence (user_id ou e-mail). */
export function teacherIdForUser(user) {
  if (!user?.id || user.role !== 'teacher') return null;
  const schoolId = schoolIdOf(user);
  if (!schoolId) return null;
  const teacher = get(
    `SELECT id FROM teachers WHERE school_id = ? AND (user_id = ? OR lower(trim(email)) = lower(trim(?)))
      ORDER BY CASE WHEN user_id = ? THEN 0 ELSE 1 END LIMIT 1`,
    schoolId, user.id, user.email ?? '', user.id,
  );
  return teacher?.id ?? null;
}

/** Élève visible pour l'utilisateur, avec sa classe et son titulaire. */
function studentForBulletin(user, studentId) {
  const school = schoolScope(user, 's');
  const scope = parentScope(user, 's');
  const row = get(
    `SELECT s.id, s.school_id AS schoolId, s.class_id AS classId, s.guardian_user_id AS guardianUserId,
            s.guardian_email AS guardianEmail, s.first_name AS firstName, s.last_name AS lastName,
            c.teacher_id AS titularId
       FROM students s LEFT JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
      WHERE s.id = ? AND ${school.sql} AND ${scope.sql}`,
    studentId, ...school.params, ...scope.params,
  );
  if (!row) throw notFound('Élève introuvable.');
  return row;
}

const isGuardianOf = (user, student) => user?.role === 'parent' && (
  (student.guardianUserId && student.guardianUserId === user.id)
  || (student.guardianEmail && normalize(student.guardianEmail) === normalize(user.email))
);

/** Signatures actives d'un bulletin. */
export function activeSignatures(schoolId, studentId, term, academicYear) {
  return all(
    `SELECT id, role, signer_name AS signerName, signer_label AS signerLabel, typed_name AS typedName,
            drawn_image AS drawnImage, method, signed_at AS signedAt, signer_user_id AS signerUserId
       FROM report_signatures
      WHERE school_id = ? AND student_id = ? AND term = ? AND academic_year = ? AND revoked_at IS NULL
      ORDER BY signed_at ASC`,
    schoolId, studentId, term, academicYear,
  );
}

/** Lève une erreur si la signature de l'enseignant fige déjà ce bulletin. */
export function assertBulletinOpen(schoolId, studentId, term, academicYear) {
  if (!schoolId || !studentId || !term || !academicYear) return;
  const locked = get(
    `SELECT id FROM report_signatures
      WHERE school_id = ? AND student_id = ? AND term = ? AND academic_year = ?
        AND role = 'enseignant' AND revoked_at IS NULL LIMIT 1`,
    schoolId, studentId, term, academicYear,
  );
  if (locked) {
    throw conflict('Bulletin signé par le professeur titulaire : les notes sont figées. La direction peut annuler la signature pour les modifier.');
  }
}

function publishedFor(schoolId, student, term, academicYear) {
  return Boolean(get(
    `SELECT id FROM result_publications
      WHERE tenant_id = ? AND term = ? AND (academic_year = ? OR academic_year IS NULL)
        AND (class_id IS NULL OR class_id = ?)
      LIMIT 1`,
    schoolId, term, academicYear, student.classId ?? '',
  ));
}

function signaturesPayload(user, student, term, academicYear) {
  const schoolId = student.schoolId;
  const signatures = activeSignatures(schoolId, student.id, term, academicYear);
  const teacherSigned = signatures.some((item) => item.role === 'enseignant');
  const parentSigned = signatures.some((item) => item.role === 'parent');
  const teacherId = teacherIdForUser(user);
  const isTitular = Boolean(teacherId && student.titularId && teacherId === student.titularId);
  const published = publishedFor(schoolId, student, term, academicYear);
  const hasGrades = Boolean(get(
    'SELECT id FROM grades WHERE student_id = ? AND school_id = ? AND term = ? AND academic_year = ? LIMIT 1',
    student.id, schoolId, term, academicYear,
  ));
  const isParent = isGuardianOf(user, student);
  return {
    signatures: signatures.map((item) => ({
      id: item.id,
      role: item.role,
      roleLabel: SIGNATURE_ROLES[item.role] ?? item.role,
      signerName: item.signerName,
      typedName: item.typedName,
      drawnImage: item.drawnImage,
      method: item.method,
      signedAt: item.signedAt,
    })),
    locked: teacherSigned,
    hasGrades,
    published,
    canSign: {
      enseignant: Boolean(isTitular && hasGrades && !teacherSigned),
      parent: Boolean(isParent && teacherSigned && published && !parentSigned),
    },
    canRevoke: canRevoke(user),
  };
}

const bulletinQuery = z.object({
  studentId: z.string().min(1).max(80),
  term: z.string().min(3).max(30),
  academicYear: z.string().min(9).max(9),
});

export function readSignatureState(user, query) {
  const data = parseBody(bulletinQuery, query ?? {});
  const student = studentForBulletin(user, data.studentId);
  return signaturesPayload(user, student, data.term, data.academicYear);
}

const signSchema = z.object({
  studentId: z.string().min(1).max(80),
  term: z.string().min(3).max(30),
  academicYear: z.string().min(9).max(9),
  role: z.enum(['enseignant', 'parent']),
  typedName: z.string().trim().min(3, 'Saisissez votre nom complet.').max(120),
  drawnImage: z.string().max(SIGNATURE_IMAGE_MAX_CHARS),
  confirm: z.literal(true, { errorMap: () => ({ message: 'Cochez la case de confirmation avant de signer.' }) }),
});

/** Crée une signature après contrôle des droits, du déroulé et de la publication. */
export function createSignature(req) {
  const data = parseBody(signSchema, req.body ?? {});
  const user = req.user;
  const student = studentForBulletin(user, data.studentId);
  const schoolId = student.schoolId;
  assertImageDataUrl(data.drawnImage, SIGNATURE_IMAGE_MAX_CHARS, 'Signature manuscrite');

  const teacherSigned = Boolean(get(
    `SELECT id FROM report_signatures WHERE student_id = ? AND term = ? AND academic_year = ? AND role = 'enseignant' AND revoked_at IS NULL`,
    student.id, data.term, data.academicYear,
  ));
  const parentSigned = Boolean(get(
    `SELECT id FROM report_signatures WHERE student_id = ? AND term = ? AND academic_year = ? AND role = 'parent' AND revoked_at IS NULL`,
    student.id, data.term, data.academicYear,
  ));

  const signerName = user.name ?? '';
  let signerLabel = SIGNATURE_ROLES[data.role];
  if (data.role === 'enseignant') {
    const teacherId = teacherIdForUser(user);
    if (!teacherId || !student.titularId || teacherId !== student.titularId) {
      throw forbidden('Seul le professeur titulaire de la classe peut signer ce bulletin.');
    }
    if (teacherSigned) throw conflict('Ce bulletin est déjà signé par le professeur titulaire.');
    const hasGrades = get(
      'SELECT id FROM grades WHERE student_id = ? AND school_id = ? AND term = ? AND academic_year = ? LIMIT 1',
      student.id, schoolId, data.term, data.academicYear,
    );
    if (!hasGrades) throw badRequest('Aucune note enregistrée pour ce bulletin : rien à signer.');
  } else {
    if (!isGuardianOf(user, student)) throw forbidden('Seul un parent ou tuteur de cet élève peut signer ce bulletin.');
    if (!teacherSigned) throw conflict('Le professeur titulaire doit signer le bulletin avant la famille.');
    if (!publishedFor(schoolId, student, data.term, data.academicYear)) {
      throw conflict('Le bulletin n’est pas encore publié aux familles.');
    }
    if (parentSigned) throw conflict('Ce bulletin a déjà été signé par la famille.');
    signerLabel = SIGNATURE_ROLES.parent;
  }

  if (normalize(data.typedName).length < 3) throw badRequest('Saisissez votre nom complet.');
  const id = uid('sig');
  const signedAt = now();
  const ip = String(req.headers['x-forwarded-for'] ?? req.ip ?? '').split(',')[0].trim().slice(0, 60) || null;
  const userAgent = String(req.headers['user-agent'] ?? '').slice(0, 180) || null;
  try {
    run(
      `INSERT INTO report_signatures (id, school_id, student_id, term, academic_year, role, signer_user_id,
         signer_name, signer_label, typed_name, drawn_image, method, ip, user_agent, signed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'simple_dessin', ?, ?, ?)`,
      id, schoolId, student.id, data.term, data.academicYear, data.role, user.id,
      signerName || data.typedName, signerLabel, data.typedName, data.drawnImage, ip, userAgent, signedAt,
    );
  } catch (error) {
    // Index unique partiel : une signature active existe déjà (course entre deux clics).
    if (String(error?.message ?? '').includes('UNIQUE')) throw conflict('Ce bulletin est déjà signé pour ce rôle.');
    throw error;
  }
  recordAudit({
    req, action: 'report_signature.sign', entity: 'report_signature', entityId: id,
    after: { studentId: student.id, term: data.term, academicYear: data.academicYear, role: data.role },
    schoolId,
  });
  return { id, role: data.role, roleLabel: SIGNATURE_ROLES[data.role], signedAt, signerName: signerName || data.typedName };
}

const revokeSchema = z.object({ reason: z.string().trim().max(200).optional().nullable() });

/**
 * Annulation par la direction (ou la personne habilitée à publier les notes).
 * Annuler la signature de l'enseignant annule aussi celle de la famille, et rend les notes modifiables.
 */
export function revokeSignature(req) {
  const user = req.user;
  if (!canRevoke(user)) {
    throw forbidden('Seule la direction peut annuler une signature de bulletin.');
  }
  const data = parseBody(revokeSchema, req.body ?? {});
  const school = schoolScope(user, 'sg');
  const row = get(`SELECT * FROM report_signatures sg WHERE sg.id = ? AND ${school.sql}`, req.params.id, ...school.params);
  if (!row || row.revoked_at) throw notFound('Signature introuvable ou déjà annulée.');
  const at = now();
  const reason = data.reason || null;
  run('UPDATE report_signatures SET revoked_at = ?, revoked_by = ?, revoke_reason = ? WHERE id = ?', at, user.id, reason, row.id);
  let cascaded = 0;
  if (row.role === 'enseignant') {
    cascaded = run(
      `UPDATE report_signatures SET revoked_at = ?, revoked_by = ?, revoke_reason = ?
        WHERE student_id = ? AND term = ? AND academic_year = ? AND role = 'parent' AND revoked_at IS NULL`,
      at, user.id, 'Signature du professeur annulée', row.student_id, row.term, row.academic_year,
    ).changes;
  }
  recordAudit({
    req, action: 'report_signature.revoke', entity: 'report_signature', entityId: row.id,
    before: { role: row.role, studentId: row.student_id, term: row.term, academicYear: row.academic_year },
    after: { reason, cascaded }, schoolId: row.school_id,
  });
  return { ok: true, revoked: row.id, cascaded };
}

/** Annulation réservée à la direction (administrateur) ou au personnel habilité à publier les notes. */
function canRevoke(user) {
  return user?.role === 'admin' || userHasStaffPermission(user, 'grades.publish');
}
