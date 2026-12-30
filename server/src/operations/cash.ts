import { randomUUID } from 'node:crypto';
import { hasPerm } from '../auth';
import { writeAudit } from '../audit';
import { one } from '../db';
import { conflict, failure } from '../errors';
import { getBranch, getDefaultBranchId } from '../settings';
import {
  addCashbook,
  checkVersion,
  expectedCashForSession,
  getOrOpenCashSession,
  normalizeRow,
  nowIso,
  requirePerm,
  type OpContext,
  type OpHandler,
  round2
} from './helpers';

function validDate(value: unknown, fallback: string): string {
  if (!value) return fallback;
  const d = new Date(String(value));
  if (Number.isNaN(d.getTime())) return fallback;
  // Do not accept dates more than 24 hours in the future (device clock drift guard).
  if (d.getTime() > Date.now() + 86400000) return fallback;
  return d.toISOString();
}

async function resolveBranch(ctx: OpContext): Promise<string> {
  if (ctx.op.payload.branch_id) {
    const b = await getBranch(ctx.q, ctx.op.payload.branch_id);
    if (b) return b.id;
    throw failure('BRANCH_NOT_FOUND', 'The selected branch does not exist or is inactive.');
  }
  return getDefaultBranchId(ctx.q);
}

export const cashOpen: OpHandler = async (ctx) => {
  requirePerm(ctx, 'cash.session');
  const p = ctx.op.payload;
  const branchId = await resolveBranch(ctx);
  // Serialize opens for this user so two devices cannot open two sessions at once.
  await ctx.q.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [ctx.user.id]);
  const existing = await one<Record<string, any>>(
    ctx.q,
    `SELECT * FROM cash_sessions WHERE user_id = $1 AND branch_id = $2 AND status = 'open'`,
    [ctx.user.id, branchId]
  );
  if (existing) {
    throw conflict('OPEN_SESSION_EXISTS', 'You already have an open cash session. Close it before opening another one.', normalizeRow(existing));
  }
  const opening = round2(Number(p.opening_balance ?? 0));
  const openedAt = validDate(ctx.op.created_at, nowIso());
  await ctx.q.query(
    `INSERT INTO cash_sessions (id, branch_id, user_id, opened_at, opening_balance, status, notes, created_by, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,'open',$6,$3,now(),now())`,
    [p.id, branchId, ctx.user.id, openedAt, opening, p.notes ?? null]
  );
  await addCashbook(ctx.q, {
    branchId,
    sessionId: p.id,
    entryDate: openedAt,
    type: 'opening',
    channel: 'cash',
    amount: opening,
    referenceType: 'cash_session',
    referenceId: p.id,
    description: 'Opening cash balance',
    userId: ctx.user.id,
    deviceId: ctx.op.device_id
  });
  await writeAudit(ctx.q, {
    user_id: ctx.user.id,
    user_name: ctx.user.name,
    action: 'cash.open',
    entity_type: 'cash_session',
    entity_id: p.id,
    details: { opening_balance: opening, branch_id: branchId, notes: p.notes ?? null },
    ip_address: ctx.ip ?? null,
    device_id: ctx.op.device_id
  });
  return { id: p.id, opening_balance: opening, status: 'open' };
};

export const cashClose: OpHandler = async (ctx) => {
  requirePerm(ctx, 'cash.session');
  const p = ctx.op.payload;
  const session = await one<Record<string, any>>(ctx.q, 'SELECT * FROM cash_sessions WHERE id = $1 FOR UPDATE', [p.session_id]);
  if (!session) throw failure('NOT_FOUND', 'Cash session not found.');
  if (session.user_id !== ctx.user.id && !hasPerm(ctx.user, 'cashbook.manage')) {
    throw failure('FORBIDDEN', 'You can only close your own cash session.');
  }
  if (session.status !== 'open') throw conflict('ALREADY_PROCESSED', 'This cash session is already closed.', normalizeRow(session));

  const expected = await expectedCashForSession(ctx.q, session.id);
  const actual = round2(Number(p.actual_cash));
  const variance = round2(actual - expected);
  const closedAt = nowIso();
  await ctx.q.query(
    `UPDATE cash_sessions SET status='closed', closed_at=$2, closing_expected=$3, closing_actual=$4, variance=$5, notes=COALESCE($6, notes), updated_at=now() WHERE id=$1`,
    [session.id, closedAt, expected, actual, variance, p.notes ?? null]
  );

  const reconciliationId = randomUUID();
  const approvalId = randomUUID();
  const selfApproved = hasPerm(ctx.user, 'cashbook.approve');
  await ctx.q.query(
    `INSERT INTO cash_reconciliations (id, session_id, expected_cash, actual_cash, variance, notes, closed_by, closed_at, approval_id, status, approved_by, approved_at, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,now())`,
    [reconciliationId, session.id, expected, actual, variance, p.notes ?? null, ctx.user.id, closedAt, approvalId, selfApproved ? 'approved' : 'pending_approval', selfApproved ? ctx.user.id : null, selfApproved ? closedAt : null]
  );
  const details = {
    session_id: session.id,
    cashier_id: session.user_id,
    expected_cash: expected,
    actual_cash: actual,
    variance,
    opened_at: session.opened_at,
    closed_at: closedAt,
    notes: p.notes ?? null
  };
  await ctx.q.query(
    `INSERT INTO approvals (id, type, reference_id, status, requested_by, requested_at, decided_by, decided_at, notes, details, created_at, updated_at)
     VALUES ($1,'cash_reconciliation',$2,$3,$4,now(),$5,$6,$7,$8::jsonb,now(),now())`,
    [approvalId, reconciliationId, selfApproved ? 'approved' : 'pending', ctx.user.id, selfApproved ? ctx.user.id : null, selfApproved ? closedAt : null, p.notes ?? null, JSON.stringify(details)]
  );

  await writeAudit(ctx.q, {
    user_id: ctx.user.id,
    user_name: ctx.user.name,
    action: 'cash.close',
    entity_type: 'cash_session',
    entity_id: session.id,
    details: { expected_cash: expected, actual_cash: actual, variance, reconciliation_id: reconciliationId, auto_approved: selfApproved, notes: p.notes ?? null },
    ip_address: ctx.ip ?? null,
    device_id: ctx.op.device_id
  });

  return {
    session_id: session.id,
    reconciliation_id: reconciliationId,
    approval_id: approvalId,
    expected_cash: expected,
    actual_cash: actual,
    variance,
    status: selfApproved ? 'approved' : 'pending_approval'
  };
};

export const cashEntry: OpHandler = async (ctx) => {
  requirePerm(ctx, 'cashbook.manage');
  const p = ctx.op.payload;
  const amount = round2(Number(p.amount));
  if (amount <= 0) throw failure('INVALID_AMOUNT', 'Amount must be greater than zero.');
  const branchId = await resolveBranch(ctx);
  const sessionId = await getOrOpenCashSession(ctx.q, ctx.user.id, branchId);
  if (p.type === 'withdrawal') {
    const expected = await expectedCashForSession(ctx.q, sessionId);
    if (amount > expected + 0.009) {
      throw conflict('INSUFFICIENT_CASH', `The cash drawer only has UGX ${expected.toLocaleString()} available. A withdrawal of UGX ${amount.toLocaleString()} is not possible.`, {
        session_id: sessionId,
        expected_cash: expected
      });
    }
  }
  const entryDate = validDate(p.entry_date, validDate(ctx.op.created_at, nowIso()));
  await addCashbook(ctx.q, {
    id: p.id,
    branchId,
    sessionId,
    entryDate,
    type: p.type,
    channel: 'cash',
    amount: p.type === 'deposit' ? amount : -amount,
    referenceType: 'cash_entry',
    referenceId: p.id,
    description: p.description,
    userId: ctx.user.id,
    deviceId: ctx.op.device_id
  });
  await writeAudit(ctx.q, {
    user_id: ctx.user.id,
    user_name: ctx.user.name,
    action: p.type === 'deposit' ? 'cash.deposit' : 'cash.withdrawal',
    entity_type: 'cash_session',
    entity_id: sessionId,
    details: { amount, description: p.description, entry_id: p.id },
    ip_address: ctx.ip ?? null,
    device_id: ctx.op.device_id
  });
  return { id: p.id, session_id: sessionId, amount: p.type === 'deposit' ? amount : -amount };
};

export const cashApprove: OpHandler = async (ctx) => {
  requirePerm(ctx, 'cashbook.approve');
  const p = ctx.op.payload;
  const approval = await one<Record<string, any>>(ctx.q, 'SELECT * FROM approvals WHERE id = $1 FOR UPDATE', [p.approval_id]);
  if (!approval) throw failure('APPROVAL_NOT_FOUND', 'The approval request was not found.');
  if (approval.type !== 'cash_reconciliation') throw failure('WRONG_APPROVAL_TYPE', 'This approval is not a cash reconciliation.');
  if (approval.status !== 'pending') throw conflict('ALREADY_PROCESSED', `This reconciliation was already ${approval.status}.`, normalizeRow(approval));
  const recon = await one<Record<string, any>>(ctx.q, 'SELECT * FROM cash_reconciliations WHERE id = $1 FOR UPDATE', [approval.reference_id]);
  if (!recon) throw failure('NOT_FOUND', 'Cash reconciliation not found.');
  const now = nowIso();
  await ctx.q.query(`UPDATE approvals SET status='approved', decided_by=$2, decided_at=now(), notes=COALESCE($3, notes), updated_at=now() WHERE id=$1`, [approval.id, ctx.user.id, p.notes ?? null]);
  await ctx.q.query(`UPDATE cash_reconciliations SET status='approved', approved_by=$2, approved_at=now() WHERE id=$1`, [recon.id, ctx.user.id]);
  await writeAudit(ctx.q, {
    user_id: ctx.user.id,
    user_name: ctx.user.name,
    action: 'cash.reconciliation.approve',
    entity_type: 'cash_reconciliation',
    entity_id: recon.id,
    details: { session_id: recon.session_id, expected_cash: Number(recon.expected_cash), actual_cash: Number(recon.actual_cash), variance: Number(recon.variance), notes: p.notes ?? null },
    ip_address: ctx.ip ?? null,
    device_id: ctx.op.device_id
  });
  return { approval_id: approval.id, reconciliation_id: recon.id, status: 'approved' };
};

// Referenced to keep version checking helper available for future partial cash edits.
void checkVersion;
