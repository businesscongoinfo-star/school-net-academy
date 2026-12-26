/**
 * Format du matricule national de l'élève, selon le pays.
 *
 * Le matricule de la plateforme (SNA-…) reste la référence interne. Le matricule national
 * est l'identifiant officiel de l'élève dans son pays : il est saisi par l'établissement
 * et accepté, avec le code candidat, pour retrouver un résultat d'examen.
 *
 * Seuls les pays dont le format est connu ont une règle stricte. Pour les autres, la règle
 * est générale et doit être confirmée par le pays avant d'être durcie.
 */

const GENERAL = {
  label: 'Matricule',
  hint: 'Saisissez le matricule tel qu’il figure sur les documents officiels de l’élève.',
  example: '',
  pattern: /^[A-Za-z0-9][A-Za-z0-9\-\/.]{2,39}$/,
  digits: null,
  strict: false,
};

const RULES = {
  // République du Congo : 14 chiffres.
  CG: {
    label: 'Matricule national',
    hint: '14 chiffres, tels qu’ils figurent sur les documents officiels.',
    example: '',
    pattern: /^\d{14}$/,
    digits: 14,
    strict: true,
  },
};

export function matriculeRuleFor(countryCode) {
  const code = String(countryCode ?? '').toUpperCase();
  const rule = RULES[code] ?? GENERAL;
  return { countryCode: code || null, label: rule.label, hint: rule.hint, digits: rule.digits, strict: rule.strict };
}

/** Vérifie un matricule national selon le pays. Renvoie un message d'erreur, ou null si valide. */
export function nationalMatriculeError(countryCode, value) {
  const rule = RULES[String(countryCode ?? '').toUpperCase()] ?? GENERAL;
  const text = String(value ?? '').trim();
  if (!text) return 'Matricule national requis.';
  if (!rule.pattern.test(text)) return rule.strict ? rule.hint : 'Matricule national invalide.';
  return null;
}
