import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { Dispatch, ReactNode, SetStateAction } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { get, post, onUnauthorized, setUnauthorizedConfirmer } from './api';
import { cacheOfflineUser, clearOfflineScope, currentOfflineScope, readOfflineUser } from './offline';
import type { User } from './types';

/** Une connexion ne s'ouvre qu'après le code e-mail; TOTP reste une étape supplémentaire facultative. */
export type LoginOutcome =
  | { mfaRequired: false; user: User }
  | { mfaRequired: true; stage: 'email' | 'totp'; ticket: string; emailHint: string };

interface AuthState {
  user: User | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<LoginOutcome>;
  /** Vérifie le code e-mail obligatoire envoyé après le mot de passe. */
  loginEmailCode: (ticket: string, code: string) => Promise<LoginOutcome>;
  /** Étape TOTP supplémentaire si l'utilisateur l'a activée. */
  loginMfa: (ticket: string, code: string) => Promise<User>;
  logout: () => Promise<void>;
  setUser: Dispatch<SetStateAction<User | null>>;
  refresh: () => Promise<User | null>;
}

const AuthContext = createContext<AuthState | null>(null);
const REQUIRE_CREDENTIALS_KEY = 'sna.requireCredentialsOnNextVisit';
let preserveAuthOnNextPageHide = false;

function requiresFreshCredentials() {
  try { return localStorage.getItem(REQUIRE_CREDENTIALS_KEY) === '1'; } catch { return false; }
}

function requireFreshCredentials() {
  try { localStorage.setItem(REQUIRE_CREDENTIALS_KEY, '1'); } catch { /* stockage navigateur indisponible */ }
}

function clearFreshCredentialsRequirement() {
  try { localStorage.removeItem(REQUIRE_CREDENTIALS_KEY); } catch { /* stockage navigateur indisponible */ }
}

/** Garde la session pendant une navigation complète initiée par un flux de l’application. */
export function preserveAuthForNextPageExit() {
  preserveAuthOnNextPageHide = true;
}

/** Autorise la session créée par un fournisseur d’authentification externe. */
export function beginExternalAuthentication() {
  clearFreshCredentialsRequirement();
}

export function AuthProvider({ children, initialUser = null }: { children: ReactNode; initialUser?: User | null }) {
  const queryClient = useQueryClient();
  const [user, setUserState] = useState<User | null>(initialUser);
  const [loading, setLoading] = useState(!initialUser);
  const setUser = useCallback<Dispatch<SetStateAction<User | null>>>((next) => {
    if (typeof next === 'function') {
      setUserState((current) => {
        const resolved = next(current);
        if (resolved) clearFreshCredentialsRequirement();
        return resolved;
      });
      return;
    }
    if (next) clearFreshCredentialsRequirement();
    setUserState(next);
  }, []);

  // Une fermeture de page force une nouvelle saisie des identifiants à la
  // prochaine visite. Cette règle passe avant la reprise hors ligne pour ne
  // jamais rouvrir un espace protégé à partir du seul profil mis en cache.
  useEffect(() => {
    let active = true;
    const load = async (attempt = 0) => {
      try {
        if (requiresFreshCredentials()) {
          await clearOfflineScope();
          if (active) {
            queryClient.clear();
            setUser(null);
          }
          return;
        }
        const data = await get<{ user: User }>('/auth/me');
        if (active) setUser(data.user);
      } catch (error) {
        const status = (error as { status?: number }).status;
        const transient = status === undefined || status >= 500 || status === 429;
        if (transient && typeof navigator !== 'undefined' && navigator.onLine !== false && attempt < 2) {
          await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
          if (active) return load(attempt + 1);
          return;
        }
        if (status === 401 || status === 403) {
          await clearOfflineScope();
          if (active) setUser(null);
        } else {
          const cached = await readOfflineUser(currentOfflineScope()).catch(() => null);
          if (active) setUser(cached);
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => { active = false; };
  }, [queryClient, setUser]);

  useEffect(() => {
    if (user) void cacheOfflineUser(user).catch(() => null);
  }, [user]);

  useEffect(() => {
    if (!user) return;
    const onPageHide = () => {
      if (preserveAuthOnNextPageHide) {
        preserveAuthOnNextPageHide = false;
        return;
      }
      requireFreshCredentials();
      void clearOfflineScope();
      try {
        // Keepalive envoie la révocation même pendant la fermeture de l’onglet.
        void fetch('/api/auth/logout', {
          method: 'POST', credentials: 'same-origin', cache: 'no-store', keepalive: true,
        }).catch(() => undefined);
      } catch { /* la fermeture de page ne doit jamais être bloquée */ }
    };
    const onPageShow = (event: PageTransitionEvent) => {
      // Une page restaurée depuis le cache arrière/avant peut encore afficher
      // l’ancien espace. Recharge pour appliquer l’obligation de reconnexion.
      if (event.persisted) window.location.reload();
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, [user]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== REQUIRE_CREDENTIALS_KEY || event.newValue !== '1') return;
      void clearOfflineScope();
      queryClient.clear();
      setUser(null);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [queryClient, setUser]);

  // Un appel qui renvoie 401 est d'abord confirmé : si `/auth/me` répond encore,
  // la session est vivante (instance serverless fraîchement démarrée) et
  // l'utilisateur n'est pas déconnecté. On mémorise son adresse pour préremplir
  // l'écran de connexion si la session est réellement terminée.
  useEffect(() => {
    setUnauthorizedConfirmer(async () => {
      // Appel direct (hors intercepteur) : la confirmation ne peut pas se
      // rappeler elle-même.
      try {
        const res = await fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' });
        // 5xx : incident serveur, pas une session terminée → on ne déconnecte pas.
        if (res.status >= 500) return true;
        if (!res.ok) return false;
        const data = (await res.json()) as { user: User };
        if (!data?.user) return false;
        setUser(data.user);
        return true;
      } catch {
        // Réseau coupé (mobile instable) : impossible de conclure. On préfère
        // laisser la session en place plutôt que d'éjecter l'utilisateur — une
        // déconnexion surprise ne doit jamais venir d'un simple incident réseau.
        return true;
      }
    });
    return () => setUnauthorizedConfirmer(null);
  }, []);

  useEffect(() => {
    const unsubscribe = onUnauthorized(() => {
      setUser((current) => {
        if (current?.email) {
          try {
            localStorage.setItem('sna.lastEmail', current.email);
            // Sert à expliquer la déconnexion sur l'écran de connexion.
            sessionStorage.setItem('sna.sessionExpired', '1');
          } catch { /* stockage indisponible */ }
        }
        void clearOfflineScope();
        return null;
      });
      queryClient.clear();
    });
    return () => { unsubscribe(); };
  }, [queryClient]);

  const login = useCallback(async (email: string, password: string): Promise<LoginOutcome> => {
    const data = await post<{
      user?: User; mfaRequired?: boolean; emailCodeRequired?: boolean;
      ticket?: string; emailHint?: string; email?: string;
    }>('/auth/login', { email, password });
    if (data.emailCodeRequired && data.ticket) {
      return { mfaRequired: true, stage: 'email', ticket: data.ticket, emailHint: data.emailHint ?? 'votre adresse e-mail' };
    }
    if (data.mfaRequired && data.ticket) {
      return { mfaRequired: true, stage: 'totp', ticket: data.ticket, emailHint: data.emailHint ?? data.email ?? email };
    }
    if (!data.user) throw new Error('Réponse de connexion inattendue.');
    queryClient.clear();
    try { localStorage.setItem('sna.lastEmail', data.user.email); } catch { /* stockage indisponible */ }
    await cacheOfflineUser(data.user).catch(() => null);
    setUser(data.user);
    return { mfaRequired: false, user: data.user };
  }, [queryClient]);

  const loginEmailCode = useCallback(async (ticket: string, code: string): Promise<LoginOutcome> => {
    const data = await post<{
      user?: User; mfaRequired?: boolean; ticket?: string; emailHint?: string;
    }>('/auth/email-code/verify', { ticket, code });
    if (data.mfaRequired && data.ticket) {
      return { mfaRequired: true, stage: 'totp', ticket: data.ticket, emailHint: data.emailHint ?? '' };
    }
    if (!data.user) throw new Error('Réponse de vérification inattendue.');
    queryClient.clear();
    try { localStorage.setItem('sna.lastEmail', data.user.email); } catch { /* stockage indisponible */ }
    await cacheOfflineUser(data.user).catch(() => null);
    setUser(data.user);
    return { mfaRequired: false, user: data.user };
  }, [queryClient]);

  const loginMfa = useCallback(async (ticket: string, code: string) => {
    const data = await post<{ user: User }>('/auth/mfa/verify', { ticket, code });
    queryClient.clear();
    await cacheOfflineUser(data.user).catch(() => null);
    setUser(data.user);
    return data.user;
  }, [queryClient]);

  const logout = useCallback(async () => {
    requireFreshCredentials();
    try {
      await post('/auth/logout');
    } finally {
      await clearOfflineScope();
      queryClient.clear();
      setUser(null);
    }
  }, [queryClient]);

  const refresh = useCallback(async () => {
    try {
      const data = await get<{ user: User }>('/auth/me');
      setUser(data.user);
      return data.user;
    } catch {
      return null;
    }
  }, []);

  const value = useMemo(
    () => ({ user, loading, login, loginEmailCode, loginMfa, logout, setUser, refresh }),
    [user, loading, login, loginEmailCode, loginMfa, logout, refresh],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth doit être utilisé dans AuthProvider');
  return ctx;
}
