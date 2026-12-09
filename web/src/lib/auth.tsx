import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { get, post, onUnauthorized } from './api';
import type { User } from './types';

/** Résultat de la première étape de connexion : soit la session est ouverte,
 *  soit le compte est protégé par la double authentification (ticket 5 min). */
export type LoginOutcome =
  | { mfaRequired: false; user: User }
  | { mfaRequired: true; ticket: string; email: string };

interface AuthState {
  user: User | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<LoginOutcome>;
  /** Deuxième étape : ticket + code TOTP (ou code de secours). */
  loginMfa: (ticket: string, code: string) => Promise<User>;
  logout: () => Promise<void>;
  setUser: (user: User | null) => void;
  refresh: () => Promise<User | null>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children, initialUser = null }: { children: ReactNode; initialUser?: User | null }) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<User | null>(initialUser);
  const [loading, setLoading] = useState(!initialUser);

  useEffect(() => {
    let active = true;
    get<{ user: User }>('/auth/me')
      .then((data) => { if (active) setUser(data.user); })
      .catch(() => { if (active) setUser(null); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const unsubscribe = onUnauthorized(() => {
      setUser(null);
      queryClient.clear();
    });
    return () => { unsubscribe(); };
  }, [queryClient]);

  const login = useCallback(async (email: string, password: string): Promise<LoginOutcome> => {
    const data = await post<{ user?: User; mfaRequired?: boolean; ticket?: string; email?: string }>(
      '/auth/login', { email, password },
    );
    if (data.mfaRequired && data.ticket) {
      return { mfaRequired: true, ticket: data.ticket, email: data.email ?? email };
    }
    if (!data.user) throw new Error('Réponse de connexion inattendue.');
    queryClient.clear();
    setUser(data.user);
    return { mfaRequired: false, user: data.user };
  }, [queryClient]);

  const loginMfa = useCallback(async (ticket: string, code: string) => {
    const data = await post<{ user: User }>('/auth/mfa/verify', { ticket, code });
    queryClient.clear();
    setUser(data.user);
    return data.user;
  }, [queryClient]);

  const logout = useCallback(async () => {
    try {
      await post('/auth/logout');
    } finally {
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
    () => ({ user, loading, login, loginMfa, logout, setUser, refresh }),
    [user, loading, login, loginMfa, logout, refresh],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth doit être utilisé dans AuthProvider');
  return ctx;
}
