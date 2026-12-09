/**
 * TOTP (RFC 6238) — double authentification sans dépendance externe.
 *
 * Les applications d'authentification (Google Authenticator, Authy, 1Password,
 * Microsoft Authenticator…) partagent la même base de temps de 30 secondes et
 * le même algorithme HMAC-SHA1 à 6 chiffres.
 */
import crypto from 'node:crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** Encodage base32 (RFC 4648) — format attendu par les applications. */
export function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

export function base32Decode(input) {
  const clean = String(input).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const char of clean) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index === -1) continue;
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** Secret aléatoire de 160 bits, en base32 (32 caractères). */
export function generateSecret(bytes = 20) {
  return base32Encode(crypto.randomBytes(bytes));
}

/** Code HOTP pour un compteur donné. */
export function hotp(secret, counter, digits = 6) {
  const key = base32Decode(secret);
  const buffer = Buffer.alloc(8);
  buffer.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  buffer.writeUInt32BE(counter % 0x100000000, 4);
  const digest = crypto.createHmac('sha1', key).update(buffer).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = ((digest[offset] & 0x7f) << 24)
    | ((digest[offset + 1] & 0xff) << 16)
    | ((digest[offset + 2] & 0xff) << 8)
    | (digest[offset + 3] & 0xff);
  return String(binary % 10 ** digits).padStart(digits, '0');
}

/** Code TOTP courant (fenêtre de 30 s). */
export function totp(secret, at = Date.now(), step = 30, digits = 6) {
  return hotp(secret, Math.floor(at / 1000 / step), digits);
}

/**
 * Vérifie un code saisi, en tolérant ±1 fenêtre (dérive d'horloge du téléphone).
 * Comparaison à temps constant.
 */
export function verifyTotp(secret, code, { window = 1, step = 30, digits = 6 } = {}) {
  const value = String(code ?? '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(value) || !secret) return false;
  const counter = Math.floor(Date.now() / 1000 / step);
  for (let drift = -window; drift <= window; drift += 1) {
    const candidate = hotp(secret, counter + drift, digits);
    if (candidate.length === value.length
      && crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(value))) {
      return true;
    }
  }
  return false;
}

/** URI `otpauth://` encodée dans le QR code. */
export function otpauthUri({ secret, account, issuer = 'School Net Academy' }) {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`
    + `?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

/** Codes de secours lisibles : « 4F7K-9QMX ». */
export function generateRecoveryCodes(count = 10) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const codes = [];
  for (let index = 0; index < count; index += 1) {
    const raw = Array.from({ length: 8 }, () => alphabet[crypto.randomInt(alphabet.length)]).join('');
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4)}`);
  }
  return codes;
}

export const hashRecoveryCode = (code) =>
  crypto.createHash('sha256').update(String(code).toUpperCase().replace(/[^A-Z0-9]/g, '')).digest('hex');

/** Vérifie un code de secours et renvoie la liste restante (ou null si invalide). */
export function consumeRecoveryCode(storedJson, code) {
  let list = [];
  try { list = JSON.parse(storedJson || '[]'); } catch { list = []; }
  const hash = hashRecoveryCode(code);
  if (!list.includes(hash)) return null;
  return list.filter((item) => item !== hash);
}
