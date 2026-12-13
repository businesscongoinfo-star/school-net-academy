import { Router } from 'express';
import { z } from 'zod';
import { parseBody, asyncHandler, forbidden, badRequest } from '../helpers.js';
import { requireAuth } from '../auth.js';
import { readContent, writeSection, resetSection, DEFAULT_CONTENT } from '../content.js';
import { recordAudit } from '../audit.js';

/**
 * Contenu du site public.
 * - `publicRouter`  : lecture libre (page d'accueil, sans authentification).
 * - `adminRouter`   : lecture/écriture réservée à la super administration
 *                     (propriétaire, gestionnaire, marketing).
 */

export const publicRouter = Router();
export const adminRouter = Router();

const WRITERS = ['owner', 'manager', 'marketing'];

publicRouter.get('/', asyncHandler(async (_req, res) => {
  const { content, updatedAt } = readContent();
  res.setHeader('Cache-Control', 'public, max-age=60');
  res.json({ content, updatedAt });
}));

function requireWriter(req, res, next) {
  if (!WRITERS.includes(req.user.platformRole)) {
    return next(forbidden('Seule l’équipe plateforme peut modifier le site public.'));
  }
  return next();
}

adminRouter.get('/', requireAuth, requireWriter, asyncHandler(async (_req, res) => {
  const { content, updatedAt } = readContent();
  res.json({ content, updatedAt, defaults: DEFAULT_CONTENT, editable: true });
}));

const text = (max = 400) => z.string().max(max);
const shortText = (max = 120) => z.string().min(1, 'Champ requis.').max(max);

const heroSchema = z.object({
  badge: text(40), eyebrow: text(120), titleLine1: shortText(160), titleAccent: text(160),
  lead: text(1200), ctaPrimary: shortText(80), ctaSecondary: text(80),
  notes: z.array(text(60)).max(4),
}).partial();

const statsSchema = z.array(z.object({ value: shortText(20), label: shortText(60) })).max(6);

const pricingSchema = z.object({
  title: text(160), subtitle: text(600), note: text(400),
  plans: z.array(z.object({
    id: text(40).optional(),
    name: shortText(60),
    tagline: text(80),
    price: z.coerce.number().min(0).max(100_000_000),
    popular: z.boolean().optional(),
    features: z.array(text(120)).max(10),
  })).min(1).max(5),
}).partial();

const contactSchema = z.object({
  title: text(120), text: text(600), email: text(160), phone: text(40), hours: text(200), address: text(160),
}).partial();

const bannerSchema = z.object({
  enabled: z.boolean(), text: text(200), link: text(200), linkLabel: text(40),
}).partial();

// Seuls les liens HTTPS sont rendus publics : pas de javascript:, data: ou URL locale.
const httpsUrl = z.string().trim().max(500).refine((value) => {
  if (!value) return true;
  try { const url = new URL(value); return url.protocol === 'https:' && !!url.hostname && !url.username && !url.password; } catch { return false; }
}, 'Utilisez une adresse HTTPS complète ou laissez le champ vide.');
const partnersSchema = z.array(z.object({
  name: z.string().trim().min(1, 'Nom requis.').max(100), description: text(120), logoUrl: httpsUrl, website: httpsUrl,
})).max(30);

const SECTION_SCHEMAS = {
  hero: heroSchema, stats: statsSchema, partners: partnersSchema, pricing: pricingSchema, contact: contactSchema, banner: bannerSchema,
};

/** Met à jour une ou plusieurs sections : { hero: {...}, pricing: {...} }. */
adminRouter.put('/', requireAuth, requireWriter, asyncHandler(async (req, res) => {
  const body = req.body ?? {};
  const sections = Object.keys(body);
  if (!sections.length) throw badRequest('Aucune section fournie.');
  const unknown = sections.filter((section) => !SECTION_SCHEMAS[section]);
  if (unknown.length) throw badRequest(`Section inconnue : ${unknown.join(', ')}.`);

  const current = readContent().content;
  const saved = [];
  sections.forEach((section) => {
    const data = parseBody(SECTION_SCHEMAS[section], body[section]);
    // Fusion avec l'existant : un champ omis conserve sa valeur.
    const merged = Array.isArray(current[section]) ? data : { ...current[section], ...data };
    writeSection(section, merged, req.user.id);
    saved.push(section);
  });

  recordAudit({
    req, action: 'site.contenu_modifie', entity: 'site_content', entityId: saved.join(','),
    after: { sections: saved },
  });
  const { content, updatedAt } = readContent();
  res.json({ content, updatedAt, saved });
}));

/** Réinitialise une section aux textes d'origine. */
adminRouter.post('/reset', requireAuth, requireWriter, asyncHandler(async (req, res) => {
  const { section } = parseBody(z.object({ section: z.enum(['hero', 'stats', 'partners', 'pricing', 'contact', 'banner']) }), req.body);
  resetSection(section);
  recordAudit({ req, action: 'site.contenu_reinitialise', entity: 'site_content', entityId: section });
  const { content, updatedAt } = readContent();
  res.json({ content, updatedAt, reset: section });
}));
