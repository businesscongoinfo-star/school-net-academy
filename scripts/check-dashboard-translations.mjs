import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = process.cwd();
const read = (path) => readFileSync(resolve(root, path), 'utf8');
const languages = ['en', 'sw', 'ar', 'pt'];
const dictionarySource = read('web/src/lib/dashboard-translations.ts');
const dictionaryStart = dictionarySource.indexOf('export const DASHBOARD_TRANSLATIONS');
const dictionaryEnd = dictionarySource.indexOf('\n};', dictionaryStart);
if (dictionaryStart < 0 || dictionaryEnd < 0) throw new Error('Dashboard translation catalog was not found.');

function readQuoted(source, start) {
  const quote = source[start];
  if (quote !== "'" && quote !== '"') throw new Error(`Expected a quoted string near: ${source.slice(start, start + 30)}`);
  let value = '';
  for (let index = start + 1; index < source.length; index += 1) {
    const char = source[index];
    if (char === quote) return { value, next: index + 1 };
    if (char === '\\') {
      index += 1;
      if (index >= source.length) throw new Error('Unterminated escape in dashboard translations.');
      const escaped = source[index];
      value += escaped === 'n' ? '\n' : escaped === 't' ? '\t' : escaped;
    } else {
      value += char;
    }
  }
  throw new Error('Unterminated string in dashboard translations.');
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
for (const line of dictionarySource.slice(dictionaryStart, dictionaryEnd).split('\n')) {
  const entry = parseEntry(line);
  if (!entry) continue;
  const [key, values] = entry;
  if (translations.has(key)) throw new Error(`Duplicate dashboard translation key: ${key}`);
  if (values.length !== languages.length || values.some((value) => !value.trim())) {
    throw new Error(`Incomplete translation for: ${key}`);
  }
  const placeholders = (text) => [...text.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((match) => match[1]).sort().join(',');
  const expected = placeholders(key);
  for (const language of values) {
    if (placeholders(language) !== expected) {
      throw new Error(`Placeholder mismatch for ${JSON.stringify(key)}: ${JSON.stringify(language)}`);
    }
  }
  translations.set(key, values);
}

const required = new Set();
const dashboardFiles = [
  'web/src/pages/dashboard/admin-dashboard.tsx',
  'web/src/pages/dashboard/teacher-dashboard.tsx',
  'web/src/pages/dashboard/parent-dashboard.tsx',
  'web/src/pages/dashboard/staff-dashboard.tsx',
  'web/src/pages/dashboard/academic-dashboard.tsx',
  'web/src/components/school-comms.tsx',
  'web/src/components/charts.tsx',
];
for (const path of dashboardFiles) {
  const source = read(path);
  const tCall = /\bt\(\s*(['"])((?:\\.|(?!\1)[\s\S])*?)\1/g;
  for (const match of source.matchAll(tCall)) {
    const quote = match[1];
    const decoded = readQuoted(`${quote}${match[2]}${quote}`, 0).value;
    required.add(decoded);
  }
  // Labels passed to t() from statically declared shortcut/module catalogs.
  const staticLabel = /\b(?:label|hint):\s*(['"])((?:\\.|(?!\1)[\s\S])*?)\1/g;
  for (const match of source.matchAll(staticLabel)) {
    required.add(readQuoted(`${match[1]}${match[2]}${match[1]}`, 0).value);
  }
}

// Le tableau de bord universitaire/institut/centre passe beaucoup de libellés
// au traducteur par des propriétés (`t(profile.title)`, `t(step.label)`).
// Ils échappent donc à l'analyse des appels t() littéraux ci-dessus.
const academicSource = read('web/src/pages/dashboard/academic-dashboard.tsx');
const academicCopy = /\b(?:title|intro|learnerLabel|programLabel|structureLabel|courseLabel|feeLabel|agendaTitle|operationsTitle|label|hint):\s*(['"])((?:\\.|(?!\1)[\s\S])*?)\1/g;
for (const match of academicSource.matchAll(academicCopy)) {
  required.add(readQuoted(`${match[1]}${match[2]}${match[1]}`, 0).value);
}
for (const greeting of ['Bonjour', 'Bon après-midi', 'Bonsoir']) required.add(greeting);

// Les libellés de navigation changent selon le type d’établissement. Le tableau
// source est transformé avant d’être passé à t(), donc inventorions ses valeurs.
const institutionTypesSource = read('web/src/lib/institution-types.ts');
const institutionLabelsStart = institutionTypesSource.indexOf('const labels:');
const institutionLabelsEnd = institutionTypesSource.indexOf('\n  return labels', institutionLabelsStart);
if (institutionLabelsStart < 0 || institutionLabelsEnd < 0) throw new Error('Could not find institution navigation labels.');
const institutionLabels = institutionTypesSource.slice(institutionLabelsStart, institutionLabelsEnd);
const mappedLabel = /:\s*(['"])((?:\\.|(?!\1)[\s\S])*?)\1/g;
for (const match of institutionLabels.matchAll(mappedLabel)) {
  required.add(readQuoted(`${match[1]}${match[2]}${match[1]}`, 0).value);
}
const institutionOptionsStart = institutionTypesSource.indexOf('export const INSTITUTION_TYPE_OPTIONS');
const institutionOptionsEnd = institutionTypesSource.indexOf('export type InstitutionType', institutionOptionsStart);
for (const match of institutionTypesSource.slice(institutionOptionsStart, institutionOptionsEnd).matchAll(/\blabel:\s*(['"])((?:\\.|(?!\1)[\s\S])*?)\1/g)) {
  required.add(readQuoted(`${match[1]}${match[2]}${match[1]}`, 0).value);
}

// Autres libellés choisis par le rôle et le type d’établissement, puis transmis
// indirectement à t() (enfants/étudiants, classe/programme, frais, période).
const internalModes = new Set(['early_childhood', 'school', 'university', 'institute', 'training', 'mixed']);
for (const path of [
  'web/src/pages/dashboard/staff-dashboard.tsx',
  'web/src/pages/dashboard/teacher-dashboard.tsx',
  'web/src/pages/dashboard/parent-dashboard.tsx',
]) {
  const source = read(path);
  const dynamicLabels = /\b(?:const|let)\s+(?:learnerLabel|groupLabel|feeLabel|institutionName|periodLabel)\s*=([\s\S]*?);/g;
  for (const definition of source.matchAll(dynamicLabels)) {
    const literals = /(['"])((?:\\.|(?!\1)[\s\S])*?)\1/g;
    for (const match of definition[1].matchAll(literals)) {
      const value = readQuoted(`${match[1]}${match[2]}${match[1]}`, 0).value;
      if (!internalModes.has(value)) required.add(value);
    }
  }
}

// Values returned by shared data maps and enums are dynamic at render time, but
// their labels come from these fixed catalogs and therefore need translations.
const roleSource = read('server/roles.js');
for (const match of roleSource.matchAll(/\blabel:\s*(['"])(.*?)\1/g)) required.add(match[2]);
const messageSource = read('server/messaging.js');
for (const match of messageSource.matchAll(/\blabel:\s*(['"])(.*?)\1/g)) required.add(match[2]);
const labelsSource = read('web/src/lib/labels.ts');
for (const name of ['PAYMENT_STATUS', 'ADMISSION_STATUS', 'AUDIENCE']) {
  const start = labelsSource.indexOf(`export const ${name}`);
  const end = labelsSource.indexOf('\n};', start);
  if (start < 0 || end < 0) throw new Error(`Could not find ${name} label catalog.`);
  const block = labelsSource.slice(start, end);
  for (const match of block.matchAll(/\b(?:label|short):\s*(['"])(.*?)\1/g)) required.add(match[2]);
}
const appreciationStart = labelsSource.indexOf('export function appreciationOf');
const appreciationEnd = labelsSource.indexOf('\n}', appreciationStart);
for (const match of labelsSource.slice(appreciationStart, appreciationEnd).matchAll(/\blabel:\s*(['"])(.*?)\1/g)) required.add(match[2]);
const roleLabelsStart = labelsSource.indexOf('export const ROLE_LABEL');
const roleLabelsEnd = labelsSource.indexOf('\n};', roleLabelsStart);
for (const match of labelsSource.slice(roleLabelsStart, roleLabelsEnd).matchAll(/:\s*(['"])(.*?)\1/g)) required.add(match[2]);

const scheduleSource = read('server/routes/schedules.js');
const scheduleKinds = scheduleSource.match(/kind:\s*z\.enum\(\[([^\]]+)\]/)?.[1] ?? '';
for (const match of scheduleKinds.matchAll(/['"]([^'"]+)['"]/g)) required.add(match[1]);
const analyticsSource = read('server/routes/analytics.js');
for (const match of analyticsSource.matchAll(/\blabel:\s*'([^']+)'/g)) required.add(match[1]);
for (const value of ['Mobile Money', 'Espèces', 'Virement bancaire', 'Chèque', 'Scolarité', 'Inscription', 'Cantine', 'Transport', "Frais d'examen", 'Trimestre 1', 'Trimestre 2', 'Trimestre 3']) {
  required.add(value);
}

const missing = [...required].filter((key) => !translations.has(key)).sort();
if (missing.length) {
  console.error(`Missing dashboard translations (${missing.length}):`);
  for (const key of missing) console.error(`- ${key}`);
  process.exitCode = 1;
} else {
  console.log(`Dashboard translations: ${translations.size} entries cover ${required.size} static labels across EN, SW, AR and PT.`);
}
