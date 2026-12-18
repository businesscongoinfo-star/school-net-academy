/**
 * Passerelle SMS « téléphone de l'école » — API appelée par le téléphone.
 *
 * Principe : aucun service tiers, aucun abonnement, aucune adresse publique
 * côté école. Un téléphone Android (carte SIM de l'école) interroge cette API
 * toutes les quelques secondes, envoie les SMS par sa carte (`termux-sms-send`),
 * puis confirme l'envoi. Les familles reçoivent donc de vrais SMS, payés
 * seulement au forfait de l'école — pas par un agrégateur.
 *
 * Authentification : un jeton long généré dans la console (`x-gateway-token`).
 * Aucune donnée métier n'est exposée : uniquement le contenu des SMS en file.
 */
import { Router } from 'express';
import express from 'express';
import { timingSafeEqual } from 'node:crypto';
import { smsConfig, getSetting, setSetting, outboundMessagingEnabled } from '../settings.js';
import { claimSms, ackSms, smsGatewayState } from '../platform.js';

const router = Router();
// La limite du téléphone ne concerne que /api/gateway : ce routeur est
// monté sur /api et ne doit pas parser les images ou autres requêtes du site.
router.use('/gateway', express.json({ limit: '64kb' }));

/* ------------------------- Limitation des tentatives ---------------------- */
/*
 * Le jeton est la seule barrière : on plafonne les échecs par adresse pour
 * qu'un balayage ne puisse pas le deviner par force brute.
 */
const failures = new Map();
const WINDOW_MS = 60_000;
const MAX_FAILURES = 20;

const clientIp = (req) => String(req.ip || req.socket?.remoteAddress || 'inconnu');

function tooManyFailures(ip) {
  const entry = failures.get(ip);
  if (!entry) return false;
  if (Date.now() - entry.at > WINDOW_MS) { failures.delete(ip); return false; }
  return entry.count >= MAX_FAILURES;
}

function recordFailure(ip) {
  const entry = failures.get(ip);
  if (!entry || Date.now() - entry.at > WINDOW_MS) failures.set(ip, { at: Date.now(), count: 1 });
  else entry.count += 1;
}

const sameToken = (given, expected) => {
  const a = Buffer.from(String(given ?? ''));
  const b = Buffer.from(String(expected ?? ''));
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
};

/* Dernier contact, mémorisé sans écrire en base à chaque appel. */
let lastSeen = { at: null, name: null, wrote: 0 };

function touch(device) {
  const nowMs = Date.now();
  lastSeen = { at: new Date(nowMs).toISOString(), name: device || lastSeen.name, wrote: lastSeen.wrote };
  // Une écriture par minute au maximum : la passerelle interroge toutes les 10 s.
  if (nowMs - lastSeen.wrote > 60_000) {
    lastSeen.wrote = nowMs;
    try {
      setSetting('sms', { ...(getSetting('sms', {}) || {}), lastSeenAt: lastSeen.at, deviceName: device || undefined });
    } catch { /* la console affichera le dernier contact connu */ }
  }
}

function requireToken(req, res, next) {
  const config = smsConfig();
  if (!config.deviceToken) {
    res.status(503).json({
      ok: false,
      error: "Passerelle SMS non configurée : Console → Journal SMS → « Téléphone de l'école » → Générer un jeton.",
    });
    return;
  }
  const ip = clientIp(req);
  if (tooManyFailures(ip)) {
    res.status(429).json({ ok: false, error: 'Trop de tentatives : réessayez dans une minute.' });
    return;
  }
  const given = req.get('x-gateway-token') || req.query.token || '';
  if (!sameToken(given, config.deviceToken)) {
    recordFailure(ip);
    res.status(401).json({ ok: false, error: 'Jeton refusé : recopiez-le depuis Console → Journal SMS.' });
    return;
  }
  const device = String(req.get('x-device-name') || req.query.device || '').trim().slice(0, 60);
  touch(device || null);
  req.smsGateway = { ...config, device };
  next();
}

/** Diagnostic pour le téléphone : « est-ce que je suis bien connecté ? ». */
router.get('/gateway/status', requireToken, (req, res) => {
  res.json({
    ok: true,
    service: 'School Net Academy — passerelle SMS',
    messagingEnabled: outboundMessagingEnabled(),
    device: req.smsGateway.deviceName,
    lastSeenAt: lastSeen.at,
    ...smsGatewayState(),
  });
});

/**
 * Messages à envoyer : le téléphone les retire (réservés 10 minutes), les
 * envoie, puis appelle `POST /gateway/sms/:id` pour confirmer.
 */
router.get('/gateway/sms', requireToken, (req, res) => {
  const messages = claimSms({
    limit: req.query.limit,
    device: req.smsGateway.device || 'téléphone',
  });
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    ok: true, count: messages.length, messages,
    messagingEnabled: outboundMessagingEnabled(),
    paused: !outboundMessagingEnabled(),
    ...smsGatewayState(),
  });
});

router.post('/gateway/sms/:id', requireToken, (req, res) => {
  const status = String(req.body?.status ?? '').toLowerCase();
  if (!['envoye', 'echec'].includes(status)) {
    res.status(400).json({ ok: false, error: 'Statut attendu : « envoye » ou « echec ».' });
    return;
  }
  const result = ackSms(req.params.id, { status, error: req.body?.error ?? null });
  if (!result) {
    res.status(404).json({ ok: false, error: 'Message introuvable.' });
    return;
  }
  res.json({ ok: true, ...result, ...smsGatewayState() });
});

export default router;
