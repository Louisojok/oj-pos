// Shared data model. Field names match database columns and API payloads (snake_case).
// All timestamps are ISO-8601 strings. Money values are UGX numbers in JSON and NUMERIC in SQL.

export type UUID = string;
export type PaymentMethod = 'cash' | 'mobile_money' | 'bank';
export type TenderMethod = PaymentMethod | 'credit';
export type SyncState = 'synced' | 'pending' | 'error' | 'conflict';

export interface Role {
  id: UUID;
  key: 'owner' | 'manager' | 'attendant' | string;
  name: string;
  description: string;
  is_system: boolean;
  created_at: string;
  updated_at?: string;
}

export interface Permission {
  id: UUID;
  key: string;
  name: string;
  description: string;
  group_name: string;
  owner_only: boolean;
}

export interface AppUser {
  id: UUID;
  name: string;
  email: string;
  phone?: string | null;
  role_id: UUID;
  role_key?: string;
  role_name?: string;
  is_active: boolean;
  must_change_password?: boolean;
  last_login_at?: string | null;
  created_at: string;
  updated_at?: string;
  permissions?: string[];
}

export interface Category {
  id: UUID;
  name: string;
  description?: string | null;
  image_url?: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  version: number;
}

export interface Subcategory {
  id: UUID;
  category_id: UUID;
  name: string;
  description?: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  version: number;
}

export interface ProductFieldDefinition {
  id: UUID;
  name: string;
  key: string;
  data_type: 'text' | 'number' | 'select' | 'boolean';
  options: string[];
  applies_to_category_id?: UUID | null;
  required: boolean;
  sort_order: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface Product {
  id: UUID;
  name: string;
  product_code?: string | null;
  sku?: string | null;
  barcode?: string | null;
  category_id?: UUID | null;
  subcategory_id?: UUID | null;
  brand?: string | null;
  model?: string | null;
  description?: string | null;
  purchase_price: number;
  selling_price: number;
  wholesale_price: number;
  min_stock_level: number;
  unit: string;
  supplier_id?: UUID | null;
  image_url?: string | null;
  warranty_period?: string | null;
  status: 'active' | 'archived';
  custom_fields?: Record<string, string | number | boolean | null>;
  quantity?: number;
  avg_cost?: number;
  created_at: string;
  updated_at: string;
  version: number;
}

export interface ProductCustomField {
  id: UUID;
  product_id: UUID;
  field_definition_id: UUID;
  value: string | null;
}

export interface ProductImage {
  id: UUID;
  product_id: UUID;
  image_url: string;
  sort_order: number;
  created_at: string;
}

export interface Customer {
  id: UUID;
  name: string;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  credit_limit: number;
  outstanding_balance: number;
  notes?: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  version: number;
}

export interface Supplier {
  id: UUID;
  name: string;
  contact_person?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  notes?: string | null;
  balance: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  version: number;
}

export interface Inventory {
  product_id: UUID;
  branch_id: UUID;
  quantity: number;
  avg_cost: number;
  updated_at: string;
}

export type StockMovementType =
  | 'opening'
  | 'sale'
  | 'purchase'
  | 'adjustment'
  | 'damage'
  | 'customer_return'
  | 'stocktake'
  | 'purchase_return'
  | 'transfer_in'
  | 'transfer_out';

export interface StockMovement {
  id: UUID;
  product_id: UUID;
  branch_id: UUID;
  type: StockMovementType;
  quantity: number;
  unit_cost: number;
  reference_type?: string | null;
  reference_id?: string | null;
  notes?: string | null;
  user_id: UUID;
  device_id?: string | null;
  created_at: string;
}

export type SaleStatus = 'completed' | 'pending_credit' | 'rejected' | 'reversed';

export interface Sale {
  id: UUID;
  receipt_no: string;
  branch_id: UUID;
  customer_id?: UUID | null;
  customer_name?: string | null;
  cashier_id: UUID;
  cashier_name?: string | null;
  device_id?: string | null;
  status: SaleStatus;
  subtotal: number;
  discount: number;
  tax_amount: number;
  total: number;
  amount_paid: number;
  credit_amount: number;
  payment_status: 'paid' | 'partial_credit' | 'credit' | 'pending';
  sold_at: string;
  completed_at?: string | null;
  due_date?: string | null;
  credit_approved_by?: UUID | null;
  pending_payments?: Array<{ method: PaymentMethod; amount: number; reference?: string | null }>;
  notes?: string | null;
  /** Refund details. Set when status is 'reversed'. */
  refund_amount?: number;
  refund_method?: PaymentMethod | null;
  refund_reason?: string | null;
  refunded_at?: string | null;
  refunded_by?: UUID | null;
  refunded_by_name?: string | null;
  created_at: string;
  updated_at: string;
  version: number;
  sync_status?: SyncState;
}

export interface SaleItem {
  id: UUID;
  sale_id: UUID;
  product_id: UUID;
  product_name: string;
  product_sku?: string | null;
  quantity: number;
  unit_price: number;
  unit_cost: number;
  line_total: number;
  price_override: boolean;
  created_at: string;
}

export interface Payment {
  id: UUID;
  sale_id: UUID;
  method: PaymentMethod;
  amount: number;
  reference?: string | null;
  received_by: UUID;
  created_at: string;
}

export type CreditSaleStatus = 'pending' | 'approved' | 'rejected' | 'paid' | 'cancelled';

export interface CreditSale {
  id: UUID;
  sale_id: UUID;
  customer_id: UUID;
  customer_name?: string;
  customer_phone?: string | null;
  receipt_no?: string;
  principal: number;
  amount_paid: number;
  balance: number;
  status: CreditSaleStatus;
  due_date?: string | null;
  approved_by?: UUID | null;
  approved_at?: string | null;
  rejection_reason?: string | null;
  created_at: string;
  updated_at: string;
  overdue?: boolean;
  days_overdue?: number;
}

export interface CreditPayment {
  id: UUID;
  credit_sale_id: UUID;
  customer_id: UUID;
  customer_name?: string;
  amount: number;
  method: PaymentMethod;
  reference?: string | null;
  received_by: UUID;
  paid_at: string;
  notes?: string | null;
  created_at: string;
}

export interface Purchase {
  id: UUID;
  purchase_no: string;
  supplier_id?: UUID | null;
  supplier_name?: string | null;
  invoice_no?: string | null;
  purchase_date: string;
  subtotal: number;
  total: number;
  paid_amount: number;
  return_total: number;
  payment_method?: PaymentMethod | null;
  notes?: string | null;
  recorded_by: UUID;
  recorded_by_name?: string;
  created_at: string;
  updated_at: string;
  version: number;
}

export interface PurchaseItem {
  id: UUID;
  purchase_id: UUID;
  product_id: UUID;
  product_name: string;
  quantity: number;
  returned_qty: number;
  unit_cost: number;
  line_total: number;
  created_at: string;
}

export interface SupplierPayment {
  id: UUID;
  supplier_id: UUID;
  purchase_id?: UUID | null;
  amount: number;
  method: PaymentMethod;
  reference?: string | null;
  paid_at: string;
  notes?: string | null;
  recorded_by: UUID;
  created_at: string;
}

export interface ExpenseCategory {
  id: UUID;
  name: string;
  description?: string | null;
  is_active: boolean;
  created_at: string;
}

export interface Expense {
  id: UUID;
  expense_no: string;
  category_id: UUID;
  category_name?: string;
  description: string;
  amount: number;
  expense_date: string;
  payment_method: PaymentMethod;
  responsible_user_id: UUID;
  responsible_user_name?: string;
  reference_no?: string | null;
  notes?: string | null;
  attachment_url?: string | null;
  status: 'posted' | 'reversed';
  reversed_at?: string | null;
  reversed_by?: UUID | null;
  reversal_reason?: string | null;
  recorded_by: UUID;
  created_at: string;
  updated_at: string;
  version?: number;
  sync_status?: SyncState;
}

export interface CashSession {
  id: UUID;
  branch_id: UUID;
  user_id: UUID;
  user_name?: string;
  opened_at: string;
  opening_balance: number;
  closed_at?: string | null;
  status: 'open' | 'closed';
  closing_expected?: number | null;
  closing_actual?: number | null;
  variance?: number | null;
  notes?: string | null;
  created_by: UUID;
  created_at: string;
  updated_at: string;
}

export type CashbookType =
  | 'opening'
  | 'sale'
  | 'credit_repayment'
  | 'supplier_payment'
  | 'expense'
  | 'expense_reversal'
  | 'withdrawal'
  | 'deposit'
  | 'closing'
  | 'adjustment'
  | 'refund';

export type CashChannel = 'cash' | 'mobile_money' | 'bank';

export interface CashbookEntry {
  id: UUID;
  branch_id: UUID;
  session_id?: UUID | null;
  entry_date: string;
  type: CashbookType;
  channel: CashChannel;
  amount: number;
  reference_type?: string | null;
  reference_id?: string | null;
  description: string;
  user_id: UUID;
  device_id?: string | null;
  created_at: string;
}

export interface CashReconciliation {
  id: UUID;
  session_id: UUID;
  expected_cash: number;
  actual_cash: number;
  variance: number;
  notes?: string | null;
  closed_by: UUID;
  closed_by_name?: string;
  closed_at: string;
  approval_id?: UUID | null;
  status: 'pending_approval' | 'approved';
  approved_by?: UUID | null;
  approved_at?: string | null;
  created_at: string;
}

export type ApprovalType = 'credit_sale' | 'cash_reconciliation';

export interface Approval {
  id: UUID;
  type: ApprovalType;
  reference_id: UUID;
  status: 'pending' | 'approved' | 'rejected';
  requested_by: UUID;
  requested_by_name?: string;
  requested_at: string;
  decided_by?: UUID | null;
  decided_by_name?: string | null;
  decided_at?: string | null;
  notes?: string | null;
  details?: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface AuditLog {
  id: UUID;
  user_id?: UUID | null;
  user_name?: string;
  action: string;
  entity_type: string;
  entity_id?: string | null;
  details?: Record<string, unknown>;
  ip_address?: string | null;
  device_id?: string | null;
  created_at: string;
}

export interface Device {
  id: UUID;
  name: string;
  platform?: string;
  last_user_id?: UUID | null;
  last_seen_at: string;
  created_at: string;
}

export interface SyncQueueItem {
  id: UUID;
  device_id: string;
  user_id: string;
  type: SyncOperationType;
  payload: Record<string, any>;
  created_at: string;
  base_version?: number;
  force?: boolean;
  client_seq?: number;
  sync_status?: 'pending' | 'error' | 'conflict';
  error?: string | null;
  code?: string | null;
  attempts?: number;
}

export type SyncOperationType =
  | 'category.create'
  | 'category.update'
  | 'category.delete'
  | 'subcategory.create'
  | 'subcategory.update'
  | 'subcategory.delete'
  | 'product.create'
  | 'product.update'
  | 'product.archive'
  | 'product.restore'
  | 'field.create'
  | 'field.update'
  | 'field.delete'
  | 'customer.create'
  | 'customer.update'
  | 'supplier.create'
  | 'supplier.update'
  | 'stock.adjust'
  | 'stock.stocktake'
  | 'sale.create'
  | 'sale.refund'
  | 'credit.request'
  | 'credit.decide'
  | 'credit.repay'
  | 'purchase.create'
  | 'purchase.return'
  | 'supplier.payment'
  | 'expense.create'
  | 'expense.update'
  | 'expense.reverse'
  | 'cash.open'
  | 'cash.close'
  | 'cash.entry'
  | 'cash.approve'
  | 'settings.update';

export interface SyncOperation {
  id: UUID;
  device_id: string;
  user_id: string;
  type: SyncOperationType;
  payload: Record<string, any>;
  created_at: string;
  base_version?: number;
  force?: boolean;
}

export interface SyncResult {
  id: UUID;
  status: 'processed' | 'conflict' | 'failed';
  code?: string;
  error?: string;
  result?: Record<string, any>;
  server_record?: Record<string, any> | null;
}

export interface SystemSetting {
  key: string;
  value: unknown;
  updated_at: string;
  updated_by?: UUID | null;
}

export interface Branch {
  id: UUID;
  name: string;
  location?: string | null;
  phone?: string | null;
  is_active: boolean;
  is_default: boolean;
  created_at: string;
  updated_at: string;
}

export interface BackupRecord {
  id: UUID;
  filename: string;
  size_bytes: number;
  checksum: string;
  encryption: string;
  storage: 'local' | 'cloud' | 'local+cloud';
  cloud_key?: string | null;
  status: 'completed' | 'failed';
  verified_at?: string | null;
  table_counts?: Record<string, number>;
  note?: string | null;
  created_by?: UUID | null;
  created_by_name?: string;
  created_at: string;
}

export interface AppSettings {
  business_name: string;
  business_address: string;
  business_phone: string;
  business_email: string;
  business_logo: string;
  tax_number: string;
  currency: string;
  receipt_footer: string;
  receipt_show_tax: boolean;
  receipt_show_logo: boolean;
  receipt_paper: '80mm' | 'a4';
  receipt_prefix: string;
  tax_enabled: boolean;
  tax_rate: number;
  tax_inclusive: boolean;
  payment_methods: Record<PaymentMethod, boolean>;
  product_units: string[];
  low_stock_threshold: number;
  credit_default_days: number;
  allow_negative_stock: boolean;
  backup_schedule: 'off' | 'daily' | 'weekly';
  backup_hour: number;
  backup_retention_days: number;
  backup_cloud_enabled: boolean;
  sync_interval_seconds: number;
}

export interface DashboardData {
  range: { from: string; to: string };
  kpis: {
    today_sales: number;
    today_count: number;
    week_sales: number;
    month_sales: number;
    range_revenue: number;
    range_gross_profit: number;
    range_net_profit: number;
    range_expenses: number;
    range_purchases: number;
    stock_value: number;
    stock_retail_value: number;
    customer_debts: number;
    supplier_balances: number;
    overdue_debt: number;
    cash_in_range: number;
    low_stock_count: number;
  };
  sales_trend: Array<{ date: string; sales: number; profit: number; count: number }>;
  payment_methods: Array<{ method: string; amount: number }>;
  employee_sales: Array<{ cashier_id: string; cashier_name: string; amount: number; count: number }>;
  top_products: Array<{ product_id: string; name: string; quantity: number; revenue: number }>;
  low_stock: Array<{ product_id: string; name: string; sku?: string; quantity: number; min_stock_level: number }>;
}

export interface ReportResult {
  type: string;
  title: string;
  from?: string;
  to?: string;
  columns: Array<{ key: string; label: string; align?: 'left' | 'right' | 'center'; format?: 'money' | 'number' | 'text' }>;
  rows: Array<Record<string, any>>;
  totals?: Record<string, number>;
  summary?: Array<{ label: string; value: number | string }>;
}

export interface PullResponse {
  server_time: string;
  default_branch_id: string;
  settings: Record<string, unknown>;
  roles: Role[];
  users: AppUser[];
  branches: Branch[];
  categories: Category[];
  subcategories: Subcategory[];
  products: Product[];
  field_definitions: ProductFieldDefinition[];
  product_custom_fields: ProductCustomField[];
  product_images: ProductImage[];
  customers: Customer[];
  suppliers: Supplier[];
  inventory: Inventory[];
  stock_movements: StockMovement[];
  sales: Sale[];
  sale_items: SaleItem[];
  payments: Payment[];
  credit_sales: CreditSale[];
  credit_payments: CreditPayment[];
  purchases: Purchase[];
  purchase_items: PurchaseItem[];
  supplier_payments: SupplierPayment[];
  expense_categories: ExpenseCategory[];
  expenses: Expense[];
  cash_sessions: CashSession[];
  cashbook: CashbookEntry[];
  cash_reconciliations: CashReconciliation[];
  approvals: Approval[];
  audit_logs: AuditLog[];
  devices: Device[];
}

