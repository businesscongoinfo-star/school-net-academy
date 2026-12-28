// Contrôle des textes juridiques : chaque texte français du serveur doit avoir ses
// quatre traductions (en, sw, ar, pt), les mêmes placeholders et les mêmes textes côté web.
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const [serverSrc, webSrc, dictSrc] = await Promise.all([
  read('server/content.js'), read('web/src/lib/content.ts'), read('web/src/lib/legal-translations.ts'),
]);

const KEY = /(updatedAt|contactTitle|contactText|intro|heading|body):\s*("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')/g;
const unquote = (raw) => (raw[0] === '"' ? JSON.parse(raw) : raw.slice(1, -1).replace(/\\'/g, "'"));

function legalStrings(src, path) {
  // Le bloc de valeurs suit « legal: { » et « updatedAt » ; le type TypeScript ne contient pas de valeurs.
  // Plusieurs blocs « legal » existent dans un même fichier : on retient celui qui contient les textes complets.
  const blocks = [...src.matchAll(/ {2}legal: \{\s*updatedAt:/g)].map((m) => {
    const end = src.indexOf('  banner: {', m.index);
    return end > m.index ? src.slice(m.index, end) : '';
  });
  const block = blocks.find((text) => /updatedAt:\s*['"]/.test(text) && /privacy:\s*\{/.test(text) && /terms:\s*\{/.test(text));
  assert.ok(block, `bloc legal complet introuvable dans ${path}`);
  return [...block.matchAll(KEY)].map((m) => unquote(m[2]));
}

const serverTexts = [...new Set(legalStrings(serverSrc, 'server/content.js'))];
const webTexts = [...new Set(legalStrings(webSrc, 'web/src/lib/content.ts'))];
assert.ok(serverTexts.length >= 30, `trop peu de textes juridiques détectés (${serverTexts.length})`);

const missingInWeb = serverTexts.filter((text) => !webTexts.includes(text));
const extraInWeb = webTexts.filter((text) => !serverTexts.includes(text));
assert.deepEqual(missingInWeb, [], 'textes présents côté serveur mais absents du web');
assert.deepEqual(extraInWeb, [], 'textes présents côté web mais absents du serveur');

// Dictionnaire : clés JSON, valeurs à quatre entrées.
const entries = new Map();
for (const match of dictSrc.matchAll(/^\s*("(?:[^"\\\n]|\\.)*"):\s*(\[[^\]]*\]),?$/gm)) {
  entries.set(JSON.parse(match[1]), JSON.parse(match[2]));
}

const titles = ["Conditions d'utilisation", 'Politique de confidentialité'];
const required = [...serverTexts, ...titles];
const problems = [];
for (const text of required) {
  const entry = entries.get(text);
  if (!entry) { problems.push(`pas de traduction : ${text.slice(0, 60)}`); continue; }
  if (entry.length !== 4 || entry.some((value) => typeof value !== 'string' || !value.trim())) {
    problems.push(`entrée incomplète : ${text.slice(0, 60)}`);
    continue;
  }
  const placeholders = (text.match(/\{contactEmail\}/g) ?? []).length;
  entry.forEach((value, index) => {
    if ((value.match(/\{contactEmail\}/g) ?? []).length !== placeholders) {
      problems.push(`placeholder {contactEmail} modifié (langue ${['en', 'sw', 'ar', 'pt'][index]}) : ${text.slice(0, 50)}`);
    }
  });
  if (!/[\u0600-\u06FF]/.test(entry[2])) problems.push(`arabe absent : ${text.slice(0, 50)}`);
}
for (const text of entries.keys()) {
  if (!required.includes(text)) problems.push(`clé inutilisée (texte modifié ?) : ${text.slice(0, 60)}`);
}

if (problems.length) {
  console.error(`✗ Textes juridiques : ${problems.length} problème(s)`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log(`✓ Textes juridiques : ${required.length} textes traduits en anglais, swahili, arabe et portugais ; web et serveur identiques.`);
