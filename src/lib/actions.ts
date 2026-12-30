import {
  calculateTotals,
  round2,
  salePaymentStatus,
  taxSettingsFromApp
} from '../../shared/calc';
import type {
  AppUser,
  CashbookEntry,
  Category,
  CreditSale,
  Customer,
  Expense,
  PaymentMethod,
  Product,
  Purchase,
  Sale,
  SaleItem,
  StockMovement,
  Subcategory,
  Supplier,
  SyncOperationType,
  SyncQueueItem
} from '../../shared/types';
import { loadSession } from './authStore';
import {
  SNAPSHOT_KEY,
  bumpMutationSeq,
  db,
  findUser,
  getDevice,
  getMutationSeq,
  inventoryFor,
  makeDocNo,
  newId,
  nowIso,
  openSessionFor,
  requestSyncSoon,
  type LocalSnapshot
} from './db';

interface QueueOptions {
  opId?: string;
  base_version?: number;
  force?: boolean;
}

interface OpCtx {
  opId: string;
  user: AppUser;
  now: string;
  deviceId: string;
}

type Optimistic = (snap: LocalSnapshot, ctx: OpCtx) => void;

/**
 * Apply a change to the local snapshot optimistically and append it to the durable outbox,
 * all in one IndexedDB transaction. The network sync then pushes it to the server.
 */
export async function queueOperation(type: SyncOperationType, payload: Record<string, any>, optimistic?: Optimistic, options?: QueueOptions): Promise<string> {
  const session = loadSession();
  if (!session?.user) throw new Error('Please sign in to continue.');
  const opId = options?.opId ?? newId();
  const device = getDevice();
  const now = nowIso();
  await db.transaction('rw', db.cache, db.outbox, async () => {
    const row = await db.cache.get(SNAPSHOT_KEY);
    if (!row?.value) throw new Error('Local data is not ready yet. Connect to the internet once and wait for the first sync.');
    const snap = row.value as LocalSnapshot;
    const ctx: OpCtx = { opId, user: session.user, now, deviceId: device.id };
    if (optimistic) optimistic(snap, ctx);
    const seq = getMutationSeq() + 1;
    bumpMutationSeq();
    const item: SyncQueueItem = {
      id: opId,
      device_id: device.id,
      user_id: session.user.id,
      type,
      payload,
      created_at: now,
      ...(options?.base_version !== undefined ? { base_version: options.base_version } : {}),
      ...(options?.force ? { force: true } : {}),
      client_seq: seq,
      sync_status: 'pending'
    };
    await db.cache.put({ key: SNAPSHOT_KEY, value: snap });
    await db.outbox.put(item);
  });
  requestSyncSoon();
  return opId;
}

// --------------------------------- Helpers ---------------------------------

function fail(message: string): never {
  throw new Error(message);
}

interface LocalLine {
  product_id: string;
  quantity: number;
  unit_price: number;
  price_override?: boolean;
}

function prepareLocalSale(snap: LocalSnapshot, items: LocalLine[], discount: number, requireSessionUserId: string, branchId?: string, checkPrice = true) {
  const session = openSessionFor(snap, requireSessionUserId, branchId || snap.default_branch_id);
  if (!session) fail('Open a cash session before selling. Use "Open cash session" on this screen.');
  const lines: Array<{ product: Product; invQty: number; avgCost: number; quantity: number; unit_price: number; line_total: number; price_override: boolean }> = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.product_id)) fail('Each product can only appear once in the sale.');
    seen.add(item.product_id);
    const product = snap.products.find((p) => p.id === item.product_id);
    if (!product) fail('A product in the cart no longer exists.');
    if (product.status !== 'active') fail(`${product.name} is archived and cannot be sold.`);
    const inv = inventoryFor(snap, product.id);
    const invQty = Number(inv?.quantity ?? product.quantity ?? 0);
    const avgCost = Number(inv?.avg_cost ?? product.avg_cost ?? product.purchase_price ?? 0);
    const override = !!item.price_override;
    if (checkPrice && !override && Math.abs(Number(item.unit_price) - Number(product.selling_price)) > 0.005) {
      fail(`The price of ${product.name} changed. Remove it from the cart and add it again at the new price.`);
    }
    lines.push({
      product,
      invQty,
      avgCost,
      quantity: Number(item.quantity),
      unit_price: round2(Number(item.unit_price)),
      line_total: round2(Number(item.unit_price) * Number(item.quantity)),
      price_override: override
    });
  }
  const totals = calculateTotals(lines, discount, taxSettingsFromApp(snap.settings));
  return { session: session!, lines, totals };
}

function addMovement(
  snap: LocalSnapshot,
  ctx: OpCtx,
  productId: string,
  quantity: number,
  type: StockMovement['type'],
  opts: { id?: string; unitCost?: number; refType?: string | null; refId?: string | null; notes?: string | null; newAvgCost?: number; allowNegative?: boolean } = {}
): void {
  const product = snap.products.find((p) => p.id === productId);
  let inv = snap.inventory.find((i) => i.product_id === productId);
  const before = Number(inv?.quantity ?? product?.quantity ?? 0);
  const after = before + quantity;
  if (after < -0.0001 && !(opts.allowNegative ?? snap.settings.allow_negative_stock)) {
    fail(`Not enough stock for ${product?.name ?? 'this product'}. Available: ${before}, needed: ${Math.abs(quantity)}.`);
  }
  const avgCost = opts.newAvgCost !== undefined ? round2(opts.newAvgCost) : Number(inv?.avg_cost ?? product?.avg_cost ?? product?.purchase_price ?? 0);
  if (!inv) {
    inv = { product_id: productId, branch_id: snap.default_branch_id, quantity: 0, avg_cost: avgCost, updated_at: ctx.now };
    snap.inventory.push(inv);
  }
  inv.quantity = Math.round(after * 1000) / 1000;
  inv.avg_cost = avgCost;
  inv.updated_at = ctx.now;
  if (product) {
    product.quantity = inv.quantity;
    product.avg_cost = inv.avg_cost;
  }
  if (Math.abs(quantity) > 0.00001) {
    const movement: StockMovement = {
      id: opts.id ?? newId(),
      product_id: productId,
      branch_id: snap.default_branch_id,
      type,
      quantity,
      unit_cost: round2(opts.unitCost ?? avgCost),
      reference_type: opts.refType ?? null,
      reference_id: opts.refId ?? null,
      notes: opts.notes ?? null,
      user_id: ctx.user.id,
      device_id: ctx.deviceId,
      created_at: ctx.now
    };
    snap.stock_movements.unshift(movement);
  }
}

function addCashbook(
  snap: LocalSnapshot,
  ctx: OpCtx,
  input: {
    id?: string;
    sessionId: string;
    type: CashbookEntry['type'];
    channel: CashbookEntry['channel'];
    amount: number;
    description: string;
    refType?: string | null;
    refId?: string | null;
    userId?: string;
    entryDate?: string;
  }
): CashbookEntry {
  const entry: CashbookEntry = {
    id: input.id ?? newId(),
    branch_id: snap.default_branch_id,
    session_id: input.sessionId,
    entry_date: input.entryDate ?? ctx.now,
    type: input.type,
    channel: input.channel,
    amount: round2(input.amount),
    reference_type: input.refType ?? null,
    reference_id: input.refId ?? null,
    description: input.description,
    user_id: input.userId ?? ctx.user.id,
    device_id: ctx.deviceId,
    created_at: ctx.now
  };
  snap.cashbook.unshift(entry);
  return entry;
}

/** Find an open session for the cashier, or open a zero-balance one (mirrors the server's getOrOpenCashSession). */
function ensureSessionFor(snap: LocalSnapshot, ctx: OpCtx, userId: string, branchId?: string | null) {
  const branch = branchId || snap.default_branch_id;
  const existing = snap.cash_sessions.find((s) => s.status === 'open' && s.user_id === userId && (!branch || s.branch_id === branch));
  if (existing) return existing;
  const id = newId();
  const session: LocalSnapshot['cash_sessions'][number] = {
    id,
    branch_id: branch,
    user_id: userId,
    user_name: userId === ctx.user.id ? ctx.user.name : snap.users.find((u) => u.id === userId)?.name ?? 'Staff',
    opened_at: ctx.now,
    opening_balance: 0,
    closed_at: null,
    status: 'open',
    closing_expected: null,
    closing_actual: null,
    variance: null,
    notes: 'Automatically opened for a cash movement',
    created_by: userId,
    created_at: ctx.now,
    updated_at: ctx.now
  };
  snap.cash_sessions.unshift(session);
  addCashbook(snap, ctx, { sessionId: id, type: 'opening', channel: 'cash', amount: 0, description: 'Opening cash balance (automatic)', refType: 'cash_session', refId: id, userId, entryDate: ctx.now });
  return session;
}

function upsertApproval(snap: LocalSnapshot, approval: LocalSnapshot['approvals'][number]): void {
  const idx = snap.approvals.findIndex((a) => a.id === approval.id);
  if (idx >= 0) snap.approvals[idx] = approval;
  else snap.approvals.unshift(approval);
}

function sortCreditAllocations(open: CreditSale[]): CreditSale[] {
  return [...open].sort((a, b) => {
    const ad = a.due_date ? new Date(a.due_date).getTime() : Number.MAX_SAFE_INTEGER;
    const bd = b.due_date ? new Date(b.due_date).getTime() : Number.MAX_SAFE_INTEGER;
    if (ad !== bd) return ad - bd;
    return a.created_at.localeCompare(b.created_at);
  });
}

// ------------------------------ Master data actions ------------------------------

export async function createCategoryAction(input: { name: string; description?: string | null; image_url?: string | null }): Promise<string> {
  const id = newId();
  const payload = { id, name: input.name.trim(), description: input.description?.trim() || null, image_url: input.image_url || null, is_active: true };
  await queueOperation('category.create', payload, (snap, ctx) => {
    const cat: Category = { ...payload, created_at: ctx.now, updated_at: ctx.now, version: 1 };
    snap.categories.push(cat);
    snap.categories.sort((a, b) => a.name.localeCompare(b.name));
  });
  return id;
}

export async function updateCategoryAction(cat: Category, changes: Partial<Pick<Category, 'name' | 'description' | 'image_url' | 'is_active'>>): Promise<void> {
  const payload = { id: cat.id, ...changes };
  await queueOperation('category.update', payload, (snap, ctx) => {
    const c = snap.categories.find((x) => x.id === cat.id);
    if (!c) return;
    Object.assign(c, changes);
    c.updated_at = ctx.now;
    c.version = (c.version || 1) + 1;
    snap.categories.sort((a, b) => a.name.localeCompare(b.name));
  }, { base_version: cat.version });
}

export async function deleteCategoryAction(cat: Category): Promise<void> {
  await queueOperation('category.delete', { id: cat.id }, (snap, ctx) => {
    const c = snap.categories.find((x) => x.id === cat.id);
    if (c) {
      c.is_active = false;
      c.updated_at = ctx.now;
      c.version = (c.version || 1) + 1;
    }
    for (const s of snap.subcategories.filter((x) => x.category_id === cat.id)) {
      s.is_active = false;
      s.version = (s.version || 1) + 1;
    }
  }, { base_version: cat.version });
}

export async function createSubcategoryAction(input: { category_id: string; name: string; description?: string | null }): Promise<string> {
  const id = newId();
  const payload = { id, category_id: input.category_id, name: input.name.trim(), description: input.description?.trim() || null, is_active: true };
  await queueOperation('subcategory.create', payload, (snap, ctx) => {
    const sub: Subcategory = { ...payload, created_at: ctx.now, updated_at: ctx.now, version: 1 };
    snap.subcategories.push(sub);
    snap.subcategories.sort((a, b) => a.name.localeCompare(b.name));
  });
  return id;
}

export async function updateSubcategoryAction(sub: Subcategory, changes: Partial<Pick<Subcategory, 'category_id' | 'name' | 'description' | 'is_active'>>): Promise<void> {
  await queueOperation('subcategory.update', { id: sub.id, ...changes }, (snap, ctx) => {
    const s = snap.subcategories.find((x) => x.id === sub.id);
    if (!s) return;
    Object.assign(s, changes);
    s.updated_at = ctx.now;
    s.version = (s.version || 1) + 1;
  }, { base_version: sub.version });
}

export async function deleteSubcategoryAction(sub: Subcategory): Promise<void> {
  await queueOperation('subcategory.delete', { id: sub.id }, (snap, ctx) => {
    const s = snap.subcategories.find((x) => x.id === sub.id);
    if (s) {
      s.is_active = false;
      s.updated_at = ctx.now;
      s.version = (s.version || 1) + 1;
    }
  }, { base_version: sub.version });
}

export async function createFieldDefAction(input: { name: string; key?: string; data_type: 'text' | 'number' | 'select' | 'boolean'; options?: string[]; applies_to_category_id?: string | null; required?: boolean; sort_order?: number }): Promise<string> {
  const id = newId();
  const payload = {
    id,
    name: input.name.trim(),
    ...(input.key ? { key: input.key } : {}),
    data_type: input.data_type,
    options: input.options ?? [],
    applies_to_category_id: input.applies_to_category_id || null,
    required: !!input.required,
    sort_order: input.sort_order ?? 0,
    is_active: true
  };
  await queueOperation('field.create', payload, (snap, ctx) => {
    const key = (input.key || input.name).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || `field_${id.slice(0, 8)}`;
    snap.field_definitions.push({ ...payload, key, created_at: ctx.now, updated_at: ctx.now });
    snap.field_definitions.sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
  });
  return id;
}

export async function updateFieldDefAction(field: LocalSnapshot['field_definitions'][number], changes: Record<string, any>): Promise<void> {
  await queueOperation('field.update', { id: field.id, ...changes }, (snap, ctx) => {
    const f = snap.field_definitions.find((x) => x.id === field.id);
    if (f) {
      Object.assign(f, changes);
      f.updated_at = ctx.now;
    }
  });
}

export async function deleteFieldDefAction(field: LocalSnapshot['field_definitions'][number]): Promise<void> {
  await queueOperation('field.delete', { id: field.id }, (snap, ctx) => {
    const f = snap.field_definitions.find((x) => x.id === field.id);
    if (f) {
      f.is_active = false;
      f.updated_at = ctx.now;
    }
  });
}

export async function createProductAction(input: Record<string, any>): Promise<string> {
  const id = newId();
  const payload: Record<string, any> = {
    id,
    name: input.name.trim(),
    product_code: input.product_code || null,
    sku: input.sku || null,
    barcode: input.barcode || null,
    category_id: input.category_id || null,
    subcategory_id: input.subcategory_id || null,
    brand: input.brand || null,
    model: input.model || null,
    description: input.description || null,
    purchase_price: Number(input.purchase_price) || 0,
    selling_price: Number(input.selling_price),
    wholesale_price: Number(input.wholesale_price) || 0,
    min_stock_level: Number(input.min_stock_level) || 0,
    unit: input.unit || 'Piece',
    supplier_id: input.supplier_id || null,
    image_url: input.image_url || null,
    warranty_period: input.warranty_period || null,
    status: input.status === 'archived' ? 'archived' : 'active',
    custom_fields: input.custom_fields ?? {},
    initial_stock: Number(input.initial_stock) || 0
  };
  await queueOperation('product.create', payload, (snap, ctx) => {
    const product: Product = {
      ...payload,
      quantity: payload.initial_stock,
      avg_cost: payload.purchase_price,
      created_at: ctx.now,
      updated_at: ctx.now,
      version: 1
    } as Product;
    snap.products.push(product);
    snap.products.sort((a, b) => a.name.localeCompare(b.name));
    snap.inventory.push({ product_id: id, branch_id: snap.default_branch_id, quantity: payload.initial_stock, avg_cost: payload.purchase_price, updated_at: ctx.now });
    if (payload.initial_stock > 0) {
      addMovement(snap, ctx, id, payload.initial_stock, 'opening', { unitCost: payload.purchase_price, refType: 'product', refId: id, notes: 'Initial stock on product registration', newAvgCost: payload.purchase_price });
    }
    // Mirror custom field rows for local completeness.
    for (const [key, value] of Object.entries(payload.custom_fields ?? {})) {
      const def = snap.field_definitions.find((d) => d.key === key);
      if (def && value !== null && value !== undefined && value !== '') {
        snap.product_custom_fields.push({ id: newId(), product_id: id, field_definition_id: def.id, value: String(value) });
      }
    }
    if (payload.image_url) {
      snap.product_images.push({ id: newId(), product_id: id, image_url: payload.image_url, sort_order: 0, created_at: ctx.now });
    }
  });
  return id;
}

export async function updateProductAction(product: Product, changes: Record<string, any>, opts?: { force?: boolean }): Promise<void> {
  const payload = { id: product.id, ...changes };
  await queueOperation('product.update', payload, (snap, ctx) => {
    const p = snap.products.find((x) => x.id === product.id);
    if (!p) return;
    Object.assign(p, changes);
    p.updated_at = ctx.now;
    p.version = (p.version || 1) + 1;
    snap.products.sort((a, b) => a.name.localeCompare(b.name));
  }, { base_version: product.version, force: opts?.force });
}

export async function archiveProductAction(product: Product): Promise<void> {
  await queueOperation('product.archive', { id: product.id }, (snap, ctx) => {
    const p = snap.products.find((x) => x.id === product.id);
    if (p) {
      p.status = 'archived';
      p.updated_at = ctx.now;
      p.version = (p.version || 1) + 1;
    }
  }, { base_version: product.version });
}

export async function restoreProductAction(product: Product): Promise<void> {
  await queueOperation('product.restore', { id: product.id }, (snap, ctx) => {
    const p = snap.products.find((x) => x.id === product.id);
    if (p) {
      p.status = 'active';
      p.updated_at = ctx.now;
      p.version = (p.version || 1) + 1;
    }
  }, { base_version: product.version });
}

export async function createCustomerAction(input: { name: string; phone?: string | null; email?: string | null; address?: string | null; credit_limit?: number; notes?: string | null }): Promise<string> {
  const id = newId();
  const payload = { id, name: input.name.trim(), phone: input.phone || null, email: input.email || null, address: input.address || null, credit_limit: Number(input.credit_limit) || 0, notes: input.notes || null, is_active: true };
  await queueOperation('customer.create', payload, (snap, ctx) => {
    const c: Customer = { ...payload, outstanding_balance: 0, created_at: ctx.now, updated_at: ctx.now, version: 1 };
    snap.customers.push(c);
    snap.customers.sort((a, b) => a.name.localeCompare(b.name));
  });
  return id;
}

export async function updateCustomerAction(customer: Customer, changes: Record<string, any>): Promise<void> {
  await queueOperation('customer.update', { id: customer.id, ...changes }, (snap, ctx) => {
    const c = snap.customers.find((x) => x.id === customer.id);
    if (!c) return;
    Object.assign(c, changes);
    c.updated_at = ctx.now;
    c.version = (c.version || 1) + 1;
  }, { base_version: customer.version });
}

export async function createSupplierAction(input: { name: string; contact_person?: string | null; phone?: string | null; email?: string | null; address?: string | null; notes?: string | null }): Promise<string> {
  const id = newId();
  const payload = { id, name: input.name.trim(), contact_person: input.contact_person || null, phone: input.phone || null, email: input.email || null, address: input.address || null, notes: input.notes || null, is_active: true };
  await queueOperation('supplier.create', payload, (snap, ctx) => {
    const s: Supplier = { ...payload, balance: 0, created_at: ctx.now, updated_at: ctx.now, version: 1 };
    snap.suppliers.push(s);
    snap.suppliers.sort((a, b) => a.name.localeCompare(b.name));
  });
  return id;
}

export async function updateSupplierAction(supplier: Supplier, changes: Record<string, any>): Promise<void> {
  await queueOperation('supplier.update', { id: supplier.id, ...changes }, (snap, ctx) => {
    const s = snap.suppliers.find((x) => x.id === supplier.id);
    if (!s) return;
    Object.assign(s, changes);
    s.updated_at = ctx.now;
    s.version = (s.version || 1) + 1;
  }, { base_version: supplier.version });
}

// --------------------------------- Stock ---------------------------------

export async function adjustStockAction(product: Product, quantityChange: number, reasonType: 'adjustment' | 'damage' | 'customer_return', notes: string): Promise<void> {
  if (!Number.isFinite(quantityChange) || quantityChange === 0) fail('Enter a quantity that is not zero.');
  if (reasonType === 'damage' && quantityChange > 0) fail('Damaged goods must reduce stock.');
  const payload = { product_id: product.id, quantity_change: quantityChange, reason_type: reasonType, notes: notes.trim() || null };
  await queueOperation('stock.adjust', payload, (snap, ctx) => {
    addMovement(snap, ctx, product.id, quantityChange, reasonType, { id: ctx.opId, refType: 'stock_adjustment', refId: ctx.opId, notes: payload.notes });
  });
}

export async function stocktakeAction(product: Product, counted: number, notes: string): Promise<boolean> {
  if (!Number.isFinite(counted) || counted < 0) fail('Counted quantity must be zero or more.');
  const payload = { product_id: product.id, counted_quantity: counted, notes: notes.trim() || null };
  let changed = false;
  await queueOperation('stock.stocktake', payload, (snap, ctx) => {
    const current = Number(snap.inventory.find((i) => i.product_id === product.id)?.quantity ?? product.quantity ?? 0);
    const diff = Math.round((counted - current) * 1000) / 1000;
    if (Math.abs(diff) < 0.0001) return;
    changed = true;
    addMovement(snap, ctx, product.id, diff, 'stocktake', { id: ctx.opId, refType: 'stocktake', refId: ctx.opId, notes: payload.notes ?? `Physical count: ${counted}` });
  });
  return changed;
}

// ---------------------------------- Sales ----------------------------------

export interface CartLineInput {
  product_id: string;
  quantity: number;
  unit_price: number;
  price_override?: boolean;
}

export interface PaymentInput {
  method: PaymentMethod;
  amount: number;
  reference?: string | null;
}

export async function completeSaleAction(input: {
  customerId?: string | null;
  items: CartLineInput[];
  discount: number;
  payments: PaymentInput[];
  notes?: string | null;
}): Promise<{ sale: Sale; total: number; receiptNo: string; payments: PaymentInput[] }> {
  const session = loadSession();
  if (!session?.user) fail('Please sign in to continue.');
  const user = session.user;
  const row = await db.cache.get(SNAPSHOT_KEY);
  const preview = row?.value as LocalSnapshot | undefined;
  if (!preview) fail('Local data is not ready yet.');
  const prepared = prepareLocalSale(preview, input.items, input.discount, user.id);
  const applied = input.payments.map((p) => ({ method: p.method, amount: round2(Number(p.amount)), reference: p.reference || null })).filter((p) => p.amount > 0.0001);
  const paid = round2(applied.reduce((s, p) => s + p.amount, 0));
  if (Math.abs(paid - prepared.totals.total) > 0.015) fail(`Payments (UGX ${paid.toLocaleString()}) must equal the total payable (UGX ${prepared.totals.total.toLocaleString()}).`);
  if (prepared.totals.total > 0 && applied.length === 0) fail('Enter at least one payment.');
  for (const p of prepared.lines) {
    if (p.quantity > p.invQty + 0.0001 && !preview.settings.allow_negative_stock) fail(`Not enough stock for ${p.product.name}. Available: ${p.invQty}.`);
  }
  const saleId = newId();
  const receiptNo = makeDocNo(preview.settings.receipt_prefix || 'OJ', 'sale');
  const soldAt = nowIso();
  const customer = input.customerId ? preview.customers.find((c) => c.id === input.customerId) : undefined;
  const payload = {
    id: saleId,
    receipt_no: receiptNo,
    customer_id: input.customerId || null,
    items: prepared.lines.map((l) => ({ product_id: l.product.id, quantity: l.quantity, unit_price: l.unit_price, price_override: l.price_override })),
    discount: prepared.totals.discount,
    payments: applied,
    notes: input.notes?.trim() || null,
    sold_at: soldAt
  };
  let createdSale!: Sale;
  await queueOperation('sale.create', payload, (snap, ctx) => {
    const { session: openSession, lines, totals } = prepareLocalSale(snap, input.items, input.discount, ctx.user.id);
    createdSale = {
      id: saleId,
      receipt_no: receiptNo,
      branch_id: openSession.branch_id,
      customer_id: input.customerId || null,
      customer_name: customer?.name ?? null,
      cashier_id: ctx.user.id,
      cashier_name: ctx.user.name,
      device_id: ctx.deviceId,
      status: 'completed',
      subtotal: totals.subtotal,
      discount: totals.discount,
      tax_amount: totals.tax_amount,
      total: totals.total,
      amount_paid: totals.total,
      credit_amount: 0,
      payment_status: 'paid',
      sold_at: soldAt,
      completed_at: ctx.now,
      due_date: null,
      credit_approved_by: null,
      pending_payments: [],
      notes: payload.notes,
      created_at: ctx.now,
      updated_at: ctx.now,
      version: 1,
      sync_status: 'pending'
    };
    snap.sales.unshift(createdSale);
    for (const line of lines) {
      const item: SaleItem = {
        id: newId(),
        sale_id: saleId,
        product_id: line.product.id,
        product_name: line.product.name,
        product_sku: line.product.sku ?? null,
        quantity: line.quantity,
        unit_price: line.unit_price,
        unit_cost: round2(line.avgCost),
        line_total: line.line_total,
        price_override: line.price_override,
        created_at: ctx.now
      };
      snap.sale_items.push(item);
    }
    for (const pay of applied) {
      snap.payments.push({ id: newId(), sale_id: saleId, method: pay.method, amount: pay.amount, reference: pay.reference ?? null, received_by: ctx.user.id, created_at: soldAt });
      addCashbook(snap, ctx, { sessionId: openSession.id, type: 'sale', channel: pay.method, amount: pay.amount, description: `Sale ${receiptNo}`, refType: 'sale', refId: saleId, entryDate: soldAt });
    }
    for (const line of lines) {
      addMovement(snap, ctx, line.product.id, -line.quantity, 'sale', { unitCost: line.avgCost, refType: 'sale', refId: saleId, notes: `Sale ${receiptNo}`, allowNegative: snap.settings.allow_negative_stock });
    }
  });
  return { sale: createdSale, total: prepared.totals.total, receiptNo, payments: applied };
}

/**
 * Refund a completed sale on this device. The change is queued for sync like every other action.
 * Stock returns, any unpaid credit is cancelled, and the money the customer paid is paid back.
 */
export async function refundSaleAction(input: { saleId: string; method?: PaymentMethod | null; reason: string }): Promise<{ refundAmount: number; creditCancelled: number }> {
  const reason = input.reason.trim();
  if (reason.length < 3) fail('Enter the reason for the refund.');
  const payload = { id: newId(), sale_id: input.saleId, method: input.method ?? null, reason, refunded_at: nowIso() };
  let refundAmount = 0;
  let creditCancelled = 0;
  await queueOperation('sale.refund', payload, (snap, ctx) => {
    const sale = snap.sales.find((s) => s.id === input.saleId);
    if (!sale) fail('The sale to refund was not found on this device.');
    if (sale.status === 'reversed') fail(`Sale ${sale.receipt_no} was already refunded.`);
    if (sale.status !== 'completed') fail('Only completed sales can be refunded.');
    const credit = snap.credit_sales.find((cs) => cs.sale_id === sale.id);
    const balance = credit && credit.status === 'approved' ? round2(Number(credit.balance)) : 0;
    refundAmount = round2(Math.max(0, Number(sale.total) - balance));
    creditCancelled = balance;
    const method = refundAmount > 0.009 ? input.method ?? null : null;
    if (refundAmount > 0.009 && !method) fail('Choose how the customer is paid back.');
    if (balance > 0.009 && credit) {
      const customer = snap.customers.find((c) => c.id === credit.customer_id);
      if (customer) {
        customer.outstanding_balance = round2(Math.max(0, Number(customer.outstanding_balance) - balance));
        customer.updated_at = ctx.now;
        customer.version += 1;
      }
      credit.balance = 0;
      credit.status = 'cancelled';
      credit.updated_at = ctx.now;
    }
    for (const item of snap.sale_items.filter((i) => i.sale_id === sale.id)) {
      addMovement(snap, ctx, item.product_id, Number(item.quantity), 'customer_return', {
        unitCost: Number(item.unit_cost),
        refType: 'sale_refund',
        refId: sale.id,
        notes: `Refund of sale ${sale.receipt_no}`
      });
    }
    if (refundAmount > 0.009 && method) {
      const session = ensureSessionFor(snap, ctx, ctx.user.id, sale.branch_id);
      addCashbook(snap, ctx, {
        sessionId: session.id,
        type: 'refund',
        channel: method,
        amount: -refundAmount,
        description: `Refund of sale ${sale.receipt_no}`,
        refType: 'sale_refund',
        refId: sale.id,
        userId: ctx.user.id,
        entryDate: payload.refunded_at
      });
    }
    sale.status = 'reversed';
    sale.refund_amount = refundAmount;
    sale.refund_method = method;
    sale.refund_reason = reason;
    sale.refunded_at = ctx.now;
    sale.refunded_by = ctx.user.id;
    sale.refunded_by_name = ctx.user.name;
    sale.updated_at = ctx.now;
    sale.version += 1;
  });
  return { refundAmount, creditCancelled };
}

export async function requestCreditSaleAction(input: {
  customerId: string;
  items: CartLineInput[];
  discount: number;
  payments: PaymentInput[];
  dueDate?: string | null;
  notes?: string | null;
}): Promise<{ sale: Sale; creditSaleId: string; approvalId: string; creditAmount: number; total: number; receiptNo: string }> {
  const session = loadSession();
  if (!session?.user) fail('Please sign in to continue.');
  const user = session.user;
  const row = await db.cache.get(SNAPSHOT_KEY);
  const preview = row?.value as LocalSnapshot | undefined;
  if (!preview) fail('Local data is not ready yet.');
  const customer = preview.customers.find((c) => c.id === input.customerId);
  if (!customer) fail('Select a registered customer for a credit sale.');
  if (!customer.is_active) fail('This customer account is inactive.');
  const prepared = prepareLocalSale(preview, input.items, input.discount, user.id);
  const applied = input.payments.map((p) => ({ method: p.method, amount: round2(Number(p.amount)), reference: p.reference || null })).filter((p) => p.amount > 0.0001);
  const paid = round2(applied.reduce((s, p) => s + p.amount, 0));
  const creditAmount = round2(prepared.totals.total - paid);
  if (creditAmount <= 0.009) fail('There is no unpaid balance. Complete a normal sale instead.');
  if (paid > prepared.totals.total + 0.005) fail('Up-front payments cannot be more than the total.');
  for (const p of prepared.lines) {
    if (p.quantity > p.invQty + 0.0001 && !preview.settings.allow_negative_stock) fail(`Not enough stock for ${p.product.name}. Available: ${p.invQty}.`);
  }
  const saleId = newId();
  const receiptNo = makeDocNo(preview.settings.receipt_prefix || 'OJ', 'sale');
  const soldAt = nowIso();
  const dueDate = input.dueDate ? new Date(input.dueDate).toISOString() : new Date(Date.now() + Number(preview.settings.credit_default_days || 14) * 86400000).toISOString();
  const payload = {
    id: saleId,
    receipt_no: receiptNo,
    customer_id: input.customerId,
    items: prepared.lines.map((l) => ({ product_id: l.product.id, quantity: l.quantity, unit_price: l.unit_price, price_override: l.price_override })),
    discount: prepared.totals.discount,
    payments: applied,
    notes: input.notes?.trim() || null,
    sold_at: soldAt,
    due_date: dueDate
  };
  const creditSaleId = newId();
  const approvalId = newId();
  let createdSale!: Sale;
  await queueOperation('credit.request', payload, (snap, ctx) => {
    const { lines, totals } = prepareLocalSale(snap, input.items, input.discount, ctx.user.id);
    const { session: openSession } = { session: openSessionFor(snap, ctx.user.id) };
    const branchId = openSession?.branch_id || snap.default_branch_id;
    createdSale = {
      id: saleId,
      receipt_no: receiptNo,
      branch_id: branchId,
      customer_id: input.customerId,
      customer_name: customer.name,
      cashier_id: ctx.user.id,
      cashier_name: ctx.user.name,
      device_id: ctx.deviceId,
      status: 'pending_credit',
      subtotal: totals.subtotal,
      discount: totals.discount,
      tax_amount: totals.tax_amount,
      total: totals.total,
      amount_paid: 0,
      credit_amount: creditAmount,
      payment_status: 'pending',
      sold_at: soldAt,
      completed_at: null,
      due_date: dueDate,
      credit_approved_by: null,
      pending_payments: applied,
      notes: payload.notes,
      created_at: ctx.now,
      updated_at: ctx.now,
      version: 1,
      sync_status: 'pending'
    };
    snap.sales.unshift(createdSale);
    for (const line of lines) {
      snap.sale_items.push({
        id: newId(),
        sale_id: saleId,
        product_id: line.product.id,
        product_name: line.product.name,
        product_sku: line.product.sku ?? null,
        quantity: line.quantity,
        unit_price: line.unit_price,
        unit_cost: round2(line.avgCost),
        line_total: line.line_total,
        price_override: line.price_override,
        created_at: ctx.now
      });
    }
    snap.credit_sales.unshift({
      id: creditSaleId,
      sale_id: saleId,
      customer_id: customer.id,
      customer_name: customer.name,
      customer_phone: customer.phone ?? null,
      receipt_no: receiptNo,
      principal: creditAmount,
      amount_paid: 0,
      balance: creditAmount,
      status: 'pending',
      due_date: dueDate,
      approved_by: null,
      approved_at: null,
      rejection_reason: null,
      created_at: ctx.now,
      updated_at: ctx.now
    });
    const c = snap.customers.find((x) => x.id === customer.id);
    upsertApproval(snap, {
      id: approvalId,
      type: 'credit_sale',
      reference_id: creditSaleId,
      status: 'pending',
      requested_by: ctx.user.id,
      requested_by_name: ctx.user.name,
      requested_at: ctx.now,
      decided_by: null,
      decided_at: null,
      notes: null,
      details: {
        sale_id: saleId,
        receipt_no: receiptNo,
        customer_id: customer.id,
        customer_name: customer.name,
        customer_phone: customer.phone,
        total: totals.total,
        credit_amount: creditAmount,
        non_credit_amount: paid,
        non_credit_payments: applied,
        item_count: lines.length,
        items: lines.map((l) => ({ name: l.product.name, quantity: l.quantity, unit_price: l.unit_price })),
        due_date: dueDate,
        customer_outstanding: Number(c?.outstanding_balance ?? customer.outstanding_balance ?? 0),
        customer_credit_limit: Number(c?.credit_limit ?? customer.credit_limit ?? 0)
      },
      created_at: ctx.now,
      updated_at: ctx.now
    });
  });
  return { sale: createdSale, creditSaleId, approvalId, creditAmount, total: prepared.totals.total, receiptNo };
}

export async function decideCreditAction(approval: LocalSnapshot['approvals'][number], decision: 'approved' | 'rejected', notes: string, overrideLimit = false): Promise<void> {
  const payload = { approval_id: approval.id, decision, notes: notes.trim() || null, override_limit: overrideLimit };
  let failureMessage: string | null = null;
  await queueOperation('credit.decide', payload, (snap, ctx) => {
    const a = snap.approvals.find((x) => x.id === approval.id);
    const cs = snap.credit_sales.find((x) => x.id === a?.reference_id);
    const sale = snap.sales.find((x) => x.id === cs?.sale_id);
    if (!a || !cs || !sale) fail('The credit request could not be found on this device.');
    if (a.status !== 'pending') fail('This credit request has already been decided.');
    a.decided_by = ctx.user.id;
    a.decided_by_name = ctx.user.name;
    a.decided_at = ctx.now;
    a.notes = payload.notes;
    a.updated_at = ctx.now;
    if (decision === 'rejected') {
      a.status = 'rejected';
      cs.status = 'rejected';
      cs.approved_by = ctx.user.id;
      cs.approved_at = ctx.now;
      cs.rejection_reason = payload.notes || 'Rejected by owner';
      cs.updated_at = ctx.now;
      sale.status = 'rejected';
      sale.updated_at = ctx.now;
      sale.version += 1;
      return;
    }
    const customer = snap.customers.find((c) => c.id === cs.customer_id);
    if (!customer) fail('The customer for this credit sale was not found.');
    const principal = round2(cs.principal);
    const exceeds = customer.outstanding_balance + principal > customer.credit_limit + 0.005;
    if (exceeds && !overrideLimit) {
      failureMessage = `Approving would take ${customer.name} over the credit limit (outstanding UGX ${customer.outstanding_balance.toLocaleString()}, this credit UGX ${principal.toLocaleString()}, limit UGX ${customer.credit_limit.toLocaleString()}). Update the limit or tick "Override credit limit".`;
      fail(failureMessage);
    }
    const items = snap.sale_items.filter((i) => i.sale_id === sale.id);
    for (const item of items) {
      addMovement(snap, ctx, item.product_id, -Number(item.quantity), 'sale', { unitCost: Number(item.unit_cost), refType: 'sale', refId: sale.id, notes: `Credit sale ${sale.receipt_no} approved`, allowNegative: snap.settings.allow_negative_stock });
    }
    const tenders: PaymentInput[] = Array.isArray(sale.pending_payments) ? sale.pending_payments : [];
    const cashierSession = ensureSessionFor(snap, ctx, sale.cashier_id, sale.branch_id);
    let paid = 0;
    for (const pay of tenders) {
      const amount = round2(Number(pay.amount));
      if (amount <= 0.0001) continue;
      paid = round2(paid + amount);
      snap.payments.push({ id: newId(), sale_id: sale.id, method: pay.method, amount, reference: pay.reference ?? null, received_by: sale.cashier_id, created_at: ctx.now });
      addCashbook(snap, ctx, { sessionId: cashierSession.id, type: 'sale', channel: pay.method, amount, description: `Credit sale ${sale.receipt_no} (approved)`, refType: 'sale', refId: sale.id, userId: ctx.user.id });
    }
    a.status = 'approved';
    a.details = { ...(a.details ?? {}), override_limit: exceeds && overrideLimit, approval_notes: payload.notes, approved_total: sale.total, credit_amount: principal };
    cs.status = 'approved';
    cs.approved_by = ctx.user.id;
    cs.approved_at = ctx.now;
    cs.updated_at = ctx.now;
    sale.status = 'completed';
    sale.completed_at = ctx.now;
    sale.amount_paid = paid;
    sale.payment_status = salePaymentStatus(sale.total, principal);
    sale.credit_approved_by = ctx.user.id;
    sale.updated_at = ctx.now;
    sale.version += 1;
    customer.outstanding_balance = round2(customer.outstanding_balance + principal);
    customer.updated_at = ctx.now;
    customer.version += 1;
  });
  if (failureMessage) throw new Error(failureMessage);
}

export async function repayCreditAction(input: { customerId: string; amount: number; method: PaymentMethod; reference?: string | null; notes?: string | null; creditSaleId?: string | null }): Promise<void> {
  const amount = round2(Number(input.amount));
  const paymentId = newId();
  const payload = { id: paymentId, customer_id: input.customerId, credit_sale_id: input.creditSaleId || null, amount, method: input.method, reference: input.reference?.trim() || null, paid_at: nowIso(), notes: input.notes?.trim() || null };
  await queueOperation('credit.repay', payload, (snap, ctx) => {
    const customer = snap.customers.find((c) => c.id === input.customerId);
    if (!customer) fail('Customer not found.');
    if (amount <= 0) fail('Repayment must be more than zero.');
    if (amount > customer.outstanding_balance + 0.009) fail(`Repayment is more than the outstanding balance (UGX ${customer.outstanding_balance.toLocaleString()}).`);
    const open = sortCreditAllocations(
      snap.credit_sales.filter((cs) => cs.customer_id === customer.id && cs.status === 'approved' && cs.balance > 0.009 && (!input.creditSaleId || cs.id === input.creditSaleId))
    );
    let remaining = amount;
    let first = true;
    for (const cs of open) {
      if (remaining <= 0.0001) break;
      const alloc = round2(Math.min(cs.balance, remaining));
      cs.amount_paid = round2(cs.amount_paid + alloc);
      cs.balance = round2(cs.balance - alloc);
      cs.status = cs.balance <= 0.009 ? 'paid' : 'approved';
      cs.updated_at = ctx.now;
      snap.credit_payments.unshift({ id: first ? paymentId : newId(), credit_sale_id: cs.id, customer_id: customer.id, customer_name: customer.name, amount: alloc, method: input.method, reference: payload.reference, received_by: ctx.user.id, paid_at: payload.paid_at, notes: payload.notes, created_at: ctx.now });
      first = false;
      remaining = round2(remaining - alloc);
    }
    if (remaining > 0.009) fail('Could not apply the repayment to open credit sales.');
    customer.outstanding_balance = round2(Math.max(0, customer.outstanding_balance - amount));
    customer.updated_at = ctx.now;
    customer.version += 1;
    const openSession = ensureSessionFor(snap, ctx, ctx.user.id);
    addCashbook(snap, ctx, { sessionId: openSession.id, type: 'credit_repayment', channel: input.method, amount, description: `Debt repayment - ${customer.name}`, refType: 'credit_repayment', refId: paymentId });
  });
}

// -------------------------------- Purchases --------------------------------

export async function createPurchaseAction(input: {
  supplierId?: string | null;
  invoiceNo?: string | null;
  items: Array<{ product_id: string; quantity: number; unit_cost: number }>;
  paidAmount: number;
  paymentMethod: PaymentMethod;
  notes?: string | null;
}): Promise<string> {
  const session = loadSession();
  const row = await db.cache.get(SNAPSHOT_KEY);
  const snap = row?.value as LocalSnapshot | undefined;
  if (!session?.user || !snap) fail('Local data is not ready yet.');
  const supplier = input.supplierId ? snap.suppliers.find((s) => s.id === input.supplierId) : undefined;
  if (input.supplierId && !supplier) fail('Supplier not found.');
  if (input.items.length === 0) fail('Add at least one product.');
  const total = round2(input.items.reduce((s, i) => s + Number(i.quantity) * Number(i.unit_cost), 0));
  const paid = round2(Number(input.paidAmount) || 0);
  if (paid > total + 0.005) fail('Amount paid cannot be more than the purchase total.');
  if (!supplier && paid < total - 0.005) fail('Select a supplier for an unpaid purchase. A purchase without a supplier must be fully paid.');
  const id = newId();
  const purchaseNo = makeDocNo(snap.settings.receipt_prefix || 'OJ', 'purchase');
  const now = nowIso();
  const payload = {
    id,
    purchase_no: purchaseNo,
    supplier_id: input.supplierId || null,
    invoice_no: input.invoiceNo?.trim() || null,
    purchase_date: now,
    items: input.items.map((i) => ({ product_id: i.product_id, quantity: Number(i.quantity), unit_cost: round2(Number(i.unit_cost)) })),
    paid_amount: paid,
    payment_method: input.paymentMethod,
    notes: input.notes?.trim() || null
  };
  await queueOperation('purchase.create', payload, (s, ctx) => {
    const p: Purchase = {
      id: saleLikePurchaseId(id),
      purchase_no: purchaseNo,
      supplier_id: input.supplierId || null,
      supplier_name: supplier?.name ?? null,
      invoice_no: payload.invoice_no,
      purchase_date: now,
      subtotal: total,
      total,
      paid_amount: paid,
      return_total: 0,
      payment_method: input.paymentMethod,
      notes: payload.notes,
      recorded_by: ctx.user.id,
      recorded_by_name: ctx.user.name,
      created_at: ctx.now,
      updated_at: ctx.now,
      version: 1
    };
    s.purchases.unshift(p);
    for (const item of payload.items) {
      const prod = s.products.find((x) => x.id === item.product_id);
      if (!prod) fail('A product in this purchase no longer exists.');
      const lineTotal = round2(item.quantity * item.unit_cost);
      s.purchase_items.push({ id: newId(), purchase_id: id, product_id: item.product_id, product_name: prod.name, quantity: item.quantity, returned_qty: 0, unit_cost: item.unit_cost, line_total: lineTotal, created_at: ctx.now });
      let inv = s.inventory.find((i) => i.product_id === item.product_id);
      const beforeQty = Number(inv?.quantity ?? prod.quantity ?? 0);
      const beforeAvg = Number(inv?.avg_cost ?? prod.avg_cost ?? prod.purchase_price ?? 0);
      const newQty = beforeQty + item.quantity;
      const newAvg = newQty > 0 ? round2((beforeQty * beforeAvg + item.quantity * item.unit_cost) / newQty) : item.unit_cost;
      addMovement(s, ctx, item.product_id, item.quantity, 'purchase', { unitCost: item.unit_cost, refType: 'purchase', refId: id, notes: `Purchase ${purchaseNo}`, newAvgCost: newAvg });
    }
    if (supplier) {
      const sup = s.suppliers.find((x) => x.id === supplier.id);
      if (sup) {
        sup.balance = round2(sup.balance + total - paid);
        sup.updated_at = ctx.now;
        sup.version += 1;
        if (paid > 0.0001) {
          s.supplier_payments.unshift({ id: newId(), supplier_id: sup.id, purchase_id: id, amount: paid, method: input.paymentMethod, reference: payload.invoice_no, paid_at: now, notes: `Up-front payment for purchase ${purchaseNo}`, recorded_by: ctx.user.id, created_at: ctx.now });
        }
      }
    }
  });
  return id;
}

/** Helper kept separate so purchase IDs can be typed consistently. */
function saleLikePurchaseId(id: string): string {
  return id;
}

export async function returnPurchaseAction(purchase: Purchase, items: Array<{ purchase_item_id: string; quantity: number }>, notes: string): Promise<void> {
  if (items.length === 0) fail('Enter at least one returned quantity.');
  const payload = { purchase_id: purchase.id, items, notes: notes.trim() || null };
  await queueOperation('purchase.return', payload, (snap, ctx) => {
    const p = snap.purchases.find((x) => x.id === purchase.id);
    if (!p) fail('Purchase not found.');
    let returnTotal = 0;
    const lines: Array<{ item: LocalSnapshot['purchase_items'][number]; qty: number }> = [];
    for (const req of items) {
      const item = snap.purchase_items.find((x) => x.id === req.purchase_item_id && x.purchase_id === purchase.id);
      if (!item) fail('Purchase line not found.');
      const qty = Number(req.quantity);
      if (qty <= 0) continue;
      const remaining = item.quantity - item.returned_qty;
      if (qty > remaining + 0.0001) fail(`Cannot return ${qty} of ${item.product_name}; only ${remaining} can still be returned.`);
      lines.push({ item, qty });
      returnTotal = round2(returnTotal + qty * item.unit_cost);
    }
    if (returnTotal <= 0) fail('The return value must be more than zero.');
    for (const { item, qty } of lines) {
      addMovement(snap, ctx, item.product_id, -qty, 'purchase_return', { unitCost: item.unit_cost, refType: 'purchase_return', refId: purchase.id, notes: `Purchase return ${p.purchase_no}`, allowNegative: false });
      item.returned_qty += qty;
    }
    p.return_total = round2(p.return_total + returnTotal);
    p.updated_at = ctx.now;
    p.version += 1;
    if (p.supplier_id) {
      const sup = snap.suppliers.find((x) => x.id === p.supplier_id);
      if (sup) {
        sup.balance = round2(sup.balance - returnTotal);
        sup.updated_at = ctx.now;
        sup.version += 1;
      }
    }
  });
}

export async function paySupplierAction(input: { supplierId: string; amount: number; method: PaymentMethod; reference?: string | null; notes?: string | null; purchaseId?: string | null }): Promise<void> {
  const amount = round2(Number(input.amount));
  if (amount <= 0) fail('Payment must be more than zero.');
  const id = newId();
  const payload = { id, supplier_id: input.supplierId, purchase_id: input.purchaseId || null, amount, method: input.method, reference: input.reference?.trim() || null, paid_at: nowIso(), notes: input.notes?.trim() || null };
  await queueOperation('supplier.payment', payload, (snap, ctx) => {
    const sup = snap.suppliers.find((x) => x.id === input.supplierId);
    if (!sup) fail('Supplier not found.');
    if (amount > sup.balance + 0.009) fail(`Payment is more than the outstanding balance (UGX ${sup.balance.toLocaleString()}).`);
    sup.balance = round2(sup.balance - amount);
    sup.updated_at = ctx.now;
    sup.version += 1;
    snap.supplier_payments.unshift({ id, supplier_id: sup.id, purchase_id: payload.purchase_id, amount, method: input.method, reference: payload.reference, paid_at: payload.paid_at, notes: payload.notes, recorded_by: ctx.user.id, created_at: ctx.now });
    const openSession = ensureSessionFor(snap, ctx, ctx.user.id);
    addCashbook(snap, ctx, { sessionId: openSession.id, type: 'supplier_payment', channel: input.method, amount: -amount, description: `Payment to supplier ${sup.name}`, refType: 'supplier_payment', refId: id });
  });
}

// -------------------------------- Expenses --------------------------------

export async function createExpenseAction(input: { categoryId: string; description: string; amount: number; expenseDate: string; paymentMethod: PaymentMethod; responsibleUserId: string; referenceNo?: string | null; notes?: string | null; attachmentUrl?: string | null }): Promise<string> {
  const amount = round2(Number(input.amount));
  if (amount <= 0) fail('Expense amount must be more than zero.');
  const id = newId();
  const expenseNo = makeDocNo('EXP', 'expense');
  const dateIso = new Date(input.expenseDate).toISOString();
  const payload = { id, expense_no: expenseNo, category_id: input.categoryId, description: input.description.trim(), amount, expense_date: dateIso, payment_method: input.paymentMethod, responsible_user_id: input.responsibleUserId, reference_no: input.referenceNo?.trim() || null, notes: input.notes?.trim() || null, attachment_url: input.attachmentUrl || null };
  await queueOperation('expense.create', payload, (snap, ctx) => {
    const cat = snap.expense_categories.find((c) => c.id === input.categoryId);
    const exp: Expense = {
      ...payload,
      category_name: cat?.name ?? '',
      responsible_user_name: findUser(snap, input.responsibleUserId)?.name ?? '',
      status: 'posted',
      reversed_at: null,
      reversed_by: null,
      reversal_reason: null,
      recorded_by: ctx.user.id,
      created_at: ctx.now,
      updated_at: ctx.now,
      version: 1
    };
    snap.expenses.unshift(exp);
    const openSession = ensureSessionFor(snap, ctx, ctx.user.id);
    addCashbook(snap, ctx, { sessionId: openSession.id, type: 'expense', channel: input.paymentMethod, amount: -amount, description: `${cat?.name ?? 'Expense'} - ${payload.description}`, refType: 'expense', refId: id, entryDate: dateIso });
  });
  return id;
}

/** Net cashbook movement already posted for an expense, per payment channel. */
function expenseCashNet(snap: LocalSnapshot, expenseId: string): Map<string, number> {
  const net = new Map<string, number>();
  for (const c of snap.cashbook) {
    if (c.reference_type === 'expense' && c.reference_id === expenseId && (c.type === 'expense' || c.type === 'expense_reversal')) {
      net.set(c.channel, round2((net.get(c.channel) ?? 0) + Number(c.amount)));
    }
  }
  return net;
}

function reverseExpenseCash(snap: LocalSnapshot, ctx: OpCtx, expense: Expense, description: string): void {
  const net = expenseCashNet(snap, expense.id);
  const session = ensureSessionFor(snap, ctx, ctx.user.id);
  for (const [channel, value] of net) {
    if (Math.abs(value) < 0.005) continue;
    addCashbook(snap, ctx, { sessionId: session.id, type: 'expense_reversal', channel: channel as CashbookEntry['channel'], amount: -value, description, refType: 'expense', refId: expense.id });
  }
}

export async function updateExpenseAction(expense: Expense, changes: Record<string, any>): Promise<void> {
  const payload = { id: expense.id, ...changes };
  await queueOperation('expense.update', payload, (snap, ctx) => {
    const e = snap.expenses.find((x) => x.id === expense.id);
    if (!e) return;
    if (e.status === 'reversed') fail('A reversed expense cannot be edited.');
    const before = { amount: Number(e.amount), method: e.payment_method, date: new Date(e.expense_date).toISOString() };
    Object.assign(e, changes);
    if (changes.category_id) e.category_name = snap.expense_categories.find((c) => c.id === changes.category_id)?.name ?? e.category_name;
    const changedMoney = Number(e.amount) !== before.amount || e.payment_method !== before.method || new Date(e.expense_date).toISOString() !== before.date;
    if (changedMoney) {
      reverseExpenseCash(snap, ctx, e, `Reversal of edited expense ${e.expense_no}`);
      const session = ensureSessionFor(snap, ctx, ctx.user.id);
      addCashbook(snap, ctx, {
        sessionId: session.id,
        type: 'expense',
        channel: e.payment_method,
        amount: -Number(e.amount),
        description: `${e.category_name || 'Expense'} - ${e.description} (edited)`,
        refType: 'expense',
        refId: e.id,
        entryDate: new Date(e.expense_date).toISOString()
      });
    }
    e.updated_at = ctx.now;
    e.version = (e.version || 1) + 1;
  }, { base_version: expense.version ?? 1 });
}

export async function reverseExpenseAction(expense: Expense, reason: string): Promise<void> {
  if (!reason.trim()) fail('Give a reason for reversing this expense.');
  await queueOperation('expense.reverse', { id: expense.id, reason: reason.trim() }, (snap, ctx) => {
    const e = snap.expenses.find((x) => x.id === expense.id);
    if (!e) return;
    if (e.status === 'reversed') fail('This expense has already been reversed.');
    e.status = 'reversed';
    e.reversed_at = ctx.now;
    e.reversed_by = ctx.user.id;
    e.reversal_reason = reason.trim();
    e.version = (e.version || 1) + 1;
    e.updated_at = ctx.now;
    reverseExpenseCash(snap, ctx, e, `Reversal of expense ${e.expense_no}: ${reason.trim()}`);
  }, { base_version: expense.version ?? 1 });
}

// -------------------------------- Cashbook --------------------------------

export async function openCashSessionAction(openingBalance: number, notes: string): Promise<string> {
  const row = await db.cache.get(SNAPSHOT_KEY);
  const preview = row?.value as LocalSnapshot | undefined;
  const session = loadSession();
  if (!preview || !session?.user) fail('Local data is not ready yet.');
  if (openSessionFor(preview, session.user.id)) fail('You already have an open cash session. Close it before opening another.');
  const id = newId();
  const opening = round2(Number(openingBalance) || 0);
  const openedAt = nowIso();
  const payload = { id, opening_balance: opening, notes: notes.trim() || null };
  await queueOperation('cash.open', payload, (snap, ctx) => {
    if (openSessionFor(snap, ctx.user.id)) fail('You already have an open cash session.');
    snap.cash_sessions.unshift({
      id,
      branch_id: snap.default_branch_id,
      user_id: ctx.user.id,
      user_name: ctx.user.name,
      opened_at: openedAt,
      opening_balance: opening,
      closed_at: null,
      status: 'open',
      closing_expected: null,
      closing_actual: null,
      variance: null,
      notes: payload.notes,
      created_by: ctx.user.id,
      created_at: openedAt,
      updated_at: openedAt
    });
    addCashbook(snap, ctx, { sessionId: id, type: 'opening', channel: 'cash', amount: opening, description: 'Opening cash balance', refType: 'cash_session', refId: id, entryDate: openedAt });
  });
  return id;
}

export async function closeCashSessionAction(sessionId: string, actualCash: number, notes: string): Promise<void> {
  const actual = round2(Number(actualCash) || 0);
  const payload = { session_id: sessionId, actual_cash: actual, notes: notes.trim() || null };
  await queueOperation('cash.close', payload, (snap, ctx) => {
    const session = snap.cash_sessions.find((s) => s.id === sessionId);
    if (!session) fail('Cash session not found.');
    if (session.status !== 'open') fail('This cash session is already closed.');
    const expected = round2(snap.cashbook.filter((c) => c.session_id === sessionId && c.channel === 'cash').reduce((s, c) => s + Number(c.amount), 0));
    const variance = round2(actual - expected);
    session.status = 'closed';
    session.closed_at = ctx.now;
    session.closing_expected = expected;
    session.closing_actual = actual;
    session.variance = variance;
    session.notes = payload.notes ?? session.notes;
    session.updated_at = ctx.now;
    const approvalId = newId();
    const reconId = newId();
    const selfApproved = ctx.user.role_key === 'owner' || (ctx.user.permissions ?? []).includes('cashbook.approve');
    snap.cash_reconciliations.unshift({
      id: reconId,
      session_id: sessionId,
      expected_cash: expected,
      actual_cash: actual,
      variance,
      notes: payload.notes,
      closed_by: ctx.user.id,
      closed_by_name: ctx.user.name,
      closed_at: ctx.now,
      approval_id: approvalId,
      status: selfApproved ? 'approved' : 'pending_approval',
      approved_by: selfApproved ? ctx.user.id : null,
      approved_at: selfApproved ? ctx.now : null,
      created_at: ctx.now
    });
    upsertApproval(snap, {
      id: approvalId,
      type: 'cash_reconciliation',
      reference_id: reconId,
      status: selfApproved ? 'approved' : 'pending',
      requested_by: ctx.user.id,
      requested_by_name: ctx.user.name,
      requested_at: ctx.now,
      decided_by: selfApproved ? ctx.user.id : null,
      decided_by_name: selfApproved ? ctx.user.name : null,
      decided_at: selfApproved ? ctx.now : null,
      notes: payload.notes,
      details: { session_id: sessionId, cashier_id: ctx.user.id, expected_cash: expected, actual_cash: actual, variance, notes: payload.notes },
      created_at: ctx.now,
      updated_at: ctx.now
    });
  });
}

export async function cashEntryAction(type: 'deposit' | 'withdrawal', amount: number, description: string): Promise<void> {
  const value = round2(Number(amount) || 0);
  if (value <= 0) fail('Amount must be more than zero.');
  if (!description.trim()) fail('Enter a description.');
  const id = newId();
  const entryDate = nowIso();
  const payload = { id, type, amount: value, description: description.trim(), entry_date: entryDate };
  await queueOperation('cash.entry', payload, (snap, ctx) => {
    const openSession = openSessionFor(snap, ctx.user.id);
    if (!openSession) fail('Open a cash session before recording cash movements.');
    const expected = round2(snap.cashbook.filter((c) => c.session_id === openSession.id && c.channel === 'cash').reduce((s, c) => s + Number(c.amount), 0));
    if (type === 'withdrawal' && value > expected + 0.009) fail(`The cash drawer only has UGX ${expected.toLocaleString()} available.`);
    addCashbook(snap, ctx, { id, sessionId: openSession.id, type, channel: 'cash', amount: type === 'deposit' ? value : -value, description: payload.description, refType: 'cash_entry', refId: id, entryDate });
  });
}

export async function approveReconciliationAction(approval: LocalSnapshot['approvals'][number], notes: string): Promise<void> {
  await queueOperation('cash.approve', { approval_id: approval.id, decision: 'approved', notes: notes.trim() || null }, (snap, ctx) => {
    const a = snap.approvals.find((x) => x.id === approval.id);
    if (!a) fail('Reconciliation request not found.');
    if (a.status !== 'pending') fail('This reconciliation has already been decided.');
    a.status = 'approved';
    a.decided_by = ctx.user.id;
    a.decided_by_name = ctx.user.name;
    a.decided_at = ctx.now;
    a.updated_at = ctx.now;
    const recon = snap.cash_reconciliations.find((r) => r.id === a.reference_id);
    if (recon) {
      recon.status = 'approved';
      recon.approved_by = ctx.user.id;
      recon.approved_at = ctx.now;
    }
  });
}

export async function updateSettingsAction(values: Record<string, unknown>): Promise<void> {
  await queueOperation('settings.update', { values }, (snap) => {
    Object.assign(snap.settings, values);
  });
}
