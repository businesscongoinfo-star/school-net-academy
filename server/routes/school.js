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
});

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

export default router;
