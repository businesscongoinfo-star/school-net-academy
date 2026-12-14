/**
 * Briques de sécurité SasPay. Elles ne déclenchent aucun encaissement et ne sont
 * volontairement pas branchées aux parcours tant que leur rapprochement complet
 * et les essais en bac à sable n'ont pas été validés.
 */
import crypto from 'node:crypto';
import { decimalsOf } from './money.js';

/** Signature du corps reçu tel quel et contrôle anti-rejeu de cinq minutes. */
export function verifySasPayWebhook(rawBody, signature, timestamp, secret, nowMs = Date.now()) {
  if (!Buffer.isBuffer(rawBody) || typeof secret !== 'string' || !secret.trim()) return false;
  if (typeof signature !== 'string' || !/^[0-9a-f]{64}$/.test(signature)) return false;
  if (typeof timestamp !== 'string' || !/^\d{10}$/.test(timestamp)) return false;
  if (Math.abs(Math.floor(nowMs / 1000) - Number(timestamp)) > 300) return false;
  const expected = crypto.createHmac('sha256', secret).update(timestamp + '.').update(rawBody).digest();
  const received = Buffer.from(signature, 'hex');
  return crypto.timingSafeEqual(expected, received);
}

/** Montant décimal externe → unités mineures exactes ; refuse tout arrondi. */
export function sasPayDecimalToMinor(value, currency) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) return null;
  const digits = decimalsOf(currency);
  const [whole, fractional = ''] = value.split('.');
  if (fractional.slice(digits).replace(/0/g, '')) return null;
  const fraction = (fractional.slice(0, digits) + '0'.repeat(digits)).slice(0, digits);
  const minor = BigInt(whole) * (10n ** BigInt(digits)) + BigInt(fraction || '0');
  return minor <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(minor) : null;
}

/**
 * Ne valide que le résultat serveur de l'endpoint de vérification SasPay.
 * Le montant facturé doit être le montant attendu (frais déduits du marchand,
 * jamais ajoutés au parent). Identifiant, devise et statut doivent correspondre.
 * La persistance atomique et les contrôles métier restent à brancher séparément.
 */
export function verifySasPayPayment(data, expected) {
  if (!data || !expected || !expected.id || String(data.id) !== String(expected.id)) return false;
  if (data.status !== 'SUCCESS' || String(data.currency || '').toUpperCase() !== String(expected.currency || '').toUpperCase()) return false;
  if (data.fee_charge_mode !== 'DEDUCTED') return false;
  if (!Number.isSafeInteger(expected.amountMinor) || expected.amountMinor <= 0) return false;
  const charged = sasPayDecimalToMinor(data.charged, expected.currency);
  const net = sasPayDecimalToMinor(data.net_amount, expected.currency);
  return charged === expected.amountMinor && net !== null && net >= 0 && net <= charged;
}
