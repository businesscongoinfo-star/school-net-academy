/**
 * Analyse IA d'un modèle de bulletin reçu d'un pays (photo ou scan).
 *
 * L'IA ne fait que proposer : elle renvoie un brouillon nettoyé, jamais enregistré tel quel.
 * Le super-administrateur le relit, l'applique au formulaire, puis l'enregistre. Le profil
 * n'est jamais marqué « validé » par l'IA.
 */
import { REFERENCE_MAX_CHARS } from './reportProfiles.js';

const HEADING_KEYS = ['class', 'section', 'subject', 'coefficient'];
const SYSTEM_PROMPT = [
  'Tu analyses la photo d’un bulletin scolaire officiel d’un pays africain.',
  'Tu réponds uniquement par un objet JSON, sans texte autour.',
  'Champs possibles (omets ceux que tu ne peux pas lire ou déduire) :',
  '- ministry (texte, en-tête du ministère), division (texte, sous-en-tête),',
  '- periodLabel (ex. « Trimestre », « Semestre »), periods (entier, nombre de périodes),',
  '- scale (échelle maximale des notes, ex. 20 ou 10), passing (note de réussite dans cette échelle),',
  '- signatures (tableau de 1 à 5 titres de signature, ex. « Le Chef d’établissement »),',
  '- mentions (tableau de {min, label} : seuil minimal et libellé d’appréciation, dans l’échelle),',
  '- headings (objet avec les clés class, section, subject, coefficient et leur libellé exact),',
  '- notes (texte court : ce que tu as lu, et ce qui reste incertain).',
  'N’invente aucune valeur absente de l’image ; mets-la dans notes.',
].join('\n');

const str = (value, max) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined);
const num = (value, min, max) => {
  const n = Number(String(value ?? '').replace(',', '.'));
  return Number.isFinite(n) && n >= min && n <= max ? n : undefined;
};

/** Ramène la réponse de l'IA à des valeurs acceptables par le profil. Tout le reste est écarté. */
export function sanitizeBulletinSuggestion(raw = {}) {
  const out = {};
  const scale = num(raw.scale, 1, 1000);
  if (scale !== undefined) out.scale = scale;
  const passing = num(raw.passing, 0, scale ?? 1000);
  if (passing !== undefined) out.passing = passing;
  const periods = num(raw.periods, 1, 12);
  if (periods !== undefined) out.periods = Math.round(periods);
  for (const key of ['ministry', 'division']) {
    const value = str(raw[key], key === 'ministry' ? 220 : 160);
    if (value) out[key] = value;
  }
  const periodLabel = str(raw.periodLabel, 24);
  if (periodLabel) out.periodLabel = periodLabel;
  if (Array.isArray(raw.signatures)) {
    const signatures = raw.signatures.map((line) => str(line, 60)).filter(Boolean).slice(0, 5);
    if (signatures.length) out.signatures = signatures;
  }
  if (Array.isArray(raw.mentions)) {
    const mentions = raw.mentions
      .map((item) => ({ min: num(item?.min, 0, out.scale ?? scale ?? 1000), label: str(item?.label, 40) }))
      .filter((item) => item.min !== undefined && item.label)
      .sort((a, b) => b.min - a.min)
      .slice(0, 10);
    if (mentions.length) out.mentions = mentions;
  }
  if (raw.headings && typeof raw.headings === 'object') {
    const headings = {};
    for (const key of HEADING_KEYS) {
      const value = str(raw.headings[key], 40);
      if (value) headings[key] = value;
    }
    if (Object.keys(headings).length) out.headings = headings;
  }
  out.notes = str(raw.notes, 600) ?? null;
  return out;
}

/** Appelle le modèle de vision et renvoie un brouillon nettoyé. */
export async function analyzeBulletinImage({ dataUrl, countryName, apiKey, model, fetcher = fetch }) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) throw new Error('Image attendue (JPEG ou PNG).');
  if (dataUrl.length > REFERENCE_MAX_CHARS) throw new Error('Image trop volumineuse.');
  const response = await fetcher('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      temperature: 0,
      max_tokens: 900,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        {
          role: 'user',
          content: [
            { type: 'text', text: `Pays : ${countryName}. Décris le modèle de bulletin visible sur cette photo.` },
            { type: 'image_url', image_url: { url: dataUrl, detail: 'high' } },
          ],
        },
      ],
    }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    const reason = response.status === 401 ? 'clé API refusée'
      : response.status === 429 ? 'quota ou débit dépassé' : `erreur ${response.status}`;
    throw Object.assign(new Error(`Analyse IA impossible : ${reason}.`), { status: 502 });
  }
  const payload = await response.json();
  let parsed;
  try {
    parsed = JSON.parse(payload?.choices?.[0]?.message?.content ?? '');
  } catch {
    throw Object.assign(new Error('Réponse de l’analyse illisible. Réessayez avec une photo plus nette.'), { status: 502 });
  }
  return { suggestion: sanitizeBulletinSuggestion(parsed), status: 'en attente de validation' };
}
