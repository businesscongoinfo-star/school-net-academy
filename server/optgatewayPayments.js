/**
 * Paiement de facture par OPT Gateway (paiement direct : mobile money ou carte).
 *
 * Règles :
 * - une facture ne passe « payée » que par `confirmIntent`, après relecture du paiement
 *   chez OPT Gateway (statut `succeeded`, même référence, devise et montant) ;
 * - le webhook seul ne suffit pas : il est vérifié par signature, puis le paiement est relu ;
 * - les identifiants viennent de l'administration (passerelle), jamais du client.
 */
import crypto from 'node:crypto';
import { db, get, run, now, uid, all } from './db.js';
import { confirmIntent } from './routes/finance.js';
import { activateFromIntent } from './subscriptions.js';
import { fromMinor, toMinor } from './money.js';
import { countryOnline, gatewayCredentials, optgatewayUsable } from './paymentNetwork.js';
import { convert, FX_RATES } from './platform.js';
import { cdfPerUsdRate } from './fxRate.js';
import { confirmResourcePurchase, failResourcePurchase, RESOURCE_PURCHASE_KIND } from './resourceShop.js';
import { confirmAdmissionOptgateway, failAdmissionOptgatewayPayment } from './admissionOptgateway.js';
import {
  createPayment, retrievePayment, paymentSucceeded, paymentIdFromEvent,
  retrieveCheckoutSession, checkoutSessionSucceeded, isCheckoutSessionId, sessionMethodLabel,
  verifyWebhookSignature, decideOptgatewayEvent, normalizePhone,
} from './gateways/optgateway.js';

export const OPT_METHOD_LABELS = { mobile_money: 'Mobile Money', card: 'Carte bancaire' };
const CURRENCIES = new Set(['CDF', 'USD']);

function fail(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function intentOf(reference, schoolId = null) {
  return schoolId === null
    ? get("SELECT * FROM payment_intents WHERE provider = 'optgateway' AND reference = ?", reference)
    : get("SELECT * FROM payment_intents WHERE provider = 'optgateway' AND reference = ? AND school_id = ?", reference, schoolId);
}

/**
 * Référence unique OPT-AAAA-XXXXXXXX. Aléatoire et vérifiée en base : le compteur
 * Monerails (MOMO-…) ne voit pas ces références et produirait des doublons.
 */
export function newOptReference() {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const reference = `OPT-${new Date().getFullYear()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    if (!get('SELECT id FROM payment_intents WHERE reference = ?', reference)) return reference;
  }
  throw fail('Référence de paiement indisponible, réessayez.', 503);
}

function payloadOf(intent) {
  try { return JSON.parse(intent.payload || '{}'); } catch { return {}; }
}

/** Plafond et plancher du mobile money OPT Gateway, en CDF. */
export const OPT_MM_MIN_CDF = 1_000;
export const OPT_MM_MAX_CDF = 1_000_000;

/** Adresse de paiement acceptée : HTTPS, hôte OPT Gateway uniquement, sans identifiants. */
export function safeOptgatewayUrl(value) {
  try {
    const url = new URL(String(value ?? ''));
    const host = url.hostname.toLowerCase();
    const trusted = host === 'optgateway.com' || host.endsWith('.optgateway.com');
    return url.protocol === 'https:' && trusted && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

/**
 * Montant converti entre devises. Entre CDF et USD, c'est le taux saisi par le
 * super-administrateur qui fait foi (voir fxRate.js) ; sans taux, la conversion est refusée.
 * Les autres couples gardent le taux indicatif de la plateforme (base FCFA).
 */
export function convertMajor(amountMajor, fromCurrency, toCurrency) {
  const from = String(fromCurrency).toUpperCase();
  const to = String(toCurrency).toUpperCase();
  if (from === to) return Number(amountMajor);
  if ((from === 'CDF' && to === 'USD') || (from === 'USD' && to === 'CDF')) {
    const rate = cdfPerUsdRate();
    if (!rate) throw fail('Le taux CDF/USD n’est pas fixé par la plateforme : le paiement en USD est indisponible.', 409);
    return from === 'CDF'
      ? Math.round((Number(amountMajor) / rate.cdfPerUsd) * 100) / 100
      : Math.round(Number(amountMajor) * rate.cdfPerUsd);
  }
  const fcfa = Number(amountMajor) / Number(FX_RATES[from]);
  return convert(fcfa, to);
}

/** Moyens OPT Gateway offerts à cet établissement (RDC uniquement, passerelle prête). */
export function optgatewayCollectionOptions(tenant) {
  const country = String(tenant?.country_code ?? '').toUpperCase();
  const online = country === 'CD' && countryOnline(country);
  const card = online && optgatewayUsable(country, 'card').length > 0;
  const mobileMoney = online && optgatewayUsable(country, 'mobile_money').length > 0;
  return { available: card || mobileMoney, card, mobileMoney, cardCurrencies: ['USD', 'CDF'], mobileMoneyCurrency: 'CDF' };
}

/**
 * Ouvre un paiement OPT Gateway pour un objet donné (achat de document, frais d'inscription).
 * La référence est fournie par l'appelant, qui crée sa propre ligne avant cet appel.
 * Le retour est relu au serveur : seule la relecture OPT peut confirmer.
 */
export async function startOptgatewayCollection({
  tenant, reference, amountMinor, currency, method, phone = null, description = '', payload = {}, returnUrlFor = null,
}) {
  const code = String(currency ?? '').toUpperCase();
  if (!OPT_METHOD_LABELS[method]) throw fail('Moyen de paiement non proposé pour cette passerelle.');
  if (method === 'mobile_money') {
    if (code !== 'CDF') throw fail('Le mobile money OPT Gateway encaisse en francs congolais (CDF).');
    if (amountMinor < OPT_MM_MIN_CDF || amountMinor > OPT_MM_MAX_CDF) {
      throw fail('Ce montant dépasse le plafond Mobile Money (1 000 000 CDF) : réglez par carte en dollars.');
    }
    if (!phone) throw fail('Numéro Mobile Money requis.');
  } else if (!CURRENCIES.has(code)) {
    throw fail('Devise non prise en charge par OPT Gateway (CDF ou USD).');
  }
  const [gateway] = optgatewayUsable(tenant?.country_code, method);
  if (!gateway) throw fail('Aucune passerelle OPT Gateway n’est prête pour ce pays et ce moyen.', 409);
  const normalizedPhone = phone ? normalizePhone(phone) : null;
  const credentials = gatewayCredentials(gateway.id);
  const intentId = uid('pmi');
  const ts = now();
  const stored = {
    ...payload, gatewayId: gateway.id, method, methodLabel: OPT_METHOD_LABELS[method],
    description: String(description).slice(0, 200),
  };
  run(`INSERT INTO payment_intents (id, reference, school_id, invoice_id, student_id, provider, msisdn,
         amount_minor, currency, status, external_ref, payload, created_at, updated_at, confirmed_at)
       VALUES (?, ?, ?, NULL, NULL, 'optgateway', ?, ?, ?, 'en_attente', NULL, ?, ?, ?, NULL)`,
    intentId, reference, tenant.id, normalizedPhone, Number(amountMinor), code, JSON.stringify(stored), ts, ts);

  const failIntent = (message) => run(
    "UPDATE payment_intents SET status = 'echec', payload = ?, updated_at = ? WHERE id = ? AND status = 'en_attente'",
    JSON.stringify({ ...stored, providerMessage: String(message).slice(0, 300) }), now(), intentId,
  );
  let providerPayment;
  try {
    providerPayment = await createPayment({
      apiKey: credentials.apiKey,
      amount: fromMinor(amountMinor, code),
      currency: code,
      reference,
      method,
      phone: normalizedPhone,
      description,
      metadata: { intent: reference },
      returnUrl: method === 'card' && typeof returnUrlFor === 'function' ? returnUrlFor(reference) : null,
    });
  } catch (error) {
    failIntent(error.message);
    throw error;
  }
  const redirect = method === 'card'
    ? safeOptgatewayUrl(providerPayment.nextAction?.type === 'redirect' ? providerPayment.nextAction.url : null)
    : null;
  if (method === 'card' && !redirect) {
    failIntent('Lien de paiement OPT Gateway absent ou non reconnu.');
    throw fail('OPT Gateway n’a pas renvoyé de page de paiement sécurisée. Aucun lien ne sera ouvert.', 502);
  }
  run("UPDATE payment_intents SET external_ref = ?, payload = ?, updated_at = ? WHERE id = ? AND status = 'en_attente'",
    providerPayment.id, JSON.stringify({ ...stored, providerStatus: providerPayment.status, nextAction: providerPayment.nextAction }).slice(0, 4000),
    now(), intentId);
  return {
    reference, intentId, method, waiting: method === 'mobile_money',
    url: method === 'card' ? redirect : (typeof returnUrlFor === 'function' ? returnUrlFor(reference) : null),
    mode: String(credentials.apiKey).startsWith('sk_live_') ? 'live' : 'test',
  };
}

/**
 * Crée le paiement OPT Gateway d'une facture. Retourne l'intention et l'action attendue
 * du client (`wait_for_customer` pour le mobile money, `redirect` pour la carte).
 */
export async function startOptgatewayInvoicePayment({
  schoolId, tenant, invoice, amountMinor, method, phone = null, returnUrlFor = null, description = '',
}) {
  if (!CURRENCIES.has(String(invoice.currency ?? '').toUpperCase())) {
    throw fail('Devise non prise en charge par OPT Gateway (CDF ou USD).');
  }
  if (!OPT_METHOD_LABELS[method]) throw fail('Moyen de paiement non proposé pour cette passerelle.');
  const [gateway] = optgatewayUsable(tenant?.country_code, method);
  if (!gateway) {
    throw fail('Aucune passerelle OPT Gateway n’est prête pour ce pays et ce moyen. Plateforme → Intégrations → Paiements.');
  }
  const credentials = gatewayCredentials(gateway.id);
  const currency = String(invoice.currency).toUpperCase();
  const reference = newOptReference();
  const returnUrl = typeof returnUrlFor === 'function' ? returnUrlFor(reference) : null;
  const normalizedPhone = phone ? normalizePhone(phone) : null;

  let intentId;
  db.exec('BEGIN IMMEDIATE');
  try {
    const pending = get("SELECT id FROM payment_intents WHERE invoice_id = ? AND school_id = ? AND status = 'en_attente'", invoice.id, schoolId);
    if (pending) throw fail('Un paiement est déjà en attente pour cette facture. Vérifiez-le avant de recommencer.', 409);
    intentId = uid('pmi');
    const ts = now();
    run(`INSERT INTO payment_intents (id, reference, school_id, invoice_id, student_id, provider, msisdn,
           amount_minor, currency, status, external_ref, payload, created_at, updated_at, confirmed_at)
         VALUES (?, ?, ?, ?, ?, 'optgateway', ?, ?, ?, 'en_attente', NULL, ?, ?, ?, NULL)`,
      intentId, reference, schoolId, invoice.id, invoice.student_id, normalizedPhone,
      Number(amountMinor), currency,
      JSON.stringify({ kind: 'invoice', gatewayId: gateway.id, method, methodLabel: OPT_METHOD_LABELS[method],
        description: String(description).slice(0, 200) }),
      ts, ts);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  let payment;
  try {
    payment = await createPayment({
      apiKey: credentials.apiKey,
      amount: fromMinor(amountMinor, currency),
      currency,
      reference,
      method,
      phone: normalizedPhone,
      description,
      metadata: { intent: reference },
      returnUrl,
    });
  } catch (error) {
    run("UPDATE payment_intents SET status = 'echec', payload = ?, updated_at = ? WHERE id = ? AND status = 'en_attente'",
      JSON.stringify({ ...payloadOf(intentOf(reference, schoolId)), providerMessage: String(error.message).slice(0, 300) }), now(), intentId);
    throw error;
  }

  const stored = { ...payloadOf(intentOf(reference, schoolId)), providerStatus: payment.status, nextAction: payment.nextAction };
  run("UPDATE payment_intents SET external_ref = ?, payload = ?, updated_at = ? WHERE id = ? AND status = 'en_attente'",
    payment.id, JSON.stringify(stored).slice(0, 4000), now(), intentId);
  return { reference, status: 'en_attente', method, nextAction: payment.nextAction, intentId };
}

/**
 * Relit le paiement chez OPT Gateway et ne confirme la facture que si le paiement
 * réussi correspond exactement à l'intention enregistrée.
 */
export async function refreshOptgatewayIntent(intent) {
  const stored = payloadOf(intent);
  const credentials = gatewayCredentials(stored.gatewayId);
  if (!credentials?.apiKey) throw fail('Passerelle OPT Gateway introuvable pour ce paiement.', 409);
  if (!intent.external_ref) return { status: intent.status };
  // Page hébergée (abonnement) : la référence est une session cs_… relue par
  // GET /v1/checkout/sessions. Les autres flux (facture, boutique, admission) restent
  // en paiement direct (pay_…), relu par GET /v1/payments. Même garde de montant exact.
  const usingSession = isCheckoutSessionId(intent.external_ref);
  const outcome = usingSession
    ? await retrieveCheckoutSession({ apiKey: credentials.apiKey, sessionId: intent.external_ref })
    : await retrievePayment({ apiKey: credentials.apiKey, paymentId: intent.external_ref });
  const expected = { reference: intent.reference, currency: intent.currency, amount: fromMinor(intent.amount_minor, intent.currency) };
  const succeeded = usingSession ? checkoutSessionSucceeded(outcome, expected) : paymentSucceeded(outcome, expected);
  if (succeeded) {
    // Abonnement de l'école : activé seulement après relecture du montant exact.
    if (intent.invoice_id == null && stored.kind === 'subscription') {
      const methodLabel = usingSession
        ? await sessionMethodLabel({ apiKey: credentials.apiKey, session: outcome })
        : null;
      const activated = activateFromIntent(intent, methodLabel ? { methodLabel } : {});
      if (!activated.ok) return { status: 'incoherent', error: activated.error ?? 'Activation impossible.' };
      return { status: 'paye', alreadyConfirmed: Boolean(activated.alreadyConfirmed) };
    }
    // Achat de document : confirmé par le même chemin que Monerails, après relecture OPT.
    if (intent.invoice_id == null && stored.kind === RESOURCE_PURCHASE_KIND) {
      const result = await confirmResourcePurchase(intent, outcome);
      return result.ok ? { status: 'paye', alreadyConfirmed: Boolean(result.alreadyConfirmed) }
        : { status: 'incoherent', error: result.error };
    }
    // Frais d'inscription : dossier payé après relecture OPT.
    if (intent.invoice_id == null && stored.kind === 'admission') {
      const result = confirmAdmissionOptgateway(intent);
      return result.ok ? { status: 'paye', alreadyConfirmed: Boolean(result.alreadyConfirmed) }
        : { status: 'incoherent', error: result.error };
    }
    const result = await confirmIntent(intentOf(intent.reference, intent.school_id), null, {
      id: outcome.id, status: outcome.status, amount: outcome.amount, currency: outcome.currency,
    });
    return { status: 'paye', alreadyConfirmed: Boolean(result?.alreadyConfirmed) };
  }
  // Session : open · completed · expired · cancelled. Paiement direct : + failed.
  const failedStatuses = usingSession ? ['expired', 'cancelled'] : ['failed', 'expired', 'cancelled'];
  if (failedStatuses.includes(outcome.status)) {
    run("UPDATE payment_intents SET status = 'echec', payload = ?, updated_at = ? WHERE id = ? AND status = 'en_attente'",
      JSON.stringify({ ...stored, providerStatus: outcome.status }).slice(0, 4000), now(), intent.id);
    if (intent.invoice_id == null && stored.kind === RESOURCE_PURCHASE_KIND) {
      failResourcePurchase(intent, { status: outcome.status, failure_message: null });
    }
    if (intent.invoice_id == null && stored.kind === 'admission') {
      failAdmissionOptgatewayPayment(stored.admissionId, intent.reference);
    }
    return { status: 'echec' };
  }
  return { status: intent.status, providerStatus: outcome.status };
}

/**
 * Traite un webhook OPT Gateway. La signature est vérifiée avec le secret de la passerelle
 * de l'intention avant toute action. Retourne un code HTTP et un résumé sans donnée client.
 */
export async function handleOptgatewayWebhook(rawBody, signatureHeader) {
  let event;
  try { event = JSON.parse(rawBody || '{}'); } catch { return { status: 400, body: { error: 'corps_invalide' } }; }
  const decision = decideOptgatewayEvent(String(event.type ?? ''));
  const paymentId = paymentIdFromEvent(event);
  const intent = paymentId
    ? get("SELECT * FROM payment_intents WHERE provider = 'optgateway' AND external_ref = ?", paymentId)
    : null;
  if (!intent) return { status: 200, body: { received: true, ignored: 'paiement_inconnu' } };

  const credentials = gatewayCredentials(payloadOf(intent).gatewayId);
  const valid = Boolean(credentials?.webhookSecret)
    && verifyWebhookSignature(rawBody, signatureHeader, credentials.webhookSecret);
  if (!valid) return { status: 401, body: { error: 'signature_invalide' } };
  if (decision === 'ignore') return { status: 200, body: { received: true, ignored: String(event.type ?? '') } };

  const result = await refreshOptgatewayIntent(intent);
  return { status: 200, body: { received: true, status: result.status } };
}

/**
 * Disponibilité pour le parent : établissement ouvert au paiement en ligne et au moins
 * une passerelle OPT Gateway prête pour le pays, par moyen.
 */
export function optgatewayAvailability(tenant) {
  const methods = {};
  for (const method of Object.keys(OPT_METHOD_LABELS)) {
    methods[method] = optgatewayUsable(tenant?.country_code, method).length > 0;
  }
  return { available: Object.values(methods).some(Boolean), methods };
}

/** Intentions OPT Gateway d'une facture pour le parent (sans clé ni secret). */
export function optgatewayIntentsOfInvoice(invoiceId, schoolId) {
  return all("SELECT * FROM payment_intents WHERE provider = 'optgateway' AND invoice_id = ? AND school_id = ? ORDER BY created_at DESC LIMIT 10", invoiceId, schoolId)
    .map((row) => ({ reference: row.reference, status: row.status, amountMinor: row.amount_minor, currency: row.currency,
      method: payloadOf(row).method ?? null, nextAction: payloadOf(row).nextAction ?? null, createdAt: row.created_at }));
}

