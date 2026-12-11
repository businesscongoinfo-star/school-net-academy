/**
 * Manipulation monétaire.
 *
 * Règle : **tous les montants sont stockés en entiers, dans la plus petite
 * unité** de la devise (minor unit). Le franc CFA (XAF/XOF) n'a pas de
 * sous-unité : 1 FCFA = 1 unité mineure. L'euro et le dollar ont 2 décimales :
 * 1 EUR = 100 unités mineures (centimes). On évite ainsi toute erreur
 * d'arrondi liée aux flottants.
 *
 * Les anciens champs `amount` (entiers en devise majeure) restent alimentés
 * pour ne rien casser : les nouveaux champs `amount_minor` sont la référence.
 */

const ZERO_DECIMAL = new Set([
  // « FCFA » n'est pas un code ISO mais c'est l'usage courant en base et dans
  // les formulaires : sans cette entrée, les montants étaient multipliés par 100.
  'XAF', 'XOF', 'XPF', 'FCFA', 'CFA', 'JPY', 'KRW', 'VND', 'CLP', 'PYG', 'RWF', 'UGX', 'TZS',
  'BIF', 'KMF', 'DJF', 'GNF', 'MGA', 'CDF', 'LRD', 'SLL', 'SOS', 'IDR', 'IRR',
  'IQD', 'MMK', 'LAK', 'KHR', 'MNT', 'UZS', 'NPR', 'BIF', 'XAM',
]);

const THREE_DECIMAL = new Set(['KWD', 'BHD', 'OMR', 'JOD', 'TND', 'LYD']);

/** Nombre de décimales de la devise (0, 2 ou 3). */
export function decimalsOf(currency = 'XAF') {
  const code = String(currency || 'XAF').toUpperCase();
  if (THREE_DECIMAL.has(code)) return 3;
  if (ZERO_DECIMAL.has(code)) return 0;
  return 2;
}

export const minorFactor = (currency = 'XAF') => 10 ** decimalsOf(currency);

/** Montant majeur (ex. 15 000 FCFA ou 12,50 €) → entier en unités mineures. */
export function toMinor(amount, currency = 'XAF') {
  const value = Number(amount);
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * minorFactor(currency));
}

/** Entier en unités mineures → montant majeur (nombre, pour l'affichage). */
export function fromMinor(minor, currency = 'XAF') {
  const value = Number(minor);
  if (!Number.isFinite(value)) return 0;
  const factor = minorFactor(currency);
  return factor === 1 ? Math.round(value) : Math.round(value) / factor;
}

/** Formate un entier mineur dans la devise demandée (français, séparateurs). */
export function formatMinor(minor, currency = 'XAF') {
  const value = fromMinor(minor, currency);
  const digits = decimalsOf(currency);
  return `${new Intl.NumberFormat('fr-FR', {
    minimumFractionDigits: digits, maximumFractionDigits: digits,
  }).format(value)} ${currency}`;
}

/** Applique une remise (pourcentage en points de base ou montant en mineur). */
export function applyDiscount(grossMinor, discount) {
  if (!discount) return 0;
  const gross = Math.max(0, Math.round(Number(grossMinor) || 0));
  if (discount.kind === 'pourcentage') {
    const bps = Math.max(0, Math.min(10000, Math.round(Number(discount.value) || 0)));
    return Math.min(gross, Math.round((gross * bps) / 10000));
  }
  return Math.min(gross, Math.max(0, Math.round(Number(discount.value) || 0)));
}

/** Répartit un total en n échéances égales, en répartissant le reste sur les premières. */
export function splitEvenly(totalMinor, count) {
  const total = Math.max(0, Math.round(Number(totalMinor) || 0));
  const parts = Math.max(1, Math.min(24, Math.round(Number(count) || 1)));
  const base = Math.floor(total / parts);
  const remainder = total - base * parts;
  return Array.from({ length: parts }, (_, index) => base + (index < remainder ? 1 : 0));
}
