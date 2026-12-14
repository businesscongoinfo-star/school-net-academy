/**
 * Encaissements en ligne d'un établissement (frais d'inscription, factures).
 *
 * Le principe est le même que pour les abonnements : la page Monerails prend le
 * paiement, le webhook signé (ou une vérification serveur à serveur) confirme
 * l'encaissement, et c'est seulement à ce moment que le dossier passe en
 * « payé » et que le montant entre dans le portefeuille de l'école.
 *
 * Aucune déclaration du navigateur n'est jamais acceptée comme un paiement.
 */
import { run, get, now, uid } from './db.js';
import { monerailsConfig } from './momo.js';
import { collectionTarget } from './paymentNetwork.js';
import { sendSms } from './platform.js';
import { notifyStaff, emailTo } from './notify.js';

/** Devises intégrées : ne jamais remplacer une devise sans convertir le montant. */
const SUPPORTED = ['XAF', 'XOF', 'GNF', 'CDF', 'KES', 'GHS', 'UGX', 'TZS', 'RWF'];
const chargeCurrencyOf = (currency) => {
  const code = String(currency ?? 'XAF').toUpperCase();
  return SUPPORTED.includes(code) ? code : null;
};

const appUrl = () => (process.env.APP_URL || 'https://school-net-academy.onrender.com').replace(/\/$/, '');

/**
 * Ouvre une session de paiement Monerails pour une école.
 * `kind` sert au webhook : `admission` (frais d'inscription) ou `invoice`.
 */
export async function startSchoolCheckout({
  tenant, amountMinor, currency, title, description, kind, metadata = {},
  successUrl, cancelUrl, msisdn = null, reference = null,
}) {
  const target = collectionTarget(tenant);
  if (!target.ok) return { ok: false, error: target.reason };
  if (target.provider.adapter !== 'monerails') {
    return { ok: false, error: `L'agrégateur « ${target.provider.label} » n'est pas encore branché pour encaisser.` };
  }
  const config = monerailsConfig();
  if (!config.apiKey) return { ok: false, error: "Le paiement en ligne n'est pas configuré (clé Monerails absente)." };

  const amount = Math.max(1, Math.round(Number(amountMinor) || 0));
  const chargeCurrency = chargeCurrencyOf(currency);
  if (!chargeCurrency) return { ok: false, error: `La devise ${String(currency || '').toUpperCase()} n’est pas encore prise en charge pour ce paiement en ligne. Contactez l’établissement pour un autre moyen de paiement.` };
  const ref = reference || `ENC-${uid('pay').slice(-10).toUpperCase()}`;
  try {
    const response = await fetch(`${config.baseUrl}/checkout/sessions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': ref,
      },
      body: JSON.stringify({
        amount,
        currency: chargeCurrency,
        title: String(title).slice(0, 80),
        description: String(description ?? '').slice(0, 200) || undefined,
        success_url: successUrl,
        cancel_url: cancelUrl,
        client_reference: ref,
        metadata: { ...metadata, kind },
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const code = payload?.error?.code ?? `http_${response.status}`;
      const text = payload?.error?.message ?? JSON.stringify(payload).slice(0, 160);
      return { ok: false, error: `Monerails : ${code} — ${text}`.slice(0, 240) };
    }
    const ts = now();
    run(
      `INSERT INTO payment_intents (id, reference, school_id, invoice_id, student_id, provider, msisdn,
         amount_minor, currency, status, external_ref, payload, created_at, updated_at, confirmed_at)
       VALUES (?, ?, ?, NULL, NULL, 'monerails', ?, ?, ?, 'en_attente', ?, ?, ?, ?, NULL)`,
      uid('pmi'), ref, tenant.id, msisdn, amount, chargeCurrency,
      payload?.id ?? null, JSON.stringify({ ...metadata, kind }), ts, ts,
    );
    return {
      ok: true, reference: ref, url: payload?.url ?? null, amount, currency: chargeCurrency,
      mode: config.apiKey.startsWith('mr_live_') ? 'live' : 'test', provider: 'monerails',
    };
  } catch (error) {
    return { ok: false, error: `Monerails injoignable : ${String(error?.message ?? error).slice(0, 180)}` };
  }
}

/**
 * Frais d'inscription en ligne : ouvre le paiement pour un dossier.
 * La famille est renvoyée sur son dossier avec le résultat.
 */
export async function startAdmissionCheckout({ tenant, admission, amountMinor }) {
  const fee = Math.round(Number(amountMinor ?? admission.test_fee ?? 0));
  if (fee <= 0) return { ok: false, error: "Cet établissement ne demande pas de frais d'inscription." };
  const base = appUrl();
  const token = admission.public_token;
  return startSchoolCheckout({
    tenant,
    amountMinor: fee,
    currency: tenant.currency,
    title: `Frais d'inscription — ${tenant.name}`,
    description: `${admission.student_name} · dossier ${admission.reference}`,
    kind: 'admission',
    metadata: { admissionId: admission.id, admissionReference: admission.reference },
    successUrl: `${base}/dossier/${token}?paiement=succes`,
    cancelUrl: `${base}/dossier/${token}?paiement=annule`,
    msisdn: admission.guardian_phone ?? null,
  });
}

/**
 * Confirme un encaissement d'école (après webhook ou vérification).
 * Idempotent : un dossier déjà payé n'est jamais recrédité.
 */
export function confirmSchoolCollection(intent) {
  let payload = {};
  try { payload = JSON.parse(intent.payload || '{}'); } catch { /* format ancien */ }
  if (intent.status === 'paye') return { ok: true, alreadyConfirmed: true };

  const ts = now();
  if (payload.kind === 'admission') {
    const admission = get('SELECT * FROM admissions WHERE id = ?', payload.admissionId);
    if (!admission) return { ok: false, error: 'Dossier d’inscription introuvable.' };
    run(
      `UPDATE admission_payments SET status = 'paye', confirmed_at = ?
        WHERE admission_id = ? AND reference = ?`,
      ts, admission.id, intent.reference,
    );
    if (!get("SELECT 1 AS x FROM admission_payments WHERE admission_id = ? AND status = 'paye'", admission.id)) {
      run(
        `INSERT INTO admission_payments (id, admission_id, school_id, reference, amount, currency, method,
           provider, phone, status, created_at, confirmed_at)
         VALUES (?, ?, ?, ?, ?, ?, 'Mobile Money', 'monerails', ?, 'paye', ?, ?)`,
        uid('adp'), admission.id, admission.school_id, intent.reference, intent.amount_minor,
        intent.currency, intent.msisdn ?? null, ts, ts,
      );
    }
    run(
      `UPDATE admissions SET test_fee_status = 'paye', test_fee_method = 'Mobile Money',
         test_fee_paid_at = ?, updated_at = ? WHERE id = ?`,
      ts, ts, admission.id,
    );
    run("UPDATE payment_intents SET status = 'paye', confirmed_at = ?, updated_at = ? WHERE id = ?",
      ts, ts, intent.id);

    // L'école voit le règlement apparaître dans son espace ; la famille reçoit
    // un e-mail de confirmation (et un SMS si la passerelle est active).
    const tenant = get('SELECT id, name, email, phone FROM tenants WHERE id = ?', admission.school_id);
    notifyStaff({
      schoolId: admission.school_id,
      roles: ['admin'],
      kind: 'paiement',
      title: 'Frais d’inscription payés en ligne',
      body: `${admission.student_name} (dossier ${admission.reference}) : ${intent.amount_minor} ${intent.currency} encaissés.`,
      link: '/app/inscriptions',
    }).catch(() => null);
    if (admission.guardian_phone) {
      sendSms({
        tenantId: admission.school_id,
        to: admission.guardian_phone,
        body: `SchoolNet : frais d'inscription de ${admission.student_name} bien recus (${intent.amount_minor} ${intent.currency}).`,
      }).catch(() => null);
    }
    void tenant;
    if (admission.guardian_email) {
      emailTo({
        to: admission.guardian_email,
        name: admission.guardian_name,
        title: `Frais d'inscription réglés — ${tenant?.name ?? ''}`,
        body: `Paiement reçu pour ${admission.student_name} (dossier ${admission.reference}). `
          + `Montant : ${intent.amount_minor} ${intent.currency}.`,
        ctaPath: `/dossier/${admission.public_token}`,
        ctaLabel: 'Voir mon dossier',
      }).catch(() => null);
    }
    return { ok: true, kind: 'admission', admission, tenant };
  }

  // Autres encaissements d'école : la facture est réglée par le circuit normal.
  return { ok: false, error: `Type d'encaissement non géré : ${payload.kind ?? 'inconnu'}` };
}

export const schoolChargeCurrency = chargeCurrencyOf;

/**
 * Vérifie un encaissement d'école auprès de Monerails (serveur à serveur).
 * Utilisé quand un webhook n'arrive pas : seul le prestataire peut confirmer.
 */
export async function reconcileSchoolCollection(reference) {
  const intent = get('SELECT * FROM payment_intents WHERE reference = ?', String(reference ?? ''));
  if (!intent) return { ok: false, state: 'inconnu', error: 'Paiement introuvable.' };
  if (intent.status === 'paye') return { ok: true, state: 'paye', alreadyConfirmed: true };
  const config = monerailsConfig();
  if (!config.apiKey || !intent.external_ref) return { ok: false, state: 'indetermine' };
  let payload = null;
  try {
    const response = await fetch(`${config.baseUrl}/checkout/sessions/${encodeURIComponent(intent.external_ref)}`, {
      headers: { Authorization: `Bearer ${config.apiKey}` },
      signal: AbortSignal.timeout(15_000),
    });
    payload = await response.json().catch(() => null);
    if (!response.ok) return { ok: false, state: 'indetermine', error: `Monerails : http_${response.status}` };
  } catch (error) {
    return { ok: false, state: 'indetermine', error: `Monerails injoignable : ${String(error?.message ?? error).slice(0, 120)}` };
  }
  const status = String(payload?.status ?? payload?.payment_status ?? '').toLowerCase();
  if (['complete', 'completed', 'succeeded', 'paid', 'successful'].includes(status)) {
    const result = confirmSchoolCollection(intent);
    return { ok: result.ok, state: 'paye', result };
  }
  if (['expired', 'failed', 'canceled', 'cancelled'].includes(status)) {
    run("UPDATE payment_intents SET status = 'echec', updated_at = ? WHERE id = ?", now(), intent.id);
    return { ok: false, state: 'echec' };
  }
  return { ok: false, state: 'en_attente' };
}
