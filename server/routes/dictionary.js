import { Router } from 'express';
import { z } from 'zod';
import { aiConfig } from '../settings.js';
import { db, get, now, run } from '../db.js';
import { asyncHandler, parseBody } from '../helpers.js';
import { studentPortalEnabled } from '../flags.js';
import { studentIdentity } from '../studentPortal.js';
import { requireTenantFeature, tenantFeatureEnabled } from '../tenant-features.js';

/**
 * Dictionnaire : définitions, prononciation, exemples et traduction d'un mot.
 * Réservé aux espaces des familles, des élèves et des équipes, et seulement si la
 * super-administration a ouvert la fonction « Dictionnaire » pour l'établissement
 * (contrôle appliqué côté serveur dans app.js).
 */
const router = Router();
const LANGS = ['fr', 'en', 'sw', 'ar', 'pt'];
// Un mot : lettres (toutes écritures), apostrophes, traits d'union, 1 à 40 caractères.
const WORD = /^\p{L}[\p{L}\p{M}'’-]{0,39}$/u;
const WINDOW_MS = 15 * 60 * 1000;
const LIMIT = 60;
const windows = new Map();

const SYSTEM_PROMPT = `Tu es un dictionnaire scolaire fiable. Pour le mot donné, réponds uniquement avec un objet JSON valide ayant exactement ces clés :
- "word" : le mot tel qu'il doit s'écrire ;
- "partOfSpeech" : la nature du mot dans la langue du mot (nom, verbe, adjectif…) ;
- "pronunciation" : une transcription simple et lisible ;
- "meanings" : de 1 à 4 objets {"definition": courte définition adaptée à un élève, "example": une phrase d'exemple} ;
- "translation" : le mot traduit dans la langue de traduction demandée ;
- "synonyms" : jusqu'à 5 synonymes dans la langue du mot.
Si ce n'est pas un mot existant, renvoie "meanings" vide. N'ajoute aucun texte hors du JSON.`;

function claimSlot(userId) {
  const timestamp = Date.now();
  for (const [key, entry] of windows) if (entry.reset <= timestamp) windows.delete(key);
  const entry = windows.get(userId) ?? { count: 0, reset: timestamp + WINDOW_MS };
  if (entry.count >= LIMIT) return false;
  entry.count += 1;
  windows.set(userId, entry);
  return true;
}

const clean = (value, max) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** Ne garde que les champs attendus, bornés en taille ; null si la réponse n'est pas exploitable. */
export function normalizeDictionaryEntry(raw, fallbackWord) {
  if (!raw || typeof raw !== 'object') return null;
  const meanings = (Array.isArray(raw.meanings) ? raw.meanings : [])
    .map((item) => ({ definition: clean(item?.definition, 300), example: clean(item?.example, 300) }))
    .filter((item) => item.definition)
    .slice(0, 4);
  if (!meanings.length) return null;
  return {
    word: clean(raw.word, 40) || fallbackWord,
    partOfSpeech: clean(raw.partOfSpeech, 40),
    pronunciation: clean(raw.pronunciation, 60),
    meanings,
    translation: clean(raw.translation, 120),
    synonyms: (Array.isArray(raw.synonyms) ? raw.synonyms : []).map((item) => clean(item, 40)).filter(Boolean).slice(0, 5),
  };
}

router.use((req, res, next) => {
  const user = req.user;
  if (user?.role === 'student') {
    if (!studentPortalEnabled()) return res.status(403).json({ error: 'Accès interdit.' });
    if (!studentIdentity(db, user.id)) return res.status(403).json({ error: 'Accès interdit.' });
  } else if (!['parent', 'admin', 'teacher', 'staff'].includes(user?.role)) {
    return res.status(403).json({ error: 'Accès interdit.' });
  }
  res.set('Cache-Control', 'no-store');
  next();
});

router.get('/status', (req, res) => {
  const tenantId = req.user?.tenantId ?? req.user?.schoolId ?? null;
  res.json({ enabled: tenantFeatureEnabled(tenantId, 'dictionnaire') });
});

router.get('/lookup', requireTenantFeature('dictionnaire'), asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    word: z.string().trim().min(1).max(40),
    from: z.enum(LANGS).default('fr'),
    to: z.enum(LANGS).default('fr'),
  }), req.query);
  if (!WORD.test(data.word)) return res.status(400).json({ error: 'Saisissez un seul mot (lettres, apostrophe ou trait d’union).' });
  const word = data.word.normalize('NFC');
  const key = `${data.from}|${data.to}|${word.toLocaleLowerCase(data.from)}`;

  const cached = get('SELECT payload FROM dictionary_entries WHERE lookup_key = ?', key);
  if (cached) return res.json({ entry: JSON.parse(cached.payload), cached: true });

  const config = aiConfig();
  if (!config.apiKey) return res.status(503).json({ error: 'Le dictionnaire n’est pas disponible pour le moment.' });
  if (!claimSlot(req.user.id)) return res.status(429).json({ error: 'Trop de recherches : patientez quelques minutes.' });

  try {
    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
      body: JSON.stringify({
        model: config.model,
        temperature: 0.2,
        max_tokens: 700,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: `Mot : ${word}\nLangue du mot : ${data.from}\nLangue de la traduction : ${data.to}` },
        ],
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return res.status(503).json({ error: 'Le dictionnaire est temporairement indisponible.' });
    const payload = await response.json();
    let raw = null;
    try { raw = JSON.parse(payload?.choices?.[0]?.message?.content ?? ''); } catch { raw = null; }
    const entry = normalizeDictionaryEntry(raw, word);
    if (!entry) return res.status(404).json({ error: 'Ce mot n’a pas été trouvé.' });
    run(`INSERT OR REPLACE INTO dictionary_entries (lookup_key, word, from_lang, to_lang, payload, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`, key, word, data.from, data.to, JSON.stringify(entry), now());
    res.json({ entry, cached: false });
  } catch {
    res.status(503).json({ error: 'Le dictionnaire est temporairement indisponible.' });
  }
}));

export default router;
