import crypto from 'node:crypto';
import { readContent, writeSection, DEFAULT_CONTENT } from '../content.js';
import { CUSTOM_ROLE_BASES, customRoleById, listCustomRoles, newCustomRoleId } from '../platform-roles.js';
import { userHasStaffPermission } from '../roles.js';
import { Router } from 'express';
import { z } from 'zod';
import { all, get, run, now, uid, db } from '../db.js';
import { parseBody, asyncHandler, HttpError, badRequest, notFound, forbidden, conflict } from '../helpers.js';
import { hashPassword, digestPasswordResetToken, createSession, sessionCookie, revokeAllSessions } from '../auth.js';
import { sendEmailCode, consumeEmailCode, emailLoginCookie, emailCodeTestBypassEnabled } from '../emailAuth.js';
import {
  getPlanCatalog, planById, sellablePlanById, planCanAddSchools, tenantPublic, accessState, trialEndsAt, TRIAL_DAYS, requirePlatform,
  PLATFORM_ROLES, notify, subscriberAudience, ensurePlatformSeed, sendSms, sendPlatformSms, sendWhatsApp, resendSms, verifySmsGateway, notifyGuardian,
  smsGatewayState, FX_RATES, SUPPORTED_CURRENCIES, convert, formatMoney,
} from '../platform.js';
import {
  sendMail, welcomeEmail, newsletterEmail, mailerStatus, recentEmails, emailBrand,
  resendEmail, renderEmail, senderDiagnostics, explainMailError, senderAdvice, resetEmail,
  verifyMailTransport,
  flushMailQueue,
} from '../mailer.js';
import {
  getSetting, setSetting, publicSettings, mailConfig, mailReady, normalizeSender, smsConfig, smsReady, smsHint,
  whatsappConfig, whatsappReady, whatsappHint, outboundMessagingEnabled, saveOutboundMessagingEnabled, aiConfig, aiReady,
} from '../settings.js';
import { demoState, purgeDemoData, demoSeedAllowed } from '../demo.js';
import { monerailsConfig, testMonerails, providersPublic, createSelfTestSession } from '../momo.js';
import {
  activateSubscription, addCalendarMonths, displayCurrencyOf, optgatewayCardAvailable, optgatewayCardQuote,
  optgatewayMobileMoneyAvailable, startOptgatewaySubscriptionCheckout, startSubscriptionCheckout,
} from '../subscriptions.js';
import {
  ADAPTERS, countriesTable, providers, gateways, createGateway, updateGateway, deleteGateway,
  setCountryRule, withdrawalPolicy, setWithdrawalPolicy,
} from '../paymentNetwork.js';
import { pendingWithdrawals, publicWithdrawal, decideWithdrawal } from '../wallet.js';
import { syncAuthUser, deleteAuthUser, supabaseStatus, logEvent } from '../supabase.js';
import { persistenceStatus, persistNow, restorePublishedSnapshot } from '../persist.js';
import { cdfPerUsdRate, setCdfPerUsdRate } from '../fxRate.js';
import { recordAudit, listAudit } from '../audit.js';
import { runSubscriptionReminders } from '../subscriptionReminders.js';
import { runAutomaticDunningJob } from '../financeDunning.js';
import {
  createSandbox, allowSandboxCreation, sandboxStatus, SANDBOX_DAYS,
} from '../sandbox.js';
import { listTenantBackups, listTenantReports } from '../tenantBackups.js';
import {
  TESTIMONIAL_STATUSES, TESTIMONIAL_TRANSITIONS, moderationTestimonial, parseFlags,
} from '../testimonials.js';
import {
  collectTenantData, decodeTenantArchive, deleteTenantOperationalData, encodeTenantArchive, restoreTenantSnapshot,
} from '../tenantData.js';
import { activeTeamSeatCount } from '../teamSeats.js';
import {
  assertImageDataUrl, countryReference, countryReportProfilesList, EMBLEM_MAX_CHARS, HEADING_KEYS, listReportModelRequests, REFERENCE_MAX_CHARS,
  reportModelRequestById, resetCountryReportProfile, reviewReportModelRequest, saveCountryReportProfile,
} from '../reportProfiles.js';
import {
  createMinistry, createRole, createUnit, inviteMember, linkSchool, ministryOverview, ministrySummaryList,
  platformScope, unlinkSchool, updateMember, updateMinistry, updateRole, updateUnit, MINISTRY_PERMISSIONS,
} from '../ministries.js';
import { notifyStaff, notifyTicketCreator } from '../notify.js';
import { metricsSnapshot, healthProbe } from '../metrics.js';
import { pageViewTotals } from '../page-views.js';
import {
  MODULES, MODULE_CODES, modulesForTenant, setPlatformModuleOverride, moduleByCode, tenantPlanIncludes,
} from '../modules.js';
import { customPlanById, uniquePlanId, STANDARD_PLAN_IDS, listCustomPlans } from '../plans.js';
import {
  publicationMap, publicationOf, setPlanPublication, PUBLICATION_STATES,
  priceDisplayMap, priceDisplayOf, priceVisibleOn, setPlanPriceDisplay, PRICE_STATES,
} from '../planPublication.js';
import {
  addonById, addonView, activeAddonModules, offerServiceExtras, offerRemovedChannels, offerChannelRemoved, tenantServiceAddons, todayIso,
} from '../serviceAddons.js';
import {
  TENANT_FEATURES, tenantFeatureControlsForTenant, tenantFeatureByCode,
  setTenantFeatureOverride, resetTenantFeatureOverrides,
} from '../tenant-features.js';
import {
  INSTITUTION_TYPE_IDS, isHigherEducationInstitution, normalizeInstitutionType,
} from '../institution-types.js';
import { publicAppUrl } from '../env.js';
import { issueAccessLink, deliverAccessLink } from '../access-links.js';
import { tenantFeatureEnabled } from '../tenant-features.js';
import { issueStaffCardIfMissing } from '../staffCards.js';
import { AFRICAN_COUNTRIES, AFRICAN_COUNTRY_BY_CODE } from '../africanCountries.js';
import { analyzeBulletinImage } from '../bulletinAi.js';
import {
  completeGmailOAuth, consumeGmailOAuthState, createGmailOAuthState, createGmailOAuthUrl,
  disconnectGmailInbox, gmailInboxStatus, gmailOAuthRedirectUri, listGmailInboxMessages,
  syncGmailInbox,
} from '../gmailInbox.js';
import {
  deferSuperAdminAlert, deferUserSuspensionAlert, deferSchoolStatusAlert, deferConfirmedFeePayment,
} from '../superadmin-alerts.js';
import { ticketReference } from '../support-reference.js';
import { forgetLoginJournal } from '../loginStore.js';

const router = Router();

/** Rôles qui peuvent fixer les tarifs : prix des offres standard et création d'offres. */
const PRICING_ROLES = Object.freeze(['owner', 'manager', 'finance']);

async function persistPasswordRecoveryState() {
  const result = await persistNow();
  if (persistenceStatus().mode === 'supabase' && result?.saved !== true) {
    throw new HttpError(503, 'Le changement d’accès n’a pas pu être enregistré durablement. Vérifiez l’état de la persistance puis réessayez.');
  }
  return result;
}

function universitySupportCta() {
  const subject = encodeURIComponent('Activation manuelle de mon compte universitaire');
  if (emailBrand.contact) return { label: 'Contacter le support', url: `mailto:${emailBrand.contact}?subject=${subject}` };
  const phone = String(emailBrand.phone ?? '').replace(/[^0-9+]/g, '');
  return phone ? { label: 'Contacter le support', url: `tel:${phone}` } : undefined;
}

const slug = (value) => String(value).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '').slice(0, 40);

function paidSubscriptionIsActive(tenant) {
  const end = Date.parse(String(tenant?.paid_until ?? ''));
  return tenant?.status === 'actif' && Number.isFinite(end) && end > Date.now();
}

function preventDuplicateActivePurchase(tenant) {
  if (paidSubscriptionIsActive(tenant)) {
    const end = new Date(tenant.paid_until).toLocaleDateString('fr-FR');
    throw conflict(`Votre abonnement est déjà actif jusqu’au ${end}. Consultez ses dates et les comptes utilisés dans l’espace Abonnement.`);
  }
}

function invoiceReference() {
  const year = new Date().getFullYear();
  const row = get('SELECT COUNT(*) AS c FROM subscriptions');
  return `SUB-${year}-${String((row?.c ?? 0) + 1).padStart(4, '0')}`;
}

function addDays(days) {
  return new Date(Date.now() + days * 86400000).toISOString();
}

/** URL de logo compacte pour la liste super-admin; les images en base64 sont servies à la demande. */
function platformLogoUrl(tenant) {
  const value = String(tenant?.logo_url ?? '').trim();
  if (!value) return null;
  if (/^data:image\/(?:png|jpe?g|webp|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    const version = encodeURIComponent(String(tenant.updated_at ?? ''));
    return `/api/platform/tenants/${encodeURIComponent(tenant.id)}/logo${version ? `?v=${version}` : ''}`;
  }
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && url.hostname && !url.username && !url.password) return url.href;
  } catch { /* logo absent ou URL non sécurisée : le tableau affiche les initiales */ }
  return null;
}

/* ------------------------------- Catalogue ------------------------------- */

function catalogPlan(plan, currency, { includeManualPrice = false } = {}) {
  const details = {
    id: plan.id,
    name: plan.name,
    period: plan.period,
    tagline: plan.tagline,
    features: plan.features,
    seats: plan.seats,
    popular: plan.popular,
    trialDays: plan.trialDays,
    manualOnly: Boolean(plan.manualOnly),
    canAddSchools: Boolean(plan.canAddSchools),
  };
  if (plan.manualOnly && !includeManualPrice) return details;
  return {
    ...details,
    priceFcfa: plan.priceFcfa,
    price: plan.priceFcfa,
    currency: 'XAF',
    localPrice: convert(plan.priceFcfa, currency),
    localCurrency: currency,
  };
}

router.get('/catalog', (_req, res) => {
  // Par défaut, le site public ne publie ni prix ni devise. L'interrupteur
  // « Afficher les prix sur le site public » (Contenu > Tarifs) l'autorise.
  const showPrices = readContent().content?.pricing?.showPublicPrices === true;
  // Offres retirées manuellement du site public : elles ne sont pas listées.
  // Le prix n'est publié que pour les offres dont le réglage (ou l'interrupteur global) l'autorise.
  const publications = publicationMap();
  const prices = priceDisplayMap();
  res.json({
    plans: getPlanCatalog().filter((plan) => !plan.manualOnly && publicationOf(plan.id, publications) !== 'desactivee').map((plan) => ({
      id: plan.id, name: plan.name, tagline: plan.tagline, seats: plan.seats,
      popular: Boolean(plan.popular), trialDays: plan.trialDays ?? TRIAL_DAYS, features: plan.features,
      source: plan.custom ? 'personnalise' : 'standard',
      ...(priceVisibleOn(plan.id, showPrices, prices) ? { priceFcfa: plan.priceFcfa, period: plan.period, currency: 'XAF' } : {}),
    })),
    trialDays: TRIAL_DAYS,
  });
});

// Prix complets réservés aux agents qui enregistrent/activent un abonnement.
router.get('/catalog/admin', requirePlatform('manager', 'finance', 'closer', 'owner'), asyncHandler(async (req, res) => {
  const currency = String(req.query.currency ?? 'XAF').toUpperCase();
  res.json({
    plans: getPlanCatalog().map((plan) => catalogPlan(plan, currency, { includeManualPrice: true })),
    baseCurrency: 'XAF',
  });
}));

/* ------------------- Offres d'abonnement créées manuellement -------------- */

const planFields = z.object({
  name: z.string().trim().min(2, 'Nom de l’offre requis.').max(60),
  tagline: z.string().trim().max(140).default(''),
  priceFcfa: z.number({ invalid_type_error: 'Prix requis.' }).int('Le prix doit être un nombre entier de FCFA.')
    .min(1000, 'Prix minimum : 1 000 FCFA.').max(100_000_000, 'Prix trop élevé.'),
  period: z.enum(['mois', 'an'], { errorMap: () => ({ message: 'Période : mois ou an.' }) }).default('mois'),
  seats: z.number({ invalid_type_error: 'Nombre de comptes requis.' }).int().min(1, 'Au moins 1 compte.').max(999),
  trialDays: z.number().int().min(2, 'Essai : 2 jours minimum.').max(60).default(TRIAL_DAYS),
  popular: z.boolean().default(false),
  canAddSchools: z.boolean().default(false),
  features: z.array(z.string().trim().min(2, 'Avantage trop court.').max(120)).min(1, 'Ajoutez au moins un avantage.').max(12),
  modules: z.array(z.string()).max(MODULE_CODES.length).default([])
    .refine((codes) => codes.every((code) => MODULE_CODES.includes(code)), 'Module inconnu.'),
});

// Réglages du site public lus une seule fois par réponse : publication, prix par offre et interrupteur global.
function siteContext() {
  return {
    publications: publicationMap(),
    prices: priceDisplayMap(),
    showPrices: readContent().content?.pricing?.showPublicPrices === true,
  };
}

function planAdminView(plan, ctx = siteContext()) {
  return {
    id: plan.id,
    publication: publicationOf(plan.id, ctx.publications),
    publishedOnSite: publicationOf(plan.id, ctx.publications) !== 'desactivee',
    priceDisplay: priceDisplayOf(plan.id, ctx.prices),
    priceOnSite: priceVisibleOn(plan.id, ctx.showPrices, ctx.prices),
    name: plan.name,
    tagline: plan.tagline ?? '',
    priceFcfa: plan.priceFcfa,
    period: plan.period,
    seats: plan.seats,
    trialDays: plan.trialDays,
    popular: Boolean(plan.popular),
    canAddSchools: Boolean(plan.canAddSchools),
    features: plan.features,
    modules: plan.custom
      ? plan.modules
      : MODULES.filter((module) => module.plans.includes(plan.id)).map((module) => module.code),
    status: plan.status ?? 'actif',
    source: plan.custom ? 'personnalise' : 'standard',
    editable: Boolean(plan.custom),
    manualOnly: Boolean(plan.manualOnly),
  };
}

function assertPlanNameFree(name, exceptId = null) {
  const wanted = String(name).trim().toLowerCase();
  const taken = getPlanCatalog({ includeArchived: true })
    .some((plan) => plan.id !== exceptId && String(plan.name).trim().toLowerCase() === wanted);
  if (taken) throw conflict('Une offre porte déjà ce nom.');
}

function planAuditSummary(plan) {
  return {
    nom: plan.name, prix: plan.priceFcfa, periode: plan.period, comptes: plan.seats,
    essai: plan.trialDays, modules: plan.modules, avantages: plan.features.length, ajout_etablissements: Boolean(plan.canAddSchools),
  };
}

router.get('/plans', requirePlatform('manager', 'finance', 'closer', 'owner'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const ctx = siteContext();
  res.json({
    items: getPlanCatalog({ includeArchived: true }).map((plan) => planAdminView(plan, ctx)),
    moduleOptions: MODULES.map((module) => ({ code: module.code, label: module.label })),
  });
}));

router.post('/plans', requirePlatform(...PRICING_ROLES), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const data = parseBody(planFields, req.body);
  assertPlanNameFree(data.name);
  const id = uniquePlanId(data.name);
  const timestamp = now();
  run(`INSERT INTO subscription_plans
    (id, name, tagline, price_fcfa, period, seats, trial_days, popular, can_add_schools, features, modules, status, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'actif', ?, ?, ?)`,
  id, data.name, data.tagline, data.priceFcfa, data.period, data.seats, data.trialDays,
  data.popular ? 1 : 0, data.canAddSchools ? 1 : 0, JSON.stringify(data.features), JSON.stringify(data.modules),
  req.user.id, timestamp, timestamp);
  const plan = customPlanById(id);
  recordAudit({
    req, action: 'offre.creee', entity: 'subscription_plan', entityId: id, after: planAuditSummary(plan),
  });
  await persistNow();
  res.status(201).json({ plan: planAdminView(plan) });
}));

router.patch('/plans/:id', requirePlatform('owner'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (STANDARD_PLAN_IDS.includes(req.params.id)) {
    throw badRequest('Les offres standard ne se modifient que par leur prix : utilisez « Modifier le prix ».');
  }
  const current = customPlanById(req.params.id);
  if (!current) throw notFound('Offre introuvable.');
  const data = parseBody(planFields, {
    name: current.name, tagline: current.tagline, priceFcfa: current.priceFcfa, period: current.period,
    seats: current.seats, trialDays: current.trialDays, popular: current.popular,
    canAddSchools: current.canAddSchools, features: current.features, modules: current.modules,
    ...(req.body && typeof req.body === 'object' ? req.body : {}),
  });
  assertPlanNameFree(data.name, current.id);
  run(`UPDATE subscription_plans SET name = ?, tagline = ?, price_fcfa = ?, period = ?, seats = ?, trial_days = ?,
      popular = ?, can_add_schools = ?, features = ?, modules = ?, updated_at = ? WHERE id = ?`,
  data.name, data.tagline, data.priceFcfa, data.period, data.seats, data.trialDays,
  data.popular ? 1 : 0, data.canAddSchools ? 1 : 0, JSON.stringify(data.features), JSON.stringify(data.modules), now(), current.id);
  const plan = customPlanById(current.id);
  recordAudit({
    req, action: 'offre.modifiee', entity: 'subscription_plan', entityId: current.id,
    before: planAuditSummary(current), after: planAuditSummary(plan),
  });
  await persistNow();
  res.json({ plan: planAdminView(plan) });
}));

const standardDetailsSchema = z.object({
  name: z.string().trim().min(2, 'Nom de l’offre requis.').max(60),
  tagline: z.string().trim().max(80).default(''),
  features: z.array(z.string().trim().min(2, 'Avantage trop court.').max(120)).min(1, 'Ajoutez au moins un avantage.').max(10),
  reason: z.string().trim().min(5, 'Indiquez le motif de la modification (5 caractères minimum).').max(300),
});

/** Nom, accroche et avantages d'une offre standard. Réservé au super administrateur (propriétaire).
 * Le prix se modifie par la route dédiée ; les abonnements existants ne sont pas réécrits. */
router.patch('/plans/standard/:id', requirePlatform('owner'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const planId = String(req.params.id);
  if (!STANDARD_PLAN_IDS.includes(planId)) throw notFound('Offre standard introuvable.');
  const data = parseBody(standardDetailsSchema, req.body);
  assertPlanNameFree(data.name, planId);
  const before = getPlanCatalog({ includeArchived: true }).find((plan) => plan.id === planId);
  const { content } = readContent();
  const pricing = content.pricing && typeof content.pricing === 'object' ? content.pricing : {};
  const configured = Array.isArray(pricing.plans) ? pricing.plans : [];
  const plans = STANDARD_PLAN_IDS.map((id) => {
    const existing = configured.find((plan) => plan?.id === id)
      ?? DEFAULT_CONTENT.pricing.plans.find((plan) => plan.id === id);
    return id === planId
      ? { ...existing, id, name: data.name, tagline: data.tagline, features: data.features }
      : existing;
  });
  writeSection('pricing', { ...pricing, plans }, req.user.id);
  const plan = getPlanCatalog({ includeArchived: true }).find((item) => item.id === planId);
  recordAudit({
    req, action: 'offre.standard.modifiee', entity: 'subscription_plan', entityId: planId,
    before: { nom: before?.name ?? null, accroche: before?.tagline ?? null, avantages: before?.features?.length ?? 0 },
    after: { nom: plan.name, accroche: plan.tagline, avantages: plan.features.length, motif: data.reason },
  });
  await persistNow();
  res.json({ plan: planAdminView(plan) });
}));

const standardPriceSchema = z.object({
  priceFcfa: z.number({ invalid_type_error: 'Prix requis.' }).int('Le prix doit être un nombre entier de FCFA.')
    .min(1000, 'Prix minimum : 1 000 FCFA.').max(100_000_000, 'Prix trop élevé.'),
  reason: z.string().trim().min(5, 'Indiquez le motif de la modification (5 caractères minimum).').max(300),
});

/** Prix d'une offre standard (essentiel, pro, universite). Le prix est stocké dans le contenu « pricing » ;
 * les abonnements déjà souscrits gardent leur montant. Le reste du contenu public n'est pas modifiable ici. */
router.patch('/plans/standard/:id/price', requirePlatform(...PRICING_ROLES), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const planId = String(req.params.id);
  if (!STANDARD_PLAN_IDS.includes(planId)) throw notFound('Offre standard introuvable.');
  const data = parseBody(standardPriceSchema, req.body);
  const before = getPlanCatalog({ includeArchived: true }).find((plan) => plan.id === planId);
  const { content } = readContent();
  const pricing = content.pricing && typeof content.pricing === 'object' ? content.pricing : {};
  const configured = Array.isArray(pricing.plans) ? pricing.plans : [];
  // Une offre absente du contenu enregistré reprend sa version par défaut : le schéma tarifs exige nom, accroche et avantages.
  const plans = STANDARD_PLAN_IDS.map((id) => {
    const existing = configured.find((plan) => plan?.id === id)
      ?? DEFAULT_CONTENT.pricing.plans.find((plan) => plan.id === id);
    return id === planId ? { ...existing, id, price: data.priceFcfa } : existing;
  });
  writeSection('pricing', { ...pricing, plans }, req.user.id);
  const plan = getPlanCatalog({ includeArchived: true }).find((item) => item.id === planId);
  recordAudit({
    req, action: 'tarif.modifie', entity: 'subscription_plan', entityId: planId,
    before: { prix: before?.priceFcfa ?? null }, after: { prix: plan.priceFcfa, motif: data.reason },
  });
  await persistNow();
  res.json({ plan: planAdminView(plan) });
}));

function setCustomPlanStatus(status, action) {
  return asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (STANDARD_PLAN_IDS.includes(req.params.id)) {
      throw badRequest('Les offres standard ne peuvent pas être archivées.');
    }
    const current = customPlanById(req.params.id);
    if (!current) throw notFound('Offre introuvable.');
    if (current.status === status) {
      throw badRequest(status === 'archive' ? 'Cette offre est déjà archivée.' : 'Cette offre est déjà active.');
    }
    run('UPDATE subscription_plans SET status = ?, updated_at = ? WHERE id = ?', status, now(), current.id);
    const plan = customPlanById(current.id);
    recordAudit({
      req, action, entity: 'subscription_plan', entityId: current.id,
      before: { statut: current.status }, after: { statut: status },
    });
    await persistNow();
    res.json({ plan: planAdminView(plan) });
  });
}

/* Suppression définitive d'une offre personnalisée (propriétaire, motif obligatoire).
 * Refusée si un établissement ou un abonnement utilise encore l'offre : l'historique
 * des abonnements reste lisible. Dans ce cas, l'archivage retire l'offre de la vente. */
router.delete('/plans/:id', requirePlatform('owner'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const { reason } = parseBody(z.object({
    reason: z.string().min(5, 'Motif obligatoire (5 caractères minimum).').max(300),
  }), req.body ?? {});
  if (STANDARD_PLAN_IDS.includes(req.params.id)) {
    throw badRequest('Les offres standard ne peuvent pas être supprimées.');
  }
  const current = customPlanById(req.params.id);
  if (!current) throw notFound('Offre introuvable.');
  const tenants = get('SELECT COUNT(*) AS c FROM tenants WHERE plan = ?', current.id)?.c ?? 0;
  const subscriptions = get('SELECT COUNT(*) AS c FROM subscriptions WHERE plan = ?', current.id)?.c ?? 0;
  if (tenants || subscriptions) {
    throw conflict(`Cette offre est utilisée par ${tenants} établissement(s) et ${subscriptions} abonnement(s) : elle ne peut pas être supprimée. Archivez-la pour la retirer de la vente ; l'historique est conservé.`);
  }
  run('DELETE FROM subscription_plans WHERE id = ?', current.id);
  recordAudit({
    req, action: 'offre.supprimee', entity: 'subscription_plan', entityId: current.id,
    before: planAuditSummary(current), after: { motif: reason.trim() },
  });
  await persistNow();
  res.json({ ok: true });
}));

router.post('/plans/:id/archive', requirePlatform('owner'), setCustomPlanStatus('archive', 'offre.archivee'));
router.post('/plans/:id/restore', requirePlatform('owner'), setCustomPlanStatus('actif', 'offre.reactivee'));

// Publication sur le site public (super-administration) : retirer ou remettre une offre, ou toutes à la fois.
const publicationSchema = z.object({ publication: z.enum(PUBLICATION_STATES) }).strict();
router.put('/plans/publication', requirePlatform('owner'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const { publication } = parseBody(publicationSchema, req.body ?? {});
  const ids = getPlanCatalog({ includeArchived: true }).map((plan) => plan.id);
  setPlanPublication(ids, publication, req.user.id);
  recordAudit({
    req, action: 'offres.publication_site', entity: 'site_public', entityId: 'offres',
    after: { publication, offres: ids.length },
  });
  await persistNow();
  res.json({ ok: true, publication, count: ids.length });
}));

// Affichage du prix sur le site public, offre par offre (« global » : suit l'interrupteur de l'éditeur Tarifs).
const priceDisplaySchema = z.object({ prix: z.enum([...PRICE_STATES, 'global']) }).strict();
router.put('/plans/:id/prix-public', requirePlatform('owner'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const { prix } = parseBody(priceDisplaySchema, req.body ?? {});
  const plan = getPlanCatalog({ includeArchived: true }).find((item) => item.id === String(req.params.id));
  if (!plan) throw notFound('Offre introuvable.');
  const before = priceDisplayOf(plan.id);
  setPlanPriceDisplay([plan.id], prix, req.user.id);
  recordAudit({
    req, action: 'offre.prix_public', entity: 'subscription_plan', entityId: plan.id,
    before: { prix: before }, after: { prix },
  });
  await persistNow();
  res.json({ plan: planAdminView(plan) });
}));

router.put('/plans/:id/publication', requirePlatform('owner'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const { publication } = parseBody(publicationSchema, req.body ?? {});
  const plan = getPlanCatalog({ includeArchived: true }).find((item) => item.id === String(req.params.id));
  if (!plan) throw notFound('Offre introuvable.');
  const before = publicationOf(plan.id);
  setPlanPublication([plan.id], publication, req.user.id);
  recordAudit({
    req, action: 'offre.publication_site', entity: 'subscription_plan', entityId: plan.id,
    before: { publication: before }, after: { publication },
  });
  await persistNow();
  res.json({ plan: planAdminView(plan) });
}));

/* --------------------------- Création d'établissement --------------------- */

const signupSchema = z.object({
  schoolName: z.string().min(3, "Nom de l'établissement requis.").max(120),
  kind: z.enum(['ecole', 'universite', 'mixte']).default('ecole'),
  institutionType: z.enum(INSTITUTION_TYPE_IDS).optional(),
  country: z.string().min(2, 'Pays requis.').max(80),
  countryCode: z.string().min(2).max(3),
  currency: z.string().min(3).max(3),
  adminName: z.string().min(3, 'Votre nom est requis.').max(80),
  email: z.string().email('Adresse e-mail invalide.').max(160),
  password: z.string().max(120).optional(),
  phone: z.string().max(40).nullable().optional(),
  plan: z.string().max(20).optional(),
  newsletter: z.boolean().optional(),
  // Ancien champ de paiement public : ignoré, aucun paiement d'abonnement n'est lancé ici.
  payNow: z.boolean().optional(),
});

const sandboxSchema = z.object({
  schoolName: z.string().trim().min(2, 'Indiquez le nom de l’établissement.').max(120),
  country: z.string().trim().min(2).max(60),
  countryCode: z.string().trim().min(2).max(3),
  currency: z.string().trim().min(3).max(4).default('FCFA'),
  adminName: z.string().trim().min(2, 'Indiquez votre nom.').max(80),
  email: z.string().trim().email('Adresse e-mail invalide.').max(160),
  password: z.string().min(8, 'Le mot de passe doit contenir au moins 8 caractères.').max(200),
  phone: z.string().trim().max(30).nullable().optional(),
  // Champ piège : rempli uniquement par des robots, la demande est ignorée.
  website: z.string().max(200).optional(),
});

/** Démonstration en libre-service : établissement isolé, données d'exemple, aucun e-mail ni paiement. */
router.post('/sandbox', asyncHandler(async (req, res) => {
  const ip = req.ip || req.socket?.remoteAddress || 'inconnue';
  if (!allowSandboxCreation(`sandbox:${ip}`)) {
    throw badRequest('Trop de démonstrations créées depuis cette connexion. Réessayez plus tard.');
  }
  const data = parseBody(sandboxSchema, req.body);
  if (data.website) {
    res.status(201).json({ ok: true });
    return;
  }
  const created = createSandbox({
    schoolName: data.schoolName, country: data.country, countryCode: data.countryCode, currency: data.currency,
    adminName: data.adminName, email: data.email, password: data.password, phone: data.phone ?? null,
  });
  recordAudit({
    action: 'demo.creee', entity: 'tenant', entityId: created.tenantId,
    tenantId: created.tenantId, schoolId: created.tenantId, after: { expiresAt: created.expiresAt, joursDemo: SANDBOX_DAYS },
  });
  res.status(201).json({ ok: true, email: data.email.toLowerCase().trim(), expiresAt: created.expiresAt });
}));

router.post('/signup', asyncHandler(async (req, res) => {
  const data = parseBody(signupSchema, req.body);
  if (!data.password || data.password.length < 8) throw badRequest('Le mot de passe doit contenir au moins 8 caractères.');
  const email = data.email.toLowerCase().trim();
  if (get('SELECT id FROM users WHERE lower(email) = ?', email)) {
    throw badRequest('Un compte existe déjà avec cette adresse. Connectez-vous plutôt.');
  }

  const plan = sellablePlanById(data.plan ?? 'pro');
  if (!plan) throw badRequest('Offre inconnue.');
  const institutionType = normalizeInstitutionType(data.institutionType, data.kind);
  if (plan.manualOnly || isHigherEducationInstitution({ kind: data.kind, institutionType })) {
    throw badRequest('Les établissements d’enseignement supérieur (universités, instituts et centres de formation) ouvrent leur compte auprès du support. Aucun compte ni paiement universitaire ne peut être créé depuis ce parcours public.');
  }

  const tenantId = uid('tnt');
  const ts = now();
  run(
    `INSERT INTO tenants (id, name, kind, institution_type, country, country_code, currency, email, phone, status, plan,
       trial_ends_at, seats, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'essai', ?, ?, ?, ?, ?, ?)`,
    tenantId, data.schoolName.trim(), data.kind, normalizeInstitutionType(data.institutionType, data.kind),
    data.country, data.countryCode.toUpperCase(), data.currency.toUpperCase(), email, data.phone ?? null, plan?.id ?? 'pro',
    trialEndsAt(plan?.trialDays ?? TRIAL_DAYS), plan?.seats ?? 10,
    `Essai gratuit de ${TRIAL_DAYS} jours — ${data.country}`, ts, ts,
  );

  const userId = uid('usr');
  run(
    `INSERT INTO users (id, email, password_hash, name, role, phone, title, avatar_color, platform_role,
       tenant_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'admin', ?, ?, '#0f766e', NULL, ?, ?, ?)`,
    userId, email, hashPassword(data.password), data.adminName.trim(), data.phone ?? null,
    'Direction', tenantId, ts, ts,
  );
  run('UPDATE tenants SET owner_id = ? WHERE id = ?', userId, tenantId);
  issueStaffCardIfMissing(userId);

  if (data.newsletter) {
    const existing = get('SELECT id FROM newsletter_subscribers WHERE email = ?', email);
    if (!existing) {
      run(
        `INSERT INTO newsletter_subscribers (id, email, name, country_code, source, status, created_at)
         VALUES (?, ?, ?, ?, 'inscription', 'actif', ?)`,
        uid('nwl'), email, data.adminName.trim(), data.countryCode.toUpperCase(), ts,
      );
    }
  }

  notify({
    userId, tenantId, kind: 'bienvenue',
    title: `Bienvenue sur School Net Academy, ${data.schoolName.trim()} !`,
    body: `Votre essai gratuit de ${TRIAL_DAYS} jours a démarré. Vous serez invité à choisir une offre à la fin de l'essai.`,
    link: '/app',
  });

  // Compte miroir Supabase Auth + e-mail de bienvenue réel
  await syncAuthUser({ email, password: data.password, name: data.adminName.trim(), metadata: { tenant: data.schoolName.trim() } })
    .catch(() => null);
  const welcome = await sendMail({
    to: email,
    kind: 'bienvenue',
    ...welcomeEmail({
      name: data.adminName.trim(),
      tenantName: data.schoolName.trim(),
      email,
      loginUrl: '/connexion',
    }),
  }).catch(() => ({ status: 'echec' }));
  await logEvent('tenant_signup', { tenantId, email, kind: data.kind, country: data.countryCode });

  // Le compte doit survivre à la fin de la fonction serverless : on publie
  // l'instantané avant de répondre, sinon la connexion suivante tombe sur une
  // instance qui ne connaît pas encore cet établissement.
  await persistNow();

  /*
   * « Payer maintenant » : l'établissement choisit son offre sur le site public
   * et règle tout de suite (Mobile Money ou carte, tous les pays). L'abonnement
   * n'est activé qu'à la confirmation du webhook Monerails ; en attendant, le
   * compte démarre en essai, sans blocage.
   */
  // Le site public n'ouvre plus de paiement d'abonnement : l'inscription démarre
  // l'essai, et les tarifs ainsi que le règlement sont dans l'espace de l'établissement.
  const checkout = null;

  const tenant = get('SELECT * FROM tenants WHERE id = ?', tenantId);
  const publicUser = {
    id: userId, email, name: data.adminName.trim(), role: 'admin',
    phone: data.phone ?? null, title: 'Direction', avatarColor: '#0f766e',
    platformRole: null, tenant: tenantPublic(tenant), access: accessState(tenant),
  };
  const queueNewEstablishmentAlert = () => deferSuperAdminAlert({
    eventKey: `tenant-signup:${tenantId}`,
    title: 'Nouvel établissement inscrit',
    body: [
      `Établissement : ${data.schoolName.trim()}`,
      `Responsable déclaré : ${data.adminName.trim()}`,
      `Pays : ${data.country} (${data.countryCode.toUpperCase()})`,
      `Offre demandée : ${plan?.name ?? plan?.id ?? 'pro'}`,
      `Référence : ${tenantId}`,
      'L’adresse du responsable doit être confirmée avant l’ouverture de sa session.',
      'Aucun identifiant de connexion ni mot de passe n’est inclus dans cette alerte.',
    ].join('\n'),
    category: 'demande',
    tenantId,
  }, res);

  // L'inscription ne délivre pas encore de session : l'adresse doit être
  // confirmée par le même code à usage unique que pour une connexion normale.
  // Le bypass n'est activable que dans les bancs d'intégration non-production.
  if (emailCodeTestBypassEnabled()) {
    const { token, expiresAt } = createSession(userId);
    res.setHeader('Set-Cookie', sessionCookie(token));
    queueNewEstablishmentAlert();
    res.status(201).json({
      checkoutUrl: checkout?.ok ? checkout.url : null,
      checkoutReference: checkout?.ok ? checkout.reference : null,
      checkoutError: checkout && !checkout.ok ? checkout.error : null,
      contactRequired: Boolean(plan?.manualOnly),
      user: publicUser,
      access: accessState(tenant),
      expiresAt,
      trialDays: TRIAL_DAYS,
      emailDelivered: welcome?.status === 'envoye',
    });
    return;
  }

  const challenge = await sendEmailCode({
    req,
    user: { id: userId, email, role: 'admin', tenant_id: tenantId },
    purpose: 'login', tenantId,
  });
  await persistNow();
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Set-Cookie', emailLoginCookie(challenge.ticket));
  queueNewEstablishmentAlert();
  res.status(201).json({
    emailCodeRequired: true,
    ticket: challenge.ticket,
    emailHint: challenge.emailHint,
    expiresAt: challenge.expiresAt,
    checkoutUrl: checkout?.ok ? checkout.url : null,
    checkoutReference: checkout?.ok ? checkout.reference : null,
    checkoutError: checkout && !checkout.ok ? checkout.error : null,
    contactRequired: Boolean(plan?.manualOnly),
    trialDays: TRIAL_DAYS,
    emailDelivered: welcome?.status === 'envoye',
    message: 'Votre établissement est créé. Saisissez le code envoyé par e-mail pour ouvrir votre session.',
  });
}));

/* ------------------- Création d'un établissement (équipe) ----------------- */

/**
 * Création d'un établissement par l'équipe : le compte propriétaire est créé
 * avec un mot de passe provisoire généré, affiché à l'opérateur et envoyé par
 * e-mail au client quand un fournisseur est configuré.
 */
router.post('/tenants', requirePlatform('manager', 'closer'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const data = parseBody(z.object({
    name: z.string().min(3, "Nom de l'établissement requis.").max(120),
    kind: z.enum(['ecole', 'universite', 'mixte']).default('ecole'),
    institutionType: z.enum(INSTITUTION_TYPE_IDS).optional(),
    country: z.string().min(2).max(80),
    countryCode: z.string().min(2).max(3),
    currency: z.string().min(3).max(3),
    ownerName: z.string().min(3, 'Nom du responsable requis.').max(80),
    email: z.string().email('Adresse e-mail invalide.').max(160),
    phone: z.string().max(40).nullable().optional(),
    plan: z.string().max(20).optional(),
    sendEmail: z.boolean().optional(),
  }), req.body);

  const email = data.email.toLowerCase().trim();
  if (get('SELECT id FROM users WHERE lower(email) = ?', email)) {
    throw badRequest('Un compte existe déjà avec cette adresse.');
  }

  const tenantId = uid('tnt');
  const userId = uid('usr');
  const ts = now();
  const plan = sellablePlanById(data.plan ?? 'pro');

  run(
    `INSERT INTO tenants (id, name, kind, institution_type, country, country_code, currency, email, phone, status, plan,
       trial_ends_at, seats, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'essai', ?, ?, ?, ?, ?, ?)`,
    tenantId, data.name.trim(), data.kind, normalizeInstitutionType(data.institutionType, data.kind),
    data.country, data.countryCode.toUpperCase(), data.currency.toUpperCase(), email, data.phone ?? null, plan?.id ?? 'pro',
    trialEndsAt(TRIAL_DAYS), plan?.seats ?? 10,
    `Créé par ${req.user.name} — essai gratuit de ${TRIAL_DAYS} jours`, ts, ts,
  );
  // Aucun mot de passe n'est créé ni transmis : la direction le choisit via le lien sécurisé.
  run(
    `INSERT INTO users (id, email, password_hash, name, role, phone, title, avatar_color, platform_role,
       tenant_id, created_at, updated_at, must_change_password)
     VALUES (?, ?, ?, ?, 'admin', ?, 'Direction', '#0f766e', NULL, ?, ?, ?, 1)`,
    userId, email, hashPassword(crypto.randomBytes(48).toString('hex')), data.ownerName.trim(), data.phone ?? null, tenantId, ts, ts,
  );
  const accessLink = issueAccessLink({ userId, tenantId, createdBy: req.user.id, kind: 'direction' });
  run('UPDATE tenants SET owner_id = ? WHERE id = ?', userId, tenantId);
  issueStaffCardIfMissing(userId);

  notify({
    userId, tenantId, kind: 'bienvenue',
    title: `Bienvenue sur School Net Academy, ${data.name.trim()} !`,
    body: `Votre espace est prêt. Identifiant : ${email}. Votre essai gratuit de ${TRIAL_DAYS} jours commence aujourd'hui.`,
    link: '/app',
  });

  const delivery = data.sendEmail === false
    ? { emailDelivery: { status: 'ignore' }, smsDelivery: null }
    : await deliverAccessLink({
      accessLink, toEmail: email, toPhone: data.phone ?? null, tenantId,
      name: data.ownerName.trim(), schoolName: data.name.trim(), roleLabel: 'direction',
      loginIdentifier: email, recipientType: 'staff',
    }).catch(() => ({ emailDelivery: { status: 'echec' }, smsDelivery: null }));
  const emailResult = delivery.emailDelivery;
  await logEvent('tenant_created', { tenantId, email, by: req.user.email });
  // Le lien doit être publié avant la réponse, sinon il peut être introuvable sur une autre instance.
  await persistNow();

  const tenant = get('SELECT * FROM tenants WHERE id = ?', tenantId);
  recordAudit({
    req,
    action: 'ecole.creation',
    entity: 'tenant',
    entityId: tenantId,
    after: {
      nom: tenant.name, type: tenant.kind, typePrecis: tenant.institution_type, plan: tenant.plan,
      pays: tenant.country, devise: tenant.currency, proprietaire: email,
    },
    schoolId: tenantId,
    tenantId,
  });
  res.status(201).json({
    tenant: tenantPublic(tenant),
    owner: { id: userId, email, name: data.ownerName.trim() },
    accessLink,
    emailStatus: emailResult.status,
    smsStatus: delivery.smsDelivery?.status ?? null,
    message: 'Espace créé. Un lien personnel à usage unique (72 h) permet à la direction de choisir son mot de passe.',
  });
}));

/* ------------------------------- Vues du site --------------------------- */

router.get('/page-views', requirePlatform('owner'), asyncHandler(async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(await pageViewTotals());
}));

/* ------------------------------- Vue d'ensemble -------------------------- */

router.get('/overview', requirePlatform('manager'), asyncHandler(async (req, res) => {
  const tenants = all('SELECT * FROM tenants ORDER BY created_at DESC');
  const nowMs = Date.now();
  const actifs = tenants.filter((tenant) => accessState(tenant).status === 'actif');
  const essais = tenants.filter((tenant) => accessState(tenant).status === 'essai');
  const bloques = tenants.filter((tenant) => accessState(tenant).blocked);
  const revenue = get("SELECT COALESCE(SUM(COALESCE(amount_fcfa, amount)), 0) AS total FROM subscriptions WHERE status = 'paye'");
  const monthRevenue = get(
    `SELECT COALESCE(SUM(COALESCE(amount_fcfa, amount)), 0) AS total FROM subscriptions
      WHERE status = 'paye' AND created_at >= ?`,
    new Date(nowMs - 30 * 86400000).toISOString(),
  );
  const subscribers = get("SELECT COUNT(*) AS c FROM newsletter_subscribers WHERE status = 'actif'");
  // MRR : chaque établissement compte le montant réellement payé pour son offre
  // (dernier abonnement payé, ramené au mois). Une modification de prix ne touche
  // donc que les nouveaux abonnements. Sans paiement, on retombe sur le prix actuel.
  const lastPaidByTenant = new Map();
  for (const row of all(
    `SELECT tenant_id, plan, COALESCE(amount_fcfa, amount) AS amount, period_start, period_end
       FROM subscriptions WHERE status = 'paye' ORDER BY created_at DESC`,
  )) {
    if (!lastPaidByTenant.has(row.tenant_id)) lastPaidByTenant.set(row.tenant_id, row);
  }
  const staff = all("SELECT id, name, email, platform_role AS platformRole FROM users WHERE platform_role IS NOT NULL");
  const recentInvoices = all(
    `SELECT s.id, s.reference, s.amount, s.currency, s.plan, s.method, s.status, s.created_at AS createdAt,
            t.name AS tenantName
       FROM subscriptions s JOIN tenants t ON t.id = s.tenant_id
      WHERE NOT EXISTS (SELECT 1 FROM platform_financial_archives a WHERE a.kind = 'subscription' AND a.record_id = s.id)
      ORDER BY s.created_at DESC LIMIT 8`,
  );

  res.json({
    kpis: {
      tenants: tenants.length,
      actifs: actifs.length,
      essais: essais.length,
      bloques: bloques.length,
      mrr: Math.round(actifs.reduce((sum, tenant) => {
        const plan = planById(tenant.plan);
        const paid = lastPaidByTenant.get(tenant.id);
        if (paid && paid.plan === tenant.plan && Number(paid.amount) > 0) {
          const days = (Date.parse(paid.period_end) - Date.parse(paid.period_start)) / 86400000;
          const months = plan?.period === 'an' ? 12 : Math.max(1, Math.round(days / 30));
          return sum + Number(paid.amount) / months;
        }
        return sum + (plan?.priceFcfa ?? 0) / (plan?.period === 'an' ? 12 : 1);
      }, 0)),
      revenue: revenue?.total ?? 0,
      revenue30d: monthRevenue?.total ?? 0,
      subscribers: subscribers?.c ?? 0,
      staff: staff.length,
    },
    trials: essais
      .map((tenant) => ({ ...tenantPublic(tenant) }))
      .sort((a, b) => String(a.trialEndsAt ?? '').localeCompare(String(b.trialEndsAt ?? '')))
      .slice(0, 6),
    tenants: tenants.slice(0, 8).map(tenantPublic),
    invoices: recentInvoices,
    staff,
  });
}));

/** Indicateurs adaptés au métier : aucune donnée financière ou liste d'équipe
 * n'est transmise aux rôles qui n'en ont pas besoin. */
router.get('/workspace', requirePlatform('manager', 'support', 'finance', 'marketing', 'closer', 'technique', 'conformite', 'relation_client', 'centre_correction'), asyncHandler(async (req, res) => {
  const role = req.user.platformRole ?? req.user.platform_role;
  const count = (sql) => Number(get(sql)?.c ?? 0);
  let metrics = {};
  if (role === 'support') {
    metrics = {
      ouverts: count("SELECT COUNT(*) AS c FROM support_tickets WHERE status = 'ouvert'"),
      enCours: count("SELECT COUNT(*) AS c FROM support_tickets WHERE status = 'en_cours'"),
      urgents: count("SELECT COUNT(*) AS c FROM support_tickets WHERE status NOT IN ('resolu','ferme') AND priority IN ('haute','urgente')"),
      acces: count("SELECT COUNT(*) AS c FROM access_requests WHERE status = 'ouverte'"),
    };
  } else if (role === 'finance') {
    metrics = {
      retraits: count("SELECT COUNT(*) AS c FROM withdrawals WHERE status IN ('demandee','validee')"),
      abonnements: count('SELECT COUNT(*) AS c FROM subscriptions'),
      tickets: count("SELECT COUNT(*) AS c FROM support_tickets WHERE status = 'ouvert' AND category = 'facturation'"),
    };
  } else if (role === 'marketing') {
    metrics = {
      abonnes: count("SELECT COUNT(*) AS c FROM newsletter_subscribers WHERE status = 'actif'"),
      brouillons: count("SELECT COUNT(*) AS c FROM newsletter_campaigns WHERE status = 'brouillon'"),
      campagnes: count("SELECT COUNT(*) AS c FROM newsletter_campaigns WHERE status = 'envoyee'"),
    };
  } else if (role === 'technique') {
    metrics = {
      ticketsTechniques: count("SELECT COUNT(*) AS c FROM support_tickets WHERE status NOT IN ('resolu','ferme') AND category = 'technique'"),
      smsEchecs: count("SELECT COUNT(*) AS c FROM sms_outbox WHERE status = 'echec'"),
    };
  } else if (role === 'closer') {
    const tenants = all('SELECT * FROM tenants');
    metrics = { essais: tenants.filter((t) => accessState(t).status === 'essai').length,
      bloques: tenants.filter((t) => accessState(t).blocked).length,
      actifs: tenants.filter((t) => accessState(t).status === 'actif').length };
  }
  res.json({ role, metrics });
}));

/* ------------------------------ Établissements --------------------------- */

router.get('/tenants', requirePlatform('manager', 'support', 'finance', 'closer', 'technique', 'conformite', 'relation_client'), asyncHandler(async (req, res) => {
  const { search = '', status = '' } = req.query;
  const filters = ['1 = 1'];
  const params = [];
  if (search) {
    filters.push('(name LIKE ? OR email LIKE ? OR country LIKE ?)');
    const q = `%${search}%`;
    params.push(q, q, q);
  }
  if (status) { filters.push('status = ?'); params.push(status); }
  const rows = all(`SELECT * FROM tenants WHERE ${filters.join(' AND ')} ORDER BY created_at DESC`, ...params);
  res.json({
    items: rows.map((tenant) => {
      const subscription = get(
        "SELECT * FROM subscriptions WHERE tenant_id = ? AND status = 'paye' ORDER BY created_at DESC LIMIT 1",
        tenant.id,
      );
      return {
        ...tenantPublic(tenant),
        logoUrl: platformLogoUrl(tenant),
        owner: get(`SELECT name, email FROM users WHERE tenant_id = ? AND platform_role IS NULL
          AND deleted_at IS NULL ORDER BY created_at LIMIT 1`, tenant.id) ?? null,
        users: activeTeamSeatCount(tenant.id),
        lastSubscription: subscription
          ? { reference: subscription.reference, amount: subscription.amount, plan: subscription.plan, createdAt: subscription.created_at, periodEnd: subscription.period_end }
          : null,
      };
    }),
  });
}));

const additionRequestForPlatform = (row) => ({
  id: row.id,
  name: row.name,
  kind: row.kind,
  institutionType: normalizeInstitutionType(row.institution_type, row.kind),
  country: row.country,
  countryCode: row.country_code,
  currency: row.currency,
  city: row.city ?? null,
  email: row.email ?? null,
  phone: row.phone ?? null,
  sourcePlan: row.source_plan,
  status: row.status,
  requesterName: row.requester_name,
  requesterEmail: row.requester_email,
  sourceTenantId: row.source_tenant_id,
  sourceTenantName: row.source_tenant_name ?? null,
  reviewNote: row.review_note ?? null,
  reviewedByName: row.reviewed_by_name ?? null,
  reviewedAt: row.reviewed_at ?? null,
  createdAt: row.created_at,
  schoolId: row.resulting_tenant_id ?? null,
});

router.get('/school-addition-requests', requirePlatform('owner', 'manager'), asyncHandler(async (_req, res) => {
  const rows = all(`SELECT r.*, t.name AS source_tenant_name
    FROM tenant_addition_requests r LEFT JOIN tenants t ON t.id=r.source_tenant_id
    ORDER BY CASE r.status WHEN 'en_attente' THEN 0 ELSE 1 END, r.created_at DESC LIMIT 100`);
  res.json({ items: rows.map(additionRequestForPlatform) });
}));

const additionDecisionSchema = z.object({
  decision: z.enum(['approuve', 'refuse']),
  note: z.string().trim().max(500).optional(),
}).strict();
const ADDITION_MAX_SCHOOLS = 12;

router.patch('/school-addition-requests/:id', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  const data = parseBody(additionDecisionSchema, req.body ?? {});
  let approvedTenant = null;
  let reviewedRequest;
  const timestamp = now();

  db.exec('BEGIN IMMEDIATE');
  try {
    const request = get('SELECT * FROM tenant_addition_requests WHERE id=?', req.params.id);
    if (!request) throw notFound('Demande d’établissement introuvable.');
    if (request.status !== 'en_attente') throw conflict('Cette demande a déjà été traitée.');
    const requester = get('SELECT id,name,email,role FROM users WHERE id=?', request.requester_id);
    if (!requester || requester.role !== 'admin') throw conflict('Le compte direction associé à cette demande n’est plus actif.');

    if (data.decision === 'approuve') {
      const source = get('SELECT * FROM tenants WHERE id=?', request.source_tenant_id);
      if (!source || !planCanAddSchools(source.plan ?? '')) {
        throw conflict('Le compte source n’est plus éligible à l’ajout d’établissements.');
      }
      const owned = new Set(all('SELECT id FROM tenants WHERE owner_id=?', requester.id).map((row) => row.id));
      if (!source.owner_id || source.owner_id === requester.id) owned.add(source.id);
      if (owned.size >= ADDITION_MAX_SCHOOLS) throw conflict(`Le compte a atteint la limite de ${ADDITION_MAX_SCHOOLS} établissements.`);
      if (get('SELECT id FROM tenants WHERE (owner_id=? OR id=?) AND lower(name)=lower(?) LIMIT 1',
        requester.id, source.id, request.name)) {
        throw conflict('Un établissement portant déjà ce nom existe pour ce compte.');
      }

      const tenantId = uid('tnt');
      run(`INSERT INTO tenants (id,name,kind,institution_type,country,country_code,currency,email,phone,status,plan,
          trial_ends_at,seats,owner_id,notes,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,'essai','pro',?,12,?,?,?,?)`,
      tenantId, request.name, request.kind, normalizeInstitutionType(request.institution_type, request.kind),
      request.country, request.country_code, request.currency,
      request.email ?? requester.email ?? null, request.phone ?? null,
      trialEndsAt(TRIAL_DAYS), requester.id,
      `Créé après approbation de la demande ${request.id} par ${req.user.name} — essai de ${TRIAL_DAYS} jours`, timestamp, timestamp);
      if (request.city) run('UPDATE tenants SET city=? WHERE id=?', request.city, tenantId);
      approvedTenant = get('SELECT * FROM tenants WHERE id=?', tenantId);
      run(`UPDATE tenant_addition_requests SET status='approuve',resulting_tenant_id=?,review_note=?,reviewed_by=?,
          reviewed_by_name=?,reviewed_at=?,updated_at=? WHERE id=? AND status='en_attente'`,
      tenantId, data.note || null, req.user.id, req.user.name, timestamp, timestamp, request.id);

      const auditId = recordAudit({
        req, action: 'plateforme.etablissement.ajout_approuve', entity: 'tenant_addition_request', entityId: request.id,
        before: { status: 'en_attente' }, after: { status: 'approuve', tenantId, plan: approvedTenant.plan },
        schoolId: tenantId, tenantId,
      });
      if (!auditId) throw new Error('Journal d’audit indisponible; la demande n’a pas été approuvée.');
      notify({ userId: requester.id, tenantId, kind: 'bienvenue',
        title: `Demande approuvée — ${approvedTenant.name}`,
        body: `Votre nouvel espace est prêt. Un essai de ${TRIAL_DAYS} jours commence après validation; ouvrez-le depuis Établissements.`,
        link: '/app/etablissements' });
    } else {
      run(`UPDATE tenant_addition_requests SET status='refuse',review_note=?,reviewed_by=?,reviewed_by_name=?,
          reviewed_at=?,updated_at=? WHERE id=? AND status='en_attente'`,
      data.note || null, req.user.id, req.user.name, timestamp, timestamp, request.id);
      const auditId = recordAudit({
        req, action: 'plateforme.etablissement.ajout_refuse', entity: 'tenant_addition_request', entityId: request.id,
        before: { status: 'en_attente' }, after: { status: 'refuse', note: data.note || null },
        schoolId: request.source_tenant_id, tenantId: request.source_tenant_id,
      });
      if (!auditId) throw new Error('Journal d’audit indisponible; la décision n’a pas été enregistrée.');
      notify({ userId: requester.id, tenantId: request.source_tenant_id, kind: 'support',
        title: `Demande non approuvée — ${request.name}`,
        body: data.note || 'L’équipe plateforme n’a pas pu approuver cette demande.',
        link: '/app/etablissements' });
    }

    reviewedRequest = get('SELECT * FROM tenant_addition_requests WHERE id=?', request.id);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction déjà terminée */ }
    throw error;
  }

  res.json({
    request: additionRequestForPlatform({ ...reviewedRequest, source_tenant_name: get('SELECT name FROM tenants WHERE id=?', reviewedRequest.source_tenant_id)?.name }),
    tenant: approvedTenant ? tenantPublic(approvedTenant) : null,
  });
}));

/**
 * Archives visibles au seul propriétaire de la plateforme. Le corps métier est
 * compressé en base; une liste ne renvoie que les métadonnées et les compteurs.
 */
router.get('/tenant-archives', requirePlatform('owner'), asyncHandler(async (_req, res) => {
  const total = Number(get('SELECT COUNT(*) AS c FROM tenant_archives')?.c ?? 0);
  const rows = all(`SELECT id, tenant_id, tenant_name, tenant_created_at, archived_at, deleted_at,
      deleted_by, deleted_by_name, status, row_counts_json, checksum
    FROM tenant_archives ORDER BY COALESCE(deleted_at, archived_at) DESC, id DESC LIMIT 250`);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ total, items: rows.map((row) => {
    let rowCounts = {};
    try { rowCounts = JSON.parse(row.row_counts_json || '{}'); } catch { /* archive ancienne */ }
    return {
      id: row.id,
      tenantId: row.tenant_id,
      tenantName: row.tenant_name,
      tenantCreatedAt: row.tenant_created_at,
      archivedAt: row.archived_at,
      deletedAt: row.deleted_at,
      deletedBy: row.deleted_by,
      deletedByName: row.deleted_by_name,
      status: row.status,
      rowCounts,
      checksum: row.checksum,
    };
  }) });
}));

router.get('/tenant-archives/:id/export', requirePlatform('owner'), asyncHandler(async (req, res) => {
  const archive = get('SELECT tenant_name, payload_gzip, checksum FROM tenant_archives WHERE id = ?', req.params.id);
  if (!archive) throw notFound('Archive introuvable.');
  const snapshot = decodeTenantArchive(archive.payload_gzip, archive.checksum);
  const filename = slug(archive.tenant_name).replace(/\./g, '-') || 'etablissement';
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="archive-school-net-${filename}.json"`);
  res.send(JSON.stringify(snapshot, null, 2));
}));

const tenantArchivePrepareSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

/**
 * Prépare et publie une copie complète consultable avant toute suppression.
 * L'audit et l'instantané sont capturés dans la même transaction; l'action ne
 * retire aucune donnée opérationnelle.
 */
router.post('/tenants/:id/archive', requirePlatform('owner'), asyncHandler(async (req, res) => {
  const data = parseBody(tenantArchivePrepareSchema, req.body ?? {});
  let archiveId;
  let archivedAt;
  let counts;
  let prepared;

  db.exec('BEGIN IMMEDIATE');
  try {
    const target = get('SELECT * FROM tenants WHERE id = ?', req.params.id);
    if (!target) throw notFound('Établissement introuvable.');
    const existing = get('SELECT id FROM tenant_archives WHERE tenant_id = ?', target.id);
    archiveId = existing?.id ?? uid('arc');
    archivedAt = now();
    const auditId = recordAudit({
      req,
      action: 'ecole.archive_preparee',
      entity: 'tenant',
      entityId: target.id,
      before: existing ? { archiveId, status: 'prepared' } : null,
      after: { archiveId, status: 'prepared', reason: data.reason ?? null },
      schoolId: target.id,
      tenantId: target.id,
    });
    if (!auditId) throw new Error('Le journal d’audit n’a pas pu confirmer la préparation de l’archive.');

    const snapshot = collectTenantData(target.id, { exportedAt: archivedAt, transaction: false });
    snapshot.archive = {
      id: archiveId,
      tenantId: target.id,
      tenantName: target.name,
      status: 'prepared',
      archivedAt,
      deletedAt: null,
      preparedBy: { id: req.user.id, name: req.user.name },
      reason: data.reason ?? null,
    };
    counts = Object.fromEntries(Object.entries(snapshot.tables).map(([table, rows]) => [table, rows.length]));
    prepared = encodeTenantArchive(snapshot);
    run(`INSERT INTO tenant_archives (id, tenant_id, tenant_name, tenant_created_at, archived_at, deleted_at,
        deleted_by, deleted_by_name, status, row_counts_json, payload_gzip, checksum, updated_at)
      VALUES (?, ?, ?, ?, ?, NULL, ?, ?, 'prepared', ?, ?, ?, ?)
      ON CONFLICT(tenant_id) DO UPDATE SET
        id = excluded.id, tenant_name = excluded.tenant_name,
        tenant_created_at = excluded.tenant_created_at, archived_at = excluded.archived_at,
        deleted_at = NULL, deleted_by = excluded.deleted_by, deleted_by_name = excluded.deleted_by_name,
        status = 'prepared', row_counts_json = excluded.row_counts_json,
        payload_gzip = excluded.payload_gzip, checksum = excluded.checksum, updated_at = excluded.updated_at`,
    archiveId, target.id, target.name, target.created_at ?? null, archivedAt,
    req.user.id, req.user.name, JSON.stringify(counts), prepared.payloadGzip, prepared.checksum, archivedAt);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* rien à annuler */ }
    throw error;
  }

  const archivePersist = await persistNow();
  const currentPersistence = persistenceStatus();
  if (currentPersistence.mode === 'supabase' && archivePersist?.saved !== true) {
    const restored = await restorePublishedSnapshot().catch(() => ({ reloaded: false }));
    throw new HttpError(503, restored?.reloaded
      ? 'L’archive n’a pas pu être confirmée sur le stockage partagé. Aucune suppression n’a été effectuée; vérifiez la persistance puis réessayez.'
      : 'La préparation de l’archive n’a pas pu être confirmée. Aucune suppression n’a été effectuée; actualisez avant toute nouvelle action.');
  }

  res.setHeader('Cache-Control', 'no-store');
  res.status(201).json({
    ok: true,
    archive: {
      id: archiveId,
      tenantId: req.params.id,
      archivedAt,
      status: 'prepared',
      rowCounts: counts,
      checksum: prepared.checksum,
    },
    persistence: persistenceStatus().mode,
  });
}));

const tenantDeleteSchema = z.object({
  archiveId: z.string().trim().min(1, 'Préparez d’abord une archive consultable.').max(80),
  confirmation: z.string().trim().min(1, 'Confirmez le nom exact de l’établissement.').max(120),
  reason: z.string().trim().max(500).optional(),
});

/**
 * Suppression uniquement après préparation, publication et examen explicite de
 * l'archive. Le contenu est re-comparé sous transaction : si l'école a changé
 * depuis l'export, il faut préparer et consulter une nouvelle archive.
 */
/* Sauvegardes quotidiennes et bilans hebdomadaires de chaque établissement (lecture seule, tracée). */

router.get('/tenants/:id/continuity', requirePlatform('owner', 'manager', 'support'), asyncHandler(async (req, res) => {
  const tenant = get('SELECT id, name FROM tenants WHERE id = ?', req.params.id);
  if (!tenant) throw notFound('Établissement introuvable.');
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    tenant: { id: tenant.id, name: tenant.name },
    reports: listTenantReports(tenant.id),
    backups: listTenantBackups(tenant.id),
  });
}));

router.get('/sandboxes', requirePlatform('owner', 'manager', 'support'), asyncHandler(async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const rows = all(`SELECT t.id, t.name, t.email, t.created_at, t.trial_ends_at, t.sandbox_expires_at, t.sandbox_validated_at,
      (SELECT COUNT(*) FROM students s WHERE s.school_id = t.id) AS students,
      (SELECT COUNT(*) FROM users u WHERE u.tenant_id = t.id AND u.role = 'admin') AS admins
    FROM tenants t
    WHERE t.sandbox_expires_at IS NOT NULL OR t.sandbox_validated_at IS NOT NULL
    ORDER BY t.created_at DESC LIMIT 200`);
  res.json({
    items: rows.map((row) => ({
      id: row.id, name: row.name, ownerEmail: row.email, createdAt: row.created_at,
      expiresAt: row.sandbox_expires_at ?? null, validatedAt: row.sandbox_validated_at ?? null,
      status: sandboxStatus(row), students: row.students, admins: row.admins,
    })),
  });
}));

router.post('/sandboxes/:id/validate', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  const row = get('SELECT * FROM tenants WHERE id = ?', req.params.id);
  if (!row) throw notFound('Établissement introuvable.');
  if (!row.sandbox_expires_at) throw conflict('Cet espace n’est pas une démonstration en attente de validation.');
  const ts = now();
  run(`UPDATE tenants SET sandbox_expires_at = NULL, sandbox_validated_at = ?, trial_ends_at = ?, notes = ?, updated_at = ?
    WHERE id = ?`,
  ts, trialEndsAt(TRIAL_DAYS), 'Démonstration validée par la super-administration : essai normal, abonnement à activer.', ts, row.id);
  recordAudit({
    req, action: 'demo.validee', entity: 'tenant', entityId: row.id, tenantId: row.id, schoolId: row.id,
    before: { expiresAt: row.sandbox_expires_at }, after: { status: 'validee', essaiJours: TRIAL_DAYS },
  });
  res.json({ ok: true, validatedAt: ts });
}));

/** Réintégration d'un établissement supprimé, à partir de son archive. Les comptes reçoivent un lien d'accès. */
router.post('/tenant-archives/:id/restore', requirePlatform('owner'), asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    confirmation: z.string().trim().min(1).max(200),
    reason: z.string().trim().min(5, 'Indiquez un motif de 5 caractères minimum.').max(300),
  }), req.body ?? {});
  const archive = get('SELECT * FROM tenant_archives WHERE id = ?', req.params.id);
  if (!archive) throw notFound('Archive introuvable.');
  if (archive.status !== 'deleted') throw conflict('Seule l’archive d’un établissement supprimé peut être réintégrée.');
  if (data.confirmation !== String(archive.tenant_name ?? '').trim()) {
    throw badRequest('Le nom de confirmation ne correspond pas exactement à cet établissement. Aucune donnée n’a été modifiée.');
  }
  let snapshot;
  try {
    snapshot = decodeTenantArchive(archive.payload_gzip, archive.checksum);
  } catch {
    throw conflict('L’archive ne passe pas le contrôle d’intégrité. Aucune donnée n’a été réintégrée.');
  }
  const result = restoreTenantSnapshot(snapshot);
  const totals = Object.values(result.inserted).reduce((sum, value) => sum + value, 0);
  recordAudit({
    req, action: 'ecole.reintegree', entity: 'tenant', entityId: result.tenantId, tenantId: result.tenantId, schoolId: result.tenantId,
    after: { motif: data.reason, lignesReintegrees: totals, lignesDejaPresentes: Object.values(result.ignored).reduce((s, v) => s + v, 0),
      tablesInconnues: result.unknownTables.length },
  });
  const persisted = await persistNow();
  if (persistenceStatus().mode === 'supabase' && persisted?.saved !== true) {
    throw new HttpError(503, 'La réintégration n’a pas été confirmée sur le stockage partagé. Actualisez avant toute nouvelle action.');
  }
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    ok: true, tenantId: result.tenantId, rowsRestored: totals, inserted: result.inserted, ignored: result.ignored,
    accountsNote: 'Les comptes sont réintégrés sans mot de passe. Envoyez un lien d’accès sécurisé à la direction depuis la fiche de l’établissement.',
  });
}));

router.delete('/tenants/:id', requirePlatform('owner'), asyncHandler(async (req, res) => {
  const data = parseBody(tenantDeleteSchema, req.body ?? {});
  if (persistenceStatus().mode === 'supabase' && persistenceStatus().dirty) {
    throw new HttpError(503, 'Une archive ou une écriture n’est pas confirmée dans le stockage partagé. Actualisez et vérifiez l’état avant de supprimer.');
  }

  let snapshot;
  let counts;
  let deletedAt;
  let deletion;
  let target;
  const archiveId = data.archiveId;
  let journalUserIds = [];

  db.exec('BEGIN IMMEDIATE');
  try {
    target = get('SELECT * FROM tenants WHERE id = ?', req.params.id);
    if (!target) throw notFound('Établissement introuvable.');
    if (data.confirmation !== String(target.name ?? '').trim()) {
      throw badRequest('Le nom de confirmation ne correspond pas exactement à cet établissement. Aucune donnée n’a été modifiée.');
    }
    const storedArchive = get('SELECT * FROM tenant_archives WHERE id = ? AND tenant_id = ?', archiveId, target.id);
    if (!storedArchive || storedArchive.status !== 'prepared') {
      throw new HttpError(409, 'Préparez une archive complète et consultez-la avant de supprimer cet établissement.');
    }

    try {
      snapshot = decodeTenantArchive(storedArchive.payload_gzip, storedArchive.checksum);
    } catch {
      throw new HttpError(409, 'L’archive préparée ne passe pas le contrôle d’intégrité. Préparez une nouvelle archive avant toute suppression.');
    }
    if (snapshot?.tenant?.id !== target.id || snapshot?.archive?.id !== storedArchive.id
      || snapshot?.archive?.status !== 'prepared') {
      throw new HttpError(409, 'L’archive ne correspond pas à cet établissement. Préparez une nouvelle archive avant toute suppression.');
    }
    const currentSnapshot = collectTenantData(target.id, { transaction: false });
    if (JSON.stringify(currentSnapshot.tables) !== JSON.stringify(snapshot.tables)) {
      throw new HttpError(409, 'Les données de l’établissement ont changé depuis la préparation de l’archive. Préparez et consultez une nouvelle archive avant suppression.');
    }
    try { counts = JSON.parse(storedArchive.row_counts_json || '{}'); } catch { counts = {}; }

    journalUserIds = all('SELECT id FROM users WHERE tenant_id = ?', target.id).map((row) => row.id);
    deletion = deleteTenantOperationalData(target.id);
    const removed = run('DELETE FROM tenants WHERE id = ?', target.id);
    if (Number(removed.changes ?? 0) !== 1) throw new Error('Suppression de la fiche école non confirmée.');
    deletedAt = now();
    const auditId = recordAudit({
      req,
      action: 'ecole.supprimee',
      entity: 'tenant',
      entityId: target.id,
      before: { name: target.name, status: target.status, plan: target.plan, kind: target.kind },
      after: {
        status: 'supprimee', archiveId, rowsArchived: Object.values(counts).reduce((sum, value) => sum + value, 0),
        rowsRemoved: deletion.totalDeleted, deletedUsers: deletion.deletedUsers, retainedUsers: deletion.retainedUsers,
      },
      schoolId: target.id,
      tenantId: target.id,
    });
    if (!auditId) throw new Error('Le journal d’audit n’a pas pu confirmer la suppression.');
    const auditRow = get('SELECT * FROM audit_log WHERE id = ?', auditId);
    if (auditRow) {
      snapshot.tables.audit_log ??= [];
      snapshot.tables.audit_log.push(auditRow);
      snapshot.tables.audit_log.sort((a, b) => String(a.id ?? '').localeCompare(String(b.id ?? '')));
      counts.audit_log = snapshot.tables.audit_log.length;
    }
    snapshot.archive = {
      ...snapshot.archive,
      status: 'deleted',
      deletedAt,
      deletedBy: { id: req.user.id, name: req.user.name },
      reason: data.reason ?? snapshot.archive.reason ?? null,
    };
    const finalized = encodeTenantArchive(snapshot);
    const updatedArchive = run(`UPDATE tenant_archives SET status = 'deleted', deleted_at = ?, deleted_by = ?,
        deleted_by_name = ?, row_counts_json = ?, payload_gzip = ?, checksum = ?, updated_at = ?
      WHERE id = ? AND tenant_id = ? AND status = 'prepared'`,
    deletedAt, req.user.id, req.user.name, JSON.stringify(counts), finalized.payloadGzip,
    finalized.checksum, deletedAt, archiveId, target.id);
    if (Number(updatedArchive.changes ?? 0) !== 1) throw new Error('Finalisation de l’archive non confirmée.');
    db.exec('COMMIT');
    // Journal de connexion partagé purgé après validation locale (jamais dans la transaction).
    if (!(await forgetLoginJournal(journalUserIds))) {
      console.error(`[plateforme] journal de connexion non effacé pour l’établissement ${target.id} : à reprendre`);
    }
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* rien à annuler */ }
    throw error;
  }

  const deletionPersist = await persistNow();
  if (persistenceStatus().mode === 'supabase' && deletionPersist?.saved !== true) {
    const restored = await restorePublishedSnapshot().catch(() => ({ reloaded: false }));
    throw new HttpError(503, restored?.reloaded
      ? 'La suppression n’a pas été confirmée. L’archive préparée et l’établissement ont été conservés; vérifiez l’état puis réessayez.'
      : 'La suppression n’a pas pu être confirmée sur le stockage partagé. L’archive préalable est conservée; actualisez la liste avant toute nouvelle action.');
  }

  res.setHeader('Cache-Control', 'no-store');
  res.json({
    ok: true,
    removed: target.id,
    archive: {
      id: archiveId,
      tenantId: target.id,
      tenantName: target.name,
      deletedAt,
      status: 'deleted',
      rowCounts: counts,
      checksum: get('SELECT checksum FROM tenant_archives WHERE id = ?', archiveId)?.checksum ?? null,
    },
    deletion,
    persistence: persistenceStatus().mode,
  });
}));

const tenantPatch = z.object({
  status: z.enum(['essai', 'actif', 'expire', 'suspendu']).optional(),
  plan: z.string().max(20).nullable().optional(),
  trialDays: z.number().int().min(2).max(60).optional(),
  seats: z.number().int().min(1).max(999).optional(),
  notes: z.string().max(400).nullable().optional(),
  name: z.string().min(3, 'Nom trop court.').max(120).optional(),
  email: z.string().email('Adresse e-mail invalide.').max(160).nullable().optional(),
  phone: z.string().max(40).nullable().optional(),
  /** Retire la date de fin de période payée (retour à un accès sans échéance). */
  clearPaidUntil: z.boolean().optional(),
  /** Annuaire public : présence dans la liste et ouverture aux demandes. */
  publicListing: z.boolean().optional(),
  admissionsOpen: z.boolean().optional(),
  testFee: z.number().int().min(0).max(500_000).optional(),
  testFeeNote: z.string().trim().max(240).nullable().optional(),
  city: z.string().max(80).nullable().optional(),
});

router.patch('/tenants/:id', requirePlatform('owner', 'manager', 'finance'), asyncHandler(async (req, res) => {
  const tenant = get('SELECT * FROM tenants WHERE id = ?', req.params.id);
  if (!tenant) throw notFound('Établissement introuvable.');
  const before = tenant;
  const data = parseBody(tenantPatch, req.body);
  if (data.seats !== undefined && (req.user.platformRole ?? req.user.platform_role) !== 'owner') {
    throw forbidden('Seul le super-administrateur peut modifier le nombre de comptes d’équipe autorisés.');
  }
  const fields = [];
  const params = [];
  if (data.status) { fields.push('status = ?'); params.push(data.status); }
  if (data.plan !== undefined) { fields.push('plan = ?'); params.push(data.plan); }
  if (data.seats !== undefined) { fields.push('seats = ?'); params.push(data.seats); }
  if (data.notes !== undefined) { fields.push('notes = ?'); params.push(data.notes); }
  if (data.name) { fields.push('name = ?'); params.push(data.name.trim()); }
  if (data.email !== undefined) { fields.push('email = ?'); params.push(data.email ? data.email.toLowerCase().trim() : null); }
  if (data.phone !== undefined) { fields.push('phone = ?'); params.push(data.phone ?? null); }
  if (data.clearPaidUntil) { fields.push('paid_until = NULL'); }
  if (data.city !== undefined) { fields.push('city = ?'); params.push(data.city ?? null); }
  if (data.publicListing !== undefined) { fields.push('public_listing = ?'); params.push(data.publicListing ? 1 : 0); }
  if (data.admissionsOpen !== undefined) { fields.push('admissions_open = ?'); params.push(data.admissionsOpen ? 1 : 0); }
  if (data.testFee !== undefined) { fields.push('test_fee = ?'); params.push(data.testFee); }
  if (data.testFeeNote !== undefined) { fields.push('test_fee_note = ?'); params.push(data.testFeeNote); }
  if (data.trialDays) {
    fields.push('status = ?', 'trial_ends_at = ?');
    params.push('essai', addDays(data.trialDays));
  }
  if (!fields.length) throw badRequest('Aucune modification fournie.');
  fields.push('updated_at = ?');
  params.push(now(), req.params.id);
  run(`UPDATE tenants SET ${fields.join(', ')} WHERE id = ?`, ...params);

  const updated = get('SELECT * FROM tenants WHERE id = ?', req.params.id);
  recordAudit({
    req,
    action: data.status ? `ecole.${data.status}` : 'ecole.maj',
    entity: 'tenant',
    entityId: req.params.id,
    before: { nom: before.name, statut: before.status, plan: before.plan, sieges: before.seats },
    after: { nom: updated.name, statut: updated.status, plan: updated.plan, sieges: updated.seats },
    schoolId: updated.id,
    tenantId: updated.id,
  });

  if (data.status && data.status !== before.status) {
    deferSchoolStatusAlert({ tenant: updated, status: data.status, response: res });
  }
  if (data.status === 'actif') {
    const owner = get('SELECT id FROM users WHERE tenant_id = ? ORDER BY created_at LIMIT 1', req.params.id);
    notify({
      userId: owner?.id, tenantId: req.params.id, kind: 'abonnement',
      title: 'Votre établissement est activé',
      body: "L'accès complet à la plateforme est ouvert. Bonne rentrée !",
      link: '/app',
    });
  }
  res.json({ tenant: tenantPublic(get('SELECT * FROM tenants WHERE id = ?', req.params.id)) });
}));

/* ------------------------------- Abonnements ----------------------------- */

/* L'activation d'abonnement vit dans server/subscriptions.js : elle est aussi
 * déclenchée par le webhook Monerails (paiement en ligne). */

const paySchema = z.object({
  plan: z.string().min(2, 'Offre requise.'),
  method: z.enum(['mobile_money', 'carte', 'virement', 'especes']),
  phone: z.string().max(40).nullable().optional(),
});

function availableContact(value) {
  const contact = String(value ?? '').trim();
  return contact || null;
}

function makeTenantReminder(tenant, owner = null, catalog = getPlanCatalog()) {
  const state = accessState(tenant);
  const plan = catalog.find((item) => item.id === tenant.plan) ?? null;
  const planName = plan?.name ?? tenant.plan ?? 'School Net Academy';
  const email = availableContact(owner?.email) || availableContact(tenant.email);
  const phone = availableContact(tenant.phone) || availableContact(owner?.phone);
  const isUniversity = tenant.kind === 'universite'
    || tenant.institution_type === 'universite'
    || plan?.manualOnly === true;
  let title;
  let statusText;
  let smsText;

  if (state.status === 'essai') {
    title = `Votre essai ${planName} se termine dans ${state.daysLeft} jour(s)`;
    statusText = `L’essai de ${tenant.name} se termine dans ${state.daysLeft} jour(s). Contactez notre équipe pour choisir la suite de votre abonnement.`;
    smsText = `Votre essai se termine dans ${state.daysLeft} j.`;
  } else if (state.status === 'essai_expire' || state.status === 'expire') {
    title = 'Votre abonnement School Net Academy nécessite un suivi';
    statusText = state.status === 'essai_expire'
      ? `L’essai de ${tenant.name} est terminé. Contactez notre équipe pour rétablir l’accès à votre établissement.`
      : `L’abonnement de ${tenant.name} est arrivé à échéance. Contactez notre équipe pour le renouveler.`;
    smsText = state.status === 'essai_expire' ? 'Votre essai est terminé.' : 'Votre abonnement est arrivé à échéance.';
  } else if (state.status === 'suspendu') {
    title = 'Votre accès School Net Academy nécessite un suivi';
    statusText = `L’accès de ${tenant.name} est actuellement suspendu. Contactez notre équipe afin que nous puissions vous accompagner.`;
    smsText = 'Votre accès est suspendu; contactez le support.';
  } else {
    title = 'Point de suivi de votre compte School Net Academy';
    statusText = `Nous restons disponibles pour accompagner ${tenant.name}. Si un règlement ou un renouvellement est en attente, contactez notre équipe; si votre compte est déjà à jour, aucune action n’est nécessaire.`;
    smsText = 'Message de suivi concernant votre compte.';
  }

  const universityText = isUniversity
    ? 'Pour une université, l’ouverture et l’activation du compte sont traitées manuellement par le support; aucun paiement public n’est demandé.'
    : null;
  return {
    tenant, owner, state, plan, planName, isUniversity, email, phone, title,
    intro: `Bonjour ${owner?.name ?? tenant.owner_name ?? tenant.name},`,
    body: [statusText, universityText, 'Si vous avez déjà réglé votre abonnement, merci de ne pas tenir compte de ce message.']
      .filter(Boolean).join(' '),
    smsBody: `School Net Academy : ${smsText}${isUniversity ? ' Activation université : support.' : ''} Si votre compte est à jour, ignorez ce message.`,
  };
}

function platformReminderContacts() {
  const catalog = getPlanCatalog();
  const rows = all(`
    SELECT t.*,
           u.id AS reminder_owner_id, u.name AS reminder_owner_name,
           u.email AS reminder_owner_email, u.phone AS reminder_owner_phone
      FROM tenants t
      LEFT JOIN users u ON u.id = COALESCE(
        t.owner_id,
        (SELECT fallback.id FROM users fallback
          WHERE fallback.tenant_id = t.id AND fallback.platform_role IS NULL AND fallback.role = 'admin'
          ORDER BY fallback.created_at LIMIT 1)
      )
     ORDER BY t.created_at, t.id
  `);
  return rows.map((tenant) => {
    const owner = tenant.reminder_owner_id ? {
      id: tenant.reminder_owner_id,
      name: tenant.reminder_owner_name,
      email: tenant.reminder_owner_email,
      phone: tenant.reminder_owner_phone,
    } : null;
    return makeTenantReminder(tenant, owner, catalog);
  });
}

function reminderRecipients(plans) {
  const eligible = plans.filter((plan) => plan.email || plan.phone);
  const byAccessStatus = {};
  for (const plan of plans) byAccessStatus[plan.state.status] = (byAccessStatus[plan.state.status] ?? 0) + 1;
  const email = eligible.filter((plan) => plan.email).length;
  const sms = eligible.filter((plan) => plan.phone).length;
  const both = eligible.filter((plan) => plan.email && plan.phone).length;
  return {
    totalTenants: plans.length,
    eligibleTenants: eligible.length,
    withoutContact: plans.length - eligible.length,
    recipients: { email, sms, both, emailOnly: email - both, smsOnly: sms - both },
    byAccessStatus,
    eligible,
  };
}

async function forEachConcurrent(items, concurrency, task) {
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      await task(items[index], index);
    }
  }));
}

function addDeliveryStatus(channel, result) {
  if (!result) return;
  const status = String(result.status ?? 'echec');
  channel[status] = (channel[status] ?? 0) + 1;
  channel.total += 1;
}

/** Prévisualisation sans envoi, puis campagne groupée réservée au super-admin. */
router.post('/tenants/reminders/bulk', requirePlatform('owner'), asyncHandler(async (req, res) => {
  const data = parseBody(z.object({ dryRun: z.boolean().default(false) }), req.body ?? {});
  const plans = platformReminderContacts();
  const summary = reminderRecipients(plans);
  if (data.dryRun) {
    return res.json({
      preview: true,
      totalTenants: summary.totalTenants,
      eligibleTenants: summary.eligibleTenants,
      withoutContact: summary.withoutContact,
      recipients: summary.recipients,
      byAccessStatus: summary.byAccessStatus,
      message: `${summary.eligibleTenants} établissement(s) ont au moins un contact disponible. La prévisualisation n’a envoyé aucun message.`,
    });
  }

  const appBase = publicAppUrl();
  const delivery = {
    email: { total: 0, envoye: 0, en_attente: 0, echec: 0 },
    sms: { total: 0, envoye: 0, en_attente: 0, simule: 0, echec: 0, bloque_abonnement: 0 },
  };
  const details = new Array(summary.eligible.length);
  await forEachConcurrent(summary.eligible, 4, async (reminder, index) => {
    const emailTask = reminder.email
      ? sendMail({
        to: reminder.email,
        tenantId: reminder.tenant.id,
        kind: 'relance',
        subject: reminder.title,
        html: renderEmail({
          title: reminder.title,
          preheader: reminder.body.slice(0, 120),
          intro: reminder.intro,
          blocks: [
            { text: reminder.body },
            { text: `Offre : ${reminder.planName}. Statut actuel : ${reminder.state.status}.` },
          ],
          cta: reminder.isUniversity
            ? universitySupportCta()
            : { label: 'Ouvrir mon espace', url: `${appBase}/connexion` },
          footnote: 'Message envoyé par l’équipe School Net Academy.',
        }),
      }).catch(() => ({ status: 'echec' }))
      : Promise.resolve(null);
    const smsTask = reminder.phone
      ? sendPlatformSms({
        tenantId: reminder.tenant.id,
        to: reminder.phone,
        body: reminder.smsBody,
      }).catch(() => ({ status: 'echec' }))
      : Promise.resolve(null);
    const [emailResult, smsResult] = await Promise.all([emailTask, smsTask]);
    addDeliveryStatus(delivery.email, emailResult);
    addDeliveryStatus(delivery.sms, smsResult);
    details[index] = {
      tenantId: reminder.tenant.id,
      tenantName: reminder.tenant.name,
      accessStatus: reminder.state.status,
      email: emailResult?.status ?? null,
      sms: smsResult?.status ?? null,
    };
  });

  const campaignId = uid('rmd');
  recordAudit({
    req, action: 'plateforme.relance_etablissements', entity: 'tenant_reminder', entityId: campaignId,
    after: {
      totalTenants: summary.totalTenants,
      eligibleTenants: summary.eligibleTenants,
      withoutContact: summary.withoutContact,
      recipients: summary.recipients,
      byAccessStatus: summary.byAccessStatus,
      delivery,
    },
  });
  res.json({
    id: campaignId,
    preview: false,
    totalTenants: summary.totalTenants,
    eligibleTenants: summary.eligibleTenants,
    withoutContact: summary.withoutContact,
    recipients: summary.recipients,
    byAccessStatus: summary.byAccessStatus,
    delivery,
    details: details.slice(0, 200),
    detailsTruncated: details.length > 200,
    message: `Relance traitée pour ${summary.eligibleTenants} établissement(s). Les statuts par canal sont disponibles dans les journaux e-mail et SMS.`,
  });
}));

/** Relance commerciale individuelle : e-mail et SMS financés par la plateforme. */
router.post('/tenants/:id/remind', requirePlatform('owner', 'manager', 'closer', 'support', 'relation_client'), asyncHandler(async (req, res) => {
  const tenant = get('SELECT * FROM tenants WHERE id = ?', req.params.id);
  if (!tenant) throw notFound('Établissement introuvable.');
  const owner = tenant.owner_id
    ? get('SELECT * FROM users WHERE id = ?', tenant.owner_id)
    : get("SELECT * FROM users WHERE tenant_id = ? AND platform_role IS NULL AND role = 'admin' ORDER BY created_at LIMIT 1", tenant.id);
  const reminder = makeTenantReminder(tenant, owner);
  if (!reminder.email && !reminder.phone) throw badRequest('Aucun contact connu pour cet établissement : renseignez un e-mail ou un téléphone.');

  const results = { email: null, sms: null };
  if (reminder.email) {
    const sent = await sendMail({
      to: reminder.email,
      tenantId: tenant.id,
      kind: 'relance',
      subject: reminder.title,
      html: renderEmail({
        title: reminder.title,
        preheader: reminder.body.slice(0, 120),
        intro: reminder.intro,
        blocks: [
          { text: reminder.body },
          { text: `Offre : ${reminder.planName}. Statut actuel : ${reminder.state.status}.` },
        ],
        cta: reminder.isUniversity
          ? universitySupportCta()
          : { label: 'Ouvrir mon espace', url: `${publicAppUrl()}/connexion` },
        footnote: 'Message envoyé par l’équipe School Net Academy.',
      }),
    });
    results.email = sent.status;
  }
  if (reminder.phone) {
    const sms = await sendPlatformSms({
      tenantId: tenant.id,
      to: reminder.phone,
      body: reminder.smsBody,
    });
    results.sms = sms?.status ?? null;
  }
  recordAudit({
    req, action: 'ecole.relance', entity: 'tenant', entityId: tenant.id,
    after: { tenant: tenant.name, email: results.email, sms: results.sms },
    schoolId: tenant.id, tenantId: tenant.id,
  });
  res.json({
    ok: results.email === 'envoye' || results.sms === 'envoye',
    sent: results,
    message: results.email === 'envoye' || results.sms === 'envoye'
      ? `Relance envoyée à ${reminder.email ?? reminder.phone}.`
      : 'Relance enregistrée mais non transmise : vérifiez la configuration e-mail et SMS.',
  });
}));

/** Logo d'établissement stocké en data URL : flux privé plutôt que base64 dans chaque réponse de liste. */
router.get('/tenants/:id/logo', requirePlatform('owner', 'manager', 'support', 'finance', 'closer'), asyncHandler(async (req, res) => {
  const tenant = get('SELECT logo_url FROM tenants WHERE id = ?', req.params.id);
  if (!tenant?.logo_url) throw notFound('Logo introuvable.');
  const match = /^data:image\/(png|jpe?g|webp|svg\+xml);base64,([A-Za-z0-9+/]+={0,2})$/.exec(String(tenant.logo_url).trim());
  if (!match) throw notFound('Logo introuvable.');
  const image = Buffer.from(match[2], 'base64');
  if (!image.length || image.length > 300_000) throw notFound('Logo introuvable.');
  const subtype = match[1] === 'jpg' ? 'jpeg' : match[1];
  res.set({
    'Content-Type': `image/${subtype}`,
    'Cache-Control': 'private, max-age=300',
    'X-Content-Type-Options': 'nosniff',
  }).send(image);
}));

/** Fiche complète d'un établissement : contacts, activité, abonnements. */
router.get('/tenants/:id', requirePlatform('owner', 'manager', 'support', 'finance', 'closer', 'conformite', 'relation_client'), asyncHandler(async (req, res) => {
  const tenant = get('SELECT * FROM tenants WHERE id = ?', req.params.id);
  if (!tenant) throw notFound('Établissement introuvable.');
  const owner = tenant.owner_id ? get('SELECT id, name, email, phone, role, title, last_login_at FROM users WHERE id = ?', tenant.owner_id) : null;
  const users = all(`SELECT id, name, email, role FROM users
    WHERE tenant_id = ? AND platform_role IS NULL AND role IN ('admin','staff','teacher')
      AND deleted_at IS NULL
    ORDER BY created_at LIMIT 50`, tenant.id);
  const counts = get(
    `SELECT (SELECT COUNT(*) FROM students WHERE COALESCE(school_id, tenant_id) = ?) AS students,
            (SELECT COUNT(*) FROM classes WHERE school_id = ?) AS classes,
            (SELECT COUNT(*) FROM teachers WHERE school_id = ?) AS teachers`,
    tenant.id, tenant.id, tenant.id,
  );
  const subscriptions = all('SELECT * FROM subscriptions WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 12', tenant.id)
    .map((row) => ({
      id: row.id, reference: row.reference, plan: row.plan, amount: row.amount, currency: row.currency,
      method: row.method, status: row.status, periodStart: row.period_start, periodEnd: row.period_end,
      note: row.note, createdAt: row.created_at, amountFcfa: row.amount_fcfa ?? null,
    }));
  res.json({
    tenant: { ...tenantPublic(tenant), logoUrl: platformLogoUrl(tenant), notes: tenant.notes ?? null },
    owner: owner ? {
      id: owner.id, name: owner.name, email: owner.email, phone: owner.phone,
      title: owner.title, lastLoginAt: owner.last_login_at,
    } : null,
    users: users.map((user) => ({ id: user.id, name: user.name, email: user.email, role: user.role })),
    counts: {
      students: counts?.students ?? 0,
      classes: counts?.classes ?? 0,
      teachers: counts?.teachers ?? 0,
      teamUsers: activeTeamSeatCount(tenant.id),
    },
    subscriptions,
  });
}));

/**
 * Activation manuelle : l'équipe encaisse hors ligne (espèces, virement, mobile
 * money) ou offre l'abonnement, puis ouvre l'accès pour la durée choisie.
 */
router.post('/tenants/:id/activate-manual', requirePlatform('owner', 'manager', 'finance', 'closer'), asyncHandler(async (req, res) => {
  const tenant = get('SELECT * FROM tenants WHERE id = ?', req.params.id);
  if (!tenant) throw notFound('Établissement introuvable.');
  const data = parseBody(z.object({
    plan: z.string().min(2, 'Offre requise.').max(20),
    months: z.coerce.number().int().min(1, 'Au moins un mois.').max(24).default(1),
    method: z.enum(['especes', 'virement', 'mobile_money', 'carte', 'offert']).default('especes'),
    phone: z.string().max(40).nullable().optional(),
    amount: z.coerce.number().int().min(0).max(100_000_000).nullable().optional(),
    note: z.string().max(300).nullable().optional(),
  }), req.body);

  const plan = sellablePlanById(data.plan);
  if (!plan) throw badRequest(`Offre inconnue : ${data.plan}.`);

  const currency = tenant.currency || 'XAF';
  const start = new Date();
  // On repart de la fin de période en cours si elle est encore valable.
  const currentEnd = tenant.paid_until ? new Date(tenant.paid_until) : null;
  const base = currentEnd && currentEnd.getTime() > start.getTime() ? currentEnd : start;
  const termMonths = plan.period === 'an' ? 12 : data.months;
  const end = addCalendarMonths(base, termMonths);
  // Le prix du catalogue est déjà le tarif annuel pour une offre annuelle.
  // Pour une offre mensuelle, la durée multiplie le tarif mensuel.
  const amountFcfa = data.method === 'offert' ? 0
    : plan.period === 'an' ? plan.priceFcfa : plan.priceFcfa * termMonths;
  const amount = data.method === 'offert' ? 0 : Math.round(data.amount ?? convert(amountFcfa, currency));

  const id = uid('sub');
  const reference = invoiceReference();
  run(
    `INSERT INTO subscriptions (id, reference, tenant_id, plan, amount, amount_fcfa, currency, method,
       status, period_start, period_end, payer_phone, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'paye', ?, ?, ?, ?, ?)`,
    id, reference, tenant.id, plan.id, amount, amountFcfa,
    currency, data.method, base.toISOString(), end.toISOString(), data.phone ?? null,
    data.note ?? `${data.method === 'offert' ? 'Offert' : 'Encaissement manuel'} — ${plan.name} · ${termMonths} mois`,
    now(),
  );
  run(
    "UPDATE tenants SET status = 'actif', plan = ?, seats = ?, paid_until = ?, updated_at = ? WHERE id = ?",
    plan.id, plan.seats, end.toISOString(), now(), tenant.id,
  );
  if (amount > 0) deferConfirmedFeePayment({
    tenantId: tenant.id, reference, amount, currency,
    source: `abonnement confirmé manuellement (${data.method})`, response: res,
  });

  recordAudit({
    req, action: 'ecole.activation_manuelle', entity: 'tenant', entityId: tenant.id,
    before: { statut: tenant.status, plan: tenant.plan },
    after: { statut: 'actif', plan: plan.id, mois: termMonths, montant: amount, methode: data.method },
    schoolId: tenant.id, tenantId: tenant.id,
  });

  const owner = tenant.owner_id ? get('SELECT * FROM users WHERE id = ?', tenant.owner_id) : null;
  if (owner) {
    try {
      notify({
        userId: owner.id, tenantId: tenant.id, kind: 'abonnement',
        title: `Abonnement ${plan.name} activé`,
        body: `Votre établissement est actif jusqu'au ${end.toLocaleDateString('fr-FR')}.`,
        link: '/app/abonnement',
      });
    } catch { /* non bloquant */ }
    void sendMail({
      to: owner.email,
      kind: 'abonnement',
      subject: `Abonnement ${plan.name} activé — ${tenant.name}`,
      html: renderEmail({
        title: `Abonnement ${plan.name} activé`,
        preheader: `Accès ouvert jusqu'au ${end.toLocaleDateString('fr-FR')}.`,
        intro: `Bonjour ${owner.name},`,
        blocks: [
          { text: `L’abonnement ${plan.name} de ${tenant.name} est actif jusqu’au ${end.toLocaleDateString('fr-FR')}.` },
          { text: `Montant enregistré : ${amount} ${currency} (${data.method}).` },
          { text: 'Toutes les fonctions de la plateforme sont désormais accessibles à votre équipe.' },
        ],
        cta: { label: 'Ouvrir mon espace', url: `${publicAppUrl()}/app` },
        footnote: `${tenant.name} · School Net Academy`,
      }),
    }).catch(() => null);
  }

  const updated = get('SELECT * FROM tenants WHERE id = ?', tenant.id);
  res.json({
    ok: true,
    tenant: tenantPublic(updated),
    subscription: { id, plan: plan.id, months: termMonths, amount, currency, periodEnd: end.toISOString(), method: data.method },
  });
}));

/** Réinitialise l'accès du responsable : mot de passe provisoire + e-mail. */
router.post('/tenants/:id/owner/access', requirePlatform('owner', 'manager', 'support'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const tenant = get('SELECT * FROM tenants WHERE id = ?', req.params.id);
  if (!tenant) throw notFound('Établissement introuvable.');
  const owner = tenant.owner_id
    ? get('SELECT * FROM users WHERE id = ?', tenant.owner_id)
    : get("SELECT * FROM users WHERE tenant_id = ? AND role = 'admin' ORDER BY created_at LIMIT 1", tenant.id);
  if (!owner) throw notFound('Aucun compte de direction pour cet établissement.');

  const updatedAt = now();
  run('UPDATE users SET password_hash = ?, must_change_password = 1, updated_at = ? WHERE id = ?',
    hashPassword(crypto.randomBytes(48).toString('hex')), updatedAt, owner.id);
  revokeAllSessions(owner.id);
  run('UPDATE password_resets SET used_at = ? WHERE user_id = ? AND used_at IS NULL', updatedAt, owner.id);
  const accessLink = issueAccessLink({ userId: owner.id, tenantId: tenant.id, createdBy: req.user.id, kind: 'direction' });
  recordAudit({
    req, action: 'ecole.acces_reinitialise', entity: 'user', entityId: owner.id,
    after: { email: owner.email, tenant: tenant.name, lien: true },
    schoolId: tenant.id, tenantId: tenant.id,
  });
  await persistPasswordRecoveryState();
  const delivery = await deliverAccessLink({
    accessLink, toEmail: owner.email, toPhone: owner.phone ?? tenant.phone ?? null, tenantId: tenant.id,
    name: owner.name, schoolName: tenant.name, roleLabel: 'direction', loginIdentifier: owner.email, recipientType: 'staff',
  }).catch(() => ({ emailDelivery: { status: 'echec' }, smsDelivery: null }));

  res.json({
    ok: true,
    email: owner.email,
    accessLink,
    mail: delivery.emailDelivery?.status ?? 'echec',
    sms: delivery.smsDelivery?.status ?? null,
    message: `Lien d’accès créé pour ${owner.email}. Il expire dans 72 heures et ne peut servir qu’une fois.`,
  });
}));

router.post('/tenants/:id/subscribe', requirePlatform('manager', 'finance', 'closer'), asyncHandler(async (req, res) => {
  const tenant = get('SELECT * FROM tenants WHERE id = ?', req.params.id);
  if (!tenant) throw notFound('Établissement introuvable.');
  const data = parseBody(paySchema, req.body);
  const plan = sellablePlanById(data.plan);
  if (!plan) throw badRequest('Offre inconnue.');
  if (plan.manualOnly) throw badRequest('L’offre Université doit être enregistrée via l’activation manuelle.');
  if (data.method === 'mobile_money' && !data.phone) throw badRequest('Numéro Mobile Money requis.');
  const invoice = activateSubscription({ tenant, plan, method: data.method, phone: data.phone });
  if (Number(invoice.amount) > 0) deferConfirmedFeePayment({
    tenantId: tenant.id, reference: invoice.reference,
    amount: invoice.amount, currency: invoice.currency,
    source: `abonnement confirmé manuellement (${data.method})`, response: res,
  });
  const owner = get('SELECT id FROM users WHERE tenant_id = ? ORDER BY created_at LIMIT 1', tenant.id);
  notify({
    userId: owner?.id, tenantId: tenant.id, kind: 'paiement',
    title: `Abonnement ${plan.name} activé`,
    body: `Paiement de ${formatMoney(invoice.amount, invoice.currency)} confirmé (${data.method}). Référence ${invoice.reference}.`,
    link: '/app/abonnement',
  });
  recordAudit({
    req,
    action: 'abonnement.paiement',
    entity: 'subscription',
    entityId: invoice.id,
    before: { statut: tenant.status, plan: tenant.plan },
    after: {
      statut: 'actif', plan: plan.id, reference: invoice.reference,
      montant: invoice.amount, devise: invoice.currency, moyen: data.method,
    },
    schoolId: tenant.id,
    tenantId: tenant.id,
  });
  res.status(201).json({ subscription: invoice, tenant: tenantPublic(get('SELECT * FROM tenants WHERE id = ?', tenant.id)) });
}));

router.get('/subscriptions', requirePlatform('manager', 'finance'), asyncHandler(async (req, res) => {
  const rows = all(
    `SELECT s.*, t.name AS tenantName, t.country AS tenantCountry
       FROM subscriptions s JOIN tenants t ON t.id = s.tenant_id
      WHERE NOT EXISTS (SELECT 1 FROM platform_financial_archives a WHERE a.kind = 'subscription' AND a.record_id = s.id)
      ORDER BY s.created_at DESC LIMIT 200`,
  );
  const totals = get("SELECT COUNT(*) AS c, COALESCE(SUM(COALESCE(amount_fcfa, amount)), 0) AS total FROM subscriptions WHERE status = 'paye'");
  res.json({
    items: rows.map((row) => ({
      id: row.id, reference: row.reference, tenantId: row.tenant_id, tenantName: row.tenantName,
      tenantCountry: row.tenantCountry, plan: row.plan, amount: row.amount,
      amountFcfa: row.amount_fcfa, currency: row.currency,
      method: row.method, status: row.status, periodStart: row.period_start, periodEnd: row.period_end,
      createdAt: row.created_at,
    })),
    stats: { count: totals?.c ?? 0, total: totals?.total ?? 0 },
  });
}));

/* Modification d'un abonnement déjà enregistré (super-administration seulement).
 * Corrige une saisie (offre, montant, moyen, période, téléphone, note) ou annule
 * un abonnement saisi par erreur. Le reçu déjà émis et les archives ne sont pas
 * réécrits : la modification est tracée dans le journal avec un motif obligatoire. */
const subscriptionPatch = z.object({
  plan: z.string().min(2, 'Offre requise.').max(20).optional(),
  status: z.enum(['paye', 'annule']).optional(),
  method: z.enum(['especes', 'virement', 'mobile_money', 'carte', 'offert', 'manuel']).optional(),
  amount: z.coerce.number().int().min(0).max(100_000_000).optional(),
  amountFcfa: z.coerce.number().int().min(0).max(100_000_000).optional(),
  periodStart: z.string().min(8).max(40).optional(),
  periodEnd: z.string().min(8).max(40).optional(),
  payerPhone: z.string().max(40).nullable().optional(),
  note: z.string().max(300).nullable().optional(),
  reason: z.string().trim().min(5, 'Indiquez le motif de la modification (5 caractères minimum).').max(300),
});

function parsePeriodDate(value, label) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw badRequest(`Date invalide : ${label}.`);
  return date;
}

function subscriptionPublic(row, tenantName = null) {
  return {
    id: row.id, reference: row.reference, tenantId: row.tenant_id, tenantName,
    plan: row.plan, amount: row.amount, amountFcfa: row.amount_fcfa ?? null, currency: row.currency,
    method: row.method, status: row.status, periodStart: row.period_start, periodEnd: row.period_end,
    payerPhone: row.payer_phone ?? null, note: row.note ?? null, createdAt: row.created_at,
  };
}

router.patch('/tenants/:id/subscriptions/:subId', requirePlatform('owner'), asyncHandler(async (req, res) => {
  const tenant = get('SELECT * FROM tenants WHERE id = ?', req.params.id);
  if (!tenant) throw notFound('Établissement introuvable.');
  const sub = get('SELECT * FROM subscriptions WHERE id = ? AND tenant_id = ?', req.params.subId, tenant.id);
  if (!sub) throw notFound('Abonnement introuvable pour cet établissement.');
  const archived = get("SELECT 1 AS x FROM platform_financial_archives WHERE kind = 'subscription' AND record_id = ?", sub.id);
  if (archived) throw conflict('Cet abonnement est archivé : il ne peut plus être modifié.');

  const data = parseBody(subscriptionPatch, req.body);
  let plan = null;
  if (data.plan !== undefined) {
    plan = planById(data.plan);
    if (!plan) throw badRequest(`Offre inconnue : ${data.plan}.`);
  }
  const periodStart = data.periodStart !== undefined ? parsePeriodDate(data.periodStart, 'début de période') : new Date(sub.period_start);
  const periodEnd = data.periodEnd !== undefined ? parsePeriodDate(data.periodEnd, 'fin de période') : new Date(sub.period_end);
  if (periodEnd.getTime() <= periodStart.getTime()) throw badRequest('La fin de période doit être après le début.');

  const next = {
    plan: plan?.id ?? sub.plan,
    status: data.status ?? sub.status,
    method: data.method ?? sub.method,
    amount: data.amount ?? sub.amount,
    amountFcfa: data.amountFcfa ?? sub.amount_fcfa,
    periodStart: periodStart.toISOString(),
    periodEnd: periodEnd.toISOString(),
    payerPhone: data.payerPhone !== undefined ? data.payerPhone : sub.payer_phone,
    note: data.note !== undefined ? data.note : sub.note,
  };
  run(
    `UPDATE subscriptions SET plan = ?, status = ?, method = ?, amount = ?, amount_fcfa = ?,
       period_start = ?, period_end = ?, payer_phone = ?, note = ? WHERE id = ?`,
    next.plan, next.status, next.method, next.amount, next.amountFcfa,
    next.periodStart, next.periodEnd, next.payerPhone, next.note, sub.id,
  );

  // L'établissement suit son dernier abonnement payé : offre et fin de période.
  const latest = get(
    "SELECT * FROM subscriptions WHERE tenant_id = ? AND status = 'paye' ORDER BY period_end DESC, created_at DESC LIMIT 1",
    tenant.id,
  );
  if (latest) {
    const latestPlan = planById(latest.plan);
    const planChanged = latest.plan !== tenant.plan;
    run(
      `UPDATE tenants SET plan = ?, paid_until = ?, seats = ?, updated_at = ? WHERE id = ?`,
      latest.plan, latest.period_end,
      planChanged && latestPlan?.seats ? latestPlan.seats : tenant.seats,
      now(), tenant.id,
    );
  } else {
    run('UPDATE tenants SET paid_until = NULL, updated_at = ? WHERE id = ?', now(), tenant.id);
  }

  recordAudit({
    req, action: 'abonnement.modifie', entity: 'subscription', entityId: sub.id,
    before: { reference: sub.reference, offre: sub.plan, statut: sub.status, moyen: sub.method, montant: sub.amount, montantFcfa: sub.amount_fcfa, debut: sub.period_start, fin: sub.period_end },
    after: { offre: next.plan, statut: next.status, moyen: next.method, montant: next.amount, montantFcfa: next.amountFcfa, debut: next.periodStart, fin: next.periodEnd, motif: data.reason },
    schoolId: tenant.id, tenantId: tenant.id,
  });

  const updated = get('SELECT * FROM subscriptions WHERE id = ?', sub.id);
  res.json({
    subscription: subscriptionPublic(updated, tenant.name),
    tenant: tenantPublic(get('SELECT * FROM tenants WHERE id = ?', tenant.id)),
  });
}));

/** Archives de présentation réservées au propriétaire de la plateforme.
 * Les tables de paiements, reçus, factures, allocations et statistiques ne
 * sont jamais modifiées. Le journal est écrit dans la même transaction. */
function financialRecord(kind, id) {
  if (kind === 'subscription') return get(
    `SELECT s.id, s.reference, s.amount, s.currency, s.status, s.method,
            s.created_at AS createdAt, s.tenant_id AS schoolId, t.name AS schoolName
       FROM subscriptions s LEFT JOIN tenants t ON t.id = s.tenant_id WHERE s.id = ?`, id);
  return get(
    `SELECT p.id, p.reference, p.receipt_number AS receiptNumber, p.amount, p.currency,
            p.status, p.method, p.type, p.created_at AS createdAt, p.school_id AS schoolId,
            t.name AS schoolName
       FROM payments p LEFT JOIN tenants t ON t.id = p.school_id WHERE p.id = ?`, id);
}

router.get('/financial-records', requirePlatform('owner'), asyncHandler(async (req, res) => {
  const kind = z.enum(['subscription', 'school_payment']).safeParse(req.query.kind);
  if (!kind.success) throw badRequest('Type de paiement invalide.');
  const archived = req.query.archived === '1';
  const offset = Math.min(1_000_000, Math.max(0, Number.parseInt(String(req.query.offset ?? '0'), 10) || 0));
  const limit = 25;
  const table = kind.data === 'subscription' ? 'subscriptions' : 'payments';
  const search = String(req.query.search ?? '').trim().slice(0, 80);
  const schoolColumn = kind.data === 'subscription' ? 'tenant_id' : 'school_id';
  const match = kind.data === 'school_payment'
    ? "(r.reference LIKE ? OR COALESCE(r.receipt_number, '') LIKE ? OR COALESCE(t.name, '') LIKE ?)"
    : "(r.reference LIKE ? OR COALESCE(t.name, '') LIKE ?)";
  const term = `%${search}%`;
  const params = search ? (kind.data === 'school_payment' ? [term, term, term] : [term, term]) : [];
  const rows = all(
    `SELECT r.id FROM ${table} r LEFT JOIN tenants t ON t.id = r.${schoolColumn}
     WHERE ${archived ? '' : 'NOT '}EXISTS
      (SELECT 1 FROM platform_financial_archives a WHERE a.kind = ? AND a.record_id = r.id)
      ${search ? `AND ${match}` : ''}
     ORDER BY r.created_at DESC, r.id DESC LIMIT ? OFFSET ?`, kind.data, ...params, limit + 1, offset);
  const items = rows.slice(0, limit).map((row) => financialRecord(kind.data, row.id));
  res.json({ items, offset, limit, hasMore: rows.length > limit });
}));

router.get('/financial-archive-history', requirePlatform('owner'), asyncHandler(async (req, res) => {
  const offset = Math.min(1_000_000, Math.max(0, Number.parseInt(String(req.query.offset ?? '0'), 10) || 0));
  const rows = all(`SELECT e.*, EXISTS (SELECT 1 FROM platform_financial_archives a
       WHERE a.kind = e.kind AND a.record_id = e.record_id) AS archived
       FROM platform_financial_archive_events e ORDER BY e.created_at DESC, e.rowid DESC LIMIT 26 OFFSET ?`, offset);
  res.json({ items: rows.slice(0, 25).map((r) => ({ id: r.id, kind: r.kind, recordId: r.record_id,
    action: r.action, reason: r.reason, actorName: r.actor_name, createdAt: r.created_at,
    snapshot: JSON.parse(r.snapshot_json), archived: Boolean(r.archived) })), offset, limit: 25, hasMore: rows.length > 25 });
}));

router.post('/financial-records/:kind/:id/:action', requirePlatform('owner'), asyncHandler(async (req, res) => {
  const kind = z.enum(['subscription', 'school_payment']).safeParse(req.params.kind);
  const action = z.enum(['archive', 'restore']).safeParse(req.params.action);
  if (!kind.success || !action.success) throw badRequest('Action invalide.');
  const { reason } = parseBody(z.object({ reason: z.string().trim().min(5, 'Indiquez un motif de 5 caractères minimum.').max(300) }), req.body);
  const snapshot = financialRecord(kind.data, req.params.id);
  if (!snapshot) throw notFound('Paiement introuvable.');
  const archived = Boolean(get('SELECT 1 FROM platform_financial_archives WHERE kind = ? AND record_id = ?', kind.data, snapshot.id));
  if ((action.data === 'archive') === archived) throw badRequest(archived ? 'Ce paiement est déjà archivé.' : 'Ce paiement n’est pas archivé.');
  const ts = now();
  db.exec('BEGIN IMMEDIATE');
  try {
    if (action.data === 'archive') {
      run('INSERT INTO platform_financial_archives (kind, record_id, archived_at, archived_by, reason) VALUES (?, ?, ?, ?, ?)', kind.data, snapshot.id, ts, req.user.id, reason);
    } else {
      run('DELETE FROM platform_financial_archives WHERE kind = ? AND record_id = ?', kind.data, snapshot.id);
    }
    run(`INSERT INTO platform_financial_archive_events (id, kind, record_id, action, reason, actor_id, actor_name, snapshot_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, uid('fae'), kind.data, snapshot.id, action.data, reason, req.user.id, req.user.name, JSON.stringify(snapshot), ts);
    const audit = recordAudit({ req, action: action.data === 'archive' ? 'plateforme.paiement_archive' : 'plateforme.paiement_restaure',
      entity: kind.data, entityId: snapshot.id, tenantId: snapshot.schoolId, schoolId: snapshot.schoolId,
      before: snapshot, after: { action: action.data, motif: reason, totauxModifies: false } });
    if (!audit) throw new Error('Journalisation impossible.');
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  res.json({ ok: true, archived: action.data === 'archive' });
}));

/** Espace facturation de l'établissement connecté. */
router.get('/billing', asyncHandler(async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Non authentifié.' });
  // L'abonnement de l'établissement ne regarde que la direction (admin) et le
  // personnel explicitement autorisé (droit « finance.manage »). Les familles et
  // les enseignants n'y ont pas accès.
  if (!userHasStaffPermission(req.user, 'finance.manage')) throw forbidden();
  const tenant = req.user.tenantId ? get('SELECT * FROM tenants WHERE id = ?', req.user.tenantId) : null;
  if (!tenant) {
    return res.json({
      tenant: null, access: { status: 'actif', blocked: false, daysLeft: null },
      currentSubscription: null, teamUsage: null,
      plans: getPlanCatalog().map((plan) => catalogPlan(plan, 'XAF')), invoices: [], currency: 'XAF', rates: FX_RATES, baseCurrency: 'XAF',
    });
  }
  const invoices = all(
    'SELECT * FROM subscriptions WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 12', tenant.id,
  );
  // RDC : prix affichés en dollars. Les lignes déjà facturées gardent leur devise.
  const currency = displayCurrencyOf(tenant);
  const access = accessState(tenant);
  const activeSubscription = paidSubscriptionIsActive(tenant);
  const nowMs = Date.now();
  const paidInvoices = invoices.filter((row) => row.status === 'paye');
  const currentInvoice = paidInvoices.find((row) => {
    const start = Date.parse(String(row.period_start ?? ''));
    const end = Date.parse(String(row.period_end ?? ''));
    return Number.isFinite(start) && Number.isFinite(end) && start <= nowMs && end > nowMs;
  }) ?? paidInvoices.find((row) => Date.parse(String(row.period_end ?? '')) === Date.parse(String(tenant.paid_until ?? '')))
    ?? paidInvoices[0] ?? null;
  const currentPlan = planById(currentInvoice?.plan ?? tenant.plan);
  const seatLimit = Number(tenant.seats ?? 0);
  const seatUsage = activeTeamSeatCount(tenant.id);
  const teamUsage = {
    used: seatUsage,
    limit: seatLimit,
    remaining: seatLimit >= 999 ? null : Math.max(0, seatLimit - seatUsage),
    unlimited: seatLimit >= 999,
    percent: seatLimit >= 999 || seatLimit <= 0 ? 0 : Math.min(100, Math.round((seatUsage / seatLimit) * 100)),
  };
  const currentSubscription = activeSubscription ? {
    planId: currentPlan?.id ?? tenant.plan ?? null,
    planName: currentPlan?.name ?? tenant.plan ?? 'Abonnement actif',
    period: currentPlan?.period ?? null,
    features: currentPlan?.features ?? [],
    reference: currentInvoice?.reference ?? null,
    method: currentInvoice?.method ?? null,
    periodStart: currentInvoice?.period_start ?? null,
    periodEnd: tenant.paid_until ?? currentInvoice?.period_end ?? null,
    daysLeft: access.daysLeft,
  } : null;
  res.json({
    tenant: tenantPublic(tenant),
    access,
    currentSubscription,
    teamUsage,
    paymentControls: {
      subscriptionOnline: tenantFeatureEnabled(tenant.id, 'abonnement_saas_en_ligne'),
      optgatewayCard: tenantFeatureEnabled(tenant.id, 'abonnement_saas_en_ligne') && optgatewayCardAvailable(tenant),
      optgatewayMobileMoney: tenantFeatureEnabled(tenant.id, 'abonnement_saas_en_ligne') && optgatewayMobileMoneyAvailable(tenant),
    },
    // OPT Gateway (RDC) : carte en USD ou CDF, mobile money en CDF ; prix par offre.
    optgatewayCard: tenantFeatureEnabled(tenant.id, 'abonnement_saas_en_ligne')
      && (optgatewayCardAvailable(tenant) || optgatewayMobileMoneyAvailable(tenant)) && !activeSubscription
      ? {
        currencies: ['USD', 'CDF'],
        methods: {
          card: optgatewayCardAvailable(tenant),
          mobile_money: optgatewayMobileMoneyAvailable(tenant),
        },
        prices: Object.fromEntries(getPlanCatalog().filter((plan) => !plan.manualOnly).map((plan) => [plan.id, {
          USD: optgatewayCardQuote(plan, 'USD', 1)?.amountMajor ?? null,
          CDF: optgatewayCardQuote(plan, 'CDF', 1)?.amountMajor ?? null,
        }])),
      }
      : null,
    // Les prix du catalogue et les montants payés ne sont pas envoyés au compte
    // école tant qu'une période souscrite est active.
    plans: activeSubscription ? [] : getPlanCatalog().map((plan) => catalogPlan(plan, currency)),
    currency,
    baseCurrency: 'XAF',
    rates: FX_RATES,
    invoices: invoices.map((row) => ({
      id: row.id, reference: row.reference, plan: row.plan,
      ...(!activeSubscription ? { amount: row.amount, amountFcfa: row.amount_fcfa } : {}),
      currency: row.currency,
      method: row.method, status: row.status, periodStart: row.period_start, periodEnd: row.period_end,
      createdAt: row.created_at,
    })),
  });
}));

/** Paiement de l'abonnement par l'établissement lui-même (Mobile Money / carte). */
/**
 * Paiement en ligne de l'abonnement (depuis l'espace école, y compris quand
 * l'accès est bloqué : cette route n'est pas soumise au mur d'abonnement).
 */
router.post('/billing/checkout', asyncHandler(async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Non authentifié.' });
  if (!userHasStaffPermission(req.user, 'finance.manage')) throw forbidden();
  const tenant = req.user.tenantId ? get('SELECT * FROM tenants WHERE id = ?', req.user.tenantId) : null;
  if (!tenant) throw badRequest('Aucun établissement associé à ce compte.');
  // Routage piloté par la règle pays : si le super-administrateur a désigné OPT
  // Gateway comme passerelle d'encaissement en ligne pour ce pays, on y oriente le
  // paiement au lieu de Monerails — sans dépendre d'un code pays en dur.
  if (optgatewayCardAvailable(tenant) || optgatewayMobileMoneyAvailable(tenant)) {
    throw badRequest('Pour ce pays, les encaissements en ligne passent par OPT Gateway : utilisez le paiement OPT Gateway.');
  }
  if (!tenantFeatureEnabled(tenant.id, 'abonnement_saas_en_ligne')) {
    throw forbidden('Le paiement en ligne de l’abonnement est désactivé pour cet établissement. Déclarez le règlement hors ligne ou contactez la plateforme.');
  }
  preventDuplicateActivePurchase(tenant);
  const data = parseBody(z.object({
    plan: z.string().min(2).max(20),
    phone: z.string().max(40).nullable().optional(),
    months: z.coerce.number().int().min(1).max(12).optional(),
  }), req.body);
  const plan = sellablePlanById(data.plan);
  if (!plan) throw badRequest('Offre inconnue.');
  if (plan.manualOnly) throw badRequest('L’offre Université est disponible sur demande et ne peut pas être réglée en ligne. Contactez notre service pour l’activation manuelle.');
  const result = await startSubscriptionCheckout({
    tenant, plan: plan.id, phone: data.phone ?? null, months: data.months ?? 1,
  });
  if (!result.ok) return res.status(502).json({ ok: false, error: result.error });
  await logEvent('abonnement.paiement_en_ligne', {
    tenantId: tenant.id, plan: plan.id, reference: result.reference, mode: result.mode,
  });
  res.status(201).json({ ok: true, ...result });
}));

/**
 * Abonnement payé par carte OPT Gateway (écoles de RDC, en USD ou en CDF).
 * Même garde que le paiement en ligne : seul le prestataire confirme, par relecture.
 */
router.post('/billing/checkout-optgateway', asyncHandler(async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Non authentifié.' });
  if (!userHasStaffPermission(req.user, 'finance.manage')) throw forbidden();
  const tenant = req.user.tenantId ? get('SELECT * FROM tenants WHERE id = ?', req.user.tenantId) : null;
  if (!tenant) throw badRequest('Aucun établissement associé à ce compte.');
  if (!tenantFeatureEnabled(tenant.id, 'abonnement_saas_en_ligne')) {
    throw forbidden('Le paiement en ligne de l’abonnement est désactivé pour cet établissement. Déclarez le règlement hors ligne ou contactez la plateforme.');
  }
  preventDuplicateActivePurchase(tenant);
  const data = parseBody(z.object({
    plan: z.string().min(2).max(20),
    // La page hébergée OPT Gateway propose elle-même tous les moyens actifs : `method`
    // n'est plus imposé (accepté pour compatibilité, mais ignoré). Seules la devise et
    // la durée pilotent le prix de la session.
    method: z.enum(['card', 'mobile_money']).optional(),
    currency: z.enum(['USD', 'CDF']).default('USD'),
    phone: z.string().max(40).nullable().optional(),
    months: z.coerce.number().int().min(1).max(12).optional(),
  }), req.body);
  const plan = sellablePlanById(data.plan);
  if (!plan) throw badRequest('Offre inconnue.');
  if (plan.manualOnly) throw badRequest('L’offre Université ne peut pas être réglée en ligne. Contactez notre service pour l’activation manuelle.');
  const result = await startOptgatewaySubscriptionCheckout({
    tenant, plan: plan.id, currency: data.currency, months: data.months ?? 1,
    phone: data.phone ?? null,
    returnUrlFor: (reference) => `${publicAppUrl()}/paiement/succes?ref=${encodeURIComponent(reference)}`,
  });
  if (!result.ok) return res.status(result.status ?? 502).json({ ok: false, error: result.error });
  await logEvent('abonnement.paiement_en_ligne', {
    tenantId: tenant.id, plan: plan.id, reference: result.reference, mode: result.mode, provider: 'optgateway', currency: result.currency,
  });
  res.status(201).json({ ok: true, ...result });
}));

/**
 * Paiement hors ligne déclaré par la direction (virement, espèces au guichet).
 *
 * Sécurité : le site **n'active jamais** un abonnement sur la simple déclaration
 * du client. Pour Essentiel et Pro, la demande part en ticket chez l'équipe,
 * qui contrôle l'encaissement puis active l'abonnement. L'offre Université ne
 * passe pas par ce flux public : l'équipe l'enregistre avec `activate-manual`.
 * Le paiement en ligne des offres autorisées s'active via le webhook Monerails.
 */
router.post('/billing/pay', asyncHandler(async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Non authentifié.' });
  if (!userHasStaffPermission(req.user, 'finance.manage')) throw forbidden();
  const tenant = req.user.tenantId ? get('SELECT * FROM tenants WHERE id = ?', req.user.tenantId) : null;
  if (!tenant) throw badRequest('Aucun établissement associé à ce compte.');
  preventDuplicateActivePurchase(tenant);
  const data = parseBody(paySchema, req.body);
  const plan = sellablePlanById(data.plan);
  if (!plan) throw badRequest('Offre inconnue.');
  if (plan.manualOnly) throw badRequest('L’offre Université ne peut pas être réglée depuis cet écran. Contactez notre service pour convenir des modalités et activer l’abonnement manuellement.');
  if (data.method === 'mobile_money' && !data.phone) throw badRequest('Numéro Mobile Money requis.');

  const id = uid('tkt');
  const reference = ticketReference();
  const ts = now();
  const label = { virement: 'Virement bancaire', especes: 'Espèces / guichet', mobile_money: 'Mobile Money', carte: 'Carte bancaire' }[data.method] ?? data.method;
  const periodLabel = plan.period === 'an' ? 'par an' : 'par mois';
  const subject = `Règlement hors ligne à valider — ${plan.name} (${formatMoney(convert(plan.priceFcfa, tenant.currency), tenant.currency)} ${periodLabel})`;
  const message = [
    `${req.user.name} (${req.user.email}) déclare un règlement par ${label}.`,
    `Établissement : ${tenant.name} · devise ${tenant.currency}.`,
    `Offre demandée : ${plan.name} — ${plan.priceFcfa} FCFA ${periodLabel}.`,
    data.phone ? `Numéro utilisé : ${data.phone}.` : null,
    "Vérifier l'encaissement puis activer l'abonnement (Établissements → Activer un abonnement).",
  ].filter(Boolean).join('\n');
  run(
    `INSERT INTO support_tickets (id, reference, tenant_id, subject, category, priority, status,
       requester_name, requester_email, assignee_id, created_by, created_at, updated_at, closed_at)
     VALUES (?, ?, ?, ?, 'facturation', 'haute', 'ouvert', ?, ?, NULL, ?, ?, ?, NULL)`,
    id, reference, tenant.id, subject.slice(0, 160), req.user.name, req.user.email, req.user.id, ts, ts,
  );
  run(
    `INSERT INTO support_messages (id, ticket_id, author_id, author_name, author_kind, body, created_at)
     VALUES (?, ?, ?, ?, 'ecole', ?, ?)`,
    uid('msg'), id, req.user.id, req.user.name, message, ts,
  );
  notify({
    userId: req.user.id, tenantId: tenant.id, kind: 'paiement',
    title: `Demande enregistrée — ${plan.name}`,
    body: `Ticket ${reference}. Notre équipe vérifie le règlement et active votre abonnement dès confirmation.`,
    link: '/app/abonnement',
  });
  // L'équipe plateforme est prévenue dans son espace (cloche de notifications).
  for (const agent of all(
    "SELECT id FROM users WHERE platform_role IN ('owner', 'manager', 'finance')",
  )) {
    notify({
      userId: agent.id, kind: 'systeme',
      title: `Règlement hors ligne à valider — ${tenant.name}`,
      body: `${label} · ${plan.name} · ticket ${reference}.`,
      link: '/plateforme',
    });
  }
  recordAudit({
    req, action: 'abonnement.demande_hors_ligne', entity: 'ticket', entityId: id,
    after: { reference, plan: plan.id, method: data.method, tenant: tenant.name },
    schoolId: tenant.id, tenantId: tenant.id,
  });
  res.status(202).json({ pending: true, reference, ticketId: id, plan: plan.id });
}));

/* --------------------- Réseau de paiement & retraits --------------------- */

/**
 * Pays ouverts à l'encaissement en ligne avec Monerails, seul prestataire
 * connecté. Les paiements manuels des écoles ne dépendent pas de ce réglage.
 */
router.get('/payment-network', requirePlatform('manager', 'finance', 'support'), asyncHandler(async (req, res) => {
  res.json({
    countries: countriesTable(),
    providers: providers(),
    gateways: gateways(),
    adapters: ADAPTERS,
    methods: ['mobile_money', 'card'],
    withdrawal: withdrawalPolicy(),
    fxRate: cdfPerUsdRate(),
  });
}));

/** Champs d'une passerelle. Tous facultatifs : une modification ne touche que ce qui est envoyé. */
const gatewayFields = z.object({
  label: z.string().max(80).optional(),
  adapter: z.string().max(40).optional(),
  enabled: z.boolean().optional(),
  priority: z.coerce.number().int().min(0).max(999).optional(),
  countries: z.union([z.array(z.string().max(3)).max(60), z.string().max(400)]).optional(),
  methods: z.object({ mobile_money: z.boolean().optional(), card: z.boolean().optional() }).optional(),
  apiKey: z.string().max(200).nullable().optional(),
  webhookSecret: z.string().max(200).nullable().optional(),
  baseUrl: z.string().max(200).nullable().optional(),
  note: z.string().max(200).nullable().optional(),
});

/** Ajoute une passerelle de paiement (Monerails est déjà intégrée). */
router.post('/payment-network/gateways', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  const data = parseBody(gatewayFields, req.body);
  const gateway = createGateway(data);
  recordAudit({
    req, action: 'plateforme.passerelle_creee', entity: 'payment_gateway', entityId: gateway.id,
    after: { label: gateway.label, adapter: gateway.adapter, enabled: gateway.enabled, countries: gateway.countries, methods: gateway.methods },
  });
  res.status(201).json({ gateway });
}));

/** Modifie une passerelle (Monerails : seulement son interrupteur ici). Les secrets masqués ne sont pas réécrits. */
router.put('/payment-network/gateways/:id', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  const data = parseBody(gatewayFields, req.body);
  const gateway = updateGateway(req.params.id, data);
  recordAudit({
    req, action: 'plateforme.passerelle_modifiee', entity: 'payment_gateway', entityId: req.params.id,
    after: { enabled: gateway.enabled, priority: gateway.priority, countries: gateway.countries, methods: gateway.methods, ready: gateway.ready },
  });
  res.json({ gateway });
}));

router.delete('/payment-network/gateways/:id', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  deleteGateway(req.params.id);
  recordAudit({ req, action: 'plateforme.passerelle_supprimee', entity: 'payment_gateway', entityId: req.params.id });
  res.json({ ok: true });
}));

router.put('/payment-network/country', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    code: z.string().length(2),
    enabled: z.boolean().optional(),
    note: z.string().max(200).nullable().optional(),
    gatewayId: z.string().max(60).nullable().optional(),
    methods: z.object({ mobile_money: z.boolean().optional(), card: z.boolean().optional() }).optional(),
  }), req.body);
  const country = setCountryRule(data.code, data);
  recordAudit({
    req, action: 'plateforme.pays_paiement', entity: 'country', entityId: data.code,
    after: {
      enabled: country.enabled, note: country.note, gatewayId: country.gatewayId, methods: country.methods,
    },
  });
  res.json({ country });
}));

/** Taux CDF pour 1 USD (RDC) : affichage des montants en USD et calcul du paiement en USD. */
router.put('/payment-network/fx-rate', requirePlatform('owner', 'manager', 'finance'), asyncHandler(async (req, res) => {
  const data = parseBody(z.object({ cdfPerUsd: z.coerce.number().int().min(100).max(10000) }), req.body);
  const before = cdfPerUsdRate();
  const after = setCdfPerUsdRate({ rate: data.cdfPerUsd, userId: req.user?.id ?? null });
  recordAudit({ req, action: 'plateforme.taux_cdf_usd', entity: 'payment_network', before, after });
  res.json({ fxRate: after });
}));

/** Politique de retrait : pourcentage de frais et montant minimum. */
router.put('/payment-network/withdrawal', requirePlatform('owner', 'manager', 'finance'), asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    minMinor: z.coerce.number().int().min(0).max(10_000_000).optional(),
  }), req.body);
  const before = withdrawalPolicy();
  const after = setWithdrawalPolicy(data);
  recordAudit({ req, action: 'plateforme.frais_retrait', entity: 'payment_network', before, after });
  res.json({ withdrawal: after });
}));

/** Demandes de retrait des établissements (validation de l'équipe). */
router.get('/withdrawals', requirePlatform('manager', 'finance', 'support'), asyncHandler(async (req, res) => {
  const status = String(req.query.status ?? '');
  const items = status
    ? all(
      `SELECT w.*, t.name AS school_name FROM withdrawals w LEFT JOIN tenants t ON t.id = w.school_id
        WHERE w.status = ? ORDER BY w.created_at DESC LIMIT 200`, status,
    ).map((row) => ({ ...publicWithdrawal(row), schoolName: row.school_name }))
    : pendingWithdrawals(100).concat(
      all(
        `SELECT w.*, t.name AS school_name FROM withdrawals w LEFT JOIN tenants t ON t.id = w.school_id
          WHERE w.status IN ('payee', 'refusee') ORDER BY w.created_at DESC LIMIT 50`,
      ).map((row) => ({ ...publicWithdrawal(row), schoolName: row.school_name })),
    );
  res.json({ items, policy: withdrawalPolicy() });
}));

router.post('/withdrawals/:id/decide', requirePlatform('manager', 'finance', 'owner'), asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    decision: z.enum(['valider', 'payer', 'refuser']),
    note: z.string().max(240).nullable().optional(),
  }), req.body);
  const withdrawal = decideWithdrawal({
    id: req.params.id, decision: data.decision, note: data.note ?? null, userId: req.user.id,
  });
  recordAudit({
    req, action: `plateforme.retrait_${data.decision}`, entity: 'withdrawal', entityId: withdrawal.id,
    after: { reference: withdrawal.reference, montant: withdrawal.amountMinor, statut: withdrawal.status },
  });
  res.json({ withdrawal });
}));

/* --------------------------------- Équipe -------------------------------- */

const staffSchema = z.object({
  name: z.string().min(2, 'Nom requis.').max(80),
  email: z.string().email('Adresse e-mail invalide.').max(160),
  platformRole: z.enum(['manager', 'support', 'finance', 'marketing', 'closer', 'technique', 'conformite', 'relation_client', 'centre_correction']).optional(),
  customRoleId: z.string().trim().max(40).nullable().optional(),
  phone: z.string().max(40).nullable().optional(),
  // Choix explicite d'un mot de passe par un responsable (jamais transmis par e-mail ou SMS).
  password: z.string().min(8, 'Mot de passe de 8 caractères minimum.').max(120).optional(),
}).refine((data) => Boolean(data.platformRole || data.customRoleId), { message: 'Rôle requis.', path: ['platformRole'] });

const CUSTOM_ROLE_LABEL_TAKEN = 'Ce nom de rôle existe déjà.';

function assertRoleLabelFree(label, exceptId = null) {
  const wanted = String(label).trim().toLowerCase();
  const builtIn = Object.values(PLATFORM_ROLES).some((meta) => meta.label.toLowerCase() === wanted);
  const custom = listCustomRoles().some((role) => role.id !== exceptId && role.label.trim().toLowerCase() === wanted);
  if (builtIn || custom) throw conflict(CUSTOM_ROLE_LABEL_TAKEN);
}

/** Rôle effectif d'un membre : un rôle personnalisé actif ou un rôle intégré. */
function resolveStaffRole({ platformRole, customRoleId }) {
  if (customRoleId) {
    const custom = customRoleById(customRoleId, { includeArchived: false });
    if (!custom) throw badRequest('Ce rôle personnalisé n’est plus disponible.');
    return { platformRole: custom.baseRole, customRoleId: custom.id, label: custom.label };
  }
  return { platformRole, customRoleId: null, label: PLATFORM_ROLES[platformRole]?.label ?? 'Agent' };
}

const customRoleCreateSchema = z.object({
  label: z.string().trim().min(2, 'Nom du rôle requis.').max(60),
  scope: z.string().trim().max(200).optional(),
  baseRole: z.enum(CUSTOM_ROLE_BASES, { errorMap: () => ({ message: 'Rôle d’accès de base invalide.' }) }),
});

const customRoleUpdateSchema = z.object({
  label: z.string().trim().min(2, 'Nom du rôle requis.').max(60).optional(),
  scope: z.string().trim().max(200).optional(),
  baseRole: z.enum(CUSTOM_ROLE_BASES, { errorMap: () => ({ message: 'Rôle d’accès de base invalide.' }) }).optional(),
  status: z.enum(['actif', 'archive']).optional(),
});

router.get('/staff', requirePlatform('manager', 'support'), asyncHandler(async (req, res) => {
  const rows = all(
    `SELECT id, name, email, phone, platform_role AS platformRole, platform_custom_role_id AS customRoleId, title,
            COALESCE(status, 'actif') AS status, created_at AS createdAt, last_login_at AS lastLoginAt
       FROM users WHERE platform_role IS NOT NULL ORDER BY created_at`,
  );
  const customRoles = listCustomRoles();
  const customById = new Map(customRoles.map((role) => [role.id, role]));
  res.json({
    items: rows.map((row) => {
      const custom = row.customRoleId ? customById.get(row.customRoleId) : null;
      return {
        ...row,
        customRoleLabel: custom?.label ?? null,
        roleLabel: custom?.label ?? PLATFORM_ROLES[row.platformRole]?.label ?? row.platformRole,
        scope: custom?.scope || PLATFORM_ROLES[row.platformRole]?.scope || '',
      };
    }),
    roles: Object.entries(PLATFORM_ROLES).map(([id, meta]) => ({ id, ...meta })),
    customRoles: customRoles.map((role) => ({ ...role, baseLabel: PLATFORM_ROLES[role.baseRole]?.label ?? role.baseRole })),
  });
}));

/* Rôles personnalisés : réservés au propriétaire. Un rôle archivé ne peut plus être attribué ;
   les membres qui le portent gardent leur accès jusqu'à leur changement de rôle. */
router.post('/staff-roles', requirePlatform('owner'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const data = parseBody(customRoleCreateSchema, req.body);
  assertRoleLabelFree(data.label);
  const id = newCustomRoleId();
  const ts = now();
  run(
    `INSERT INTO platform_custom_roles (id, label, scope, base_role, status, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'actif', ?, ?, ?)`,
    id, data.label.trim(), (data.scope ?? '').trim(), data.baseRole, req.user.id, ts, ts,
  );
  const role = customRoleById(id);
  recordAudit({
    req, action: 'equipe.role_cree', entity: 'platform_custom_role', entityId: id,
    after: { libelle: role.label, acces: role.baseRole },
  });
  await persistNow();
  res.status(201).json({ role: { ...role, baseLabel: PLATFORM_ROLES[role.baseRole]?.label ?? role.baseRole } });
}));

router.patch('/staff-roles/:id', requirePlatform('owner'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const current = customRoleById(req.params.id);
  if (!current) throw notFound('Rôle introuvable.');
  const data = parseBody(customRoleUpdateSchema, req.body);
  const next = {
    label: data.label?.trim() ?? current.label,
    scope: data.scope?.trim() ?? current.scope,
    baseRole: data.baseRole ?? current.baseRole,
    status: data.status ?? current.status,
  };
  if (next.label !== current.label) assertRoleLabelFree(next.label, current.id);
  const ts = now();
  run('UPDATE platform_custom_roles SET label = ?, scope = ?, base_role = ?, status = ?, updated_at = ? WHERE id = ?',
    next.label, next.scope, next.baseRole, next.status, ts, current.id);
  // Les membres portant ce rôle suivent son libellé et, si le rôle de base change, leur accès.
  run('UPDATE users SET title = ?, updated_at = ? WHERE platform_custom_role_id = ?', next.label, ts, current.id);
  if (next.baseRole !== current.baseRole) {
    run('UPDATE users SET platform_role = ?, updated_at = ? WHERE platform_custom_role_id = ?', next.baseRole, ts, current.id);
  }
  const role = customRoleById(current.id);
  recordAudit({
    req, action: 'equipe.role_modifie', entity: 'platform_custom_role', entityId: current.id,
    before: { libelle: current.label, acces: current.baseRole, statut: current.status },
    after: { libelle: role.label, acces: role.baseRole, statut: role.status },
  });
  await persistNow();
  res.json({ role: { ...role, baseLabel: PLATFORM_ROLES[role.baseRole]?.label ?? role.baseRole } });
}));

router.post('/staff', requirePlatform('manager'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const data = parseBody(staffSchema, req.body);
  const email = data.email.toLowerCase().trim();
  if (get('SELECT id FROM users WHERE lower(email) = ?', email)) throw badRequest('Cette adresse est déjà utilisée.');
  const staffRole = resolveStaffRole(data);
  if (staffRole.platformRole === 'owner') throw badRequest('Le rôle propriétaire ne peut pas être attribué.');
  const id = uid('usr');
  const ts = now();
  run(
    `INSERT INTO users (id, email, password_hash, name, role, phone, title, avatar_color, platform_role,
       platform_custom_role_id, tenant_id, created_at, updated_at, status, must_change_password)
     VALUES (?, ?, ?, ?, 'admin', ?, ?, ?, ?, ?, NULL, ?, ?, 'actif', ?)`,
    id, email, hashPassword(data.password ?? crypto.randomBytes(48).toString('hex')), data.name.trim(), data.phone ?? null,
    staffRole.label, '#0f766e', staffRole.platformRole, staffRole.customRoleId, ts, ts,
    data.password ? 0 : 1,
  );
  issueStaffCardIfMissing(id);
  const member = {
    id, name: data.name.trim(), email, platformRole: staffRole.platformRole,
    customRoleId: staffRole.customRoleId, roleLabel: staffRole.label, phone: data.phone ?? null,
  };
  if (data.password) {
    notify({
      userId: id, tenantId: null, kind: 'equipe',
      title: 'Bienvenue dans l’équipe School Net Academy',
      body: `Votre accès ${staffRole.label} est actif. Le mot de passe choisi lors de sa création peut être modifié dans vos paramètres.`,
      link: '/plateforme',
    });
    await syncAuthUser({ email, password: data.password, name: data.name.trim() }).catch(() => null);
    res.status(201).json({ member, accessLink: null, emailStatus: 'ignore', smsStatus: null });
    return;
  }
  const accessLink = issueAccessLink({ userId: id, tenantId: null, createdBy: req.user.id, kind: 'plateforme' });
  notify({
    userId: id, tenantId: null, kind: 'equipe',
    title: 'Bienvenue dans l’équipe School Net Academy',
    body: `Votre accès ${staffRole.label} est prêt. Choisissez votre mot de passe via le lien sécurisé reçu.`,
    link: '/plateforme',
  });
  const delivery = await deliverAccessLink({
    accessLink, toEmail: email, toPhone: data.phone ?? null, tenantId: null,
    name: data.name.trim(), schoolName: 'l’équipe School Net Academy', roleLabel: 'plateforme',
    loginIdentifier: email, recipientType: 'staff',
  }).catch(() => ({ emailDelivery: { status: 'echec' }, smsDelivery: null }));

  res.status(201).json({
    member,
    accessLink,
    emailStatus: delivery.emailDelivery?.status ?? 'echec',
    smsStatus: delivery.smsDelivery?.status ?? null,
  });
}));

router.patch('/staff/:id', requirePlatform('manager'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const member = get('SELECT * FROM users WHERE id = ? AND platform_role IS NOT NULL', req.params.id);
  if (!member) throw notFound('Membre introuvable.');
  const data = parseBody(z.object({
    name: z.string().min(2).max(80).optional(),
    email: z.string().trim().email('Adresse e-mail invalide.').max(160).optional(),
    platformRole: z.enum(['manager', 'support', 'finance', 'marketing', 'closer', 'technique', 'conformite', 'relation_client', 'centre_correction']).optional(),
    customRoleId: z.string().trim().max(40).nullable().optional(),
    phone: z.string().max(40).nullable().optional(),
    password: z.string().min(8).max(120).optional(),
    status: z.enum(['actif', 'suspendu']).optional(),
  }), req.body);
  // Le propriétaire garde son rôle : aucune modification de rôle ne le touche.
  if (member.platform_role === 'owner' && (data.platformRole || data.customRoleId !== undefined)) {
    throw badRequest('Le rôle du propriétaire ne peut pas être modifié.');
  }
  // Les informations du propriétaire (nom, courriel, téléphone) ne se modifient pas depuis l'équipe.
  if (member.platform_role === 'owner' && (data.name || data.email || data.phone !== undefined)) {
    throw badRequest('Les informations du propriétaire ne peuvent pas être modifiées ici.');
  }
  const fields = [];
  const params = [];
  if (data.name) { fields.push('name = ?'); params.push(data.name); }
  if (data.email) {
    const address = data.email.toLowerCase().trim();
    if (get('SELECT id FROM users WHERE lower(email) = ? AND id <> ?', address, req.params.id)) throw badRequest('Cette adresse est déjà utilisée.');
    fields.push('email = ?'); params.push(address);
  }
  if (data.customRoleId !== undefined) {
    if (data.customRoleId === null) {
      fields.push('platform_custom_role_id = ?', 'title = ?');
      params.push(null, PLATFORM_ROLES[member.platform_role]?.label ?? 'Agent');
    } else {
      const custom = customRoleById(data.customRoleId, { includeArchived: false });
      if (!custom) throw badRequest('Ce rôle personnalisé n’est plus disponible.');
      fields.push('platform_role = ?', 'platform_custom_role_id = ?', 'title = ?');
      params.push(custom.baseRole, custom.id, custom.label);
    }
  } else if (data.platformRole) {
    fields.push('platform_role = ?', 'platform_custom_role_id = ?', 'title = ?');
    params.push(data.platformRole, null, PLATFORM_ROLES[data.platformRole].label);
  }
  if (data.phone !== undefined) { fields.push('phone = ?'); params.push(data.phone); }
  if (data.password) {
    fields.push('password_hash = ?', 'must_change_password = ?');
    params.push(hashPassword(data.password), 1);
  }
  if (data.status) {
    if (member.platform_role === 'owner' && data.status === 'suspendu') {
      throw badRequest('Le propriétaire de la plateforme ne peut pas être suspendu.');
    }
    fields.push('status = ?');
    params.push(data.status);
  }
  if (!fields.length) throw badRequest('Aucune modification fournie.');
  fields.push('updated_at = ?');
  params.push(now(), req.params.id);
  run(`UPDATE users SET ${fields.join(', ')} WHERE id = ?`, ...params);
  if (data.name || data.email || data.phone !== undefined || data.customRoleId !== undefined || data.platformRole) {
    recordAudit({
      req, action: 'equipe.membre_modifie', entity: 'platform_staff', entityId: req.params.id,
      before: { nom: member.name, courriel: member.email, telephone: member.phone ?? null },
      after: { nom: data.name ?? member.name, courriel: data.email ?? member.email, telephone: data.phone !== undefined ? data.phone : (member.phone ?? null) },
    });
  }
  // Une suspension ou un remplacement de mot de passe coupe immédiatement les sessions ouvertes.
  if (data.password) revokeAllSessions(req.params.id);
  if (data.status === 'suspendu') {
    revokeAllSessions(req.params.id);
    void logEvent('platform_staff_suspended', { staffId: req.params.id, by: req.user.id });
    if (member.status !== 'suspendu') deferUserSuspensionAlert({
      user: member, reason: 'suspension par la super-administration', response: res,
    });
  }
  if (data.status === 'actif') void logEvent('platform_staff_reactivated', { staffId: req.params.id, by: req.user.id });
  res.json({ ok: true, status: data.status ?? null });
}));

router.delete('/staff/:id', requirePlatform('manager'), asyncHandler(async (req, res) => {
  void deleteAuthUser;
  const member = get('SELECT * FROM users WHERE id = ? AND platform_role IS NOT NULL', req.params.id);
  if (!member) throw notFound('Membre introuvable.');
  if (member.platform_role === 'owner') throw badRequest('Le propriétaire ne peut pas être supprimé.');
  if (!(await forgetLoginJournal([req.params.id]))) {
    throw new HttpError(503, 'La suppression n’a pas pu être confirmée. Aucune modification n’a été faite; réessayez.');
  }
  run('DELETE FROM users WHERE id = ?', req.params.id);
  res.json({ ok: true });
}));

/* ------------------------- Espaces ministères (pays) ----------------------- */

const ministryNameSchema = z.string().trim().min(2, 'Nom trop court.').max(80, 'Nom trop long.');
const ministryIdSchema = z.string().min(3).max(60);

router.get('/ministries', requirePlatform('manager', 'support', 'owner'), asyncHandler(async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ items: ministrySummaryList(), countries: AFRICAN_COUNTRIES });
}));

router.post('/ministries', requirePlatform('manager'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const data = parseBody(z.object({
    countryCode: z.string().trim().length(2, 'Pays requis.'),
    name: ministryNameSchema,
    contactEmail: z.string().trim().email('Adresse e-mail invalide.').max(160).nullable().optional(),
  }), req.body);
  res.status(201).json({ ministry: createMinistry({ ...data, actorId: req.user.id, req }) });
}));

// Modèles de bulletin par pays africain : réglés par la super-administration.
const reportProfileSchema = z.object({
  emblem: z.string().max(EMBLEM_MAX_CHARS + 100).nullable().optional(),
  blocks: z.object({ photo: z.boolean().optional(), qr: z.boolean().optional() }).optional(),
  validated: z.boolean().optional(),
  ministry: z.string().trim().max(220).nullable().optional(),
  division: z.string().trim().max(160).nullable().optional(),
  periodLabel: z.string().trim().min(1).max(24).optional(),
  periods: z.number().int().min(1).max(12).optional(),
  scale: z.number().positive().max(1000).optional(),
  passing: z.number().min(0).optional(),
  signatures: z.array(z.string().trim().min(1).max(60)).min(1).max(5).optional(),
  mentions: z.array(z.object({
    min: z.number().min(0),
    label: z.string().trim().min(1).max(40),
  })).min(1).max(10).optional(),
  // Les clés inconnues sont ignorées au moment de l'enregistrement (voir saveCountryReportProfile).
  headings: z.record(z.string().max(40), z.string().trim().min(1).max(40)).optional(),
});

router.get('/report-profiles', requirePlatform('manager', 'support', 'owner'), asyncHandler(async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ items: countryReportProfilesList() });
}));

router.put('/report-profiles/:code', requirePlatform('manager'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const data = parseBody(reportProfileSchema, req.body);
  res.json(saveCountryReportProfile(req.params.code, data, { req }));
}));

router.delete('/report-profiles/:code', requirePlatform('manager'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(resetCountryReportProfile(req.params.code, { req }));
}));

/** Modèle officiel reçu d'un pays (photo ou scan), pour comparaison pendant la validation. */
router.get('/report-profiles/:code/reference', requirePlatform('manager', 'support', 'owner'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(countryReference(req.params.code));
}));

/**
 * Analyse IA d'un modèle de bulletin : photo importée, ou modèle reçu du pays à défaut.
 * Renvoie un brouillon « en attente de validation » ; rien n'est enregistré ici.
 */
router.post('/report-profiles/:code/ai-analysis', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const code = String(req.params.code ?? '').toUpperCase();
  const country = AFRICAN_COUNTRY_BY_CODE.get(code);
  if (!country) throw badRequest('Pays inconnu ou hors Afrique.');
  const config = aiConfig();
  if (!config.apiKey) return res.status(503).json({ error: 'L’assistant IA n’est pas configuré. Enregistrez la clé dans Paramètres → Assistant IA.' });
  const uploaded = req.body?.image ? assertImageDataUrl(req.body.image, REFERENCE_MAX_CHARS, 'Photo du bulletin') : null;
  const dataUrl = uploaded ?? countryReference(code).reference;
  try {
    const result = await analyzeBulletinImage({ dataUrl, countryName: country.name, apiKey: config.apiKey, model: config.model });
    recordAudit({ req, action: 'bulletin.analyse_ia', entity: 'report_profile', entityId: code, after: { source: uploaded ? 'photo_importee' : 'modele_recu' } });
    res.json(result);
  } catch (error) {
    res.status(error.status ?? 502).json({ error: error.message || 'Analyse IA impossible.' });
  }
}));

const REQUEST_STATUSES = ['pending', 'approved', 'rejected'];

router.get('/report-model-requests', requirePlatform('manager', 'support', 'owner'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const status = REQUEST_STATUSES.includes(req.query.status) ? req.query.status : null;
  res.json({ items: listReportModelRequests({ status }) });
}));

router.get('/report-model-requests/:id', requirePlatform('manager', 'support', 'owner'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(reportModelRequestById(req.params.id));
}));

router.post('/report-model-requests/:id/approve', requirePlatform('manager'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const data = parseBody(z.object({ note: z.string().trim().max(500).nullable().optional() }), req.body ?? {});
  res.json(reviewReportModelRequest(req.params.id, { decision: 'approve', note: data.note ?? null }, { req }));
}));

router.post('/report-model-requests/:id/reject', requirePlatform('manager'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const data = parseBody(z.object({
    note: z.string().trim().min(5, 'Indiquez le motif du refus (5 caractères minimum).').max(500),
  }), req.body ?? {});
  res.json(reviewReportModelRequest(req.params.id, { decision: 'reject', note: data.note }, { req }));
}));

router.get('/ministries-permissions', requirePlatform('manager', 'support', 'owner'), asyncHandler(async (_req, res) => {
  res.json({ items: MINISTRY_PERMISSIONS });
}));

router.get('/ministries/:id', requirePlatform('manager', 'support', 'owner'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(ministryOverview(req.params.id));
}));

router.patch('/ministries/:id', requirePlatform('manager'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  platformScope(req.params.id);
  const data = parseBody(z.object({
    name: ministryNameSchema.optional(),
    contactEmail: z.string().trim().email('Adresse e-mail invalide.').max(160).nullable().optional(),
    status: z.enum(['actif', 'suspendu']).optional(),
  }), req.body);
  res.json({ ministry: updateMinistry(req.params.id, data, { req }) });
}));

router.post('/ministries/:id/units', requirePlatform('manager'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const data = parseBody(z.object({ name: ministryNameSchema }), req.body);
  res.status(201).json({ unit: createUnit(platformScope(req.params.id), data, { req }) });
}));

router.patch('/ministries/:id/units/:unitId', requirePlatform('manager'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const data = parseBody(z.object({
    name: ministryNameSchema.optional(),
    status: z.enum(['actif', 'archive']).optional(),
  }), req.body);
  res.json({ unit: updateUnit(platformScope(req.params.id), req.params.unitId, data, { req }) });
}));

router.post('/ministries/:id/units/:unitId/schools', requirePlatform('manager'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const data = parseBody(z.object({ tenantId: z.string().min(3).max(60) }), req.body);
  res.status(201).json(linkSchool(platformScope(req.params.id), req.params.unitId, data.tenantId, { req }));
}));

router.delete('/ministries/:id/units/:unitId/schools/:tenantId', requirePlatform('manager'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(unlinkSchool(platformScope(req.params.id), req.params.unitId, req.params.tenantId, { req }));
}));

router.post('/ministries/:id/roles', requirePlatform('manager'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const data = parseBody(z.object({
    label: ministryNameSchema,
    scope: z.string().trim().max(200).optional(),
    unitId: ministryIdSchema.nullable().optional(),
    permissions: z.array(z.enum(MINISTRY_PERMISSIONS.map((p) => p.key))).max(MINISTRY_PERMISSIONS.length).optional(),
  }), req.body);
  res.status(201).json({ role: createRole(platformScope(req.params.id), { label: data.label, scopeText: data.scope, unitId: data.unitId ?? null, permissions: data.permissions }, { req }) });
}));

router.patch('/ministries/:id/roles/:roleId', requirePlatform('manager'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const data = parseBody(z.object({
    label: ministryNameSchema.optional(),
    status: z.enum(['actif', 'archive']).optional(),
    permissions: z.array(z.enum(MINISTRY_PERMISSIONS.map((p) => p.key))).max(MINISTRY_PERMISSIONS.length).optional(),
  }), req.body);
  res.json({ role: updateRole(platformScope(req.params.id), req.params.roleId, data, { req }) });
}));

router.post('/ministries/:id/members', requirePlatform('manager'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const data = parseBody(z.object({
    name: ministryNameSchema,
    email: z.string().trim().email('Adresse e-mail invalide.').max(160),
    phone: z.string().trim().max(40).nullable().optional(),
    unitId: ministryIdSchema.nullable().optional(),
    roleId: ministryIdSchema.nullable().optional(),
  }), req.body);
  res.status(201).json(await inviteMember(platformScope(req.params.id), { ...data, phone: data.phone || null }, { req }));
}));

router.patch('/ministries/:id/members/:userId', requirePlatform('manager'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const data = parseBody(z.object({
    name: ministryNameSchema.optional(),
    email: z.string().trim().email('Adresse e-mail invalide.').max(160).optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    unitId: ministryIdSchema.nullable().optional(),
    roleId: ministryIdSchema.nullable().optional(),
    status: z.enum(['actif', 'suspendu']).optional(),
  }), req.body);
  res.json({ member: updateMember(platformScope(req.params.id), req.params.userId, data, { req }) });
}));

/* ------------------------- Témoignages : modération ------------------------- */

router.get('/testimonials', requirePlatform('manager', 'marketing'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const status = String(req.query.status ?? 'en_attente');
  if (status !== 'tous' && !TESTIMONIAL_STATUSES.includes(status)) throw badRequest('Statut inconnu.');
  const rows = status === 'tous'
    ? all('SELECT * FROM platform_testimonials ORDER BY submitted_at DESC LIMIT 200')
    : all('SELECT * FROM platform_testimonials WHERE status = ? ORDER BY submitted_at DESC LIMIT 200', status);
  const counts = all('SELECT status, COUNT(*) AS c FROM platform_testimonials GROUP BY status');
  const byStatus = Object.fromEntries(TESTIMONIAL_STATUSES.map((key) => [key, 0]));
  for (const row of counts) byStatus[row.status] = row.c;
  res.json({ items: rows.map(moderationTestimonial), counts: byStatus });
}));

for (const [action, transition] of Object.entries(TESTIMONIAL_TRANSITIONS)) {
  router.post(`/testimonials/:id/${action}`, requirePlatform('manager', 'marketing'), asyncHandler(async (req, res) => {
    const data = parseBody(z.object({ note: z.string().trim().max(300).nullable().optional() }), req.body ?? {});
    const row = get('SELECT * FROM platform_testimonials WHERE id = ?', req.params.id);
    if (!row) throw notFound('Témoignage introuvable.');
    if (!transition.from.includes(row.status)) {
      throw conflict('Ce témoignage ne peut pas être modifié dans son état actuel.');
    }
    const ts = now();
    const published = transition.to === 'approuve';
    run(
      `UPDATE platform_testimonials SET status = ?, reviewed_at = ?, reviewed_by = ?, review_note = ?,
         published_at = CASE WHEN ? = 1 THEN ? ELSE published_at END
       WHERE id = ?`,
      transition.to, ts, req.user?.id ?? null, data.note?.trim() || null, published ? 1 : 0, ts, row.id,
    );
    recordAudit({
      req, action: `temoignage.${transition.to === 'approuve' ? 'approuve' : transition.to === 'rejete' ? 'rejete' : 'retire'}`,
      entity: 'platform_testimonial', entityId: row.id,
      before: { status: row.status }, after: { status: transition.to, flags: parseFlags(row.flags) },
    });
    const updated = get('SELECT * FROM platform_testimonials WHERE id = ?', row.id);
    res.json({ testimonial: moderationTestimonial(updated) });
  }));
}

/* -------------------------------- Newsletter ----------------------------- */

router.get('/newsletter', requirePlatform('manager', 'marketing'), asyncHandler(async (req, res) => {
  const campaigns = all('SELECT * FROM newsletter_campaigns ORDER BY created_at DESC LIMIT 50');
  const subscribers = all('SELECT * FROM newsletter_subscribers ORDER BY created_at DESC LIMIT 200');
  const stats = get(`SELECT COUNT(*) AS total,
      SUM(CASE WHEN status = 'actif' THEN 1 ELSE 0 END) AS actifs,
      SUM(CASE WHEN status = 'desinscrit' THEN 1 ELSE 0 END) AS desinscrits
    FROM newsletter_subscribers`);
  const countries = all(
    `SELECT country_code AS countryCode, COUNT(*) AS c FROM newsletter_subscribers
      WHERE country_code IS NOT NULL GROUP BY country_code ORDER BY c DESC LIMIT 8`,
  );
  res.json({
    campaigns: campaigns.map((row) => ({
      id: row.id, subject: row.subject, body: row.body, imageUrl: row.image_url ?? null, audience: row.audience, status: row.status,
      recipients: row.recipients, sentAt: row.sent_at, createdAt: row.created_at,
    })),
    subscribers: subscribers.map((row) => ({
      id: row.id, email: row.email, name: row.name, countryCode: row.country_code,
      source: row.source, status: row.status, createdAt: row.created_at,
    })),
    stats: { total: stats?.total ?? 0, actifs: stats?.actifs ?? 0, desinscrits: stats?.desinscrits ?? 0 },
    countries,
  });
}));

/* Suppression d'un abonné : définitive. La personne peut se réinscrire depuis le site. */
router.delete('/newsletter/subscribers/:id', requirePlatform('manager', 'marketing'), asyncHandler(async (req, res) => {
  const subscriber = get('SELECT id, email, status FROM newsletter_subscribers WHERE id = ?', req.params.id);
  if (!subscriber) throw notFound('Abonné introuvable.');
  run('DELETE FROM newsletter_subscribers WHERE id = ?', subscriber.id);
  recordAudit({
    req, action: 'newsletter.abonne.supprime', entity: 'newsletter_subscriber', entityId: subscriber.id,
    before: { status: subscriber.status, domaine: String(subscriber.email ?? '').split('@')[1] ?? null },
  });
  res.json({ ok: true });
}));

/* Suppression d'une campagne (brouillon ou envoyée). Les e-mails déjà envoyés ne sont pas rappelés. */
router.delete('/newsletter/:id', requirePlatform('manager', 'marketing'), asyncHandler(async (req, res) => {
  const campaign = get('SELECT id, subject, status, recipients, created_by FROM newsletter_campaigns WHERE id = ?', req.params.id);
  if (!campaign) throw notFound('Campagne introuvable.');
  run('UPDATE platform_news_publications SET campaign_id = NULL WHERE campaign_id = ?', campaign.id);
  run('DELETE FROM newsletter_campaigns WHERE id = ?', campaign.id);
  recordAudit({
    req, action: 'newsletter.campagne.supprimee', entity: 'newsletter_campaign', entityId: campaign.id,
    before: { subject: campaign.subject, status: campaign.status, recipients: campaign.recipients, automatique: campaign.created_by === 'system:ministerial-news' },
  });
  res.json({ ok: true });
}));

/* Lancement immédiat des rappels d'échéance (15, 10, 5 jours). Idempotent : un seul envoi par seuil et par cycle. */
router.post('/subscription-reminders/run', requirePlatform('manager'), asyncHandler(async (req, res) => {
  const result = await runSubscriptionReminders();
  if (result.sent) await persistNow();
  recordAudit({
    req, action: 'abonnement.rappels.lances', entity: 'subscription_reminders',
    after: { verifies: result.checked, envoyes: result.sent, echecs: result.failed },
  });
  res.json({ ok: result.failed === 0, ...result });
}));

/* Lancement immédiat des relances de paiement des familles, pour tous les établissements
 * qui ont activé les relances. Même verrou que la tâche automatique : pas de doublon. */
router.post('/dunning/run', requirePlatform('manager'), asyncHandler(async (req, res) => {
  const result = await runAutomaticDunningJob();
  const ok = !result.error && result.saved !== false;
  recordAudit({
    req, action: 'relances.familles.lancees', entity: 'dunning',
    after: { tentatives: result.attempted ?? 0, envoyees: result.sent ?? 0, enAttente: result.queued ?? 0, echecs: result.failed ?? 0 },
  });
  res.status(ok ? 200 : 503).json({ ...result, ok });
}));

router.post('/newsletter', requirePlatform('manager', 'marketing'), asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    subject: z.string().min(3, 'Objet requis.').max(140),
    body: z.string().min(10, 'Message trop court.').max(6000),
    audience: z.enum(['abonnes', 'tous', 'essais', 'clients']).default('abonnes'),
    imageUrl: z.string().regex(/^\/api\/content\/assets\/[a-f0-9]{32}$/).nullable().optional(),
    send: z.literal(false).optional(),
  }), req.body);
  if (data.imageUrl && !get('SELECT key FROM site_content WHERE key = ?', `asset_${data.imageUrl.split('/').at(-1)}`)) throw badRequest('Image introuvable.');

  const id = uid('nwc');
  const ts = now();
  run(
    `INSERT INTO newsletter_campaigns (id, subject, body, image_url, audience, status, recipients, sent_at, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, 'brouillon', 0, NULL, ?, ?)`,
    id, data.subject, data.body, data.imageUrl ?? null, data.audience, req.user.id, ts,
  );
  res.status(201).json({
    campaign: { id, subject: data.subject, body: data.body, imageUrl: data.imageUrl ?? null, audience: data.audience, status: 'brouillon', recipients: 0, sentAt: null, createdAt: ts },
  });
}));

router.post('/newsletter/:id/send', requirePlatform('manager', 'marketing'), asyncHandler(async (req, res) => {
  const campaign = get('SELECT * FROM newsletter_campaigns WHERE id = ?', req.params.id);
  if (!campaign) throw notFound('Campagne introuvable.');
  if (campaign.created_by === 'system:ministerial-news') {
    throw conflict('Cette campagne de veille est gérée automatiquement et ne peut pas être renvoyée depuis le formulaire manuel.');
  }
  if (campaign.status !== 'brouillon') {
    throw conflict('Cette campagne a déjà été traitée. Utilisez « Relancer » pour créer une nouvelle copie.');
  }

  const audience = subscriberAudience(campaign.audience);
  const base = publicAppUrl();
  const results = { envoye: 0, en_attente: 0, echec: 0, total: 0 };

  for (const subscriber of audience) {
    const email = String(subscriber.email ?? '').trim();
    if (!email) continue;
    results.total += 1;
    const unsubscribeUrl = `${base}/desabonnement?email=${encodeURIComponent(email)}`;
    const imageUrl = campaign.image_url ? `${base}${campaign.image_url}` : null;
    const message = newsletterEmail({ subject: campaign.subject, body: campaign.body, imageUrl, unsubscribeUrl });
    const recipientKey = crypto.createHash('sha256').update(email.toLowerCase()).digest('hex');
    const sent = await sendMail({
      to: email, kind: 'newsletter', idempotencyKey: `manual-campaign:${campaign.id}:${recipientKey}`, ...message,
    }).catch(() => ({ status: 'echec' }));
    results[sent.status] = (results[sent.status] ?? 0) + 1;
  }

  const delivered = results.envoye;
  run("UPDATE newsletter_campaigns SET status = 'envoyee', recipients = ?, sent_at = ? WHERE id = ?",
    results.total, now(), campaign.id);
  await logEvent('newsletter_sent', { campaign: campaign.id, ...results });

  res.json({
    ok: true,
    recipients: results.total,
    delivered,
    attempted: results.total,
    failed: results.echec,
    queued: results.en_attente,
    configured: mailReady(),
    message: mailReady()
      ? `Campagne envoyée à ${delivered} destinataire(s).`
      : "Aucun fournisseur e-mail configuré : les messages sont en file d'attente (Intégrations → E-mail).",
  });
}));

/* --------------------------- Accès à un espace client --------------------- */

function supportImpersonationContext(tenant, owner) {
  return { action: 'impersonate', tenantId: tenant.id, ownerId: owner.id };
}

async function issueImpersonationLink(req, tenant, owner, res) {
  const token = crypto.randomBytes(24).toString('hex');
  run(
    `INSERT INTO impersonation_tokens (token, user_id, created_by, tenant_id, expires_at, used_at, created_at)
     VALUES (?, ?, ?, ?, ?, NULL, ?)`,
    token, owner.id, req.user.id, tenant.id,
    new Date(Date.now() + 15 * 60 * 1000).toISOString(), now(),
  );
  await logEvent('impersonation_token', { tenantId: tenant.id, by: req.user.email, target: owner.email });
  res.setHeader('Cache-Control', 'no-store');
  res.json({ url: `/api/auth/impersonate?token=${token}`, expiresIn: 900, email: owner.email });
}

function loadImpersonationTarget(tenantId) {
  const tenant = get('SELECT * FROM tenants WHERE id = ?', tenantId);
  if (!tenant) throw notFound('Établissement introuvable.');
  const owner = (tenant.owner_id && get('SELECT * FROM users WHERE id = ?', tenant.owner_id))
    || get("SELECT * FROM users WHERE tenant_id = ? AND platform_role IS NULL AND role = 'admin' ORDER BY created_at LIMIT 1", tenant.id);
  if (!owner) throw badRequest("Cet établissement n'a pas encore de compte administrateur.");
  return { tenant, owner };
}

/**
 * « Ouvrir l’espace » est une action de support privilégiée : elle exige un
 * code e-mail de l’agent plateforme avant d’émettre le jeton d’impersonation.
 */
router.post('/tenants/:id/impersonate', requirePlatform('owner', 'manager', 'support'), asyncHandler(async (req, res) => {
  const { tenant, owner } = loadImpersonationTarget(req.params.id);
  if (emailCodeTestBypassEnabled()) {
    await issueImpersonationLink(req, tenant, owner, res);
    return;
  }
  const challenge = await sendEmailCode({
    req, user: req.user, purpose: 'impersonation', tenantId: tenant.id,
    context: supportImpersonationContext(tenant, owner),
  });
  res.setHeader('Cache-Control', 'no-store');
  res.json({ emailCodeRequired: true, tenantId: tenant.id, ticket: challenge.ticket, emailHint: challenge.emailHint, expiresAt: challenge.expiresAt });
}));

router.post('/tenants/:id/impersonate/confirm', requirePlatform('owner', 'manager', 'support'), asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    ticket: z.string().min(10, 'Session de vérification invalide.'),
    code: z.string().regex(/^\d{6}$/, 'Saisissez les 6 chiffres reçus par e-mail.'),
  }), req.body);
  const { tenant, owner } = loadImpersonationTarget(req.params.id);
  consumeEmailCode({
    ticket: data.ticket, code: data.code, purpose: 'impersonation', userId: req.user.id,
    tenantId: tenant.id, context: supportImpersonationContext(tenant, owner),
  });
  await issueImpersonationLink(req, tenant, owner, res);
}));

/* ------------------------- Données de démonstration ----------------------- */

/** Ce que contient encore le jeu de démonstration (super administration). */
router.get('/demo', requirePlatform('owner', 'manager', 'support'), asyncHandler(async (req, res) => {
  res.json({ ...demoState(), seeding: demoSeedAllowed() });
}));

/**
 * Retire les établissements de démonstration de la base réelle. Réservé au
 * propriétaire : l'opération n'est pas réversible, mais elle ne touche jamais
 * un établissement créé par une école.
 */
router.post('/demo/purge', requirePlatform('owner'), asyncHandler(async (req, res) => {
  const result = purgeDemoData();
  await logEvent('demo_data_purged', { tenants: result.tenants, users: result.users });
  res.json({ ok: true, ...result, state: demoState() });
}));

/* ------------------------------ Intégrations ------------------------------ */

/*
 * Boîte Gmail entrante de la plateforme : OAuth en lecture seule, compte
 * imposé, contenu consultable uniquement par le propriétaire de la plateforme.
 */
router.get('/gmail-inbox/status', requirePlatform('owner'), (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(gmailInboxStatus());
});

router.get('/gmail-inbox/messages', requirePlatform('owner'), (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const limit = Math.max(1, Math.min(100, Math.floor(Number(req.query.limit) || 25)));
  const before = typeof req.query.before === 'string' ? req.query.before : null;
  res.json(listGmailInboxMessages({ limit, before }));
});

router.post('/gmail-inbox/oauth/start', requirePlatform('owner'), asyncHandler(async (req, res) => {
  const state = createGmailOAuthState(req.user.id);
  const url = createGmailOAuthUrl(state);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ url, redirectUri: gmailOAuthRedirectUri() });
}));

router.get('/gmail-inbox/oauth/callback', requirePlatform('owner'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const state = String(req.query.state ?? '');
  if (!state || !consumeGmailOAuthState(state, req.user.id)) {
    res.redirect('/plateforme?tab=integrations&gmail=state-error');
    return;
  }
  if (req.query.error) {
    res.redirect('/plateforme?tab=integrations&gmail=denied');
    return;
  }
  const code = String(req.query.code ?? '');
  if (!code || code.length > 4_096) {
    res.redirect('/plateforme?tab=integrations&gmail=error');
    return;
  }
  try {
    await completeGmailOAuth(code);
    await logEvent('gmail_inbox_connected', { account: 'businesscongo.info@gmail.com' });
    res.redirect('/plateforme?tab=integrations&gmail=connected');
  } catch (error) {
    await logEvent('gmail_inbox_connect_failed', {
      code: String(error?.code ?? 'oauth_error').slice(0, 80),
    }).catch(() => null);
    res.redirect('/plateforme?tab=integrations&gmail=error');
  }
}));

router.post('/gmail-inbox/sync', requirePlatform('owner'), asyncHandler(async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const result = await syncGmailInbox();
  await logEvent('gmail_inbox_sync_requested', {
    imported: Number(result.imported ?? 0), pages: Number(result.pages ?? 0), complete: result.complete === true,
  });
  res.json(result);
}));

router.delete('/gmail-inbox/connection', requirePlatform('owner'), asyncHandler(async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const result = await disconnectGmailInbox();
  await logEvent('gmail_inbox_disconnected', { account: result.account });
  res.json({ ok: true, ...result });
}));

router.get('/integrations', requirePlatform('manager', 'support', 'marketing', 'finance', 'closer', 'technique'), asyncHandler(async (req, res) => {
  const mail = mailerStatus();
  res.json({
    supabase: supabaseStatus(),
    mail: { ...mail, smtp: { host: mailConfig().smtp.host, port: mailConfig().smtp.port, user: mailConfig().smtp.user } },
    persistence: persistenceStatus(),
    sms: {
      configured: smsReady(), serviceEnabled: outboundMessagingEnabled(),
      provider: smsConfig().provider || null, sender: smsConfig().sender,
      url: smsConfig().url || null, username: smsConfig().username || null,
      hint: smsHint(), source: smsConfig().source,
    },
    ai: {
      configured: aiReady(), model: aiConfig().model, origin: aiConfig().origin,
      hint: aiConfig().hint, lastCheck: aiConfig().lastCheck,
    },
    settings: publicSettings().filter((setting) => setting.key !== 'gmail_inbox'),
    sender: await (async () => {
      const diagnostics = await senderDiagnostics();
      return {
        ...diagnostics,
        domainAdvice: senderAdvice(diagnostics),
        advice: explainMailError(mailerStatus().lastError?.message ?? '') || senderAdvice(diagnostics),
      };
    })(),
    emails: recentEmails(30),
    brand: { site: emailBrand.site, contact: emailBrand.contact },
  });
}));

router.put('/integration/mail', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    provider: z.enum(['relay', 'resend', 'smtp', 'brevo', 'none']),
    from: z.string().max(160).optional(),
    replyTo: z.string().trim().email('Adresse e-mail invalide.').max(160).or(z.literal('')).optional(),
    apiKey: z.string().max(200).nullable().optional(),
    smtpHost: z.string().max(160).nullable().optional(),
    smtpPort: z.coerce.number().int().min(1).max(65535).nullable().optional(),
    smtpUser: z.string().max(160).nullable().optional(),
    smtpPass: z.string().max(200).nullable().optional(),
    relayUrl: z.string().max(400).nullable().optional(),
    relaySecret: z.string().max(200).nullable().optional(),
    brevoApiKey: z.string().max(200).nullable().optional(),
    quotaFallbackProvider: z.enum(['none', 'brevo']).optional(),
    quotaFallbackFrom: z.string().max(160).nullable().optional(),
  }), req.body);

  /*
   * Erreur fréquente : coller son adresse e-mail dans le champ « URL du relais ».
   * Sans ce contrôle, chaque envoi échouait sur « Failed to parse URL from
   * …@gmail.com » — incompréhensible pour un directeur d'école.
   */
  if (data.provider === 'relay' && String(data.relayUrl ?? '').trim()) {
    const raw = String(data.relayUrl).trim();
    // `http://` reste accepté pour une passerelle interne (réseau de l'école) ;
    // ce qui est refusé, c'est une adresse e-mail ou un lien incomplet.
    let valid = false;
    try {
      const parsed = new URL(raw);
      valid = /^https?:$/.test(parsed.protocol) && Boolean(parsed.hostname)
        && !/@/.test(parsed.username + parsed.password);
    } catch { valid = false; }
    if (!valid) {
      return res.status(400).json({
        error: /@/.test(raw)
          ? "« URL du relais » contient une adresse e-mail. Collez le lien du déploiement Apps Script "
            + '(il commence par https://script.google.com/ et se termine par /exec) ; votre adresse '
            + "d'expédition se met dans le champ « Adresse d'expédition »."
          : "URL du relais invalide : elle doit être complète et commencer par https:// "
            + '(par exemple https://script.google.com/macros/s/…/exec).',
        field: 'relayUrl',
      });
    }
  }

  const current = getSetting('mail', {}) || {};
  const next = {
    ...current,
    provider: data.provider,
    from: data.from ?? current.from,
    replyTo: data.replyTo ?? current.replyTo,
    quotaFallbackProvider: data.quotaFallbackProvider ?? current.quotaFallbackProvider ?? 'none',
    quotaFallbackFrom: data.quotaFallbackFrom === undefined
      ? current.quotaFallbackFrom
      : String(data.quotaFallbackFrom ?? '').trim(),
  };
  // On ne remplace un secret que s'il est fourni (l'interface renvoie des •••)
  if (data.apiKey !== undefined && !String(data.apiKey ?? '').startsWith('•••')) next.apiKey = data.apiKey ?? '';
  if (data.smtpHost !== undefined) next.smtpHost = data.smtpHost ?? '';
  if (data.smtpPort !== undefined && data.smtpPort !== null) next.smtpPort = data.smtpPort;
  if (data.smtpUser !== undefined) next.smtpUser = data.smtpUser ?? '';
  if (data.smtpPass !== undefined && !String(data.smtpPass ?? '').startsWith('•••')) next.smtpPass = data.smtpPass ?? '';
  if (data.relayUrl !== undefined) next.relayUrl = String(data.relayUrl ?? '').trim();
  if (data.relaySecret !== undefined && !String(data.relaySecret ?? '').startsWith('•••')) next.relaySecret = data.relaySecret ?? '';
  if (data.brevoApiKey !== undefined && !String(data.brevoApiKey ?? '').startsWith('•••')) next.brevoApiKey = String(data.brevoApiKey ?? '').trim();

  if (next.quotaFallbackProvider === 'brevo') {
    if (!String(next.relayUrl || process.env.MAIL_RELAY_URL || '').trim()) {
      throw badRequest('Configurez d’abord l’URL du relais Apps Script avant d’activer le secours Brevo.');
    }
    if (next.provider !== 'relay') {
      throw badRequest('Le secours Brevo pour le quota Google ne s’applique qu’au relais Apps Script.');
    }
    if (!String(next.brevoApiKey || process.env.BREVO_API_KEY || '').trim()) {
      throw badRequest('Ajoutez une clé API Brevo avant d’activer ce secours.');
    }
    const fallbackSender = normalizeSender(
      next.quotaFallbackFrom || next.from || process.env.MAIL_FROM || 'School Net Academy <no-reply@school-net-academy.com>',
    );
    if (!fallbackSender.valid) {
      throw badRequest('Renseignez une adresse d’expédition valide et confirmée dans Brevo.');
    }
  }

  setSetting('mail', next);
  await logEvent('mail_settings_updated', { provider: next.provider });

  /*
   * Dès qu'un canal est actif, les messages accumulés partent : la file locale
   * n'est pas un cimetière. Le vidage se fait après la réponse (les identifiants
   * de connexion sont déjà enregistrés) pour ne pas faire attendre l'écran.
   */
  const ready = mailReady();
  if (ready) setTimeout(() => { flushMailQueue({ limit: 40 }).catch(() => null); }, 250);
  res.json({ ok: true, mail: mailerStatus(), configured: ready, flushQueued: ready });
}));

/**
 * Vérifie la configuration sans envoyer de message (connexion + authentification).
 * Indispensable pour un mot de passe d'application Gmail : on sait tout de suite
 * si le code est le bon, avant d'écrire aux familles.
 */
router.post('/integration/mail/verify', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  const result = await verifyMailTransport();
  const sender = await senderDiagnostics().catch(() => null);
  await logEvent('mail_connection_checked', { provider: result.provider, ok: result.ok });
  res.json({
    ...result,
    sender,
    advice: result.ok ? '' : (explainMailError(result.error ?? '') || result.error || ''),
  });
}));

router.post('/integration/mail/test', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  const data = parseBody(z.object({ to: z.string().email().max(160) }), req.body);
  const before = mailerStatus();
  const result = await sendMail({
    to: data.to,
    kind: 'test',
    subject: 'Test de configuration e-mail — School Net Academy',
    html: `<p>Ce message confirme que l’envoi d’e-mails fonctionne depuis School Net Academy.</p>
           <p>Expéditeur : <strong>${emailBrand.name}</strong></p>`,
  });
  const sender = await senderDiagnostics();
  res.json({
    ok: result.status === 'envoye',
    ...result,
    configured: mailReady(),
    mail: mailerStatus(),
    sender,
    advice: result.status === 'envoye' ? '' : explainMailError(result.error || before.lastError?.message || ''),
    domainMissing: sender.exists === false,
  });
}));

/* ---------------------- Demandes d'accès (mot de passe) ------------------- */

const accessRequestRow = (item) => ({
  id: item.id,
  userId: item.user_id,
  email: item.email,
  name: item.name ?? null,
  role: item.role ?? null,
  tenantId: item.tenant_id,
  tenantName: item.tenantName ?? null,
  reason: item.reason,
  status: item.status,
  attempts: item.attempts,
  createdAt: item.created_at,
  resolvedAt: item.resolved_at,
  resolvedBy: item.resolved_by,
});

/**
 * Demandes créées quand un e-mail de réinitialisation n'a pas pu partir.
 * L'équipe plateforme dispose ainsi d'une file d'attente : générer un lien,
 * définir un mot de passe temporaire ou clore la demande.
 */
router.get('/access-requests', requirePlatform('owner', 'manager', 'support'), asyncHandler(async (req, res) => {
  const status = typeof req.query.status === 'string' ? req.query.status : 'ouverte';
  const filters = status === 'toutes' ? '1 = 1' : 'a.status = ?';
  const params = status === 'toutes' ? [] : [status];
  const items = all(
    `SELECT a.*, u.name, u.role, t.name AS tenantName
       FROM access_requests a
       LEFT JOIN users u ON u.id = a.user_id
       LEFT JOIN tenants t ON t.id = a.tenant_id
      WHERE ${filters}
      ORDER BY a.created_at DESC LIMIT 200`,
    ...params,
  ).map(accessRequestRow);
  const counts = get(
    `SELECT SUM(CASE WHEN status = 'ouverte' THEN 1 ELSE 0 END) AS ouvertes,
            COUNT(*) AS total FROM access_requests`,
  ) ?? {};
  const sender = await senderDiagnostics();
  res.json({
    items,
    counts: { open: Number(counts.ouvertes ?? 0), total: Number(counts.total ?? 0) },
    sender,
    mail: mailerStatus(),
    advice: explainMailError(mailerStatus().lastError?.message ?? ''),
  });
}));

/** Génère un lien de réinitialisation à usage unique (72 h) et tente de l'envoyer par e-mail. */
router.post('/access-requests/:id/link', requirePlatform('owner', 'manager', 'support'), asyncHandler(async (req, res) => {
  const request = get('SELECT * FROM access_requests WHERE id = ?', req.params.id);
  if (!request) throw notFound("Demande d'accès introuvable.");
  if (request.status !== 'ouverte') throw badRequest('Cette demande est déjà traitée.');
  const user = get('SELECT id, email, name, tenant_id FROM users WHERE id = ?', request.user_id);
  if (!user) throw notFound('Le compte associé n’existe plus.');

  const token = crypto.randomBytes(32).toString('base64url');
  const tokenDigest = digestPasswordResetToken(token);
  const expires = new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString();
  const createdAt = now();
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!get("SELECT id FROM access_requests WHERE id = ? AND status = 'ouverte'", request.id)) {
      throw badRequest('Cette demande a déjà été traitée.');
    }
    run('UPDATE password_resets SET used_at = ? WHERE user_id = ? AND used_at IS NULL', createdAt, user.id);
    run('INSERT INTO password_resets (token, user_id, expires_at, used_at, created_at) VALUES (?, ?, ?, NULL, ?)',
      tokenDigest, user.id, expires, createdAt);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction déjà fermée */ }
    throw error;
  }
  await persistPasswordRecoveryState();
  const url = `${publicAppUrl()}/reinitialiser?token=${token}`;

  const mail = await sendMail({
    to: user.email,
    tenantId: user.tenant_id ?? null,
    sensitive: true,
    kind: 'reinitialisation',
    ...resetEmail({ name: user.name, link: url, minutes: 72 * 60 }),
  }).catch((error) => ({ status: 'echec', error: String(error?.message ?? error) }));

  // La demande est close dans les deux cas : l'équipe a le lien en main et le
  // remet par le canal de son choix (téléphone, WhatsApp, SMS).
  run("UPDATE access_requests SET status = 'traitee', resolved_at = ?, resolved_by = ?, note = ?, updated_at = ? WHERE id = ?",
    now(), req.user.email ?? 'plateforme',
    mail.status === 'envoye' ? 'lien envoyé par e-mail' : 'lien remis à la main', now(), request.id);
  await persistPasswordRecoveryState();

  res.json({
    ok: true,
    url,
    expiresAt: expires,
    sent: mail.status === 'envoye',
    mail,
    advice: mail.status === 'envoye' ? '' : explainMailError(mail.error ?? ''),
  });
}));

/** Remplace le mot de passe par un lien sécurisé à usage unique (72 h) : la personne choisit le sien. */
router.post('/access-requests/:id/temp-password', requirePlatform('owner', 'manager', 'support'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const request = get('SELECT * FROM access_requests WHERE id = ?', req.params.id);
  if (!request) throw notFound("Demande d'accès introuvable.");
  if (request.status !== 'ouverte') throw badRequest('Cette demande est déjà traitée.');
  const user = get('SELECT id, email, name, tenant_id, phone FROM users WHERE id = ?', request.user_id);
  if (!user) throw notFound('Le compte associé n’existe plus.');

  const timestamp = now();
  let accessLink;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!get("SELECT id FROM access_requests WHERE id = ? AND status = 'ouverte'", request.id)) {
      throw badRequest('Cette demande a déjà été traitée.');
    }
    run('UPDATE users SET password_hash = ?, must_change_password = 1, updated_at = ? WHERE id = ?',
      hashPassword(crypto.randomBytes(48).toString('hex')), timestamp, user.id);
    revokeAllSessions(user.id);
    run("UPDATE password_resets SET used_at = ? WHERE user_id = ? AND used_at IS NULL", timestamp, user.id);
    accessLink = issueAccessLink({ userId: user.id, tenantId: user.tenant_id ?? null, createdBy: req.user.id, kind: 'acces' });
    run("UPDATE access_requests SET status = 'traitee', resolved_at = ?, resolved_by = ?, note = ?, updated_at = ? WHERE id = ?",
      timestamp, req.user.email ?? 'plateforme', 'lien d’accès sécurisé', timestamp, request.id);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction déjà fermée */ }
    throw error;
  }
  await persistPasswordRecoveryState();

  const delivery = await deliverAccessLink({
    accessLink, toEmail: user.email, toPhone: user.phone ?? null, tenantId: user.tenant_id ?? null,
    name: user.name, schoolName: 'School Net Academy', roleLabel: 'compte', loginIdentifier: user.email,
    recipientType: 'other',
  }).catch(() => ({ emailDelivery: { status: 'echec' }, smsDelivery: null }));

  res.json({
    ok: true, accessLink, email: user.email,
    sent: delivery.emailDelivery?.status === 'envoye',
    smsStatus: delivery.smsDelivery?.status ?? null,
  });
}));

router.post('/access-requests/:id/resolve', requirePlatform('owner', 'manager', 'support'), asyncHandler(async (req, res) => {
  const request = get('SELECT * FROM access_requests WHERE id = ?', req.params.id);
  if (!request) throw notFound("Demande d'accès introuvable.");
  run("UPDATE access_requests SET status = 'traitee', resolved_at = ?, resolved_by = ?, updated_at = ? WHERE id = ?",
    now(), req.user.email ?? 'plateforme', now(), request.id);
  await logEvent('access_request_resolved', { id: request.id, by: req.user.email });
  res.json({ ok: true });
}));

router.put('/integration/ai', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    apiKey: z.string().max(300).nullable().optional(),
    model: z.string().max(60).nullable().optional(),
    temperature: z.coerce.number().min(0).max(1.5).nullable().optional(),
  }), req.body);

  const current = getSetting('ai', {}) || {};
  const next = { ...current };
  if (data.apiKey !== undefined && !String(data.apiKey ?? '').startsWith('•••')) {
    const key = String(data.apiKey ?? '').replace(/\s+/g, '');
    if (key) {
      // Une clé OpenAI complète fait ~50 à 200 caractères et commence par « sk- ».
      // Le message évite le piège classique : coller la version masquée du tableau de bord.
      if (!key.startsWith('sk-') || key.length < 40) {
        throw badRequest(
          `Clé incomplète (${key.length} caractères). Copiez la clé secrète entière depuis platform.openai.com → API keys : `
          + "elle commence par « sk- » et fait au moins 40 caractères. La valeur masquée du type « sk-...nSQA » ne fonctionne pas.",
        );
      }
      next.apiKey = key;
    } else {
      next.apiKey = '';
    }
  }
  if (data.model !== undefined && data.model) next.model = data.model;
  if (data.temperature !== undefined && data.temperature !== null) next.temperature = data.temperature;
  setSetting('ai', next);
  await logEvent('ai_settings_updated', { model: next.model ?? null, configured: Boolean(next.apiKey) });
  res.json({ ok: true, ai: { configured: aiReady(), model: aiConfig().model, origin: aiConfig().origin } });
}));

router.post('/integration/ai/test', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  const config = aiConfig();
  if (!config.apiKey) {
    res.json({ ok: false, error: 'Aucune clé API enregistrée.', configured: false });
    return;
  }
  const startedAt = Date.now();
  try {
    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
      body: JSON.stringify({
        model: config.model,
        max_tokens: 40,
        messages: [
          { role: 'system', content: 'Tu réponds en français, en une phrase.' },
          { role: 'user', content: 'Dis simplement : assistant School Net Academy opérationnel.' },
        ],
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      const reason = response.status === 401 ? 'clé API refusée'
        : response.status === 429 ? 'quota ou débit dépassé'
          : response.status === 404 ? 'modèle introuvable' : `erreur ${response.status}`;
      throw new Error(`OpenAI : ${reason}`);
    }
    const payload = await response.json();
    const latencyMs = Date.now() - startedAt;
    const model = payload?.model ?? config.model;
    setSetting('ai', {
      ...(getSetting('ai', {}) || {}),
      lastCheck: { ok: true, at: new Date().toISOString(), model, latencyMs, error: null },
    });
    res.json({
      ok: true,
      configured: true,
      model,
      latencyMs,
      answer: payload?.choices?.[0]?.message?.content?.trim()?.slice(0, 160) ?? '',
      tokens: payload?.usage?.total_tokens ?? null,
    });
  } catch (error) {
    const latencyMs = Date.now() - startedAt;
    const detail = String(error?.message ?? '');
    const message = detail.startsWith('OpenAI : ') ? detail : 'Connexion OpenAI impossible ou délai dépassé.';
    setSetting('ai', {
      ...(getSetting('ai', {}) || {}),
      lastCheck: { ok: false, at: new Date().toISOString(), model: config.model, latencyMs, error: message },
    });
    res.status(502).json({ ok: false, configured: true, error: message, latencyMs });
  }
}));

/* Interrupteur de facturation global : seul le propriétaire de la plateforme peut agir. */
router.put('/integration/messaging-service', requirePlatform('owner'), asyncHandler(async (req, res) => {
  const { enabled } = parseBody(z.object({ enabled: z.boolean() }), req.body);
  const current = outboundMessagingEnabled();
  let cancelledDeviceMessages = 0;
  if (current !== enabled) {
    saveOutboundMessagingEnabled(enabled);
    if (!enabled) {
      const cancelled = run(
        `UPDATE sms_outbox SET status = 'simule', error = ?, body_encrypted = NULL,
           sensitive_expires_at = NULL, claimed_at = NULL, claimed_by = NULL
          WHERE provider = 'device' AND status IN ('en_attente', 'envoi')`,
        'Annulé : la messagerie SMS/WhatsApp a été suspendue; ce message ne sera pas envoyé après réactivation.',
      );
      cancelledDeviceMessages = Number(cancelled?.changes ?? 0);
    }
    await logEvent('outbound_messaging_service_toggled', {
      enabled, cancelledDeviceMessages, by: req.user.email ?? req.user.id,
    });
  }
  const persisted = await persistNow();
  if (persistenceStatus().mode === 'supabase' && !persisted.saved) {
    return res.status(503).json({
      ok: false, enabled: outboundMessagingEnabled(),
      error: 'Le réglage est appliqué ici, mais sa synchronisation durable a échoué. Vérifiez la santé de la plateforme avant de considérer tous les serveurs comme arrêtés.',
    });
  }
  res.json({
    ok: true, enabled: outboundMessagingEnabled(),
    smsConfigured: smsReady(), whatsappConfigured: whatsappReady(),
    cancelledDeviceMessages,
  });
}));

router.put('/integration/sms', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    provider: z.enum(['webhook', 'brevo', 'esmsafrica', 'twilio', 'africastalking', 'device', 'none']).optional(),
    url: z.string().max(300).nullable().optional(),
    apiKey: z.string().max(300).nullable().optional(),
    authMode: z.enum(['auth_token', 'api_key']).optional(),
    apiKeySid: z.string().max(120).nullable().optional(),
    apiKeySecret: z.string().max(300).nullable().optional(),
    username: z.string().max(120).nullable().optional(),
    sender: z.string().max(30).nullable().optional(),
    deviceName: z.string().max(60).nullable().optional(),
    deviceToken: z.string().max(120).nullable().optional(),
  }), req.body);
  const current = getSetting('sms', {}) || {};
  const next = { ...current };
  if (data.provider !== undefined) next.provider = data.provider === 'none' ? '' : data.provider;
  if (data.url !== undefined) {
    const url = String(data.url ?? '').trim();
    if (url && !/^https?:\/\//i.test(url)) throw badRequest('Adresse de la passerelle invalide : elle doit commencer par https://');
    next.url = url;
  }
  if (data.apiKey !== undefined && !String(data.apiKey ?? '').startsWith('•••')) next.apiKey = String(data.apiKey ?? '').trim();
  if (data.authMode !== undefined) next.authMode = data.authMode;
  if (data.apiKeySid !== undefined) next.apiKeySid = String(data.apiKeySid ?? '').trim();
  if (data.apiKeySecret !== undefined && !String(data.apiKeySecret ?? '').startsWith('•••')) {
    next.apiKeySecret = String(data.apiKeySecret ?? '').trim();
  }
  const providerChanged = data.provider !== undefined && data.provider !== current.provider;
  // Ne pas réutiliser silencieusement le secret d'un fournisseur pour un autre
  // (en particulier vers une URL webhook contrôlée par l'administrateur).
  if (providerChanged && data.apiKey === undefined) next.apiKey = '';
  if (providerChanged && data.apiKeySecret === undefined) next.apiKeySecret = '';
  if (providerChanged && data.apiKeySid === undefined) next.apiKeySid = '';
  if (providerChanged && data.username === undefined) next.username = '';
  if (data.username !== undefined) next.username = String(data.username ?? '').trim();
  if (data.sender !== undefined) next.sender = String(data.sender ?? '').trim() || 'SchoolNet';
  if (next.provider === 'twilio') {
    if (next.username && !/^AC[a-z0-9]{32}$/i.test(next.username)) {
      throw badRequest('L’Account SID Twilio doit commencer par AC et contenir 32 caractères après ce préfixe.');
    }
    if (next.authMode === 'api_key' && next.apiKeySid && !/^SK[a-z0-9]{32}$/i.test(next.apiKeySid)) {
      throw badRequest('Le SID de clé Twilio doit commencer par SK et contenir 32 caractères après ce préfixe.');
    }
    if (next.sender && !/^\+\d{7,15}$/.test(next.sender) && !/^[A-Za-z0-9]{3,11}$/.test(next.sender)) {
      throw badRequest('Pour Twilio SMS, utilisez un numéro +E.164 ou un expéditeur alphanumérique approuvé de 3 à 11 caractères.');
    }
  }
  if (next.provider === 'brevo') {
    const sender = String(next.sender || 'SchoolNet').trim();
    if (!/^[A-Za-z0-9]{3,11}$/.test(sender)) {
      throw badRequest('Pour Brevo, l’expéditeur doit contenir 3 à 11 lettres ou chiffres, sans espace.');
    }
    next.sender = sender;
    next.url = '';
  }
  if (next.provider === 'esmsafrica') {
    const sender = String(next.sender || 'SchoolNet').trim();
    if (!/^[A-Za-z0-9]{1,11}$/.test(sender)) {
      throw badRequest('Pour eSMS Africa, l’expéditeur doit contenir uniquement des lettres ou chiffres (11 maximum).');
    }
    if (next.apiKey && !/^esms_(?:test|live)_/.test(next.apiKey)) {
      throw badRequest('La clé eSMS Africa doit être une clé API de test (esms_test_) ou live (esms_live_).');
    }
    next.sender = sender;
    next.url = '';
  }
  if (data.deviceName !== undefined) next.deviceName = String(data.deviceName ?? '').trim() || undefined;
  if (data.deviceToken !== undefined && !String(data.deviceToken ?? '').startsWith('•••')) {
    next.deviceToken = String(data.deviceToken ?? '').trim();
  }
  /*
   * Passerelle « téléphone de l'école » : le jeton est créé automatiquement au
   * premier passage en mode appareil — l'utilisateur n'a qu'à le recopier dans
   * le téléphone. Sans jeton, il n'y aurait rien à configurer côté école.
   */
  if (next.provider === 'device' && !next.deviceToken) {
    next.deviceToken = crypto.randomBytes(24).toString('hex');
  }
  setSetting('sms', next);
  await logEvent('sms_settings_updated', { provider: next.provider });
  res.json({
    ok: true,
    // Le jeton n'est renvoyé qu'ici (mise en place) : il sert à appairer le téléphone.
    deviceToken: smsConfig().provider === 'device' ? smsConfig().deviceToken : undefined,
    sms: {
      configured: smsReady(), serviceEnabled: outboundMessagingEnabled(), provider: smsConfig().provider || null,
      sender: smsConfig().sender, mode: smsConfig().mode, hint: smsHint(), source: smsConfig().source,
      accountSid: smsConfig().provider === 'twilio' ? smsConfig().username : null,
      authMode: smsConfig().provider === 'twilio' ? smsConfig().authMode : null,
      apiKeySid: smsConfig().provider === 'twilio' && smsConfig().authMode === 'api_key' ? smsConfig().apiKeySid : null,
      deviceName: smsConfig().deviceName, deviceTokenHint: smsConfig().deviceToken ? `••••${smsConfig().deviceToken.slice(-4)}` : null,
    },
  });
}));

function publicWhatsAppConfig() {
  const config = whatsappConfig();
  return {
    provider: 'twilio',
    configured: whatsappReady(),
    from: config.from || '',
    useSmsCredentials: config.useSmsCredentials,
    accountSid: config.accountSid || null,
    authMode: config.authMode,
    apiKeySid: config.authMode === 'api_key' ? config.apiKeySid || '' : '',
    contentSid: config.contentSid,
    hint: whatsappHint(),
    source: config.source,
  };
}

/** État non sensible de l'intégration WhatsApp globale. */
router.get('/integration/whatsapp', requirePlatform('owner', 'manager'), (req, res) => {
  res.json({ whatsapp: publicWhatsAppConfig() });
});

/** Configure Twilio WhatsApp sans jamais renvoyer le jeton ou le secret API. */
router.put('/integration/whatsapp', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    useSmsCredentials: z.boolean().optional(),
    accountSid: z.string().max(120).nullable().optional(),
    authMode: z.enum(['auth_token', 'api_key']).optional(),
    authToken: z.string().max(300).nullable().optional(),
    apiKeySid: z.string().max(120).nullable().optional(),
    apiKeySecret: z.string().max(300).nullable().optional(),
    from: z.string().max(40).nullable().optional(),
    contentSid: z.string().max(120).nullable().optional(),
  }), req.body);
  const current = getSetting('whatsapp', {}) || {};
  const next = { ...current };
  if (data.useSmsCredentials !== undefined) next.useSmsCredentials = data.useSmsCredentials;
  else if (typeof next.useSmsCredentials !== 'boolean') next.useSmsCredentials = smsConfig().provider === 'twilio';

  if (data.from !== undefined) {
    const rawFrom = String(data.from ?? '').trim();
    if (!rawFrom) next.from = '';
    else {
      const phone = rawFrom.replace(/^whatsapp:/i, '');
      if (!/^\+\d{7,15}$/.test(phone)) {
        throw badRequest('Le numéro WhatsApp Twilio doit être au format international, par exemple +242061234567.');
      }
      next.from = `whatsapp:${phone}`;
    }
  }
  if (data.contentSid !== undefined) next.contentSid = String(data.contentSid ?? '').trim();
  if (next.contentSid && !/^HX[a-z0-9]{32}$/i.test(next.contentSid)) {
    throw badRequest('Le Content SID Twilio doit commencer par HX et contenir 32 caractères après ce préfixe.');
  }

  if (next.useSmsCredentials) {
    if (smsConfig().provider !== 'twilio') {
      throw badRequest('Sélectionnez Twilio comme passerelle SMS pour partager ses identifiants, ou saisissez des identifiants WhatsApp séparés.');
    }
    // Pas de seconde copie du jeton dans les paramètres WhatsApp.
    delete next.accountSid;
    delete next.authMode;
    delete next.authToken;
    delete next.apiKeySid;
    delete next.apiKeySecret;
  } else {
    if (data.accountSid !== undefined) next.accountSid = String(data.accountSid ?? '').trim();
    if (data.authMode !== undefined) next.authMode = data.authMode;
    if (data.authToken !== undefined && !String(data.authToken ?? '').startsWith('•••')) {
      next.authToken = String(data.authToken ?? '').trim();
    }
    if (data.apiKeySid !== undefined) next.apiKeySid = String(data.apiKeySid ?? '').trim();
    if (data.apiKeySecret !== undefined && !String(data.apiKeySecret ?? '').startsWith('•••')) {
      next.apiKeySecret = String(data.apiKeySecret ?? '').trim();
    }
    if (next.accountSid && !/^AC[a-z0-9]{32}$/i.test(next.accountSid)) {
      throw badRequest('L’Account SID Twilio doit commencer par AC et contenir 32 caractères après ce préfixe.');
    }
    if (next.authMode === 'api_key' && next.apiKeySid && !/^SK[a-z0-9]{32}$/i.test(next.apiKeySid)) {
      throw badRequest('Le SID de clé Twilio doit commencer par SK et contenir 32 caractères après ce préfixe.');
    }
  }

  setSetting('whatsapp', next);
  await logEvent('whatsapp_settings_updated', { provider: 'twilio', useSmsCredentials: next.useSmsCredentials });
  res.json({ ok: true, whatsapp: publicWhatsAppConfig() });
}));

/** Test WhatsApp explicite : appelle Twilio et peut envoyer un vrai message. */
router.post('/integration/whatsapp/test', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    to: z.string().min(6, 'Numéro requis.').max(30),
    body: z.string().max(1600).optional(),
  }), req.body);
  if (!outboundMessagingEnabled()) {
    return res.status(409).json({ ok: false, enabled: false, error: 'Les envois SMS et WhatsApp sont suspendus par le super-administrateur; aucun message n’a été envoyé.' });
  }
  if (!whatsappReady()) {
    return res.status(400).json({
      ok: false, configured: false,
      error: 'Configurez l’Account SID, le jeton ou la clé API Twilio, et un numéro WhatsApp expéditeur valide.',
    });
  }
  const startedAt = Date.now();
  const result = await sendWhatsApp({
    to: data.to,
    body: data.body?.trim() || 'School Net Academy : test de la passerelle WhatsApp Twilio.',
  });
  const latencyMs = Date.now() - startedAt;
  const accepted = result?.status === 'envoye' || result?.status === 'simule';
  await logEvent('whatsapp_test_sent', { provider: 'twilio', ok: accepted, status: result?.status });
  res.status(accepted ? 200 : 502).json({
    ok: accepted,
    status: result?.status,
    simulated: result?.status === 'simule',
    latencyMs,
    provider: 'twilio',
    error: result?.error ?? null,
    configured: true,
  });
}));

/**
 * Nouveau jeton d'appairage du téléphone (l'ancien cesse aussitôt de marcher).
 * Utile si le téléphone est perdu ou remplacé.
 */
router.post('/integration/sms/device-token', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  const token = crypto.randomBytes(24).toString('hex');
  setSetting('sms', { ...(getSetting('sms', {}) || {}), deviceToken: token, provider: 'device' });
  await logEvent('sms_device_token_rotated', { provider: 'device' });
  res.json({ ok: true, deviceToken: token, configured: smsReady() });
}));

/* ---------------------- Paiements en ligne (Monerails) ------------------- */

/** État de l'intégration Monerails : clé présente, mode test/live, webhook. */
router.get('/integration/payments', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  const config = monerailsConfig();
  const stored = getSetting('payments', {}) || {};
  res.json({
    provider: 'monerails',
    configured: Boolean(config.apiKey),
    mode: config.apiKey ? (config.apiKey.startsWith('mr_live_') ? 'live' : 'test') : null,
    keyHint: config.apiKey ? `••••${config.apiKey.slice(-4)}` : null,
    webhookConfigured: Boolean(config.webhookSecret),
    /*
     * Empreinte du secret enregistré : elle permet de comparer avec celui de la
     * console Monerails (Developers → Webhooks → cet endpoint) sans jamais
     * renvoyer le secret. Un « signature invalide » vient presque toujours d'un
     * secret recopié depuis un autre endpoint.
     */
    webhookSecretHint: config.webhookSecret
      ? {
        length: config.webhookSecret.length,
        prefix: config.webhookSecret.slice(0, 8),
        suffix: config.webhookSecret.slice(-4),
        hasPrefix: config.webhookSecret.startsWith('whsec_'),
      }
      : null,
    webhookUrl: `${publicAppUrl()}/api/webhooks/monerails`,
    baseUrl: config.baseUrl,
    country: config.country,
    source: stored.apiKey ? 'interface' : (process.env.MONERAILS_API_KEY ? 'environnement' : null),
    lastCheck: stored.lastCheck ?? null,
    lastSelfTest: stored.lastSelfTest ?? null,
    lastSelfTestEvent: stored.lastSelfTestEvent ?? null,
    operators: providersPublic(),
  });
}));

router.put('/integration/payments', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    apiKey: z.string().max(200).nullable().optional(),
    webhookSecret: z.string().max(200).nullable().optional(),
    baseUrl: z.string().max(200).nullable().optional(),
    country: z.string().length(2).nullable().optional(),
  }), req.body);
  const current = getSetting('payments', {}) || {};
  const next = { ...current };
  // Un secret masqué (••••) n'écrase pas celui enregistré.
  if (data.apiKey !== undefined && !String(data.apiKey ?? '').startsWith('•••')) {
    next.apiKey = String(data.apiKey ?? '').trim();
  }
  if (data.webhookSecret !== undefined && !String(data.webhookSecret ?? '').startsWith('•••')) {
    next.webhookSecret = String(data.webhookSecret ?? '').trim();
  }
  if (data.baseUrl !== undefined) next.baseUrl = String(data.baseUrl ?? '').trim() || undefined;
  if (data.country !== undefined && data.country) next.country = String(data.country).toUpperCase();
  setSetting('payments', next);
  await logEvent('payments_settings_updated', { provider: 'monerails', configured: Boolean(next.apiKey) });
  const config = monerailsConfig();
  res.json({
    ok: true,
    configured: Boolean(config.apiKey),
    mode: config.apiKey ? (config.apiKey.startsWith('mr_live_') ? 'live' : 'test') : null,
    webhookConfigured: Boolean(config.webhookSecret),
  });
}));

/** Test de la clé Monerails (lit le solde, ne crée aucun paiement). */
/**
 * Auto-test de bout en bout : crée un vrai lien de paiement Monerails (montant
 * symbolique) et attend le webhook signé. Aucune facture, aucune donnée d'élève.
 */
router.post('/integration/payments/self-test', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  const result = await createSelfTestSession({ amount: 100, currency: 'XAF' });
  if (result.ok) {
    setSetting('payments', {
      ...(getSetting('payments', {}) || {}),
      lastSelfTest: { at: new Date().toISOString(), reference: result.reference, url: result.url, mode: result.mode },
      lastSelfTestEvent: null,
    });
    await logEvent('payments_self_test_created', { provider: 'monerails', reference: result.reference });
  }
  res.status(result.ok ? 201 : 502).json(result);
}));

/**
 * Rattrapage des abonnements payés dont le webhook n'est jamais arrivé
 * (signature refusée, endpoint recréé, panne réseau). On interroge Monerails
 * pour chaque intention en attente des 7 derniers jours.
 */
router.post('/integration/payments/reconcile', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  const { reconcilePendingSubscriptions } = await import('../subscriptions.js');
  const result = await reconcilePendingSubscriptions({ days: 7 });
  recordAudit({
    req, action: 'abonnement.rattrapage_paiements', entity: 'payment_intent',
    after: { verifies: result.checked, actives: result.activated },
  });
  res.json({ ok: true, ...result });
}));

router.post('/integration/payments/test', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  const result = await testMonerails();
  setSetting('payments', {
    ...(getSetting('payments', {}) || {}),
    lastCheck: { ok: result.ok, at: new Date().toISOString(), error: result.error ?? null, latencyMs: result.latencyMs ?? null },
  });
  await logEvent('payments_connection_checked', { provider: 'monerails', ok: result.ok });
  res.status(result.ok ? 200 : 502).json(result);
}));

/** Vérifie eSMS et la route CG par lecture seule : aucun SMS n'est envoyé. */
router.post('/integration/sms/verify', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  if (smsConfig().provider !== 'esmsafrica') {
    return res.status(400).json({
      ok: false,
      error: 'Sélectionnez eSMS Africa pour vérifier la clé et la couverture sans envoyer de SMS.',
    });
  }
  const result = await verifySmsGateway();
  await logEvent('sms_connection_checked', {
    provider: 'esmsafrica', ok: result.ok, routeAvailable: result.routeAvailable === true,
  });
  res.status(result.ok ? 200 : 502).json(result);
}));

/**
 * Envoi de contrôle réel pour les fournisseurs live. Pour un essai sans livraison,
 * utiliser une clé eSMS `esms_test_…`; les autres fournisseurs peuvent envoyer un vrai SMS.
 */
router.post('/integration/sms/test', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    to: z.string().min(6, 'Numéro requis.').max(30),
    body: z.string().max(320).optional(),
  }), req.body);
  if (!outboundMessagingEnabled()) {
    return res.status(409).json({ ok: false, enabled: false, error: 'Les envois SMS et WhatsApp sont suspendus par le super-administrateur; aucun message n’a été envoyé.' });
  }
  if (!smsReady()) {
    return res.status(400).json({
      ok: false, configured: false,
      error: "Aucune passerelle SMS configurée : renseignez le fournisseur et les identifiants requis (l’URL dépend du fournisseur).",
    });
  }
  const startedAt = Date.now();
  const result = await sendSms({
    to: data.to,
    body: data.body?.trim() || 'School Net Academy : test de la passerelle SMS. Si vous lisez ce message, les envois fonctionnent.',
  });
  const latencyMs = Date.now() - startedAt;
  // Passerelle téléphone : le message attend que l'appareil le retire, ce n'est
  // pas un échec — le statut final apparaîtra dans le journal.
  const queued = result?.status === 'en_attente';
  const simulated = result?.status === 'simule';
  const accepted = result?.status === 'envoye' || queued || simulated;
  res.status(accepted ? 200 : 502).json({
    ok: accepted,
    status: result?.status,
    queued,
    simulated,
    message: queued
      ? 'Message en file : il partira dès que le téléphone de l’école se connectera (quelques secondes).'
      : simulated
        ? 'Simulation eSMS Africa réussie : aucun SMS réel n’a été envoyé et aucun crédit n’a été débité.'
        : undefined,
    latencyMs,
    provider: result?.provider ?? smsConfig().provider, error: result?.error ?? null, configured: true,
  });
}));

router.post('/emails/retry-failed', requirePlatform('owner', 'manager', 'support'), asyncHandler(async (req, res) => {
  const rows = all("SELECT * FROM email_outbox WHERE status = 'echec' ORDER BY created_at DESC LIMIT 25");
  const summary = { tentatives: rows.length, envoye: 0, echec: 0, en_attente: 0 };
  for (const row of rows) {
    const result = await resendEmail(row);
    summary[result.status] = (summary[result.status] ?? 0) + 1;
  }
  res.json({ ok: true, ...summary, mail: mailerStatus() });
}));

router.post('/emails/:id/retry', requirePlatform('owner', 'manager', 'support'), asyncHandler(async (req, res) => {
  const row = get('SELECT * FROM email_outbox WHERE id = ?', req.params.id);
  if (!row) throw notFound('Message introuvable.');
  const result = await resendEmail(row);
  res.json({
    ok: result.status === 'envoye', ...result, mail: mailerStatus(),
    message: result.status === 'envoye'
      ? 'Message renvoyé.'
      : (result.error ?? 'Envoi impossible pour le moment.'),
  });
}));

router.get('/emails', requirePlatform('manager', 'support', 'marketing', 'finance', 'owner'), (req, res) => {
  res.json({ items: recentEmails(100), ...mailerStatus() });
});

/* ----------------------------------- SMS --------------------------------- */

router.get('/sms', requirePlatform('manager', 'support', 'finance', 'technique', 'owner'), asyncHandler(async (req, res) => {
  const rows = all('SELECT * FROM sms_outbox ORDER BY created_at DESC LIMIT 100');
  const stats = get(`SELECT COUNT(*) AS total,
      SUM(CASE WHEN status = 'envoye' THEN 1 ELSE 0 END) AS envoyes,
      SUM(CASE WHEN status = 'simule' THEN 1 ELSE 0 END) AS simules,
      SUM(CASE WHEN status = 'echec' THEN 1 ELSE 0 END) AS echecs
    FROM sms_outbox`);
  res.json({
    messagingEnabled: outboundMessagingEnabled(),
    items: rows.map((row) => ({
      id: row.id, to: row.to_number, body: row.body, sensitive: Number(row.sensitive) === 1,
      status: row.status, provider: row.provider, error: row.error,
      createdAt: row.created_at, sentAt: row.sent_at,
    })),
    stats: {
      total: stats?.total ?? 0, envoyes: stats?.envoyes ?? 0,
      simules: stats?.simules ?? 0, echecs: stats?.echecs ?? 0,
    },
    configured: smsReady(),
    provider: smsConfig().provider || null,
    sender: smsConfig().sender,
    mode: smsConfig().mode,
    hint: smsHint(),
    accountSid: smsConfig().provider === 'twilio' ? smsConfig().username : null,
    authMode: smsConfig().provider === 'twilio' ? smsConfig().authMode : null,
    apiKeySid: smsConfig().provider === 'twilio' && smsConfig().authMode === 'api_key' ? smsConfig().apiKeySid : null,
    source: smsConfig().source,
    // Passerelle « téléphone de l'école »
    device: {
      provider: smsConfig().provider === 'device',
      name: smsConfig().deviceName,
      tokenHint: smsConfig().deviceToken ? `••••${smsConfig().deviceToken.slice(-4)}` : null,
      lastSeenAt: smsConfig().lastSeenAt,
      ...smsGatewayState(),
    },
  });
}));

// --------------------------------------------------------------------------
// Consommation des messages par établissement (SMS + e-mails).
//
// Permet à la super-administration de suivre, par établissement, le nombre de
// messages envoyés aujourd'hui / ce mois / cette année / au total, afin de
// piloter et facturer les services. Les bornes de période sont calculées en
// UTC (préfixe ISO de created_at). La consommation compte tout message qui
// n'est pas en échec ; les échecs sont comptés séparément. Aucun contenu de
// message n'est exposé ici.
const USAGE_ROLES = ['manager', 'support', 'finance', 'technique', 'owner'];
const BILLING_ROLES = ['owner', 'manager', 'finance'];

/**
 * Tarification à l'usage des messages, lue dans les réglages.
 * { enabled, currency, sms, email, perPlan: { [planId]: { sms, email } } }
 * Les tarifs sont des montants par message (SMS ou e-mail), dans la devise de
 * la plateforme (FCFA par défaut). Un tarif par offre, s'il existe, prime sur
 * le tarif par défaut. Tous les montants sont des nombres >= 0.
 */
const billingAmount = (value) => {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : 0;
};
function readMessageBilling() {
  const stored = getSetting('message_billing', {}) || {};
  const perPlan = {};
  if (stored.perPlan && typeof stored.perPlan === 'object') {
    for (const [planId, rate] of Object.entries(stored.perPlan)) {
      if (!rate || typeof rate !== 'object') continue;
      const entry = {};
      if (rate.sms !== null && rate.sms !== undefined && rate.sms !== '') entry.sms = billingAmount(rate.sms);
      if (rate.email !== null && rate.email !== undefined && rate.email !== '') entry.email = billingAmount(rate.email);
      if (Object.keys(entry).length) perPlan[String(planId)] = entry;
    }
  }
  return {
    enabled: Boolean(stored.enabled),
    currency: typeof stored.currency === 'string' && stored.currency.trim() ? stored.currency.trim().slice(0, 8) : 'FCFA',
    sms: billingAmount(stored.sms),
    email: billingAmount(stored.email),
    perPlan,
  };
}
/** Tarif applicable à un établissement selon son offre (sinon le tarif par défaut). */
function rateForPlan(billing, planId) {
  const override = planId ? billing.perPlan[planId] : null;
  return {
    sms: override && override.sms != null ? override.sms : billing.sms,
    email: override && override.email != null ? override.email : billing.email,
  };
}

/**
 * Agrège une table outbox par tenant pour les quatre périodes, plus une plage
 * de dates optionnelle (from/to au format YYYY-MM-DD, bornes incluses, UTC).
 */
function usageByTenant(table, dayKey, monthKey, yearKey, range) {
  const hasRange = Boolean(range && range.from && range.to);
  const rows = all(
    `SELECT tenant_id AS tenantId,
        SUM(CASE WHEN status != 'echec' THEN 1 ELSE 0 END) AS total,
        SUM(CASE WHEN status = 'echec' THEN 1 ELSE 0 END) AS failed,
        SUM(CASE WHEN status != 'echec' AND substr(created_at, 1, 10) = ? THEN 1 ELSE 0 END) AS day,
        SUM(CASE WHEN status != 'echec' AND substr(created_at, 1, 7) = ? THEN 1 ELSE 0 END) AS month,
        SUM(CASE WHEN status != 'echec' AND substr(created_at, 1, 4) = ? THEN 1 ELSE 0 END) AS year,
        SUM(CASE WHEN ? = 1 AND status != 'echec' AND substr(created_at, 1, 10) BETWEEN ? AND ? THEN 1 ELSE 0 END) AS range
      FROM ${table} GROUP BY tenant_id`,
    dayKey, monthKey, yearKey, hasRange ? 1 : 0, hasRange ? range.from : '', hasRange ? range.to : '',
  );
  const map = new Map();
  for (const row of rows) {
    map.set(row.tenantId ?? null, {
      day: Number(row.day) || 0, month: Number(row.month) || 0,
      year: Number(row.year) || 0, total: Number(row.total) || 0,
      failed: Number(row.failed) || 0, range: Number(row.range) || 0,
    });
  }
  return map;
}

const EMPTY_USAGE = { day: 0, month: 0, year: 0, total: 0, failed: 0, range: 0 };
const sumUsage = (a, b) => ({
  day: a.day + b.day, month: a.month + b.month, year: a.year + b.year,
  total: a.total + b.total, failed: a.failed + b.failed, range: a.range + b.range,
});

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

router.get('/messaging-usage', requirePlatform(...USAGE_ROLES), asyncHandler(async (req, res) => {
  const iso = now();
  const dayKey = iso.slice(0, 10);
  const monthKey = iso.slice(0, 7);
  const yearKey = iso.slice(0, 4);

  // Plage de dates optionnelle (bornes incluses). Les dates mal formées sont ignorées.
  let range = null;
  const fromRaw = typeof req.query.from === 'string' ? req.query.from : '';
  const toRaw = typeof req.query.to === 'string' ? req.query.to : '';
  if (DATE_RE.test(fromRaw) && DATE_RE.test(toRaw)) {
    range = fromRaw <= toRaw ? { from: fromRaw, to: toRaw } : { from: toRaw, to: fromRaw };
  }

  const smsMap = usageByTenant('sms_outbox', dayKey, monthKey, yearKey, range);
  const emailMap = usageByTenant('email_outbox', dayKey, monthKey, yearKey, range);

  const tenants = all('SELECT id, name, status, plan, message_quota_monthly AS quota FROM tenants');
  const byId = new Map(tenants.map((t) => [t.id, t]));
  const billing = readMessageBilling();

  // Clés présentes dans les files mais sans établissement connu (messages de la
  // plateforme, ou établissement supprimé) : regroupées à part.
  const ids = new Set([...byId.keys()]);
  for (const key of [...smsMap.keys(), ...emailMap.keys()]) if (key) ids.add(key);

  const rows = [];
  let totalsSms = { ...EMPTY_USAGE };
  let totalsEmail = { ...EMPTY_USAGE };
  for (const id of ids) {
    const sms = smsMap.get(id) ?? EMPTY_USAGE;
    const email = emailMap.get(id) ?? EMPTY_USAGE;
    if (sms.total + sms.failed + email.total + email.failed === 0) continue; // aucun message : ignoré
    const tenant = byId.get(id);
    rows.push({
      tenantId: id,
      name: tenant ? tenant.name : null,
      status: tenant ? tenant.status : null,
      plan: tenant ? tenant.plan ?? null : null,
      quota: tenant && tenant.quota != null ? Number(tenant.quota) : null,
      rate: rateForPlan(billing, tenant ? tenant.plan : null),
      sms, email,
      totalSent: sms.total + email.total,
    });
    totalsSms = sumUsage(totalsSms, sms);
    totalsEmail = sumUsage(totalsEmail, email);
  }

  // Messages sans établissement (tenant_id NULL) : plateforme.
  const platformSms = smsMap.get(null);
  const platformEmail = emailMap.get(null);
  if (platformSms || platformEmail) {
    const sms = platformSms ?? EMPTY_USAGE;
    const email = platformEmail ?? EMPTY_USAGE;
    rows.push({ tenantId: null, name: null, status: 'plateforme', plan: null, quota: null, rate: rateForPlan(billing, null), sms, email, totalSent: sms.total + email.total });
    totalsSms = sumUsage(totalsSms, sms);
    totalsEmail = sumUsage(totalsEmail, email);
  }

  rows.sort((a, b) => b.totalSent - a.totalSent);

  res.json({
    generatedAt: iso,
    period: { day: dayKey, month: monthKey, year: yearKey },
    range,
    establishments: rows,
    totals: { sms: totalsSms, email: totalsEmail },
    billing,
  });
}));

/**
 * Série mensuelle des 12 derniers mois (messages non échoués), pour la courbe
 * d'évolution. `tenantId` optionnel restreint à un établissement ('plateforme'
 * pour les messages sans établissement) ; sinon agrège toute la plateforme.
 */
router.get('/messaging-usage-monthly', requirePlatform(...USAGE_ROLES), asyncHandler(async (req, res) => {
  const rawTenant = typeof req.query.tenantId === 'string' ? req.query.tenantId : '';
  let tenantFilter = '';
  const filterArgs = [];
  if (rawTenant === 'plateforme') {
    tenantFilter = 'AND tenant_id IS NULL';
  } else if (rawTenant) {
    const tenant = get('SELECT id FROM tenants WHERE id = ?', rawTenant);
    if (!tenant) throw notFound('Établissement introuvable.');
    tenantFilter = 'AND tenant_id = ?';
    filterArgs.push(rawTenant);
  }

  // Les 12 mois glissants, du plus ancien au plus récent (clé YYYY-MM).
  const months = [];
  const base = new Date(now());
  for (let i = 11; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() - i, 1));
    months.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  const firstMonth = months[0];

  const seriesFor = (table) => {
    const rows = all(
      `SELECT substr(created_at, 1, 7) AS m, COUNT(*) AS c
         FROM ${table}
        WHERE status != 'echec' AND substr(created_at, 1, 7) >= ? ${tenantFilter}
        GROUP BY m`,
      firstMonth, ...filterArgs,
    );
    const map = new Map(rows.map((r) => [r.m, Number(r.c) || 0]));
    return map;
  };
  const smsSeries = seriesFor('sms_outbox');
  const emailSeries = seriesFor('email_outbox');

  res.json({
    tenantId: rawTenant || null,
    months: months.map((m) => ({ month: m, sms: smsSeries.get(m) ?? 0, email: emailSeries.get(m) ?? 0 })),
  });
}));

/**
 * Fixe (ou retire) le quota mensuel de messages d'un établissement.
 * body: { quota: number >= 0 } pour définir, { quota: null } pour retirer.
 */
router.put('/messaging-usage/:tenantId/quota', requirePlatform('owner', 'manager'), asyncHandler(async (req, res) => {
  const tenant = get('SELECT id, name, message_quota_monthly AS quota FROM tenants WHERE id = ?', req.params.tenantId);
  if (!tenant) throw notFound('Établissement introuvable.');

  const raw = req.body?.quota;
  let quota = null;
  if (raw !== null && raw !== undefined && raw !== '') {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0 || n > 10_000_000) {
      throw badRequest('Le quota doit être un entier positif (ou vide pour aucun plafond).');
    }
    quota = n;
  }

  run('UPDATE tenants SET message_quota_monthly = ?, updated_at = ? WHERE id = ?', quota, now(), tenant.id);
  recordAudit({
    req, action: 'etablissement.quota_messages', entity: 'tenant', entityId: tenant.id,
    before: { quota: tenant.quota != null ? Number(tenant.quota) : null }, after: { quota },
  });
  await persistNow();
  res.json({ ok: true, tenantId: tenant.id, quota });
}));

/**
 * Tarification à l'usage des messages : lecture.
 * Renvoie la configuration courante et le catalogue d'offres (id + nom) afin de
 * proposer un tarif par offre dans l'interface.
 */
router.get('/message-billing', requirePlatform(...USAGE_ROLES), asyncHandler(async (req, res) => {
  const billing = readMessageBilling();
  const plans = getPlanCatalog().map((plan) => ({ id: plan.id, name: plan.name }));
  res.json({ billing, plans });
}));

/**
 * Tarification à l'usage des messages : écriture (owner/manager/finance).
 * body: { enabled, currency, sms, email, perPlan: { [planId]: { sms?, email? } } }
 */
router.put('/message-billing', requirePlatform(...BILLING_ROLES), asyncHandler(async (req, res) => {
  const body = req.body || {};
  const amount = (value, label) => {
    if (value === null || value === undefined || value === '') return 0;
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0 || n > 1_000_000) throw badRequest(`Le tarif « ${label} » doit être un montant positif.`);
    return Math.round(n * 100) / 100;
  };
  const validIds = new Set(getPlanCatalog({ includeArchived: true }).map((plan) => plan.id));
  const perPlan = {};
  if (body.perPlan && typeof body.perPlan === 'object') {
    for (const [planId, rate] of Object.entries(body.perPlan)) {
      if (!validIds.has(planId) || !rate || typeof rate !== 'object') continue;
      const entry = {};
      if (rate.sms !== null && rate.sms !== undefined && rate.sms !== '') entry.sms = amount(rate.sms, `SMS · ${planId}`);
      if (rate.email !== null && rate.email !== undefined && rate.email !== '') entry.email = amount(rate.email, `e-mail · ${planId}`);
      if (Object.keys(entry).length) perPlan[planId] = entry;
    }
  }
  const next = {
    enabled: Boolean(body.enabled),
    currency: typeof body.currency === 'string' && body.currency.trim() ? body.currency.trim().slice(0, 8) : 'FCFA',
    sms: amount(body.sms, 'SMS'),
    email: amount(body.email, 'e-mail'),
    perPlan,
  };
  const before = readMessageBilling();
  setSetting('message_billing', next);
  recordAudit({
    req, action: 'facturation.messages', entity: 'reglage', entityId: 'message_billing',
    before: { enabled: before.enabled, sms: before.sms, email: before.email, currency: before.currency },
    after: { enabled: next.enabled, sms: next.sms, email: next.email, currency: next.currency },
  });
  await persistNow();
  res.json({ ok: true, billing: readMessageBilling() });
}));

/** Masque un destinataire (téléphone ou e-mail) pour l'historique. */
function maskRecipient(value, channel) {
  const raw = String(value || '').trim();
  if (!raw) return '—';
  if (channel === 'email') {
    const at = raw.indexOf('@');
    if (at <= 0) return '•••';
    const local = raw.slice(0, at);
    const domain = raw.slice(at);
    const head = local.slice(0, 1);
    return `${head}${'•'.repeat(Math.max(2, local.length - 1))}${domain}`;
  }
  const digits = raw.replace(/[^\d+]/g, '');
  if (digits.length <= 4) return `•••${digits.slice(-2)}`;
  return `${digits.slice(0, 3)}•••${digits.slice(-2)}`;
}

/** Historique récent des messages d'un établissement (sans contenu). */
router.get('/messaging-usage/:tenantId', requirePlatform(...USAGE_ROLES), asyncHandler(async (req, res) => {
  const raw = req.params.tenantId;
  const tenantId = raw === 'plateforme' ? null : raw;
  const tenant = tenantId ? get('SELECT id, name, status FROM tenants WHERE id = ?', tenantId) : null;
  if (tenantId && !tenant) throw notFound('Établissement introuvable.');

  const where = tenantId ? 'tenant_id = ?' : 'tenant_id IS NULL';
  const args = tenantId ? [tenantId] : [];
  const sms = all(
    `SELECT id, to_number AS recipient, status, created_at AS createdAt, sent_at AS sentAt, notification_kind AS kind
       FROM sms_outbox WHERE ${where} ORDER BY created_at DESC LIMIT 60`, ...args,
  ).map((r) => ({
    id: r.id, channel: 'sms', recipient: maskRecipient(r.recipient, 'sms'),
    label: r.kind || null, status: r.status, createdAt: r.createdAt, sentAt: r.sentAt,
  }));
  const email = all(
    `SELECT id, to_email AS recipient, subject, kind, status, created_at AS createdAt, sent_at AS sentAt
       FROM email_outbox WHERE ${where} ORDER BY created_at DESC LIMIT 60`, ...args,
  ).map((r) => ({
    id: r.id, channel: 'email', recipient: maskRecipient(r.recipient, 'email'),
    label: r.subject || r.kind || null, status: r.status, createdAt: r.createdAt, sentAt: r.sentAt,
  }));

  const items = [...sms, ...email]
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, 80);

  res.json({
    tenantId: tenantId ?? 'plateforme',
    name: tenant ? tenant.name : null,
    items,
  });
}));

/** Relance un SMS en échec (ou simulé) avec le même contenu. */
router.post('/sms/:id/retry', requirePlatform('owner', 'manager', 'support', 'technique'), asyncHandler(async (req, res) => {
  if (!outboundMessagingEnabled()) {
    return res.status(409).json({ ok: false, enabled: false, error: 'La messagerie SMS/WhatsApp est suspendue; aucune relance n’a été envoyée.' });
  }
  const row = get('SELECT * FROM sms_outbox WHERE id = ?', req.params.id);
  if (!row) throw notFound('Message introuvable.');
  const result = await resendSms(row);
  if (result?.status === 'bloque_abonnement') {
    return res.status(409).json({ ok: false, ...result, configured: smsReady() });
  }
  res.json({ ok: result?.status === 'envoye' || result?.status === 'simule', ...result, configured: smsReady() });
}));

/** Relance tous les SMS en échec (25 au plus par appel). */
router.post('/sms/retry-failed', requirePlatform('owner', 'manager', 'support', 'technique'), asyncHandler(async (req, res) => {
  if (!outboundMessagingEnabled()) {
    return res.status(409).json({ ok: false, enabled: false, error: 'La messagerie SMS/WhatsApp est suspendue; aucune relance n’a été envoyée.' });
  }
  const rows = all("SELECT * FROM sms_outbox WHERE status = 'echec' ORDER BY created_at DESC LIMIT 25");
  const summary = { tentatives: rows.length, envoye: 0, echec: 0, simule: 0 };
  for (const row of rows) {
    const result = await resendSms(row);
    if (result?.status) summary[result.status] = (summary[result.status] ?? 0) + 1;
  }
  res.json({ ok: true, ...summary, configured: smsReady() });
}));

/* ===================== MODULE 11 — MODULES PAR ÉCOLE ====================== */

/** Catalogue des modules + matrice plan → modules (lecture seule). */
/* ---------- Services hors offre : ajout à une offre, complément par établissement ---------- */

// Ajouter un service à une offre change ce que reçoivent tous ses abonnés : propriétaire et gestionnaire seulement.
const SERVICE_OFFER_ROLES = Object.freeze(['owner', 'manager']);

/** Services inclus de base dans une offre ; null si l'offre est inconnue. */
function offerBaseModules(planId) {
  if (STANDARD_PLAN_IDS.includes(planId)) return MODULES.filter((module) => module.plans.includes(planId)).map((module) => module.code);
  const custom = customPlanById(planId);
  return custom ? (custom.modules ?? []) : null;
}

router.get('/service-offers', requirePlatform('manager', 'finance', 'closer', 'owner'), asyncHandler(async (_req, res) => {
  const standard = STANDARD_PLAN_IDS.map((id) => ({ id, name: planById(id)?.name ?? id, standard: true }));
  const custom = listCustomPlans({ includeArchived: false }).map((plan) => ({ id: plan.id, name: plan.name, standard: false }));
  res.json({
    offers: [...standard, ...custom].map((offer) => {
      const baseModules = offerBaseModules(offer.id) ?? [];
      const extraModules = offerServiceExtras(offer.id);
      const removedChannels = offerRemovedChannels(offer.id);
      return {
        ...offer, baseModules, extraModules, removedChannels,
        modules: [...new Set([...baseModules, ...extraModules])],
      };
    }),
    modules: MODULES.map((module) => ({ code: module.code, label: module.label })),
  });
}));

router.put('/service-offers/:planId', requirePlatform(...SERVICE_OFFER_ROLES), asyncHandler(async (req, res) => {
  const planId = req.params.planId;
  const base = offerBaseModules(planId);
  if (base === null) throw notFound('Offre introuvable.');
  const data = parseBody(z.object({
    modules: z.array(z.string().max(40)).max(40),
    reason: z.string().trim().min(5, 'Indiquez le motif de la modification (5 caractères minimum).').max(300),
  }), req.body);
  const unknown = data.modules.filter((code) => !MODULE_CODES.includes(code));
  if (unknown.length) throw badRequest(`Service inconnu : ${unknown.join(', ')}.`);
  // Seuls les services hors offre de base sont ajoutés ici ; les services de base restent inchangés.
  const wanted = [...new Set(data.modules)].filter((code) => !base.includes(code));
  const before = offerServiceExtras(planId);
  const toAdd = wanted.filter((code) => !before.includes(code));
  const toRemove = before.filter((code) => !wanted.includes(code));
  if (toAdd.length || toRemove.length) {
    const ts = now();
    for (const code of toRemove) run('DELETE FROM plan_service_extras WHERE plan_id = ? AND module = ?', planId, code);
    for (const code of toAdd) {
      run('INSERT INTO plan_service_extras (plan_id, module, added_by, added_at) VALUES (?, ?, ?, ?)', planId, code, req.user.id, ts);
    }
    recordAudit({
      req, action: 'offre.services_modifies', entity: 'subscription_plan', entityId: planId,
      before: { services: before }, after: { services: wanted, motif: data.reason },
    });
    await persistNow();
  }
  res.json({ planId, extraModules: offerServiceExtras(planId) });
}));

// Retrait du SMS d'une offre : même prix, les abonnés de l'offre ne reçoivent plus de SMS.
// Réservé au super administrateur (propriétaire), motif obligatoire.
router.put('/service-offers/:planId/channels/sms', requirePlatform('owner'), asyncHandler(async (req, res) => {
  const planId = req.params.planId;
  if (offerBaseModules(planId) === null) throw notFound('Offre introuvable.');
  const data = parseBody(z.object({
    removed: z.boolean(),
    reason: z.string().trim().min(5, 'Indiquez le motif de la modification (5 caractères minimum).').max(300),
  }), req.body);
  const before = offerChannelRemoved(planId, 'sms');
  if (data.removed) {
    run(`INSERT INTO plan_channel_removals (plan_id, channel, reason, removed_by, removed_at)
         VALUES (?, 'sms', ?, ?, ?) ON CONFLICT(plan_id, channel) DO UPDATE SET reason = excluded.reason,
         removed_by = excluded.removed_by, removed_at = excluded.removed_at`, planId, data.reason, req.user.id, now());
  } else {
    run('DELETE FROM plan_channel_removals WHERE plan_id = ? AND channel = ?', planId, 'sms');
  }
  recordAudit({
    req, action: data.removed ? 'offre.sms_retire' : 'offre.sms_remis', entity: 'subscription_plan', entityId: planId,
    before: { sms: before }, after: { sms: data.removed, motif: data.reason },
  });
  await persistNow();
  res.json({ planId, removedChannels: offerRemovedChannels(planId) });
}));

router.get('/tenants/:id/service-addons', requirePlatform(...PRICING_ROLES), asyncHandler(async (req, res) => {
  const tenant = get('SELECT id FROM tenants WHERE id = ?', req.params.id);
  if (!tenant) throw notFound('Établissement introuvable.');
  res.json({ addons: tenantServiceAddons(tenant.id).map((row) => addonView(row)) });
}));

// Achat d'un complément : enregistré par la super-administration ; aucun prélèvement automatique.
router.post('/tenants/:id/service-addons', requirePlatform(...PRICING_ROLES), asyncHandler(async (req, res) => {
  const tenant = get('SELECT * FROM tenants WHERE id = ?', req.params.id);
  if (!tenant) throw notFound('Établissement introuvable.');
  const data = parseBody(z.object({
    module: z.string().min(2, 'Service requis.').max(40),
    amount: z.number().int('Montant entier attendu.').min(0, 'Montant négatif refusé.').max(100_000_000),
    method: z.string().trim().min(2).max(40).optional(),
    periodEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date de fin invalide.').nullable().optional(),
    reason: z.string().trim().min(5, 'Indiquez le motif (5 caractères minimum).').max(300),
  }), req.body);
  if (!MODULE_CODES.includes(data.module)) throw badRequest('Service inconnu.');
  const today = todayIso();
  if (data.periodEnd && data.periodEnd < today) throw badRequest('La date de fin doit être postérieure à aujourd’hui.');
  if (tenantPlanIncludes(tenant, data.module)) throw conflict('Ce service est déjà inclus dans l’offre de l’établissement.');
  if (activeAddonModules(tenant.id, today).includes(data.module)) throw conflict('Ce complément est déjà actif pour cet établissement.');
  const id = uid('svc');
  run(`INSERT INTO tenant_service_addons (id, tenant_id, module, amount, currency, method, period_start, period_end,
      status, reason, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'actif', ?, ?, ?)`,
  id, tenant.id, data.module, data.amount, tenant.currency || 'FCFA', data.method?.trim() || 'manuel',
  today, data.periodEnd ?? null, data.reason, req.user.id, now());
  recordAudit({
    req, action: 'service.complement_ajoute', entity: 'tenant_service_addon', entityId: id, tenantId: tenant.id,
    after: { service: data.module, montant: data.amount, fin: data.periodEnd ?? null, motif: data.reason },
  });
  await persistNow();
  res.status(201).json({ addon: addonView(addonById(id)) });
}));

router.post('/tenants/:id/service-addons/:addonId/remove', requirePlatform(...PRICING_ROLES), asyncHandler(async (req, res) => {
  const row = get('SELECT * FROM tenant_service_addons WHERE id = ? AND tenant_id = ?', req.params.addonId, req.params.id);
  if (!row) throw notFound('Complément introuvable.');
  if (row.status !== 'actif') throw conflict('Ce complément est déjà retiré.');
  const { reason } = parseBody(z.object({
    reason: z.string().trim().min(5, 'Indiquez le motif (5 caractères minimum).').max(300),
  }), req.body);
  run(`UPDATE tenant_service_addons SET status = 'retire', removed_at = ?, removed_by = ?, removal_reason = ? WHERE id = ?`,
    now(), req.user.id, reason, row.id);
  recordAudit({
    req, action: 'service.complement_retire', entity: 'tenant_service_addon', entityId: row.id, tenantId: row.tenant_id,
    before: { service: row.module, montant: Number(row.amount) }, after: { motif: reason },
  });
  await persistNow();
  res.json({ addon: addonView(addonById(row.id)) });
}));

router.get('/modules', requirePlatform('manager', 'support', 'finance', 'technique', 'owner'), (req, res) => {
  const usage = all(`SELECT module, COUNT(*) AS actifs FROM (
    SELECT tm.tenant_id,tm.module FROM tenant_modules tm
      WHERE tm.enabled=1 AND NOT EXISTS (
        SELECT 1 FROM tenant_module_controls pc
        WHERE pc.tenant_id=tm.tenant_id AND pc.module=tm.module
      )
    UNION
    SELECT tenant_id,module FROM tenant_module_controls WHERE enabled=1
  ) GROUP BY module`);
  const map = new Map(usage.map((row) => [row.module, Number(row.actifs) || 0]));
  res.json({
    modules: MODULES.map((module) => ({
      ...module,
      schoolsOptIn: map.get(module.code) ?? 0,
    })),
    total: MODULE_CODES.length,
    features: TENANT_FEATURES,
    enforce: process.env.MODULES_ENFORCE === '1',
  });
});

/** Services d'un établissement : décision plateforme, préférence locale, puis valeur par défaut. */
router.get('/tenants/:id/modules', requirePlatform('manager', 'support', 'finance', 'technique', 'owner'), asyncHandler(async (req, res) => {
  const tenant = get('SELECT * FROM tenants WHERE id = ?', req.params.id);
  if (!tenant) throw notFound('Établissement introuvable.');
  const modules = modulesForTenant(tenant);
  const features = tenantFeatureControlsForTenant(tenant);
  res.json({
    tenant: tenantPublic(tenant),
    modules,
    features,
    stats: {
      total: modules.length,
      actifs: modules.filter((module) => module.enabled).length,
      horsPlan: modules.filter((module) => module.enabled && !module.inPlan
        && (module.platformOverride === true || module.override === true)).length,
      coupes: modules.filter((module) => !module.enabled).length,
      featuresActives: features.filter((feature) => feature.enabled).length,
      featuresTotal: features.length,
    },
  });
}));

/** Impose un état de service pour un établissement; ce contrôle prime sur la préférence locale. */
router.put('/tenants/:id/modules', requirePlatform('manager', 'owner'), asyncHandler(async (req, res) => {
  const tenant = get('SELECT * FROM tenants WHERE id = ?', req.params.id);
  if (!tenant) throw notFound('Établissement introuvable.');
  const data = parseBody(z.object({
    module: z.string().min(2, 'Module requis.').max(40).optional(),
    feature: z.string().min(2, 'Contrôle requis.').max(60).optional(),
    enabled: z.boolean().optional(),
    modules: z.record(z.string(), z.boolean()).optional(),
    features: z.record(z.string(), z.boolean()).optional(),
    reset: z.boolean().optional(),
  }), req.body);

  const before = {
    modules: modulesForTenant(tenant).map((module) => ({ code: module.code, enabled: module.enabled })),
    features: tenantFeatureControlsForTenant(tenant).map((feature) => ({ code: feature.code, enabled: feature.enabled })),
  };
  const changes = [];

  if (data.reset) {
    run('DELETE FROM tenant_module_controls WHERE tenant_id = ?', tenant.id);
    resetTenantFeatureOverrides(tenant.id);
    changes.push('retrait des contrôles plateforme');
  } else if (data.features) {
    for (const [code, enabled] of Object.entries(data.features)) {
      if (!tenantFeatureByCode(code)) throw badRequest(`Contrôle inconnu : ${code}.`);
      setTenantFeatureOverride(tenant.id, code, enabled, req.user.id);
      changes.push(`${code}=${enabled ? 'actif' : 'coupé'}`);
    }
  } else if (data.feature) {
    if (data.enabled === undefined) throw badRequest('Indiquez le contrôle et son état.');
    if (!tenantFeatureByCode(data.feature)) throw badRequest(`Contrôle inconnu : ${data.feature}.`);
    setTenantFeatureOverride(tenant.id, data.feature, data.enabled, req.user.id);
    changes.push(`${data.feature}=${data.enabled ? 'actif' : 'coupé'}`);
  } else if (data.modules) {
    for (const [code, enabled] of Object.entries(data.modules)) {
      if (!moduleByCode(code)) throw badRequest(`Module inconnu : ${code}.`);
      setPlatformModuleOverride(tenant.id, code, enabled, req.user.id);
      changes.push(`${code}=${enabled ? 'actif' : 'coupé'}`);
    }
  } else {
    if (!data.module || data.enabled === undefined) {
      throw badRequest('Indiquez un service, un contrôle et son état, ou une liste de contrôles.');
    }
    if (!moduleByCode(data.module)) throw badRequest(`Module inconnu : ${data.module}.`);
    setPlatformModuleOverride(tenant.id, data.module, data.enabled, req.user.id);
    changes.push(`${data.module}=${data.enabled ? 'actif' : 'coupé'}`);
  }

  const after = {
    modules: modulesForTenant(tenant).map((module) => ({ code: module.code, enabled: module.enabled })),
    features: tenantFeatureControlsForTenant(tenant).map((feature) => ({ code: feature.code, enabled: feature.enabled })),
  };
  recordAudit({
    req,
    action: 'ecole.modules',
    entity: 'tenant',
    entityId: tenant.id,
    before: { tenant: tenant.name, ...before },
    after: { tenant: tenant.name, ...after, changements: changes },
    schoolId: tenant.id,
    tenantId: tenant.id,
  });

  const modules = modulesForTenant(tenant);
  const features = tenantFeatureControlsForTenant(tenant);
  res.json({
    tenant: tenantPublic(tenant),
    modules,
    features,
    stats: {
      total: modules.length,
      actifs: modules.filter((module) => module.enabled).length,
      horsPlan: modules.filter((module) => module.enabled && !module.inPlan
        && (module.platformOverride === true || module.override === true)).length,
      coupes: modules.filter((module) => !module.enabled).length,
      featuresActives: features.filter((feature) => feature.enabled).length,
      featuresTotal: features.length,
    },
  });
}));

/* ======================= MODULE 11 — SANTÉ TECHNIQUE ====================== */

/** Supervision : disponibilité, latence, taux d'erreur, routes lentes. */
router.get('/monitor', requirePlatform('manager', 'support', 'technique', 'owner'), asyncHandler(async (req, res) => {
  const hours = Math.min(Number(req.query.hours) || 24, 168);
  const probe = await healthProbe({ persistenceStatus });
  flushMetricsQuietly();
  res.json({
    probe,
    metrics: metricsSnapshot({ hours }),
    budgets: { page: 3000, api: 800, slowRequestMs: Number(process.env.SLOW_REQUEST_MS || 1200) },
    persistence: persistenceStatus(),
  });
}));

function flushMetricsQuietly() {
  try {
    // Import tardif : évite une dépendance circulaire au chargement du module.
    void import('../metrics.js').then((mod) => mod.flushMetrics()).catch(() => null);
  } catch { /* ignoré */ }
}

/* ==================== MODULE 11 — SUPPORT (TICKETS) ====================== */

const TICKET_STATUSES = ['ouvert', 'en_cours', 'en_attente', 'resolu', 'ferme'];
const TICKET_STATUS_LABEL = {
  ouvert: 'ouvert', en_cours: 'pris en charge', en_attente: 'en attente de votre réponse',
  resolu: 'résolu', ferme: 'fermé',
};
const TICKET_PRIORITIES = ['basse', 'normale', 'haute', 'urgente'];
const TICKET_CATEGORIES = ['technique', 'acces', 'facturation', 'formation', 'donnees', 'autre'];

export function ticketPublic(row, messages = null) {
  if (!row) return null;
  return {
    id: row.id,
    reference: row.reference,
    tenantId: row.tenant_id,
    tenantName: row.tenant_name ?? null,
    subject: row.subject,
    category: row.category,
    priority: row.priority,
    status: row.status,
    requesterName: row.requester_name,
    requesterEmail: row.requester_email,
    requesterRole: row.requester_role ?? null,
    assigneeId: row.assignee_id,
    assigneeName: row.assignee_name ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    closedAt: row.closed_at,
    messageCount: row.message_count ?? (messages ? messages.length : 0),
    lastMessageAt: row.last_message_at ?? null,
    ...(messages ? { messages } : {}),
  };
}

const TICKET_SELECT = `SELECT t.*, ten.name AS tenant_name, u.name AS assignee_name, req_u.role AS requester_role,
    (SELECT COUNT(*) FROM support_messages m WHERE m.ticket_id = t.id) AS message_count,
    (SELECT MAX(created_at) FROM support_messages m WHERE m.ticket_id = t.id) AS last_message_at
  FROM support_tickets t
  LEFT JOIN tenants ten ON ten.id = t.tenant_id
  LEFT JOIN users u ON u.id = t.assignee_id
  LEFT JOIN users req_u ON req_u.id = t.created_by`;

router.get('/tickets', requirePlatform('manager', 'support', 'finance', 'technique', 'owner', 'relation_client'), asyncHandler(async (req, res) => {
  const { status = '', priority = '', tenantId = '', search = '' } = req.query;
  const filters = ['1 = 1'];
  const params = [];
  if (status) { filters.push('t.status = ?'); params.push(status); }
  if (priority) { filters.push('t.priority = ?'); params.push(priority); }
  if (tenantId) { filters.push('t.tenant_id = ?'); params.push(tenantId); }
  if (search) {
    filters.push('(t.subject LIKE ? OR t.reference LIKE ? OR t.requester_name LIKE ? OR t.requester_email LIKE ?)');
    const q = `%${search}%`;
    params.push(q, q, q, q);
  }
  const items = all(`${TICKET_SELECT} WHERE ${filters.join(' AND ')} ORDER BY t.updated_at DESC LIMIT 200`, ...params);
  const stats = {
    total: items.length,
    ouverts: items.filter((t) => t.status === 'ouvert').length,
    enCours: items.filter((t) => t.status === 'en_cours').length,
    urgents: items.filter((t) => ['haute', 'urgente'].includes(t.priority) && !['resolu', 'ferme'].includes(t.status)).length,
    resolus: items.filter((t) => ['resolu', 'ferme'].includes(t.status)).length,
  };
  res.json({ items: items.map((row) => ticketPublic(row)), stats });
}));

router.post('/tickets', requirePlatform('manager', 'support', 'finance', 'technique', 'owner', 'relation_client'), asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    tenantId: z.string().min(1).optional().nullable(),
    subject: z.string().min(4, 'Objet requis.').max(160),
    category: z.enum(TICKET_CATEGORIES).default('autre'),
    priority: z.enum(TICKET_PRIORITIES).default('normale'),
    requesterName: z.string().max(80).optional().nullable(),
    requesterEmail: z.string().max(160).optional().nullable(),
    message: z.string().max(4000).optional().nullable(),
  }), req.body);

  if (data.tenantId) {
    const tenant = get('SELECT id FROM tenants WHERE id = ?', data.tenantId);
    if (!tenant) throw badRequest('Établissement introuvable.');
  }
  const id = uid('tkt');
  const ts = now();
  const reference = ticketReference();
  run(
    `INSERT INTO support_tickets (id, reference, tenant_id, subject, category, priority, status,
       requester_name, requester_email, assignee_id, created_by, created_at, updated_at, closed_at)
     VALUES (?, ?, ?, ?, ?, ?, 'ouvert', ?, ?, NULL, ?, ?, ?, NULL)`,
    id, reference, data.tenantId ?? null, data.subject, data.category, data.priority,
    data.requesterName ?? req.user.name, data.requesterEmail ?? null, req.user.id, ts, ts,
  );
  if (data.message) {
    run(
      `INSERT INTO support_messages (id, ticket_id, author_id, author_name, author_kind, body, created_at)
       VALUES (?, ?, ?, ?, 'agent', ?, ?)`,
      uid('msg'), id, req.user.id, req.user.name, data.message, ts,
    );
  }
  recordAudit({
    req, action: 'support.creation', entity: 'ticket', entityId: id,
    after: { reference, subject: data.subject, tenantId: data.tenantId ?? null },
    schoolId: data.tenantId ?? null, tenantId: data.tenantId ?? null,
  });
  res.status(201).json({ ticket: ticketPublic(get(`${TICKET_SELECT} WHERE t.id = ?`, id)) });
}));

router.get('/tickets/:id', requirePlatform('manager', 'support', 'finance', 'technique', 'owner', 'relation_client'), asyncHandler(async (req, res) => {
  const ticket = get(`${TICKET_SELECT} WHERE t.id = ?`, req.params.id);
  if (!ticket) throw notFound('Ticket introuvable.');
  const messages = all(
    'SELECT * FROM support_messages WHERE ticket_id = ? ORDER BY created_at ASC', ticket.id,
  ).map((row) => ({
    id: row.id, authorId: row.author_id, authorName: row.author_name,
    authorKind: row.author_kind, body: row.body, createdAt: row.created_at,
  }));
  res.json({ ticket: ticketPublic(ticket, messages) });
}));

router.post('/tickets/:id/messages', requirePlatform('manager', 'support', 'finance', 'technique', 'owner', 'relation_client'), asyncHandler(async (req, res) => {
  const ticket = get('SELECT * FROM support_tickets WHERE id = ?', req.params.id);
  if (!ticket) throw notFound('Ticket introuvable.');
  const data = parseBody(z.object({ body: z.string().min(1, 'Message requis.').max(4000) }), req.body);
  const ts = now();
  run(
    `INSERT INTO support_messages (id, ticket_id, author_id, author_name, author_kind, body, created_at)
     VALUES (?, ?, ?, ?, 'agent', ?, ?)`,
    uid('msg'), ticket.id, req.user.id, req.user.name, data.body, ts,
  );
  run("UPDATE support_tickets SET status = CASE WHEN status = 'ouvert' THEN 'en_cours' ELSE status END, updated_at = ? WHERE id = ?", ts, ticket.id);
  recordAudit({
    req, action: 'support.reponse', entity: 'ticket', entityId: ticket.id,
    after: { reference: ticket.reference, extrait: data.body.slice(0, 120) },
    schoolId: ticket.tenant_id, tenantId: ticket.tenant_id,
  });
  // L'auteur (parent, équipe) et/ou la direction sont prévenus : in-app, e-mail et SMS.
  const creator = ticket.created_by ? get('SELECT id, role FROM users WHERE id = ?', ticket.created_by) : null;
  if (creator && creator.role !== 'admin') {
    void notifyTicketCreator(ticket, {
      title: `Réponse de l'assistance — ${ticket.reference}`,
      body: data.body.slice(0, 300),
      sms: `School Net : l'assistance a repondu a votre demande ${ticket.reference}. Consultez votre espace.`,
      link: '/app/assistance',
    }).catch(() => null);
    void notifyStaff({
      schoolId: ticket.tenant_id,
      roles: ['admin'],
      kind: 'support',
      title: `Réponse de l'assistance — ${ticket.reference}`,
      body: data.body.slice(0, 300),
      link: '/app/assistance',
      email: false,
    }).catch(() => null);
  } else {
    void notifyStaff({
      schoolId: ticket.tenant_id,
      roles: ['admin'],
      kind: 'support',
      title: `Réponse de l'assistance — ${ticket.reference}`,
      body: data.body.slice(0, 300),
      link: '/app/assistance',
      ctaLabel: 'Lire la réponse',
    }).catch(() => null);
  }

  const messages = all('SELECT * FROM support_messages WHERE ticket_id = ? ORDER BY created_at ASC', ticket.id)
    .map((row) => ({
      id: row.id, authorId: row.author_id, authorName: row.author_name,
      authorKind: row.author_kind, body: row.body, createdAt: row.created_at,
    }));
  res.status(201).json({ ticket: ticketPublic(get(`${TICKET_SELECT} WHERE t.id = ?`, ticket.id), messages) });
}));

router.patch('/tickets/:id', requirePlatform('manager', 'support', 'finance', 'technique', 'owner', 'relation_client'), asyncHandler(async (req, res) => {
  const ticket = get('SELECT * FROM support_tickets WHERE id = ?', req.params.id);
  if (!ticket) throw notFound('Ticket introuvable.');
  const data = parseBody(z.object({
    status: z.enum(TICKET_STATUSES).optional(),
    priority: z.enum(TICKET_PRIORITIES).optional(),
    assigneeId: z.string().nullable().optional(),
    subject: z.string().min(4).max(160).optional(),
  }), req.body);
  const fields = [];
  const params = [];
  if (data.status) { fields.push('status = ?'); params.push(data.status); }
  if (data.priority) { fields.push('priority = ?'); params.push(data.priority); }
  if (data.assigneeId !== undefined) { fields.push('assignee_id = ?'); params.push(data.assigneeId ?? null); }
  if (data.subject) { fields.push('subject = ?'); params.push(data.subject); }
  if (!fields.length) throw badRequest('Aucune modification fournie.');
  fields.push('updated_at = ?');
  params.push(now());
  fields.push('closed_at = ?');
  params.push(data.status === 'ferme' ? now() : (ticket.closed_at ?? null));
  run(`UPDATE support_tickets SET ${fields.join(', ')} WHERE id = ?`, ...params, ticket.id);
  recordAudit({
    req, action: 'support.maj', entity: 'ticket', entityId: ticket.id,
    before: { status: ticket.status, priority: ticket.priority, assigneeId: ticket.assignee_id },
    after: { status: data.status ?? ticket.status, priority: data.priority ?? ticket.priority },
    schoolId: ticket.tenant_id, tenantId: ticket.tenant_id,
  });
  if (data.status && data.status !== ticket.status) {
    const statusTitle = `Ticket ${ticket.reference} — ${TICKET_STATUS_LABEL[data.status] ?? data.status}`;
    const creator = ticket.created_by ? get('SELECT id, role FROM users WHERE id = ?', ticket.created_by) : null;
    if (creator && creator.role !== 'admin') {
      void notifyTicketCreator(ticket, {
        title: statusTitle,
        body: ticket.subject,
        sms: `School Net : votre demande ${ticket.reference} est ${TICKET_STATUS_LABEL[data.status] ?? data.status}.`,
        link: '/app/assistance',
      }).catch(() => null);
    } else {
      void notifyStaff({
        schoolId: ticket.tenant_id,
        roles: ['admin'],
        kind: 'support',
        title: statusTitle,
        body: ticket.subject,
        link: '/app/assistance',
        ctaLabel: 'Suivre mon ticket',
      }).catch(() => null);
    }
  }
  res.json({ ticket: ticketPublic(get(`${TICKET_SELECT} WHERE t.id = ?`, ticket.id)) });
}));

/* ===================== MODULE 11 — JOURNAL D'AUDIT ======================= */

router.get('/audit', requirePlatform('manager', 'support', 'technique', 'owner', 'conformite'), asyncHandler(async (req, res) => {
  const { search = '', action = '', entity = '', from = '', to = '', tenantId = '' } = req.query;
  const filters = ['1 = 1'];
  const params = [];
  if ((req.user.platformRole ?? req.user.platform_role) !== 'owner') {
    filters.push("action NOT IN ('plateforme.paiement_archive', 'plateforme.paiement_restaure')");
  }
  if (tenantId) { filters.push('tenant_id = ?'); params.push(tenantId); }
  const data = listAudit({
    scopeSql: filters.join(' AND '),
    scopeParams: params,
    search, action, entity, from, to,
    limit: req.query.limit, offset: req.query.offset,
  });
  res.json(data);
}));


export { ensurePlatformSeed };
export default router;
