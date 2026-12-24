import { createHash } from 'node:crypto';
import { z } from 'zod';

/**
 * Témoignages publics : saisis librement, analysés automatiquement, puis publiés
 * uniquement après validation explicite par la super-administration.
 *
 * Cycle : en_attente → approuve (publié) ou rejete ; approuve → retire ; retire → approuve.
 */

export const TESTIMONIAL_STATUSES = Object.freeze(['en_attente', 'approuve', 'rejete', 'retire']);
export const TESTIMONIAL_TRANSITIONS = Object.freeze({
  approve: { from: ['en_attente', 'retire'], to: 'approuve' },
  reject: { from: ['en_attente'], to: 'rejete' },
  withdraw: { from: ['approuve'], to: 'retire' },
});

export const TESTIMONIAL_LIMIT_PER_HOUR = 5;
const MAX_PUBLIC_ITEMS = 12;

/** Indicateurs informatifs pour la relecture : ils ne publient ni ne bloquent rien. */
export function analyseTestimonial({ authorName = '', message = '' }) {
  const flags = [];
  const text = `${authorName} ${message}`;
  if (/https?:\/\/|www\.|\b[a-z0-9-]+\.(?:com|net|org|cg|fr|io|co)\b/i.test(text)) flags.push('lien');
  if (/[^\s@]+@[^\s@]+\.[^\s@]+/.test(text)) flags.push('e-mail');
  if (/(?:\+|\b0)\d[\d\s.-]{7,}\d/.test(text)) flags.push('téléphone');
  const letters = message.replace(/[^A-Za-zÀ-ÿ]/g, '');
  if (letters.length >= 20 && letters.replace(/[^A-ZÀ-Ý]/g, '').length / letters.length > 0.6) flags.push('majuscules');
  if (/(.)\1{5,}/.test(message)) flags.push('répétitions');
  return flags;
}

export function parseFlags(raw) {
  try {
    const value = JSON.parse(raw ?? '[]');
    return Array.isArray(value) ? value.map(String) : [];
  } catch {
    return [];
  }
}

export const testimonialSubmissionSchema = z.object({
  authorName: z.string().trim().min(2, 'Indiquez votre nom.').max(80),
  authorRole: z.string().trim().max(80).nullable().optional(),
  schoolName: z.string().trim().max(120).nullable().optional(),
  countryCode: z.string().trim().max(3).nullable().optional(),
  message: z.string().trim().min(40, 'Votre témoignage doit contenir au moins 40 caractères.').max(1200, 'Votre témoignage ne doit pas dépasser 1200 caractères.'),
  authorEmail: z.string().trim().email('Adresse e-mail invalide.').max(160),
  consentPublication: z.literal(true, { errorMap: () => ({ message: 'Vous devez autoriser la publication de votre témoignage.' }) }),
  // Champ piège : rempli uniquement par des robots, il est ignoré silencieusement.
  website: z.string().max(200).optional(),
});

/** Adresse IP stockée sous forme de condensat, jamais en clair. */
export function ipFingerprint(ip) {
  return createHash('sha256').update(`testimonial:${String(ip || 'inconnue')}`).digest('hex').slice(0, 32);
}

const attempts = new Map();

/** Au plus TESTIMONIAL_LIMIT_PER_HOUR soumissions par heure et par adresse. */
export function allowSubmission(key, nowMs = Date.now()) {
  const record = attempts.get(key) ?? { count: 0, since: nowMs };
  if (nowMs - record.since > 60 * 60 * 1000) {
    attempts.set(key, { count: 1, since: nowMs });
    return true;
  }
  if (record.count >= TESTIMONIAL_LIMIT_PER_HOUR) return false;
  record.count += 1;
  attempts.set(key, record);
  return true;
}

/** Vue publique : aucun e-mail, aucun identifiant interne de modération. */
export function publicTestimonial(row) {
  return {
    id: row.id,
    authorName: row.author_name,
    authorRole: row.author_role ?? null,
    schoolName: row.school_name ?? null,
    countryCode: row.country_code ?? null,
    message: row.message,
    publishedAt: row.published_at ?? null,
  };
}

/** Vue de modération : contient l'e-mail de contact, réservé à la super-administration. */
export function moderationTestimonial(row) {
  return {
    id: row.id,
    authorName: row.author_name,
    authorRole: row.author_role ?? null,
    schoolName: row.school_name ?? null,
    countryCode: row.country_code ?? null,
    message: row.message,
    authorEmail: row.author_email ?? null,
    consentPublication: Boolean(row.consent_publication),
    status: row.status,
    flags: parseFlags(row.flags),
    submittedAt: row.submitted_at,
    reviewedAt: row.reviewed_at ?? null,
    reviewedBy: row.reviewed_by ?? null,
    reviewNote: row.review_note ?? null,
    publishedAt: row.published_at ?? null,
  };
}

export const PUBLIC_TESTIMONIALS_LIMIT = MAX_PUBLIC_ITEMS;
