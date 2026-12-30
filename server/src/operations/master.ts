import { randomUUID } from 'node:crypto';
import { writeAudit } from '../audit';
import { one, type Queryable } from '../db';
import { conflict, failure } from '../errors';
import { getBranch, getDefaultBranchId } from '../settings';
import {
  applyStockChange,
  checkVersion,
  normalizeRow,
  nowIso,
  requirePerm,
  type OpContext,
  type OpHandler
} from './helpers';

const IMAGE_MAX_LENGTH = 2_500_000;

function checkImage(value: string | null | undefined) {
  if (value && value.length > IMAGE_MAX_LENGTH) {
    throw failure('IMAGE_TOO_LARGE', 'The image is too large. Use an image smaller than about 1.5 MB.');
  }
}

async function audit(ctx: OpContext, action: string, entityType: string, entityId: string, details: Record<string, unknown> = {}) {
  await writeAudit(ctx.q, {
    user_id: ctx.user.id,
    user_name: ctx.user.name,
    action,
    entity_type: entityType,
    entity_id: entityId,
    details,
    ip_address: ctx.ip ?? null,
    device_id: ctx.op.device_id
  });
}

// ------------------------------- Categories -------------------------------

export const categoryCreate: OpHandler = async (ctx) => {
  requirePerm(ctx, 'categories.manage');
  const p = ctx.op.payload;
  checkImage(p.image_url);
  const dup = await one(ctx.q, 'SELECT id FROM categories WHERE lower(name) = lower($1)', [p.name]);
  if (dup) throw failure('DUPLICATE_NAME', `A category named "${p.name}" already exists.`);
  const now = nowIso();
  await ctx.q.query(
    `INSERT INTO categories (id, name, description, image_url, is_active, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$6,1)`,
    [p.id, p.name, p.description ?? null, p.image_url ?? null, p.is_active !== false, now]
  );
  await audit(ctx, 'category.create', 'category', p.id, { name: p.name });
  return { id: p.id };
};

export const categoryUpdate: OpHandler = async (ctx) => {
  requirePerm(ctx, 'categories.manage');
  const p = ctx.op.payload;
  checkImage(p.image_url);
  const existing = await one(ctx.q, 'SELECT * FROM categories WHERE id = $1 FOR UPDATE', [p.id]);
  if (!existing) throw failure('NOT_FOUND', 'Category not found.');
  checkVersion(ctx, existing, normalizeRow(existing));
  const name = p.name ?? existing.name;
  const dup = await one(ctx.q, 'SELECT id FROM categories WHERE lower(name) = lower($1) AND id <> $2', [name, p.id]);
  if (dup) throw failure('DUPLICATE_NAME', `A category named "${name}" already exists.`);
  await ctx.q.query(
    `UPDATE categories SET name=$2, description=$3, image_url=$4, is_active=$5, updated_at=now(), version=version+1 WHERE id=$1`,
    [
      p.id,
      name,
      p.description !== undefined ? p.description : existing.description,
      p.image_url !== undefined ? p.image_url : existing.image_url,
      p.is_active !== undefined ? p.is_active : existing.is_active
    ]
  );
  await audit(ctx, 'category.update', 'category', p.id, { before: { name: existing.name, is_active: existing.is_active }, after: { name, is_active: p.is_active ?? existing.is_active } });
  return { id: p.id };
};

export const categoryDelete: OpHandler = async (ctx) => {
  requirePerm(ctx, 'categories.manage');
  const p = ctx.op.payload;
  const existing = await one(ctx.q, 'SELECT * FROM categories WHERE id = $1 FOR UPDATE', [p.id]);
  if (!existing) throw failure('NOT_FOUND', 'Category not found.');
  checkVersion(ctx, existing, normalizeRow(existing));
  // Soft deactivation keeps historical product records intact and can be reversed by an edit.
  await ctx.q.query('UPDATE categories SET is_active = FALSE, updated_at = now(), version = version + 1 WHERE id = $1', [p.id]);
  await ctx.q.query('UPDATE subcategories SET is_active = FALSE, updated_at = now(), version = version + 1 WHERE category_id = $1', [p.id]);
  await audit(ctx, 'category.delete', 'category', p.id, { name: existing.name, soft_delete: true });
  return { id: p.id, deactivated: true };
};

export const subcategoryCreate: OpHandler = async (ctx) => {
  requirePerm(ctx, 'categories.manage');
  const p = ctx.op.payload;
  const cat = await one(ctx.q, 'SELECT id FROM categories WHERE id = $1', [p.category_id]);
  if (!cat) throw failure('CATEGORY_NOT_FOUND', 'The selected category does not exist.');
  const dup = await one(ctx.q, 'SELECT id FROM subcategories WHERE category_id = $1 AND lower(name) = lower($2)', [p.category_id, p.name]);
  if (dup) throw failure('DUPLICATE_NAME', `This category already has a subcategory named "${p.name}".`);
  await ctx.q.query(
    `INSERT INTO subcategories (id, category_id, name, description, is_active, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,now(),now(),1)`,
    [p.id, p.category_id, p.name, p.description ?? null, p.is_active !== false]
  );
  await audit(ctx, 'subcategory.create', 'subcategory', p.id, { name: p.name, category_id: p.category_id });
  return { id: p.id };
};

export const subcategoryUpdate: OpHandler = async (ctx) => {
  requirePerm(ctx, 'categories.manage');
  const p = ctx.op.payload;
  const existing = await one(ctx.q, 'SELECT * FROM subcategories WHERE id = $1 FOR UPDATE', [p.id]);
  if (!existing) throw failure('NOT_FOUND', 'Subcategory not found.');
  checkVersion(ctx, existing, normalizeRow(existing));
  const name = p.name ?? existing.name;
  const categoryId = p.category_id ?? existing.category_id;
  if (categoryId !== existing.category_id) {
    const cat = await one(ctx.q, 'SELECT id FROM categories WHERE id = $1', [categoryId]);
    if (!cat) throw failure('CATEGORY_NOT_FOUND', 'The selected category does not exist.');
  }
  const dup = await one(ctx.q, 'SELECT id FROM subcategories WHERE category_id = $1 AND lower(name) = lower($2) AND id <> $3', [categoryId, name, p.id]);
  if (dup) throw failure('DUPLICATE_NAME', `This category already has a subcategory named "${name}".`);
  await ctx.q.query(
    `UPDATE subcategories SET category_id=$2, name=$3, description=$4, is_active=$5, updated_at=now(), version=version+1 WHERE id=$1`,
    [p.id, categoryId, name, p.description !== undefined ? p.description : existing.description, p.is_active !== undefined ? p.is_active : existing.is_active]
  );
  await audit(ctx, 'subcategory.update', 'subcategory', p.id, { name });
  return { id: p.id };
};

export const subcategoryDelete: OpHandler = async (ctx) => {
  requirePerm(ctx, 'categories.manage');
  const p = ctx.op.payload;
  const existing = await one(ctx.q, 'SELECT * FROM subcategories WHERE id = $1 FOR UPDATE', [p.id]);
  if (!existing) throw failure('NOT_FOUND', 'Subcategory not found.');
  checkVersion(ctx, existing, normalizeRow(existing));
  await ctx.q.query('UPDATE subcategories SET is_active = FALSE, updated_at = now(), version = version + 1 WHERE id = $1', [p.id]);
  await audit(ctx, 'subcategory.delete', 'subcategory', p.id, { name: existing.name, soft_delete: true });
  return { id: p.id, deactivated: true };
};

// ------------------------------ Custom fields ------------------------------

function slugifyKey(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
  return slug || `field_${randomUUID().slice(0, 8)}`;
}

export const fieldCreate: OpHandler = async (ctx) => {
  requirePerm(ctx, 'fields.manage');
  const p = ctx.op.payload;
  const key = (p.key && p.key.trim() ? p.key.trim() : slugifyKey(p.name)).toLowerCase().replace(/[^a-z0-9_]/g, '_');
  if (!/^[a-z][a-z0-9_]{1,60}$/.test(key)) throw failure('INVALID_FIELD_KEY', 'Field key must start with a letter and use only lowercase letters, numbers and underscores.');
  const dup = await one(ctx.q, 'SELECT id FROM product_field_definitions WHERE key = $1', [key]);
  if (dup) throw failure('DUPLICATE_NAME', 'A custom field with this key already exists.');
  if (p.applies_to_category_id) {
    const cat = await one(ctx.q, 'SELECT id FROM categories WHERE id = $1', [p.applies_to_category_id]);
    if (!cat) throw failure('CATEGORY_NOT_FOUND', 'The selected category does not exist.');
  }
  await ctx.q.query(
    `INSERT INTO product_field_definitions (id, name, key, data_type, options, applies_to_category_id, required, sort_order, is_active, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,now(),now())`,
    [p.id, p.name, key, p.data_type, JSON.stringify(p.options ?? []), p.applies_to_category_id ?? null, !!p.required, p.sort_order ?? 0, p.is_active !== false]
  );
  await audit(ctx, 'field.create', 'product_field', p.id, { name: p.name, key });
  return { id: p.id, key };
};

export const fieldUpdate: OpHandler = async (ctx) => {
  requirePerm(ctx, 'fields.manage');
  const p = ctx.op.payload;
  const existing = await one(ctx.q, 'SELECT * FROM product_field_definitions WHERE id = $1 FOR UPDATE', [p.id]);
  if (!existing) throw failure('NOT_FOUND', 'Custom field not found.');
  const name = p.name ?? existing.name;
  const dataType = p.data_type ?? existing.data_type;
  if (dataType !== 'select' && dataType !== existing.data_type) {
    // keep existing values readable; conversion is not automatic
  }
  const options = p.options !== undefined ? p.options : existing.options;
  await ctx.q.query(
    `UPDATE product_field_definitions SET name=$2, data_type=$3, options=$4::jsonb, applies_to_category_id=$5, required=$6, sort_order=$7, is_active=$8, updated_at=now() WHERE id=$1`,
    [
      p.id,
      name,
      dataType,
      JSON.stringify(options ?? []),
      p.applies_to_category_id !== undefined ? p.applies_to_category_id : existing.applies_to_category_id,
      p.required !== undefined ? p.required : existing.required,
      p.sort_order !== undefined ? p.sort_order : existing.sort_order,
      p.is_active !== undefined ? p.is_active : existing.is_active
    ]
  );
  await audit(ctx, 'field.update', 'product_field', p.id, { name });
  return { id: p.id };
};

export const fieldDelete: OpHandler = async (ctx) => {
  requirePerm(ctx, 'fields.manage');
  const p = ctx.op.payload;
  const existing = await one(ctx.q, 'SELECT * FROM product_field_definitions WHERE id = $1', [p.id]);
  if (!existing) throw failure('NOT_FOUND', 'Custom field not found.');
  await ctx.q.query('UPDATE product_field_definitions SET is_active = FALSE, updated_at = now() WHERE id = $1', [p.id]);
  await audit(ctx, 'field.delete', 'product_field', p.id, { name: existing.name, soft_delete: true });
  return { id: p.id };
};

// -------------------------------- Products --------------------------------

async function assertProductRefs(q: Queryable, p: { category_id?: string | null; subcategory_id?: string | null; supplier_id?: string | null }) {
  if (p.category_id) {
    const cat = await one(q, 'SELECT id FROM categories WHERE id = $1', [p.category_id]);
    if (!cat) throw failure('CATEGORY_NOT_FOUND', 'The selected category does not exist.');
  }
  if (p.subcategory_id) {
    const sub = await one<{ category_id: string }>(q, 'SELECT category_id FROM subcategories WHERE id = $1', [p.subcategory_id]);
    if (!sub) throw failure('SUBCATEGORY_NOT_FOUND', 'The selected subcategory does not exist.');
    if (p.category_id && sub.category_id !== p.category_id) {
      throw failure('SUBCATEGORY_MISMATCH', 'The selected subcategory does not belong to the selected category.');
    }
  }
  if (p.supplier_id) {
    const sup = await one(q, 'SELECT id FROM suppliers WHERE id = $1', [p.supplier_id]);
    if (!sup) throw failure('SUPPLIER_NOT_FOUND', 'The selected supplier does not exist.');
  }
}

async function replaceCustomFields(
  q: Queryable,
  productId: string,
  categoryId: string | null,
  values: Record<string, unknown>,
  enforceRequired: boolean
) {
  const defs = (
    await q.query<{ id: string; key: string; name: string; data_type: string; required: boolean; applies_to_category_id: string | null }>(
      'SELECT id, key, name, data_type, required, applies_to_category_id FROM product_field_definitions WHERE is_active = TRUE ORDER BY sort_order, name'
    )
  ).rows;
  const byKey = new Map(defs.map((d) => [d.key, d]));
  for (const key of Object.keys(values)) {
    if (!byKey.has(key)) throw failure('UNKNOWN_CUSTOM_FIELD', `Custom field "${key}" is not defined.`);
  }
  for (const def of defs) {
    const applies = !def.applies_to_category_id || def.applies_to_category_id === categoryId;
    const raw = values[def.key];
    const empty = raw === undefined || raw === null || raw === '';
    if (enforceRequired && applies && def.required && empty) {
      throw failure('REQUIRED_FIELD', `"${def.name}" is required for this product.`);
    }
  }
  await q.query('DELETE FROM product_custom_fields WHERE product_id = $1', [productId]);
  for (const [key, raw] of Object.entries(values)) {
    const def = byKey.get(key);
    if (!def || raw === undefined || raw === null || raw === '') continue;
    let stored: string;
    if (def.data_type === 'boolean') stored = raw === true || raw === 'true' || raw === '1' ? 'true' : 'false';
    else stored = String(raw).trim();
    if (stored.length > 2000) throw failure('FIELD_TOO_LONG', `Value for "${def.name}" is too long.`);
    await q.query(
      `INSERT INTO product_custom_fields (id, product_id, field_definition_id, value) VALUES ($1,$2,$3,$4)
       ON CONFLICT (product_id, field_definition_id) DO UPDATE SET value = EXCLUDED.value`,
      [randomUUID(), productId, def.id, stored]
    );
  }
}

async function syncMainProductImage(q: Queryable, productId: string, imageUrl: string | null | undefined) {
  if (imageUrl === undefined) return;
  await q.query('DELETE FROM product_images WHERE product_id = $1 AND sort_order = 0', [productId]);
  if (imageUrl) {
    await q.query(
      `INSERT INTO product_images (id, product_id, image_url, sort_order) VALUES ($1,$2,$3,0)`,
      [randomUUID(), productId, imageUrl]
    );
  }
}

async function assertUniqueProduct(q: Queryable, p: { product_code?: string | null; sku?: string | null; barcode?: string | null }, excludeId?: string) {
  if (p.product_code) {
    const dup = await one(q, 'SELECT id FROM products WHERE lower(product_code) = lower($1) AND id <> $2', [p.product_code, excludeId ?? '00000000-0000-0000-0000-000000000000']);
    if (dup) throw failure('DUPLICATE_CODE', `Product code "${p.product_code}" is already in use.`);
  }
  if (p.sku) {
    const dup = await one(q, 'SELECT id FROM products WHERE lower(sku) = lower($1) AND id <> $2', [p.sku, excludeId ?? '00000000-0000-0000-0000-000000000000']);
    if (dup) throw failure('DUPLICATE_SKU', `SKU "${p.sku}" is already in use.`);
  }
  if (p.barcode) {
    const dup = await one(q, 'SELECT id FROM products WHERE barcode = $1 AND id <> $2', [p.barcode, excludeId ?? '00000000-0000-0000-0000-000000000000']);
    if (dup) throw failure('DUPLICATE_BARCODE', `Barcode "${p.barcode}" is already in use.`);
  }
}

export const productCreate: OpHandler = async (ctx) => {
  requirePerm(ctx, 'products.manage');
  const p = ctx.op.payload;
  checkImage(p.image_url);
  await assertProductRefs(ctx.q, p);
  await assertUniqueProduct(ctx.q, p);
  const now = nowIso();
  const branchId = await getDefaultBranchId(ctx.q);
  await ctx.q.query(
    `INSERT INTO products (id, name, product_code, sku, barcode, category_id, subcategory_id, brand, model, description,
       purchase_price, selling_price, wholesale_price, min_stock_level, unit, supplier_id, image_url, warranty_period, status, created_at, updated_at, version)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$20,1)`,
    [
      p.id, p.name, p.product_code ?? null, p.sku ?? null, p.barcode ?? null, p.category_id ?? null, p.subcategory_id ?? null,
      p.brand ?? null, p.model ?? null, p.description ?? null, p.purchase_price ?? 0, p.selling_price, p.wholesale_price ?? 0,
      p.min_stock_level ?? 0, p.unit || 'Piece', p.supplier_id ?? null, p.image_url ?? null, p.warranty_period ?? null,
      p.status ?? 'active', now
    ]
  );
  await replaceCustomFields(ctx.q, p.id, p.category_id ?? null, p.custom_fields ?? {}, true);
  await syncMainProductImage(ctx.q, p.id, p.image_url ?? null);
  const openingStock = Number(p.initial_stock ?? 0);
  await ctx.q.query('INSERT INTO inventory (product_id, branch_id, quantity, avg_cost, updated_at) VALUES ($1,$2,0,$3,now())', [p.id, branchId, p.purchase_price ?? 0]);
  if (openingStock > 0) {
    await applyStockChange(ctx.q, {
      productId: p.id,
      branchId,
      quantity: openingStock,
      type: 'opening',
      unitCost: Number(p.purchase_price ?? 0),
      referenceType: 'product',
      referenceId: p.id,
      notes: 'Initial stock on product registration',
      userId: ctx.user.id,
      deviceId: ctx.op.device_id
    });
  }
  await audit(ctx, 'product.create', 'product', p.id, { name: p.name, selling_price: p.selling_price, initial_stock: openingStock });
  return { id: p.id };
};

export const productUpdate: OpHandler = async (ctx) => {
  requirePerm(ctx, 'products.manage');
  const p = ctx.op.payload;
  checkImage(p.image_url);
  const existing = await one<Record<string, any>>(ctx.q, 'SELECT * FROM products WHERE id = $1 FOR UPDATE', [p.id]);
  if (!existing) throw failure('NOT_FOUND', 'Product not found.');
  checkVersion(ctx, existing, normalizeRow(existing));
  const merged = {
    name: p.name ?? existing.name,
    product_code: p.product_code !== undefined ? p.product_code : existing.product_code,
    sku: p.sku !== undefined ? p.sku : existing.sku,
    barcode: p.barcode !== undefined ? p.barcode : existing.barcode,
    category_id: p.category_id !== undefined ? p.category_id : existing.category_id,
    subcategory_id: p.subcategory_id !== undefined ? p.subcategory_id : existing.subcategory_id,
    brand: p.brand !== undefined ? p.brand : existing.brand,
    model: p.model !== undefined ? p.model : existing.model,
    description: p.description !== undefined ? p.description : existing.description,
    purchase_price: p.purchase_price !== undefined ? Number(p.purchase_price) : Number(existing.purchase_price),
    selling_price: p.selling_price !== undefined ? Number(p.selling_price) : Number(existing.selling_price),
    wholesale_price: p.wholesale_price !== undefined ? Number(p.wholesale_price) : Number(existing.wholesale_price),
    min_stock_level: p.min_stock_level !== undefined ? Number(p.min_stock_level) : Number(existing.min_stock_level),
    unit: p.unit ?? existing.unit,
    supplier_id: p.supplier_id !== undefined ? p.supplier_id : existing.supplier_id,
    image_url: p.image_url !== undefined ? p.image_url : existing.image_url,
    warranty_period: p.warranty_period !== undefined ? p.warranty_period : existing.warranty_period,
    status: p.status ?? existing.status,
    version: Number(existing.version)
  };
  const priceChanged =
    Number(merged.selling_price) !== Number(existing.selling_price) ||
    Number(merged.wholesale_price) !== Number(existing.wholesale_price) ||
    Number(merged.purchase_price) !== Number(existing.purchase_price);
  if (priceChanged && Number(merged.selling_price) !== Number(existing.selling_price) && ctx.user.role_key !== 'owner' && !ctx.user.permissions.has('prices.change')) {
    throw failure('FORBIDDEN', 'You do not have permission to change selling prices.');
  }
  if (priceChanged && !ctx.user.permissions.has('prices.change') && ctx.user.role_key !== 'owner') {
    throw failure('FORBIDDEN', 'You do not have permission to change product prices.');
  }
  await assertProductRefs(ctx.q, merged);
  await assertUniqueProduct(ctx.q, merged, p.id);
  await ctx.q.query(
    `UPDATE products SET name=$2, product_code=$3, sku=$4, barcode=$5, category_id=$6, subcategory_id=$7, brand=$8, model=$9,
       description=$10, purchase_price=$11, selling_price=$12, wholesale_price=$13, min_stock_level=$14, unit=$15, supplier_id=$16,
       image_url=$17, warranty_period=$18, status=$19, updated_at=now(), version=version+1
     WHERE id=$1`,
    [
      p.id, merged.name, merged.product_code, merged.sku, merged.barcode, merged.category_id, merged.subcategory_id, merged.brand, merged.model,
      merged.description, merged.purchase_price, merged.selling_price, merged.wholesale_price, merged.min_stock_level, merged.unit, merged.supplier_id,
      merged.image_url, merged.warranty_period, merged.status
    ]
  );
  if (p.custom_fields !== undefined) {
    await replaceCustomFields(ctx.q, p.id, merged.category_id ?? null, p.custom_fields, false);
  }
  if (p.image_url !== undefined) await syncMainProductImage(ctx.q, p.id, merged.image_url);
  await audit(ctx, 'product.update', 'product', p.id, {
    name: merged.name,
    price_changes: priceChanged ? { purchase_price: merged.purchase_price, selling_price: merged.selling_price, wholesale_price: merged.wholesale_price } : undefined
  });
  return { id: p.id };
};

export const productArchive: OpHandler = async (ctx) => {
  requirePerm(ctx, 'products.manage');
  const p = ctx.op.payload;
  const existing = await one<Record<string, any>>(ctx.q, 'SELECT * FROM products WHERE id = $1 FOR UPDATE', [p.id]);
  if (!existing) throw failure('NOT_FOUND', 'Product not found.');
  checkVersion(ctx, existing, normalizeRow(existing));
  await ctx.q.query("UPDATE products SET status='archived', updated_at=now(), version=version+1 WHERE id=$1", [p.id]);
  await audit(ctx, 'product.archive', 'product', p.id, { name: existing.name });
  return { id: p.id };
};

export const productRestore: OpHandler = async (ctx) => {
  requirePerm(ctx, 'products.manage');
  const p = ctx.op.payload;
  const existing = await one<Record<string, any>>(ctx.q, 'SELECT * FROM products WHERE id = $1 FOR UPDATE', [p.id]);
  if (!existing) throw failure('NOT_FOUND', 'Product not found.');
  checkVersion(ctx, existing, normalizeRow(existing));
  await ctx.q.query("UPDATE products SET status='active', updated_at=now(), version=version+1 WHERE id=$1", [p.id]);
  await audit(ctx, 'product.restore', 'product', p.id, { name: existing.name });
  return { id: p.id };
};

// -------------------------- Customers and suppliers --------------------------

export const customerCreate: OpHandler = async (ctx) => {
  requirePerm(ctx, 'customers.manage');
  const p = ctx.op.payload;
  if (Number(p.credit_limit ?? 0) > 0) requirePerm(ctx, 'credit.approve');
  const dup = p.phone
    ? await one(ctx.q, 'SELECT id FROM customers WHERE phone = $1 AND lower(name) = lower($2)', [p.phone, p.name])
    : null;
  if (dup) throw failure('DUPLICATE_CUSTOMER', 'A customer with this name and phone number already exists.');
  await ctx.q.query(
    `INSERT INTO customers (id, name, phone, email, address, credit_limit, outstanding_balance, notes, is_active, created_at, updated_at, version)
     VALUES ($1,$2,$3,$4,$5,$6,0,$7,$8,now(),now(),1)`,
    [p.id, p.name, p.phone ?? null, p.email ?? null, p.address ?? null, p.credit_limit ?? 0, p.notes ?? null, p.is_active !== false]
  );
  await audit(ctx, 'customer.create', 'customer', p.id, { name: p.name });
  return { id: p.id };
};

export const customerUpdate: OpHandler = async (ctx) => {
  requirePerm(ctx, 'customers.manage');
  const p = ctx.op.payload;
  const existing = await one<Record<string, any>>(ctx.q, 'SELECT * FROM customers WHERE id = $1 FOR UPDATE', [p.id]);
  if (!existing) throw failure('NOT_FOUND', 'Customer not found.');
  checkVersion(ctx, existing, normalizeRow(existing));
  const creditLimit = p.credit_limit !== undefined ? Number(p.credit_limit) : Number(existing.credit_limit);
  if (Math.abs(creditLimit - Number(existing.credit_limit)) > 0.005) {
    requirePerm(ctx, 'credit.approve');
  }
  await ctx.q.query(
    `UPDATE customers SET name=$2, phone=$3, email=$4, address=$5, credit_limit=$6, notes=$7, is_active=$8, updated_at=now(), version=version+1 WHERE id=$1`,
    [
      p.id, p.name ?? existing.name, p.phone !== undefined ? p.phone : existing.phone, p.email !== undefined ? p.email : existing.email,
      p.address !== undefined ? p.address : existing.address, creditLimit, p.notes !== undefined ? p.notes : existing.notes,
      p.is_active !== undefined ? p.is_active : existing.is_active
    ]
  );
  await audit(ctx, 'customer.update', 'customer', p.id, {
    before: { name: existing.name, credit_limit: Number(existing.credit_limit) },
    after: { name: p.name ?? existing.name, credit_limit: creditLimit }
  });
  return { id: p.id };
};

export const supplierCreate: OpHandler = async (ctx) => {
  requirePerm(ctx, 'suppliers.manage');
  const p = ctx.op.payload;
  const dup = await one(ctx.q, 'SELECT id FROM suppliers WHERE lower(name) = lower($1)', [p.name]);
  if (dup) throw failure('DUPLICATE_NAME', `A supplier named "${p.name}" already exists.`);
  await ctx.q.query(
    `INSERT INTO suppliers (id, name, contact_person, phone, email, address, notes, balance, is_active, created_at, updated_at, version)
     VALUES ($1,$2,$3,$4,$5,$6,$7,0,$8,now(),now(),1)`,
    [p.id, p.name, p.contact_person ?? null, p.phone ?? null, p.email ?? null, p.address ?? null, p.notes ?? null, p.is_active !== false]
  );
  await audit(ctx, 'supplier.create', 'supplier', p.id, { name: p.name });
  return { id: p.id };
};

export const supplierUpdate: OpHandler = async (ctx) => {
  requirePerm(ctx, 'suppliers.manage');
  const p = ctx.op.payload;
  const existing = await one<Record<string, any>>(ctx.q, 'SELECT * FROM suppliers WHERE id = $1 FOR UPDATE', [p.id]);
  if (!existing) throw failure('NOT_FOUND', 'Supplier not found.');
  checkVersion(ctx, existing, normalizeRow(existing));
  const name = p.name ?? existing.name;
  const dup = await one(ctx.q, 'SELECT id FROM suppliers WHERE lower(name) = lower($1) AND id <> $2', [name, p.id]);
  if (dup) throw failure('DUPLICATE_NAME', `A supplier named "${name}" already exists.`);
  await ctx.q.query(
    `UPDATE suppliers SET name=$2, contact_person=$3, phone=$4, email=$5, address=$6, notes=$7, is_active=$8, updated_at=now(), version=version+1 WHERE id=$1`,
    [
      p.id, name, p.contact_person !== undefined ? p.contact_person : existing.contact_person, p.phone !== undefined ? p.phone : existing.phone,
      p.email !== undefined ? p.email : existing.email, p.address !== undefined ? p.address : existing.address,
      p.notes !== undefined ? p.notes : existing.notes, p.is_active !== undefined ? p.is_active : existing.is_active
    ]
  );
  await audit(ctx, 'supplier.update', 'supplier', p.id, { name });
  return { id: p.id };
};

// --------------------------------- Stock ---------------------------------

export const stockAdjust: OpHandler = async (ctx) => {
  requirePerm(ctx, 'inventory.manage');
  const p = ctx.op.payload;
  const branchId = p.branch_id ?? (await getDefaultBranchId(ctx.q));
  if (p.branch_id && !(await getBranch(ctx.q, p.branch_id))) throw failure('BRANCH_NOT_FOUND', 'Branch not found.');
  const product = await one<{ id: string; name: string; status: string }>(ctx.q, 'SELECT id, name, status FROM products WHERE id = $1', [p.product_id]);
  if (!product) throw failure('PRODUCT_NOT_FOUND', 'Product not found.');
  const type = p.reason_type === 'opening' ? 'opening' : p.reason_type;
  if (type === 'damage' && Number(p.quantity_change) > 0) throw failure('INVALID_ADJUSTMENT', 'Damaged goods must reduce stock.');
  const result = await applyStockChange(ctx.q, {
    movementId: ctx.op.id,
    productId: p.product_id,
    branchId,
    quantity: Number(p.quantity_change),
    type,
    unitCost: 0,
    referenceType: 'stock_adjustment',
    referenceId: ctx.op.id,
    notes: p.notes ?? null,
    userId: ctx.user.id,
    deviceId: ctx.op.device_id,
    createdAt: ctx.op.created_at
  });
  await audit(ctx, 'stock.adjust', 'product', p.product_id, {
    product: product.name, quantity_change: Number(p.quantity_change), reason: p.reason_type, notes: p.notes ?? null,
    before: result.quantityBefore, after: result.quantityAfter
  });
  return { id: ctx.op.id, product_id: p.product_id, quantity_before: result.quantityBefore, quantity_after: result.quantityAfter };
};

export const stockStocktake: OpHandler = async (ctx) => {
  requirePerm(ctx, 'inventory.manage');
  const p = ctx.op.payload;
  const branchId = p.branch_id ?? (await getDefaultBranchId(ctx.q));
  const product = await one<{ id: string; name: string }>(ctx.q, 'SELECT id, name FROM products WHERE id = $1', [p.product_id]);
  if (!product) throw failure('PRODUCT_NOT_FOUND', 'Product not found.');
  const inv = await one<{ quantity: number }>(ctx.q, 'SELECT quantity FROM inventory WHERE product_id = $1 AND branch_id = $2', [p.product_id, branchId]);
  const current = Number(inv?.quantity ?? 0);
  const diff = Math.round((Number(p.counted_quantity) - current) * 1000) / 1000;
  if (Math.abs(diff) < 0.0001) {
    return { id: ctx.op.id, product_id: p.product_id, quantity_before: current, quantity_after: current, changed: false };
  }
  const result = await applyStockChange(ctx.q, {
    movementId: ctx.op.id,
    productId: p.product_id,
    branchId,
    quantity: diff,
    type: 'stocktake',
    referenceType: 'stocktake',
    referenceId: ctx.op.id,
    notes: p.notes ?? `Physical count: ${p.counted_quantity}`,
    userId: ctx.user.id,
    deviceId: ctx.op.device_id,
    createdAt: ctx.op.created_at
  });
  await audit(ctx, 'stock.stocktake', 'product', p.product_id, {
    product: product.name, counted: Number(p.counted_quantity), difference: diff, before: result.quantityBefore, after: result.quantityAfter
  });
  return { id: ctx.op.id, product_id: p.product_id, quantity_before: result.quantityBefore, quantity_after: result.quantityAfter, changed: true };
};
