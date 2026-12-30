import { randomUUID } from 'node:crypto';
import { writeAudit } from '../audit';
import { one } from '../db';
import { failure } from '../errors';
import { getDefaultBranchId } from '../settings';
import { addCashbook, getOrOpenCashSession, nowIso, requirePerm, type OpHandler, round2 } from './helpers';

/**
 * Record a customer debt repayment. The amount is applied to the customer's open credit sales,
 * oldest due date first. Each allocation is preserved in credit_payments.
 */
export const creditRepay: OpHandler = async (ctx) => {
  requirePerm(ctx, 'credit.repay');
  const p = ctx.op.payload;
  const amount = round2(Number(p.amount));
  if (amount <= 0) throw failure('INVALID_AMOUNT', 'Repayment amount must be greater than zero.');

  const customer = await one<Record<string, any>>(ctx.q, 'SELECT * FROM customers WHERE id = $1 FOR UPDATE', [p.customer_id]);
  if (!customer) throw failure('CUSTOMER_NOT_FOUND', 'Customer not found.');
  const outstanding = round2(Number(customer.outstanding_balance));
  if (outstanding <= 0) throw failure('NO_OUTSTANDING_DEBT', `${customer.name} has no outstanding debt.`);
  if (amount > outstanding + 0.009) {
    throw failure('REPAYMENT_EXCEEDS_BALANCE', `Repayment (UGX ${amount.toLocaleString()}) is more than the outstanding balance (UGX ${outstanding.toLocaleString()}).`);
  }

  const params: any[] = [p.customer_id];
  let filter = `customer_id = $1 AND status = 'approved' AND balance > 0.009`;
  if (p.credit_sale_id) {
    params.push(p.credit_sale_id);
    filter += ` AND id = $2`;
  }
  const openSales = (
    await ctx.q.query<Record<string, any>>(
      `SELECT * FROM credit_sales WHERE ${filter} ORDER BY due_date ASC NULLS LAST, created_at ASC FOR UPDATE`,
      params
    )
  ).rows;
  const totalOpen = round2(openSales.reduce((s, cs) => s + Number(cs.balance), 0));
  if (totalOpen + 0.009 < amount) {
    throw failure('REPAYMENT_EXCEEDS_BALANCE', `Repayment is more than the open credit balance (UGX ${totalOpen.toLocaleString()}).`);
  }

  let remaining = amount;
  const allocations: Array<{ credit_sale_id: string; amount: number; balance_after: number; status: string }> = [];
  let first = true;
  let branchId: string | null = null;
  for (const cs of openSales) {
    if (remaining <= 0.0001) break;
    const balance = round2(Number(cs.balance));
    const alloc = round2(Math.min(balance, remaining));
    if (alloc <= 0) continue;
    const newBalance = round2(balance - alloc);
    const newPaid = round2(Number(cs.amount_paid) + alloc);
    const newStatus = newBalance <= 0.009 ? 'paid' : 'approved';
    await ctx.q.query(
      `UPDATE credit_sales SET amount_paid=$2, balance=$3, status=$4, updated_at=now() WHERE id=$1`,
      [cs.id, newPaid, newBalance, newStatus]
    );
    const paymentId = first ? p.id : randomUUID();
    first = false;
    const paidAt = validDate(p.paid_at || ctx.op.created_at) ?? nowIso();
    await ctx.q.query(
      `INSERT INTO credit_payments (id, credit_sale_id, customer_id, amount, method, reference, received_by, paid_at, notes, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,now())`,
      [paymentId, cs.id, p.customer_id, alloc, p.method, p.reference ?? null, ctx.user.id, paidAt, p.notes ?? null]
    );
    allocations.push({ credit_sale_id: cs.id, amount: alloc, balance_after: newBalance, status: newStatus });
    remaining = round2(remaining - alloc);
    if (!branchId) {
      const sale = await one<{ branch_id: string }>(ctx.q, 'SELECT branch_id FROM sales WHERE id = $1', [cs.sale_id]);
      branchId = sale?.branch_id ?? null;
    }
  }
  if (remaining > 0.009) {
    // Should not happen because of the total check, but never leave a partially applied repayment silently.
    throw failure('ALLOCATION_FAILED', 'Could not apply the full repayment to open credit sales.');
  }

  const newOutstanding = round2(Math.max(0, outstanding - amount));
  await ctx.q.query('UPDATE customers SET outstanding_balance=$2, updated_at=now(), version=version+1 WHERE id=$1', [customer.id, newOutstanding]);

  const branch = branchId ?? (await getDefaultBranchId(ctx.q));
  const sessionId = await getOrOpenCashSession(ctx.q, ctx.user.id, branch);
  const paidAt = validDate(p.paid_at || ctx.op.created_at) ?? nowIso();
  await addCashbook(ctx.q, {
    branchId: branch,
    sessionId,
    entryDate: paidAt,
    type: 'credit_repayment',
    channel: p.method,
    amount,
    referenceType: 'credit_repayment',
    referenceId: p.id,
    description: `Debt repayment - ${customer.name}`,
    userId: ctx.user.id,
    deviceId: ctx.op.device_id
  });

  await writeAudit(ctx.q, {
    user_id: ctx.user.id,
    user_name: ctx.user.name,
    action: 'credit.repayment',
    entity_type: 'customer',
    entity_id: customer.id,
    details: { customer: customer.name, amount, method: p.method, reference: p.reference ?? null, allocations, outstanding_before: outstanding, outstanding_after: newOutstanding },
    ip_address: ctx.ip ?? null,
    device_id: ctx.op.device_id
  });

  return { id: p.id, customer_id: customer.id, amount, outstanding_after: newOutstanding, allocations };
};

function validDate(value: unknown): string | null {
  if (!value) return null;
  const d = new Date(String(value));
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}
