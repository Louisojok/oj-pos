import type { AppSettings, PaymentMethod } from './types';

export const PAYMENT_METHOD_LABELS: Record<string, string> = {
  cash: 'Cash',
  mobile_money: 'Mobile Money',
  bank: 'Bank Transfer',
  credit: 'Customer Credit'
};

export const CHANNEL_LABELS: Record<string, string> = {
  cash: 'Cash',
  mobile_money: 'Mobile Money',
  bank: 'Bank'
};

export const CASHBOOK_TYPE_LABELS: Record<string, string> = {
  opening: 'Opening balance',
  sale: 'Sale receipt',
  credit_repayment: 'Debt repayment',
  supplier_payment: 'Supplier payment',
  expense: 'Expense',
  expense_reversal: 'Expense reversal',
  withdrawal: 'Withdrawal',
  deposit: 'Deposit',
  closing: 'Closing balance',
  adjustment: 'Adjustment',
  refund: 'Sale refund'
};

export const MOVEMENT_TYPE_LABELS: Record<string, string> = {
  opening: 'Opening stock',
  sale: 'Sale',
  purchase: 'Purchase received',
  adjustment: 'Stock adjustment',
  damage: 'Damaged goods',
  customer_return: 'Customer return',
  stocktake: 'Stocktake',
  purchase_return: 'Purchase return',
  transfer_in: 'Transfer in',
  transfer_out: 'Transfer out'
};

export const UGX_LOCALE = 'en-UG';

export function round2(value: number): number {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

export function formatUGX(value: number | null | undefined, options?: { compact?: boolean }): string {
  const n = Number(value ?? 0);
  if (options?.compact) {
    const abs = Math.abs(n);
    if (abs >= 1_000_000_000) return `UGX ${(n / 1_000_000_000).toFixed(1)}B`;
    if (abs >= 1_000_000) return `UGX ${(n / 1_000_000).toFixed(1)}M`;
    if (abs >= 1_000) return `UGX ${(n / 1_000).toFixed(0)}K`;
  }
  return 'UGX ' + new Intl.NumberFormat(UGX_LOCALE, { maximumFractionDigits: 0 }).format(Math.round(n));
}

export function formatNumber(value: number | null | undefined, digits = 0): string {
  return new Intl.NumberFormat(UGX_LOCALE, { maximumFractionDigits: digits }).format(Number(value ?? 0));
}

export function formatDate(value?: string | Date | null, withTime = false): string {
  if (!value) return '—';
  const d = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(d.getTime())) return '—';
  const opts: Intl.DateTimeFormatOptions = withTime
    ? { year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' }
    : { year: 'numeric', month: 'short', day: '2-digit' };
  return new Intl.DateTimeFormat('en-GB', opts).format(d);
}

export function formatTime(value?: string | Date | null): string {
  if (!value) return '—';
  const d = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(d);
}

/** Local date in YYYY-MM-DD (intended for Uganda devices, UTC+3). */
export function toDateInput(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function startOfDayInput(offsetDays = 0, base = new Date()): string {
  const d = new Date(base);
  d.setDate(d.getDate() + offsetDays);
  return toDateInput(d);
}

/** Return Monday of the current week as YYYY-MM-DD. */
export function startOfWeekInput(base = new Date()): string {
  const d = new Date(base);
  const day = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - day);
  return toDateInput(d);
}

export function startOfMonthInput(offsetMonths = 0, base = new Date()): string {
  const d = new Date(base.getFullYear(), base.getMonth() + offsetMonths, 1);
  return toDateInput(d);
}

export function endOfMonthInput(offsetMonths = 0, base = new Date()): string {
  const d = new Date(base.getFullYear(), base.getMonth() + offsetMonths + 1, 0);
  return toDateInput(d);
}

export interface SaleLineInput {
  unit_price: number;
  quantity: number;
  price_override?: boolean;
}

export interface TaxSettings {
  tax_enabled: boolean;
  tax_rate: number;
  tax_inclusive: boolean;
}

export interface Totals {
  subtotal: number;
  discount: number;
  tax_amount: number;
  total: number;
  base_after_discount: number;
  tax_rate: number;
  tax_inclusive: boolean;
}

/**
 * Calculate a sale.
 * subtotal = sum(unit_price * quantity) before sale-level discount and before tax.
 * If tax is exclusive: tax is added to the discounted subtotal.
 * If tax is inclusive: tax is already inside the discounted subtotal and is extracted for reporting.
 */
export function calculateTotals(lines: SaleLineInput[], discount: number, tax: TaxSettings): Totals {
  const subtotal = round2(lines.reduce((sum, l) => sum + Number(l.unit_price) * Number(l.quantity), 0));
  const disc = round2(Math.min(Math.max(Number(discount) || 0, 0), subtotal));
  const base = round2(subtotal - disc);
  const rate = tax.tax_enabled ? Math.max(Number(tax.tax_rate) || 0, 0) : 0;
  let taxAmount = 0;
  let total = base;
  if (rate > 0) {
    if (tax.tax_inclusive) {
      total = base;
      taxAmount = round2(total - total / (1 + rate / 100));
    } else {
      taxAmount = round2(base * (rate / 100));
      total = round2(base + taxAmount);
    }
  }
  return { subtotal, discount: disc, tax_amount: taxAmount, total, base_after_discount: base, tax_rate: rate, tax_inclusive: tax.tax_inclusive };
}

export function taxSettingsFromApp(settings: Pick<AppSettings, 'tax_enabled' | 'tax_rate' | 'tax_inclusive'>): TaxSettings {
  return { tax_enabled: !!settings.tax_enabled, tax_rate: Number(settings.tax_rate) || 0, tax_inclusive: !!settings.tax_inclusive };
}

export function defaultAppSettings(): AppSettings {
  return {
    business_name: 'OJ ELECTRONIC AND PHONE ACCESSORIES',
    business_address: 'ALERO TOWN BOARD, NWOYA DISTRICT',
    business_phone: '+256 700 000 000',
    business_email: 'ojelectronics@example.com',
    business_logo: '/icons/icon-512.png',
    tax_number: '',
    currency: 'UGX',
    receipt_footer: 'Thank you for shopping with us! Goods sold are not returnable unless faulty.',
    receipt_show_tax: true,
    receipt_show_logo: true,
    receipt_paper: '80mm',
    receipt_prefix: 'OJ',
    tax_enabled: false,
    tax_rate: 18,
    tax_inclusive: true,
    payment_methods: { cash: true, mobile_money: true, bank: true },
    product_units: ['Piece', 'Box', 'Pack', 'Set', 'Metre', 'Kilogram', 'Litre', 'Pair'],
    low_stock_threshold: 5,
    credit_default_days: 14,
    allow_negative_stock: false,
    backup_schedule: 'off',
    backup_hour: 22,
    backup_retention_days: 30,
    backup_cloud_enabled: false,
    sync_interval_seconds: 20
  };
}

export function salePaymentStatus(total: number, credit: number): 'paid' | 'partial_credit' | 'credit' {
  const c = round2(credit);
  if (c <= 0) return 'paid';
  if (c >= round2(total)) return 'credit';
  return 'partial_credit';
}

export function enabledPaymentMethods(settings: Pick<AppSettings, 'payment_methods'>): PaymentMethod[] {
  const pm = settings.payment_methods || { cash: true, mobile_money: true, bank: true };
  return (['cash', 'mobile_money', 'bank'] as PaymentMethod[]).filter((m) => pm[m] !== false);
}

export function varianceLabel(variance: number): 'shortage' | 'surplus' | 'balanced' {
  if (variance < 0) return 'shortage';
  if (variance > 0) return 'surplus';
  return 'balanced';
}

export function daysBetween(from: Date, to: Date): number {
  return Math.floor((to.getTime() - from.getTime()) / 86400000);
}

export function ageInDays(iso?: string | null): number {
  if (!iso) return 0;
  return Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86400000));
}

export function pct(part: number, whole: number): number {
  if (!whole) return 0;
  return round2((part / whole) * 100);
}
