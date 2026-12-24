import { Router } from 'express';
import { all, now, run, uid } from '../db.js';
import { parseBody, asyncHandler, badRequest } from '../helpers.js';
import {
  allowSubmission, analyseTestimonial, ipFingerprint, publicTestimonial, PUBLIC_TESTIMONIALS_LIMIT,
  testimonialSubmissionSchema,
} from '../testimonials.js';

const router = Router();

/** Témoignage soumis par un visiteur. Il reste invisible tant qu'il n'est pas approuvé. */
router.post('/', asyncHandler(async (req, res) => {
  const ip = req.ip || req.socket?.remoteAddress || null;
  if (!allowSubmission(`testimonial:${ip}`)) {
    throw badRequest('Trop de témoignages envoyés depuis cette connexion. Réessayez plus tard.');
  }
  const data = parseBody(testimonialSubmissionSchema, req.body);
  // Champ piège rempli : réponse neutre, rien n'est enregistré.
  if (data.website) {
    res.status(201).json({ ok: true, status: 'en_attente' });
    return;
  }
  const flags = analyseTestimonial({ authorName: data.authorName, message: data.message });
  const id = uid('tst');
  run(
    `INSERT INTO platform_testimonials (id, author_name, author_role, school_name, country_code, message,
       author_email, consent_publication, status, flags, submitted_at, ip_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'en_attente', ?, ?, ?)`,
    id, data.authorName, data.authorRole?.trim() || null, data.schoolName?.trim() || null,
    data.countryCode ? data.countryCode.trim().toUpperCase() : null, data.message,
    data.authorEmail.toLowerCase(), JSON.stringify(flags), now(), ipFingerprint(ip),
  );
  res.status(201).json({ ok: true, status: 'en_attente' });
}));

/** Témoignages publiés uniquement, du plus récent au plus ancien. */
router.get('/public', asyncHandler(async (_req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=300');
  const rows = all(
    `SELECT id, author_name, author_role, school_name, country_code, message, published_at
       FROM platform_testimonials WHERE status = 'approuve'
      ORDER BY published_at DESC LIMIT ?`,
    PUBLIC_TESTIMONIALS_LIMIT,
  );
  res.json({ items: rows.map(publicTestimonial) });
}));

export default router;
