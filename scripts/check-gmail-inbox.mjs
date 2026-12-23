#!/usr/bin/env node
/** Simulated Gmail OAuth, read-only import, owner access and 90-day retention. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tempDir = await mkdtemp(join(tmpdir(), 'sna-gmail-inbox-'));
const actualFetch = globalThis.fetch;
const fetchCalls = [];
const listCalls = [];
let profileEmail = 'wrong-account@example.test';
let server = null;
let closeDatabase = () => {};

Object.assign(process.env, {
  NODE_ENV: 'test',
  DATA_DIR: tempDir,
  DB_FILE: join(tempDir, 'gmail-inbox.db'),
  SEED_DEMO: '0',
  SESSION_MODE: 'stateful',
  SESSION_SECRET: 'gmail-inbox-local-session-secret-for-tests',
  APP_URL: 'https://school-net-academy.test',
  SUPERADMIN_EMAIL: 'gmail-owner@example.test',
  SUPERADMIN_EMAIL_ALIASES: '',
  SUPERADMIN_PASSWORD: 'GmailInboxOwnerPassword2026!',
  SUPERADMIN_NAME: 'Propriétaire Gmail de test',
  CRON_SECRET: 'gmail-inbox-local-cron-secret',
  GMAIL_OAUTH_CLIENT_ID: 'local-gmail-client.apps.googleusercontent.com',
  GMAIL_OAUTH_CLIENT_SECRET: 'local-gmail-oauth-client-secret',
  GMAIL_TOKEN_ENCRYPTION_KEY: 'local-gmail-inbox-encryption-key-for-tests',
  MAIL_PROVIDER: 'none',
  MAIL_FROM: 'School Net Academy <no-reply@localhost>',
  RESEND_API_KEY: '',
  BREVO_API_KEY: '',
  SMTP_HOST: '',
  SMTP_USER: '',
  SMTP_PASS: '',
});
for (const key of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_ANON_KEY', 'VERCEL', 'RENDER', 'RENDER_EXTERNAL_URL']) {
  delete process.env[key];
}

const tokenEndpoint = 'https://oauth2.googleapis.com/token';
const revokeEndpoint = 'https://oauth2.googleapis.com/revoke';
const profileEndpoint = 'https://gmail.googleapis.com/gmail/v1/users/me/profile';
const encoded = (value) => Buffer.from(value, 'utf8').toString('base64url');
const header = (name, value) => ({ name, value });

const messagePayloads = {
  'msg-1': {
    id: 'msg-1', threadId: 'thread-1', internalDate: String(Date.now() - 2 * 60_000), labelIds: ['INBOX'],
    payload: {
      mimeType: 'multipart/mixed',
      headers: [
        header('From', 'Alice Example <alice@example.test>'),
        header('To', 'businesscongo.info@gmail.com'),
        header('Subject', 'Question about enrollment'),
        header('Date', new Date(Date.now() - 2 * 60_000).toUTCString()),
        header('Message-ID', '<msg-1@example.test>'),
        header('X-Local-Test', 'kept-header'),
      ],
      parts: [
        {
          mimeType: 'multipart/alternative',
          parts: [
            { mimeType: 'text/plain', headers: [header('Content-Type', 'text/plain; charset=UTF-8')], body: { data: encoded('Hello from plain text.') } },
            { mimeType: 'text/html', headers: [header('Content-Type', 'text/html; charset=UTF-8')], body: { data: encoded('<p>HTML alternative should not be stored.</p>') } },
          ],
        },
        {
          mimeType: 'text/plain', filename: 'private.txt',
          headers: [header('Content-Disposition', 'attachment; filename="private.txt"')],
          body: { data: encoded('attachment-secret-content') },
        },
      ],
    },
  },
  'msg-2': {
    id: 'msg-2', threadId: 'thread-2', internalDate: String(Date.now() - 60_000), labelIds: ['INBOX'],
    payload: {
      mimeType: 'multipart/mixed',
      headers: [
        header('From', 'Bob Example <bob@example.test>'),
        header('Subject', 'HTML-only note'),
        header('Date', new Date(Date.now() - 60_000).toUTCString()),
      ],
      parts: [
        {
          mimeType: 'text/html',
          headers: [header('Content-Type', 'text/html; charset=UTF-8')],
          body: { data: encoded('<p>Hello&nbsp;from <strong>HTML</strong>.</p><script>tracking-secret</script><img src="https://tracker.invalid/pixel" alt="tracker">') },
        },
        {
          mimeType: 'text/plain', headers: [header('Content-Disposition', 'attachment')],
          body: { data: encoded('must-not-appear-as-attachment') },
        },
      ],
    },
  },
  'msg-sent': {
    id: 'msg-sent', threadId: 'thread-sent', internalDate: String(Date.now() - 30_000), labelIds: ['INBOX', 'SENT'],
    payload: { mimeType: 'text/plain', headers: [header('Subject', 'Outgoing copy')], body: { data: encoded('sent copy must not be imported') } },
  },
  'msg-old': {
    id: 'msg-old', threadId: 'thread-old', internalDate: String(Date.now() - 91 * 86_400_000), labelIds: ['INBOX'],
    payload: { mimeType: 'text/plain', headers: [header('Subject', 'Expired before import')], body: { data: encoded('old text') } },
  },
  'msg-3': {
    id: 'msg-3', threadId: 'thread-3', internalDate: String(Date.now() - 30_000), labelIds: ['INBOX'],
    payload: {
      mimeType: 'text/plain',
      headers: [header('From', 'Carol Example <carol@example.test>'), header('Subject', 'Second page')],
      body: { data: encoded('Message from the next Gmail page.') },
    },
  },
};

function mockFetch(input, options = {}) {
  const target = String(input);
  fetchCalls.push({ target, options });
  if (target === tokenEndpoint) {
    const form = new URLSearchParams(options.body);
    if (form.get('grant_type') === 'authorization_code') {
      return Promise.resolve(Response.json({
        access_token: 'local-gmail-access-token',
        refresh_token: 'local-gmail-refresh-token-never-store-in-plain-text',
        expires_in: 3600,
        token_type: 'Bearer',
      }));
    }
    if (form.get('grant_type') === 'refresh_token') {
      assert.equal(form.get('refresh_token'), 'local-gmail-refresh-token-never-store-in-plain-text');
      return Promise.resolve(Response.json({ access_token: 'local-gmail-access-token', expires_in: 3600, token_type: 'Bearer' }));
    }
    return Promise.resolve(Response.json({ error: 'unsupported_grant_type' }, { status: 400 }));
  }
  if (target === revokeEndpoint) {
    assert.ok(new URLSearchParams(options.body).get('token'));
    return Promise.resolve(new Response(null, { status: 200 }));
  }
  if (target === profileEndpoint) {
    assert.equal(options.headers.Authorization, 'Bearer local-gmail-access-token');
    return Promise.resolve(Response.json({ emailAddress: profileEmail, historyId: 'local-history-1' }));
  }
  if (target.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/messages?')) {
    assert.equal(options.headers.Authorization, 'Bearer local-gmail-access-token');
    const url = new URL(target);
    assert.match(url.searchParams.get('q') ?? '', /^in:inbox -in:sent after:\d+$/);
    listCalls.push(url);
    if (url.searchParams.get('pageToken') === 'expired-page') {
      return Promise.resolve(Response.json({ error: { message: 'Invalid page token' } }, { status: 400 }));
    }
    if (url.searchParams.get('pageToken') === 'page-2') {
      return Promise.resolve(Response.json({ messages: [{ id: 'msg-3' }] }));
    }
    return Promise.resolve(Response.json({
      messages: [{ id: 'msg-1' }, { id: 'msg-2' }, { id: 'msg-sent' }, { id: 'msg-old' }],
      nextPageToken: 'page-2',
    }));
  }
  const messageMatch = target.match(/^https:\/\/gmail\.googleapis\.com\/gmail\/v1\/users\/me\/messages\/([^?]+)\?format=full$/);
  if (messageMatch) {
    assert.equal(options.headers.Authorization, 'Bearer local-gmail-access-token');
    const id = decodeURIComponent(messageMatch[1]);
    const message = messagePayloads[id];
    return Promise.resolve(message
      ? Response.json(message)
      : Response.json({ error: { message: 'not found' } }, { status: 404 }));
  }
  if (target.includes('/attachments/')) {
    assert.fail('The importer must never call Gmail attachment endpoints.');
  }
  return actualFetch(input, options);
}

globalThis.fetch = mockFetch;

async function request(api, path, { method = 'GET', cookie = null, body, redirect = 'follow', authorization } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (authorization) headers.authorization = authorization;
  if (body !== undefined) headers['content-type'] = 'application/json';
  return actualFetch(`${api}${path}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect,
  });
}

try {
  const db = await import('../server/db.js');
  closeDatabase = db.closeDatabase;
  const { get, run } = db;
  const appModule = await import('../server/app.js');
  await appModule.ready;

  const auth = await import('../server/auth.js');
  const owner = get('SELECT id FROM users WHERE lower(email) = lower(?) AND platform_role = ?', process.env.SUPERADMIN_EMAIL, 'owner');
  assert.ok(owner, 'the test platform owner should be seeded');
  const ownerCookie = `sna_session=${auth.createSession(owner.id).token}`;
  run(`INSERT INTO users
    (id,email,password_hash,name,role,created_at,updated_at,platform_role)
    VALUES ('gmail-inbox-manager','manager@example.test','local-only-hash','Test manager','admin',?,?, 'manager')`,
  new Date().toISOString(), new Date().toISOString());
  const managerCookie = `sna_session=${auth.createSession('gmail-inbox-manager').token}`;

  server = appModule.app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const api = `http://127.0.0.1:${server.address().port}`;
  const { gmailInboxStatus, listGmailInboxMessages, purgeExpiredGmailMessages, syncGmailInbox } = await import('../server/gmailInbox.js');
  const settings = await import('../server/settings.js');

  const anonymousRead = await request(api, '/api/platform/gmail-inbox/messages');
  assert.equal(anonymousRead.status, 401, 'anonymous callers cannot read inbox contents');
  const managerRead = await request(api, '/api/platform/gmail-inbox/messages', { cookie: managerCookie });
  assert.equal(managerRead.status, 403, 'platform managers cannot read the mailbox');
  const managerStart = await request(api, '/api/platform/gmail-inbox/oauth/start', { method: 'POST', cookie: managerCookie, body: {} });
  assert.equal(managerStart.status, 403, 'only the platform owner can initiate OAuth');

  const wrongAccountStart = await request(api, '/api/platform/gmail-inbox/oauth/start', { method: 'POST', cookie: ownerCookie, body: {} });
  assert.equal(wrongAccountStart.status, 200);
  const wrongAccountUrl = new URL((await wrongAccountStart.json()).url);
  assert.equal(wrongAccountUrl.searchParams.get('scope'), 'https://www.googleapis.com/auth/gmail.readonly');
  assert.equal(wrongAccountUrl.searchParams.get('login_hint'), 'businesscongo.info@gmail.com');
  assert.equal(wrongAccountUrl.searchParams.get('access_type'), 'offline');
  const expectedRedirect = 'https://school-net-academy.test/api/platform/gmail-inbox/oauth/callback';
  assert.equal(wrongAccountUrl.searchParams.get('redirect_uri'), expectedRedirect);
  const wrongAccountCallback = await request(api,
    `/api/platform/gmail-inbox/oauth/callback?${new URLSearchParams({ state: wrongAccountUrl.searchParams.get('state'), code: 'wrong-account-code' })}`,
    { cookie: ownerCookie, redirect: 'manual' });
  assert.equal(wrongAccountCallback.status, 302);
  assert.match(wrongAccountCallback.headers.get('location') ?? '', /gmail=error/);
  assert.equal(gmailInboxStatus().connected, false, 'a different Google account must not be connected');
  const replayedState = await request(api,
    `/api/platform/gmail-inbox/oauth/callback?${new URLSearchParams({ state: wrongAccountUrl.searchParams.get('state'), code: 'replayed-code' })}`,
    { cookie: ownerCookie, redirect: 'manual' });
  assert.equal(replayedState.status, 302);
  assert.match(replayedState.headers.get('location') ?? '', /gmail=state-error/, 'OAuth state is single-use');

  profileEmail = 'businesscongo.info@gmail.com';
  const ownerStart = await request(api, '/api/platform/gmail-inbox/oauth/start', { method: 'POST', cookie: ownerCookie, body: {} });
  assert.equal(ownerStart.status, 200);
  const authorizeUrl = new URL((await ownerStart.json()).url);
  const callback = await request(api,
    `/api/platform/gmail-inbox/oauth/callback?${new URLSearchParams({ state: authorizeUrl.searchParams.get('state'), code: 'valid-local-code' })}`,
    { cookie: ownerCookie, redirect: 'manual' });
  assert.equal(callback.status, 302);
  assert.match(callback.headers.get('location') ?? '', /gmail=connected/);

  const connected = await request(api, '/api/platform/gmail-inbox/status', { cookie: ownerCookie });
  assert.equal(connected.status, 200);
  const connectedStatus = await connected.json();
  assert.equal(connectedStatus.connected, true);
  assert.equal(connectedStatus.account, 'businesscongo.info@gmail.com');
  assert.equal(connectedStatus.retentionDays, 90);
  assert.equal(connectedStatus.oauthConfigured, true);
  const managerIntegrations = await request(api, '/api/platform/integrations', { cookie: managerCookie });
  assert.equal(managerIntegrations.status, 200);
  const managerIntegrationData = await managerIntegrations.json();
  assert.equal(managerIntegrationData.settings.some((setting) => setting.key === 'gmail_inbox'), false,
    'non-owner integration summaries do not reveal mailbox connection metadata');

  const storedSetting = JSON.parse(get('SELECT value FROM app_settings WHERE key = ?', 'gmail_inbox').value);
  assert.notEqual(storedSetting.encryptedRefreshToken, 'local-gmail-refresh-token-never-store-in-plain-text');
  assert.doesNotMatch(storedSetting.encryptedRefreshToken, /local-gmail-refresh-token/);
  const publicSetting = settings.publicSettings().find((entry) => entry.key === 'gmail_inbox')?.value;
  assert.match(publicSetting.encryptedRefreshToken, /^•••/);
  assert.doesNotMatch(JSON.stringify(publicSetting), /local-gmail-refresh-token/);

  const connectedSetting = JSON.parse(get('SELECT value FROM app_settings WHERE key = ?', 'gmail_inbox').value);
  settings.setSetting('gmail_inbox', {
    ...connectedSetting,
    syncCheckpoint: {
      afterEpoch: Math.floor(Date.now() / 1_000) - 600,
      pageToken: 'expired-page',
      startedAt: new Date().toISOString(),
    },
  });
  const listStart = listCalls.length;
  const firstSyncPromise = syncGmailInbox({ maxPages: 1 });
  assert.equal(syncGmailInbox({ maxPages: 1 }), firstSyncPromise,
    'concurrent local sync triggers should share one Gmail import');
  const firstPage = await firstSyncPromise;
  assert.equal(firstPage.complete, false, 'a bounded job should leave a resumable Gmail page checkpoint');
  assert.deepEqual(listCalls.slice(listStart).map((url) => url.searchParams.get('pageToken')), ['expired-page', null],
    'an expired page token restarts safely from the same search window');
  assert.equal(firstPage.pages, 1);
  assert.equal(firstPage.imported, 2, 'only active, non-expired inbox messages should be imported');
  assert.equal(firstPage.skippedMessages, 2, 'sent copies and messages older than retention are excluded');
  assert.equal(get('SELECT COUNT(*) AS count FROM gmail_inbox_messages').count, 2);

  const managerAfterImport = await request(api, '/api/platform/gmail-inbox/messages', { cookie: managerCookie });
  assert.equal(managerAfterImport.status, 403, 'mail text remains private after importing');
  const ownerPage = await request(api, '/api/platform/gmail-inbox/messages?limit=25', { cookie: ownerCookie });
  assert.equal(ownerPage.status, 200);
  const ownerPageData = await ownerPage.json();
  assert.equal(ownerPageData.messages.length, 2);
  const plain = ownerPageData.messages.find((message) => message.id === 'msg-1');
  const htmlOnly = ownerPageData.messages.find((message) => message.id === 'msg-2');
  assert.ok(plain);
  assert.ok(htmlOnly);
  assert.equal(plain.text, 'Hello from plain text.');
  assert.ok(plain.headers.some((header) => header.name === 'X-Local-Test' && header.value === 'kept-header'));
  assert.doesNotMatch(plain.text, /attachment-secret|HTML alternative|<p>/i);
  assert.match(htmlOnly.text, /Hello\s+from\s+HTML/);
  assert.doesNotMatch(htmlOnly.text, /tracking-secret|tracker|<img>|attachment/i);
  assert.equal(Date.parse(plain.expiresAt) - Date.parse(plain.receivedAt), 90 * 86_400_000);
  assert.equal(ownerPageData.nextCursor, null, 'a short first page does not advertise another page');
  const oneMessagePage = await request(api, '/api/platform/gmail-inbox/messages?limit=1', { cookie: ownerCookie });
  const oneMessagePageData = await oneMessagePage.json();
  assert.equal(oneMessagePageData.messages[0].id, 'msg-2');
  assert.equal(oneMessagePageData.nextCursor, 'msg-2', 'older-message pagination exposes only a Gmail id cursor');
  const olderPage = await request(api, '/api/platform/gmail-inbox/messages?limit=1&before=msg-2', { cookie: ownerCookie });
  assert.equal((await olderPage.json()).messages[0].id, 'msg-1');
  assert.equal(fetchCalls.some((call) => call.target.includes('/attachments/')), false);

  const manualSync = await request(api, '/api/platform/gmail-inbox/sync', { method: 'POST', cookie: ownerCookie, body: {} });
  assert.equal(manualSync.status, 200);
  const secondPage = await manualSync.json();
  assert.equal(secondPage.complete, true);
  assert.equal(secondPage.pages, 1);
  assert.equal(secondPage.imported, 1);
  assert.equal(listCalls.at(-1).searchParams.get('pageToken'), 'page-2', 'the next run resumes at the saved Gmail page');
  assert.equal(get('SELECT COUNT(*) AS count FROM gmail_inbox_messages').count, 3);

  const duplicateSync = await request(api, '/api/platform/gmail-inbox/sync', { method: 'POST', cookie: ownerCookie, body: {} });
  assert.equal(duplicateSync.status, 200);
  assert.equal((await duplicateSync.json()).imported, 0);
  assert.equal(get('SELECT COUNT(*) AS count FROM gmail_inbox_messages').count, 3, 're-reading the overlap window is idempotent');
  assert.ok(listCalls.at(-1).searchParams.get('q').includes('in:inbox -in:sent after:'));

  const unauthenticatedCron = await request(api, '/api/cron/gmail-inbox');
  assert.equal(unauthenticatedCron.status, 401, 'the scheduled importer must require the cron bearer secret');
  const authorizedCron = await request(api, '/api/cron/gmail-inbox', {
    authorization: `Bearer ${process.env.CRON_SECRET}`,
  });
  assert.equal(authorizedCron.status, 200);
  assert.equal((await authorizedCron.json()).ok, true);

  const injectedExpired = 'test-expired-gmail-message';
  run(`INSERT INTO gmail_inbox_messages
    (gmail_message_id,thread_id,received_at,imported_at,expires_at,headers_json,text_body,body_truncated)
    VALUES (?,NULL,?,?,?,?,?,0)`, injectedExpired,
  new Date(Date.now() - 91 * 86_400_000).toISOString(), new Date().toISOString(),
  new Date(Date.now() - 1_000).toISOString(), '[]', 'expired private text');
  const purge = purgeExpiredGmailMessages({ at: new Date() });
  assert.equal(purge.deletedMessages, 1, 'expired mailbox text should be removed');
  assert.equal(get('SELECT 1 AS present FROM gmail_inbox_messages WHERE gmail_message_id = ?', injectedExpired), null);

  const beforeDisconnect = listGmailInboxMessages({ limit: 25 });
  assert.equal(beforeDisconnect.messages.length, 3);
  const disconnected = await request(api, '/api/platform/gmail-inbox/connection', { method: 'DELETE', cookie: ownerCookie });
  assert.equal(disconnected.status, 200);
  assert.equal((await disconnected.json()).connected, false);
  assert.equal(get('SELECT COUNT(*) AS count FROM gmail_inbox_messages').count, 3,
    'disconnecting revokes the OAuth token but leaves imported messages until their 90-day expiry');
  const archivedAfterDisconnect = await request(api, '/api/platform/gmail-inbox/messages', { cookie: ownerCookie });
  assert.equal((await archivedAfterDisconnect.json()).messages.length, 3,
    'the owner can still read already-imported messages after disconnecting');

  console.log('✓ OAuth Gmail simulé : scope readonly, état à usage unique et boîte businesscongo.info@gmail.com imposée');
  console.log('✓ Accès inbox exclusivement propriétaire; managers et visiteurs refusés');
  console.log('✓ Import en-têtes/texte seulement, aucune pièce jointe, exclusion SENT et déduplication');
  console.log('✓ Reprise paginée, cron protégé, jeton chiffré et purge à 90 jours');
  console.log('✓ aucun appel Google réel, aucun e-mail envoyé');
} finally {
  globalThis.fetch = actualFetch;
  if (server) {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
  closeDatabase();
  await rm(tempDir, { recursive: true, force: true });
}
