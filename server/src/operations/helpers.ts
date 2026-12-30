import { randomUUID } from 'node:crypto';
import { hasPerm, type AuthUser } from '../auth';
import type { AppConfig } from '../config';
import { one, type Queryable } from '../db';
import { conflict, failure } from '../errors';
import type { SyncOperation } from '../../../shared/types';

export interface OpContext {
  q: Queryable;
  op: SyncOperation;
  user: AuthUser;
  config: AppConfig;
  ip?: string | null;
}

export type OpHandler = (ctx: OpContext) => Promise<Record<string, any> | void>;

export function nowIso(): string {
  return new Date().toISOString();
}

export function requirePerm(ctx: OpContext, permission: string): void {
  if (!hasPerm(ctx.user, permission)) {
    throw failure('FORBIDDEN', `You do not have permission to perform this action (${permission}).`);
  }
}

export function requireOwner(ctx: OpContext, message = 'Only the business owner can perform this action.'): void {
  if (ctx.user.role_key !== 'owner') throw failure('FORBIDDEN', message);
}

export function checkBaseVersion(ctx: OpContext): number {
  const v = ctx.op.base_version;
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw failure('BASE_VERSION_REQUIRED', 'This update needs the record version it was based on.');
  }
  return v;
}

export function checkVersion(ctx: OpContext, current: { version?: number | null }, serverRecord?: Record<string, any>): void {
  const base = checkBaseVersion(ctx);
  if (Number(current.version ?? 0) !== base && !ctx.op.force) {
    throw conflict(
      'VERSION_CONFLICT',
      'This record was changed on another device after you loaded it. Choose to apply your change anyway or discard it.',
      serverRecord ?? { ...current }
    );
  }
}

export async function lockInventory(q: Queryable, productId: string, branchId: string) {
  let row = await one<{ product_id: string; quantity: number; avg_cost: number }>(
    q,
    'SELECT product_id, quantity, avg_cost FROM inventory WHERE product_id = $1 AND branch_id = $2 FOR UPDATE',
    [productId, branchId]
  );
  if (!row) {
    await q.query('INSERT INTO inventory (product_id, branch_id, quantity, avg_cost) VALUES ($1,$2,0,0) ON CONFLICT DO NOTHING', [productId, branchId]);
    row = await one(q, 'SELECT product_id, quantity, avg_cost FROM inventory WHERE product_id = $1 AND branch_id = $2 FOR UPDATE', [productId, branchId]);
  }
  return { quantity: Number(row?.quantity ?? 0), avg_cost: Number(row?.avg_cost ?? 0) };
}

export interface StockChangeInput {
  movementId?: string;
  productId: string;
  branchId: string;
  quantity: number; // signed: positive in, negative out
  type: 'opening' | 'sale' | 'purchase' | 'adjustment' | 'damage' | 'customer_return' | 'stocktake' | 'purchase_return' | 'transfer_in' | 'transfer_out';
  unitCost?: number;
  referenceType?: string | null;
  referenceId?: string | null;
  notes?: string | null;
  userId: string;
  deviceId?: string | null;
  createdAt?: string;
  allowNegative?: boolean;
}

/**
 * Apply a stock change under a row lock and append an auditable ledger row.
 * `newAvgCost` is only supplied by purchase receipts (weighted average).
 */
export async function applyStockChange(
  q: Queryable,
  input: StockChangeInput,
  options?: { newAvgCost?: number }
): Promise<{ quantityBefore: number; quantityAfter: number; avgCost: number }> {
  const inv = await lockInventory(q, input.productId, input.branchId);
  const before = inv.quantity;
  const after = before + input.quantity;
  if (after < -0.0001 && !input.allowNegative) {
    const prod = await one<{ name: string; quantity: number }>(
      q,
      `SELECT p.name, i.quantity FROM products p LEFT JOIN inventory i ON i.product_id = p.id AND i.branch_id = $2 WHERE p.id = $1`,
      [input.productId, input.branchId]
    );
    throw conflict(
      'INSUFFICIENT_STOCK',
      `Not enough stock for ${prod?.name ?? 'the product'}. Available: ${Number(prod?.quantity ?? before)}, requested: ${Math.abs(input.quantity)}. Adjust stock or resolve the conflict, then retry.`,
      prod ? { product_id: input.productId, quantity: Number(prod.quantity) } : null
    );
  }
  const newAvg = options?.newAvgCost !== undefined ? Math.round(options.newAvgCost * 100) / 100 : inv.avg_cost;
  await q.query(
    `UPDATE inventory SET quantity = $3, avg_cost = $4, updated_at = now() WHERE product_id = $1 AND branch_id = $2`,
    [input.productId, input.branchId, after, newAvg]
  );
  if (Math.abs(input.quantity) > 0.00001) {
    await q.query(
      `INSERT INTO stock_movements (id, product_id, branch_id, type, quantity, unit_cost, reference_type, reference_id, notes, user_id, device_id, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,COALESCE($12::timestamptz, now()))`,
      [
        input.movementId ?? randomUUID(),
        input.productId,
        input.branchId,
        input.type,
        input.quantity,
        input.unitCost ?? newAvg,
        input.referenceType ?? null,
        input.referenceId ?? null,
        input.notes ?? null,
        input.userId,
        input.deviceId ?? null,
        input.createdAt ?? null
      ]
    );
  }
  return { quantityBefore: before, quantityAfter: after, avgCost: newAvg };
}

export interface CashbookInput {
  id?: string;
  branchId: string;
  sessionId?: string | null;
  entryDate?: string | null;
  type: CashbookInputType;
  channel: 'cash' | 'mobile_money' | 'bank';
  amount: number; // signed
  referenceType?: string | null;
  referenceId?: string | null;
  description: string;
  userId: string;
  deviceId?: string | null;
}

export type CashbookInputType =
  | 'opening'
  | 'sale'
  | 'credit_repayment'
  | 'supplier_payment'
  | 'expense'
  | 'expense_reversal'
  | 'withdrawal'
  | 'deposit'
  | 'closing'
  | 'adjustment'
  | 'refund';

export async function addCashbook(q: Queryable, input: CashbookInput): Promise<string> {
  const id = input.id ?? randomUUID();
  await q.query(
    `INSERT INTO cashbook (id, branch_id, session_id, entry_date, type, channel, amount, reference_type, reference_id, description, user_id, device_id)
     VALUES ($1,$2,$3,COALESCE($4::timestamptz, now()),$5,$6,$7,$8,$9,$10,$11,$12)`,
    [
      id,
      input.branchId,
      input.sessionId ?? null,
      input.entryDate ?? null,
      input.type,
      input.channel,
      input.amount,
      input.referenceType ?? null,
      input.referenceId ?? null,
      input.description,
      input.userId,
      input.deviceId ?? null
    ]
  );
  return id;
}

/** Find the user's open cash session for a branch, or open one with a zero opening balance. */
export async function getOrOpenCashSession(q: Queryable, userId: string, branchId: string): Promise<string> {
  const existing = await one<{ id: string }>(
    q,
    `SELECT id FROM cash_sessions WHERE user_id = $1 AND branch_id = $2 AND status = 'open' FOR UPDATE`,
    [userId, branchId]
  );
  if (existing) return existing.id;
  const id = randomUUID();
  await q.query(
    `INSERT INTO cash_sessions (id, branch_id, user_id, opened_at, opening_balance, status, created_by) VALUES ($1,$2,$3,now(),0,'open',$3)`,
    [id, branchId, userId]
  );
  await addCashbook(q, {
    branchId,
    sessionId: id,
    type: 'opening',
    channel: 'cash',
    amount: 0,
    referenceType: 'cash_session',
    referenceId: id,
    description: 'Opening cash balance (auto-opened session)',
    userId
  });
  return id;
}

export async function expectedCashForSession(q: Queryable, sessionId: string): Promise<number> {
  const row = await one<{ total: number }>(
    q,
    `SELECT COALESCE(SUM(amount), 0) AS total FROM cashbook WHERE session_id = $1 AND channel = 'cash'`,
    [sessionId]
  );
  return Math.round(Number(row?.total ?? 0) * 100) / 100;
}

export function round2(n: number): number {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

export function dbDate(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function normalizeRow<T extends Record<string, any>>(row: T): T {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(row)) {
    if (v instanceof Date) out[k] = v.toISOString();
    else out[k] = v;
  }
  return out as T;
}
