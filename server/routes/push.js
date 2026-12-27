import { Router } from 'express';
import { z } from 'zod';
import { parseBody, asyncHandler } from '../helpers.js';
import { pushEnabled, pushPublicConfig, saveSubscription, removeSubscription } from '../push.js';

const router = Router();

const endpointSchema = z.string().url().max(1000);

// Clé publique VAPID : lue par le navigateur avant de demander l'abonnement.
router.get('/config', (req, res) => {
  res.json(pushPublicConfig());
});

router.post('/subscribe', asyncHandler(async (req, res) => {
  const body = parseBody(z.object({
    endpoint: endpointSchema,
    keys: z.object({
      p256dh: z.string().min(10).max(200),
      auth: z.string().min(4).max(100),
    }),
  }), req.body);
  if (!pushEnabled()) {
    return res.status(503).json({ error: 'Les alertes hors application ne sont pas configurées sur le serveur.', code: 'PUSH_DISABLED' });
  }
  saveSubscription({
    userId: req.user.id,
    tenantId: req.user.tenantId ?? req.user.schoolId ?? null,
    subscription: body,
    userAgent: String(req.headers['user-agent'] ?? '').slice(0, 300),
  });
  res.status(201).json({ ok: true });
}));

router.post('/unsubscribe', asyncHandler(async (req, res) => {
  const body = parseBody(z.object({ endpoint: endpointSchema }), req.body);
  removeSubscription({ userId: req.user.id, endpoint: body.endpoint });
  res.json({ ok: true });
}));

export default router;
