import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Archive,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  ImagePlus,
  Package,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
  Upload,
  X
} from 'lucide-react';
import { formatDate, formatUGX } from '../../shared/calc';
import type { Product } from '../../shared/types';
import { useAuth } from '../lib/auth';
import { inventoryFor, useSnapshot, type LocalSnapshot } from '../lib/db';
import { archiveProductAction, createProductAction, restoreProductAction, updateProductAction } from '../lib/actions';
import { imageToDataUrl } from '../lib/files';
import { downloadProductTemplate, exportProductsExcel, readProductsWorkbook, type ImportResultRow, type ProductImportRow } from '../lib/productExcel';
import { useToast } from '../components/toast';
import { Alert, Badge, Button, Card, ConfirmDialog, EmptyState, Input, Modal, PageHeader, SearchInput, Select, Spinner, Tabs, Textarea, cx } from '../components/ui';

type StatusTab = 'active' | 'archived' | 'all';

const emptyForm = {
  name: '',
  product_code: '',
  sku: '',
  barcode: '',
  category_id: '',
  subcategory_id: '',
  brand: '',
  model: '',
  description: '',
  unit: 'Piece',
  purchase_price: '',
  selling_price: '',
  wholesale_price: '',
  min_stock_level: '0',
  initial_stock: '0',
  supplier_id: '',
  warranty_period: '',
  image_url: ''
};

function num(v: any): number {
  return Number(v);
}

export default function ProductsPage() {
  const { snapshot } = useSnapshot();
  const { hasPerm } = useAuth();
  const toast = useToast();
  const canManage = hasPerm('products.manage');
  const canChangePrices = hasPerm('prices.change');

  const [searchParams] = useSearchParams();
  const urlQuery = searchParams.get('q') ?? '';
  const [tab, setTab] = useState<StatusTab>(urlQuery ? 'all' : 'active');
  const [search, setSearch] = useState(urlQuery);
  const [categoryId, setCategoryId] = useState('');

  // A search from the command palette arrives as ?q=. Show archived matches too.
  useEffect(() => {
    setSearch(urlQuery);
    if (urlQuery) setTab('all');
  }, [urlQuery]);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Product | null>(null);
  const [form, setForm] = useState<Record<string, any>>({ ...emptyForm });
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [imageBusy, setImageBusy] = useState(false);
  const [archiveTarget, setArchiveTarget] = useState<Product | null>(null);
  const [archiving, setArchiving] = useState(false);

  const [importOpen, setImportOpen] = useState(false);
  const [importStep, setImportStep] = useState<'choose' | 'review' | 'importing' | 'done'>('choose');
  const [importRows, setImportRows] = useState<ProductImportRow[]>([]);
  const [importErrors, setImportErrors] = useState<Record<number, string>>({});
  const [importResults, setImportResults] = useState<ImportResultRow[]>([]);
  const [importBusy, setImportBusy] = useState(false);
  const [importFileName, setImportFileName] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const imageRef = useRef<HTMLInputElement>(null);

  const categories = useMemo(() => (snapshot?.categories ?? []).filter((c) => c.is_active).sort((a, b) => a.name.localeCompare(b.name)), [snapshot]);
  const catMap = useMemo(() => new Map((snapshot?.categories ?? []).map((c) => [c.id, c])), [snapshot]);
  const subMap = useMemo(() => new Map((snapshot?.subcategories ?? []).map((s) => [s.id, s])), [snapshot]);
  const supplierMap = useMemo(() => new Map((snapshot?.suppliers ?? []).map((s) => [s.id, s])), [snapshot]);
  const fieldDefs = useMemo(() => (snapshot?.field_definitions ?? []).filter((d) => d.is_active).sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name)), [snapshot]);

  const allProducts = useMemo(() => [...(snapshot?.products ?? [])].sort((a, b) => a.name.localeCompare(b.name)), [snapshot]);
  const counts = useMemo(() => ({ all: allProducts.length, active: allProducts.filter((p) => p.status === 'active').length, archived: allProducts.filter((p) => p.status === 'archived').length }), [allProducts]);

  const filtered = useMemo(() => {
    const terms = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return allProducts.filter((p) => {
      if (tab !== 'all' && p.status !== tab) return false;
      if (categoryId === '__none') {
        if (p.category_id) return false;
      } else if (categoryId && p.category_id !== categoryId) return false;
      if (terms.length) {
        const hay = [p.name, p.sku, p.barcode, p.product_code, p.brand, p.model, p.category_id ? catMap.get(p.category_id)?.name : ''].filter(Boolean).join(' ').toLowerCase();
        if (!terms.every((t) => hay.includes(t))) return false;
      }
      return true;
    });
  }, [allProducts, tab, categoryId, search, catMap]);

  const stockOf = (p: Product) => Number(inventoryFor(snapshot!, p.id)?.quantity ?? p.quantity ?? 0);

  const setField = (key: string, value: any) => setForm((prev) => ({ ...prev, [key]: value }));

  const applicableFields = (categoryIdValue: string) => fieldDefs.filter((d) => !d.applies_to_category_id || d.applies_to_category_id === categoryIdValue);

  const openCreate = () => {
    setEditing(null);
    setForm({ ...emptyForm, unit: snapshot?.settings.product_units?.[0] || 'Piece' });
    setFormError(null);
    setFormOpen(true);
  };

  const openEdit = (p: Product) => {
    setEditing(p);
    const cf: Record<string, any> = { ...(p.custom_fields ?? {}) };
    for (const row of snapshot?.product_custom_fields.filter((x) => x.product_id === p.id) ?? []) {
      const def = fieldDefs.find((d) => d.id === row.field_definition_id);
      if (def) cf[def.key] = row.value ?? '';
    }
    const next: Record<string, any> = {
      name: p.name ?? '',
      product_code: p.product_code ?? '',
      sku: p.sku ?? '',
      barcode: p.barcode ?? '',
      category_id: p.category_id ?? '',
      subcategory_id: p.subcategory_id ?? '',
      brand: p.brand ?? '',
      model: p.model ?? '',
      description: p.description ?? '',
      unit: p.unit || 'Piece',
      purchase_price: String(Number(p.purchase_price) || 0),
      selling_price: String(Number(p.selling_price) || 0),
      wholesale_price: String(Number(p.wholesale_price) || 0),
      min_stock_level: String(Number(p.min_stock_level) || 0),
      initial_stock: '0',
      supplier_id: p.supplier_id ?? '',
      warranty_period: p.warranty_period ?? '',
      image_url: p.image_url ?? ''
    };
    for (const def of fieldDefs) {
      const v = cf[def.key];
      next[`cf_${def.key}`] = def.data_type === 'boolean' ? !!v : v === null || v === undefined ? '' : String(v);
    }
    setForm(next);
    setFormError(null);
    setFormOpen(true);
  };

  const onPickImage = async (file: File | undefined) => {
    if (!file) return;
    setImageBusy(true);
    try {
      const url = await imageToDataUrl(file, 600, 0.8);
      setField('image_url', url);
    } catch (err: any) {
      toast.error(err?.message || 'Could not use this image.');
    } finally {
      setImageBusy(false);
      if (imageRef.current) imageRef.current.value = '';
    }
  };

  const validateAndSave = async () => {
    setFormError(null);
    if (!snapshot) return;
    const name = String(form.name ?? '').trim();
    if (!name) return setFormError('Product name is required.');
    const costs: Array<[string, string, number]> = [
      ['purchase_price', 'Purchase price', num(form.purchase_price)],
      ['selling_price', 'Selling price', num(form.selling_price)],
      ['wholesale_price', 'Wholesale price', num(form.wholesale_price)],
      ['min_stock_level', 'Minimum stock level', num(form.min_stock_level)],
      ['initial_stock', 'Opening stock', num(form.initial_stock)]
    ];
    const checkLabels: Record<string, string> = { purchase_price: 'Purchase price', selling_price: 'Selling price', wholesale_price: 'Wholesale price', min_stock_level: 'Minimum stock', initial_stock: 'Opening stock' };
    for (const [key, label, value] of costs) {
      if (key === 'selling_price' && String(form.selling_price ?? '').trim() === '') return setFormError('Selling price is required.');
      if (!Number.isFinite(value) || value < 0) return setFormError(`${label} must be 0 or more.`);
    }
    const catId = form.category_id || null;
    const subId = form.subcategory_id || null;
    if (subId) {
      const sub = subMap.get(subId);
      if (!sub || sub.category_id !== catId) return setFormError('Choose a subcategory that belongs to the selected category.');
    }
    const barcode = String(form.barcode ?? '').trim();
    const sku = String(form.sku ?? '').trim();
    if (barcode) {
      const dup = allProducts.find((p) => p.id !== editing?.id && p.barcode && p.barcode.toLowerCase() === barcode.toLowerCase());
      if (dup) return setFormError(`Barcode ${barcode} is already used by “${dup.name}”.`);
    }
    if (sku) {
      const dup = allProducts.find((p) => p.id !== editing?.id && p.sku && p.sku.toLowerCase() === sku.toLowerCase());
      if (dup) return setFormError(`SKU ${sku} is already used by “${dup.name}”.`);
    }
    const customFields: Record<string, string | number | boolean | null> = {};
    for (const def of applicableFields(String(catId ?? ''))) {
      const raw = form[`cf_${def.key}`];
      if (def.data_type === 'boolean') {
        if (raw === true || raw === false) customFields[def.key] = raw;
      } else if (def.data_type === 'number') {
        if (raw === '' || raw === undefined || raw === null) {
          if (def.required) return setFormError(`Custom field “${def.name}” is required.`);
        } else {
          const n = Number(raw);
          if (!Number.isFinite(n)) return setFormError(`Custom field “${def.name}” must be a number.`);
          customFields[def.key] = n;
        }
      } else {
        const s = String(raw ?? '').trim();
        if (!s) {
          if (def.required) return setFormError(`Custom field “${def.name}” is required.`);
        } else {
          if (def.data_type === 'select' && def.options?.length && !def.options.includes(s)) return setFormError(`Choose a valid option for “${def.name}”.`);
          customFields[def.key] = s;
        }
      }
    }
    const common: Record<string, any> = {
      name,
      product_code: String(form.product_code ?? '').trim() || null,
      sku: sku || null,
      barcode: barcode || null,
      category_id: catId,
      subcategory_id: subId,
      brand: String(form.brand ?? '').trim() || null,
      model: String(form.model ?? '').trim() || null,
      description: String(form.description ?? '').trim() || null,
      unit: String(form.unit ?? '').trim() || 'Piece',
      min_stock_level: num(form.min_stock_level),
      supplier_id: form.supplier_id || null,
      image_url: form.image_url || null,
      warranty_period: String(form.warranty_period ?? '').trim() || null,
      custom_fields: customFields
    };
    const prices = { purchase_price: num(form.purchase_price), selling_price: num(form.selling_price), wholesale_price: num(form.wholesale_price) };
    setSaving(true);
    try {
      if (editing) {
        const changes: Record<string, any> = { ...common };
        if (canChangePrices) Object.assign(changes, prices);
        await updateProductAction(editing, changes);
        toast.success(`“${name}” was updated.`);
      } else {
        await createProductAction({ ...common, ...prices, initial_stock: num(form.initial_stock), status: 'active' });
        toast.success(`“${name}” was added.`, 'Product saved');
      }
      setFormOpen(false);
    } catch (err: any) {
      const msg = err?.message || 'Could not save the product.';
      setFormError(msg);
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  };

  const doArchive = async () => {
    if (!archiveTarget) return;
    setArchiving(true);
    try {
      await archiveProductAction(archiveTarget);
      toast.success(`“${archiveTarget.name}” was archived. It will no longer appear at the POS.`);
      setArchiveTarget(null);
    } catch (err: any) {
      toast.error(err?.message || 'Could not archive the product.');
    } finally {
      setArchiving(false);
    }
  };

  const doRestore = async (p: Product) => {
    try {
      await restoreProductAction(p);
      toast.success(`“${p.name}” is active again.`);
    } catch (err: any) {
      toast.error(err?.message || 'Could not restore the product.');
    }
  };

  const onExport = async () => {
    if (!snapshot) return;
    try {
      const stockByProduct = new Map<string, { qty: number; avg_cost: number }>();
      for (const p of allProducts) {
        const inv = inventoryFor(snapshot, p.id);
        stockByProduct.set(p.id, { qty: Number(inv?.quantity ?? p.quantity ?? 0), avg_cost: Number(inv?.avg_cost ?? p.purchase_price ?? 0) });
      }
      await exportProductsExcel({ settings: snapshot.settings, products: allProducts, categories: snapshot.categories, subcategories: snapshot.subcategories, suppliers: snapshot.suppliers, stockByProduct });
      toast.success('Product list exported to Excel.');
    } catch (err: any) {
      toast.error(err?.message || 'Could not export products.');
    }
  };

  // ------------------------------- Import -------------------------------
  const validateImport = (rows: ProductImportRow[], snap: LocalSnapshot): Record<number, string> => {
    const errors: Record<number, string> = {};
    const cats = snap.categories.filter((c) => c.is_active);
    const subs = snap.subcategories.filter((s) => s.is_active);
    const sups = snap.suppliers.filter((s) => s.is_active);
    const seenBarcode = new Map<string, number>();
    const seenSku = new Map<string, number>();
    for (const r of rows) {
      const errs: string[] = [];
      const name = String(r.name ?? '').trim();
      if (!name) errs.push('Product name is missing');
      if (String(r.selling_price ?? '') === '' || !Number.isFinite(Number(r.selling_price)) || Number(r.selling_price) < 0) errs.push('Selling price must be a number of 0 or more');
      for (const [k, label] of [
        ['purchase_price', 'Purchase price'],
        ['wholesale_price', 'Wholesale price'],
        ['min_stock_level', 'Min stock level'],
        ['opening_stock', 'Opening stock']
      ] as const) {
        if (!Number.isFinite(Number((r as any)[k])) || Number((r as any)[k]) < 0) errs.push(`${label} must be a number of 0 or more`);
      }
      let catId: string | null = null;
      if (r.category) {
        const cat = cats.find((c) => c.name.toLowerCase() === r.category.toLowerCase());
        if (!cat) errs.push(`Category “${r.category}” does not exist`);
        else catId = cat.id;
      }
      if (r.subcategory) {
        if (!r.category) errs.push('Subcategory needs a Category on the same row');
        else if (catId) {
          const sub = subs.find((s) => s.category_id === catId && s.name.toLowerCase() === r.subcategory.toLowerCase());
          if (!sub) errs.push(`Subcategory “${r.subcategory}” is not under “${r.category}”`);
        }
      }
      if (r.supplier && !sups.some((s) => s.name.toLowerCase() === r.supplier.toLowerCase())) errs.push(`Supplier “${r.supplier}” does not exist`);
      if (r.barcode) {
        if (snap.products.some((p) => p.barcode && p.barcode.toLowerCase() === r.barcode.toLowerCase())) errs.push(`Barcode ${r.barcode} already exists`);
        else if (seenBarcode.has(r.barcode.toLowerCase())) errs.push(`Barcode ${r.barcode} is repeated on row ${seenBarcode.get(r.barcode.toLowerCase())}`);
        else seenBarcode.set(r.barcode.toLowerCase(), r.row);
      }
      if (r.sku) {
        if (snap.products.some((p) => p.sku && p.sku.toLowerCase() === r.sku.toLowerCase())) errs.push(`SKU ${r.sku} already exists`);
        else if (seenSku.has(r.sku.toLowerCase())) errs.push(`SKU ${r.sku} is repeated on row ${seenSku.get(r.sku.toLowerCase())}`);
        else seenSku.set(r.sku.toLowerCase(), r.row);
      }
      if (errs.length) errors[r.row] = errs.join('; ');
    }
    return errors;
  };

  const openImport = () => {
    setImportStep('choose');
    setImportRows([]);
    setImportErrors({});
    setImportResults([]);
    setImportFileName('');
    if (fileRef.current) fileRef.current.value = '';
    setImportOpen(true);
  };

  const onPickImportFile = async (file: File | undefined) => {
    if (!file || !snapshot) return;
    setImportBusy(true);
    setImportErrors({});
    try {
      const rows = await readProductsWorkbook(file);
      const errs = validateImport(rows, snapshot);
      setImportRows(rows);
      setImportErrors(errs);
      setImportFileName(file.name);
      setImportStep('review');
    } catch (err: any) {
      toast.error(err?.message || 'Could not read this file.');
      if (fileRef.current) fileRef.current.value = '';
    } finally {
      setImportBusy(false);
    }
  };

  const runImport = async () => {
    if (!snapshot) return;
    setImportStep('importing');
    const cats = snapshot.categories.filter((c) => c.is_active);
    const subs = snapshot.subcategories.filter((s) => s.is_active);
    const sups = snapshot.suppliers.filter((s) => s.is_active);
    const results: ImportResultRow[] = [];
    for (const r of importRows) {
      if (importErrors[r.row]) {
        results.push({ row: r.row, name: r.name || '(no name)', ok: false, message: importErrors[r.row] });
        continue;
      }
      try {
        const cat = r.category ? cats.find((c) => c.name.toLowerCase() === r.category.toLowerCase()) : undefined;
        const sub = r.subcategory && cat ? subs.find((s) => s.category_id === cat.id && s.name.toLowerCase() === r.subcategory.toLowerCase()) : undefined;
        const sup = r.supplier ? sups.find((s) => s.name.toLowerCase() === r.supplier.toLowerCase()) : undefined;
        await createProductAction({
          name: r.name.trim(),
          product_code: r.product_code || null,
          sku: r.sku || null,
          barcode: r.barcode || null,
          category_id: cat?.id ?? null,
          subcategory_id: sub?.id ?? null,
          brand: r.brand || null,
          model: r.model || null,
          description: r.description || null,
          unit: r.unit || 'Piece',
          purchase_price: Number(r.purchase_price) || 0,
          selling_price: Number(r.selling_price),
          wholesale_price: Number(r.wholesale_price) || 0,
          min_stock_level: Number(r.min_stock_level) || 0,
          initial_stock: Number(r.opening_stock) || 0,
          supplier_id: sup?.id ?? null,
          warranty_period: r.warranty_period || null,
          image_url: null,
          status: 'active',
          custom_fields: {}
        });
        results.push({ row: r.row, name: r.name.trim(), ok: true, message: 'Added' });
      } catch (err: any) {
        results.push({ row: r.row, name: r.name || '(no name)', ok: false, message: err?.message || 'Could not add this product' });
      }
      setImportResults([...results]);
    }
    const ok = results.filter((x) => x.ok).length;
    const failed = results.length - ok;
    toast[ok > 0 ? 'success' : 'error'](`${ok} product(s) added${failed ? `, ${failed} skipped` : ''}.`);
    setImportStep('done');
  };

  if (!snapshot) return null;
  const importOk = importRows.filter((r) => !importErrors[r.row]);
  const importBad = importRows.filter((r) => importErrors[r.row]);
  const applicable = applicableFields(String(form.category_id ?? ''));
  const subOptions = (snapshot.subcategories ?? []).filter((s) => s.is_active && s.category_id === form.category_id).sort((a, b) => a.name.localeCompare(b.name));
  const priceLocked = !!editing && !canChangePrices;

  return (
    <div>
      <PageHeader
        title="Products"
        subtitle="Your catalogue: prices, categories, barcodes, images and custom fields. Archived products stay in history but cannot be sold."
        actions={
          <>
            <Button variant="outline" onClick={() => void onExport()} icon={<Download className="h-4 w-4" />}>
              Export Excel
            </Button>
            {canManage ? (
              <>
                <Button variant="outline" onClick={openImport} icon={<Upload className="h-4 w-4" />}>
                  Import Excel
                </Button>
                <Button onClick={openCreate} icon={<Plus className="h-4 w-4" />}>
                  Add product
                </Button>
              </>
            ) : null}
          </>
        }
      />

      <Card padding={false} className="overflow-hidden">
        <div className="border-b border-ink-100 p-4">
          <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
            <Tabs
              value={tab}
              onChange={setTab}
              tabs={[
                { value: 'active', label: 'Active', count: counts.active },
                { value: 'archived', label: 'Archived', count: counts.archived },
                { value: 'all', label: 'All products', count: counts.all }
              ]}
            />
            <div className="flex flex-wrap items-center gap-2">
              <SearchInput value={search} onChange={setSearch} placeholder="Name, SKU, barcode, brand…" className="w-full sm:w-72" />
              <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} className="w-[190px]" aria-label="Filter by category">
                <option value="">All categories</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
                <option value="__none">Uncategorised</option>
              </Select>
            </div>
          </div>
        </div>

        {filtered.length === 0 ? (
          <EmptyState
            icon={<Package className="h-6 w-6" />}
            title={allProducts.length === 0 ? 'No products in the catalogue yet' : 'No products match these filters'}
            description={
              allProducts.length === 0
                ? canManage
                  ? 'Add products one by one, or download the Excel template, fill it in and import many products at once.'
                  : 'Ask the owner or manager to add products or import them from Excel.'
                : 'Try another tab, category or search word.'
            }
            action={
              canManage && allProducts.length === 0 ? (
                <div className="flex flex-wrap justify-center gap-2">
                  <Button onClick={openCreate} icon={<Plus className="h-4 w-4" />}>
                    Add first product
                  </Button>
                  <Button variant="outline" onClick={openImport} icon={<Upload className="h-4 w-4" />}>
                    Import from Excel
                  </Button>
                </div>
              ) : null
            }
          />
        ) : (
          <div className="scroll-area overflow-x-auto">
            <table className="table-base min-w-[1040px]">
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Category</th>
                  <th className="!text-right">Cost price</th>
                  <th className="!text-right">Selling price</th>
                  <th className="!text-right">Wholesale</th>
                  <th className="!text-right">In stock</th>
                  <th>Status</th>
                  {canManage ? <th className="!text-right">Actions</th> : null}
                </tr>
              </thead>
              <tbody>
                {filtered.map((p) => {
                  const qty = stockOf(p);
                  const reorder = Number(p.min_stock_level) > 0 ? Number(p.min_stock_level) : Number(snapshot.settings.low_stock_threshold) || 5;
                  const low = qty <= reorder;
                  const sub = p.subcategory_id ? subMap.get(p.subcategory_id) : undefined;
                  return (
                    <tr key={p.id}>
                      <td>
                        <div className="flex items-center gap-3">
                          <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-ink-100">
                            {p.image_url ? <img src={p.image_url} alt="" className="h-full w-full object-cover" /> : <Package className="h-5 w-5 text-ink-400" />}
                          </div>
                          <div className="min-w-0">
                            <p className="font-bold text-ink-900">{p.name}</p>
                            <p className="mt-0.5 text-[11px] text-ink-500">
                              {[p.sku ? `SKU ${p.sku}` : null, p.barcode ? `Barcode ${p.barcode}` : null, p.brand].filter(Boolean).join(' · ') || 'No codes yet'}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td>
                        {p.category_id ? catMap.get(p.category_id)?.name ?? '—' : <span className="text-ink-400">Uncategorised</span>}
                        {sub ? <div className="text-[11px] text-ink-500">{sub.name}</div> : null}
                        {p.supplier_id && supplierMap.get(p.supplier_id) ? <div className="text-[11px] text-ink-400">Supplier: {supplierMap.get(p.supplier_id)!.name}</div> : null}
                      </td>
                      <td className="text-right tabular-nums">{formatUGX(p.purchase_price)}</td>
                      <td className="text-right font-bold tabular-nums text-ink-900">{formatUGX(p.selling_price)}</td>
                      <td className="text-right tabular-nums">{Number(p.wholesale_price) > 0 ? formatUGX(p.wholesale_price) : '—'}</td>
                      <td className="text-right">
                        <span className={cx('inline-flex min-w-[58px] justify-center rounded-full px-2.5 py-1 text-xs font-extrabold tabular-nums', qty <= 0 ? 'bg-red-100 text-red-700' : low ? 'bg-amber-100 text-amber-800' : 'bg-mint-50 text-mint-800')}>
                          {qty} {p.unit || 'pcs'}
                        </span>
                      </td>
                      <td>
                        <Badge tone={p.status === 'active' ? 'green' : 'gray'}>{p.status === 'active' ? 'Active' : 'Archived'}</Badge>
                      </td>
                      {canManage ? (
                        <td className="text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <Button size="sm" variant="outline" onClick={() => openEdit(p)} icon={<Pencil className="h-3.5 w-3.5" />}>
                              Edit
                            </Button>
                            {p.status === 'active' ? (
                              <Button size="sm" variant="ghost" onClick={() => setArchiveTarget(p)} icon={<Archive className="h-3.5 w-3.5" />} title="Archive product">
                                Archive
                              </Button>
                            ) : (
                              <Button size="sm" variant="ghost" onClick={() => void doRestore(p)} icon={<RotateCcw className="h-3.5 w-3.5" />}>
                                Restore
                              </Button>
                            )}
                          </div>
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {filtered.length > 0 ? (
          <div className="border-t border-ink-100 bg-ink-50/60 px-4 py-3 text-xs text-ink-500">
            Showing {filtered.length} of {allProducts.length} product(s). Stock quantities come from the local inventory snapshot.
          </div>
        ) : null}
      </Card>

      {/* Add / edit product modal */}
      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={editing ? `Edit product` : 'Add product'}
        subtitle={editing ? editing.name : 'Register a new item for the shop. It becomes available at the POS immediately.'}
        size="2xl"
        closeOnBackdrop={false}
        footer={
          <>
            <Button variant="outline" onClick={() => setFormOpen(false)} disabled={saving}>
              Cancel
            </Button>
            <Button onClick={() => void validateAndSave()} loading={saving} icon={<CheckCircle2 className="h-4 w-4" />}>
              {editing ? 'Save changes' : 'Add product'}
            </Button>
          </>
        }
      >
        <div className="space-y-6">
          {formError ? <Alert tone="error">{formError}</Alert> : null}
          {priceLocked ? <Alert tone="info">Your role can edit product details but cannot change prices. Price fields are locked; ask the owner for the “Change selling prices” permission.</Alert> : null}

          <section>
            <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-ink-500">Product details</h3>
            <div className="grid gap-4 sm:grid-cols-2">
              <Input label="Product name" name="name" value={form.name} onChange={(e) => setField('name', e.target.value)} placeholder="e.g. Tecno Spark 20C 128GB" required className="sm:col-span-2" autoFocus />
              <Select label="Category" name="category_id" value={form.category_id} onChange={(e) => setForm((prev) => ({ ...prev, category_id: e.target.value, subcategory_id: '' }))}>
                <option value="">Uncategorised</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
              <Select label="Subcategory" name="subcategory_id" value={form.subcategory_id} onChange={(e) => setField('subcategory_id', e.target.value)} disabled={!form.category_id || subOptions.length === 0} hint={!form.category_id ? 'Choose a category first' : subOptions.length === 0 ? 'No subcategories under this category yet' : undefined}>
                <option value="">None</option>
                {subOptions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
              <Input label="SKU (internal code)" name="sku" value={form.sku} onChange={(e) => setField('sku', e.target.value)} placeholder="e.g. TEC-SP20C-128" />
              <Input label="Barcode" name="barcode" value={form.barcode} onChange={(e) => setField('barcode', e.target.value)} placeholder="Scan or type the barcode" hint="Used by the POS scan box. Must be unique." />
              <Input label="Product code" name="product_code" value={form.product_code} onChange={(e) => setField('product_code', e.target.value)} placeholder="Optional extra code" />
              <Input label="Brand" name="brand" value={form.brand} onChange={(e) => setField('brand', e.target.value)} placeholder="e.g. Tecno" />
              <Input label="Model" name="model" value={form.model} onChange={(e) => setField('model', e.target.value)} placeholder="e.g. Spark 20C" />
              <Select label="Unit of measure" name="unit" value={form.unit} onChange={(e) => setField('unit', e.target.value)}>
                {Array.from(new Set([...(snapshot.settings.product_units ?? []), form.unit || 'Piece'])).map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </Select>
              <Select label="Preferred supplier" name="supplier_id" value={form.supplier_id} onChange={(e) => setField('supplier_id', e.target.value)}>
                <option value="">None</option>
                {(snapshot.suppliers ?? []).filter((s) => s.is_active).sort((a, b) => a.name.localeCompare(b.name)).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
              <Input label="Warranty period" name="warranty_period" value={form.warranty_period} onChange={(e) => setField('warranty_period', e.target.value)} placeholder="e.g. 6 months" />
              <Textarea label="Description" name="description" value={form.description} onChange={(e) => setField('description', e.target.value)} placeholder="Specs, colour, condition, box contents…" className="sm:col-span-2" />
            </div>
          </section>

          <section>
            <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-ink-500">Product image</h3>
            <div className="flex flex-wrap items-center gap-4 rounded-2xl border border-dashed border-ink-200 p-4">
              <div className="flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-ink-100">
                {form.image_url ? <img src={form.image_url} alt="Product" className="h-full w-full object-cover" /> : <ImagePlus className="h-7 w-7 text-ink-400" />}
              </div>
              <div className="min-w-0 flex-1">
                <input ref={imageRef} type="file" accept="image/*" className="hidden" onChange={(e) => void onPickImage(e.target.files?.[0])} />
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" size="sm" onClick={() => imageRef.current?.click()} loading={imageBusy} icon={<Upload className="h-3.5 w-3.5" />}>
                    {form.image_url ? 'Change image' : 'Upload image'}
                  </Button>
                  {form.image_url ? (
                    <Button variant="ghost" size="sm" onClick={() => setField('image_url', '')} icon={<Trash2 className="h-3.5 w-3.5" />}>
                      Remove
                    </Button>
                  ) : null}
                </div>
                <p className="mt-2 text-xs leading-relaxed text-ink-500">The picture is resized on this device to about 600 px and stored with the product, so it works offline. One main image per product is used at the POS and on product lists.</p>
              </div>
            </div>
          </section>

          <section>
            <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-ink-500">Prices &amp; stock</h3>
            <div className="grid gap-4 sm:grid-cols-3">
              <Input label="Purchase price (UGX)" name="purchase_price" type="number" inputMode="decimal" min={0} step="100" value={form.purchase_price} onChange={(e) => setField('purchase_price', e.target.value)} disabled={priceLocked} required hint="Cost from supplier. Used for profit." />
              <Input label="Selling price (UGX)" name="selling_price" type="number" inputMode="decimal" min={0} step="100" value={form.selling_price} onChange={(e) => setField('selling_price', e.target.value)} disabled={priceLocked} required hint="Retail price used at the POS." />
              <Input label="Wholesale price (UGX)" name="wholesale_price" type="number" inputMode="decimal" min={0} step="100" value={form.wholesale_price} onChange={(e) => setField('wholesale_price', e.target.value)} disabled={priceLocked} hint="Optional. For reference on the product card." />
              <Input label="Minimum stock level (reorder level)" name="min_stock_level" type="number" inputMode="numeric" min={0} step="1" value={form.min_stock_level} onChange={(e) => setField('min_stock_level', e.target.value)} hint="Low-stock alerts start at or below this quantity." />
              {!editing ? (
                <Input label="Opening stock quantity" name="initial_stock" type="number" inputMode="decimal" min={0} step="1" value={form.initial_stock} onChange={(e) => setField('initial_stock', e.target.value)} hint="Stock already on the shelf. Recorded as opening stock." />
              ) : (
                <div className="rounded-xl border border-ink-100 bg-ink-50 px-3.5 py-3">
                  <p className="text-[13px] font-semibold text-ink-700">Current stock on this device</p>
                  <p className="mt-1 text-xl font-extrabold text-ink-900">
                    {editing ? stockOf(editing) : 0} <span className="text-sm font-semibold text-ink-500">{editing?.unit || form.unit}</span>
                  </p>
                  <p className="mt-1 text-[11px] leading-relaxed text-ink-500">Use Inventory → Adjust stock, or record a purchase, to change stock for an existing product.</p>
                </div>
              )}
            </div>
          </section>

          {applicable.length > 0 ? (
            <section>
              <h3 className="mb-1 text-xs font-bold uppercase tracking-wider text-ink-500">Extra product fields</h3>
              <p className="mb-3 text-xs text-ink-500">Defined by the owner in Categories → Custom product fields{form.category_id ? ' for this category and all categories' : ''}.</p>
              <div className="grid gap-4 sm:grid-cols-2">
                {applicable.map((def) => {
                  const key = `cf_${def.key}`;
                  const val = form[key];
                  if (def.data_type === 'boolean') {
                    return (
                      <label key={def.id} className="flex cursor-pointer items-center gap-3 rounded-xl border border-ink-200 px-3.5 py-3 text-sm font-semibold text-ink-700">
                        <input type="checkbox" checked={!!val} onChange={(e) => setField(key, e.target.checked)} className="h-4 w-4 rounded border-ink-300 text-brand-600 focus:ring-brand-500" />
                        {def.name} {def.required ? <span className="text-red-500">*</span> : null}
                      </label>
                    );
                  }
                  if (def.data_type === 'select') {
                    return (
                      <Select key={def.id} label={def.name} required={def.required} value={val ?? ''} onChange={(e) => setField(key, e.target.value)}>
                        <option value="">Not set</option>
                        {(def.options ?? []).map((o) => (
                          <option key={o} value={o}>
                            {o}
                          </option>
                        ))}
                      </Select>
                    );
                  }
                  return <Input key={def.id} label={def.name} required={def.required} type={def.data_type === 'number' ? 'number' : 'text'} inputMode={def.data_type === 'number' ? 'decimal' : undefined} value={val ?? ''} onChange={(e) => setField(key, e.target.value)} />;
                })}
              </div>
            </section>
          ) : null}
        </div>
      </Modal>

      <ConfirmDialog
        open={!!archiveTarget}
        onClose={() => setArchiveTarget(null)}
        onConfirm={doArchive}
        loading={archiving}
        title="Archive this product?"
        confirmLabel="Archive product"
        message={
          <div className="space-y-2">
            <p>
              <strong>{archiveTarget?.name}</strong> will be hidden from the POS and from the active product list. Past sales, stock movements and reports keep it.
            </p>
            <p>You can restore it at any time from the Archived tab.</p>
          </div>
        }
      />

      {/* Import modal */}
      <Modal
        open={importOpen}
        onClose={() => (importStep === 'importing' ? undefined : setImportOpen(false))}
        closeOnBackdrop={importStep !== 'importing'}
        title="Import products from Excel"
        subtitle="Add many products at once from the OJ template. Products are queued on this device and sync automatically."
        size="2xl"
        footer={
          importStep === 'choose' ? (
            <>
              <Button variant="outline" onClick={() => setImportOpen(false)}>
                Cancel
              </Button>
              <Button variant="secondary" onClick={() => void downloadProductTemplate(snapshot.settings).catch((e) => toast.error(e?.message || 'Could not create the template.'))} icon={<Download className="h-4 w-4" />}>
                Download template
              </Button>
              <Button onClick={() => fileRef.current?.click()} loading={importBusy} icon={<Upload className="h-4 w-4" />}>
                Choose Excel file
              </Button>
            </>
          ) : importStep === 'review' ? (
            <>
              <Button variant="outline" onClick={() => setImportStep('choose')}>
                Choose another file
              </Button>
              <Button onClick={() => void runImport()} disabled={importOk.length === 0} icon={<Upload className="h-4 w-4" />}>
                Import {importOk.length} valid product{importOk.length === 1 ? '' : 's'}
              </Button>
            </>
          ) : importStep === 'importing' ? (
            <div className="flex items-center gap-2 text-sm text-ink-500">
              <Spinner /> Adding products, please wait…
            </div>
          ) : (
            <Button onClick={() => setImportOpen(false)}>Done</Button>
          )
        }
      >
        <input ref={fileRef} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="hidden" onChange={(e) => void onPickImportFile(e.target.files?.[0])} />

        {importStep === 'choose' ? (
          <div className="space-y-4">
            <Alert tone="info" title="Use the template for best results">
              Column headers must stay exactly as in the template: <strong>Product Name</strong>, <strong>Selling Price</strong> and the optional columns. Category, subcategory and supplier names must already exist. Rows with problems are skipped and shown to you before anything is imported.
            </Alert>
            <button type="button" onClick={() => fileRef.current?.click()} className="flex w-full flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-ink-200 px-4 py-10 text-center transition hover:border-brand-400 hover:bg-brand-50/40">
              <FileSpreadsheet className="h-9 w-9 text-brand-500" />
              <span className="text-sm font-bold text-ink-800">Click to choose your .xlsx file</span>
              <span className="text-xs text-ink-500">Up to 2000 products and 15 MB per file</span>
            </button>
            <ol className="list-decimal space-y-1.5 pl-5 text-xs leading-relaxed text-ink-600">
              <li>Download the template and open it in Excel, LibreOffice Calc or Google Sheets.</li>
              <li>Replace the example rows with your products and save as .xlsx.</li>
              <li>Choose the file here. Review valid and skipped rows, then import.</li>
            </ol>
          </div>
        ) : null}

        {importStep === 'review' && snapshot ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Badge tone="blue">{importFileName}</Badge>
              <Badge tone="green">{importOk.length} ready to import</Badge>
              {importBad.length > 0 ? <Badge tone="red">{importBad.length} will be skipped</Badge> : null}
            </div>
            {importBad.length > 0 ? <Alert tone="warning">Rows with problems are skipped and listed at the bottom. You can import the valid rows now and fix the others later.</Alert> : null}
            <div className="scroll-area max-h-[46vh] overflow-auto rounded-xl border border-ink-100">
              <table className="table-base min-w-[820px]">
                <thead>
                  <tr>
                    <th>Row</th>
                    <th>Product</th>
                    <th>Category</th>
                    <th className="!text-right">Cost</th>
                    <th className="!text-right">Selling</th>
                    <th className="!text-right">Opening stock</th>
                    <th>Result</th>
                  </tr>
                </thead>
                <tbody>
                  {importRows.slice(0, 200).map((r) => {
                    const err = importErrors[r.row];
                    return (
                      <tr key={r.row} className={err ? 'bg-red-50/50' : undefined}>
                        <td className="text-xs text-ink-500">{r.row}</td>
                        <td className="font-semibold text-ink-900">
                          {r.name || <span className="text-red-600">(no name)</span>}
                          {r.sku ? <div className="text-[11px] font-normal text-ink-500">SKU {r.sku}</div> : null}
                        </td>
                        <td>{r.category || <span className="text-ink-400">—</span>}</td>
                        <td className="text-right tabular-nums">{Number.isFinite(r.purchase_price) ? formatUGX(r.purchase_price) : '—'}</td>
                        <td className="text-right font-semibold tabular-nums">{Number.isFinite(r.selling_price) ? formatUGX(r.selling_price) : '—'}</td>
                        <td className="text-right tabular-nums">{Number.isFinite(r.opening_stock) ? r.opening_stock : '—'}</td>
                        <td>{err ? <span className="text-xs font-semibold text-red-700">{err}</span> : <Badge tone="green">Ready</Badge>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {importRows.length > 200 ? <p className="text-xs text-ink-500">Showing the first 200 of {importRows.length} rows. All valid rows will be imported.</p> : null}
            {importBad.length > 0 ? (
              <div className="rounded-xl border border-red-200 bg-red-50 p-3">
                <p className="mb-1.5 text-xs font-bold text-red-800">Skipped rows and why ({importBad.length})</p>
                <ul className="scroll-area max-h-40 space-y-1 overflow-y-auto text-xs text-red-800">
                  {importBad.map((r) => (
                    <li key={r.row}>
                      <strong>Row {r.row}{r.name ? ` · ${r.name}` : ''}:</strong> {importErrors[r.row]}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}

        {importStep === 'importing' ? (
          <div className="space-y-3">
            <p className="text-sm text-ink-600">
              Added {importResults.filter((r) => r.ok).length} of {importRows.length} row(s)…
            </p>
            <div className="h-2 overflow-hidden rounded-full bg-ink-100">
              <div className="h-full rounded-full bg-brand-500 transition-all" style={{ width: `${importRows.length ? Math.round((importResults.length / importRows.length) * 100) : 0}%` }} />
            </div>
            <p className="text-xs text-ink-500">Keep this window open. Large imports can take a little while.</p>
          </div>
        ) : null}

        {importStep === 'done' ? (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-2xl bg-mint-50 p-4 text-center">
                <p className="text-2xl font-extrabold text-mint-700">{importResults.filter((r) => r.ok).length}</p>
                <p className="text-xs font-semibold text-mint-800">Products added</p>
              </div>
              <div className="rounded-2xl bg-red-50 p-4 text-center">
                <p className="text-2xl font-extrabold text-red-700">{importResults.filter((r) => !r.ok).length}</p>
                <p className="text-xs font-semibold text-red-800">Rows skipped</p>
              </div>
            </div>
            <p className="text-sm leading-relaxed text-ink-600">
              Added products are saved on this device and will sync to the shop server automatically. Open <strong>Sync Center</strong> to see pending changes. If two devices edited the same barcode, the server may flag one for review.
            </p>
            {importResults.some((r) => !r.ok) ? (
              <div className="rounded-xl border border-red-200 bg-red-50 p-3">
                <p className="mb-1.5 text-xs font-bold text-red-800">Skipped rows</p>
                <ul className="scroll-area max-h-48 space-y-1 overflow-y-auto text-xs text-red-800">
                  {importResults.filter((r) => !r.ok).map((r) => (
                    <li key={r.row}>
                      <strong>Row {r.row}{r.name ? ` · ${r.name}` : ''}:</strong> {r.message}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
