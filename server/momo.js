import crypto from 'node:crypto';
import { run, get, now, uid } from './db.js';
import { getSetting } from './settings.js';

/**
 * Paiement en ligne par Monerails uniquement.
 *
 * Sans clé, les tests locaux peuvent créer une intention en simulation. En
 * production, le paiement réel passe par la page hébergée de Monerails et son
 * webhook signé ; les autres moyens d'encaissement restent manuels et propres
 * à chaque établissement.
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
    webhook: code === 'monerails' ? Boolean(monerailsConfig().webhookSecret) : null,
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
export async function requestPayment({ provider, amountMinor, currency, reference, description = '', country = null }) {
  const config = providerPublic(provider);
  if (!config) throw Object.assign(new Error('Prestataire de paiement inconnu.'), { status: 400 });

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
    const session = payload?.data?.object ?? payload?.data ?? payload;
    return {
      status: 'en_attente',
      mode: 'reel',
      externalRef: session?.id ?? session?.session_id ?? null,
      checkoutUrl: session?.url ?? session?.checkout_url ?? session?.checkoutUrl ?? null,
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
