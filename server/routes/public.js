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
import { parseBody, asyncHandler, badRequest, notFound, makeReference } from '../helpers.js';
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

function publicCard(tenant) {
  // Effectifs agrégés. Les élèves sont comptés sur `school_id` ou, à défaut,
  // sur `tenant_id` : une base restaurée avant la migration multi-écoles ne
  // doit pas afficher « 0 élève » à un établissement qui en a.
  const counts = get(
    `SELECT
       (SELECT COUNT(*) FROM students s
         WHERE (s.school_id = ? OR s.tenant_id = ?) AND s.status = 'actif') AS students,
       (SELECT COUNT(*) FROM classes c WHERE c.school_id = ?) AS classes,
       (SELECT COUNT(*) FROM teachers t WHERE t.school_id = ? AND t.status = 'actif') AS teachers`,
    tenant.id, tenant.id, tenant.id, tenant.id,
  ) ?? {};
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
    counts: {
      students: counts.students ?? 0,
      classes: counts.classes ?? 0,
      teachers: counts.teachers ?? 0,
    },
  };
}

/** Liste des établissements visibles (recherche par nom, ville, pays). */
router.get('/schools', asyncHandler(async (req, res) => {
  const search = String(req.query.search ?? '').trim().toLowerCase();
  const kind = String(req.query.kind ?? '').trim();
  const country = String(req.query.country ?? '').trim().toLowerCase();

  const rows = all("SELECT * FROM tenants WHERE status <> 'archive' ORDER BY name COLLATE NOCASE");
  const items = rows
    .filter(isListed)
    .filter((tenant) => (kind ? tenant.kind === kind : true))
    .filter((tenant) => (country ? String(tenant.country ?? '').toLowerCase() === country : true))
    .filter((tenant) => {
      if (!search) return true;
      const haystack = `${tenant.name} ${tenant.city ?? ''} ${tenant.country ?? ''}`.toLowerCase();
      return haystack.includes(search);
    })
    .map(publicCard)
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
});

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
    res.json({
      ok: true,
      duplicate: true,
      reference: existing.reference,
      message: 'Votre demande est déjà transmise à l’établissement. Il vous répondra rapidement.',
      school: { name: tenant.name, phone: tenant.phone ?? null, email: tenant.email ?? null },
    });
    return;
  }

  const id = uid('adm');
  const ts = now();
  const reference = makeReference('INS', 'admissions');
  run(
    `INSERT INTO admissions (id, reference, student_name, birth_date, gender, level, guardian_name,
       guardian_phone, guardian_email, previous_school, status, source, submitted_at, decision_at, notes,
       school_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'en_attente', 'Annuaire public', ?, NULL, ?, ?, ?, ?)`,
    id, reference, data.studentName, data.birthDate ?? null, data.gender, data.level, data.guardianName,
    data.guardianPhone ?? null, data.guardianEmail ?? null, data.previousSchool ?? null,
    ts, data.notes ?? null, tenant.id, ts, ts,
  );

  // La direction est prévenue immédiatement (notification + e-mail).
  void notifyStaff({
    schoolId: tenant.id,
    roles: ['admin'],
    kind: 'admission',
    title: 'Nouvelle demande d’inscription en ligne',
    body: `${data.studentName} — ${data.level} · parent ${data.guardianName} (réf. ${reference}).`,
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
            'L’établissement examine le dossier et vous répond par e-mail ou téléphone.',
            'Conservez cette référence pour tout échange.',
          ] },
        ],
        footnote: `Vous recevez ce message parce qu’une demande d’inscription a été déposée avec votre adresse pour ${tenant.name}.`,
      }),
    }).catch(() => null);
  }

  res.status(201).json({
    ok: true,
    reference,
    message: 'Demande transmise. L’établissement vous répond après examen du dossier.',
    school: { name: tenant.name, phone: tenant.phone ?? null, email: tenant.email ?? null },
  });
}));

export default router;
