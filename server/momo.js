import crypto from 'node:crypto';
import { run, get, now, uid } from './db.js';
import { getSetting } from './settings.js';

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
  /*
   * Monerails (monerails.com) : une seule API pour MTN, Orange, Airtel, Wave…
   * dans 22 pays africains, plus le paiement par carte sur la page hébergée.
   * Aucune intégration opérateur à maintenir : on crée une session de paiement
   * et on redirige le parent vers la page Monerails, qui gère le choix de
   * l'opérateur, le code reçu par SMS et le reçu. C'est la voie recommandée :
   * elle fonctionne aussi sur un téléphone sans application.
   */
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

export const providerPublic = (code) => {
  const provider = PROVIDERS[code];
  if (!provider) return null;
  const configured = code === 'monerails'
    ? Boolean(monerailsConfig().apiKey)
    : provider.env.every((key) => Boolean(process.env[key]));
  return {
    code: provider.code,
    label: provider.label,
    configured,
    mode: configured ? 'reel' : 'simulation',
    live: code === 'monerails' && configured ? monerailsConfig().apiKey.startsWith('mr_live_') : null,
    webhook: code === 'monerails' ? Boolean(monerailsConfig().webhookSecret) : null,
  };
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
 * Signature Monerails : en-tête `Monerail-Signature: t=<ts>,v1=<hmac>`.
 * HMAC-SHA256 de `<ts>.<corps brut>` avec le secret `whsec_…`, tolérance 5 min.
 * Plusieurs `v1` peuvent cohabiter pendant une rotation de secret.
 */
export function verifyMonerailsSignature(rawBody, header, secret = null) {
  const key = secret ?? monerailsConfig().webhookSecret;
  if (!key) return { ok: false, reason: 'secret de webhook Monerails non configuré' };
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
  /*
   * Le secret est fourni sous la forme `whsec_…`. Selon la façon dont la clé a
   * été recopiée (avec ou sans préfixe), Monerails peut signer avec la chaîne
   * complète. On essaie les deux écritures du **même** secret : cela ne change
   * rien à la sécurité, et évite un échec incompréhensible (« signature
   * invalide » alors que le secret est le bon).
   */
  const candidates = [key, key.replace(/^whsec_/, '')].filter((value, index, list) => value && list.indexOf(value) === index);
  for (const candidate of candidates) {
    const expected = crypto.createHmac('sha256', candidate).update(`${timestamp}.`).update(rawBody).digest();
    const ok = signatures.some((signature) => {
      const given = Buffer.from(signature, 'hex');
      return given.length === expected.length && crypto.timingSafeEqual(given, expected);
    });
    if (ok) return { ok: true, reason: null };
  }
  return { ok: false, reason: 'signature invalide', t: timestamp, length: rawBody.length, variants: candidates.length };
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
    return {
      ok: true,
      reference,
      url: payload?.url ?? null,
      sessionId: payload?.id ?? null,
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
 * Demande de paiement à l'opérateur.
 * Renvoie `{ status, externalRef, mode, message }` — jamais d'exception métier
 * bloquante : une panne d'opérateur laisse l'intention « en_attente ».
 */
export async function requestPayment({ provider, msisdn, amountMinor, currency, reference, description = '', country = null }) {
  const config = providerPublic(provider);
  if (!config) throw Object.assign(new Error('Opérateur inconnu.'), { status: 400 });

  if (provider === 'monerails') {
    if (!config.configured) {
      return {
        status: 'en_attente',
        mode: 'simulation',
        externalRef: `SIM-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
        message: 'Mode simulation : renseignez la clé API Monerails dans Console → Intégrations → Paiements en ligne.',
      };
    }
    const settings = monerailsConfig();
    const appUrl = (process.env.APP_URL || 'https://school-net-academy.onrender.com').replace(/\/$/, '');
    try {
      const response = await fetch(`${settings.baseUrl}/checkout/sessions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${settings.apiKey}`,
          'Content-Type': 'application/json',
          // Idempotence : un double clic ne crée pas deux paiements.
          'Idempotency-Key': reference,
        },
        body: JSON.stringify({
          amount: Math.round(Number(amountMinor)),
          currency,
          title: 'Frais scolaires',
          description: description.slice(0, 200),
          countries: [country || settings.country],
          success_url: `${appUrl}/app/paiements?paiement=reussi&ref=${encodeURIComponent(reference)}`,
          cancel_url: `${appUrl}/app/paiements?paiement=annule&ref=${encodeURIComponent(reference)}`,
          client_reference: reference,
          metadata: { reference, description: description.slice(0, 200) },
        }),
        signal: AbortSignal.timeout(20_000),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const code = payload?.error?.code ?? `http_${response.status}`;
        const text = payload?.error?.message ?? JSON.stringify(payload).slice(0, 160);
        return {
          status: 'echec',
          mode: 'reel', uncertain: response.status >= 500,
          externalRef: null,
          message: `Monerails : ${code} — ${text}`.slice(0, 220),
        };
      }
      return {
        status: 'en_attente',
        mode: 'reel',
        externalRef: payload?.id ?? null,
        checkoutUrl: payload?.url ?? null,
        message: 'Page de paiement Monerails prête : le parent règle sur son téléphone.',
      };
    } catch (error) {
      return {
        status: 'echec',
        mode: 'reel',
        externalRef: null,
        uncertain: true, message: `Monerails injoignable : ${String(error?.message ?? error).slice(0, 160)}`,
      };
    }
  }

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
        uncertain: response.status >= 500, message: `Opérateur ${provider} : HTTP ${response.status} ${JSON.stringify(payload).slice(0, 160)}`,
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
      uncertain: true, message: String(error?.message ?? error).slice(0, 200),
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
