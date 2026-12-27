import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { all, get, run, now, uid } from './db.js';
import { sendPushToUser } from './push.js';
import { demoSeedAllowed } from './demo.js';
import { HttpError } from './helpers.js';
import { hashPassword, verifyPassword } from './auth.js';
import { sendMail, renderEmail } from './mailer.js';
import {
  smsConfig, smsReady, whatsappConfig, whatsappReady, outboundMessagingEnabled, channelEnabled,
  familySmsEnabled,
} from './settings.js';
import { normalizeInstitutionType } from './institution-types.js';
import { tenantFeatureEnabled } from './tenant-features.js';
import { readContent } from './content.js';
import { publicAppUrl } from './env.js';
import { listCustomPlans, STANDARD_ADDITION_PLAN_IDS } from './plans.js';
import { issueStaffCardIfMissing } from './staffCards.js';
import { offerChannelRemoved } from './serviceAddons.js';

/* ------------------------------- Offres ---------------------------------- */

export const PLANS = [
  {
    id: 'essentiel',
    name: 'Essentiel',
    priceFcfa: 15000,
    period: 'mois',
    tagline: 'Pour une petite école qui démarre',
    features: [
      'Élèves, classes, présences',
      'Paiements & reçus',
      'Cartes scolaires (QR + NFC)',
      '3 comptes utilisateurs',
    ],
    seats: 3,
    trialDays: 7,
  },
  {
    id: 'pro',
    name: 'Pro',
    priceFcfa: 45000,
    period: 'mois',
    tagline: "L'offre des établissements complets",
    features: [
      'Tout Essentiel',
      'Université : facultés, filières, UE, crédits',
      'Emploi du temps & bibliothèque',
      'Bulletins, SMS aux parents, notifications',
      '10 comptes utilisateurs',
    ],
    seats: 10,
    popular: true,
    trialDays: 7,
  },
  {
    id: 'universite',
    name: 'Université',
    priceFcfa: 2_000_000,
    period: 'an',
    manualOnly: true,
    tagline: 'Campus, LMD et grandes structures',
    features: [
      'Tout Pro',
      'Multi-campus & filières illimitées',
      'Pointage NFC sur plusieurs portails',
      'Support prioritaire & accompagnement',
      'Utilisateurs illimités',
    ],
    seats: 999,
    trialDays: 7,
  },
];

/**
 * Prix et libellés du catalogue lus dans le même CMS que les tarifs publics.
 * Le super administrateur ne modifie donc le prix qu'à un seul endroit; toutes
 * les interfaces d'achat et les calculs serveur utilisent ensuite cette valeur.
 * L'offre Université reste annuelle et requiert toujours une activation manuelle.
 */
export function getPlanCatalog({ includeArchived = false } = {}) {
  const configured = readContent().content?.pricing?.plans ?? [];
  const hasIds = configured.some((plan) => typeof plan?.id === 'string' && plan.id.trim());
  const standard = PLANS.map((base, index) => {
    const override = configured.find((plan) => plan?.id === base.id)
      ?? (!hasIds ? configured[index] : null);
    const price = override?.price == null ? Number.NaN : Number(override.price);
    const name = typeof override?.name === 'string' && override.name.trim() ? override.name.trim() : base.name;
    const tagline = typeof override?.tagline === 'string' ? override.tagline.trim() : base.tagline;
    const features = Array.isArray(override?.features)
      ? override.features.filter((feature) => typeof feature === 'string').map((feature) => feature.trim()).filter(Boolean).slice(0, 10)
      : base.features;
    return {
      ...base,
      name,
      tagline,
      priceFcfa: Number.isFinite(price) && price >= 0 ? Math.round(price) : base.priceFcfa,
      features,
      popular: typeof override?.popular === 'boolean' ? override.popular : Boolean(base.popular),
      manualOnly: base.id === 'universite',
      canAddSchools: STANDARD_ADDITION_PLAN_IDS.includes(base.id),
      status: 'actif',
      custom: false,
    };
  });
  // Les offres créées par la super-administration suivent les standards.
  // Une offre archivée n'apparaît que si l'appelant en a besoin (historique).
  return [...standard, ...listCustomPlans({ includeArchived })];
}

/** Offre connue, y compris archivée : sert aux renouvellements et à l'historique. */
export const planById = (id) => getPlanCatalog({ includeArchived: true }).find((plan) => plan.id === id) ?? null;

/** Un établissement abonné à cette offre peut-il demander l'ajout d'un autre établissement ? */
export const planCanAddSchools = (id) => Boolean(planById(id)?.canAddSchools);

/** Offre que l'on peut encore vendre (inscription, paiement, activation). */
export const sellablePlanById = (id) => getPlanCatalog().find((plan) => plan.id === id) ?? null;

/**
 * Taux indicatifs : 1 FCFA (XAF) = x devise locale.
 * Utilisés pour adapter automatiquement les prix au pays choisi à l'inscription.
 */
const FX = {
  XAF: 1, XOF: 1, XPF: 0.18, EUR: 0.001524, USD: 0.0017, GBP: 0.0013, CHF: 0.0015,
  CAD: 0.00233, AUD: 0.0026, NZD: 0.0028, JPY: 0.26, CNY: 0.0123, HKD: 0.0133,
  SGD: 0.0023, KRW: 2.4, TWD: 0.055, INR: 0.145, PKR: 0.48, BDT: 0.2, LKR: 0.51,
  NPR: 0.23, THB: 0.059, IDR: 27, MYR: 0.0076, PHP: 0.098, VND: 43, MNT: 5.9,
  KZT: 0.86, UZS: 21, KGS: 0.15, TJS: 0.019, TMT: 0.006, AZN: 0.0029, GEL: 0.0046,
  AMD: 0.66, RUB: 0.15, UAH: 0.071, BYN: 0.0055, MDL: 0.03, PLN: 0.0063, CZK: 0.039,
  HUF: 0.62, RON: 0.0078, BGN: 0.003, RSD: 0.19, MKD: 0.097, ALL: 0.16, BAM: 0.003,
  TRY: 0.07, ILS: 0.0063, AED: 0.00625, SAR: 0.00638, QAR: 0.0062, KWD: 0.00052,
  OMR: 0.00065, BHD: 0.00064, JOD: 0.0012, LBP: 0.15, IQD: 2.2, IRR: 71, AFN: 0.12,
  SYP: 0.022, YER: 0.42, PKR_ALT: 0,
  MAD: 0.0167, DZD: 0.23, TND: 0.0053, LYD: 0.0082, EGP: 0.084, SDG: 1, SSP: 8,
  ETB: 0.2, ERN: 0.026, DJF: 0.3, SOS: 0.97, KES: 0.22, UGX: 6.3, TZS: 4.5,
  RWF: 2.3, BIF: 4.9, CDF: 4.8, CDF_ALT: 0, XAF_ALT: 0,
  NGN: 2.6, GHS: 0.025, GMD: 0.12, GNF: 14.6, LRD: 0.33, SLE: 0.038, CVE: 0.17,
  STN: 0.038, MRU: 0.068, MGA: 7.7, MWK: 2.9, MZN: 0.11, ZMW: 0.045, ZWL: 0.58,
  BWP: 0.023, NAD: 0.031, LSL: 0.031, SZL: 0.031, ZAR: 0.031, AOA: 1.6, KMF: 0.75,
  MUR: 0.078, SCR: 0.024, MVR: 0.026,
  ARS: 2, BOB: 0.012, BRL: 0.0095, CLP: 1.6, COP: 6.9, CRC: 0.86, CUP: 0.041,
  DOP: 0.1, GTQ: 0.013, HNL: 0.042, HTG: 0.22, JMD: 0.27, MXN: 0.031, NIO: 0.063,
  PAB: 0.0017, PEN: 0.0063, PYG: 12.6, SRD: 0.062, TTD: 0.011, UYU: 0.07,
  VES: 0.1, XCD: 0.0046, BBD: 0.0034, BSD: 0.0017, BZD: 0.0034, GYD: 0.36,
  FJD: 0.0038, PGK: 0.0068, SBD: 0.014, VUV: 0.2, WST: 0.0046, TOP: 0.004,
};

export const FX_RATES = Object.fromEntries(
  Object.entries(FX).filter(([code]) => !code.endsWith('_ALT')),
);

export const SUPPORTED_CURRENCIES = Object.keys(FX_RATES);

export function convert(amountFcfa, currency = 'XAF') {
  const rate = FX_RATES[String(currency).toUpperCase()] ?? 1;
  const value = amountFcfa * rate;
  if (rate >= 100) return Math.round(value / 100) * 100;
  if (rate >= 1) return Math.round(value);
  return Math.round(value * 100) / 100;
}

export const formatMoney = (amount, currency = 'XAF') => (
  `${new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(amount)} ${currency}`
);

/* ------------------------------- Établissements --------------------------- */

export const TRIAL_DAYS = 7;

export function trialEndsAt(days = TRIAL_DAYS) {
  return new Date(Date.now() + days * 86400000).toISOString();
}

export function tenantOf(user) {
  const id = user?.tenantId ?? user?.tenant_id;
  if (!id) return null;
  return get('SELECT * FROM tenants WHERE id = ?', id);
}

/**
 * État d'accès d'un établissement : essai en cours, actif, expiré, suspendu.
 * `blocked` déclenche le mur d'abonnement côté API (402).
 */
export function accessState(tenant) {
  if (!tenant) return { status: 'actif', blocked: false, daysLeft: null };
  if (tenant.status === 'suspendu') return { status: 'suspendu', blocked: true, daysLeft: 0 };
  if (tenant.status === 'essai') {
    const ends = tenant.trial_ends_at ? new Date(tenant.trial_ends_at).getTime() : 0;
    const daysLeft = Math.ceil((ends - Date.now()) / 86400000);
    if (ends < Date.now()) return { status: 'essai_expire', blocked: true, daysLeft: 0 };
    return { status: 'essai', blocked: false, daysLeft: Math.max(0, daysLeft) };
  }
  if (tenant.status === 'expire') return { status: 'expire', blocked: true, daysLeft: 0 };
  if (tenant.status === 'actif' && tenant.paid_until) {
    const ends = new Date(tenant.paid_until).getTime();
    if (ends < Date.now()) return { status: 'expire', blocked: true, daysLeft: 0 };
    const daysLeft = Math.ceil((ends - Date.now()) / 86400000);
    return { status: 'actif', blocked: false, daysLeft };
  }
  return { status: 'actif', blocked: false, daysLeft: null };
}

/**
 * Accès d'un utilisateur à son établissement. À l'échéance d'un abonnement
 * (statut « expire »), l'équipe et la direction sont bloquées ; les familles
 * (rôle parent) gardent leur espace de suivi, comme demandé par la plateforme.
 * Les essais terminés et les suspensions restent bloqués pour tous.
 */
export function accessStateFor(user, tenant) {
  const state = accessState(tenant);
  if (state.status === 'expire' && user?.role === 'parent') {
    return { ...state, blocked: false, familyAccess: true };
  }
  return state;
}

export function tenantPublic(tenant) {
  if (!tenant) return null;
  const access = accessState(tenant);
  return {
    id: tenant.id,
    name: tenant.name,
    kind: tenant.kind,
    institutionType: normalizeInstitutionType(tenant.institution_type, tenant.kind),
    country: tenant.country,
    countryCode: tenant.country_code,
    currency: tenant.currency,
    email: tenant.email,
    phone: tenant.phone,
    status: tenant.status,
    plan: tenant.plan,
    seats: tenant.seats,
    trialEndsAt: tenant.trial_ends_at,
    paidUntil: tenant.paid_until ?? null,
    city: tenant.city ?? null,
    presentation: tenant.presentation ?? null,
    publicListing: Number(tenant.public_listing ?? 1) === 1,
    admissionsOpen: Number(tenant.admissions_open ?? 1) === 1,
    testFee: Number(tenant.test_fee ?? 0),
    testFeeNote: tenant.test_fee_note ?? null,
    createdAt: tenant.created_at,
    access,
  };
}

/* --------------------------------- Équipe -------------------------------- */

export const PLATFORM_ROLES = {
  owner: { label: 'Propriétaire', scope: 'Tout, y compris la facturation et l’équipe' },
  manager: { label: 'Gestionnaire', scope: 'Établissements, abonnements, équipe, campagnes' },
  support: { label: 'Support', scope: 'Assistance aux établissements, lecture des comptes' },
  finance: { label: 'Finance', scope: 'Abonnements, paiements, factures, relances' },
  marketing: { label: 'Marketing', scope: 'Newsletter, campagnes, abonnés, contenus' },
  closer: { label: 'Chargé commercial', scope: 'Prospects, essais en cours, conversions, demandes d’inscription' },
  technique: { label: 'Chargé technique', scope: 'Santé des services, journal d’audit, tickets techniques, SMS en échec' },
  conformite: { label: 'Conformité', scope: 'Contrôle des établissements et des examens nationaux, journal d’audit (lecture seule)' },
  relation_client: { label: 'Relation client', scope: 'Suivi des établissements, tickets d’assistance et rappels aux écoles' },
  centre_correction: { label: 'Centre de correction', scope: 'Saisie des moyennes des candidats aux examens nationaux' },
};

export const isPlatformStaff = (user) => Boolean(user?.platform_role);

export function requirePlatform(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Non authentifié.' });
    const role = req.user.platformRole ?? req.user.platform_role;
    if (!role) return res.status(403).json({ error: "Espace réservé à l'équipe School Net Academy." });
    if (role === 'owner') return next();
    if (roles.length && !roles.includes(role)) {
      return res.status(403).json({
        error: `Votre rôle (${PLATFORM_ROLES[role]?.label ?? role}) n'a pas accès à cette ressource.`,
      });
    }
    next();
  };
}

/* ------------------------------ Notifications ---------------------------- */

export function notify({ userId, tenantId = null, studentId = null, kind, title, body = null, link = null }) {
  if (!userId) return null;
  const id = uid('ntf');
  run(
    `INSERT INTO notifications (id, user_id, tenant_id, student_id, kind, title, body, link, read_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
    id, userId, tenantId, studentId, kind, title, body, link, now(),
  );
  // Alerte système (hors application) : asynchrone, ne bloque jamais la création de la notification.
  sendPushToUser(userId, { kind, link });
  return id;
}

/** Numéro international normalisé (Congo-Brazzaville par défaut). */
export function normalizePhone(raw) {
  const digits = String(raw ?? '').replace(/[^\d+]/g, '');
  if (!digits) return '';
  if (digits.startsWith('+')) return `+${digits.slice(1).replace(/\D/g, '')}`;
  if (digits.startsWith('00')) return `+${digits.slice(2)}`;
  if (digits.startsWith('242')) return `+${digits}`;
  if (digits.length === 9) return `+242${digits}`;
  return `+${digits}`;
}

/** URL officielle eSMS. Le remplacement local est réservé aux tests hors production. */
function esmsApiBaseUrl() {
  const official = 'https://sms.esmsafrica.io/api';
  const base = process.env.NODE_ENV === 'production'
    ? official : String(process.env.ESMS_SMS_API_BASE_URL || official);
  return base.replace(/\/+$/, '');
}

/** Construit la requête HTTP attendue par le fournisseur SMS configuré. */
function smsRequest(config, to, body, idempotencyKey = '') {
  const sender = config.sender || 'SchoolNet';
  if (config.provider === 'brevo') {
    const defaultUrl = 'https://api.brevo.com/v3/transactionalSMS/sms';
    const url = process.env.NODE_ENV === 'production'
      ? defaultUrl : String(process.env.BREVO_SMS_API_URL || defaultUrl);
    return {
      url,
      init: {
        method: 'POST',
        headers: {
          'api-key': config.apiKey,
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sender,
          recipient: String(to).replace(/^\+/, ''),
          content: body,
          type: 'transactional',
          unicodeEnabled: /[^\x00-\x7F]/.test(body),
        }),
      },
    };
  }
  if (config.provider === 'esmsafrica') {
    const headers = {
      Authorization: `Bearer ${config.apiKey}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    return {
      url: `${esmsApiBaseUrl()}/messages/send`,
      init: {
        method: 'POST',
        headers,
        body: JSON.stringify({ to, text: body, sender_id: sender }),
      },
    };
  }
  if (config.provider === 'twilio') {
    const sid = config.username;
    const url = config.url || `https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`;
    const authUsername = config.authMode === 'api_key' ? config.apiKeySid : sid;
    const authPassword = config.authMode === 'api_key' ? config.apiKeySecret : config.apiKey;
    const form = new URLSearchParams({ To: to, From: sender, Body: body });
    return {
      url,
      init: {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${authUsername}:${authPassword}`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
      },
    };
  }
  if (config.provider === 'africastalking') {
    const form = new URLSearchParams({ username: config.username, to, message: body, from: sender });
    return {
      url: config.url || 'https://api.africastalking.com/version1/messaging',
      init: {
        method: 'POST',
        headers: {
          apiKey: config.apiKey,
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
      },
    };
  }
  return {
    url: config.url,
    init: {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
      body: JSON.stringify({ to, from: sender, message: body }),
    },
  };
}

const TRANSIENT = (status) => status === 429 || status >= 500;
const OUTBOUND_MESSAGING_PAUSED_ERROR = 'Les envois SMS et WhatsApp sont suspendus par le super-administrateur.';
const FAMILY_SMS_POLICY_ERROR = 'SMS parent non envoyé : interrupteur de l’établissement désactivé ou catégorie non autorisée.';
const FAMILY_WHATSAPP_POLICY_ERROR = 'WhatsApp parent non envoyé : catégorie non autorisée pour cet établissement.';
const SMS_SUBSCRIPTION_REQUIRED_ERROR = 'SMS non envoyé : un abonnement payé et actif est requis pour cet établissement.';
const SENSITIVE_SMS_PLACEHOLDER = 'Contenu sensible masqué';
const SENSITIVE_SMS_TTL_MS = 30 * 60 * 1000;

/** Clé dérivée de la clé de session, avec domaine distinct pour cette file. */
function sensitiveSmsEncryptionKey() {
  const secret = String(process.env.SESSION_SECRET
    || (process.env.NODE_ENV === 'production' ? '' : 'school-net-academy-stateless-secret')).trim();
  if (!secret) throw new Error('SESSION_SECRET manquant.');
  return Buffer.from(hkdfSync(
    'sha256', Buffer.from(secret), Buffer.from('school-net-academy'),
    Buffer.from('sms-outbox-sensitive-v1'), 32,
  ));
}

function sensitiveSmsAad(id, tenantId) {
  return Buffer.from(JSON.stringify([String(id), tenantId == null ? null : String(tenantId)]));
}

/** Seuls les SMS différés par le téléphone de l'école sont chiffrés au repos. */
function encryptSensitiveSmsBody(body, { id, tenantId }) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', sensitiveSmsEncryptionKey(), iv);
  cipher.setAAD(sensitiveSmsAad(id, tenantId));
  const ciphertext = Buffer.concat([cipher.update(String(body), 'utf8'), cipher.final()]);
  return `v1:${iv.toString('base64url')}:${cipher.getAuthTag().toString('base64url')}:${ciphertext.toString('base64url')}`;
}

function decryptSensitiveSmsBody(envelope, { id, tenantId }) {
  const [version, ivText, tagText, ciphertextText] = String(envelope ?? '').split(':');
  if (version !== 'v1' || !ivText || !tagText || !ciphertextText) throw new Error('Enveloppe SMS invalide.');
  const decipher = createDecipheriv(
    'aes-256-gcm', sensitiveSmsEncryptionKey(), Buffer.from(ivText, 'base64url'),
  );
  decipher.setAAD(sensitiveSmsAad(id, tenantId));
  decipher.setAuthTag(Buffer.from(tagText, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextText, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}

/**
 * Les SMS envoyés pour le compte d'une école sont réservés à un abonnement
 * payé, non expiré et actif. Les messages sans établissement (tests plateforme,
 * par exemple) ne sont pas concernés. WhatsApp garde sa règle indépendante.
 */
export function hasActivePaidSubscription(tenantId) {
  if (!tenantId) return true;
  const at = new Date().toISOString();
  return Boolean(get(
    `SELECT t.id FROM tenants t
      WHERE t.id = ? AND t.status = 'actif' AND julianday(t.paid_until) > julianday(?)
        AND EXISTS (
          SELECT 1 FROM subscriptions s
           WHERE s.tenant_id = t.id AND s.status = 'paye'
             AND julianday(s.period_start) <= julianday(?)
             AND julianday(s.period_end) > julianday(?)
             AND (COALESCE(s.amount, 0) > 0 OR COALESCE(s.amount_fcfa, 0) > 0)
        )
      LIMIT 1`,
    tenantId, at, at, at,
  ));
}

function markSmsBlockedForSubscription(id) {
  run(
    `UPDATE sms_outbox SET status = 'bloque_abonnement', provider = 'subscription-gate',
       error = ?, sent_at = NULL, claimed_at = NULL, claimed_by = NULL,
       body_encrypted = NULL, sensitive_expires_at = NULL WHERE id = ?`,
    SMS_SUBSCRIPTION_REQUIRED_ERROR, id,
  );
  return {
    id, status: 'bloque_abonnement', provider: 'subscription-gate',
    error: SMS_SUBSCRIPTION_REQUIRED_ERROR, blockedBySubscription: true,
  };
}

/** Tente l'envoi auprès de la passerelle : { ok, error, simulated? }. */
async function dispatchSms(config, to, body, idempotencyKey = '') {
  const request = smsRequest(config, to, body, idempotencyKey);
  let lastError = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    if (!outboundMessagingEnabled()) {
      return { ok: false, disabled: true, error: OUTBOUND_MESSAGING_PAUSED_ERROR };
    }
    try {
      const response = await fetch(request.url, { ...request.init, signal: AbortSignal.timeout(15_000) });
      const responseText = await response.text().catch(() => '');
      let payload = null;
      try { payload = responseText ? JSON.parse(responseText) : null; } catch { /* réponse non JSON */ }

      if (response.ok) {
        if (config.provider !== 'esmsafrica') return { ok: true };
        if (!payload || typeof payload !== 'object') {
          return { ok: false, error: 'Réponse eSMS Africa illisible.' };
        }
        const result = payload.data && typeof payload.data === 'object' ? payload.data : payload;
        const providerStatus = String(result.status ?? payload.status ?? '').toLowerCase();
        if (!['queued', 'submitted'].includes(providerStatus)) {
          const reason = result.error?.message || result.error?.code || payload.error?.message
            || payload.error?.code || result.message || payload.message
            || `statut inattendu « ${providerStatus || 'absent'} »`;
          return { ok: false, error: `eSMS Africa : ${String(reason).slice(0, 160)}` };
        }
        return {
          ok: true,
          simulated: config.mode === 'sandbox' || result.environment === 'test'
            || result.livemode === false || payload.environment === 'test' || payload.livemode === false,
        };
      }

      const detail = payload?.error?.message || payload?.data?.error?.message
        || payload?.message || payload?.error?.code || responseText;
      lastError = `HTTP ${response.status} ${String(detail).slice(0, 160)}`.trim();
      if (!TRANSIENT(response.status)) return { ok: false, error: lastError };
    } catch (error) {
      lastError = String(error?.message ?? error).slice(0, 200);
    }
    if (attempt === 1) await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return { ok: false, error: lastError ?? 'Erreur inconnue' };
}

/** URL officielle Twilio. Un endpoint de test local n'est admis qu'hors production. */
function twilioMessagesUrl(accountSid) {
  const official = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`;
  const testUrl = process.env.NODE_ENV === 'production' ? '' : String(process.env.TWILIO_WHATSAPP_MESSAGES_URL || '').trim();
  return testUrl && /^https?:\/\//i.test(testUrl) ? testUrl : official;
}

/** Envoi WhatsApp Twilio avec Auth Token du compte ou API Key (SK…). */
async function dispatchWhatsApp(config, to, body) {
  const username = config.authMode === 'api_key' ? config.apiKeySid : config.accountSid;
  const password = config.authMode === 'api_key' ? config.apiKeySecret : config.authToken;
  const recipient = normalizePhone(to);
  const form = new URLSearchParams({
    To: `whatsapp:${recipient}`,
    From: config.from,
  });
  if (config.contentSid) {
    form.set('ContentSid', config.contentSid);
    form.set('ContentVariables', JSON.stringify({ 1: body }));
  } else {
    form.set('Body', body);
  }
  const request = {
    url: twilioMessagesUrl(config.accountSid),
    init: {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: form.toString(),
    },
  };

  let lastError = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    if (!outboundMessagingEnabled()) {
      return { ok: false, disabled: true, error: OUTBOUND_MESSAGING_PAUSED_ERROR };
    }
    try {
      const response = await fetch(request.url, { ...request.init, signal: AbortSignal.timeout(15_000) });
      const responseText = await response.text().catch(() => '');
      let payload = null;
      try { payload = responseText ? JSON.parse(responseText) : null; } catch { /* réponse non JSON */ }
      if (response.ok) return { ok: true, sid: payload?.sid ?? null, status: payload?.status ?? null };

      const detail = payload?.message || payload?.error_message || payload?.code || responseText;
      lastError = `HTTP ${response.status} ${String(detail).slice(0, 160)}`.trim();
      if (!TRANSIENT(response.status)) return { ok: false, error: lastError };
    } catch (error) {
      lastError = String(error?.message ?? error).slice(0, 200);
    }
    if (attempt === 1) await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return { ok: false, error: lastError ?? 'Erreur inconnue' };
}

/**
 * Vérifie la clé eSMS et la présence d'une route active vers le Congo (+242).
 * GET /api/routes est une lecture seule : aucun numéro n'est fourni et aucun
 * SMS n'est envoyé ni facturé.
 */
export async function verifySmsGateway() {
  const config = smsConfig();
  if (config.provider !== 'esmsafrica') {
    return { ok: false, provider: config.provider || null, error: 'La vérification sans envoi est disponible pour eSMS Africa.' };
  }
  if (!smsReady()) {
    return { ok: false, provider: config.provider, error: 'Renseignez une clé eSMS test ou live valide et un expéditeur alphanumérique.' };
  }

  try {
    const response = await fetch(`${esmsApiBaseUrl()}/routes`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${config.apiKey}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });
    const responseText = await response.text().catch(() => '');
    let payload = null;
    try { payload = responseText ? JSON.parse(responseText) : null; } catch { /* réponse non JSON */ }
    if (!response.ok) {
      const detail = payload?.error?.message || payload?.message || payload?.error?.code || responseText;
      return {
        ok: false,
        provider: config.provider,
        mode: config.mode,
        noSmsSent: true,
        error: `HTTP ${response.status} ${String(detail).slice(0, 160)}`.trim(),
      };
    }

    const routePayload = payload?.data && !Array.isArray(payload.data) ? payload.data : payload;
    const routes = Array.isArray(payload) ? payload
      : Array.isArray(routePayload?.routes) ? routePayload.routes
        : Array.isArray(routePayload?.items) ? routePayload.items
          : Array.isArray(routePayload?.data) ? routePayload.data : null;
    if (!routes) {
      return { ok: false, provider: config.provider, mode: config.mode, noSmsSent: true, error: 'La liste des routes eSMS est illisible.' };
    }
    const congo = routes.find((route) => {
      const dialCode = route?.dial_code ?? route?.dialing_code ?? route?.country_dial_code ?? route?.calling_code;
      const countryCode = String(route?.country_code ?? route?.iso2 ?? route?.iso_code ?? '').toUpperCase();
      const routeCode = String(route?.code ?? route?.route_code ?? '').toUpperCase();
      const countryName = String(route?.country_name ?? route?.name ?? route?.country ?? '').toLowerCase();
      return String(dialCode ?? '').replace(/^\+/, '') === '242'
        || ['CG', 'COG'].includes(countryCode)
        || ['ESMS_CG', 'ESMS_COG'].includes(routeCode)
        || (countryName.includes('congo') && !/democratic|drc|kinshasa|république démocratique/.test(countryName));
    });
    return {
      ok: true,
      provider: config.provider,
      mode: config.mode,
      noSmsSent: true,
      country: 'CG',
      dialCode: '242',
      routeAvailable: Boolean(congo),
      routeCode: congo?.code ?? congo?.route_code ?? null,
      countryName: congo?.country_name ?? congo?.name ?? 'Congo-Brazzaville',
      currency: congo?.currency ?? null,
      pricePerSegment: congo?.price_per_segment ?? null,
    };
  } catch (error) {
    return {
      ok: false,
      provider: config.provider,
      mode: config.mode,
      noSmsSent: true,
      error: `Connexion eSMS Africa impossible : ${String(error?.message ?? error).slice(0, 160)}`,
    };
  }
}

/**
 * SMS d'un établissement : l'envoi réel exige son abonnement payé et actif.
 * Les messages de la plateforme (facturation/renouvellement) passent par une
 * fonction distincte : ils sont financés par la plateforme, pas par le tenant.
 */
export async function sendSms(options) {
  return sendSmsWithScope(options, 'tenant');
}

function parentContactMatches(tenantId, phone) {
  if (!tenantId || !phone) return false;
  const candidate = normalizePhone(phone);
  if (!candidate) return false;
  const contacts = all(`SELECT phone FROM users
      WHERE tenant_id = ? AND role = 'parent' AND phone IS NOT NULL AND trim(phone) <> ''
    UNION
    SELECT guardian_phone AS phone FROM students
      WHERE COALESCE(school_id, tenant_id) = ? AND guardian_phone IS NOT NULL AND trim(guardian_phone) <> ''`,
  tenantId, tenantId);
  return contacts.some((entry) => normalizePhone(entry.phone) === candidate);
}

function isParentSmsOutboxRow(row) {
  if (row?.recipient_type === 'parent') return true;
  if (['staff', 'student'].includes(row?.recipient_type)) return false;
  return parentContactMatches(row?.tenant_id ?? row?.tenantId ?? null, row?.to_number ?? row?.to ?? null);
}

/** Les pointages explicitement forcés par notifyAttendance ignorent l'opt-out des SMS ordinaires. */
function familySmsPolicyDisabled(kind, tenantId) {
  return kind !== 'presence' && !familySmsEnabled(kind, tenantId);
}

/** Envoi plateforme réservé aux routes internes d'administration. */
export async function sendPlatformSms(options) {
  return sendSmsWithScope(options, 'platform');
}

async function sendSmsWithScope({
  tenantId = null, to, body, sensitive = false, recipientType = 'other', notificationKind = null,
}, scope) {
  if (!to || !body) return null;
  const id = uid('sms');
  const createdAt = now();
  const target = normalizePhone(to);
  const messageBody = String(body);
  const recordedBody = sensitive ? SENSITIVE_SMS_PLACEHOLDER : messageBody;
  const sensitiveFlag = sensitive ? 1 : 0;
  const config = smsConfig();
  const inferredParent = scope === 'tenant' && recipientType === 'other' && !sensitive
    && parentContactMatches(tenantId, to);
  const effectiveRecipientType = inferredParent ? 'parent' : recipientType;
  const familyPolicyBlocked = scope === 'tenant' && effectiveRecipientType === 'parent' && !sensitive
    && familySmsPolicyDisabled(notificationKind, tenantId);
  const outboxMetadata = 'recipient_type, notification_kind';
  const metadataValues = [effectiveRecipientType, notificationKind];

  if (!outboundMessagingEnabled()) {
    run(
      `INSERT INTO sms_outbox (id, tenant_id, to_number, body, sensitive, status, provider, error, created_at, sent_at,
                               ${outboxMetadata})
       VALUES (?, ?, ?, ?, ?, 'simule', 'messaging-paused', ?, ?, NULL, ?, ?)`,
      id, tenantId, target || String(to), recordedBody, sensitiveFlag, OUTBOUND_MESSAGING_PAUSED_ERROR, createdAt, ...metadataValues,
    );
    return { id, status: 'simule', provider: 'messaging-paused', error: OUTBOUND_MESSAGING_PAUSED_ERROR, disabled: true };
  }

  const tenantPlan = scope === 'tenant' && tenantId
    ? get('SELECT plan FROM tenants WHERE id = ?', tenantId)?.plan
    : null;
  if (tenantPlan && offerChannelRemoved(tenantPlan, 'sms')) {
    const error = 'Les SMS ne sont pas inclus dans l’offre de cet établissement.';
    run(
      `INSERT INTO sms_outbox (id, tenant_id, to_number, body, sensitive, status, provider, error, created_at, sent_at,
                               ${outboxMetadata})
       VALUES (?, ?, ?, ?, ?, 'simule', 'offer-policy', ?, ?, NULL, ?, ?)`,
      id, tenantId, target || String(to), recordedBody, sensitiveFlag, error, createdAt, ...metadataValues,
    );
    return { id, status: 'simule', provider: 'offer-policy', error, disabled: true };
  }

  if (scope === 'tenant' && tenantId && !tenantFeatureEnabled(tenantId, 'sms')) {
    const error = 'Les SMS sont désactivés par le contrôle de la super-administration pour cet établissement.';
    run(
      `INSERT INTO sms_outbox (id, tenant_id, to_number, body, sensitive, status, provider, error, created_at, sent_at,
                               ${outboxMetadata})
       VALUES (?, ?, ?, ?, ?, 'simule', 'school-policy', ?, ?, NULL, ?, ?)`,
      id, tenantId, target || String(to), recordedBody, sensitiveFlag, error, createdAt, ...metadataValues,
    );
    return { id, status: 'simule', provider: 'school-policy', error, disabled: true };
  }

  if (scope === 'tenant' && !hasActivePaidSubscription(tenantId)) {
    run(
      `INSERT INTO sms_outbox (id, tenant_id, to_number, body, sensitive, status, provider, error, created_at, sent_at,
                               ${outboxMetadata})
       VALUES (?, ?, ?, ?, ?, 'bloque_abonnement', 'subscription-gate', ?, ?, NULL, ?, ?)`,
      id, tenantId, target || String(to), recordedBody, sensitiveFlag, SMS_SUBSCRIPTION_REQUIRED_ERROR, createdAt, ...metadataValues,
    );
    return {
      id, status: 'bloque_abonnement', provider: 'subscription-gate',
      error: SMS_SUBSCRIPTION_REQUIRED_ERROR, blockedBySubscription: true,
    };
  }

  if (familyPolicyBlocked) {
    run(
      `INSERT INTO sms_outbox (id, tenant_id, to_number, body, sensitive, status, provider, error, created_at, sent_at,
                               ${outboxMetadata})
       VALUES (?, ?, ?, ?, ?, 'simule', 'school-policy', ?, ?, NULL, ?, ?)`,
      id, tenantId, target || String(to), recordedBody, sensitiveFlag, FAMILY_SMS_POLICY_ERROR, createdAt, ...metadataValues,
    );
    return { id, status: 'simule', provider: 'school-policy', error: FAMILY_SMS_POLICY_ERROR, disabled: true };
  }

  if (!smsReady()) {
    const error = sensitive ? 'Aucune passerelle SMS configurée : aucun identifiant n’a été envoyé par SMS.' : null;
    run(
      `INSERT INTO sms_outbox (id, tenant_id, to_number, body, sensitive, status, provider, error, created_at, sent_at,
                               ${outboxMetadata})
       VALUES (?, ?, ?, ?, ?, 'simule', 'journal', ?, ?, NULL, ?, ?)`,
      id, tenantId, target || String(to), recordedBody, sensitiveFlag, error, createdAt, ...metadataValues,
    );
    return { id, status: 'simule', provider: 'journal', error };
  }

  /*
   * Passerelle « téléphone de l'école » : le message attend que le téléphone
   * vienne le chercher. Les identifiants ne sont jamais écrits en clair dans
   * la base; la charge utile est chiffrée et expire après trente minutes.
   */
  if (config.provider === 'device') {
    let encryptedBody = null;
    if (sensitive) {
      try {
        encryptedBody = encryptSensitiveSmsBody(messageBody, { id, tenantId });
      } catch {
        const error = 'Impossible de sécuriser ce SMS pour la passerelle téléphone. Réinitialisez les identifiants après vérification de SESSION_SECRET.';
        run(
          `INSERT INTO sms_outbox (id, tenant_id, to_number, body, sensitive, status, provider, error, created_at, sent_at,
                                   ${outboxMetadata})
           VALUES (?, ?, ?, ?, 1, 'echec', 'device', ?, ?, NULL, ?, ?)`,
          id, tenantId, target || String(to), recordedBody, error, createdAt, ...metadataValues,
        );
        return { id, status: 'echec', provider: 'device', error };
      }
    }
    const expiresAt = sensitive ? new Date(Date.now() + SENSITIVE_SMS_TTL_MS).toISOString() : null;
    run(
      `INSERT INTO sms_outbox (id, tenant_id, to_number, body, sensitive, body_encrypted, sensitive_expires_at,
                               status, provider, error, created_at, sent_at, ${outboxMetadata})
       VALUES (?, ?, ?, ?, ?, ?, ?, 'en_attente', 'device', NULL, ?, NULL, ?, ?)`,
      id, tenantId, target || String(to), recordedBody, sensitiveFlag, encryptedBody, expiresAt, createdAt, ...metadataValues,
    );
    return { id, status: 'en_attente', provider: 'device' };
  }

  const result = await dispatchSms(config, target, messageBody, id);
  const status = result.ok ? (result.simulated ? 'simule' : 'envoye') : 'echec';
  // Les réponses des fournisseurs sont non fiables et peuvent parfois reprendre
  // le contenu envoyé : ne jamais stocker leur texte avec des identifiants.
  const error = sensitive && result.error
    ? 'Échec de livraison du SMS confidentiel. Réinitialisez l’accès avant toute nouvelle tentative.'
    : result.error;
  run(
    `INSERT INTO sms_outbox (id, tenant_id, to_number, body, sensitive, status, provider, error, created_at, sent_at,
                             ${outboxMetadata})
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, tenantId, target, recordedBody, sensitiveFlag, status, config.provider,
    error ?? null, createdAt, status === 'envoye' ? now() : null, ...metadataValues,
  );
  return { id, status, provider: config.provider, error: error ?? null, simulated: result.simulated === true };
}

/** Envoie ou journalise un message WhatsApp via la configuration globale Twilio. */
export async function sendWhatsApp({
  tenantId = null, to, body, recipientType = 'other', notificationKind = null,
}) {
  if (!to || !body) return null;
  const id = uid('wa');
  const createdAt = now();
  const target = normalizePhone(to);
  const inferredParent = recipientType === 'other' && parentContactMatches(tenantId, to);
  const effectiveRecipientType = inferredParent ? 'parent' : recipientType;
  const familyPolicyBlocked = effectiveRecipientType === 'parent'
    && !channelEnabled(notificationKind, 'whatsapp', tenantId);
  const metadata = 'recipient_type, notification_kind';
  const metadataValues = [effectiveRecipientType, notificationKind];
  const recordBlocked = (provider, error) => run(
    `INSERT INTO sms_outbox (id, tenant_id, to_number, body, status, provider, error, created_at, sent_at, ${metadata})
     VALUES (?, ?, ?, ?, 'simule', ?, ?, ?, NULL, ?, ?)`,
    id, tenantId, target || String(to), body, provider, error, createdAt, ...metadataValues,
  );

  if (familyPolicyBlocked) {
    recordBlocked('school-whatsapp-policy', FAMILY_WHATSAPP_POLICY_ERROR);
    return { id, status: 'simule', provider: 'school-whatsapp-policy', error: FAMILY_WHATSAPP_POLICY_ERROR, disabled: true };
  }
  if (!outboundMessagingEnabled()) {
    recordBlocked('twilio-whatsapp', OUTBOUND_MESSAGING_PAUSED_ERROR);
    return { id, status: 'simule', provider: 'twilio-whatsapp', error: OUTBOUND_MESSAGING_PAUSED_ERROR, disabled: true };
  }

  const outboxMetadata = 'recipient_type, notification_kind';
  if (!whatsappReady()) {
    run(
      `INSERT INTO sms_outbox (id, tenant_id, to_number, body, status, provider, error, created_at, sent_at, ${outboxMetadata})
       VALUES (?, ?, ?, ?, 'simule', 'twilio-whatsapp', NULL, ?, NULL, ?, ?)`,
      id, tenantId, target || String(to), body, createdAt, ...metadataValues,
    );
    return { id, status: 'simule', provider: 'twilio-whatsapp', simulated: true };
  }

  const result = await dispatchWhatsApp(whatsappConfig(), target, body);
  const status = result.ok ? 'envoye' : 'echec';
  run(
    `INSERT INTO sms_outbox (id, tenant_id, to_number, body, status, provider, error, created_at, sent_at, ${outboxMetadata})
     VALUES (?, ?, ?, ?, ?, 'twilio-whatsapp', ?, ?, ?, ?, ?)`,
    id, tenantId, target, body, status, result.ok ? null : result.error,
    createdAt, status === 'envoye' ? now() : null, ...metadataValues,
  );
  return { id, status, provider: 'twilio-whatsapp', error: result.error, sid: result.sid ?? null };
}

/** Relance un SMS déjà journalisé (échec ou simulation), sur la même ligne. */
export async function resendSms(row) {
  if (!row) return null;
  const whatsappOutbox = ['twilio-whatsapp', 'school-whatsapp-policy'].includes(row.provider);
  const tenantId = row.tenant_id ?? row.tenantId ?? null;
  if (Number(row.sensitive) === 1 || row.body_encrypted) {
    return {
      id: row.id, status: 'echec', provider: row.provider,
      error: 'Le contenu confidentiel n’est pas conservé pour une relance. Réinitialisez les identifiants afin d’en générer et transmettre de nouveaux.',
      sensitive: true,
    };
  }
  if (!outboundMessagingEnabled()) {
    return { id: row.id, status: row.status, provider: row.provider, error: OUTBOUND_MESSAGING_PAUSED_ERROR, disabled: true };
  }
  if (row.status === 'bloque_abonnement') {
    return { id: row.id, status: row.status, provider: row.provider, error: row.error ?? SMS_SUBSCRIPTION_REQUIRED_ERROR, blockedBySubscription: true };
  }
  if (!whatsappOutbox && !hasActivePaidSubscription(tenantId)) {
    return markSmsBlockedForSubscription(row.id);
  }
  if (!whatsappOutbox && isParentSmsOutboxRow(row)
      && familySmsPolicyDisabled(row.notification_kind, tenantId)) {
    return {
      id: row.id, status: row.status, provider: 'school-policy',
      error: FAMILY_SMS_POLICY_ERROR, disabled: true,
    };
  }
  if (whatsappOutbox && isParentSmsOutboxRow(row)
      && !channelEnabled(row.notification_kind, 'whatsapp', tenantId)) {
    return {
      id: row.id, status: row.status, provider: 'school-whatsapp-policy',
      error: FAMILY_WHATSAPP_POLICY_ERROR, disabled: true,
    };
  }
  if (whatsappOutbox) {
    if (!whatsappReady()) {
      run("UPDATE sms_outbox SET status = 'simule', provider = 'twilio-whatsapp', error = 'Aucune passerelle WhatsApp configurée.' WHERE id = ?", row.id);
      return { id: row.id, status: 'simule', provider: 'twilio-whatsapp' };
    }
    const config = whatsappConfig();
    const result = await dispatchWhatsApp(config, normalizePhone(row.to_number) || row.to_number, row.body);
    const status = result.ok ? 'envoye' : 'echec';
    run(
      "UPDATE sms_outbox SET status = ?, provider = 'twilio-whatsapp', error = ?, sent_at = ? WHERE id = ?",
      status, result.ok ? null : result.error, status === 'envoye' ? now() : null, row.id,
    );
    return { id: row.id, status, provider: 'twilio-whatsapp', error: result.error };
  }
  if (!smsReady()) {
    run("UPDATE sms_outbox SET status = 'simule', error = 'Aucune passerelle configurée.' WHERE id = ?", row.id);
    return { id: row.id, status: 'simule' };
  }
  const config = smsConfig();
  if (config.provider === 'device') {
    // Remise en file : le téléphone la reprendra au prochain passage.
    run(
      `UPDATE sms_outbox SET status = 'en_attente', provider = 'device', error = NULL,
              sent_at = NULL, claimed_at = NULL, claimed_by = NULL WHERE id = ?`,
      row.id,
    );
    return { id: row.id, status: 'en_attente', provider: 'device' };
  }
  // Une relance explicite est une nouvelle intention d'envoi. Les reprises
  // réseau internes à dispatchSms gardent, elles, la même clé d'idempotence.
  const result = await dispatchSms(
    config,
    normalizePhone(row.to_number) || row.to_number,
    row.body,
    `${row.id}-retry-${Date.now()}`,
  );
  const status = result.ok ? (result.simulated ? 'simule' : 'envoye') : 'echec';
  run(
    "UPDATE sms_outbox SET status = ?, provider = ?, error = ?, sent_at = ? WHERE id = ?",
    status, config.provider, result.ok ? null : result.error,
    status === 'envoye' ? now() : null, row.id,
  );
  return { id: row.id, status, error: result.error, simulated: result.simulated === true };
}

/* ------------------- Passerelle SMS « téléphone de l'école » ---------------- */

/** Un message réservé par un téléphone qui ne répond plus repart en file. */
const CLAIM_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * Retire jusqu'à `limit` messages en attente pour un téléphone donné.
 *
 * Le téléphone n'a pas besoin d'adresse publique : c'est lui qui appelle cette
 * fonction (via l'API), envoie les SMS par sa carte SIM, puis confirme. Aucun
 * abonnement, aucun agrégateur, aucun coût au-delà du forfait SMS de l'école.
 */
export function claimSms({ limit = 10, device = 'téléphone' } = {}) {
  if (!outboundMessagingEnabled()) return [];
  const stale = new Date(Date.now() - CLAIM_TIMEOUT_MS).toISOString();
  run(
    `UPDATE sms_outbox SET status = 'en_attente', claimed_at = NULL, claimed_by = NULL
      WHERE status = 'envoi' AND (claimed_at IS NULL OR claimed_at < ?)`,
    stale,
  );
  const expiredAt = now();
  run(
    `UPDATE sms_outbox SET status = 'echec', error = ?, body_encrypted = NULL,
       sensitive_expires_at = NULL, claimed_at = NULL, claimed_by = NULL
      WHERE provider = 'device' AND sensitive = 1 AND status IN ('en_attente', 'envoi')
        AND sensitive_expires_at IS NOT NULL AND sensitive_expires_at <= ?`,
    'SMS confidentiel expiré sans remise à la passerelle. Réinitialisez les identifiants.', expiredAt,
  );
  const rows = all(
    `SELECT id, tenant_id, to_number, body, sensitive, body_encrypted, created_at,
            recipient_type, notification_kind
       FROM sms_outbox WHERE status = 'en_attente' AND provider = 'device'
      ORDER BY created_at LIMIT ?`,
    Math.max(1, Math.min(50, Number(limit) || 10)),
  );
  const claimedAt = now();
  const messages = [];
  for (const row of rows) {
    if (isParentSmsOutboxRow(row) && Number(row.sensitive) !== 1
        && familySmsPolicyDisabled(row.notification_kind, row.tenant_id)) {
      run(
        `UPDATE sms_outbox SET status = 'simule', provider = 'school-policy', error = ?, sent_at = NULL,
            claimed_at = NULL, claimed_by = NULL WHERE id = ? AND status = 'en_attente'`,
        FAMILY_SMS_POLICY_ERROR, row.id,
      );
      continue;
    }
    if (!hasActivePaidSubscription(row.tenant_id)) {
      markSmsBlockedForSubscription(row.id);
      continue;
    }
    const claimed = run(
      "UPDATE sms_outbox SET status = 'envoi', claimed_at = ?, claimed_by = ? WHERE id = ? AND status = 'en_attente'",
      claimedAt, String(device).slice(0, 60), row.id,
    );
    if (Number(claimed?.changes ?? 0) <= 0) continue;
    let body = row.body;
    if (Number(row.sensitive) === 1) {
      try {
        if (!row.body_encrypted) throw new Error('Charge utile absente.');
        body = decryptSensitiveSmsBody(row.body_encrypted, { id: row.id, tenantId: row.tenant_id });
      } catch {
        run(
          `UPDATE sms_outbox SET status = 'echec', error = ?, body_encrypted = NULL,
             sensitive_expires_at = NULL, claimed_at = NULL, claimed_by = NULL WHERE id = ?`,
          'SMS confidentiel illisible; aucun contenu n’a été remis. Réinitialisez les identifiants.', row.id,
        );
        continue;
      }
    }
    messages.push({ id: row.id, to: row.to_number, body, createdAt: row.created_at });
  }
  return messages;
}

/** Confirmation d'envoi par le téléphone. */
export function ackSms(id, { status, error = null } = {}) {
  const row = get('SELECT id, sensitive FROM sms_outbox WHERE id = ?', id);
  if (!row) return null;
  const sent = status === 'envoye';
  const deliveryError = sent ? null : Number(row.sensitive) === 1
    ? 'Le téléphone n’a pas confirmé la remise du SMS confidentiel. Réinitialisez les identifiants.'
    : String(error ?? 'refusé par le téléphone').slice(0, 300);
  run(
    `UPDATE sms_outbox SET status = ?, error = ?, sent_at = ?, body_encrypted = NULL,
       sensitive_expires_at = NULL, claimed_at = NULL, claimed_by = NULL WHERE id = ?`,
    sent ? 'envoye' : 'echec', deliveryError,
    sent ? now() : null, id,
  );
  return { id, status: sent ? 'envoye' : 'echec' };
}

/** État de la passerelle pour la console (file, dernier contact). */
export function smsGatewayState() {
  const counts = get(
    `SELECT SUM(CASE WHEN status = 'en_attente' AND provider = 'device' THEN 1 ELSE 0 END) AS attente,
            SUM(CASE WHEN status = 'envoi' THEN 1 ELSE 0 END) AS envoi,
            SUM(CASE WHEN status = 'envoye' THEN 1 ELSE 0 END) AS envoyes,
            SUM(CASE WHEN status = 'echec' THEN 1 ELSE 0 END) AS echecs
       FROM sms_outbox`,
  ) ?? {};
  return {
    waiting: Number(counts.attente ?? 0),
    sending: Number(counts.envoi ?? 0),
    sent: Number(counts.envoyes ?? 0),
    failed: Number(counts.echecs ?? 0),
  };
}

/**
 * Téléphone du tuteur quand la fiche élève n'en porte pas : on prend celui du
 * compte parent rattaché. Sans ce repli, un parent joignable par e-mail ne
 * recevait jamais de SMS.
 */
function guardianAccountPhone(userIds = []) {
  for (const userId of userIds.slice(0, 3)) {
    const row = get('SELECT phone FROM users WHERE id = ? AND phone IS NOT NULL AND phone <> \'\'', userId);
    if (row?.phone) return String(row.phone);
  }
  return null;
}

/**
 * Texte de SMS par défaut, à partir du titre de l'événement.
 *
 * Contraintes d'un vrai SMS : 160 caractères pour un seul message facturé,
 * pas de HTML, et les caractères typographiques (’, —) sont remplacés par
 * des équivalents ASCII que tous les téléphones affichent.
 */
export function defaultSmsText(title, body = '') {
  const clean = (value) => String(value ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const head = clean(title);
  const tail = clean(body);
  let text = `SchoolNet : ${head}`;
  if (tail && tail !== head) text += ` - ${tail.slice(0, 60)}`;
  return text.length > 160 ? `${text.slice(0, 157)}...` : text;
}

/**
 * Prévient les tuteurs d'un élève — notification dans l'application, SMS et
 * **e-mail aux adresses connues** (fiche élève et compte parent rattaché).
 *
 * Toute action de l'école concernant un élève passe par ici : c'est le point
 * unique qui garantit qu'un parent est prévenu par e-mail, même s'il n'a pas
 * encore de compte sur la plateforme.
 */
export async function notifyGuardian(studentId, {
  kind, title, body, sms, smsKind = null, link = '/app/mes-enfants', receipt = null,
  includeStudent = false, studentAccountOnly = false,
  // Dunning notices use a fixed policy: manual = e-mail + SMS, scheduled = e-mail only.
  // Other notification callers continue to follow each school's channel preferences.
  channels = null, inApp = true, returnDelivery = false,
}) {
  const student = get(
    `SELECT s.id, s.first_name AS firstName, s.last_name AS lastName, s.student_email AS studentEmail,
            s.student_type AS studentType, s.guardian_phone AS guardianPhone,
            s.guardian_email AS guardianEmail, s.guardian_name AS guardianName,
            s.guardian_user_id AS guardianUserId, s.matricule AS matricule, s.class_id AS classId,
            COALESCE(s.school_id, s.tenant_id) AS tenantId,
            t.name AS tenantName, t.currency AS currency,
            c.name AS className
       FROM students s
       LEFT JOIN tenants t ON t.id = COALESCE(s.school_id, s.tenant_id)
       LEFT JOIN classes c ON c.id = s.class_id
      WHERE s.id = ?`,
    studentId,
  );
  if (!student) return returnDelivery ? { student: null, email: [], sms: [] } : undefined;

  // Destinataires famille : compte parent explicitement lié ou adresse du tuteur.
  const recipients = new Map();
  const emails = new Map(); // clé = adresse en minuscules
  const addEmail = (value, name = null, recipientType = 'parent', hasParentAccount = false) => {
    const address = String(value ?? '').trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) return;
    const key = address.toLowerCase();
    if (!emails.has(key)) emails.set(key, { address, name, recipientType, hasParentAccount: Boolean(hasParentAccount) });
    else if (hasParentAccount) emails.get(key).hasParentAccount = true;
  };
  const addParent = (user) => {
    if (!user) return;
    recipients.set(user.id, 'parent');
    addEmail(user.email, user.name, 'parent', true);
  };

  if (student.guardianUserId) {
    const owner = get("SELECT id, email, name FROM users WHERE id = ? AND role = 'parent' AND tenant_id = ?", student.guardianUserId, student.tenantId);
    addParent(owner);
  }
  if (student.guardianEmail) {
    addEmail(student.guardianEmail, student.guardianName, 'parent');
    const linked = all(
      "SELECT id, email, name FROM users WHERE role = 'parent' AND tenant_id = ? AND lower(email) = lower(?)",
      student.tenantId, student.guardianEmail,
    );
    linked.forEach(addParent);
  }
  // Les étudiants inscrits en université/institut/centre de formation reçoivent
  // eux aussi les paiements, les relances et les notifications adressées à leur
  // dossier; la famille conserve sa propre notification.
  const shouldNotifyStudent = (kind === 'paiement' || kind === 'relance' || includeStudent)
    && student.studentType === 'etudiant';
  const studentAccount = shouldNotifyStudent
    ? get(`SELECT u.id, u.email, u.name, u.phone FROM student_accounts a
        JOIN users u ON u.id = a.user_id AND u.role = 'student' AND u.status = 'actif'
          AND u.tenant_id = a.school_id
       WHERE a.student_id = ? AND a.school_id = ?`, student.id, student.tenantId)
    : null;
  if (shouldNotifyStudent) {
    if (studentAccount) recipients.set(studentAccount.id, 'student');
    const studentEmail = studentAccountOnly ? studentAccount?.email : (studentAccount?.email || student.studentEmail);
    addEmail(studentEmail, studentAccount?.name || `${student.firstName} ${student.lastName}`, 'student');
  }

  // Ne jamais deviner la famille à partir du seul parent de l'établissement.
  if (inApp) {
    recipients.forEach((recipientType, userId) => {
      try {
        notify({
          userId, tenantId: student.tenantId ?? null, studentId, kind, title, body,
          link: recipientType === 'student' ? '/espace-etudiant' : link,
        });
      } catch { /* la boîte in-app ne doit jamais bloquer l'action métier */ }
    });
  }

  // En usage normal, les canaux suivent les préférences de l'établissement.
  // Une liste `channels` n'est fournie que pour les politiques métier explicites.
  const isAllowed = (channel) => Array.isArray(channels)
    ? channels.includes(channel)
    : channelEnabled(kind, channel, student.tenantId ?? null);
  const smsAllowed = isAllowed('sms');
  const whatsappAllowed = isAllowed('whatsapp');
  const emailAllowed = true;

  const smsBody = String(sms ?? '').trim() || defaultSmsText(title, body);
  const phoneCandidates = [{
    value: student.guardianPhone || guardianAccountPhone(
      [...recipients].filter(([, recipientType]) => recipientType === 'parent').map(([userId]) => userId),
    ),
    recipientType: 'parent',
  }];
  if (shouldNotifyStudent) phoneCandidates.push({ value: studentAccount?.phone, recipientType: 'student' });
  const phones = new Map();
  for (const candidate of phoneCandidates) {
    const value = String(candidate.value ?? '').trim();
    if (!value) continue;
    const key = normalizePhone(value) || value;
    if (!phones.has(key)) phones.set(key, { phone: value, recipientType: candidate.recipientType });
  }
  const smsResults = [];
  if (smsBody && (smsAllowed || whatsappAllowed)) {
    const sends = [];
    for (const { phone, recipientType } of phones.values()) {
      if (smsAllowed) sends.push(sendSms({
        tenantId: student.tenantId ?? null, to: phone, body: smsBody,
        recipientType, notificationKind: recipientType === 'parent' ? (smsKind ?? kind) : null,
      })
        .then((result) => ({ channel: 'sms', ...result }))
        .catch((error) => ({ channel: 'sms', status: 'echec', error: String(error?.message ?? error).slice(0, 300) })));
      if (whatsappAllowed) sends.push(sendWhatsApp({
        tenantId: student.tenantId ?? null, to: phone, body: smsBody,
        recipientType, notificationKind: recipientType === 'parent' ? (smsKind ?? kind) : null,
      })
        .then((result) => ({ channel: 'whatsapp', ...result }))
        .catch((error) => ({ channel: 'whatsapp', status: 'echec', error: String(error?.message ?? error).slice(0, 300) })));
    }
    smsResults.push(...await Promise.all(sends));
  }

  const emailResults = [];
  if (emailAllowed) {
    const studentLabel = student.studentType === 'etudiant' ? 'Étudiant' : 'Élève';
    const receiptBlocks = receipt?.number ? [
      { text: `Reçu officiel — code-barres Code 128 : ${receipt.number}` },
      ...(receipt.invoiceReference ? [{ text: `Facture : ${receipt.invoiceReference}` }] : []),
      ...(receipt.amount ? [{ text: `Montant imputé aux frais scolaires : ${receipt.amount}` }] : []),
      ...(receipt.fee ? [{ text: `Frais de paiement : ${receipt.fee}` }] : []),
      ...(receipt.total ? [{ text: `Total débité : ${receipt.total}` }] : []),
      ...(receipt.method ? [{ text: `Moyen de paiement : ${receipt.method}` }] : []),
      ...(receipt.paidAt ? [{ text: `Confirmation : ${receipt.paidAt}` }] : []),
      { text: 'Le reçu imprimable avec son QR de vérification est disponible dans votre espace parent.' },
    ] : [];
    const appBase = publicAppUrl();
    const parentPath = typeof link === 'string' && link.startsWith('/') && !link.startsWith('//')
      ? link : '/app/mes-enfants';
    emailResults.push(...await Promise.all([...emails.values()].slice(0, 3).map((entry) => {
      const parentLoginNotice = kind === 'inscription' && entry.recipientType === 'parent' && entry.hasParentAccount
        ? [
          { text: `Identifiant de connexion : ${entry.address}.` },
          { text: 'Si vous venez de recevoir un accès, utilisez le mot de passe provisoire de l’e-mail de bienvenue; sinon, gardez votre mot de passe habituel. Cette inscription ne réinitialise aucun mot de passe.' },
        ]
        : [];
      return sendMail({
      to: entry.address,
      tenantId: student.tenantId ?? null, studentId,
      kind,
      subject: title,
      html: renderEmail({
        title,
        preheader: body ?? title,
        intro: `Bonjour ${entry.name || student.guardianName || 'cher parent'},`,
        blocks: [
          { text: body ?? title },
          ...parentLoginNotice,
          { text: `${studentLabel} : ${student.firstName} ${student.lastName}${student.className ? ` — ${student.className}` : ''}` },
          student.tenantName ? { text: `Établissement : ${student.tenantName}` } : { text: '' },
          ...receiptBlocks,
        ].filter((block) => block.text),
        cta: {
          label: entry.recipientType === 'student' ? 'Ouvrir mon espace étudiant' : receipt?.number ? 'Voir et imprimer mon reçu' : 'Ouvrir mon espace parent',
          url: `${appBase}${entry.recipientType === 'student' ? '/espace-etudiant' : parentPath}`,
        },
        footnote: entry.recipientType === 'student'
          ? 'Vous recevez cet e-mail en tant qu’étudiant inscrit dans l’établissement.'
          : 'Vous recevez cet e-mail en tant que tuteur enregistré auprès de l’établissement.',
      }),
    }).then((result) => ({ ...result, to: entry.address, recipientType: entry.recipientType }))
      .catch((error) => ({ status: 'echec', error: String(error?.message ?? error).slice(0, 300), to: entry.address, recipientType: entry.recipientType }));
    })));
  }
  if (returnDelivery) return { student, email: emailResults, sms: smsResults };
  return student;
}

/**
 * Retire les comptes d'équipe de démonstration d'une base de production
 * (les données créées par le propriétaire ne sont jamais touchées).
 */
export function pruneDemoStaff() {
  if (!process.env.VERCEL || process.env.SEED_DEMO_STAFF === '1') return [];
  const emails = [
    'superadmin@schoolnet.academy', 'gestion@schoolnet.academy', 'support@schoolnet.academy',
    'finance@schoolnet.academy', 'marketing@schoolnet.academy', 'closer@schoolnet.academy',
  ];
  const removed = [];
  for (const email of emails) {
    const row = get('SELECT id FROM users WHERE lower(email) = ? AND platform_role IS NOT NULL', email);
    if (!row) continue;
    run('DELETE FROM notifications WHERE user_id = ?', row.id);
    run('DELETE FROM impersonation_tokens WHERE user_id = ?', row.id);
    run('DELETE FROM users WHERE id = ?', row.id);
    removed.push(email);
  }
  return removed;
}

/**
 * Adresses du super administrateur.
 * `SUPERADMIN_EMAIL` reste l'adresse principale ; `SUPERADMIN_EMAIL_ALIASES`
 * accepte une liste (virgules) pour les variantes d'écriture d'une même boîte
 * (par exemple « info » / « inf »), afin qu'une faute de frappe ne bloque pas
 * l'accès à la plateforme.
 */
export function superAdminEmails() {
  const list = [process.env.SUPERADMIN_EMAIL, ...String(process.env.SUPERADMIN_EMAIL_ALIASES || '').split(/[,;\s]+/)]
    .map((email) => String(email || '').trim().toLowerCase())
    .filter(Boolean);
  return [...new Set(list)];
}

/** Compte super administrateur réel, créé/à jour depuis les variables d'environnement. */
export function ensureSuperAdmin(emailOverride, idOverride) {
  const email = String(emailOverride || process.env.SUPERADMIN_EMAIL || '').trim().toLowerCase();
  const password = process.env.SUPERADMIN_PASSWORD || '';
  const name = process.env.SUPERADMIN_NAME || 'Super administrateur';
  if (!email || !password) return null;

  const ts = now();
  const existing = get('SELECT * FROM users WHERE lower(email) = ?', email);
  if (existing) {
    if (existing.platform_role !== 'owner') {
      run("UPDATE users SET platform_role = 'owner', title = ?, updated_at = ? WHERE id = ?",
        name, ts, existing.id);
    }
    if (!verifyPassword(password, existing.password_hash)) {
      run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', hashPassword(password), ts, existing.id);
      return { id: existing.id, created: false, passwordReset: true, email };
    }
    return { id: existing.id, created: false, passwordReset: false, email };
  }

  const id = idOverride || process.env.SUPERADMIN_ID || 'usr_superadmin';
  run(
    `INSERT INTO users (id, email, password_hash, name, role, phone, title, avatar_color, platform_role,
       tenant_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'admin', ?, ?, '#0f766e', 'owner', NULL, ?, ?)`,
    id, email, hashPassword(password), name, process.env.SUPERADMIN_PHONE || null,
    name, ts, ts,
  );
  issueStaffCardIfMissing(id);
  return { id, created: true, passwordReset: false, email };
}

/**
 * Garantit un accès propriétaire pour chaque adresse connue du super administrateur.
 * Renvoie le compte principal (première adresse) et la liste complète.
 */
export function ensureSuperAdmins() {
  const emails = superAdminEmails();
  if (!emails.length || !process.env.SUPERADMIN_PASSWORD) return null;
  const primary = ensureSuperAdmin(emails[0], process.env.SUPERADMIN_ID || 'usr_superadmin');
  const aliases = emails.slice(1)
    .map((email, index) => ensureSuperAdmin(email, `usr_superadmin_alias${index + 1}`))
    .filter(Boolean);
  return { primary, aliases, emails };
}

/** Liste des abonnés « actifs » pour une campagne. */
export function subscriberAudience(audience = 'abonnes') {
  if (audience === 'tous') return all("SELECT * FROM newsletter_subscribers WHERE status <> 'desinscrit'");
  if (audience === 'essais' || audience === 'clients') {
    const status = audience === 'essais' ? 'essai' : 'actif';
    return all(
      'SELECT email, name FROM tenants WHERE status = ? AND email IS NOT NULL ORDER BY created_at DESC',
      status,
    );
  }
  return all("SELECT * FROM newsletter_subscribers WHERE status = 'actif'");
}

export function ensurePlatformSeed() {
  // Aucun établissement de démonstration en production : la plateforme ne
  // contient que les établissements réellement créés.
  if (!demoSeedAllowed()) return;
  const ts = now();
  const existing = get('SELECT id FROM tenants LIMIT 1');
  if (!existing) {
    run(
      `INSERT INTO tenants (id, name, kind, institution_type, country, country_code, currency, email, phone, status, plan,
        trial_ends_at, seats, notes, created_at, updated_at)
       VALUES (?, ?, 'mixte', 'groupe_mixte', ?, 'CG', 'XAF', ?, ?, 'actif', 'universite', NULL, 999, ?, ?, ?)`,
      'tnt_demo', 'School Net Academy', 'Congo-Brazzaville',
      'direction@schoolnet.academy', '+242 06 512 44 18',
      'Établissement de démonstration (abonnement Université actif)', ts, ts,
    );
  }
  const demo = get('SELECT id FROM tenants WHERE id = ?', 'tnt_demo');
  if (demo) {
    run("UPDATE users SET tenant_id = 'tnt_demo' WHERE tenant_id IS NULL AND platform_role IS NULL");
  }
  // Un établissement en fin d'essai (4 jours restants) pour l'espace plateforme
  if (!get('SELECT id FROM tenants WHERE id = ?', 'tnt_essai')) {
    const end = new Date(Date.now() + 4 * 86400000).toISOString();
    run(
      `INSERT INTO tenants (id, name, kind, country, country_code, currency, email, phone, status, plan,
        trial_ends_at, seats, notes, created_at, updated_at)
       VALUES ('tnt_essai', ?, 'ecole', ?, 'CI', 'XOF', ?, ?, 'essai', NULL, ?, 10, ?, ?, ?)`,
      'Groupe Scolaire Les Palmiers', "Côte d'Ivoire", 'contact@lespalmiers.ci',
      '+225 07 00 00 00', end, 'Essai gratuit de 7 jours (démonstration)', ts, ts,
    );
  }

  // Un établissement dont l'essai est terminé : permet de tester le mur d'abonnement
  // (connexion : essai@schoolnet.academy / demo1234).
  if (!get('SELECT id FROM tenants WHERE id = ?', 'tnt_expire')) {
    const ended = new Date(Date.now() - 86400000).toISOString();
    run(
      `INSERT INTO tenants (id, name, kind, institution_type, country, country_code, currency, email, phone, status, plan,
        trial_ends_at, seats, notes, created_at, updated_at)
       VALUES ('tnt_expire', ?, 'universite', 'institut', ?, 'CD', 'CDF', ?, ?, 'essai', NULL, ?, 10, ?, ?, ?)`,
      'Institut Supérieur Les Cèdres', 'RD Congo', 'contact@lescedres.cd',
      '+243 81 555 00 11', ended, 'Essai terminé (démonstration du blocage)', ts, ts,
    );
  }
  if (!get('SELECT id FROM users WHERE lower(email) = ?', 'essai@schoolnet.academy')) {
    const userId = 'usr_demo_essai';
    run(
      `INSERT INTO users (id, email, password_hash, name, role, phone, title, avatar_color,
         platform_role, tenant_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'admin', ?, ?, '#b45309', NULL, 'tnt_expire', ?, ?)`,
      userId, 'essai@schoolnet.academy', hashPassword('demo1234'), 'Patrick Loemba',
      '+243 81 555 00 11', 'Direction', ts, ts,
    );
    run("UPDATE tenants SET owner_id = ? WHERE id = 'tnt_expire'", userId);
  }
}
