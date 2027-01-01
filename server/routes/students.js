import { Router } from 'express';
import { publicAppUrl } from '../env.js';
import { z } from 'zod';
import { all, get, run, now, uid, db, markDirty } from '../db.js';
import { randomBytes, randomInt } from 'node:crypto';
import { hashPassword, revokeAllSessions } from '../auth.js';
import { issueAccessLink, deliverAccessLink } from '../access-links.js';
import { parseBody, asyncHandler, notFound, conflict, parentScope, schoolScope, schoolIdOf, termNow, forbidden, badRequest } from '../helpers.js';
import { cardForStudent, issueCard, canManageAccessOverride, financialAccessFor } from './cards.js';
import { accessState, notifyGuardian } from '../platform.js';
import { notifyStudent } from '../notify.js';
import { recordAudit } from '../audit.js';
import {
  emailParentCredentials, ensureParentAccess, parentAccessSummary, smsParentCredentials,
} from '../parentAccess.js';
import { redactCard, redactStudent } from '../privacy.js';
import { studentPortalEnabled } from '../flags.js';
import { issueStudentInvitation } from '../studentInvitation.js';
import { findClientMutation, clientMutationId as normalizeClientMutationId, saveClientMutation } from '../clientMutations.js';
import { renderEmail, sendMail } from '../mailer.js';
import { supportsStudentProfiles } from '../institution-types.js';
import { staffCanAccess, userCanAccessStaffModule, userHasStaffPermission } from '../roles.js';
import { enabledModuleCodesForUser } from '../modules.js';
import { deferUserSuspensionAlert } from '../superadmin-alerts.js';

const router = Router();

function requireStudentManager(user) {
  if (!userHasStaffPermission(user, 'students.manage')) {
    throw forbidden('Votre rôle ne permet pas de modifier les dossiers des élèves ou étudiants.');
  }
}

router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

const hasStudentPortalTable = (name) => Boolean(get(
  "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", name,
));

function childLoginIdentifier(matricule) {
  const readable = String(matricule ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .trim().toUpperCase().replace(/[^A-Z0-9_-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')
    .slice(0, 48);
  if (!readable) throw badRequest('La fiche doit avoir un matricule avant de créer l’accès individuel.');
  return `ELEVE-${readable}`;
}

function childAccessState(student) {
  const available = studentPortalEnabled();
  if (!available || !hasStudentPortalTable('student_accounts')) {
    return {
      available: false, status: 'indisponible', enabled: false, loginId: null,
      lastLoginAt: null, studentStatus: student.status, schoolName: student.schoolName ?? null,
    };
  }
  const account = get(`SELECT a.school_id AS accountSchoolId,a.login_id AS loginId,u.id AS userId,
      u.role,u.tenant_id AS tenantId,u.status AS accountStatus,u.last_login_at AS lastLoginAt
    FROM student_accounts a LEFT JOIN users u ON u.id=a.user_id
    WHERE a.student_id=?`, student.id);
  const valid = Boolean(account?.userId && account.role === 'student'
    && account.accountSchoolId === student.school_id && account.tenantId === student.school_id && account.loginId);
  const status = !account ? 'non_cree'
    : !valid ? 'a_verifier'
      : student.status !== 'actif' ? 'fiche_inactive'
        : account.accountStatus === 'suspendu' ? 'suspendu' : 'actif';
  return {
    available: true, status,
    enabled: Boolean(valid && account.accountStatus === 'actif' && student.status === 'actif'),
    loginId: valid ? account.loginId : null,
    lastLoginAt: account?.lastLoginAt ?? null,
    studentStatus: student.status,
    schoolName: student.schoolName ?? null,
  };
}

function parentChildStudent(req, studentId) {
  if (req.user?.role !== 'parent') throw forbidden('Seul le parent rattaché à cette fiche peut gérer cet accès.');
  const schoolId = schoolIdOf(req.user);
  if (!schoolId) throw forbidden("Votre compte n'est rattaché à aucun établissement.");
  const student = get(`SELECT s.id,s.matricule,s.first_name AS firstName,s.last_name AS lastName,
      s.guardian_name AS guardianName,s.guardian_email AS guardianEmail,s.guardian_phone AS guardianPhone,
      s.status,s.student_type AS studentType,s.school_id,t.name AS schoolName
    FROM students s JOIN tenants t ON t.id=s.school_id
    WHERE s.id=? AND s.school_id=? AND s.guardian_user_id=? AND s.student_type='eleve'`,
  studentId, schoolId, req.user.id);
  if (!student) throw notFound('Élève introuvable dans les enfants rattachés à votre compte.');
  return student;
}

function requireChildAccessFeature(student) {
  if (!studentPortalEnabled()) throw forbidden('L’accès individuel n’est pas activé pour le moment.');
  if (accessState(get('SELECT * FROM tenants WHERE id=?', student.school_id)).blocked) {
    throw forbidden('L’accès de cet établissement est suspendu.');
  }
  if (student.status !== 'actif') throw badRequest('La fiche scolaire doit être active pour gérer son accès individuel.');
  if (!hasStudentPortalTable('student_accounts')) throw forbidden('Le portail individuel n’est pas configuré pour cet établissement.');
}

function studentPermissions(user) {
  const parent = user?.role === 'parent';
  const admin = user?.role === 'admin';
  const services = enabledModuleCodesForUser(user);
  const canManageStudents = userHasStaffPermission(user, 'students.manage');
  return {
    canViewStudents: parent || userCanAccessStaffModule(user, 'students'),
    canViewPersonal: admin || parent || canManageStudents,
    canViewContacts: admin || parent || canManageStudents,
    canViewHealth: admin || parent,
    canViewGrades: services.has('notes')
      && (admin || parent || userCanAccessStaffModule(user, 'grades')),
    canViewAttendance: services.has('presences')
      && (admin || parent || userCanAccessStaffModule(user, 'attendance')),
    canViewFinance: services.has('paiements')
      && (admin || parent || userCanAccessStaffModule(user, 'finance')
        || userHasStaffPermission(user, 'finance.manage')),
    canViewDocuments: admin || parent
      || (user?.role === 'staff' && staffCanAccess(user.staffRole, 'students')),
  };
}

function historyPermissions(user) {
  const permissions = studentPermissions(user);
  return {
    canViewDocuments: permissions.canViewDocuments,
    canViewFinance: permissions.canViewFinance,
    canViewGrades: permissions.canViewGrades,
    canViewAttendance: permissions.canViewAttendance,
    canViewPersonal: permissions.canViewPersonal,
    canViewContacts: permissions.canViewContacts,
    canViewHealth: permissions.canViewHealth,
  };
}

function requireStudentReader(user) {
  if (!studentPermissions(user).canViewStudents) {
    throw forbidden('Votre rôle ne permet pas de consulter les dossiers des élèves ou étudiants.');
  }
}

function studentDocumentInventory(studentId, schoolId) {
  const documents = all(`SELECT d.id, COALESCE(NULLIF(trim(d.label), ''), d.file_name) AS title,
      d.kind, d.file_name AS fileName, d.mime, d.size, d.created_at AS createdAt,
      a.id AS admissionId, a.reference AS admissionReference
    FROM admission_documents d
    JOIN admissions a ON a.id = d.admission_id
    WHERE d.student_id = ? AND COALESCE(d.school_id, a.school_id) = ?
    ORDER BY d.created_at DESC`, studentId, schoolId)
    .map((document) => ({
      ...document, source: 'admission',
      url: `/api/students/${encodeURIComponent(studentId)}/documents/${encodeURIComponent(document.id)}`,
    }));

  if (hasStudentPortalTable('student_portal_documents')) {
    documents.push(...all(`SELECT id, title, kind, file_name AS fileName, mime, size,
        created_at AS createdAt
      FROM student_portal_documents WHERE student_id = ? AND school_id = ?`, studentId, schoolId)
      .map((document) => ({
        ...document, source: 'portail_etudiant', admissionId: null, admissionReference: null,
        url: `/api/students/${encodeURIComponent(studentId)}/documents/${encodeURIComponent(document.id)}`,
      })));
  }
  return documents.sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')));
}

async function inviteUniversityStudent(studentId, schoolId, email) {
  const normalizedEmail = String(email ?? '').trim().toLowerCase();
  if (!studentPortalEnabled() || !normalizedEmail) return null;
  if (get('SELECT 1 FROM student_accounts WHERE student_id = ?', studentId)) return null;
  const pending = get(`SELECT 1 FROM student_invitations WHERE student_id=? AND lower(email)=? AND expires_at>?`,
    studentId, normalizedEmail, now());
  if (pending) return null;
  const invitation = issueStudentInvitation(db, { studentId, schoolId, email: normalizedEmail });
  markDirty();
  const base = publicAppUrl();
  const link = `${base}/activation-etudiant?token=${invitation.token}`;
  const student = get('SELECT first_name AS firstName,last_name AS lastName FROM students WHERE id=?', studentId);
  const school = get('SELECT name FROM tenants WHERE id=?', schoolId);
  const subject = 'Activez votre espace étudiant — School Net Academy';
  const html = renderEmail({
    title: 'Activez votre espace étudiant',
    preheader: `Votre accès étudiant à ${school?.name ?? 'votre université'}`,
    blocks: [
      { text: `Bonjour ${student?.firstName ?? ''} ${student?.lastName ?? ''},` },
      { text: `Votre établissement ${school?.name ?? ''} vous invite à ouvrir votre espace personnel School Net Academy. Le lien expire dans 72 heures et ne peut être utilisé qu'une seule fois.` },
    ],
    cta: { url: link, fallbackUrl: link, label: 'Activer mon espace' },
    footnote: 'Si vous n’attendiez pas cette invitation, vous pouvez ignorer cet e-mail.',
  });
  const delivery = await sendMail({ to: normalizedEmail, kind: 'acces-etudiant', subject, html, tenantId: schoolId, studentId, sensitive: true })
    .catch((error) => ({ status: 'echec', error: String(error?.message ?? error) }));
  return {
    email: normalizedEmail,
    link: `/activation-etudiant?token=${invitation.token}`,
    expiresAt: invitation.expiresAt,
    deliveryStatus: delivery?.status ?? 'echec',
    deliveryError: delivery?.error ?? null,
  };
}

const guardianEmailSchema = z.string().trim().email('Adresse e-mail invalide.').max(160);
const studentEmailSchema = z.string().trim().max(160).nullable().optional()
  .refine((value) => !value || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value), 'Adresse étudiante invalide.');

const studentSchema = z.object({
  firstName: z.string().min(2, 'Prénom requis.').max(60),
  lastName: z.string().min(2, 'Nom requis.').max(60),
  gender: z.enum(['F', 'M']).default('F'),
  birthDate: z.string().max(10).nullable().optional(),
  classId: z.string().nullable().optional(),
  guardianName: z.string().max(120).nullable().optional(),
  guardianPhone: z.string().max(40).nullable().optional(),
  guardianEmail: z.string().max(160).nullable().optional(),
  studentEmail: studentEmailSchema,
  address: z.string().max(240).nullable().optional(),
  status: z.enum(['actif', 'suspendu', 'diplome', 'parti']).default('actif'),
  studentType: z.enum(['eleve', 'etudiant']).default('eleve'),
  programId: z.string().nullable().optional(),
  academicLevel: z.string().trim().max(30).nullable().optional(),
  notes: z.string().max(600).nullable().optional(),
  matricule: z.string().max(40).optional(),
  // Photo : data URL JPEG/PNG produite par le navigateur (≤ 400 ko) ou URL externe.
  photo: z.string().max(400_000).nullable().optional(),
  photoThumb: z.string().max(80_000).nullable().optional(),
  clientMutationId: z.string().trim().min(8).max(100).optional(),
});

// Les champs par défaut de l'inscription ne doivent jamais être appliqués à
// une mise à jour partielle (sinon un PATCH sans type/statut les réinitialise).
const studentPatchSchema = studentSchema.partial().extend({
  gender: z.enum(['F', 'M']).optional(),
  status: z.enum(['actif', 'suspendu', 'diplome', 'parti']).optional(),
  studentType: z.enum(['eleve', 'etudiant']).optional(),
});

const toRow = (s, enrolledAt, ts) => [
  s.firstName, s.lastName, s.gender, s.birthDate ?? null, s.classId || null,
  s.guardianName ?? null, s.guardianPhone ?? null, s.guardianEmail ?? null,
  s.studentEmail?.trim().toLowerCase() || null, s.address ?? null, s.status, s.studentType ?? 'eleve', s.programId || null,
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
  requireStudentReader(req.user);
  const permissions = studentPermissions(req.user);
  const { search = '', classId = '', status = '', level = '', type = '', programId = '', gender = '' } = req.query;
  const scope = parentScope(req.user);
  const school = schoolScope(req.user);
  const filters = [scope.sql, school.sql];
  const params = [...scope.params, ...school.params];

  if (search) {
    const searchFields = permissions.canViewContacts
      ? '(s.first_name LIKE ? OR s.last_name LIKE ? OR s.matricule LIKE ? OR s.guardian_name LIKE ?)'
      : '(s.first_name LIKE ? OR s.last_name LIKE ? OR s.matricule LIKE ?)';
    filters.push(searchFields);
    const q = `%${search}%`;
    params.push(...(permissions.canViewContacts ? [q, q, q, q] : [q, q, q]));
  }
  if (classId) { filters.push('s.class_id = ?'); params.push(classId); }
  if (status) { filters.push('s.status = ?'); params.push(status); }
  if (level) { filters.push('c.level = ?'); params.push(level); }
  if (type) { filters.push('s.student_type = ?'); params.push(type); }
  if (programId) { filters.push('s.program_id = ?'); params.push(programId); }
  if (permissions.canViewPersonal && (gender === 'F' || gender === 'M')) {
    filters.push('s.gender = ?'); params.push(gender);
  } else if (permissions.canViewPersonal && gender === 'unknown') {
    filters.push("(s.gender IS NULL OR trim(s.gender) = '')");
  }

  const term = typeof req.query.term === 'string' && req.query.term ? req.query.term : termNow();
  const personalColumns = permissions.canViewPersonal
    ? 's.gender, s.birth_date AS birthDate, s.address,'
    : 'NULL AS gender, NULL AS birthDate, NULL AS address,';
  const contactColumns = permissions.canViewContacts
    ? 's.guardian_name AS guardianName, s.guardian_phone AS guardianPhone, s.guardian_email AS guardianEmail,'
    : 'NULL AS guardianName, NULL AS guardianPhone, NULL AS guardianEmail,';
  const emailColumn = req.user.role === 'admin' ? 's.student_email AS studentEmail,' : 'NULL AS studentEmail,';
  const healthColumn = permissions.canViewHealth ? 's.notes,' : 'NULL AS notes,';
  const financeColumns = permissions.canViewFinance
    ? `c.tuition_fee AS tuitionFee, p.tuition_fee AS programFee,
       COALESCE((SELECT SUM(pay.amount) FROM payments pay
                  WHERE pay.student_id = s.id AND pay.school_id = s.school_id AND pay.status = 'paye'), 0) AS paidTotal,`
    : 'NULL AS tuitionFee, NULL AS programFee, NULL AS paidTotal,';
  const averageColumn = permissions.canViewGrades
    ? `(SELECT ROUND(SUM(g.score * g.coefficient) * 1.0 / NULLIF(SUM(g.coefficient), 0), 2)
         FROM grades g WHERE g.student_id = s.id AND g.school_id = s.school_id AND g.term = ?) AS average`
    : 'NULL AS average';
  const items = all(
    `SELECT s.id, s.matricule, s.first_name AS firstName, s.last_name AS lastName,
            ${personalColumns} s.class_id AS classId, ${contactColumns}
            ${emailColumn} s.status, s.enrolled_at AS enrolledAt, ${healthColumn} s.created_at AS createdAt,
            s.student_type AS studentType, s.program_id AS programId, s.academic_level AS academicLevel,
            s.photo_thumb AS photoThumb,
            c.name AS className, c.level, ${financeColumns}
            p.name AS programName, ${averageColumn}
       FROM students s
       LEFT JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
       LEFT JOIN programs p ON p.id = s.program_id AND p.school_id = s.school_id
      WHERE ${filters.join(' AND ')}
      ORDER BY s.last_name COLLATE NOCASE, s.first_name COLLATE NOCASE`,
    ...(permissions.canViewGrades ? [term] : []), ...params,
  );

  const visible = items.map((item) => redactStudent(req.user, item, permissions));
  // Ces compteurs restent stables pendant la recherche et les filtres de liste;
  // ils décrivent uniquement les dossiers que l'utilisateur est autorisé à voir.
  const genderStatColumns = permissions.canViewPersonal
    ? `COALESCE(SUM(CASE WHEN s.gender='F' THEN 1 ELSE 0 END),0) AS filles,
       COALESCE(SUM(CASE WHEN s.gender='M' THEN 1 ELSE 0 END),0) AS garcons,
       COALESCE(SUM(CASE WHEN s.gender IS NULL OR trim(s.gender)='' THEN 1 ELSE 0 END),0) AS nonRenseigne`
    : 'NULL AS filles, NULL AS garcons, NULL AS nonRenseigne';
  const directoryStats = get(`SELECT COUNT(*) AS total,
      COALESCE(SUM(CASE WHEN s.status='actif' THEN 1 ELSE 0 END),0) AS actifs,
      ${genderStatColumns}
    FROM students s WHERE ${scope.sql} AND ${school.sql}`,
  ...scope.params, ...school.params);

  const stats = {
    total: items.length,
    actifs: items.filter((s) => s.status === 'actif').length,
    eleves: items.filter((s) => s.studentType !== 'etudiant').length,
    etudiants: items.filter((s) => s.studentType === 'etudiant').length,
    nouveaux: items.filter((s) => s.enrolledAt && s.enrolledAt > new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10)).length,
    soldeDu: permissions.canViewFinance
      ? items.reduce((sum, student) => sum + Math.max(0,
        (student.tuitionFee ?? student.programFee ?? 0) + 25000 - (Number(student.paidTotal) || 0)), 0)
      : null,
  };

  res.json({ items: visible, stats, directoryStats, term, permissions: historyPermissions(req.user) });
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
            s.guardian_user_id AS guardianUserId, COALESCE(s.school_id, s.tenant_id) AS tenantId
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
  const owner = student.guardianUserId
    ? get("SELECT id, email FROM users WHERE id = ? AND role = 'parent' AND tenant_id = ?", student.guardianUserId, student.tenantId)
    : null;
  if (owner) add(owner.email);
  const addresses = [...targets];
  // Anciennes lignes non attribuées volontairement masquées : une adresse
  // identique ne prouve ni l'école, ni l'élève concerné.
  const emails = addresses.length ? all(
    `SELECT id, to_email AS recipient, subject, kind, status, error, created_at AS createdAt, sent_at AS sentAt
       FROM email_outbox WHERE tenant_id = ? AND student_id = ?
        AND lower(to_email) IN (${addresses.map(() => '?').join(', ')})
      ORDER BY created_at DESC LIMIT 25`, student.tenantId, student.id, ...addresses,
  ) : [];
  const userIds = owner ? [owner.id] : [];
  const inApp = userIds.length
    ? all(
      `SELECT id, kind, title, body, link, read_at AS readAt, created_at AS createdAt
         FROM notifications WHERE user_id = ? AND tenant_id = ? AND student_id = ?
        ORDER BY created_at DESC LIMIT 25`, owner.id, student.tenantId, student.id,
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

/** Dossier longitudinal complet (identité, scolarité, notes, présences, finances et pièces). */
router.get('/:id/history', asyncHandler(async (req, res) => {
  requireStudentReader(req.user);
  const family = parentScope(req.user);
  const school = schoolScope(req.user);
  const student = get(`SELECT s.id, s.matricule, s.first_name AS firstName, s.last_name AS lastName,
      s.gender, s.birth_date AS birthDate, s.address, s.guardian_name AS guardianName,
      s.guardian_phone AS guardianPhone, s.guardian_email AS guardianEmail,
      s.guardian_user_id AS guardianUserId, s.student_email AS studentEmail,
      s.student_type AS studentType, s.status, s.enrolled_at AS enrolledAt, s.notes,
      s.class_id AS classId, s.program_id AS programId, s.academic_level AS academicLevel,
      COALESCE(s.school_id, s.tenant_id) AS schoolId,
      c.name AS className, c.level, c.tuition_fee AS tuitionFee,
      p.name AS programName, p.degree, p.tuition_fee AS programFee, f.name AS facultyName,
      t.name AS schoolName, t.currency AS currency
    FROM students s
    LEFT JOIN classes c ON c.id = s.class_id AND c.school_id = COALESCE(s.school_id, s.tenant_id)
    LEFT JOIN programs p ON p.id = s.program_id AND p.school_id = COALESCE(s.school_id, s.tenant_id)
    LEFT JOIN faculties f ON f.id = p.faculty_id AND f.school_id = COALESCE(s.school_id, s.tenant_id)
    LEFT JOIN tenants t ON t.id = COALESCE(s.school_id, s.tenant_id)
    WHERE s.id = ? AND ${family.sql} AND ${school.sql}`,
  req.params.id, ...family.params, ...school.params);
  if (!student) throw notFound('Élève ou étudiant introuvable.');

  const permissions = historyPermissions(req.user);
  const grades = permissions.canViewGrades ? all(`SELECT g.id, g.subject, g.term, g.score, g.max_score AS maxScore,
      g.coefficient, g.kind, g.weight, g.evaluated_at AS evaluatedAt, g.comment,
      t.first_name || ' ' || t.last_name AS teacherName
    FROM grades g LEFT JOIN teachers t ON t.id = g.teacher_id AND t.school_id = g.school_id
    WHERE g.student_id = ? AND g.school_id = ?
    ORDER BY COALESCE(g.evaluated_at, g.created_at) DESC, g.term, g.subject COLLATE NOCASE`,
  student.id, student.schoolId) : [];
  const attendance = permissions.canViewAttendance ? all(`SELECT a.id, a.date, a.session, a.status, a.note,
      a.created_at AS createdAt, c.name AS className, p.name AS programName
    FROM attendance a
    LEFT JOIN classes c ON c.id = a.class_id AND c.school_id = a.school_id
    LEFT JOIN programs p ON p.id = a.program_id AND p.school_id = a.school_id
    WHERE a.student_id = ? AND a.school_id = ?
    ORDER BY a.date DESC, a.created_at DESC, a.session`,
  student.id, student.schoolId) : [];
  const payments = permissions.canViewFinance ? all(`SELECT id, reference, amount, currency, type,
      method, status, paid_at AS paidAt, due_date AS dueDate, term, note, created_at AS createdAt
    FROM payments WHERE student_id = ? AND school_id = ?
    ORDER BY COALESCE(paid_at, due_date, created_at) DESC, created_at DESC`,
  student.id, student.schoolId) : [];
  const paidTotal = payments.filter((payment) => payment.status === 'paye')
    .reduce((sum, payment) => sum + Number(payment.amount ?? 0), 0);
  const outstanding = payments.filter((payment) => ['en_attente', 'retard'].includes(payment.status))
    .reduce((sum, payment) => sum + Number(payment.amount ?? 0), 0);
  const annualFee = (student.tuitionFee ?? student.programFee ?? 0) + 25000;
  const visibleStudent = redactStudent(req.user, {
    ...student, paidTotal, outstanding, annualFee,
  }, permissions);

  res.set('Cache-Control', 'no-store');
  res.json({
    student: visibleStudent,
    schooling: {
      schoolName: student.schoolName,
      currency: student.currency,
      studentType: student.studentType,
      status: student.status,
      enrolledAt: student.enrolledAt,
      className: student.className,
      level: student.level ?? student.academicLevel,
      programName: student.programName,
      degree: student.degree,
      facultyName: student.facultyName,
      annualFee: permissions.canViewFinance ? annualFee : null,
    },
    grades,
    attendance,
    payments,
    documents: permissions.canViewDocuments ? studentDocumentInventory(student.id, student.schoolId) : [],
    permissions,
  });
}));

/** Document source consultable séparément; le rapport n'intègre que son inventaire. */
router.get('/:id/documents/:documentId', asyncHandler(async (req, res) => {
  if (!historyPermissions(req.user).canViewDocuments) {
    throw forbidden('Les documents personnels sont réservés à la direction, au personnel habilité et à la famille autorisée.');
  }
  const family = parentScope(req.user);
  const school = schoolScope(req.user);
  const student = get(`SELECT s.id, COALESCE(s.school_id, s.tenant_id) AS schoolId
    FROM students s WHERE s.id = ? AND ${family.sql} AND ${school.sql}`,
  req.params.id, ...family.params, ...school.params);
  if (!student) throw notFound('Document introuvable.');

  let document = null;
  const admissionDocument = get(`SELECT d.file_name AS fileName, d.mime, d.data
    FROM admission_documents d JOIN admissions a ON a.id = d.admission_id
    WHERE d.id = ? AND d.student_id = ? AND COALESCE(d.school_id, a.school_id) = ?`,
  req.params.documentId, student.id, student.schoolId);
  if (admissionDocument) document = admissionDocument;
  if (!document && hasStudentPortalTable('student_portal_documents')) {
    document = get(`SELECT file_name AS fileName, mime, data FROM student_portal_documents
      WHERE id = ? AND student_id = ? AND school_id = ?`,
    req.params.documentId, student.id, student.schoolId);
  }
  if (!document) throw notFound('Document introuvable.');

  const encoded = String(document.data ?? '');
  const match = encoded.match(/^data:(application\/pdf|image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/);
  const mime = String(document.mime ?? '').toLowerCase();
  if (!match || match[1] !== mime) throw notFound('Document introuvable.');
  const bytes = Buffer.from(match[2], 'base64');
  if (!bytes.length || bytes.length > 3 * 1024 * 1024) throw notFound('Document introuvable.');
  const safeName = String(document.fileName ?? 'document')
    .replace(/[\r\n\0]/g, '').replaceAll('/', '_').replaceAll('\\', '_')
    .replace(/["*?<>|:]/g, '_').trim().slice(0, 140) || 'document';
  res.set('Cache-Control', 'private, no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Content-Type', mime);
  res.set('Content-Length', String(bytes.length));
  res.set('Content-Disposition', `inline; filename="document"; filename*=UTF-8''${encodeURIComponent(safeName)}`);
  res.send(bytes);
}));

router.get('/:id', asyncHandler(async (req, res) => {
  requireStudentReader(req.user);
  const permissions = historyPermissions(req.user);
  const scope = parentScope(req.user);
  const school = schoolScope(req.user);
  const feeColumns = permissions.canViewFinance
    ? 'c.tuition_fee AS tuitionFee, p.tuition_fee AS programFee,'
    : 'NULL AS tuitionFee, NULL AS programFee,';
  const student = get(
    `SELECT s.photo_url AS photo, s.photo_thumb AS photoThumb, s.*, s.student_type AS studentType,
            s.first_name AS firstName, s.last_name AS lastName, s.birth_date AS birthDate, s.class_id AS classId,
            s.guardian_name AS guardianName, s.guardian_phone AS guardianPhone, s.guardian_email AS guardianEmail,
            s.enrolled_at AS enrolledAt, s.program_id AS programId, s.academic_level AS academicLevel,
            s.student_email AS studentEmail, c.name AS className, c.level, ${feeColumns}
            p.name AS programName, p.degree, f.name AS facultyName,
            school_tenant.name AS schoolName, t.first_name || ' ' || t.last_name AS mainTeacher
       FROM students s
       LEFT JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
       LEFT JOIN programs p ON p.id = s.program_id AND p.school_id = s.school_id
       LEFT JOIN faculties f ON f.id = p.faculty_id AND f.school_id = p.school_id
       LEFT JOIN tenants school_tenant ON school_tenant.id = s.school_id
       LEFT JOIN teachers t ON t.id = c.teacher_id AND t.school_id = c.school_id
      WHERE s.id = ? AND ${scope.sql} AND ${school.sql}`,
    req.params.id, ...scope.params, ...school.params,
  );
  if (!student) throw notFound('Élève introuvable.');

  const payments = permissions.canViewFinance ? all(
    `SELECT id, reference, amount, currency, type, method, status, paid_at AS paidAt,
            due_date AS dueDate, term, note
       FROM payments WHERE student_id = ? AND school_id = ?
      ORDER BY COALESCE(paid_at, due_date) DESC LIMIT 50`,
    student.id, student.school_id,
  ) : [];
  const grades = permissions.canViewGrades ? all(
    `SELECT g.id, g.subject, g.term, g.score, g.max_score AS maxScore, g.coefficient,
            g.evaluated_at AS evaluatedAt, g.comment,
            t.first_name || ' ' || t.last_name AS teacherName
       FROM grades g LEFT JOIN teachers t ON t.id = g.teacher_id AND t.school_id = g.school_id
      WHERE g.student_id = ? AND g.school_id = ? ORDER BY g.term DESC, g.subject`,
    student.id, student.school_id,
  ) : [];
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
  const childAccess = req.user.role === 'parent' && student.studentType === 'eleve'
    ? childAccessState({
      id: student.id, school_id: student.school_id, status: student.status, schoolName: student.schoolName,
    })
    : undefined;

  // Accès financier et dérogation : visibles par la finance/direction et le rôle de pointage habilité.
  const canOverrideAccess = canManageAccessOverride(req.user);
  const feeAccess = (canOverrideAccess || permissions.canViewFinance) && student.school_id
    ? financialAccessFor(student.id, student.school_id, req.user)
    : null;

  res.json({
    student: redactStudent(req.user, {
      ...student,
      paidTotal,
      outstanding,
      annualFee: (student.tuitionFee ?? student.programFee ?? 0) + 25000,
    }, permissions),
    payments,
    grades,
    averages,
    permissions: { ...permissions, canOverrideAccess },
    feeAccess,
    ...(childAccess ? { childAccess } : {}),
  });
}));

/** Le parent ouvre un compte individuel lié à la fiche scolaire de son enfant. */
router.post('/:id/child-access', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  parseBody(z.object({}).strict(), req.body);
  let student = parentChildStudent(req, req.params.id);
  requireChildAccessFeature(student);
  const loginId = childLoginIdentifier(student.matricule);
  const inaccessiblePassword = randomBytes(48).toString('hex');
  const userId = uid('usr');
  const timestamp = now();
  let accessLink;
  db.exec('BEGIN IMMEDIATE');
  try {
    student = parentChildStudent(req, req.params.id);
    requireChildAccessFeature(student);
    const existing = get('SELECT user_id FROM student_accounts WHERE student_id=?', student.id);
    if (existing) throw conflict('Un accès individuel existe déjà pour cette fiche.');
    if (get('SELECT student_id FROM student_accounts WHERE lower(login_id)=?', loginId.toLowerCase())) {
      throw conflict('Cet identifiant est déjà attribué. Contactez le secrétariat pour vérifier le matricule.');
    }
    const emailAlias = `child+${userId}@students.schoolnet.invalid`;
    run(`INSERT INTO users(id,email,password_hash,name,role,tenant_id,home_tenant_id,status,created_at,updated_at,created_by,must_change_password)
      VALUES(?,?,?,?,'student',?,?,'actif',?,?,?,1)`,
    userId, emailAlias, hashPassword(inaccessiblePassword), `${student.firstName} ${student.lastName}`.trim(),
    student.school_id, student.school_id, timestamp, timestamp, req.user.id);
    run(`INSERT INTO student_accounts(student_id,user_id,school_id,login_id,created_at)
      VALUES(?,?,?,?,?)`, student.id, userId, student.school_id, loginId, timestamp);
    accessLink = issueAccessLink({ userId, tenantId: student.school_id, createdBy: req.user.id, kind: 'student' });
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction déjà fermée */ }
    throw error;
  }
  markDirty();
  recordAudit({
    req, action: 'student.child_access_created', entity: 'student', entityId: student.id,
    after: { schoolId: student.school_id, loginId, status: 'actif' },
  });
  const delivery = await deliverAccessLink({
    accessLink, toEmail: req.user.email, toPhone: student.guardianPhone || req.user.phone,
    tenantId: student.school_id, studentId: student.id, name: req.user.name || student.guardianName,
    schoolName: student.schoolName, roleLabel: `espace de ${student.firstName} ${student.lastName}`,
    loginIdentifier: loginId, recipientType: 'parent',
  });
  res.status(201).json({
    childAccess: childAccessState(student),
    accessLink,
    emailDelivery: delivery.emailDelivery,
    smsDelivery: delivery.smsDelivery,
  });
}));

/** Le parent peut suspendre ou rétablir son accès sans supprimer la fiche. */
router.patch('/:id/child-access', asyncHandler(async (req, res) => {
  const data = parseBody(z.object({ enabled: z.boolean() }).strict(), req.body);
  const student = parentChildStudent(req, req.params.id);
  requireChildAccessFeature(student);
  if (data.enabled && student.status !== 'actif') {
    throw badRequest('La fiche scolaire doit être active avant de rétablir l’accès individuel.');
  }
  const account = get(`SELECT a.user_id,a.login_id,u.role,u.tenant_id,u.name,u.email,u.status FROM student_accounts a
    JOIN users u ON u.id=a.user_id WHERE a.student_id=? AND a.school_id=?`, student.id, student.school_id);
  if (!account || account.role !== 'student' || account.tenant_id !== student.school_id || !account.login_id) {
    throw notFound('Aucun accès individuel géré par le parent n’est associé à cette fiche.');
  }
  const status = data.enabled ? 'actif' : 'suspendu';
  db.exec('BEGIN IMMEDIATE');
  try {
    run(`UPDATE users SET status=?,updated_at=? WHERE id=? AND role='student' AND tenant_id=?`,
      status, now(), account.user_id, student.school_id);
    if (!data.enabled) revokeAllSessions(account.user_id);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction déjà fermée */ }
    throw error;
  }
  markDirty();
  recordAudit({
    req, action: data.enabled ? 'student.child_access_enabled' : 'student.child_access_suspended',
    entity: 'student', entityId: student.id,
    after: { schoolId: student.school_id, loginId: account.login_id, status },
  });
  if (!data.enabled && account.status !== 'suspendu') deferUserSuspensionAlert({
    user: { id: account.user_id, name: account.name, email: account.email, tenant_id: account.tenant_id },
    tenantId: student.school_id, reason: 'accès individuel suspendu par le parent', response: res,
  });
  res.json({ childAccess: childAccessState(student) });
}));

/** Réinitialisation pilotée par le parent : un nouveau lien remplace l’ancien. */
router.post('/:id/child-access/reset-password', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  parseBody(z.object({}).strict(), req.body);
  const student = parentChildStudent(req, req.params.id);
  requireChildAccessFeature(student);
  const account = get(`SELECT a.user_id,a.login_id,u.role,u.tenant_id FROM student_accounts a
    JOIN users u ON u.id=a.user_id WHERE a.student_id=? AND a.school_id=?`, student.id, student.school_id);
  if (!account || account.role !== 'student' || account.tenant_id !== student.school_id || !account.login_id) {
    throw notFound('Aucun accès individuel géré par le parent n’est associé à cette fiche.');
  }
  const inaccessiblePassword = randomBytes(48).toString('hex');
  let accessLink;
  db.exec('BEGIN IMMEDIATE');
  try {
    run(`UPDATE users SET password_hash=?,must_change_password=1,updated_at=? WHERE id=? AND role='student' AND tenant_id=?`,
      hashPassword(inaccessiblePassword), now(), account.user_id, student.school_id);
    revokeAllSessions(account.user_id);
    accessLink = issueAccessLink({ userId: account.user_id, tenantId: student.school_id, createdBy: req.user.id, kind: 'student' });
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction déjà fermée */ }
    throw error;
  }
  markDirty();
  recordAudit({
    req, action: 'student.child_access_password_reset', entity: 'student', entityId: student.id,
    after: { schoolId: student.school_id, loginId: account.login_id },
  });
  const delivery = await deliverAccessLink({
    accessLink, toEmail: req.user.email, toPhone: student.guardianPhone || req.user.phone,
    tenantId: student.school_id, studentId: student.id, name: req.user.name || student.guardianName,
    schoolName: student.schoolName, roleLabel: `espace de ${student.firstName} ${student.lastName}`,
    loginIdentifier: account.login_id, recipientType: 'parent',
  });
  res.json({
    childAccess: childAccessState(student),
    accessLink,
    emailDelivery: delivery.emailDelivery,
    smsDelivery: delivery.smsDelivery,
  });
}));

/** Code d'accès donné par le parent à l'enfant : 8 caractères sans ambiguïté
 * (pas de 0/O, 1/I/L), valable 48 h, à usage unique (le premier mot de passe
 * choisi par l'enfant le remplace). Le code n'est ni journalisé ni renvoyé par
 * e-mail : le parent le lit à l'écran et le transmet lui-même. */
const ACCESS_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const ACCESS_CODE_TTL_MS = 48 * 60 * 60 * 1000;
function newAccessCode() {
  let code = '';
  for (let i = 0; i < 8; i += 1) code += ACCESS_CODE_ALPHABET[randomInt(ACCESS_CODE_ALPHABET.length)];
  return code;
}

/** Le parent génère (ou remplace) le code d'accès de l'enfant : crée le compte si besoin. */
router.post('/:id/child-access/code', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  parseBody(z.object({}).strict(), req.body);
  let student = parentChildStudent(req, req.params.id);
  requireChildAccessFeature(student);
  const code = newAccessCode();
  const displayCode = `${code.slice(0, 4)}-${code.slice(4)}`;
  const expiresAt = new Date(Date.now() + ACCESS_CODE_TTL_MS).toISOString();
  const timestamp = now();
  let loginId;
  let created = false;
  db.exec('BEGIN IMMEDIATE');
  try {
    student = parentChildStudent(req, req.params.id);
    requireChildAccessFeature(student);
    const account = get(`SELECT a.user_id,a.login_id,u.role,u.tenant_id,u.status FROM student_accounts a
      JOIN users u ON u.id=a.user_id WHERE a.student_id=? AND a.school_id=?`, student.id, student.school_id);
    if (account) {
      if (account.role !== 'student' || account.tenant_id !== student.school_id || !account.login_id) {
        throw notFound('Aucun accès individuel géré par le parent n’est associé à cette fiche.');
      }
      if (account.status !== 'actif') throw conflict('Rétablissez d’abord l’accès individuel avant de générer un code.');
      loginId = account.login_id;
      run(`UPDATE users SET password_hash=?,must_change_password=1,updated_at=? WHERE id=? AND role='student' AND tenant_id=?`,
        hashPassword(displayCode), timestamp, account.user_id, student.school_id);
      run('UPDATE student_accounts SET access_code_expires_at=?,access_code_used_at=NULL WHERE user_id=?', expiresAt, account.user_id);
      revokeAllSessions(account.user_id);
    } else {
      loginId = childLoginIdentifier(student.matricule);
      if (get('SELECT student_id FROM student_accounts WHERE lower(login_id)=?', loginId.toLowerCase())) {
        throw conflict('Cet identifiant est déjà attribué. Contactez le secrétariat pour vérifier le matricule.');
      }
      const userId = uid('usr');
      run(`INSERT INTO users(id,email,password_hash,name,role,tenant_id,home_tenant_id,status,created_at,updated_at,created_by,must_change_password)
        VALUES(?,?,?,?,'student',?,?,'actif',?,?,?,1)`,
      userId, `child+${userId}@students.schoolnet.invalid`, hashPassword(displayCode),
      `${student.firstName} ${student.lastName}`.trim(), student.school_id, student.school_id, timestamp, timestamp, req.user.id);
      run(`INSERT INTO student_accounts(student_id,user_id,school_id,login_id,created_at,access_code_expires_at)
        VALUES(?,?,?,?,?,?)`, student.id, userId, student.school_id, loginId, timestamp, expiresAt);
      created = true;
    }
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction déjà fermée */ }
    throw error;
  }
  markDirty();
  recordAudit({
    req, action: created ? 'student.child_access_created' : 'student.child_access_code_issued',
    entity: 'student', entityId: student.id,
    after: { schoolId: student.school_id, loginId, status: 'actif', codeExpiresAt: expiresAt },
  });
  res.status(201).json({
    code: displayCode,
    loginId,
    expiresAt,
    childAccess: childAccessState(student),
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
  studentEmail: studentEmailSchema,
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
  requireStudentManager(req.user);
  const { rows, dryRun = false, notify = true } = parseBody(importSchema, req.body);

  const requestedStudentProfile = rows.some((raw) => String(raw.studentType ?? raw.type ?? '').trim().toLowerCase() === 'etudiant');
  const tenant = get('SELECT kind, institution_type FROM tenants WHERE id = ?', schoolIdOf(req.user));
  if (requestedStudentProfile && !supportsStudentProfiles(tenant)) {
    throw badRequest('Les profils étudiants et apprenants autonomes sont réservés aux universités, instituts, centres de formation et groupes mixtes.');
  }
  const prepared = [];
  const skipped = [];
  const seen = new Set();
  const seenStudentEmails = new Set();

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
      studentEmail: normalize(raw.studentEmail ?? raw.student_email ?? raw['e-mail étudiant'] ?? raw['email étudiant']),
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
    const studentEmail = String(row.studentEmail ?? '').trim().toLowerCase();
    const university = String(row.studentType ?? '').trim().toLowerCase() === 'etudiant';
    const guardianEmail = String(row.guardianEmail ?? '').trim().toLowerCase();
    if (guardianEmail) {
      const validatedGuardianEmail = guardianEmailSchema.safeParse(guardianEmail);
      if (!validatedGuardianEmail.success) {
        skipped.push({
          line, name: `${row.firstName} ${row.lastName}`,
          reason: 'Adresse e-mail du tuteur invalide.',
        });
        return;
      }
      row.guardianEmail = validatedGuardianEmail.data;
    } else if (!university) {
      skipped.push({
        line, name: `${row.firstName} ${row.lastName}`,
        reason: 'Adresse e-mail du tuteur obligatoire pour créer son accès parent.',
      });
      return;
    } else {
      row.guardianEmail = '';
    }
    if (university && studentEmail) {
      if (seenStudentEmails.has(studentEmail)) {
        skipped.push({ line, name: `${row.firstName} ${row.lastName}`, reason: 'Adresse étudiante en double dans le fichier.' });
        return;
      }
      seenStudentEmails.add(studentEmail);
      if (studentPortalEnabled() && (get('SELECT id FROM users WHERE lower(email)=?', studentEmail)
          || get('SELECT student_id FROM student_invitations WHERE lower(email)=? AND expires_at>?', studentEmail, now()))) {
        skipped.push({ line, name: `${row.firstName} ${row.lastName}`, reason: 'Adresse étudiante déjà utilisée ou réservée.' });
        return;
      }
    }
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
      studentEmail: row.studentEmail?.trim().toLowerCase() || null,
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
  const createdRecords = [];
  const ts = now();
  const today = new Date().toISOString().slice(0, 10);
  const insert = (row) => {
    const id = uid('stu');
    run(
      `INSERT INTO students (id, matricule, first_name, last_name, gender, birth_date, class_id,
         guardian_name, guardian_phone, guardian_email, student_email, address, status, student_type, program_id,
         academic_level, enrolled_at, notes, photo_url, photo_thumb, school_id, tenant_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, ?, ?, ?, ?, ?, ?)`,
      id, nextMatricule(req.user), row.firstName, row.lastName, row.gender, row.birthDate, row.classId,
      row.guardianName, row.guardianPhone, row.guardianEmail, row.studentEmail, row.address, row.status, row.studentType,
      today, row.photo, row.photoThumb, schoolIdOf(req.user), req.user.tenantId ?? null, ts, ts,
    );
    // Carte scolaire (QR + code-barres + badge NFC) émise immédiatement.
    issueCard(id);
    const stored = get(`SELECT id, matricule, first_name AS firstName, last_name AS lastName,
      student_type AS studentType, student_email AS studentEmail, status FROM students WHERE id = ?`, id);
    created.push(stored);
    createdRecords.push({ student: stored, row });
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
   * Chaque élève importé reçoit un accès parent quand son adresse est valide.
   * Les identifiants sont envoyés pour chaque nouveau compte, y compris dans
   * les imports de rentrée; les envois sont bornés en parallèle et leurs
   * résultats sont résumés sans jamais renvoyer de mot de passe.
   */
  let accountsOpened = 0;
  let studentInvitations = 0;
  const credentialDelivery = {
    emailSent: 0, emailFailed: 0, smsSent: 0, smsFailed: 0, smsNotSent: 0,
  };
  const parentAccessIssues = [];
  const parentAccessJobs = [];
  for (const { student, row } of createdRecords) {
    if (student.studentType === 'etudiant') {
      if (created.length <= 50 && student.status === 'actif' && student.studentEmail) {
        const invitation = await inviteUniversityStudent(student.id, schoolIdOf(req.user), student.studentEmail);
        if (invitation) studentInvitations += 1;
      }
      continue;
    }
    const access = ensureParentAccess(student.id, { actorId: req.user.id });
    if (!access) {
      parentAccessIssues.push({ line: row.line, name: `${student.firstName} ${student.lastName}`, status: 'unavailable' });
      continue;
    }
    if (!access.accessLink) {
      if (['no-email', 'other-role', 'other-school', 'suspended'].includes(access.status)) {
        parentAccessIssues.push({ line: row.line, name: `${student.firstName} ${student.lastName}`, status: access.status });
      }
      continue;
    }
    accountsOpened += 1;
    parentAccessJobs.push({ student, row, access });
  }

  const deliveryConcurrency = 8;
  for (let start = 0; start < parentAccessJobs.length; start += deliveryConcurrency) {
    const batch = parentAccessJobs.slice(start, start + deliveryConcurrency);
    const deliveries = await Promise.all(batch.map(async ({ student, row, access }) => {
      const [emailDelivery, smsDelivery] = await Promise.all([
        emailParentCredentials(access, `${student.firstName} ${student.lastName}`).catch(() => null),
        smsParentCredentials(access).catch(() => null),
      ]);
      return { student, row, emailDelivery, smsDelivery };
    }));
    for (const { student, row, emailDelivery, smsDelivery } of deliveries) {
      if (emailDelivery?.status === 'envoye') credentialDelivery.emailSent += 1;
      else credentialDelivery.emailFailed += 1;
      if (smsDelivery?.status === 'envoye') credentialDelivery.smsSent += 1;
      else if (smsDelivery?.status === 'non_envoye') credentialDelivery.smsNotSent += 1;
      else credentialDelivery.smsFailed += 1;

      if (emailDelivery?.status !== 'envoye' || !['envoye', 'non_envoye'].includes(smsDelivery?.status ?? '')) {
        parentAccessIssues.push({
          line: row.line,
          name: `${student.firstName} ${student.lastName}`,
          status: 'delivery-failed',
          emailStatus: emailDelivery?.status ?? 'echec',
          emailError: emailDelivery?.error ?? null,
          smsStatus: smsDelivery?.status ?? 'echec',
          smsError: smsDelivery?.error ?? null,
        });
      }
    }
  }

  if (notify && created.length <= 50) {
    for (const student of created.filter((item) => item.studentType !== 'etudiant')) {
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
    studentInvitations,
    credentialDelivery,
    parentAccessIssues,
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

async function replayStudentMutation(record, req, res) {
  if (record.operation !== 'students.create') throw conflict('Cette clé de reprise a déjà servi à une autre opération.');
  const student = record.entityId ? get('SELECT * FROM students WHERE id = ?', record.entityId) : null;
  if (!student) throw conflict('La reprise de cette inscription nécessite une vérification manuelle.');
  let access = null;
  let studentAccess = null;
  if (student.student_type === 'etudiant') {
    if (student.status === 'actif') {
      studentAccess = await inviteUniversityStudent(student.id, schoolIdOf(req.user), student.student_email);
    }
  } else {
    access = ensureParentAccess(student.id, { actorId: req.user.id });
  }
  return res.status(200).json({
    student, card: redactCard(req.user, cardForStudent(student.id, schoolIdOf(req.user))),
    parentAccess: parentAccessSummary(access), studentAccess, replayed: true,
  });
}

router.post('/', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  requireStudentManager(req.user);
  const data = parseBody(studentSchema, req.body);
  const rawGuardianEmail = String(data.guardianEmail ?? '').trim();
  if (!rawGuardianEmail && data.studentType !== 'etudiant') {
    throw badRequest('L’e-mail du tuteur est obligatoire pour créer son accès parent et lui envoyer ses identifiants.');
  }
  if (rawGuardianEmail) {
    const validatedGuardianEmail = guardianEmailSchema.safeParse(rawGuardianEmail);
    if (!validatedGuardianEmail.success) {
      throw badRequest('L’e-mail du tuteur est invalide. Vérifiez-le avant de créer l’accès parent.');
    }
    data.guardianEmail = validatedGuardianEmail.data.toLowerCase();
  } else {
    data.guardianEmail = null;
  }
  data.photo = cleanPhoto(data.photo);
  data.photoThumb = cleanPhoto(data.photoThumb);
  const mutationId = normalizeClientMutationId(data.clientMutationId);
  if (data.clientMutationId && !mutationId) throw badRequest('Clé de reprise invalide.');
  const schoolId = schoolIdOf(req.user);
  if (mutationId) {
    const prior = findClientMutation({ schoolId, actorId: req.user.id, mutationId });
    if (prior) return replayStudentMutation(prior, req, res);
  }
  const tenant = get('SELECT kind, institution_type FROM tenants WHERE id = ?', schoolId);
  if (data.studentType === 'etudiant' && !supportsStudentProfiles(tenant)) {
    throw badRequest('Les profils étudiants et apprenants autonomes sont réservés aux universités, instituts, centres de formation et groupes mixtes.');
  }
  const clsScope = schoolScope(req.user, 'c');
  if (data.classId && !get(`SELECT id FROM classes c WHERE c.id = ? AND ${clsScope.sql}`, data.classId, ...clsScope.params)) {
    throw badRequest('La classe sélectionnée est introuvable.');
  }
  if (studentPortalEnabled() && data.studentType === 'etudiant' && data.status === 'actif' && data.studentEmail) {
    const email = data.studentEmail.trim().toLowerCase();
    if (get('SELECT id FROM users WHERE lower(email)=?', email)
        || get('SELECT student_id FROM student_invitations WHERE lower(email)=? AND expires_at>?', email, now())) {
      throw conflict('Cette adresse est déjà utilisée ou réservée par un autre compte.');
    }
  }

  let id;
  let access = null;
  const ts = now();
  db.exec('BEGIN IMMEDIATE');
  try {
    // Recheck while holding the SQLite write lock so simultaneous retries of
    // one client mutation cannot create two student rows.
    if (mutationId) {
      const prior = findClientMutation({ schoolId, actorId: req.user.id, mutationId });
      if (prior) {
        db.exec('ROLLBACK');
        return replayStudentMutation(prior, req, res);
      }
    }
    id = uid('stu');
    run(
      `INSERT INTO students (id, matricule, first_name, last_name, gender, birth_date, class_id,
         guardian_name, guardian_phone, guardian_email, student_email, address, status, student_type, program_id,
         academic_level, enrolled_at, notes, photo_url, photo_thumb, created_at, updated_at, school_id, tenant_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, data.matricule?.trim() || nextMatricule(req.user), ...toRow(data, new Date().toISOString().slice(0, 10), ts),
      schoolId, req.user.tenantId ?? null,
    );
    // Les effets en base (carte et accès parent) partagent la transaction avec
    // la clé d'idempotence; une reprise ne répète pas leurs créations.
    issueCard(id);
    if (data.studentType !== 'etudiant') access = ensureParentAccess(id, { actorId: req.user.id });
    if (mutationId) saveClientMutation({
      schoolId, actorId: req.user.id, mutationId, operation: 'students.create', entityId: id,
    });
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  let studentAccess = null;
  let emailDelivery = null;
  let smsDelivery = null;
  if (data.studentType === 'etudiant') {
    if (data.status === 'actif') studentAccess = await inviteUniversityStudent(id, schoolId, data.studentEmail);
  } else {
    if (access?.accessLink) {
      [emailDelivery, smsDelivery] = await Promise.all([
        emailParentCredentials(access, `${data.firstName} ${data.lastName}`),
        smsParentCredentials(access),
      ]);
    }
    notifyGuardian(id, {
      kind: 'inscription',
      title: `Nouvelle inscription : ${data.firstName} ${data.lastName}`,
      body: `La fiche de ${data.firstName} ${data.lastName} vient d'être créée. Sa carte scolaire est disponible.`,
      sms: `School Net Academy : ${data.firstName} ${data.lastName} est bien inscrit(e). Consultez l'espace parent pour la suite.`,
    }).catch(() => undefined);
  }
  const created = get('SELECT * FROM students WHERE id = ?', id);
  const card = redactCard(req.user, cardForStudent(id, schoolId));
  res.status(201).json({ student: created, card, parentAccess: parentAccessSummary(access, emailDelivery, smsDelivery), studentAccess });
}));

router.patch('/:id', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  requireStudentManager(req.user);
  const school = schoolScope(req.user);
  const existing = get(`SELECT * FROM students s WHERE s.id = ? AND ${school.sql}`, req.params.id, ...school.params);
  if (!existing) throw notFound('Élève introuvable.');
  const data = parseBody(studentPatchSchema, req.body);
  if (data.guardianEmail !== undefined) {
    const guardianEmail = String(data.guardianEmail ?? '').trim();
    if (guardianEmail) {
      const validatedGuardianEmail = guardianEmailSchema.safeParse(guardianEmail);
      if (!validatedGuardianEmail.success) throw badRequest('Adresse e-mail du tuteur invalide.');
      data.guardianEmail = validatedGuardianEmail.data.toLowerCase();
    } else {
      data.guardianEmail = null;
    }
  }
  if (data.photo !== undefined) data.photo = cleanPhoto(data.photo);
  if (data.photoThumb !== undefined) data.photoThumb = cleanPhoto(data.photoThumb);
  const nextStudentType = data.studentType ?? existing.student_type;
  if (nextStudentType === 'etudiant') {
    const tenant = get('SELECT kind, institution_type FROM tenants WHERE id = ?', schoolIdOf(req.user));
    if (!supportsStudentProfiles(tenant)) {
      throw badRequest('Les profils étudiants et apprenants autonomes sont réservés aux universités, instituts, centres de formation et groupes mixtes.');
    }
  }
  const linkedAccount = hasStudentPortalTable('student_accounts')
    ? get(`SELECT a.login_id AS loginId,u.id AS userId,u.email,u.name,u.status,u.tenant_id AS tenantId FROM student_accounts a
        JOIN users u ON u.id=a.user_id WHERE a.student_id=? AND a.school_id=?`, req.params.id, schoolIdOf(req.user))
    : null;
  const linkedStudentAccount = existing.student_type === 'etudiant' ? linkedAccount : null;
  const linkedChildAccount = existing.student_type === 'eleve' && linkedAccount?.loginId ? linkedAccount : null;
  if (linkedStudentAccount && (nextStudentType !== 'etudiant'
      || (data.studentEmail !== undefined && String(data.studentEmail ?? '').trim().toLowerCase() !== String(linkedStudentAccount.email).toLowerCase()))) {
    throw conflict('Un compte étudiant est déjà activé. Contactez la direction pour modifier son adresse ou son statut de profil.');
  }
  if (linkedChildAccount && nextStudentType !== 'eleve') {
    throw conflict('Cette fiche possède un compte enfant lié. Contactez la direction pour transférer ou retirer le compte avant de changer son type de profil.');
  }
  const clsScope = schoolScope(req.user, 'c');
  if (data.classId && !get(`SELECT id FROM classes c WHERE c.id = ? AND ${clsScope.sql}`, data.classId, ...clsScope.params)) {
    throw badRequest('La classe sélectionnée est introuvable.');
  }
  const fields = [];
  const params = [];
  const map = {
    firstName: 'first_name', lastName: 'last_name', gender: 'gender', birthDate: 'birth_date',
    classId: 'class_id', guardianName: 'guardian_name', guardianPhone: 'guardian_phone',
    guardianEmail: 'guardian_email', studentEmail: 'student_email', address: 'address', status: 'status', notes: 'notes',
    matricule: 'matricule', studentType: 'student_type', programId: 'program_id',
    academicLevel: 'academic_level', photo: 'photo_url', photoThumb: 'photo_thumb',
  };
  for (const [key, column] of Object.entries(map)) {
    if (data[key] !== undefined) {
      fields.push(`${column} = ?`);
      const nullable = ['classId', 'programId', 'studentEmail'].includes(key);
      const value = nullable ? data[key] || null : data[key] ?? null;
      params.push(key === 'studentEmail' && value ? String(value).trim().toLowerCase() : value);
    }
  }
  if (!fields.length) throw badRequest('Aucune modification fournie.');
  const emailChanged = data.guardianEmail !== undefined
    && String(data.guardianEmail ?? '').trim().toLowerCase() !== String(existing.guardian_email ?? '').trim().toLowerCase();
  const studentEmailChanged = data.studentEmail !== undefined
    && String(data.studentEmail ?? '').trim().toLowerCase() !== String(existing.student_email ?? '').trim().toLowerCase();
  if (studentPortalEnabled() && nextStudentType === 'etudiant' && data.studentEmail && !linkedStudentAccount
      && (get('SELECT id FROM users WHERE lower(email)=?', data.studentEmail.trim().toLowerCase())
        || get('SELECT student_id FROM student_invitations WHERE lower(email)=? AND student_id<>? AND expires_at>?', data.studentEmail.trim().toLowerCase(), req.params.id, now()))) {
    throw conflict('Cette adresse est déjà utilisée ou réservée par un autre compte.');
  }
  if (emailChanged) fields.push('guardian_user_id = NULL');
  fields.push('updated_at = ?');
  params.push(now(), req.params.id);
  run(`UPDATE students SET ${fields.join(', ')} WHERE id = ?`, ...params);
  const updated = get('SELECT * FROM students WHERE id = ?', req.params.id);
  let childAccountSuspensionReason = null;
  if (linkedChildAccount && (data.firstName !== undefined || data.lastName !== undefined)) {
    run('UPDATE users SET name=?,updated_at=? WHERE id=? AND role=\'student\' AND tenant_id=?',
      `${updated.first_name} ${updated.last_name}`.trim(), now(), linkedChildAccount.userId, updated.school_id);
  }
  if (emailChanged && linkedChildAccount) {
    if (linkedChildAccount.status !== 'suspendu') childAccountSuspensionReason = 'adresse du tuteur modifiée';
    run('UPDATE users SET status=\'suspendu\',updated_at=? WHERE id=? AND role=\'student\' AND tenant_id=?',
      now(), linkedChildAccount.userId, updated.school_id);
    revokeAllSessions(linkedChildAccount.userId);
    markDirty();
  }
  if (linkedChildAccount && data.status !== undefined && data.status !== 'actif') {
    // La suspension scolaire verrouille aussi le compte, pour qu'une future
    // réactivation du dossier ne réouvre pas l'espace sans accord du parent.
    if (linkedChildAccount.status !== 'suspendu' && !childAccountSuspensionReason) {
      childAccountSuspensionReason = 'fiche scolaire suspendue ou clôturée';
    }
    run('UPDATE users SET status=\'suspendu\',updated_at=? WHERE id=? AND role=\'student\' AND tenant_id=?',
      now(), linkedChildAccount.userId, updated.school_id);
    revokeAllSessions(linkedChildAccount.userId);
    markDirty();
  }
  if (childAccountSuspensionReason && linkedChildAccount) deferUserSuspensionAlert({
    user: {
      id: linkedChildAccount.userId, name: linkedChildAccount.name,
      email: linkedChildAccount.email, tenant_id: linkedChildAccount.tenantId,
    },
    tenantId: updated.school_id, reason: childAccountSuspensionReason, response: res,
  });
  if (hasStudentPortalTable('student_invitations')
      && (updated.student_type !== 'etudiant' || updated.status !== 'actif' || studentEmailChanged)) {
    // Suspension, départ, diplôme, conversion de profil ou changement d'adresse
    // révoquent tout lien encore en attente, même si le profil est réactivé ensuite.
    db.prepare('DELETE FROM student_invitations WHERE student_id=?').run(req.params.id);
    markDirty();
  }
  notifyStudentChanges(existing, data, updated, req).catch(() => undefined);

  let access = null;
  let studentAccess = null;
  let emailDelivery = null;
  let smsDelivery = null;
  if (updated.student_type === 'etudiant') {
    if (updated.status === 'actif' && updated.student_email) {
      studentAccess = await inviteUniversityStudent(req.params.id, schoolIdOf(req.user), updated.student_email);
    }
  } else if (emailChanged || (!existing.guardian_user_id && updated.guardian_email)) {
    access = ensureParentAccess(req.params.id, { actorId: req.user.id });
    if (access?.accessLink) {
      [emailDelivery, smsDelivery] = await Promise.all([
        emailParentCredentials(access, `${updated.first_name} ${updated.last_name}`),
        smsParentCredentials(access),
      ]);
    }
  }
  res.json({ student: updated, parentAccess: parentAccessSummary(access, emailDelivery, smsDelivery), studentAccess });
}));

/**
 * Accès parent d'un élève : création, rattachement, ou nouveau mot de passe
 * provisoire. La direction récupère les identifiants une seule fois; ils sont
 * transmis par e-mail et SMS si les coordonnées et services sont disponibles.
 */
router.post('/:id/parent-access', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.user.role !== 'admin') throw forbidden("Seule la direction peut ouvrir un accès parent.");
  const school = schoolScope(req.user);
  const student = get(
    `SELECT s.id, s.first_name AS firstName, s.last_name AS lastName, s.student_type AS studentType FROM students s WHERE s.id = ? AND ${school.sql}`,
    req.params.id, ...school.params,
  );
  if (!student) throw notFound('Élève introuvable.');
  if (student.studentType === 'etudiant') throw forbidden('Les étudiants utilisent leur adresse personnelle pour créer leur espace.');
  const reset = Boolean(req.body?.reset);

  const access = ensureParentAccess(req.params.id, { resetPassword: reset, actorId: req.user.id });
  if (!access) throw notFound('Élève introuvable.');
  if (access.status === 'other-school') {
    throw conflict('Cette adresse est déjà associée à un autre établissement. Contactez la plateforme pour un accès sécurisé.');
  }
  if (access.status === 'other-role') {
    throw conflict("Cette adresse e-mail appartient déjà à un compte du personnel : renseignez une autre adresse pour le parent.");
  }
  if (access.status === 'no-email') {
    throw badRequest("Renseignez d'abord l'e-mail du tuteur sur la fiche de l'élève.");
  }
  let emailDelivery = null;
  let smsDelivery = null;
  if (access.accessLink) {
    [emailDelivery, smsDelivery] = await Promise.all([
      emailParentCredentials(access, `${student.firstName} ${student.lastName}`),
      smsParentCredentials(access),
    ]);
  }
  res.json({ parentAccess: parentAccessSummary(access, emailDelivery, smsDelivery), studentId: req.params.id });
}));

router.delete('/:id', asyncHandler(async (req, res) => {
  requireStudentManager(req.user);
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
