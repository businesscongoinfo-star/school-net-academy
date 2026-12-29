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
import { fromMinor } from './money.js';
import { gatewayCredentials, optgatewayUsable } from './paymentNetwork.js';
import {
  createPayment, retrievePayment, paymentSucceeded, paymentIdFromEvent,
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
function newOptReference() {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const reference = `OPT-${new Date().getFullYear()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    if (!get('SELECT id FROM payment_intents WHERE reference = ?', reference)) return reference;
  }
  throw fail('Référence de paiement indisponible, réessayez.', 503);
}

function payloadOf(intent) {
  try { return JSON.parse(intent.payload || '{}'); } catch { return {}; }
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
  const payment = await retrievePayment({ apiKey: credentials.apiKey, paymentId: intent.external_ref });
  const expected = { reference: intent.reference, currency: intent.currency, amount: fromMinor(intent.amount_minor, intent.currency) };
  if (paymentSucceeded(payment, expected)) {
    // Abonnement de l'école : activé seulement après relecture du montant exact.
    if (intent.invoice_id == null && stored.kind === 'subscription') {
      const activated = activateFromIntent(intent);
      if (!activated.ok) return { status: 'incoherent', error: activated.error ?? 'Activation impossible.' };
      return { status: 'paye', alreadyConfirmed: Boolean(activated.alreadyConfirmed) };
    }
    const result = await confirmIntent(intentOf(intent.reference, intent.school_id), null, {
      id: payment.id, status: payment.status, amount: payment.amount, currency: payment.currency,
    });
    return { status: 'paye', alreadyConfirmed: Boolean(result?.alreadyConfirmed) };
  }
  if (['failed', 'expired', 'cancelled'].includes(payment.status)) {
    run("UPDATE payment_intents SET status = 'echec', payload = ?, updated_at = ? WHERE id = ? AND status = 'en_attente'",
      JSON.stringify({ ...stored, providerStatus: payment.status }).slice(0, 4000), now(), intent.id);
    return { status: 'echec' };
  }
  return { status: intent.status, providerStatus: payment.status };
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

