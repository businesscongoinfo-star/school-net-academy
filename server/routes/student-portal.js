import crypto from 'node:crypto';
import path from 'node:path';
import { Router } from 'express';
import { z } from 'zod';
import { db, markDirty, now, uid } from '../db.js';
import { hashPassword, requireAuth } from '../auth.js';
import { studentPortalEnabled } from '../flags.js';
import { issueStudentInvitation, inspectStudentInvitation, acceptStudentInvitation } from '../studentInvitation.js';
import { studentIdentity, studentPortalDocuments, studentPortalSnapshot } from '../studentPortal.js';
import { asyncHandler, parseBody, forbidden, badRequest, notFound, conflict } from '../helpers.js';
import { accessState, tenantOf } from '../platform.js';
import { isModuleEnabled } from '../modules.js';
import { tenantFeatureEnabled } from '../tenant-features.js';
import { schoolLocalDate } from '../attendanceAutomation.js';
import { STUDENT_PROFILE_TENANT_SQL } from '../institution-types.js';
import { consultableNationalResultsOf, consultableResultPdfOf } from './national-exams.js';
import { mediaRow, sendMedia } from '../schoolMedia.js';

const router = Router();
const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;
const DOCUMENT_MIME = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);
router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  if (!studentPortalEnabled()) {
    // Le statut reste lisible (enabled: false) : l'écran Élèves l'interroge sans condition.
    if (req.method === 'GET' && req.path === '/status') return requireAuth(req, res, () => res.json({ enabled: false }));
    return res.status(404).json({ error: 'Indisponible.' });
  }
  next();
});

router.get('/status', requireAuth, (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Accès interdit.' });
  const tenant = tenantOf(req.user);
  // Le portail ne se limite plus aux profils universitaires : un parent peut
  // ouvrir et suspendre l'accès individuel d'un élève scolaire de sa famille.
  res.json({ enabled: Boolean(tenant && !accessState(tenant).blocked) });
});

// La direction transmet le lien en privé. Aucun mot de passe n'est visible ici.
router.post('/invitations', requireAuth, asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin' || !req.user.schoolId) throw forbidden();
  if (accessState(tenantOf(req.user)).blocked) throw forbidden();
  const data = parseBody(z.object({ studentId: z.string().min(1).max(100) }).strict(), req.body);
  const student = db.prepare(`SELECT student_email AS email FROM students WHERE id=? AND school_id=?
    AND student_type='etudiant' AND status='actif'`).get(data.studentId, req.user.schoolId);
  if (!student?.email) throw badRequest('Renseignez d’abord l’adresse étudiante sur la fiche.');
  let invite;
  try { invite = issueStudentInvitation(db, { studentId: data.studentId, email: student.email, schoolId: req.user.schoolId }); }
  catch (error) { throw badRequest(error.message); }
  markDirty();
  res.status(201).json({ link: `/activation-etudiant?token=${invite.token}`, email: invite.email, expiresAt: invite.expiresAt });
}));

router.post('/invitation-info', asyncHandler(async (req, res) => {
  const data = parseBody(z.object({ token: z.string().length(64) }).strict(), req.body);
  res.json({ invitation: inspectStudentInvitation(db, data.token) });
}));

router.post('/activation', asyncHandler(async (req, res) => {
  const data = parseBody(z.object({ token: z.string().length(64), password: z.string().min(8).max(120) }).strict(), req.body);
  if (!inspectStudentInvitation(db, data.token)) {
    throw badRequest('Lien invalide, expiré ou non utilisable. Contactez votre établissement.');
  }
  try { acceptStudentInvitation(db, { token: data.token, passwordHash: hashPassword(data.password), userId: uid('usr') }); }
  catch { throw badRequest('Lien invalide, expiré ou non utilisable. Contactez votre établissement.'); }
  markDirty();
  res.status(201).json({ ok: true });
}));

router.get('/me', requireAuth, asyncHandler(async (req, res) => {
  if (req.user.role !== 'student') throw forbidden();
  if (accessState(tenantOf(req.user)).blocked) throw forbidden('Contactez votre établissement pour rétablir son accès.');
  const schoolId = req.user.schoolId;
  const snapshot = studentPortalSnapshot(db, req.user.id, { today: schoolLocalDate(schoolId) });
  if (!snapshot) throw forbidden();
  res.json({
    ...snapshot,
    tutorAvailable: isModuleEnabled(tenantOf(req.user), 'cours_en_ligne')
      && tenantFeatureEnabled(req.user.schoolId ?? req.user.tenantId, 'assistant_pedagogique')
      && snapshot.financialAccess.allowed,
    dictionaryAvailable: tenantFeatureEnabled(req.user.schoolId ?? req.user.tenantId, 'dictionnaire')
      && snapshot.financialAccess.allowed,
  });
}));

/** Historique complet réservé à l'étudiant dont le compte actif est lié au dossier. */
router.get('/history', requireAuth, asyncHandler(async (req, res) => {
  if (req.user.role !== 'student') throw forbidden();
  if (accessState(tenantOf(req.user)).blocked) throw forbidden('Contactez votre établissement pour rétablir son accès.');
  const identity = studentIdentity(db, req.user.id);
  if (!identity) throw forbidden();
  const student = db.prepare(`SELECT s.id,s.matricule,s.first_name AS firstName,s.last_name AS lastName,
      s.gender,s.birth_date AS birthDate,s.address,s.guardian_name AS guardianName,
      s.guardian_phone AS guardianPhone,s.guardian_email AS guardianEmail,s.student_email AS studentEmail,
      s.student_type AS studentType,s.status,s.enrolled_at AS enrolledAt,s.class_id AS classId,
      s.program_id AS programId,s.academic_level AS academicLevel,
      c.name AS className,c.level,c.tuition_fee AS tuitionFee,
      p.name AS programName,p.degree,p.tuition_fee AS programFee,f.name AS facultyName,
      t.name AS schoolName,t.currency
    FROM students s LEFT JOIN classes c ON c.id=s.class_id AND c.school_id=s.school_id
    LEFT JOIN programs p ON p.id=s.program_id AND p.school_id=s.school_id
    LEFT JOIN faculties f ON f.id=p.faculty_id AND f.school_id=p.school_id
    JOIN tenants t ON t.id=s.school_id
    WHERE s.id=? AND s.school_id=? AND s.student_type IN ('eleve','etudiant') AND s.status='actif'`)
    .get(identity.id, identity.school_id);
  if (!student) throw forbidden();
  const grades = db.prepare(`SELECT g.id,g.subject,g.term,g.score,g.max_score AS maxScore,
      g.coefficient,g.kind,g.weight,g.evaluated_at AS evaluatedAt,g.comment,
      t.first_name || ' ' || t.last_name AS teacherName
    FROM grades g LEFT JOIN teachers t ON t.id=g.teacher_id AND t.school_id=g.school_id
    WHERE g.student_id=? AND g.school_id=?
    ORDER BY COALESCE(g.evaluated_at,g.created_at) DESC,g.term,g.subject COLLATE NOCASE`)
    .all(identity.id, identity.school_id).map((row) => ({ ...row }));
  const attendance = db.prepare(`SELECT a.id,a.date,a.session,a.status,a.note,a.created_at AS createdAt,
      c.name AS className,p.name AS programName
    FROM attendance a LEFT JOIN classes c ON c.id=a.class_id AND c.school_id=a.school_id
    LEFT JOIN programs p ON p.id=a.program_id AND p.school_id=a.school_id
    WHERE a.student_id=? AND a.school_id=? ORDER BY a.date DESC,a.created_at DESC,a.session`)
    .all(identity.id, identity.school_id).map((row) => ({ ...row }));
  const payments = db.prepare(`SELECT id,reference,amount,currency,type,method,status,
      paid_at AS paidAt,due_date AS dueDate,term,note,created_at AS createdAt
    FROM payments WHERE student_id=? AND school_id=?
    ORDER BY COALESCE(paid_at,due_date,created_at) DESC,created_at DESC`)
    .all(identity.id, identity.school_id).map((row) => ({ ...row }));
  const paidTotal = payments.filter((payment) => payment.status === 'paye')
    .reduce((sum, payment) => sum + Number(payment.amount ?? 0), 0);
  const outstanding = payments.filter((payment) => ['en_attente', 'retard'].includes(payment.status))
    .reduce((sum, payment) => sum + Number(payment.amount ?? 0), 0);
  const annualFee = (student.tuitionFee ?? student.programFee ?? 0) + 25000;
  const documents = studentPortalDocuments(db, identity).map((document) => ({
    ...document, url: `/api/student-portal/documents/${encodeURIComponent(document.id)}`,
  }));
  res.set('Cache-Control', 'no-store');
  res.json({
    student: { ...student, paidTotal, outstanding, annualFee },
    schooling: {
      schoolName: student.schoolName, currency: student.currency,
      studentType: student.studentType, status: student.status,
      enrolledAt: student.enrolledAt, className: student.className,
      level: student.level ?? student.academicLevel, programName: student.programName,
      degree: student.degree, facultyName: student.facultyName, annualFee,
    },
    grades, attendance, payments, documents,
    permissions: { canViewFinance: true, canViewDocuments: true },
  });
}));

router.get('/documents/:id', requireAuth, asyncHandler(async (req, res) => {
  if (req.user.role !== 'student') throw forbidden();
  const student = studentIdentity(db, req.user.id);
  if (!student) throw forbidden();
  if (accessState(tenantOf(req.user)).blocked) throw forbidden('Contactez votre établissement pour rétablir son accès.');
  let document = db.prepare(`SELECT id,title,file_name AS fileName,mime,data FROM student_portal_documents
    WHERE id=? AND student_id=? AND school_id=?`).get(req.params.id, student.id, student.school_id);
  if (!document) document = db.prepare(`SELECT d.id,
      COALESCE(NULLIF(trim(d.label),''),d.file_name) AS title,d.file_name AS fileName,d.mime,d.data
    FROM admission_documents d JOIN admissions a ON a.id=d.admission_id
    WHERE d.id=? AND d.student_id=? AND COALESCE(d.school_id,a.school_id)=?`)
    .get(req.params.id, student.id, student.school_id);
  if (!document) throw notFound('Document introuvable.');
  const match = String(document.data).match(/^data:(application\/pdf|image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!match || match[1] !== String(document.mime ?? '').toLowerCase()) throw notFound('Document introuvable.');
  const buffer = Buffer.from(match[2], 'base64');
  if (!buffer.length || buffer.length > 3 * 1024 * 1024) throw notFound('Document introuvable.');
  const base = path.basename(String(document.fileName || 'document').replace(/[\r\n\0]/g, '')).slice(0, 140) || 'document';
  res.set('Cache-Control', 'private, no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Content-Type', match[1]);
  res.set('Content-Length', String(buffer.length));
  res.set('Content-Disposition', `inline; filename="document"; filename*=UTF-8''${encodeURIComponent(base)}`);
  res.send(buffer);
}));

/** Résultats d'examens nationaux consultables par l'élève (publiés, actifs, non échus). */
function nationalResultsGate(req) {
  if (req.user.role !== 'student') throw forbidden();
  const student = studentIdentity(db, req.user.id);
  if (!student) throw forbidden();
  if (accessState(tenantOf(req.user)).blocked) throw forbidden('Contactez votre établissement pour rétablir son accès.');
  const snapshot = studentPortalSnapshot(db, req.user.id, { today: schoolLocalDate(student.school_id) });
  if (!snapshot?.financialAccess?.allowed) throw forbidden('Accès suspendu : frais impayés. Contactez votre établissement.');
  return student;
}

// Couverture et supports d'un cours publié du niveau de l'élève (même règle que le portail).
router.get('/courses/:courseId/media/:mediaId', requireAuth, asyncHandler(async (req, res) => {
  const student = nationalResultsGate(req);
  const course = db.prepare(`SELECT id FROM courses
      WHERE id=? AND school_id=? AND status='publie' AND trim(?) <> '' AND lower(trim(level))=lower(trim(?))`)
    .get(req.params.courseId, student.school_id, student.level ?? '', student.level ?? '');
  if (!course) throw notFound('Fichier introuvable.');
  const row = mediaRow({ ownerKind: 'course', ownerId: course.id, schoolId: student.school_id, mediaId: req.params.mediaId });
  if (!row) throw notFound('Fichier introuvable.');
  sendMedia(res, row);
}));

router.get('/national-results', requireAuth, asyncHandler(async (req, res) => {
  const student = nationalResultsGate(req);
  const items = consultableNationalResultsOf(student.id, student.school_id);
  const closings = items.map((item) => item.endAt).filter(Boolean).sort();
  res.set('Cache-Control', 'private, no-store');
  res.json({
    serverNow: new Date().toISOString(),
    closesAt: closings[0] ?? null,
    items: items.map((item) => ({
      candidateId: item.candidateId,
      candidateCode: item.candidateCode,
      examName: item.examName,
      examYear: item.examYear,
      countryName: item.countryName,
      endAt: item.endAt ?? null,
      average: item.average,
      decision: item.decision,
      mention: item.mention,
      pdfUrl: `/api/student-portal/national-results/${encodeURIComponent(item.candidateId)}/pdf`,
    })),
  });
}));

router.get('/national-results/:candidateId/pdf', requireAuth, asyncHandler(async (req, res) => {
  const student = nationalResultsGate(req);
  const document = consultableResultPdfOf(req.params.candidateId, student.id, student.school_id);
  if (!document) throw notFound('Résultat introuvable ou plus consultable.');
  const match = String(document.data).match(/^data:application\/pdf;base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!match) throw notFound('Résultat introuvable ou plus consultable.');
  const buffer = Buffer.from(match[1], 'base64');
  const base = path.basename(String(document.fileName || 'resultat.pdf').replace(/[\r\n\0]/g, '')).slice(0, 140) || 'resultat.pdf';
  res.set('Cache-Control', 'private, no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Length', String(buffer.length));
  res.set('Content-Disposition', `attachment; filename="${base.replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(base)}`);
  res.send(buffer);
}));

router.get('/students/:studentId/documents', requireAuth, (req, res) => {
  if (req.user.role !== 'admin' || !req.user.schoolId) return res.status(403).json({ error: 'Accès interdit.' });
  if (accessState(tenantOf(req.user)).blocked) return res.status(403).json({ error: 'Accès indisponible pour cet établissement.' });
  const student = db.prepare(`SELECT s.id,s.school_id FROM students s JOIN tenants t ON t.id=s.school_id AND ${STUDENT_PROFILE_TENANT_SQL}
    WHERE s.id=? AND s.school_id=? AND s.student_type='etudiant'`).get(req.params.studentId, req.user.schoolId);
  if (!student) return res.status(404).json({ error: 'Étudiant introuvable.' });
  res.json({ documents: studentPortalDocuments(db, student) });
});

const documentSchema = z.object({
  title: z.string().trim().min(2).max(120),
  kind: z.enum(['inscription', 'releve', 'attestation', 'autre']).default('autre'),
  fileName: z.string().trim().min(1).max(160),
  data: z.string().min(40).max(Math.ceil(MAX_DOCUMENT_BYTES * 4 / 3) + 100),
}).strict();

function parseDocument(data) {
  const match = data.data.match(/^data:(application\/pdf|image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!match || !DOCUMENT_MIME.has(match[1])) throw badRequest('Format accepté : PDF, JPEG, PNG ou WebP.');
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length < 12 || bytes.length > MAX_DOCUMENT_BYTES) throw badRequest('Le document doit peser au plus 2 Mo.');
  const valid = match[1] === 'application/pdf' ? bytes.subarray(0, 5).toString('ascii') === '%PDF-'
    : match[1] === 'image/png' ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      : match[1] === 'image/jpeg' ? bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
        : bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP';
  if (!valid) throw badRequest('Le contenu du fichier ne correspond pas à son format déclaré.');
  const safeName = path.basename(data.fileName.replace(/[\r\n\0]/g, '')).slice(0, 140) || 'document';
  return { ...data, fileName: safeName, mime: match[1], size: bytes.length };
}

router.post('/students/:studentId/documents', requireAuth, asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin' || !req.user.schoolId) throw forbidden();
  if (accessState(tenantOf(req.user)).blocked) throw forbidden();
  const student = db.prepare(`SELECT s.id,s.school_id FROM students s JOIN tenants t ON t.id=s.school_id AND ${STUDENT_PROFILE_TENANT_SQL}
    WHERE s.id=? AND s.school_id=? AND s.student_type='etudiant' AND s.status='actif'`).get(req.params.studentId, req.user.schoolId);
  if (!student) throw notFound('Étudiant introuvable.');
  const data = parseDocument(parseBody(documentSchema, req.body));
  const count = db.prepare('SELECT COUNT(*) AS count FROM student_portal_documents WHERE student_id=? AND school_id=?').get(student.id, student.school_id).count;
  if (count >= 100) throw conflict('Maximum de 100 documents par étudiant.');
  const id = uid('sdoc');
  db.prepare(`INSERT INTO student_portal_documents(id,student_id,school_id,title,kind,file_name,mime,size,data,created_by,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(id, student.id, student.school_id, data.title, data.kind, data.fileName,
    data.mime, data.size, data.data, req.user.id, now());
  markDirty();
  res.status(201).json({ document: { id, title: data.title, kind: data.kind, fileName: data.fileName, mime: data.mime, size: data.size } });
}));

router.delete('/students/:studentId/documents/:documentId', requireAuth, asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin' || !req.user.schoolId) throw forbidden();
  if (accessState(tenantOf(req.user)).blocked) throw forbidden();
  const student = db.prepare(`SELECT s.id FROM students s JOIN tenants t ON t.id=s.school_id AND ${STUDENT_PROFILE_TENANT_SQL}
    WHERE s.id=? AND s.school_id=? AND s.student_type='etudiant'`).get(req.params.studentId, req.user.schoolId);
  if (!student) throw notFound('Étudiant introuvable.');
  const result = db.prepare('DELETE FROM student_portal_documents WHERE id=? AND student_id=? AND school_id=?')
    .run(req.params.documentId, req.params.studentId, req.user.schoolId);
  if (!result.changes) throw notFound('Document introuvable.');
  markDirty();
  res.json({ ok: true });
}));

export default router;
