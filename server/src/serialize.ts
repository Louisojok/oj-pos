/** Convert database rows into JSON-safe values with the requested money columns as numbers. */
export function normalizeRows<T extends Record<string, any>>(rows: T[], numberKeys: string[] = []): T[] {
  const keys = new Set(numberKeys);
  return rows.map((row) => {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(row)) {
      if (v instanceof Date) out[k] = v.toISOString();
      else if (keys.has(k) && v !== null && v !== undefined) out[k] = Number(v);
      else out[k] = v;
    }
    return out as T;
  });
}

export const MONEY_KEYS = {
  products: ['purchase_price', 'selling_price', 'wholesale_price'],
  customers: ['credit_limit', 'outstanding_balance'],
  suppliers: ['balance'],
  inventory: ['quantity', 'avg_cost'],
  stock_movements: ['quantity', 'unit_cost'],
  sales: ['subtotal', 'discount', 'tax_amount', 'total', 'amount_paid', 'credit_amount'],
  sale_items: ['quantity', 'unit_price', 'unit_cost', 'line_total'],
  payments: ['amount'],
  credit_sales: ['principal', 'amount_paid', 'balance'],
  credit_payments: ['amount'],
  purchases: ['subtotal', 'total', 'paid_amount', 'return_total'],
  purchase_items: ['quantity', 'returned_qty', 'unit_cost', 'line_total'],
  supplier_payments: ['amount'],
  expenses: ['amount'],
  cash_sessions: ['opening_balance', 'closing_expected', 'closing_actual', 'variance'],
  cashbook: ['amount'],
  cash_reconciliations: ['expected_cash', 'actual_cash', 'variance']
} as const;
