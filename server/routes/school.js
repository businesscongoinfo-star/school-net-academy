/**
 * Fiche de l'établissement, vue par sa direction.
 *
 * C'est ici que l'école décide de sa présence dans l'annuaire public : ville,
 * présentation, ouverture aux demandes d'inscription. Les familles ne voient
 * que ces informations publiques.
 */
import { Router } from 'express';
import { z } from 'zod';
import { get, run, now } from '../db.js';
import { asyncHandler, parseBody, forbidden, schoolIdOf, badRequest } from '../helpers.js';
import {
  COUNTRY_PROFILES, createReportModelRequest, listReportModelRequests, reportProfileFor, reportSettingsOf,
  REFERENCE_MAX_CHARS, saveReportSettings,
} from '../reportProfiles.js';
import { brandingOf, cleanImage, clearBrandingCache } from '../branding.js';
import { listTenantBackups, listTenantReports } from '../tenantBackups.js';

const router = Router();

function loadSchool(req) {
  const schoolId = schoolIdOf(req.user);
  if (!schoolId) throw badRequest("Votre compte n'est rattaché à aucun établissement.");
  const school = get('SELECT * FROM tenants WHERE id = ?', schoolId);
  if (!school) throw badRequest('Établissement introuvable.');
  return school;
}

const shape = (school) => ({
  id: school.id,
  name: school.name,
  kind: school.kind,
  city: school.city ?? null,
  country: school.country,
  countryCode: school.country_code,
  currency: school.currency,
  email: school.email ?? null,
  phone: school.phone ?? null,
  presentation: school.presentation ?? null,
  publicListing: Number(school.public_listing ?? 1) === 1,
  admissionsOpen: Number(school.admissions_open ?? 1) === 1,
  testFee: Number(school.test_fee ?? 0),
  testFeeNote: school.test_fee_note ?? null,
  testFeeRequired: Number(school.test_fee_required ?? 0) === 1,
  plan: school.plan ?? null,
  status: school.status,
  // Identité visuelle : logo, signature et cachet apposés sur les cartes et
  // les documents remis aux familles.
  logo: school.logo_url ?? null,
  signature: school.signature_url ?? null,
  stamp: school.stamp_url ?? null,
  cardSignerName: school.card_signer_name ?? null,
  cardSignerTitle: school.card_signer_title ?? null,
});

/** Bilans hebdomadaires et sauvegardes quotidiennes de l'établissement, consultables dans l'application. */
router.get('/continuity', asyncHandler(async (req, res) => {
  if (req.user?.role !== 'admin') throw forbidden('Seule la direction consulte les bilans et sauvegardes.');
  const tenantId = schoolIdOf(req.user);
  if (!tenantId) throw forbidden('Aucun établissement rattaché à ce compte.');
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    reports: listTenantReports(tenantId),
    backups: listTenantBackups(tenantId),
    note: 'Une sauvegarde est envoyée chaque jour par e-mail à la direction, sans copie conservée sur le serveur. Le bilan couvre la semaine précédente.',
  });
}));

router.get('/profile', asyncHandler(async (req, res) => {
  res.json({ school: shape(loadSchool(req)) });
}));

const patchSchema = z.object({
  name: z.string().trim().min(3, "Nom de l'établissement requis.").max(120).optional(),
  city: z.string().trim().max(80).nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  email: z.string().trim().email('Adresse e-mail invalide.').max(160).nullable().optional(),
  presentation: z.string().trim().max(600).nullable().optional(),
  publicListing: z.boolean().optional(),
  admissionsOpen: z.boolean().optional(),
  testFee: z.number().int().min(0).max(500_000).optional(),
  testFeeNote: z.string().trim().max(240).nullable().optional(),
  testFeeRequired: z.boolean().optional(),
});

router.patch('/profile', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden('Seule la direction peut modifier la fiche de l’établissement.');
  const school = loadSchool(req);
  const data = parseBody(patchSchema, req.body);

  const fields = [];
  const params = [];
  const map = {
    name: 'name', city: 'city', phone: 'phone', email: 'email', presentation: 'presentation',
  };
  for (const [key, column] of Object.entries(map)) {
    if (data[key] !== undefined) {
      fields.push(`${column} = ?`);
      params.push(data[key] === '' ? null : data[key]);
    }
  }
  if (data.publicListing !== undefined) {
    fields.push('public_listing = ?');
    params.push(data.publicListing ? 1 : 0);
  }
  if (data.testFee !== undefined) { fields.push('test_fee = ?'); params.push(data.testFee); }
  if (data.testFeeNote !== undefined) { fields.push('test_fee_note = ?'); params.push(data.testFeeNote); }
  if (data.testFeeRequired !== undefined) {
    fields.push('test_fee_required = ?');
    params.push(data.testFeeRequired ? 1 : 0);
  }
  if (data.admissionsOpen !== undefined) {
    fields.push('admissions_open = ?');
    params.push(data.admissionsOpen ? 1 : 0);
  }
  if (!fields.length) throw badRequest('Aucune modification fournie.');

  fields.push('updated_at = ?');
  params.push(now(), school.id);
  run(`UPDATE tenants SET ${fields.join(', ')} WHERE id = ?`, ...params);

  res.json({ ok: true, school: shape(get('SELECT * FROM tenants WHERE id = ?', school.id)) });
}));

/* ---------------------- Identité visuelle des documents ------------------- */

/**
 * Logo, signature et cachet de l'établissement.
 *
 * L'école dépose ses images une fois : elles apparaissent ensuite sur chaque
 * carte scolaire (recto et verso), sur la page publique de vérification et sur
 * les documents qu'elle imprime. Seule la direction peut les modifier — c'est
 * elle qui engage l'établissement en apposant sa signature.
 */
router.put('/branding', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') {
    throw forbidden('Seule la direction peut modifier l’identité de l’établissement.');
  }
  const school = loadSchool(req);
  const data = parseBody(z.object({
    logo: z.string().max(300_000).nullable().optional(),
    signature: z.string().max(300_000).nullable().optional(),
    stamp: z.string().max(300_000).nullable().optional(),
    cardSignerName: z.string().trim().max(80).nullable().optional(),
    cardSignerTitle: z.string().trim().max(80).nullable().optional(),
  }), req.body);

  const fields = [];
  const params = [];
  for (const [key, column, label] of [
    ['logo', 'logo_url', 'Le logo'],
    ['signature', 'signature_url', 'La signature'],
    ['stamp', 'stamp_url', 'Le cachet'],
  ]) {
    const image = cleanImage(data[key], label);
    if (image !== undefined) { fields.push(`${column} = ?`); params.push(image); }
  }
  for (const [key, column] of [['cardSignerName', 'card_signer_name'], ['cardSignerTitle', 'card_signer_title']]) {
    if (data[key] !== undefined) {
      fields.push(`${column} = ?`);
      params.push(data[key] === '' ? null : data[key]);
    }
  }
  if (!fields.length) throw badRequest('Aucune modification fournie.');

  fields.push('updated_at = ?');
  params.push(now(), school.id);
  run(`UPDATE tenants SET ${fields.join(', ')} WHERE id = ?`, ...params);
  clearBrandingCache(school.id);

  const updated = get('SELECT * FROM tenants WHERE id = ?', school.id);
  res.json({ ok: true, school: shape(updated), branding: brandingOf(school.id) });
}));

/* ------------------------- Modèle de bulletin ----------------------------- */

/** Profils de départ intégrés; l’interface ajoute aussi tous les pays School Net. */
router.get('/report-profile', asyncHandler(async (req, res) => {
  const school = loadSchool(req);
  res.json({
    profile: reportProfileFor(school.id, { countryCode: school.country_code, country: school.country }),
    settings: reportSettingsOf(school.id),
    modelRequests: listReportModelRequests({ schoolId: school.id }),
    countries: Object.values(COUNTRY_PROFILES).map((entry) => ({
      code: entry.code, country: entry.country, ministry: entry.ministry,
      scale: entry.scale, passing: entry.passing, periodLabel: entry.periodLabel, periods: entry.periods,
    })),
  });
}));

/**
 * La direction envoie la photo ou le scan de son bulletin officiel. La super-administration
 * le valide ; en attendant, le bulletin reste sur le modèle générique, signalé comme tel.
 */
router.post('/report-profile/model-requests', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden('Seule la direction peut envoyer le modèle officiel.');
  const school = loadSchool(req);
  const data = parseBody(z.object({
    reference: z.string().min(1).max(REFERENCE_MAX_CHARS + 100),
    referenceName: z.string().trim().max(120).nullable().optional(),
    note: z.string().trim().max(500).nullable().optional(),
  }), req.body);
  const request = createReportModelRequest(school.id, {
    reference: data.reference, referenceName: data.referenceName ?? null, note: data.note ?? null,
  }, { req, userId: req.user.id });
  res.status(201).json({ ok: true, request, modelRequests: listReportModelRequests({ schoolId: school.id }) });
}));

/**
 * Réglages du bulletin : la direction choisit un pays, puis personnalise
 * l’échelle, le seuil de réussite, les périodes et les en-têtes imprimés.
 */
router.put('/report-profile', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden('Seule la direction peut régler le bulletin.');
  const school = loadSchool(req);
  const data = parseBody(z.object({
    countryCode: z.string().trim().regex(/^[A-Za-z]{2}$/, 'Choisissez un pays de la liste.').nullable().optional(),
    scale: z.coerce.number().finite().multipleOf(0.5).min(1).max(100).optional(),
    passingScore: z.coerce.number().finite().multipleOf(0.5).min(0).max(100).optional(),
    periodLabel: z.string().trim().max(24).nullable().optional(),
    periods: z.coerce.number().int().min(1).max(12).optional(),
    ministry: z.string().trim().max(220).nullable().optional(),
    division: z.string().trim().max(160).nullable().optional(),
  }), req.body);
  const currentProfile = reportProfileFor(school.id, {
    countryCode: school.country_code, country: school.country,
  });
  const effectiveScale = data.scale ?? currentProfile.scale;
  const effectivePassing = data.passingScore ?? currentProfile.passing;
  if (effectivePassing > effectiveScale) {
    throw badRequest('Le seuil de réussite ne peut pas dépasser l’échelle du bulletin.');
  }

  saveReportSettings(school.id, data);
  run('UPDATE tenants SET updated_at = ? WHERE id = ?', now(), school.id);
  res.json({
    ok: true,
    profile: reportProfileFor(school.id, { countryCode: school.country_code, country: school.country }),
    settings: reportSettingsOf(school.id),
  });
}));

export default router;
