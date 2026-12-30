import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import {
  categoryPayload,
  createCustomer,
  createProduct,
  inventoryRow,
  loginAttendant,
  loginManager,
  loginOwner,
  makeOp,
  productPayload,
  pull,
  push,
  pushOne,
  salePayload,
  setupTest,
  type TestContext
} from './helpers';

let ctx: TestContext;
let owner: { token: string; user: any };
let manager: { token: string; user: any };
let attendant: { token: string; user: any };

beforeAll(async () => {
  ctx = await setupTest();
  owner = await loginOwner(ctx);
  manager = await loginManager(ctx);
  attendant = await loginAttendant(ctx);
});

afterAll(async () => {
  await ctx.close();
});

describe('Authentication, users and access control', () => {
  it('rejects a wrong password and accepts a valid login', async () => {
    const bad = await request(ctx.app).post('/api/auth/login').send({ email: owner.user.email, password: 'wrong-password' });
    expect(bad.status).toBe(401);
    expect(bad.body.code).toBe('INVALID_CREDENTIALS');
    const me = await request(ctx.app).get('/api/auth/me').set('Authorization', `Bearer ${owner.token}`);
    expect(me.status).toBe(200);
    expect(me.body.user.role_key).toBe('owner');
    expect(me.body.user.permissions).toContain('credit.approve');
    expect(me.body.user.password_hash).toBeUndefined();
  });

  it('creates employees, blocks inactive accounts and enforces owner-only user management', async () => {
    const denied = await request(ctx.app)
      .post('/api/users')
      .set('Authorization', `Bearer ${attendant.token}`)
      .send({ name: 'Nope', email: 'nope@test.local', role_id: manager.user.role_id, password: 'Password123!' });
    expect(denied.status).toBe(403);

    const email = `inactive-${randomUUID().slice(0, 6)}@test.local`;
    const created = await request(ctx.app)
      .post('/api/users')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ name: 'Inactive User', email, role_id: attendant.user.role_id, password: 'Password123!', is_active: false });
    expect(created.status).toBe(201);
    expect(created.body.user.must_change_password).toBe(true);

    const login = await request(ctx.app).post('/api/auth/login').send({ email, password: 'Password123!' });
    expect(login.status).toBe(403);
    expect(login.body.code).toBe('ACCOUNT_DISABLED');

    const reset = await request(ctx.app)
      .patch(`/api/users/${created.body.user.id}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ is_active: true, password: 'NewPassword123!' });
    expect(reset.status).toBe(200);
    const login2 = await request(ctx.app).post('/api/auth/login').send({ email, password: 'NewPassword123!' });
    expect(login2.status).toBe(200);

    // Owner cannot deactivate their own account.
    const self = await request(ctx.app)
      .patch(`/api/users/${owner.user.id}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ is_active: false });
    expect(self.status).toBe(400);
    expect(self.body.code).toBe('SELF_DEACTIVATION');
  });

  it('revokes a session on logout', async () => {
    const extra = await loginManager(ctx);
    const out = await request(ctx.app).post('/api/auth/logout').set('Authorization', `Bearer ${extra.token}`);
    expect(out.status).toBe(200);
    const me = await request(ctx.app).get('/api/auth/me').set('Authorization', `Bearer ${extra.token}`);
    expect(me.status).toBe(401);
  });

  it('protects role permissions and does not allow owner-only rights to be granted', async () => {
    const roles = await request(ctx.app).get('/api/roles').set('Authorization', `Bearer ${owner.token}`);
    expect(roles.status).toBe(200);
    expect(roles.body.permissions.length).toBeGreaterThan(20);

    const ownerRole = roles.body.roles.find((r: any) => r.key === 'owner');
    const locked = await request(ctx.app)
      .put(`/api/roles/${ownerRole.id}/permissions`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ permissions: ['sales.process'] });
    expect(locked.status).toBe(400);
    expect(locked.body.code).toBe('OWNER_ROLE_LOCKED');

    const managerRole = roles.body.roles.find((r: any) => r.key === 'manager');
    const ownerOnly = await request(ctx.app)
      .put(`/api/roles/${managerRole.id}/permissions`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ permissions: [...managerRole.permissions, 'credit.approve'] });
    expect(ownerOnly.status).toBe(400);
    expect(ownerOnly.body.code).toBe('OWNER_ONLY_PERMISSION');

    const managerDenied = await request(ctx.app)
      .put(`/api/roles/${managerRole.id}/permissions`)
      .set('Authorization', `Bearer ${manager.token}`)
      .send({ permissions: managerRole.permissions });
    expect(managerDenied.status).toBe(403);
  });
});

describe('Offline sync, categories, custom fields and products', () => {
  let categoryId: string;
  let subcategoryId: string;
  let productId: string;
  let fieldId: string;

  it('syncs category creation idempotently and rejects duplicates and forbidden roles', async () => {
    const deniedOp = makeOp(attendant.user, 'category.create', categoryPayload('Blocked Category'));
    const denied = await pushOne(ctx, attendant.token, deniedOp);
    expect(denied.status).toBe('failed');
    expect(denied.code).toBe('FORBIDDEN');

    categoryId = randomUUID();
    const op = makeOp(owner.user, 'category.create', categoryPayload('Test Audio', categoryId));
    const first = await pushOne(ctx, owner.token, op);
    expect(first.status).toBe('processed');
    const duplicateOp = await pushOne(ctx, owner.token, op);
    expect(duplicateOp.status).toBe('processed');
    expect((duplicateOp as any).duplicate).toBe(true);

    const duplicateName = await pushOne(ctx, owner.token, makeOp(owner.user, 'category.create', categoryPayload('test audio')));
    expect(duplicateName.status).toBe('failed');
    expect(duplicateName.code).toBe('DUPLICATE_NAME');

    const row = await ctx.db.query('SELECT count(*)::int AS n FROM categories WHERE lower(name) = lower($1)', ['Test Audio']);
    expect(Number(row.rows[0].n)).toBe(1);
  });

  it('creates subcategories and custom field definitions', async () => {
    subcategoryId = randomUUID();
    const sub = await pushOne(
      ctx,
      owner.token,
      makeOp(owner.user, 'subcategory.create', { id: subcategoryId, category_id: categoryId, name: 'Bluetooth Speakers', description: 'Speakers', is_active: true })
    );
    expect(sub.status).toBe('processed');

    fieldId = randomUUID();
    const field = await pushOne(
      ctx,
      manager.token,
      makeOp(manager.user, 'field.create', { id: fieldId, name: 'Colour', data_type: 'select', options: ['Black', 'White'], applies_to_category_id: categoryId, required: true, sort_order: 1, is_active: true })
    );
    // Custom field definitions are an owner-only function.
    expect(field.status).toBe('failed');
    expect(field.code).toBe('FORBIDDEN');

    const fieldOk = await pushOne(
      ctx,
      owner.token,
      makeOp(owner.user, 'field.create', { id: fieldId, name: 'Colour', data_type: 'select', options: ['Black', 'White'], applies_to_category_id: categoryId, required: true, sort_order: 1, is_active: true })
    );
    expect(fieldOk.status).toBe('processed');
    expect(fieldOk.result.key).toBe('colour');

    const field2 = await pushOne(
      ctx,
      owner.token,
      makeOp(owner.user, 'field.create', { id: randomUUID(), name: 'Warranty Duration', data_type: 'text', applies_to_category_id: null, required: false, sort_order: 2, is_active: true })
    );
    expect(field2.status).toBe('processed');
  });

  it('creates a product with opening stock and required custom fields', async () => {
    const missingRequired = productPayload({ category_id: categoryId, subcategory_id: subcategoryId, custom_fields: {} });
    const bad = await pushOne(ctx, owner.token, makeOp(owner.user, 'product.create', missingRequired));
    expect(bad.status).toBe('failed');
    expect(bad.code).toBe('REQUIRED_FIELD');

    const payload = productPayload({
      id: randomUUID(),
      name: 'Bluetooth Speaker X1',
      category_id: categoryId,
      subcategory_id: subcategoryId,
      purchase_price: 20000,
      selling_price: 30000,
      wholesale_price: 27000,
      initial_stock: 12,
      custom_fields: { colour: 'Black', warranty_duration: '12 months' },
      min_stock_level: 3
    });
    productId = payload.id;
    const created = await pushOne(ctx, owner.token, makeOp(owner.user, 'product.create', payload));
    expect(created.status).toBe('processed');

    const inv = await inventoryRow(ctx, productId);
    expect(Number(inv.quantity)).toBe(12);
    expect(Number(inv.avg_cost)).toBe(20000);

    const movements = await ctx.db.query('SELECT * FROM stock_movements WHERE product_id = $1', [productId]);
    expect(movements.rows).toHaveLength(1);
    expect(movements.rows[0].type).toBe('opening');
    expect(Number(movements.rows[0].quantity)).toBe(12);

    const custom = await ctx.db.query('SELECT value FROM product_custom_fields WHERE product_id = $1', [productId]);
    expect(custom.rows.map((r: any) => r.value).sort()).toEqual(['12 months', 'Black']);

    const snap = await pull(ctx, owner.token);
    const pulled = snap.products.find((p: any) => p.id === productId);
    expect(pulled.custom_fields.colour).toBe('Black');
    expect(pulled.quantity).toBe(12);
    expect(pulled.selling_price).toBe(30000);
  });

  it('prevents duplicate product codes and enforces price permissions', async () => {
    const existing = (await ctx.db.query('SELECT * FROM products WHERE id = $1', [productId])).rows[0];
    const dupCode = productPayload({ product_code: existing.product_code, category_id: null, custom_fields: {} });
    const r1 = await pushOne(ctx, owner.token, makeOp(owner.user, 'product.create', dupCode));
    expect(r1.status).toBe('failed');
    expect(r1.code).toBe('DUPLICATE_CODE');

    // Manager can manage products, but cannot change selling prices without prices.change.
    const m1 = await pushOne(
      ctx,
      manager.token,
      makeOp(manager.user, 'product.update', { id: productId, name: 'Bluetooth Speaker X1 Pro' }, { base_version: Number(existing.version) })
    );
    expect(m1.status).toBe('processed');
    const v2 = Number((await ctx.db.query('SELECT version FROM products WHERE id = $1', [productId])).rows[0].version);

    const m2 = await pushOne(
      ctx,
      manager.token,
      makeOp(manager.user, 'product.update', { id: productId, selling_price: 31000 }, { base_version: v2 })
    );
    expect(m2.status).toBe('failed');
    expect(m2.code).toBe('FORBIDDEN');

    // Owner grants prices.change to the manager role; the next attempt succeeds and is audited.
    const roles = await request(ctx.app).get('/api/roles').set('Authorization', `Bearer ${owner.token}`);
    const managerRole = roles.body.roles.find((r: any) => r.key === 'manager');
    const grant = await request(ctx.app)
      .put(`/api/roles/${managerRole.id}/permissions`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ permissions: Array.from(new Set([...managerRole.permissions, 'prices.change'])) });
    expect(grant.status).toBe(200);
    expect(grant.body.role.permissions).toContain('prices.change');

    const m3 = await pushOne(
      ctx,
      manager.token,
      makeOp(manager.user, 'product.update', { id: productId, selling_price: 31000 }, { base_version: v2 })
    );
    expect(m3.status).toBe('processed');
    const row = (await ctx.db.query('SELECT selling_price, version FROM products WHERE id = $1', [productId])).rows[0];
    expect(Number(row.selling_price)).toBe(31000);
  });

  it('flags a stale product update as a version conflict and applies it only when forced', async () => {
    const current = (await ctx.db.query('SELECT * FROM products WHERE id = $1', [productId])).rows[0];
    const staleVersion = Number(current.version);

    const ownerEdit = await pushOne(
      ctx,
      owner.token,
      makeOp(owner.user, 'product.update', { id: productId, brand: 'OJ Audio' }, { base_version: staleVersion })
    );
    expect(ownerEdit.status).toBe('processed');

    const staleEdit = makeOp(manager.user, 'product.update', { id: productId, model: 'X1-Pro-2026' }, { base_version: staleVersion });
    const conflictResult = await pushOne(ctx, manager.token, staleEdit);
    expect(conflictResult.status).toBe('conflict');
    expect(conflictResult.code).toBe('VERSION_CONFLICT');
    expect(conflictResult.server_record.version).toBe(staleVersion + 1);
    expect(conflictResult.server_record.model).toBe(current.model);

    // The conflicting change was not applied.
    const before = (await ctx.db.query('SELECT model FROM products WHERE id = $1', [productId])).rows[0];
    expect(before.model).toBe(current.model);

    const forced = await pushOne(ctx, manager.token, { ...staleEdit, id: randomUUID(), force: true });
    expect(forced.status).toBe('processed');
    const after = (await ctx.db.query('SELECT model FROM products WHERE id = $1', [productId])).rows[0];
    expect(after.model).toBe('X1-Pro-2026');
  });

  it('registers devices and filters pulled data by role', async () => {
    const reg = await request(ctx.app)
      .post('/api/sync/devices/register')
      .set('Authorization', `Bearer ${attendant.token}`)
      .send({ id: 'attendant-phone-01', name: 'Attendant Phone', platform: 'Android' });
    expect(reg.status).toBe(200);

    const attendantSnap = await pull(ctx, attendant.token);
    const ownerSnap = await pull(ctx, owner.token);
    expect(attendantSnap.categories.some((c: any) => c.name === 'Test Audio')).toBe(true);
    expect(attendantSnap.expenses).toEqual([]);
    expect(attendantSnap.cashbook).toEqual([]);
    expect(attendantSnap.audit_logs).toEqual([]);
    expect(attendantSnap.suppliers).toEqual([]);
    expect(ownerSnap.audit_logs.length).toBeGreaterThan(0);
    expect(ownerSnap.expense_categories.length).toBeGreaterThan(0);
    expect(attendantSnap.settings.currency).toBe('UGX');
    expect(attendantSnap.devices.some((d: any) => d.id === 'attendant-phone-01')).toBe(true);
  });

  it('rejects an operation queued by a different employee', async () => {
    const op = makeOp(attendant.user, 'category.create', categoryPayload('Wrong User Category'));
    const result = await pushOne(ctx, owner.token, op);
    expect(result.status).toBe('failed');
    expect(result.code).toBe('AUTH_MISMATCH');
  });
});

describe('Point of sale, inventory and cash updates', () => {
  let productId: string;

  beforeAll(async () => {
    const p = await createProduct(ctx, owner.token, {
      name: 'Fast Charger 20W',
      purchase_price: 4000,
      selling_price: 6500,
      wholesale_price: 5500,
      initial_stock: 10,
      min_stock_level: 2
    });
    productId = p.id;
  });

  it('completes a split-payment sale atomically and is idempotent for the same operation ID', async () => {
    const soldAt = new Date(Date.now() - 2 * 86400000).toISOString();
    const payload = salePayload(
      productId,
      6500,
      2,
      [
        { method: 'cash', amount: 5000, reference: null },
        { method: 'mobile_money', amount: 8000, reference: 'MOMO-123' }
      ],
      { sold_at: soldAt }
    );
    const op = makeOp(owner.user, 'sale.create', payload);
    const first = await pushOne(ctx, owner.token, op);
    expect(first.status).toBe('processed');
    expect(first.result.total).toBe(13000);

    // Retrying the same operation (for example after a dropped response) must not deduct stock again.
    const again = await pushOne(ctx, owner.token, op);
    expect(again.status).toBe('processed');
    expect((again as any).duplicate).toBe(true);

    const inv = await inventoryRow(ctx, productId);
    expect(Number(inv.quantity)).toBe(8);
    const sale = (await ctx.db.query('SELECT * FROM sales WHERE id = $1', [payload.id])).rows[0];
    expect(sale.status).toBe('completed');
    expect(Number(sale.total)).toBe(13000);
    expect(Number(sale.amount_paid)).toBe(13000);
    expect(sale.receipt_no).toBe(payload.receipt_no);

    const payments = (await ctx.db.query('SELECT * FROM payments WHERE sale_id = $1 ORDER BY method', [payload.id])).rows;
    expect(payments).toHaveLength(2);
    expect(payments.map((p: any) => p.method)).toEqual(['cash', 'mobile_money']);

    const cash = (await ctx.db.query(`SELECT * FROM cashbook WHERE reference_type = 'sale' AND reference_id = $1 ORDER BY channel`, [payload.id])).rows;
    expect(cash).toHaveLength(2);
    expect(Number(cash.find((c: any) => c.channel === 'cash').amount)).toBe(5000);
    expect(Number(cash.find((c: any) => c.channel === 'mobile_money').amount)).toBe(8000);

    const movements = (await ctx.db.query(`SELECT * FROM stock_movements WHERE reference_type = 'sale' AND reference_id = $1`, [payload.id])).rows;
    expect(movements).toHaveLength(1);
    expect(Number(movements[0].quantity)).toBe(-2);
    expect(Number(movements[0].unit_cost)).toBe(4000);

    const session = (await ctx.db.query(`SELECT * FROM cash_sessions WHERE id = $1`, [cash[0].session_id])).rows[0];
    expect(session.status).toBe('open');
    expect(Number(session.opening_balance)).toBe(0);

    // A different operation with the same receipt number is rejected.
    const other = await pushOne(ctx, owner.token, makeOp(owner.user, 'sale.create', { ...salePayload(productId, 6500, 1, [{ method: 'cash', amount: 6500 }]), receipt_no: payload.receipt_no }));
    expect(other.status).toBe('failed');
    expect(other.code).toBe('DUPLICATE_RECEIPT');
  });

  it('rolls back a sale when stock is insufficient, leaving no partial sale or ledger rows', async () => {
    const before = Number((await inventoryRow(ctx, productId)).quantity);
    const salesBefore = Number((await ctx.db.query('SELECT count(*)::int AS n FROM sales')).rows[0].n);
    const payload = salePayload(productId, 6500, 999, [{ method: 'cash', amount: 6500 * 999 }]);
    const result = await pushOne(ctx, owner.token, makeOp(owner.user, 'sale.create', payload));
    expect(result.status).toBe('conflict');
    expect(result.code).toBe('INSUFFICIENT_STOCK');

    expect(Number((await inventoryRow(ctx, productId)).quantity)).toBe(before);
    expect(Number((await ctx.db.query('SELECT count(*)::int AS n FROM sales')).rows[0].n)).toBe(salesBefore);
    const orphanItems = await ctx.db.query('SELECT 1 FROM sale_items WHERE sale_id = $1', [payload.id]);
    expect(orphanItems.rows).toHaveLength(0);
    const log = (await ctx.db.query('SELECT * FROM sync_queue WHERE id = $1', [result.id])).rows[0];
    expect(log.status).toBe('conflict');
  });

  it('validates payment totals and stale item prices', async () => {
    const mismatch = salePayload(productId, 6500, 1, [{ method: 'cash', amount: 6000 }]);
    const r1 = await pushOne(ctx, owner.token, makeOp(owner.user, 'sale.create', mismatch));
    expect(r1.status).toBe('failed');
    expect(r1.code).toBe('PAYMENT_MISMATCH');

    const stalePrice = salePayload(productId, 6000, 1, [{ method: 'cash', amount: 6000 }]);
    const r2 = await pushOne(ctx, owner.token, makeOp(owner.user, 'sale.create', stalePrice));
    expect(r2.status).toBe('conflict');
    expect(r2.code).toBe('PRICE_CHANGED');
    expect(r2.server_record.selling_price).toBe(6500);

    // Manager has no sales.price_override permission, so forcing the stale price is still refused.
    const forceOp = makeOp(manager.user, 'sale.create', stalePrice);
    const r3 = await pushOne(ctx, manager.token, { ...forceOp, force: true });
    expect(r3.status).toBe('failed');
    expect(r3.code).toBe('FORBIDDEN');
    expect((await ctx.db.query('SELECT 1 FROM sales WHERE id = $1', [stalePrice.id])).rows).toHaveLength(0);

    // The owner may explicitly force-apply the stale price because the owner holds sales.price_override.
    const ownerForce = await pushOne(ctx, owner.token, makeOp(owner.user, 'sale.create', stalePrice, { force: true }));
    expect(ownerForce.status).toBe('processed');
    const sale = (await ctx.db.query('SELECT total, subtotal FROM sales WHERE id = $1', [stalePrice.id])).rows[0];
    expect(Number(sale.total)).toBe(6000);
    expect(Number(sale.subtotal)).toBe(6000);
  });

  it('requires the price-override permission for a custom sale price and records a stock adjustment ledger', async () => {
    const payload = salePayload(productId, 5000, 1, [{ method: 'cash', amount: 5000 }]);
    payload.items[0].price_override = true;
    const denied = await pushOne(ctx, manager.token, makeOp(manager.user, 'sale.create', payload));
    expect(denied.status).toBe('failed');
    expect(denied.code).toBe('FORBIDDEN');

    // Owner has the override permission.
    const ok = await pushOne(ctx, owner.token, makeOp(owner.user, 'sale.create', payload));
    expect(ok.status).toBe('processed');
    expect(ok.result.total).toBe(5000);

    // Stock adjustment by manager with a clear reason and auditable movement.
    const before = Number((await inventoryRow(ctx, productId)).quantity);
    const adjust = await pushOne(ctx, manager.token, makeOp(manager.user, 'stock.adjust', { product_id: productId, quantity_change: -1, reason_type: 'damage', notes: 'Broken casing' }));
    expect(adjust.status).toBe('processed');
    expect(Number((await inventoryRow(ctx, productId)).quantity)).toBe(before - 1);
    const movement = (await ctx.db.query(`SELECT * FROM stock_movements WHERE id = $1`, [adjust.id])).rows[0];
    expect(movement.type).toBe('damage');
    expect(Number(movement.quantity)).toBe(-1);

    const stocktake = await pushOne(ctx, manager.token, makeOp(manager.user, 'stock.stocktake', { product_id: productId, counted_quantity: 6, notes: 'Monthly count' }));
    expect(stocktake.status).toBe('processed');
    expect(Number((await inventoryRow(ctx, productId)).quantity)).toBe(6);
  });
});

describe('Credit sales, owner approval, limits and repayments', () => {
  let productId: string;
  let customerId: string;
  let approval1: string;
  let creditSale1: string;
  let sale1: string;

  beforeAll(async () => {
    const p = await createProduct(ctx, owner.token, { name: 'Credit Phone 4G', purchase_price: 1000, selling_price: 1500, initial_stock: 20, min_stock_level: 1 });
    productId = p.id;
    const c = await createCustomer(ctx, owner.token, { name: 'Aciro Grace', credit_limit: 5000 });
    customerId = c.id;
  });

  it('creates a pending credit request without deducting stock or recording cash', async () => {
    const payload = {
      ...salePayload(productId, 1500, 2, []),
      customer_id: customerId,
      due_date: new Date(Date.now() + 14 * 86400000).toISOString()
    };
    const result = await pushOne(ctx, attendant.token, makeOp(attendant.user, 'credit.request', payload));
    expect(result.status).toBe('processed');
    expect(result.result.status).toBe('pending_approval');
    expect(result.result.credit_amount).toBe(3000);
    approval1 = result.result.approval_id;
    creditSale1 = result.result.credit_sale_id;
    sale1 = payload.id;

    expect(Number((await inventoryRow(ctx, productId)).quantity)).toBe(20);
    const sale = (await ctx.db.query('SELECT * FROM sales WHERE id = $1', [payload.id])).rows[0];
    expect(sale.status).toBe('pending_credit');
    expect(sale.completed_at).toBeNull();
    const cs = (await ctx.db.query('SELECT * FROM credit_sales WHERE id = $1', [creditSale1])).rows[0];
    expect(cs.status).toBe('pending');
    const cust = (await ctx.db.query('SELECT outstanding_balance FROM customers WHERE id = $1', [customerId])).rows[0];
    expect(Number(cust.outstanding_balance)).toBe(0);
    const cashCount = Number((await ctx.db.query(`SELECT count(*)::int AS n FROM cashbook WHERE reference_type = 'sale' AND reference_id = $1`, [payload.id])).rows[0].n);
    expect(cashCount).toBe(0);
  });

  it('never lets an attendant or manager approve a credit sale', async () => {
    const opAtt = makeOp(attendant.user, 'credit.decide', { approval_id: approval1, decision: 'approved', notes: null, override_limit: false });
    const r1 = await pushOne(ctx, attendant.token, opAtt);
    expect(r1.status).toBe('failed');
    expect(r1.code).toBe('FORBIDDEN');

    const opMgr = makeOp(manager.user, 'credit.decide', { approval_id: approval1, decision: 'approved', notes: null, override_limit: false });
    const r2 = await pushOne(ctx, manager.token, opMgr);
    expect(r2.status).toBe('failed');
    expect(r2.code).toBe('FORBIDDEN');

    const status = (await ctx.db.query('SELECT status FROM approvals WHERE id = $1', [approval1])).rows[0].status;
    expect(status).toBe('pending');
  });

  it('approves a credit sale exactly once, deducting stock and creating customer debt', async () => {
    const op = makeOp(owner.user, 'credit.decide', { approval_id: approval1, decision: 'approved', notes: 'Checked customer', override_limit: false });
    const first = await pushOne(ctx, owner.token, op);
    expect(first.status).toBe('processed');
    expect(first.result.status).toBe('approved');

    expect(Number((await inventoryRow(ctx, productId)).quantity)).toBe(18);
    const sale = (await ctx.db.query('SELECT * FROM sales WHERE id = $1', [sale1])).rows[0];
    expect(sale.status).toBe('completed');
    expect(sale.payment_status).toBe('credit');
    expect(Number(sale.credit_amount)).toBe(3000);
    const cust = (await ctx.db.query('SELECT outstanding_balance FROM customers WHERE id = $1', [customerId])).rows[0];
    expect(Number(cust.outstanding_balance)).toBe(3000);
    const approval = (await ctx.db.query('SELECT * FROM approvals WHERE id = $1', [approval1])).rows[0];
    expect(approval.status).toBe('approved');
    expect(approval.decided_by).toBe(owner.user.id);

    const dup = await pushOne(ctx, owner.token, op);
    expect(dup.status).toBe('processed');
    expect((dup as any).duplicate).toBe(true);
    expect(Number((await inventoryRow(ctx, productId)).quantity)).toBe(18);
    expect(Number((await ctx.db.query('SELECT outstanding_balance FROM customers WHERE id = $1', [customerId])).rows[0].outstanding_balance)).toBe(3000);

    const secondDecision = await pushOne(ctx, owner.token, makeOp(owner.user, 'credit.decide', { approval_id: approval1, decision: 'rejected', notes: 'Too late', override_limit: false }));
    expect(secondDecision.status).toBe('conflict');
    expect(secondDecision.code).toBe('ALREADY_PROCESSED');
  });

  it('supports partially paid credit sales and records the cash portion on approval', async () => {
    const payload = {
      ...salePayload(productId, 1500, 2, [{ method: 'cash', amount: 1000, reference: null }]),
      customer_id: customerId
    };
    const req = await pushOne(ctx, attendant.token, makeOp(attendant.user, 'credit.request', payload));
    expect(req.status).toBe('processed');
    expect(req.result.credit_amount).toBe(2000);
    // Outstanding 3000 + new credit 2000 = limit 5000.
    const before = Number((await ctx.db.query(`SELECT COALESCE(SUM(amount),0)::float8 AS s FROM cashbook WHERE reference_type = 'sale' AND reference_id = $1`, [payload.id])).rows[0].s);
    expect(before).toBe(0);
    const decide = await pushOne(ctx, owner.token, makeOp(owner.user, 'credit.decide', { approval_id: req.result.approval_id, decision: 'approved', notes: null, override_limit: false }));
    expect(decide.status).toBe('processed');
    const cust = (await ctx.db.query('SELECT outstanding_balance, credit_limit FROM customers WHERE id = $1', [customerId])).rows[0];
    expect(Number(cust.outstanding_balance)).toBe(5000);
    const cash = Number((await ctx.db.query(`SELECT COALESCE(SUM(amount),0)::float8 AS s FROM cashbook WHERE reference_type = 'sale' AND reference_id = $1`, [payload.id])).rows[0].s);
    expect(cash).toBe(1000);
    const payments = (await ctx.db.query('SELECT method, amount FROM payments WHERE sale_id = $1', [payload.id])).rows;
    expect(payments).toHaveLength(1);
    expect(payments[0].method).toBe('cash');
    expect(Number(payments[0].amount)).toBe(1000);
    const sale = (await ctx.db.query('SELECT status, payment_status, amount_paid FROM sales WHERE id = $1', [payload.id])).rows[0];
    expect(sale.status).toBe('completed');
    expect(sale.payment_status).toBe('partial_credit');
    expect(Number(sale.amount_paid)).toBe(1000);
  });

  it('flags over-limit requests as conflicts and allows an explicit owner override', async () => {
    const payload = { ...salePayload(productId, 1500, 2, []), customer_id: customerId };
    const req = await pushOne(ctx, attendant.token, makeOp(attendant.user, 'credit.request', payload));
    expect(req.status).toBe('processed');
    const approvalId = req.result.approval_id;

    const denied = await pushOne(ctx, owner.token, makeOp(owner.user, 'credit.decide', { approval_id: approvalId, decision: 'approved', notes: null, override_limit: false }));
    expect(denied.status).toBe('conflict');
    expect(denied.code).toBe('CREDIT_LIMIT_EXCEEDED');
    expect(denied.server_record.outstanding_balance).toBe(5000);
    expect(denied.server_record.credit_limit).toBe(5000);

    expect(Number((await inventoryRow(ctx, productId)).quantity)).toBe(16);
    expect(Number((await ctx.db.query('SELECT outstanding_balance FROM customers WHERE id = $1', [customerId])).rows[0].outstanding_balance)).toBe(5000);
    expect((await ctx.db.query('SELECT status FROM approvals WHERE id = $1', [approvalId])).rows[0].status).toBe('pending');

    const override = await pushOne(ctx, owner.token, makeOp(owner.user, 'credit.decide', { approval_id: approvalId, decision: 'approved', notes: 'Owner approved above limit', override_limit: true }));
    expect(override.status).toBe('processed');
    expect(Number((await ctx.db.query('SELECT outstanding_balance FROM customers WHERE id = $1', [customerId])).rows[0].outstanding_balance)).toBe(8000);
    expect(Number((await inventoryRow(ctx, productId)).quantity)).toBe(14);
    const approval = (await ctx.db.query('SELECT details FROM approvals WHERE id = $1', [approvalId])).rows[0];
    const details = typeof approval.details === 'string' ? JSON.parse(approval.details) : approval.details;
    expect(details.override_limit).toBe(true);
  });

  it('rejects a credit request with no credit portion and rejects credit sales without a customer', async () => {
    const fullyPaid = { ...salePayload(productId, 1500, 1, [{ method: 'cash', amount: 1500 }]), customer_id: customerId };
    const r1 = await pushOne(ctx, attendant.token, makeOp(attendant.user, 'credit.request', fullyPaid));
    expect(r1.status).toBe('failed');
    expect(r1.code).toBe('INVALID_CREDIT_SALE');

    const noCustomer = salePayload(productId, 1500, 1, []);
    const r2 = await pushOne(ctx, attendant.token, makeOp(attendant.user, 'credit.request', noCustomer));
    expect(r2.status).toBe('failed');
    expect(r2.code).toBe('VALIDATION_ERROR');
  });

  it('records partial and full repayments oldest-first, updates debt, and blocks attendants from receiving cash', async () => {
    const denied = await pushOne(ctx, attendant.token, makeOp(attendant.user, 'credit.repay', { id: randomUUID(), customer_id: customerId, amount: 1000, method: 'cash', reference: null }));
    expect(denied.status).toBe('failed');
    expect(denied.code).toBe('FORBIDDEN');

    const over = await pushOne(ctx, manager.token, makeOp(manager.user, 'credit.repay', { id: randomUUID(), customer_id: customerId, amount: 999999, method: 'cash', reference: null }));
    expect(over.status).toBe('failed');
    expect(over.code).toBe('REPAYMENT_EXCEEDS_BALANCE');

    const repay1Id = randomUUID();
    const repay1 = await pushOne(ctx, manager.token, makeOp(manager.user, 'credit.repay', { id: repay1Id, customer_id: customerId, amount: 3000, method: 'cash', reference: 'RCPT-1', paid_at: new Date().toISOString(), notes: 'First repayment' }));
    expect(repay1.status).toBe('processed');
    expect(repay1.result.outstanding_after).toBe(5000);
    expect(repay1.result.allocations[0].credit_sale_id).toBe(creditSale1);
    expect(repay1.result.allocations[0].status).toBe('paid');

    const cs1 = (await ctx.db.query('SELECT status, balance, amount_paid FROM credit_sales WHERE id = $1', [creditSale1])).rows[0];
    expect(cs1.status).toBe('paid');
    expect(Number(cs1.balance)).toBe(0);
    expect(Number(cs1.amount_paid)).toBe(3000);
    expect(Number((await ctx.db.query('SELECT outstanding_balance FROM customers WHERE id = $1', [customerId])).rows[0].outstanding_balance)).toBe(5000);

    const cp = (await ctx.db.query('SELECT * FROM credit_payments WHERE received_by = $1', [manager.user.id])).rows;
    expect(cp).toHaveLength(1);
    expect(Number(cp[0].amount)).toBe(3000);
    expect(cp[0].method).toBe('cash');
    const cash = (await ctx.db.query(`SELECT COALESCE(SUM(amount),0)::float8 AS s FROM cashbook WHERE reference_type = 'credit_repayment' AND reference_id = $1`, [repay1Id])).rows[0];
    expect(Number(cash.s)).toBe(3000);

    const repay2 = await pushOne(ctx, manager.token, makeOp(manager.user, 'credit.repay', { id: randomUUID(), customer_id: customerId, amount: 5000, method: 'mobile_money', reference: 'MOMO-REPAY' }));
    expect(repay2.status).toBe('processed');
    expect(repay2.result.outstanding_after).toBe(0);
    const open = await ctx.db.query(`SELECT count(*)::int AS n FROM credit_sales WHERE customer_id = $1 AND balance > 0.009`, [customerId]);
    expect(Number(open.rows[0].n)).toBe(0);
    const payments = (await ctx.db.query('SELECT count(*)::int AS n FROM credit_payments WHERE customer_id = $1', [customerId])).rows[0];
    expect(Number(payments.n)).toBeGreaterThanOrEqual(3);
  });

  it('keeps rejected credit sales as history without stock or debt changes', async () => {
    const payload = { ...salePayload(productId, 1500, 1, []), customer_id: customerId };
    const req = await pushOne(ctx, attendant.token, makeOp(attendant.user, 'credit.request', payload));
    expect(req.status).toBe('processed');
    const stockBefore = Number((await inventoryRow(ctx, productId)).quantity);
    const rejected = await pushOne(ctx, owner.token, makeOp(owner.user, 'credit.decide', { approval_id: req.result.approval_id, decision: 'rejected', notes: 'Customer not known', override_limit: false }));
    expect(rejected.status).toBe('processed');
    expect(rejected.result.status).toBe('rejected');
    expect(Number((await inventoryRow(ctx, productId)).quantity)).toBe(stockBefore);
    expect(Number((await ctx.db.query('SELECT outstanding_balance FROM customers WHERE id = $1', [customerId])).rows[0].outstanding_balance)).toBe(0);
    const sale = (await ctx.db.query('SELECT status FROM sales WHERE id = $1', [payload.id])).rows[0];
    expect(sale.status).toBe('rejected');
    const cs = (await ctx.db.query('SELECT status, rejection_reason FROM credit_sales WHERE id = $1', [req.result.credit_sale_id])).rows[0];
    expect(cs.status).toBe('rejected');
    expect(cs.rejection_reason).toContain('Customer not known');
  });
});
