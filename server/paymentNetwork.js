/**
 * Réseau de paiement : quels pays peuvent encaisser en ligne, avec quels
 * agrégateurs (un principal, plusieurs de secours), et à quelles conditions un
 * établissement peut retirer ce qu'il a encaissé.
 *
 * Tout est piloté depuis la console plateforme (onglet « Paiements & pays ») et
 * stocké dans le réglage `paymentNetwork`, donc sans redéploiement.
 *
 * Principes :
 *  - un pays fermé refuse tout encaissement en ligne, même avec des clés valides ;
 *  - un agrégateur de secours n'est utilisé que si ceux de priorité supérieure ne
 *    sont pas prêts (clé absente ou pays non couvert) ;
 *  - seul un adaptateur réellement implémenté peut encaisser : les autres sont
 *    listés, configurables, mais annoncés comme « à connecter ».
 */
import { getSetting, setSetting } from './settings.js';
import { uid } from './db.js';
import { MOBILE_MONEY_COUNTRIES, onlineCountry, hasMobileMoney } from './countries.js';
import { monerailsConfig } from './momo.js';

/** Agrégateurs connus. `kind` = famille technique, `adapter` = code réellement branché. */
export const ADAPTERS = [
  {
    id: 'monerails', label: 'Monerails', kind: 'agregateur', available: true,
    note: 'Mobile Money (tous opérateurs du pays) et carte bancaire. Clés dans Intégrations → Paiements.',
  },
  {
    id: 'mtn', label: 'MTN MoMo API (direct)', kind: 'operateur', available: true,
    note: 'Collecte directe MTN : nécessite les variables MOMO_MTN_* côté serveur.',
  },
  {
    id: 'airtel', label: 'Airtel Money API (direct)', kind: 'operateur', available: true,
    note: 'Collecte directe Airtel : nécessite les variables MOMO_AIRTEL_* côté serveur.',
  },
  {
    id: 'orange', label: 'Orange Money API (direct)', kind: 'operateur', available: true,
    note: 'Collecte directe Orange : nécessite les variables MOMO_ORANGE_* côté serveur.',
  },
  {
    id: 'saspay', label: 'SasPay', kind: 'agregateur', available: false,
    note: 'En préparation : encaissement et webhook non intégrés. Ne pas enregistrer de clé avant la mise en service.',
  },
  {
    id: 'stripe', label: 'Stripe (carte bancaire)', kind: 'carte', available: false,
    note: 'Adaptateur non branché : enregistrez la clé, il sera utilisé dès sa mise en service.',
  },
  {
    id: 'paypal', label: 'PayPal', kind: 'carte', available: false,
    note: 'Adaptateur non branché : utile pour les familles hors zone Mobile Money.',
  },
];

const adapterById = (id) => ADAPTERS.find((item) => item.id === id) ?? null;

const DEFAULTS = { countries: {}, providers: [], withdrawal: { feePercent: 1.5, minMinor: 5000 } };

/** Un adaptateur est-il en mesure d'encaisser maintenant ? */
function adapterReady(adapter) {
  if (!adapter || !adapterById(adapter)?.available) return false;
  if (adapter === 'monerails') return Boolean(monerailsConfig().apiKey);
  return Boolean(process.env[`MOMO_${adapter.toUpperCase()}_BASE_URL`]);
}

function rawNetwork() {
  const stored = getSetting('paymentNetwork', null);
  if (!stored || typeof stored !== 'object') return { ...DEFAULTS };
  return {
    countries: { ...(stored.countries ?? {}) },
    providers: Array.isArray(stored.providers) ? stored.providers : [],
    withdrawal: { ...DEFAULTS.withdrawal, ...(stored.withdrawal ?? {}) },
  };
}

/** Liste des agrégateurs : Monerails (implicite, prioritaire) + ceux ajoutés. */
export function providers() {
  const network = rawNetwork();
  const configured = network.providers.map((provider) => {
    const adapter = adapterById(provider.adapter);
    return {
      id: provider.id,
      label: provider.label,
      adapter: provider.adapter,
      adapterLabel: adapter?.label ?? provider.adapter,
      enabled: provider.enabled !== false,
      priority: Number(provider.priority) || 50,
      countries: Array.isArray(provider.countries) ? provider.countries : [],
      note: provider.note ?? null,
      hasKey: Boolean(provider.apiKey),
      keyHint: provider.apiKey ? `••••${String(provider.apiKey).slice(-4)}` : null,
      hasWebhookSecret: Boolean(provider.webhookSecret),
      ready: adapterReady(provider.adapter),
      available: Boolean(adapter?.available),
      custom: true,
    };
  });
  const monerails = monerailsConfig();
  const primary = {
    id: 'monerails',
    label: 'Monerails',
    adapter: 'monerails',
    adapterLabel: 'Monerails',
    enabled: true,
    priority: 0,
    countries: [],
    note: adapterById('monerails').note,
    hasKey: Boolean(monerails.apiKey),
    keyHint: monerails.apiKey ? `••••${monerails.apiKey.slice(-4)}` : null,
    hasWebhookSecret: Boolean(monerails.webhookSecret),
    ready: Boolean(monerails.apiKey),
    available: true,
    custom: false,
  };
  return [primary, ...configured].sort((a, b) => a.priority - b.priority);
}

/** Un pays accepte-t-il l'encaissement en ligne ? (ouvert par défaut) */
export function countryOnline(code) {
  const network = rawNetwork();
  const entry = network.countries[String(code ?? '').toUpperCase()];
  return entry ? entry.enabled !== false : true;
}

/** Nom lisible d'un pays (pour les messages d'erreur). */
export function onlineCountryName(code) {
  return onlineCountry(code)?.name ?? String(code ?? '').toUpperCase();
}

/** Tableau pays → état, opérateurs et agrégateurs prêts, pour la console. */
export function countriesTable() {
  const network = rawNetwork();
  const list = providers();
  return MOBILE_MONEY_COUNTRIES.map((country) => {
    const entry = network.countries[country.code] ?? {};
    const allowed = list.filter((provider) => provider.enabled
      && (!provider.countries.length || provider.countries.includes(country.code)));
    return {
      code: country.code,
      name: country.name,
      currency: country.currency,
      dial: `+${country.dial}`,
      operators: country.operators,
      enabled: entry.enabled !== false,
      note: entry.note ?? null,
      providers: allowed.map((provider) => ({ id: provider.id, label: provider.label, ready: provider.ready })),
      ready: allowed.some((provider) => provider.ready),
      updatedAt: entry.updatedAt ?? null,
    };
  });
}

export function setCountry(code, enabled, note = null) {
  const upper = String(code ?? '').toUpperCase();
  if (!hasMobileMoney(upper)) {
    const error = new Error(`Pays inconnu pour l'encaissement mobile : ${upper}`);
    error.status = 400;
    throw error;
  }
  const network = rawNetwork();
  network.countries[upper] = { enabled: Boolean(enabled), note, updatedAt: new Date().toISOString() };
  setSetting('paymentNetwork', network);
  return countriesTable().find((row) => row.code === upper);
}

export function saveProvider(data) {
  const adapter = adapterById(data.adapter);
  if (!adapter) {
    const error = new Error(`Agrégateur inconnu : ${data.adapter}`);
    error.status = 400;
    throw error;
  }
  if (adapter.id === 'saspay' && (data.apiKey || data.webhookSecret)) {
    const error = new Error('SasPay n’est pas encore connecté : ne renseignez pas de clé avant sa mise en service sécurisée.');
    error.status = 400;
    throw error;
  }
  const network = rawNetwork();
  const existing = data.id ? network.providers.find((item) => item.id === data.id) : null;
  const record = {
    ...(existing ?? { id: uid('prov') }),
    label: String(data.label ?? adapter.label).slice(0, 80),
    adapter: adapter.id,
    enabled: data.enabled !== false,
    priority: Number.isFinite(Number(data.priority)) ? Number(data.priority) : 50,
    countries: Array.isArray(data.countries) ? data.countries.map((code) => String(code).toUpperCase()) : [],
    note: data.note ?? null,
    // Une clé masquée (••••) ne remplace pas celle enregistrée.
    apiKey: data.apiKey && !String(data.apiKey).startsWith('••••')
      ? String(data.apiKey).trim()
      : (existing?.apiKey ?? null),
    webhookSecret: data.webhookSecret && !String(data.webhookSecret).startsWith('••••')
      ? String(data.webhookSecret).trim()
      : (existing?.webhookSecret ?? null),
  };
  const index = network.providers.findIndex((item) => item.id === record.id);
  if (index >= 0) network.providers[index] = record;
  else network.providers.push(record);
  setSetting('paymentNetwork', network);
  return providers().find((provider) => provider.id === record.id) ?? null;
}

export function deleteProvider(id) {
  const network = rawNetwork();
  network.providers = network.providers.filter((item) => item.id !== id);
  setSetting('paymentNetwork', network);
  return true;
}

export function withdrawalPolicy() {
  const network = rawNetwork();
  const feePercent = Number(network.withdrawal.feePercent);
  const minMinor = Number(network.withdrawal.minMinor);
  return {
    feePercent: Number.isFinite(feePercent) ? feePercent : DEFAULTS.withdrawal.feePercent,
    minMinor: Number.isFinite(minMinor) ? minMinor : DEFAULTS.withdrawal.minMinor,
  };
}

export function setWithdrawalPolicy({ feePercent, minMinor }) {
  const network = rawNetwork();
  network.withdrawal = {
    ...withdrawalPolicy(),
    ...(feePercent !== undefined ? { feePercent: Math.max(0, Math.min(10, Number(feePercent))) } : {}),
    ...(minMinor !== undefined ? { minMinor: Math.max(0, Math.round(Number(minMinor))) } : {}),
  };
  setSetting('paymentNetwork', network);
  return withdrawalPolicy();
}

/** Frais de transfert retenus sur un retrait. */
export function withdrawalFee(amountMinor) {
  const { feePercent } = withdrawalPolicy();
  return Math.max(0, Math.round((Number(amountMinor) || 0) * feePercent / 100));
}

/**
 * Un établissement peut-il encaisser en ligne maintenant ?
 * Renvoie l'agrégateur à utiliser, ou un motif de refus lisible.
 */
export function collectionTarget(tenant) {
  const country = String(tenant?.country_code ?? '').toUpperCase();
  if (country && !countryOnline(country)) {
    return { ok: false, reason: `Le paiement en ligne est fermé pour ${onlineCountry(country)?.name ?? country}. Notre équipe peut l'ouvrir.` };
  }
  const candidates = providers().filter((provider) => provider.enabled
    && (!provider.countries.length || provider.countries.includes(country)));
  const ready = candidates.find((provider) => provider.ready && provider.available);
  if (!ready) {
    return { ok: false, reason: "Aucun agrégateur de paiement n'est prêt pour ce pays : l'équipe doit enregistrer une clé dans Intégrations → Paiements." };
  }
  return { ok: true, provider: ready, country };
}
