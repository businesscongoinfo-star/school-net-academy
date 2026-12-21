import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (file) => readFileSync(resolve(process.cwd(), file), 'utf8');
const source = read('web/src/lib/course-translations.ts');
const start = source.indexOf('export const COURSE_TRANSLATIONS');
const end = source.indexOf('\n};', start);
if (start < 0 || end < 0) throw new Error('Course translation catalogue was not found.');

function readQuoted(text, startAt) {
  const quote = text[startAt];
  if (quote !== "'" && quote !== '"') throw new Error(`Expected a quoted string near: ${text.slice(startAt, startAt + 30)}`);
  let value = '';
  for (let index = startAt + 1; index < text.length; index += 1) {
    const char = text[index];
    if (char === quote) return { value, next: index + 1 };
    if (char === '\\') {
      index += 1;
      if (index >= text.length) throw new Error('Unterminated escape in course translations.');
      const escaped = text[index];
      value += escaped === 'n' ? '\n' : escaped === 't' ? '\t' : escaped;
    } else value += char;
  }
  throw new Error('Unterminated string in course translations.');
}

function parseEntry(line) {
  let index = line.search(/\S/);
  if (index < 0 || (line[index] !== "'" && line[index] !== '"')) return null;
  const key = readQuoted(line, index);
  index = key.next;
  while (/\s/.test(line[index] ?? '')) index += 1;
  if (line[index++] !== ':') return null;
  while (/\s/.test(line[index] ?? '')) index += 1;
  if (line[index++] !== '[') throw new Error(`Translation ${key.value} is not a language array.`);
  const values = [];
  while (values.length < 4) {
    while (/\s/.test(line[index] ?? '')) index += 1;
    const item = readQuoted(line, index);
    values.push(item.value);
    index = item.next;
    while (/\s/.test(line[index] ?? '')) index += 1;
    if (values.length < 4 && line[index++] !== ',') throw new Error(`Translation ${key.value} must have four language values.`);
  }
  while (/\s/.test(line[index] ?? '')) index += 1;
  if (line[index++] !== ']') throw new Error(`Translation ${key.value} must have four language values.`);
  return [key.value, values];
}

const translations = new Map();
for (const line of source.slice(start, end).split('\n')) {
  const entry = parseEntry(line);
  if (!entry) continue;
  const [key, values] = entry;
  if (translations.has(key)) throw new Error(`Duplicate course translation key: ${key}`);
  if (values.length !== 4 || values.some((value) => !value.trim())) throw new Error(`Incomplete translation for: ${key}`);
  const placeholders = (text) => [...text.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((match) => match[1]).sort().join(',');
  const expected = placeholders(key);
  for (const value of values) {
    if (placeholders(value) !== expected) throw new Error(`Placeholder mismatch for ${JSON.stringify(key)}: ${JSON.stringify(value)}`);
  }
  translations.set(key, values);
}

// The family-learning page has its own concise copy table rather than using
// the shared translation catalogue. Keep every language structurally complete.
const learning = read('web/src/pages/Learning.tsx');
const copyStart = learning.indexOf('const COPY = {');
const copyEnd = learning.indexOf('\n} as const;', copyStart);
if (copyStart < 0 || copyEnd < 0) throw new Error('Family-learning translations were not found.');
const copySource = learning.slice(copyStart, copyEnd);
function learningKeys(language) {
  const line = copySource.split('\n').find((value) => value.startsWith(`  ${language}: {`));
  if (!line) throw new Error(`Missing ${language} copy in the family-learning page.`);
  const body = line.slice(line.indexOf('{') + 1, line.lastIndexOf('}')).trim();
  return [...body.matchAll(/(?:^|,\s*)([a-zA-Z][a-zA-Z0-9]*):\s*'/g)].map((item) => item[1]).sort();
}
const sourceLearningKeys = learningKeys('fr');
if (!sourceLearningKeys.includes('title') || !sourceLearningKeys.includes('joinLive')) {
  throw new Error('Family-learning source copy could not be parsed.');
}
for (const language of ['en', 'sw', 'ar', 'pt']) {
  const actual = learningKeys(language);
  if (actual.join('|') !== sourceLearningKeys.join('|')) {
    throw new Error(`Family-learning copy is incomplete in ${language}.`);
  }
}

const required = new Set();
for (const [file, functionName] of [
  ['web/src/pages/Courses.tsx', '__snaT'],
  ['web/src/pages/StudentPortal.tsx', 't'],
]) {
  const page = read(file);
  const call = new RegExp(`\\b${functionName}\\(\\s*(['\"])((?:\\\\.|(?!\\1)[\\s\\S])*?)\\1`, 'g');
  for (const match of page.matchAll(call)) required.add(readQuoted(`${match[1]}${match[2]}${match[1]}`, 0).value);
}

// Alternatives passed to translators conditionally, plus values returned by
// static lesson/status/tab catalogs and the scheduled-session schema.
for (const key of [
  'Cours créé', 'Cours mis à jour', 'Cours publié', 'Cours dépublié',
  'Les élèves peuvent accéder au cours.', 'Le cours n’est plus visible des élèves.',
  'Modifier le cours', 'Créer un cours en ligne', 'Enregistrer', 'Créer le cours',
  'Aucun cours ne correspond', 'Le catalogue est vide',
  'Modifiez vos filtres pour découvrir d’autres cours.',
  'Créez un cours, ajoutez des leçons puis publiez-le aux élèves.',
  'Dépublier', 'Publier', 'Visible des élèves', 'Non visible',
  'Modifier la leçon', 'Ajouter une leçon', 'Enregistrer la leçon', 'Ajouter la leçon',
  'Publié', 'Brouillon', 'Archivé', 'Chapitre', 'Leçon', 'Exercice', 'Quiz', 'Ressource', 'Cours en direct',
  'Accueil', 'Mes cours', 'Documents', 'Messages', 'Annonces', 'En cours', 'Clôturé',
  'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche',
  'Champ obligatoire manquant.', 'Valeur invalide.', 'Position',
  'Niveau ou parcours', 'Matière ou domaine d’enseignement', 'Matière enseignée', 'Classe ou niveau',
  'Titre du cours requis.', 'Titre de la leçon requis.', 'Matière requise.', 'Niveau requis.',
  'Utilisez un lien HTTPS valide.', 'Date de séance invalide.',
  'Une séance en direct doit avoir une date et un lien HTTPS.', 'Aucune modification fournie.',
  'Cours introuvable.', 'Leçon introuvable.', 'Le cours est déjà dans cet état.',
  'Action non autorisée pour votre profil.', 'Activation impossible.',
  'Lien invalide, expiré ou non utilisable. Contactez votre établissement.',
  'Cours', 'TD', 'TP', 'Examen', 'Soutenance', 'Publier le cours',
  'Mathématiques', 'Français', 'Anglais', 'Physique-Chimie', 'SVT', 'Histoire-Géographie',
  'Informatique', 'Philosophie', 'Éducation civique', 'EPS', 'Mathématiques appliquées',
  '6ème', '5ème', '4ème', '3ème', '2nde', '1ère', 'Terminale', 'L1', 'L2', 'L3', 'M1', 'M2', 'D1', 'D2', 'BTS1', 'C1',
]) required.add(key);

const missing = [...required].filter((key) => !translations.has(key)).sort();
if (missing.length) throw new Error(`Missing course translations (${missing.length}):\n${missing.map((key) => `  - ${key}`).join('\n')}`);
console.log(`✓ ${translations.size} course and student-portal strings translated in English, Swahili, Arabic and Portuguese.`);
