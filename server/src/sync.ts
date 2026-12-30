import { hasPerm, type AuthUser } from './auth';
import type { Database, Queryable } from './db';
import { MONEY_KEYS, normalizeRows } from './serialize';
import { getDefaultBranchId, getSettings } from './settings';

async function rows(q: Queryable, sql: string, params: any[] = [], numberKeys: string[] = []) {
  const res = await q.query(sql, params);
  return normalizeRows(res.rows, numberKeys);
}

/**
 * Build a full, permission-filtered snapshot for offline use. The frontend stores it in IndexedDB.
 * Sensitive financial data is withheld on the server from roles without the matching permission.
 */
export async function buildPullSnapshot(db: Database, user: AuthUser) {
  return db.tx(async (q) => {
    const can = (p: string) => hasPerm(user, p);
    const fullSales = can('sales.view_all');
    const canSales = can('sales.view');
    const canCustomers = can('customers.view') || can('sales.process') || can('credit.request') || can('customers.manage');
    const canSuppliers = can('suppliers.view') || can('suppliers.manage') || can('purchases.view');
    const canPurchases = can('purchases.view') || can('purchases.manage');
    const canExpenses = can('expenses.view') || can('expenses.manage');
    const canAllCash = can('cashbook.view') || can('cashbook.manage');
    const canOwnCash = can('cash.session');
    const canSeeAllApprovals = can('credit.approve') || can('cashbook.approve');
    const canInventory = can('inventory.view') || can('inventory.manage') || can('products.view');
    const canCredit = canCustomers || can('credit.request') || can('credit.repay') || can('credit.approve') || can('sales.view');

    const defaultBranchId = await getDefaultBranchId(q);
    const settings = await getSettings(q);

    const roles = await rows(q, 'SELECT * FROM roles ORDER BY created_at');
    const users = await rows(
      q,
      `SELECT u.id, u.name, u.email, u.phone, u.is_active, u.created_at, u.updated_at,
              r.id AS role_id, r.key AS role_key, r.name AS role_name
       FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
       ORDER BY u.name`
    );
    const branches = await rows(q, 'SELECT * FROM branches ORDER BY is_default DESC, name');
    const categories = await rows(q, 'SELECT * FROM categories ORDER BY name');
    const subcategories = await rows(q, 'SELECT * FROM subcategories ORDER BY name');
    const fieldDefinitionsRaw = await rows(q, 'SELECT * FROM product_field_definitions ORDER BY sort_order, name');
    const fieldDefinitions = fieldDefinitionsRaw.map((f: any) => ({ ...f, options: Array.isArray(f.options) ? f.options : [] }));

    const productRows = await rows(
      q,
      `SELECT p.*, COALESCE(i.quantity, 0) AS quantity, COALESCE(i.avg_cost, 0) AS avg_cost
       FROM products p
       LEFT JOIN inventory i ON i.product_id = p.id AND i.branch_id = $1
       ORDER BY p.name`,
      [defaultBranchId],
      ['purchase_price', 'selling_price', 'wholesale_price', 'quantity', 'avg_cost']
    );
    const customFieldRows = await rows(q, 'SELECT * FROM product_custom_fields');
    const defById = new Map<string, any>(fieldDefinitions.map((d: any) => [d.id, d]));
    const customByProduct = new Map<string, Record<string, any>>();
    for (const cf of customFieldRows as any[]) {
      const def = defById.get(cf.field_definition_id);
      if (!def || !def.is_active) continue;
      let value: any = cf.value;
      if (value !== null && def.data_type === 'number') value = Number(value);
      if (value !== null && def.data_type === 'boolean') value = value === 'true' || value === '1';
      const map = customByProduct.get(cf.product_id) ?? {};
      map[def.key] = value;
      customByProduct.set(cf.product_id, map);
    }
    const products = productRows.map((p: any) => ({ ...p, custom_fields: customByProduct.get(p.id) ?? {} }));
    const productImages = await rows(q, 'SELECT * FROM product_images ORDER BY sort_order');

    const inventory = canInventory
      ? await rows(q, 'SELECT * FROM inventory WHERE branch_id = $1 ORDER BY product_id', [defaultBranchId], ['quantity', 'avg_cost'])
      : [];
    const stockMovements = canInventory
      ? await rows(q, 'SELECT * FROM stock_movements ORDER BY created_at DESC LIMIT 5000', [], ['quantity', 'unit_cost'])
      : [];

    const customers = canCustomers ? await rows(q, 'SELECT * FROM customers ORDER BY name', [], ['credit_limit', 'outstanding_balance']) : [];
    const suppliers = canSuppliers ? await rows(q, 'SELECT * FROM suppliers ORDER BY name', [], ['balance']) : [];

    let sales: any[] = [];
    let saleItems: any[] = [];
    let payments: any[] = [];
    if (canSales) {
      const saleWhere = fullSales ? '' : 'WHERE s.cashier_id = $1';
      const saleParams = fullSales ? [] : [user.id];
      sales = await rows(
        q,
        `SELECT s.*, c.name AS customer_name, u.name AS cashier_name, ru.name AS refunded_by_name
         FROM sales s
         LEFT JOIN customers c ON c.id = s.customer_id
         JOIN users u ON u.id = s.cashier_id
         LEFT JOIN users ru ON ru.id = s.refunded_by
         ${saleWhere}
         ORDER BY s.sold_at DESC`,
        saleParams,
        ['subtotal', 'discount', 'tax_amount', 'total', 'amount_paid', 'credit_amount', 'refund_amount']
      );
      const itemWhere = fullSales ? '' : 'WHERE s.cashier_id = $1';
      saleItems = await rows(
        q,
        `SELECT si.* FROM sale_items si JOIN sales s ON s.id = si.sale_id ${itemWhere} ORDER BY si.created_at`,
        saleParams,
        ['quantity', 'unit_price', 'unit_cost', 'line_total']
      );
      payments = await rows(
        q,
        `SELECT p.* FROM payments p JOIN sales s ON s.id = p.sale_id ${itemWhere} ORDER BY p.created_at`,
        saleParams,
        ['amount']
      );
    }

    const creditSales = canCredit
      ? await rows(
          q,
          `SELECT cs.*, c.name AS customer_name, c.phone AS customer_phone, s.receipt_no, s.sold_at
           FROM credit_sales cs
           JOIN customers c ON c.id = cs.customer_id
           JOIN sales s ON s.id = cs.sale_id
           ORDER BY cs.created_at DESC`,
          [],
          ['principal', 'amount_paid', 'balance']
        )
      : [];
    const creditPayments = canCredit
      ? await rows(
          q,
          `SELECT cp.*, c.name AS customer_name FROM credit_payments cp JOIN customers c ON c.id = cp.customer_id ORDER BY cp.paid_at DESC`,
          [],
          ['amount']
        )
      : [];

    let purchases: any[] = [];
    let purchaseItems: any[] = [];
    let supplierPayments: any[] = [];
    if (canPurchases) {
      purchases = await rows(
        q,
        `SELECT p.*, s.name AS supplier_name, u.name AS recorded_by_name FROM purchases p
         LEFT JOIN suppliers s ON s.id = p.supplier_id JOIN users u ON u.id = p.recorded_by
         ORDER BY p.purchase_date DESC`,
        [],
        ['subtotal', 'total', 'paid_amount', 'return_total']
      );
      purchaseItems = await rows(q, 'SELECT * FROM purchase_items ORDER BY created_at', [], ['quantity', 'returned_qty', 'unit_cost', 'line_total']);
      supplierPayments = await rows(q, 'SELECT * FROM supplier_payments ORDER BY paid_at DESC', [], ['amount']);
    }

    const expenseCategories = canExpenses || can('expenses.manage') ? await rows(q, 'SELECT * FROM expense_categories ORDER BY name') : [];
    const expenses = canExpenses
      ? await rows(
          q,
          `SELECT e.*, ec.name AS category_name, u.name AS responsible_user_name
           FROM expenses e JOIN expense_categories ec ON ec.id = e.category_id JOIN users u ON u.id = e.responsible_user_id
           ORDER BY e.expense_date DESC`,
          [],
          ['amount']
        )
      : [];

    let cashSessions: any[] = [];
    let cashbook: any[] = [];
    let cashReconciliations: any[] = [];
    const sessionFilter = canAllCash ? '' : 'WHERE cs.user_id = $1';
    const sessionParams = canAllCash ? [] : [user.id];
    if (canAllCash || canOwnCash) {
      cashSessions = await rows(
        q,
        `SELECT cs.*, u.name AS user_name FROM cash_sessions cs JOIN users u ON u.id = cs.user_id ${sessionFilter} ORDER BY cs.opened_at DESC`,
        sessionParams,
        ['opening_balance', 'closing_expected', 'closing_actual', 'variance']
      );
      if (canAllCash) {
        cashbook = await rows(q, 'SELECT * FROM cashbook ORDER BY entry_date DESC, created_at DESC', [], ['amount']);
      } else {
        cashbook = await rows(
          q,
          `SELECT cb.* FROM cashbook cb JOIN cash_sessions cs ON cs.id = cb.session_id WHERE cs.user_id = $1 ORDER BY cb.entry_date DESC, cb.created_at DESC`,
          [user.id],
          ['amount']
        );
      }
      cashReconciliations = await rows(
        q,
        `SELECT cr.*, u.name AS closed_by_name FROM cash_reconciliations cr
         JOIN cash_sessions cs ON cs.id = cr.session_id JOIN users u ON u.id = cr.closed_by
         ${sessionFilter} ORDER BY cr.closed_at DESC`,
        sessionParams,
        ['expected_cash', 'actual_cash', 'variance']
      );
    }

    const approvalWhere = canSeeAllApprovals ? '' : 'WHERE a.requested_by = $1';
    const approvalParams = canSeeAllApprovals ? [] : [user.id];
    const approvals = await rows(
      q,
      `SELECT a.*, ru.name AS requested_by_name, du.name AS decided_by_name
       FROM approvals a JOIN users ru ON ru.id = a.requested_by LEFT JOIN users du ON du.id = a.decided_by
       ${approvalWhere} ORDER BY a.requested_at DESC`,
      approvalParams
    );

    const auditLogs = can('audit.view') ? await rows(q, 'SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 2000') : [];
    const devices = await rows(q, 'SELECT id, name, platform, last_user_id, last_seen_at, created_at FROM devices ORDER BY last_seen_at DESC');

    return {
      server_time: new Date().toISOString(),
      default_branch_id: defaultBranchId,
      settings,
      roles,
      users,
      branches,
      categories,
      subcategories,
      products,
      field_definitions: fieldDefinitions,
      product_custom_fields: customFieldRows,
      product_images: productImages,
      customers,
      suppliers,
      inventory,
      stock_movements: stockMovements,
      sales,
      sale_items: saleItems,
      payments,
      credit_sales: creditSales,
      credit_payments: creditPayments,
      purchases,
      purchase_items: purchaseItems,
      supplier_payments: supplierPayments,
      expense_categories: expenseCategories,
      expenses,
      cash_sessions: cashSessions,
      cashbook,
      cash_reconciliations: cashReconciliations,
      approvals,
      audit_logs: auditLogs,
      devices
    };
  });
}
