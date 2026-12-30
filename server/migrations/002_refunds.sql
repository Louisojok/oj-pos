-- Sale refunds: record the refund on the sale and allow a 'refund' cashbook entry type.
ALTER TABLE sales ADD COLUMN IF NOT EXISTS refund_amount NUMERIC(16,2) NOT NULL DEFAULT 0;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS refund_method TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS refund_reason TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS refunded_at TIMESTAMPTZ;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS refunded_by UUID REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE cashbook DROP CONSTRAINT IF EXISTS cashbook_type_check;
ALTER TABLE cashbook ADD CONSTRAINT cashbook_type_check CHECK (
  type IN ('opening','sale','credit_repayment','supplier_payment','expense','expense_reversal','withdrawal','deposit','closing','adjustment','refund')
);

CREATE INDEX IF NOT EXISTS idx_sales_refunded_at ON sales(refunded_at DESC);
