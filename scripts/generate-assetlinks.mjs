/**
 * Génère la relation Digital Asset Links pour le package Android et ses certificats.
 * Les empreintes sont publiques; les mots de passe/keystores ne sont jamais lus ici.
 * Par défaut, affiche le JSON sans modifier le dépôt. Ajouter --write pour l'écrire.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const OUTPUT = resolve(ROOT, 'web/public/.well-known/assetlinks.json');
const packageId = (process.env.ANDROID_PACKAGE_ID || '').trim();
const rawFingerprints = (process.env.ANDROID_SHA256_CERT_FINGERPRINTS || '').trim();
const write = process.argv.includes('--write');
const packageIdPattern = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/;
const fingerprintPattern = /^(?:[0-9a-f]{2}:){31}[0-9a-f]{2}$/i;

function usage(message) {
  if (message) console.error(`Erreur : ${message}\n`);
  console.error(`Usage :
  ANDROID_PACKAGE_ID=com.exemple.ecole \\
  ANDROID_SHA256_CERT_FINGERPRINTS="AA:BB:...:FF,11:22:...:99" \\
  node scripts/generate-assetlinks.mjs [--write]
`);
  process.exit(1);
}

if (!packageId || !packageIdPattern.test(packageId)) {
  usage('ANDROID_PACKAGE_ID doit être un identifiant Android validé, en minuscules, par exemple com.exemple.ecole.');
}
if (!rawFingerprints) {
  usage('ANDROID_SHA256_CERT_FINGERPRINTS doit contenir au moins une empreinte SHA-256 complète de certificat.');
}

const fingerprints = [...new Set(rawFingerprints.split(/[\s,;]+/).filter(Boolean).map((value) => value.toUpperCase()))];
if (!fingerprints.length) usage('Aucune empreinte SHA-256 fournie.');
const invalidFingerprint = fingerprints.find((value) => !fingerprintPattern.test(value));
if (invalidFingerprint) {
  usage(`Empreinte SHA-256 invalide : ${invalidFingerprint}. Format attendu : 32 octets hexadécimaux séparés par des deux-points.`);
}

let entries = [];
if (existsSync(OUTPUT)) {
  try {
    entries = JSON.parse(readFileSync(OUTPUT, 'utf8'));
  } catch (error) {
    usage(`Le fichier existant ${OUTPUT} n'est pas un JSON valide : ${error.message}`);
  }
  if (!Array.isArray(entries)) usage('Le fichier assetlinks.json existant doit contenir un tableau JSON.');
}

// Garde les relations éventuelles d'autres packages du même domaine et remplace
// uniquement l'entrée de l'application courante.
entries = entries.filter((entry) => entry?.target?.package_name !== packageId);
entries.push({
  relation: ['delegate_permission/common.handle_all_urls'],
  target: {
    namespace: 'android_app',
    package_name: packageId,
    sha256_cert_fingerprints: fingerprints,
  },
});

const contents = `${JSON.stringify(entries, null, 2)}\n`;
if (write) {
  mkdirSync(dirname(OUTPUT), { recursive: true });
  writeFileSync(OUTPUT, contents, { mode: 0o644 });
  console.log(`Digital Asset Links écrit dans web/public/.well-known/assetlinks.json (${fingerprints.length} empreinte(s)).`);
  console.log('Déployez ce fichier sur le domaine exact utilisé par la TWA avant de valider le lien dans Google Play.');
} else {
  console.log(contents);
  console.error('\nAucun fichier modifié. Ajoutez --write uniquement après vérification du package et des empreintes Play App Signing.');
}
