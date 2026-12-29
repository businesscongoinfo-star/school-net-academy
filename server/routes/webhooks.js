import express from 'express';

const { Router, raw } = express;
import { get } from '../db.js';
import { intentByReference, verifyMonerailsSignature } from '../momo.js';
import { matchesLegacyCgMobileMoneyPhone, parseMobileMoneyPhone } from '../countries.js';
import { getSetting, setSetting } from '../settings.js';
import { notify, sendSms } from '../platform.js';
import { emailTo } from '../notify.js';
import { confirmIntent } from './finance.js';
import { handleOptgatewayWebhook } from '../optgatewayPayments.js';
import { syncMonerailsPayout } from '../wallet.js';
import { recordAudit } from '../audit.js';
import { activateFromIntent, noteIntentFailure, subscriptionPaymentMismatch } from '../subscriptions.js';
import { confirmResourcePurchase, failResourcePurchase, RESOURCE_PURCHASE_KIND } from '../resourceShop.js';

/** Webhook public de paiement Monerails, authentifié par signature HMAC. */
const router = Router();

/**
 * Webhook Monerails — `POST /api/webhooks/monerails`.
 *
 * Signature `Monerail-Signature: t=…,v1=…` (HMAC du corps brut), vérifiée avant
 * toute lecture. On ne fait jamais confiance au contenu : la référence et la
 * session sont recoupées avec l'intention enregistrée côté serveur.
 */
/**
 * Webhook OPT Gateway — `POST /api/webhooks/optgateway`.
 * Signature `OPTGateway-Signature` vérifiée avec le secret de la passerelle de
 * l'intention ; le paiement est ensuite relu chez OPT Gateway avant toute confirmation.
 */
router.post(
  '/optgateway',
  raw({ type: '*/*', limit: '256kb' }),
  async (req, res) => {
    const rawBody = req.body instanceof Buffer ? req.body.toString('utf8') : '';
    try {
      const result = await handleOptgatewayWebhook(rawBody, req.headers['optgateway-signature']);
      if (result.status === 401) {
        recordAudit({ req, action: 'paiement.webhook_refuse', entity: 'payment_intent', after: { fournisseur: 'optgateway', motif: 'signature' } });
      }
      return res.status(result.status).json(result.body);
    } catch (error) {
      // Erreur côté fournisseur : 503 pour qu'OPT Gateway réessaie.
      return res.status(error.status === 503 ? 503 : 500).json({ error: 'traitement_impossible' });
    }
  },
);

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
    if (!type.startsWith('checkout.session.') && !type.startsWith('collection.') && !type.startsWith('payout.')) {
      return res.status(200).json({ received: true, ignored: type });
    }

    const object = event.data?.object ?? {};
    if (type.startsWith('payout.')) {
      const payout = {
        ...object,
        status: object.status ?? (type.endsWith('.succeeded') ? 'succeeded' : 'failed'),
      };
      const result = syncMonerailsPayout(payout);
      if (!result.found) {
        recordAudit({ req, action: 'paiement.payout_inconnu', entity: 'withdrawal',
          after: { reference: payout.client_reference ?? null, providerRef: payout.id ?? null, type } });
        return res.status(200).json({ received: true, ignored: 'payout_inconnu' });
      }
      recordAudit({
        req, action: result.mismatch ? 'paiement.payout_incoherent' : 'paiement.payout_confirme',
        entity: 'withdrawal', entityId: result.withdrawal?.id ?? null,
        after: { reference: result.withdrawal?.reference, status: result.withdrawal?.status,
          providerRef: payout.id ?? null, failureCode: payout.failure_code ?? null,
          amountMinor: payout.amount ?? null, feeMinor: payout.fee ?? null },
        schoolId: result.withdrawal?.schoolId ?? null, tenantId: result.withdrawal?.schoolId ?? null,
      });
      return res.status(200).json({ received: true, payout: {
        reference: result.withdrawal?.reference,
        status: result.withdrawal?.status,
        reconciliationRequired: result.mismatch === true,
      } });
    }

    const declaredReference = object.client_reference
      ?? object.metadata?.reference
      ?? object.metadata?.client_reference
      ?? null;
    const sessionId = typeof object.id === 'string' ? object.id.trim() : '';
    // Resource Checkout deliberately sends no provider metadata. If Monerails
    // also omits client_reference from its signed event, recover the reference
    // only from the session ID already saved on our pending intent.
    const sessionIntent = !declaredReference && sessionId
      ? get('SELECT reference FROM payment_intents WHERE provider=? AND external_ref=?', 'monerails', sessionId)
      : null;
    const reference = declaredReference ?? sessionIntent?.reference ?? null;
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

    const objectStatuses = [object.status, object.payment_status, object.payment?.status]
      .filter((value) => value !== undefined && value !== null)
      .map((value) => String(value).toLowerCase());
    const paidEvent = type.endsWith('.completed') || type.endsWith('.succeeded');
    const failedEvent = type.endsWith('.expired') || type.endsWith('.failed')
      || type.endsWith('.canceled') || type.endsWith('.cancelled');
    const paid = paidEvent || (!failedEvent
      && objectStatuses.some((status) => ['complete', 'completed', 'succeeded', 'paid', 'successful'].includes(status)));
    const failed = failedEvent || (!paidEvent
      && objectStatuses.some((status) => ['failed', 'expired', 'canceled', 'cancelled'].includes(status)));
    let intentDetails = {};
    try { intentDetails = JSON.parse(intent.payload || '{}'); } catch { /* format ancien */ }
    const directCollection = intentDetails.paymentFlow === 'collection';

    // Pour les factures, répondre seulement après le rapprochement atomique :
    // une erreur doit pouvoir être retentée par le prestataire.
    if (intent.invoice_id) {
      if (paid) {
        const received = Number(object.amount ?? object.net ?? 0);
        const expected = Number(intent.amount_minor) || 0;
        if (directCollection && (object.client_reference !== intent.reference
            || !Number.isSafeInteger(received) || received <= 0 || received !== expected)) {
          recordAudit({ action: 'paiement.monerails_montant_invalide', entity: 'payment_intent', entityId: intent.id,
            after: { attenduMinor: expected, recu: Number.isFinite(received) ? received : null,
              source: 'webhook_collection', referenceExacte: object.client_reference === intent.reference } });
          return res.status(400).json({ error: 'montant_ou_reference_incoherent' });
        }
        if ((!object.currency && directCollection)
            || (object.currency && String(object.currency).toUpperCase() !== String(intent.currency).toUpperCase())) {
          return res.status(400).json({ error: 'devise_incoherente' });
        }
        if (directCollection) {
          const returnedOperator = String(object.operator ?? '').toUpperCase();
          if (returnedOperator && returnedOperator !== String(intentDetails.operator ?? '').toUpperCase()) {
            return res.status(400).json({ error: 'operateur_incoherent' });
          }
          const returnedPhone = object.customer?.phone;
          if (returnedPhone) {
            const normalized = parseMobileMoneyPhone(returnedPhone, intentDetails.country);
            const expectedPhone = String(intent.msisdn ?? '').replace(/\D/g, '');
            const currentFormatMatches = normalized?.country.code === intentDetails.country
              && normalized.msisdn === expectedPhone;
            const legacyCgFormatMatches = intentDetails.country === 'CG'
              && matchesLegacyCgMobileMoneyPhone(returnedPhone, expectedPhone);
            if (!currentFormatMatches && !legacyCgFormatMatches) {
              return res.status(400).json({ error: 'numero_incoherent' });
            }
          }
        }
        try {
          const result = await confirmIntent(intent, { user: { id: null, name: 'webhook:monerails', role: 'systeme' },
            ip: req.ip, headers: req.headers }, object);
          return res.json({ received: true, ...result });
        } catch (error) {
          recordAudit({ action: 'paiement.rapprochement_echec', entity: 'payment_intent', entityId: intent.id,
            after: { reference: intent.reference, erreur: String(error.message).slice(0, 200) } });
          return res.status(500).json({ error: 'rapprochement_impossible' });
        }
      }
      if (failed) {
        const { run, now } = await import('../db.js');
        const failedDetails = directCollection ? {
          ...intentDetails, collectionStatus: object.status ?? type.split('.').at(-1),
          nextAction: null, providerMessage: object.failure_message ?? null,
          failure: { code: object.failure_code ?? object.status ?? type, message: object.failure_message ?? null, at: now() },
        } : intentDetails;
        run("UPDATE payment_intents SET status = 'echec', payload = ?, updated_at = ? WHERE id = ? AND status = 'en_attente'",
          JSON.stringify(failedDetails).slice(0, 4000), now(), intent.id);
      }
      return res.json({ received: true });
    }

    /*
     * Frais d'inscription payés en ligne : valider le montant et la devise
     * avant l'accusé de réception, puis rapprocher de façon atomique.
     */
    if (!intent.invoice_id) {
      let meta = {};
      try { meta = JSON.parse(intent.payload || '{}'); } catch { /* format ancien */ }
      if (meta.kind === RESOURCE_PURCHASE_KIND) {
        if (!type.startsWith('checkout.session.')) {
          recordAudit({ req, action: 'boutique.webhook_type_invalide', entity: 'payment_intent', entityId: intent.id,
            after: { reference: intent.reference, type } });
          return res.status(400).json({ error: 'type_evenement_incoherent' });
        }
        const eventReference = String(reference);
        if (eventReference !== intent.reference
            || (intent.external_ref && object.id && String(object.id) !== String(intent.external_ref))) {
          recordAudit({ req, action: 'boutique.webhook_incoherent', entity: 'payment_intent', entityId: intent.id,
            after: { reference: intent.reference, type, referenceExacte: eventReference === intent.reference,
              clientReferenceExacte: object.client_reference === intent.reference,
              sessionMatch: !intent.external_ref || !object.id || String(object.id) === String(intent.external_ref) },
            schoolId: intent.school_id, tenantId: intent.school_id });
          return res.status(400).json({ error: 'reference_ou_session_incoherente' });
        }
        if (!paid) {
          if (failed) {
            const result = failResourcePurchase(intent, object);
            recordAudit({ req, action: 'boutique.achat_echec', entity: 'resource_purchase',
              entityId: meta.resourcePurchaseId ?? null,
              after: { reference: intent.reference, type, code: object.failure_code ?? object.status ?? type,
                ok: result.ok, alreadyPaid: result.alreadyPaid ?? false },
              schoolId: intent.school_id, tenantId: intent.school_id });
          }
          return res.status(200).json({ received: true, pending: !failed });
        }
        const rawAmount = object.amount ?? object.payment?.amount;
        const received = Number(rawAmount);
        if (!Number.isSafeInteger(received) || received <= 0 || received !== Number(intent.amount_minor)) {
          recordAudit({ req, action: 'paiement.monerails_montant_invalide', entity: 'payment_intent', entityId: intent.id,
            after: { attenduMinor: Number(intent.amount_minor), recu: Number.isFinite(received) ? received : null,
              kind: RESOURCE_PURCHASE_KIND }, schoolId: intent.school_id, tenantId: intent.school_id });
          return res.status(400).json({ error: 'montant_incoherent' });
        }
        const receivedCurrency = object.currency ?? object.payment?.currency;
        if (!receivedCurrency || String(receivedCurrency).toUpperCase() !== String(intent.currency).toUpperCase()) {
          return res.status(400).json({ error: 'devise_incoherente' });
        }
        try {
          const result = await confirmResourcePurchase(intent, object);
          if (!result.ok) return res.status(500).json({ error: 'rapprochement_impossible' });
          recordAudit({ req, action: result.alreadyConfirmed ? 'boutique.achat_deja_confirme' : 'boutique.achat_confirme',
            entity: 'resource_purchase', entityId: result.purchaseId ?? meta.resourcePurchaseId ?? null,
            after: { reference: intent.reference, montantMinor: Number(meta.principalMinor) || null,
              totalMinor: intent.amount_minor, currency: intent.currency, ok: result.ok,
              emailDeliveryStatus: result.emailDeliveryStatus ?? null },
            schoolId: intent.school_id, tenantId: intent.school_id });
          return res.status(200).json({ received: true, purchase: { status: 'paye', reference: intent.reference } });
        } catch (error) {
          recordAudit({ req, action: 'paiement.rapprochement_echec', entity: 'payment_intent', entityId: intent.id,
            after: { reference: intent.reference, erreur: String(error?.message ?? error).slice(0, 200) },
            schoolId: intent.school_id, tenantId: intent.school_id });
          return res.status(500).json({ error: 'rapprochement_impossible' });
        }
      }
      if (meta.kind === 'admission') {
        const { confirmSchoolCollection, failSchoolCollection } = await import('../collections.js');
        if (!paid) {
          if (failed) {
            const result = failSchoolCollection(intent, object);
            recordAudit({ action: 'admission.paiement_echec', entity: 'admission',
              entityId: meta.admissionId ?? null,
              after: { reference: intent.reference, type, code: object.failure_code ?? object.status ?? type, ok: result.ok },
              schoolId: intent.school_id, tenantId: intent.school_id });
          }
          return res.status(200).json({ received: true });
        }
        const rawReceived = object.amount ?? object.payment?.amount;
        const received = Number(rawReceived);
        if (!Number.isSafeInteger(received) || received <= 0 || received !== Number(intent.amount_minor)) {
          recordAudit({ action: 'paiement.monerails_montant_invalide', entity: 'payment_intent', entityId: intent.id,
            after: { attenduMinor: Number(intent.amount_minor), recu: Number.isFinite(received) ? received : null, kind: 'admission' } });
          return res.status(400).json({ error: 'montant_incoherent' });
        }
        const receivedCurrency = object.currency ?? object.payment?.currency;
        if (!receivedCurrency || String(receivedCurrency).toUpperCase() !== String(intent.currency).toUpperCase()) {
          return res.status(400).json({ error: 'devise_incoherente' });
        }
        try {
          const result = confirmSchoolCollection(intent, object);
          if (!result.ok) return res.status(500).json({ error: 'rapprochement_impossible' });
          recordAudit({ action: result.alreadyConfirmed ? 'admission.paiement_deja_confirme' : 'admission.paiement_en_ligne',
            entity: 'admission', entityId: meta.admissionId ?? null,
            after: { reference: intent.reference, principalMinor: result.principalMinor ?? null,
              totalMinor: intent.amount_minor, devise: intent.currency, ok: result.ok,
              providerFee: result.providerFee ?? null },
            schoolId: intent.school_id, tenantId: intent.school_id });
          return res.status(200).json({ received: true, ...result });
        } catch (error) {
          recordAudit({ action: 'paiement.rapprochement_echec', entity: 'payment_intent', entityId: intent.id,
            after: { reference: intent.reference, erreur: String(error.message).slice(0, 200) } });
          return res.status(500).json({ error: 'rapprochement_impossible' });
        }
      }

      if (meta.kind !== 'subscription') {
        return res.status(200).json({ received: true, ignored: 'intention_sans_facture' });
      }
      if (!type.startsWith('checkout.session.')) {
        recordAudit({ req, action: 'abonnement.webhook_type_invalide', entity: 'payment_intent', entityId: intent.id,
          after: { reference: intent.reference, type } });
        return res.status(400).json({ error: 'type_evenement_incoherent' });
      }
      const mismatch = subscriptionPaymentMismatch(intent, object, {
        requireAmount: paid,
        requireCurrency: paid,
      });
      if (mismatch) {
        recordAudit({ req, action: 'abonnement.webhook_incoherent', entity: 'payment_intent', entityId: intent.id,
          after: { reference: intent.reference, type, motif: mismatch,
            attenduMinor: intent.amount_minor, deviseAttendue: intent.currency } });
        return res.status(400).json({ error: 'paiement_incoherent', detail: mismatch });
      }
      if (intent.status === 'paye') return res.status(200).json({ received: true, alreadyConfirmed: true });
      if (failed) {
        const failure = noteIntentFailure(intent, {
          code: object.failure_code ?? object.status ?? type,
          message: object.failure_message ?? null,
        });
        recordAudit({
          req, action: 'abonnement.paiement_echec', entity: 'payment_intent', entityId: intent.id,
          after: { reference: intent.reference, type, motif: failure.message, code: failure.code },
        });
        return res.status(200).json({ received: true, failed: true });
      }
      if (!paid) return res.status(200).json({ received: true, pending: true });

      let activated;
      try {
        activated = activateFromIntent(intent);
        if (!activated.ok) throw new Error(activated.error ?? 'Activation impossible.');
      } catch (error) {
        recordAudit({ req, action: 'abonnement.activation_echec', entity: 'payment_intent', entityId: intent.id,
          after: { reference: intent.reference, erreur: String(error?.message ?? error).slice(0, 200) } });
        return res.status(500).json({ error: 'activation_impossible' });
      }
      res.status(200).json({ received: true, activated: true });
      if (activated.ok && !activated.alreadyConfirmed) {
        const owner = activated.tenant?.owner_id
          ? get('SELECT id, name, email, phone FROM users WHERE id = ?', activated.tenant.owner_id)
          : null;
        const title = `Abonnement ${activated.plan?.name ?? ''} activé — ${activated.tenant.name}`;
        const body = `Paiement reçu (${intent.reference}). Votre établissement est actif jusqu'au `
          + `${String(activated.tenant.paid_until ?? '').slice(0, 10)}.`;
        if (owner?.id) {
          notify({ userId: owner.id, tenantId: activated.tenant.id, kind: 'paiement', title, body, link: '/app/abonnement' });
        }
        if (owner?.email) {
          emailTo({ to: owner.email, name: owner.name, title, body, ctaPath: '/app', ctaLabel: 'Ouvrir mon espace' }).catch(() => null);
        }
        const phone = owner?.phone || activated.tenant.phone;
        if (phone) {
          sendSms({
            tenantId: activated.tenant.id, to: phone,
            body: `SchoolNet : abonnement active jusqu'au ${String(activated.tenant.paid_until ?? '').slice(0, 10)}. Merci !`,
            recipientType: 'staff',
          }).catch(() => null);
        }
        recordAudit({
          req, action: 'abonnement.paiement_en_ligne', entity: 'subscription', entityId: activated.subscription?.id ?? null,
          after: { reference: intent.reference, plan: activated.plan?.id, montant: intent.amount_minor, devise: intent.currency },
          schoolId: activated.tenant.id, tenantId: activated.tenant.id,
        });
      }
      return;
    }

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

export default router;
