import crypto from 'node:crypto';
import { all, db, get, now, run, uid } from './db.js';
import { emailTo } from './notify.js';
import { monerailsConfig, publicMonerailsCheckoutUrl } from './momo.js';
import { formatMinor } from './money.js';

export const RESOURCE_PURCHASE_KIND = 'resource_purchase';
/** Fournisseurs autorisés à confirmer un achat (Monerails ailleurs, OPT Gateway en RDC). */
const RESOURCE_PROVIDERS = ['monerails', 'optgateway'];
const TOKEN_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
const digest = (token) => crypto.createHash('sha256').update(token).digest('hex');

export function resourceIntentPayload(intent) {
  try { return JSON.parse(intent?.payload || '{}'); } catch { return {}; }
}

function providerFeeSnapshot(intent, payload, providerObject, timestamp) {
  const amount = Number(intent.amount_minor) || 0;
  const fee = Number(providerObject?.payment?.fee ?? providerObject?.fee);
  const feeKnown = Number.isSafeInteger(fee) && fee >= 0;
  const reportedNet = Number(providerObject?.net ?? providerObject?.payment?.net);
  const net = Number.isSafeInteger(reportedNet) && reportedNet >= 0
    ? reportedNet : feeKnown ? Math.max(0, amount - fee) : null;
  const payoutReserve = Number(payload.payoutFeeMinor) || 0;
  return {
    collectionFeeMinor: feeKnown ? fee : null,
    collectionNetMinor: net,
    feeConfirmed: feeKnown,
    payoutFeeCoverageShortfallMinor: net === null ? null : Math.max(0, Number(payload.principalMinor) + payoutReserve - net),
    payoutFeeReserveMinor: payoutReserve,
    confirmedAt: timestamp,
  };
}

function providerObjectSnapshot(providerObject) {
  if (!providerObject) return null;
  return {
    id: providerObject.id ?? null,
    status: providerObject.status ?? null,
    amount: providerObject.amount ?? null,
    currency: providerObject.currency ?? null,
    payment: providerObject.payment ? {
      collection: providerObject.payment.collection ?? null,
      fee: providerObject.payment.fee ?? null,
      amount: providerObject.payment.amount ?? null,
      net: providerObject.payment.net ?? null,
    } : null,
    fee: providerObject.fee ?? null,
    net: providerObject.net ?? null,
  };
}

/** Jeton aléatoire envoyé uniquement par e-mail; la base ne conserve que son hash. */
export function issueResourceDownloadToken(purchaseId, schoolId, { time = Date.now(), lifetimeMs = TOKEN_LIFETIME_MS } = {}) {
  if (!purchaseId || !schoolId || !Number.isFinite(time) || !Number.isFinite(lifetimeMs) || lifetimeMs <= 0) {
    throw new Error('Impossible de générer le lien sécurisé du document.');
  }
  const purchase = get("SELECT id FROM resource_purchases WHERE id = ? AND school_id = ? AND status = 'paye'",
    purchaseId, schoolId);
  if (!purchase) throw new Error('Achat confirmé introuvable.');
  const token = crypto.randomBytes(32).toString('hex');
  const createdAt = new Date(time).toISOString();
  const expiresAt = new Date(time + lifetimeMs).toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    // Un renvoi révoque les anciens liens e-mail; l'accès dans l'espace privé
    // continue de dépendre du compte et reste disponible.
    run('DELETE FROM resource_download_tokens WHERE purchase_id = ? AND school_id = ?', purchaseId, schoolId);
    run(`INSERT INTO resource_download_tokens(id,school_id,purchase_id,token_hash,expires_at,created_at)
      VALUES(?,?,?,?,?,?)`, uid('rdt'), schoolId, purchaseId, digest(token), expiresAt, createdAt);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return { token, expiresAt };
}

export async function sendResourcePurchaseEmail(purchaseId, schoolId) {
  const row = get(`SELECT p.id,p.reference,p.buyer_user_id,p.email_delivery_status,
      p.amount_minor,p.charged_minor,p.currency,p.confirmed_at,
      u.name AS buyer_name,u.email AS buyer_email,
      r.title AS resource_title,t.name AS school_name
    FROM resource_purchases p
    JOIN users u ON u.id=p.buyer_user_id
    JOIN learning_resources r ON r.id=p.resource_id AND r.school_id=p.school_id
    JOIN tenants t ON t.id=p.school_id
    WHERE p.id=? AND p.school_id=? AND p.status='paye'`, purchaseId, schoolId);
  if (!row?.buyer_email) return { status: 'echec', error: 'Adresse e-mail du compte acheteur introuvable.' };

  const { token } = issueResourceDownloadToken(purchaseId, schoolId);
  const amountMinor = Number(row.amount_minor) || 0;
  const totalMinor = Math.max(amountMinor, Number(row.charged_minor) || amountMinor);
  const currency = String(row.currency || 'XAF').toUpperCase();
  const delivery = await emailTo({
    to: row.buyer_email,
    name: row.buyer_name,
    title: `Votre reçu et document sont disponibles — ${row.school_name}`,
    body: `Votre achat « ${row.resource_title} » (${row.reference}) est confirmé. Code-barres Code 128 du reçu : ${row.reference}. Le reçu imprimable avec QR de vérification est disponible dans la boutique, onglet « Mes achats ». Le lien sécurisé de téléchargement expire dans sept jours.`,
    blocks: [
      { text: `Reçu officiel — code-barres Code 128 : ${row.reference}` },
      { text: `Établissement : ${row.school_name}` },
      { text: `Acheteur : ${row.buyer_name}` },
      { text: `Document : ${row.resource_title}` },
      { text: `Prix du document : ${formatMinor(amountMinor, currency)}` },
      ...(totalMinor > amountMinor ? [{ text: `Frais Monerails estimés : ${formatMinor(totalMinor - amountMinor, currency)}` }] : []),
      { text: `Total débité : ${formatMinor(totalMinor, currency)}` },
      { text: `Confirmation : ${row.confirmed_at || now()}` },
    ],
    ctaPath: `/api/resource-shop/email-download/${token}`,
    ctaLabel: 'Télécharger mon document',
    secondaryCtaPath: `/app/ressources?recu=${encodeURIComponent(row.reference)}`,
    secondaryCtaLabel: 'Voir et imprimer mon reçu',
    kind: 'ressource-pedagogique',
    sensitive: true,
  }).catch((error) => ({ status: 'echec', error: String(error?.message ?? error).slice(0, 240) }));
  const status = delivery?.status ?? 'echec';
  const sentAt = status === 'envoye' ? now() : null;
  run(`UPDATE resource_purchases SET email_delivery_status=?,
       email_sent_at=CASE WHEN ? IS NULL THEN email_sent_at ELSE ? END,
       updated_at=? WHERE id=? AND school_id=? AND status='paye'`,
    status, sentAt, sentAt, now(), purchaseId, schoolId);
  return { status, error: delivery?.error ?? null };
}

/**
 * Rapproche atomiquement un achat après webhook signé ou lecture Monerails
 * serveur-à-serveur. Le retour navigateur ne doit jamais appeler cette fonction
 * avec une déclaration de paiement : seul l'objet fourni par Monerails est admis.
 */
export async function confirmResourcePurchase(intent, providerObject = null) {
  let purchase = null;
  let tenantId = null;
  let buyerName = null;
  let alreadyConfirmed = false;
  const timestamp = now();
  db.exec('BEGIN IMMEDIATE');
  try {
    const current = get('SELECT * FROM payment_intents WHERE id=?', intent?.id);
    if (!current || !RESOURCE_PROVIDERS.includes(current.provider)) {
      db.exec('ROLLBACK');
      return { ok: false, error: 'Intention Monerails introuvable.' };
    }
    const payload = resourceIntentPayload(current);
    if (payload.kind !== RESOURCE_PURCHASE_KIND || !payload.resourcePurchaseId) {
      db.exec('ROLLBACK');
      return { ok: false, error: 'Cette intention ne correspond pas à un achat de document.' };
    }
    purchase = get(`SELECT * FROM resource_purchases
      WHERE id=? AND school_id=? AND reference=?`, payload.resourcePurchaseId, current.school_id, current.reference);
    if (!purchase || Number(purchase.amount_minor) !== Number(payload.principalMinor)
        || Number(purchase.charged_minor) !== Number(current.amount_minor)
        || String(purchase.currency).toUpperCase() !== String(current.currency).toUpperCase()) {
      db.exec('ROLLBACK');
      return { ok: false, error: 'Achat, montant ou devise incohérent.' };
    }
    if (current.status === 'paye' && purchase.status === 'paye') {
      db.exec('COMMIT');
      alreadyConfirmed = true;
      return { ok: true, alreadyConfirmed: true, purchaseId: purchase.id };
    }

    const nextPayload = {
      ...payload,
      principalMinor: Number(purchase.amount_minor),
      providerFee: providerFeeSnapshot(current, payload, providerObject, timestamp),
      providerObject: providerObjectSnapshot(providerObject),
    };
    run("UPDATE resource_purchases SET status='paye',confirmed_at=COALESCE(confirmed_at,?),updated_at=? WHERE id=? AND school_id=?",
      timestamp, timestamp, purchase.id, current.school_id);
    run("UPDATE payment_intents SET status='paye',external_ref=COALESCE(external_ref,?),confirmed_at=COALESCE(confirmed_at,?),updated_at=?,payload=? WHERE id=?",
      typeof providerObject?.id === 'string' ? providerObject.id : null,
      timestamp, timestamp, JSON.stringify(nextPayload).slice(0, 4000), current.id);
    tenantId = current.school_id;
    buyerName = get('SELECT name FROM users WHERE id=?', purchase.buyer_user_id)?.name ?? null;
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction déjà annulée */ }
    throw error;
  }

  // L'envoi d'e-mail est best-effort et ne change jamais la décision de paiement.
  // Le token n'est généré qu'une fois, après la première confirmation atomique.
  const email = await sendResourcePurchaseEmail(purchase.id, tenantId).catch((error) => ({
    status: 'echec', error: String(error?.message ?? error).slice(0, 240),
  }));
  return {
    ok: true,
    alreadyConfirmed,
    purchaseId: purchase.id,
    buyerName,
    emailDeliveryStatus: email?.status ?? 'echec',
  };
}

export function failResourcePurchase(intent, providerObject = null) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const current = get('SELECT * FROM payment_intents WHERE id=?', intent?.id);
    if (!current || !RESOURCE_PROVIDERS.includes(current.provider)) {
      db.exec('COMMIT');
      return { ok: false, found: false };
    }
    const payload = resourceIntentPayload(current);
    if (payload.kind !== RESOURCE_PURCHASE_KIND || !payload.resourcePurchaseId) {
      db.exec('ROLLBACK');
      return { ok: false, found: false };
    }
    const purchase = get('SELECT * FROM resource_purchases WHERE id=? AND school_id=? AND reference=?',
      payload.resourcePurchaseId, current.school_id, current.reference);
    if (!purchase) {
      db.exec('ROLLBACK');
      return { ok: false, found: false };
    }
    if (current.status === 'paye' || purchase.status === 'paye') {
      db.exec('COMMIT');
      return { ok: false, found: true, alreadyPaid: true };
    }
    const failure = {
      code: String(providerObject?.failure_code ?? providerObject?.status ?? 'failed').slice(0, 80),
      message: typeof providerObject?.failure_message === 'string' ? providerObject.failure_message.slice(0, 240) : null,
      at: now(),
    };
    run("UPDATE resource_purchases SET status='echec',updated_at=? WHERE id=? AND school_id=? AND status<>'paye'",
      failure.at, purchase.id, current.school_id);
    run("UPDATE payment_intents SET status='echec',updated_at=?,payload=? WHERE id=? AND status<>'paye'",
      failure.at, JSON.stringify({ ...payload, failure }).slice(0, 4000), current.id);
    db.exec('COMMIT');
    return { ok: true, found: true, status: 'echec', purchaseId: purchase.id };
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction déjà annulée */ }
    throw error;
  }
}

function stateForSession(status) {
  const value = String(status ?? '').toLowerCase();
  if (['complete', 'completed', 'succeeded', 'paid', 'successful'].includes(value)) return 'paye';
  if (['failed', 'expired', 'canceled', 'cancelled'].includes(value)) return 'echec';
  return 'en_attente';
}

/** Requête serveur-à-serveur; aucun paramètre de statut fourni par le navigateur. */
export async function reconcileResourcePurchase(intent) {
  if (!intent || intent.provider !== 'monerails') return { ok: false, state: 'inconnu' };
  if (intent.status === 'paye') return { ok: true, state: 'paye', alreadyConfirmed: true };
  if (!intent.external_ref) return { ok: true, state: 'en_attente', checkoutUrl: publicMonerailsCheckoutUrl(resourceIntentPayload(intent).checkoutUrl) };
  const config = monerailsConfig();
  if (!config.apiKey) return { ok: false, state: 'indetermine', error: 'Clé API Monerails absente.' };
  let response;
  let payload;
  try {
    response = await fetch(`${config.baseUrl}/checkout/sessions/${encodeURIComponent(intent.external_ref)}`, {
      headers: { Authorization: `Bearer ${config.apiKey}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    payload = await response.json().catch(() => null);
  } catch (error) {
    return { ok: false, state: 'indetermine', error: `Monerails injoignable : ${String(error?.message ?? error).slice(0, 120)}` };
  }
  if (!response.ok || !payload) return { ok: false, state: 'indetermine', error: `Vérification Monerails impossible (HTTP ${response.status}).` };
  const session = payload?.data?.object ?? payload?.data ?? payload;
  const amount = Number(session?.amount ?? session?.payment?.amount);
  if (session?.client_reference !== intent.reference
      || !Number.isSafeInteger(amount) || amount !== Number(intent.amount_minor)
      || String(session?.currency ?? session?.payment?.currency ?? '').toUpperCase() !== String(intent.currency).toUpperCase()
      || (session?.id && String(session.id) !== String(intent.external_ref))) {
    return { ok: false, state: 'incoherent', error: 'La session Monerails ne correspond pas à la référence, au montant ou à la devise attendue.' };
  }
  const state = stateForSession(session.status ?? session.payment_status ?? session.payment?.status);
  if (state === 'paye') {
    const result = await confirmResourcePurchase(intent, session);
    return { ok: result.ok, state: result.ok ? 'paye' : 'incoherent', result };
  }
  if (state === 'echec') {
    const result = failResourcePurchase(intent, session);
    return { ok: false, state: 'echec', result };
  }
  return { ok: true, state: 'en_attente', checkoutUrl: publicMonerailsCheckoutUrl(resourceIntentPayload(intent).checkoutUrl) };
}

/** Lectures simples utilisées par les routes de vente et de téléchargement. */
export function resourceDownloadRecordByToken(token, time = Date.now()) {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token) || !Number.isFinite(time)) return null;
  const timestamp = new Date(time).toISOString();
  return get(`SELECT r.id,r.title,r.file_name,r.mime,r.file_size,r.file_data
    FROM resource_download_tokens d
    JOIN resource_purchases p ON p.id=d.purchase_id AND p.school_id=d.school_id AND p.status='paye'
    JOIN learning_resources r ON r.id=p.resource_id AND r.school_id=p.school_id
    WHERE d.token_hash=? AND d.expires_at>?`, digest(token), timestamp);
}
