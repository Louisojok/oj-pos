import { writeAudit } from '../audit';
import { one } from '../db';
import { conflict, failure } from '../errors';
import { getDefaultBranchId, getSettings } from '../settings';
import {
  addCashbook,
  checkVersion,
  getOrOpenCashSession,
  normalizeRow,
  nowIso,
  requirePerm,
  type OpContext,
  type OpHandler,
  round2
} from './helpers';

const ATTACHMENT_MAX = 2_500_000;

function checkAttachment(value: string | null | undefined) {
  if (value && value.length > ATTACHMENT_MAX) throw failure('ATTACHMENT_TOO_LARGE', 'The receipt attachment is too large. Use an image smaller than about 1.5 MB.');
}

function validDate(value: unknown, fallback: string): string {
  if (!value) return fallback;
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? fallback : d.toISOString();
}

async function validateExpenseRefs(ctx: OpContext, categoryId: string, userId: string) {
  const cat = await one<{ id: string; is_active: boolean; name: string }>(ctx.q, 'SELECT id, is_active, name FROM expense_categories WHERE id = $1', [categoryId]);
  if (!cat) throw failure('CATEGORY_NOT_FOUND', 'The selected expense category does not exist.');
  if (!cat.is_active) throw failure('CATEGORY_INACTIVE', 'The selected expense category is inactive.');
  const user = await one<{ id: string; is_active: boolean }>(ctx.q, 'SELECT id, is_active FROM users WHERE id = $1', [userId]);
  if (!user) throw failure('USER_NOT_FOUND', 'The responsible employee does not exist.');
  return cat;
}

async function expenseCashbookEntries(ctx: OpContext, expenseId: string, types: string[]) {
  return (
    await ctx.q.query<{ channel: string; type: string; amount: number; id: string }>(
      `SELECT id, channel, type, amount FROM cashbook WHERE reference_type = 'expense' AND reference_id = $1 AND type = ANY($2::text[])`,
      [expenseId, types]
    )
  ).rows;
}

export const expenseCreate: OpHandler = async (ctx) => {
  requirePerm(ctx, 'expenses.manage');
  const p = ctx.op.payload;
  checkAttachment(p.attachment_url);
  const settings = await getSettings(ctx.q);
  if ((settings.payment_methods as any)[p.payment_method] === false) throw failure('PAYMENT_METHOD_DISABLED', 'The selected payment method is disabled in settings.');
  const dup = await one(ctx.q, 'SELECT id FROM expenses WHERE expense_no = $1', [p.expense_no]);
  if (dup) throw failure('DUPLICATE_DOCUMENT', `Expense number ${p.expense_no} is already used.`);
  const cat = await validateExpenseRefs(ctx, p.category_id, p.responsible_user_id);
  const amount = round2(Number(p.amount));
  if (amount <= 0) throw failure('INVALID_AMOUNT', 'Expense amount must be greater than zero.');
  const expenseDate = validDate(p.expense_date, validDate(ctx.op.created_at, nowIso()));
  const branchId = await getDefaultBranchId(ctx.q);
  const sessionId = await getOrOpenCashSession(ctx.q, ctx.user.id, branchId);

  await ctx.q.query(
    `INSERT INTO expenses (id, expense_no, category_id, description, amount, expense_date, payment_method, responsible_user_id, reference_no, notes, attachment_url, status, recorded_by, created_at, updated_at, version)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'posted',$12,now(),now(),1)`,
    [p.id, p.expense_no, p.category_id, p.description, amount, expenseDate, p.payment_method, p.responsible_user_id, p.reference_no ?? null, p.notes ?? null, p.attachment_url ?? null, ctx.user.id]
  );
  await addCashbook(ctx.q, {
    branchId,
    sessionId,
    entryDate: expenseDate,
    type: 'expense',
    channel: p.payment_method,
    amount: -amount,
    referenceType: 'expense',
    referenceId: p.id,
    description: `${cat.name} - ${p.description}`,
    userId: ctx.user.id,
    deviceId: ctx.op.device_id
  });
  await writeAudit(ctx.q, {
    user_id: ctx.user.id,
    user_name: ctx.user.name,
    action: 'expense.create',
    entity_type: 'expense',
    entity_id: p.id,
    details: { expense_no: p.expense_no, category: cat.name, description: p.description, amount, method: p.payment_method },
    ip_address: ctx.ip ?? null,
    device_id: ctx.op.device_id
  });
  return { id: p.id, expense_no: p.expense_no, amount };
};

export const expenseUpdate: OpHandler = async (ctx) => {
  requirePerm(ctx, 'expenses.manage');
  const p = ctx.op.payload;
  checkAttachment(p.attachment_url);
  const existing = await one<Record<string, any>>(ctx.q, 'SELECT * FROM expenses WHERE id = $1 FOR UPDATE', [p.id]);
  if (!existing) throw failure('NOT_FOUND', 'Expense not found.');
  if (existing.status === 'reversed') throw failure('EXPENSE_REVERSED', 'A reversed expense cannot be edited.');
  checkVersion(ctx, existing, normalizeRow(existing));

  const merged = {
    category_id: p.category_id ?? existing.category_id,
    description: p.description ?? existing.description,
    amount: p.amount !== undefined ? round2(Number(p.amount)) : Number(existing.amount),
    expense_date: p.expense_date ? validDate(p.expense_date, existing.expense_date) : new Date(existing.expense_date).toISOString(),
    payment_method: p.payment_method ?? existing.payment_method,
    responsible_user_id: p.responsible_user_id ?? existing.responsible_user_id,
    reference_no: p.reference_no !== undefined ? p.reference_no : existing.reference_no,
    notes: p.notes !== undefined ? p.notes : existing.notes,
    attachment_url: p.attachment_url !== undefined ? p.attachment_url : existing.attachment_url
  };
  const cat = await validateExpenseRefs(ctx, merged.category_id, merged.responsible_user_id);
  if (merged.amount <= 0) throw failure('INVALID_AMOUNT', 'Expense amount must be greater than zero.');
  const settings = await getSettings(ctx.q);
  if ((settings.payment_methods as any)[merged.payment_method] === false) throw failure('PAYMENT_METHOD_DISABLED', 'The selected payment method is disabled in settings.');

  const changedMoney =
    merged.amount !== Number(existing.amount) ||
    merged.payment_method !== existing.payment_method ||
    merged.expense_date !== new Date(existing.expense_date).toISOString();

  if (changedMoney) {
    // Preserve the original cashbook entry, post a reversing entry in the current session, then post the corrected amount.
    const entries = await expenseCashbookEntries(ctx, p.id, ['expense', 'expense_reversal']);
    const netByChannel = new Map<string, number>();
    for (const e of entries) netByChannel.set(e.channel, round2((netByChannel.get(e.channel) ?? 0) + Number(e.amount)));
    const branchId = await getDefaultBranchId(ctx.q);
    const sessionId = await getOrOpenCashSession(ctx.q, ctx.user.id, branchId);
    for (const [channel, net] of netByChannel) {
      if (Math.abs(net) < 0.005) continue;
      await addCashbook(ctx.q, {
        branchId,
        sessionId,
        type: 'expense_reversal',
        channel: channel as 'cash' | 'mobile_money' | 'bank',
        amount: -net,
        referenceType: 'expense',
        referenceId: p.id,
        description: `Reversal of edited expense ${existing.expense_no}`,
        userId: ctx.user.id,
        deviceId: ctx.op.device_id
      });
    }
    await addCashbook(ctx.q, {
      branchId,
      sessionId,
      entryDate: merged.expense_date,
      type: 'expense',
      channel: merged.payment_method as 'cash' | 'mobile_money' | 'bank',
      amount: -merged.amount,
      referenceType: 'expense',
      referenceId: p.id,
      description: `${cat.name} - ${merged.description} (edited)`,
      userId: ctx.user.id,
      deviceId: ctx.op.device_id
    });
  }

  await ctx.q.query(
    `UPDATE expenses SET category_id=$2, description=$3, amount=$4, expense_date=$5, payment_method=$6, responsible_user_id=$7, reference_no=$8, notes=$9, attachment_url=$10, updated_at=now(), version=version+1 WHERE id=$1`,
    [p.id, merged.category_id, merged.description, merged.amount, merged.expense_date, merged.payment_method, merged.responsible_user_id, merged.reference_no, merged.notes, merged.attachment_url]
  );
  await writeAudit(ctx.q, {
    user_id: ctx.user.id,
    user_name: ctx.user.name,
    action: 'expense.update',
    entity_type: 'expense',
    entity_id: p.id,
    details: {
      expense_no: existing.expense_no,
      before: { description: existing.description, amount: Number(existing.amount), method: existing.payment_method, expense_date: existing.expense_date, category_id: existing.category_id },
      after: { description: merged.description, amount: merged.amount, method: merged.payment_method, expense_date: merged.expense_date, category_id: merged.category_id },
      cashbook_corrected: changedMoney
    },
    ip_address: ctx.ip ?? null,
    device_id: ctx.op.device_id
  });
  return { id: p.id, version: Number(existing.version) + 1 };
};

export const expenseReverse: OpHandler = async (ctx) => {
  requirePerm(ctx, 'expenses.manage');
  const p = ctx.op.payload;
  const existing = await one<Record<string, any>>(ctx.q, 'SELECT * FROM expenses WHERE id = $1 FOR UPDATE', [p.id]);
  if (!existing) throw failure('NOT_FOUND', 'Expense not found.');
  checkVersion(ctx, existing, normalizeRow(existing));
  if (existing.status === 'reversed') throw conflict('ALREADY_PROCESSED', 'This expense has already been reversed.', normalizeRow(existing));

  const entries = await expenseCashbookEntries(ctx, p.id, ['expense', 'expense_reversal']);
  const netByChannel = new Map<string, number>();
  for (const e of entries) netByChannel.set(e.channel, round2((netByChannel.get(e.channel) ?? 0) + Number(e.amount)));
  const branchId = await getDefaultBranchId(ctx.q);
  const sessionId = await getOrOpenCashSession(ctx.q, ctx.user.id, branchId);
  for (const [channel, net] of netByChannel) {
    if (Math.abs(net) < 0.005) continue;
    await addCashbook(ctx.q, {
      branchId,
      sessionId,
      type: 'expense_reversal',
      channel: channel as 'cash' | 'mobile_money' | 'bank',
      amount: -net,
      referenceType: 'expense',
      referenceId: p.id,
      description: `Reversal of expense ${existing.expense_no}: ${p.reason}`,
      userId: ctx.user.id,
      deviceId: ctx.op.device_id
    });
  }
  await ctx.q.query(
    `UPDATE expenses SET status='reversed', reversed_at=now(), reversed_by=$2, reversal_reason=$3, updated_at=now(), version=version+1 WHERE id=$1`,
    [p.id, ctx.user.id, p.reason]
  );
  await writeAudit(ctx.q, {
    user_id: ctx.user.id,
    user_name: ctx.user.name,
    action: 'expense.reverse',
    entity_type: 'expense',
    entity_id: p.id,
    details: { expense_no: existing.expense_no, amount: Number(existing.amount), reason: p.reason },
    ip_address: ctx.ip ?? null,
    device_id: ctx.op.device_id
  });
  return { id: p.id, reversed: true };
};
