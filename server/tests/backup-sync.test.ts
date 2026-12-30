import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { pruneBackups, verifyBackupBuffer } from '../src/backups';
import {
  categoryPayload,
  createProduct,
  inventoryRow,
  loginAttendant,
  loginManager,
  loginOwner,
  makeOp,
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

describe('Encrypted backups, verification, download and restore', () => {
  let backupId: string;
  let backupFilename: string;
  let backupBytes: Buffer;
  let backupChecksum: string;
  let backupCounts: Record<string, number>;
  let productId: string;
  let saleId: string;

  it('creates and verifies an encrypted local backup (owner only)', async () => {
    // Seed some real business data first.
    expect((await pushOne(ctx, owner.token, makeOp(owner.user, 'category.create', categoryPayload('Backup Test Category')))).status).toBe('processed');
    const p = await createProduct(ctx, owner.token, { name: 'Backup Product', purchase_price: 1000, selling_price: 2000, initial_stock: 5 });
    productId = p.id;
    const sale = salePayload(productId, 2000, 1, [{ method: 'cash', amount: 2000 }]);
    saleId = sale.id;
    expect((await pushOne(ctx, owner.token, makeOp(owner.user, 'sale.create', sale))).status).toBe('processed');

    const denied = await request(ctx.app).post('/api/backups').set('Authorization', `Bearer ${manager.token}`).send({ note: 'Not allowed' });
    expect(denied.status).toBe(403);
    const deniedList = await request(ctx.app).get('/api/backups').set('Authorization', `Bearer ${attendant.token}`);
    expect(deniedList.status).toBe(403);

    const res = await request(ctx.app).post('/api/backups').set('Authorization', `Bearer ${owner.token}`).send({ note: 'Test backup' });
    expect(res.status).toBe(201);
    const backup = res.body.backup;
    expect(backup.status).toBe('completed');
    expect(backup.storage).toBe('local');
    expect(backup.verified_at).toBeTruthy();
    expect(backup.encryption).toBe('aes-256-gcm');
    expect(backup.size_bytes).toBeGreaterThan(100);
    expect(backup.table_counts.products).toBeGreaterThanOrEqual(1);
    expect(backup.table_counts.sales).toBeGreaterThanOrEqual(1);
    backupId = backup.id;
    backupFilename = backup.filename;
    backupChecksum = backup.checksum;
    backupCounts = backup.table_counts;

    const file = path.join(ctx.backupDir, backupFilename);
    expect(fs.existsSync(file)).toBe(true);
    backupBytes = fs.readFileSync(file);
    expect(backupBytes.subarray(0, 5).toString()).toBe('OJBK1');
    // Encrypted backup must not expose business data in plaintext.
    expect(backupBytes.includes(Buffer.from('Backup Test Category'))).toBe(false);

    const list = await request(ctx.app).get('/api/backups').set('Authorization', `Bearer ${owner.token}`);
    expect(list.status).toBe(200);
    expect(list.body.backups.some((b: any) => b.id === backupId)).toBe(true);
    expect(list.body.cloud_configured).toBe(false);
  });

  it('verifies the stored backup and detects a damaged copy', async () => {
    const res = await request(ctx.app).post(`/api/backups/${backupId}/verify`).set('Authorization', `Bearer ${owner.token}`);
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.table_counts.sales).toBeGreaterThanOrEqual(1);

    const tampered = Buffer.from(backupBytes);
    tampered[tampered.length - 1] = tampered[tampered.length - 1] ^ 0xff;
    const check = verifyBackupBuffer(tampered, backupChecksum, backupCounts, ctx.config);
    expect(check.ok).toBe(false);
    expect(check.message).toMatch(/Checksum mismatch/i);

    // A file with a valid checksum but wrong encryption key must still fail verification.
    const wrongKeyConfig = { ...ctx.config, backupKey: 'a-different-backup-key-for-negative-testing-1234567890' };
    const resultWrongKey = verifyBackupBuffer(backupBytes, backupChecksum, backupCounts, wrongKeyConfig);
    expect(resultWrongKey.ok).toBe(false);
  });

  it('downloads the encrypted backup file and rejects invalid restore confirmation', async () => {
    const dl = await request(ctx.app).get(`/api/backups/${backupId}/download`).set('Authorization', `Bearer ${owner.token}`).buffer(true).parse((res: any, cb: any) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: any) => chunks.push(Buffer.from(c)));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(dl.status).toBe(200);
    expect(Buffer.isBuffer(dl.body)).toBe(true);
    expect((dl.body as Buffer).equals(backupBytes)).toBe(true);

    const badConfirm = await request(ctx.app).post(`/api/backups/${backupId}/restore`).set('Authorization', `Bearer ${owner.token}`).send({ confirm: 'yes' });
    expect(badConfirm.status).toBe(400);
    expect(badConfirm.body.code).toBe('CONFIRMATION_REQUIRED');
  });

  it('restores a backup atomically, preserves its own record and the restoring session', async () => {
    expect((await pushOne(ctx, owner.token, makeOp(owner.user, 'category.create', categoryPayload('After Backup Category')))).status).toBe('processed');
    expect((await ctx.db.query(`SELECT 1 FROM categories WHERE name = 'After Backup Category'`)).rows).toHaveLength(1);

    const restore = await request(ctx.app)
      .post(`/api/backups/${backupId}/restore`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ confirm: 'RESTORE' });
    expect(restore.status).toBe(200);
    expect(restore.body.session_preserved).toBe(true);
    expect(restore.body.rows_inserted).toBeGreaterThan(20);

    // State before the backup is back; state created after the backup is gone.
    expect((await ctx.db.query(`SELECT 1 FROM categories WHERE name = 'Backup Test Category'`)).rows).toHaveLength(1);
    expect((await ctx.db.query(`SELECT 1 FROM categories WHERE name = 'After Backup Category'`)).rows).toHaveLength(0);
    expect((await ctx.db.query('SELECT 1 FROM products WHERE id = $1', [productId])).rows).toHaveLength(1);
    expect((await ctx.db.query('SELECT 1 FROM sales WHERE id = $1', [saleId])).rows).toHaveLength(1);

    // Backup metadata survives a restore, and the owner's current session still works.
    expect((await ctx.db.query('SELECT 1 FROM backups WHERE id = $1', [backupId])).rows).toHaveLength(1);
    const me = await request(ctx.app).get('/api/auth/me').set('Authorization', `Bearer ${owner.token}`);
    expect(me.status).toBe(200);
    expect((await row(`SELECT 1 AS x FROM audit_logs WHERE action = 'backup.restore'`))).toBeTruthy();

    // Data can be pulled again after the restore.
    const snap = await pull(ctx, owner.token);
    expect(snap.sales.some((s: any) => s.id === saleId)).toBe(true);
  });

  it('restores an uploaded backup file and rejects a corrupted upload without changing data', async () => {
    expect((await pushOne(ctx, owner.token, makeOp(owner.user, 'category.create', categoryPayload('Upload Marker Category')))).status).toBe('processed');
    const made = await request(ctx.app).post('/api/backups').set('Authorization', `Bearer ${owner.token}`).send({ note: 'Second backup' });
    expect(made.status).toBe(201);
    const file2 = path.join(ctx.backupDir, made.body.backup.filename);
    const bytes2 = fs.readFileSync(file2);

    // Mutate after the second backup.
    expect((await pushOne(ctx, owner.token, makeOp(owner.user, 'category.create', categoryPayload('After Upload Backup')))).status).toBe('processed');

    const corrupt = Buffer.from(bytes2);
    corrupt[20] = corrupt[20] ^ 0xff;
    const bad = await request(ctx.app)
      .post('/api/backups/restore-upload')
      .set('Authorization', `Bearer ${owner.token}`)
      .field('confirm', 'RESTORE')
      .attach('file', corrupt, 'corrupt.ojbak');
    expect(bad.status).toBe(422);
    // Corrupt upload must not alter current data.
    expect((await ctx.db.query(`SELECT 1 FROM categories WHERE name = 'After Upload Backup'`)).rows).toHaveLength(1);

    const good = await request(ctx.app)
      .post('/api/backups/restore-upload')
      .set('Authorization', `Bearer ${owner.token}`)
      .field('confirm', 'RESTORE')
      .attach('file', bytes2, 'second.ojbak');
    expect(good.status).toBe(200);
    expect((await ctx.db.query(`SELECT 1 FROM categories WHERE name = 'Upload Marker Category'`)).rows).toHaveLength(1);
    expect((await ctx.db.query(`SELECT 1 FROM categories WHERE name = 'After Upload Backup'`)).rows).toHaveLength(0);
    expect((await ctx.db.query(`SELECT 1 FROM audit_logs WHERE action = 'backup.restore'`)).rows.length).toBeGreaterThanOrEqual(1);
  });

  it('reports a failed backup when cloud storage is enabled but not configured; local file is still verified', async () => {
    const settingsOp = await pushOne(ctx, owner.token, makeOp(owner.user, 'settings.update', { values: { backup_cloud_enabled: true } }));
    expect(settingsOp.status).toBe('processed');
    const res = await request(ctx.app).post('/api/backups').set('Authorization', `Bearer ${owner.token}`).send({ note: 'Cloud requested' });
    expect(res.status).toBe(201);
    const b = res.body.backup;
    expect(b.storage).toBe('local');
    expect(b.status).toBe('failed');
    expect(b.note).toMatch(/Cloud upload failed|not configured/i);
    expect(fs.existsSync(path.join(ctx.backupDir, b.filename))).toBe(true);
    // Confirm the local file itself still verifies.
    const verify = verifyBackupBuffer(fs.readFileSync(path.join(ctx.backupDir, b.filename)), b.checksum, b.table_counts, ctx.config);
    expect(verify.ok).toBe(true);
    expect((await pushOne(ctx, owner.token, makeOp(owner.user, 'settings.update', { values: { backup_cloud_enabled: false } }))).status).toBe('processed');
  });

  it('prunes old backups and their files according to retention', async () => {
    const made = await request(ctx.app).post('/api/backups').set('Authorization', `Bearer ${owner.token}`).send({ note: 'Old backup' });
    const old = made.body.backup;
    await ctx.db.query(`UPDATE backups SET created_at = now() - interval '40 days' WHERE id = $1`, [old.id]);
    const removed = await pruneBackups(ctx.db, ctx.config, 30);
    expect(removed).toBeGreaterThanOrEqual(1);
    expect((await ctx.db.query('SELECT 1 FROM backups WHERE id = $1', [old.id])).rows).toHaveLength(0);
    expect(fs.existsSync(path.join(ctx.backupDir, old.filename))).toBe(false);
  });

  it('deletes a backup through the API and removes its file', async () => {
    const made = await request(ctx.app).post('/api/backups').set('Authorization', `Bearer ${owner.token}`).send({ note: 'To delete' });
    const b = made.body.backup;
    expect(fs.existsSync(path.join(ctx.backupDir, b.filename))).toBe(true);
    const del = await request(ctx.app).delete(`/api/backups/${b.id}`).set('Authorization', `Bearer ${owner.token}`);
    expect(del.status).toBe(200);
    expect(fs.existsSync(path.join(ctx.backupDir, b.filename))).toBe(false);
    expect((await ctx.db.query('SELECT 1 FROM backups WHERE id = $1', [b.id])).rows).toHaveLength(0);
  });
});

describe('Multiple devices working offline against shared stock', () => {
  it('keeps the first sale and flags the second as a stock conflict, then resolves it after stock is adjusted', async () => {
    const p = await createProduct(ctx, owner.token, { name: 'Scarce Item', purchase_price: 100, selling_price: 500, initial_stock: 1 });

    const deviceA = 'device-a-phone';
    const deviceB = 'device-b-desktop';
    const saleA = await pushOne(ctx, owner.token, makeOp(owner.user, 'sale.create', salePayload(p.id, 500, 1, [{ method: 'cash', amount: 500 }])), deviceA);
    expect(saleA.status).toBe('processed');

    const saleBOp = makeOp(owner.user, 'sale.create', salePayload(p.id, 500, 1, [{ method: 'cash', amount: 500 }]), { device_id: deviceB });
    const saleB = await pushOne(ctx, owner.token, saleBOp, deviceB);
    expect(saleB.status).toBe('conflict');
    expect(saleB.code).toBe('INSUFFICIENT_STOCK');
    expect(Number((await inventoryRow(ctx, p.id)).quantity)).toBe(0);

    // No partial sale or payment was saved for the conflicting device.
    expect((await ctx.db.query('SELECT 1 FROM sales WHERE id = $1', [saleBOp.payload.id])).rows).toHaveLength(0);
    expect((await ctx.db.query('SELECT 1 FROM payments WHERE sale_id = $1', [saleBOp.payload.id])).rows).toHaveLength(0);

    // Owner receives new stock and retries the same queued operation (same operation ID) after resolving the conflict.
    const buy = await pushOne(
      ctx,
      owner.token,
      makeOp(owner.user, 'purchase.create', { id: randomUUID(), purchase_no: `PO-${randomUUID().slice(0, 8)}`, supplier_id: null, purchase_date: new Date().toISOString(), items: [{ product_id: p.id, quantity: 2, unit_cost: 300 }], paid_amount: 600, payment_method: 'cash', notes: 'Restock' })
    );
    expect(buy.status).toBe('processed');
    const retry = await pushOne(ctx, owner.token, saleBOp, deviceB);
    expect(retry.status).toBe('processed');
    expect(Number((await inventoryRow(ctx, p.id)).quantity)).toBe(1);

    // Both finished sales share exactly one successful result each; the first operation is not run twice.
    const logA = await ctx.db.query('SELECT count(*)::int AS n FROM sales WHERE receipt_no = $1', [saleA.result.receipt_no]);
    expect(Number(logA.rows[0].n)).toBe(1);
    const logB = await ctx.db.query('SELECT count(*)::int AS n FROM sales WHERE receipt_no = $1', [saleBOp.payload.receipt_no]);
    expect(Number(logB.rows[0].n)).toBe(1);
  });

  it('processes a batch in order and isolates a failed operation from the others', async () => {
    const p = await createProduct(ctx, owner.token, { name: 'Batch Item', purchase_price: 100, selling_price: 300, initial_stock: 10 });
    const ops = [
      makeOp(owner.user, 'customer.create', { id: randomUUID(), name: 'Batch Customer', phone: null, email: null, address: null, credit_limit: 0, notes: null, is_active: true }),
      makeOp(owner.user, 'sale.create', salePayload(p.id, 300, 2, [{ method: 'cash', amount: 600 }])),
      makeOp(owner.user, 'category.create', categoryPayload('Batch Category')),
      makeOp(owner.user, 'sale.create', salePayload(p.id, 999, 1, [{ method: 'cash', amount: 999 }])) // price mismatch -> conflict, others must still commit
    ];
    const results = await push(ctx, owner.token, ops, 'batch-device');
    expect(results.map((r) => r.status)).toEqual(['processed', 'processed', 'processed', 'conflict']);
    expect(results[3].code).toBe('PRICE_CHANGED');
    expect(Number((await inventoryRow(ctx, p.id)).quantity)).toBe(8);
    expect((await ctx.db.query(`SELECT 1 FROM categories WHERE name = 'Batch Category'`)).rows).toHaveLength(1);
    expect((await ctx.db.query(`SELECT 1 FROM customers WHERE name = 'Batch Customer'`)).rows).toHaveLength(1);
    // Pushing the batch again is fully idempotent for the three successful operations.
    const again = await push(ctx, owner.token, ops, 'batch-device');
    expect(again.slice(0, 3).every((r) => r.status === 'processed' && (r as any).duplicate === true)).toBe(true);
    expect(Number((await inventoryRow(ctx, p.id)).quantity)).toBe(8);
  });

  it('validates sync payloads and unknown operation types without changing data', async () => {
    const badPayload = await pushOne(ctx, owner.token, makeOp(owner.user, 'customer.create', { id: randomUUID(), name: '' }));
    expect(badPayload.status).toBe('failed');
    expect(badPayload.code).toBe('VALIDATION_ERROR');
    const unknown = await pushOne(ctx, owner.token, makeOp(owner.user, 'made.up.operation', {}));
    expect(unknown.status).toBe('failed');
    expect(unknown.code).toBe('UNKNOWN_OPERATION');
    const malformed = await request(ctx.app).post('/api/sync/push').set('Authorization', `Bearer ${owner.token}`).send({ device: { id: 'x', name: 'x' }, operations: 'nope' });
    expect(malformed.status).toBe(400);
  });
});
