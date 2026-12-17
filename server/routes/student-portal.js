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
import { STUDENT_PROFILE_TENANT_SQL, supportsStudentProfiles } from '../institution-types.js';

const router = Router();
const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;
const DOCUMENT_MIME = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);
router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  if (!studentPortalEnabled()) return res.status(404).json({ error: 'Indisponible.' });
  next();
});

router.get('/status', requireAuth, (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Accès interdit.' });
  const tenant = tenantOf(req.user);
  res.json({ enabled: Boolean(tenant && supportsStudentProfiles(tenant) && !accessState(tenant).blocked) });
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
  const snapshot = studentPortalSnapshot(db, req.user.id);
  if (!snapshot) throw forbidden();
  res.json(snapshot);
}));

router.get('/documents/:id', requireAuth, asyncHandler(async (req, res) => {
  if (req.user.role !== 'student') throw forbidden();
  const student = studentIdentity(db, req.user.id);
  if (!student) throw forbidden();
  if (accessState(tenantOf(req.user)).blocked) throw forbidden('Contactez votre établissement pour rétablir son accès.');
  const document = db.prepare(`SELECT id,title,file_name AS fileName,mime,data FROM student_portal_documents
    WHERE id=? AND student_id=? AND school_id=?`).get(req.params.id, student.id, student.school_id);
  if (!document) throw notFound('Document introuvable.');
  const match = String(document.data).match(/^data:(application\/pdf|image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!match) throw notFound('Document introuvable.');
  const buffer = Buffer.from(match[2], 'base64');
  const base = path.basename(String(document.fileName || 'document').replace(/[\r\n\0]/g, '')).slice(0, 140) || 'document';
  res.set('Content-Type', match[1]);
  res.set('Content-Length', String(buffer.length));
  res.set('Content-Disposition', `attachment; filename="document"; filename*=UTF-8''${encodeURIComponent(base)}`);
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
