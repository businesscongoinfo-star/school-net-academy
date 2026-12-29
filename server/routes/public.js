/**
 * Vitrine publique : annuaire des établissements et demandes d'inscription.
 *
 * Aucune authentification : une famille qui arrive sur le site doit pouvoir
 * trouver une école ou une université, lire sa fiche et déposer une demande
 * d'inscription. La demande arrive ensuite dans le module « Inscriptions » de
 * l'établissement, qui l'accepte ou la refuse — la famille est prévenue par
 * e-mail et SMS à chaque étape.
 *
 * Ce qui n'est jamais exposé : comptes utilisateurs, données des élèves,
 * chiffre d'affaires, notes internes. Seulement l'identité de l'établissement,
 * ses effectifs agrégés et ses coordonnées publiques.
 */
import { Router } from 'express';
import { z } from 'zod';
import { all, get, run, now, uid, db } from '../db.js';
import { hashPassword, verifyPassword } from '../auth.js';
import { emailLoginCookie, sendEmailCode } from '../emailAuth.js';
import { toMinor, fromMinor } from '../money.js';
import {
  findClientMutation, clientMutationId as normalizeClientMutationId,
  saveClientMutation, savedMutationResponse,
} from '../clientMutations.js';
import { collectionTarget } from '../paymentNetwork.js';
import { publicAppUrl } from '../env.js';
import {
  convertMajor, newOptReference, optgatewayCollectionOptions, refreshOptgatewayIntent, startOptgatewayCollection,
} from '../optgatewayPayments.js';
import { failAdmissionOptgatewayPayment, openAdmissionOptgatewayPayment } from '../admissionOptgateway.js';
import { cdfPerUsdRate } from '../fxRate.js';
import { feeOperatorsFor, familyPaymentQuote } from '../monerailsFees.js';
import { parseBody, asyncHandler, badRequest, notFound, conflict, makeReference } from '../helpers.js';
import { accessState } from '../platform.js';
import { publicCountryPublications, publicMemberCard } from '../ministryCountry.js';
import { INSTITUTION_TYPE_OPTIONS, normalizeInstitutionType } from '../institution-types.js';
import { notifyStaff } from '../notify.js';
import { sendMail, renderEmail } from '../mailer.js';
import { staffRoleCatalog } from '../roles.js';
import { tenantFeatureEnabled } from '../tenant-features.js';

const router = Router();

const KIND_LABEL = { ecole: 'École', universite: 'Université', mixte: 'Groupe scolaire' };

/** Une école suspendue ou dont l'abonnement a expiré ne reçoit plus de familles. */
function isListed(tenant) {
  if (!tenant) return false;
  if (Number(tenant.public_listing ?? 1) === 0) return false;
  if (tenant.status === 'suspendu' || tenant.status === 'archive') return false;
  const access = accessState(tenant);
  return !access.blocked;
}

/** Effectifs agrégés de tous les établissements, en trois requêtes. */
function countsMaps() {
  const students = new Map();
  const classes = new Map();
  const teachers = new Map();
  for (const row of all(
    "SELECT COALESCE(school_id, tenant_id) AS k, COUNT(*) AS c FROM students WHERE status = 'actif' GROUP BY k",
  )) if (row.k) students.set(row.k, Number(row.c));
  for (const row of all('SELECT school_id AS k, COUNT(*) AS c FROM classes GROUP BY k')) {
    if (row.k) classes.set(row.k, Number(row.c));
  }
  for (const row of all("SELECT school_id AS k, COUNT(*) AS c FROM teachers WHERE status = 'actif' GROUP BY k")) {
    if (row.k) teachers.set(row.k, Number(row.c));
  }
  return { students, classes, teachers };
}

/** Compteurs d'une seule école (fiche détaillée). */
function countsFor(tenantId) {
  const row = get(
    `SELECT
       (SELECT COUNT(*) FROM students s
         WHERE (s.school_id = ? OR s.tenant_id = ?) AND s.status = 'actif') AS students,
       (SELECT COUNT(*) FROM classes c WHERE c.school_id = ?) AS classes,
       (SELECT COUNT(*) FROM teachers t WHERE t.school_id = ? AND t.status = 'actif') AS teachers`,
    tenantId, tenantId, tenantId, tenantId,
  ) ?? {};
  return {
    students: Number(row.students ?? 0),
    classes: Number(row.classes ?? 0),
    teachers: Number(row.teachers ?? 0),
  };
}

function publicCard(tenant, maps) {
  const counts = maps
    ? {
      students: maps.students.get(tenant.id) ?? 0,
      classes: maps.classes.get(tenant.id) ?? 0,
      teachers: maps.teachers.get(tenant.id) ?? 0,
    }
    : countsFor(tenant.id);
  return {
    id: tenant.id,
    name: tenant.name,
    kind: tenant.kind,
    kindLabel: KIND_LABEL[tenant.kind] ?? tenant.kind,
    institutionType: normalizeInstitutionType(tenant.institution_type, tenant.kind),
    city: tenant.city ?? null,
    country: tenant.country,
    countryCode: tenant.country_code,
    currency: tenant.currency,
    presentation: tenant.presentation ?? null,
    admissionsOpen: Number(tenant.admissions_open ?? 1) === 1,
    testFee: Number(tenant.test_fee ?? 0),
    testFeeNote: tenant.test_fee_note ?? null,
    testFeeRequired: Number(tenant.test_fee_required ?? 0) === 1,
    counts,
  };
}

/** Liste des établissements visibles (recherche par nom, ville, pays). */
// Examens nationaux et annonces publiés par l'espace pays (lecture publique, sans données internes).
router.get('/pays/:code/publications', asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'public, max-age=300');
  res.json(publicCountryPublications(req.params.code));
}));

// Vérification d'une carte de membre de ministère (code seulement, sans e-mail ni téléphone).
router.get('/cartes-ministere/:code', asyncHandler(async (req, res) => {
  const card = publicMemberCard(req.params.code);
  if (!card) throw notFound('Carte introuvable.');
  res.set('Cache-Control', 'no-store');
  res.json(card);
}));

router.get('/schools', asyncHandler(async (req, res) => {
  const search = String(req.query.search ?? '').trim().toLowerCase();
  const kind = String(req.query.kind ?? '').trim();
  const institutionType = String(req.query.institutionType ?? '').trim();
  const country = String(req.query.country ?? '').trim().toLowerCase();

  const rows = all("SELECT * FROM tenants WHERE status <> 'archive' ORDER BY name COLLATE NOCASE");
  const maps = countsMaps();
  const items = rows
    .filter(isListed)
    .filter((tenant) => (kind ? tenant.kind === kind : true))
    .filter((tenant) => (institutionType
      ? normalizeInstitutionType(tenant.institution_type, tenant.kind) === institutionType
      : true))
    .filter((tenant) => (country ? String(tenant.country ?? '').toLowerCase() === country : true))
    .filter((tenant) => {
      if (!search) return true;
      const haystack = `${tenant.name} ${tenant.city ?? ''} ${tenant.country ?? ''}`.toLowerCase();
      return haystack.includes(search);
    })
    .map((tenant) => publicCard(tenant, maps))
    // Les établissements qui ont déjà des élèves passent devant les espaces
    // qui viennent d'être créés : une famille trouve d'abord une école vivante.
    .sort((a, b) => (b.counts.students - a.counts.students) || a.name.localeCompare(b.name, 'fr'));

  const countries = [...new Set(items.map((item) => item.country))].sort((a, b) => a.localeCompare(b, 'fr'));

  res.setHeader('Cache-Control', 'no-store');
  res.json({
    items,
    total: items.length,
    countries,
    kinds: Object.entries(KIND_LABEL).map(([id, label]) => ({ id, label })),
    institutionTypes: INSTITUTION_TYPE_OPTIONS,
    open: items.filter((item) => item.admissionsOpen).length,
  });
}));

/** Fiche publique : identité, niveaux proposés et coordonnées. */
router.get('/schools/:id', asyncHandler(async (req, res) => {
  const tenant = get('SELECT * FROM tenants WHERE id = ?', req.params.id);
  if (!isListed(tenant)) throw notFound("Cet établissement n'est pas disponible dans l'annuaire.");

  const levels = all(
    `SELECT DISTINCT c.level FROM classes c
      WHERE c.school_id = ? AND c.level IS NOT NULL AND c.level <> ''
      ORDER BY c.level`,
    tenant.id,
  ).map((row) => row.level);

  res.setHeader('Cache-Control', 'no-store');
  res.json({
    school: publicCard(tenant),
    contact: { phone: tenant.phone ?? null, email: tenant.email ?? null },
    levels,
  });
}));

/* ------------------------- Demande d'inscription -------------------------- */

/** Limitation simple : 6 demandes par heure et par adresse IP. */
const attempts = new Map();

function rateLimit(key) {
  const nowMs = Date.now();
  const record = attempts.get(key) ?? { count: 0, since: nowMs };
  if (nowMs - record.since > 60 * 60 * 1000) {
    attempts.set(key, { count: 1, since: nowMs });
    return true;
  }
  if (record.count >= 6) return false;
  record.count += 1;
  attempts.set(key, record);
  return true;
}

const joinSchema = z.object({
  schoolId: z.string().trim().min(1).max(120),
  role: z.enum(['parent','teacher','staff']),
  name: z.string().trim().min(3, 'Votre nom complet est requis.').max(120),
  email: z.string().trim().email('Adresse e-mail invalide.').max(160),
  phone: z.string().trim().max(40).nullable().optional(),
  password: z.string().min(8, 'Le mot de passe doit contenir au moins 8 caractères.').max(120),
  studentName: z.string().trim().max(120).nullable().optional(),
  studentCode: z.string().trim().max(50).nullable().optional(),
  subject: z.string().trim().max(80).nullable().optional(),
  requestedTitle: z.string().trim().max(80).nullable().optional(),
  consent: z.literal(true, { error: "Merci d'accepter la transmission de votre demande à l'établissement." }),
}).strict().superRefine((data, context) => {
  if (data.role === 'parent' && !data.studentName?.trim()) {
    context.addIssue({ code: 'custom', path: ['studentName'], message: 'Indiquez le nom de l’enfant à rattacher.' });
  }
  if (data.role === 'teacher' && !data.subject?.trim()) {
    context.addIssue({ code: 'custom', path: ['subject'], message: 'Indiquez la matière ou la discipline enseignée.' });
  }
});

/** Création d'un compte d'école sans attribution publique d'un rôle privilégié. */
router.post('/join', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const data = parseBody(joinSchema, req.body);
  const school = get('SELECT * FROM tenants WHERE id=?', data.schoolId);
  if (!isListed(school)) throw notFound("Cet établissement n'est pas disponible dans l'annuaire.");

  const ip = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() || req.ip || 'inconnu';
  if (!rateLimit(`join:${ip}`)) {
    throw badRequest('Trop de demandes depuis cette connexion. Réessayez dans une heure.');
  }
  const email = data.email.toLowerCase();
  const timestamp = now();
  let userId = null;
  let requestId = null;
  let created = false;

  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = get('SELECT * FROM users WHERE lower(email)=?', email);
    if (existing) {
      const existingRequest = get('SELECT * FROM school_join_requests WHERE user_id=?', existing.id);
      if (!existingRequest || existingRequest.school_id !== school.id
          || existingRequest.requested_role !== data.role || existingRequest.status === 'refuse') {
        throw conflict('Cette adresse ne peut pas ouvrir un nouvel accès. Connectez-vous ou contactez l’établissement.');
      }
      if (existingRequest.status === 'approuve' && existing.status === 'actif') {
        throw conflict('Cet accès est déjà activé. Connectez-vous avec votre adresse et votre mot de passe.');
      }
      if (existingRequest.verified_at && existing.status === 'en_attente') {
        db.exec('COMMIT');
        return res.status(202).json({
          pendingApproval: true,
          schoolName: school.name,
          role: data.role,
          message: 'Votre adresse est confirmée. Votre demande est en attente de validation par l’établissement.',
        });
      }
      if (existing.status !== 'a_confirmer' || existingRequest.verified_at
          || !verifyPassword(data.password, existing.password_hash)) {
        throw conflict('Une demande est déjà associée à cette adresse. Connectez-vous ou demandez un nouveau lien à l’établissement.');
      }
      userId = existing.id;
      requestId = existingRequest.id;
    } else {
      userId = uid('usr');
      requestId = uid('join');
      const accountRole = data.role;
      const staffRole = data.role === 'teacher'
        ? staffRoleCatalog(school).find((role) => role.accountRole === 'teacher')?.id ?? 'enseignant'
        : null;
      const title = data.role === 'parent' ? 'Parent / tuteur'
        : data.role === 'teacher' ? 'Enseignant' : 'Demande de personnel';
      run(`INSERT INTO users (id,email,password_hash,name,role,phone,title,avatar_color,
            platform_role,tenant_id,home_tenant_id,created_at,updated_at,staff_role,status,created_by,must_change_password)
          VALUES (?,?,?,?,?,?,?,?,NULL,?,?,?,?,?,'a_confirmer',NULL,0)`,
      userId, email, hashPassword(data.password), data.name.trim(), accountRole,
      data.phone?.trim() || null, title, '#0f766e', school.id, school.id, timestamp, timestamp, staffRole);
      run(`INSERT INTO school_join_requests
          (id,school_id,user_id,requested_role,child_name,student_code,subject,requested_title,status,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?, 'en_attente',?,?)`,
      requestId, school.id, userId, data.role,
      data.role === 'parent' ? data.studentName?.trim() || null : null,
      data.role === 'parent' ? data.studentCode?.trim() || null : null,
      data.role === 'teacher' ? data.subject?.trim() || null : null,
      data.role === 'staff' ? data.requestedTitle?.trim() || null : null,
      timestamp, timestamp);
      created = true;
    }
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction déjà annulée */ }
    throw error;
  }

  const user = get('SELECT id,email,name,role,phone,tenant_id,status FROM users WHERE id=?', userId);
  const challenge = await sendEmailCode({ req, user, purpose: 'login', tenantId: school.id });
  res.setHeader('Set-Cookie', emailLoginCookie(challenge.ticket));
  res.status(created ? 201 : 200).json({
    emailCodeRequired: true,
    ticket: challenge.ticket,
    emailHint: challenge.emailHint,
    expiresAt: challenge.expiresAt,
    schoolName: school.name,
    role: data.role,
    requestId,
    message: 'Un code de confirmation vient d’être envoyé à votre adresse e-mail.',
  });
}));

const requestSchema = z.object({
  studentName: z.string().trim().min(3, "Le nom de l'élève est requis.").max(120),
  birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date attendue au format AAAA-MM-JJ.').nullable().optional(),
  gender: z.enum(['F', 'M']).default('F'),
  level: z.string().trim().min(1, 'Niveau souhaité requis.').max(40),
  guardianName: z.string().trim().min(2, 'Votre nom est requis.').max(120),
  guardianPhone: z.string().trim().max(40).nullable().optional(),
  guardianEmail: z.string().trim().email('Adresse e-mail invalide.').max(160).nullable().optional(),
  previousSchool: z.string().trim().max(160).nullable().optional(),
  notes: z.string().trim().max(600).nullable().optional(),
  consent: z.boolean().optional(),
  photo: z.string().max(400_000).nullable().optional(),
  photoThumb: z.string().max(80_000).nullable().optional(),
  documents: z.array(z.object({
    kind: z.string().max(30).optional(),
    label: z.string().max(120).nullable().optional(),
    fileName: z.string().max(160).nullable().optional(),
    data: z.string().min(32),
  })).max(5).optional(),
  clientMutationId: z.string().trim().min(8).max(100).optional(),
});

/**
 * Pièces jointes d'un dossier d'inscription.
 *
 * Une famille joint la photo de l'enfant, le bulletin de l'année précédente,
 * l'acte de naissance… Les fichiers sont stockés dans la base (comme les photos
 * d'élèves) après validation : type autorisé, 1 Mo maximum par pièce, 5 pièces.
 * Rien n'est servi sans authentification de l'établissement.
 */
const MAX_DOC_CHARS = 1_400_000;
const DOC_KINDS = {
  bulletin: 'Bulletin / relevé de notes',
  acte: 'Acte de naissance',
  certificat: 'Certificat de scolarité',
  identite: 'Pièce d’identité',
  photo: 'Photo d’identité',
  dossier: 'Dossier scolaire complet',
  autre: 'Autre document',
};
const DOC_PATTERN = /^data:(application\/pdf|image\/(?:png|jpe?g|webp));base64,[A-Za-z0-9+/=\s]+$/;

function cleanImage(value, label) {
  if (value === undefined || value === null || value === '') return null;
  const text = String(value).trim();
  if (!/^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/.test(text)) {
    throw badRequest(`${label} doit être une image (JPG, PNG ou WebP).`);
  }
  return text;
}

function cleanDocuments(list = []) {
  return list.map((doc, index) => {
    const data = String(doc.data ?? '').replace(/\s/g, '');
    if (!DOC_PATTERN.test(data)) {
      throw badRequest(`Pièce ${index + 1} : seuls les PDF et les images (JPG, PNG, WebP) sont acceptés.`);
    }
    if (data.length > MAX_DOC_CHARS) {
      throw badRequest(`Pièce « ${doc.fileName ?? index + 1} » trop lourde : 1 Mo maximum par document.`);
    }
    const kind = DOC_KINDS[doc.kind] ? doc.kind : 'autre';
    const mime = data.slice(5, data.indexOf(';'));
    const payload = data.slice(data.indexOf(',') + 1);
    return {
      kind,
      label: (doc.label ?? '').trim().slice(0, 120) || DOC_KINDS[kind],
      fileName: (doc.fileName ?? '').trim().slice(0, 160) || `${DOC_KINDS[kind]}${mime === 'application/pdf' ? '.pdf' : '.jpg'}`,
      mime,
      size: Math.round((payload.length * 3) / 4),
      data,
    };
  });
}

/**
 * État d'un paiement d'abonnement — page de retour Monerails.
 * Aucune donnée sensible : nom de l'établissement, offre, date de fin.
 */
router.get('/subscription/:reference', asyncHandler(async (req, res) => {
  const { publicSubscriptionState } = await import('../subscriptions.js');
  const state = publicSubscriptionState(req.params.reference);
  if (!state.found) throw notFound('Paiement introuvable.');
  res.json(state);
}));

/**
 * Confirmation active d'un paiement d'abonnement (page de retour).
 *
 * Le navigateur ne prouve rien : la route interroge Monerails avec la clé du
 * serveur. Elle n'active donc que ce que le prestataire confirme réellement.
 * 30 vérifications par quart d'heure et par adresse, pour ne pas marteler l'API.
 */
const confirms = new Map();

router.post('/subscription/:reference/confirm', asyncHandler(async (req, res) => {
  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.ip || 'inconnu';
  const key = `${ip}:${req.params.reference}`;
  const nowMs = Date.now();
  const record = confirms.get(key) ?? { count: 0, since: nowMs };
  if (nowMs - record.since > 15 * 60 * 1000) {
    record.count = 0;
    record.since = nowMs;
  }
  if (record.count >= 30) {
    throw badRequest('Trop de vérifications pour ce paiement. Réessayez dans quelques minutes.');
  }
  record.count += 1;
  confirms.set(key, record);

  const { reconcileSubscription, publicSubscriptionState } = await import('../subscriptions.js');
  const outcome = await reconcileSubscription(req.params.reference);
  const state = publicSubscriptionState(req.params.reference);
  if (!state.found) throw notFound('Paiement introuvable.');
  res.json({ ...state, check: outcome.state, detail: outcome.error ?? null });
}));

function publicAdmissionDuplicate(tenant, data) {
  const email = String(data.guardianEmail ?? '').trim().toLowerCase();
  const phone = String(data.guardianPhone ?? '').trim();
  return get(
    `SELECT id, reference FROM admissions
      WHERE school_id = ? AND lower(trim(student_name)) = lower(trim(?))
        AND status IN ('en_attente', 'en_revue')
        AND ((? <> '' AND lower(trim(COALESCE(guardian_email, ''))) = ?)
          OR (? <> '' AND trim(COALESCE(guardian_phone, '')) = ?))
      ORDER BY submitted_at DESC LIMIT 1`,
    tenant.id, data.studentName, email, email, phone, phone,
  );
}

function publicAdmissionResponse(tenant, admission, documents = [], duplicate = false) {
  return {
    ok: true,
    ...(duplicate ? { duplicate: true } : {}),
    reference: admission.reference,
    token: admission.public_token ?? admission.token ?? null,
    testFee: Number(admission.test_fee ?? 0),
    testFeeStatus: admission.test_fee_status ?? 'non_requis',
    testFeeNote: tenant.test_fee_note ?? null,
    onlinePayment: onlinePaymentOf({ ...admission, school_id: tenant.id }),
    documents: documents.map((doc) => ({ kind: doc.kind, label: doc.label, fileName: doc.fileName })),
    message: duplicate
      ? 'Votre demande est déjà transmise à l’établissement. Il vous répondra rapidement.'
      : 'Demande transmise. L’établissement vous répond après examen du dossier.',
    school: { name: tenant.name, phone: tenant.phone ?? null, email: tenant.email ?? null },
  };
}

function replayPublicAdmission(record, tenant, res) {
  if (record.operation !== 'public.admission.create') throw conflict('Cette clé de reprise a déjà servi à une autre opération.');
  const saved = savedMutationResponse(record);
  if (saved) return res.status(200).json(saved);
  const admission = record.entityId ? get('SELECT * FROM admissions WHERE id = ?', record.entityId) : null;
  if (!admission) throw conflict('La reprise de ce dossier nécessite une vérification manuelle.');
  const documents = all(
    'SELECT kind, label, file_name AS fileName FROM admission_documents WHERE admission_id = ? ORDER BY created_at',
    admission.id,
  );
  return res.status(200).json(publicAdmissionResponse(tenant, admission, documents, false));
}

function notifyNewPublicAdmission({ tenant, data, documents, reference, token, testFee }) {
  const pieces = documents.length ? ` · ${documents.length} pièce(s) jointe(s)` : '';
  const feeLine = testFee > 0 ? ` · frais de test ${testFee} ${tenant.currency ?? 'FCFA'} à régler` : '';
  void notifyStaff({
    schoolId: tenant.id,
    roles: ['admin'],
    kind: 'admission',
    title: 'Nouvelle demande d’inscription en ligne',
    body: `${data.studentName} — ${data.level} · parent ${data.guardianName} (réf. ${reference}${pieces}${feeLine}).`,
    link: '/app/inscriptions',
    ctaLabel: 'Examiner la demande',
  }).catch(() => null);

  if (data.guardianEmail) {
    void sendMail({
      to: data.guardianEmail,
      kind: 'accuse_inscription',
      subject: `Demande d’inscription reçue — ${tenant.name}`,
      html: renderEmail({
        title: 'Votre demande d’inscription est transmise',
        preheader: `Référence ${reference} — ${tenant.name}`,
        intro: `Bonjour ${data.guardianName.split(/\s+/)[0]},`,
        blocks: [
          { text: `La demande d’inscription de ${data.studentName} en ${data.level} a bien été transmise à ${tenant.name}.` },
          { list: [
            `Référence du dossier : ${reference}`,
            documents.length
              ? `${documents.length} pièce(s) jointe(s) : ${documents.map((doc) => doc.label).join(', ')}.`
              : 'Vous pouvez encore joindre la photo et les documents de l’enfant depuis le suivi du dossier.',
            testFee > 0
              ? `Frais de test : ${testFee} ${tenant.currency ?? 'FCFA'}${tenant.test_fee_note ? ` — ${tenant.test_fee_note}` : ''}.`
              : 'Aucun frais de test demandé par l’établissement.',
            'L’établissement examine le dossier et vous répond par e-mail ou téléphone.',
          ] },
        ],
        footnote: `Vous recevez ce message parce qu’une demande d’inscription a été déposée avec votre adresse pour ${tenant.name}.`,
        ctaPath: `/dossier/${token}`,
        ctaLabel: 'Suivre mon dossier',
      }),
    }).catch(() => null);
  }
}

router.post('/schools/:id/admissions', asyncHandler(async (req, res) => {
  const tenant = get('SELECT * FROM tenants WHERE id = ?', req.params.id);
  if (!tenant) throw notFound("Cet établissement n'est pas disponible dans l'annuaire.");
  const data = parseBody(requestSchema, req.body);
  const mutationId = normalizeClientMutationId(data.clientMutationId);
  if (data.clientMutationId && !mutationId) throw badRequest('Clé de reprise invalide.');

  // Une reprise avec la même clé renvoie le résultat d'origine avant les
  // contrôles d'ouverture ou de limitation : elle ne recrée ni dossier ni mail.
  if (mutationId) {
    const prior = findClientMutation({ schoolId: tenant.id, actorId: 'public', mutationId });
    if (prior) return replayPublicAdmission(prior, tenant, res);
  }
  if (!isListed(tenant)) throw notFound("Cet établissement n'est pas disponible dans l'annuaire.");
  if (Number(tenant.admissions_open ?? 1) === 0) {
    throw badRequest(`${tenant.name} ne prend pas de demande en ligne pour le moment.`);
  }
  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.ip || 'inconnu';
  if (!rateLimit(`${ip}:${req.params.id}`)) {
    throw badRequest("Trop de demandes envoyées depuis cette connexion. Réessayez dans une heure.");
  }
  if (data.consent !== true) {
    throw badRequest("Merci d'accepter la transmission de votre demande à l'établissement.");
  }
  if (!data.guardianEmail) {
    throw badRequest('Indiquez une adresse e-mail valide : elle servira à vous répondre et à ouvrir l’espace parent après l’inscription.');
  }

  const photo = cleanImage(data.photo, 'La photo de l’enfant');
  const photoThumb = cleanImage(data.photoThumb, 'La vignette de la photo');
  const documents = cleanDocuments(data.documents ?? []);
  const testFee = Number(tenant.test_fee ?? 0);
  const testFeeStatus = testFee > 0 ? 'a_payer' : 'non_requis';
  let responseBody;
  let duplicate = false;
  let admissionId = null;
  let reference = null;
  let token = null;
  const timestamp = now();

  db.exec('BEGIN IMMEDIATE');
  try {
    if (mutationId) {
      const prior = findClientMutation({ schoolId: tenant.id, actorId: 'public', mutationId });
      if (prior) {
        db.exec('ROLLBACK');
        return replayPublicAdmission(prior, tenant, res);
      }
    }
    const existing = publicAdmissionDuplicate(tenant, data);
    if (existing) {
      const previous = get('SELECT * FROM admissions WHERE id = ?', existing.id);
      const previousDocuments = all(
        'SELECT kind, label, file_name AS fileName FROM admission_documents WHERE admission_id = ? ORDER BY created_at',
        existing.id,
      );
      responseBody = publicAdmissionResponse(tenant, previous, previousDocuments, true);
      duplicate = true;
      admissionId = existing.id;
      reference = existing.reference;
      if (mutationId) saveClientMutation({
        schoolId: tenant.id, actorId: 'public', mutationId,
        operation: 'public.admission.create', entityId: admissionId, response: responseBody,
      });
      db.exec('COMMIT');
    } else {
      admissionId = uid('adm');
      reference = makeReference('INS', 'admissions');
      token = uid('suivi') + uid('');
      run(
        `INSERT INTO admissions (id, reference, student_name, birth_date, gender, level, guardian_name,
           guardian_phone, guardian_email, previous_school, status, source, submitted_at, decision_at, notes,
           school_id, created_at, updated_at, photo_url, photo_thumb, public_token,
           test_fee, test_fee_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'en_attente', 'Annuaire public', ?, NULL, ?, ?, ?, ?,
           ?, ?, ?, ?, ?)`,
        admissionId, reference, data.studentName, data.birthDate ?? null, data.gender, data.level, data.guardianName,
        data.guardianPhone ?? null, data.guardianEmail ?? null, data.previousSchool ?? null,
        timestamp, data.notes ?? null, tenant.id, timestamp, timestamp,
        photo, photoThumb, token, testFee, testFeeStatus,
      );
      for (const doc of documents) {
        run(
          `INSERT INTO admission_documents (id, admission_id, school_id, kind, label, file_name, mime, size, data, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          uid('doc'), admissionId, tenant.id, doc.kind, doc.label, doc.fileName, doc.mime, doc.size, doc.data, timestamp,
        );
      }
      responseBody = publicAdmissionResponse(tenant, {
        id: admissionId, reference, public_token: token,
        test_fee: testFee, test_fee_status: testFeeStatus,
      }, documents, false);
      if (mutationId) saveClientMutation({
        schoolId: tenant.id, actorId: 'public', mutationId,
        operation: 'public.admission.create', entityId: admissionId, response: responseBody,
      });
      db.exec('COMMIT');
    }
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  if (duplicate) return res.status(200).json(responseBody);
  notifyNewPublicAdmission({ tenant, data, documents, reference, token, testFee });
  return res.status(201).json(responseBody);
}));

/* --------------------- Suivi du dossier par la famille -------------------- */

function dossierByToken(token) {
  const admission = get(
    `SELECT a.*, t.name AS school_name, t.city AS school_city, t.phone AS school_phone,
            t.email AS school_email, t.currency AS school_currency, t.test_fee AS school_fee,
            t.test_fee_note AS school_fee_note
       FROM admissions a LEFT JOIN tenants t ON t.id = a.school_id
      WHERE a.public_token = ?`,
    String(token ?? ''),
  );
  if (!admission) throw notFound('Ce dossier est introuvable. Vérifiez le lien reçu par e-mail.');
  return admission;
}

/**
 * Le dossier peut-il être réglé en ligne ? L'école doit l'avoir activé,
 * le pays doit être ouvert côté plateforme et Monerails doit être configuré.
 */
function onlinePaymentOf(admission) {
  const tenant = get('SELECT * FROM tenants WHERE id = ?', admission.school_id);
  const settings = get('SELECT online_collection FROM finance_settings WHERE school_id = ?', admission.school_id);
  const enabled = Number(settings?.online_collection ?? 0) === 1 && Boolean(tenant)
    && tenantFeatureEnabled(admission.school_id, 'paiements_famille_en_ligne');
  const isRdc = String(tenant?.country_code ?? '').toUpperCase() === 'CD';
  if (!enabled) return { available: false, rdc: isRdc, reason: "L'établissement n'a pas activé le paiement en ligne." };
  // RDC : OPT Gateway uniquement (carte en USD ou CDF, mobile money en CDF).
  const optgateway = optgatewayCollectionOptions(tenant);
  if (String(tenant.country_code ?? '').toUpperCase() === 'CD') {
    const rdcCurrency = String(tenant.currency ?? 'CDF').toUpperCase();
    if (!optgateway.available) return { available: false, rdc: true, reason: 'Pour la RDC, les encaissements en ligne passent par OPT Gateway : la passerelle doit être activée et configurée.' };
    const fee = Number(admission.test_fee ?? 0);
    // Le prix USD n'existe que si la plateforme a fixé le taux CDF/USD.
    const rate = cdfPerUsdRate();
    return {
      available: true, rdc: true, provider: 'OPT Gateway', currency: rdcCurrency, operators: [],
      optgateway: {
        card: optgateway.card, mobileMoney: optgateway.mobileMoney,
        prices: { CDF: fee, USD: rate ? convertMajor(fee, rdcCurrency, 'USD') : null },
        rate: rate ? { cdfPerUsd: rate.cdfPerUsd, setAt: rate.setAt } : null,
      },
    };
  }
  const target = collectionTarget(tenant);
  if (!target.ok) return { available: false, reason: target.reason };
  if (target.provider.adapter !== 'monerails') return { available: false, reason: 'Pour la RDC, les encaissements en ligne passent par OPT Gateway : utilisez le paiement OPT Gateway.' };
  const currency = String(tenant.currency ?? 'XAF').toUpperCase();
  const operators = feeOperatorsFor(tenant.country_code, currency);
  if (!operators.length) return {
    available: false,
    reason: `Aucun tarif public Monerails vérifié pour ${tenant.country_code ?? 'ce pays'} / ${currency}.`,
  };
  return { available: true, provider: target.provider.label, currency, operators };
}

function storedAdmissionQuote(intent) {
  let payload = {};
  try { payload = JSON.parse(intent?.payload ?? '{}'); } catch { /* ancienne intention */ }
  if (payload.feeModel !== 'monerails-public-v1') return { payload, quote: null };
  const quote = {
    principalMinor: Number(payload.principalMinor), totalMinor: Number(payload.totalMinor),
    currency: String(payload.currency ?? intent.currency ?? '').toUpperCase(),
    operator: String(payload.operator ?? '').toUpperCase(), operatorLabel: String(payload.operatorLabel ?? ''),
    country: String(payload.country ?? '').toUpperCase(), collectionBps: Number(payload.collectionBps),
    payoutBps: Number(payload.payoutBps), collectionFeeMinor: Number(payload.collectionFeeMinor),
    payoutFeeMinor: Number(payload.payoutFeeMinor), surchargeMinor: Number(payload.surchargeMinor),
    scheduleVersion: String(payload.scheduleVersion ?? ''), source: String(payload.feeSource ?? ''),
    netAfterCollectionMinor: Number(payload.netAfterCollectionMinor),
    roundingReserveMinor: Number(payload.roundingReserveMinor),
  };
  const integers = [quote.principalMinor, quote.totalMinor, quote.collectionBps, quote.payoutBps,
    quote.collectionFeeMinor, quote.payoutFeeMinor, quote.surchargeMinor,
    quote.netAfterCollectionMinor, quote.roundingReserveMinor];
  if (integers.some((value) => !Number.isSafeInteger(value)) || quote.principalMinor <= 0
      || quote.totalMinor <= 0 || quote.totalMinor !== Number(intent.amount_minor)
      || quote.currency !== String(intent.currency).toUpperCase() || !quote.operator || !quote.source) {
    return { payload, quote: null };
  }
  return { payload, quote };
}

function dossierPublic(admission) {
  const documents = all(
    'SELECT id, kind, label, file_name AS fileName, mime, size, created_at AS createdAt FROM admission_documents WHERE admission_id = ? ORDER BY created_at',
    admission.id,
  );
  const payments = all(
    'SELECT amount, currency, method, provider, status, created_at AS createdAt, confirmed_at AS confirmedAt FROM admission_payments WHERE admission_id = ? ORDER BY created_at DESC',
    admission.id,
  );
  return {
    reference: admission.reference,
    studentName: admission.student_name,
    level: admission.level,
    status: admission.status,
    submittedAt: admission.submitted_at,
    decisionAt: admission.decision_at,
    decisionNote: admission.decision_note ?? null,
    photoThumb: admission.photo_thumb ?? null,
    school: {
      name: admission.school_name ?? 'Établissement',
      city: admission.school_city ?? null,
      phone: admission.school_phone ?? null,
      email: admission.school_email ?? null,
      currency: admission.school_currency ?? 'FCFA',
      testFeeNote: admission.school_fee_note ?? null,
    },
    testFee: Number(admission.test_fee ?? 0),
    testFeeStatus: admission.test_fee_status ?? 'non_requis',
    // Paiement en ligne proposé seulement si l'école l'a activé et que le pays est ouvert.
    onlinePayment: onlinePaymentOf(admission),
    testFeeMethod: admission.test_fee_method ?? null,
    testDate: admission.test_date ?? null,
    testTime: admission.test_time ?? null,
    testPlace: admission.test_place ?? null,
    testNote: admission.test_note ?? null,
    documents,
    payments,
  };
}

/** Consultation du dossier (lien privé reçu par e-mail). */
router.get('/admissions/:token', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ dossier: dossierPublic(dossierByToken(req.params.token)) });
}));

/** La famille ajoute une photo ou des documents après l'envoi de la demande. */
function replayAdmissionDocuments(record, admission, res) {
  if (record.operation !== 'public.admission.documents' || record.entityId !== admission.id) {
    throw conflict('Cette clé de reprise a déjà servi à une autre opération.');
  }
  const saved = savedMutationResponse(record);
  if (!saved) throw conflict('La reprise des pièces jointes nécessite une vérification manuelle.');
  return res.status(200).json(saved);
}

router.post('/admissions/:token/documents', asyncHandler(async (req, res) => {
  const admission = dossierByToken(req.params.token);
  const data = parseBody(z.object({
    documents: z.array(z.object({
      kind: z.string().max(30).optional(),
      label: z.string().max(120).nullable().optional(),
      fileName: z.string().max(160).nullable().optional(),
      data: z.string().min(32),
    })).min(1).max(5),
    clientMutationId: z.string().trim().min(8).max(100).optional(),
  }), req.body);
  const mutationId = normalizeClientMutationId(data.clientMutationId);
  if (data.clientMutationId && !mutationId) throw badRequest('Clé de reprise invalide.');
  if (mutationId) {
    const prior = findClientMutation({ schoolId: admission.school_id, actorId: 'public', mutationId });
    if (prior) return replayAdmissionDocuments(prior, admission, res);
  }

  const documents = cleanDocuments(data.documents);
  const ts = now();
  let responseBody;
  let replayRecord = null;
  db.exec('BEGIN IMMEDIATE');
  try {
    const prior = mutationId
      ? findClientMutation({ schoolId: admission.school_id, actorId: 'public', mutationId })
      : null;
    if (prior) {
      db.exec('COMMIT');
      replayRecord = prior;
    } else {
      const existing = Number(get('SELECT COUNT(*) AS c FROM admission_documents WHERE admission_id = ?', admission.id)?.c ?? 0);
      if (existing + documents.length > 8) throw badRequest('Ce dossier ne peut pas dépasser 8 pièces jointes.');
      for (const doc of documents) {
        run(
          `INSERT INTO admission_documents (id, admission_id, school_id, kind, label, file_name, mime, size, data, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          uid('doc'), admission.id, admission.school_id, doc.kind, doc.label, doc.fileName, doc.mime, doc.size, doc.data, ts,
        );
      }
      run('UPDATE admissions SET updated_at = ? WHERE id = ?', ts, admission.id);
      responseBody = { ok: true, dossier: dossierPublic(dossierByToken(req.params.token)) };
      if (mutationId) saveClientMutation({
        schoolId: admission.school_id, actorId: 'public', mutationId,
        operation: 'public.admission.documents', entityId: admission.id, response: responseBody,
      });
      db.exec('COMMIT');
    }
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  if (replayRecord) return replayAdmissionDocuments(replayRecord, admission, res);

  void notifyStaff({
    schoolId: admission.school_id,
    roles: ['admin'],
    kind: 'admission',
    title: 'Pièces ajoutées à un dossier',
    body: `${admission.student_name} (réf. ${admission.reference}) : ${documents.length} nouveau(x) document(s).`,
    link: '/app/inscriptions',
  }).catch(() => null);
  res.status(201).json(responseBody);
}));

/** Devis public des frais fixes d'inscription avant toute redirection Checkout. */
router.get('/admissions/:token/payment-quote', asyncHandler(async (req, res) => {
  const admission = dossierByToken(req.params.token);
  if (!['a_payer', 'en_attente'].includes(admission.test_fee_status)) throw conflict('Ces frais ne sont pas à régler.');
  const operator = String(req.query.operator ?? '').toUpperCase();
  const tenant = get('SELECT * FROM tenants WHERE id = ?', admission.school_id);
  const currency = String(tenant?.currency ?? admission.school_currency ?? 'XAF').toUpperCase();
  const principalMinor = toMinor(admission.test_fee ?? 0, currency);
  const quote = familyPaymentQuote({ principalMinor, country: tenant?.country_code, currency, operator });
  if (!quote) throw badRequest(`Aucun devis public Monerails vérifié pour ${tenant?.country_code ?? 'ce pays'} / ${operator || 'cet opérateur'}.`);
  res.json({ quote });
}));

/**
 * Confirmation d'un règlement en ligne depuis le dossier famille.
 * Le serveur interroge Monerails : la page ne peut pas s'auto-déclarer payée.
 */
router.post('/admissions/:token/confirm', asyncHandler(async (req, res) => {
  const admission = dossierByToken(req.params.token);
  const latestPayment = all(
    `SELECT reference, status FROM admission_payments WHERE admission_id = ? AND provider = 'monerails'
       ORDER BY created_at DESC LIMIT 1`, admission.id,
  )[0];
  let outcome = { ok: false, state: 'inconnu' };
  if (latestPayment?.status === 'paye') {
    // Le webhook peut avoir confirmé le paiement avant le retour du navigateur.
    outcome = { ok: true, state: 'paye', alreadyConfirmed: true };
  } else if (latestPayment?.status === 'echec') {
    outcome = { ok: false, state: 'echec' };
  } else if (latestPayment?.status === 'en_attente') {
    const { reconcileSchoolCollection } = await import('../collections.js');
    outcome = await reconcileSchoolCollection(latestPayment.reference);
  }
  res.json({ ok: outcome.ok, check: outcome.state, dossier: dossierPublic(dossierByToken(req.params.token)) });
}));

/* ---------------------------- Frais de test ------------------------------ */

/**
 * Règlement des frais de test.
 *
 * `sur_place` : l'établissement encaisse lors du passage de la famille (rien
 * n'est marqué payé avant confirmation côté école).
 * `momo` : une demande de paiement Mobile Money est enregistrée ; elle passe en
 * « payé » quand l'établissement confirme la réception (ou via le webhook de
 * l'opérateur quand les clés sont configurées).
 */
/* ----- Frais d'inscription en RDC : OPT Gateway (carte USD/CDF ou mobile money CDF) ----- */

const optgatewayAdmissionSchema = z.object({
  method: z.enum(['card', 'mobile_money']),
  currency: z.enum(['USD', 'CDF']).optional(),
  phone: z.string().trim().max(40).nullable().optional(),
}).strict();

router.post('/admissions/:token/pay-optgateway', asyncHandler(async (req, res) => {
  const admission = dossierByToken(req.params.token);
  const data = parseBody(optgatewayAdmissionSchema, req.body);
  const amount = Number(admission.test_fee ?? 0);
  if (!amount) throw badRequest('Cet établissement ne demande pas de frais d’inscription.');
  if (admission.test_fee_status === 'paye') throw conflict('Les frais d’inscription sont déjà réglés.');
  if (!['a_payer', 'en_attente'].includes(admission.test_fee_status)) {
    throw badRequest('Les frais d’inscription ne sont pas attendus pour ce dossier.');
  }
  const settings = get('SELECT online_collection FROM finance_settings WHERE school_id = ?', admission.school_id);
  if (Number(settings?.online_collection ?? 0) !== 1 || !tenantFeatureEnabled(admission.school_id, 'paiements_famille_en_ligne')) {
    throw badRequest("Cet établissement n'a pas activé le paiement en ligne.");
  }
  const tenant = get('SELECT * FROM tenants WHERE id = ?', admission.school_id);
  const options = optgatewayCollectionOptions(tenant);
  if (!options.available) throw badRequest('Le paiement OPT Gateway n’est pas disponible pour cet établissement.');
  if (data.method === 'card' && (!options.card || !data.currency)) {
    throw badRequest('Choisissez la devise de la carte (USD ou CDF) ; le paiement par carte OPT doit être activé.');
  }
  if (data.method === 'mobile_money' && (!options.mobileMoney || !data.phone)) {
    throw badRequest('Le mobile money OPT Gateway doit être activé et votre numéro renseigné.');
  }
  const currency = data.method === 'mobile_money' ? 'CDF' : data.currency;
  const schoolCurrency = String(tenant.currency ?? 'CDF').toUpperCase();
  const major = convertMajor(amount, schoolCurrency, currency);
  const amountMinor = toMinor(major, currency);
  const pending = get("SELECT reference FROM admission_payments WHERE admission_id = ? AND status = 'en_attente' LIMIT 1", admission.id);
  if (pending) throw conflict(`Un paiement (${pending.reference}) est déjà en attente. Vérifiez-le avant d’en lancer un autre.`);

  const reference = newOptReference();
  openAdmissionOptgatewayPayment({
    admission, reference, amountMajor: major, currency, method: data.method, phone: data.phone ?? null,
  });
  let started;
  try {
    started = await startOptgatewayCollection({
      tenant, reference, amountMinor, currency, method: data.method,
      phone: data.method === 'mobile_money' ? data.phone : null,
      description: `Frais d’inscription — ${admission.student_name}`.slice(0, 200),
      payload: { kind: 'admission', admissionId: admission.id, method: data.method },
      returnUrlFor: (ref) => `${publicAppUrl()}/dossier/${encodeURIComponent(req.params.token)}?paiement=reussi&ref=${encodeURIComponent(ref)}`,
    });
  } catch (error) {
    failAdmissionOptgatewayPayment(admission.id, reference);
    if (error.status && error.status < 500) throw badRequest(error.message);
    throw error;
  }
  res.status(201).json({
    ok: true, reference, url: started.url, waiting: started.waiting,
    message: started.waiting ? 'Validez le paiement sur votre téléphone.' : 'Redirection vers la page sécurisée OPT Gateway.',
  });
}));

router.post('/admissions/:token/optgateway-refresh', asyncHandler(async (req, res) => {
  const admission = dossierByToken(req.params.token);
  const { reference } = parseBody(z.object({ reference: z.string().trim().min(3).max(60) }).strict(), req.body);
  const intent = get("SELECT * FROM payment_intents WHERE provider = 'optgateway' AND reference = ? AND school_id = ?",
    reference, admission.school_id);
  let payload = {};
  try { payload = JSON.parse(intent?.payload || '{}'); } catch { payload = {}; }
  if (!intent || payload.admissionId !== admission.id) throw notFound('Paiement introuvable.');
  const result = await refreshOptgatewayIntent(intent);
  const fresh = get('SELECT test_fee_status FROM admissions WHERE id = ?', admission.id);
  res.json({ status: result.status, feeStatus: fresh?.test_fee_status ?? null });
}));

router.post('/admissions/:token/pay', asyncHandler(async (req, res) => {
  const admission = dossierByToken(req.params.token);
  const data = parseBody(z.object({
    // `en_ligne` : page Monerails (Mobile Money ou carte), confirmée par webhook.
    method: z.enum(['momo', 'sur_place', 'en_ligne']).default('momo'),
    provider: z.enum(['mtn', 'airtel', 'orange']).nullable().optional(),
    operator: z.string().trim().min(2).max(32).optional(),
    phone: z.string().trim().max(40).nullable().optional(),
  }), req.body);

  const amount = Number(admission.test_fee ?? 0);
  if (!amount) throw badRequest('Cet établissement ne demande pas de frais d’inscription.');
  if (admission.test_fee_status === 'paye') throw conflict('Les frais d’inscription sont déjà réglés.');
  if (!['a_payer', 'en_attente'].includes(admission.test_fee_status)) {
    throw badRequest('Les frais d’inscription ne sont pas attendus pour ce dossier.');
  }

  // RDC : tout encaissement de la plateforme passe par OPT Gateway (route dédiée) ; Monerails et l'annonce « momo » sont fermés.
  if (data.method !== 'sur_place') {
    const feeTenant = get('SELECT country_code FROM tenants WHERE id = ?', admission.school_id);
    if (String(feeTenant?.country_code ?? '').toUpperCase() === 'CD') {
      throw badRequest('Pour la RDC, les frais d’inscription se règlent par OPT Gateway (carte ou mobile money).');
    }
  }

  /*
   * Paiement en ligne réel : l'école doit avoir activé l'encaissement en ligne,
   * et son pays doit être ouvert par la plateforme. Le montant est encaissé sur
   * le compte de l'école ; le dossier passe en « payé » au webhook signé.
   */
  if (data.method === 'en_ligne') {
    const settings = get('SELECT online_collection FROM finance_settings WHERE school_id = ?', admission.school_id);
    if (Number(settings?.online_collection ?? 0) !== 1 || !tenantFeatureEnabled(admission.school_id, 'paiements_famille_en_ligne')) {
      throw badRequest("Cet établissement n'a pas activé le paiement en ligne. Choisissez « sur place » ou « Mobile Money ».");
    }
    if (!data.operator) throw badRequest('Choisissez un opérateur et vérifiez le devis avant de payer en ligne.');
    const tenant = get('SELECT * FROM tenants WHERE id = ?', admission.school_id);
    if (!tenant) throw notFound('Établissement introuvable.');
    const currency = String(tenant.currency ?? 'XAF').toUpperCase();
    const principalMinor = toMinor(amount, currency);
    const requestedQuote = familyPaymentQuote({ principalMinor, country: tenant.country_code, currency, operator: data.operator });
    if (!requestedQuote) throw badRequest(`Aucun tarif Monerails vérifié pour ${tenant.country_code ?? 'ce pays'} / ${data.operator}.`);

    let payment;
    const timestamp = now();
    db.exec('BEGIN IMMEDIATE');
    try {
      const currentAdmission = get('SELECT test_fee_status FROM admissions WHERE id = ?', admission.id);
      if (!currentAdmission) throw notFound('Dossier d’inscription introuvable.');
      if (currentAdmission.test_fee_status === 'paye') throw conflict('Les frais d’inscription sont déjà réglés.');
      if (!['a_payer', 'en_attente'].includes(currentAdmission.test_fee_status)) {
        throw badRequest('Les frais d’inscription ne sont pas attendus pour ce dossier.');
      }
      const otherPending = get(
        "SELECT reference, method FROM admission_payments WHERE admission_id = ? AND status = 'en_attente' AND COALESCE(provider, '') <> 'monerails' ORDER BY created_at DESC LIMIT 1",
        admission.id,
      );
      if (otherPending) throw conflict(`Un autre paiement (${otherPending.reference}) est déjà en attente. Vérifiez-le avant de choisir un autre moyen.`);
      payment = get(
        "SELECT * FROM admission_payments WHERE admission_id = ? AND provider = 'monerails' AND status = 'en_attente' ORDER BY created_at DESC LIMIT 1",
        admission.id,
      );
      if (!payment) {
        const reference = `ADM-${uid('pay').slice(-10).toUpperCase()}`;
        run(
          `INSERT INTO admission_payments (id, admission_id, school_id, reference, amount, currency, method,
             provider, phone, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'Mobile Money', 'monerails', ?, 'en_attente', ?)`,
          uid('adp'), admission.id, admission.school_id, reference,
          fromMinor(requestedQuote.principalMinor, currency), currency,
          data.phone ?? admission.guardian_phone ?? null, timestamp,
        );
        payment = get('SELECT * FROM admission_payments WHERE reference = ? AND admission_id = ?', reference, admission.id);
      }
      run(
        "UPDATE admissions SET test_fee_status = 'en_attente', test_fee_method = 'Mobile Money (en ligne)', updated_at = ? WHERE id = ?",
        timestamp, admission.id,
      );
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }

    const intent = get(
      "SELECT * FROM payment_intents WHERE reference = ? AND school_id = ? AND provider = 'monerails'",
      payment.reference, admission.school_id,
    );
    const stored = storedAdmissionQuote(intent);
    if (intent && stored.payload.admissionId && stored.payload.admissionId !== admission.id) {
      throw conflict('La référence de paiement ne correspond pas à ce dossier. Contactez l’établissement.');
    }
    if (stored.payload.operator && String(stored.payload.operator).toUpperCase() !== String(data.operator).toUpperCase()) {
      throw conflict(`Un paiement est déjà en attente avec ${stored.payload.operator}. Reprenez ce paiement avant d’en choisir un autre opérateur.`);
    }
    if (intent && intent.status === 'echec') {
      db.exec('BEGIN IMMEDIATE');
      try {
        run("UPDATE admission_payments SET status = 'echec' WHERE id = ? AND status = 'en_attente'", payment.id);
        const stillPending = get("SELECT 1 AS x FROM admission_payments WHERE admission_id = ? AND status = 'en_attente' LIMIT 1", admission.id);
        const alreadyPaid = get("SELECT 1 AS x FROM admission_payments WHERE admission_id = ? AND status = 'paye' LIMIT 1", admission.id);
        if (!stillPending && !alreadyPaid) run(
          "UPDATE admissions SET test_fee_status = 'a_payer', test_fee_method = NULL, updated_at = ? WHERE id = ?",
          now(), admission.id,
        );
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      throw conflict('Cette tentative Monerails a échoué. Actualisez le dossier puis relancez un nouveau paiement.');
    }

    const effectiveQuote = stored.quote ?? requestedQuote;
    const effectiveOperator = effectiveQuote.operator ?? data.operator;
    db.exec('BEGIN IMMEDIATE');
    try {
      run(
        "UPDATE admission_payments SET amount = ?, currency = ?, phone = COALESCE(?, phone) WHERE id = ? AND status = 'en_attente'",
        fromMinor(effectiveQuote.principalMinor, currency), currency,
        data.phone ?? admission.guardian_phone ?? null, payment.id,
      );
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    const { startAdmissionCheckout } = await import('../collections.js');
    const checkout = await startAdmissionCheckout({
      tenant, admission, amountMinor: effectiveQuote.principalMinor,
      operator: effectiveOperator, reference: payment.reference, quote: effectiveQuote,
    });
    if (!checkout.ok) {
      if (checkout.uncertain) {
        return res.status(202).json({
          ok: true, status: 'en_attente', uncertain: true, reference: payment.reference,
          amountMinor: effectiveQuote.principalMinor, totalMinor: effectiveQuote.totalMinor,
          surchargeMinor: effectiveQuote.surchargeMinor, amount: fromMinor(effectiveQuote.principalMinor, currency),
          currency, operator: effectiveOperator, checkoutUrl: null, quote: effectiveQuote,
          message: 'La réponse Monerails est incertaine. Aucun nouveau paiement ne sera créé; réessayez ou vérifiez ce dossier.',
        });
      }
      if (checkout.definitive || !intent) {
        db.exec('BEGIN IMMEDIATE');
        try {
          run("UPDATE admission_payments SET status = 'echec' WHERE id = ? AND status = 'en_attente'", payment.id);
          const stillPending = get("SELECT 1 AS x FROM admission_payments WHERE admission_id = ? AND status = 'en_attente' LIMIT 1", admission.id);
          const alreadyPaid = get("SELECT 1 AS x FROM admission_payments WHERE admission_id = ? AND status = 'paye' LIMIT 1", admission.id);
          if (!stillPending && !alreadyPaid) run(
            "UPDATE admissions SET test_fee_status = 'a_payer', test_fee_method = NULL, updated_at = ? WHERE id = ?",
            now(), admission.id,
          );
          db.exec('COMMIT');
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      }
      throw badRequest(checkout.error);
    }
    res.status(intent ? 200 : 201).json({
      ok: true,
      status: checkout.alreadyPaid ? 'paye' : 'en_attente',
      reference: payment.reference,
      amountMinor: effectiveQuote.principalMinor,
      totalMinor: effectiveQuote.totalMinor,
      surchargeMinor: effectiveQuote.surchargeMinor,
      amount: fromMinor(effectiveQuote.principalMinor, currency),
      currency,
      operator: effectiveOperator,
      checkoutUrl: checkout.url,
      quote: effectiveQuote,
      message: checkout.alreadyPaid
        ? 'Ce paiement est déjà confirmé.'
        : "Le total affiché inclut le principal scolaire et les frais Monerails estimés. Le paiement sera confirmé par webhook signé.",
    });
    return;
  }

  const ts = now();
  const reference = makeReference('FRT', 'admission_payments');
  const status = data.method === 'momo' ? 'en_attente' : 'sur_place';

  run(
    `INSERT INTO admission_payments (id, admission_id, school_id, reference, amount, currency, method, provider, phone, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    uid('adp'), admission.id, admission.school_id, reference, amount,
    admission.school_currency ?? 'FCFA', data.method === 'momo' ? 'Mobile Money' : 'Sur place',
    data.provider ?? null, data.phone ?? null, status, ts,
  );
  run(
    'UPDATE admissions SET test_fee_status = ?, test_fee_method = ?, updated_at = ? WHERE id = ?',
    data.method === 'momo' ? 'en_attente' : 'a_payer',
    data.method === 'momo' ? 'Mobile Money' : 'Sur place',
    ts, admission.id,
  );

  void notifyStaff({
    schoolId: admission.school_id,
    roles: ['admin'],
    kind: 'admission',
    title: data.method === 'momo' ? 'Frais de test — paiement annoncé' : 'Frais de test — règlement sur place',
    body: `${admission.student_name} (réf. ${admission.reference}) : ${amount} ${admission.school_currency ?? 'FCFA'}`
      + `${data.method === 'momo' ? ` par Mobile Money${data.provider ? ` (${data.provider})` : ''}` : ' annoncés sur place'}.`,
    link: '/app/inscriptions',
  }).catch(() => null);

  res.status(201).json({
    ok: true,
    status: data.method === 'momo' ? 'en_attente' : 'sur_place',
    reference,
    message: data.method === 'momo'
      ? `Demande de paiement enregistrée (${amount} ${admission.school_currency ?? 'FCFA'}). `
        + "L'établissement confirme la réception, vous recevrez alors la confirmation."
      : `Règlement sur place noté (${amount} ${admission.school_currency ?? 'FCFA'}). `
        + "Présentez-vous à l'établissement : il encaissera les frais et vous remettra un reçu.",
    dossier: dossierPublic(dossierByToken(req.params.token)),
  });
}));

export default router;
