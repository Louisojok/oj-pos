import { z } from 'zod';
import type { PaymentMethod, SyncOperationType } from './types';

export const uuidSchema = z.string().uuid('Must be a valid ID');
export const emailSchema = z.string().trim().toLowerCase().email('Enter a valid email address');
const optionalText = z
  .union([z.string(), z.null()])
  .optional()
  .transform((v) => (typeof v === 'string' ? (v.trim() === '' ? null : v.trim()) : v ?? null));
const requiredText = (label: string, max = 200) => z.string().trim().min(1, `${label} is required`).max(max);
const money = z.coerce.number().finite().min(0, 'Amount cannot be negative').max(9_999_999_999_999);
const qty = z.coerce.number().finite().positive('Quantity must be greater than zero').max(9_999_999);
const signedNumber = z.coerce.number().finite().min(-9_999_999).max(9_999_999);
const integerish = z.coerce.number().finite().int().min(0).max(1_000_000);
const isoish = z.string().min(1);
const paymentMethod = z.enum(['cash', 'mobile_money', 'bank']);
const tender = z.enum(['cash', 'mobile_money', 'bank', 'credit']);
const booleanish = z.boolean().optional();

// ---------- Categories ----------
export const categoryCreateSchema = z.object({
  id: uuidSchema,
  name: requiredText('Category name', 120),
  description: optionalText,
  image_url: optionalText,
  is_active: z.boolean().optional().default(true)
});
export const categoryUpdateSchema = z.object({
  id: uuidSchema,
  name: requiredText('Category name', 120).optional(),
  description: optionalText,
  image_url: optionalText,
  is_active: z.boolean().optional()
});
export const deleteSchema = z.object({ id: uuidSchema });

export const subcategoryCreateSchema = z.object({
  id: uuidSchema,
  category_id: uuidSchema,
  name: requiredText('Subcategory name', 120),
  description: optionalText,
  is_active: z.boolean().optional().default(true)
});
export const subcategoryUpdateSchema = z.object({
  id: uuidSchema,
  category_id: uuidSchema.optional(),
  name: requiredText('Subcategory name', 120).optional(),
  description: optionalText,
  is_active: z.boolean().optional()
});

// ---------- Custom product fields ----------
export const fieldDefinitionCreateSchema = z.object({
  id: uuidSchema,
  name: requiredText('Field name', 100),
  key: z.string().trim().max(80).optional(),
  data_type: z.enum(['text', 'number', 'select', 'boolean']).default('text'),
  options: z.array(z.string().trim().min(1)).max(100).optional().default([]),
  applies_to_category_id: uuidSchema.nullish(),
  required: z.boolean().optional().default(false),
  sort_order: integerish.optional().default(0),
  is_active: z.boolean().optional().default(true)
});
export const fieldDefinitionUpdateSchema = fieldDefinitionCreateSchema.partial().required({ id: true });

// ---------- Products ----------
const customFieldsSchema = z.record(z.union([z.string(), z.number(), z.boolean(), z.null()])).optional().default({});
const productBase = {
  name: requiredText('Product name', 200),
  product_code: optionalText,
  sku: optionalText,
  barcode: optionalText,
  category_id: uuidSchema.nullish(),
  subcategory_id: uuidSchema.nullish(),
  brand: optionalText,
  model: optionalText,
  description: optionalText,
  purchase_price: money.optional().default(0),
  selling_price: money,
  wholesale_price: money.optional().default(0),
  min_stock_level: z.coerce.number().finite().int().min(0).max(1_000_000).optional().default(0),
  unit: z.string().trim().min(1).max(40).optional().default('Piece'),
  supplier_id: uuidSchema.nullish(),
  image_url: optionalText,
  warranty_period: optionalText,
  status: z.enum(['active', 'archived']).optional().default('active'),
  custom_fields: customFieldsSchema
};
export const productCreateSchema = z.object({
  id: uuidSchema,
  ...productBase,
  initial_stock: z.coerce.number().finite().int().min(0).max(9_999_999).optional().default(0)
});
export const productUpdateSchema = z.object({
  id: uuidSchema,
  name: requiredText('Product name', 200).optional(),
  product_code: optionalText,
  sku: optionalText,
  barcode: optionalText,
  category_id: uuidSchema.nullish(),
  subcategory_id: uuidSchema.nullish(),
  brand: optionalText,
  model: optionalText,
  description: optionalText,
  purchase_price: money.optional(),
  selling_price: money.optional(),
  wholesale_price: money.optional(),
  min_stock_level: z.coerce.number().finite().int().min(0).max(1_000_000).optional(),
  unit: z.string().trim().min(1).max(40).optional(),
  supplier_id: uuidSchema.nullish(),
  image_url: optionalText,
  warranty_period: optionalText,
  status: z.enum(['active', 'archived']).optional(),
  custom_fields: customFieldsSchema.optional()
});

// ---------- Customers & suppliers ----------
export const customerCreateSchema = z.object({
  id: uuidSchema,
  name: requiredText('Customer name', 160),
  phone: optionalText,
  email: z.union([z.string().trim().email('Enter a valid email'), z.literal(''), z.null()]).optional().transform((v) => (v ? String(v).toLowerCase() : null)),
  address: optionalText,
  credit_limit: money.optional().default(0),
  notes: optionalText,
  is_active: z.boolean().optional().default(true)
});
export const customerUpdateSchema = z.object({
  id: uuidSchema,
  name: requiredText('Customer name', 160).optional(),
  phone: optionalText,
  email: z.union([z.string().trim().email('Enter a valid email'), z.literal(''), z.null()]).optional().transform((v) => (v ? String(v).toLowerCase() : null)),
  address: optionalText,
  credit_limit: money.optional(),
  notes: optionalText,
  is_active: z.boolean().optional()
});

export const supplierCreateSchema = z.object({
  id: uuidSchema,
  name: requiredText('Supplier name', 160),
  contact_person: optionalText,
  phone: optionalText,
  email: z.union([z.string().trim().email('Enter a valid email'), z.literal(''), z.null()]).optional().transform((v) => (v ? String(v).toLowerCase() : null)),
  address: optionalText,
  notes: optionalText,
  is_active: z.boolean().optional().default(true)
});
export const supplierUpdateSchema = supplierCreateSchema.partial().required({ id: true });

// ---------- Stock ----------
export const stockAdjustSchema = z.object({
  product_id: uuidSchema,
  quantity_change: signedNumber.refine((n) => n !== 0, 'Quantity change cannot be zero'),
  reason_type: z.enum(['adjustment', 'damage', 'customer_return', 'opening']).default('adjustment'),
  notes: optionalText,
  branch_id: uuidSchema.optional()
});
export const stockStocktakeSchema = z.object({
  product_id: uuidSchema,
  counted_quantity: z.coerce.number().finite().min(0).max(9_999_999),
  notes: optionalText,
  branch_id: uuidSchema.optional()
});

// ---------- Sales & credit ----------
export const saleLineSchema = z.object({
  product_id: uuidSchema,
  quantity: qty,
  unit_price: money,
  price_override: z.boolean().optional().default(false)
});
export const salePaymentSchema = z.object({
  method: paymentMethod,
  amount: money,
  reference: optionalText
});
export const saleCreateSchema = z.object({
  id: uuidSchema,
  receipt_no: z.string().trim().min(3).max(60),
  customer_id: uuidSchema.nullish(),
  items: z.array(saleLineSchema).min(1, 'A sale needs at least one item').max(200),
  discount: money.optional().default(0),
  payments: z.array(salePaymentSchema).min(1, 'At least one payment is required').max(10),
  notes: optionalText,
  sold_at: isoish.optional(),
  branch_id: uuidSchema.optional()
});

export const saleRefundSchema = z.object({
  id: uuidSchema,
  sale_id: uuidSchema,
  // Not needed when nothing was paid yet (fully unpaid credit sale).
  method: paymentMethod.nullish(),
  reason: requiredText('Refund reason', 300),
  refunded_at: isoish.optional()
});

export const creditRequestSchema = z.object({
  id: uuidSchema,
  receipt_no: z.string().trim().min(3).max(60),
  customer_id: uuidSchema,
  items: z.array(saleLineSchema).min(1, 'A credit sale needs at least one item').max(200),
  discount: money.optional().default(0),
  payments: z.array(salePaymentSchema).optional().default([]),
  notes: optionalText,
  sold_at: isoish.optional(),
  due_date: isoish.nullish(),
  branch_id: uuidSchema.optional()
});

export const creditDecideSchema = z.object({
  approval_id: uuidSchema,
  decision: z.enum(['approved', 'rejected']),
  notes: optionalText,
  override_limit: z.boolean().optional().default(false)
});

export const creditRepaySchema = z.object({
  id: uuidSchema,
  customer_id: uuidSchema,
  credit_sale_id: uuidSchema.nullish(),
  amount: z.coerce.number().finite().positive('Repayment must be greater than zero'),
  method: paymentMethod,
  reference: optionalText,
  paid_at: isoish.optional(),
  notes: optionalText
});

// ---------- Purchases ----------
export const purchaseCreateSchema = z.object({
  id: uuidSchema,
  purchase_no: z.string().trim().min(3).max(60),
  supplier_id: uuidSchema.nullish(),
  invoice_no: optionalText,
  purchase_date: isoish.optional(),
  items: z
    .array(
      z.object({
        product_id: uuidSchema,
        quantity: qty,
        unit_cost: money
      })
    )
    .min(1, 'A purchase needs at least one item')
    .max(300),
  paid_amount: money.optional().default(0),
  payment_method: paymentMethod.optional().default('cash'),
  notes: optionalText,
  branch_id: uuidSchema.optional()
});
export const purchaseReturnSchema = z.object({
  purchase_id: uuidSchema,
  items: z.array(z.object({ purchase_item_id: uuidSchema, quantity: qty })).min(1),
  notes: optionalText
});
export const supplierPaymentSchema = z.object({
  id: uuidSchema,
  supplier_id: uuidSchema,
  purchase_id: uuidSchema.nullish(),
  amount: z.coerce.number().finite().positive('Payment must be greater than zero'),
  method: paymentMethod,
  reference: optionalText,
  paid_at: isoish.optional(),
  notes: optionalText
});

// ---------- Expenses ----------
export const expenseCreateSchema = z.object({
  id: uuidSchema,
  expense_no: z.string().trim().min(2).max(60),
  category_id: uuidSchema,
  description: requiredText('Description', 300),
  amount: z.coerce.number().finite().positive('Amount must be greater than zero'),
  expense_date: isoish.optional(),
  payment_method: paymentMethod,
  responsible_user_id: uuidSchema,
  reference_no: optionalText,
  notes: optionalText,
  attachment_url: optionalText
});
export const expenseUpdateSchema = z.object({
  id: uuidSchema,
  category_id: uuidSchema.optional(),
  description: requiredText('Description', 300).optional(),
  amount: z.coerce.number().finite().positive('Amount must be greater than zero').optional(),
  expense_date: isoish.optional(),
  payment_method: paymentMethod.optional(),
  responsible_user_id: uuidSchema.optional(),
  reference_no: optionalText,
  notes: optionalText,
  attachment_url: optionalText
});
export const expenseReverseSchema = z.object({
  id: uuidSchema,
  reason: requiredText('Reversal reason', 300)
});

// ---------- Cashbook ----------
export const cashOpenSchema = z.object({
  id: uuidSchema,
  opening_balance: money.optional().default(0),
  notes: optionalText,
  branch_id: uuidSchema.optional()
});
export const cashCloseSchema = z.object({
  session_id: uuidSchema,
  actual_cash: money,
  notes: optionalText
});
export const cashEntrySchema = z.object({
  id: uuidSchema,
  type: z.enum(['withdrawal', 'deposit']),
  amount: z.coerce.number().finite().positive('Amount must be greater than zero'),
  description: requiredText('Description', 300),
  entry_date: isoish.optional(),
  branch_id: uuidSchema.optional()
});
export const cashApproveSchema = z.object({
  approval_id: uuidSchema,
  decision: z.literal('approved'),
  notes: optionalText
});

// ---------- Settings ----------
export const settingsUpdateSchema = z.object({
  values: z
    .object({
      business_name: z.string().trim().min(1).max(200),
      business_address: z.string().trim().max(300),
      business_phone: z.string().trim().max(60),
      business_email: z.string().trim().max(160),
      business_logo: z.string().max(2_500_000),
      tax_number: z.string().trim().max(80),
      currency: z.literal('UGX'),
      receipt_footer: z.string().max(500),
      receipt_show_tax: z.boolean(),
      receipt_show_logo: z.boolean(),
      receipt_paper: z.enum(['80mm', 'a4']),
      receipt_prefix: z.string().trim().min(1).max(10),
      tax_enabled: z.boolean(),
      tax_rate: z.coerce.number().min(0).max(100),
      tax_inclusive: z.boolean(),
      payment_methods: z.object({ cash: z.boolean(), mobile_money: z.boolean(), bank: z.boolean() }),
      product_units: z.array(z.string().trim().min(1).max(30)).min(1).max(50),
      low_stock_threshold: z.coerce.number().int().min(0).max(1_000_000),
      credit_default_days: z.coerce.number().int().min(1).max(365),
      allow_negative_stock: z.boolean(),
      backup_schedule: z.enum(['off', 'daily', 'weekly']),
      backup_hour: z.coerce.number().int().min(0).max(23),
      backup_retention_days: z.coerce.number().int().min(1).max(3650),
      backup_cloud_enabled: z.boolean(),
      sync_interval_seconds: z.coerce.number().int().min(5).max(3600)
    })
    .partial()
    .strict()
});

// ---------- Users / auth (REST) ----------
export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().min(3, 'Email is required'),
  password: z.string().min(1, 'Password is required')
});
export const userCreateSchema = z.object({
  name: requiredText('Full name', 160),
  email: emailSchema,
  phone: optionalText,
  role_id: uuidSchema,
  password: z.string().min(8, 'Password must be at least 8 characters').max(200),
  is_active: z.boolean().optional().default(true)
});
export const userUpdateSchema = z.object({
  name: requiredText('Full name', 160).optional(),
  phone: optionalText,
  role_id: uuidSchema.optional(),
  is_active: z.boolean().optional(),
  password: z.string().min(8, 'Password must be at least 8 characters').max(200).optional()
});
export const rolePermissionsSchema = z.object({
  permissions: z.array(z.string()).max(100)
});

// ---------- REST query helpers ----------
export const dateRangeSchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').optional()
});

export const syncPushSchema = z.object({
  device: z.object({
    id: z.string().min(4).max(100),
    name: z.string().trim().min(1).max(120).default('Unknown device'),
    platform: z.string().trim().max(120).optional()
  }),
  operations: z
    .array(
      z.object({
        id: uuidSchema,
        device_id: z.string().min(1),
        user_id: uuidSchema,
        type: z.string().min(1),
        payload: z.record(z.any()),
        created_at: z.string().min(1),
        base_version: z.number().int().optional(),
        force: z.boolean().optional()
      })
    )
    .max(100)
});

export const OP_SCHEMAS: Partial<Record<SyncOperationType, z.ZodTypeAny>> = {
  'category.create': categoryCreateSchema,
  'category.update': categoryUpdateSchema,
  'category.delete': deleteSchema,
  'subcategory.create': subcategoryCreateSchema,
  'subcategory.update': subcategoryUpdateSchema,
  'subcategory.delete': deleteSchema,
  'field.create': fieldDefinitionCreateSchema,
  'field.update': fieldDefinitionUpdateSchema,
  'field.delete': deleteSchema,
  'product.create': productCreateSchema,
  'product.update': productUpdateSchema,
  'product.archive': deleteSchema,
  'product.restore': deleteSchema,
  'customer.create': customerCreateSchema,
  'customer.update': customerUpdateSchema,
  'supplier.create': supplierCreateSchema,
  'supplier.update': supplierUpdateSchema,
  'stock.adjust': stockAdjustSchema,
  'stock.stocktake': stockStocktakeSchema,
  'sale.create': saleCreateSchema,
  'sale.refund': saleRefundSchema,
  'credit.request': creditRequestSchema,
  'credit.decide': creditDecideSchema,
  'credit.repay': creditRepaySchema,
  'purchase.create': purchaseCreateSchema,
  'purchase.return': purchaseReturnSchema,
  'supplier.payment': supplierPaymentSchema,
  'expense.create': expenseCreateSchema,
  'expense.update': expenseUpdateSchema,
  'expense.reverse': expenseReverseSchema,
  'cash.open': cashOpenSchema,
  'cash.close': cashCloseSchema,
  'cash.entry': cashEntrySchema,
  'cash.approve': cashApproveSchema,
  'settings.update': settingsUpdateSchema
};

export const PAYMENT_METHODS: PaymentMethod[] = ['cash', 'mobile_money', 'bank'];
export const TENDER_METHODS = ['cash', 'mobile_money', 'bank', 'credit'] as const;
