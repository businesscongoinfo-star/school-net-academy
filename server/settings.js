/**
 * Réglages applicatifs modifiables depuis l'espace super administrateur
 * (fournisseur e-mail, expéditeur, intégrations). Stockés en base
 * (table `app_settings`) et donc persistés avec l'état de l'application.
 */
import { all, get, run, now } from './db.js';
import { safeContactEmail, supportContact } from './content.js';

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

/**
 * Coupe globale des messages sortants payants. L'absence de réglage conserve
 * le comportement historique; le super-administrateur peut la suspendre sans
 * effacer les identifiants ni les préférences des établissements.
 */
export function outboundMessagingEnabled() {
  return getSetting('outbound_messaging_enabled', true) !== false;
}

export function saveOutboundMessagingEnabled(enabled) {
  setSetting('outbound_messaging_enabled', enabled === true);
  return outboundMessagingEnabled();
}

export function publicSettings() {
  const rows = all('SELECT key, value, updated_at FROM app_settings ORDER BY key');
  return rows.map((row) => {
    let value = null;
    try { value = JSON.parse(row.value); } catch { value = row.value; }
    return { key: row.key, value: redact(value), updatedAt: row.updated_at };
  });
}

const SECRET_FIELD_PATTERN = /(?:api.?key|private.?key|password|pass|secret|token|authorization)$/i;

function redact(value) {
  if (Array.isArray(value)) return value.map(redact);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([field, item]) => [
    field,
    item && SECRET_FIELD_PATTERN.test(field)
      ? `•••${String(item).slice(-4)}`
      : redact(item),
  ]));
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
 * `fallbackFrom` doit être configuré explicitement. L'adresse de test
 * `onboarding@resend.dev` ne peut pas servir de repli de production : Resend
 * limite cet expéditeur à la boîte du propriétaire de la clé.
 */
export function mailConfig() {
  const stored = getSetting('mail', {}) || {};
  const rawFrom = process.env.MAIL_FROM || stored.from || 'School Net Academy <no-reply@school-net-academy.com>';
  const sender = normalizeSender(rawFrom);
  const fallbackRaw = process.env.MAIL_FALLBACK_FROM || stored.fallbackFrom || '';
  const parsedFallback = fallbackRaw ? normalizeSender(fallbackRaw, '') : null;
  // Resend autorise son domaine de test `resend.dev` uniquement pour la boîte
  // du propriétaire de la clé : il ne doit jamais apparaître comme secours
  // pour les familles, même si l'ancienne valeur est encore stockée.
  const fallbackFrom = parsedFallback?.valid
    && !parsedFallback.address.toLowerCase().endsWith('@resend.dev')
    ? parsedFallback.from : null;
  /*
   * Relais maison : une simple URL HTTPS (Google Apps Script, passerelle
   * interne, serveur SMTP de l'école exposé en HTTP). C'est le seul mode qui
   * fonctionne partout, y compris sur une offre d'hébergement gratuite qui
   * bloque les ports SMTP 25/465/587 : tout passe en 443.
   */
  const relayUrl = String(stored.relayUrl || process.env.MAIL_RELAY_URL || '').trim();
  const relaySecret = String(stored.relaySecret || process.env.MAIL_RELAY_SECRET || '').trim();
  /*
   * Brevo : API HTTPS qui n'exige qu'une adresse d'expédition confirmée par
   * e-mail. En secours du relais Google, il doit être activé explicitement et
   * n'est utilisé que pour l'erreur précise de quota quotidien Apps Script.
   */
  const brevoApiKey = String(stored.brevoApiKey || process.env.BREVO_API_KEY || '').trim();
  const fallbackProviderValue = stored.quotaFallbackProvider
    ?? process.env.MAIL_QUOTA_FALLBACK_PROVIDER
    ?? 'none';
  const quotaFallbackProvider = String(fallbackProviderValue).trim().toLowerCase() === 'brevo' ? 'brevo' : 'none';
  const rawQuotaFallbackFrom = stored.quotaFallbackFrom
    || process.env.MAIL_QUOTA_FALLBACK_FROM
    || sender.from;
  const quotaFallbackSender = normalizeSender(rawQuotaFallbackFrom, sender.from);
  const explicitProvider = String(stored.provider || process.env.MAIL_PROVIDER || '').trim().toLowerCase();
  const provider = explicitProvider
    || (relayUrl ? 'relay' : '')
    || (brevoApiKey ? 'brevo' : '')
    || (stored.smtpHost || process.env.SMTP_HOST ? 'smtp' : '')
    || (stored.apiKey || process.env.RESEND_API_KEY ? 'resend' : '');

  return {
    provider,
    // Si le relais maison est configuré, il reste le transport principal même
    // si Brevo est explicitement activé comme secours au quota Google.
    providerPinned: Boolean(explicitProvider || provider === 'relay'),
    quotaFallbackProvider,
    quotaFallbackFrom: quotaFallbackSender.from,
    brevoApiKey,
    relayUrl,
    relaySecret,
    relayConfigured: Boolean(relayUrl),
    from: sender.from,
    fromAddress: sender.address,
    fromValid: sender.valid,
    fallbackFrom,
    replyTo: safeContactEmail(stored.replyTo) || supportContact().email,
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
  const username = String(stored.username || process.env.TWILIO_ACCOUNT_SID || process.env.SMS_USERNAME || '').trim();
  const authMode = stored.authMode === 'api_key' || stored.authMode === 'auth_token'
    ? stored.authMode : process.env.TWILIO_AUTH_MODE === 'api_key' ? 'api_key' : 'auth_token';
  const apiKey = String(stored.apiKey || (selectedProvider === 'twilio' ? process.env.TWILIO_AUTH_TOKEN : '')
    || providerApiKey || process.env.SMS_API_KEY || '').trim();
  const apiKeySid = String(stored.apiKeySid || process.env.TWILIO_API_KEY_SID || '').trim();
  const apiKeySecret = String(stored.apiKeySecret || process.env.TWILIO_API_KEY_SECRET || '').trim();
  const provider = selectedProvider || (url && apiKey ? 'webhook' : '');
  const mode = provider === 'esmsafrica'
    ? (apiKey.startsWith('esms_test_') ? 'sandbox' : apiKey.startsWith('esms_live_') ? 'live' : null)
    : null;
  return {
    provider,
    url,
    apiKey,
    username,
    authMode,
    apiKeySid,
    apiKeySecret,
    mode,
    sender: stored.sender || process.env.SMS_SENDER || 'SchoolNet',
    // Passerelle « téléphone de l'école » : aucun service tiers, aucun coût.
    // Le téléphone Android (carte SIM de l'école) interroge l'application et
    // envoie les SMS lui-même ; le jeton l'authentifie.
    deviceToken: String(stored.deviceToken || process.env.SMS_DEVICE_TOKEN || '').trim(),
    deviceName: String(stored.deviceName || '').trim() || 'Téléphone de l’école',
    lastSeenAt: stored.lastSeenAt || null,
    source: stored.apiKey || stored.apiKeySecret || stored.url || stored.deviceToken ? 'interface'
      : (process.env.BREVO_SMS_API_KEY || process.env.ESMS_SMS_API_KEY || process.env.ESMS_API_KEY
        || process.env.SMS_API_KEY || process.env.TWILIO_AUTH_TOKEN || process.env.TWILIO_API_KEY_SECRET ? 'environnement' : null),
  };
}

/** Configuration WhatsApp Twilio : partage possible des identifiants de la passerelle SMS. */
export function whatsappConfig() {
  const stored = getSetting('whatsapp', {}) || {};
  const sms = smsConfig();
  const useSmsCredentials = typeof stored.useSmsCredentials === 'boolean'
    ? stored.useSmsCredentials : sms.provider === 'twilio';
  const authMode = useSmsCredentials ? sms.authMode
    : (stored.authMode === 'api_key' || stored.authMode === 'auth_token' ? stored.authMode
      : process.env.TWILIO_WHATSAPP_AUTH_MODE === 'api_key' ? 'api_key' : 'auth_token');
  const accountSid = useSmsCredentials ? sms.username
    : String(stored.accountSid || process.env.TWILIO_WHATSAPP_ACCOUNT_SID || '').trim();
  const authToken = useSmsCredentials ? sms.apiKey
    : String(stored.authToken || process.env.TWILIO_WHATSAPP_AUTH_TOKEN || '').trim();
  const apiKeySid = useSmsCredentials ? sms.apiKeySid
    : String(stored.apiKeySid || process.env.TWILIO_WHATSAPP_API_KEY_SID || '').trim();
  const apiKeySecret = useSmsCredentials ? sms.apiKeySecret
    : String(stored.apiKeySecret || process.env.TWILIO_WHATSAPP_API_KEY_SECRET || '').trim();
  const fromRaw = String(stored.from || process.env.TWILIO_WHATSAPP_FROM || '').trim();
  const from = /^whatsapp:/i.test(fromRaw) ? fromRaw.replace(/^whatsapp:/i, 'whatsapp:')
    : fromRaw.startsWith('+') ? `whatsapp:${fromRaw}` : fromRaw;
  return {
    provider: 'twilio',
    useSmsCredentials,
    accountSid,
    authMode,
    authToken,
    apiKeySid,
    apiKeySecret,
    from,
    contentSid: String(stored.contentSid || process.env.TWILIO_WHATSAPP_CONTENT_SID || '').trim(),
    source: stored.from || stored.contentSid || stored.authToken || stored.apiKeySecret || stored.accountSid || stored.apiKeySid
      ? 'interface'
      : (process.env.TWILIO_WHATSAPP_FROM || process.env.TWILIO_WHATSAPP_CONTENT_SID || process.env.TWILIO_WHATSAPP_AUTH_TOKEN
        || process.env.TWILIO_WHATSAPP_API_KEY_SECRET || process.env.TWILIO_WHATSAPP_ACCOUNT_SID
        ? 'environnement' : useSmsCredentials ? sms.source : null),
  };
}

/** Passerelle WhatsApp Twilio réellement utilisable. */
export function whatsappReady() {
  const config = whatsappConfig();
  const credentialReady = config.authMode === 'api_key'
    ? Boolean(config.apiKeySid && config.apiKeySecret)
    : Boolean(config.authToken);
  return Boolean(config.accountSid && credentialReady && /^whatsapp:\+\d{7,15}$/i.test(config.from));
}

/** Empreinte affichable du secret WhatsApp (jamais le secret complet). */
export function whatsappHint() {
  const config = whatsappConfig();
  const secret = config.authMode === 'api_key' ? config.apiKeySecret : config.authToken;
  return secret ? `••••${String(secret).slice(-4)}` : null;
}

/** Passerelle SMS réellement utilisable (sinon les messages restent « simulés »). */
export function smsReady() {
  const config = smsConfig();
  if (config.provider === 'twilio') {
    const credentials = config.authMode === 'api_key'
      ? Boolean(config.apiKeySid && config.apiKeySecret) : Boolean(config.apiKey);
    const validSender = /^\+\d{7,15}$/.test(config.sender) || /^[A-Za-z0-9]{3,11}$/.test(config.sender);
    return Boolean(config.username && credentials && validSender);
  }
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
  const secret = config.provider === 'twilio' && config.authMode === 'api_key'
    ? config.apiKeySecret : config.apiKey;
  return secret ? `••••${String(secret).slice(-4)}` : null;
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

const MAIL_PROVIDER_ORDER = ['relay', 'brevo', 'smtp', 'resend'];

function mailProviderConfigured(config, provider) {
  if (provider === 'relay') return Boolean(config.relayUrl);
  if (provider === 'brevo') return Boolean(config.brevoApiKey);
  if (provider === 'smtp') return Boolean(config.smtp?.host && config.smtp?.user && config.smtp?.pass);
  if (provider === 'resend') return Boolean(config.resendApiKey);
  return false;
}

/** Le relais reste exclusif, sauf secours Brevo explicitement activé pour le quota Google. */
export function mailProviderCandidates(config = mailConfig(), { allowRelayFailover = false } = {}) {
  const selected = String(config.provider ?? '').trim().toLowerCase();
  if (selected === 'none') return [];
  const preferred = MAIL_PROVIDER_ORDER.includes(selected) ? selected : null;
  if (config.providerPinned) {
    if (preferred === 'relay' && allowRelayFailover && config.quotaFallbackProvider === 'brevo'
        && mailProviderConfigured(config, 'relay')) {
      return ['relay', 'brevo'].filter((provider) => mailProviderConfigured(config, provider));
    }
    return preferred && mailProviderConfigured(config, preferred) ? [preferred] : [];
  }
  return [...new Set([preferred, ...MAIL_PROVIDER_ORDER].filter(Boolean))]
    .filter((provider) => mailProviderConfigured(config, provider));
}

/** Au moins un canal réellement configuré, même si le fournisseur principal est en panne. */
export function mailReady() {
  return mailProviderCandidates(mailConfig(), { allowRelayFailover: true }).length > 0;
}

/* ------------------------- Notifications familles ------------------------- */

/** SMS de notification autorisés aux parents par politique de plateforme. */
export const FAMILY_SMS_EVENTS = Object.freeze(['absence', 'paiement', 'annonce', 'communique']);
const FAMILY_SMS_EVENT_SET = new Set(FAMILY_SMS_EVENTS);

/** Préférence générale d'envoi des SMS de notification aux parents, isolée par école. */
export function parentSmsDeliveryEnabled(tenantId = null) {
  if (!tenantId) return true;
  return getSetting(`parent_sms_enabled:${tenantId}`, true) !== false;
}

export function saveParentSmsDeliveryEnabled(tenantId, enabled) {
  if (!tenantId) return false;
  setSetting(`parent_sms_enabled:${tenantId}`, enabled === true);
  return parentSmsDeliveryEnabled(tenantId);
}

/** Les SMS de notification aux parents suivent la liste autorisée, la préférence de l'école et sa matrice. */
export function familySmsEnabled(kind, tenantId = null) {
  // Les relances de frais sont une notification financière : elles suivent la
  // préférence SMS « paiement » de l’établissement, comme les reçus.
  const key = kind === 'presence' ? 'absence' : kind === 'relance' ? 'paiement' : kind;
  if (!FAMILY_SMS_EVENT_SET.has(key)) return false;
  return parentSmsDeliveryEnabled(tenantId) && channelEnabled(key, 'sms', tenantId);
}

/**
 * Événements qui préviennent les familles. Les e-mails parents sont toujours
 * activés; les SMS sont réservés aux quatre catégories autorisées. Le pointage
 * reste activé dans la matrice et ses alertes explicitement forcées par
 * notifyAttendance ne sont pas annulées par l'opt-out général. WhatsApp reste
 * désactivé par défaut.
 */
export const FAMILY_EVENTS = [
  { kind: 'inscription', label: 'Inscription / nouvelle fiche élève', description: 'Confirmation et carte scolaire.' },
  { kind: 'paiement', label: 'Paiement enregistré', description: 'Montant, référence et reçu.' },
  { kind: 'note', label: 'Note saisie ou modifiée', description: 'Nouvelle note et moyenne de la matière.' },
  { kind: 'absence', label: 'Pointage et présence', description: 'Chaque création ou correction — présent, absent, retard ou excusé — y compris par carte.' },
  { kind: 'admission', label: 'Candidature et décision', description: 'Dossier reçu, convocation, décision.' },
  { kind: 'annonce', label: 'Annonce de l’établissement', description: 'Communication collective.' },
  { kind: 'communique', label: 'Communiqué de l’établissement', description: 'Information officielle adressée aux familles.' },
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
  FAMILY_EVENTS.map((event) => [event.kind, { email: true, sms: true, whatsapp: false }]),
);

/** Matrice e-mail/SMS/WhatsApp par événement, isolée par établissement. */
export function notificationSettings(tenantId = null) {
  const saved = tenantId
    ? (getSetting(`notifications:${tenantId}`, null) ?? getSetting('notifications', {}))
    : getSetting('notifications', {});
  const stored = saved && typeof saved === 'object' ? saved : {};
  const matrix = {};
  for (const event of FAMILY_EVENTS) {
    const entry = stored[event.kind] || {};
    const attendanceEvent = event.kind === 'absence';
    const smsAllowed = FAMILY_SMS_EVENT_SET.has(event.kind);
    matrix[event.kind] = {
      email: true,
      sms: !smsAllowed ? false : attendanceEvent ? true : entry.sms !== false,
      whatsapp: entry.whatsapp === true,
    };
  }
  return matrix;
}

export function saveNotificationSettings(patch = {}, tenantId = null) {
  const storageKey = tenantId ? `notifications:${tenantId}` : 'notifications';
  const stored = getSetting(storageKey, null) ?? getSetting('notifications', {});
  const current = { ...NOTIFY_DEFAULTS, ...(stored || {}) };
  for (const [kind, value] of Object.entries(patch)) {
    if (!current[kind] && !NOTIFY_DEFAULTS[kind]) continue;
    const previous = current[kind] ?? NOTIFY_DEFAULTS[kind];
    const attendanceEvent = kind === 'absence';
    const smsAllowed = FAMILY_SMS_EVENT_SET.has(kind);
    current[kind] = {
      email: true,
      sms: !smsAllowed ? false : attendanceEvent ? true
        : typeof value?.sms === 'boolean' ? value.sms : previous.sms !== false,
      whatsapp: typeof value?.whatsapp === 'boolean' ? value.whatsapp : previous.whatsapp === true,
    };
  }
  current.absence = { ...NOTIFY_DEFAULTS.absence, ...(current.absence ?? {}), email: true, sms: true };
  for (const kind of Object.keys(current)) {
    if (!FAMILY_SMS_EVENT_SET.has(kind)) current[kind] = { ...current[kind], email: true, sms: false };
    else current[kind] = { ...current[kind], email: true };
  }
  setSetting(storageKey, current);
  return notificationSettings(tenantId);
}

/** Le canal est-il autorisé pour un établissement ? WhatsApp reste opt-in, même pour les événements inconnus. */
export function channelEnabled(kind, channel, tenantId = null) {
  if (!kind) return channel !== 'whatsapp';
  const key = kind === 'presence' ? 'absence' : kind;
  const matrix = notificationSettings(tenantId);
  const entry = matrix[key];
  if (!entry) return channel !== 'whatsapp';
  return channel === 'whatsapp' ? entry.whatsapp === true : Boolean(entry[channel]);
}
