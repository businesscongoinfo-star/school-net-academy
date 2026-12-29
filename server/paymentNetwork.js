/**
 * Réseau de paiement : passerelles, pays ouverts à l'encaissement en ligne,
 * moyens de paiement autorisés par pays et conditions de retrait.
 *
 * - Monerails est la passerelle intégrée : elle reçoit les paiements en ligne
 *   aujourd'hui (clés dans Intégrations → Paiements).
 * - D'autres passerelles peuvent être enregistrées par l'administrateur. Tant
 *   qu'un adaptateur n'est pas branché au code (`implemented: false`), elles ne
 *   reçoivent jamais de paiement : elles servent à préparer le routage.
 * - Les paiements manuels de chaque école (espèces, Mobile Money déclaré,
 *   virement, chèque, etc.) ne dépendent pas de ce réseau.
 */
import crypto from 'node:crypto';
import { getSetting, setSetting } from './settings.js';
import { MOBILE_MONEY_COUNTRIES, onlineCountry, hasMobileMoney } from './countries.js';
import { monerailsConfig } from './momo.js';

/** Moyens de paiement gérés par pays et par passerelle. */
export const METHODS = ['mobile_money', 'card'];

/** Pays dont tous les encaissements en ligne passent par OPT Gateway. */
export const RDC_COUNTRY = 'CD';
const METHOD_LABELS = { mobile_money: 'Mobile Money', card: 'carte bancaire' };
const BUILTIN_ID = 'monerails';

/**
 * Adaptateurs connus. `implemented` indique qu'un code d'envoi de paiement
 * existe réellement : seuls ces adaptateurs peuvent recevoir un paiement.
 */
export const ADAPTERS = [
  {
    id: 'monerails', label: 'Monerails', kind: 'agregateur', available: true, implemented: true,
    note: 'Mobile Money (opérateurs disponibles selon le pays) et carte bancaire. Clés dans Intégrations → Paiements.',
  },
  {
    id: 'pawapay', label: 'PawaPay', kind: 'agregateur', available: true, implemented: false,
    note: 'Site : pawapay.io. Pas encore branchée au code : aucun paiement n’est envoyé tant que son adaptateur n’existe pas.',
  },
  {
    id: 'optgateway', label: 'OPT Gateway', kind: 'agregateur', available: true, implemented: true,
    note: 'Paiement direct : mobile money et carte. Clé API et secret du webhook dans Plateforme → Intégrations → Paiements.',
  },
  {
    id: 'maishapay', label: 'Maishapay', kind: 'agregateur', available: true, implemented: false,
    note: 'Site : maishapay.net. Pas encore branchée au code : aucun paiement n’est envoyé tant que son adaptateur n’existe pas.',
  },
  {
    id: 'a_brancher', label: 'Autre passerelle (à brancher)', kind: 'a_definir', available: true, implemented: false,
    note: 'Enregistrée pour préparer le routage. Aucun paiement n’est envoyé tant que son adaptateur n’est pas branché au code.',
  },
];

const adapterOf = (id) => ADAPTERS.find((adapter) => adapter.id === id) ?? null;
const adapterImplemented = (id) => adapterOf(id)?.implemented === true;

function httpError(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

/** Une passerelle ajoutée par l'administrateur, nettoyée avant stockage. */
function sanitizeGateway(input) {
  if (!input || typeof input !== 'object' || !input.id) return null;
  const methods = {
    mobile_money: input.methods?.mobile_money !== false,
    card: input.methods?.card !== false,
  };
  const priority = Number(input.priority);
  return {
    id: String(input.id),
    label: String(input.label || input.id).slice(0, 80),
    adapter: String(input.adapter || 'a_brancher'),
    enabled: input.enabled !== false,
    priority: Number.isFinite(priority) ? Math.min(999, Math.max(0, Math.round(priority))) : 10,
    countries: Array.isArray(input.countries)
      ? [...new Set(input.countries.map((code) => String(code).toUpperCase()).filter((code) => /^[A-Z]{2}$/.test(code)))]
      : [],
    methods,
    apiKey: String(input.apiKey || ''),
    webhookSecret: String(input.webhookSecret || ''),
    baseUrl: String(input.baseUrl || '').slice(0, 200),
    note: input.note ? String(input.note).slice(0, 200) : null,
    createdAt: input.createdAt ?? null,
    updatedAt: input.updatedAt ?? null,
  };
}

/**
 * Normalise les réglages et supprime les anciennes configurations de
 * prestataires (SasPay, intégrations directes, Stripe, PayPal ou secours).
 * Les pays, les frais et l'historique des paiements sont conservés.
 */
function rawNetwork() {
  const stored = getSetting('paymentNetwork', null);
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) {
    return { countries: {}, providers: [], gateways: [], monerailsEnabled: true, withdrawal: { minMinor: 5000 } };
  }

  const network = {
    countries: { ...(stored.countries ?? {}) },
    providers: [],
    gateways: Array.isArray(stored.gateways) ? stored.gateways.map(sanitizeGateway).filter(Boolean) : [],
    monerailsEnabled: stored.monerailsEnabled !== false,
    withdrawal: {
      minMinor: Number.isFinite(Number(stored.withdrawal?.minMinor))
        ? Math.max(0, Math.round(Number(stored.withdrawal.minMinor))) : 5000,
    },
  };

  const hasLegacyProviders = Object.prototype.hasOwnProperty.call(stored, 'providers')
    && (!Array.isArray(stored.providers) || stored.providers.length > 0);
  const hasLegacyFeeRate = Object.prototype.hasOwnProperty.call(stored.withdrawal ?? {}, 'feePercent');
  if (hasLegacyProviders || hasLegacyFeeRate) setSetting('paymentNetwork', network);
  return network;
}

/** Catalogue des prestataires historique (Monerails), utilisé par les paiements. */
export function providers() {
  rawNetwork(); // Scrubbe aussi les configurations héritées dès l'accès au catalogue.
  const monerails = monerailsConfig();
  return [{
    id: 'monerails',
    label: 'Monerails',
    adapter: 'monerails',
    adapterLabel: 'Monerails',
    enabled: rawNetwork().monerailsEnabled,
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

/** Vue publique d'une passerelle ajoutée : jamais le secret, seulement son empreinte. */
function publicGateway(gateway) {
  const implemented = adapterImplemented(gateway.adapter);
  return {
    id: gateway.id,
    label: gateway.label,
    adapter: gateway.adapter,
    adapterLabel: adapterOf(gateway.adapter)?.label ?? gateway.adapter,
    builtin: false,
    implemented,
    enabled: gateway.enabled,
    priority: gateway.priority,
    countries: gateway.countries,
    methods: gateway.methods,
    baseUrl: gateway.baseUrl || null,
    note: gateway.note,
    hasKey: Boolean(gateway.apiKey),
    keyHint: gateway.apiKey ? `••••${gateway.apiKey.slice(-4)}` : null,
    hasWebhookSecret: Boolean(gateway.webhookSecret),
    ready: implemented && Boolean(gateway.apiKey && gateway.webhookSecret),
    updatedAt: gateway.updatedAt,
  };
}

/** Toutes les passerelles : Monerails (intégrée) puis celles ajoutées. */
export function gateways() {
  const network = rawNetwork();
  const monerails = providers()[0];
  const builtin = {
    id: BUILTIN_ID,
    label: 'Monerails',
    adapter: 'monerails',
    adapterLabel: 'Monerails',
    builtin: true,
    implemented: true,
    enabled: network.monerailsEnabled,
    priority: 0,
    countries: [],
    methods: { mobile_money: true, card: true },
    baseUrl: null,
    note: ADAPTERS[0].note,
    hasKey: monerails.hasKey,
    keyHint: monerails.keyHint,
    hasWebhookSecret: monerails.hasWebhookSecret,
    ready: monerails.ready,
    updatedAt: null,
  };
  return [builtin, ...network.gateways.map(publicGateway)];
}

/**
 * Identifiants internes d'une passerelle ajoutée (jamais renvoyés à l'interface).
 * Réservé au serveur : appels à l'API du fournisseur et vérification des webhooks.
 */
export function gatewayCredentials(id) {
  const gateway = rawNetwork().gateways.find((item) => item.id === String(id ?? '')) ?? null;
  if (!gateway) return null;
  return {
    id: gateway.id,
    adapter: gateway.adapter,
    apiKey: gateway.apiKey || '',
    webhookSecret: gateway.webhookSecret || '',
    enabled: gateway.enabled,
    priority: gateway.priority,
    countries: gateway.countries,
    methods: gateway.methods,
  };
}

/**
 * Passerelles OPT Gateway utilisables pour un pays et un moyen : activées, prêtes
 * (clé + secret) et autorisées pour ce pays. La plus prioritaire est en tête.
 */
export function optgatewayUsable(countryCode, method) {
  const country = String(countryCode ?? '').toUpperCase();
  return rawNetwork().gateways
    .filter((gateway) => gateway.adapter === 'optgateway' && gateway.enabled
      && gateway.apiKey && gateway.webhookSecret
      && (gateway.countries.length === 0 || (country && gateway.countries.includes(country)))
      && gateway.methods[method])
    .sort((a, b) => a.priority - b.priority);
}

/** Un pays accepte-t-il l'encaissement en ligne ? (ouvert par défaut) */
export function countryOnline(code) {
  const network = rawNetwork();
  const entry = network.countries[String(code ?? '').toUpperCase()];
  return entry ? entry.enabled !== false : true;
}

/** Moyens autorisés dans un pays (les deux par défaut). */
export function countryMethods(code) {
  const network = rawNetwork();
  const entry = network.countries[String(code ?? '').toUpperCase()] ?? {};
  return {
    mobile_money: entry.methods?.mobile_money !== false,
    card: entry.methods?.card !== false,
  };
}

/** Nom lisible d'un pays (pour les messages d'erreur). */
export function onlineCountryName(code) {
  return onlineCountry(code)?.name ?? String(code ?? '').toUpperCase();
}

/** Tableau pays → état, opérateurs, moyens, passerelle préférée et disponibilité. */
export function countriesTable() {
  const network = rawNetwork();
  const all = gateways();
  return MOBILE_MONEY_COUNTRIES.map((country) => {
    const entry = network.countries[country.code] ?? {};
    const serving = all.filter((gateway) => gateway.enabled
      && (gateway.countries.length === 0 || gateway.countries.includes(country.code)));
    return {
      code: country.code,
      name: country.name,
      currency: country.currency,
      dial: `+${country.dial}`,
      operators: country.operators,
      enabled: entry.enabled !== false,
      note: entry.note ?? null,
      gatewayId: entry.gatewayId ?? null,
      methods: countryMethods(country.code),
      providers: serving.map((gateway) => ({
        id: gateway.id, label: gateway.label, ready: gateway.ready, implemented: gateway.implemented,
      })),
      ready: serving.some((gateway) => gateway.ready && gateway.implemented),
      updatedAt: entry.updatedAt ?? null,
    };
  });
}

/**
 * Modifie la règle d'un pays. Les champs absents sont conservés.
 * `setCountry(code, enabled, note)` reste l'appel historique.
 */
export function setCountryRule(code, patch = {}) {
  const upper = String(code ?? '').toUpperCase();
  if (!hasMobileMoney(upper)) throw httpError(`Pays inconnu pour l'encaissement mobile : ${upper}`);
  const network = rawNetwork();
  const next = { ...(network.countries[upper] ?? {}), updatedAt: new Date().toISOString() };

  if (patch.enabled !== undefined) next.enabled = Boolean(patch.enabled);
  if (patch.note !== undefined) next.note = patch.note ? String(patch.note).slice(0, 200) : null;

  if (patch.gatewayId !== undefined) {
    if (!patch.gatewayId) {
      delete next.gatewayId; // « Automatique » : la passerelle est choisie par priorité.
    } else {
      const gateway = gateways().find((item) => item.id === patch.gatewayId);
      if (!gateway) throw httpError('Passerelle inconnue.');
      if (gateway.countries.length && !gateway.countries.includes(upper)) {
        throw httpError(`Cette passerelle ne couvre pas ${onlineCountryName(upper)}.`);
      }
      next.gatewayId = gateway.id;
    }
  }

  if (patch.methods !== undefined) {
    const methods = {
      mobile_money: patch.methods?.mobile_money !== false,
      card: patch.methods?.card !== false,
    };
    if (!methods.mobile_money && !methods.card) {
      throw httpError('Au moins un moyen de paiement doit rester autorisé pour ce pays.');
    }
    next.methods = methods;
  }

  network.countries[upper] = next;
  setSetting('paymentNetwork', network);
  return countriesTable().find((row) => row.code === upper);
}

/** Compatibilité : ouvre ou ferme un pays. */
export function setCountry(code, enabled, note = null) {
  return setCountryRule(code, { enabled: Boolean(enabled), note });
}

/** Champs acceptés d'une passerelle (création ou modification partielle). */
function normalizeGatewayInput(data = {}) {
  const out = {};
  if (data.label !== undefined) {
    const label = String(data.label ?? '').trim();
    if (!label) throw httpError('Le nom de la passerelle est requis.');
    out.label = label.slice(0, 80);
  }
  if (data.adapter !== undefined) {
    const adapter = adapterOf(String(data.adapter ?? ''));
    // Monerails est la passerelle intégrée : pas de seconde entrée Monerails.
    if (!adapter || adapter.id === 'monerails') throw httpError('Adaptateur inconnu.');
    out.adapter = adapter.id;
  }
  if (data.enabled !== undefined) out.enabled = Boolean(data.enabled);
  if (data.priority !== undefined) {
    const priority = Math.round(Number(data.priority));
    if (!Number.isFinite(priority) || priority < 0 || priority > 999) throw httpError('Priorité entre 0 et 999.');
    out.priority = priority;
  }
  if (data.countries !== undefined) {
    const raw = Array.isArray(data.countries) ? data.countries : String(data.countries ?? '').split(/[,\s;]+/);
    const codes = [...new Set(raw.map((code) => String(code).trim().toUpperCase()).filter(Boolean))];
    for (const code of codes) {
      if (!hasMobileMoney(code)) throw httpError(`Pays inconnu : ${code}`);
    }
    out.countries = codes;
  }
  if (data.methods !== undefined) {
    out.methods = {};
    for (const method of METHODS) {
      if (data.methods?.[method] !== undefined) out.methods[method] = Boolean(data.methods[method]);
    }
  }
  // Un secret masqué (••••) n'écrase jamais la valeur enregistrée.
  if (data.apiKey !== undefined && !String(data.apiKey ?? '').startsWith('•••')) {
    out.apiKey = String(data.apiKey ?? '').trim().slice(0, 200);
  }
  if (data.webhookSecret !== undefined && !String(data.webhookSecret ?? '').startsWith('•••')) {
    out.webhookSecret = String(data.webhookSecret ?? '').trim().slice(0, 200);
  }
  if (data.baseUrl !== undefined) out.baseUrl = String(data.baseUrl ?? '').trim().slice(0, 200);
  if (data.note !== undefined) out.note = data.note ? String(data.note).slice(0, 200) : null;
  return out;
}

const newGatewayId = () => `gw_${crypto.randomBytes(5).toString('hex')}`;

/** Une passerelle doit garder au moins un moyen de paiement. */
function assertSomeMethod(methods) {
  if (!methods.mobile_money && !methods.card) {
    throw httpError('Au moins un moyen de paiement doit rester autorisé pour cette passerelle.');
  }
}

/** Une passerelle ajoutée n'est jamais active « pour tous les pays » : il faut les nommer. */
function assertCountries(countries) {
  if (!Array.isArray(countries) || countries.length === 0) {
    throw httpError('Indiquez au moins un pays couvert par cette passerelle.');
  }
}

export function createGateway(data = {}) {
  const patch = normalizeGatewayInput(data);
  if (!patch.label) throw httpError('Le nom de la passerelle est requis.');
  if (!patch.adapter) throw httpError('Choisissez un adaptateur.');
  assertCountries(patch.countries);
  const network = rawNetwork();
  const now = new Date().toISOString();
  const methods = { mobile_money: true, card: true, ...(patch.methods ?? {}) };
  assertSomeMethod(methods);
  const gateway = sanitizeGateway({
    id: newGatewayId(),
    enabled: true,
    priority: 10,
    countries: [],
    ...patch,
    methods,
    createdAt: now,
    updatedAt: now,
  });
  network.gateways.push(gateway);
  setSetting('paymentNetwork', network);
  return publicGateway(gateway);
}

export function updateGateway(id, data = {}) {
  const network = rawNetwork();
  if (id === BUILTIN_ID) {
    // Monerails : seul l'interrupteur et la priorité se modifient ici ; clés via Intégrations → Paiements.
    const patch = normalizeGatewayInput({ enabled: data.enabled });
    if (patch.enabled !== undefined) network.monerailsEnabled = patch.enabled;
    setSetting('paymentNetwork', network);
    return gateways()[0];
  }
  const index = network.gateways.findIndex((gateway) => gateway.id === id);
  if (index < 0) throw httpError('Passerelle introuvable.', 404);
  const current = network.gateways[index];
  const patch = normalizeGatewayInput(data);
  const methods = { ...current.methods, ...(patch.methods ?? {}) };
  assertSomeMethod(methods);
  if (patch.countries !== undefined) assertCountries(patch.countries);
  network.gateways[index] = sanitizeGateway({
    ...current,
    ...patch,
    methods,
    updatedAt: new Date().toISOString(),
  });
  setSetting('paymentNetwork', network);
  return publicGateway(network.gateways[index]);
}

export function deleteGateway(id) {
  if (id === BUILTIN_ID) throw httpError('Monerails est la passerelle intégrée : désactivez-la au lieu de la supprimer.');
  const network = rawNetwork();
  if (!network.gateways.some((gateway) => gateway.id === id)) throw httpError('Passerelle introuvable.', 404);
  network.gateways = network.gateways.filter((gateway) => gateway.id !== id);
  for (const entry of Object.values(network.countries)) {
    if (entry.gatewayId === id) delete entry.gatewayId;
  }
  setSetting('paymentNetwork', network);
  return { ok: true };
}

export function withdrawalPolicy() {
  const network = rawNetwork();
  const minMinor = Number(network.withdrawal.minMinor);
  return { minMinor: Number.isFinite(minMinor) ? minMinor : 5000 };
}

export function setWithdrawalPolicy({ minMinor }) {
  const network = rawNetwork();
  network.withdrawal = {
    ...withdrawalPolicy(),
    ...(minMinor !== undefined ? { minMinor: Math.max(0, Math.round(Number(minMinor))) } : {}),
  };
  setSetting('paymentNetwork', network);
  return withdrawalPolicy();
}

/**
 * Un établissement peut-il encaisser en ligne maintenant, et par quelle passerelle ?
 *
 * `method` : « mobile_money » ou « card ». Sans précision, tous les moyens
 * autorisés du pays sont acceptés. Une passerelle n'est retenue que si elle
 * est activée, branchée (adaptateur implémenté), prête (clés), couvre le pays
 * et le moyen demandé. La préférence du pays passe avant la priorité.
 */
export function collectionTarget(tenant, { method = null } = {}) {
  const country = String(tenant?.country_code ?? '').toUpperCase();
  const name = onlineCountryName(country);
  const refuse = (reason) => ({ ok: false, reason });
  // RDC : tout encaissement en ligne passe par OPT Gateway (Monerails n'y est pas routé).
  const rdc = country === RDC_COUNTRY;

  if (country && !countryOnline(country)) {
    return refuse(`Le paiement en ligne est fermé pour ${name}. Notre équipe peut l'ouvrir.`);
  }
  const allowed = country ? countryMethods(country) : { mobile_money: true, card: true };
  if (method && !allowed[method]) {
    return refuse(`Le paiement par ${METHOD_LABELS[method] ?? method} n’est pas autorisé pour ${name}.`);
  }
  const wanted = method ? [method] : METHODS.filter((item) => allowed[item]);
  const preferred = country ? rawNetwork().countries[country]?.gatewayId ?? null : null;

  const usable = gateways()
    .filter((gateway) => gateway.enabled && gateway.implemented && gateway.ready
      && !(rdc && gateway.builtin)
      && (gateway.countries.length === 0 || (country && gateway.countries.includes(country)))
      && wanted.some((item) => gateway.methods[item]))
    .sort((a, b) => Number(b.id === preferred) - Number(a.id === preferred) || a.priority - b.priority);

  const chosen = usable[0];
  if (!chosen) {
    if (rdc) {
      return refuse('Paiement en ligne indisponible pour la RDC : la passerelle OPT Gateway doit être activée et configurée (clé et secret du webhook) dans Plateforme → Paiements.');
    }
    const monerails = providers()[0];
    if (!monerails.ready && monerails.enabled) {
      const missing = [
        !monerails.hasKey ? 'la clé API' : null,
        !monerails.hasWebhookSecret ? 'le secret du webhook signé' : null,
      ].filter(Boolean).join(' et ');
      return refuse(`Paiement en ligne indisponible : configurez ${missing} Monerails dans Plateforme → Intégrations → Paiements.`);
    }
    return refuse(`Aucune passerelle en ligne n’est disponible pour ${name} (activée, prête et autorisée pour ce pays). Plateforme → Paiements.`);
  }

  const provider = chosen.builtin
    ? providers()[0]
    : { id: chosen.id, label: chosen.label, adapter: chosen.adapter, adapterLabel: chosen.adapterLabel, enabled: true, priority: chosen.priority, countries: chosen.countries, hasKey: chosen.hasKey, keyHint: chosen.keyHint, hasWebhookSecret: chosen.hasWebhookSecret, ready: chosen.ready, available: true, custom: true };
  return { ok: true, provider, country, gateway: chosen.id, method: method ?? null };
}
