import { randomInt } from 'node:crypto';

const PASSPHRASE_WORDS = [
  'kolo', 'mabe', 'sanzi', 'toko', 'linga', 'batu', 'mwinda', 'nzela', 'sika', 'mayi',
];

/** Mot de passe provisoire lisible, généré avec une source cryptographique. */
export function temporaryPassword() {
  const pick = () => PASSPHRASE_WORDS[randomInt(PASSPHRASE_WORDS.length)];
  return `${pick()}${pick()}-${randomInt(1000, 9999)}`;
}
