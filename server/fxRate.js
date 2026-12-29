/**
 * Taux CDF / USD saisi par le super-administrateur (RDC).
 *
 * Ce taux est celui de la plateforme, pas celui de la passerelle : il sert à afficher
 * les montants en USD aux familles et à calculer le montant encaissé en USD.
 * Sans taux enregistré, aucune conversion en USD n'est faite et le paiement en USD
 * est refusé : la devise d'origine reste la seule proposée.
 */
import { getSetting, setSetting } from './settings.js';
import { now } from './db.js';

export const FX_SETTING_KEY = 'fxRateCdfPerUsd';
export const CDF_PER_USD_MIN = 100;
export const CDF_PER_USD_MAX = 10000;

/** Taux courant, ou null si la plateforme n'en a pas fixé. */
export function cdfPerUsdRate() {
  const stored = getSetting(FX_SETTING_KEY, null);
  const rate = Number(stored?.rate);
  if (!Number.isFinite(rate) || rate <= 0) return null;
  return { cdfPerUsd: rate, setAt: stored.setAt ?? null, setBy: stored.setBy ?? null };
}

/** Enregistre le taux (1 USD = `rate` CDF), daté et attribué à l'auteur. */
export function setCdfPerUsdRate({ rate, userId = null }) {
  const value = Math.round(Number(rate));
  if (!Number.isFinite(value) || value < CDF_PER_USD_MIN || value > CDF_PER_USD_MAX) {
    throw Object.assign(new Error(`Taux invalide : saisissez un nombre entre ${CDF_PER_USD_MIN} et ${CDF_PER_USD_MAX} CDF pour 1 USD.`), { status: 400 });
  }
  setSetting(FX_SETTING_KEY, { rate: value, setAt: now(), setBy: userId });
  return cdfPerUsdRate();
}
