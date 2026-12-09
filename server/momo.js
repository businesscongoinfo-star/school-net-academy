import crypto from 'node:crypto';
import { run, get, now, uid } from './db.js';

/**
 * Paiement Mobile Money — connecteurs MTN MoMo, Airtel Money et Orange Money.
 *
 * **Aucune clé n'est écrite dans le code** : chaque opérateur est configuré par
 * variables d'environnement (URL de base, identifiants, secret de webhook).
 * Sans configuration, le connecteur fonctionne en **mode simulation** : la
 * demande est enregistrée, un code de simulation est renvoyé, et la
 * confirmation peut être déclenchée par l'endpoint de test — ce qui permet de
 * valider tout le parcours (facture → intention → webhook → reçu) sans argent
 * réel.
 *
 * Sécurité des webhooks : signature HMAC-SHA256 du corps brut avec
 * `MOMO_WEBHOOK_SECRET`, comparée à l'en-tête `x-signature` (ou
 * `x-momo-signature`). Comparaison à temps constant.
 */

export const PROVIDERS = {
  mtn: {
    code: 'mtn',
    label: 'MTN Mobile Money',
    env: ['MOMO_MTN_BASE_URL', 'MOMO_MTN_API_USER', 'MOMO_MTN_API_KEY', 'MOMO_MTN_SUBSCRIPTION_KEY'],
  },
  airtel: {
    code: 'airtel',
    label: 'Airtel Money',
    env: ['MOMO_AIRTEL_BASE_URL', 'MOMO_AIRTEL_CLIENT_ID', 'MOMO_AIRTEL_CLIENT_SECRET'],
  },
  orange: {
    code: 'orange',
    label: 'Orange Money',
    env: ['MOMO_ORANGE_BASE_URL', 'MOMO_ORANGE_CLIENT_ID', 'MOMO_ORANGE_CLIENT_SECRET'],
  },
};

export const providerPublic = (code) => {
  const provider = PROVIDERS[code];
  if (!provider) return null;
  const configured = provider.env.every((key) => Boolean(process.env[key]));
  return { code: provider.code, label: provider.label, configured, mode: configured ? 'reel' : 'simulation' };
};

export const providersPublic = () => Object.keys(PROVIDERS).map(providerPublic);

/** Référence externe lisible envoyée à l'opérateur. */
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

function hmac(payload, secret) {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

/**
 * Un webhook non signé n'est accepté qu'en développement ou sur demande
 * explicite (`MOMO_ALLOW_UNSIGNED_WEBHOOK=1`). En production, l'absence de
 * `MOMO_WEBHOOK_SECRET` fait donc échouer la vérification : personne ne peut
 * marquer une facture payée en forgeant un appel à la route publique.
 */
const allowUnsigned = () => process.env.MOMO_ALLOW_UNSIGNED_WEBHOOK === '1'
  || (!process.env.VERCEL && process.env.NODE_ENV !== 'production');

/** Vérifie la signature d'un webhook opérateur (constant-time). */
export function verifyWebhookSignature(rawBody, headers) {
  const secret = process.env.MOMO_WEBHOOK_SECRET;
  if (!secret) {
    return allowUnsigned()
      ? { ok: true, mode: 'simulation' }
      : { ok: false, reason: 'signature obligatoire : MOMO_WEBHOOK_SECRET non configuré' };
  }
  const signature = String(headers['x-signature'] ?? headers['x-momo-signature'] ?? '').trim();
  if (!signature) return { ok: false, reason: 'signature absente' };
  const expected = hmac(rawBody, secret);
  const given = signature.replace(/^sha256=/i, '').toLowerCase();
  const ok = given.length === expected.length
    && crypto.timingSafeEqual(Buffer.from(given, 'utf8'), Buffer.from(expected, 'utf8'));
  return { ok, mode: 'signee' };
}

/**
 * Demande de paiement à l'opérateur.
 * Renvoie `{ status, externalRef, mode, message }` — jamais d'exception métier
 * bloquante : une panne d'opérateur laisse l'intention « en_attente ».
 */
export async function requestPayment({ provider, msisdn, amountMinor, currency, reference, description = '' }) {
  const config = providerPublic(provider);
  if (!config) throw Object.assign(new Error('Opérateur inconnu.'), { status: 400 });

  if (!config.configured) {
    return {
      status: 'en_attente',
      mode: 'simulation',
      externalRef: `SIM-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
      message: 'Mode simulation : aucune clé opérateur configurée. Confirmez via /finance/momo/intents/:id/simulate.',
    };
  }

  const baseUrl = process.env[`MOMO_${provider.toUpperCase()}_BASE_URL`];
  try {
    const response = await fetch(`${baseUrl.replace(/\/$/, '')}/payments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(process.env[`MOMO_${provider.toUpperCase()}_SUBSCRIPTION_KEY`]
          ? { 'Ocp-Apim-Subscription-Key': process.env[`MOMO_${provider.toUpperCase()}_SUBSCRIPTION_KEY`] }
          : {}),
        ...(process.env[`MOMO_${provider.toUpperCase()}_CLIENT_SECRET`]
          ? { Authorization: `Bearer ${process.env[`MOMO_${provider.toUpperCase()}_CLIENT_SECRET`]}` }
          : {}),
      },
      body: JSON.stringify({
        externalId: reference,
        amount: String(amountMinor),
        currency,
        payer: { partyIdType: 'MSISDN', partyId: msisdn },
        payerMessage: description.slice(0, 120),
        payeeNote: 'School Net Academy',
      }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      return {
        status: 'echec',
        mode: 'reel',
        externalRef: null,
        message: `Opérateur ${provider} : HTTP ${response.status} ${JSON.stringify(payload).slice(0, 160)}`,
      };
    }
    return {
      status: 'en_attente',
      mode: 'reel',
      externalRef: payload.referenceId ?? payload.transactionId ?? payload.transaction_id ?? null,
      message: 'Demande acceptée par l’opérateur : en attente de confirmation.',
    };
  } catch (error) {
    return {
      status: 'echec',
      mode: 'reel',
      externalRef: null,
      message: String(error?.message ?? error).slice(0, 200),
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
