/**
 * Réglages applicatifs modifiables depuis l'espace super administrateur
 * (fournisseur e-mail, expéditeur, intégrations). Stockés en base
 * (table `app_settings`) et donc persistés avec l'état de l'application.
 */
import { all, get, run, now } from './db.js';

export function getSetting(key, fallback = null) {
  const row = get('SELECT value FROM app_settings WHERE key = ?', key);
  if (!row) return fallback;
  try { return JSON.parse(row.value); } catch { return row.value; }
}

export function setSetting(key, value) {
  run(
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    key, JSON.stringify(value ?? null), now(),
  );
  return value;
}

export function deleteSetting(key) {
  run('DELETE FROM app_settings WHERE key = ?', key);
}

export function publicSettings() {
  const rows = all('SELECT key, value, updated_at FROM app_settings ORDER BY key');
  return rows.map((row) => {
    let value = null;
    try { value = JSON.parse(row.value); } catch { value = row.value; }
    return { key: row.key, value: redact(value), updatedAt: row.updated_at };
  });
}

const SECRET_FIELDS = ['pass', 'password', 'apiKey', 'secret', 'token'];

function redact(value) {
  if (!value || typeof value !== 'object') return value;
  const out = { ...value };
  for (const field of SECRET_FIELDS) {
    if (out[field]) out[field] = `•••${String(out[field]).slice(-4)}`;
  }
  return out;
}

/**
 * Réglages e-mail : la base (interface d'administration) est prioritaire sur
 * les variables d'environnement, pour permettre une mise en route sans redéploiement.
 */
/**
 * Normalise un expéditeur en `Nom <adresse@domaine>`.
 *
 * Une valeur qui ne contient aucune adresse exploitable (par exemple un nom
 * seul, ou une adresse sans domaine) est refusée : Resend et les serveurs SMTP
 * rejettent alors le message, ce qui rendait « mot de passe oublié » muet.
 */
export function normalizeSender(value, fallback = 'School Net Academy <no-reply@school-net-academy.com>') {
  const raw = String(value ?? '').trim();
  const email = (raw.match(/[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+/) ?? [])[0] ?? '';
  if (!email) return { from: fallback, valid: false, address: (fallback.match(/<([^>]+)>/) ?? [])[1] ?? fallback };
  const name = raw.replace(/<[^>]*>/, '').replace(/["']/g, '').trim() || 'School Net Academy';
  return { from: `${name} <${email}>`, valid: true, address: email };
}

/**
 * Mot de passe SMTP : un mot de passe d'application Google (16 lettres) est
 * souvent collé avec ses espaces ; on les retire pour qu'il soit accepté.
 */
export function normalizeSmtpPassword(value) {
  const raw = String(value ?? '');
  const compact = raw.replace(/\s+/g, '');
  return /^[a-z]{16}$/i.test(compact) ? compact : raw;
}

/**
 * Réglages e-mail : la base (interface d'administration) est prioritaire sur
 * les variables d'environnement, pour permettre une mise en route sans redéploiement.
 *
 * `fallbackFrom` est utilisé automatiquement quand le domaine de l'expéditeur
 * n'est pas encore vérifié chez Resend : l'envoi d'un lien de réinitialisation
 * ne doit jamais rester bloqué à cause d'une configuration DNS en attente.
 */
export function mailConfig() {
  const stored = getSetting('mail', {}) || {};
  const rawFrom = process.env.MAIL_FROM || stored.from || 'School Net Academy <no-reply@school-net-academy.com>';
  const sender = normalizeSender(rawFrom);
  const fallbackRaw = process.env.MAIL_FALLBACK_FROM
    || stored.fallbackFrom
    || 'School Net Academy <onboarding@resend.dev>';
  const fallback = normalizeSender(fallbackRaw, 'School Net Academy <onboarding@resend.dev>');
  /*
   * Relais maison : une simple URL HTTPS (Google Apps Script, passerelle
   * interne, serveur SMTP de l'école exposé en HTTP). C'est le seul mode qui
   * fonctionne partout, y compris sur une offre d'hébergement gratuite qui
   * bloque les ports SMTP 25/465/587 : tout passe en 443.
   */
  const relayUrl = String(stored.relayUrl || process.env.MAIL_RELAY_URL || '').trim();
  const relaySecret = String(stored.relaySecret || process.env.MAIL_RELAY_SECRET || '').trim();
  /*
   * Brevo : API HTTPS gratuite (300 messages/jour) qui n'exige qu'une adresse
   * d'expédition **confirmée par e-mail** — pas de domaine, pas de carte. C'est
   * la solution de repli quand Google refuse de publier le relais Apps Script
   * pour « Tout le monde ».
   */
  const brevoApiKey = String(stored.brevoApiKey || process.env.BREVO_API_KEY || '').trim();
  const provider = stored.provider
    || (relayUrl ? 'relay' : '')
    || (brevoApiKey ? 'brevo' : '')
    || (stored.smtpHost || process.env.SMTP_HOST ? 'smtp' : '')
    || (stored.apiKey || process.env.RESEND_API_KEY ? 'resend' : '');

  return {
    provider,
    brevoApiKey,
    relayUrl,
    relaySecret,
    relayConfigured: Boolean(relayUrl),
    from: sender.from,
    fromAddress: sender.address,
    fromValid: sender.valid,
    fallbackFrom: fallback.from,
    replyTo: process.env.MAIL_REPLY_TO || stored.replyTo || 'businesscongo.inf@gmail.com',
    resendApiKey: stored.apiKey || process.env.RESEND_API_KEY || '',
    smtp: {
      host: String(stored.smtpHost || process.env.SMTP_HOST || '').trim(),
      port: Number(stored.smtpPort || process.env.SMTP_PORT || 587),
      secure: Boolean(stored.smtpSecure ?? Number(stored.smtpPort || process.env.SMTP_PORT || 587) === 465),
      user: String(stored.smtpUser || process.env.SMTP_USER || '').trim(),
      // Les mots de passe d'application Google s'affichent par groupes de quatre
      // (« abcd efgh ijkl mnop ») : on retire les espaces, sinon le serveur
      // refuse l'authentification avec un 535 incompréhensible.
      pass: normalizeSmtpPassword(stored.smtpPass || process.env.SMTP_PASS || ''),
    },
  };
}

/**
 * Passerelle SMS. Fournisseurs acceptés :
 * - `webhook`       : POST JSON `{ to, from, message }` + `Authorization: Bearer <clé>` ;
 * - `brevo`         : API v3 SMS transactionnel, clé API et expéditeur ;
 * - `esmsafrica`    : API HTTP eSMS Africa, clé live ou sandbox ;
 * - `twilio`        : identifiant = Account SID, clé = Auth Token ;
 * - `africastalking`: identifiant = nom d'utilisateur, clé = API key.
 * L'interface d'administration est prioritaire sur les variables d'environnement.
 */
export function smsConfig() {
  const stored = getSetting('sms', {}) || {};
  const url = String(stored.url || process.env.SMS_API_URL || '').trim();
  const configuredProvider = String(stored.provider || process.env.SMS_PROVIDER || '').trim();
  const brevoApiKey = String(process.env.BREVO_SMS_API_KEY || '').trim();
  const esmsApiKey = String(process.env.ESMS_SMS_API_KEY || process.env.ESMS_API_KEY || '').trim();
  const selectedProvider = configuredProvider
    || (brevoApiKey ? 'brevo' : esmsApiKey ? 'esmsafrica' : '');
  const providerApiKey = selectedProvider === 'brevo' ? brevoApiKey
    : selectedProvider === 'esmsafrica' ? esmsApiKey : '';
  const apiKey = String(stored.apiKey || providerApiKey || process.env.SMS_API_KEY || '').trim();
  const username = String(stored.username || process.env.SMS_USERNAME || '').trim();
  const provider = selectedProvider || (url && apiKey ? 'webhook' : '');
  const mode = provider === 'esmsafrica'
    ? (apiKey.startsWith('esms_test_') ? 'sandbox' : apiKey.startsWith('esms_live_') ? 'live' : null)
    : null;
  return {
    provider,
    url,
    apiKey,
    username,
    mode,
    sender: stored.sender || process.env.SMS_SENDER || 'SchoolNet',
    // Passerelle « téléphone de l'école » : aucun service tiers, aucun coût.
    // Le téléphone Android (carte SIM de l'école) interroge l'application et
    // envoie les SMS lui-même ; le jeton l'authentifie.
    deviceToken: String(stored.deviceToken || process.env.SMS_DEVICE_TOKEN || '').trim(),
    deviceName: String(stored.deviceName || '').trim() || 'Téléphone de l’école',
    lastSeenAt: stored.lastSeenAt || null,
    source: stored.apiKey || stored.url || stored.deviceToken ? 'interface'
      : (process.env.BREVO_SMS_API_KEY || process.env.ESMS_SMS_API_KEY || process.env.ESMS_API_KEY
        || process.env.SMS_API_KEY ? 'environnement' : null),
  };
}

/** Passerelle SMS réellement utilisable (sinon les messages restent « simulés »). */
export function smsReady() {
  const config = smsConfig();
  if (config.provider === 'twilio') return Boolean(config.username && config.apiKey);
  if (config.provider === 'africastalking') return Boolean(config.username && config.apiKey);
  if (config.provider === 'brevo') return Boolean(config.apiKey && /^[A-Za-z0-9]{3,11}$/.test(config.sender));
  if (config.provider === 'esmsafrica') {
    return Boolean(/^(?:esms_test_|esms_live_).+/.test(config.apiKey)
      && /^[A-Za-z0-9]{1,11}$/.test(config.sender));
  }
  if (config.provider === 'webhook') return Boolean(config.url && config.apiKey);
  // Le téléphone n'a pas besoin d'URL publique : c'est lui qui vient chercher
  // les messages. Seul le jeton compte.
  if (config.provider === 'device') return Boolean(config.deviceToken);
  return false;
}

/** Empreinte affichable d'une clé SMS (jamais la clé complète). */
export function smsHint() {
  const config = smsConfig();
  return config.apiKey ? `••••${String(config.apiKey).slice(-4)}` : null;
}

/**
 * Assistant IA : clé OpenAI + modèle. La clé saisie dans l'interface prend le
 * pas sur `OPENAI_API_KEY`, ce qui permet d'activer l'assistant sans redéploiement.
 */
export function aiConfig() {
  const stored = getSetting('ai', {}) || {};
  const apiKey = stored.apiKey || process.env.OPENAI_API_KEY || '';
  return {
    apiKey,
    // Empreinte affichable (jamais la clé complète) : « ••••nSQA ».
    hint: apiKey ? `••••${String(apiKey).slice(-4)}` : null,
    model: stored.model || process.env.OPENAI_MODEL || 'gpt-4o-mini',
    temperature: Number(stored.temperature ?? 0.5),
    maxTokens: Number(stored.maxTokens ?? 400),
    lastCheck: stored.lastCheck || null,
    source: stored.apiKey ? 'interface' : (process.env.OPENAI_API_KEY ? 'environnement' : null),
    origin: stored.apiKey ? 'settings' : (process.env.OPENAI_API_KEY ? 'env' : null),
  };
}

export function aiReady() {
  return Boolean(aiConfig().apiKey);
}

/** SMTP « prêt » = hôte + identifiants (ou Resend avec clé). */
export function mailReady() {
  const config = mailConfig();
  if (config.provider === 'relay') return Boolean(config.relayUrl);
  if (config.provider === 'brevo') return Boolean(config.brevoApiKey);
  if (config.provider === 'resend') return Boolean(config.resendApiKey);
  if (config.provider === 'smtp') return Boolean(config.smtp.host && config.smtp.user && config.smtp.pass);
  return false;
}

/* ------------------------- Notifications familles ------------------------- */

/**
 * Événements qui préviennent les familles. Chaque événement peut être envoyé
 * par e-mail et/ou par SMS ; tout est actif par défaut (les établissements
 * désactivent ce qu'ils ne veulent pas, jamais l'inverse).
 */
export const FAMILY_EVENTS = [
  { kind: 'inscription', label: 'Inscription / nouvelle fiche élève', description: 'Confirmation et carte scolaire.' },
  { kind: 'paiement', label: 'Paiement enregistré', description: 'Montant, référence et reçu.' },
  { kind: 'note', label: 'Note saisie ou modifiée', description: 'Nouvelle note et moyenne de la matière.' },
  { kind: 'absence', label: 'Absence ou retard', description: 'Signalement de vie scolaire.' },
  { kind: 'admission', label: 'Candidature et décision', description: 'Dossier reçu, convocation, décision.' },
  { kind: 'annonce', label: 'Annonce de l’établissement', description: 'Communication collective.' },
  { kind: 'bibliotheque', label: 'Prêt de bibliothèque', description: 'Emprunt et retour.' },
  { kind: 'carte', label: 'Carte scolaire', description: 'Émission et pointage.' },
  { kind: 'document', label: 'Document et bulletin', description: 'Bulletins, attestations, pièces.' },
  { kind: 'resultats', label: 'Résultats publiés', description: 'Moyenne et rang après publication du trimestre.' },
  { kind: 'message', label: 'Message de l’école', description: 'Réponse de l’école dans la messagerie.' },
  { kind: 'support', label: 'Assistance & support', description: 'Réponses sur vos demandes d’assistance.' },
  { kind: 'scolarite', label: 'Changement de classe ou statut', description: 'Changement de classe, statut ou coordonnées.' },
  { kind: 'cours', label: 'Cours en ligne', description: 'Nouveau cours publié pour la classe.' },
  { kind: 'emploi_temps', label: 'Emploi du temps', description: 'Séance ajoutée, modifiée ou annulée.' },
  { kind: 'cantine', label: 'Cantine scolaire', description: 'Abonnement et suivi de cantine.' },
  { kind: 'residence', label: 'Résidence & internat', description: 'Affectation ou libération de chambre.' },
];

const NOTIFY_DEFAULTS = Object.fromEntries(
  FAMILY_EVENTS.map((event) => [event.kind, { email: true, sms: true }]),
);

/** Matrice e-mail/SMS par événement (réglages d'école). */
export function notificationSettings() {
  const stored = getSetting('notifications', {}) || {};
  const matrix = {};
  for (const event of FAMILY_EVENTS) {
    const entry = stored[event.kind] || {};
    matrix[event.kind] = {
      email: entry.email !== false,
      sms: entry.sms !== false,
    };
  }
  return matrix;
}

export function saveNotificationSettings(patch = {}) {
  const current = { ...NOTIFY_DEFAULTS, ...(getSetting('notifications', {}) || {}) };
  for (const [kind, value] of Object.entries(patch)) {
    if (!current[kind] && !NOTIFY_DEFAULTS[kind]) continue;
    current[kind] = {
      email: value?.email !== false,
      sms: value?.sms !== false,
    };
  }
  setSetting('notifications', current);
  return notificationSettings();
}

/** Le canal est-il autorisé pour cet événement ? (inconnu = autorisé) */
export function channelEnabled(kind, channel) {
  if (!kind) return true;
  const key = kind === 'presence' ? 'absence' : kind;
  const matrix = notificationSettings();
  const entry = matrix[key];
  if (!entry) return true;
  return Boolean(entry[channel]);
}
