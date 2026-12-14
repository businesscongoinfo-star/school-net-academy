/**
 * Abonnements payés en ligne.
 *
 * Un établissement peut payer son abonnement directement depuis le site public
 * ou depuis son espace : on crée une session Monerails (Mobile Money ou carte,
 * tous les pays couverts), et c'est le **webhook signé** qui active l'abonnement.
 * Aucun paiement n'est jamais activé sur la foi d'un navigateur.
 *
 * L'accès est ensuite piloté par `accessState()` : `paid_until` dépassé →
 * l'API répond 402 et l'espace se ferme jusqu'au paiement suivant.
 */
import { all, run, get, now, uid } from './db.js';
import { convert, planById, PLANS } from './platform.js';
import { monerailsConfig } from './momo.js';
import { countryOnline, onlineCountryName } from './paymentNetwork.js';

/** Référence lisible d'un abonnement : SUB-2026-00042. */
export function subscriptionReference() {
  const year = new Date().getFullYear();
  const row = get('SELECT COUNT(*) AS c FROM subscriptions WHERE reference LIKE ?', `SUB-${year}-%`);
  let n = (Number(row?.c) || 0) + 1;
  let reference = `SUB-${year}-${String(n).padStart(5, '0')}`;
  while (get('SELECT 1 AS x FROM subscriptions WHERE reference = ?', reference)) {
    n += 1;
    reference = `SUB-${year}-${String(n).padStart(5, '0')}`;
  }
  return reference;
}

const addDays = (days) => new Date(Date.now() + days * 86400000).toISOString();

/**
 * Active (ou prolonge) l'abonnement d'un établissement.
 *
 * Prolongation : si l'abonnement est encore valable, la nouvelle période part de
 * la fin de la précédente (on ne fait jamais perdre au client les jours payés).
 */
export function activateSubscription({ tenant, plan, method = 'mobile_money', phone = null, reference = null }) {
  const currentEnd = tenant.paid_until ? new Date(tenant.paid_until).getTime() : 0;
  const startMs = Number.isFinite(currentEnd) && currentEnd > Date.now() ? currentEnd : Date.now();
  const days = plan.id === 'universite' ? 365 : 30;
  const periodStart = new Date(startMs).toISOString();
  const periodEnd = new Date(startMs + days * 86400000).toISOString();
  const id = uid('sub');
  const currency = tenant.currency || 'XAF';
  const localAmount = convert(plan.priceFcfa, currency);
  const finalReference = reference || subscriptionReference();
  run(
    `INSERT INTO subscriptions (id, reference, tenant_id, plan, amount, amount_fcfa, currency, method,
       status, period_start, period_end, payer_phone, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'paye', ?, ?, ?, ?, ?)`,
    id, finalReference, tenant.id, plan.id, localAmount, plan.priceFcfa, currency, method,
    periodStart, periodEnd, phone ?? null,
    `Abonnement ${plan.name} — ${tenant.name} (${plan.priceFcfa} FCFA)`, now(),
  );
  run(
    "UPDATE tenants SET status = 'actif', plan = ?, seats = ?, paid_until = ?, updated_at = ? WHERE id = ?",
    plan.id, plan.seats, periodEnd, now(), tenant.id,
  );
  return get('SELECT * FROM subscriptions WHERE id = ?', id);
}

/**
 * Ouvre une session de paiement Monerails pour un abonnement.
 *
 * Aucune restriction de pays : la page affiche **tous** les moyens disponibles
 * pour le pays du payeur (Mobile Money opérateur par opérateur, et la carte).
 * La référence est enregistrée dans `payment_intents` (sans facture d'élève) :
 * le webhook la retrouve pour activer l'abonnement.
 */
export async function startSubscriptionCheckout({ tenant, plan, phone = null, months = 1 }) {
  const config = monerailsConfig();
  if (!config.apiKey) {
    return {
      ok: false,
      error: "Le paiement en ligne n'est pas encore activé : la clé Monerails doit être enregistrée par l'administration.",
    };
  }
  const country = String(tenant.country_code ?? '').toUpperCase();
  if (country && !countryOnline(country)) {
    return {
      ok: false,
      error: `Le paiement en ligne est momentanément fermé pour ${onlineCountryName(country)}. `
        + "Écrivez-nous : nous activons votre pays ou réglons votre abonnement autrement.",
    };
  }
  const planInfo = planById(plan) ?? PLANS[0];
  const currency = String(tenant.currency || 'XAF').toUpperCase();
  // Ne pas changer silencieusement la devise : cela peut proposer un moyen de
  // paiement différent du pays de l’établissement ou masquer un prix différent.
  const supported = ['XAF', 'XOF', 'GNF', 'CDF', 'KES', 'GHS', 'UGX', 'TZS', 'RWF'];
  if (!supported.includes(currency)) return { ok: false, error: `La devise ${currency} n’est pas encore prise en charge pour ce paiement. Contactez notre équipe pour un autre moyen de règlement.` };
  const chargeCurrency = currency;
  const amount = Math.round(convert(planInfo.priceFcfa * Math.max(1, Number(months) || 1), chargeCurrency));

  const reference = `ABO-${uid('pay').slice(-10).toUpperCase()}`;
  const intentId = uid('pmi');
  const timestamp = now();
  const appUrl = (process.env.APP_URL || 'https://school-net-academy.onrender.com').replace(/\/$/, '');
  try {
    const response = await fetch(`${config.baseUrl}/checkout/sessions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': reference,
      },
      body: JSON.stringify({
        amount,
        currency: chargeCurrency,
        title: `Abonnement ${planInfo.name} — ${tenant.name}`,
        description: `${planInfo.name} · ${months > 1 ? `${months} mois` : '30 jours'} · School Net Academy`,
        success_url: `${appUrl}/paiement/succes?ref=${encodeURIComponent(reference)}`,
        cancel_url: `${appUrl}/paiement/annule?ref=${encodeURIComponent(reference)}`,
        client_reference: reference,
        metadata: {
          kind: 'subscription', tenantId: tenant.id, planId: planInfo.id,
          months: String(months),
        },
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const code = payload?.error?.code ?? `http_${response.status}`;
      const text = payload?.error?.message ?? JSON.stringify(payload).slice(0, 160);
      return { ok: false, error: `Monerails : ${code} — ${text}`.slice(0, 240) };
    }
    run(
      `INSERT INTO payment_intents (id, reference, school_id, invoice_id, student_id, provider, msisdn,
         amount_minor, currency, status, external_ref, payload, created_at, updated_at, confirmed_at)
       VALUES (?, ?, ?, NULL, NULL, 'monerails', ?, ?, ?, 'en_attente', ?, ?, ?, ?, NULL)`,
      intentId, reference, tenant.id, phone, amount, chargeCurrency,
      payload?.id ?? null,
      JSON.stringify({ kind: 'subscription', planId: planInfo.id, months, tenantName: tenant.name }),
      timestamp, timestamp,
    );
    return {
      ok: true,
      reference,
      url: payload?.url ?? null,
      amount,
      currency: chargeCurrency,
      plan: planInfo.id,
      mode: config.apiKey.startsWith('mr_live_') ? 'live' : 'test',
    };
  } catch (error) {
    return { ok: false, error: `Monerails injoignable : ${String(error?.message ?? error).slice(0, 180)}` };
  }
}

/**
 * Enregistre le motif d'un paiement refusé.
 *
 * Sans cela, le client ne voit qu'un « paiement refusé » anonyme et l'équipe ne
 * peut pas dire pourquoi (solde insuffisant, compte non activé, numéro d'un
 * autre opérateur, approbation non faite…). Le motif est celui du prestataire :
 * `failure_code` et `failure_message` de Monerails.
 */
export function noteIntentFailure(intent, { code = null, message = null, status = 'echec' } = {}) {
  let payload = {};
  try { payload = JSON.parse(intent.payload || '{}'); } catch { /* format ancien */ }
  payload.failure = { code, message, at: now() };
  run('UPDATE payment_intents SET status = ?, payload = ?, updated_at = ? WHERE id = ?',
    status, JSON.stringify(payload), now(), intent.id);
  return payload.failure;
}

/** Abonnement correspondant à une référence de paiement (webhook, page de retour). */
export function subscriptionIntent(reference) {
  const intent = get('SELECT * FROM payment_intents WHERE reference = ?', String(reference ?? ''));
  if (!intent) return null;
  let payload = {};
  try { payload = JSON.parse(intent.payload || '{}'); } catch { /* ancien format */ }
  return { intent, payload };
}

/** Active l'abonnement d'une intention payée. Idempotent. */
export function activateFromIntent(intent) {
  const tenant = get('SELECT * FROM tenants WHERE id = ?', intent.school_id);
  if (!tenant) return { ok: false, error: 'Établissement introuvable.' };
  if (intent.status === 'paye') return { ok: true, alreadyConfirmed: true, tenant };
  let payload = {};
  try { payload = JSON.parse(intent.payload || '{}'); } catch { /* format ancien */ }
  const plan = planById(payload.planId) ?? planById(tenant.plan) ?? PLANS[0];
  const subscription = activateSubscription({
    tenant, plan, method: 'mobile_money', phone: intent.msisdn ?? null,
  });
  run(
    "UPDATE payment_intents SET status = 'paye', confirmed_at = ?, updated_at = ? WHERE id = ?",
    now(), now(), intent.id,
  );
  return { ok: true, tenant: get('SELECT * FROM tenants WHERE id = ?', tenant.id), subscription, plan };
}

/** Libellé public d'une référence (page de retour, sans donnée sensible). */
export function publicSubscriptionState(reference) {
  const found = subscriptionIntent(reference);
  if (!found) return { found: false };
  const tenant = get('SELECT id, name, plan, status, paid_until FROM tenants WHERE id = ?', found.intent.school_id);
  return {
    found: true,
    status: found.intent.status === 'paye' ? 'paye' : found.intent.status === 'echec' ? 'echec' : 'en_attente',
    tenantName: tenant?.name ?? null,
    plan: found.payload.planId ?? tenant?.plan ?? null,
    paidUntil: tenant?.paid_until ?? null,
    amount: found.intent.amount_minor,
    currency: found.intent.currency,
    // Motif donné par l'opérateur (jamais de donnée personnelle au-delà).
    failure: found.payload.failure ?? null,
  };
}

/**
 * Vérifie un paiement d'abonnement **directement auprès de Monerails**
 * (serveur à serveur, avec la clé API) et active l'abonnement si le prestataire
 * confirme l'encaissement.
 *
 * Pourquoi : un webhook peut être refusé (secret différent, endpoint recréé) ou
 * retardé. Cette vérification ne dépend d'aucune donnée envoyée par le
 * navigateur : seul Monerails peut dire « cette session est payée ». Si l'API ne
 * répond pas ou ne reconnaît pas la session, on ne touche à rien et on le dit.
 */
export async function reconcileSubscription(reference) {
  const found = subscriptionIntent(reference);
  if (!found) return { ok: false, state: 'inconnu', error: 'Paiement introuvable.' };
  const { intent } = found;
  if (intent.status === 'paye') return { ok: true, state: 'paye', alreadyConfirmed: true };
  const config = monerailsConfig();
  if (!config.apiKey) return { ok: false, state: 'indetermine', error: "Clé Monerails absente." };
  if (!intent.external_ref) return { ok: false, state: 'indetermine', error: 'Session de paiement inconnue.' };
  let payload = null;
  try {
    const response = await fetch(`${config.baseUrl}/checkout/sessions/${encodeURIComponent(intent.external_ref)}`, {
      headers: { Authorization: `Bearer ${config.apiKey}` },
      signal: AbortSignal.timeout(15_000),
    });
    payload = await response.json().catch(() => null);
    if (!response.ok) {
      return { ok: false, state: 'indetermine', error: `Monerails : http_${response.status}` };
    }
  } catch (error) {
    return { ok: false, state: 'indetermine', error: `Monerails injoignable : ${String(error?.message ?? error).slice(0, 120)}` };
  }
  const status = String(payload?.status ?? payload?.payment_status ?? '').toLowerCase();
  const paid = ['complete', 'completed', 'succeeded', 'paid', 'successful'].includes(status);
  const failed = ['expired', 'failed', 'canceled', 'cancelled'].includes(status);
  if (paid) {
    const activated = activateFromIntent(intent);
    return { ok: activated.ok, state: 'paye', activated };
  }
  if (failed) {
    const failure = noteIntentFailure(intent, {
      code: payload?.failure_code ?? payload?.status ?? 'failed',
      message: payload?.failure_message ?? null,
    });
    return { ok: false, state: 'echec', failure };
  }
  return { ok: false, state: 'en_attente' };
}

/**
 * Repasse sur les intentions d'abonnement en attente des derniers jours.
 * Utilisé par l'équipe (console) quand un webhook n'est pas arrivé.
 */
export async function reconcilePendingSubscriptions({ days = 7, limit = 25 } = {}) {
  const since = new Date(Date.now() - days * 86400000).toISOString();
  const rows = all(
    `SELECT reference FROM payment_intents
      WHERE provider = 'monerails' AND invoice_id IS NULL AND status = 'en_attente'
        AND created_at >= ? ORDER BY created_at DESC LIMIT ?`,
    since, limit,
  );
  const results = [];
  for (const row of rows) {
    const outcome = await reconcileSubscription(row.reference);
    if (outcome.state === 'paye' && !outcome.alreadyConfirmed) results.push({ reference: row.reference, activated: true });
  }
  return { checked: rows.length, activated: results.length, items: results };
}
