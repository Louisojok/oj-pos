import { round2 } from '../../shared/calc';
import type { AuthUser } from './auth';
import { hasPerm } from './auth';
import type { Database, Queryable } from './db';
import { AppError } from './errors';
import { getDefaultBranchId } from './settings';

// Uganda is UTC+3 all year (no daylight saving). Business dates are Kampala dates.
const kdate = (col: string) => `((${col} AT TIME ZONE 'UTC') + interval '3 hours')::date`;

export function kampalaToday(): string {
  return new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(0, 10);
}

function addDays(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function dateList(from: string, to: string): string[] {
  const out: string[] = [];
  let cur = from;
  let guard = 0;
  while (cur <= to && guard < 800) {
    out.push(cur);
    cur = addDays(cur, 1);
    guard++;
  }
  return out;
}

function weekStart(today: string): string {
  const [y, m, d] = today.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const day = (dt.getUTCDay() + 6) % 7;
  dt.setUTCDate(dt.getUTCDate() - day);
  return dt.toISOString().slice(0, 10);
}

function monthStart(today: string): string {
  return today.slice(0, 8) + '01';
}

export function normalizeRange(rawFrom?: string | null, rawTo?: string | null): { from: string; to: string } {
  const re = /^\d{4}-\d{2}-\d{2}$/;
  const to = rawTo && re.test(rawTo) ? rawTo : kampalaToday();
  const from = rawFrom && re.test(rawFrom) ? rawFrom : addDays(to, -29);
  if (from > to) throw new AppError(400, 'INVALID_RANGE', 'The start date cannot be after the end date.');
  return { from, to };
}

async function qRows<T extends Record<string, any>>(q: Queryable, sql: string, params: any[] = []): Promise<T[]> {
  return (await q.query<T>(sql, params)).rows;
}

async function qOne<T extends Record<string, any>>(q: Queryable, sql: string, params: any[] = []): Promise<T> {
  const res = await q.query<T>(sql, params);
  return (res.rows[0] ?? {}) as T;
}

function n(v: unknown): number {
  return Number(v ?? 0) || 0;
}

function sum(rows: Array<Record<string, any>>, key: string): number {
  return round2(rows.reduce((s, r) => s + n(r[key]), 0));
}

function pctChange(part: number, whole: number): number {
  return whole ? round2((part / whole) * 100) : 0;
}

// --------------------------------- Dashboard ---------------------------------

export async function getDashboard(db: Database, _user: AuthUser, from?: string | null, to?: string | null) {
  const range = normalizeRange(from, to);
  return db.tx(async (q) => {
    const today = kampalaToday();
    const wStart = weekStart(today);
    const mStart = monthStart(today);
    const branchId = await getDefaultBranchId(q);

    const periodSales = await qOne(
      q,
      `SELECT
         COALESCE(SUM(total) FILTER (WHERE ${kdate('sold_at')} = $1::date), 0)::float8 AS today_sales,
         COUNT(*) FILTER (WHERE ${kdate('sold_at')} = $1::date)::int AS today_count,
         COALESCE(SUM(total) FILTER (WHERE ${kdate('sold_at')} BETWEEN $2::date AND $1::date), 0)::float8 AS week_sales,
         COALESCE(SUM(total) FILTER (WHERE ${kdate('sold_at')} BETWEEN $3::date AND $1::date), 0)::float8 AS month_sales
       FROM sales WHERE status = 'completed'`,
      [today, wStart, mStart]
    );

    const rangeSales = await qOne(
      q,
      `SELECT COUNT(*)::int AS count, COALESCE(SUM(total),0)::float8 AS gross_sales,
              COALESCE(SUM(total - tax_amount),0)::float8 AS net_revenue,
              COALESCE(SUM(tax_amount),0)::float8 AS tax, COALESCE(SUM(credit_amount),0)::float8 AS credit_given
       FROM sales WHERE status = 'completed' AND ${kdate('sold_at')} BETWEEN $1::date AND $2::date`,
      [range.from, range.to]
    );
    const cogs = await qOne(
      q,
      `SELECT COALESCE(SUM(si.unit_cost * si.quantity),0)::float8 AS cogs
       FROM sale_items si JOIN sales s ON s.id = si.sale_id
       WHERE s.status = 'completed' AND ${kdate('s.sold_at')} BETWEEN $1::date AND $2::date`,
      [range.from, range.to]
    );
    const expenses = await qOne(
      q,
      `SELECT COALESCE(SUM(amount),0)::float8 AS total FROM expenses WHERE status = 'posted' AND ${kdate('expense_date')} BETWEEN $1::date AND $2::date`,
      [range.from, range.to]
    );
    const purchases = await qOne(
      q,
      `SELECT COALESCE(SUM(total),0)::float8 AS total FROM purchases WHERE ${kdate('purchase_date')} BETWEEN $1::date AND $2::date`,
      [range.from, range.to]
    );
    const stock = await qOne(
      q,
      `SELECT COALESCE(SUM(i.quantity * i.avg_cost),0)::float8 AS stock_value,
              COALESCE(SUM(i.quantity * p.selling_price),0)::float8 AS stock_retail_value
       FROM inventory i JOIN products p ON p.id = i.product_id WHERE i.branch_id = $1 AND p.status = 'active'`,
      [branchId]
    );
    const debts = await qOne(q, `SELECT COALESCE(SUM(outstanding_balance),0)::float8 AS total FROM customers WHERE is_active = TRUE`);
    const overdue = await qOne(
      q,
      `SELECT COALESCE(SUM(balance),0)::float8 AS total FROM credit_sales WHERE status = 'approved' AND balance > 0.009 AND due_date < now()`
    );
    const supplier = await qOne(q, `SELECT COALESCE(SUM(GREATEST(balance, 0)),0)::float8 AS total FROM suppliers`);
    const cash = await qOne(
      q,
      `SELECT COALESCE(SUM(amount),0)::float8 AS total FROM cashbook WHERE ${kdate('entry_date')} BETWEEN $1::date AND $2::date`,
      [range.from, range.to]
    );
    const lowStockRows = await qRows(
      q,
      `SELECT p.id AS product_id, p.name, p.sku, COALESCE(i.quantity,0) AS quantity, p.min_stock_level
       FROM products p LEFT JOIN inventory i ON i.product_id = p.id AND i.branch_id = $1
       WHERE p.status = 'active' AND COALESCE(i.quantity,0) <= p.min_stock_level
       ORDER BY COALESCE(i.quantity,0) ASC, p.name ASC`,
      [branchId]
    );

    const netRevenue = round2(n(rangeSales.net_revenue));
    const grossProfit = round2(netRevenue - n(cogs.cogs));
    const totalExpenses = round2(n(expenses.total));

    const trendRows = await qRows(
      q,
      `SELECT ${kdate('s.sold_at')}::text AS date, COUNT(*)::int AS count,
              COALESCE(SUM(s.total),0)::float8 AS sales, COALESCE(SUM(s.total - s.tax_amount),0)::float8 AS net_revenue
       FROM sales s WHERE s.status = 'completed' AND ${kdate('s.sold_at')} BETWEEN $1::date AND $2::date
       GROUP BY 1 ORDER BY 1`,
      [range.from, range.to]
    );
    const cogsByDate = await qRows(
      q,
      `SELECT ${kdate('s.sold_at')}::text AS date, COALESCE(SUM(si.unit_cost * si.quantity),0)::float8 AS cogs
       FROM sale_items si JOIN sales s ON s.id = si.sale_id
       WHERE s.status = 'completed' AND ${kdate('s.sold_at')} BETWEEN $1::date AND $2::date
       GROUP BY 1 ORDER BY 1`,
      [range.from, range.to]
    );
    const cogsMap = new Map(cogsByDate.map((r: any) => [r.date, n(r.cogs)]));
    const trendMap = new Map(trendRows.map((r: any) => [r.date, r]));
    const days = dateList(range.from, range.to);
    const trendDates = days.length <= 62 ? days : trendRows.map((r: any) => r.date);
    const salesTrend = trendDates.map((date) => {
      const r: any = trendMap.get(date);
      const net = n(r?.net_revenue);
      return {
        date,
        sales: round2(n(r?.sales)),
        profit: round2(net - (cogsMap.get(date) ?? 0)),
        count: n(r?.count)
      };
    });

    const paymentRows = await qRows(
      q,
      `SELECT p.method, COALESCE(SUM(p.amount),0)::float8 AS amount
       FROM payments p JOIN sales s ON s.id = p.sale_id
       WHERE s.status = 'completed' AND ${kdate('s.sold_at')} BETWEEN $1::date AND $2::date
       GROUP BY p.method ORDER BY amount DESC`,
      [range.from, range.to]
    );
    const paymentMethods = paymentRows.map((r: any) => ({ method: r.method, amount: round2(n(r.amount)) }));
    if (n(rangeSales.credit_given) > 0.009) paymentMethods.push({ method: 'credit', amount: round2(n(rangeSales.credit_given)) });

    const employeeSales = (
      await qRows(
        q,
        `SELECT s.cashier_id, u.name AS cashier_name, COUNT(*)::int AS count, COALESCE(SUM(s.total),0)::float8 AS amount
         FROM sales s JOIN users u ON u.id = s.cashier_id
         WHERE s.status = 'completed' AND ${kdate('s.sold_at')} BETWEEN $1::date AND $2::date
         GROUP BY s.cashier_id, u.name ORDER BY amount DESC`,
        [range.from, range.to]
      )
    ).map((r: any) => ({ ...r, amount: round2(n(r.amount)), count: n(r.count) }));

    const topProducts = (
      await qRows(
        q,
        `SELECT si.product_id, si.product_name AS name, COALESCE(SUM(si.quantity),0)::float8 AS quantity, COALESCE(SUM(si.line_total),0)::float8 AS revenue
         FROM sale_items si JOIN sales s ON s.id = si.sale_id
         WHERE s.status = 'completed' AND ${kdate('s.sold_at')} BETWEEN $1::date AND $2::date
         GROUP BY si.product_id, si.product_name ORDER BY quantity DESC, revenue DESC LIMIT 8`,
        [range.from, range.to]
      )
    ).map((r: any) => ({ ...r, quantity: round2(n(r.quantity)), revenue: round2(n(r.revenue)) }));

    return {
      range,
      kpis: {
        today_sales: round2(n(periodSales.today_sales)),
        today_count: n(periodSales.today_count),
        week_sales: round2(n(periodSales.week_sales)),
        month_sales: round2(n(periodSales.month_sales)),
        range_revenue: netRevenue,
        range_gross_profit: grossProfit,
        range_net_profit: round2(grossProfit - totalExpenses),
        range_expenses: totalExpenses,
        range_purchases: round2(n(purchases.total)),
        stock_value: round2(n(stock.stock_value)),
        stock_retail_value: round2(n(stock.stock_retail_value)),
        customer_debts: round2(n(debts.total)),
        supplier_balances: round2(n(supplier.total)),
        overdue_debt: round2(n(overdue.total)),
        cash_in_range: round2(n(cash.total)),
        low_stock_count: lowStockRows.length
      },
      sales_trend: salesTrend,
      payment_methods: paymentMethods,
      employee_sales: employeeSales,
      top_products: topProducts,
      low_stock: lowStockRows.slice(0, 8).map((r: any) => ({
        product_id: r.product_id,
        name: r.name,
        sku: r.sku,
        quantity: round2(n(r.quantity)),
        min_stock_level: n(r.min_stock_level)
      }))
    };
  });
}

// ---------------------------------- Reports ----------------------------------

interface ReportColumn {
  key: string;
  label: string;
  align?: 'left' | 'right' | 'center';
  format?: 'money' | 'number' | 'text';
}

const col = (key: string, label: string, format: 'money' | 'number' | 'text' = 'text', align?: 'left' | 'right' | 'center'): ReportColumn => ({
  key,
  label,
  format,
  align: align ?? (format === 'text' ? 'left' : 'right')
});

export async function getReport(db: Database, user: AuthUser, type: string, rawFrom?: string | null, rawTo?: string | null) {
  const { from, to } = normalizeRange(rawFrom, rawTo);
  if (!REPORT_TITLES[type]) throw new AppError(404, 'REPORT_NOT_FOUND', 'Unknown report type.');
  if (type === 'audit_trail' && !hasPerm(user, 'audit.view')) {
    throw new AppError(403, 'FORBIDDEN', 'Only the business owner can view the audit trail.');
  }
  if (type === 'audit_trail' && user.role_key !== 'owner' && !hasPerm(user, 'audit.view')) {
    throw new AppError(403, 'FORBIDDEN', 'Only the business owner can view the audit trail.');
  }
  return db.tx(async (q) => {
    const branchId = await getDefaultBranchId(q);
    switch (type) {
      case 'daily_sales': {
        const rows = await qRows(
          q,
          `SELECT ${kdate('sold_at')}::text AS date, COUNT(*)::int AS transactions,
                  COALESCE(SUM(total),0)::float8 AS gross_sales, COALESCE(SUM(discount),0)::float8 AS discounts,
                  COALESCE(SUM(tax_amount),0)::float8 AS tax, COALESCE(SUM(total - tax_amount),0)::float8 AS net_revenue,
                  COALESCE(SUM(credit_amount),0)::float8 AS credit_given
           FROM sales WHERE status = 'completed' AND ${kdate('sold_at')} BETWEEN $1::date AND $2::date
           GROUP BY 1 ORDER BY 1`,
          [from, to]
        );
        return reportResult(type, from, to, [
          col('date', 'Date'), col('transactions', 'Transactions', 'number'), col('gross_sales', 'Gross sales', 'money'),
          col('discounts', 'Discounts', 'money'), col('tax', 'Tax', 'money'), col('net_revenue', 'Net revenue', 'money'), col('credit_given', 'Credit given', 'money')
        ], rows, ['transactions', 'gross_sales', 'discounts', 'tax', 'net_revenue', 'credit_given']);
      }
      case 'weekly_sales': {
        const rows = await qRows(
          q,
          `SELECT to_char(${kdate('sold_at')}, 'IYYY-"W"IW') AS period, MIN(${kdate('sold_at')})::text AS week_start, MAX(${kdate('sold_at')})::text AS week_end,
                  COUNT(*)::int AS transactions, COALESCE(SUM(total),0)::float8 AS gross_sales, COALESCE(SUM(total - tax_amount),0)::float8 AS net_revenue,
                  COALESCE(SUM(credit_amount),0)::float8 AS credit_given
           FROM sales WHERE status = 'completed' AND ${kdate('sold_at')} BETWEEN $1::date AND $2::date
           GROUP BY 1 ORDER BY 1`,
          [from, to]
        );
        return reportResult(type, from, to, [
          col('period', 'Week'), col('week_start', 'From'), col('week_end', 'To'), col('transactions', 'Transactions', 'number'),
          col('gross_sales', 'Gross sales', 'money'), col('net_revenue', 'Net revenue', 'money'), col('credit_given', 'Credit given', 'money')
        ], rows, ['transactions', 'gross_sales', 'net_revenue', 'credit_given']);
      }
      case 'monthly_sales': {
        const rows = await qRows(
          q,
          `SELECT to_char(${kdate('sold_at')}, 'YYYY-MM') AS period, COUNT(*)::int AS transactions,
                  COALESCE(SUM(total),0)::float8 AS gross_sales, COALESCE(SUM(total - tax_amount),0)::float8 AS net_revenue,
                  COALESCE(SUM(credit_amount),0)::float8 AS credit_given
           FROM sales WHERE status = 'completed' AND ${kdate('sold_at')} BETWEEN $1::date AND $2::date
           GROUP BY 1 ORDER BY 1`,
          [from, to]
        );
        return reportResult(type, from, to, [
          col('period', 'Month'), col('transactions', 'Transactions', 'number'), col('gross_sales', 'Gross sales', 'money'),
          col('net_revenue', 'Net revenue', 'money'), col('credit_given', 'Credit given', 'money')
        ], rows, ['transactions', 'gross_sales', 'net_revenue', 'credit_given']);
      }
      case 'annual_sales': {
        const rows = await qRows(
          q,
          `SELECT to_char(${kdate('sold_at')}, 'YYYY') AS period, COUNT(*)::int AS transactions,
                  COALESCE(SUM(total),0)::float8 AS gross_sales, COALESCE(SUM(total - tax_amount),0)::float8 AS net_revenue,
                  COALESCE(SUM(credit_amount),0)::float8 AS credit_given
           FROM sales WHERE status = 'completed' AND ${kdate('sold_at')} BETWEEN $1::date AND $2::date
           GROUP BY 1 ORDER BY 1`,
          [from, to]
        );
        return reportResult(type, from, to, [
          col('period', 'Year'), col('transactions', 'Transactions', 'number'), col('gross_sales', 'Gross sales', 'money'),
          col('net_revenue', 'Net revenue', 'money'), col('credit_given', 'Credit given', 'money')
        ], rows, ['transactions', 'gross_sales', 'net_revenue', 'credit_given']);
      }
      case 'gross_profit': {
        const salesRows = await qRows(
          q,
          `SELECT ${kdate('sold_at')}::text AS date, COUNT(*)::int AS transactions, COALESCE(SUM(total - tax_amount),0)::float8 AS net_revenue
           FROM sales WHERE status = 'completed' AND ${kdate('sold_at')} BETWEEN $1::date AND $2::date GROUP BY 1 ORDER BY 1`,
          [from, to]
        );
        const cogsRows = await qRows(
          q,
          `SELECT ${kdate('s.sold_at')}::text AS date, COALESCE(SUM(si.unit_cost * si.quantity),0)::float8 AS cogs
           FROM sale_items si JOIN sales s ON s.id = si.sale_id
           WHERE s.status = 'completed' AND ${kdate('s.sold_at')} BETWEEN $1::date AND $2::date GROUP BY 1`,
          [from, to]
        );
        const cogsMap = new Map(cogsRows.map((r: any) => [r.date, n(r.cogs)]));
        const rows = salesRows.map((r: any) => {
          const cogs = round2(cogsMap.get(r.date) ?? 0);
          const revenue = round2(n(r.net_revenue));
          const profit = round2(revenue - cogs);
          return { date: r.date, transactions: n(r.transactions), net_revenue: revenue, cogs, gross_profit: profit, margin_pct: pctChange(profit, revenue) };
        });
        return reportResult(type, from, to, [
          col('date', 'Date'), col('transactions', 'Transactions', 'number'), col('net_revenue', 'Net revenue', 'money'),
          col('cogs', 'Cost of goods sold', 'money'), col('gross_profit', 'Gross profit', 'money'), col('margin_pct', 'Margin %', 'number')
        ], rows, ['transactions', 'net_revenue', 'cogs', 'gross_profit'], { excludeFromTotals: ['margin_pct'] });
      }
      case 'net_profit': {
        const salesRows = await qRows(
          q,
          `SELECT ${kdate('sold_at')}::text AS date, COALESCE(SUM(total - tax_amount),0)::float8 AS net_revenue
           FROM sales WHERE status = 'completed' AND ${kdate('sold_at')} BETWEEN $1::date AND $2::date GROUP BY 1`,
          [from, to]
        );
        const cogsRows = await qRows(
          q,
          `SELECT ${kdate('s.sold_at')}::text AS date, COALESCE(SUM(si.unit_cost * si.quantity),0)::float8 AS cogs
           FROM sale_items si JOIN sales s ON s.id = si.sale_id
           WHERE s.status = 'completed' AND ${kdate('s.sold_at')} BETWEEN $1::date AND $2::date GROUP BY 1`,
          [from, to]
        );
        const expenseRows = await qRows(
          q,
          `SELECT ${kdate('expense_date')}::text AS date, COALESCE(SUM(amount),0)::float8 AS expenses
           FROM expenses WHERE status = 'posted' AND ${kdate('expense_date')} BETWEEN $1::date AND $2::date GROUP BY 1`,
          [from, to]
        );
        const revMap = new Map(salesRows.map((r: any) => [r.date, n(r.net_revenue)]));
        const cogsMap = new Map(cogsRows.map((r: any) => [r.date, n(r.cogs)]));
        const expMap = new Map(expenseRows.map((r: any) => [r.date, n(r.expenses)]));
        const dates = Array.from(new Set([...revMap.keys(), ...cogsMap.keys(), ...expMap.keys()])).sort();
        const rows = dates.map((date) => {
          const revenue = round2(revMap.get(date) ?? 0);
          const cogs = round2(cogsMap.get(date) ?? 0);
          const expenses = round2(expMap.get(date) ?? 0);
          const gross = round2(revenue - cogs);
          return { date, net_revenue: revenue, cogs, gross_profit: gross, expenses, net_profit: round2(gross - expenses) };
        });
        return reportResult(type, from, to, [
          col('date', 'Date'), col('net_revenue', 'Net revenue', 'money'), col('cogs', 'Cost of goods sold', 'money'),
          col('gross_profit', 'Gross profit', 'money'), col('expenses', 'Expenses', 'money'), col('net_profit', 'Net profit', 'money')
        ], rows, ['net_revenue', 'cogs', 'gross_profit', 'expenses', 'net_profit']);
      }
      case 'expense_analysis': {
        const rows = await qRows(
          q,
          `SELECT ec.name AS category, COUNT(*)::int AS count, COALESCE(SUM(e.amount),0)::float8 AS total
           FROM expenses e JOIN expense_categories ec ON ec.id = e.category_id
           WHERE e.status = 'posted' AND ${kdate('e.expense_date')} BETWEEN $1::date AND $2::date
           GROUP BY ec.name ORDER BY total DESC`,
          [from, to]
        );
        const grand = sum(rows, 'total');
        const withPct = rows.map((r: any) => ({ ...r, total: round2(n(r.total)), count: n(r.count), percent: pctChange(n(r.total), grand) }));
        return reportResult(type, from, to, [col('category', 'Expense category'), col('count', 'Entries', 'number'), col('total', 'Amount', 'money'), col('percent', 'Share %', 'number')], withPct, ['count', 'total'], { excludeFromTotals: ['percent'] });
      }
      case 'inventory_valuation': {
        const rows = await qRows(
          q,
          `SELECT p.name AS product, p.sku, COALESCE(c.name, '') AS category, COALESCE(i.quantity,0) AS quantity, COALESCE(i.avg_cost,0) AS avg_cost,
                  p.selling_price, (COALESCE(i.quantity,0) * COALESCE(i.avg_cost,0))::float8 AS stock_value,
                  (COALESCE(i.quantity,0) * p.selling_price)::float8 AS retail_value
           FROM products p LEFT JOIN inventory i ON i.product_id = p.id AND i.branch_id = $1
           LEFT JOIN categories c ON c.id = p.category_id
           WHERE p.status = 'active' ORDER BY stock_value DESC, p.name`,
          [branchId]
        );
        const mapped = rows.map((r: any) => ({ ...r, quantity: n(r.quantity), avg_cost: round2(n(r.avg_cost)), selling_price: round2(n(r.selling_price)), stock_value: round2(n(r.stock_value)), retail_value: round2(n(r.retail_value)), potential_profit: round2(n(r.retail_value) - n(r.stock_value)) }));
        return reportResult(type, from, to, [
          col('product', 'Product'), col('sku', 'SKU'), col('category', 'Category'), col('quantity', 'Qty', 'number'),
          col('avg_cost', 'Avg cost', 'money'), col('stock_value', 'Stock value', 'money'), col('selling_price', 'Selling price', 'money'),
          col('retail_value', 'Retail value', 'money'), col('potential_profit', 'Potential profit', 'money')
        ], mapped, ['quantity', 'stock_value', 'retail_value', 'potential_profit']);
      }
      case 'stock_movement': {
        const rows = await qRows(
          q,
          `SELECT sm.created_at, p.name AS product, sm.type, sm.quantity, sm.unit_cost, (ABS(sm.quantity) * sm.unit_cost)::float8 AS value,
                  sm.reference_type, sm.notes, u.name AS user_name
           FROM stock_movements sm JOIN products p ON p.id = sm.product_id JOIN users u ON u.id = sm.user_id
           WHERE ${kdate('sm.created_at')} BETWEEN $1::date AND $2::date
           ORDER BY sm.created_at DESC LIMIT 3000`,
          [from, to]
        );
        const mapped = rows.map((r: any) => ({
          date: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
          product: r.product, type: r.type, quantity: n(r.quantity), unit_cost: round2(n(r.unit_cost)), value: round2(n(r.value)),
          reference: [r.reference_type, r.notes].filter(Boolean).join(' · '), user_name: r.user_name
        }));
        const totalIn = round2(mapped.filter((r) => r.quantity > 0).reduce((s, r) => s + r.quantity, 0));
        const totalOut = round2(mapped.filter((r) => r.quantity < 0).reduce((s, r) => s + r.quantity, 0));
        return reportResult(type, from, to, [
          col('date', 'Date'), col('product', 'Product'), col('type', 'Movement'), col('quantity', 'Qty', 'number'),
          col('unit_cost', 'Unit cost', 'money'), col('value', 'Value', 'money'), col('reference', 'Reference / notes'), col('user_name', 'Recorded by')
        ], mapped, ['quantity', 'value'], { extraSummary: [{ label: 'Total quantity in', value: totalIn }, { label: 'Total quantity out', value: totalOut }] });
      }
      case 'low_stock': {
        const rows = await qRows(
          q,
          `SELECT p.name AS product, p.sku, COALESCE(c.name,'') AS category, COALESCE(i.quantity,0) AS quantity, p.min_stock_level,
                  GREATEST(p.min_stock_level - COALESCE(i.quantity,0), 0) AS shortfall, COALESCE(i.avg_cost,0) AS avg_cost,
                  (GREATEST(p.min_stock_level - COALESCE(i.quantity,0), 0) * COALESCE(i.avg_cost,0))::float8 AS restock_cost
           FROM products p LEFT JOIN inventory i ON i.product_id = p.id AND i.branch_id = $1
           LEFT JOIN categories c ON c.id = p.category_id
           WHERE p.status = 'active' AND COALESCE(i.quantity,0) <= p.min_stock_level
           ORDER BY COALESCE(i.quantity,0) ASC, p.name`,
          [branchId]
        );
        const mapped = rows.map((r: any) => ({ ...r, quantity: round2(n(r.quantity)), min_stock_level: n(r.min_stock_level), shortfall: round2(n(r.shortfall)), avg_cost: round2(n(r.avg_cost)), restock_cost: round2(n(r.restock_cost)) }));
        return reportResult(type, from, to, [
          col('product', 'Product'), col('sku', 'SKU'), col('category', 'Category'), col('quantity', 'In stock', 'number'),
          col('min_stock_level', 'Minimum level', 'number'), col('shortfall', 'Shortfall', 'number'), col('avg_cost', 'Avg cost', 'money'), col('restock_cost', 'Est. restock cost', 'money')
        ], mapped, ['shortfall', 'restock_cost'], { extraSummary: [{ label: 'Products at or below minimum', value: mapped.length }] });
      }
      case 'purchase_history': {
        const rows = await qRows(
          q,
          `SELECT p.purchase_date::text AS date, p.purchase_no, COALESCE(s.name,'Cash purchase') AS supplier, COALESCE(p.invoice_no,'') AS invoice_no,
                  p.total, p.paid_amount, p.return_total, (p.total - p.paid_amount - p.return_total)::float8 AS balance_effect, u.name AS recorded_by
           FROM purchases p LEFT JOIN suppliers s ON s.id = p.supplier_id JOIN users u ON u.id = p.recorded_by
           WHERE ${kdate('p.purchase_date')} BETWEEN $1::date AND $2::date ORDER BY p.purchase_date DESC`,
          [from, to]
        );
        const mapped = rows.map((r: any) => ({ ...r, total: round2(n(r.total)), paid_amount: round2(n(r.paid_amount)), return_total: round2(n(r.return_total)), balance_effect: round2(n(r.balance_effect)) }));
        return reportResult(type, from, to, [
          col('date', 'Date'), col('purchase_no', 'Purchase no.'), col('supplier', 'Supplier'), col('invoice_no', 'Invoice'),
          col('total', 'Total', 'money'), col('paid_amount', 'Paid', 'money'), col('return_total', 'Returns', 'money'),
          col('balance_effect', 'Balance added', 'money'), col('recorded_by', 'Recorded by')
        ], mapped, ['total', 'paid_amount', 'return_total', 'balance_effect']);
      }
      case 'customer_credit': {
        const rows = await qRows(
          q,
          `SELECT c.name AS customer, COALESCE(c.phone,'') AS phone, c.credit_limit, c.outstanding_balance AS outstanding,
                  GREATEST(c.credit_limit - c.outstanding_balance, 0)::float8 AS available_credit,
                  COUNT(cs.id) FILTER (WHERE cs.status = 'approved' AND cs.balance > 0.009)::int AS open_sales,
                  COALESCE(SUM(cs.balance) FILTER (WHERE cs.status = 'approved' AND cs.balance > 0.009 AND cs.due_date < now()),0)::float8 AS overdue,
                  MIN(cs.due_date) FILTER (WHERE cs.status = 'approved' AND cs.balance > 0.009)::text AS next_due_date
           FROM customers c LEFT JOIN credit_sales cs ON cs.customer_id = c.id
           WHERE c.outstanding_balance > 0.009 OR c.credit_limit > 0
           GROUP BY c.id, c.name, c.phone, c.credit_limit, c.outstanding_balance
           ORDER BY outstanding DESC`,
          []
        );
        const mapped = rows.map((r: any) => ({ ...r, credit_limit: round2(n(r.credit_limit)), outstanding: round2(n(r.outstanding)), available_credit: round2(n(r.available_credit)), overdue: round2(n(r.overdue)), open_sales: n(r.open_sales) }));
        return reportResult(type, from, to, [
          col('customer', 'Customer'), col('phone', 'Phone'), col('credit_limit', 'Credit limit', 'money'), col('outstanding', 'Outstanding', 'money'),
          col('available_credit', 'Available credit', 'money'), col('open_sales', 'Open credit sales', 'number'), col('overdue', 'Overdue', 'money'), col('next_due_date', 'Next due date')
        ], mapped, ['outstanding', 'overdue'], { extraSummary: [{ label: 'Open credit sales', value: mapped.reduce((s, r) => s + r.open_sales, 0) }] });
      }
      case 'customer_repayments': {
        const rows = await qRows(
          q,
          `SELECT cp.paid_at::text AS date, c.name AS customer, COALESCE(s.receipt_no,'') AS receipt_no, cp.amount, cp.method,
                  COALESCE(cp.reference,'') AS reference, u.name AS received_by
           FROM credit_payments cp JOIN customers c ON c.id = cp.customer_id
           JOIN credit_sales cs ON cs.id = cp.credit_sale_id JOIN sales s ON s.id = cs.sale_id
           JOIN users u ON u.id = cp.received_by
           WHERE ${kdate('cp.paid_at')} BETWEEN $1::date AND $2::date ORDER BY cp.paid_at DESC`,
          [from, to]
        );
        const mapped = rows.map((r: any) => ({ ...r, amount: round2(n(r.amount)) }));
        return reportResult(type, from, to, [
          col('date', 'Date'), col('customer', 'Customer'), col('receipt_no', 'Credit receipt'), col('amount', 'Amount', 'money'),
          col('method', 'Method'), col('reference', 'Reference'), col('received_by', 'Received by')
        ], mapped, ['amount']);
      }
      case 'supplier_balances': {
        const rows = await qRows(
          q,
          `SELECT s.name AS supplier, COALESCE(s.phone,'') AS phone, s.balance,
                  COALESCE((SELECT SUM(p.total) FROM purchases p WHERE p.supplier_id = s.id),0)::float8 AS total_purchases,
                  COALESCE((SELECT SUM(p.return_total) FROM purchases p WHERE p.supplier_id = s.id),0)::float8 AS total_returns,
                  COALESCE((SELECT SUM(sp.amount) FROM supplier_payments sp WHERE sp.supplier_id = s.id),0)::float8 AS total_paid
           FROM suppliers s ORDER BY s.balance DESC, s.name`,
          []
        );
        const mapped = rows.map((r: any) => ({ ...r, balance: round2(n(r.balance)), total_purchases: round2(n(r.total_purchases)), total_returns: round2(n(r.total_returns)), total_paid: round2(n(r.total_paid)) }));
        return reportResult(type, from, to, [
          col('supplier', 'Supplier'), col('phone', 'Phone'), col('total_purchases', 'Purchases', 'money'), col('total_returns', 'Returns', 'money'),
          col('total_paid', 'Total paid', 'money'), col('balance', 'Balance owed', 'money')
        ], mapped, ['balance', 'total_purchases', 'total_paid', 'total_returns']);
      }
      case 'cashbook': {
        const rows = await qRows(
          q,
          `SELECT cb.entry_date::text AS date, cb.type, cb.channel, cb.description, cb.amount, u.name AS user_name,
                  CONCAT_WS(' ', cb.reference_type, cb.reference_id) AS reference
           FROM cashbook cb JOIN users u ON u.id = cb.user_id
           WHERE ${kdate('cb.entry_date')} BETWEEN $1::date AND $2::date ORDER BY cb.entry_date DESC, cb.created_at DESC`,
          [from, to]
        );
        const mapped = rows.map((r: any) => ({ ...r, amount: round2(n(r.amount)) }));
        const totalIn = round2(mapped.filter((r) => r.amount > 0).reduce((s, r) => s + r.amount, 0));
        const totalOut = round2(mapped.filter((r) => r.amount < 0).reduce((s, r) => s + r.amount, 0));
        return reportResult(type, from, to, [
          col('date', 'Date'), col('type', 'Type'), col('channel', 'Channel'), col('description', 'Description'),
          col('amount', 'Amount (in + / out −)', 'money'), col('user_name', 'Recorded by'), col('reference', 'Reference')
        ], mapped, ['amount'], { extraSummary: [{ label: 'Total money in', value: totalIn }, { label: 'Total money out', value: Math.abs(totalOut) }, { label: 'Net cash flow', value: round2(totalIn + totalOut) }] });
      }
      case 'cash_reconciliation': {
        const rows = await qRows(
          q,
          `SELECT cr.closed_at::text AS date, u.name AS cashier, cs.opening_balance, cr.expected_cash, cr.actual_cash, cr.variance,
                  CASE WHEN cr.variance < 0 THEN 'Shortage' WHEN cr.variance > 0 THEN 'Surplus' ELSE 'Balanced' END AS result,
                  REPLACE(cr.status, '_', ' ') AS status, COALESCE(au.name,'') AS approved_by, COALESCE(cr.notes,'') AS notes
           FROM cash_reconciliations cr JOIN cash_sessions cs ON cs.id = cr.session_id JOIN users u ON u.id = cr.closed_by
           LEFT JOIN users au ON au.id = cr.approved_by
           WHERE ${kdate('cr.closed_at')} BETWEEN $1::date AND $2::date ORDER BY cr.closed_at DESC`,
          [from, to]
        );
        const mapped = rows.map((r: any) => ({ ...r, opening_balance: round2(n(r.opening_balance)), expected_cash: round2(n(r.expected_cash)), actual_cash: round2(n(r.actual_cash)), variance: round2(n(r.variance)) }));
        return reportResult(type, from, to, [
          col('date', 'Closed at'), col('cashier', 'Cashier'), col('opening_balance', 'Opening', 'money'), col('expected_cash', 'Expected', 'money'),
          col('actual_cash', 'Counted', 'money'), col('variance', 'Variance', 'money'), col('result', 'Result'), col('status', 'Status'), col('approved_by', 'Approved by'), col('notes', 'Notes')
        ], mapped, ['expected_cash', 'actual_cash', 'variance'], { excludeFromTotals: ['opening_balance'] });
      }
      case 'payment_reconciliation': {
        const payRows = await qRows(
          q,
          `SELECT p.method, COUNT(DISTINCT p.sale_id)::int AS transactions, COALESCE(SUM(p.amount),0)::float8 AS amount
           FROM payments p JOIN sales s ON s.id = p.sale_id
           WHERE s.status = 'completed' AND ${kdate('s.sold_at')} BETWEEN $1::date AND $2::date
           GROUP BY p.method`,
          [from, to]
        );
        const creditRow = await qOne(
          q,
          `SELECT COUNT(*)::int AS transactions, COALESCE(SUM(credit_amount),0)::float8 AS amount
           FROM sales WHERE status = 'completed' AND credit_amount > 0.009 AND ${kdate('sold_at')} BETWEEN $1::date AND $2::date`,
          [from, to]
        );
        const rows = payRows.map((r: any) => ({ method: r.method, transactions: n(r.transactions), amount: round2(n(r.amount)) }));
        if (n(creditRow.amount) > 0.009) rows.push({ method: 'credit', transactions: n(creditRow.transactions), amount: round2(n(creditRow.amount)) });
        const grand = sum(rows, 'amount');
        const mapped = rows.map((r) => ({ ...r, percent: pctChange(r.amount, grand) })).sort((a, b) => b.amount - a.amount);
        return reportResult(type, from, to, [col('method', 'Payment method'), col('transactions', 'Transactions', 'number'), col('amount', 'Amount', 'money'), col('percent', 'Share %', 'number')], mapped, ['transactions', 'amount'], { excludeFromTotals: ['percent'] });
      }
      case 'employee_sales': {
        const rows = await qRows(
          q,
          `SELECT u.name AS employee, r.name AS role, COUNT(*)::int AS transactions, COALESCE(SUM(s.total),0)::float8 AS gross_sales,
                  COALESCE(SUM(s.total - s.tax_amount),0)::float8 AS net_revenue, COALESCE(SUM(s.discount),0)::float8 AS discounts,
                  COALESCE(SUM(s.credit_amount),0)::float8 AS credit_given, (COALESCE(SUM(s.total),0) / NULLIF(COUNT(*),0))::float8 AS average_sale,
                  MIN(${kdate('s.sold_at')})::text AS first_sale, MAX(${kdate('s.sold_at')})::text AS last_sale
           FROM sales s JOIN users u ON u.id = s.cashier_id JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
           WHERE s.status = 'completed' AND ${kdate('s.sold_at')} BETWEEN $1::date AND $2::date
           GROUP BY u.name, r.name ORDER BY gross_sales DESC`,
          [from, to]
        );
        const mapped = rows.map((r: any) => ({ ...r, transactions: n(r.transactions), gross_sales: round2(n(r.gross_sales)), net_revenue: round2(n(r.net_revenue)), discounts: round2(n(r.discounts)), credit_given: round2(n(r.credit_given)), average_sale: round2(n(r.average_sale)) }));
        return reportResult(type, from, to, [
          col('employee', 'Employee'), col('role', 'Role'), col('transactions', 'Transactions', 'number'), col('gross_sales', 'Gross sales', 'money'),
          col('net_revenue', 'Net revenue', 'money'), col('discounts', 'Discounts', 'money'), col('credit_given', 'Credit given', 'money'),
          col('average_sale', 'Average sale', 'money'), col('first_sale', 'First sale'), col('last_sale', 'Last sale')
        ], mapped, ['transactions', 'gross_sales', 'net_revenue', 'discounts', 'credit_given'], { excludeFromTotals: ['average_sale'] });
      }
      case 'audit_trail': {
        const rows = await qRows(
          q,
          `SELECT created_at::text AS date, COALESCE(user_name,'System') AS user_name, action, entity_type, COALESCE(entity_id,'') AS entity_id, details::text AS details
           FROM audit_logs WHERE ${kdate('created_at')} BETWEEN $1::date AND $2::date ORDER BY created_at DESC LIMIT 3000`,
          [from, to]
        );
        const mapped = rows.map((r: any) => ({ ...r, details: r.details && r.details.length > 220 ? r.details.slice(0, 217) + '...' : r.details }));
        return reportResult(type, from, to, [
          col('date', 'Date'), col('user_name', 'User'), col('action', 'Action'), col('entity_type', 'Entity'), col('entity_id', 'Entity ID'), col('details', 'Details')
        ], mapped, []);
      }
      default:
        throw new AppError(404, 'REPORT_NOT_FOUND', 'Unknown report type.');
    }
  });
}

export const REPORT_TITLES: Record<string, string> = {
  daily_sales: 'Daily Sales',
  weekly_sales: 'Weekly Sales',
  monthly_sales: 'Monthly Sales',
  annual_sales: 'Annual Sales',
  gross_profit: 'Gross Profit',
  net_profit: 'Net Profit',
  expense_analysis: 'Expense Analysis',
  inventory_valuation: 'Inventory Valuation',
  stock_movement: 'Stock Movement',
  low_stock: 'Low-Stock Products',
  purchase_history: 'Purchase History',
  customer_credit: 'Customer Credit',
  customer_repayments: 'Customer Repayments',
  supplier_balances: 'Supplier Balances',
  cashbook: 'Cashbook',
  cash_reconciliation: 'Cash Reconciliation',
  payment_reconciliation: 'Payment Method Reconciliation',
  employee_sales: 'Employee Sales Performance',
  audit_trail: 'Audit Trail'
};

export const REPORT_ACCESS: Record<string, 'reports.view' | 'audit.view'> = Object.fromEntries(
  Object.keys(REPORT_TITLES).map((k) => [k, k === 'audit_trail' ? 'audit.view' : 'reports.view'])
);

function reportResult(
  type: string,
  from: string,
  to: string,
  columns: ReportColumn[],
  rows: Array<Record<string, any>>,
  totalKeys: string[],
  options?: { excludeFromTotals?: string[]; extraSummary?: Array<{ label: string; value: number | string }> }
) {
  const totals: Record<string, number> = {};
  for (const key of totalKeys) {
    if (options?.excludeFromTotals?.includes(key)) continue;
    totals[key] = round2(rows.reduce((s, r) => s + (Number(r[key]) || 0), 0));
  }
  return {
    type,
    title: REPORT_TITLES[type],
    from,
    to,
    columns,
    rows,
    totals,
    summary: options?.extraSummary ?? []
  };
}

// Re-export helper for callers that need only the numeric conversion.
export { n as toNumber };
void round2;
