-- Refund follow-up: a refunded credit sale is cancelled (not paid), and the unused refunded_at index is removed.
ALTER TABLE credit_sales DROP CONSTRAINT IF EXISTS credit_sales_status_check;

UPDATE credit_sales cs
SET status = 'cancelled', updated_at = now()
FROM sales s
WHERE s.id = cs.sale_id AND s.status = 'reversed' AND cs.status = 'paid' AND cs.balance <= 0.009;

ALTER TABLE credit_sales ADD CONSTRAINT credit_sales_status_check CHECK (
  status IN ('pending','approved','rejected','paid','cancelled')
);

DROP INDEX IF EXISTS idx_sales_refunded_at;
