-- OJ Electronic and Phone Accessories
-- Initial PostgreSQL schema (migration 001)
-- All money columns use NUMERIC(16,2). The business currency is UGX.

CREATE TABLE branches (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  location TEXT,
  phone TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE roles (
  id UUID PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE permissions (
  id UUID PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  group_name TEXT NOT NULL DEFAULT 'General',
  owner_only BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE role_permissions (
  role_id UUID NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id UUID NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE users (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT,
  password_hash TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE user_roles (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  role_id UUID NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE INDEX idx_sessions_expires ON sessions(expires_at);

CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  platform TEXT,
  last_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE system_settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE categories (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  image_url TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX idx_categories_name_unique ON categories (lower(name));

CREATE TABLE subcategories (
  id UUID PRIMARY KEY,
  category_id UUID NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX idx_subcategories_unique ON subcategories (category_id, lower(name));

CREATE TABLE product_field_definitions (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  key TEXT NOT NULL UNIQUE,
  data_type TEXT NOT NULL DEFAULT 'text' CHECK (data_type IN ('text', 'number', 'select', 'boolean')),
  options JSONB NOT NULL DEFAULT '[]'::jsonb,
  applies_to_category_id UUID REFERENCES categories(id) ON DELETE SET NULL,
  required BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE suppliers (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  contact_person TEXT,
  phone TEXT,
  email TEXT,
  address TEXT,
  notes TEXT,
  balance NUMERIC(16,2) NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX idx_suppliers_name_unique ON suppliers (lower(name));

CREATE TABLE products (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  product_code TEXT,
  sku TEXT,
  barcode TEXT,
  category_id UUID REFERENCES categories(id) ON DELETE SET NULL,
  subcategory_id UUID REFERENCES subcategories(id) ON DELETE SET NULL,
  brand TEXT,
  model TEXT,
  description TEXT,
  purchase_price NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (purchase_price >= 0),
  selling_price NUMERIC(16,2) NOT NULL CHECK (selling_price >= 0),
  wholesale_price NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (wholesale_price >= 0),
  min_stock_level INTEGER NOT NULL DEFAULT 0 CHECK (min_stock_level >= 0),
  unit TEXT NOT NULL DEFAULT 'Piece',
  supplier_id UUID REFERENCES suppliers(id) ON DELETE SET NULL,
  image_url TEXT,
  warranty_period TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX idx_products_code_unique ON products (lower(product_code)) WHERE product_code IS NOT NULL;
CREATE UNIQUE INDEX idx_products_sku_unique ON products (lower(sku)) WHERE sku IS NOT NULL;
CREATE UNIQUE INDEX idx_products_barcode_unique ON products (barcode) WHERE barcode IS NOT NULL;
CREATE INDEX idx_products_category ON products(category_id);
CREATE INDEX idx_products_name ON products(lower(name));

CREATE TABLE product_custom_fields (
  id UUID PRIMARY KEY,
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  field_definition_id UUID NOT NULL REFERENCES product_field_definitions(id) ON DELETE CASCADE,
  value TEXT,
  UNIQUE (product_id, field_definition_id)
);

CREATE TABLE product_images (
  id UUID PRIMARY KEY,
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  image_url TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE inventory (
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  branch_id UUID NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  quantity NUMERIC(16,3) NOT NULL DEFAULT 0,
  avg_cost NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (avg_cost >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (product_id, branch_id)
);

CREATE TABLE customers (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  address TEXT,
  credit_limit NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (credit_limit >= 0),
  outstanding_balance NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (outstanding_balance >= 0),
  notes TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_customers_name ON customers(lower(name));
CREATE INDEX idx_customers_phone ON customers(phone);

CREATE TABLE stock_movements (
  id UUID PRIMARY KEY,
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  branch_id UUID NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  type TEXT NOT NULL CHECK (type IN ('opening','sale','purchase','adjustment','damage','customer_return','stocktake','purchase_return','transfer_in','transfer_out')),
  quantity NUMERIC(16,3) NOT NULL CHECK (quantity <> 0),
  unit_cost NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  reference_type TEXT,
  reference_id TEXT,
  notes TEXT,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  device_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_stock_movements_product ON stock_movements(product_id, created_at DESC);
CREATE INDEX idx_stock_movements_reference ON stock_movements(reference_type, reference_id);

CREATE TABLE sales (
  id UUID PRIMARY KEY,
  receipt_no TEXT NOT NULL UNIQUE,
  branch_id UUID NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  customer_id UUID REFERENCES customers(id) ON DELETE SET NULL,
  cashier_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  device_id TEXT,
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed','pending_credit','rejected','reversed')),
  subtotal NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (subtotal >= 0),
  discount NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (discount >= 0),
  tax_amount NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
  total NUMERIC(16,2) NOT NULL CHECK (total >= 0),
  amount_paid NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (amount_paid >= 0),
  credit_amount NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (credit_amount >= 0),
  payment_status TEXT NOT NULL DEFAULT 'paid' CHECK (payment_status IN ('paid','partial_credit','credit','pending')),
  sold_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  due_date TIMESTAMPTZ,
  credit_approved_by UUID REFERENCES users(id) ON DELETE SET NULL,
  pending_payments JSONB NOT NULL DEFAULT '[]'::jsonb,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INTEGER NOT NULL DEFAULT 1,
  CHECK (discount <= subtotal),
  CHECK (credit_amount <= total),
  CHECK (amount_paid + credit_amount <= total + 0.01)
);
CREATE INDEX idx_sales_sold_at ON sales(sold_at DESC);
CREATE INDEX idx_sales_status ON sales(status);
CREATE INDEX idx_sales_customer ON sales(customer_id);
CREATE INDEX idx_sales_cashier ON sales(cashier_id);

CREATE TABLE sale_items (
  id UUID PRIMARY KEY,
  sale_id UUID NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  product_name TEXT NOT NULL,
  product_sku TEXT,
  quantity NUMERIC(16,3) NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(16,2) NOT NULL CHECK (unit_price >= 0),
  unit_cost NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  line_total NUMERIC(16,2) NOT NULL CHECK (line_total >= 0),
  price_override BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_sale_items_sale ON sale_items(sale_id);
CREATE INDEX idx_sale_items_product ON sale_items(product_id);

CREATE TABLE payments (
  id UUID PRIMARY KEY,
  sale_id UUID NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  method TEXT NOT NULL CHECK (method IN ('cash','mobile_money','bank')),
  amount NUMERIC(16,2) NOT NULL CHECK (amount > 0),
  reference TEXT,
  received_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_payments_sale ON payments(sale_id);
CREATE INDEX idx_payments_created ON payments(created_at);

CREATE TABLE credit_sales (
  id UUID PRIMARY KEY,
  sale_id UUID NOT NULL UNIQUE REFERENCES sales(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  principal NUMERIC(16,2) NOT NULL CHECK (principal > 0),
  amount_paid NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (amount_paid >= 0),
  balance NUMERIC(16,2) NOT NULL CHECK (balance >= 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','paid')),
  due_date TIMESTAMPTZ,
  approved_by UUID REFERENCES users(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  rejection_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (balance <= principal)
);
CREATE INDEX idx_credit_sales_customer ON credit_sales(customer_id);
CREATE INDEX idx_credit_sales_status ON credit_sales(status);

CREATE TABLE credit_payments (
  id UUID PRIMARY KEY,
  credit_sale_id UUID NOT NULL REFERENCES credit_sales(id) ON DELETE RESTRICT,
  customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  amount NUMERIC(16,2) NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL CHECK (method IN ('cash','mobile_money','bank')),
  reference TEXT,
  received_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  paid_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_credit_payments_customer ON credit_payments(customer_id);
CREATE INDEX idx_credit_payments_sale ON credit_payments(credit_sale_id);

CREATE TABLE purchases (
  id UUID PRIMARY KEY,
  purchase_no TEXT NOT NULL UNIQUE,
  supplier_id UUID REFERENCES suppliers(id) ON DELETE SET NULL,
  invoice_no TEXT,
  purchase_date TIMESTAMPTZ NOT NULL DEFAULT now(),
  subtotal NUMERIC(16,2) NOT NULL CHECK (subtotal >= 0),
  total NUMERIC(16,2) NOT NULL CHECK (total >= 0),
  paid_amount NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
  return_total NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (return_total >= 0),
  payment_method TEXT CHECK (payment_method IN ('cash','mobile_money','bank')),
  notes TEXT,
  recorded_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INTEGER NOT NULL DEFAULT 1,
  CHECK (paid_amount <= total)
);
CREATE INDEX idx_purchases_supplier ON purchases(supplier_id);
CREATE INDEX idx_purchases_date ON purchases(purchase_date DESC);

CREATE TABLE purchase_items (
  id UUID PRIMARY KEY,
  purchase_id UUID NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  product_name TEXT NOT NULL,
  quantity NUMERIC(16,3) NOT NULL CHECK (quantity > 0),
  returned_qty NUMERIC(16,3) NOT NULL DEFAULT 0 CHECK (returned_qty >= 0),
  unit_cost NUMERIC(16,2) NOT NULL CHECK (unit_cost >= 0),
  line_total NUMERIC(16,2) NOT NULL CHECK (line_total >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (returned_qty <= quantity)
);
CREATE INDEX idx_purchase_items_purchase ON purchase_items(purchase_id);

CREATE TABLE supplier_payments (
  id UUID PRIMARY KEY,
  supplier_id UUID NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
  purchase_id UUID REFERENCES purchases(id) ON DELETE SET NULL,
  amount NUMERIC(16,2) NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL CHECK (method IN ('cash','mobile_money','bank')),
  reference TEXT,
  paid_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  notes TEXT,
  recorded_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_supplier_payments_supplier ON supplier_payments(supplier_id);

CREATE TABLE expense_categories (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX idx_expense_categories_name_unique ON expense_categories (lower(name));

CREATE TABLE expenses (
  id UUID PRIMARY KEY,
  expense_no TEXT NOT NULL UNIQUE,
  category_id UUID NOT NULL REFERENCES expense_categories(id) ON DELETE RESTRICT,
  description TEXT NOT NULL,
  amount NUMERIC(16,2) NOT NULL CHECK (amount > 0),
  expense_date TIMESTAMPTZ NOT NULL DEFAULT now(),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cash','mobile_money','bank')),
  responsible_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reference_no TEXT,
  notes TEXT,
  attachment_url TEXT,
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','reversed')),
  reversed_at TIMESTAMPTZ,
  reversed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  reversal_reason TEXT,
  recorded_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_expenses_date ON expenses(expense_date DESC);
CREATE INDEX idx_expenses_category ON expenses(category_id);

CREATE TABLE cash_sessions (
  id UUID PRIMARY KEY,
  branch_id UUID NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  opened_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  opening_balance NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (opening_balance >= 0),
  closed_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  closing_expected NUMERIC(16,2),
  closing_actual NUMERIC(16,2),
  variance NUMERIC(16,2),
  notes TEXT,
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX idx_cash_sessions_one_open ON cash_sessions(user_id, branch_id) WHERE status = 'open';
CREATE INDEX idx_cash_sessions_status ON cash_sessions(status, opened_at DESC);

CREATE TABLE cashbook (
  id UUID PRIMARY KEY,
  branch_id UUID NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  session_id UUID REFERENCES cash_sessions(id) ON DELETE SET NULL,
  entry_date TIMESTAMPTZ NOT NULL DEFAULT now(),
  type TEXT NOT NULL CHECK (type IN ('opening','sale','credit_repayment','supplier_payment','expense','expense_reversal','withdrawal','deposit','closing','adjustment')),
  channel TEXT NOT NULL CHECK (channel IN ('cash','mobile_money','bank')),
  amount NUMERIC(16,2) NOT NULL,
  reference_type TEXT,
  reference_id TEXT,
  description TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  device_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_cashbook_date ON cashbook(entry_date DESC);
CREATE INDEX idx_cashbook_session ON cashbook(session_id);
CREATE INDEX idx_cashbook_reference ON cashbook(reference_type, reference_id);

CREATE TABLE cash_reconciliations (
  id UUID PRIMARY KEY,
  session_id UUID NOT NULL UNIQUE REFERENCES cash_sessions(id) ON DELETE CASCADE,
  expected_cash NUMERIC(16,2) NOT NULL,
  actual_cash NUMERIC(16,2) NOT NULL CHECK (actual_cash >= 0),
  variance NUMERIC(16,2) NOT NULL,
  notes TEXT,
  closed_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  closed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  approval_id UUID,
  status TEXT NOT NULL DEFAULT 'pending_approval' CHECK (status IN ('pending_approval','approved')),
  approved_by UUID REFERENCES users(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE approvals (
  id UUID PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('credit_sale','cash_reconciliation')),
  reference_id UUID NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  requested_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by UUID REFERENCES users(id) ON DELETE SET NULL,
  decided_at TIMESTAMPTZ,
  notes TEXT,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_approvals_status ON approvals(status, type);
CREATE INDEX idx_approvals_reference ON approvals(type, reference_id);

CREATE TABLE audit_logs (
  id UUID PRIMARY KEY,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  user_name TEXT,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_address TEXT,
  device_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_audit_logs_created ON audit_logs(created_at DESC);
CREATE INDEX idx_audit_logs_entity ON audit_logs(entity_type, entity_id);

CREATE TABLE sync_queue (
  id UUID PRIMARY KEY,
  device_id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  type TEXT NOT NULL,
  payload JSONB NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('processed','failed','conflict')),
  result JSONB,
  error TEXT,
  code TEXT,
  client_created_at TIMESTAMPTZ,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  attempts INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_sync_queue_device ON sync_queue(device_id, processed_at DESC);
CREATE INDEX idx_sync_queue_status ON sync_queue(status);

CREATE TABLE backups (
  id UUID PRIMARY KEY,
  filename TEXT NOT NULL UNIQUE,
  size_bytes BIGINT NOT NULL,
  checksum TEXT NOT NULL,
  encryption TEXT NOT NULL DEFAULT 'aes-256-gcm',
  storage TEXT NOT NULL DEFAULT 'local' CHECK (storage IN ('local','cloud','local+cloud')),
  cloud_key TEXT,
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed','failed')),
  verified_at TIMESTAMPTZ,
  table_counts JSONB NOT NULL DEFAULT '{}'::jsonb,
  note TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
