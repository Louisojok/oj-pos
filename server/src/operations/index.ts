import { OP_SCHEMAS } from '../../../shared/schemas';
import type { SyncOperation, SyncOperationType, SyncResult } from '../../../shared/types';
import type { AuthUser } from '../auth';
import type { AppConfig } from '../config';
import { one, type Database, type Queryable } from '../db';
import { OpError } from '../errors';
import { cashApprove, cashClose, cashEntry, cashOpen } from './cash';
import { creditRepay } from './credit';
import { expenseCreate, expenseReverse, expenseUpdate } from './expenses';
import {
  categoryCreate,
  categoryDelete,
  categoryUpdate,
  customerCreate,
  customerUpdate,
  fieldCreate,
  fieldDelete,
  fieldUpdate,
  productArchive,
  productCreate,
  productRestore,
  productUpdate,
  stockAdjust,
  stockStocktake,
  subcategoryCreate,
  subcategoryDelete,
  subcategoryUpdate,
  supplierCreate,
  supplierUpdate
} from './master';
import { purchaseCreate, purchaseReturn, supplierPayment } from './purchases';
import { creditDecide, creditRequest, saleCreate, saleRefund } from './sales';
import { settingsUpdate } from './settings';

export const OPERATION_HANDLERS: Record<SyncOperationType, (ctx: any) => Promise<Record<string, any> | void>> = {
  'category.create': categoryCreate,
  'category.update': categoryUpdate,
  'category.delete': categoryDelete,
  'subcategory.create': subcategoryCreate,
  'subcategory.update': subcategoryUpdate,
  'subcategory.delete': subcategoryDelete,
  'field.create': fieldCreate,
  'field.update': fieldUpdate,
  'field.delete': fieldDelete,
  'product.create': productCreate,
  'product.update': productUpdate,
  'product.archive': productArchive,
  'product.restore': productRestore,
  'customer.create': customerCreate,
  'customer.update': customerUpdate,
  'supplier.create': supplierCreate,
  'supplier.update': supplierUpdate,
  'stock.adjust': stockAdjust,
  'stock.stocktake': stockStocktake,
  'sale.create': saleCreate,
  'sale.refund': saleRefund,
  'credit.request': creditRequest,
  'credit.decide': creditDecide,
  'credit.repay': creditRepay,
  'purchase.create': purchaseCreate,
  'purchase.return': purchaseReturn,
  'supplier.payment': supplierPayment,
  'expense.create': expenseCreate,
  'expense.update': expenseUpdate,
  'expense.reverse': expenseReverse,
  'cash.open': cashOpen,
  'cash.close': cashClose,
  'cash.entry': cashEntry,
  'cash.approve': cashApprove,
  'settings.update': settingsUpdate
};

const EMPTY_RESULT: Record<string, any> = {};

async function upsertQueueLog(
  q: Queryable,
  op: SyncOperation,
  user: AuthUser,
  outcome: { status: 'processed' | 'failed' | 'conflict'; result?: Record<string, any> | null; error?: string | null; code?: string | null }
) {
  await q.query(
    `INSERT INTO sync_queue (id, device_id, user_id, type, payload, status, result, error, code, client_created_at, received_at, processed_at, attempts)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7::jsonb,$8,$9,$10,now(),now(),1)
     ON CONFLICT (id) DO UPDATE SET
       status = EXCLUDED.status,
       result = EXCLUDED.result,
       error = EXCLUDED.error,
       code = EXCLUDED.code,
       processed_at = now(),
       attempts = sync_queue.attempts + 1`,
    [
      op.id,
      op.device_id || 'unknown',
      user.id,
      op.type,
      JSON.stringify(op.payload ?? {}),
      outcome.status,
      outcome.result ? JSON.stringify(outcome.result) : null,
      outcome.error ?? null,
      outcome.code ?? null,
      safeTimestamp(op.created_at)
    ]
  );
}

function safeTimestamp(value: unknown): string | null {
  if (!value) return null;
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function validationMessage(err: any): string {
  const issues = err?.issues ?? [];
  if (!Array.isArray(issues) || issues.length === 0) return 'The operation payload is not valid.';
  return issues
    .slice(0, 5)
    .map((i: any) => `${Array.isArray(i.path) && i.path.length ? i.path.join('.') + ': ' : ''}${i.message}`)
    .join('; ');
}

/**
 * Process one queued operation atomically and idempotently.
 *
 * The sync_queue row and the business changes commit in the same database transaction.
 * A savepoint rolls back partial handler work if a handler throws, so a failed operation leaves
 * no half-applied stock, payment or ledger rows behind.
 */
export async function processOperation(db: Database, op: SyncOperation, user: AuthUser, config: AppConfig, ip?: string | null): Promise<SyncResult> {
  const handler = OPERATION_HANDLERS[op.type];
  return db.tx(async (q) => {
    const existing = await one<Record<string, any>>(q, 'SELECT * FROM sync_queue WHERE id = $1 FOR UPDATE', [op.id]);
    if (existing && existing.status === 'processed') {
      return { id: op.id, status: 'processed', result: existing.result ?? EMPTY_RESULT, duplicate: true } as SyncResult & { duplicate?: boolean };
    }

    const fail = async (status: 'failed' | 'conflict', code: string, error: string, serverRecord?: Record<string, any> | null): Promise<SyncResult> => {
      await upsertQueueLog(q, op, user, { status, result: null, error, code });
      return { id: op.id, status, code, error, server_record: serverRecord ?? null };
    };

    if (!handler) return fail('failed', 'UNKNOWN_OPERATION', `Unsupported operation type: ${op.type}`);
    if (op.user_id !== user.id) {
      return fail('failed', 'AUTH_MISMATCH', 'This queued change belongs to a different employee. Sign in as that employee to synchronise it.');
    }
    const schema = OP_SCHEMAS[op.type];
    let payload: Record<string, any> = op.payload ?? {};
    if (schema) {
      const parsed = schema.safeParse(op.payload ?? {});
      if (!parsed.success) return fail('failed', 'VALIDATION_ERROR', validationMessage(parsed.error));
      payload = parsed.data as Record<string, any>;
    }
    const safeOp: SyncOperation = { ...op, payload };

    await q.query('SAVEPOINT oj_operation');
    try {
      const result = (await handler({ q, op: safeOp, user, config, ip: ip ?? null })) ?? EMPTY_RESULT;
      await q.query('RELEASE SAVEPOINT oj_operation');
      await upsertQueueLog(q, safeOp, user, { status: 'processed', result, error: null, code: null });
      return { id: op.id, status: 'processed', result };
    } catch (err) {
      await q.query('ROLLBACK TO SAVEPOINT oj_operation');
      await q.query('RELEASE SAVEPOINT oj_operation');
      if (err instanceof OpError) {
        const status = err.classification === 'conflict' ? 'conflict' : 'failed';
        await upsertQueueLog(q, safeOp, user, { status, result: null, error: err.message, code: err.code });
        return { id: op.id, status, code: err.code, error: err.message, server_record: err.serverRecord ?? null };
      }
      console.error(`[sync] unexpected error in ${op.type} (${op.id}):`, err);
      const message = 'The server could not process this change because of an unexpected error. No data was saved. Try again or contact the administrator.';
      await upsertQueueLog(q, safeOp, user, { status: 'failed', result: null, error: message, code: 'INTERNAL_ERROR' });
      return { id: op.id, status: 'failed', code: 'INTERNAL_ERROR', error: message, server_record: null };
    }
  });
}
