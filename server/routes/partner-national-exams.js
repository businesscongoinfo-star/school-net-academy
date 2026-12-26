/**
 * API partenaires : résultats des examens nationaux publiés.
 * Authentification : en-tête « Authorization: Bearer <clé> ». La clé est créée par le propriétaire,
 * après un accord écrit sur les données partagées. Chaque appel est journalisé.
 */
import { Router } from 'express';
import { z } from 'zod';
import { AFRICAN_COUNTRY_BY_CODE } from '../africanCountries.js';
import { asyncHandler, badRequest, parseBody } from '../helpers.js';
import { requirePartnerKey } from '../partnerApi.js';
import { publicSessionsOf, publishedResultOf } from './national-exams.js';

const router = Router();
router.use(requirePartnerKey('national-exams:read'));

router.get('/sessions', asyncHandler(async (req, res) => {
  const country = String(req.query.country ?? '').toUpperCase();
  if (!AFRICAN_COUNTRY_BY_CODE.has(country)) throw badRequest('Choisissez un pays.');
  res.json({ sessions: publicSessionsOf(country) });
}));

router.post('/results', asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    sessionId: z.string().min(1).max(80),
    candidateCode: z.string().min(4).max(40),
    matricule: z.string().min(1).max(40),
  }), req.body ?? {});
  const result = publishedResultOf(data);
  if (!result) return res.status(404).json({ error: 'Résultats indisponibles pour le moment.' });
  res.json({ result });
}));

export const partnerNationalExamRouter = router;
