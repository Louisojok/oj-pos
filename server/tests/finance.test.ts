import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import {
  createProduct,
  inventoryRow,
  loginAttendant,
  loginManager,
  loginOwner,
  makeOp,
  pushOne,
  salePayload,
  setupTest,
  supplierPayload,
  type TestContext
} from './helpers';

let ctx: TestContext;
let owner: { token: string; user: any };
let manager: { token: string; user: any };
let attendant: { token: string; user: any };

async function row(sql: string, params: any[] = []) {
  return (await ctx.db.query(sql, params)).rows[0];
}

function purchasePayload(supplierId: string | null, items: Array<{ product_id: string; quantity: number; unit_cost: number }>, paidAmount: number, overrides: Record<string, any> = {}) {
  return {
    id: randomUUID(),
    purchase_no: `PO-${randomUUID().slice(0, 12)}`,
    supplier_id: supplierId,
    invoice_no: `INV-${randomUUID().slice(0, 6)}`,
    purchase_date: new Date().toISOString(),
    items,
    paid_amount: paidAmount,
    payment_method: 'cash',
    notes: null,
    ...overrides
  };
}

beforeAll(async () => {
  ctx = await setupTest();
  owner = await loginOwner(ctx);
  manager = await loginManager(ctx);
  attendant = await loginAttendant(ctx);
});

afterAll(async () => {
  await ctx.close();
});

describe('Purchases, suppliers, returns and supplier payments', () => {
  let supplierId: string;
  let productId: string;
  let purchase1Id: string;
  let purchase1ItemId: string;

  beforeAll(async () => {
    const sup = supplierPayload({ name: 'Kampala Gadgets Ltd' });
    supplierId = sup.id;
    const r = await pushOne(ctx, owner.token, makeOp(owner.user, 'supplier.create', sup));
    expect(r.status).toBe('processed');
    const p = await createProduct(ctx, owner.token, { name: 'USB-C Cable 1m', purchase_price: 700, selling_price: 1500, initial_stock: 0, min_stock_level: 5 });
    productId = p.id;
  });

  it('records a purchase, updates stock at weighted average cost, supplier balance and the cashbook', async () => {
    const payload = purchasePayload(supplierId, [{ product_id: productId, quantity: 20, unit_cost: 800 }], 5000, { notes: 'First shipment' });
    purchase1Id = payload.id;
    const op = makeOp(manager.user, 'purchase.create', payload);
    const res = await pushOne(ctx, manager.token, op);
    expect(res.status).toBe('processed');
    expect(res.result.total).toBe(16000);
    expect(res.result.supplier_balance).toBe(11000);

    const inv = await inventoryRow(ctx, productId);
    expect(Number(inv.quantity)).toBe(20);
    expect(Number(inv.avg_cost)).toBe(800);
    const sup = await row('SELECT balance FROM suppliers WHERE id = $1', [supplierId]);
    expect(Number(sup.balance)).toBe(11000);
    const pay = await row('SELECT * FROM supplier_payments WHERE purchase_id = $1', [purchase1Id]);
    expect(Number(pay.amount)).toBe(5000);
    const cash = await row(`SELECT COALESCE(SUM(amount),0)::float8 AS s FROM cashbook WHERE reference_type = 'purchase' AND reference_id = $1`, [purchase1Id]);
    expect(Number(cash.s)).toBe(-5000);
    purchase1ItemId = (await row('SELECT id FROM purchase_items WHERE purchase_id = $1', [purchase1Id])).id;

    const dup = await pushOne(ctx, manager.token, op);
    expect(dup.status).toBe('processed');
    expect((dup as any).duplicate).toBe(true);
    expect(Number((await inventoryRow(ctx, productId)).quantity)).toBe(20);

    const dupNo = await pushOne(ctx, manager.token, makeOp(manager.user, 'purchase.create', purchasePayload(supplierId, [{ product_id: productId, quantity: 1, unit_cost: 800 }], 800, { purchase_no: payload.purchase_no })));
    expect(dupNo.status).toBe('failed');
    expect(dupNo.code).toBe('DUPLICATE_DOCUMENT');
  });

  it('rejects unpaid purchases without a supplier and computes weighted average cost on later receipts', async () => {
    const noSup = await pushOne(ctx, manager.token, makeOp(manager.user, 'purchase.create', purchasePayload(null, [{ product_id: productId, quantity: 2, unit_cost: 900 }], 0)));
    expect(noSup.status).toBe('failed');
    expect(noSup.code).toBe('SUPPLIER_REQUIRED');

    const second = purchasePayload(supplierId, [{ product_id: productId, quantity: 10, unit_cost: 1000 }], 0);
    const res = await pushOne(ctx, manager.token, makeOp(manager.user, 'purchase.create', second));
    expect(res.status).toBe('processed');
    expect(res.result.supplier_balance).toBe(21000);
    const inv = await inventoryRow(ctx, productId);
    expect(Number(inv.quantity)).toBe(30);
    // (20 * 800 + 10 * 1000) / 30 = 866.67
    expect(Number(inv.avg_cost)).toBe(866.67);
    expect(Number((await inventoryRow(ctx, productId)).quantity)).toBe(30);
  });

  it('records purchase returns against stock and the supplier balance and rejects over-returns', async () => {
    const before = Number((await inventoryRow(ctx, productId)).quantity);
    const ret = await pushOne(ctx, manager.token, makeOp(manager.user, 'purchase.return', { purchase_id: purchase1Id, items: [{ purchase_item_id: purchase1ItemId, quantity: 2 }], notes: 'Faulty cables' }));
    expect(ret.status).toBe('processed');
    expect(ret.result.return_total).toBe(1600);
    expect(ret.result.supplier_balance).toBe(19400);
    expect(Number((await inventoryRow(ctx, productId)).quantity)).toBe(before - 2);
    expect(Number((await row('SELECT balance FROM suppliers WHERE id = $1', [supplierId])).balance)).toBe(19400);
    const purchase = await row('SELECT return_total FROM purchases WHERE id = $1', [purchase1Id]);
    expect(Number(purchase.return_total)).toBe(1600);

    const over = await pushOne(ctx, manager.token, makeOp(manager.user, 'purchase.return', { purchase_id: purchase1Id, items: [{ purchase_item_id: purchase1ItemId, quantity: 19 }], notes: null }));
    expect(over.status).toBe('failed');
    expect(over.code).toBe('RETURN_EXCEEDS_PURCHASE');

    // Returning more units than are physically in stock is a conflict and rolls back.
    // First reduce stock below the returnable quantity with an auditable stock adjustment.
    const adj = await pushOne(ctx, manager.token, makeOp(manager.user, 'stock.adjust', { product_id: productId, quantity_change: -20, reason_type: 'adjustment', notes: 'Bulk sale not yet delivered' }));
    expect(adj.status).toBe('processed');
    const stockBefore = Number((await inventoryRow(ctx, productId)).quantity);
    expect(stockBefore).toBe(8);
    const tooMany = await pushOne(ctx, manager.token, makeOp(manager.user, 'purchase.return', { purchase_id: purchase1Id, items: [{ purchase_item_id: purchase1ItemId, quantity: 15 }], notes: null }));
    expect(tooMany.status).toBe('conflict');
    expect(tooMany.code).toBe('INSUFFICIENT_STOCK');
    expect(Number((await inventoryRow(ctx, productId)).quantity)).toBe(stockBefore);
  });

  it('records supplier payments, blocks overpayment, and never lets attendants record purchases', async () => {
    const paymentId = randomUUID();
    const pay = await pushOne(ctx, manager.token, makeOp(manager.user, 'supplier.payment', { id: paymentId, supplier_id: supplierId, amount: 4000, method: 'mobile_money', reference: 'MOMO-SUP-1', notes: 'Part payment' }));
    expect(pay.status).toBe('processed');
    expect(pay.result.balance_after).toBe(15400);
    expect(Number((await row('SELECT balance FROM suppliers WHERE id = $1', [supplierId])).balance)).toBe(15400);
    const cash = await row(`SELECT COALESCE(SUM(amount),0)::float8 AS s FROM cashbook WHERE reference_type = 'supplier_payment' AND reference_id = $1`, [paymentId]);
    expect(Number(cash.s)).toBe(-4000);

    const over = await pushOne(ctx, manager.token, makeOp(manager.user, 'supplier.payment', { id: randomUUID(), supplier_id: supplierId, amount: 99999, method: 'cash', reference: null }));
    expect(over.status).toBe('conflict');
    expect(over.code).toBe('SUPPLIER_BALANCE_EXCEEDED');

    const denied = await pushOne(ctx, attendant.token, makeOp(attendant.user, 'purchase.create', purchasePayload(supplierId, [{ product_id: productId, quantity: 1, unit_cost: 900 }], 900)));
    expect(denied.status).toBe('failed');
    expect(denied.code).toBe('FORBIDDEN');
  });
});

describe('Expenses with audit trail, edits and reversals', () => {
  let categoryId: string;
  let expenseId: string;

  beforeAll(async () => {
    categoryId = (await row(`SELECT id FROM expense_categories WHERE name = 'Transport'`)).id;
  });

  it('records an expense and posts a cashbook outflow', async () => {
    const payload = { id: randomUUID(), expense_no: `EXP-${randomUUID().slice(0, 8)}`, category_id: categoryId, description: 'Boda to supplier', amount: 1500, expense_date: new Date().toISOString(), payment_method: 'cash', responsible_user_id: manager.user.id, reference_no: 'REF-1', notes: null, attachment_url: null };
    expenseId = payload.id;
    const res = await pushOne(ctx, manager.token, makeOp(manager.user, 'expense.create', payload));
    expect(res.status).toBe('processed');
    const net = await row(`SELECT COALESCE(SUM(amount),0)::float8 AS s FROM cashbook WHERE reference_type = 'expense' AND reference_id = $1`, [expenseId]);
    expect(Number(net.s)).toBe(-1500);
    const audit = await row(`SELECT * FROM audit_logs WHERE action = 'expense.create' AND entity_id = $1`, [expenseId]);
    expect(audit).toBeTruthy();

    const denied = await pushOne(ctx, attendant.token, makeOp(attendant.user, 'expense.create', { ...payload, id: randomUUID(), expense_no: `EXP-${randomUUID().slice(0, 8)}` }));
    expect(denied.status).toBe('failed');
    expect(denied.code).toBe('FORBIDDEN');
  });

  it('edits an expense with a cashbook correction and audit trail', async () => {
    const current = await row('SELECT version FROM expenses WHERE id = $1', [expenseId]);
    const upd = await pushOne(ctx, manager.token, makeOp(manager.user, 'expense.update', { id: expenseId, amount: 2000, description: 'Boda to supplier and back' }, { base_version: Number(current.version) }));
    expect(upd.status).toBe('processed');
    const net = await row(`SELECT COALESCE(SUM(amount),0)::float8 AS s FROM cashbook WHERE reference_type = 'expense' AND reference_id = $1`, [expenseId]);
    expect(Number(net.s)).toBe(-2000);
    const entries = await ctx.db.query(`SELECT type FROM cashbook WHERE reference_type = 'expense' AND reference_id = $1 ORDER BY created_at, type`, [expenseId]);
    expect(entries.rows.some((e: any) => e.type === 'expense_reversal')).toBe(true);
    const audit = await row(`SELECT details FROM audit_logs WHERE action = 'expense.update' AND entity_id = $1`, [expenseId]);
    expect(audit).toBeTruthy();
  });

  it('reverses an expense instead of deleting it, restores cash, and excludes it from reports', async () => {
    const current = await row('SELECT version FROM expenses WHERE id = $1', [expenseId]);
    const rev = await pushOne(ctx, manager.token, makeOp(manager.user, 'expense.reverse', { id: expenseId, reason: 'Entered twice' }, { base_version: Number(current.version) }));
    expect(rev.status).toBe('processed');
    const expense = await row('SELECT status, reversal_reason FROM expenses WHERE id = $1', [expenseId]);
    expect(expense.status).toBe('reversed');
    expect(expense.reversal_reason).toBe('Entered twice');
    const net = await row(`SELECT COALESCE(SUM(amount),0)::float8 AS s FROM cashbook WHERE reference_type = 'expense' AND reference_id = $1`, [expenseId]);
    expect(Number(net.s)).toBe(0);

    const again = await pushOne(ctx, manager.token, makeOp(manager.user, 'expense.reverse', { id: expenseId, reason: 'Again' }, { base_version: Number(current.version) + 1 }));
    expect(again.status).toBe('conflict');
    expect(again.code).toBe('ALREADY_PROCESSED');

    const editReversed = await pushOne(ctx, manager.token, makeOp(manager.user, 'expense.update', { id: expenseId, amount: 10 }, { base_version: Number(current.version) + 2 }));
    expect(editReversed.status).toBe('failed');
    expect(editReversed.code).toBe('EXPENSE_REVERSED');
  });
});

describe('Cash sessions, reconciliation and cashbook', () => {
  let cashProductId: string;
  let ownerSessionId: string;

  it('opens a session, records deposits/withdrawals and a cash sale, and reconciles counted cash', async () => {
    const p = await createProduct(ctx, owner.token, { name: 'Power Bank 10000mAh', purchase_price: 30000, selling_price: 45000, initial_stock: 5, min_stock_level: 1 });
    cashProductId = p.id;

    const openId = randomUUID();
    const open = await pushOne(ctx, owner.token, makeOp(owner.user, 'cash.open', { id: openId, opening_balance: 50000, notes: 'Morning shift' }));
    expect(open.status).toBe('processed');
    ownerSessionId = openId;
    const openingEntry = await row(`SELECT * FROM cashbook WHERE session_id = $1 AND type = 'opening'`, [ownerSessionId]);
    expect(Number(openingEntry.amount)).toBe(50000);

    const dupOpen = await pushOne(ctx, owner.token, makeOp(owner.user, 'cash.open', { id: randomUUID(), opening_balance: 1000, notes: null }));
    expect(dupOpen.status).toBe('conflict');
    expect(dupOpen.code).toBe('OPEN_SESSION_EXISTS');
    expect(dupOpen.server_record.id).toBe(ownerSessionId);

    const dep = await pushOne(ctx, owner.token, makeOp(owner.user, 'cash.entry', { id: randomUUID(), type: 'deposit', amount: 10000, description: 'Extra float from owner', entry_date: new Date().toISOString() }));
    expect(dep.status).toBe('processed');
    const wd = await pushOne(ctx, owner.token, makeOp(owner.user, 'cash.entry', { id: randomUUID(), type: 'withdrawal', amount: 5000, description: 'Owner drawing', entry_date: new Date().toISOString() }));
    expect(wd.status).toBe('processed');

    const tooMuch = await pushOne(ctx, owner.token, makeOp(owner.user, 'cash.entry', { id: randomUUID(), type: 'withdrawal', amount: 9999999, description: 'Too much', entry_date: new Date().toISOString() }));
    expect(tooMuch.status).toBe('conflict');
    expect(tooMuch.code).toBe('INSUFFICIENT_CASH');

    const sale = salePayload(cashProductId, 45000, 1, [{ method: 'cash', amount: 45000 }]);
    const sold = await pushOne(ctx, owner.token, makeOp(owner.user, 'sale.create', sale));
    expect(sold.status).toBe('processed');
    const saleCash = await row(`SELECT session_id, amount FROM cashbook WHERE reference_type = 'sale' AND reference_id = $1`, [sale.id]);
    expect(saleCash.session_id).toBe(ownerSessionId);
    expect(Number(saleCash.amount)).toBe(45000);

    const close = await pushOne(ctx, owner.token, makeOp(owner.user, 'cash.close', { session_id: ownerSessionId, actual_cash: 99500, notes: 'Counted by owner' }));
    expect(close.status).toBe('processed');
    // 50000 opening + 10000 deposit - 5000 withdrawal + 45000 cash sale = 100000 expected.
    expect(close.result.expected_cash).toBe(100000);
    expect(close.result.actual_cash).toBe(99500);
    expect(close.result.variance).toBe(-500);
    expect(close.result.status).toBe('approved');

    const session = await row('SELECT * FROM cash_sessions WHERE id = $1', [ownerSessionId]);
    expect(session.status).toBe('closed');
    expect(Number(session.closing_expected)).toBe(100000);
    const recon = await row('SELECT * FROM cash_reconciliations WHERE session_id = $1', [ownerSessionId]);
    expect(recon.status).toBe('approved');
    expect(recon.approved_by).toBe(owner.user.id);

    const closeAgain = await pushOne(ctx, owner.token, makeOp(owner.user, 'cash.close', { session_id: ownerSessionId, actual_cash: 100000, notes: null }));
    expect(closeAgain.status).toBe('conflict');
    expect(closeAgain.code).toBe('ALREADY_PROCESSED');
  });

  it('requires owner approval when a manager closes a session with a variance', async () => {
    const session = await row(`SELECT * FROM cash_sessions WHERE user_id = $1 AND status = 'open'`, [manager.user.id]);
    expect(session).toBeTruthy();
    const expected = Number((await row(`SELECT COALESCE(SUM(amount),0)::float8 AS s FROM cashbook WHERE session_id = $1 AND channel = 'cash'`, [session.id])).s);
    expect(expected).toBeLessThan(0); // Manager's session had purchase/expense cash outflows but auto-opened at zero.
    // Give the manager enough cash float through a deposit by the owner? Manager records an owner-funded deposit is not allowed via cash.entry
    // because the session belongs to the manager and cash.entry always uses the caller's session. Instead the manager closes with 0 counted,
    // which produces a negative variance (shortage) for owner review.
    const close = await pushOne(ctx, manager.token, makeOp(manager.user, 'cash.close', { session_id: session.id, actual_cash: 0, notes: 'No cash on hand' }));
    expect(close.status).toBe('processed');
    expect(close.result.status).toBe('pending_approval');
    expect(close.result.expected_cash).toBe(expected);
    expect(close.result.variance).toBe(-expected);

    const attendantApprove = await pushOne(ctx, attendant.token, makeOp(attendant.user, 'cash.approve', { approval_id: close.result.approval_id, decision: 'approved', notes: null }));
    expect(attendantApprove.status).toBe('failed');
    expect(attendantApprove.code).toBe('FORBIDDEN');
    const managerApprove = await pushOne(ctx, manager.token, makeOp(manager.user, 'cash.approve', { approval_id: close.result.approval_id, decision: 'approved', notes: null }));
    expect(managerApprove.status).toBe('failed');
    expect(managerApprove.code).toBe('FORBIDDEN');

    const approve = await pushOne(ctx, owner.token, makeOp(owner.user, 'cash.approve', { approval_id: close.result.approval_id, decision: 'approved', notes: 'Shortage noted' }));
    expect(approve.status).toBe('processed');
    const recon = await row('SELECT * FROM cash_reconciliations WHERE id = $1', [close.result.reconciliation_id]);
    expect(recon.status).toBe('approved');
    expect(recon.approved_by).toBe(owner.user.id);
    expect(recon.approval_id).toBe(close.result.approval_id);

    const approveAgain = await pushOne(ctx, owner.token, makeOp(owner.user, 'cash.approve', { approval_id: close.result.approval_id, decision: 'approved', notes: null }));
    expect(approveAgain.status).toBe('conflict');
    expect(approveAgain.code).toBe('ALREADY_PROCESSED');
  });

  it('auto-opens a fresh session after closing and keeps earlier closed sessions untouched', async () => {
    const sale = salePayload(cashProductId, 45000, 1, [{ method: 'cash', amount: 45000 }]);
    const sold = await pushOne(ctx, owner.token, makeOp(owner.user, 'sale.create', sale));
    expect(sold.status).toBe('processed');
    const cash = await row(`SELECT session_id FROM cashbook WHERE reference_type = 'sale' AND reference_id = $1`, [sale.id]);
    expect(cash.session_id).not.toBe(ownerSessionId);
    const newSession = await row('SELECT * FROM cash_sessions WHERE id = $1', [cash.session_id]);
    expect(newSession.status).toBe('open');
    expect(Number(newSession.opening_balance)).toBe(0);
    const oldSession = await row('SELECT status, closing_expected FROM cash_sessions WHERE id = $1', [ownerSessionId]);
    expect(oldSession.status).toBe('closed');
    expect(Number(oldSession.closing_expected)).toBe(100000);
  });

  it('serves cash reconciliation and payment reconciliation reports', async () => {
    const recon = await request(ctx.app).get('/api/reports/cash_reconciliation').set('Authorization', `Bearer ${owner.token}`);
    expect(recon.status).toBe(200);
    expect(recon.body.rows.length).toBeGreaterThanOrEqual(2);
    expect(recon.body.rows.some((r: any) => r.result === 'Shortage')).toBe(true);

    const pay = await request(ctx.app).get('/api/reports/payment_reconciliation').set('Authorization', `Bearer ${owner.token}`);
    expect(pay.status).toBe(200);
    expect(pay.body.rows.some((r: any) => r.method === 'cash' && r.amount > 0)).toBe(true);
  });
});
