import type { User } from './types';

export type OfflineMutationStatus = 'pending' | 'failed' | 'blocked' | 'conflict';

export type OfflineMutation = {
  id: string;
  scopeKey: string;
  method: 'POST';
  path: string;
  body: Record<string, unknown>;
  createdAt: string;
  status: OfflineMutationStatus;
  attempts: number;
  lastError?: string | null;
  updatedAt: string;
};

export type OfflineQueuedResult = {
  offlineQueued: true;
  offlineId: string;
  localReference: string;
  message: string;
};

const DB_NAME = 'school-net-academy-offline';
const DB_VERSION = 2;
const OUTBOX = 'outbox';
const CACHE = 'cache';
const SCOPE_STORAGE_KEY = 'sna.offline.scope';
const ACTIVE_SCOPE_CACHE_KEY = 'offline-active-scope';

function randomId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `offline-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export function newClientMutationId() {
  return randomId();
}

function openDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('Le stockage local hors ligne n’est pas disponible sur cet appareil.'));
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(OUTBOX)) {
        const store = database.createObjectStore(OUTBOX, { keyPath: 'id' });
        store.createIndex('scopeCreated', ['scopeKey', 'createdAt'], { unique: false });
        store.createIndex('scopeStatus', ['scopeKey', 'status'], { unique: false });
      } else {
        const store = request.transaction?.objectStore(OUTBOX);
        if (store && !store.indexNames.contains('scopeCreated')) store.createIndex('scopeCreated', ['scopeKey', 'createdAt'], { unique: false });
        if (store && !store.indexNames.contains('scopeStatus')) store.createIndex('scopeStatus', ['scopeKey', 'status'], { unique: false });
      }
      if (!database.objectStoreNames.contains(CACHE)) database.createObjectStore(CACHE, { keyPath: 'key' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Ouverture du stockage hors ligne impossible.'));
    request.onblocked = () => reject(new Error('Fermez un autre onglet de School Net Academy puis réessayez.'));
  });
}

function transactionDone(transaction: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('Écriture locale impossible.'));
    transaction.onabort = () => reject(transaction.error ?? new Error('Écriture locale annulée.'));
  });
}

function requestValue<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Lecture du stockage local impossible.'));
  });
}

function pathnameOf(path: string) {
  return path.split('?')[0].replace(/\/$/, '') || '/';
}

function cacheablePath(path: string) {
  const pathname = pathnameOf(path);
  return pathname === '/public/schools'
    || /^\/public\/schools\/[^/]+$/.test(pathname)
    || /^\/public\/admissions\/[^/]+$/.test(pathname)
    || OFFLINE_READ_PATHS.includes(pathname);
}

/**
 * Lectures gardées sur l'appareil pour consulter l'établissement sans réseau.
 * Les données financières (factures, paiements) restent exclues : elles ne sont
 * pas conservées sur un appareil partagé.
 */
const OFFLINE_READ_PATHS = [
  '/students', '/classes', '/meta', '/attendance',
  '/dashboard', '/school/profile', '/modules', '/subjects', '/team',
];

function cacheKey(path: string, scopeKey: string) {
  const pathname = pathnameOf(path);
  if (/^\/public\/admissions\/[^/]+$/.test(pathname)) return `${scopeKey}::${path}`;
  return path.startsWith('/public/') ? `public::${path}` : `${scopeKey}::${path}`;
}

export function offlineScopeFor(user: User | null | undefined) {
  if (!user) return null;
  return `user:${user.tenantId ?? 'platform'}:${user.id}`;
}

/** Public dossiers are isolated per school, while directory reads are global public data. */
export function offlineScopeForPath(path: string) {
  const pathname = pathnameOf(path);
  // Les échanges du tuteur contiennent le texte privé saisi par un élève ou sa
  // famille : ils restent dans la base de l'établissement, pas dans le cache PWA.
  if (pathname.startsWith('/learning/tutor/conversations')) return null;
  const admission = pathname.match(/^\/public\/schools\/([^/]+)\/admissions$/);
  if (admission) {
    try { return `public:${decodeURIComponent(admission[1])}`; } catch { return `public:${admission[1]}`; }
  }
  const dossier = pathname.match(/^\/public\/admissions\/([^/]+)(?:\/documents)?$/);
  if (dossier) {
    try { return publicDossierScope(decodeURIComponent(dossier[1])); } catch { return publicDossierScope(dossier[1]); }
  }
  if (path.startsWith('/public/')) return 'public';
  return currentOfflineScope();
}

export function isOfflineQueueablePath(path: string) {
  const pathname = pathnameOf(path);
  return pathname === '/students'
    || pathname === '/attendance/mark'
    || pathname === '/attendance/bulk'
    || /^\/public\/schools\/[^/]+\/admissions$/.test(pathname)
    || /^\/public\/admissions\/[^/]+\/documents$/.test(pathname);
}

export function publicAdmissionScope(schoolId: string) {
  return `public:${schoolId}`;
}

export function publicDossierScope(token: string) {
  return `public:dossier:${token}`;
}

export function currentOfflineScope() {
  try { return localStorage.getItem(SCOPE_STORAGE_KEY); } catch { return null; }
}

async function setActiveScope(scope: string | null) {
  const database = await openDb();
  const transaction = database.transaction(CACHE, 'readwrite');
  const done = transactionDone(transaction);
  if (scope) transaction.objectStore(CACHE).put({ key: ACTIVE_SCOPE_CACHE_KEY, value: scope, updatedAt: new Date().toISOString() });
  else transaction.objectStore(CACHE).delete(ACTIVE_SCOPE_CACHE_KEY);
  await done;
  database.close();
}

export async function setOfflineScope(user: User | null | undefined) {
  const scope = offlineScopeFor(user);
  try {
    if (scope) localStorage.setItem(SCOPE_STORAGE_KEY, scope);
    else localStorage.removeItem(SCOPE_STORAGE_KEY);
  } catch { /* stockage navigateur éventuellement désactivé */ }
  try { await setActiveScope(scope); } catch { /* la file locale reste disponible sans Background Sync */ }
}

export async function clearOfflineScope() {
  try { localStorage.removeItem(SCOPE_STORAGE_KEY); } catch { /* stockage navigateur désactivé */ }
  try { await setActiveScope(null); } catch { /* ne bloque pas la déconnexion */ }
}

export async function cacheOfflineUser(user: User) {
  const scope = offlineScopeFor(user);
  if (!scope) return;
  await setOfflineScope(user);
  // Aucun secret d'authentification n'est stocké; le profil sert uniquement à
  // rouvrir l'interface déjà authentifiée sur cet appareil en cas de coupure.
  const cachedUser: User = { ...user, profilePhoto: null };
  const database = await openDb();
  const transaction = database.transaction(CACHE, 'readwrite');
  const done = transactionDone(transaction);
  transaction.objectStore(CACHE).put({ key: `offline-user::${scope}`, value: cachedUser, updatedAt: new Date().toISOString() });
  await done;
  database.close();
}

export async function readOfflineUser(scopeKey: string | null | undefined): Promise<User | null> {
  if (!scopeKey) return null;
  const database = await openDb();
  const transaction = database.transaction(CACHE, 'readonly');
  const done = transactionDone(transaction);
  const row = await requestValue<{ value?: User } | undefined>(transaction.objectStore(CACHE).get(`offline-user::${scopeKey}`));
  await done;
  database.close();
  return row?.value ?? null;
}

function sanitizeStudentList(value: unknown) {
  if (!value || typeof value !== 'object' || !Array.isArray((value as { items?: unknown[] }).items)) return value;
  const source = value as { items: Record<string, unknown>[]; stats?: Record<string, unknown>; term?: string; [key: string]: unknown };
  return {
    items: source.items.map((student) => ({
      id: student.id, matricule: student.matricule, firstName: student.firstName,
      lastName: student.lastName, gender: student.gender, birthDate: student.birthDate,
      classId: student.classId, className: student.className, level: student.level,
      status: student.status, studentType: student.studentType, programId: student.programId,
      programName: student.programName, academicLevel: student.academicLevel,
      enrolledAt: student.enrolledAt,
    })),
    stats: source.stats ? { total: source.stats.total, actifs: source.stats.actifs } : undefined,
    term: source.term,
  };
}

export async function cacheApiValue(path: string, scopeKey: string, value: unknown) {
  if (!cacheablePath(path)) return;
  const database = await openDb();
  const transaction = database.transaction(CACHE, 'readwrite');
  const done = transactionDone(transaction);
  const cached = pathnameOf(path) === '/students' ? sanitizeStudentList(value) : value;
  transaction.objectStore(CACHE).put({ key: cacheKey(path, scopeKey), value: cached, updatedAt: new Date().toISOString() });
  await done;
  database.close();
}

export async function readCachedApiValue<T>(path: string, scopeKey: string): Promise<T | null> {
  if (!cacheablePath(path)) return null;
  const database = await openDb();
  const transaction = database.transaction(CACHE, 'readonly');
  const done = transactionDone(transaction);
  const row = await requestValue<{ value?: T } | undefined>(transaction.objectStore(CACHE).get(cacheKey(path, scopeKey)));
  await done;
  database.close();
  return row?.value ?? null;
}

export async function listOfflineMutations(scopeKey: string): Promise<OfflineMutation[]> {
  const database = await openDb();
  const transaction = database.transaction(OUTBOX, 'readonly');
  const done = transactionDone(transaction);
  const records = await requestValue<OfflineMutation[]>(transaction.objectStore(OUTBOX).getAll());
  await done;
  database.close();
  return records.filter((record) => record.scopeKey === scopeKey).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function listAllOfflineMutations(): Promise<OfflineMutation[]> {
  const database = await openDb();
  const transaction = database.transaction(OUTBOX, 'readonly');
  const done = transactionDone(transaction);
  const records = await requestValue<OfflineMutation[]>(transaction.objectStore(OUTBOX).getAll());
  await done;
  database.close();
  return records.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

function localReference(id: string) {
  return `LOCAL-${id.replace(/[^a-z0-9]/gi, '').slice(-8).toUpperCase()}`;
}

function broadcast(type: string, detail: Record<string, unknown> = {}) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(type, { detail }));
}

async function requestBackgroundSync() {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.ready;
    const syncManager = (registration as ServiceWorkerRegistration & { sync?: { register: (tag: string) => Promise<void> } }).sync;
    await syncManager?.register('sna-offline-mutations');
  } catch { /* Background Sync est optionnel; l'événement online prend le relais. */ }
}

export async function enqueueOfflineMutation({
  path, body, scopeKey, mutationId = randomId(),
}: { path: string; body: Record<string, unknown>; scopeKey: string; mutationId?: string }): Promise<OfflineQueuedResult> {
  const normalizedPath = pathnameOf(path);
  if (!isOfflineQueueablePath(normalizedPath)) throw new Error('Cette opération ne peut pas être mise en file hors ligne.');
  if (!scopeKey) throw new Error('Aucun espace local hors ligne actif. Connectez-vous avant de saisir les données.');
  try { await navigator.storage?.persist?.(); } catch { /* demande de persistance facultative */ }
  const payload = { ...body, clientMutationId: mutationId };
  const timestamp = new Date().toISOString();
  const record: OfflineMutation = {
    id: mutationId, scopeKey, method: 'POST', path: normalizedPath,
    body: payload, createdAt: timestamp, updatedAt: timestamp,
    status: 'pending', attempts: 0, lastError: null,
  };
  const database = await openDb();
  const transaction = database.transaction(OUTBOX, 'readwrite');
  const done = transactionDone(transaction);
  const store = transaction.objectStore(OUTBOX);
  const previous = await requestValue<OfflineMutation | undefined>(store.get(mutationId));
  if (previous && previous.scopeKey !== scopeKey) {
    transaction.abort();
    database.close();
    throw new Error('Cette opération locale appartient à un autre compte.');
  }
  store.put(previous ? { ...previous, body: payload, status: 'pending', lastError: null, updatedAt: timestamp } : record);
  await done;
  database.close();
  broadcast('sna:offline-queue-changed', { scopeKey, id: mutationId, status: 'pending' });
  void requestBackgroundSync();
  if (typeof navigator === 'undefined' || navigator.onLine !== false) void syncOfflineQueue(scopeKey);
  return {
    offlineQueued: true,
    offlineId: mutationId,
    localReference: localReference(mutationId),
    message: 'Enregistré sur cet appareil. La synchronisation vers le serveur démarrera dès que la connexion sera rétablie.',
  };
}

export function isOfflineQueued(value: unknown): value is OfflineQueuedResult {
  return Boolean(value && typeof value === 'object' && (value as OfflineQueuedResult).offlineQueued === true);
}

async function getStudentServerId(scopeKey: string, mutationId: string) {
  const database = await openDb();
  const transaction = database.transaction(CACHE, 'readonly');
  const done = transactionDone(transaction);
  const row = await requestValue<{ value?: string } | undefined>(transaction.objectStore(CACHE).get(`student-map::${scopeKey}::${mutationId}`));
  await done;
  database.close();
  return row?.value ?? null;
}

async function setStudentServerId(scopeKey: string, mutationId: string, studentId: string) {
  const database = await openDb();
  const transaction = database.transaction(CACHE, 'readwrite');
  const done = transactionDone(transaction);
  transaction.objectStore(CACHE).put({ key: `student-map::${scopeKey}::${mutationId}`, value: studentId, updatedAt: new Date().toISOString() });
  await done;
  database.close();
}

async function prepareSyncBody(entry: OfflineMutation) {
  const body = { ...entry.body };
  if (entry.path === '/attendance/mark' && String(body.studentId ?? '').startsWith('offline:')) {
    const mutationId = String(body.studentId).slice('offline:'.length);
    const serverId = await getStudentServerId(entry.scopeKey, mutationId);
    if (!serverId) return null;
    body.studentId = serverId;
  }
  if (entry.path === '/attendance/bulk' && Array.isArray(body.studentIds)) {
    const mapped: string[] = [];
    for (const rawId of body.studentIds) {
      const value = String(rawId);
      if (!value.startsWith('offline:')) { mapped.push(value); continue; }
      const serverId = await getStudentServerId(entry.scopeKey, value.slice('offline:'.length));
      if (!serverId) return null;
      mapped.push(serverId);
    }
    body.studentIds = mapped;
  }
  return body;
}

async function updateMutation(entry: OfflineMutation, changes: Partial<OfflineMutation>) {
  const database = await openDb();
  const transaction = database.transaction(OUTBOX, 'readwrite');
  const done = transactionDone(transaction);
  transaction.objectStore(OUTBOX).put({ ...entry, ...changes, updatedAt: new Date().toISOString() });
  await done;
  database.close();
}

async function deleteMutation(id: string) {
  const database = await openDb();
  const transaction = database.transaction(OUTBOX, 'readwrite');
  const done = transactionDone(transaction);
  transaction.objectStore(OUTBOX).delete(id);
  await done;
  database.close();
}

const syncingScopes = new Set<string>();

export async function syncOfflineQueue(scopeKey: string | null | undefined) {
  if (!scopeKey || (typeof navigator !== 'undefined' && navigator.onLine === false) || syncingScopes.has(scopeKey)) {
    return { synced: 0, pending: scopeKey ? (await listOfflineMutations(scopeKey)).length : 0 };
  }
  syncingScopes.add(scopeKey);
  let synced = 0;
  try {
    // Deux passes permettent de reprendre un pointage qui attend un élève local
    // dont la création se trouvait plus loin dans la file.
    for (let pass = 0; pass < 2; pass += 1) {
      const entries = await listOfflineMutations(scopeKey);
      let progress = false;
      for (const entry of entries) {
        if (entry.status !== 'pending') continue;
        let body: Record<string, unknown> | null;
        try { body = await prepareSyncBody(entry); } catch { body = null; }
        if (!body) continue;
        let response: Response;
        try {
          response = await fetch(`/api${entry.path}`, {
            method: entry.method,
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
        } catch (error) {
          await updateMutation(entry, { attempts: entry.attempts + 1, lastError: String((error as Error)?.message ?? error).slice(0, 240) });
          break;
        }
        const isJson = response.headers.get('content-type')?.includes('application/json');
        const payload = isJson ? await response.json().catch(() => null) : null;
        if (response.ok) {
          if (entry.path === '/students' && entry.body.clientMutationId && payload?.student?.id) {
            await setStudentServerId(entry.scopeKey, String(entry.body.clientMutationId), String(payload.student.id));
          }
          await deleteMutation(entry.id);
          synced += 1;
          progress = true;
          broadcast('sna:offline-synced', { scopeKey, id: entry.id, path: entry.path, payload });
          broadcast('sna:offline-queue-changed', { scopeKey, id: entry.id, status: 'synced' });
          continue;
        }
        const errorMessage = String(payload?.error ?? `HTTP ${response.status}`).slice(0, 240);
        if (response.status === 401 || response.status === 402 || response.status === 403) {
          await updateMutation(entry, { status: 'blocked', attempts: entry.attempts + 1, lastError: errorMessage });
          broadcast('sna:offline-queue-changed', { scopeKey, id: entry.id, status: 'blocked', error: errorMessage });
          break;
        }
        if (response.status === 409) {
          await updateMutation(entry, { status: 'conflict', attempts: entry.attempts + 1, lastError: errorMessage });
          broadcast('sna:offline-queue-changed', { scopeKey, id: entry.id, status: 'conflict', error: errorMessage });
          continue;
        }
        if (response.status >= 500 || response.status === 408 || response.status === 429) {
          await updateMutation(entry, { attempts: entry.attempts + 1, lastError: errorMessage });
          break;
        }
        await updateMutation(entry, { status: 'failed', attempts: entry.attempts + 1, lastError: errorMessage });
        broadcast('sna:offline-queue-changed', { scopeKey, id: entry.id, status: 'failed', error: errorMessage });
      }
      if (!progress) break;
    }
    const remaining = (await listOfflineMutations(scopeKey)).length;
    broadcast('sna:offline-queue-changed', { scopeKey, pending: remaining });
    return { synced, pending: remaining };
  } finally {
    syncingScopes.delete(scopeKey);
  }
}

export async function syncPublicAdmissionQueues() {
  const records = await listAllOfflineMutations();
  const scopes = new Set(records.filter((row) => row.scopeKey.startsWith('public:')).map((row) => row.scopeKey));
  const results = await Promise.all([...scopes].map((scope) => syncOfflineQueue(scope)));
  return results.reduce((result, next) => ({ synced: result.synced + next.synced, pending: result.pending + next.pending }), { synced: 0, pending: 0 });
}

export async function retryOfflineMutation(id: string) {
  const database = await openDb();
  const transaction = database.transaction(OUTBOX, 'readwrite');
  const done = transactionDone(transaction);
  const store = transaction.objectStore(OUTBOX);
  const record = await requestValue<OfflineMutation | undefined>(store.get(id));
  if (record) store.put({ ...record, status: 'pending', lastError: null, updatedAt: new Date().toISOString() });
  await done;
  database.close();
  if (record) broadcast('sna:offline-queue-changed', { scopeKey: record.scopeKey, id, status: 'pending' });
  return record ?? null;
}

export async function removeOfflineMutation(id: string) {
  const record = (await listAllOfflineMutations()).find((entry) => entry.id === id);
  if (!record) return null;
  if (record.path === '/students') {
    const dependent = (await listOfflineMutations(record.scopeKey)).some((entry) => (
      (entry.path === '/attendance/mark' && String(entry.body.studentId ?? '') === `offline:${record.id}`)
      || (entry.path === '/attendance/bulk' && Array.isArray(entry.body.studentIds)
        && entry.body.studentIds.some((studentId) => String(studentId) === `offline:${record.id}`))
    ));
    if (dependent) throw new Error('Ce nouvel élève a des présences en attente. Supprimez d’abord ces pointages.');
  }
  await deleteMutation(id);
  broadcast('sna:offline-queue-changed', { scopeKey: record.scopeKey, id, status: 'removed' });
  return record;
}

export async function overlayOfflineRecords<T>(path: string, scopeKey: string, value: T): Promise<T> {
  const records = await listOfflineMutations(scopeKey);
  const pathname = pathnameOf(path);
  if (pathname === '/students' && value && typeof value === 'object' && Array.isArray((value as { items?: unknown[] }).items)) {
    const result = value as unknown as { items: Record<string, unknown>[]; stats?: Record<string, number>; [key: string]: unknown };
    const params = new URLSearchParams(path.split('?')[1] ?? '');
    const queued = records.filter((row) => row.path === '/students');
    const localStudents = queued.map((row) => {
      const firstName = String(row.body.firstName ?? '');
      const lastName = String(row.body.lastName ?? '');
      const studentType = String(row.body.studentType ?? 'eleve');
      const classId = row.body.classId ? String(row.body.classId) : null;
      const programId = row.body.programId ? String(row.body.programId) : null;
      return {
        id: `offline:${row.id}`, matricule: localReference(row.id), firstName, lastName,
        gender: row.body.gender ?? 'F', birthDate: row.body.birthDate ?? null,
        classId, className: row.body.className ?? 'À synchroniser', level: null,
        guardianName: row.body.guardianName ?? null, guardianPhone: row.body.guardianPhone ?? null,
        status: row.body.status ?? 'actif', studentType, programId,
        programName: row.body.programName ?? null, academicLevel: row.body.academicLevel ?? null,
        enrolledAt: row.createdAt.slice(0, 10), notes: row.body.notes ?? null,
        average: null, paidTotal: 0, offlinePending: true, offlineStatus: row.status,
      };
    }).filter((student) => {
      const search = String(params.get('search') ?? '').trim().toLowerCase();
      if (search && !`${student.firstName} ${student.lastName} ${student.matricule} ${student.guardianName ?? ''}`.toLowerCase().includes(search)) return false;
      if (params.get('classId') && student.classId !== params.get('classId')) return false;
      if (params.get('status') && student.status !== params.get('status')) return false;
      if (params.get('type') && student.studentType !== params.get('type')) return false;
      if (params.get('programId') && student.programId !== params.get('programId')) return false;
      return true;
    });
    const ids = new Set(result.items.map((item) => String(item.id)));
    const newItems = localStudents.filter((student) => !ids.has(String(student.id)));
    const stats = result.stats ? {
      ...result.stats,
      total: (Number(result.stats.total) || 0) + newItems.length,
      actifs: (Number(result.stats.actifs) || 0) + newItems.filter((student) => student.status === 'actif').length,
    } : result.stats;
    return { ...result, items: [...newItems, ...result.items], stats } as T;
  }

  if (pathname === '/meta' && value && typeof value === 'object' && Array.isArray((value as { students?: unknown[] }).students)) {
    const result = value as unknown as { students: Record<string, unknown>[]; classes?: Record<string, unknown>[]; [key: string]: unknown };
    const localStudents = records.filter((row) => row.path === '/students').map((row) => {
      const id = `offline:${row.id}`;
      const classId = row.body.classId ? String(row.body.classId) : null;
      const className = result.classes?.find((classroom) => String(classroom.id) === classId)?.name ?? null;
      return {
        id, name: `${String(row.body.firstName ?? '')} ${String(row.body.lastName ?? '')}`.trim(),
        matricule: localReference(row.id), classId, className,
        status: row.body.status ?? 'actif', studentType: row.body.studentType ?? 'eleve',
        programId: row.body.programId ?? null, programName: row.body.programName ?? null,
        academicLevel: row.body.academicLevel ?? null, offlinePending: true, offlineStatus: row.status,
      };
    });
    const existing = new Set(result.students.map((student) => String(student.id)));
    return { ...result, students: [...localStudents.filter((student) => !existing.has(student.id)), ...result.students] } as T;
  }

  const dossierPath = pathname.match(/^\/public\/admissions\/([^/]+)$/);
  if (dossierPath && value && typeof value === 'object' && (value as { dossier?: unknown }).dossier
      && typeof (value as { dossier?: unknown }).dossier === 'object') {
    const targetPath = `/public/admissions/${dossierPath[1]}/documents`;
    const queuedDocuments: Record<string, unknown>[] = [];
    for (const entry of records.filter((row) => row.path === targetPath)) {
      const documents = Array.isArray(entry.body.documents) ? entry.body.documents : [];
      documents.forEach((rawDocument, index) => {
        if (!rawDocument || typeof rawDocument !== 'object') return;
        const document = rawDocument as Record<string, unknown>;
        const data = String(document.data ?? '');
        const mime = data.startsWith('data:') ? data.slice(5, data.indexOf(';')) : 'application/octet-stream';
        const encoded = data.slice(data.indexOf(',') + 1);
        queuedDocuments.push({
          id: `offline-doc:${entry.id}:${index}`, kind: document.kind ?? 'autre',
          label: document.label ?? document.fileName ?? 'Document en attente',
          fileName: document.fileName ?? 'document', mime,
          size: Math.round((encoded.length * 3) / 4), createdAt: entry.createdAt,
          offlinePending: true, offlineStatus: entry.status,
        });
      });
    }
    const result = value as unknown as { dossier: Record<string, unknown>; [key: string]: unknown };
    const existingDocuments = Array.isArray(result.dossier.documents) ? result.dossier.documents as Record<string, unknown>[] : [];
    const existingIds = new Set(existingDocuments.map((document) => String(document.id)));
    return {
      ...result,
      dossier: {
        ...result.dossier,
        documents: [...existingDocuments, ...queuedDocuments.filter((document) => !existingIds.has(String(document.id)))],
        offlinePending: queuedDocuments.length > 0,
      },
    } as T;
  }

  if (pathname === '/attendance' && value && typeof value === 'object' && Array.isArray((value as { items?: unknown[] }).items)) {
    const result = value as unknown as { items: Record<string, unknown>[]; stats?: Record<string, unknown>; [key: string]: unknown };
    const params = new URLSearchParams(path.split('?')[1] ?? '');
    const date = params.get('date') ?? new Date().toISOString().slice(0, 10);
    const wantedSession = params.get('session');
    const localStudentRows = records.filter((row) => row.path === '/students');
    const localStudents = new Map(localStudentRows.map((row) => [`offline:${row.id}`, row]));
    let meta: { students?: Record<string, unknown>[] } | null = null;
    try { meta = await readCachedApiValue('/meta', scopeKey); } catch { /* roster cache optional */ }
    const serverStudents = new Map((meta?.students ?? []).map((student) => [String(student.id), student]));
    const pending: Record<string, unknown>[] = [];
    for (const entry of records) {
      const items: { studentId: string; status: unknown; note?: unknown }[] = [];
      if (entry.path === '/attendance/mark') {
        items.push({ studentId: String(entry.body.studentId ?? ''), status: entry.body.status, note: entry.body.note });
      } else if (entry.path === '/attendance/bulk' && Array.isArray(entry.body.studentIds)) {
        for (const studentId of entry.body.studentIds) items.push({ studentId: String(studentId), status: entry.body.status });
      } else continue;
      if (String(entry.body.date ?? '') !== date) continue;
      const session = String(entry.body.session ?? 'Journée');
      if (wantedSession && session !== wantedSession) continue;
      for (const item of items) {
        const student = localStudents.get(item.studentId);
        const studentMeta = serverStudents.get(item.studentId);
        const first = String(student?.body.firstName ?? '');
        const last = String(student?.body.lastName ?? '');
        pending.push({
          id: `offline-attendance:${entry.id}:${item.studentId}`,
          studentId: item.studentId,
          date, session, status: item.status, note: item.note ?? null,
          classId: student?.body.classId ?? studentMeta?.classId ?? null,
          programId: student?.body.programId ?? studentMeta?.programId ?? null,
          firstName: student ? first : null, lastName: student ? last : null,
          studentName: student ? `${first} ${last}`.trim() : studentMeta?.name ?? 'Élève',
          matricule: student ? localReference(student.id) : studentMeta?.matricule ?? '',
          className: studentMeta?.className ?? null, programName: studentMeta?.programName ?? null,
          createdAt: entry.createdAt, offlinePending: true, offlineStatus: entry.status,
        });
      }
    }
    const byNaturalKey = new Map<string, Record<string, unknown>>();
    for (const item of result.items) {
      const key = `${item.studentId}:${item.date}:${String(item.session ?? 'Journée')}`;
      byNaturalKey.set(key, item);
    }
    for (const item of pending) {
      const key = `${item.studentId}:${item.date}:${String(item.session ?? 'Journée')}`;
      byNaturalKey.set(key, { ...byNaturalKey.get(key), ...item });
    }
    return { ...result, items: [...byNaturalKey.values()] } as T;
  }
  return value;
}

if (typeof navigator !== 'undefined' && navigator.serviceWorker) {
  navigator.serviceWorker.addEventListener('message', (event: MessageEvent) => {
    if (event.data?.type === 'sna:offline-synced') broadcast('sna:offline-synced', event.data.detail ?? {});
    if (event.data?.type === 'sna:offline-queue-changed') broadcast('sna:offline-queue-changed', event.data.detail ?? {});
  });
}
