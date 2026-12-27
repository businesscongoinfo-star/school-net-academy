import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { Dispatch, ReactNode, SetStateAction } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { get, post, onUnauthorized, setUnauthorizedConfirmer } from './api';
import { cacheOfflineUser, clearOfflineScope, currentOfflineScope, readOfflineUser } from './offline';
import type { User } from './types';
import { disablePush } from './push';

/** Le mot de passe ouvre la session; seul le TOTP configuré par l'utilisateur ajoute une étape. */
export type LoginOutcome =
  | { mfaRequired: false; user: User }
  | { mfaRequired: true; stage: 'totp'; ticket: string; emailHint: string }
  | { pendingApproval: true; email: string; schoolName: string; requestedRole: string; message: string };

interface AuthState {
  user: User | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<LoginOutcome>;
  /** Termine une confirmation e-mail d'inscription déjà en attente; pas utilisée pour une nouvelle connexion. */
  loginEmailCode: (ticket: string, code: string) => Promise<LoginOutcome>;
  /** Étape TOTP supplémentaire si l'utilisateur l'a activée. */
  loginMfa: (ticket: string, code: string) => Promise<User>;
  logout: () => Promise<void>;
  setUser: Dispatch<SetStateAction<User | null>>;
  refresh: () => Promise<User | null>;
}

const AuthContext = createContext<AuthState | null>(null);
const REQUIRE_CREDENTIALS_KEY = 'sna.requireCredentialsOnNextVisit';
const AUTHENTICATED_TAB_KEY = 'sna.authenticatedTab';
const PRESERVE_NEXT_NAVIGATION_KEY = 'sna.preserveAuthOnNextNavigation';
let pendingExitLogout: Promise<boolean> | null = null;

function requiresFreshCredentials() {
  try { return localStorage.getItem(REQUIRE_CREDENTIALS_KEY) === '1'; } catch { return false; }
}

function hasAuthenticatedTabMarker() {
  try { return sessionStorage.getItem(AUTHENTICATED_TAB_KEY) === '1'; } catch { return false; }
}

function markAuthenticatedTab() {
  try { sessionStorage.setItem(AUTHENTICATED_TAB_KEY, '1'); } catch { /* stockage navigateur indisponible */ }
}

function clearAuthenticatedTabMarker() {
  try { sessionStorage.removeItem(AUTHENTICATED_TAB_KEY); } catch { /* stockage navigateur indisponible */ }
}

function requireFreshCredentials() {
  try { localStorage.setItem(REQUIRE_CREDENTIALS_KEY, '1'); } catch { /* stockage navigateur indisponible */ }
}

function clearFreshCredentialsRequirement() {
  try { localStorage.removeItem(REQUIRE_CREDENTIALS_KEY); } catch { /* stockage navigateur indisponible */ }
}

function preserveExpectedNavigation() {
  try { return sessionStorage.getItem(PRESERVE_NEXT_NAVIGATION_KEY) === '1'; } catch { return false; }
}

function consumeExpectedNavigation() {
  const preserve = preserveExpectedNavigation();
  try { sessionStorage.removeItem(PRESERVE_NEXT_NAVIGATION_KEY); } catch { /* stockage navigateur indisponible */ }
  return preserve;
}

function isFullPageReload() {
  try {
    const entry = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    if (entry) return entry.type === 'reload';
    return (performance as Performance & { navigation?: { type: number } }).navigation?.type === 1;
  } catch { return false; }
}

function logoutPreviousPageSession() {
  if (!pendingExitLogout) {
    pendingExitLogout = post('/auth/logout').then(() => true).catch(() => false)
      .finally(() => { pendingExitLogout = null; });
  }
  return pendingExitLogout;
}

/** Préserve l’accès lors d’une redirection complète attendue (paiement, support…). */
export function preserveAuthForNextNavigation() {
  try { sessionStorage.setItem(PRESERVE_NEXT_NAVIGATION_KEY, '1'); } catch { /* stockage navigateur indisponible */ }
}

export function AuthProvider({ children, initialUser = null }: { children: ReactNode; initialUser?: User | null }) {
  const queryClient = useQueryClient();
  const [user, setUserState] = useState<User | null>(initialUser);
  const [loading, setLoading] = useState(!initialUser);
  const setUser = useCallback<Dispatch<SetStateAction<User | null>>>((next) => {
    if (typeof next === 'function') {
      setUserState((current) => {
        const resolved = next(current);
        if (resolved) {
          clearFreshCredentialsRequirement();
          markAuthenticatedTab();
        } else {
          clearAuthenticatedTabMarker();
        }
        return resolved;
      });
      return;
    }
    if (next) {
      clearFreshCredentialsRequirement();
      markAuthenticatedTab();
    } else {
      clearAuthenticatedTabMarker();
    }
    setUserState(next);
  }, []);

  // À la fermeture d’un onglet, le prochain onglet demande les identifiants.
  // Un rechargement du même onglet conserve sa session grâce à sessionStorage.
  // Dans les deux cas, un espace fermé ne peut pas être repris depuis le cache hors ligne.
  useEffect(() => {
    let active = true;
    const load = async (attempt = 0) => {
      try {
        const reloadingAuthenticatedTab = isFullPageReload() && hasAuthenticatedTabMarker();
        const expectedNavigation = consumeExpectedNavigation();
        if (reloadingAuthenticatedTab) {
          // pagehide survient aussi pendant un reload: annuler seulement ce
          // marqueur, sans déconnexion ni révocation de la session.
          clearFreshCredentialsRequirement();
        } else if (expectedNavigation) {
          clearFreshCredentialsRequirement();
        } else if (hasAuthenticatedTabMarker()) {
          // Une navigation complète non prévue quitte l’application; la session
          // sera révoquée avant que le nouvel écran puisse la restaurer.
          requireFreshCredentials();
          clearAuthenticatedTabMarker();
        }
        if (requiresFreshCredentials()) {
          // Nouvel onglet après fermeture ou navigation de sortie: le cookie ne
          // suffit pas à reprendre la session, même s’il existe encore.
          const revoked = await logoutPreviousPageSession();
          await clearOfflineScope();
          if (revoked) clearFreshCredentialsRequirement();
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
      // Le marqueur persistant survit à la fermeture; sessionStorage prouve
      // qu’un nouveau document est seulement un reload du même onglet.
      requireFreshCredentials();
      markAuthenticatedTab();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      if (consumeExpectedNavigation()) {
        // Retour attendu d’un fournisseur de paiement ou d’authentification.
        clearFreshCredentialsRequirement();
        return;
      }
      // Reprise d’une page mise en cache après une sortie réelle.
      requireFreshCredentials();
      clearAuthenticatedTabMarker();
      void logoutPreviousPageSession()
        .then(async (revoked) => {
          await clearOfflineScope();
          if (revoked) clearFreshCredentialsRequirement();
          queryClient.clear();
          setUser(null);
        })
        .catch(() => undefined)
        .finally(() => window.location.reload());
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, [user]);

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
      user?: User; mfaRequired?: boolean; ticket?: string; emailHint?: string; email?: string;
    }>('/auth/login', { email, password });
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
      joinPending?: boolean; email?: string; schoolName?: string; requestedRole?: string; message?: string;
    }>('/auth/email-code/verify', { ticket, code });
    if (data.joinPending) {
      return {
        pendingApproval: true,
        email: data.email ?? '',
        schoolName: data.schoolName ?? '',
        requestedRole: data.requestedRole ?? '',
        message: data.message ?? 'Votre demande est en attente de validation par la direction.',
      };
    }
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
      // Un appareil partagé ne doit plus recevoir les alertes du compte qui se déconnecte.
      await Promise.race([disablePush(), new Promise((resolve) => setTimeout(resolve, 1500))]);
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
