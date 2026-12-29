import path from 'node:path';
import { publicAppUrl } from '../env.js';
import { Router } from 'express';
import { z } from 'zod';
import { all, db, get, now, run, uid } from '../db.js';
import { requireAuth } from '../auth.js';
import { studentIdentity } from '../studentPortal.js';
import { asyncHandler, badRequest, conflict, forbidden, notFound, parseBody, schoolIdOf } from '../helpers.js';
import { accessState, tenantOf } from '../platform.js';
import { isModuleEnabled } from '../modules.js';
import { settingsOf } from '../finance.js';
import { familyPaymentQuote, feeOperatorsFor } from '../monerailsFees.js';
import { decimalsOf, fromMinor, toMinor } from '../money.js';
import { collectionTarget } from '../paymentNetwork.js';
import { cdfPerUsdRate } from '../fxRate.js';
import {
  convertMajor, newOptReference, optgatewayCollectionOptions, refreshOptgatewayIntent, startOptgatewayCollection,
} from '../optgatewayPayments.js';
import { intentReference, monerailsConfig, publicMonerailsCheckoutUrl } from '../momo.js';
import { startSchoolCheckout } from '../collections.js';
import { createReceiptVerificationToken } from '../receiptVerification.js';
import { recordAudit } from '../audit.js';
import {
  RESOURCE_PURCHASE_KIND, confirmResourcePurchase, failResourcePurchase,
  issueResourceDownloadToken, reconcileResourcePurchase, resourceDownloadRecordByToken,
  resourceIntentPayload, sendResourcePurchaseEmail,
} from '../resourceShop.js';

const router = Router();
const emailRouter = Router();
const MAX_RESOURCE_BYTES = 2 * 1024 * 1024;
const RESOURCE_MIMES = new Map([
  ['application/pdf', 'pdf'],
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx'],
]);
const LEVEL_KINDS = ['tous', 'classe', 'cycle', 'filiere', 'niveau', 'semestre', 'autre'];

const schoolOf = (req) => schoolIdOf(req.user);
const normalize = (value) => String(value ?? '').trim().toLocaleLowerCase('fr');

router.use(requireAuth, (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  const schoolId = schoolOf(req);
  if (!schoolId) return res.status(403).json({ error: "Votre compte n'est rattaché à aucun établissement." });
  if (accessState(tenantOf(req.user)).blocked) {
    return res.status(402).json({ error: "L'accès de votre établissement est suspendu ou arrivé à échéance.", code: 'ABONNEMENT_REQUIS' });
  }
  next();
});

function requireAdmin(req) {
  if (req.user.role !== 'admin') throw forbidden('Seule la direction peut gérer la boutique.');
}

function requireBuyer(req) {
  if (!['parent', 'student'].includes(req.user.role)) throw forbidden('La boutique est réservée aux comptes parents et élèves/étudiants.');
  if (req.user.role === 'student') {
    const identity = studentIdentity(db, req.user.id);
    if (!identity || identity.student_type !== 'etudiant') {
      throw forbidden('Les achats de ressources des élèves restent gérés depuis le compte parent.');
    }
  }
}

function schoolTenant(schoolId) {
  const tenant = get('SELECT * FROM tenants WHERE id=?', schoolId);
  if (!tenant) throw forbidden("Établissement introuvable.");
  return tenant;
}

function requireShopEnabled(req) {
  if (!isModuleEnabled(schoolTenant(schoolOf(req)), 'boutique_ressources')) {
    throw forbidden('La boutique de ressources est désactivée pour cet établissement par la super-administration.');
  }
}

function studentProfile(studentId, schoolId) {
  return get(`SELECT s.id,s.school_id,s.first_name,s.last_name,s.student_type,s.status,
      s.class_id,s.program_id,s.academic_level,
      c.name AS class_name,c.level AS class_level,
      p.name AS program_name,p.degree AS program_degree,
      COALESCE(NULLIF(trim(c.level),''),NULLIF(trim(s.academic_level),'')) AS level
    FROM students s
    LEFT JOIN classes c ON c.id=s.class_id AND c.school_id=s.school_id
    LEFT JOIN programs p ON p.id=s.program_id AND p.school_id=s.school_id
    WHERE s.id=? AND s.school_id=? AND s.status='actif'`, studentId, schoolId);
}

function studentForBuyer(req, requestedStudentId = null) {
  const schoolId = schoolOf(req);
  if (req.user.role === 'student') {
    if (requestedStudentId) throw badRequest('Un compte étudiant ne peut acheter que pour son propre espace.');
    const identity = studentIdentity(db, req.user.id);
    if (!identity || identity.school_id !== schoolId) throw forbidden('Profil étudiant introuvable ou inactif.');
    const student = studentProfile(identity.id, schoolId);
    if (!student) throw forbidden('Profil étudiant introuvable ou inactif.');
    return student;
  }
  if (req.user.role === 'parent') {
    if (!requestedStudentId) throw badRequest('Sélectionnez l’élève ou l’étudiant concerné.');
    const student = get(`SELECT s.id FROM students s
      WHERE s.id=? AND s.school_id=? AND s.guardian_user_id=? AND s.status='actif'`,
    requestedStudentId, schoolId, req.user.id);
    if (!student) throw notFound('Élève ou étudiant introuvable dans les comptes liés à cette famille.');
    return studentProfile(student.id, schoolId);
  }
  throw forbidden();
}

function resourceLevels(resourceId, schoolId) {
  return all(`SELECT l.id,l.name,l.kind,l.class_id AS classId,l.program_id AS programId,
      l.match_value AS matchValue,c.name AS className,p.name AS programName
    FROM learning_resource_levels x
    JOIN resource_levels l ON l.id=x.level_id AND l.school_id=x.school_id
    LEFT JOIN classes c ON c.id=l.class_id AND c.school_id=l.school_id
    LEFT JOIN programs p ON p.id=l.program_id AND p.school_id=l.school_id
    WHERE x.resource_id=? AND x.school_id=? ORDER BY l.name COLLATE NOCASE`, resourceId, schoolId);
}

function levelMatches(level, student) {
  if (level.kind === 'tous') return true;
  if (level.kind === 'classe' && level.classId && level.classId === student.class_id) return true;
  if (level.kind === 'filiere' && level.programId && level.programId === student.program_id) return true;
  const target = normalize(level.matchValue || level.name);
  if (!target) return false;
  const classValues = [student.class_name, student.class_level, student.level, student.academic_level];
  const academicValues = [...classValues, student.program_name, student.program_degree];
  if (level.kind === 'classe') return classValues.some((value) => normalize(value) === target);
  if (level.kind === 'filiere') return normalize(student.program_name) === target;
  // Les cycles, niveaux, semestres et libellés personnalisés se rapprochent du
  // niveau inscrit sur la fiche élève/étudiant ou de sa classe/filière.
  return academicValues.some((value) => normalize(value) === target);
}

function validAudienceIds(levelIds, schoolId) {
  if (!Array.isArray(levelIds) || !levelIds.length) throw badRequest('Choisissez au moins une cible : niveau, classe, filière ou tous les niveaux.');
  const unique = [...new Set(levelIds.map(String))];
  if (unique.length !== levelIds.length) throw badRequest('Une même cible ne peut pas être répétée.');
  const found = all(`SELECT id FROM resource_levels WHERE school_id=? AND id IN (${unique.map(() => '?').join(',')})`, schoolId, ...unique);
  if (found.length !== unique.length) throw badRequest('Une cible est introuvable ou appartient à un autre établissement.');
  return unique;
}

function levelPublic(row) {
  return {
    id: row.id, name: row.name, kind: row.kind,
    classId: row.classId ?? row.class_id ?? null,
    programId: row.programId ?? row.program_id ?? null,
    matchValue: row.matchValue ?? row.match_value ?? null,
    className: row.className ?? row.class_name ?? null,
    programName: row.programName ?? row.program_name ?? null,
  };
}

function publicResource(row, schoolId, buyerUserId = null) {
  const targets = resourceLevels(row.id, schoolId).map(levelPublic);
  let purchase = null;
  if (buyerUserId) {
    const item = get(`SELECT id,reference,status,operator,created_at AS createdAt,confirmed_at AS confirmedAt
      FROM resource_purchases WHERE school_id=? AND resource_id=? AND buyer_user_id=?
        AND status IN ('en_attente','paye') ORDER BY created_at DESC LIMIT 1`, schoolId, row.id, buyerUserId);
    if (item) {
      const intent = get('SELECT payload FROM payment_intents WHERE school_id=? AND reference=?', schoolId, item.reference);
      purchase = {
        id: item.id, reference: item.reference, status: item.status, operator: item.operator,
        createdAt: item.createdAt, confirmedAt: item.confirmedAt,
        checkoutUrl: item.status === 'en_attente'
          ? publicMonerailsCheckoutUrl(resourceIntentPayload(intent).checkoutUrl) : null,
      };
    }
  }
  return {
    id: row.id, title: row.title, description: row.description,
    fileName: row.file_name, mime: row.mime, size: Number(row.file_size) || 0,
    priceMinor: Number(row.price_minor) || 0, currency: row.currency,
    status: row.status, targets, purchase,
    salesCount: Number(row.sales_count) || 0,
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

function fileData(dataUrl, fileName) {
  const match = typeof dataUrl === 'string'
    ? dataUrl.match(/^data:([^;,]+);base64,([A-Za-z0-9+/]+={0,2})$/) : null;
  if (!match || !RESOURCE_MIMES.has(match[1])) {
    throw badRequest('Format accepté : PDF, image JPEG/PNG/WebP, document Word, PowerPoint ou Excel.');
  }
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length < 12 || bytes.length > MAX_RESOURCE_BYTES) {
    throw badRequest('Le document doit peser entre 12 octets et 2 Mo.');
  }
  const mime = match[1];
  const valid = mime === 'application/pdf' ? bytes.subarray(0, 5).toString('ascii') === '%PDF-'
    : mime === 'image/png' ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      : mime === 'image/jpeg' ? bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
        : mime === 'image/webp' ? bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP'
          : bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  if (!valid) throw badRequest('Le contenu du fichier ne correspond pas à son format déclaré.');
  const safeName = path.basename(String(fileName ?? '').replace(/[\r\n\0]/g, '')).slice(0, 140) || `document.${RESOURCE_MIMES.get(mime)}`;
  return { mime, bytes, data: `data:${mime};base64,${bytes.toString('base64')}`, fileName: safeName };
}

function storedFile(resource) {
  if (!resource) return null;
  const match = String(resource.file_data ?? '').match(/^data:([^;,]+);base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!match || match[1] !== resource.mime || !RESOURCE_MIMES.has(match[1])) return null;
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length < 12 || bytes.length > MAX_RESOURCE_BYTES) return null;
  return bytes;
}

function sendDocument(res, resource) {
  const bytes = storedFile(resource);
  if (!bytes) throw notFound('Document introuvable.');
  const fileName = path.basename(String(resource.file_name || 'document').replace(/[\r\n\0]/g, '')).slice(0, 140) || 'document';
  res.set('Cache-Control', 'private, no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Content-Security-Policy', "default-src 'none'; sandbox");
  res.set('Content-Type', resource.mime);
  res.set('Content-Length', String(bytes.length));
  res.set('Content-Disposition', `attachment; filename="document"; filename*=UTF-8''${encodeURIComponent(fileName)}`);
  res.send(bytes);
}

function targetAvailable(tenant) {
  const target = collectionTarget(tenant);
  if (!target.ok) throw badRequest(target.reason);
  if (target.provider.adapter !== 'monerails') throw badRequest('Pour la RDC, les encaissements en ligne passent par OPT Gateway : utilisez le paiement OPT Gateway.');
  return target;
}

function ensureOnlineCollection(schoolId) {
  if (!settingsOf(schoolId).onlineCollection) {
    throw badRequest("L'établissement n'a pas activé le paiement en ligne.");
  }
}

function checkoutReferenceUrl(purchase, reference) {
  const base = publicAppUrl();
  const pathPrefix = purchase.buyer_role === 'student' ? '/espace-etudiant?section=boutique' : '/app/ressources';
  return `${base}${pathPrefix}${pathPrefix.includes('?') ? '&' : '?'}paiement=retour&ref=${encodeURIComponent(reference)}`;
}

async function checkoutForPurchase({ req, purchase, tenant, quote = null }) {
  const schoolId = purchase.school_id;
  const resource = get('SELECT title FROM learning_resources WHERE id=? AND school_id=?', purchase.resource_id, schoolId);
  const metadata = {
    resourcePurchaseId: purchase.id,
    resourceId: purchase.resource_id,
    principalMinor: Number(purchase.amount_minor),
    operator: purchase.operator,
    country: String(tenant.country_code ?? '').toUpperCase(),
  };
  const result = await startSchoolCheckout({
    tenant,
    amountMinor: Number(purchase.charged_minor),
    currency: purchase.currency,
    title: `Document pédagogique — ${tenant.name}`,
    description: `${resource?.title ?? 'Document pédagogique'} · achat à l’unité`,
    kind: RESOURCE_PURCHASE_KIND,
    metadata,
    // Keep purchase details only in the server-side intent: this checkout omits
    // provider metadata and correlates signed events by client reference/session ID.
    includeProviderMetadata: false,
    successUrl: checkoutReferenceUrl(purchase, purchase.reference),
    cancelUrl: checkoutReferenceUrl(purchase, purchase.reference),
    reference: purchase.reference,
    operator: purchase.operator,
    quote,
  });
  const intent = get('SELECT * FROM payment_intents WHERE school_id=? AND reference=?', schoolId, purchase.reference);
  if (result.ok && result.alreadyPaid && intent) {
    await confirmResourcePurchase(intent, result.session ?? null);
  }
  if (!result.ok && (result.definitive || !result.uncertain)) {
    if (intent) failResourcePurchase(intent, { status: 'checkout_creation_failed', failure_message: result.error });
  }
  const updated = get('SELECT * FROM resource_purchases WHERE id=? AND school_id=?', purchase.id, schoolId) ?? purchase;
  return {
    ok: result.ok,
    uncertain: result.uncertain === true,
    error: result.error ?? null,
    purchase: {
      id: updated.id, reference: updated.reference, status: updated.status,
      amountMinor: Number(updated.amount_minor), chargedMinor: Number(updated.charged_minor), currency: updated.currency,
      checkoutUrl: publicMonerailsCheckoutUrl(result.url), operator: updated.operator,
    },
  };
}

function purchaseQuote({ resource, tenant, operator }) {
  const quote = familyPaymentQuote({
    principalMinor: Number(resource.price_minor),
    country: String(tenant.country_code ?? '').toUpperCase(),
    currency: String(resource.currency ?? tenant.currency ?? 'XAF').toUpperCase(),
    operator,
  });
  if (!quote) {
    throw badRequest(`Aucun tarif Monerails vérifié pour ${tenant.country_code || 'ce pays'} / ${operator || 'cet opérateur'}. Le paiement en ligne reste indisponible.`);
  }
  return quote;
}

function requireAudience(resource, schoolId, student) {
  const targets = resourceLevels(resource.id, schoolId);
  if (!targets.some((level) => levelMatches(level, student))) {
    // Ne pas révéler qu'un document ciblant un autre niveau existe.
    throw notFound('Ressource introuvable pour ce niveau.');
  }
  return targets;
}

router.get('/context', asyncHandler(async (req, res) => {
  const schoolId = schoolOf(req);
  const tenant = schoolTenant(schoolId);
  const options = feeOperatorsFor(tenant.country_code, tenant.currency);
  const collection = collectionTarget(tenant);
  const optgateway = optgatewayCollectionOptions(tenant);
  const context = {
    role: req.user.role,
    buyerName: req.user.name,
    shopEnabled: isModuleEnabled(tenant, 'boutique_ressources'),
    school: { id: tenant.id, name: tenant.name, kind: tenant.kind, institutionType: tenant.institution_type },
    currency: String(tenant.currency ?? 'XAF').toUpperCase(),
    decimals: decimalsOf(tenant.currency),
    country: String(tenant.country_code ?? '').toUpperCase(),
    onlineCollection: settingsOf(schoolId).onlineCollection,
    optgateway,
    paymentReady: optgateway.available || (collection.ok && collection.provider.adapter === 'monerails'),
    paymentReason: optgateway.available ? null : (collection.ok && collection.provider.adapter !== 'monerails' ? 'Pour la RDC, les encaissements en ligne passent par OPT Gateway : la passerelle doit être activée et configurée.' : (collection.ok ? null : collection.reason)),
    operators: options,
  };
  if (req.user.role === 'admin') {
    context.classes = all(`SELECT id,name,level FROM classes WHERE school_id=? ORDER BY name COLLATE NOCASE`, schoolId);
    context.programs = all(`SELECT id,name,code,degree FROM programs WHERE school_id=? ORDER BY name COLLATE NOCASE`, schoolId);
  } else if (req.user.role === 'parent') {
    const rows = all(`SELECT s.id,s.first_name,s.last_name,s.student_type,s.class_id,s.program_id,
        s.academic_level,c.name AS class_name,c.level AS class_level,p.name AS program_name,
        COALESCE(NULLIF(trim(c.level),''),NULLIF(trim(s.academic_level),'')) AS level
      FROM students s
      LEFT JOIN classes c ON c.id=s.class_id AND c.school_id=s.school_id
      LEFT JOIN programs p ON p.id=s.program_id AND p.school_id=s.school_id
      WHERE s.school_id=? AND s.guardian_user_id=? AND s.status='actif'
      ORDER BY s.last_name COLLATE NOCASE,s.first_name COLLATE NOCASE`, schoolId, req.user.id);
    context.students = rows.map((student) => ({
      id: student.id, name: `${student.first_name} ${student.last_name}`.trim(),
      studentType: student.student_type, className: student.class_name,
      programName: student.program_name, level: student.level ?? student.academic_level ?? null,
    }));
  } else if (req.user.role === 'student') {
    requireBuyer(req);
    const identity = studentIdentity(db, req.user.id);
    if (!identity || identity.school_id !== schoolId) throw forbidden('Profil étudiant introuvable ou inactif.');
    const student = studentProfile(identity.id, schoolId);
    if (!student) throw forbidden('Profil étudiant introuvable ou inactif.');
    context.student = {
      id: student.id, name: `${student.first_name} ${student.last_name}`.trim(),
      studentType: student.student_type, className: student.class_name,
      programName: student.program_name, level: student.level ?? student.academic_level ?? null,
    };
  } else {
    throw forbidden();
  }
  res.json(context);
}));

router.get('/levels', asyncHandler(async (req, res) => {
  requireAdmin(req);
  const schoolId = schoolOf(req);
  const items = all(`SELECT l.id,l.name,l.kind,l.class_id AS classId,l.program_id AS programId,
      l.match_value AS matchValue,l.created_at AS createdAt,
      c.name AS className,p.name AS programName
    FROM resource_levels l
    LEFT JOIN classes c ON c.id=l.class_id AND c.school_id=l.school_id
    LEFT JOIN programs p ON p.id=l.program_id AND p.school_id=l.school_id
    WHERE l.school_id=? ORDER BY l.name COLLATE NOCASE`, schoolId).map(levelPublic);
  res.json({ items });
}));

const levelSchema = z.object({
  name: z.string().trim().min(2).max(80),
  kind: z.enum(LEVEL_KINDS),
  classId: z.string().trim().min(1).max(100).nullable().optional(),
  programId: z.string().trim().min(1).max(100).nullable().optional(),
  matchValue: z.string().trim().max(100).nullable().optional(),
}).strict();

router.post('/levels', asyncHandler(async (req, res) => {
  requireAdmin(req);
  const data = parseBody(levelSchema, req.body);
  const schoolId = schoolOf(req);
  let classId = data.classId ?? null;
  let programId = data.programId ?? null;
  let matchValue = data.matchValue?.trim() || data.name;
  if (data.kind === 'tous') {
    classId = null; programId = null; matchValue = null;
  } else if (data.kind === 'classe') {
    if (programId) throw badRequest('Une cible de classe ne peut pas viser une filière.');
    if (classId && !get('SELECT id FROM classes WHERE id=? AND school_id=?', classId, schoolId)) throw badRequest('Classe introuvable.');
  } else if (data.kind === 'filiere') {
    if (classId) throw badRequest('Une cible de filière ne peut pas viser une classe.');
    if (programId && !get('SELECT id FROM programs WHERE id=? AND school_id=?', programId, schoolId)) throw badRequest('Filière introuvable.');
  } else if (classId || programId) {
    throw badRequest('Choisissez « Classe » ou « Filière » pour associer directement une structure existante.');
  }
  if (get('SELECT id FROM resource_levels WHERE school_id=? AND name=? COLLATE NOCASE', schoolId, data.name)) {
    throw conflict('Ce niveau ou cette cible existe déjà dans la boutique.');
  }
  const id = uid('rvl');
  const timestamp = now();
  run(`INSERT INTO resource_levels(id,school_id,name,kind,class_id,program_id,match_value,created_by,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)`, id, schoolId, data.name.trim(), data.kind, classId, programId,
  matchValue, req.user.id, timestamp, timestamp);
  const after = levelPublic(get(`SELECT l.id,l.name,l.kind,l.class_id AS classId,l.program_id AS programId,
      l.match_value AS matchValue,c.name AS className,p.name AS programName FROM resource_levels l
      LEFT JOIN classes c ON c.id=l.class_id AND c.school_id=l.school_id
      LEFT JOIN programs p ON p.id=l.program_id AND p.school_id=l.school_id WHERE l.id=? AND l.school_id=?`, id, schoolId));
  recordAudit({ req, action: 'boutique.cible_creee', entity: 'resource_level', entityId: id, after });
  res.status(201).json({ level: after });
}));

router.delete('/levels/:id', asyncHandler(async (req, res) => {
  requireAdmin(req);
  const schoolId = schoolOf(req);
  const level = get('SELECT * FROM resource_levels WHERE id=? AND school_id=?', req.params.id, schoolId);
  if (!level) throw notFound('Cible introuvable.');
  const used = Number(get('SELECT COUNT(*) AS count FROM learning_resource_levels WHERE level_id=? AND school_id=?',
    level.id, schoolId)?.count) || 0;
  if (used) throw conflict('Cette cible est utilisée par une ou plusieurs ressources. Retirez-la d’abord de ces ressources.');
  run('DELETE FROM resource_levels WHERE id=? AND school_id=?', level.id, schoolId);
  recordAudit({ req, action: 'boutique.cible_supprimee', entity: 'resource_level', entityId: level.id, before: { name: level.name, kind: level.kind } });
  res.json({ ok: true });
}));

const resourceCreateSchema = z.object({
  title: z.string().trim().min(2).max(120),
  description: z.string().trim().max(1000).nullable().optional(),
  fileName: z.string().trim().min(1).max(160),
  data: z.string().min(40).max(Math.ceil(MAX_RESOURCE_BYTES * 4 / 3) + 120),
  priceMinor: z.number().int().min(1).max(100_000_000),
  levelIds: z.array(z.string().min(1).max(100)).min(1).max(100),
  status: z.enum(['brouillon','publie','archive']).default('publie'),
}).strict();

function addResourceTargets(resourceId, schoolId, levelIds) {
  for (const levelId of levelIds) {
    run('INSERT INTO learning_resource_levels(school_id,resource_id,level_id) VALUES(?,?,?)', schoolId, resourceId, levelId);
  }
}

router.post('/resources', asyncHandler(async (req, res) => {
  requireAdmin(req);
  const data = parseBody(resourceCreateSchema, req.body);
  const schoolId = schoolOf(req);
  const tenant = schoolTenant(schoolId);
  const levels = validAudienceIds(data.levelIds, schoolId);
  const document = fileData(data.data, data.fileName);
  const id = uid('res');
  const timestamp = now();
  db.exec('BEGIN IMMEDIATE');
  try {
    run(`INSERT INTO learning_resources(id,school_id,title,description,file_name,mime,file_size,file_data,
        price_minor,currency,status,created_by,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, schoolId, data.title.trim(), data.description?.trim() || null,
    document.fileName, document.mime, document.bytes.length, document.data, data.priceMinor,
    String(tenant.currency ?? 'XAF').toUpperCase(), data.status, req.user.id, timestamp, timestamp);
    addResourceTargets(id, schoolId, levels);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* déjà annulée */ }
    throw error;
  }
  const row = get(`SELECT r.*,(SELECT COUNT(*) FROM resource_purchases p WHERE p.resource_id=r.id AND p.status='paye') AS sales_count
    FROM learning_resources r WHERE r.id=? AND r.school_id=?`, id, schoolId);
  const item = publicResource(row, schoolId);
  recordAudit({ req, action: 'boutique.ressource_creee', entity: 'learning_resource', entityId: id,
    after: { title: item.title, priceMinor: item.priceMinor, status: item.status, targets: item.targets.map(({ id: levelId }) => levelId) } });
  res.status(201).json({ resource: item });
}));

const resourcePatchSchema = z.object({
  title: z.string().trim().min(2).max(120).optional(),
  description: z.string().trim().max(1000).nullable().optional(),
  fileName: z.string().trim().min(1).max(160).optional(),
  data: z.string().min(40).max(Math.ceil(MAX_RESOURCE_BYTES * 4 / 3) + 120).optional(),
  priceMinor: z.number().int().min(1).max(100_000_000).optional(),
  levelIds: z.array(z.string().min(1).max(100)).min(1).max(100).optional(),
  status: z.enum(['brouillon','publie','archive']).optional(),
}).strict();

router.patch('/resources/:id', asyncHandler(async (req, res) => {
  requireAdmin(req);
  const data = parseBody(resourcePatchSchema, req.body);
  const schoolId = schoolOf(req);
  const before = get('SELECT * FROM learning_resources WHERE id=? AND school_id=?', req.params.id, schoolId);
  if (!before) throw notFound('Ressource introuvable.');
  const fields = [];
  const params = [];
  const map = { title: 'title', description: 'description', priceMinor: 'price_minor', status: 'status' };
  for (const [key, column] of Object.entries(map)) {
    if (data[key] !== undefined) {
      fields.push(`${column}=?`);
      params.push(key === 'title' ? data[key].trim() : key === 'description' ? (data[key]?.trim() || null) : data[key]);
    }
  }
  let document = null;
  if (data.data !== undefined || data.fileName !== undefined) {
    if (data.data === undefined || data.fileName === undefined) throw badRequest('Le nom et le fichier doivent être envoyés ensemble.');
    document = fileData(data.data, data.fileName);
    fields.push('file_name=?','mime=?','file_size=?','file_data=?');
    params.push(document.fileName, document.mime, document.bytes.length, document.data);
  }
  if (data.levelIds !== undefined) {
    const levelIds = validAudienceIds(data.levelIds, schoolId);
    db.exec('BEGIN IMMEDIATE');
    try {
      run('DELETE FROM learning_resource_levels WHERE resource_id=? AND school_id=?', before.id, schoolId);
      addResourceTargets(before.id, schoolId, levelIds);
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* déjà annulée */ }
      throw error;
    }
  }
  if (fields.length || data.levelIds !== undefined) {
    if (!fields.length) fields.push('updated_at=?');
    else fields.push('updated_at=?');
    params.push(now(), before.id, schoolId);
    run(`UPDATE learning_resources SET ${fields.join(',')} WHERE id=? AND school_id=?`, ...params);
  } else {
    throw badRequest('Aucune modification fournie.');
  }
  const row = get(`SELECT r.*,(SELECT COUNT(*) FROM resource_purchases p WHERE p.resource_id=r.id AND p.status='paye') AS sales_count
    FROM learning_resources r WHERE r.id=? AND r.school_id=?`, before.id, schoolId);
  const item = publicResource(row, schoolId);
  recordAudit({ req, action: 'boutique.ressource_modifiee', entity: 'learning_resource', entityId: before.id,
    before: { title: before.title, priceMinor: before.price_minor, status: before.status },
    after: { title: item.title, priceMinor: item.priceMinor, status: item.status, targets: item.targets.map(({ id }) => id) } });
  res.json({ resource: item });
}));

router.get('/resources', asyncHandler(async (req, res) => {
  const schoolId = schoolOf(req);
  const isAdmin = req.user.role === 'admin';
  let student = null;
  if (!isAdmin) {
    requireBuyer(req);
    requireShopEnabled(req);
    student = studentForBuyer(req, req.user.role === 'parent' ? String(req.query.studentId ?? '') : null);
  }
  const statusFilter = isAdmin ? '' : " AND r.status='publie'";
  const rows = all(`SELECT r.*,(SELECT COUNT(*) FROM resource_purchases p WHERE p.resource_id=r.id AND p.status='paye') AS sales_count
    FROM learning_resources r WHERE r.school_id=?${statusFilter} ORDER BY r.updated_at DESC LIMIT 300`, schoolId);
  const items = rows.map((row) => publicResource(row, schoolId, isAdmin ? null : req.user.id))
    .filter((item) => isAdmin || item.targets.some((target) => levelMatches(target, student)));
  res.json({ items });
}));

/* ----------- RDC : achat de document par OPT Gateway (carte ou mobile money) ----------- */

const optgatewayPurchaseSchema = z.object({
  studentId: z.string().trim().min(1).max(100).optional(),
  method: z.enum(['card', 'mobile_money']),
  currency: z.enum(['USD', 'CDF']).optional(),
  phone: z.string().trim().max(40).nullable().optional(),
}).strict();

/** Prix du document dans la devise d'encaissement (USD ou CDF pour la carte, CDF pour le mobile money). */
function optgatewayPriceFor(resource, tenant, method, currency) {
  const base = String(resource.currency || tenant.currency || 'CDF').toUpperCase();
  const target = method === 'mobile_money' ? 'CDF' : String(currency || 'USD').toUpperCase();
  const major = convertMajor(fromMinor(Number(resource.price_minor), base), base, target);
  return { currency: target, amountMajor: major, amountMinor: toMinor(major, target) };
}

function requireOptgatewayRdc(tenant) {
  const options = optgatewayCollectionOptions(tenant);
  if (!options.available) {
    throw badRequest('Pour la RDC, les achats de documents se règlent par OPT Gateway : la passerelle doit être activée et configurée.');
  }
  return options;
}

router.get('/resources/:id/optgateway-quote', asyncHandler(async (req, res) => {
  requireBuyer(req);
  requireShopEnabled(req);
  const schoolId = schoolOf(req);
  const student = studentForBuyer(req, req.user.role === 'parent' ? String(req.query.studentId ?? '') : null);
  const resource = get("SELECT * FROM learning_resources WHERE id=? AND school_id=? AND status='publie'", req.params.id, schoolId);
  if (!resource) throw notFound('Ressource introuvable.');
  requireAudience(resource, schoolId, student);
  const tenant = schoolTenant(schoolId);
  ensureOnlineCollection(schoolId);
  const options = requireOptgatewayRdc(tenant);
  const rate = cdfPerUsdRate();
  res.json({
    options: { ...options, usd: Boolean(rate) },
    rate: rate ? { cdfPerUsd: rate.cdfPerUsd, setAt: rate.setAt } : null,
    prices: {
      USD: rate ? optgatewayPriceFor(resource, tenant, 'card', 'USD').amountMajor : null,
      CDF: optgatewayPriceFor(resource, tenant, 'mobile_money', null).amountMajor,
    },
  });
}));

router.post('/resources/:id/purchase-optgateway', asyncHandler(async (req, res) => {
  requireBuyer(req);
  requireShopEnabled(req);
  const data = parseBody(optgatewayPurchaseSchema, req.body);
  const schoolId = schoolOf(req);
  const student = studentForBuyer(req, data.studentId ?? null);
  const resource = get("SELECT * FROM learning_resources WHERE id=? AND school_id=? AND status='publie'", req.params.id, schoolId);
  if (!resource) throw notFound('Ressource introuvable.');
  requireAudience(resource, schoolId, student);
  const tenant = schoolTenant(schoolId);
  ensureOnlineCollection(schoolId);
  const options = requireOptgatewayRdc(tenant);
  if (data.method === 'card' && !options.card) throw badRequest('Le paiement par carte OPT Gateway n’est pas activé pour votre pays.');
  if (data.method === 'mobile_money' && !options.mobileMoney) throw badRequest('Le mobile money OPT Gateway n’est pas activé pour votre pays.');
  if (data.method === 'card' && !data.currency) throw badRequest('Choisissez la devise de la carte (USD ou CDF).');
  if (data.method === 'mobile_money' && !data.phone) throw badRequest('Numéro Mobile Money requis.');
  if (get("SELECT id FROM resource_purchases WHERE school_id=? AND resource_id=? AND buyer_user_id=? AND status='paye'",
    schoolId, resource.id, req.user.id)) throw conflict('Ce compte a déjà acheté cette ressource.');
  if (get("SELECT id FROM resource_purchases WHERE school_id=? AND resource_id=? AND buyer_user_id=? AND status='en_attente'",
    schoolId, resource.id, req.user.id)) throw conflict('Un achat de ce document est déjà en attente. Vérifiez-le avant de recommencer.');

  const price = optgatewayPriceFor(resource, tenant, data.method, data.currency);
  const reference = newOptReference();
  const id = uid('rpu');
  const timestamp = now();
  run(`INSERT INTO resource_purchases(id,reference,school_id,resource_id,buyer_user_id,buyer_role,target_student_id,
      operator,amount_minor,charged_minor,currency,status,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,'en_attente',?,?)`,
  id, reference, schoolId, resource.id, req.user.id, req.user.role, student.id, 'OPT',
  price.amountMinor, price.amountMinor, price.currency, timestamp, timestamp);
  const purchase = get('SELECT * FROM resource_purchases WHERE id=?', id);
  let started;
  try {
    started = await startOptgatewayCollection({
      tenant, reference, amountMinor: price.amountMinor, currency: price.currency, method: data.method,
      phone: data.method === 'mobile_money' ? data.phone : null,
      description: `Document pédagogique — ${resource.title}`.slice(0, 200),
      payload: { kind: RESOURCE_PURCHASE_KIND, resourcePurchaseId: id, principalMinor: price.amountMinor },
      returnUrlFor: (ref) => checkoutReferenceUrl(purchase, ref),
    });
  } catch (error) {
    run("UPDATE resource_purchases SET status='echec', updated_at=? WHERE id=? AND status='en_attente'", now(), id);
    if (error.status && error.status < 500) throw badRequest(error.message);
    throw error;
  }
  res.status(201).json({
    ok: true, purchaseId: id, reference, method: data.method, currency: price.currency,
    amount: price.amountMajor, url: started.url, waiting: started.waiting,
  });
}));

router.get('/resources/:id/quote', asyncHandler(async (req, res) => {
  requireBuyer(req);
  requireShopEnabled(req);
  const schoolId = schoolOf(req);
  const student = studentForBuyer(req, req.user.role === 'parent' ? String(req.query.studentId ?? '') : null);
  const resource = get("SELECT * FROM learning_resources WHERE id=? AND school_id=? AND status='publie'", req.params.id, schoolId);
  if (!resource) throw notFound('Ressource introuvable.');
  requireAudience(resource, schoolId, student);
  if (get("SELECT id FROM resource_purchases WHERE school_id=? AND resource_id=? AND buyer_user_id=? AND status='paye'",
    schoolId, resource.id, req.user.id)) throw conflict('Ce compte a déjà acheté cette ressource.');
  const operator = String(req.query.operator ?? '').toUpperCase();
  const tenant = schoolTenant(schoolId);
  ensureOnlineCollection(schoolId);
  targetAvailable(tenant);
  const quote = purchaseQuote({ resource, tenant, operator });
  res.json({ quote });
}));

const purchaseSchema = z.object({
  studentId: z.string().trim().min(1).max(100).optional(),
  operator: z.string().trim().min(2).max(32),
}).strict();

router.post('/resources/:id/purchase', asyncHandler(async (req, res) => {
  requireBuyer(req);
  requireShopEnabled(req);
  const data = parseBody(purchaseSchema, req.body);
  const schoolId = schoolOf(req);
  const student = studentForBuyer(req, data.studentId ?? null);
  const resource = get("SELECT * FROM learning_resources WHERE id=? AND school_id=? AND status='publie'", req.params.id, schoolId);
  if (!resource) throw notFound('Ressource introuvable.');
  requireAudience(resource, schoolId, student);
  const tenant = schoolTenant(schoolId);
  ensureOnlineCollection(schoolId);
  targetAvailable(tenant);

  let purchase = get("SELECT * FROM resource_purchases WHERE school_id=? AND resource_id=? AND buyer_user_id=? AND status IN ('en_attente','paye')",
    schoolId, resource.id, req.user.id);
  let quote = null;
  if (purchase?.status === 'paye') {
    return res.json({ alreadyPurchased: true, purchase: {
      id: purchase.id, reference: purchase.reference, status: purchase.status,
      amountMinor: Number(purchase.amount_minor), chargedMinor: Number(purchase.charged_minor), currency: purchase.currency,
    } });
  }
  if (purchase?.status === 'en_attente') {
    const resumed = await checkoutForPurchase({ req, purchase, tenant });
    const code = resumed.uncertain ? 202 : resumed.ok ? 200 : 400;
    return res.status(code).json(resumed);
  }
  quote = purchaseQuote({ resource, tenant, operator: data.operator });
  const timestamp = now();
  const reference = intentReference();
  const id = uid('rpu');
  db.exec('BEGIN IMMEDIATE');
  try {
    const current = get("SELECT * FROM learning_resources WHERE id=? AND school_id=? AND status='publie'", resource.id, schoolId);
    if (!current || Number(current.price_minor) !== Number(resource.price_minor)) throw conflict('Le prix ou la disponibilité a changé. Actualisez la boutique.');
    const existing = get("SELECT * FROM resource_purchases WHERE school_id=? AND resource_id=? AND buyer_user_id=? AND status IN ('en_attente','paye')",
      schoolId, resource.id, req.user.id);
    if (existing) {
      db.exec('ROLLBACK');
      if (existing.status === 'paye') throw conflict('Ce compte a déjà acheté cette ressource.');
      purchase = existing;
    } else {
      run(`INSERT INTO resource_purchases(id,reference,school_id,resource_id,buyer_user_id,buyer_role,target_student_id,
          operator,amount_minor,charged_minor,currency,status,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,'en_attente',?,?)`, id, reference, schoolId, resource.id, req.user.id, req.user.role,
      student.id, quote.operator, quote.principalMinor, quote.totalMinor, quote.currency, timestamp, timestamp);
      purchase = get('SELECT * FROM resource_purchases WHERE id=?', id);
      db.exec('COMMIT');
    }
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction déjà annulée */ }
    if (/UNIQUE constraint failed/i.test(String(error?.message ?? error))) {
      purchase = get("SELECT * FROM resource_purchases WHERE school_id=? AND resource_id=? AND buyer_user_id=? AND status IN ('en_attente','paye')",
        schoolId, resource.id, req.user.id);
      if (purchase?.status === 'paye') throw conflict('Ce compte a déjà acheté cette ressource.');
    } else throw error;
  }
  if (!purchase) throw conflict('Impossible de créer l’achat. Réessayez.');
  const result = await checkoutForPurchase({ req, purchase, tenant, quote: purchase.id === id ? quote : null });
  recordAudit({ req, action: 'boutique.achat_demarre', entity: 'resource_purchase', entityId: purchase.id,
    after: { reference: purchase.reference, resourceId: resource.id, amountMinor: purchase.amount_minor,
      chargedMinor: purchase.charged_minor, operator: purchase.operator, status: result.purchase.status } });
  res.status(result.uncertain ? 202 : result.ok ? 201 : 400).json(result);
}));

router.get('/purchases', asyncHandler(async (req, res) => {
  requireBuyer(req);
  const schoolId = schoolOf(req);
  const rows = all(`SELECT p.*,r.title AS resource_title,r.description AS resource_description,
      r.file_name AS file_name,r.mime AS mime,r.file_size AS file_size,r.price_minor AS current_price_minor,
      u.name AS buyer_name,s.first_name || ' ' || s.last_name AS target_student_name
    FROM resource_purchases p JOIN learning_resources r ON r.id=p.resource_id AND r.school_id=p.school_id
    JOIN users u ON u.id=p.buyer_user_id
    LEFT JOIN students s ON s.id=p.target_student_id AND COALESCE(s.school_id,s.tenant_id)=p.school_id
    WHERE p.school_id=? AND p.buyer_user_id=? ORDER BY p.created_at DESC LIMIT 100`, schoolId, req.user.id);
  const items = rows.map((row) => {
    const intent = get('SELECT payload FROM payment_intents WHERE school_id=? AND reference=?', schoolId, row.reference);
    return {
      id: row.id, reference: row.reference, status: row.status, buyerRole: row.buyer_role,
      buyerName: row.buyer_name, studentName: row.target_student_name ?? null,
      resourceId: row.resource_id, title: row.resource_title, description: row.resource_description,
      fileName: row.file_name, mime: row.mime, size: Number(row.file_size) || 0,
      amountMinor: Number(row.amount_minor) || 0, chargedMinor: Number(row.charged_minor) || 0,
      currency: row.currency, operator: row.operator, emailDeliveryStatus: row.email_delivery_status ?? null,
      emailSentAt: row.email_sent_at ?? null, createdAt: row.created_at, confirmedAt: row.confirmed_at,
      checkoutUrl: row.status === 'en_attente' ? publicMonerailsCheckoutUrl(resourceIntentPayload(intent).checkoutUrl) : null,
      downloadUrl: row.status === 'paye' ? `/api/resource-shop/resources/${encodeURIComponent(row.resource_id)}/download` : null,
      verificationToken: row.status === 'paye'
        ? createReceiptVerificationToken({ kind: 'resource', schoolId, recordId: row.id }) : null,
    };
  });
  res.json({ items });
}));

router.post('/purchases/:reference/confirm', asyncHandler(async (req, res) => {
  requireBuyer(req);
  const schoolId = schoolOf(req);
  const purchase = get('SELECT * FROM resource_purchases WHERE reference=? AND school_id=? AND buyer_user_id=?',
    req.params.reference, schoolId, req.user.id);
  if (!purchase) throw notFound('Achat introuvable.');
  if (purchase.status === 'paye') return res.json({ ok: true, state: 'paye', alreadyConfirmed: true });
  if (purchase.operator === 'OPT') {
    // Achat payé par OPT Gateway (RDC) : seule la relecture OPT peut débloquer le document.
    const optIntent = get("SELECT * FROM payment_intents WHERE reference=? AND school_id=? AND provider='optgateway'",
      purchase.reference, schoolId);
    if (!optIntent || resourceIntentPayload(optIntent).resourcePurchaseId !== purchase.id) throw notFound('Session de paiement introuvable.');
    const result = await refreshOptgatewayIntent(optIntent);
    const fresh = get('SELECT status FROM resource_purchases WHERE id=?', purchase.id);
    if (fresh?.status === 'paye') return res.json({ ok: true, state: 'paye' });
    return res.json({
      ok: false,
      state: result.status === 'echec' ? 'echec' : 'en_attente',
      message: result.status === 'echec'
        ? 'OPT Gateway indique que le paiement a échoué ou été annulé. Vous pouvez réessayer.'
        : 'Le paiement est encore en attente chez OPT Gateway. Ne recommencez pas ; vérifiez à nouveau dans quelques instants.',
    });
  }
  const intent = get('SELECT * FROM payment_intents WHERE reference=? AND school_id=? AND provider=\'monerails\'',
    purchase.reference, schoolId);
  if (!intent || resourceIntentPayload(intent).resourcePurchaseId !== purchase.id) throw notFound('Session de paiement introuvable.');
  if (intent.status === 'paye') {
    const result = await confirmResourcePurchase(intent, null);
    return res.json({ ok: result.ok, state: result.ok ? 'paye' : 'incoherent', result });
  }
  let currentIntent = intent;
  if (!currentIntent.external_ref && currentIntent.status === 'en_attente') {
    const tenant = schoolTenant(schoolId);
    const resumed = await checkoutForPurchase({ req, purchase, tenant });
    currentIntent = get('SELECT * FROM payment_intents WHERE id=?', intent.id) ?? currentIntent;
    if (!resumed.ok && !resumed.uncertain) return res.json({ ok: false, state: 'echec', message: resumed.error });
    if (!currentIntent.external_ref) return res.json({ ok: true, state: 'en_attente', checkoutUrl: resumed.purchase.checkoutUrl });
  }
  const result = await reconcileResourcePurchase(currentIntent);
  if (result.state === 'paye') {
    recordAudit({ req, action: 'boutique.achat_confirme', entity: 'resource_purchase', entityId: purchase.id,
      after: { reference: purchase.reference, source: 'verification_serveur', ok: result.ok } });
  }
  res.json(result);
}));

router.post('/purchases/:reference/resume', asyncHandler(async (req, res) => {
  requireBuyer(req);
  const schoolId = schoolOf(req);
  const purchase = get("SELECT * FROM resource_purchases WHERE reference=? AND school_id=? AND buyer_user_id=? AND status='en_attente'",
    req.params.reference, schoolId, req.user.id);
  if (!purchase) throw notFound('Achat en attente introuvable.');
  if (purchase.operator === 'OPT') throw conflict('Ce paiement OPT Gateway se vérifie avec « Vérifier mon paiement ».');
  const result = await checkoutForPurchase({ req, purchase, tenant: schoolTenant(schoolId) });
  res.status(result.uncertain ? 202 : result.ok ? 200 : 400).json(result);
}));

router.post('/purchases/:reference/email-link', asyncHandler(async (req, res) => {
  requireBuyer(req);
  const schoolId = schoolOf(req);
  const purchase = get("SELECT id FROM resource_purchases WHERE reference=? AND school_id=? AND buyer_user_id=? AND status='paye'",
    req.params.reference, schoolId, req.user.id);
  if (!purchase) throw notFound('Achat confirmé introuvable.');
  const result = await sendResourcePurchaseEmail(purchase.id, schoolId);
  res.json({ deliveryStatus: result.status, message: result.status === 'envoye'
    ? 'Un nouveau lien sécurisé vient d’être envoyé par e-mail.'
    : 'Le document reste disponible dans vos achats; l’envoi e-mail n’a pas abouti.' });
}));

router.get('/sales', asyncHandler(async (req, res) => {
  requireAdmin(req);
  const schoolId = schoolOf(req);
  const requestedLimit = Number.parseInt(String(req.query.limit ?? ''), 10);
  const requestedOffset = Number.parseInt(String(req.query.offset ?? ''), 10);
  const limit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(200, requestedLimit)) : 100;
  const offset = Number.isFinite(requestedOffset) ? Math.max(0, requestedOffset) : 0;
  const statusTotals = get(`SELECT COUNT(*) AS totalPurchases,
      SUM(CASE WHEN status='paye' THEN 1 ELSE 0 END) AS paidCount,
      SUM(CASE WHEN status='en_attente' THEN 1 ELSE 0 END) AS pendingCount,
      SUM(CASE WHEN status='echec' THEN 1 ELSE 0 END) AS failedCount,
      SUM(CASE WHEN target_student_id IS NULL THEN 1 ELSE 0 END) AS unassignedBeneficiaryCount
    FROM resource_purchases WHERE school_id=?`, schoolId);
  const byCurrency = all(`SELECT currency,
      COUNT(*) AS totalPurchases,
      SUM(CASE WHEN status='paye' THEN 1 ELSE 0 END) AS paidCount,
      SUM(CASE WHEN status='en_attente' THEN 1 ELSE 0 END) AS pendingCount,
      SUM(CASE WHEN status='echec' THEN 1 ELSE 0 END) AS failedCount,
      SUM(CASE WHEN status='paye' THEN amount_minor ELSE 0 END) AS paidPrincipalMinor,
      SUM(CASE WHEN status='paye' THEN charged_minor ELSE 0 END) AS paidChargedMinor,
      SUM(CASE WHEN status='en_attente' THEN amount_minor ELSE 0 END) AS pendingPrincipalMinor,
      SUM(CASE WHEN status='en_attente' THEN charged_minor ELSE 0 END) AS pendingChargedMinor
    FROM resource_purchases WHERE school_id=? GROUP BY currency ORDER BY currency`, schoolId)
    .map((row) => {
      const paidPrincipalMinor = Number(row.paidPrincipalMinor) || 0;
      const paidChargedMinor = Number(row.paidChargedMinor) || 0;
      return {
        currency: row.currency,
        decimals: decimalsOf(row.currency),
        totalPurchases: Number(row.totalPurchases) || 0,
        paidCount: Number(row.paidCount) || 0,
        pendingCount: Number(row.pendingCount) || 0,
        failedCount: Number(row.failedCount) || 0,
        paidPrincipalMinor,
        paidChargedMinor,
        paidFeesMinor: Math.max(0, paidChargedMinor - paidPrincipalMinor),
        pendingPrincipalMinor: Number(row.pendingPrincipalMinor) || 0,
        pendingChargedMinor: Number(row.pendingChargedMinor) || 0,
      };
    });
  const total = Number(statusTotals?.totalPurchases) || 0;
  const students = all(`SELECT p.target_student_id AS studentId,
      trim(COALESCE(s.first_name,'') || ' ' || COALESCE(s.last_name,'')) AS studentName,
      p.currency, COUNT(*) AS purchaseCount,
      SUM(CASE WHEN p.status='paye' THEN 1 ELSE 0 END) AS paidCount,
      SUM(CASE WHEN p.status='paye' THEN p.amount_minor ELSE 0 END) AS paidPrincipalMinor,
      SUM(CASE WHEN p.status='paye' THEN p.charged_minor ELSE 0 END) AS paidChargedMinor,
      MAX(p.created_at) AS latestAt
    FROM resource_purchases p
    JOIN students s ON s.id=p.target_student_id AND COALESCE(s.school_id,s.tenant_id)=p.school_id
    WHERE p.school_id=?
    GROUP BY p.target_student_id,p.currency
    ORDER BY paidCount DESC,purchaseCount DESC,latestAt DESC,studentName COLLATE NOCASE`, schoolId)
    .map((row) => ({
      studentId: row.studentId,
      studentName: row.studentName || 'Élève/étudiant',
      currency: row.currency,
      decimals: decimalsOf(row.currency),
      purchaseCount: Number(row.purchaseCount) || 0,
      paidCount: Number(row.paidCount) || 0,
      paidPrincipalMinor: Number(row.paidPrincipalMinor) || 0,
      paidChargedMinor: Number(row.paidChargedMinor) || 0,
      latestAt: row.latestAt ?? null,
    }));
  const items = all(`SELECT p.id,p.reference,p.buyer_role AS buyerRole,
      p.target_student_id AS beneficiaryId,
      trim(COALESCE(s.first_name,'') || ' ' || COALESCE(s.last_name,'')) AS beneficiaryName,
      p.amount_minor AS amountMinor,p.charged_minor AS chargedMinor,p.currency,p.operator,p.status,
      p.created_at AS createdAt,p.confirmed_at AS confirmedAt,
      p.email_delivery_status AS emailDeliveryStatus,
      u.name AS buyerName,u.email AS buyerEmail,
      r.id AS resourceId,r.title AS resourceTitle,r.file_name AS resourceFileName
    FROM resource_purchases p
    LEFT JOIN users u ON u.id=p.buyer_user_id
    LEFT JOIN students s ON s.id=p.target_student_id AND COALESCE(s.school_id,s.tenant_id)=p.school_id
    LEFT JOIN learning_resources r ON r.id=p.resource_id AND r.school_id=p.school_id
    WHERE p.school_id=? ORDER BY p.created_at DESC,p.id DESC LIMIT ? OFFSET ?`, schoolId, limit, offset)
    .map((row) => ({
      ...row,
      buyerName: row.buyerName ?? 'Compte supprimé',
      beneficiaryName: row.beneficiaryName || null,
      resourceTitle: row.resourceTitle ?? 'Document pédagogique',
      amountMinor: Number(row.amountMinor) || 0,
      chargedMinor: Number(row.chargedMinor) || 0,
      decimals: decimalsOf(row.currency),
    }));
  res.json({
    summary: {
      totalPurchases: total,
      paidCount: Number(statusTotals?.paidCount) || 0,
      pendingCount: Number(statusTotals?.pendingCount) || 0,
      failedCount: Number(statusTotals?.failedCount) || 0,
      unassignedBeneficiaryCount: Number(statusTotals?.unassignedBeneficiaryCount) || 0,
      byCurrency,
    },
    students,
    items,
    pagination: { limit, offset, total, hasMore: offset + items.length < total },
  });
}));

router.get('/resources/:id/download', asyncHandler(async (req, res) => {
  requireBuyer(req);
  const schoolId = schoolOf(req);
  const resource = get(`SELECT r.id,r.title,r.file_name,r.mime,r.file_size,r.file_data
    FROM learning_resources r WHERE r.id=? AND r.school_id=?
      AND EXISTS (SELECT 1 FROM resource_purchases p WHERE p.resource_id=r.id AND p.school_id=r.school_id
        AND p.buyer_user_id=? AND p.status='paye')`, req.params.id, schoolId, req.user.id);
  if (!resource) throw notFound('Document acheté introuvable pour ce compte.');
  sendDocument(res, resource);
}));

emailRouter.get('/:token', (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const resource = resourceDownloadRecordByToken(String(req.params.token ?? ''));
  if (!resource) return res.status(404).json({ error: 'Lien invalide ou expiré.' });
  return sendDocument(res, resource);
});

export { emailRouter as resourceShopEmailRouter };
export default router;
