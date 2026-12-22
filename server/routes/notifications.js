import { Router } from 'express';
import { z } from 'zod';
import { all, get, run, now, uid } from '../db.js';
import { parseBody, asyncHandler, notFound, forbidden } from '../helpers.js';
import { requireAuth } from '../auth.js';
import {
  FAMILY_EVENTS, notificationSettings, saveNotificationSettings, parentSmsDeliveryEnabled,
  saveParentSmsDeliveryEnabled, mailConfig, mailReady, smsConfig, smsReady,
  whatsappConfig, whatsappReady, outboundMessagingEnabled,
} from '../settings.js';
import { mailerStatus } from '../mailer.js';
import { hasActivePaidSubscription } from '../platform.js';

const router = Router();
router.use(requireAuth);

const row = (item) => ({
  id: item.id,
  kind: item.kind,
  title: item.title,
  body: item.body,
  link: item.link,
  readAt: item.read_at,
  createdAt: item.created_at,
});

router.get('/', asyncHandler(async (req, res) => {
  const items = all(
    'SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 40',
    req.user.id,
  );
  const unread = get('SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND read_at IS NULL', req.user.id);
  res.json({ items: items.map(row), unread: unread?.c ?? 0 });
}));

/**
 * Notifications automatiques des familles.
 * La matrice est propre à l'établissement : les réglages d'une école ne
 * modifient jamais ceux des autres.
 */
router.get('/settings', asyncHandler(async (req, res) => {
  const tenantId = req.user.tenantId ?? req.user.schoolId ?? null;
  const config = mailConfig();
  const smsSubscriptionActive = hasActivePaidSubscription(tenantId);
  res.json({
    events: FAMILY_EVENTS,
    matrix: notificationSettings(tenantId),
    parentSmsEnabled: parentSmsDeliveryEnabled(tenantId),
    channels: {
      email: {
        ready: mailReady(), provider: config.provider || null, from: config.from,
        fromValid: config.fromValid !== false, fallbackFrom: config.fallbackFrom,
        smtp: { host: config.smtp.host, port: config.smtp.port, user: config.smtp.user },
      },
      sms: {
        ready: smsReady() && outboundMessagingEnabled() && smsSubscriptionActive,
        configured: smsReady(), serviceEnabled: outboundMessagingEnabled(), subscriptionActive: smsSubscriptionActive,
        provider: smsConfig().provider || null, sender: smsConfig().sender,
      },
      whatsapp: {
        ready: whatsappReady() && outboundMessagingEnabled(), configured: whatsappReady(),
        serviceEnabled: outboundMessagingEnabled(), provider: 'twilio', from: whatsappConfig().from || null,
      },
    },
    mail: mailerStatus(),
    canEdit: req.user.role === 'admin',
  });
}));

router.put('/settings', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden();
  const data = parseBody(z.object({
    matrix: z.record(z.string(), z.object({
      email: z.boolean().optional(), sms: z.boolean().optional(), whatsapp: z.boolean().optional(),
    })).optional(),
    parentSmsEnabled: z.boolean().optional(),
  }), req.body);
  const tenantId = req.user.tenantId ?? req.user.schoolId ?? null;
  if (!tenantId) throw forbidden("Votre compte n'est rattaché à aucun établissement.");
  const matrix = saveNotificationSettings(data.matrix ?? {}, tenantId);
  const parentSmsEnabled = data.parentSmsEnabled === undefined
    ? parentSmsDeliveryEnabled(tenantId)
    : saveParentSmsDeliveryEnabled(tenantId, data.parentSmsEnabled);
  res.json({ ok: true, matrix, parentSmsEnabled });
}));

router.post('/:id/read', asyncHandler(async (req, res) => {
  const item = get('SELECT * FROM notifications WHERE id = ? AND user_id = ?', req.params.id, req.user.id);
  if (!item) throw notFound('Notification introuvable.');
  run('UPDATE notifications SET read_at = ? WHERE id = ?', item.read_at ?? now(), item.id);
  res.json({ ok: true });
}));

router.post('/read-all', asyncHandler(async (req, res) => {
  run('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', now(), req.user.id);
  res.json({ ok: true });
}));

router.delete('/:id', asyncHandler(async (req, res) => {
  run('DELETE FROM notifications WHERE id = ? AND user_id = ?', req.params.id, req.user.id);
  res.json({ ok: true });
}));

export default router;
