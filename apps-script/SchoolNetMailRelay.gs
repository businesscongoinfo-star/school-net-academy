/**
 * Relais e-mail School Net Academy — Google Apps Script.
 *
 * The School Net server sends one authenticated HTTPS request per recipient.
 * MailApp sends it from the Google account that owns the deployed web app.
 * This uses Apps Script's built-in Mail service; it is not a Gmail API/MCP
 * server and does not need a Supabase key.
 *
 * Setup: set the Script Property SNA_RELAY_SECRET (at least 32 characters),
 * deploy this project as a web app that executes as you, then paste its /exec
 * URL and the same secret into School Net's platform email settings.
 */
const SNA_RELAY_SECRET_PROPERTY = 'SNA_RELAY_SECRET';
const SNA_RELAY_MAX_REQUEST_CHARS = 250000;
const SNA_RELAY_MAX_BODY_CHARS = 180000;
const SNA_RELAY_MAX_SUBJECT_CHARS = 240;

/** Health probe used by School Net's administration page. No mail is sent. */
function doGet() {
  return snaRelayJson_({ ok: true, service: 'School Net Academy mail relay' });
}

/** Authenticated single-recipient mail send endpoint. */
function doPost(e) {
  try {
    const secret = String(
      PropertiesService.getScriptProperties().getProperty(SNA_RELAY_SECRET_PROPERTY) || '',
    );
    if (secret.length < 32) {
      return snaRelayJson_({ ok: false, error: 'Relais non configuré : définissez SNA_RELAY_SECRET dans les propriétés du script.' });
    }

    const raw = String(e && e.postData && e.postData.contents || '');
    if (!raw || raw.length > SNA_RELAY_MAX_REQUEST_CHARS) {
      return snaRelayJson_({ ok: false, error: 'Requête vide ou trop volumineuse.' });
    }

    let payload;
    try {
      payload = JSON.parse(raw);
    } catch (_) {
      return snaRelayJson_({ ok: false, error: 'Corps JSON invalide.' });
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)
        || !snaRelaySecretMatches_(secret, String(payload.secret || ''))) {
      return snaRelayJson_({ ok: false, error: 'Secret invalide.' });
    }

    const to = String(payload.to || '').trim();
    if (!snaRelayIsSingleEmail_(to)) {
      return snaRelayJson_({ ok: false, error: 'Une seule adresse destinataire valide est requise.' });
    }

    const subject = String(payload.subject || '').trim();
    if (!subject || subject.length > SNA_RELAY_MAX_SUBJECT_CHARS || /[\r\n]/.test(subject)) {
      return snaRelayJson_({ ok: false, error: 'Sujet manquant, trop long ou invalide.' });
    }

    const html = String(payload.html || '');
    const text = String(payload.text || '');
    if ((!html && !text) || html.length + text.length > SNA_RELAY_MAX_BODY_CHARS) {
      return snaRelayJson_({ ok: false, error: 'Corps manquant ou trop volumineux.' });
    }

    const options = {
      name: 'School Net Academy',
    };
    if (html) options.htmlBody = html;
    if (payload.replyTo) {
      const replyTo = String(payload.replyTo).trim();
      if (!snaRelayIsSingleEmail_(replyTo)) {
        return snaRelayJson_({ ok: false, error: 'Adresse Reply-To invalide.' });
      }
      options.replyTo = replyTo;
    }

    // Apps Script throws a documented quota error when sending is exhausted.
    // Keep the exact phrase stable: School Net uses it to schedule a retry and,
    // only when explicitly configured, switch to its secondary mail provider.
    if (Number(MailApp.getRemainingDailyQuota()) <= 0) {
      return snaRelayJson_({ ok: false, error: 'Service invoked too many times for one day: email' });
    }

    MailApp.sendEmail(to, subject, text || snaRelayHtmlToText_(html), options);
    return snaRelayJson_({ ok: true, remaining: Number(MailApp.getRemainingDailyQuota()) });
  } catch (error) {
    const message = String(error && error.message || error || 'Erreur d’envoi inconnue').slice(0, 320);
    return snaRelayJson_({ ok: false, error: message });
  }
}

function snaRelayIsSingleEmail_(value) {
  return typeof value === 'string'
    && value.length <= 254
    && /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(value);
}

/** Compares equal-length secrets without stopping at the first differing byte. */
function snaRelaySecretMatches_(expected, supplied) {
  if (expected.length !== supplied.length) return false;
  let difference = 0;
  for (let index = 0; index < expected.length; index += 1) {
    difference |= expected.charCodeAt(index) ^ supplied.charCodeAt(index);
  }
  return difference === 0;
}

function snaRelayHtmlToText_(html) {
  return String(html || '')
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\s*\/\s*(p|div|tr|h[1-6])\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n\n')
    .trim();
}

function snaRelayJson_(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}
