import crypto from 'node:crypto';
import { all, get, run, now } from './db.js';
import { getSetting, setSetting } from './settings.js';
import { publicAppUrl } from './env.js';

export const GMAIL_INBOX_ADDRESS = 'businesscongo.info@gmail.com';
export const GMAIL_INBOX_RETENTION_DAYS = 90;
export const GMAIL_READONLY_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';

const SETTINGS_KEY = 'gmail_inbox';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const GMAIL_API_ROOT = 'https://gmail.googleapis.com/gmail/v1/users/me';
const OVERLAP_MS = 10 * 60_000;
const PAGE_SIZE = 50;
const MAX_PAGES_PER_SYNC = 1;
const MESSAGE_FETCH_CONCURRENCY = 10;
const MAX_TEXT_CHARS = 200_000;
const MAX_HEADER_COUNT = 200;
const MAX_HEADER_VALUE_CHARS = 8_192;
const MAX_HEADER_JSON_CHARS = 48_000;
const OAUTH_STATE_TTL_MS = 10 * 60_000;
let syncInFlight = null;
let cachedAccessToken = null;
let cachedAccessTokenExpiresAt = 0;

export class GmailInboxError extends Error {
  constructor(status, message, code = null) {
    super(message);
    this.name = 'GmailInboxError';
    this.status = status;
    this.code = code;
  }
}

class GoogleApiError extends Error {
  constructor(status, payload = {}) {
    super('Google API request failed');
    this.name = 'GoogleApiError';
    this.status = status;
    this.reason = String(payload?.error?.errors?.[0]?.reason ?? payload?.error ?? '');
    this.oauthError = String(payload?.error ?? '');
  }
}

function oauthConfig() {
  const clientId = String(process.env.GMAIL_OAUTH_CLIENT_ID ?? '').trim();
  const clientSecret = String(process.env.GMAIL_OAUTH_CLIENT_SECRET ?? '').trim();
  return { clientId, clientSecret, configured: Boolean(clientId && clientSecret) };
}

export function gmailOAuthRedirectUri() {
  return `${publicAppUrl()}/api/platform/gmail-inbox/oauth/callback`;
}

function inboxSettings() {
  const value = getSetting(SETTINGS_KEY, {});
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function saveInboxSettings(patch) {
  const next = { ...inboxSettings(), ...patch };
  setSetting(SETTINGS_KEY, next);
  return next;
}

function encryptionKey() {
  const master = String(process.env.GMAIL_TOKEN_ENCRYPTION_KEY || process.env.SESSION_SECRET || '').trim();
  if (master.length < 32) {
    throw new GmailInboxError(503,
      'La clé de chiffrement Gmail est manquante. Configurez GMAIL_TOKEN_ENCRYPTION_KEY ou SESSION_SECRET (32 caractères minimum).',
      'GMAIL_ENCRYPTION_KEY_MISSING');
  }
  return Buffer.from(crypto.hkdfSync(
    'sha256', Buffer.from(master, 'utf8'), Buffer.from('school-net-academy:gmail-inbox:v1'),
    Buffer.from('refresh-token-encryption'), 32,
  ));
}

function encryptRefreshToken(token) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(String(token), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

function decryptRefreshToken(value) {
  try {
    const [version, ivText, tagText, cipherText] = String(value ?? '').split('.');
    if (version !== 'v1' || !ivText || !tagText || !cipherText) throw new Error('bad token envelope');
    const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(ivText, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagText, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(cipherText, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch (error) {
    if (error instanceof GmailInboxError) throw error;
    throw new GmailInboxError(503,
      'Le jeton Gmail ne peut pas être déchiffré. Vérifiez la clé GMAIL_TOKEN_ENCRYPTION_KEY, puis reconnectez la boîte.',
      'GMAIL_TOKEN_DECRYPT_FAILED');
  }
}

async function readJson(response) {
  return response.json().catch(() => ({}));
}

async function postGoogleForm(url, values, fetchImpl = globalThis.fetch) {
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(values),
    signal: AbortSignal.timeout(15_000),
  });
  const payload = await readJson(response);
  if (!response.ok) {
    const error = new GoogleApiError(response.status, payload);
    if (error.oauthError === 'invalid_grant') {
      throw new GmailInboxError(409,
        'L’autorisation Gmail a expiré ou a été révoquée. Reconnectez businesscongo.info@gmail.com.',
        'GMAIL_REAUTHORIZE');
    }
    throw error;
  }
  return payload;
}

async function gmailJson(url, accessToken, fetchImpl = globalThis.fetch) {
  const response = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(8_000),
  });
  const payload = await readJson(response);
  if (!response.ok) throw new GoogleApiError(response.status, payload);
  return payload;
}

function safeGoogleError(error) {
  if (error instanceof GmailInboxError) return error.message;
  if (error?.oauthError === 'invalid_grant' || error?.status === 401) {
    return 'L’autorisation Gmail a expiré ou a été révoquée. Reconnectez businesscongo.info@gmail.com.';
  }
  if (error?.status === 429 || /rateLimit|userRateLimit|quota/i.test(String(error?.reason ?? ''))) {
    return 'Le quota Gmail est temporairement atteint. La prochaine synchronisation réessaiera automatiquement.';
  }
  if (error?.status === 403) {
    return 'Gmail a refusé l’accès. Vérifiez que l’API Gmail est activée et que le consentement en lecture seule est valide.';
  }
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
    return 'La connexion Gmail a dépassé le délai autorisé. La prochaine synchronisation réessaiera.';
  }
  return 'Gmail est temporairement indisponible. La prochaine synchronisation réessaiera.';
}

export function createGmailOAuthUrl(state) {
  const config = oauthConfig();
  if (!config.configured) {
    throw new GmailInboxError(503,
      'Configurez GMAIL_OAUTH_CLIENT_ID et GMAIL_OAUTH_CLIENT_SECRET sur le serveur avant de connecter Gmail.',
      'GMAIL_OAUTH_NOT_CONFIGURED');
  }
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  const params = url.searchParams;
  params.set('client_id', config.clientId);
  params.set('redirect_uri', gmailOAuthRedirectUri());
  params.set('response_type', 'code');
  params.set('scope', GMAIL_READONLY_SCOPE);
  params.set('access_type', 'offline');
  params.set('include_granted_scopes', 'true');
  params.set('prompt', 'consent select_account');
  params.set('login_hint', GMAIL_INBOX_ADDRESS);
  params.set('state', String(state));
  return url.toString();
}

function oauthStateHash(state) {
  return crypto.createHash('sha256').update(String(state)).digest('hex');
}

export function createGmailOAuthState(userId) {
  const state = crypto.randomBytes(32).toString('base64url');
  const createdAt = new Date().toISOString();
  const expiresAt = new Date(Date.now() + OAUTH_STATE_TTL_MS).toISOString();
  run('DELETE FROM gmail_oauth_states WHERE expires_at <= ?', createdAt);
  run(
    'INSERT INTO gmail_oauth_states (state_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)',
    oauthStateHash(state), String(userId), expiresAt, createdAt,
  );
  return state;
}

export function consumeGmailOAuthState(state, userId) {
  const hash = oauthStateHash(state);
  const row = get('SELECT user_id, expires_at FROM gmail_oauth_states WHERE state_hash = ?', hash);
  if (!row || row.user_id !== String(userId)) return false;
  run('DELETE FROM gmail_oauth_states WHERE state_hash = ?', hash);
  return Date.parse(row.expires_at) > Date.now();
}

async function revokeGoogleToken(token, fetchImpl = globalThis.fetch) {
  if (!token) return;
  try {
    await postGoogleForm(GOOGLE_REVOKE_URL, { token }, fetchImpl);
  } catch {
    // La suppression locale reste prioritaire : l'opérateur peut révoquer l'accès
    // depuis son compte Google si le service de révocation est indisponible.
  }
}

export async function completeGmailOAuth(code, { fetchImpl = globalThis.fetch, clock = () => new Date() } = {}) {
  const config = oauthConfig();
  if (!config.configured) {
    throw new GmailInboxError(503, 'Les identifiants OAuth Gmail du serveur ne sont pas configurés.', 'GMAIL_OAUTH_NOT_CONFIGURED');
  }
  const tokenPayload = await postGoogleForm(GOOGLE_TOKEN_URL, {
    code: String(code),
    client_id: config.clientId,
    client_secret: config.clientSecret,
    redirect_uri: gmailOAuthRedirectUri(),
    grant_type: 'authorization_code',
  }, fetchImpl);
  const accessToken = String(tokenPayload.access_token ?? '');
  if (!accessToken) throw new GmailInboxError(502, 'Google n’a pas fourni de jeton Gmail utilisable.', 'GMAIL_OAUTH_TOKEN_MISSING');

  let profile;
  try {
    profile = await gmailJson(`${GMAIL_API_ROOT}/profile`, accessToken, fetchImpl);
  } catch {
    await revokeGoogleToken(tokenPayload.refresh_token || accessToken, fetchImpl);
    throw new GmailInboxError(502, 'Impossible de vérifier l’adresse Gmail autorisée. Réessayez.', 'GMAIL_PROFILE_UNAVAILABLE');
  }
  const authorizedEmail = String(profile.emailAddress ?? '').trim().toLowerCase();
  if (authorizedEmail !== GMAIL_INBOX_ADDRESS) {
    await revokeGoogleToken(tokenPayload.refresh_token || accessToken, fetchImpl);
    throw new GmailInboxError(403,
      `Cette connexion Google n’est pas la boîte autorisée. Sélectionnez ${GMAIL_INBOX_ADDRESS}.`,
      'GMAIL_ACCOUNT_MISMATCH');
  }

  const existing = inboxSettings();
  let refreshToken = String(tokenPayload.refresh_token ?? '').trim();
  if (!refreshToken && existing.encryptedRefreshToken) {
    refreshToken = decryptRefreshToken(existing.encryptedRefreshToken);
  }
  if (!refreshToken) {
    await revokeGoogleToken(accessToken, fetchImpl);
    throw new GmailInboxError(502,
      'Google n’a pas renvoyé de jeton de renouvellement. Retirez l’accès School Net dans votre compte Google puis relancez la connexion.',
      'GMAIL_REFRESH_TOKEN_MISSING');
  }

  const connectedAt = existing.connectedAt || clock().toISOString();
  const at = clock().toISOString();
  cachedAccessToken = null;
  cachedAccessTokenExpiresAt = 0;
  saveInboxSettings({
    account: GMAIL_INBOX_ADDRESS,
    encryptedRefreshToken: encryptRefreshToken(refreshToken),
    connectedAt,
    lastSyncAt: existing.lastSyncAt || at,
    lastSyncStatus: 'connected',
    lastSyncError: null,
    needsReauthorization: false,
    syncCheckpoint: null,
  });
  return { account: GMAIL_INBOX_ADDRESS, connectedAt };
}

async function refreshedAccessToken({ fetchImpl = globalThis.fetch } = {}) {
  if (cachedAccessToken && cachedAccessTokenExpiresAt > Date.now() + 30_000) return cachedAccessToken;
  const config = oauthConfig();
  if (!config.configured) {
    throw new GmailInboxError(503, 'Les identifiants OAuth Gmail du serveur ne sont pas configurés.', 'GMAIL_OAUTH_NOT_CONFIGURED');
  }
  const state = inboxSettings();
  if (!state.encryptedRefreshToken) {
    throw new GmailInboxError(409, 'Connectez d’abord la boîte businesscongo.info@gmail.com.', 'GMAIL_NOT_CONNECTED');
  }
  const refreshToken = decryptRefreshToken(state.encryptedRefreshToken);
  const payload = await postGoogleForm(GOOGLE_TOKEN_URL, {
    client_id: config.clientId,
    client_secret: config.clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  }, fetchImpl);
  if (!payload.access_token) throw new GmailInboxError(502, 'Google n’a pas renouvelé l’accès Gmail.', 'GMAIL_ACCESS_TOKEN_MISSING');
  cachedAccessToken = String(payload.access_token);
  const lifetimeMs = Math.max(60_000, Number(payload.expires_in ?? 3_600) * 1_000);
  cachedAccessTokenExpiresAt = Date.now() + lifetimeMs;
  return cachedAccessToken;
}

function decodePart(part) {
  const encoded = String(part?.body?.data ?? '');
  if (!encoded) return '';
  const bytes = Buffer.from(encoded, 'base64url');
  const contentType = (part.headers ?? []).find((header) => String(header.name).toLowerCase() === 'content-type')?.value ?? '';
  const charset = String(contentType).match(/charset\s*=\s*["']?([^\s;"']+)/i)?.[1] ?? 'utf-8';
  try { return new TextDecoder(charset, { fatal: false }).decode(bytes); }
  catch { return bytes.toString('utf8'); }
}

function decodeHtmlEntities(value) {
  return String(value).replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (whole, entity) => {
    const key = entity.toLowerCase();
    if (key === 'amp') return '&';
    if (key === 'lt') return '<';
    if (key === 'gt') return '>';
    if (key === 'quot') return '"';
    if (key === 'apos' || key === '#39') return "'";
    if (key === 'nbsp') return ' ';
    const numeric = key.startsWith('#x') ? Number.parseInt(key.slice(2), 16)
      : key.startsWith('#') ? Number.parseInt(key.slice(1), 10) : NaN;
    if (!Number.isFinite(numeric) || numeric < 0 || numeric > 0x10ffff) return whole;
    try { return String.fromCodePoint(numeric); } catch { return whole; }
  });
}

function htmlToText(value) {
  return decodeHtmlEntities(String(value)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|head|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<\s*br\b[^>]*>/gi, '\n')
    .replace(/<\s*\/\s*(p|div|li|tr|blockquote|h[1-6])\s*>/gi, '\n')
    .replace(/<[^>]*>/g, ' '))
    .replace(/\r/g, '')
    .replace(/[\t ]+\n/g, '\n')
    .replace(/\n[\t ]+/g, '\n')
    .replace(/[\t ]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function isAttachmentPart(part) {
  if (!part || part.filename || part.body?.attachmentId) return true;
  const disposition = (part.headers ?? []).find((header) => String(header.name).toLowerCase() === 'content-disposition')?.value ?? '';
  return /^\s*attachment\b/i.test(String(disposition));
}

function messageText(payload) {
  const plain = [];
  const html = [];
  const walk = (part) => {
    if (isAttachmentPart(part)) return;
    const children = Array.isArray(part.parts) ? part.parts : [];
    if (children.length) {
      children.forEach(walk);
      return;
    }
    const mime = String(part.mimeType ?? '').toLowerCase();
    if (mime === 'text/plain') {
      const text = decodePart(part);
      if (text) plain.push(text);
    } else if (mime === 'text/html') {
      const text = decodePart(part);
      if (text) html.push(text);
    }
  };
  walk(payload);
  return plain.length ? plain.join('\n\n') : html.map(htmlToText).filter(Boolean).join('\n\n');
}

function messageHeaders(payload) {
  const source = Array.isArray(payload?.headers) ? payload.headers : [];
  const headers = source.slice(0, MAX_HEADER_COUNT).map((header) => ({
    name: String(header?.name ?? '').slice(0, 200),
    value: String(header?.value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, MAX_HEADER_VALUE_CHARS),
  })).filter((header) => header.name);
  let json = JSON.stringify(headers);
  if (json.length > MAX_HEADER_JSON_CHARS) {
    let size = 0;
    const bounded = [];
    for (const header of headers) {
      const nextSize = JSON.stringify(header).length + 1;
      if (size + nextSize > MAX_HEADER_JSON_CHARS) break;
      bounded.push(header);
      size += nextSize;
    }
    json = JSON.stringify(bounded);
  }
  return json;
}

function messageReceivedAt(message, headersJson, fallback) {
  const fromGmail = Number(message?.internalDate);
  if (Number.isFinite(fromGmail) && fromGmail > 0) return new Date(fromGmail).toISOString();
  try {
    const headers = JSON.parse(headersJson);
    const value = headers.find((header) => header.name.toLowerCase() === 'date')?.value;
    const parsed = Date.parse(value ?? '');
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  } catch { /* utiliser l’horodatage de traitement borné */ }
  return fallback.toISOString();
}

function boundText(value) {
  const text = String(value ?? '').replace(/\u0000/g, '').replace(/\r\n?/g, '\n');
  if (text.length <= MAX_TEXT_CHARS) return { text, truncated: false };
  let shortened = text.slice(0, MAX_TEXT_CHARS);
  if (/^[\uD800-\uDBFF]$/.test(shortened.slice(-1))) shortened = shortened.slice(0, -1);
  return { text: shortened, truncated: true };
}

function retentionCutoff(at) {
  return new Date(at.getTime() - GMAIL_INBOX_RETENTION_DAYS * 86_400_000);
}

export function purgeExpiredGmailMessages({ at = new Date() } = {}) {
  const timestamp = at.toISOString();
  const messages = run('DELETE FROM gmail_inbox_messages WHERE expires_at <= ?', timestamp);
  const states = run('DELETE FROM gmail_oauth_states WHERE expires_at <= ?', timestamp);
  return { deletedMessages: Number(messages.changes ?? 0), deletedOAuthStates: Number(states.changes ?? 0) };
}

async function mapLimit(values, limit, worker) {
  const results = new Array(values.length);
  let next = 0;
  let failure = null;
  const runners = Array.from({ length: Math.min(limit, values.length) }, async () => {
    while (!failure && next < values.length) {
      const index = next++;
      try { results[index] = { status: 'fulfilled', value: await worker(values[index]) }; }
      catch (reason) {
        results[index] = { status: 'rejected', reason };
        failure ??= reason;
      }
    }
  });
  await Promise.all(runners);
  if (failure) throw failure;
  return results.map((result) => result.value);
}

async function importOneMessage(messageId, accessToken, { fetchImpl, at }) {
  const existing = get('SELECT 1 AS present FROM gmail_inbox_messages WHERE gmail_message_id = ?', messageId);
  if (existing) return 'duplicate';

  let payload;
  try {
    payload = await gmailJson(`${GMAIL_API_ROOT}/messages/${encodeURIComponent(messageId)}?format=full`, accessToken, fetchImpl);
  } catch (error) {
    // Un message supprimé entre list et get n'est plus une entrée à importer.
    if (error?.status === 404) return 'skipped';
    throw error;
  }
  const labels = Array.isArray(payload.labelIds) ? payload.labelIds : null;
  if (labels && (!labels.includes('INBOX') || labels.includes('SENT'))) return 'skipped';

  const headersJson = messageHeaders(payload.payload);
  const receivedAt = messageReceivedAt(payload, headersJson, at);
  const receivedTime = Date.parse(receivedAt);
  if (!Number.isFinite(receivedTime) || receivedTime < retentionCutoff(at).getTime()) return 'skipped';
  const expiresAt = new Date(receivedTime + GMAIL_INBOX_RETENTION_DAYS * 86_400_000).toISOString();
  if (Date.parse(expiresAt) <= at.getTime()) return 'skipped';

  const body = boundText(messageText(payload.payload));
  const result = run(
    `INSERT OR IGNORE INTO gmail_inbox_messages
       (gmail_message_id, thread_id, received_at, imported_at, expires_at, headers_json, text_body, body_truncated)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    String(payload.id ?? messageId), String(payload.threadId ?? '') || null,
    receivedAt, at.toISOString(), expiresAt, headersJson, body.text, body.truncated ? 1 : 0,
  );
  return Number(result.changes ?? 0) > 0 ? 'imported' : 'duplicate';
}

function syncCheckpointOf(state, fallbackAt) {
  const checkpoint = state.syncCheckpoint;
  if (checkpoint && Number.isSafeInteger(Number(checkpoint.afterEpoch))
      && checkpoint.afterEpoch >= 0 && typeof checkpoint.startedAt === 'string') {
    return {
      afterEpoch: Number(checkpoint.afterEpoch),
      pageToken: typeof checkpoint.pageToken === 'string' ? checkpoint.pageToken.slice(0, 2_000) : null,
      startedAt: checkpoint.startedAt,
    };
  }
  const cursor = Date.parse(state.lastSyncAt || state.connectedAt || fallbackAt.toISOString());
  const base = Number.isFinite(cursor) ? cursor : fallbackAt.getTime();
  return {
    afterEpoch: Math.max(0, Math.floor((base - OVERLAP_MS) / 1_000)),
    pageToken: null,
    startedAt: fallbackAt.toISOString(),
  };
}

function listMessagesUrl(afterEpoch, pageToken) {
  const url = new URL(`${GMAIL_API_ROOT}/messages`);
  url.searchParams.set('q', `in:inbox -in:sent after:${afterEpoch}`);
  url.searchParams.set('maxResults', String(PAGE_SIZE));
  if (pageToken) url.searchParams.set('pageToken', pageToken);
  return url.toString();
}

/**
 * Importe une fenêtre Gmail de façon incrémentale et idempotente. Les pages sont
 * bornées par exécution; un jeton de page stocké reprend les volumes importants
 * au cron suivant. Le curseur garde dix minutes de recouvrement et l'index unique
 * Gmail déduplique les relectures sans perdre les messages arrivés pendant un job.
 */
async function performGmailInboxSync({
  fetchImpl = globalThis.fetch,
  clock = () => new Date(),
  maxPages = MAX_PAGES_PER_SYNC,
} = {}) {
  const startedAt = clock();
  purgeExpiredGmailMessages({ at: startedAt });
  const initial = inboxSettings();
  if (!initial.encryptedRefreshToken) {
    return { ok: true, skipped: true, connected: false, pages: 0, listed: 0, imported: 0, skippedMessages: 0, complete: true };
  }

  let accessToken;
  try {
    accessToken = await refreshedAccessToken({ fetchImpl });
    const pagesAllowed = Math.max(1, Math.min(10, Math.floor(Number(maxPages) || MAX_PAGES_PER_SYNC)));
    const checkpoint = syncCheckpointOf(initial, startedAt);
    let pageToken = checkpoint.pageToken;
    let pageCount = 0;
    let listed = 0;
    let imported = 0;
    let skippedMessages = 0;
    let complete = false;
    let discardedInvalidPageToken = false;

    while (pageCount < pagesAllowed) {
      let page;
      try {
        page = await gmailJson(listMessagesUrl(checkpoint.afterEpoch, pageToken), accessToken, fetchImpl);
      } catch (error) {
        if (pageToken && !discardedInvalidPageToken && error?.status === 400) {
          // Les jetons de page Google peuvent expirer pendant une interruption.
          // Repartir de la même fenêtre est sûr grâce à l'ID Gmail unique.
          pageToken = null;
          discardedInvalidPageToken = true;
          saveInboxSettings({
            syncCheckpoint: { afterEpoch: checkpoint.afterEpoch, pageToken: null, startedAt: checkpoint.startedAt },
            lastSyncStatus: 'syncing',
            lastSyncError: null,
          });
          continue;
        }
        throw error;
      }
      const messageIds = (Array.isArray(page.messages) ? page.messages : [])
        .map((message) => String(message?.id ?? '').trim())
        .filter((id) => id && id.length <= 200);
      listed += messageIds.length;
      const outcomes = await mapLimit(messageIds, MESSAGE_FETCH_CONCURRENCY, (id) =>
        importOneMessage(id, accessToken, { fetchImpl, at: clock() }));
      imported += outcomes.filter((outcome) => outcome === 'imported').length;
      skippedMessages += outcomes.filter((outcome) => outcome === 'skipped').length;
      pageCount += 1;
      pageToken = typeof page.nextPageToken === 'string' ? page.nextPageToken.slice(0, 2_000) : null;
      complete = !pageToken;

      if (!complete) {
        saveInboxSettings({
          syncCheckpoint: {
            afterEpoch: checkpoint.afterEpoch,
            pageToken,
            startedAt: checkpoint.startedAt,
          },
          lastSyncStatus: 'syncing',
          lastSyncError: null,
          needsReauthorization: false,
        });
      } else {
        break;
      }
    }

    if (complete) {
      saveInboxSettings({
        syncCheckpoint: null,
        // Le curseur reste à l'heure de début; le recouvrement suivant récupère
        // aussi les messages reçus pendant un import multi-page.
        lastSyncAt: checkpoint.startedAt,
        lastSyncCompletedAt: clock().toISOString(),
        lastSyncStatus: 'ok',
        lastSyncError: null,
        needsReauthorization: false,
      });
    } else {
      saveInboxSettings({
        syncCheckpoint: {
          afterEpoch: checkpoint.afterEpoch,
          pageToken,
          startedAt: checkpoint.startedAt,
        },
        lastSyncStatus: 'syncing',
        lastSyncError: null,
        needsReauthorization: false,
      });
    }
    return { ok: true, skipped: false, connected: true, pages: pageCount, listed, imported, skippedMessages, complete };
  } catch (error) {
    const message = safeGoogleError(error);
    const needsReauthorization = error?.code === 'GMAIL_REAUTHORIZE'
      || ['GMAIL_TOKEN_DECRYPT_FAILED', 'GMAIL_ENCRYPTION_KEY_MISSING'].includes(String(error?.code ?? ''));
    saveInboxSettings({
      lastSyncStatus: needsReauthorization ? 'reauthorization_required' : 'error',
      lastSyncError: message,
      needsReauthorization,
    });
    if (error instanceof GmailInboxError) throw error;
    const status = Number(error?.status) === 429 ? 503 : Number(error?.status) === 403 ? 502 : 502;
    throw new GmailInboxError(status, message, error?.code ?? null);
  }
}

export function syncGmailInbox(options = {}) {
  if (syncInFlight) return syncInFlight;
  syncInFlight = performGmailInboxSync(options).finally(() => { syncInFlight = null; });
  return syncInFlight;
}

export function gmailInboxStatus() {
  const state = inboxSettings();
  const oauth = oauthConfig();
  const messageCount = get(
    'SELECT COUNT(*) AS count FROM gmail_inbox_messages WHERE expires_at > ?', now(),
  )?.count ?? 0;
  const lastMessageAt = get(
    'SELECT MAX(received_at) AS received_at FROM gmail_inbox_messages WHERE expires_at > ?', now(),
  )?.received_at ?? null;
  return {
    account: GMAIL_INBOX_ADDRESS,
    oauthConfigured: oauth.configured,
    redirectUri: gmailOAuthRedirectUri(),
    connected: Boolean(state.encryptedRefreshToken),
    connectedAt: state.connectedAt ?? null,
    lastSyncAt: state.lastSyncCompletedAt ?? null,
    lastSyncStatus: state.lastSyncStatus ?? (state.encryptedRefreshToken ? 'connected' : 'not_connected'),
    lastSyncError: state.lastSyncError ?? null,
    needsReauthorization: state.needsReauthorization === true,
    messageCount: Number(messageCount),
    lastMessageAt,
    retentionDays: GMAIL_INBOX_RETENTION_DAYS,
    scope: GMAIL_READONLY_SCOPE,
  };
}

function parseHeaders(headersJson) {
  try {
    const parsed = JSON.parse(headersJson);
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

export function listGmailInboxMessages({ limit = 25, before = null } = {}) {
  const boundedLimit = Math.max(1, Math.min(100, Math.floor(Number(limit) || 25)));
  const timestamp = now();
  let rows;
  if (before) {
    const cursor = get(
      'SELECT gmail_message_id, received_at FROM gmail_inbox_messages WHERE gmail_message_id = ? AND expires_at > ?',
      String(before).slice(0, 200), timestamp,
    );
    if (!cursor) return { messages: [], nextCursor: null };
    rows = all(
      `SELECT gmail_message_id, thread_id, received_at, imported_at, expires_at, headers_json, text_body, body_truncated
         FROM gmail_inbox_messages
        WHERE expires_at > ? AND (received_at < ? OR (received_at = ? AND gmail_message_id < ?))
        ORDER BY received_at DESC, gmail_message_id DESC LIMIT ?`,
      timestamp, cursor.received_at, cursor.received_at, cursor.gmail_message_id, boundedLimit,
    );
  } else {
    rows = all(
      `SELECT gmail_message_id, thread_id, received_at, imported_at, expires_at, headers_json, text_body, body_truncated
         FROM gmail_inbox_messages WHERE expires_at > ?
        ORDER BY received_at DESC, gmail_message_id DESC LIMIT ?`,
      timestamp, boundedLimit,
    );
  }
  return {
    messages: rows.map((row) => ({
      id: row.gmail_message_id,
      threadId: row.thread_id,
      receivedAt: row.received_at,
      importedAt: row.imported_at,
      expiresAt: row.expires_at,
      headers: parseHeaders(row.headers_json),
      text: row.text_body,
      bodyTruncated: Number(row.body_truncated) === 1,
    })),
    nextCursor: rows.length === boundedLimit ? rows.at(-1).gmail_message_id : null,
  };
}

export async function disconnectGmailInbox({ fetchImpl = globalThis.fetch } = {}) {
  if (syncInFlight) await syncInFlight.catch(() => null);
  const state = inboxSettings();
  cachedAccessToken = null;
  cachedAccessTokenExpiresAt = 0;
  if (state.encryptedRefreshToken) {
    try { await revokeGoogleToken(decryptRefreshToken(state.encryptedRefreshToken), fetchImpl); }
    catch { /* effacer localement même si l'ancienne clé n'est plus disponible */ }
  }
  saveInboxSettings({
    encryptedRefreshToken: null,
    connectedAt: null,
    lastSyncStatus: 'disconnected',
    lastSyncError: null,
    needsReauthorization: false,
    syncCheckpoint: null,
  });
  return gmailInboxStatus();
}

export function hasGmailInboxWork() {
  if (inboxSettings().encryptedRefreshToken) return true;
  return Boolean(get('SELECT 1 AS present FROM gmail_inbox_messages WHERE expires_at <= ? LIMIT 1', now()));
}

/** Utilisé par un worker Node persistant, en complément du cron Vercel. */
export async function runGmailInboxWorker() {
  const { beginWrite, persistenceStatus } = await import('./persist.js');
  const status = persistenceStatus();
  if (status.mode !== 'supabase' && !hasGmailInboxWork()) {
    return { ok: true, skipped: true, reason: 'not_configured' };
  }
  const context = await beginWrite();
  if (status.mode === 'supabase' && (!context.leased || context.reload?.error)) {
    context.release();
    return { ok: false, skipped: true, reason: 'shared_write_lease_unavailable' };
  }
  let result;
  try {
    // En mode Supabase, beginWrite a d'abord rechargé l'instantané partagé :
    // l'autorisation Gmail peut avoir été créée sur une autre instance.
    if (!hasGmailInboxWork()) {
      return { ok: true, skipped: true, reason: 'not_configured' };
    }
    try {
      result = await syncGmailInbox();
    } catch (error) {
      result = { ok: false, error: safeGoogleError(error) };
    }
    const committed = await context.commit();
    if (!committed?.ok) {
      return { ...result, ok: false, saved: false, error: 'État Gmail non confirmé dans le stockage partagé.' };
    }
    return { ...result, saved: true };
  } finally {
    context.release();
  }
}
