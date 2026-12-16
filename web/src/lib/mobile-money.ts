export type MobileMoneyPhoneCountry = {
  code: string;
  name: string;
  currency: string;
  dial: string;
};

/** Detects a supported mobile-money country from an international phone prefix. */
export function detectMobileMoneyCountry(
  value: string,
  defaultCountry: string | undefined,
  countries: MobileMoneyPhoneCountry[],
): MobileMoneyPhoneCountry | null {
  const raw = String(value ?? '').trim();
  if (!raw || !/^[+\d\s().-]+$/.test(raw)) return null;
  let digits = raw.replace(/\D/g, '');
  const international = raw.startsWith('+') || raw.startsWith('00');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (!digits || digits.length > 18) return null;

  const ordered = [...countries].sort((a, b) => b.dial.length - a.dial.length);
  if (international) return ordered.find((item) => digits.startsWith(item.dial)) ?? null;

  // An E.164 number without a plus sign is common; short national numbers use
  // the school country, since their country cannot be inferred from digits.
  const e164 = ordered.find((item) => digits.startsWith(item.dial)
    && digits.length >= item.dial.length + 6);
  return e164 ?? countries.find((item) => item.code === defaultCountry) ?? null;
}

export function isPlausibleMobileMoneyPhone(value: string): boolean {
  const raw = String(value ?? '').trim();
  if (!raw || !/^[+\d\s().-]+$/.test(raw)) return false;
  const digits = raw.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 18;
}

/** Rates are platform estimates expressed as local-currency units per XAF. */
export function convertIndicativeCurrency(
  amount: number,
  fromCurrency: string,
  toCurrency: string,
  rates: Record<string, number>,
): number | null {
  const fromRate = Number(rates[String(fromCurrency ?? '').toUpperCase()]);
  const toRate = Number(rates[String(toCurrency ?? '').toUpperCase()]);
  if (!Number.isFinite(amount) || amount < 0 || !Number.isFinite(fromRate) || fromRate <= 0
      || !Number.isFinite(toRate) || toRate <= 0) return null;
  const result = amount * toRate / fromRate;
  return Number.isFinite(result) ? result : null;
}
