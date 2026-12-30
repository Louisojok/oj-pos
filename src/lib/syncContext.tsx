import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useAuth } from './auth';
import { META_LAST_SYNC, db, useIssues, useOutboxCount, useSnapshot } from './db';
import { moveIssueToOutbox, syncNow, type SyncOutcome } from './syncEngine';

export type SyncStatus = 'online' | 'offline' | 'syncing' | 'pending' | 'error';

interface SyncContextValue {
  status: SyncStatus;
  syncing: boolean;
  online: boolean;
  outboxCount: number;
  issues: ReturnType<typeof useIssues>;
  lastSyncAt: string | null;
  lastError: string | null;
  syncNow: () => Promise<void>;
  retryIssue: (id: string, force?: boolean) => Promise<void>;
  discardIssue: (id: string) => Promise<void>;
}

const SyncContext = createContext<SyncContextValue | null>(null);

export function SyncProvider({ children }: { children: ReactNode }) {
  const { user, online } = useAuth();
  const { snapshot } = useSnapshot();
  const outboxCount = useOutboxCount();
  const issues = useIssues();
  const lastSyncAt = (useLiveQuery(async () => (await db.cache.get(META_LAST_SYNC))?.value as string | undefined, []) ?? null) as string | null;
  const [syncing, setSyncing] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);
  const running = useRef(false);
  const userRef = useRef(user);
  userRef.current = user;

  const run = useCallback(async (): Promise<void> => {
    if (running.current) return;
    if (!userRef.current) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    running.current = true;
    setSyncing(true);
    try {
      const outcome: SyncOutcome = await syncNow();
      setLastError(outcome.error ?? null);
    } finally {
      running.current = false;
      setSyncing(false);
    }
  }, []);

  // Sync when the user signs in or changes.
  useEffect(() => {
    if (user) void run();
    else setLastError(null);
  }, [user?.id, run]);

  // Ask the browser to keep this device's offline data (IndexedDB) instead of clearing it when storage runs low.
  // Browsers may ignore the request; pending changes are still safe until the user clears site data.
  useEffect(() => {
    if (!user || typeof navigator === 'undefined') return;
    const storage = (navigator as Navigator & { storage?: { persist?: () => Promise<boolean>; persisted?: () => Promise<boolean> } }).storage;
    if (!storage?.persist) return;
    Promise.resolve(storage.persisted?.())
      .then((already) => (already ? true : storage.persist?.() ?? false))
      .catch(() => false);
  }, [user?.id]);

  // Periodic sync, configurable in settings (minimum 10 seconds on the client).
  const intervalSeconds = Math.max(10, Number(snapshot?.settings?.sync_interval_seconds ?? 20));
  useEffect(() => {
    if (!user) return;
    const timer = setInterval(() => {
      if (navigator.onLine) void run();
    }, intervalSeconds * 1000);
    return () => clearInterval(timer);
  }, [user?.id, intervalSeconds, run]);

  // Immediate sync after local mutations, after reconnecting and when the tab becomes visible again.
  useEffect(() => {
    const onRequest = () => void run();
    const onOnline = () => {
      setLastError(null);
      void run();
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) void run();
    };
    window.addEventListener('oj:sync-request', onRequest);
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('oj:sync-request', onRequest);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [run]);

  const retryIssue = useCallback(
    async (id: string, force = false) => {
      await moveIssueToOutbox(id, force);
      void run();
    },
    [run]
  );

  const discardIssue = useCallback(async (id: string) => {
    await db.issues.delete(id);
  }, []);

  const status: SyncStatus = !online ? 'offline' : syncing ? 'syncing' : issues.length > 0 || lastError ? 'error' : outboxCount > 0 ? 'pending' : 'online';

  const value = useMemo<SyncContextValue>(
    () => ({
      status,
      syncing,
      online,
      outboxCount,
      issues,
      lastSyncAt,
      lastError,
      syncNow: run,
      retryIssue,
      discardIssue
    }),
    [status, syncing, online, outboxCount, issues, lastSyncAt, lastError, run, retryIssue, discardIssue]
  );

  return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
}

export function useSync(): SyncContextValue {
  const ctx = useContext(SyncContext);
  if (!ctx) throw new Error('useSync must be used inside SyncProvider');
  return ctx;
}
