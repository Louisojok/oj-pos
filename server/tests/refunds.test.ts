import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  createCustomer,
  createProduct,
  inventoryRow,
  loginAttendant,
  loginManager,
  loginOwner,
  makeOp,
  pushOne,
  salePayload,
  setupTest,
  type TestContext
} from './helpers';

let ctx: TestContext;
let owner: { token: string; user: any };
let manager: { token: string; user: any };
let attendant: { token: string; user: any };

async function row(sql: string, params: any[] = []) {
  return (await ctx.db.query(sql, params)).rows[0];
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

describe('Sale refunds', () => {
  it('refunds a cash sale: stock returns, cashbook is reversed and a second refund is refused', async () => {
    const product = await createProduct(ctx, owner.token, {
      name: 'Refund Test Charger',
      purchase_price: 1000,
      selling_price: 3000,
      initial_stock: 10,
      min_stock_level: 2
    });
    const sale = salePayload(product.id, 3000, 2, [{ method: 'cash', amount: 6000 }], { sold_at: new Date().toISOString() });
    const sold = await pushOne(ctx, attendant.token, makeOp(attendant.user, 'sale.create', sale));
    expect(sold.status).toBe('processed');
    expect(Number((await inventoryRow(ctx, product.id)).quantity)).toBe(8);

    // Attendants do not have the refund permission.
    const denied = await pushOne(ctx, attendant.token, makeOp(attendant.user, 'sale.refund', { id: randomUUID(), sale_id: sale.id, method: 'cash', reason: 'Customer changed mind' }));
    expect(denied.status).toBe('failed');
    expect(denied.code).toBe('FORBIDDEN');

    // A reason is required.
    const noReason = await pushOne(ctx, manager.token, makeOp(manager.user, 'sale.refund', { id: randomUUID(), sale_id: sale.id, method: 'cash', reason: '' }));
    expect(noReason.status).toBe('failed');

    const refund = await pushOne(ctx, manager.token, makeOp(manager.user, 'sale.refund', { id: randomUUID(), sale_id: sale.id, method: 'cash', reason: 'Phone did not charge' }));
    expect(refund.status).toBe('processed');
    expect(refund.result.refund_amount).toBe(6000);
    expect(refund.result.credit_cancelled).toBe(0);
    expect(refund.result.status).toBe('reversed');

    const saleRow = await row('SELECT status, refund_amount, refund_method, refund_reason, refunded_by, refunded_at FROM sales WHERE id = $1', [sale.id]);
    expect(saleRow.status).toBe('reversed');
    expect(Number(saleRow.refund_amount)).toBe(6000);
    expect(saleRow.refund_method).toBe('cash');
    expect(saleRow.refund_reason).toBe('Phone did not charge');
    expect(saleRow.refunded_by).toBe(manager.user.id);
    expect(saleRow.refunded_at).toBeTruthy();

    // Stock is back.
    expect(Number((await inventoryRow(ctx, product.id)).quantity)).toBe(10);
    const movement = await row(`SELECT type, quantity FROM stock_movements WHERE reference_type = 'sale_refund' AND reference_id = $1`, [sale.id]);
    expect(movement.type).toBe('customer_return');
    expect(Number(movement.quantity)).toBe(2);

    // Cashbook: the sale inflow is still there, plus one refund outflow that cancels it.
    const cash = await row(`SELECT COALESCE(SUM(amount), 0)::float8 AS net FROM cashbook WHERE reference_type = 'sale' AND reference_id = $1`, [sale.id]);
    expect(Number(cash.net)).toBe(6000);
    const refundEntry = await row(`SELECT type, channel, amount FROM cashbook WHERE reference_type = 'sale_refund' AND reference_id = $1`, [sale.id]);
    expect(refundEntry.type).toBe('refund');
    expect(refundEntry.channel).toBe('cash');
    expect(Number(refundEntry.amount)).toBe(-6000);

    const audit = await row(`SELECT action FROM audit_logs WHERE action = 'sale.refund' AND entity_id = $1 ORDER BY created_at DESC LIMIT 1`, [sale.id]);
    expect(audit?.action).toBe('sale.refund');

    // A refund cannot be repeated, even by the owner.
    const again = await pushOne(ctx, owner.token, makeOp(owner.user, 'sale.refund', { id: randomUUID(), sale_id: sale.id, method: 'cash', reason: 'Refund again' }));
    expect(again.status).toBe('conflict');
    expect(again.code).toBe('ALREADY_REFUNDED');
    expect(Number((await inventoryRow(ctx, product.id)).quantity)).toBe(10);
    const refunds = await row(`SELECT count(*)::int AS n FROM cashbook WHERE reference_type = 'sale_refund' AND reference_id = $1`, [sale.id]);
    expect(Number(refunds.n)).toBe(1);
  });

  it('refunds a credit sale: cancels unpaid debt and pays back only the money received', async () => {
    const product = await createProduct(ctx, owner.token, {
      name: 'Refund Test Phone',
      purchase_price: 3500,
      selling_price: 5000,
      initial_stock: 5,
      min_stock_level: 1
    });
    const customer = await createCustomer(ctx, owner.token, { name: 'Refund Credit Customer', credit_limit: 50000 });

    const request = salePayload(product.id, 5000, 1, [{ method: 'cash', amount: 2000 }], {
      customer_id: customer.id,
      due_date: new Date(Date.now() + 7 * 86400000).toISOString()
    });
    const req = await pushOne(ctx, attendant.token, makeOp(attendant.user, 'credit.request', request));
    expect(req.status).toBe('processed');
    const approved = await pushOne(ctx, owner.token, makeOp(owner.user, 'credit.decide', { approval_id: req.result.approval_id, decision: 'approved', notes: 'Checked customer', override_limit: false }));
    expect(approved.status).toBe('processed');
    expect(Number((await row('SELECT outstanding_balance FROM customers WHERE id = $1', [customer.id])).outstanding_balance)).toBe(3000);
    expect(Number((await inventoryRow(ctx, product.id)).quantity)).toBe(4);

    const refund = await pushOne(ctx, owner.token, makeOp(owner.user, 'sale.refund', { id: randomUUID(), sale_id: request.id, method: 'cash', reason: 'Faulty speaker' }));
    expect(refund.status).toBe('processed');
    expect(refund.result.refund_amount).toBe(2000);
    expect(refund.result.credit_cancelled).toBe(3000);

    // Debt is cleared and the customer no longer owes anything.
    expect(Number((await row('SELECT outstanding_balance FROM customers WHERE id = $1', [customer.id])).outstanding_balance)).toBe(0);
    const credit = await row('SELECT status, balance FROM credit_sales WHERE sale_id = $1', [request.id]);
    expect(credit.status).toBe('cancelled');
    expect(Number(credit.balance)).toBe(0);

    // Stock is back and only the 2000 actually received is paid out.
    expect(Number((await inventoryRow(ctx, product.id)).quantity)).toBe(5);
    const refundEntry = await row(`SELECT amount FROM cashbook WHERE reference_type = 'sale_refund' AND reference_id = $1`, [request.id]);
    expect(Number(refundEntry.amount)).toBe(-2000);

    // Refunded sales are excluded from completed revenue.
    const revenue = await row(`SELECT COALESCE(SUM(total), 0)::float8 AS total FROM sales WHERE status = 'completed' AND id = $1`, [request.id]);
    expect(Number(revenue.total)).toBe(0);
  });

  it('refunds a fully unpaid credit sale with no payment method, no cashbook entry and no customer debt', async () => {
    const product = await createProduct(ctx, owner.token, {
      name: 'Refund Test Unpaid Phone',
      purchase_price: 7000,
      selling_price: 9000,
      initial_stock: 3,
      min_stock_level: 1
    });
    const customer = await createCustomer(ctx, owner.token, { name: 'Refund Unpaid Customer', credit_limit: 50000 });

    const request = salePayload(product.id, 9000, 1, [], {
      customer_id: customer.id,
      due_date: new Date(Date.now() + 7 * 86400000).toISOString()
    });
    const req = await pushOne(ctx, attendant.token, makeOp(attendant.user, 'credit.request', request));
    expect(req.status).toBe('processed');
    const approved = await pushOne(ctx, owner.token, makeOp(owner.user, 'credit.decide', { approval_id: req.result.approval_id, decision: 'approved', notes: 'Checked customer', override_limit: false }));
    expect(approved.status).toBe('processed');
    expect(Number((await row('SELECT outstanding_balance FROM customers WHERE id = $1', [customer.id])).outstanding_balance)).toBe(9000);
    expect(Number((await inventoryRow(ctx, product.id)).quantity)).toBe(2);

    // No method is sent: the customer paid nothing, so there is nothing to pay back.
    const refund = await pushOne(ctx, owner.token, makeOp(owner.user, 'sale.refund', { id: randomUUID(), sale_id: request.id, reason: 'Customer cancelled before paying' }));
    expect(refund.status).toBe('processed');
    expect(refund.result.refund_amount).toBe(0);
    expect(refund.result.credit_cancelled).toBe(9000);
    expect(refund.result.method).toBeNull();

    const saleRow = await row('SELECT status, refund_amount, refund_method FROM sales WHERE id = $1', [request.id]);
    expect(saleRow.status).toBe('reversed');
    expect(Number(saleRow.refund_amount)).toBe(0);
    expect(saleRow.refund_method).toBeNull();

    const credit = await row('SELECT status, balance FROM credit_sales WHERE sale_id = $1', [request.id]);
    expect(credit.status).toBe('cancelled');
    expect(Number(credit.balance)).toBe(0);
    expect(Number((await row('SELECT outstanding_balance FROM customers WHERE id = $1', [customer.id])).outstanding_balance)).toBe(0);
    expect(Number((await inventoryRow(ctx, product.id)).quantity)).toBe(3);
    const refunds = await row(`SELECT count(*)::int AS n FROM cashbook WHERE reference_type = 'sale_refund' AND reference_id = $1`, [request.id]);
    expect(Number(refunds.n)).toBe(0);
  });
});
