/**
 * Dates de validité des cartes d'élèves et d'étudiants.
 *
 * Les dates sont des jours ISO locaux (AAAA-MM-JJ), comparées sans conversion
 * de fuseau horaire afin que le jour affiché et le jour de contrôle concordent.
 */

export function defaultCardDates(today) {
  const date = String(today ?? '').slice(0, 10);
  const year = Number(date.slice(0, 4));
  const validFrom = /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(year)
    ? date
    : new Date().toISOString().slice(0, 10);
  const startYear = Number(validFrom.slice(0, 4)) || new Date().getUTCFullYear();
  return { validFrom, validUntil: `${startYear + 1}-07-31` };
}

export function cardDatesFor(row, today) {
  const defaults = defaultCardDates(today);
  const issuedAt = row?.issuedAt ?? row?.cardIssuedAt ?? row?.card_issued_at ?? null;
  const storedFrom = row?.cardValidFrom || row?.validFrom || row?.card_valid_from;
  const storedUntil = row?.cardValidUntil || row?.validUntil || row?.card_valid_until;
  return {
    validFrom: storedFrom ? String(storedFrom).slice(0, 10)
      : (issuedAt ? String(issuedAt).slice(0, 10) : defaults.validFrom),
    validUntil: storedUntil ? String(storedUntil).slice(0, 10) : defaults.validUntil,
  };
}

export function cardDateStatus({ validFrom, validUntil }, today) {
  const date = String(today ?? '').slice(0, 10);
  if (validFrom && date < validFrom) return 'not-yet-valid';
  if (validUntil && date > validUntil) return 'expired';
  return 'valid';
}
