import type { AppSettings, Category, Product, Subcategory, Supplier } from '../../shared/types';
import { formatDate, formatUGX } from '../../shared/calc';
import { downloadBlob } from './files';

export interface ProductImportRow {
  row: number;
  name: string;
  sku: string;
  barcode: string;
  product_code: string;
  category: string;
  subcategory: string;
  brand: string;
  model: string;
  description: string;
  unit: string;
  purchase_price: number;
  selling_price: number;
  wholesale_price: number;
  min_stock_level: number;
  opening_stock: number;
  supplier: string;
  warranty_period: string;
}

const HEADER_MAP: Record<string, keyof Omit<ProductImportRow, 'row'>> = {
  'product name': 'name',
  name: 'name',
  sku: 'sku',
  barcode: 'barcode',
  'product code': 'product_code',
  product_code: 'product_code',
  category: 'category',
  subcategory: 'subcategory',
  brand: 'brand',
  model: 'model',
  description: 'description',
  unit: 'unit',
  'purchase price': 'purchase_price',
  purchase_price: 'purchase_price',
  'selling price': 'selling_price',
  selling_price: 'selling_price',
  'wholesale price': 'wholesale_price',
  wholesale_price: 'wholesale_price',
  'minimum stock': 'min_stock_level',
  'min stock level': 'min_stock_level',
  min_stock_level: 'min_stock_level',
  'opening stock': 'opening_stock',
  opening_stock: 'opening_stock',
  supplier: 'supplier',
  'warranty period': 'warranty_period',
  warranty_period: 'warranty_period'
};

const NUMERIC_FIELDS = new Set(['purchase_price', 'selling_price', 'wholesale_price', 'min_stock_level', 'opening_stock', 'barcode', 'product_code']);

function cellValue(v: any): any {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') {
    if (v instanceof Date) return v;
    if ('result' in v) return v.result ?? '';
    if ('text' in v) return v.text ?? '';
    if (Array.isArray(v.richText)) return v.richText.map((t: any) => t.text ?? '').join('');
  }
  return v;
}

async function loadExcel(): Promise<any> {
  const mod: any = await import('exceljs');
  return mod.default ?? mod;
}

const TEMPLATE_COLUMNS: Array<{ label: string; key: keyof Omit<ProductImportRow, 'row'>; width: number; example: string | number; hint: string }> = [
  { label: 'Product Name', key: 'name', width: 30, example: 'Anker PowerCore 10000mAh', hint: 'Required. The name shown on the POS and receipts.' },
  { label: 'SKU', key: 'sku', width: 16, example: 'ANK-PC10K', hint: 'Optional internal code.' },
  { label: 'Barcode', key: 'barcode', width: 18, example: '6001234567890', hint: 'Optional. Scanned at the POS. Store as text if it has leading zeros.' },
  { label: 'Product Code', key: 'product_code', width: 16, example: 'OJ-0001', hint: 'Optional extra code.' },
  { label: 'Category', key: 'category', width: 24, example: 'Power Banks', hint: 'Optional. Must match an existing category name.' },
  { label: 'Subcategory', key: 'subcategory', width: 20, example: '', hint: 'Optional. Must belong to the category (and the category must be given).' },
  { label: 'Brand', key: 'brand', width: 16, example: 'Anker', hint: 'Optional.' },
  { label: 'Model', key: 'model', width: 18, example: 'A1263', hint: 'Optional.' },
  { label: 'Description', key: 'description', width: 30, example: 'Fast-charging power bank, black', hint: 'Optional.' },
  { label: 'Unit', key: 'unit', width: 10, example: 'Piece', hint: 'Optional. Defaults to Piece.' },
  { label: 'Purchase Price', key: 'purchase_price', width: 15, example: 65000, hint: 'UGX cost price. Used for profit and stock value.' },
  { label: 'Selling Price', key: 'selling_price', width: 15, example: 95000, hint: 'Required. UGX retail price; zero is allowed for free items.' },
  { label: 'Wholesale Price', key: 'wholesale_price', width: 15, example: 88000, hint: 'Optional. Shown on the product card.' },
  { label: 'Min Stock Level', key: 'min_stock_level', width: 14, example: 3, hint: 'Optional reorder level for low-stock alerts.' },
  { label: 'Opening Stock', key: 'opening_stock', width: 14, example: 10, hint: 'Optional quantity to add as opening stock.' },
  { label: 'Supplier', key: 'supplier', width: 22, example: '', hint: 'Optional. Must match an existing supplier name.' },
  { label: 'Warranty Period', key: 'warranty_period', width: 16, example: '6 months', hint: 'Optional text, e.g. “6 months”.' }
];

export async function downloadProductTemplate(settings: AppSettings): Promise<void> {
  const ExcelJS = await loadExcel();
  const wb = new ExcelJS.Workbook();
  wb.creator = settings.business_name;

  const info = wb.addWorksheet('Instructions');
  info.columns = [{ width: 110 }];
  const lines: Array<[string, boolean?]> = [
    [`${settings.business_name} — Product import template`, true],
    [`Generated ${formatDate(new Date(), true)}`, false],
    ['', false],
    ['HOW TO USE THIS FILE', true],
    ['1. Open the "Products" sheet. Row 1 is the header — do not rename or reorder the columns.', false],
    ['2. Replace the example rows with your real products. Delete extra example rows you do not need.', false],
    ['3. Leave optional cells blank. Do not leave a row with only a name and no selling price.', false],
    ['4. Category, Subcategory and Supplier must already exist in the system with the same spelling.', false],
    ['   Tip: create missing categories/suppliers first, or import in batches after adding them.', false],
    ['5. Prices are in Uganda Shillings (UGX), whole numbers. Do not type "UGX" or commas in price cells.', false],
    ['6. Save the file as Excel Workbook (.xlsx). Then go to Products → Import Excel and choose the file.', false],
    ['7. The import adds products to the offline queue and syncs them like products added by hand.', false],
    ['', false],
    ['COLUMN NOTES', true],
    ...TEMPLATE_COLUMNS.map((c) => [`${c.label}${c.key === 'name' || c.key === 'selling_price' ? ' (REQUIRED)' : ''}: ${c.hint}`, false] as [string, boolean?]),
    ['', false],
    ['If a row has a problem (missing name, invalid price, unknown category), that row is skipped and listed in the import result. Other valid rows still import.', false]
  ];
  lines.forEach(([text, bold], i) => {
    const cell = info.getCell(i + 1, 1);
    cell.value = text;
    cell.font = { bold: !!bold, size: bold ? 12 : 10.5, color: { argb: bold ? 'FF0B1220' : 'FF334155' } };
    cell.alignment = { wrapText: true, vertical: 'top' };
  });

  const ws = wb.addWorksheet('Products');
  ws.addRow(TEMPLATE_COLUMNS.map((c) => c.label));
  const header = ws.getRow(1);
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.height = 22;
  header.eachCell((cell: any) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF16233F' } };
    cell.alignment = { vertical: 'middle', horizontal: 'left' };
  });
  const exampleRow = TEMPLATE_COLUMNS.map((c) => (typeof c.example === 'number' && (c.key === 'barcode' || c.key === 'product_code') ? String(c.example) : c.example));
  const r2 = ws.addRow(exampleRow);
  r2.font = { italic: true, color: { argb: 'FF64748B' } };
  // A second example to show an optional row.
  ws.addRow(['USB-C Fast Charger 25W', '', '6009876543210', '', 'Chargers', '', 'Generic', '25W PD', 'Wall charger with USB-C cable', 'Piece', 18000, 32000, 29000, 5, 24, '', '3 months']);
  ws.getRow(3).font = { italic: true, color: { argb: 'FF64748B' } };
  TEMPLATE_COLUMNS.forEach((c, i) => {
    ws.getColumn(i + 1).width = c.width;
    if (c.key === 'barcode' || c.key === 'product_code') ws.getColumn(i + 1).numFmt = '@';
  });
  ws.views = [{ state: 'frozen', ySplit: 1 }];

  const buffer = await wb.xlsx.writeBuffer();
  downloadBlob(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'OJ-products-import-template.xlsx');
}

export async function readProductsWorkbook(file: File): Promise<ProductImportRow[]> {
  if (!/\.xlsx$/i.test(file.name)) throw new Error('Choose an Excel workbook (.xlsx). Old .xls files are not supported — save as .xlsx first.');
  if (file.size > 15 * 1024 * 1024) throw new Error('This file is larger than 15 MB. Split it into smaller files.');
  const ExcelJS = await loadExcel();
  const wb = new ExcelJS.Workbook();
  const buf = await file.arrayBuffer();
  try {
    await wb.xlsx.load(buf);
  } catch {
    throw new Error('Could not read this workbook. Make sure it is a valid .xlsx file and is not password-protected.');
  }
  const ws = wb.getWorksheet('Products') ?? wb.worksheets[0];
  if (!ws) throw new Error('The workbook has no sheets.');
  const headerRow = ws.getRow(1);
  const map: Record<number, keyof Omit<ProductImportRow, 'row'>> = {};
  headerRow.eachCell({ includeEmpty: false }, (cell: any, col: number) => {
    const raw = String(cellValue(cell.value) ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
    const key = HEADER_MAP[raw];
    if (key) map[col] = key;
  });
  const mapped = Object.values(map);
  if (!mapped.includes('name') || !mapped.includes('selling_price')) {
    throw new Error('The header row must include at least "Product Name" and "Selling Price". Download the template again and keep the headers as they are.');
  }
  const rows: ProductImportRow[] = [];
  const last = Math.min(ws.actualRowCount + 1, 5000);
  for (let r = 2; r <= last; r++) {
    const row = ws.getRow(r);
    const out: any = {
      row: r,
      name: '',
      sku: '',
      barcode: '',
      product_code: '',
      category: '',
      subcategory: '',
      brand: '',
      model: '',
      description: '',
      unit: '',
      purchase_price: 0,
      selling_price: 0,
      wholesale_price: 0,
      min_stock_level: 0,
      opening_stock: 0,
      supplier: '',
      warranty_period: ''
    };
    let any = false;
    for (const [colStr, key] of Object.entries(map)) {
      const col = Number(colStr);
      const v = cellValue(row.getCell(col).value);
      if (v === '' || v === null || v === undefined) continue;
      any = true;
      if (NUMERIC_FIELDS.has(key)) {
        if (key === 'barcode' || key === 'product_code') {
          out[key] = String(v).trim().replace(/\.0+$/, '');
        } else {
          const n = typeof v === 'number' ? v : Number(String(v).replace(/[,\s]/g, ''));
          out[key] = n;
        }
      } else {
        out[key] = String(v).trim();
      }
    }
    if (!any) continue;
    rows.push(out as ProductImportRow);
  }
  if (rows.length === 0) throw new Error('No product rows were found under the header row.');
  if (rows.length > 2000) throw new Error(`This file has ${rows.length} product rows. Import at most 2000 products at a time.`);
  return rows;
}

export interface ImportResultRow {
  row: number;
  name: string;
  ok: boolean;
  message: string;
}

export async function exportProductsExcel(args: {
  settings: AppSettings;
  products: Product[];
  categories: Category[];
  subcategories: Subcategory[];
  suppliers: Supplier[];
  stockByProduct: Map<string, { qty: number; avg_cost: number }>;
}): Promise<void> {
  const ExcelJS = await loadExcel();
  const wb = new ExcelJS.Workbook();
  wb.creator = args.settings.business_name;
  const ws = wb.addWorksheet('Products');
  const catName = new Map(args.categories.map((c) => [c.id, c.name]));
  const subName = new Map(args.subcategories.map((s) => [s.id, s.name]));
  const supName = new Map(args.suppliers.map((s) => [s.id, s.name]));

  ws.addRow(TEMPLATE_COLUMNS.map((c) => c.label));
  const header = ws.getRow(1);
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.eachCell((cell: any) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF16233F' } };
    cell.alignment = { vertical: 'middle' };
  });
  for (const p of args.products) {
    const stock = args.stockByProduct.get(p.id);
    ws.addRow([
      p.name,
      p.sku ?? '',
      p.barcode ?? '',
      p.product_code ?? '',
      p.category_id ? catName.get(p.category_id) ?? '' : '',
      p.subcategory_id ? subName.get(p.subcategory_id) ?? '' : '',
      p.brand ?? '',
      p.model ?? '',
      p.description ?? '',
      p.unit ?? 'Piece',
      Number(p.purchase_price) || 0,
      Number(p.selling_price) || 0,
      Number(p.wholesale_price) || 0,
      Number(p.min_stock_level) || 0,
      stock?.qty ?? p.quantity ?? 0,
      p.supplier_id ? supName.get(p.supplier_id) ?? '' : '',
      p.warranty_period ?? ''
    ]);
  }
  TEMPLATE_COLUMNS.forEach((c, i) => {
    ws.getColumn(i + 1).width = c.width;
    if (c.key === 'barcode' || c.key === 'product_code') ws.getColumn(i + 1).numFmt = '@';
  });
  ws.views = [{ state: 'frozen', ySplit: 1 }];

  // Extra reference sheet with live stock value (not re-imported).
  const stockSheet = wb.addWorksheet('Stock Value');
  stockSheet.columns = [{ width: 38 }, { width: 14 }, { width: 16 }, { width: 18 }, { width: 12 }];
  stockSheet.addRow(['Product', 'Status', 'Stock qty', 'Avg cost (UGX)', 'Stock value']);
  stockSheet.getRow(1).font = { bold: true };
  for (const p of args.products) {
    const inv = args.stockByProduct.get(p.id);
    const qty = inv?.qty ?? p.quantity ?? 0;
    const cost = inv?.avg_cost ?? p.purchase_price ?? 0;
    stockSheet.addRow([p.name, p.status, qty, Number(cost) || 0, Math.round(qty * (Number(cost) || 0))]);
  }
  const buffer = await wb.xlsx.writeBuffer();
  downloadBlob(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `OJ-products-${formatDate(new Date()).replace(/[^0-9a-zA-Z]+/g, '-')}.xlsx`);
  void formatUGX;
}
