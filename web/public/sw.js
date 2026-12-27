/* Service worker — coquille PWA et reprise de l'outbox IndexedDB.
 * Les réponses /api ne sont jamais mises en cache; seules les écritures
 * explicitement autorisées sont rejouées avec une clé d'idempotence stable.
 */
const VERSION = 'sna-v3';
const SHELL = ['/', '/index.html', '/manifest.webmanifest', '/favicon.svg', '/icon-maskable.svg'];
const DB_NAME = 'school-net-academy-offline';
const DB_VERSION = 2;
const OUTBOX = 'outbox';
const CACHE = 'cache';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION).then((cache) => cache.addAll(SHELL)).catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== VERSION).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(OUTBOX)) {
        const store = database.createObjectStore(OUTBOX, { keyPath: 'id' });
        store.createIndex('scopeCreated', ['scopeKey', 'createdAt'], { unique: false });
        store.createIndex('scopeStatus', ['scopeKey', 'status'], { unique: false });
      }
      if (!database.objectStoreNames.contains(CACHE)) database.createObjectStore(CACHE, { keyPath: 'key' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('IndexedDB unavailable'));
  });
}

function done(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error || new Error('IndexedDB transaction failed'));
    transaction.onabort = () => reject(transaction.error || new Error('IndexedDB transaction aborted'));
  });
}

function requestValue(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('IndexedDB request failed'));
  });
}

async function readCache(key) {
  const database = await openDb();
  const transaction = database.transaction(CACHE, 'readonly');
  const completion = done(transaction);
  const row = await requestValue(transaction.objectStore(CACHE).get(key));
  await completion;
  database.close();
  return row?.value ?? null;
}

async function writeCache(key, value) {
  const database = await openDb();
  const transaction = database.transaction(CACHE, 'readwrite');
  const completion = done(transaction);
  transaction.objectStore(CACHE).put({ key, value, updatedAt: new Date().toISOString() });
  await completion;
  database.close();
}

async function updateOutbox(entry, changes) {
  const database = await openDb();
  const transaction = database.transaction(OUTBOX, 'readwrite');
  const completion = done(transaction);
  transaction.objectStore(OUTBOX).put({ ...entry, ...changes, updatedAt: new Date().toISOString() });
  await completion;
  database.close();
}

async function removeOutbox(id) {
  const database = await openDb();
  const transaction = database.transaction(OUTBOX, 'readwrite');
  const completion = done(transaction);
  transaction.objectStore(OUTBOX).delete(id);
  await completion;
  database.close();
}

async function readStudentMap(scopeKey, mutationId) {
  return readCache(`student-map::${scopeKey}::${mutationId}`);
}

async function prepareBody(entry) {
  const body = { ...entry.body };
  if (entry.path === '/attendance/mark' && String(body.studentId || '').startsWith('offline:')) {
    const id = String(body.studentId).slice('offline:'.length);
    const serverId = await readStudentMap(entry.scopeKey, id);
    if (!serverId) return null;
    body.studentId = serverId;
  }
  if (entry.path === '/attendance/bulk' && Array.isArray(body.studentIds)) {
    const ids = [];
    for (const rawId of body.studentIds) {
      const id = String(rawId);
      if (!id.startsWith('offline:')) { ids.push(id); continue; }
      const serverId = await readStudentMap(entry.scopeKey, id.slice('offline:'.length));
      if (!serverId) return null;
      ids.push(serverId);
    }
    body.studentIds = ids;
  }
  return body;
}

function tellClients(type, detail) {
  return self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
    for (const client of clients) client.postMessage({ type, detail });
  });
}

async function syncOne(entry) {
  let body;
  try { body = await prepareBody(entry); } catch { body = null; }
  if (!body) return 'waiting';
  let response;
  try {
    response = await fetch(`/api${entry.path}`, {
      method: entry.method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (error) {
    await updateOutbox(entry, { attempts: entry.attempts + 1, lastError: String(error?.message || error).slice(0, 240) });
    return 'retry';
  }
  const isJson = (response.headers.get('content-type') || '').includes('application/json');
  const payload = isJson ? await response.json().catch(() => null) : null;
  if (response.ok) {
    if (entry.path === '/students' && entry.body.clientMutationId && payload?.student?.id) {
      await writeCache(`student-map::${entry.scopeKey}::${entry.body.clientMutationId}`, String(payload.student.id));
    }
    await removeOutbox(entry.id);
    await tellClients('sna:offline-synced', { scopeKey: entry.scopeKey, id: entry.id, path: entry.path, payload });
    await tellClients('sna:offline-queue-changed', { scopeKey: entry.scopeKey, id: entry.id, status: 'synced' });
    return 'synced';
  }
  const message = String(payload?.error || `HTTP ${response.status}`).slice(0, 240);
  if ([401, 402, 403].includes(response.status)) {
    await updateOutbox(entry, { status: 'blocked', attempts: entry.attempts + 1, lastError: message });
    await tellClients('sna:offline-queue-changed', { scopeKey: entry.scopeKey, id: entry.id, status: 'blocked', error: message });
    return 'blocked';
  }
  if (response.status === 409) {
    await updateOutbox(entry, { status: 'conflict', attempts: entry.attempts + 1, lastError: message });
    await tellClients('sna:offline-queue-changed', { scopeKey: entry.scopeKey, id: entry.id, status: 'conflict', error: message });
    return 'conflict';
  }
  if (response.status >= 500 || [408, 429].includes(response.status)) {
    await updateOutbox(entry, { attempts: entry.attempts + 1, lastError: message });
    return 'retry';
  }
  await updateOutbox(entry, { status: 'failed', attempts: entry.attempts + 1, lastError: message });
  await tellClients('sna:offline-queue-changed', { scopeKey: entry.scopeKey, id: entry.id, status: 'failed', error: message });
  return 'failed';
}

async function syncQueues() {
  const activeScope = await readCache('offline-active-scope');
  const database = await openDb();
  const transaction = database.transaction(OUTBOX, 'readonly');
  const completion = done(transaction);
  const records = await requestValue(transaction.objectStore(OUTBOX).getAll());
  await completion;
  database.close();
  const scopes = new Set(records
    .filter((entry) => entry.status === 'pending'
      && (entry.scopeKey === activeScope || String(entry.scopeKey).startsWith('public:')))
    .map((entry) => entry.scopeKey));
  for (const scope of scopes) {
    for (let pass = 0; pass < 2; pass += 1) {
      const freshDb = await openDb();
      const freshTransaction = freshDb.transaction(OUTBOX, 'readonly');
      const freshCompletion = done(freshTransaction);
      const freshRecords = await requestValue(freshTransaction.objectStore(OUTBOX).getAll());
      await freshCompletion;
      freshDb.close();
      let progress = false;
      const entries = freshRecords.filter((entry) => entry.scopeKey === scope && entry.status === 'pending')
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      for (const entry of entries) {
        const result = await syncOne(entry);
        if (result === 'synced') progress = true;
        if (result === 'retry' || result === 'blocked') break;
      }
      if (!progress) break;
    }
  }
}

self.addEventListener('sync', (event) => {
  if (event.tag === 'sna-offline-mutations') event.waitUntil(syncQueues().catch(() => undefined));
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'sna:sync-offline') event.waitUntil?.(syncQueues().catch(() => undefined));
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === '/manifest.webmanifest' || url.pathname === '/apple-touch-icon.png') {
    // Réseau d'abord : un logo changé par la plateforme doit atteindre l'installation.
    event.respondWith(networkFirst(request));
    return;
  }
  if (url.pathname.startsWith('/api/content/')) {
    // Contenu public du site et logos : visibles hors connexion. Les routes privées ne sont jamais ici.
    event.respondWith(publicContent(request));
    return;
  }
  if (url.pathname.startsWith('/api/')) return; // Les données API passent par le cache IndexedDB applicatif.
  if (url.pathname.startsWith('/videos/')) return; // Laisser le navigateur gérer les requêtes Range sans mettre les vidéos en cache PWA.

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(VERSION).then((cache) => cache.put('/index.html', copy)).catch(() => undefined);
          return response;
        })
        .catch(() => caches.match('/index.html').then((hit) => hit || caches.match('/'))),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((hit) => hit || fetch(request).then((response) => {
      if (response.ok && response.type === 'basic') {
        const copy = response.clone();
        caches.open(VERSION).then((cache) => cache.put(request, copy)).catch(() => undefined);
      }
      return response;
    }).catch(() => hit)),
  );
});

async function networkFirst(request) {
  try {
    const response = await fetch(request);
    if (response.ok) {
      const copy = response.clone();
      caches.open(VERSION).then((cache) => cache.put(request, copy)).catch(() => undefined);
    }
    return response;
  } catch {
    const hit = await caches.match(request);
    return hit || Response.error();
  }
}

async function publicContent(request) {
  // Les images du site sont immuables : elles sont servies depuis le cache sans attendre le réseau.
  if (new URL(request.url).pathname.startsWith('/api/content/assets/')) {
    const hit = await caches.match(request);
    if (hit) return hit;
  }
  return networkFirst(request);
}

/* Alertes hors application (Web Push) : le système affiche la notification même si
 * l'application est fermée. Le message est générique (aucune donnée d'élève). */
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  const title = data.title || 'School Net Academy';
  event.waitUntil(self.registration.showNotification(title, {
    body: data.body || 'Ouvrez School Net Academy pour la lire.',
    tag: data.tag || 'sna-notif',
    renotify: true,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    vibrate: [250, 120, 250, 120, 250],
    data: { url: data.url || '/app' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || '/app', self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = windows.find((client) => 'focus' in client);
    if (existing) {
      await existing.focus();
      if ('navigate' in existing) await existing.navigate(target).catch(() => undefined);
      return;
    }
    await self.clients.openWindow(target);
  })());
});
