import express from 'express';

const { Router, raw } = express;
import { get } from '../db.js';
import { verifyWebhookSignature, providerPublic, intentByReference, verifyMonerailsSignature } from '../momo.js';
import { getSetting, setSetting } from '../settings.js';
import { confirmIntent } from './finance.js';
import { recordAudit } from '../audit.js';

/**
 * Webhooks opérateurs Mobile Money — route publique, sans session ni cookie.
 *
 * On ne fait jamais confiance aux données reçues : la référence d'intention est
 * relue en base (donc rattachée à une école), le montant attendu est celui
 * enregistré, et la signature HMAC du corps brut est vérifiée quand
 * `MOMO_WEBHOOK_SECRET` est défini.
 *
 * POST /api/webhooks/momo/:provider
 *   Corps : { reference: "MOMO-2026-00001", status: "SUCCESSFUL", amount, currency }
 */
const router = Router();

const mapStatus = (status) => {
  const value = String(status ?? '').toLowerCase();
  if (['successful', 'success', 'succes', 'succès', 'completed', 'paid', 'paye', 'payé'].includes(value)) return 'paye';
  if (['failed', 'failure', 'echec', 'échec', 'rejected', 'cancelled', 'canceled', 'expired'].includes(value)) return 'echec';
  return 'en_attente';
};

/**
 * Webhook Monerails — `POST /api/webhooks/monerails`.
 *
 * Signature `Monerail-Signature: t=…,v1=…` (HMAC du corps brut), vérifiée avant
 * toute lecture. On ne fait jamais confiance au contenu : la référence
 * (`client_reference`) est relue en base pour retrouver l'intention et l'école.
 */
router.post(
  '/monerails',
  raw({ type: '*/*', limit: '256kb' }),
  async (req, res) => {
    const rawBody = req.body instanceof Buffer ? req.body.toString('utf8') : JSON.stringify(req.body ?? {});
    const signature = verifyMonerailsSignature(rawBody, req.headers['monerail-signature']);
    if (!signature.ok) {
      /*
       * Un webhook refusé est la première cause d'un paiement « invisible » :
       * secret différent de celui de Monerails, ou URL déclarée ailleurs. On
       * garde la trace (sans le corps, qui peut contenir des données client)
       * pour l'afficher dans la console et dans /api/health.
       */
      setSetting('payments', {
        ...(getSetting('payments', {}) || {}),
        lastWebhookError: {
          at: new Date().toISOString(),
          reason: String(signature.reason ?? 'signature invalide'),
          // Aide au diagnostic : horodatage reçu, taille du corps, nb de v1.
          t: signature.t ?? null,
          length: signature.length ?? null,
          variants: signature.variants ?? null,
        },
      });
      recordAudit({ req, action: 'paiement.webhook_refuse', entity: 'payment_intent', after: { fournisseur: 'monerails', motif: signature.reason } });
      return res.status(401).json({ error: 'signature_invalide', detail: signature.reason });
    }

    let event = {};
    try {
      event = JSON.parse(rawBody || '{}');
    } catch {
      return res.status(400).json({ error: 'corps_invalide' });
    }

    const type = String(event.type ?? '');
    // Seuls les événements de paiement nous intéressent ici.
    if (!type.startsWith('checkout.session.') && !type.startsWith('collection.')) {
      return res.status(200).json({ received: true, ignored: type });
    }

    const object = event.data?.object ?? {};
    const reference = object.client_reference
      ?? object.metadata?.reference
      ?? null;
    if (!reference) return res.status(400).json({ error: 'reference_manquante' });

    /*
     * Référence de test (« SELFTEST-… ») : aucun rapprochement de facture, on
     * note simplement que le webhook signé est bien arrivé — c'est ce que la
     * console affiche pour valider l'installation.
     */
    if (String(reference).startsWith('SELFTEST-')) {
      const type = String(event.type ?? '');
      const paid = type.endsWith('.completed') || object.status === 'complete' || object.status === 'succeeded';
      setSetting('payments', {
        ...(getSetting('payments', {}) || {}),
        lastSelfTestEvent: {
          at: new Date().toISOString(),
          type,
          reference: String(reference),
          paid,
          amount: object.amount ?? null,
          currency: object.currency ?? null,
        },
      });
      recordAudit({
        req, action: 'paiement.monerails_autotest', entity: 'payment_intent',
        after: { reference: String(reference), type, paid },
      });
      return res.status(200).json({ ok: true, selftest: true, paid });
    }

    const intent = intentByReference(String(reference));
    if (!intent) return res.status(404).json({ error: 'intention_inconnue', reference });
    if (intent.provider !== 'monerails') {
      return res.status(409).json({ error: 'fournisseur_incoherent', attendu: intent.provider });
    }

    const paid = type.endsWith('.completed') || object.status === 'complete'
      || object.status === 'succeeded';
    const failed = type.endsWith('.expired') || type.endsWith('.failed') || type.endsWith('.canceled')
      || ['failed', 'expired', 'canceled'].includes(String(object.status));

    // Réponse immédiate : Monerails réessaie en cas de lenteur.
    res.status(200).json({ received: true });

    if (paid) {
      // Montant incohérent = on refuse : jamais encaisser moins que dû.
      const received = Number(object.amount ?? object.net ?? 0);
      const expected = Number(intent.amount_minor) || 0;
      if (Number.isFinite(received) && received > 0 && expected > 0 && received !== expected) {
        recordAudit({
          action: 'paiement.monerails_montant_invalide', entity: 'payment_intent', entityId: intent.id,
          after: { attenduMinor: expected, recu: received },
        });
        return;
      }
      try {
        await confirmIntent(intent, {
          user: { id: null, name: 'webhook:monerails', role: 'systeme' },
          ip: req.ip,
          headers: req.headers,
        }, object);
      } catch { /* la facture reste impayée : l'école rapproche manuellement */ }
    } else {
      recordAudit({
        action: 'paiement.monerails_echec', entity: 'payment_intent', entityId: intent.id,
        after: { reference: intent.reference, statut: 'echec', type },
      });
    }
  },
);

router.post(
  '/momo/:provider',
  raw({ type: '*/*', limit: '256kb' }),
  async (req, res) => {
    const provider = String(req.params.provider || '').toLowerCase();
    if (!providerPublic(provider)) {
      return res.status(404).json({ error: 'operateur_inconnu' });
    }

    const rawBody = req.body instanceof Buffer ? req.body.toString('utf8') : JSON.stringify(req.body ?? {});
    const signature = verifyWebhookSignature(rawBody, req.headers);
    if (!signature.ok) {
      return res.status(401).json({ error: 'signature_invalide', detail: signature.reason });
    }

    let payload = {};
    try {
      payload = JSON.parse(rawBody || '{}');
    } catch {
      return res.status(400).json({ error: 'corps_invalide' });
    }

    const reference = payload.reference ?? payload.externalId ?? payload.external_id ?? payload.referenceId;
    if (!reference) return res.status(400).json({ error: 'reference_manquante' });

    const intent = intentByReference(String(reference));
    if (!intent) return res.status(404).json({ error: 'intention_inconnue', reference });
    if (intent.provider !== provider) {
      return res.status(409).json({ error: 'operateur_incoherent', attendu: intent.provider });
    }

    const status = mapStatus(payload.status ?? payload.state ?? payload.transactionStatus);
    if (status === 'en_attente') {
      return res.json({ ok: true, status: 'en_attente', intentId: intent.id });
    }

    if (status === 'echec') {
      const { run, now } = await import('../db.js');
      run("UPDATE payment_intents SET status = 'echec', updated_at = ?, payload = ? WHERE id = ?",
        now(), JSON.stringify(payload).slice(0, 4000), intent.id);
      recordAudit({
        action: 'paiement.momo_echec', entity: 'payment_intent', entityId: intent.id,
        after: { reference: intent.reference, operateur: provider, statut: 'echec' },
      });
      return res.json({ ok: true, status: 'echec', intentId: intent.id });
    }

    // Montant reçu : s'il est fourni et incohérent, on refuse la confirmation.
    if (payload.amount !== undefined && payload.amount !== null) {
      const received = Number(payload.amount);
      const expected = Number(intent.amount_minor) || 0;
      if (Number.isFinite(received) && received > 0 && received !== expected) {
        recordAudit({
          action: 'paiement.momo_montant_invalide', entity: 'payment_intent', entityId: intent.id,
            after: { attenduMinor: expected, recu: received },
        });
        return res.status(409).json({ error: 'montant_incoherent', attenduMinor: expected, recu: received });
      }
    }

    try {
      const result = await confirmIntent(intent, {
        user: { id: null, name: `webhook:${provider}`, role: 'systeme' },
        ip: req.ip,
        headers: req.headers,
      }, payload);
      return res.json({ ok: true, status: 'paye', ...result });
    } catch (error) {
      return res.status(409).json({ error: 'confirmation_impossible', detail: String(error?.message ?? error) });
    }
  },
);

/** Sonde publique : indique les opérateurs configurés (aucun secret exposé). */
router.get('/momo', (req, res) => {
  res.json({
    providers: ['mtn', 'airtel', 'orange', 'monerails'].map(providerPublic),
    signature: process.env.MOMO_WEBHOOK_SECRET
      ? 'hmac-sha256'
      : 'refusee (aucun secret configuré) — confirmation via l’endpoint de simulation réservé à la direction',
  });
});

export default router;
