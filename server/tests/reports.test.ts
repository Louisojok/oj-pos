import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { kampalaToday } from '../src/reports';
import {
  createCustomer,
  createProduct,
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

/** Date arithmetic on YYYY-MM-DD strings. */
function shift(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
function at(date: string, hour: number): string {
  return new Date(`${date}T${String(hour).padStart(2, '0')}:00:00+03:00`).toISOString();
}

let ctx: TestContext;
let owner: { token: string; user: any };
let manager: { token: string; user: any };
let attendant: { token: string; user: any };
let today: string;
let d1: string;
let d2: string;
let d3: string;
let p1: any;
let p2: any;
let customer: any;

async function getReport(token: string, type: string, from = d1, to = today) {
  const res = await request(ctx.app).get(`/api/reports/${type}?from=${from}&to=${to}`).set('Authorization', `Bearer ${token}`);
  return res;
}

beforeAll(async () => {
  ctx = await setupTest();
  owner = await loginOwner(ctx);
  manager = await loginManager(ctx);
  attendant = await loginAttendant(ctx);
  today = kampalaToday();
  d3 = shift(today, -1);
  d2 = shift(today, -2);
  d1 = shift(today, -3);

  p1 = await createProduct(ctx, owner.token, { name: 'Charger A', purchase_price: 1000, selling_price: 2000, initial_stock: 50, min_stock_level: 5 });
  p2 = await createProduct(ctx, owner.token, { name: 'Cable B', purchase_price: 500, selling_price: 1000, initial_stock: 50, min_stock_level: 50 });
  customer = await createCustomer(ctx, owner.token, { name: 'Otim David', credit_limit: 10000, phone: '0771000001' });

  // d1: owner sales 15,500 gross, 500 discount, COGS 8,000, gross profit 7,500.
  const s1 = await pushOne(ctx, owner.token, makeOp(owner.user, 'sale.create', salePayload(p1.id, 2000, 3, [{ method: 'cash', amount: 5500 }], { discount: 500, sold_at: at(d1, 10) })));
  expect(s1.status).toBe('processed');
  const s2 = await pushOne(ctx, owner.token, makeOp(owner.user, 'sale.create', salePayload(p2.id, 1000, 10, [{ method: 'cash', amount: 4000 }, { method: 'mobile_money', amount: 6000, reference: 'MOMO1' }], { sold_at: at(d1, 11) })));
  expect(s2.status).toBe('processed');

  // d2: manager cash sale 4,000 (COGS 2,000) and approved credit sale 5,000 (COGS 2,500).
  const s3 = await pushOne(ctx, manager.token, makeOp(manager.user, 'sale.create', salePayload(p1.id, 2000, 2, [{ method: 'bank', amount: 4000, reference: 'BANK1' }], { sold_at: at(d2, 10) })));
  expect(s3.status).toBe('processed');
  const creditPayload = { ...salePayload(p2.id, 1000, 5, [], { sold_at: at(d2, 11) }), customer_id: customer.id, due_date: at(shift(d2, 14), 17) };
  const creditReq = await pushOne(ctx, manager.token, makeOp(manager.user, 'credit.request', creditPayload));
  expect(creditReq.status).toBe('processed');
  const approved = await pushOne(ctx, owner.token, makeOp(owner.user, 'credit.decide', { approval_id: creditReq.result.approval_id, decision: 'approved', notes: null, override_limit: false }));
  expect(approved.status).toBe('processed');

  // d3: a pending credit request that must not appear in sales, profit or payments reports.
  const pending = await pushOne(ctx, attendant.token, makeOp(attendant.user, 'credit.request', { ...salePayload(p2.id, 1000, 2, [], { sold_at: at(d3, 10) }), customer_id: customer.id }));
  expect(pending.status).toBe('processed');

  // d2: partial repayment of 2,000 cash.
  const repay = await pushOne(ctx, manager.token, makeOp(manager.user, 'credit.repay', { id: randomUUID(), customer_id: customer.id, amount: 2000, method: 'cash', reference: 'REPAY1', paid_at: at(d2, 12), notes: null }));
  expect(repay.status).toBe('processed');

  const sup = supplierPayload({ name: 'Nwoya Wholesale' });
  expect((await pushOne(ctx, owner.token, makeOp(owner.user, 'supplier.create', sup))).status).toBe('processed');
  const purchase = {
    id: randomUUID(),
    purchase_no: `PO-${randomUUID().slice(0, 8)}`,
    supplier_id: sup.id,
    invoice_no: 'INV-77',
    purchase_date: at(d2, 13),
    items: [{ product_id: p2.id, quantity: 5, unit_cost: 600 }],
    paid_amount: 1500,
    payment_method: 'cash',
    notes: null
  };
  expect((await pushOne(ctx, manager.token, makeOp(manager.user, 'purchase.create', purchase))).status).toBe('processed');

  // d2 operating expenses: Rent 3,000 + Transport 1,000. Other 5,000 is entered then reversed, so it must be excluded.
  const cats = (await ctx.db.query('SELECT id, name FROM expense_categories')).rows;
  const catId = (name: string) => cats.find((c: any) => c.name === name).id;
  const makeExpense = (category: string, description: string, amount: number) => ({
    id: randomUUID(),
    expense_no: `EXP-${randomUUID().slice(0, 8)}`,
    category_id: catId(category),
    description,
    amount,
    expense_date: at(d2, 14),
    payment_method: 'cash',
    responsible_user_id: manager.user.id,
    reference_no: null,
    notes: null,
    attachment_url: null
  });
  for (const e of [makeExpense('Rent', 'Shop rent', 3000), makeExpense('Transport', 'Transport', 1000)]) {
    expect((await pushOne(ctx, manager.token, makeOp(manager.user, 'expense.create', e))).status).toBe('processed');
  }
  const reversed = makeExpense('Other Operating Expenses', 'Mistaken entry', 5000);
  expect((await pushOne(ctx, manager.token, makeOp(manager.user, 'expense.create', reversed))).status).toBe('processed');
  const rev = await pushOne(ctx, manager.token, makeOp(manager.user, 'expense.reverse', { id: reversed.id, reason: 'Entered by mistake' }, { base_version: 1 }));
  expect(rev.status).toBe('processed');
}, 60000);

afterAll(async () => {
  await ctx.close();
});

describe('Dashboard and financial report accuracy', () => {
  it('returns the exact dashboard figures for a controlled dataset', async () => {
    const res = await request(ctx.app).get(`/api/dashboard?from=${d1}&to=${today}`).set('Authorization', `Bearer ${owner.token}`);
    expect(res.status).toBe(200);
    const { kpis, sales_trend } = res.body;

    // Gross sales = 5,500 + 10,000 + 4,000 + 5,000 = 24,500 (pending credit of 2,000 excluded).
    expect(kpis.range_revenue).toBe(24500);
    // COGS = 3,000 + 5,000 + 2,000 + 2,500 = 12,500.
    expect(kpis.range_gross_profit).toBe(12000);
    // Expenses = 3,000 + 1,000 = 4,000 (reversed 5,000 excluded).
    expect(kpis.range_expenses).toBe(4000);
    expect(kpis.range_net_profit).toBe(8000);
    expect(kpis.range_purchases).toBe(3000);
    // Stock: P1 45 x 1,000 = 45,000. P2 40 x 512.50 = 20,500. Total 65,500.
    expect(kpis.stock_value).toBe(65500);
    expect(kpis.stock_retail_value).toBe(130000);
    // Customer owes 5,000 - 2,000 = 3,000. Supplier is owed 3,000 - 1,500 = 1,500.
    expect(kpis.customer_debts).toBe(3000);
    expect(kpis.supplier_balances).toBe(1500);
    expect(kpis.overdue_debt).toBe(0);
    // Cash flow over d1..today: cash sales/repayment 5,500 + 4,000 + 2,000, less purchase 1,500, rent 3,000 and transport 1,000 = 6,000 cash.
    // The 5,000 mistaken expense was reversed today (+5,000), so its net effect is zero. Add 6,000 mobile money + 4,000 bank = 16,000.
    expect(kpis.cash_in_range).toBe(16000);
    expect(kpis.low_stock_count).toBe(1);

    const day1 = sales_trend.find((r: any) => r.date === d1);
    const day2 = sales_trend.find((r: any) => r.date === d2);
    expect(day1).toMatchObject({ sales: 15500, profit: 7500, count: 2 });
    expect(day2).toMatchObject({ sales: 9000, profit: 4500, count: 2 });
    expect(res.body.payment_methods).toEqual(
      expect.arrayContaining([
        { method: 'cash', amount: 9500 },
        { method: 'mobile_money', amount: 6000 },
        { method: 'bank', amount: 4000 },
        { method: 'credit', amount: 5000 }
      ])
    );
    expect(res.body.employee_sales).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ cashier_name: 'Test Owner', amount: 15500, count: 2 }),
        expect.objectContaining({ cashier_name: 'Shop Manager', amount: 9000, count: 2 })
      ])
    );
    expect(res.body.top_products[0]).toMatchObject({ name: 'Cable B', quantity: 15, revenue: 15000 });
    expect(res.body.low_stock[0]).toMatchObject({ name: 'Cable B', quantity: 40, min_stock_level: 50 });
  });

  it('reports daily, weekly, monthly and annual sales consistently', async () => {
    const daily = await getReport(owner.token, 'daily_sales');
    expect(daily.status).toBe(200);
    expect(daily.body.rows).toHaveLength(2);
    expect(daily.body.totals).toMatchObject({ transactions: 4, gross_sales: 24500, discounts: 500, net_revenue: 24500, credit_given: 5000 });
    expect(daily.body.rows.find((r: any) => r.date === d1)).toMatchObject({ gross_sales: 15500, transactions: 2 });

    for (const type of ['weekly_sales', 'monthly_sales', 'annual_sales']) {
      const r = await getReport(owner.token, type);
      expect(r.status).toBe(200);
      expect(r.body.totals.gross_sales).toBe(24500);
      expect(r.body.rows.reduce((s: number, row: any) => s + row.gross_sales, 0)).toBe(24500);
    }
  });

  it('calculates gross profit, net profit and expense analysis from transaction-time costs', async () => {
    const gp = await getReport(owner.token, 'gross_profit');
    expect(gp.status).toBe(200);
    expect(gp.body.totals).toMatchObject({ net_revenue: 24500, cogs: 12500, gross_profit: 12000 });
    expect(gp.body.rows.find((r: any) => r.date === d1).gross_profit).toBe(7500);
    expect(gp.body.rows.find((r: any) => r.date === d2).gross_profit).toBe(4500);

    const np = await getReport(owner.token, 'net_profit');
    expect(np.status).toBe(200);
    expect(np.body.totals).toMatchObject({ net_revenue: 24500, cogs: 12500, gross_profit: 12000, expenses: 4000, net_profit: 8000 });
    expect(np.body.rows.find((r: any) => r.date === d2)).toMatchObject({ gross_profit: 4500, expenses: 4000, net_profit: 500 });

    const exp = await getReport(owner.token, 'expense_analysis');
    expect(exp.status).toBe(200);
    expect(exp.body.rows).toHaveLength(2);
    expect(exp.body.totals.total).toBe(4000);
    const rent = exp.body.rows.find((r: any) => r.category === 'Rent');
    expect(rent).toMatchObject({ count: 1, total: 3000, percent: 75 });
    expect(exp.body.rows.some((r: any) => r.category === 'Other Operating Expenses')).toBe(false);
  });

  it('reports inventory valuation, low stock, stock movements and purchase history', async () => {
    const inv = await getReport(owner.token, 'inventory_valuation');
    expect(inv.status).toBe(200);
    expect(inv.body.totals.stock_value).toBe(65500);
    expect(inv.body.totals.retail_value).toBe(130000);
    expect(inv.body.totals.potential_profit).toBe(64500);
    const cable = inv.body.rows.find((r: any) => r.product === 'Cable B');
    expect(cable).toMatchObject({ quantity: 40, avg_cost: 512.5, stock_value: 20500 });

    const low = await getReport(owner.token, 'low_stock');
    expect(low.status).toBe(200);
    expect(low.body.rows).toHaveLength(1);
    expect(low.body.rows[0]).toMatchObject({ product: 'Cable B', quantity: 40, min_stock_level: 50, shortfall: 10, restock_cost: 5125 });

    const moves = await getReport(owner.token, 'stock_movement');
    expect(moves.status).toBe(200);
    expect(moves.body.rows.some((r: any) => r.product === 'Charger A' && r.type === 'sale' && r.quantity === -3)).toBe(true);
    expect(moves.body.rows.some((r: any) => r.product === 'Cable B' && r.type === 'purchase' && r.quantity === 5)).toBe(true);

    const purchases = await getReport(owner.token, 'purchase_history');
    expect(purchases.status).toBe(200);
    expect(purchases.body.rows).toHaveLength(1);
    expect(purchases.body.rows[0]).toMatchObject({ supplier: 'Nwoya Wholesale', total: 3000, paid_amount: 1500, return_total: 0, balance_effect: 1500 });
  });

  it('reports customer credit, repayments, supplier balances, cashbook and payment reconciliation', async () => {
    const credit = await getReport(owner.token, 'customer_credit');
    expect(credit.status).toBe(200);
    expect(credit.body.rows).toHaveLength(1);
    expect(credit.body.rows[0]).toMatchObject({ customer: 'Otim David', credit_limit: 10000, outstanding: 3000, available_credit: 7000, open_sales: 1, overdue: 0 });
    expect(credit.body.totals.outstanding).toBe(3000);

    const repayments = await getReport(owner.token, 'customer_repayments');
    expect(repayments.status).toBe(200);
    expect(repayments.body.rows).toHaveLength(1);
    expect(repayments.body.rows[0]).toMatchObject({ customer: 'Otim David', amount: 2000, method: 'cash', received_by: 'Shop Manager' });

    const suppliers = await getReport(owner.token, 'supplier_balances');
    expect(suppliers.status).toBe(200);
    const sup = suppliers.body.rows.find((r: any) => r.supplier === 'Nwoya Wholesale');
    expect(sup).toMatchObject({ balance: 1500, total_purchases: 3000, total_returns: 0, total_paid: 1500 });

    const cashbook = await getReport(owner.token, 'cashbook');
    expect(cashbook.status).toBe(200);
    expect(cashbook.body.totals.amount).toBe(16000);
    const netSummary = cashbook.body.summary.find((s: any) => s.label === 'Net cash flow');
    expect(netSummary.value).toBe(16000);
    expect(cashbook.body.rows.some((r: any) => r.type === 'credit_repayment' && r.amount === 2000)).toBe(true);
    expect(cashbook.body.rows.some((r: any) => r.type === 'expense_reversal')).toBe(true);

    const pay = await getReport(owner.token, 'payment_reconciliation');
    expect(pay.status).toBe(200);
    expect(pay.body.totals.amount).toBe(24500);
    const byMethod = Object.fromEntries(pay.body.rows.map((r: any) => [r.method, r.amount]));
    expect(byMethod).toMatchObject({ cash: 9500, mobile_money: 6000, bank: 4000, credit: 5000 });

    const recon = await getReport(owner.token, 'cash_reconciliation');
    expect(recon.status).toBe(200);
    expect(recon.body.rows).toEqual([]);
  });

  it('reports employee performance and enforces report permissions and parameters', async () => {
    const emp = await getReport(owner.token, 'employee_sales');
    expect(emp.status).toBe(200);
    expect(emp.body.totals).toMatchObject({ transactions: 4, gross_sales: 24500, credit_given: 5000 });
    const ownerRow = emp.body.rows.find((r: any) => r.employee === 'Test Owner');
    const managerRow = emp.body.rows.find((r: any) => r.employee === 'Shop Manager');
    expect(ownerRow).toMatchObject({ role: 'Owner', transactions: 2, gross_sales: 15500, average_sale: 7750 });
    expect(managerRow).toMatchObject({ role: 'Manager', transactions: 2, gross_sales: 9000, average_sale: 4500, credit_given: 5000 });

    const auditOwner = await getReport(owner.token, 'audit_trail');
    expect(auditOwner.status).toBe(200);
    expect(auditOwner.body.rows.length).toBeGreaterThan(5);
    expect(auditOwner.body.rows.some((r: any) => r.action === 'credit.approve')).toBe(true);

    const auditManager = await getReport(manager.token, 'audit_trail');
    expect(auditManager.status).toBe(403);
    const reportsAttendant = await getReport(attendant.token, 'daily_sales');
    expect(reportsAttendant.status).toBe(403);
    const dashboardAttendant = await request(ctx.app).get('/api/dashboard').set('Authorization', `Bearer ${attendant.token}`);
    expect(dashboardAttendant.status).toBe(403);

    const badRange = await getReport(owner.token, 'daily_sales', d2, d1);
    expect(badRange.status).toBe(400);
    expect(badRange.body.code).toBe('INVALID_RANGE');
    const unknown = await getReport(owner.token, 'not_a_report');
    expect(unknown.status).toBe(404);
  });
});
