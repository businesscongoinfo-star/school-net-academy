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
import { run, get, now, uid, db } from './db.js';
import { publicAppUrl } from './env.js';
import { fromMinor, toMinor } from './money.js';
import { familyPaymentQuote } from './monerailsFees.js';
import { monerailsConfig, publicMonerailsCheckoutUrl } from './momo.js';
import { collectionTarget } from './paymentNetwork.js';
import { sendSms, sendWhatsApp } from './platform.js';
import { notifyStaff, emailTo } from './notify.js';
import { channelEnabled } from './settings.js';
import { deferConfirmedFeePayment } from './superadmin-alerts.js';

/** Devises intégrées : ne jamais remplacer une devise sans convertir le montant. */
const SUPPORTED = ['XAF', 'XOF', 'GNF', 'CDF', 'KES', 'GHS', 'UGX', 'TZS', 'RWF'];
const chargeCurrencyOf = (currency) => {
  const code = String(currency ?? 'XAF').toUpperCase();
  return SUPPORTED.includes(code) ? code : null;
};


/** Monerails n'accepte que 20 métadonnées au plus, toutes sous forme texte. */
export function monerailsMetadata(values = {}) {
  const entries = Object.entries(values && typeof values === 'object' ? values : {})
    .filter(([key, value]) => key.trim() && value !== null && value !== undefined);
  const stringify = (value) => {
    if (typeof value === 'string') return value.slice(0, 500);
    if (typeof value === 'object') {
      try { return JSON.stringify(value).slice(0, 500); } catch { return ''; }
    }
    return String(value).slice(0, 500);
  };
  const result = {};
  const kind = entries.find(([key]) => key === 'kind');
  if (kind) result.kind = stringify(kind[1]);
  for (const [key, value] of entries) {
    if (key === 'kind' || Object.keys(result).length >= 20) continue;
    result[key.slice(0, 64)] = stringify(value);
  }
  return result;
}

/**
 * Ouvre une session de paiement Monerails pour une école.
 * `kind` sert au webhook : `admission` (frais d'inscription) ou `invoice`.
 */
export async function startSchoolCheckout({
  tenant, amountMinor, currency, title, description, kind, metadata = {},
  includeProviderMetadata = true,
  successUrl, cancelUrl, msisdn = null, reference = null,
  operator = null, quote = null,
}) {
  // Avec un opérateur : Mobile Money. Sans opérateur : page hébergée (tous moyens), vérifié seulement « au moins un moyen autorisé ».
  const target = collectionTarget(tenant, { method: operator ? 'mobile_money' : null });
  if (!target.ok) return { ok: false, error: target.reason };
  if (target.provider.adapter !== 'monerails') {
    return { ok: false, error: 'Pour la RDC, les encaissements en ligne passent par OPT Gateway : utilisez le paiement OPT Gateway.' };
  }
  const config = monerailsConfig();
  if (!config.apiKey) return { ok: false, error: "Le paiement en ligne n'est pas configuré (clé Monerails absente)." };

  const chargeCurrency = chargeCurrencyOf(currency);
  if (!chargeCurrency) return { ok: false, error: `La devise ${String(currency || '').toUpperCase()} n’est pas encore prise en charge pour ce paiement en ligne. Contactez l’établissement pour un autre moyen de paiement.` };
  if (kind === 'admission' && (!quote || !operator || quote.currency !== chargeCurrency || quote.operator !== String(operator).toUpperCase())) {
    return { ok: false, error: 'Un devis Monerails valide et un opérateur Mobile Money sont requis pour ce paiement.' };
  }
  const amount = Math.max(1, Math.round(Number(amountMinor) || 0));
  if (kind === 'admission' && amount !== quote.totalMinor) {
    return { ok: false, error: 'Le montant du checkout ne correspond pas au devis affiché.' };
  }
  const ref = reference || `ENC-${uid('pay').slice(-10).toUpperCase()}`;
  const feeMetadata = quote ? {
    feeModel: 'monerails-public-v1', principalMinor: quote.principalMinor,
    totalMinor: quote.totalMinor, currency: quote.currency,
    operator: quote.operator, operatorLabel: quote.operatorLabel,
    country: quote.country, collectionBps: quote.collectionBps, payoutBps: quote.payoutBps,
    collectionFeeMinor: quote.collectionFeeMinor, payoutFeeMinor: quote.payoutFeeMinor,
    surchargeMinor: quote.surchargeMinor, scheduleVersion: quote.scheduleVersion,
    feeSource: quote.source, netAfterCollectionMinor: quote.netAfterCollectionMinor,
    roundingReserveMinor: quote.roundingReserveMinor,
  } : {};
  let intent = get('SELECT * FROM payment_intents WHERE reference = ? AND school_id = ? AND provider = ?', ref, tenant.id, 'monerails');
  let intentPayload = {};
  if (intent) {
    try { intentPayload = JSON.parse(intent.payload || '{}'); } catch { /* ancienne intention */ }
    if (intent.invoice_id || intentPayload.kind !== kind || Number(intent.amount_minor) !== amount
        || String(intent.currency).toUpperCase() !== chargeCurrency
        || (kind === 'admission' && (intentPayload.admissionId !== metadata.admissionId
          || String(intentPayload.operator ?? '').toUpperCase() !== String(operator).toUpperCase()
          || Number(intentPayload.principalMinor) !== Number(quote?.principalMinor)))) {
      return { ok: false, error: 'La référence de paiement existe avec un montant ou un type différent.' };
    }
    if (intent.status === 'paye') return {
      ok: true, alreadyPaid: true, reference: ref, url: intentPayload.checkoutUrl ?? null,
      amount, currency: chargeCurrency, quote, provider: 'monerails',
    };
    if (intent.status !== 'en_attente') return {
      ok: false, definitive: true, reference: ref, error: 'Cette tentative Monerails est déjà terminée. Créez une nouvelle tentative.',
    };
    if (intent.external_ref && typeof intentPayload.checkoutUrl === 'string') return {
      ok: true, reference: ref, url: intentPayload.checkoutUrl, amount, currency: chargeCurrency,
      quote, mode: config.apiKey.startsWith('mr_live_') ? 'live' : 'test', provider: 'monerails',
    };
  } else {
    const ts = now();
    const pendingPayload = { ...metadata, kind, ...feeMetadata, status: 'creating', checkoutUrl: null };
    db.exec('BEGIN IMMEDIATE');
    try {
      intent = get('SELECT * FROM payment_intents WHERE reference = ? AND school_id = ? AND provider = ?', ref, tenant.id, 'monerails');
      if (!intent) {
        run(
          `INSERT INTO payment_intents (id, reference, school_id, invoice_id, student_id, provider, msisdn,
             amount_minor, currency, status, external_ref, payload, created_at, updated_at, confirmed_at)
           VALUES (?, ?, ?, NULL, NULL, 'monerails', ?, ?, ?, 'en_attente', NULL, ?, ?, ?, NULL)`,
          uid('pmi'), ref, tenant.id, msisdn, amount, chargeCurrency,
          JSON.stringify(pendingPayload), ts, ts,
        );
        intent = get('SELECT * FROM payment_intents WHERE reference = ? AND school_id = ? AND provider = ?', ref, tenant.id, 'monerails');
      }
      db.exec('COMMIT');
      intentPayload = pendingPayload;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  const pendingPayload = { ...intentPayload, ...metadata, kind, ...feeMetadata, status: 'creating', checkoutUrl: null };
  const updatePending = (changes, status = 'en_attente') => {
    const next = { ...pendingPayload, ...changes };
    run('UPDATE payment_intents SET status = ?, payload = ?, updated_at = ? WHERE id = ? AND status = \'en_attente\'',
      status, JSON.stringify(next).slice(0, 4000), now(), intent.id);
    return next;
  };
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
        countries: [String(tenant?.country_code || config.country).toUpperCase()],
        title: String(title ?? 'Frais scolaires').slice(0, 80),
        description: String(description ?? '').slice(0, 200) || undefined,
        success_url: successUrl,
        cancel_url: cancelUrl,
        client_reference: ref,
        ...(operator ? { operators: [String(operator).toUpperCase()] } : {}),
        // Only the server-generated reference is required for signed-webhook
        // reconciliation. Resource purchases omit provider metadata entirely;
        // their session ID and reference are stored in the local payment intent.
        ...(includeProviderMetadata ? { metadata: monerailsMetadata({ reference: ref }) } : {}),
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const code = payload?.error?.code ?? `http_${response.status}`;
      const text = payload?.error?.message ?? JSON.stringify(payload).slice(0, 160);
      const error = `Monerails : ${code} — ${text}`.slice(0, 240);
      if (response.status >= 500 || response.status === 408 || response.status === 429) {
        updatePending({ lastError: error, status: `http_${response.status}` });
        return { ok: false, uncertain: true, reference: ref, error };
      }
      updatePending({ lastError: error, status: `http_${response.status}` }, 'echec');
      return { ok: false, definitive: true, reference: ref, error };
    }
    const session = payload?.data?.object ?? payload?.data ?? payload;
    const rawExternalRef = session?.id ?? session?.session_id ?? null;
    const externalRef = typeof rawExternalRef === 'string' ? rawExternalRef.trim() : null;
    const sessionAmount = Number(session?.amount);
    const sessionCurrency = String(session?.currency ?? '').toUpperCase();
    const sessionReference = String(session?.client_reference ?? '');
    const sessionStatus = String(session?.status ?? '').toLowerCase();
    const checkoutUrl = publicMonerailsCheckoutUrl(session?.url ?? session?.checkout_url ?? session?.checkoutUrl);
    const validStatus = ['open', 'complete', 'completed', 'succeeded', 'paid', 'successful', 'expired', 'canceled', 'cancelled']
      .includes(sessionStatus);
    const coherent = externalRef && externalRef.length <= 200
      && Number.isSafeInteger(sessionAmount) && sessionAmount === amount
      && sessionCurrency === chargeCurrency && sessionReference === ref && validStatus
      && (sessionStatus !== 'open' || checkoutUrl);
    if (!coherent) {
      const error = 'Monerails a renvoyé une session incomplète ou incohérente. Vérifiez son statut avant toute nouvelle tentative.';
      updatePending({ lastError: error, status: sessionStatus || 'unknown' });
      return { ok: false, uncertain: true, reference: ref, error };
    }
    const ts = now();
    const paid = ['complete', 'completed', 'succeeded', 'paid', 'successful'].includes(sessionStatus);
    const completedPayload = { ...pendingPayload, status: sessionStatus, checkoutUrl: checkoutUrl ?? null };
    run('UPDATE payment_intents SET external_ref = ?, payload = ?, updated_at = ? WHERE id = ? AND status = \'en_attente\'',
      externalRef, JSON.stringify(completedPayload).slice(0, 4000), ts, intent.id);
    return {
      ok: true, alreadyPaid: paid, reference: ref, url: paid ? null : checkoutUrl,
      externalRef, session, amount, currency: chargeCurrency, quote,
      mode: config.apiKey.startsWith('mr_live_') ? 'live' : 'test', provider: 'monerails',
    };
  } catch (error) {
    const message = `Monerails injoignable : ${String(error?.message ?? error).slice(0, 180)}`;
    updatePending({ lastError: message, status: 'transport_indetermine' });
    return { ok: false, uncertain: true, reference: ref, error: message };
  }
}

/**
 * Frais d'inscription en ligne : ouvre le paiement pour un dossier.
 * La famille est renvoyée sur son dossier avec le résultat.
 */
export async function startAdmissionCheckout({ tenant, admission, amountMinor, operator, reference = null, quote: savedQuote = null }) {
  const currency = String(tenant?.currency ?? 'XAF').toUpperCase();
  const principalMinor = Math.round(Number(amountMinor ?? toMinor(admission.test_fee ?? 0, currency)));
  if (principalMinor <= 0) return { ok: false, error: "Cet établissement ne demande pas de frais d'inscription." };
  const computedQuote = familyPaymentQuote({
    principalMinor, country: tenant?.country_code, currency, operator,
  });
  const quote = savedQuote && savedQuote.principalMinor === principalMinor
    && savedQuote.currency === currency && savedQuote.operator === String(operator).toUpperCase()
    ? savedQuote : computedQuote;
  if (!quote) return { ok: false, error: `Aucun tarif Monerails vérifié pour ${tenant?.country_code ?? 'ce pays'} / ${operator ?? 'cet opérateur'}. Le paiement en ligne est bloqué.` };
  const base = publicAppUrl();
  const token = admission.public_token;
  return startSchoolCheckout({
    tenant,
    amountMinor: quote.totalMinor,
    currency,
    title: `Frais d'inscription — ${tenant.name}`,
    description: `${admission.student_name} · principal ${quote.principalMinor} + frais réseau ${quote.surchargeMinor} ${currency}`,
    kind: 'admission',
    metadata: { admissionId: admission.id, admissionReference: admission.reference },
    successUrl: `${base}/dossier/${token}?paiement=succes`,
    cancelUrl: `${base}/dossier/${token}?paiement=annule`,
    msisdn: admission.guardian_phone ?? null,
    reference,
    operator: quote.operator,
    quote,
  });
}

/**
 * Confirme un encaissement d'école (après webhook ou vérification).
 * Idempotent : un dossier déjà payé n'est jamais recrédité.
 */
export function confirmSchoolCollection(intent, providerObject = null) {
  let admission;
  let tenant;
  let principalMinor = 0;
  let currency = String(intent.currency ?? 'XAF').toUpperCase();
  let confirmation;
  const ts = now();
  db.exec('BEGIN IMMEDIATE');
  try {
    const current = get('SELECT * FROM payment_intents WHERE id = ?', intent.id);
    if (!current) { db.exec('ROLLBACK'); return { ok: false, error: 'Paiement introuvable.' }; }
    if (current.status === 'paye') { db.exec('COMMIT'); return { ok: true, alreadyConfirmed: true }; }
    let payload = {};
    try { payload = JSON.parse(current.payload || '{}'); } catch { /* format ancien */ }
    if (payload.kind !== 'admission') {
      db.exec('ROLLBACK');
      return { ok: false, error: `Type d'encaissement non géré : ${payload.kind ?? 'inconnu'}` };
    }
    admission = get('SELECT * FROM admissions WHERE id = ?', payload.admissionId);
    if (!admission) { db.exec('ROLLBACK'); return { ok: false, error: 'Dossier d’inscription introuvable.' }; }
    principalMinor = Number.isSafeInteger(Number(payload.principalMinor)) && Number(payload.principalMinor) > 0
      ? Number(payload.principalMinor) : Number(current.amount_minor) || 0;
    currency = String(current.currency ?? 'XAF').toUpperCase();
    const providerFee = Number(providerObject?.payment?.fee ?? providerObject?.fee);
    const feeKnown = Number.isSafeInteger(providerFee) && providerFee >= 0;
    const reportedNet = Number(providerObject?.net ?? providerObject?.payment?.net);
    const collectionNetMinor = Number.isSafeInteger(reportedNet) && reportedNet >= 0
      ? reportedNet : feeKnown ? Math.max(0, Number(current.amount_minor) - providerFee) : null;
    const expectedPayoutFeeMinor = Number(payload.payoutFeeMinor) || 0;
    confirmation = {
      ...payload,
      providerFee: {
        collectionFeeMinor: feeKnown ? providerFee : null,
        collectionNetMinor,
        feeConfirmed: feeKnown,
        payoutFeeCoverageShortfallMinor: collectionNetMinor === null ? null
          : Math.max(0, principalMinor + expectedPayoutFeeMinor - collectionNetMinor),
        payoutFeeReserveMinor: expectedPayoutFeeMinor,
        confirmedAt: ts,
      },
      providerObject: providerObject ? {
        id: providerObject.id ?? null, status: providerObject.status ?? null,
        amount: providerObject.amount ?? null, currency: providerObject.currency ?? null,
        payment: providerObject.payment ? {
          collection: providerObject.payment.collection ?? null,
          fee: providerObject.payment.fee ?? null, amount: providerObject.payment.amount ?? null,
          net: providerObject.payment.net ?? null,
        } : null,
        fee: providerObject.fee ?? null, net: providerObject.net ?? null,
      } : null,
    };
    const schoolAmount = fromMinor(principalMinor, currency);
    const payment = get('SELECT id FROM admission_payments WHERE admission_id = ? AND reference = ?', admission.id, current.reference);
    if (payment) {
      run("UPDATE admission_payments SET amount = ?, currency = ?, status = 'paye', confirmed_at = ? WHERE id = ?",
        schoolAmount, currency, ts, payment.id);
    } else {
      run(
        `INSERT INTO admission_payments (id, admission_id, school_id, reference, amount, currency, method,
           provider, phone, status, created_at, confirmed_at)
         VALUES (?, ?, ?, ?, ?, ?, 'Mobile Money', 'monerails', ?, 'paye', ?, ?)`,
        uid('adp'), admission.id, admission.school_id, current.reference, schoolAmount,
        currency, current.msisdn ?? admission.guardian_phone ?? null, ts, ts,
      );
    }
    run(
      `UPDATE admissions SET test_fee_status = 'paye', test_fee_method = 'Mobile Money',
         test_fee_paid_at = ?, updated_at = ? WHERE id = ?`,
      ts, ts, admission.id,
    );
    run("UPDATE payment_intents SET status = 'paye', confirmed_at = ?, updated_at = ?, payload = ? WHERE id = ?",
      ts, ts, JSON.stringify(confirmation).slice(0, 4000), current.id);
    tenant = get('SELECT id, name, email, phone FROM tenants WHERE id = ?', admission.school_id);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  const schoolAmount = fromMinor(principalMinor, currency);
  deferConfirmedFeePayment({
    tenantId: admission.school_id, reference: intent.reference,
    amount: schoolAmount, currency, studentName: admission.student_name,
    source: 'frais d’inscription confirmés en ligne',
  });
  notifyStaff({
    schoolId: admission.school_id,
    roles: ['admin'],
    kind: 'paiement',
    title: 'Frais d’inscription payés en ligne',
    body: `${admission.student_name} (dossier ${admission.reference}) : ${schoolAmount} ${currency} de frais scolaires confirmés.`,
    link: '/app/inscriptions',
  }).catch(() => null);
  if (admission.guardian_phone) {
    const message = `SchoolNet : frais d'inscription de ${admission.student_name} bien recus (${schoolAmount} ${currency}).`;
    sendSms({
      tenantId: admission.school_id, to: admission.guardian_phone, body: message,
      recipientType: 'parent', notificationKind: 'paiement',
    }).catch(() => null);
    if (channelEnabled('paiement', 'whatsapp', admission.school_id)) {
      sendWhatsApp({
        tenantId: admission.school_id, to: admission.guardian_phone, body: message,
        recipientType: 'parent', notificationKind: 'paiement',
      }).catch(() => null);
    }
  }
  if (admission.guardian_email) {
    emailTo({
      to: admission.guardian_email,
      name: admission.guardian_name,
      title: `Frais d'inscription réglés — ${tenant?.name ?? ''}`,
      body: `Paiement reçu pour ${admission.student_name} (dossier ${admission.reference}). `
        + `Principal scolaire : ${schoolAmount} ${currency}. Les frais Monerails sont distincts.`,
      ctaPath: `/dossier/${admission.public_token}`,
      ctaLabel: 'Voir mon dossier',
    }).catch(() => null);
  }
  return { ok: true, kind: 'admission', admission, tenant, principalMinor,
    providerFee: confirmation.providerFee };
}

/** Échec confirmé par Monerails : libère le dossier pour une nouvelle tentative. */
export function failSchoolCollection(intent, providerObject = null) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const current = get('SELECT * FROM payment_intents WHERE id = ?', intent.id);
    if (!current || current.status === 'paye') { db.exec('COMMIT'); return { ok: false, alreadyPaid: Boolean(current) }; }
    let payload = {};
    try { payload = JSON.parse(current.payload || '{}'); } catch { /* format ancien */ }
    if (payload.kind !== 'admission') { db.exec('ROLLBACK'); return { ok: false }; }
    const ts = now();
    payload.failure = {
      code: providerObject?.failure_code ?? providerObject?.status ?? 'failed',
      message: providerObject?.failure_message ?? null, at: ts,
    };
    run("UPDATE payment_intents SET status = 'echec', payload = ?, updated_at = ? WHERE id = ?",
      JSON.stringify(payload).slice(0, 4000), ts, current.id);
    run("UPDATE admission_payments SET status = 'echec' WHERE reference = ? AND admission_id = ? AND status = 'en_attente'",
      current.reference, payload.admissionId);
    const pending = get("SELECT 1 AS x FROM admission_payments WHERE admission_id = ? AND status = 'en_attente' LIMIT 1", payload.admissionId);
    const paid = get("SELECT 1 AS x FROM admission_payments WHERE admission_id = ? AND status = 'paye' LIMIT 1", payload.admissionId);
    if (!pending && !paid) run("UPDATE admissions SET test_fee_status = 'a_payer', test_fee_method = NULL, updated_at = ? WHERE id = ?",
      ts, payload.admissionId);
    db.exec('COMMIT');
    return { ok: true, status: 'echec' };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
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
  const session = payload?.data?.object ?? payload?.data ?? payload;
  const status = String(session?.status ?? session?.payment_status ?? '').toLowerCase();
  if (['complete', 'completed', 'succeeded', 'paid', 'successful'].includes(status)) {
    let intentPayload = {};
    try { intentPayload = JSON.parse(intent.payload || '{}'); } catch { /* ancienne intention */ }
    const rawAmount = session?.amount ?? session?.payment?.amount;
    const received = Number(rawAmount);
    const receivedCurrency = session?.currency ?? session?.payment?.currency;
    if (intentPayload.kind === 'admission'
        && (!Number.isSafeInteger(received) || received <= 0 || received !== Number(intent.amount_minor))) {
      return { ok: false, state: 'incoherent', error: 'Le montant Monerails est absent ou ne correspond pas au total du devis.' };
    }
    if (intentPayload.kind === 'admission'
        && (!receivedCurrency || String(receivedCurrency).toUpperCase() !== String(intent.currency).toUpperCase())) {
      return { ok: false, state: 'incoherent', error: 'La devise Monerails est absente ou ne correspond pas au devis.' };
    }
    if (Number.isSafeInteger(received) && received > 0 && received !== Number(intent.amount_minor)) {
      return { ok: false, state: 'incoherent', error: 'Le montant Monerails ne correspond pas au total du devis.' };
    }
    if (receivedCurrency && String(receivedCurrency).toUpperCase() !== String(intent.currency).toUpperCase()) {
      return { ok: false, state: 'incoherent', error: 'La devise Monerails ne correspond pas au devis.' };
    }
    const result = confirmSchoolCollection(intent, session);
    return { ok: result.ok, state: 'paye', result };
  }
  if (['expired', 'failed', 'canceled', 'cancelled'].includes(status)) {
    const result = failSchoolCollection(intent, session);
    return { ok: false, state: 'echec', result };
  }
  return { ok: false, state: 'en_attente' };
}
