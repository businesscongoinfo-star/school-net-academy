import {
  cacheApiValue, enqueueOfflineMutation, isOfflineQueueablePath,
  newClientMutationId, offlineScopeForPath, overlayOfflineRecords, readCachedApiValue,
} from './offline';

export class ApiError extends Error {
  status: number;
  details?: unknown;
  /** Code métier renvoyé par l'API (ex. COMPTE_INCONNU, ABONNEMENT_REQUIS). */
  code?: string | null;

  constructor(message: string, status: number, details?: unknown, code?: string | null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
    this.code = code ?? null;
  }
}

type Options = {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT';
  body?: unknown;
  signal?: AbortSignal;
};

const listeners = new Set<(status: number) => void>();

export function onUnauthorized(listener: (status: number) => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Mur d'abonnement (402 `ABONNEMENT_REQUIS`).
 *
 * Quand l'essai est terminé ou le compte suspendu, toutes les routes métier
 * répondent 402. Sans traitement, l'utilisateur ne voyait que des messages
 * d'erreur répétés, sans jamais trouver l'écran qui permet de payer et de
 * rouvrir son espace. On prévient donc la coquille de l'application, qui
 * redirige une seule fois vers l'abonnement.
 */
const paywallListeners = new Set<() => void>();
let paywallNotifiedAt = 0;

export function onPaymentRequired(listener: () => void) {
  paywallListeners.add(listener);
  return () => paywallListeners.delete(listener);
}

function notifyPaymentRequired() {
  // Une page déclenche plusieurs requêtes : une seule redirection suffit.
  if (Date.now() - paywallNotifiedAt < 2000) return;
  paywallNotifiedAt = Date.now();
  paywallListeners.forEach((listener) => listener());
}

/**
 * Vérification avant déconnexion : un 401 isolé (instance serverless qui n'a pas
 * encore rechargé l'instantané, redémarrage à froid) ne doit pas éjecter
 * l'utilisateur. La session est confirmée par un appel à `/auth/me` ; on ne
 * déconnecte que si ce contrôle échoue aussi.
 */
type Confirmer = () => Promise<boolean>;
let confirmSession: Confirmer | null = null;
let confirming: Promise<boolean> | null = null;

export function setUnauthorizedConfirmer(fn: Confirmer | null) {
  confirmSession = fn;
}

/**
 * Routes où un 401 est une réponse métier (mauvais identifiants) — et
 * `/auth/me`, qui sert justement à confirmer la session : le confirmer
 * lui-même boucherait sur lui-même.
 */
const AUTH_ENDPOINTS = ['/auth/login', '/auth/mfa', '/auth/email-code', '/auth/forgot', '/auth/reset', '/auth/me'];

async function sessionAlive(path: string): Promise<boolean> {
  if (AUTH_ENDPOINTS.some((prefix) => path.startsWith(prefix))) return false;
  if (!confirmSession) return false;
  if (!confirming) {
    confirming = confirmSession().catch(() => false).finally(() => { confirming = null; });
  }
  return confirming;
}

/**
 * Signale au serveur (en GET, donc toujours disponible) une réponse anormale :
 * cela permet de diagnostiquer un incident sans accès aux outils du navigateur.
 */
function reportFailure(method: string, path: string, status: number, detail: string) {
  try {
    const params = new URLSearchParams({
      path, method, status: String(status), detail: detail.slice(0, 300),
    });
    fetch(`/api/diagnostics/report?${params.toString()}`, { cache: 'no-store', keepalive: true })
      .catch(() => undefined);
  } catch { /* le diagnostic ne doit jamais casser l'application */ }
}

export async function api<T>(path: string, options: Options = {}): Promise<T> {
  const { method = 'GET', body, signal } = options;
  const scopeKey = offlineScopeForPath(path);
  const cachePath = path;
  const queueable = method === 'POST' && isOfflineQueueablePath(path);
  const originalBody = body && typeof body === 'object' && !Array.isArray(body)
    ? body as Record<string, unknown> : null;
  const mutationId = queueable
    ? String(originalBody?.clientMutationId ?? newClientMutationId()) : null;
  const requestBody = queueable && originalBody
    ? { ...originalBody, clientMutationId: mutationId } : body;
  const hasLocalAttendanceDependency = Boolean(originalBody && (
    (path.startsWith('/attendance/mark') && String(originalBody.studentId ?? '').startsWith('offline:'))
    || (path.startsWith('/attendance/bulk') && Array.isArray(originalBody.studentIds)
      && originalBody.studentIds.some((studentId) => String(studentId).startsWith('offline:')))
  ));
  if (queueable && scopeKey && originalBody && (hasLocalAttendanceDependency
    || (typeof navigator !== 'undefined' && navigator.onLine === false))) {
    return await enqueueOfflineMutation({ path, body: requestBody as Record<string, unknown>, scopeKey, mutationId: mutationId! }) as T;
  }
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      signal,
      credentials: 'same-origin',
      headers: requestBody ? { 'Content-Type': 'application/json' } : undefined,
      body: requestBody ? JSON.stringify(requestBody) : undefined,
    });
  } catch (error) {
    if (queueable && scopeKey && requestBody && typeof requestBody === 'object') {
      return await enqueueOfflineMutation({
        path, body: requestBody as Record<string, unknown>, scopeKey, mutationId: mutationId!,
      }) as T;
    }
    if (method === 'GET' && scopeKey) {
      try {
        const cached = await readCachedApiValue<T>(cachePath, scopeKey);
        if (cached !== null) return await overlayOfflineRecords(cachePath, scopeKey, cached);
      } catch { /* cache non disponible : laisser l'erreur réseau remonter */ }
    }
    throw error;
  }

  const isJson = res.headers.get('content-type')?.includes('application/json');
  const payload = isJson ? await res.json().catch(() => null) : null;

  if (!res.ok) {
    if (queueable && [408, 502, 503, 504].includes(res.status) && scopeKey && requestBody && typeof requestBody === 'object') {
      const queued = await enqueueOfflineMutation({
        path, body: requestBody as Record<string, unknown>, scopeKey, mutationId: mutationId!,
      });
      return queued as T;
    }
    if (res.status === 401) {
      const alive = await sessionAlive(path);
      if (!alive) listeners.forEach((l) => l(401));
    }
    if (res.status === 402 && (payload as { code?: string } | null)?.code === 'ABONNEMENT_REQUIS') {
      notifyPaymentRequired();
    }
    const serverError = (payload as { error?: string } | null)?.error;
    if (!isJson) {
      const snippet = await res.clone().text().catch(() => '');
      reportFailure(method, path, res.status, snippet.slice(0, 200));
    }
    const message = serverError
      ?? (isJson
        ? 'Une erreur est survenue.'
        : `Réponse inattendue du serveur (${res.status}). Réessayez dans un instant.`);
    throw new ApiError(
      message,
      res.status,
      (payload as { details?: unknown } | null)?.details,
      (payload as { code?: string | null } | null)?.code ?? null,
    );
  }
  if (method === 'GET' && scopeKey) {
    try { await cacheApiValue(cachePath, scopeKey, payload); } catch { /* cache best effort */ }
    try { return await overlayOfflineRecords(cachePath, scopeKey, payload as T); } catch { /* sortie réseau intacte */ }
  }
  return payload as T;
}

export const get = <T>(path: string) => api<T>(path);
export const post = <T>(path: string, body?: unknown) => api<T>(path, { method: 'POST', body });
export const patch = <T>(path: string, body?: unknown) => api<T>(path, { method: 'PATCH', body });
export const put = <T>(path: string, body?: unknown) => api<T>(path, { method: 'PUT', body });
export const del = <T>(path: string, body?: unknown) => api<T>(path, { method: 'DELETE', body });

export function qs(params: Record<string, string | number | null | undefined>) {
  const search = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  });
  const str = search.toString();
  return str ? `?${str}` : '';
}
