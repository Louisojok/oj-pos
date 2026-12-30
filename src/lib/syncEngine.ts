import { defaultAppSettings } from '../../shared/calc';
import type { PullResponse, SyncQueueItem, SyncResult } from '../../shared/types';
import { ApiError, apiFetch } from './api';
import { loadSession } from './authStore';
import { SNAPSHOT_KEY, db, getDevice, getMutationSeq, META_LAST_SYNC, type IssueItem, type LocalSnapshot } from './db';

export interface SyncOutcome {
  ok: boolean;
  unauthorized?: boolean;
  error?: string;
  pulled: boolean;
  remaining: number;
}

let inFlight: Promise<SyncOutcome> | null = null;

/**
 * Push queued offline operations, move failures/conflicts to the Issues table, then pull a fresh
 * permission-filtered snapshot into IndexedDB. Serialised by an in-memory lock.
 */
export function syncNow(): Promise<SyncOutcome> {
  if (inFlight) return inFlight;
  inFlight = runSync().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

async function runSync(): Promise<SyncOutcome> {
  const session = loadSession();
  if (!session?.token || !session?.user) return { ok: false, unauthorized: true, error: 'Sign in to synchronise.', pulled: false, remaining: await db.outbox.count() };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { ok: false, error: 'You are offline. Changes are saved on this device and will sync when the internet returns.', pulled: false, remaining: await db.outbox.count() };
  }
  const device = getDevice();
  let pulled = false;
  let blockedByOtherUser = false;

  try {
    for (let pass = 0; pass < 15; pass++) {
      // 1. Push queued operations in order. Only changes saved by the signed-in employee are sent,
      //    so another employee's pending sale can never be recorded under the wrong account.
      for (let batchNo = 0; batchNo < 30; batchNo++) {
        const all = await db.outbox.toArray();
        const mine = all
          .filter((op) => !op.user_id || op.user_id === session.user.id)
          .sort((a, b) => (a.created_at === b.created_at ? (a.client_seq ?? 0) - (b.client_seq ?? 0) : a.created_at.localeCompare(b.created_at)));
        if (mine.length === 0) break;
        const batch = mine.slice(0, 40);
        const operations = batch.map((op) => ({
          id: op.id,
          device_id: device.id,
          user_id: session.user.id,
          type: op.type,
          payload: op.payload,
          created_at: op.created_at,
          ...(op.base_version !== undefined ? { base_version: op.base_version } : {}),
          ...(op.force ? { force: true } : {})
        }));
        const response = await apiFetch<{ results: SyncResult[]; server_time: string }>('/api/sync/push', {
          method: 'POST',
          body: JSON.stringify({ device: { id: device.id, name: device.name, platform: device.platform }, operations }),
          timeoutMs: 60_000
        });
        const byId = new Map((response.results ?? []).map((r) => [r.id, r]));
        const now = new Date().toISOString();
        await db.transaction('rw', db.outbox, db.issues, async () => {
          for (const op of batch) {
            const result = byId.get(op.id);
            if (!result) {
              await db.outbox.delete(op.id);
              const issue: IssueItem = { ...op, sync_status: 'error', code: 'MISSING_RESULT', error: 'The server did not return a result for this change. Retry it.', failed_at: now };
              await db.issues.put(issue);
            } else if (result.status === 'processed') {
              await db.outbox.delete(op.id);
            } else {
              await db.outbox.delete(op.id);
              const issue: IssueItem = {
                ...op,
                sync_status: result.status === 'conflict' ? 'conflict' : 'error',
                code: result.code ?? (result.status === 'conflict' ? 'CONFLICT' : 'FAILED'),
                error: result.error ?? 'The server rejected this change.',
                server_record: result.server_record ?? null,
                failed_at: now,
                error_code: undefined
              } as IssueItem;
              await db.issues.put(issue);
            }
          }
        });
        if (batch.length < 40) break;
      }

      // 2. Pull a fresh snapshot if nothing is left in the outbox. If new local changes arrived during
      //    the pull, discard the stale response and run another pass so optimistic state is never lost.
      //    Changes queued by another employee block the pull too: a fresh server snapshot would hide
      //    their optimistic records from this device until that employee signs in and syncs.
      const leftover = await db.outbox.toArray();
      if (leftover.some((op) => op.user_id && op.user_id !== session.user.id)) {
        blockedByOtherUser = true;
        break;
      }
      const seqBefore = getMutationSeq();
      if (leftover.length > 0) continue;
      const pull = await apiFetch<PullResponse>('/api/sync/pull', { timeoutMs: 60_000 });
      if (seqBefore !== getMutationSeq() || (await db.outbox.count()) > 0) continue;

      const snapshot: LocalSnapshot = {
        ...pull,
        settings: { ...defaultAppSettings(), ...(pull.settings as any) },
        cached_at: new Date().toISOString()
      };
      await db.transaction('rw', db.cache, async () => {
        await db.cache.put({ key: SNAPSHOT_KEY, value: snapshot });
        await db.cache.put({ key: META_LAST_SYNC, value: new Date().toISOString() });
      });
      pulled = true;
      break;
    }
    if (blockedByOtherUser) {
      return {
        ok: false,
        pulled,
        remaining: await db.outbox.count(),
        error: 'Changes saved by another employee are waiting on this device. They stay safe here. Sign in again as that employee while online to send them.'
      };
    }
    return { ok: true, pulled, remaining: await db.outbox.count() };
  } catch (err) {
    const remaining = await db.outbox.count();
    if (err instanceof ApiError) {
      if (err.status === 401) return { ok: false, unauthorized: true, error: 'Your session has expired. Reconnect and sign in again. Queued changes are safe on this device.', pulled, remaining };
      if (err.status === 403) return { ok: false, error: err.message, pulled, remaining };
      return { ok: false, error: err.message || 'The server could not be reached. Changes are queued on this device.', pulled, remaining };
    }
    return { ok: false, error: err instanceof Error ? err.message : 'Synchronisation failed. Changes are queued on this device.', pulled, remaining };
  }
}

export async function moveIssueToOutbox(id: string, force: boolean): Promise<void> {
  await db.transaction('rw', db.issues, db.outbox, async () => {
    const issue = await db.issues.get(id);
    if (!issue) return;
    const { code, error, server_record, failed_at, sync_status, ...op } = issue as IssueItem & { error_code?: string };
    const retry: SyncQueueItem = {
      ...op,
      force: force || op.force,
      sync_status: 'pending',
      error: null,
      code: null,
      client_seq: (op.client_seq ?? 0) + 100000
    };
    await db.issues.delete(id);
    await db.outbox.put(retry);
  });
}
