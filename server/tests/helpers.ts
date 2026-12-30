import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import type { Express } from 'express';
import { buildApp } from '../src/app';
import { getConfig, type AppConfig } from '../src/config';
import { createDatabase, runMigrations, type Database } from '../src/db';
import { seedDatabase } from '../src/seed';

export interface TestContext {
  db: Database;
  config: AppConfig;
  app: Express;
  backupDir: string;
  close: () => Promise<void>;
}

export async function setupTest(envOverrides: Record<string, string> = {}): Promise<TestContext> {
  const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-pos-test-'));
  const config = getConfig({
    NODE_ENV: 'test',
    OWNER_EMAIL: 'owner@test.local',
    OWNER_PASSWORD: 'OwnerPass123!',
    OWNER_NAME: 'Test Owner',
    SEED_DEMO_STAFF: 'true',
    MANAGER_EMAIL: 'manager@test.local',
    MANAGER_PASSWORD: 'ManagerPass123!',
    ATTENDANT_EMAIL: 'attendant@test.local',
    ATTENDANT_PASSWORD: 'AttendantPass123!',
    BACKUP_ENCRYPTION_KEY: 'test-backup-key-that-is-long-enough-for-tests-0123456789',
    BACKUP_DIR: backupDir,
    BACKUP_SCHEDULE: 'off',
    ...envOverrides
  });
  const db = await createDatabase({ memory: true });
  await runMigrations(db, path.resolve(process.cwd(), 'server/migrations'));
  await seedDatabase(db, config);
  const app = buildApp(db, config);
  return {
    db,
    config,
    app,
    backupDir,
    close: async () => {
      await db.close();
      try {
        fs.rmSync(backupDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  };
}

export async function login(ctx: TestContext, email: string, password: string) {
  const res = await request(ctx.app).post('/api/auth/login').send({ email, password });
  if (res.status !== 200) throw new Error(`Login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as { token: string; user: any; expires_at: string };
}

export async function loginOwner(ctx: TestContext) {
  return login(ctx, ctx.config.owner.email, ctx.config.owner.password);
}
export async function loginManager(ctx: TestContext) {
  return login(ctx, ctx.config.manager.email, ctx.config.manager.password);
}
export async function loginAttendant(ctx: TestContext) {
  return login(ctx, ctx.config.attendant.email, ctx.config.attendant.password);
}

export function makeOp(
  user: { id: string },
  type: string,
  payload: Record<string, any>,
  options?: { id?: string; base_version?: number; force?: boolean; device_id?: string; created_at?: string }
) {
  return {
    id: options?.id ?? randomUUID(),
    device_id: options?.device_id ?? 'test-device-0001',
    user_id: user.id,
    type,
    payload,
    created_at: options?.created_at ?? new Date().toISOString(),
    ...(options?.base_version !== undefined ? { base_version: options.base_version } : {}),
    ...(options?.force !== undefined ? { force: options.force } : {})
  };
}

export async function push(ctx: TestContext, token: string, operations: any[], deviceId = 'test-device-0001') {
  const res = await request(ctx.app)
    .post('/api/sync/push')
    .set('Authorization', `Bearer ${token}`)
    .send({ device: { id: deviceId, name: 'Test Device', platform: 'test' }, operations });
  if (res.status !== 200) throw new Error(`Push failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.results as Array<{ id: string; status: string; code?: string; error?: string; result?: any; server_record?: any; duplicate?: boolean }>;
}

export async function pushOne(ctx: TestContext, token: string, op: any, deviceId = 'test-device-0001') {
  const results = await push(ctx, token, [op], deviceId);
  return results[0];
}

export async function pull(ctx: TestContext, token: string) {
  const res = await request(ctx.app).get('/api/sync/pull').set('Authorization', `Bearer ${token}`);
  if (res.status !== 200) throw new Error(`Pull failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as any;
}

export const ownerId = async (ctx: TestContext) => (await loginOwner(ctx)).user.id;

export function categoryPayload(name: string, id: string = randomUUID()) {
  return { id, name, description: `${name} description`, is_active: true };
}

export function productPayload(overrides: Record<string, any> = {}) {
  return {
    id: randomUUID(),
    name: 'Test Charger',
    product_code: `PC-${randomUUID().slice(0, 8)}`,
    sku: `SKU-${randomUUID().slice(0, 8)}`,
    barcode: null,
    category_id: null,
    subcategory_id: null,
    brand: 'OJ',
    model: 'M1',
    description: 'Test product',
    purchase_price: 1000,
    selling_price: 1500,
    wholesale_price: 1300,
    min_stock_level: 2,
    unit: 'Piece',
    supplier_id: null,
    image_url: null,
    warranty_period: '6 months',
    status: 'active',
    custom_fields: {},
    initial_stock: 10,
    ...overrides
  };
}

export function customerPayload(overrides: Record<string, any> = {}) {
  return { id: randomUUID(), name: 'Test Customer', phone: `07${Math.floor(10000000 + Math.random() * 89999999)}`, email: null, address: 'Alero', credit_limit: 0, notes: null, is_active: true, ...overrides };
}

export function supplierPayload(overrides: Record<string, any> = {}) {
  return { id: randomUUID(), name: `Supplier ${randomUUID().slice(0, 6)}`, contact_person: 'Agent', phone: '0700000000', email: null, address: 'Kampala', notes: null, is_active: true, ...overrides };
}

export function salePayload(productId: string, unitPrice: number, quantity: number, payments: Array<{ method: string; amount: number; reference?: string | null }>, overrides: Record<string, any> = {}) {
  return {
    id: randomUUID(),
    receipt_no: `T-${randomUUID().slice(0, 12)}`,
    customer_id: null,
    items: [{ product_id: productId, quantity, unit_price: unitPrice, price_override: false }],
    discount: 0,
    payments,
    notes: null,
    ...overrides
  };
}

export async function createProduct(ctx: TestContext, token: string, overrides: Record<string, any> = {}) {
  const p = productPayload(overrides);
  const r = await pushOne(ctx, token, makeOp({ id: (await jwtUser(ctx, token)).id }, 'product.create', p));
  if (r.status !== 'processed') throw new Error(`product.create failed: ${JSON.stringify(r)}`);
  return p;
}

/** Decode the user id from the cached auth by calling /api/auth/me (tokens are opaque). */
export async function jwtUser(ctx: TestContext, token: string) {
  const res = await request(ctx.app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
  if (res.status !== 200) throw new Error(`me failed: ${res.status}`);
  return res.body.user;
}

export async function createCustomer(ctx: TestContext, token: string, overrides: Record<string, any> = {}) {
  const payload = customerPayload(overrides);
  const user = await jwtUser(ctx, token);
  const r = await pushOne(ctx, token, makeOp(user, 'customer.create', payload));
  if (r.status !== 'processed') throw new Error(`customer.create failed: ${JSON.stringify(r)}`);
  return payload;
}

export function inventoryRow(ctx: TestContext, productId: string) {
  return ctx.db.query('SELECT * FROM inventory WHERE product_id = $1', [productId]).then((r) => r.rows[0]);
}
