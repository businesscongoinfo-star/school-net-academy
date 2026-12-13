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
import { all, get, run, now, uid } from '../db.js';
import { collectionTarget } from '../paymentNetwork.js';
import { parseBody, asyncHandler, badRequest, notFound, conflict, makeReference } from '../helpers.js';
import { accessState } from '../platform.js';
import { notifyStaff } from '../notify.js';
import { sendMail, renderEmail } from '../mailer.js';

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
router.get('/schools', asyncHandler(async (req, res) => {
  const search = String(req.query.search ?? '').trim().toLowerCase();
  const kind = String(req.query.kind ?? '').trim();
  const country = String(req.query.country ?? '').trim().toLowerCase();

  const rows = all("SELECT * FROM tenants WHERE status <> 'archive' ORDER BY name COLLATE NOCASE");
  const maps = countsMaps();
  const items = rows
    .filter(isListed)
    .filter((tenant) => (kind ? tenant.kind === kind : true))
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

  res.setHeader('Cache-Control', 'public, max-age=60');
  res.json({
    items,
    total: items.length,
    countries,
    kinds: Object.entries(KIND_LABEL).map(([id, label]) => ({ id, label })),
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

  res.setHeader('Cache-Control', 'public, max-age=60');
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

router.post('/schools/:id/admissions', asyncHandler(async (req, res) => {
  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.ip || 'inconnu';
  if (!rateLimit(`${ip}:${req.params.id}`)) {
    throw badRequest("Trop de demandes envoyées depuis cette connexion. Réessayez dans une heure.");
  }

  const tenant = get('SELECT * FROM tenants WHERE id = ?', req.params.id);
  if (!isListed(tenant)) throw notFound("Cet établissement n'est pas disponible dans l'annuaire.");
  if (Number(tenant.admissions_open ?? 1) === 0) {
    throw badRequest(`${tenant.name} ne prend pas de demande en ligne pour le moment.`);
  }

  const data = parseBody(requestSchema, req.body);
  if (data.consent !== true) {
    throw badRequest("Merci d'accepter la transmission de votre demande à l'établissement.");
  }
  if (!data.guardianEmail && !data.guardianPhone) {
    throw badRequest('Indiquez au moins un e-mail ou un téléphone pour recevoir la décision.');
  }

  const photo = cleanImage(data.photo, 'La photo de l’enfant');
  const photoThumb = cleanImage(data.photoThumb, 'La vignette de la photo');
  const documents = cleanDocuments(data.documents ?? []);
  const testFee = Number(tenant.test_fee ?? 0);
  const testFeeStatus = testFee > 0 ? 'a_payer' : 'non_requis';

  // Même famille, même enfant, dossier encore ouvert : on ne crée pas de doublon.
  const existing = get(
    `SELECT id, reference FROM admissions
      WHERE school_id = ? AND lower(student_name) = lower(?)
        AND status IN ('en_attente', 'en_revue')
        AND COALESCE(lower(guardian_email), '') IN (?, ?)
      ORDER BY submitted_at DESC LIMIT 1`,
    tenant.id, data.studentName, String(data.guardianEmail ?? '').toLowerCase(), '',
  );
  if (existing) {
    const previous = get('SELECT public_token, test_fee, test_fee_status FROM admissions WHERE id = ?', existing.id);
    res.json({
      ok: true,
      duplicate: true,
      reference: existing.reference,
      token: previous?.public_token ?? null,
      testFee: Number(previous?.test_fee ?? 0),
      testFeeStatus: previous?.test_fee_status ?? 'non_requis',
      message: 'Votre demande est déjà transmise à l’établissement. Il vous répondra rapidement.',
      school: { name: tenant.name, phone: tenant.phone ?? null, email: tenant.email ?? null },
    });
    return;
  }

  const id = uid('adm');
  const ts = now();
  const reference = makeReference('INS', 'admissions');
  const token = uid('suivi') + uid('');
  run(
    `INSERT INTO admissions (id, reference, student_name, birth_date, gender, level, guardian_name,
       guardian_phone, guardian_email, previous_school, status, source, submitted_at, decision_at, notes,
       school_id, created_at, updated_at, photo_url, photo_thumb, public_token,
       test_fee, test_fee_status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'en_attente', 'Annuaire public', ?, NULL, ?, ?, ?, ?,
       ?, ?, ?, ?, ?)`,
    id, reference, data.studentName, data.birthDate ?? null, data.gender, data.level, data.guardianName,
    data.guardianPhone ?? null, data.guardianEmail ?? null, data.previousSchool ?? null,
    ts, data.notes ?? null, tenant.id, ts, ts,
    photo, photoThumb, token, testFee, testFeeStatus,
  );

  // Pièces jointes (photo, bulletins, acte de naissance…).
  for (const doc of documents) {
    run(
      `INSERT INTO admission_documents (id, admission_id, school_id, kind, label, file_name, mime, size, data, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      uid('doc'), id, tenant.id, doc.kind, doc.label, doc.fileName, doc.mime, doc.size, doc.data, ts,
    );
  }

  // La direction est prévenue immédiatement (notification + e-mail).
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

  // Accusé de réception à la famille : elle sait tout de suite que le dossier existe.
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
          { html: `La demande d’inscription de <strong>${data.studentName}</strong> en <strong>${data.level}</strong> a bien été transmise à <strong>${tenant.name}</strong>.` },
          { list: [
            `Référence du dossier : <strong>${reference}</strong>`,
            documents.length
              ? `${documents.length} pièce(s) jointe(s) : ${documents.map((doc) => doc.label).join(', ')}.`
              : 'Vous pouvez encore joindre la photo et les documents de l’enfant depuis le suivi du dossier.',
            testFee > 0
              ? `Frais de test : <strong>${testFee} ${tenant.currency ?? 'FCFA'}</strong>${tenant.test_fee_note ? ` — ${tenant.test_fee_note}` : ''}.`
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

  res.status(201).json({
    ok: true,
    reference,
    token,
    testFee,
    testFeeStatus,
    testFeeNote: tenant.test_fee_note ?? null,
    documents: documents.map((doc) => ({ kind: doc.kind, label: doc.label, fileName: doc.fileName })),
    message: 'Demande transmise. L’établissement vous répond après examen du dossier.',
    school: { name: tenant.name, phone: tenant.phone ?? null, email: tenant.email ?? null },
  });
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
 * Le dossier peut-il être réglé en ligne ? Dépend de trois choses : l'école a
 * activé l'encaissement en ligne, son pays est ouvert côté plateforme, et un
 * agrégateur est prêt pour ce pays.
 */
function onlinePaymentOf(admission) {
  const tenant = get('SELECT * FROM tenants WHERE id = ?', admission.school_id);
  const settings = get('SELECT online_collection FROM finance_settings WHERE school_id = ?', admission.school_id);
  const enabled = Number(settings?.online_collection ?? 0) === 1 && Boolean(tenant);
  if (!enabled) return { available: false, reason: "L'établissement n'a pas activé le paiement en ligne." };
  const target = collectionTarget(tenant);
  return target.ok
    ? { available: true, provider: target.provider.label, currency: String(tenant.currency ?? 'XAF').toUpperCase() }
    : { available: false, reason: target.reason };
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
router.post('/admissions/:token/documents', asyncHandler(async (req, res) => {
  const admission = dossierByToken(req.params.token);
  const data = parseBody(z.object({
    documents: z.array(z.object({
      kind: z.string().max(30).optional(),
      label: z.string().max(120).nullable().optional(),
      fileName: z.string().max(160).nullable().optional(),
      data: z.string().min(32),
    })).min(1).max(5),
  }), req.body);

  const existing = get('SELECT COUNT(*) AS c FROM admission_documents WHERE admission_id = ?', admission.id).c;
  if (existing >= 8) throw badRequest('Ce dossier contient déjà le maximum de pièces jointes (8).');

  const documents = cleanDocuments(data.documents);
  const ts = now();
  for (const doc of documents) {
    run(
      `INSERT INTO admission_documents (id, admission_id, school_id, kind, label, file_name, mime, size, data, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      uid('doc'), admission.id, admission.school_id, doc.kind, doc.label, doc.fileName, doc.mime, doc.size, doc.data, ts,
    );
  }
  run('UPDATE admissions SET updated_at = ? WHERE id = ?', ts, admission.id);
  void notifyStaff({
    schoolId: admission.school_id,
    roles: ['admin'],
    kind: 'admission',
    title: 'Pièces ajoutées à un dossier',
    body: `${admission.student_name} (réf. ${admission.reference}) : ${documents.length} nouveau(x) document(s).`,
    link: '/app/inscriptions',
  }).catch(() => null);

  res.status(201).json({ ok: true, dossier: dossierPublic(dossierByToken(req.params.token)) });
}));

/**
 * Confirmation d'un règlement en ligne depuis le dossier famille.
 * Le serveur interroge Monerails : la page ne peut pas s'auto-déclarer payée.
 */
router.post('/admissions/:token/confirm', asyncHandler(async (req, res) => {
  const admission = dossierByToken(req.params.token);
  const pending = all(
    `SELECT reference FROM admission_payments WHERE admission_id = ? AND provider = 'monerails'
       AND status = 'en_attente' ORDER BY created_at DESC LIMIT 1`, admission.id,
  )[0];
  const { reconcileSchoolCollection } = await import('../collections.js');
  const outcome = pending ? await reconcileSchoolCollection(pending.reference) : { ok: false, state: 'inconnu' };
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
router.post('/admissions/:token/pay', asyncHandler(async (req, res) => {
  const admission = dossierByToken(req.params.token);
  const data = parseBody(z.object({
    // `en_ligne` : page Monerails (Mobile Money ou carte), confirmée par webhook.
    method: z.enum(['momo', 'sur_place', 'en_ligne']).default('momo'),
    provider: z.enum(['mtn', 'airtel', 'orange']).nullable().optional(),
    phone: z.string().trim().max(40).nullable().optional(),
  }), req.body);

  const amount = Number(admission.test_fee ?? 0);
  if (!amount) throw badRequest('Cet établissement ne demande pas de frais d’inscription.');
  if (admission.test_fee_status === 'paye') throw conflict('Les frais d’inscription sont déjà réglés.');
  if (!['a_payer', 'en_attente'].includes(admission.test_fee_status)) {
    throw badRequest('Les frais d’inscription ne sont pas attendus pour ce dossier.');
  }

  /*
   * Paiement en ligne réel : l'école doit avoir activé l'encaissement en ligne,
   * et son pays doit être ouvert par la plateforme. Le montant est encaissé sur
   * le compte de l'école ; le dossier passe en « payé » au webhook signé.
   */
  if (data.method === 'en_ligne') {
    const settings = get('SELECT online_collection FROM finance_settings WHERE school_id = ?', admission.school_id);
    if (Number(settings?.online_collection ?? 0) !== 1) {
      throw badRequest("Cet établissement n'a pas activé le paiement en ligne. Choisissez « sur place » ou « Mobile Money ».");
    }
    const tenant = get('SELECT * FROM tenants WHERE id = ?', admission.school_id);
    const { startAdmissionCheckout } = await import('../collections.js');
    const checkout = await startAdmissionCheckout({ tenant, admission, amountMinor: amount });
    if (!checkout.ok) throw badRequest(checkout.error);
    run(
      `INSERT INTO admission_payments (id, admission_id, school_id, reference, amount, currency, method, provider, phone, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'Mobile Money', 'monerails', ?, 'en_attente', ?)`,
      uid('adp'), admission.id, admission.school_id, checkout.reference, amount,
      admission.school_currency ?? 'XAF', data.phone ?? admission.guardian_phone ?? null, now(),
    );
    run(
      'UPDATE admissions SET test_fee_status = ?, test_fee_method = ?, updated_at = ? WHERE id = ?',
      'en_attente', 'Mobile Money (en ligne)', now(), admission.id,
    );
    res.status(201).json({
      ok: true,
      status: 'en_attente',
      reference: checkout.reference,
      amount,
      currency: checkout.currency,
      checkoutUrl: checkout.url,
      message: "Page de paiement ouverte : réglez par Mobile Money ou carte, l'établissement est crédité dès confirmation.",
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
