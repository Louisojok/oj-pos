import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { getConfig } from '../src/config';
import { createDatabase, runMigrations } from '../src/db';
import { seedDatabase } from '../src/seed';
import { createCustomer, createProduct, loginOwner, makeOp, pushOne, salePayload, type TestContext } from './helpers';

describe('Database upgrade path', () => {
  it('marks an older refunded credit sale as cancelled when migration 003 runs, without changing paid or open credit sales', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-pos-migration-test-'));
    const legacyMigrations = path.join(root, 'legacy-migrations');
    fs.mkdirSync(legacyMigrations);
    const allMigrations = path.resolve(process.cwd(), 'server/migrations');
    for (const file of ['001_initial.sql', '002_refunds.sql']) {
      fs.copyFileSync(path.join(allMigrations, file), path.join(legacyMigrations, file));
    }

    const db = await createDatabase({ memory: true });
    try {
      // Start from a database that has only migrations 001 and 002.
      const legacyApplied = await runMigrations(db, legacyMigrations);
      expect(legacyApplied).toEqual(['001_initial.sql', '002_refunds.sql']);

      const config = getConfig({
        NODE_ENV: 'test',
        OWNER_EMAIL: 'owner@test.local',
        OWNER_PASSWORD: 'OwnerPass123!',
        OWNER_NAME: 'Test Owner',
        SEED_DEMO_STAFF: 'true',
        BACKUP_ENCRYPTION_KEY: 'test-backup-key-that-is-long-enough-for-tests-0123456789',
        BACKUP_DIR: path.join(root, 'backups'),
        BACKUP_SCHEDULE: 'off'
      });
      await seedDatabase(db, config);
      const ctx: TestContext = { db, config, app: buildApp(db, config), backupDir: path.join(root, 'backups'), close: async () => undefined };
      const owner = await loginOwner(ctx);

      const product = await createProduct(ctx, owner.token, { name: 'Upgrade Test Phone', purchase_price: 3000, selling_price: 5000, initial_stock: 10, min_stock_level: 1 });
      const future = new Date(Date.now() + 7 * 86400000).toISOString();

      async function approvedCreditSale(customerId: string, receiptNo: string, payments: Array<{ method: string; amount: number }> = []) {
        const request = salePayload(product.id, 5000, 1, payments, { receipt_no: receiptNo, customer_id: customerId, due_date: future });
        const req = await pushOne(ctx, owner.token, makeOp(owner.user, 'credit.request', request));
        expect(req.status).toBe('processed');
        const approved = await pushOne(ctx, owner.token, makeOp(owner.user, 'credit.decide', { approval_id: req.result.approval_id, decision: 'approved', notes: 'Upgrade test', override_limit: false }));
        expect(approved.status).toBe('processed');
        return request.id;
      }

      // 1. An old refunded credit sale, left by the 002 code: sale reversed, credit sale 'paid' with balance 0.
      const oldCustomer = await createCustomer(ctx, owner.token, { name: 'Old Refund Customer', credit_limit: 50000 });
      const oldRefundSaleId = await approvedCreditSale(oldCustomer.id, 'UPG-OLD-REFUND', [{ method: 'cash', amount: 2000 }]);
      await db.query(
        `UPDATE sales SET status = 'reversed', refund_amount = 2000, refund_method = 'cash', refund_reason = 'Refund before migration 003', refunded_at = now(), updated_at = now(), version = version + 1 WHERE id = $1`,
        [oldRefundSaleId]
      );
      await db.query(`UPDATE credit_sales SET balance = 0, status = 'paid', updated_at = now() WHERE sale_id = $1`, [oldRefundSaleId]);
      await db.query(`UPDATE customers SET outstanding_balance = 0, updated_at = now() WHERE id = $1`, [oldCustomer.id]);

      // 2. A credit sale that was genuinely paid in full must stay 'paid'.
      const paidCustomer = await createCustomer(ctx, owner.token, { name: 'Fully Paid Customer', credit_limit: 50000 });
      const paidSaleId = await approvedCreditSale(paidCustomer.id, 'UPG-PAID');
      await db.query(`UPDATE credit_sales SET amount_paid = principal, balance = 0, status = 'paid', updated_at = now() WHERE sale_id = $1`, [paidSaleId]);
      await db.query(`UPDATE customers SET outstanding_balance = 0, updated_at = now() WHERE id = $1`, [paidCustomer.id]);

      // 3. An open credit sale must stay open.
      const openCustomer = await createCustomer(ctx, owner.token, { name: 'Open Credit Customer', credit_limit: 50000 });
      const openSaleId = await approvedCreditSale(openCustomer.id, 'UPG-OPEN');

      // Run the remaining migration(s).
      const applied = await runMigrations(db, allMigrations);
      expect(applied).toEqual(['003_refund_followup.sql']);
      expect(await runMigrations(db, allMigrations)).toEqual([]);

      const oldRefund = (await db.query(`SELECT cs.status, cs.balance, s.status AS sale_status, s.refund_amount FROM credit_sales cs JOIN sales s ON s.id = cs.sale_id WHERE cs.sale_id = $1`, [oldRefundSaleId])).rows[0];
      expect(oldRefund.status).toBe('cancelled');
      expect(Number(oldRefund.balance)).toBe(0);
      expect(oldRefund.sale_status).toBe('reversed');
      expect(Number(oldRefund.refund_amount)).toBe(2000);

      const fullyPaid = (await db.query(`SELECT cs.status, cs.balance FROM credit_sales cs WHERE cs.sale_id = $1`, [paidSaleId])).rows[0];
      expect(fullyPaid.status).toBe('paid');
      expect(Number(fullyPaid.balance)).toBe(0);

      const open = (await db.query(`SELECT cs.status, cs.balance FROM credit_sales cs WHERE cs.sale_id = $1`, [openSaleId])).rows[0];
      expect(open.status).toBe('approved');
      expect(Number(open.balance)).toBe(5000);

      const appliedNames = (await db.query('SELECT name FROM schema_migrations ORDER BY name')).rows.map((r: any) => r.name);
      expect(appliedNames).toEqual(['001_initial.sql', '002_refunds.sql', '003_refund_followup.sql']);
    } finally {
      await db.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
