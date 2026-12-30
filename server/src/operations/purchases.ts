import { randomUUID } from 'node:crypto';
import { writeAudit } from '../audit';
import { one } from '../db';
import { conflict, failure } from '../errors';
import { getDefaultBranchId, getSettings } from '../settings';
import {
  addCashbook,
  applyStockChange,
  getOrOpenCashSession,
  lockInventory,
  nowIso,
  requirePerm,
  type OpHandler,
  round2
} from './helpers';

function validDate(value: unknown, fallback: string): string {
  if (!value) return fallback;
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? fallback : d.toISOString();
}

export const purchaseCreate: OpHandler = async (ctx) => {
  requirePerm(ctx, 'purchases.manage');
  const p = ctx.op.payload;
  const branchId = await getDefaultBranchId(ctx.q);
  const settings = await getSettings(ctx.q);

  const dup = await one(ctx.q, 'SELECT id FROM purchases WHERE purchase_no = $1', [p.purchase_no]);
  if (dup) throw failure('DUPLICATE_DOCUMENT', `Purchase number ${p.purchase_no} is already used.`);

  let supplier: Record<string, any> | null = null;
  if (p.supplier_id) {
    supplier = await one<Record<string, any>>(ctx.q, 'SELECT * FROM suppliers WHERE id = $1 FOR UPDATE', [p.supplier_id]);
    if (!supplier) throw failure('SUPPLIER_NOT_FOUND', 'The selected supplier does not exist.');
  }

  // Validate items and compute the total from the captured purchase prices.
  const seen = new Set<string>();
  const lines: Array<{ product_id: string; name: string; quantity: number; unit_cost: number; line_total: number }> = [];
  for (const item of p.items) {
    if (seen.has(item.product_id)) throw failure('DUPLICATE_ITEM', 'Each product can only appear once in a purchase. Combine the quantities.');
    seen.add(item.product_id);
    const prod = await one<{ id: string; name: string }>(ctx.q, 'SELECT id, name FROM products WHERE id = $1', [item.product_id]);
    if (!prod) throw failure('PRODUCT_NOT_FOUND', 'One of the products in this purchase no longer exists.');
    const qty = Number(item.quantity);
    const cost = round2(Number(item.unit_cost));
    lines.push({ product_id: prod.id, name: prod.name, quantity: qty, unit_cost: cost, line_total: round2(qty * cost) });
  }
  const total = round2(lines.reduce((s, l) => s + l.line_total, 0));
  const paid = round2(Number(p.paid_amount ?? 0));
  if (paid > total + 0.005) throw failure('PAYMENT_MISMATCH', 'Amount paid cannot be more than the purchase total.');
  if (paid > 0 && (settings.payment_methods as any)[p.payment_method] === false) {
    throw failure('PAYMENT_METHOD_DISABLED', 'The selected payment method is disabled in settings.');
  }
  if (!supplier && paid < total - 0.005) {
    throw failure('SUPPLIER_REQUIRED', 'Select a supplier to record an unpaid balance. A purchase without a supplier must be fully paid.');
  }

  const purchaseDate = validDate(p.purchase_date, validDate(ctx.op.created_at, nowIso()));
  await ctx.q.query(
    `INSERT INTO purchases (id, purchase_no, supplier_id, invoice_no, purchase_date, subtotal, total, paid_amount, return_total, payment_method, notes, recorded_by, created_at, updated_at, version)
     VALUES ($1,$2,$3,$4,$5,$6,$6,$7,0,$8,$9,$10,now(),now(),1)`,
    [p.id, p.purchase_no, p.supplier_id ?? null, p.invoice_no ?? null, purchaseDate, total, paid, p.payment_method ?? 'cash', p.notes ?? null, ctx.user.id]
  );

  for (const line of lines) {
    await ctx.q.query(
      `INSERT INTO purchase_items (id, purchase_id, product_id, product_name, quantity, returned_qty, unit_cost, line_total, created_at)
       VALUES ($1,$2,$3,$4,$5,0,$6,$7,now())`,
      [randomUUID(), p.id, line.product_id, line.name, line.quantity, line.unit_cost, line.line_total]
    );
    const before = await lockInventory(ctx.q, line.product_id, branchId);
    const newQty = before.quantity + line.quantity;
    const newAvg = newQty > 0 ? round2((before.quantity * before.avg_cost + line.quantity * line.unit_cost) / newQty) : line.unit_cost;
    await applyStockChange(
      ctx.q,
      {
        productId: line.product_id,
        branchId,
        quantity: line.quantity,
        type: 'purchase',
        unitCost: line.unit_cost,
        referenceType: 'purchase',
        referenceId: p.id,
        notes: `Purchase ${p.purchase_no}${p.invoice_no ? ` / invoice ${p.invoice_no}` : ''}`,
        userId: ctx.user.id,
        deviceId: ctx.op.device_id,
        createdAt: purchaseDate
      },
      { newAvgCost: newAvg }
    );
  }

  let supplierBalance: number | null = null;
  if (supplier) {
    const newBalance = round2(Number(supplier.balance) + (total - paid));
    await ctx.q.query('UPDATE suppliers SET balance=$2, updated_at=now(), version=version+1 WHERE id=$1', [supplier.id, newBalance]);
    supplierBalance = newBalance;
  }

  if (paid > 0.0001) {
    const sessionId = await getOrOpenCashSession(ctx.q, ctx.user.id, branchId);
    if (supplier) {
      await ctx.q.query(
        `INSERT INTO supplier_payments (id, supplier_id, purchase_id, amount, method, reference, paid_at, notes, recorded_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,now())`,
        [randomUUID(), supplier.id, p.id, paid, p.payment_method ?? 'cash', p.invoice_no ?? null, purchaseDate, `Up-front payment for purchase ${p.purchase_no}`, ctx.user.id]
      );
    }
    await addCashbook(ctx.q, {
      branchId,
      sessionId,
      entryDate: purchaseDate,
      type: 'supplier_payment',
      channel: p.payment_method ?? 'cash',
      amount: -paid,
      referenceType: 'purchase',
      referenceId: p.id,
      description: supplier ? `Purchase ${p.purchase_no} - ${supplier.name}` : `Cash purchase ${p.purchase_no}`,
      userId: ctx.user.id,
      deviceId: ctx.op.device_id
    });
  }

  await writeAudit(ctx.q, {
    user_id: ctx.user.id,
    user_name: ctx.user.name,
    action: 'purchase.create',
    entity_type: 'purchase',
    entity_id: p.id,
    details: { purchase_no: p.purchase_no, supplier: supplier?.name ?? null, total, paid, items: lines.map((l) => ({ product: l.name, quantity: l.quantity, unit_cost: l.unit_cost })) },
    ip_address: ctx.ip ?? null,
    device_id: ctx.op.device_id
  });

  return { id: p.id, purchase_no: p.purchase_no, total, paid_amount: paid, supplier_balance: supplierBalance };
};

export const purchaseReturn: OpHandler = async (ctx) => {
  requirePerm(ctx, 'purchases.manage');
  const p = ctx.op.payload;
  const purchase = await one<Record<string, any>>(ctx.q, 'SELECT * FROM purchases WHERE id = $1 FOR UPDATE', [p.purchase_id]);
  if (!purchase) throw failure('NOT_FOUND', 'Purchase not found.');
  const settings = await getSettings(ctx.q);
  const branchId = await getDefaultBranchId(ctx.q);

  const seen = new Set<string>();
  let returnTotal = 0;
  const returned: Array<{ purchase_item_id: string; product_id: string; product_name: string; quantity: number; unit_cost: number }> = [];

  for (const req of p.items) {
    if (seen.has(req.purchase_item_id)) throw failure('DUPLICATE_ITEM', 'Each purchase line can only be returned once per request.');
    seen.add(req.purchase_item_id);
    const item = await one<Record<string, any>>(ctx.q, 'SELECT * FROM purchase_items WHERE id = $1 AND purchase_id = $2 FOR UPDATE', [req.purchase_item_id, purchase.id]);
    if (!item) throw failure('ITEM_NOT_FOUND', 'A purchase line in this return does not belong to the purchase.');
    const qty = Number(req.quantity);
    const remainingReturnable = Number(item.quantity) - Number(item.returned_qty);
    if (qty > remainingReturnable + 0.0001) {
      throw failure('RETURN_EXCEEDS_PURCHASE', `Cannot return ${qty} of ${item.product_name}; only ${remainingReturnable} can still be returned.`);
    }
    const lineReturn = round2(qty * Number(item.unit_cost));
    returnTotal = round2(returnTotal + lineReturn);
    returned.push({ purchase_item_id: item.id, product_id: item.product_id, product_name: item.product_name, quantity: qty, unit_cost: Number(item.unit_cost) });
  }
  if (returnTotal <= 0) throw failure('INVALID_RETURN', 'The return value must be greater than zero.');

  for (const r of returned) {
    await applyStockChange(ctx.q, {
      productId: r.product_id,
      branchId,
      quantity: -r.quantity,
      type: 'purchase_return',
      unitCost: r.unit_cost,
      referenceType: 'purchase_return',
      referenceId: purchase.id,
      notes: `Purchase return ${purchase.purchase_no}${p.notes ? ` - ${p.notes}` : ''}`,
      userId: ctx.user.id,
      deviceId: ctx.op.device_id,
      allowNegative: false // returned goods must physically exist in stock
    });
    await ctx.q.query('UPDATE purchase_items SET returned_qty = returned_qty + $2 WHERE id = $1', [r.purchase_item_id, r.quantity]);
  }

  const newTotal = round2(Number(purchase.return_total) + returnTotal);
  await ctx.q.query('UPDATE purchases SET return_total=$2, updated_at=now(), version=version+1 WHERE id=$1', [purchase.id, newTotal]);

  let supplierBalance: number | null = null;
  if (purchase.supplier_id) {
    const sup = await one<Record<string, any>>(ctx.q, 'SELECT * FROM suppliers WHERE id = $1 FOR UPDATE', [purchase.supplier_id]);
    if (sup) {
      supplierBalance = round2(Number(sup.balance) - returnTotal);
      await ctx.q.query('UPDATE suppliers SET balance=$2, updated_at=now(), version=version+1 WHERE id=$1', [sup.id, supplierBalance]);
    }
  } else {
    // Cash purchase: the supplier refunds cash over the counter.
    const sessionId = await getOrOpenCashSession(ctx.q, ctx.user.id, branchId);
    await addCashbook(ctx.q, {
      branchId,
      sessionId,
      type: 'adjustment',
      channel: 'cash',
      amount: returnTotal,
      referenceType: 'purchase_return',
      referenceId: purchase.id,
      description: `Cash refund for purchase return ${purchase.purchase_no}`,
      userId: ctx.user.id,
      deviceId: ctx.op.device_id
    });
  }

  await writeAudit(ctx.q, {
    user_id: ctx.user.id,
    user_name: ctx.user.name,
    action: 'purchase.return',
    entity_type: 'purchase',
    entity_id: purchase.id,
    details: { purchase_no: purchase.purchase_no, return_total: returnTotal, items: returned, notes: p.notes ?? null, supplier_balance: supplierBalance },
    ip_address: ctx.ip ?? null,
    device_id: ctx.op.device_id
  });

  return { purchase_id: purchase.id, return_total: returnTotal, supplier_balance: supplierBalance, stock_allow_negative: settings.allow_negative_stock };
};

export const supplierPayment: OpHandler = async (ctx) => {
  requirePerm(ctx, 'purchases.manage');
  const p = ctx.op.payload;
  const amount = round2(Number(p.amount));
  if (amount <= 0) throw failure('INVALID_AMOUNT', 'Payment amount must be greater than zero.');
  const settings = await getSettings(ctx.q);
  if ((settings.payment_methods as any)[p.method] === false) throw failure('PAYMENT_METHOD_DISABLED', 'The selected payment method is disabled in settings.');

  const supplier = await one<Record<string, any>>(ctx.q, 'SELECT * FROM suppliers WHERE id = $1 FOR UPDATE', [p.supplier_id]);
  if (!supplier) throw failure('SUPPLIER_NOT_FOUND', 'Supplier not found.');
  const balance = round2(Number(supplier.balance));
  if (balance <= 0.009) throw failure('NO_SUPPLIER_BALANCE', `${supplier.name} has no outstanding balance to pay.`);
  if (amount > balance + 0.009) {
    throw conflict('SUPPLIER_BALANCE_EXCEEDED', `Payment (UGX ${amount.toLocaleString()}) is more than the outstanding balance (UGX ${balance.toLocaleString()}).`, {
      supplier_id: supplier.id,
      name: supplier.name,
      balance
    });
  }
  if (p.purchase_id) {
    const purchase = await one<{ id: string; supplier_id: string | null }>(ctx.q, 'SELECT id, supplier_id FROM purchases WHERE id = $1', [p.purchase_id]);
    if (!purchase || purchase.supplier_id !== supplier.id) throw failure('PURCHASE_NOT_FOUND', 'The linked purchase does not belong to this supplier.');
  }

  const paidAt = validDate(p.paid_at, validDate(ctx.op.created_at, nowIso()));
  const branchId = await getDefaultBranchId(ctx.q);
  const sessionId = await getOrOpenCashSession(ctx.q, ctx.user.id, branchId);
  await ctx.q.query(
    `INSERT INTO supplier_payments (id, supplier_id, purchase_id, amount, method, reference, paid_at, notes, recorded_by, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,now())`,
    [p.id, supplier.id, p.purchase_id ?? null, amount, p.method, p.reference ?? null, paidAt, p.notes ?? null, ctx.user.id]
  );
  const newBalance = round2(balance - amount);
  await ctx.q.query('UPDATE suppliers SET balance=$2, updated_at=now(), version=version+1 WHERE id=$1', [supplier.id, newBalance]);
  await addCashbook(ctx.q, {
    branchId,
    sessionId,
    entryDate: paidAt,
    type: 'supplier_payment',
    channel: p.method,
    amount: -amount,
    referenceType: 'supplier_payment',
    referenceId: p.id,
    description: `Payment to supplier ${supplier.name}${p.reference ? ` (${p.reference})` : ''}`,
    userId: ctx.user.id,
    deviceId: ctx.op.device_id
  });
  await writeAudit(ctx.q, {
    user_id: ctx.user.id,
    user_name: ctx.user.name,
    action: 'supplier.payment',
    entity_type: 'supplier',
    entity_id: supplier.id,
    details: { supplier: supplier.name, amount, method: p.method, reference: p.reference ?? null, balance_before: balance, balance_after: newBalance },
    ip_address: ctx.ip ?? null,
    device_id: ctx.op.device_id
  });
  return { id: p.id, supplier_id: supplier.id, balance_after: newBalance };
};
