/**
 * Pays où un encaissement Mobile Money est possible, avec leur devise.
 *
 * Sert à la console plateforme (ouvrir ou fermer les paiements en ligne pays
 * par pays) et aux contrôles serveur : un établissement dont le pays est fermé
 * ne peut pas encaisser en ligne, même si ses clés sont configurées.
 *
 * Les pays hors de cette liste restent accessibles en carte bancaire : ils ne
 * sont donc pas bloqués, ils n'ont simplement pas d'opérateur Mobile Money.
 */

export const MOBILE_MONEY_COUNTRIES = [
  { code: 'CG', name: 'Congo', currency: 'XAF', dial: '242', operators: ['MTN MoMo', 'Airtel Money'] },
  { code: 'CM', name: 'Cameroun', currency: 'XAF', dial: '237', operators: ['MTN MoMo', 'Orange Money'] },
  { code: 'GA', name: 'Gabon', currency: 'XAF', dial: '241', operators: ['Airtel Money', 'Moov Money'] },
  { code: 'TD', name: 'Tchad', currency: 'XAF', dial: '235', operators: ['Airtel Money', 'Moov Money'] },
  { code: 'CF', name: 'République centrafricaine', currency: 'XAF', dial: '236', operators: ['Orange Money'] },
  { code: 'GQ', name: 'Guinée équatoriale', currency: 'XAF', dial: '240', operators: ['Orange Money'] },
  { code: 'SN', name: 'Sénégal', currency: 'XOF', dial: '221', operators: ['Orange Money', 'Wave', 'Free Money'] },
  { code: 'CI', name: "Côte d'Ivoire", currency: 'XOF', dial: '225', operators: ['Orange Money', 'MTN MoMo', 'Moov Money', 'Wave'] },
  { code: 'BJ', name: 'Bénin', currency: 'XOF', dial: '229', operators: ['MTN MoMo', 'Moov Money'] },
  { code: 'BF', name: 'Burkina Faso', currency: 'XOF', dial: '226', operators: ['Orange Money', 'Moov Money'] },
  { code: 'ML', name: 'Mali', currency: 'XOF', dial: '223', operators: ['Orange Money', 'Moov Money'] },
  { code: 'NE', name: 'Niger', currency: 'XOF', dial: '227', operators: ['Airtel Money', 'Moov Money'] },
  { code: 'TG', name: 'Togo', currency: 'XOF', dial: '228', operators: ['Moov Money', 'Togocom'] },
  { code: 'GW', name: 'Guinée-Bissau', currency: 'XOF', dial: '245', operators: ['Orange Money'] },
  { code: 'GN', name: 'Guinée', currency: 'GNF', dial: '224', operators: ['Orange Money', 'MTN MoMo'] },
  { code: 'CD', name: 'RD Congo', currency: 'CDF', dial: '243', operators: ['Airtel Money', 'Orange Money', 'M-Pesa'] },
  { code: 'GM', name: 'Gambie', currency: 'GMD', dial: '220', operators: ['Afrimoney'] },
  { code: 'UG', name: 'Ouganda', currency: 'UGX', dial: '256', operators: ['MTN MoMo', 'Airtel Money'] },
  { code: 'TZ', name: 'Tanzanie', currency: 'TZS', dial: '255', operators: ['M-Pesa', 'Airtel Money', 'Tigo Pesa'] },
  { code: 'RW', name: 'Rwanda', currency: 'RWF', dial: '250', operators: ['MTN MoMo', 'Airtel Money'] },
  { code: 'KE', name: 'Kenya', currency: 'KES', dial: '254', operators: ['M-Pesa'] },
  { code: 'GH', name: 'Ghana', currency: 'GHS', dial: '233', operators: ['MTN MoMo', 'Vodafone Cash'] },
  { code: 'NG', name: 'Nigeria', currency: 'NGN', dial: '234', operators: ['Virement bancaire'] },
  { code: 'SL', name: 'Sierra Leone', currency: 'SLE', dial: '232', operators: ['Orange Money', 'Afrimoney'] },
  { code: 'LR', name: 'Liberia', currency: 'LRD', dial: '231', operators: ['MTN MoMo', 'Orange Money'] },
];

const BY_CODE = new Map(MOBILE_MONEY_COUNTRIES.map((country) => [country.code, country]));
const BY_DIAL = [...MOBILE_MONEY_COUNTRIES].sort((a, b) => b.dial.length - a.dial.length);

// Au Congo-Brazzaville, le 0 initial fait partie du numéro national (il n'est
// pas un préfixe d'appel à retirer). Le plan mobile local utilise 9 chiffres;
// ne pas transformer un numéro valide 06… en MSISDN court 6… destiné à échouer.
const MOBILE_NUMBER_RULES = Object.freeze({
  CG: Object.freeze({
    nationalLength: 9,
    preserveLeadingZero: true,
    pattern: /^(?:026(?:1[0-5]|6[6-9])\d{4}|0(?:[14-6]\d\d|2(?:40|5[5-8]|6[07-9]))\d{5})$/,
  }),
});

export const onlineCountry = (code) => BY_CODE.get(String(code ?? '').toUpperCase()) ?? null;

/**
 * Déduit le pays d'un numéro Mobile Money et le normalise en format
 * international sans « + », comme attendu par l'API Monerails. Les numéros
 * locaux sont interprétés dans le pays de l'établissement; seul un zéro
 * national non significatif est supprimé (celui du Congo est conservé).
 */
export function parseMobileMoneyPhone(value, defaultCountryCode = null) {
  const raw = String(value ?? '').trim();
  if (!raw || !/^[+\d\s().-]+$/.test(raw)) return null;
  let digits = raw.replace(/\D/g, '');
  const hasInternationalPrefix = raw.startsWith('+') || raw.startsWith('00');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (!digits || digits.length > 18) return null;

  const defaultCountry = onlineCountry(defaultCountryCode);
  let country = null;
  let national = digits;
  if (hasInternationalPrefix) {
    country = BY_DIAL.find((item) => digits.startsWith(item.dial)) ?? null;
  } else {
    // Les numéros E.164 sans signe « + » sont courants dans les formulaires.
    // On les reconnaît seulement si le numéro est assez long pour ne pas
    // confondre un numéro national et un indicatif de pays.
    country = BY_DIAL.find((item) => digits.startsWith(item.dial)
      && digits.length >= item.dial.length + 6) ?? defaultCountry;
  }
  if (!country) return null;
  if (digits.startsWith(country.dial)) national = digits.slice(country.dial.length);
  const numberRules = MOBILE_NUMBER_RULES[country.code];
  if (numberRules?.preserveLeadingZero !== true && national.startsWith('0')) national = national.slice(1);
  if (numberRules && (national.length !== numberRules.nationalLength || !numberRules.pattern.test(national))) return null;
  const normalized = `${country.dial}${national}`;
  if (national.length < 6 || normalized.length > 15 || !/^\d+$/.test(normalized)) return null;
  return { country, msisdn: normalized, e164: `+${normalized}` };
}

/**
 * Compatibilité de rapprochement uniquement pour les collectes CG déjà créées
 * avant la correction, dont le MSISDN enregistré a perdu le zéro initial.
 * Ne pas utiliser pour valider ou créer une nouvelle opération.
 */
export function matchesLegacyCgMobileMoneyPhone(value, expectedMsisdn) {
  const country = onlineCountry('CG');
  const numberRules = MOBILE_NUMBER_RULES.CG;
  const expected = String(expectedMsisdn ?? '').replace(/\D/g, '');
  if (!/^242\d{8}$/.test(expected)) return false;

  const raw = String(value ?? '').trim();
  if (!raw || !/^[+\d\s().-]+$/.test(raw)) return false;
  let digits = raw.replace(/\D/g, '');
  const hasInternationalPrefix = raw.startsWith('+') || raw.startsWith('00');
  if (digits.startsWith('00')) digits = digits.slice(2);
  const national = digits.startsWith(country.dial) ? digits.slice(country.dial.length)
    : hasInternationalPrefix ? '' : digits;
  const legacyNational = national.startsWith('0') ? national.slice(1) : national;
  if (legacyNational.length !== 8 || `242${legacyNational}` !== expected) return false;
  return numberRules.pattern.test(`0${legacyNational}`);
}

/** Le pays a-t-il des opérateurs Mobile Money (donc un encaissement mobile) ? */
export const hasMobileMoney = (code) => Boolean(onlineCountry(code));
