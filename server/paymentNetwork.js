/**
 * Réseau de paiement : les pays ouverts à l'encaissement en ligne et les
 * conditions de retrait des établissements.
 *
 * Monerails est l'unique prestataire de paiement en ligne. Les paiements
 * manuels de chaque école (espèces, Mobile Money déclaré, virement, chèque,
 * etc.) ne dépendent pas de ce réseau.
 */
import { getSetting, setSetting } from './settings.js';
import { MOBILE_MONEY_COUNTRIES, onlineCountry, hasMobileMoney } from './countries.js';
import { monerailsConfig } from './momo.js';

/** Unique prestataire en ligne, configuré dans Intégrations → Paiements. */
export const ADAPTERS = [
  {
    id: 'monerails', label: 'Monerails', kind: 'agregateur', available: true,
    note: 'Mobile Money (opérateurs disponibles selon le pays) et carte bancaire. Clés dans Intégrations → Paiements.',
  },
];

const DEFAULTS = { countries: {}, providers: [], withdrawal: { feePercent: 1.5, minMinor: 5000 } };

/**
 * Normalise les réglages et supprime les anciennes configurations de
 * prestataires (SasPay, intégrations directes, Stripe, PayPal ou secours).
 * Les pays, les frais et l'historique des paiements sont conservés.
 */
function rawNetwork() {
  const stored = getSetting('paymentNetwork', null);
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return { ...DEFAULTS };

  const network = {
    countries: { ...(stored.countries ?? {}) },
    providers: [],
    withdrawal: { ...DEFAULTS.withdrawal, ...(stored.withdrawal ?? {}) },
  };

  const hasLegacyProviders = Object.prototype.hasOwnProperty.call(stored, 'providers')
    && (!Array.isArray(stored.providers) || stored.providers.length > 0);
  if (hasLegacyProviders) setSetting('paymentNetwork', network);
  return network;
}

/** Le catalogue ne contient que Monerails, quel que soit l'ancien réglage. */
export function providers() {
  rawNetwork(); // Scrubbe aussi les configurations héritées dès l'accès au catalogue.
  const monerails = monerailsConfig();
  return [{
    id: 'monerails',
    label: 'Monerails',
    adapter: 'monerails',
    adapterLabel: 'Monerails',
    enabled: true,
    priority: 0,
    countries: [],
    note: ADAPTERS[0].note,
    hasKey: Boolean(monerails.apiKey),
    keyHint: monerails.apiKey ? `••••${monerails.apiKey.slice(-4)}` : null,
    hasWebhookSecret: Boolean(monerails.webhookSecret),
    // Une clé seule peut débiter sans que l'école reçoive la confirmation.
    ready: Boolean(monerails.apiKey && monerails.webhookSecret),
    available: true,
    custom: false,
  }];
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

/** Tableau pays → état, opérateurs Mobile Money et disponibilité de Monerails. */
export function countriesTable() {
  const network = rawNetwork();
  const monerails = providers()[0];
  return MOBILE_MONEY_COUNTRIES.map((country) => {
    const entry = network.countries[country.code] ?? {};
    return {
      code: country.code,
      name: country.name,
      currency: country.currency,
      dial: `+${country.dial}`,
      operators: country.operators,
      enabled: entry.enabled !== false,
      note: entry.note ?? null,
      providers: [{ id: monerails.id, label: monerails.label, ready: monerails.ready }],
      ready: monerails.ready,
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
 * Renvoie Monerails ou un motif de refus lisible.
 */
export function collectionTarget(tenant) {
  const country = String(tenant?.country_code ?? '').toUpperCase();
  if (country && !countryOnline(country)) {
    return { ok: false, reason: `Le paiement en ligne est fermé pour ${onlineCountry(country)?.name ?? country}. Notre équipe peut l'ouvrir.` };
  }
  const provider = providers()[0];
  if (!provider.ready) {
    const missing = [
      !provider.hasKey ? 'la clé API' : null,
      !provider.hasWebhookSecret ? 'le secret du webhook signé' : null,
    ].filter(Boolean).join(' et ');
    return { ok: false, reason: `Paiement en ligne indisponible : configurez ${missing} Monerails dans Plateforme → Intégrations → Paiements.` };
  }
  return { ok: true, provider, country };
}
