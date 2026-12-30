import Dexie, { type Table } from 'dexie';
import { useLiveQuery } from 'dexie-react-hooks';
import { defaultAppSettings } from '../../shared/calc';
import type {
  AppSettings,
  Device,
  PullResponse,
  SyncQueueItem,
  SyncState
} from '../../shared/types';

export interface LocalSnapshot extends Omit<PullResponse, 'settings' | 'server_time'> {
  settings: AppSettings;
  cached_at?: string;
  server_time?: string;
}

export interface IssueItem extends SyncQueueItem {
  code?: string | null;
  error?: string | null;
  server_record?: Record<string, any> | null;
  failed_at?: string;
  sync_status: 'error' | 'conflict';
}

export interface CacheRow {
  key: string;
  value: any;
}

export const SNAPSHOT_KEY = 'snapshot';
export const META_LAST_SYNC = 'last_sync_at';

class OjDatabase extends Dexie {
  cache!: Table<CacheRow, string>;
  outbox!: Table<SyncQueueItem, string>;
  issues!: Table<IssueItem, string>;

  constructor() {
    super('oj_electronics_pos');
    this.version(1).stores({
      cache: 'key',
      outbox: 'id, created_at',
      issues: 'id, sync_status, created_at'
    });
  }
}

export const db = new OjDatabase();

export function emptySnapshot(settings?: Partial<AppSettings>): LocalSnapshot {
  return {
    default_branch_id: '',
    settings: { ...defaultAppSettings(), ...(settings ?? {}) },
    roles: [],
    users: [],
    branches: [],
    categories: [],
    subcategories: [],
    products: [],
    field_definitions: [],
    product_custom_fields: [],
    product_images: [],
    customers: [],
    suppliers: [],
    inventory: [],
    stock_movements: [],
    sales: [],
    sale_items: [],
    payments: [],
    credit_sales: [],
    credit_payments: [],
    purchases: [],
    purchase_items: [],
    supplier_payments: [],
    expense_categories: [],
    expenses: [],
    cash_sessions: [],
    cashbook: [],
    cash_reconciliations: [],
    approvals: [],
    audit_logs: [],
    devices: []
  };
}

export async function loadSnapshot(): Promise<LocalSnapshot | undefined> {
  const row = await db.cache.get(SNAPSHOT_KEY);
  return row?.value as LocalSnapshot | undefined;
}

export function useSnapshot(): { snapshot: LocalSnapshot | undefined; loading: boolean } {
  const row = useLiveQuery(() => db.cache.get(SNAPSHOT_KEY), []);
  return { snapshot: row?.value as LocalSnapshot | undefined, loading: row === undefined };
}

export function useOutboxCount(): number {
  return useLiveQuery(() => db.outbox.count(), [], 0) ?? 0;
}

export function useIssues(): IssueItem[] {
  return (useLiveQuery(() => db.issues.orderBy('created_at').reverse().toArray(), [], []) ?? []) as IssueItem[];
}

export function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // Fallback for very old browsers.
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function nowIso(): string {
  return new Date().toISOString();
}

// ------------------------------ Device identity ------------------------------

const DEVICE_KEY = 'oj_device_v1';

export interface LocalDevice {
  id: string;
  name: string;
  platform: string;
}

function detectDeviceName(): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  if (/android/i.test(ua)) return 'Android device';
  if (/iphone|ipad/i.test(ua)) return 'iOS device';
  if (/windows/i.test(ua)) return 'Windows computer';
  if (/mac/i.test(ua)) return 'Mac computer';
  return 'POS device';
}

export function getDevice(): LocalDevice {
  try {
    const raw = localStorage.getItem(DEVICE_KEY);
    if (raw) {
      const d = JSON.parse(raw);
      if (d?.id) return d;
    }
  } catch {
    /* ignore */
  }
  const device: LocalDevice = {
    id: newId(),
    name: detectDeviceName(),
    platform: typeof navigator !== 'undefined' ? navigator.platform || 'unknown' : 'unknown'
  };
  try {
    localStorage.setItem(DEVICE_KEY, JSON.stringify(device));
  } catch {
    /* ignore */
  }
  return device;
}

export function deviceShortId(): string {
  return getDevice().id.replace(/[^a-zA-Z0-9]/g, '').slice(-4).toUpperCase() || 'DEV';
}

/** Human-readable document number with device and time components. Uniqueness is enforced by the server as well. */
export function makeDocNo(prefix: string, kind: 'sale' | 'purchase' | 'expense' | 'repair' = 'sale'): string {
  const d = new Date();
  const yy = String(d.getFullYear()).slice(-2);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const time = Date.now().toString(36).toUpperCase().slice(-5);
  const rand = Math.random().toString(36).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 2).padEnd(2, 'X');
  const p = (prefix || 'OJ').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'OJ';
  if (kind === 'purchase') return `PO-${deviceShortId()}-${yy}${mm}${dd}-${time}${rand}`;
  if (kind === 'expense') return `EXP-${deviceShortId()}-${yy}${mm}${dd}-${time}${rand}`;
  return `${p}-${deviceShortId()}-${yy}${mm}${dd}-${time}${rand}`;
}

// ------------------------- Local mutation serial number -------------------------

let mutationSeq = 0;
export function getMutationSeq(): number {
  return mutationSeq;
}
export function bumpMutationSeq(): void {
  mutationSeq++;
}

export function requestSyncSoon(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('oj:sync-request'));
}

// ------------------------------- Display helpers -------------------------------

export function findProduct(snap: LocalSnapshot, id: string | null | undefined) {
  if (!id) return undefined;
  return snap.products.find((p) => p.id === id);
}

export function findCategory(snap: LocalSnapshot, id: string | null | undefined) {
  if (!id) return undefined;
  return snap.categories.find((c) => c.id === id);
}

export function findSubcategory(snap: LocalSnapshot, id: string | null | undefined) {
  if (!id) return undefined;
  return snap.subcategories.find((c) => c.id === id);
}

export function findCustomer(snap: LocalSnapshot, id: string | null | undefined) {
  if (!id) return undefined;
  return snap.customers.find((c) => c.id === id);
}

export function findUser(snap: LocalSnapshot, id: string | null | undefined) {
  if (!id) return undefined;
  return snap.users.find((u) => u.id === id);
}

export function inventoryFor(snap: LocalSnapshot, productId: string) {
  return snap.inventory.find((i) => i.product_id === productId);
}

export function openSessionFor(snap: LocalSnapshot, userId: string, branchId?: string): LocalSnapshot['cash_sessions'][number] | undefined {
  const branch = branchId || snap.default_branch_id;
  return snap.cash_sessions.find((s) => s.status === 'open' && s.user_id === userId && (!branch || s.branch_id === branch));
}

export function isUnknownSyncState(value: unknown): value is SyncState {
  return typeof value === 'string';
}

export async function countOutbox(): Promise<number> {
  return db.outbox.count();
}
