import { randomUUID } from 'node:crypto';
import { calculateTotals, round2, salePaymentStatus, taxSettingsFromApp } from '../../../shared/calc';
import { writeAudit } from '../audit';
import { one, type Queryable } from '../db';
import { conflict, failure } from '../errors';
import { getBranch, getDefaultBranchId, getSettings } from '../settings';
import {
  addCashbook,
  applyStockChange,
  checkVersion,
  getOrOpenCashSession,
  requireOwner,
  requirePerm,
  type OpContext,
  type OpHandler
} from './helpers';

interface PreparedLine {
  product_id: string;
  product_name: string;
  product_sku: string | null;
  quantity: number;
  unit_price: number;
  unit_cost: number;
  line_total: number;
  price_override: boolean;
  available: number;
}

async function prepareSaleLines(
  q: Queryable,
  items: Array<{ product_id: string; quantity: number; unit_price: number; price_override?: boolean }>,
  branchId: string,
  user: OpContext['user'],
  force = false
): Promise<PreparedLine[]> {
  const seen = new Set<string>();
  const prepared: PreparedLine[] = [];
  for (const item of items) {
    if (seen.has(item.product_id)) {
      throw failure('DUPLICATE_ITEM', 'Each product can only appear once in a sale.');
    }
    seen.add(item.product_id);
    const prod = await one<{ id: string; name: string; sku: string | null; selling_price: number; status: string }>(
      q,
      'SELECT id, name, sku, selling_price, status FROM products WHERE id = $1',
      [item.product_id]
    );
    if (!prod) throw failure('PRODUCT_NOT_FOUND', 'One of the products in this sale no longer exists.');
    if (prod.status !== 'active') throw failure('PRODUCT_UNAVAILABLE', `${prod.name} is archived and cannot be sold.`);
    const inv = await one<{ quantity: number; avg_cost: number }>(
      q,
      'SELECT quantity, avg_cost FROM inventory WHERE product_id = $1 AND branch_id = $2',
      [item.product_id, branchId]
    );
    const available = Number(inv?.quantity ?? 0);
    const avgCost = Number(inv?.avg_cost ?? 0);
    let override = !!item.price_override;
    const priceMismatch = !override && Math.abs(Number(item.unit_price) - Number(prod.selling_price)) > 0.005;
    const canOverride = user.role_key === 'owner' || user.permissions.has('sales.price_override');
    if (priceMismatch) {
      if (!force) {
        throw conflict(
          'PRICE_CHANGED',
          `The selling price of ${prod.name} changed on another device. Current price: UGX ${Number(prod.selling_price).toLocaleString()}. Apply anyway (if permitted) or discard.`,
          { product_id: prod.id, name: prod.name, selling_price: Number(prod.selling_price), attempted_price: Number(item.unit_price) }
        );
      }
      // Force-applying a stale price is itself a price override and needs the matching permission.
      if (!canOverride) throw failure('FORBIDDEN', 'You do not have permission to apply a changed sale price. Discard this queued sale and enter it again at the current price.');
      override = true;
    }
    if (override && !canOverride) {
      throw failure('FORBIDDEN', 'You do not have permission to change the price of an item during a sale.');
    }
    const appliedPrice = override ? Number(item.unit_price) : Number(prod.selling_price);
    prepared.push({
      product_id: prod.id,
      product_name: prod.name,
      product_sku: prod.sku,
      quantity: Number(item.quantity),
      unit_price: round2(appliedPrice),
      unit_cost: round2(avgCost),
      line_total: round2(appliedPrice * Number(item.quantity)),
      price_override: override,
      available
    });
  }
  return prepared;
}

function assertStockAvailable(lines: PreparedLine[], allowNegative: boolean) {
  if (allowNegative) return;
  for (const line of lines) {
    if (line.quantity > line.available + 0.0001) {
      throw conflict(
        'INSUFFICIENT_STOCK',
        `Not enough stock for ${line.product_name}. Available: ${line.available}, requested: ${line.quantity}. Adjust stock, then retry the sale.`,
        { product_id: line.product_id, name: line.product_name, available: line.available, requested: line.quantity }
      );
    }
  }
}

function validateTenders(
  payments: Array<{ method: string; amount: number; reference?: string | null }>,
  settings: Awaited<ReturnType<typeof getSettings>>
) {
  for (const p of payments) {
    if (p.method === 'credit') throw failure('INVALID_PAYMENT', 'Credit cannot be entered as a cash tender. Use the credit sale request workflow.');
    if (p.method !== 'cash' && p.method !== 'mobile_money' && p.method !== 'bank') throw failure('INVALID_PAYMENT', 'Unknown payment method.');
    if ((settings.payment_methods as any)[p.method] === false) throw failure('PAYMENT_METHOD_DISABLED', `${p.method.replace('_', ' ')} payments are disabled in settings.`);
    if (Number(p.amount) < 0) throw failure('INVALID_PAYMENT', 'Payment amounts cannot be negative.');
  }
}

async function assertUniqueReceipt(q: Queryable, receiptNo: string, saleId: string) {
  const existing = await one<{ id: string; receipt_no: string; total: number }>(q, 'SELECT id, receipt_no, total FROM sales WHERE receipt_no = $1', [receiptNo]);
  if (existing) {
    if (existing.id === saleId) return;
    throw failure('DUPLICATE_RECEIPT', `Receipt number ${receiptNo} is already used by another sale. Void the local sale and enter it again with a new number.`);
  }
}

function resolveSoldAt(ctx: OpContext): string {
  const raw = ctx.op.payload.sold_at || ctx.op.created_at;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return new Date().toISOString();
  // Guard against wildly future-dated device clocks; business records may be entered slightly in the future
  // because of device clock drift, but not more than 24 hours.
  if (d.getTime() > Date.now() + 86400000) return new Date().toISOString();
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

// ------------------------------- Normal sale -------------------------------

export const saleCreate: OpHandler = async (ctx) => {
  requirePerm(ctx, 'sales.process');
  const p = ctx.op.payload;
  const settings = await getSettings(ctx.q);
  const branchId = await resolveBranch(ctx);
  await assertUniqueReceipt(ctx.q, p.receipt_no, p.id);

  const lines = await prepareSaleLines(ctx.q, p.items, branchId, ctx.user, !!ctx.op.force);
  if (Number(p.discount ?? 0) > 0) requirePerm(ctx, 'sales.discount');
  const totals = calculateTotals(lines, Number(p.discount ?? 0), taxSettingsFromApp(settings));
  validateTenders(p.payments, settings);

  const appliedPayments = (p.payments as Array<{ method: 'cash' | 'mobile_money' | 'bank'; amount: number; reference?: string | null }>)
    .map((x) => ({ ...x, amount: round2(Number(x.amount)) }))
    .filter((x) => x.amount > 0.0001);
  const paid = round2(appliedPayments.reduce((s, x) => s + x.amount, 0));
  if (Math.abs(paid - totals.total) > 0.015) {
    if (paid > totals.total) {
      throw failure('PAYMENT_MISMATCH', `Payments (UGX ${paid.toLocaleString()}) exceed the total payable (UGX ${totals.total.toLocaleString()}). Record only the amount applied to the sale; give change outside the payment lines.`);
    }
    throw failure('PAYMENT_MISMATCH', `Payments (UGX ${paid.toLocaleString()}) do not cover the total payable (UGX ${totals.total.toLocaleString()}). Use a credit sale request for the unpaid balance.`);
  }
  if (totals.total > 0 && appliedPayments.length === 0) throw failure('PAYMENT_REQUIRED', 'At least one payment is required.');

  assertStockAvailable(lines, settings.allow_negative_stock);

  const soldAt = resolveSoldAt(ctx);
  const sessionId = await getOrOpenCashSession(ctx.q, ctx.user.id, branchId);

  await ctx.q.query(
    `INSERT INTO sales (id, receipt_no, branch_id, customer_id, cashier_id, device_id, status, subtotal, discount, tax_amount, total,
       amount_paid, credit_amount, payment_status, sold_at, completed_at, notes, pending_payments, created_at, updated_at, version)
     VALUES ($1,$2,$3,$4,$5,$6,'completed',$7,$8,$9,$10,$10,0,'paid',$11,now(),$12,'[]'::jsonb,now(),now(),1)`,
    [p.id, p.receipt_no, branchId, p.customer_id ?? null, ctx.user.id, ctx.op.device_id, totals.subtotal, totals.discount, totals.tax_amount, totals.total, soldAt, p.notes ?? null]
  );

  for (const line of lines) {
    await ctx.q.query(
      `INSERT INTO sale_items (id, sale_id, product_id, product_name, product_sku, quantity, unit_price, unit_cost, line_total, price_override)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [randomUUID(), p.id, line.product_id, line.product_name, line.product_sku, line.quantity, line.unit_price, line.unit_cost, line.line_total, line.price_override]
    );
    await applyStockChange(ctx.q, {
      productId: line.product_id,
      branchId,
      quantity: -line.quantity,
      type: 'sale',
      unitCost: line.unit_cost,
      referenceType: 'sale',
      referenceId: p.id,
      notes: `Sale ${p.receipt_no}`,
      userId: ctx.user.id,
      deviceId: ctx.op.device_id,
      createdAt: soldAt,
      allowNegative: settings.allow_negative_stock
    });
  }

  for (const pay of appliedPayments) {
    const paymentId = randomUUID();
    await ctx.q.query(
      `INSERT INTO payments (id, sale_id, method, amount, reference, received_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [paymentId, p.id, pay.method, pay.amount, pay.reference ?? null, ctx.user.id, soldAt]
    );
    await addCashbook(ctx.q, {
      branchId,
      sessionId,
      entryDate: soldAt,
      type: 'sale',
      channel: pay.method,
      amount: pay.amount,
      referenceType: 'sale',
      referenceId: p.id,
      description: `Sale ${p.receipt_no}`,
      userId: ctx.user.id,
      deviceId: ctx.op.device_id
    });
  }

  await writeAudit(ctx.q, {
    user_id: ctx.user.id,
    user_name: ctx.user.name,
    action: 'sale.create',
    entity_type: 'sale',
    entity_id: p.id,
    details: { receipt_no: p.receipt_no, total: totals.total, paid, payments: appliedPayments.map((x) => ({ method: x.method, amount: x.amount })), items: lines.length },
    ip_address: ctx.ip ?? null,
    device_id: ctx.op.device_id
  });

  return { sale_id: p.id, receipt_no: p.receipt_no, total: totals.total, status: 'completed' };
};

// ------------------------------ Sale refund ------------------------------

function resolveRefundTime(raw: unknown): string {
  if (!raw) return new Date().toISOString();
  const d = new Date(String(raw));
  if (Number.isNaN(d.getTime()) || d.getTime() > Date.now() + 86400000) return new Date().toISOString();
  return d.toISOString();
}

/**
 * Full refund of a completed sale. The goods go back into stock, any unpaid credit balance is
 * cancelled, and the money the customer actually paid is paid back as one cashbook outflow.
 * The sale keeps its receipt number and is marked 'reversed' so it drops out of revenue.
 * A fully unpaid credit sale needs no payment method and makes no cashbook entry.
 */
export const saleRefund: OpHandler = async (ctx) => {
  requirePerm(ctx, 'sales.refund');
  const p = ctx.op.payload;

  const sale = await one<Record<string, any>>(ctx.q, 'SELECT * FROM sales WHERE id = $1 FOR UPDATE', [p.sale_id]);
  if (!sale) throw failure('SALE_NOT_FOUND', 'The sale to refund was not found.');
  if (sale.status === 'reversed') {
    throw conflict('ALREADY_REFUNDED', `Sale ${sale.receipt_no} was already refunded.`, {
      sale_id: sale.id,
      status: sale.status,
      refund_amount: Number(sale.refund_amount ?? 0),
      refunded_at: sale.refunded_at
    });
  }
  if (sale.status !== 'completed') {
    throw failure('SALE_NOT_REFUNDABLE', 'Only completed sales can be refunded. Reject a pending credit request instead.');
  }

  const refundAt = resolveRefundTime(p.refunded_at);
  const items = (await ctx.q.query<Record<string, any>>('SELECT * FROM sale_items WHERE sale_id = $1 ORDER BY created_at', [sale.id])).rows;

  // Lock the customer before the credit sale, in the same order as debt repayments, to avoid deadlocks.
  const creditRef = await one<{ id: string; customer_id: string }>(ctx.q, 'SELECT id, customer_id FROM credit_sales WHERE sale_id = $1', [sale.id]);
  let credit: Record<string, any> | null = null;
  if (creditRef) {
    await ctx.q.query('SELECT id FROM customers WHERE id = $1 FOR UPDATE', [creditRef.customer_id]);
    credit = await one<Record<string, any>>(ctx.q, 'SELECT * FROM credit_sales WHERE id = $1 FOR UPDATE', [creditRef.id]);
  }
  const creditBalance = credit && credit.status === 'approved' ? round2(Number(credit.balance)) : 0;
  const refundAmount = round2(Math.max(0, Number(sale.total) - creditBalance));
  const method = refundAmount > 0.009 ? p.method : null;
  if (refundAmount > 0.009 && !method) {
    throw failure('REFUND_METHOD_REQUIRED', 'Choose how the customer is paid back.');
  }

  if (creditBalance > 0.009 && credit) {
    await ctx.q.query('UPDATE customers SET outstanding_balance = GREATEST(0, outstanding_balance - $2), updated_at = now(), version = version + 1 WHERE id = $1', [
      credit.customer_id,
      creditBalance
    ]);
    await ctx.q.query(`UPDATE credit_sales SET balance = 0, status = 'cancelled', updated_at = now() WHERE id = $1`, [credit.id]);
  }

  for (const item of items) {
    await applyStockChange(ctx.q, {
      productId: item.product_id,
      branchId: sale.branch_id,
      quantity: Number(item.quantity),
      type: 'customer_return',
      unitCost: Number(item.unit_cost),
      referenceType: 'sale_refund',
      referenceId: sale.id,
      notes: `Refund of sale ${sale.receipt_no}`,
      userId: ctx.user.id,
      deviceId: ctx.op.device_id,
      createdAt: refundAt
    });
  }

  if (refundAmount > 0.009) {
    const sessionId = await getOrOpenCashSession(ctx.q, ctx.user.id, sale.branch_id);
    await addCashbook(ctx.q, {
      branchId: sale.branch_id,
      sessionId,
      entryDate: refundAt,
      type: 'refund',
      channel: method,
      amount: -refundAmount,
      referenceType: 'sale_refund',
      referenceId: sale.id,
      description: `Refund of sale ${sale.receipt_no}`,
      userId: ctx.user.id,
      deviceId: ctx.op.device_id
    });
  }

  await ctx.q.query(
    `UPDATE sales SET status = 'reversed', refund_amount = $2, refund_method = $3, refund_reason = $4, refunded_at = $5, refunded_by = $6, updated_at = now(), version = version + 1 WHERE id = $1`,
    [sale.id, refundAmount, method, p.reason ?? null, refundAt, ctx.user.id]
  );

  await writeAudit(ctx.q, {
    user_id: ctx.user.id,
    user_name: ctx.user.name,
    action: 'sale.refund',
    entity_type: 'sale',
    entity_id: sale.id,
    details: {
      receipt_no: sale.receipt_no,
      sale_total: Number(sale.total),
      refund_amount: refundAmount,
      credit_cancelled: creditBalance,
      method,
      reason: p.reason ?? null,
      items_returned: items.length
    },
    ip_address: ctx.ip ?? null,
    device_id: ctx.op.device_id
  });

  return { sale_id: sale.id, receipt_no: sale.receipt_no, status: 'reversed', refund_amount: refundAmount, credit_cancelled: creditBalance, method };
};

// ------------------------------ Credit request ------------------------------

export const creditRequest: OpHandler = async (ctx) => {
  requirePerm(ctx, 'credit.request');
  const p = ctx.op.payload;
  const settings = await getSettings(ctx.q);
  const branchId = await resolveBranch(ctx);
  await assertUniqueReceipt(ctx.q, p.receipt_no, p.id);

  const customer = await one<Record<string, any>>(ctx.q, 'SELECT * FROM customers WHERE id = $1', [p.customer_id]);
  if (!customer) throw failure('CUSTOMER_NOT_FOUND', 'Select a registered customer for a credit sale.');
  if (!customer.is_active) throw failure('CUSTOMER_INACTIVE', 'This customer account is inactive.');

  const lines = await prepareSaleLines(ctx.q, p.items, branchId, ctx.user, !!ctx.op.force);
  if (Number(p.discount ?? 0) > 0) requirePerm(ctx, 'sales.discount');
  const totals = calculateTotals(lines, Number(p.discount ?? 0), taxSettingsFromApp(settings));
  const tenderPayments = (p.payments ?? []) as Array<{ method: 'cash' | 'mobile_money' | 'bank'; amount: number; reference?: string | null }>;
  validateTenders(tenderPayments, settings);
  const appliedPayments = tenderPayments.map((x) => ({ ...x, amount: round2(Number(x.amount)) })).filter((x) => x.amount > 0.0001);
  const nonCredit = round2(appliedPayments.reduce((s, x) => s + x.amount, 0));
  const creditAmount = round2(totals.total - nonCredit);
  if (creditAmount <= 0.009) {
    throw failure('INVALID_CREDIT_SALE', 'A credit sale request needs a credit amount greater than zero. Complete a normal sale when the customer pays in full.');
  }
  if (nonCredit > totals.total + 0.005) {
    throw failure('PAYMENT_MISMATCH', 'Up-front payments cannot exceed the total payable.');
  }
  assertStockAvailable(lines, settings.allow_negative_stock);

  const soldAt = resolveSoldAt(ctx);
  let dueDate: string;
  if (p.due_date) {
    const d = new Date(p.due_date);
    if (Number.isNaN(d.getTime())) throw failure('INVALID_DUE_DATE', 'The credit due date is not valid.');
    dueDate = d.toISOString();
  } else {
    dueDate = new Date(new Date(soldAt).getTime() + Number(settings.credit_default_days || 14) * 86400000).toISOString();
  }

  const creditSaleId = randomUUID();
  const approvalId = randomUUID();

  await ctx.q.query(
    `INSERT INTO sales (id, receipt_no, branch_id, customer_id, cashier_id, device_id, status, subtotal, discount, tax_amount, total,
       amount_paid, credit_amount, payment_status, sold_at, due_date, notes, pending_payments, created_at, updated_at, version)
     VALUES ($1,$2,$3,$4,$5,$6,'pending_credit',$7,$8,$9,$10,0,$11,'pending',$12,$13,$14,$15::jsonb,now(),now(),1)`,
    [p.id, p.receipt_no, branchId, p.customer_id, ctx.user.id, ctx.op.device_id, totals.subtotal, totals.discount, totals.tax_amount, totals.total, creditAmount, soldAt, dueDate, p.notes ?? null, JSON.stringify(appliedPayments)]
  );
  for (const line of lines) {
    await ctx.q.query(
      `INSERT INTO sale_items (id, sale_id, product_id, product_name, product_sku, quantity, unit_price, unit_cost, line_total, price_override)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [randomUUID(), p.id, line.product_id, line.product_name, line.product_sku, line.quantity, line.unit_price, line.unit_cost, line.line_total, line.price_override]
    );
  }
  await ctx.q.query(
    `INSERT INTO credit_sales (id, sale_id, customer_id, principal, amount_paid, balance, status, due_date, created_at, updated_at)
     VALUES ($1,$2,$3,$4,0,$4,'pending',$5,now(),now())`,
    [creditSaleId, p.id, p.customer_id, creditAmount, dueDate]
  );
  const details = {
    sale_id: p.id,
    receipt_no: p.receipt_no,
    customer_id: p.customer_id,
    customer_name: customer.name,
    customer_phone: customer.phone,
    total: totals.total,
    credit_amount: creditAmount,
    non_credit_amount: nonCredit,
    non_credit_payments: appliedPayments,
    item_count: lines.length,
    items: lines.map((l) => ({ name: l.product_name, quantity: l.quantity, unit_price: l.unit_price })),
    due_date: dueDate,
    customer_outstanding: Number(customer.outstanding_balance),
    customer_credit_limit: Number(customer.credit_limit)
  };
  await ctx.q.query(
    `INSERT INTO approvals (id, type, reference_id, status, requested_by, requested_at, details, created_at, updated_at)
     VALUES ($1,'credit_sale',$2,'pending',$3,now(),$4::jsonb,now(),now())`,
    [approvalId, creditSaleId, ctx.user.id, JSON.stringify(details)]
  );
  await writeAudit(ctx.q, {
    user_id: ctx.user.id,
    user_name: ctx.user.name,
    action: 'credit.request',
    entity_type: 'credit_sale',
    entity_id: creditSaleId,
    details: { receipt_no: p.receipt_no, customer: customer.name, credit_amount: creditAmount, total: totals.total },
    ip_address: ctx.ip ?? null,
    device_id: ctx.op.device_id
  });
  return { sale_id: p.id, credit_sale_id: creditSaleId, approval_id: approvalId, total: totals.total, credit_amount: creditAmount, status: 'pending_approval' };
};

// -------------------------- Credit approve / reject --------------------------

export const creditDecide: OpHandler = async (ctx) => {
  // Mandatory rule: every credit sale needs explicit owner approval.
  requireOwner(ctx, 'Only the business owner can approve or reject a credit sale.');
  const p = ctx.op.payload;
  const approval = await one<Record<string, any>>(ctx.q, 'SELECT * FROM approvals WHERE id = $1 FOR UPDATE', [p.approval_id]);
  if (!approval) throw failure('APPROVAL_NOT_FOUND', 'The approval request was not found.');
  if (approval.type !== 'credit_sale') throw failure('WRONG_APPROVAL_TYPE', 'This approval is not a credit sale request.');
  if (approval.status !== 'pending') {
    throw conflict('ALREADY_PROCESSED', `This credit request was already ${approval.status}.`, { id: approval.id, status: approval.status });
  }
  const creditSale = await one<Record<string, any>>(ctx.q, 'SELECT * FROM credit_sales WHERE id = $1 FOR UPDATE', [approval.reference_id]);
  if (!creditSale) throw failure('NOT_FOUND', 'The credit sale for this approval was not found.');
  const sale = await one<Record<string, any>>(ctx.q, 'SELECT * FROM sales WHERE id = $1 FOR UPDATE', [creditSale.sale_id]);
  if (!sale) throw failure('NOT_FOUND', 'The sale for this credit request was not found.');
  if (creditSale.status !== 'pending' || sale.status !== 'pending_credit') {
    throw conflict('ALREADY_PROCESSED', 'This credit sale is no longer waiting for approval.', normalizeCreditState(creditSale, sale));
  }

  const now = new Date().toISOString();

  if (p.decision === 'rejected') {
    await ctx.q.query(
      `UPDATE credit_sales SET status='rejected', approved_by=$2, approved_at=now(), rejection_reason=$3, updated_at=now() WHERE id=$1`,
      [creditSale.id, ctx.user.id, p.notes ?? 'Rejected by owner']
    );
    await ctx.q.query(`UPDATE sales SET status='rejected', updated_at=now(), version=version+1 WHERE id=$1`, [sale.id]);
    await ctx.q.query(
      `UPDATE approvals SET status='rejected', decided_by=$2, decided_at=now(), notes=$3, updated_at=now() WHERE id=$1`,
      [approval.id, ctx.user.id, p.notes ?? null]
    );
    await writeAudit(ctx.q, {
      user_id: ctx.user.id,
      user_name: ctx.user.name,
      action: 'credit.reject',
      entity_type: 'credit_sale',
      entity_id: creditSale.id,
      details: { receipt_no: sale.receipt_no, credit_amount: Number(creditSale.principal), reason: p.notes ?? null },
      ip_address: ctx.ip ?? null,
      device_id: ctx.op.device_id
    });
    return { approval_id: approval.id, credit_sale_id: creditSale.id, status: 'rejected' };
  }

  // Approved: check stock, credit limit, then post the sale atomically.
  const settings = await getSettings(ctx.q);
  const items = (
    await ctx.q.query<Record<string, any>>('SELECT * FROM sale_items WHERE sale_id = $1 ORDER BY created_at', [sale.id])
  ).rows;
  const branchId = sale.branch_id;
  const stockNeeded: Array<{ product_id: string; name: string; quantity: number; available: number }> = [];
  for (const item of items) {
    const inv = await one<{ quantity: number }>(ctx.q, 'SELECT quantity FROM inventory WHERE product_id = $1 AND branch_id = $2 FOR UPDATE', [item.product_id, branchId]);
    const available = Number(inv?.quantity ?? 0);
    if (!settings.allow_negative_stock && Number(item.quantity) > available + 0.0001) {
      throw conflict(
        'INSUFFICIENT_STOCK',
        `Not enough stock for ${item.product_name} to approve this credit sale. Available: ${available}, requested: ${Number(item.quantity)}. Adjust stock, then retry approval.`,
        { product_id: item.product_id, name: item.product_name, available, requested: Number(item.quantity) }
      );
    }
    stockNeeded.push({ product_id: item.product_id, name: item.product_name, quantity: Number(item.quantity), available });
  }

  const customer = await one<Record<string, any>>(ctx.q, 'SELECT * FROM customers WHERE id = $1 FOR UPDATE', [creditSale.customer_id]);
  if (!customer) throw failure('CUSTOMER_NOT_FOUND', 'The customer for this credit sale was not found.');
  const principal = round2(Number(creditSale.principal));
  const limit = Number(customer.credit_limit);
  const outstanding = Number(customer.outstanding_balance);
  const exceedsLimit = outstanding + principal > limit + 0.005;
  if (exceedsLimit && !p.override_limit) {
    throw conflict(
      'CREDIT_LIMIT_EXCEEDED',
      `Approving this sale would take ${customer.name} over the credit limit. Outstanding: UGX ${outstanding.toLocaleString()}, this credit: UGX ${principal.toLocaleString()}, limit: UGX ${limit.toLocaleString()}. Update the limit or approve with an explicit limit override.`,
      { customer_id: customer.id, outstanding_balance: outstanding, credit_limit: limit, credit_amount: principal }
    );
  }

  for (const item of items) {
    await applyStockChange(ctx.q, {
      productId: item.product_id,
      branchId,
      quantity: -Number(item.quantity),
      type: 'sale',
      unitCost: Number(item.unit_cost),
      referenceType: 'sale',
      referenceId: sale.id,
      notes: `Credit sale ${sale.receipt_no} approved`,
      userId: ctx.user.id,
      deviceId: 'server-approval',
      createdAt: now,
      allowNegative: settings.allow_negative_stock
    });
  }

  const tenders = Array.isArray(sale.pending_payments) ? sale.pending_payments : [];
  const sessionId = await getOrOpenCashSession(ctx.q, sale.cashier_id, branchId);
  let paid = 0;
  for (const pay of tenders) {
    const amount = round2(Number(pay.amount));
    if (amount <= 0.0001) continue;
    const method = pay.method as 'cash' | 'mobile_money' | 'bank';
    if (!['cash', 'mobile_money', 'bank'].includes(method)) throw failure('INVALID_PAYMENT', 'Saved payment method is not valid.');
    paid = round2(paid + amount);
    await ctx.q.query(
      `INSERT INTO payments (id, sale_id, method, amount, reference, received_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [randomUUID(), sale.id, method, amount, pay.reference ?? null, sale.cashier_id, now]
    );
    await addCashbook(ctx.q, {
      branchId,
      sessionId,
      entryDate: now,
      type: 'sale',
      channel: method,
      amount,
      referenceType: 'sale',
      referenceId: sale.id,
      description: `Credit sale ${sale.receipt_no} (approved)`,
      userId: ctx.user.id,
      deviceId: ctx.op.device_id
    });
  }

  await ctx.q.query(
    `UPDATE sales SET status='completed', completed_at=now(), amount_paid=$2, payment_status=$3, credit_approved_by=$4, updated_at=now(), version=version+1 WHERE id=$1`,
    [sale.id, paid, salePaymentStatus(Number(sale.total), principal), ctx.user.id]
  );
  await ctx.q.query(
    `UPDATE credit_sales SET status='approved', approved_by=$2, approved_at=now(), updated_at=now() WHERE id=$1`,
    [creditSale.id, ctx.user.id]
  );
  await ctx.q.query(
    `UPDATE customers SET outstanding_balance = outstanding_balance + $2, updated_at=now(), version=version+1 WHERE id=$1`,
    [customer.id, principal]
  );
  const newDetails = {
    ...(approval.details ?? {}),
    override_limit: exceedsLimit && !!p.override_limit,
    approval_notes: p.notes ?? null,
    approved_total: Number(sale.total),
    credit_amount: principal
  };
  await ctx.q.query(
    `UPDATE approvals SET status='approved', decided_by=$2, decided_at=now(), notes=$3, details=$4::jsonb, updated_at=now() WHERE id=$1`,
    [approval.id, ctx.user.id, p.notes ?? null, JSON.stringify(newDetails)]
  );

  await writeAudit(ctx.q, {
    user_id: ctx.user.id,
    user_name: ctx.user.name,
    action: 'credit.approve',
    entity_type: 'credit_sale',
    entity_id: creditSale.id,
    details: {
      receipt_no: sale.receipt_no,
      customer: customer.name,
      credit_amount: principal,
      outstanding_before: outstanding,
      credit_limit: limit,
      limit_overridden: exceedsLimit && !!p.override_limit,
      non_credit_paid: paid
    },
    ip_address: ctx.ip ?? null,
    device_id: ctx.op.device_id
  });

  return { approval_id: approval.id, credit_sale_id: creditSale.id, sale_id: sale.id, status: 'approved', credit_amount: principal };
};

function normalizeCreditState(creditSale: Record<string, any>, sale: Record<string, any>) {
  return {
    credit_sale_id: creditSale.id,
    sale_id: sale.id,
    credit_status: creditSale.status,
    sale_status: sale.status,
    balance: Number(creditSale.balance)
  };
}

// version check is used by master operations; kept here for future partial sale edits.
void checkVersion;
