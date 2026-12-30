import { Router } from 'express';
import crypto from 'node:crypto';
import { get, run, now } from '../db.js';
import { z } from 'zod';
import { parseBody, asyncHandler, forbidden, badRequest } from '../helpers.js';
import { requireAuth } from '../auth.js';
import { readContent, writeSection, resetSection, DEFAULT_CONTENT, safeContactEmail } from '../content.js';
import { recordAudit } from '../audit.js';
import { publicationMap, isPlanPublished, priceDisplayMap, priceVisibleOn } from '../planPublication.js';

/**
 * Contenu du site public.
 * - `publicRouter`  : lecture libre (page d'accueil, sans authentification).
 * - `adminRouter`   : lecture/écriture réservée à la super administration
 *                     (propriétaire, gestionnaire, marketing).
 */

export const publicRouter = Router();
export const adminRouter = Router();

const WRITERS = ['owner', 'manager', 'marketing'];

function publicSiteContent(content) {
  // Par défaut, aucun montant d'abonnement n'est publié : tarifs et règlement
  // restent dans l'espace privé de l'établissement (facturation). Le super
  // administrateur peut activer l'affichage public depuis l'éditeur Tarifs.
  const showPrices = content.pricing?.showPublicPrices === true;
  // Les offres retirées du site public par la super-administration n'apparaissent pas non plus ici.
  const publications = publicationMap();
  const prices = priceDisplayMap();
  const plans = (content.pricing?.plans ?? []).filter((plan) => !plan.id || isPlanPublished(plan.id, publications)).map((plan) => {
    const { price, priceFcfa, localPrice, localCurrency, ...publicPlan } = plan;
    // Le prix suit le réglage de l'offre, sinon l'interrupteur global.
    return priceVisibleOn(plan.id, showPrices, prices) ? { ...publicPlan, price: Number(price) || 0 } : { ...publicPlan };
  });
  // Une ancienne adresse de démonstration signalée comme erronée peut encore
  // exister dans une base Render. Elle reste éditable par le propriétaire,
  // mais aucun visiteur ne reçoit cette adresse dans la réponse publique.
  const contact = content.contact ? { ...content.contact, email: safeContactEmail(content.contact.email) } : content.contact;
  const secretariat = content.secretariat ? { ...content.secretariat, email: safeContactEmail(content.secretariat.email) } : content.secretariat;
  const legal = content.legal ? { ...content.legal, contactEmail: safeContactEmail(content.legal.contactEmail) } : content.legal;
  return { ...content, contact, secretariat, legal, pricing: { ...content.pricing, showPublicPrices: showPrices, plans } };
}

publicRouter.get('/', asyncHandler(async (_req, res) => {
  const { content, updatedAt } = readContent();
  res.setHeader('Cache-Control', 'public, max-age=30, must-revalidate');
  res.json({ content: publicSiteContent(content), updatedAt });
}));

// Les images sont servies séparément : le JSON public reste léger et les
// fichiers immuables peuvent être mis en cache par le navigateur.
publicRouter.get('/assets/:id', asyncHandler(async (req, res) => {
  if (!/^[a-f0-9]{32}$/.test(req.params.id)) return res.sendStatus(404);
  const row = get('SELECT value FROM site_content WHERE key = ?', `asset_${req.params.id}`);
  if (!row) return res.sendStatus(404);
  let image;
  try { image = JSON.parse(row.value); } catch { return res.sendStatus(404); }
  if (!['image/jpeg', 'image/png'].includes(image.type)) return res.sendStatus(404);
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.type(image.type).send(Buffer.from(image.data, 'base64'));
}));

function requireWriter(req, res, next) {
  if (!WRITERS.includes(req.user.platformRole)) {
    return next(forbidden('Seule l’équipe plateforme peut modifier le site public.'));
  }
  return next();
}

// Fichier déjà redimensionné dans le navigateur ; seules les images JPEG/PNG
// avec signature valide sont conservées. Aucun SVG ou script n'est servi.
adminRouter.post('/assets', requireAuth, requireWriter, asyncHandler(async (req, res) => {
  const { data } = parseBody(z.object({ data: z.string().max(220000) }), req.body);
  const match = /^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/]+={0,2})$/.exec(data);
  if (!match) throw badRequest('Image JPEG ou PNG requise.');
  const buffer = Buffer.from(match[2], 'base64');
  const jpeg = buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff && buffer[buffer.length - 2] === 0xff && buffer[buffer.length - 1] === 0xd9;
  const png = buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if (!buffer.length || buffer.length > 165000 || (match[1] === 'image/jpeg' ? !jpeg : !png)) throw badRequest('Image invalide ou trop volumineuse.');
  const id = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 32);
  const key = `asset_${id}`;
  if (!get('SELECT key FROM site_content WHERE key = ?', key)) {
    const count = get("SELECT COUNT(*) AS total FROM site_content WHERE key LIKE 'asset_%'");
    if (Number(count.total) >= 400) throw badRequest('Limite de stockage des images atteinte. Contactez le support.');
    run('INSERT INTO site_content (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)', key, JSON.stringify({ type: match[1], data: match[2] }), now(), req.user.id);
  }
  recordAudit({ req, action: 'site.image_ajoutee', entity: 'site_image', entityId: id, after: { type: match[1], bytes: buffer.length } });
  res.status(201).json({ url: `/api/content/assets/${id}` });
}));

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
  showPublicPrices: z.boolean(),
  title: text(160), subtitle: text(600), note: text(400),
  plans: z.array(z.object({
    id: text(40).optional(),
    name: shortText(60),
    tagline: text(80),
    price: z.coerce.number().int().min(0).max(100_000_000),
    period: z.enum(['mois', 'an']).optional(),
    manualOnly: z.boolean().optional(),
    popular: z.boolean().optional(),
    features: z.array(text(120)).max(10),
  })).min(1).max(5),
}).partial();

const contactSchema = z.object({
  title: text(120), text: text(600),
  email: z.string().trim().email('Adresse e-mail invalide.').max(160).or(z.literal('')),
  phone: text(40), hours: text(200), address: text(160),
}).partial();

const secretariatSchema = z.object({
  phone: z.string().trim().max(40),
  email: z.string().trim().email('Adresse e-mail invalide.').max(160).or(z.literal('')),
  hours: text(200),
}).partial();

const legalDocumentSchema = z.object({
  intro: z.string().trim().min(1).max(2400),
  sections: z.array(z.object({
    heading: z.string().trim().min(1).max(140),
    body: z.string().trim().min(1).max(2400),
  }).strict()).min(1).max(14),
}).strict();
const legalSchema = z.object({
  updatedAt: z.string().trim().min(1).max(40),
  contactEmail: z.string().trim().email('Adresse e-mail invalide.').max(160).or(z.literal('')),
  contactTitle: z.string().trim().min(1).max(100),
  contactText: z.string().trim().min(1).max(600),
  terms: legalDocumentSchema,
  privacy: legalDocumentSchema,
}).partial().strict();

const bannerSchema = z.object({
  enabled: z.boolean(), text: text(200), link: text(200), linkLabel: text(40),
}).partial();

// Seuls les liens HTTPS sont rendus publics : pas de javascript:, data: ou URL locale.
const httpsUrl = z.string().trim().max(500).refine((value) => {
  if (!value) return true;
  try { const url = new URL(value); return url.protocol === 'https:' && !!url.hostname && !url.username && !url.password; } catch { return false; }
}, 'Utilisez une adresse HTTPS complète ou laissez le champ vide.');
const assetUrl = z.string().regex(/^\/api\/content\/assets\/[a-f0-9]{32}$/, 'Image non valide.');
const logoUrl = z.union([httpsUrl, assetUrl]);
const DEFAULT_VIDEO_URL = '/videos/school-net-academy-presentation.mp4';
const DEFAULT_VIDEO_POSTER = '/videos/school-net-academy-presentation-poster.jpg';
const DEFAULT_VIDEO_SUBTITLES = '/videos/school-net-academy-presentation-fr.vtt';
const directVideoUrl = httpsUrl.refine((value) => {
  if (!value) return true;
  try { return /\.(?:mp4|webm)$/i.test(new URL(value).pathname); } catch { return false; }
}, 'Utilisez un lien HTTPS direct vers un fichier MP4 ou WebM.');
const captionsUrl = httpsUrl.refine((value) => {
  if (!value) return true;
  try { return /\.vtt$/i.test(new URL(value).pathname); } catch { return false; }
}, 'Les sous-titres doivent pointer vers un fichier WebVTT (.vtt).');
const publicVideoUrl = z.union([directVideoUrl, z.literal(DEFAULT_VIDEO_URL)]);
const publicPosterUrl = z.union([httpsUrl, assetUrl, z.literal(DEFAULT_VIDEO_POSTER)]);
const publicCaptionsUrl = z.union([captionsUrl, z.literal(DEFAULT_VIDEO_SUBTITLES)]);
const videoSchema = z.object({
  enabled: z.boolean(),
  url: publicVideoUrl,
  posterUrl: publicPosterUrl,
  subtitlesUrl: publicCaptionsUrl,
  // Lien externe facultatif (YouTube, TikTok…) pour le bouton « Regarder la vidéo ».
  watchUrl: httpsUrl.optional(),
}).strict().refine((value) => !value.enabled || Boolean(value.url) || Boolean(value.watchUrl), 'Une adresse de vidéo (fichier ou lien externe) est requise lorsque la vidéo est affichée.');
const builtinIllustration = z.enum(['/images/ecoliers-classe.jpg', '/images/ecoliers-campus.jpg', '/images/campus-community.webp']);
const illustrationsSchema = z.array(z.object({ src: z.union([assetUrl, builtinIllustration]), alt: z.string().trim().min(1, 'Description requise.').max(160) })).max(6);
const partnersSchema = z.array(z.object({
  name: z.string().trim().min(1, 'Nom requis.').max(100), description: text(120), logoUrl, website: httpsUrl,
})).max(30);

const SECTION_SCHEMAS = {
  branding: z.object({ logoUrl: z.union([z.literal(''), assetUrl]), iconUrl: z.union([z.literal(''), assetUrl]).optional() }),
  social: z.object({ facebook: httpsUrl, instagram: httpsUrl, linkedin: httpsUrl, youtube: httpsUrl, tiktok: httpsUrl, x: httpsUrl, whatsapp: httpsUrl.optional(), telegram: httpsUrl.optional() }).strict(),
  video: videoSchema,
  hero: heroSchema, stats: statsSchema, partners: partnersSchema, illustrations: illustrationsSchema,
  pricing: pricingSchema, contact: contactSchema, secretariat: secretariatSchema, legal: legalSchema, banner: bannerSchema,
};

/** Met à jour une ou plusieurs sections : { hero: {...}, pricing: {...} }. */
adminRouter.put('/', requireAuth, requireWriter, asyncHandler(async (req, res) => {
  const body = req.body ?? {};
  const sections = Object.keys(body);
  if (!sections.length) throw badRequest('Aucune section fournie.');
  const unknown = sections.filter((section) => !SECTION_SCHEMAS[section]);
  if (unknown.length) throw badRequest(`Section inconnue : ${unknown.join(', ')}.`);

  if (sections.includes('social') && req.user.platformRole !== 'owner') throw forbidden('Seul le super administrateur peut modifier les réseaux sociaux.');
  if (sections.includes('branding') && req.user.platformRole !== 'owner') throw forbidden('Seul le super administrateur propriétaire peut modifier le logo.');
  if (sections.includes('contact') && req.user.platformRole !== 'owner') throw forbidden('Seul le super administrateur propriétaire peut modifier les coordonnées publiques.');
  if (sections.includes('secretariat') && req.user.platformRole !== 'owner') throw forbidden('Seul le super administrateur propriétaire peut modifier les coordonnées du secrétariat.');
  if (sections.includes('legal') && req.user.platformRole !== 'owner') throw forbidden('Seul le super administrateur propriétaire peut modifier les textes légaux.');
  const current = readContent().content;
  const saved = [];
  sections.forEach((section) => {
    const data = parseBody(SECTION_SCHEMAS[section], body[section]);
    const urls = section === 'branding' ? [data.logoUrl, data.iconUrl]
      : section === 'video' ? [data.posterUrl]
        : section === 'partners' ? data.map((item) => item.logoUrl)
          : section === 'illustrations' ? data.map((item) => item.src) : [];
    for (const url of urls) {
      if (url?.startsWith('/api/content/assets/') && !get('SELECT key FROM site_content WHERE key = ?', `asset_${url.split('/').at(-1)}`)) throw badRequest('Une image sélectionnée est introuvable.');
    }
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
  const { section } = parseBody(z.object({ section: z.enum(['branding', 'hero', 'stats', 'partners', 'illustrations', 'pricing', 'contact', 'secretariat', 'legal', 'banner', 'social', 'video']) }), req.body);
  if (section === 'social' && req.user.platformRole !== 'owner') throw forbidden('Seul le super administrateur peut modifier les réseaux sociaux.');
  if (section === 'branding' && req.user.platformRole !== 'owner') throw forbidden('Seul le super administrateur propriétaire peut modifier le logo.');
  if (section === 'contact' && req.user.platformRole !== 'owner') throw forbidden('Seul le super administrateur propriétaire peut modifier les coordonnées publiques.');
  if (section === 'secretariat' && req.user.platformRole !== 'owner') throw forbidden('Seul le super administrateur propriétaire peut modifier les coordonnées du secrétariat.');
  if (section === 'legal' && req.user.platformRole !== 'owner') throw forbidden('Seul le super administrateur propriétaire peut modifier les textes légaux.');
  resetSection(section);
  recordAudit({ req, action: 'site.contenu_reinitialise', entity: 'site_content', entityId: section });
  const { content, updatedAt } = readContent();
  res.json({ content, updatedAt, reset: section });
}));
