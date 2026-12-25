import { PAGE_TRANSLATIONS } from './page-translations';

/**
 * Vocabulaire déjà traduit dans la plateforme : seuls les mots simples (un seul mot, sans espace)
 * sont utilisés, dans les cinq langues. Aucun appel externe pour traduire un mot.
 */
export const GLOSSARY_LANGS = ['fr', 'en', 'sw', 'ar', 'pt'] as const;
export type GlossaryLang = typeof GLOSSARY_LANGS[number];

const isWord = (value: string) => value.length > 0 && value.length <= 40 && !/\s/.test(value);

type Row = readonly [fr: string, en: string, sw: string, ar: string, pt: string];

const rows: Row[] = Object.entries(PAGE_TRANSLATIONS)
  .filter(([source, values]) => isWord(source) && values.length === 4 && values.every(isWord))
  .map(([source, values]) => [source, values[0], values[1], values[2], values[3]] as const);

const indexes: Record<GlossaryLang, Map<string, Row>> = {
  fr: new Map(), en: new Map(), sw: new Map(), ar: new Map(), pt: new Map(),
};
for (const row of rows) {
  GLOSSARY_LANGS.forEach((lang, position) => {
    const key = row[position].normalize('NFC').toLocaleLowerCase(lang);
    if (!indexes[lang].has(key)) indexes[lang].set(key, row);
  });
}

/** Traduction d'un mot du vocabulaire de la plateforme, ou null si le mot n'y figure pas. */
export function translateWord(word: string, from: GlossaryLang, to: GlossaryLang): string | null {
  const clean = word.trim().normalize('NFC');
  if (!clean) return null;
  if (from === to) return clean;
  const row = indexes[from].get(clean.toLocaleLowerCase(from));
  if (!row) return null;
  return row[GLOSSARY_LANGS.indexOf(to)] ?? null;
}
