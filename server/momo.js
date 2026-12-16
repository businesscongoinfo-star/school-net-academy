import crypto from 'node:crypto';
import { run, get, now, uid } from './db.js';
import { getSetting } from './settings.js';

/**
 * Paiement en ligne par Monerails uniquement.
 *
 * Sans clé, les parcours de test peuvent créer une intention en simulation.
 * Les factures familiales passent par la collecte Mobile Money serveur-à-serveur
 * (numéro/opérateur explicites); les parcours avec redirection utilisent Checkout.
 * Tout paiement en ligne est rapproché par webhook signé ou vérification serveur.
 */
export const PROVIDERS = {
  monerails: {
    code: 'monerails',
    label: 'Monerails (Mobile Money + carte)',
    env: ['MONERAILS_API_KEY'],
  },
};

/**
 * Réglages Monerails : la console (base de données) est prioritaire sur les
 * variables d'environnement, pour pouvoir brancher les clés sans redéployer.
 */
export function monerailsConfig() {
  const stored = getSetting('payments', {}) || {};
  return {
    apiKey: String(stored.apiKey || process.env.MONERAILS_API_KEY || '').trim(),
    webhookSecret: String(stored.webhookSecret || process.env.MONERAILS_WEBHOOK_SECRET || '').trim(),
    baseUrl: String(stored.baseUrl || process.env.MONERAILS_BASE_URL || 'https://api.monerails.com/v1').replace(/\/$/, ''),
    // Pays des paiements (ISO 3166-1 alpha-2) : la page Monerails n'affiche que
    // les opérateurs réellement disponibles pour ce pays — sans lui, la famille
    // voit une liste mélangeant plusieurs pays.
    country: String(stored.country || process.env.MONERAILS_COUNTRY || 'CG').toUpperCase().slice(0, 2),
  };
}

export const monerailsWebhookReady = (secret = monerailsConfig().webhookSecret) =>
  String(secret ?? '').startsWith('whsec_');

export const providerPublic = (code) => {
  const provider = PROVIDERS[code];
  if (!provider) return null;
  const configured = Boolean(monerailsConfig().apiKey);
  return {
    code: provider.code,
    label: provider.label,
    configured,
    mode: configured ? 'reel' : 'simulation',
    live: code === 'monerails' && configured ? monerailsConfig().apiKey.startsWith('mr_live_') : null,
    webhook: code === 'monerails' ? monerailsWebhookReady() : null,
  };
};

export const providersPublic = () => Object.keys(PROVIDERS).map(providerPublic);

/** Référence externe lisible transmise à Monerails et conservée dans l'historique. */
export function intentReference() {
  const year = new Date().getFullYear();
  const row = get("SELECT COUNT(*) AS c FROM payment_intents WHERE reference LIKE ?", `MOMO-${year}-%`);
  let n = (Number(row?.c) || 0) + 1;
  let reference = `MOMO-${year}-${String(n).padStart(5, '0')}`;
  while (get('SELECT 1 AS x FROM payment_intents WHERE reference = ?', reference)) {
    n += 1;
    reference = `MOMO-${year}-${String(n).padStart(5, '0')}`;
  }
  return reference;
}

/**
 * Signature Monerails : en-tête `Monerail-Signature: t=<ts>,v1=<hmac>`.
 * HMAC-SHA256 de `<ts>.<corps brut>` avec le secret `whsec_…`, tolérance 5 min.
 * Plusieurs `v1` peuvent cohabiter pendant une rotation de secret.
 */
export function verifyMonerailsSignature(rawBody, header, secret = null) {
  const key = secret ?? monerailsConfig().webhookSecret;
  if (!monerailsWebhookReady(key)) return { ok: false, reason: 'secret webhook Monerails incomplet : le secret whsec_ complet est requis' };
  let timestamp = '';
  const signatures = [];
  for (const item of String(header ?? '').split(',')) {
    const index = item.indexOf('=');
    if (index <= 0) continue;
    const name = item.slice(0, index).trim();
    const value = item.slice(index + 1).trim();
    if (name === 't') timestamp = value;
    if (name === 'v1') signatures.push(value);
  }
  if (!/^\d+$/.test(timestamp) || !signatures.length) {
    return { ok: false, reason: 'en-tête de signature incomplet' };
  }
  // Un événement capté ne doit pas pouvoir être rejoué plus tard.
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300) {
    return { ok: false, reason: 'horodatage trop ancien' };
  }
  const expected = crypto.createHmac('sha256', key).update(`${timestamp}.`).update(rawBody).digest();
  const ok = signatures.some((signature) => {
    const given = Buffer.from(signature, 'hex');
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  });
  if (ok) return { ok: true, reason: null };
  return { ok: false, reason: 'signature invalide', t: timestamp, length: rawBody.length, variants: 1 };
}

/**
 * Lien de paiement de test : crée une vraie session Monerails pour un montant
 * symbolique, **sans facture**. Sert à vérifier en une minute que la clé, la
 * page de paiement et le webhook signé fonctionnent, sans toucher aux données
 * de l'établissement. La référence `SELFTEST-…` n'est jamais rapprochée d'une
 * facture : le webhook se contente de l'enregistrer.
 */
export async function createSelfTestSession({ amount = 100, currency = 'XAF' } = {}) {
  const settings = monerailsConfig();
  if (!settings.apiKey) {
    return { ok: false, error: 'Aucune clé API Monerails enregistrée.' };
  }
  const reference = `SELFTEST-${Date.now().toString(36).toUpperCase()}`;
  const appUrl = (process.env.APP_URL || 'https://school-net-academy.onrender.com').replace(/\/$/, '');
  try {
    const response = await fetch(`${settings.baseUrl}/checkout/sessions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${settings.apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': reference,
      },
      body: JSON.stringify({
        amount: Math.max(1, Math.round(Number(amount) || 100)),
        currency,
        title: 'Test de paiement School Net Academy',
        description: 'Paiement de vérification : aucun frais scolaire n’est concerné.',
        countries: [settings.country],
        success_url: `${appUrl}/`,
        cancel_url: `${appUrl}/`,
        client_reference: reference,
        metadata: { selftest: '1', reference },
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const code = payload?.error?.code ?? `http_${response.status}`;
      const text = payload?.error?.message ?? JSON.stringify(payload).slice(0, 160);
      return { ok: false, error: `Monerails : ${code} — ${text}`.slice(0, 240) };
    }
    const session = payload?.data?.object ?? payload?.data ?? payload;
    return {
      ok: true,
      reference,
      url: session?.url ?? session?.checkout_url ?? session?.checkoutUrl ?? null,
      sessionId: session?.id ?? session?.session_id ?? null,
      mode: settings.apiKey.startsWith('mr_live_') ? 'live' : 'test',
      amount: Math.max(1, Math.round(Number(amount) || 100)),
      currency,
    };
  } catch (error) {
    return { ok: false, error: `Monerails injoignable : ${String(error?.message ?? error).slice(0, 180)}` };
  }
}

/** Vérifie que la clé API fonctionne (sans créer de paiement). */
export async function testMonerails() {
  const settings = monerailsConfig();
  if (!settings.apiKey) {
    return { ok: false, error: 'Aucune clé API Monerails enregistrée.', configured: false };
  }
  const started = Date.now();
  try {
    const response = await fetch(`${settings.baseUrl}/balance`, {
      headers: { Authorization: `Bearer ${settings.apiKey}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });
    const latencyMs = Date.now() - started;
    if (!response.ok) {
      const text = (await response.text()).slice(0, 160);
      return {
        ok: false,
        configured: true,
        latencyMs,
        error: response.status === 401
          ? 'Clé refusée par Monerails : recopiez-la depuis Console Monerails → Developers → API keys.'
          : `Monerails ${response.status} : ${text}`,
      };
    }
    const payload = await response.json().catch(() => ({}));
    return {
      ok: true,
      configured: true,
      latencyMs,
      mode: settings.apiKey.startsWith('mr_live_') ? 'live' : 'test',
      webhookConfigured: Boolean(settings.webhookSecret),
      balances: Array.isArray(payload?.data) ? payload.data.slice(0, 6) : undefined,
    };
  } catch (error) {
    return { ok: false, configured: true, latencyMs: Date.now() - started, error: String(error?.message ?? error).slice(0, 200) };
  }
}

/**
 * Crée une session de paiement Monerails. Sans clé, renvoie une intention de
 * simulation uniquement pour les environnements de test.
 */
/** Crée un payout Monerails idempotent vers le bénéficiaire renseigné par l’école. */
export async function requestMonerailsPayout({ amountMinor, currency, country, operator, recipientName, phone, reference, description = '' }) {
  const settings = monerailsConfig();
  if (!settings.apiKey) return { ok: false, status: 400, code: 'api_key_missing', error: 'La clé API Monerails n’est pas configurée.' };
  if (!settings.webhookSecret) return { ok: false, status: 400, code: 'webhook_secret_missing', error: 'Le secret du webhook signé Monerails doit être configuré avant un retrait automatique.' };
  const amount = Math.round(Number(amountMinor));
  if (!Number.isSafeInteger(amount) || amount <= 0) return { ok: false, status: 400, code: 'amount_invalid', error: 'Montant de retrait invalide.' };
  try {
    const response = await fetch(`${settings.baseUrl}/payouts`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${settings.apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': reference,
      },
      body: JSON.stringify({
        amount,
        currency: String(currency).toUpperCase(),
        recipient: {
          type: 'mobile_money',
          name: String(recipientName).trim(),
          phone: String(phone),
          operator: String(operator).toUpperCase(),
          country: String(country).toUpperCase(),
        },
        description: String(description).slice(0, 500),
        client_reference: reference,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const payload = await response.json().catch(() => ({}));
    const payout = payload?.data?.object ?? payload?.data ?? payload;
    if (!response.ok) {
      const code = String(payload?.error?.code ?? `http_${response.status}`).slice(0, 80);
      const message = String(payload?.error?.message ?? JSON.stringify(payload)).slice(0, 180);
      return {
        ok: false, status: response.status, code, uncertain: response.status >= 500,
        error: `Monerails : ${code} — ${message}`.slice(0, 240),
      };
    }
    return {
      ok: true,
      httpStatus: response.status,
      mode: settings.apiKey.startsWith('mr_live_') ? 'live' : 'test',
      payout,
    };
  } catch (error) {
    return {
      ok: false, status: 502, code: 'network_uncertain', uncertain: true,
      error: `Monerails injoignable : ${String(error?.message ?? error).slice(0, 160)}`,
    };
  }
}

/** Récupère l'état authentifié d'un payout quand le webhook est en retard. */
export async function retrieveMonerailsPayout(payoutId) {
  const settings = monerailsConfig();
  if (!settings.apiKey) return { ok: false, status: 400, error: 'La clé API Monerails est absente.' };
  const id = String(payoutId ?? '').trim();
  if (!id) return { ok: false, status: 400, error: 'Identifiant de payout absent.' };
  try {
    const response = await fetch(`${settings.baseUrl}/payouts/${encodeURIComponent(id)}`, {
      headers: { Authorization: `Bearer ${settings.apiKey}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const code = payload?.error?.code ?? `http_${response.status}`;
      const message = payload?.error?.message ?? JSON.stringify(payload).slice(0, 160);
      return { ok: false, status: response.status, error: `Monerails : ${code} — ${message}`.slice(0, 220) };
    }
    return { ok: true, payout: payload?.data?.object ?? payload?.data ?? payload };
  } catch (error) {
    return { ok: false, status: 502, error: `Monerails injoignable : ${String(error?.message ?? error).slice(0, 160)}` };
  }
}

/** Recherche la référence idempotente lorsque la réponse initiale a été perdue. */
export async function findMonerailsPayoutByReference(reference) {
  const settings = monerailsConfig();
  if (!settings.apiKey) return { ok: false, status: 400, error: 'La clé API Monerails est absente.' };
  const clientReference = String(reference ?? '').trim();
  if (!clientReference) return { ok: false, status: 400, error: 'Référence du payout absente.' };
  try {
    const query = new URLSearchParams({ limit: '1', client_reference: clientReference });
    const response = await fetch(`${settings.baseUrl}/payouts?${query}`, {
      headers: { Authorization: `Bearer ${settings.apiKey}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const code = payload?.error?.code ?? `http_${response.status}`;
      const message = payload?.error?.message ?? JSON.stringify(payload).slice(0, 160);
      return { ok: false, status: response.status, error: `Monerails : ${code} — ${message}`.slice(0, 220) };
    }
    const list = Array.isArray(payload?.data) ? payload.data : [];
    return { ok: true, payout: list.find((item) => item.client_reference === clientReference) ?? null };
  } catch (error) {
    return { ok: false, status: 502, error: `Monerails injoignable : ${String(error?.message ?? error).slice(0, 160)}` };
  }
}

function monerailsObject(payload) {
  return payload?.data?.object ?? payload?.data ?? payload;
}

/** Lien d’une session Checkout retourné par Monerails, jamais construit par l’application. */
export function publicMonerailsCheckoutUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase();
    const monerailsHost = hostname === 'monerails.com' || hostname.endsWith('.monerails.com');
    return url.protocol === 'https:' && monerailsHost && !url.username && !url.password
      && (!url.port || url.port === '443') ? url.href : null;
  } catch { return null; }
}

async function monerailsCollectionRequest(path, { method = 'GET', body = undefined, idempotencyKey = null } = {}) {
  const settings = monerailsConfig();
  if (!settings.apiKey) return { ok: false, status: 400, code: 'api_key_missing', error: 'La clé API Monerails est absente.' };
  try {
    const response = await fetch(`${settings.baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${settings.apiKey}`,
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(20_000),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const providerError = payload?.error ?? {};
      const code = String(providerError.code ?? `http_${response.status}`).slice(0, 80);
      const message = String(providerError.message ?? JSON.stringify(payload).slice(0, 180));
      return {
        ok: false, status: response.status, code,
        uncertain: response.status >= 500 || response.status === 408 || response.status === 429,
        error: `Monerails : ${code} — ${message}`.slice(0, 240),
      };
    }
    return { ok: true, status: response.status, object: monerailsObject(payload) };
  } catch (error) {
    return {
      ok: false, status: 502, code: 'network_uncertain', uncertain: true,
      error: `Monerails injoignable : ${String(error?.message ?? error).slice(0, 160)}`,
    };
  }
}

/**
 * Envoie une demande de collecte sur le numéro choisi par le parent.
 * Contrairement à Checkout (qui ne prend pas de numéro), la collection API
 * Monerails prend le téléphone, le pays et l'opérateur explicitement.
 */
export async function requestMonerailsCollection({
  amountMinor, currency, reference, description = '', country, operator, phone, customerName,
}) {
  const amount = Number(amountMinor);
  const amountCode = String(currency ?? '').toUpperCase();
  const countryCode = String(country ?? '').toUpperCase();
  const operatorCode = String(operator ?? '').toUpperCase();
  const clientReference = String(reference ?? '').trim();
  const msisdn = String(phone ?? '').replace(/\D/g, '');
  const name = String(customerName ?? '').trim().slice(0, 80);
  if (!Number.isSafeInteger(amount) || amount <= 0 || !clientReference || clientReference.length > 64
      || !/^[A-Z]{3}$/.test(amountCode) || !/^[A-Z]{2}$/.test(countryCode)
      || !/^[A-Z0-9_-]{2,32}$/.test(operatorCode) || !/^\d{8,15}$/.test(msisdn)
      || name.length < 2) {
    return { ok: false, status: 400, code: 'collection_parameters_invalid', error: 'Les paramètres de collecte Mobile Money sont invalides.' };
  }
  const response = await monerailsCollectionRequest('/collections', {
    method: 'POST', idempotencyKey: clientReference,
    body: {
      amount,
      currency: amountCode,
      phone: msisdn,
      operator: operatorCode,
      customer: { name, country: countryCode },
      description: String(description).slice(0, 500),
      client_reference: clientReference,
      metadata: { reference: clientReference, payment_flow: 'school_invoice' },
    },
  });
  if (!response.ok) return response;
  const collection = response.object;
  const externalRef = typeof collection?.id === 'string' ? collection.id.trim() : '';
  const returnedAmount = Number(collection?.amount);
  const returnedCurrency = String(collection?.currency ?? '').toUpperCase();
  if (!externalRef || externalRef.length > 200 || collection?.client_reference !== clientReference
      || !Number.isSafeInteger(returnedAmount) || returnedAmount !== amount || returnedCurrency !== amountCode) {
    return {
      ok: false, status: 502, code: 'collection_response_mismatch', uncertain: true,
      externalRef: externalRef || null,
      error: 'Monerails a renvoyé une collecte incomplète ou incohérente. Vérifiez son statut avant toute nouvelle tentative.',
    };
  }
  return { ok: true, status: response.status, collection };
}

/** Récupère une collecte par son identifiant, sans faire confiance au navigateur. */
export async function retrieveMonerailsCollection(collectionId) {
  const id = String(collectionId ?? '').trim();
  if (!id || id.length > 200) return { ok: false, status: 400, error: 'Identifiant de collecte absent ou invalide.' };
  const result = await monerailsCollectionRequest(`/collections/${encodeURIComponent(id)}`);
  return result.ok ? { ...result, collection: result.object } : result;
}

/** Recherche une collecte dont la réponse de création a été perdue. */
export async function findMonerailsCollectionByReference(reference) {
  const clientReference = String(reference ?? '').trim();
  if (!clientReference) return { ok: false, status: 400, error: 'Référence de collecte absente.' };
  const query = new URLSearchParams({ limit: '10', client_reference: clientReference });
  const result = await monerailsCollectionRequest(`/collections?${query}`);
  if (!result.ok) return result;
  const list = Array.isArray(result.object?.data) ? result.object.data
    : Array.isArray(result.object) ? result.object : [];
  return { ok: true, collection: list.find((item) => item?.client_reference === clientReference) ?? null };
}

/** Transmet un code OTP uniquement à la collecte appartenant au parent. */
export async function authorizeMonerailsCollection(collectionId, otp) {
  const id = String(collectionId ?? '').trim();
  const code = String(otp ?? '').trim();
  if (!id || id.length > 200 || !/^\d{4,8}$/.test(code)) {
    return { ok: false, status: 400, error: 'Le code de validation doit comporter de 4 à 8 chiffres.' };
  }
  const result = await monerailsCollectionRequest(`/collections/${encodeURIComponent(id)}/authorize`, {
    method: 'POST', body: { otp: code },
  });
  return result.ok ? { ...result, collection: result.object } : result;
}

export async function requestPayment({ provider, amountMinor, currency, reference, description = '', country = null,
  operator = null, successUrl = null, cancelUrl = null }) {
  const config = providerPublic(provider);
  if (!config) throw Object.assign(new Error('Prestataire de paiement inconnu.'), { status: 400 });

  if (!config.configured) {
    return {
      status: 'en_attente',
      mode: 'simulation',
      externalRef: `SIM-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
      checkoutUrl: null,
      session: null,
      message: 'Mode simulation : renseignez la clé API Monerails dans Console → Intégrations → Paiements en ligne.',
    };
  }

  const settings = monerailsConfig();
  const appUrl = (process.env.APP_URL || 'https://school-net-academy.onrender.com').replace(/\/$/, '');
  const descriptionText = String(description ?? '').slice(0, 200);
  const amount = Math.round(Number(amountMinor));
  const currencyCode = String(currency ?? '').toUpperCase();
  const clientReference = String(reference ?? '').trim();
  const hostedSuccessUrl = successUrl || `${appUrl}/app/paiements?paiement=reussi&ref=${encodeURIComponent(clientReference)}`;
  const hostedCancelUrl = cancelUrl || `${appUrl}/app/paiements?paiement=annule&ref=${encodeURIComponent(clientReference)}`;
  try {
    const response = await fetch(`${settings.baseUrl}/checkout/sessions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${settings.apiKey}`,
        'Content-Type': 'application/json',
        // Le même identifiant réutilisé après une réponse perdue restitue la session existante.
        'Idempotency-Key': clientReference,
      },
      body: JSON.stringify({
        amount,
        currency: currencyCode,
        title: 'Frais scolaires',
        description: descriptionText,
        countries: [country || settings.country],
        ...(operator ? { operators: [String(operator).toUpperCase()] } : {}),
        success_url: hostedSuccessUrl,
        cancel_url: hostedCancelUrl,
        client_reference: clientReference,
        metadata: { reference: clientReference, description: descriptionText },
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const code = payload?.error?.code ?? `http_${response.status}`;
      const text = payload?.error?.message ?? JSON.stringify(payload).slice(0, 160);
      return {
        status: 'echec',
        mode: 'reel', uncertain: response.status >= 500 || response.status === 408 || response.status === 429,
        externalRef: null, checkoutUrl: null, session: null,
        message: `Monerails : ${code} — ${text}`.slice(0, 220),
      };
    }
    const session = monerailsObject(payload);
    const sessionId = typeof (session?.id ?? session?.session_id) === 'string'
      ? String(session.id ?? session.session_id).trim() : '';
    const sessionAmount = Number(session?.amount);
    const sessionCurrency = String(session?.currency ?? '').toUpperCase();
    const sessionReference = String(session?.client_reference ?? '');
    const sessionStatus = String(session?.status ?? '').toLowerCase();
    const checkoutUrl = publicMonerailsCheckoutUrl(session?.url ?? session?.checkout_url ?? session?.checkoutUrl);
    const amountMatches = Number.isSafeInteger(sessionAmount) && sessionAmount === amount;
    const currencyMatches = sessionCurrency === currencyCode;
    const referenceMatches = sessionReference === clientReference;
    const knownStatus = ['open', 'complete', 'completed', 'succeeded', 'paid', 'successful', 'expired', 'canceled', 'cancelled'].includes(sessionStatus);
    const needsHostedUrl = sessionStatus === 'open' && !checkoutUrl;
    if (!sessionId || sessionId.length > 200 || !amountMatches || !currencyMatches || !referenceMatches || !knownStatus || needsHostedUrl) {
      return {
        status: 'echec', mode: 'reel', uncertain: true,
        externalRef: sessionId || null, checkoutUrl: null, session: null,
        message: 'Monerails a renvoyé une session incomplète ou incohérente. Vérifiez son statut avant toute nouvelle tentative.',
      };
    }
    return {
      status: 'en_attente', mode: 'reel', externalRef: sessionId,
      checkoutUrl: sessionStatus === 'open' ? checkoutUrl : null,
      session,
      message: sessionStatus === 'open'
        ? 'La page de paiement sécurisée Monerails est prête.'
        : 'La session Monerails a été retrouvée. Son statut doit être rapproché côté serveur.',
    };
  } catch (error) {
    return {
      status: 'echec', mode: 'reel', externalRef: null, checkoutUrl: null, session: null,
      uncertain: true, message: `Monerails injoignable : ${String(error?.message ?? error).slice(0, 160)}`,
    };
  }
}

/** Journalise une intention dans `payment_intents`. */
export function storeIntent({
  schoolId, invoiceId, studentId, provider, msisdn, amountMinor, currency, reference,
  status, externalRef, payload,
}) {
  const id = uid('pmi');
  const ts = now();
  run(
    `INSERT INTO payment_intents (id, reference, school_id, invoice_id, student_id, provider, msisdn,
       amount_minor, currency, status, external_ref, payload, created_at, updated_at, confirmed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
    id, reference, schoolId, invoiceId ?? null, studentId ?? null, provider, msisdn ?? null,
    amountMinor, currency, status, externalRef ?? null,
    payload ? JSON.stringify(payload).slice(0, 4000) : null, ts, ts,
  );
  return id;
}

export const intentById = (id) => get('SELECT * FROM payment_intents WHERE id = ?', id);

export const intentByReference = (reference) => get('SELECT * FROM payment_intents WHERE reference = ?', reference);
