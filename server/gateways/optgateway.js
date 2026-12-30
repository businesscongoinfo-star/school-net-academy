/**
 * Client OPTGateway, paiement direct (API « Méthode 3 »).
 *
 * Documentation : https://docs.optgateway.com/ (Méthode 3, « Adresses de l'API »).
 * - Création : POST /v1/payments avec `method` obligatoire (illicocash, mobile_money, card, pepele).
 * - Suivi : `next_action` indique quoi faire : `otp` (illicocash), `wait_for_customer`
 *   (mobile money : le client valide sur son téléphone), `redirect` (carte, Pepele).
 * - Preuve : seul le webhook signé `payment.succeeded` déclenche la livraison, et le
 *   paiement est relu par GET /v1/payments/{id} avant d'être considéré comme reçu.
 * - Webhook : en-tête `OPTGateway-Signature: t=HORODATAGE,v1=HMAC`, HMAC-SHA256 avec le
 *   secret whsec_… sur `HORODATAGE.CORPS_BRUT`, message accepté pendant 5 minutes.
 *
 * Clé et secret : lus depuis l'administration, jamais écrits dans le code ni renvoyés.
 */
import crypto from 'node:crypto';

export const OPT_BASE_URL = 'https://pay.optgateway.com';
export const OPT_METHODS = ['illicocash', 'mobile_money', 'card', 'pepele'];
/** Moyens qui exigent le numéro du client. */
const NEEDS_PHONE = new Set(['illicocash', 'mobile_money']);
const TOLERANCE_SECONDS = 300;
const DECIMALS = { CDF: 0, USD: 2 };

function gatewayError(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function assertApiKey(apiKey) {
  if (!/^sk_(test|live)_[A-Za-z0-9]{8,}$/.test(String(apiKey ?? ''))) {
    throw gatewayError('Clé OPTGateway absente ou mal formée (elle commence par sk_test_ ou sk_live_).', 400);
  }
}

/** Montant en chaîne selon la devise : CDF entier, USD deux décimales. */
export function formatAmount(amount, currency) {
  const code = String(currency ?? '').toUpperCase();
  if (!(code in DECIMALS)) throw gatewayError('Devise OPTGateway : CDF ou USD uniquement.');
  const value = Number(amount);
  if (!Number.isFinite(value) || value <= 0) throw gatewayError('Montant OPTGateway invalide.');
  if (DECIMALS[code] === 0) {
    if (!Number.isInteger(value)) throw gatewayError('Le montant en CDF doit être un nombre entier.');
    return String(value);
  }
  const cents = Math.round(value * 100);
  if (Math.abs(cents / 100 - value) > 1e-9) throw gatewayError('Le montant en USD accepte deux décimales au plus.');
  return (cents / 100).toFixed(2);
}

/** Numéro au format international (+ suivi de 8 à 15 chiffres). */
export function normalizePhone(value) {
  const compact = String(value ?? '').replace(/[\s\-().]/g, '');
  if (!/^\+\d{8,15}$/.test(compact)) throw gatewayError('Numéro OPTGateway : format international requis (ex. +243…).');
  return compact;
}

async function apiCall(fetchImpl, url, { apiKey, method = 'GET', body = undefined }) {
  let response;
  try {
    response = await fetchImpl(url, {
      method,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw gatewayError('OPTGateway ne répond pas. Réessayez dans un instant.', 503);
  }
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!response.ok) {
    const code = data?.error?.code ?? `http_${response.status}`;
    const message = data?.error?.message ?? 'Requête refusée par OPTGateway.';
    throw Object.assign(gatewayError(`OPTGateway (${code}) : ${message}`, response.status >= 500 ? 503 : 400), { code });
  }
  return data;
}

/**
 * Crée un paiement direct. `method` est le moyen choisi par le client ; le numéro est
 * obligatoire pour illicocash et mobile money ; `returnUrl` est obligatoire pour la carte.
 */
export async function createPayment({
  apiKey, amount, currency, reference, method, phone = null, wallet = null,
  description = '', metadata = {}, returnUrl = null,
  baseUrl = OPT_BASE_URL, fetchImpl = fetch,
}) {
  assertApiKey(apiKey);
  if (!OPT_METHODS.includes(method)) throw gatewayError('Moyen de paiement OPTGateway inconnu.');
  const code = String(currency ?? '').toUpperCase();
  const ref = String(reference ?? '').trim();
  if (!ref) throw gatewayError('Référence de paiement requise.');
  const body = {
    method,
    amount: formatAmount(amount, code),
    currency: code,
    reference: ref,
    description: String(description ?? '').slice(0, 200),
    metadata,
  };
  if (NEEDS_PHONE.has(method)) body.customer = { phone: normalizePhone(phone) };
  if (method === 'card') {
    if (!/^https:\/\//.test(String(returnUrl ?? ''))) throw gatewayError('Adresse de retour HTTPS requise pour la carte.');
    body.return_url = returnUrl;
  }
  if (wallet) body.wallet = String(wallet);
  const payment = await apiCall(fetchImpl, `${baseUrl}/v1/payments`, { apiKey, method: 'POST', body });
  return normalizePayment(payment);
}

/** Relit l'état réel d'un paiement auprès d'OPTGateway. */
export async function retrievePayment({ apiKey, paymentId, baseUrl = OPT_BASE_URL, fetchImpl = fetch }) {
  assertApiKey(apiKey);
  if (!/^[A-Za-z0-9_-]{4,80}$/.test(String(paymentId ?? ''))) throw gatewayError('Identifiant de paiement OPTGateway invalide.');
  const payment = await apiCall(fetchImpl, `${baseUrl}/v1/payments/${encodeURIComponent(paymentId)}`, { apiKey });
  return normalizePayment(payment);
}

/* --------------------------- Page de paiement hébergée (« Méthode 2 ») --------------------------- */
/*
 * Recommandée par OPT Gateway : on crée une « session de paiement » puis on redirige le
 * client vers son `url`. La page hébergée gère elle-même le choix du moyen, le code SMS,
 * la carte et les erreurs. La preuve reste le webhook signé `checkout.session.completed`,
 * suivi d'une relecture par GET /v1/checkout/sessions/{id}. Statuts d'une session :
 * open · completed · expired · cancelled.
 */

/** Vrai si l'identifiant est celui d'une session de paiement hébergée (cs_…). */
export function isCheckoutSessionId(value) {
  return /^cs_/.test(String(value ?? ''));
}

function normalizeSession(raw) {
  const cf = raw?.converted_from;
  const convertedFrom = cf && typeof cf === 'object'
    ? { amount: cf.amount ?? null, currency: cf.currency ?? null, rate: cf.rate ?? null }
    : null;
  return {
    id: raw?.id ?? null,
    url: raw?.url ?? null,
    status: raw?.status ?? null,
    amount: raw?.amount ?? null,
    currency: raw?.currency ?? null,
    reference: raw?.reference ?? null,
    // La page hébergée ne porte pas le moyen directement : il est relu via le paiement lié
    // (payment_id, renseigné une fois la session « completed »).
    method: raw?.method ?? raw?.payment?.method ?? null,
    paymentId: raw?.payment_id ?? raw?.payment?.id ?? null,
    completedAt: raw?.completed_at ?? null,
    convertedFrom,
  };
}

/** Libellé interne du moyen OPT Gateway (pour le reçu d'abonnement). */
export function optMethodLabel(method) {
  const map = { card: 'carte', mobile_money: 'mobile_money', illicocash: 'illicocash', pepele: 'pepele' };
  return map[String(method ?? '')] ?? 'en_ligne';
}

/**
 * Moyen réellement utilisé pour une session hébergée. Une session ne porte pas le moyen :
 * on relit son paiement lié (payment_id) quand il existe. À défaut, « en_ligne ».
 */
export async function sessionMethodLabel({ apiKey, session, baseUrl, fetchImpl } = {}) {
  if (session?.method) return optMethodLabel(session.method);
  if (!apiKey || !session?.paymentId) return 'en_ligne';
  try {
    const payment = await retrievePayment({ apiKey, paymentId: session.paymentId, baseUrl, fetchImpl });
    return optMethodLabel(payment?.method);
  } catch {
    return 'en_ligne';
  }
}

/**
 * Crée une session de paiement hébergée. `methods` liste les moyens proposés au client
 * sur la page OPT Gateway (parmi illicocash, mobile_money, card, pepele). `returnUrl` est
 * obligatoire. Le retour contient `url` : l'adresse vers laquelle rediriger le client.
 */
export async function createCheckoutSession({
  apiKey, amount, currency, reference, methods, returnUrl, cancelUrl = null,
  description = '', metadata = {}, phone = null, wallet = null, expiresInMinutes = null,
  baseUrl = OPT_BASE_URL, fetchImpl = fetch,
}) {
  assertApiKey(apiKey);
  const code = String(currency ?? '').toUpperCase();
  const ref = String(reference ?? '').trim();
  if (!ref) throw gatewayError('Référence de paiement requise.');
  const list = Array.isArray(methods) ? [...new Set(methods.filter((m) => OPT_METHODS.includes(m)))] : [];
  if (!list.length) throw gatewayError('Aucun moyen de paiement OPTGateway valide pour cette page.');
  if (!/^https:\/\//.test(String(returnUrl ?? ''))) throw gatewayError('Adresse de retour HTTPS requise.');
  const body = {
    amount: formatAmount(amount, code),
    currency: code,
    reference: ref,
    return_url: returnUrl,
    methods: list,
    description: String(description ?? '').slice(0, 200),
    metadata,
  };
  if (cancelUrl && /^https:\/\//.test(String(cancelUrl))) body.cancel_url = String(cancelUrl);
  if (phone) body.customer = { phone: normalizePhone(phone) };
  if (wallet) body.wallet = String(wallet);
  if (Number.isInteger(expiresInMinutes) && expiresInMinutes >= 5 && expiresInMinutes <= 1440) {
    body.expires_in_minutes = expiresInMinutes;
  }
  const session = await apiCall(fetchImpl, `${baseUrl}/v1/checkout/sessions`, { apiKey, method: 'POST', body });
  return normalizeSession(session);
}

/** Relit l'état réel d'une session de paiement hébergée auprès d'OPTGateway. */
export async function retrieveCheckoutSession({ apiKey, sessionId, baseUrl = OPT_BASE_URL, fetchImpl = fetch }) {
  assertApiKey(apiKey);
  if (!/^cs_[A-Za-z0-9_-]{2,120}$/.test(String(sessionId ?? ''))) throw gatewayError('Identifiant de session OPTGateway invalide.');
  const session = await apiCall(fetchImpl, `${baseUrl}/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, { apiKey });
  return normalizeSession(session);
}

/**
 * Vrai seulement si la session est « completed » ET correspond exactement à la demande.
 * Même règle que pour un paiement direct : on compare au prix d'origine (converted_from
 * quand la carte a été encaissée en francs), jamais au montant converti.
 */
export function checkoutSessionSucceeded(session, expected) {
  if (!session?.id || session.status !== 'completed') return false;
  if (String(session.reference ?? '') !== String(expected.reference ?? '')) return false;
  const cf = session.convertedFrom;
  const base = cf && cf.amount != null && cf.currency
    ? { amount: cf.amount, currency: cf.currency }
    : { amount: session.amount, currency: session.currency };
  return String(base.currency ?? '').toUpperCase() === String(expected.currency ?? '').toUpperCase()
    && Math.abs(Number(base.amount) - Number(expected.amount)) < 0.005;
}

function normalizePayment(raw) {
  // Carte encaissée en francs : OPT Gateway met le prix d'origine demandé (montant,
  // devise, taux) dans converted_from ; le paiement global est alors en CDF.
  const cf = raw?.converted_from;
  const convertedFrom = cf && typeof cf === 'object'
    ? { amount: cf.amount ?? null, currency: cf.currency ?? null, rate: cf.rate ?? null }
    : null;
  return {
    id: raw?.id ?? null,
    status: raw?.status ?? null,
    method: raw?.method ?? null,
    operator: raw?.operator ?? null,
    amount: raw?.amount ?? null,
    currency: raw?.currency ?? null,
    reference: raw?.reference ?? null,
    wallet: raw?.wallet ?? null,
    // Montants de règlement (doc « Montants d'un paiement renvoyé »).
    amountCharged: raw?.amount_charged ?? null,
    fees: raw?.fees ?? null,
    feesPaidBy: raw?.fees_paid_by ?? null,
    country: raw?.country ?? null,
    convertedFrom,
    nextAction: raw?.next_action ? { type: raw.next_action.type ?? null, url: raw.next_action.url ?? null } : null,
  };
}

/**
 * Vrai seulement si le paiement est réussi ET correspond exactement à la demande.
 * Le champ `amount` est votre prix (la commission est ajoutée au client), donc on le
 * compare au montant attendu — jamais à `amount_charged`. Si la carte a été encaissée
 * en francs, OPT Gateway place le prix d'origine (devise et montant) dans
 * `converted_from` : on compare alors à ce prix-là, et jamais au montant converti.
 */
export function paymentSucceeded(payment, expected) {
  if (!payment?.id || payment.status !== 'succeeded') return false;
  if (String(payment.reference ?? '') !== String(expected.reference ?? '')) return false;
  const cf = payment.convertedFrom;
  const base = cf && cf.amount != null && cf.currency
    ? { amount: cf.amount, currency: cf.currency }
    : { amount: payment.amount, currency: payment.currency };
  return String(base.currency ?? '').toUpperCase() === String(expected.currency ?? '').toUpperCase()
    && Math.abs(Number(base.amount) - Number(expected.amount)) < 0.005;
}

/** Identifiant du paiement porté par un événement webhook (le reste est relu via l'API). */
export function paymentIdFromEvent(event) {
  const object = event?.data?.object ?? event?.data ?? null;
  return typeof object?.id === 'string' && object.id ? object.id : null;
}

/**
 * Vérifie la signature d'un webhook. `rawBody` doit être le corps brut reçu
 * (Buffer ou chaîne), jamais un JSON réencodé.
 */
export function verifyWebhookSignature(rawBody, header, secret, nowSeconds = Date.now() / 1000) {
  if (!secret || !header) return false;
  const parts = Object.fromEntries(String(header).split(',').map((piece) => {
    const index = piece.indexOf('=');
    return index < 0 ? [piece.trim(), ''] : [piece.slice(0, index).trim(), piece.slice(index + 1).trim()];
  }));
  if (!/^\d{1,12}$/.test(parts.t ?? '') || !/^[a-f0-9]{64}$/i.test(parts.v1 ?? '')) return false;
  if (Math.abs(nowSeconds - Number(parts.t)) > TOLERANCE_SECONDS) return false;
  const body = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody ?? '');
  const expected = crypto.createHmac('sha256', secret).update(`${parts.t}.${body}`).digest();
  const received = Buffer.from(parts.v1, 'hex');
  return received.length === expected.length && crypto.timingSafeEqual(received, expected);
}

/**
 * Que faire d'un événement webhook ? `confirm` = relire le paiement puis l'enregistrer ;
 * `fail` = paiement non abouti ; `ignore` = rien à faire (y compris événements inconnus).
 */
export function decideOptgatewayEvent(type) {
  if (type === 'payment.succeeded' || type === 'checkout.session.completed') return 'confirm';
  if (type === 'payment.failed' || type === 'payment.expired' || type === 'payment.cancelled'
    || type === 'checkout.session.expired' || type === 'checkout.session.cancelled') return 'fail';
  return 'ignore';
}
