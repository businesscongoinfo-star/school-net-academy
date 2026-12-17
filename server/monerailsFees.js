/**
 * Tarifs publics Monerails par pays et opérateur.
 * Sources officielles de couverture Monerails. Les barèmes inconnus ne sont
 * jamais extrapolés : l'encaissement ou le retrait en ligne reste bloqué.
 * Les montants XAF/XOF/GNF sont des francs entiers; CDF est géré en centimes.
 */
export const MONERAILS_FEE_SCHEDULE_VERSION = 'public-2026-11-01';

// Les tarifs de l'application sont en unités majeures; l'API Checkout attend
// des entiers en unités mineures. CDF est à 2 décimales chez Monerails même si
// le reste de l'application conserve les montants CDF entiers.
const MONERAILS_MINOR_FACTORS = Object.freeze({
  XAF: 1, XOF: 1, GNF: 1, CDF: 100, KES: 100, GHS: 100,
  UGX: 1, TZS: 1, RWF: 1,
});

export function monerailsMinorFactor(currency) {
  return MONERAILS_MINOR_FACTORS[String(currency ?? '').toUpperCase()] ?? null;
}

export function toMonerailsMinor(amountMajor, currency) {
  const factor = monerailsMinorFactor(currency);
  const amount = Number(amountMajor);
  if (!factor || !Number.isFinite(amount) || amount <= 0) return null;
  const minor = Math.round(amount * factor);
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
}

const operator = (label, collectionBps, payoutBps) => Object.freeze({
  label, collectionBps, payoutBps,
});

const SCHEDULE = Object.freeze({
  CG: Object.freeze({
    currency: 'XAF',
    source: 'https://monerails.com/coverage/congo-brazzaville',
    operators: Object.freeze({
      MTN: operator('MTN MoMo', 450, 300),
      AIRTEL: operator('Airtel Money', 550, 300),
    }),
  }),
  GA: Object.freeze({
    currency: 'XAF',
    source: 'https://monerails.com/coverage/gabon',
    operators: Object.freeze({
      AIRTEL: operator('Airtel Money', 350, 200),
      MOOV: operator('Moov Money', 350, 200),
    }),
  }),
  TD: Object.freeze({
    currency: 'XAF',
    source: 'https://monerails.com/coverage/chad',
    operators: Object.freeze({
      AIRTEL: operator('Airtel Money', 700, 350),
      MOOV: operator('Moov Money', 500, 350),
    }),
  }),
  CF: Object.freeze({
    currency: 'XAF',
    source: 'https://monerails.com/coverage/central-african-republic',
    operators: Object.freeze({
      ORANGE: operator('Orange Money', 550, 450),
    }),
  }),
  CD: Object.freeze({
    currency: 'CDF',
    source: 'https://monerails.com/coverage/dr-congo',
    operators: Object.freeze({
      AIRTEL: operator('Airtel Money', 500, 400),
      MPESA: operator('M-Pesa', 500, 400),
      ORANGE: operator('Orange Money', 500, 400),
      AFRIMONEY: operator('Afrimoney', 500, 400),
      VODACOM: operator('Vodacom', 500, 400),
    }),
  }),
});

export const feeScheduleFor = (country, currency = null) => {
  const code = String(country ?? '').toUpperCase();
  const schedule = SCHEDULE[code];
  if (!schedule || (currency && String(currency).toUpperCase() !== schedule.currency)) return null;
  return schedule;
};

export const feeOperatorFor = (country, currency, selectedOperator) => {
  const schedule = feeScheduleFor(country, currency);
  return schedule?.operators[String(selectedOperator ?? '').toUpperCase()] ?? null;
};

export const feeOperatorsFor = (country, currency = null) => {
  const code = String(country ?? '').toUpperCase();
  const schedule = feeScheduleFor(code, currency);
  if (!schedule) return [];
  return Object.entries(schedule.operators).map(([operatorCode, details]) => ({
    code: operatorCode,
    ...details,
    collectionPercent: details.collectionBps / 100,
    payoutPercent: details.payoutBps / 100,
    country: code,
    currency: schedule.currency,
    source: schedule.source,
    scheduleVersion: MONERAILS_FEE_SCHEDULE_VERSION,
  }));
};

const percentFeeMinor = (amountMinor, basisPoints) =>
  Math.ceil((Math.max(0, Number(amountMinor) || 0) * basisPoints) / 10_000);

/**
 * Gross up the school-fee principal so the confirmed collection net can cover
 * the principal plus the later Monerails payout fee. Fees are rounded upward to
 * avoid undercharging by a minor unit at a percentage boundary.
 */
export function familyPaymentQuote({ principalMinor, country, currency, operator: selectedOperator }) {
  const principal = Math.round(Number(principalMinor) || 0);
  if (!Number.isSafeInteger(principal) || principal <= 0) return null;
  const selected = feeOperatorFor(country, currency, selectedOperator);
  const schedule = feeScheduleFor(country, currency);
  if (!selected || !schedule) return null;

  const payoutFeeMinor = percentFeeMinor(principal, selected.payoutBps);
  const netNeededMinor = principal + payoutFeeMinor;
  let totalMinor = Math.ceil((netNeededMinor * 10_000) / (10_000 - selected.collectionBps));
  let collectionFeeMinor = percentFeeMinor(totalMinor, selected.collectionBps);
  while (totalMinor - collectionFeeMinor < netNeededMinor) {
    totalMinor += 1;
    collectionFeeMinor = percentFeeMinor(totalMinor, selected.collectionBps);
  }

  return {
    country: String(country).toUpperCase(),
    currency: String(currency).toUpperCase(),
    operator: String(selectedOperator).toUpperCase(),
    operatorLabel: selected.label,
    source: schedule.source,
    scheduleVersion: MONERAILS_FEE_SCHEDULE_VERSION,
    collectionBps: selected.collectionBps,
    payoutBps: selected.payoutBps,
    principalMinor: principal,
    totalMinor,
    surchargeMinor: totalMinor - principal,
    collectionFeeMinor,
    payoutFeeMinor,
    netAfterCollectionMinor: totalMinor - collectionFeeMinor,
    roundingReserveMinor: totalMinor - principal - collectionFeeMinor - payoutFeeMinor,
  };
}

export function monerailsPayoutFeeMinor({ amountMinor, country, currency, operator: selectedOperator }) {
  const selected = feeOperatorFor(country, currency, selectedOperator);
  const amount = Math.round(Number(amountMinor) || 0);
  if (!selected || !Number.isSafeInteger(amount) || amount <= 0) return null;
  return percentFeeMinor(amount, selected.payoutBps);
}

/** Largest recipient amount whose amount plus public payout fee fits a balance. */
export function maxPayoutAmountFromBalance({ balanceMinor, country, currency, operator: selectedOperator }) {
  const selected = feeOperatorFor(country, currency, selectedOperator);
  const balance = Math.max(0, Math.floor(Number(balanceMinor) || 0));
  if (!selected || !balance) return 0;
  let amount = Math.floor((balance * 10_000) / (10_000 + selected.payoutBps));
  while (amount > 0 && amount + percentFeeMinor(amount, selected.payoutBps) > balance) amount -= 1;
  return amount;
}
