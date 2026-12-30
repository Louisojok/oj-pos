import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AppUser } from '../../shared/types';
import { ApiError, apiFetch } from './api';
import { clearSession, loadSession, saveSession, type StoredSession } from './authStore';

interface AuthContextValue {
  user: AppUser | null;
  session: StoredSession | null;
  loading: boolean;
  online: boolean;
  login: (email: string, password: string) => Promise<AppUser>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
  hasPerm: (permission: string) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function hasPermission(user: AppUser | null | undefined, permission: string): boolean {
  if (!user) return false;
  if (user.role_key === 'owner') return true;
  return Array.isArray(user.permissions) && user.permissions.includes(permission);
}

export function hasAnyPermission(user: AppUser | null | undefined, permissions: string[]): boolean {
  return permissions.some((p) => hasPermission(user, p));
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<StoredSession | null>(() => loadSession());
  const [loading, setLoading] = useState(true);
  const [online, setOnline] = useState<boolean>(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  const validating = useRef(false);

  const dropSession = useCallback(() => {
    clearSession();
    setSession(null);
  }, []);

  // Listen to 401 responses from any API call. Offline use is never interrupted.
  useEffect(() => {
    const onUnauthorized = () => {
      if (navigator.onLine) dropSession();
    };
    window.addEventListener('oj:unauthorized', onUnauthorized as EventListener);
    return () => window.removeEventListener('oj:unauthorized', onUnauthorized as EventListener);
  }, [dropSession]);

  const validate = useCallback(async () => {
    const current = loadSession();
    if (!current) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    if (validating.current) return;
    validating.current = true;
    try {
      const res = await apiFetch<{ user: AppUser }>('/api/auth/me', { timeoutMs: 15_000 });
      const next = { ...current, user: res.user };
      saveSession(next);
      setSession(next);
    } catch (err) {
      // 401 is handled by the unauthorized event. Network errors leave the offline session in place.
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        clearSession();
        setSession(null);
      }
    } finally {
      validating.current = false;
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      validate().finally(() => setLoading(false));
    }, 50);
    return () => clearTimeout(t);
  }, [validate]);

  useEffect(() => {
    const handleOnline = () => {
      setOnline(true);
      void validate();
    };
    const handleOffline = () => setOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    const onVisible = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) void validate();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [validate]);

  const login = useCallback(async (email: string, password: string) => {
    const res = await apiFetch<{ token: string; expires_at: string; user: AppUser }>('/api/auth/login', {
      method: 'POST',
      auth: false,
      body: JSON.stringify({ email, password }),
      timeoutMs: 20_000
    });
    const next: StoredSession = { token: res.token, expires_at: res.expires_at, user: res.user };
    saveSession(next);
    setSession(next);
    return res.user;
  }, []);

  const logout = useCallback(async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST', timeoutMs: 8_000 });
    } catch {
      /* the local session is cleared even if the server is unreachable */
    }
    dropSession();
  }, [dropSession]);

  const refreshUser = useCallback(async () => {
    await validate();
  }, [validate]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user: session?.user ?? null,
      session,
      loading,
      online,
      login,
      logout,
      refreshUser,
      hasPerm: (permission: string) => hasPermission(session?.user, permission)
    }),
    [session, loading, online, login, logout, refreshUser]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
