import { Router } from 'express';
import { z } from 'zod';
import { aiConfig } from '../settings.js';
import { tenantOf } from '../platform.js';
import { asyncHandler, parseBody } from '../helpers.js';

const router = Router();
const windows = new Map();
const WINDOW_MS = 15 * 60 * 1000;
const LIMIT = 12;
const PROMPT = `Tu es un tuteur pédagogique pour des élèves et étudiants, parfois mineurs.
Réponds dans la langue demandée, avec des explications adaptées au niveau indiqué par l'utilisateur.
Aide à comprendre en donnant des étapes, des indices et des exemples, plutôt qu'à simplement faire un devoir à sa place.
Si l'utilisateur propose une réponse, explique avec bienveillance ce qui est correct et ce qui doit être revu.
Signale les incertitudes et rappelle que l'enseignant reste la référence pour les notes et corrections.
Ne demande jamais de nom, coordonnées, école ou autres données personnelles. Ne prétends pas accéder aux cours, notes ou dossiers.
Pour une demande de mise en danger ou de contenu sexuel concernant un mineur, donne une réponse sûre et adaptée à son âge.`;

router.use((req, res, next) => {
  if (!['parent', 'admin', 'teacher'].includes(req.user?.role)) return res.status(403).json({ error: 'Accès interdit.' });
  res.set('Cache-Control', 'no-store');
  next();
});

function paidAccess(user) {
  const tenant = tenantOf(user);
  const expiry = Date.parse(tenant?.paid_until ?? '');
  return Boolean(tenant && tenant.status === 'actif' && tenant.plan && Number.isFinite(expiry) && expiry > Date.now());
}
router.get('/status', (req, res) => res.json({ configured: Boolean(aiConfig().apiKey), entitled: paidAccess(req.user) }));

router.post('/question', asyncHandler(async (req, res) => {
  if (!paidAccess(req.user)) return res.status(403).json({ error: 'Un abonnement établissement actif est nécessaire.', code: 'AI_SUBSCRIPTION_REQUIRED' });
  const data = parseBody(z.object({
    question: z.string().trim().min(2).max(1800),
    language: z.enum(['fr', 'en', 'sw', 'ar', 'pt']),
    consent: z.literal(true),
  }).strict(), req.body);
  const config = aiConfig();
  if (!config.apiKey) return res.status(503).json({ error: 'L’assistant pédagogique n’est pas configuré.' });
  const now = Date.now();
  // Garde-fou local à chaque instance, non partagé entre instances ou redémarrages.
  for (const [key, entry] of windows) if (entry.reset <= now) windows.delete(key);
  const key = req.user.id;
  const entry = windows.get(key) ?? { count: 0, reset: now + WINDOW_MS, pending: false };
  if (entry.pending || entry.count >= LIMIT) return res.status(429).json({ error: 'Veuillez patienter avant de poser une autre question.' });
  entry.count++; entry.pending = true; windows.set(key, entry);
  try {
    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
      body: JSON.stringify({ model: config.model, temperature: config.temperature, max_tokens: config.maxTokens,
        messages: [{ role: 'system', content: PROMPT }, { role: 'user', content: `Langue de réponse : ${data.language}.\nQuestion : ${data.question}` }] }),
      signal: AbortSignal.timeout(25_000),
    });
    if (!response.ok) return res.status(503).json({ error: 'L’assistant pédagogique est temporairement indisponible.' });
    const payload = await response.json();
    const reply = payload?.choices?.[0]?.message?.content;
    if (typeof reply !== 'string' || !reply.trim()) return res.status(503).json({ error: 'L’assistant pédagogique est temporairement indisponible.' });
    return res.json({ reply: reply.trim().slice(0, 8000), source: 'openai' });
  } catch {
    return res.status(503).json({ error: 'L’assistant pédagogique est temporairement indisponible.' });
  } finally {
    entry.pending = false;
  }
}));

export default router;
