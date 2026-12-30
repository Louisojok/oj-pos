import { PAYMENT_METHOD_LABELS, formatDate, formatUGX } from '../../shared/calc';
import type { AppSettings, Payment, Sale, SaleItem } from '../../shared/types';

export interface ReceiptDoc {
  sale: Sale;
  items: SaleItem[];
  payments: Payment[];
  settings: AppSettings;
  cashierName: string;
  customerName?: string;
  customerPhone?: string | null;
  paper: '80mm' | 'a4';
}

function esc(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function money(n: number): string {
  return 'UGX ' + new Intl.NumberFormat('en-UG', { maximumFractionDigits: 0 }).format(Math.round(Number(n) || 0));
}

function logoSrc(settings: AppSettings): string | null {
  const logo = settings.business_logo || '';
  if (!settings.receipt_show_logo) return null;
  if (logo.startsWith('data:')) return logo;
  if (logo.startsWith('/')) {
    try {
      if (typeof window !== 'undefined') return `${window.location.origin}${logo}`;
    } catch {
      return null;
    }
  }
  return null;
}

export function buildReceiptDoc(args: {
  sale: Sale;
  items: SaleItem[];
  payments: Payment[];
  settings: AppSettings;
  cashierName?: string;
  customerName?: string | null;
  customerPhone?: string | null;
  paper?: '80mm' | 'a4';
}): ReceiptDoc {
  return {
    sale: args.sale,
    items: args.items,
    payments: args.payments,
    settings: args.settings,
    cashierName: args.cashierName || args.sale.cashier_name || 'Staff',
    customerName: args.customerName || args.sale.customer_name || undefined,
    customerPhone: args.customerPhone ?? undefined,
    paper: args.paper || args.settings.receipt_paper || '80mm'
  };
}

export function receiptHtml(d: ReceiptDoc): string {
  const { sale, items, settings, cashierName, customerName, customerPhone, paper } = d;
  const isThermal = paper !== 'a4';
  const isPending = sale.status === 'pending_credit';
  const isRejected = sale.status === 'rejected';
  const showTax = !!settings.receipt_show_tax && (sale.tax_amount > 0 || !!settings.tax_enabled);
  const logo = logoSrc(settings);

  // Payments shown on the receipt: completed tenders, or the up-front tenders sent with a pending credit request.
  const payRows: Array<{ method: string; amount: number; reference?: string | null }> = [];
  if (isPending) {
    for (const p of sale.pending_payments ?? []) payRows.push({ method: PAYMENT_METHOD_LABELS[p.method] || p.method, amount: p.amount, reference: p.reference });
  } else if (!isRejected) {
    for (const p of d.payments) payRows.push({ method: PAYMENT_METHOD_LABELS[p.method] || p.method, amount: p.amount, reference: p.reference });
  }
  // A refunded sale keeps its original item and payment lines for the record, under the refund banner.
  const paidNow = isPending ? (sale.pending_payments ?? []).reduce((s, p) => s + Number(p.amount), 0) : Number(sale.amount_paid) || 0;
  const credit = Number(sale.credit_amount) || 0;

  const itemRows = items
    .map(
      (it) => `
        <tr>
          <td class="item-name">${esc(it.product_name)}${it.product_sku ? `<div class="sku">${esc(it.product_sku)}</div>` : ''}</td>
          <td class="num">${Number(it.quantity)}</td>
          <td class="num">${Math.round(Number(it.unit_price)).toLocaleString('en-UG')}</td>
          <td class="num">${Math.round(Number(it.line_total)).toLocaleString('en-UG')}</td>
        </tr>`
    )
    .join('');

  const refundAmount = Number(sale.refund_amount ?? 0);
  const refundText =
    refundAmount > 0.009
      ? `${money(refundAmount)} paid back to the customer`
      : 'No money was paid back to the customer';
  const statusBanner = isPending
    ? `<div class="banner pending">CREDIT SALE — WAITING FOR OWNER APPROVAL<br/><span>Goods are not released and the debt is not active until the owner approves.</span></div>`
    : isRejected
      ? `<div class="banner rejected">CREDIT REQUEST REJECTED — NOT A VALID SALE</div>`
      : sale.status === 'reversed'
        ? `<div class="banner rejected">SALE REFUNDED<br/><span>${refundText}${sale.refunded_at ? ` on ${esc(formatDate(sale.refunded_at, true))}` : ''}.${sale.refund_reason ? ` Reason: ${esc(sale.refund_reason)}` : ''}</span></div>`
        : '';

  const totalsRows: string[] = [];
  totalsRows.push(`<tr><td>Subtotal</td><td class="num">${money(sale.subtotal)}</td></tr>`);
  if (Number(sale.discount) > 0) totalsRows.push(`<tr><td>Discount</td><td class="num">− ${money(sale.discount)}</td></tr>`);
  if (showTax) totalsRows.push(`<tr><td>Tax${settings.tax_inclusive ? ' (included)' : ''}${settings.tax_enabled ? ` ${Number(settings.tax_rate) || 0}%` : ''}</td><td class="num">${money(sale.tax_amount)}</td></tr>`);
  totalsRows.push(`<tr class="grand"><td>TOTAL</td><td class="num">${money(sale.total)}</td></tr>`);
  if (!isRejected) {
    for (const p of payRows) totalsRows.push(`<tr><td>Paid · ${esc(p.method)}${p.reference ? ` <span class="ref">(${esc(p.reference)})</span>` : ''}</td><td class="num">${money(p.amount)}</td></tr>`);
    if (paidNow > 0 && payRows.length === 0) totalsRows.push(`<tr><td>Paid</td><td class="num">${money(paidNow)}</td></tr>`);
    if (paidNow > 0 && credit > 0) totalsRows.push(`<tr><td>Paid today</td><td class="num">${money(paidNow)}</td></tr>`);
    else if (paidNow <= 0 && credit <= 0 && payRows.length > 0) totalsRows.push(`<tr><td>Amount paid</td><td class="num">${money(sale.amount_paid)}</td></tr>`);
    if (credit > 0) totalsRows.push(`<tr class="due"><td>${isPending ? 'Credit requested' : 'Balance on credit'}</td><td class="num">${money(credit)}</td></tr>`);
  }

  const css = `
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; background: #fff; color: #111827; font-family: 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    body { padding: ${isThermal ? '6mm 4mm' : '14mm'}; width: ${isThermal ? '80mm' : '210mm'}; margin: 0 auto; font-size: ${isThermal ? '10.5px' : '12.5px'}; line-height: 1.45; }
    .center { text-align: center; }
    .logo { max-height: 58px; max-width: 130px; object-fit: contain; margin: 0 auto 6px; display: block; }
    .biz { font-size: ${isThermal ? '15px' : '21px'}; font-weight: 800; letter-spacing: 0.02em; line-height: 1.2; }
    .meta { color: #4b5563; font-size: ${isThermal ? '9.5px' : '11.5px'}; margin-top: 3px; }
    .rule { border-top: 1.5px dashed #9ca3af; margin: 10px 0; }
    .rule.solid { border-top-style: solid; border-color: #e5e7eb; }
    .doc-title { font-size: ${isThermal ? '12px' : '15px'}; font-weight: 800; letter-spacing: 0.12em; margin: 2px 0 8px; }
    .info { display: flex; justify-content: space-between; gap: 10px; font-size: ${isThermal ? '10px' : '12px'}; }
    .info div { min-width: 0; }
    .info .right { text-align: right; }
    .muted { color: #6b7280; }
    table { width: 100%; border-collapse: collapse; }
    .items th { font-size: ${isThermal ? '9px' : '11px'}; text-transform: uppercase; letter-spacing: 0.05em; color: #4b5563; border-bottom: 1px solid #111827; padding: 4px 2px; text-align: left; }
    .items td { padding: 5px 2px; border-bottom: 1px dotted #d1d5db; vertical-align: top; }
    .items th.num, .items td.num { text-align: right; white-space: nowrap; }
    .item-name { padding-right: 6px; word-break: break-word; }
    .sku { color: #6b7280; font-size: 0.85em; }
    .num { font-variant-numeric: tabular-nums; white-space: nowrap; }
    .totals { margin-top: 8px; width: 100%; }
    .totals td { padding: 2.5px 0; }
    .totals .num { text-align: right; padding-left: 8px; }
    .totals .grand td { font-weight: 800; font-size: ${isThermal ? '13px' : '15px'}; border-top: 1.5px solid #111827; padding-top: 6px; }
    .totals .due td { font-weight: 700; color: #9a3412; }
    .ref { color: #6b7280; font-size: 0.9em; }
    .banner { border: 1.5px solid #b45309; background: #fffbeb; color: #92400e; text-align: center; font-weight: 800; padding: 7px 8px; margin: 9px 0; font-size: ${isThermal ? '10px' : '12px'}; border-radius: 4px; letter-spacing: 0.03em; }
    .banner span { font-weight: 500; font-size: 0.9em; letter-spacing: 0; }
    .banner.rejected { border-color: #b91c1c; background: #fef2f2; color: #991b1b; }
    .footer { margin-top: 12px; text-align: center; font-size: ${isThermal ? '9.5px' : '11px'}; color: #374151; }
    .footer .thanks { font-weight: 700; color: #111827; margin-bottom: 2px; }
    .credit-note { font-size: ${isThermal ? '9px' : '10.5px'}; color: #6b7280; margin-top: 8px; text-align: center; }
    @page { size: ${isThermal ? '80mm auto' : 'A4'}; margin: ${isThermal ? '2mm' : '10mm'}; }
    @media print { body { padding: ${isThermal ? '2mm' : '0'}; width: ${isThermal ? '76mm' : 'auto'}; } tr, .banner { break-inside: avoid; page-break-inside: avoid; } thead { display: table-header-group; } }
  `;

  return `<!doctype html>
<html><head><meta charset="utf-8"/><title>${esc(sale.receipt_no)} — ${esc(settings.business_name)}</title><style>${css}</style></head>
<body>
  <div class="center">
    ${logo ? `<img class="logo" src="${esc(logo)}" alt=""/>` : ''}
    <div class="biz">${esc(settings.business_name)}</div>
    <div class="meta">${esc(settings.business_address)}</div>
    <div class="meta">Tel: ${esc(settings.business_phone)}${settings.business_email ? ` · ${esc(settings.business_email)}` : ''}</div>
    ${settings.tax_number ? `<div class="meta">TIN: ${esc(settings.tax_number)}</div>` : ''}
  </div>
  <div class="rule"></div>
  <div class="doc-title center">${isPending || isRejected ? 'CREDIT SALE REQUEST' : settings.tax_enabled && settings.tax_number ? 'TAX INVOICE / RECEIPT' : 'SALES RECEIPT'}</div>
  ${statusBanner}
  <div class="info">
    <div>
      <div><span class="muted">Receipt:</span> <strong>${esc(sale.receipt_no)}</strong></div>
      <div><span class="muted">Date:</span> ${esc(formatDate(sale.sold_at, true))}</div>
      <div><span class="muted">Served by:</span> ${esc(cashierName)}</div>
    </div>
    <div class="right">
      ${customerName ? `<div><span class="muted">Customer:</span> <strong>${esc(customerName)}</strong></div>` : ''}
      ${customerPhone ? `<div><span class="muted">Tel:</span> ${esc(customerPhone)}</div>` : ''}
      ${sale.due_date && (credit > 0 || isPending) ? `<div><span class="muted">Due date:</span> ${esc(formatDate(sale.due_date))}</div>` : ''}
    </div>
  </div>
  <div class="rule"></div>
  <table class="items">
    <thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Price</th><th class="num">Amount</th></tr></thead>
    <tbody>${itemRows || `<tr><td colspan="4" class="muted">No items</td></tr>`}</tbody>
  </table>
  <table class="totals">${totalsRows.join('')}</table>
  <div class="rule"></div>
  <div class="footer">
    <div class="thanks">${esc(settings.receipt_footer || 'Thank you for shopping with us!')}</div>
    <div>${esc(settings.business_name)} · ${esc(settings.business_address)}</div>
    ${sale.notes ? `<div class="credit-note">Note: ${esc(sale.notes)}</div>` : ''}
    ${credit > 0 && !isPending && !isRejected ? `<div class="credit-note">Credit balance is payable by ${esc(formatDate(sale.due_date))}. Please keep this receipt for your records.</div>` : ''}
  </div>
</body></html>`;
}

const PRINT_FRAME_ID = 'oj-print-frame';
// Keep the print document alive long enough for slow phones and print dialogs. It is removed on afterprint, on the next print, or after this fallback time.
const PRINT_FRAME_MAX_AGE_MS = 180_000;

/** Open the receipt in a small browser window and print it. Used on Android and as a fallback. */
function printThroughWindow(html: string): boolean {
  try {
    // Must run inside the click handler so the browser allows the new window.
    const w = window.open('', '_blank', 'width=460,height=720');
    if (!w) return false;
    w.document.open();
    w.document.write(html);
    w.document.close();
    const go = () => {
      setTimeout(() => {
        try {
          w.focus();
          w.print();
        } catch {
          // The user can still use the browser menu to print the open receipt.
        }
      }, 150);
    };
    if (w.document.readyState === 'complete') go();
    else w.addEventListener('load', go, { once: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Print HTML without leaving the current page.
 * - Windows / desktop: writes the document into an off-screen frame and prints that frame.
 * - Android: opens the receipt in a small window and prints from there (more reliable in Chrome for Android).
 * - Fallback: opens a window if the frame cannot print.
 */
export function printHtml(html: string): void {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  if (/android/i.test(ua) && printThroughWindow(html)) return;

  const existing = document.getElementById(PRINT_FRAME_ID);
  if (existing) existing.remove();

  const iframe = document.createElement('iframe');
  iframe.id = PRINT_FRAME_ID;
  iframe.title = 'Receipt print frame';
  iframe.setAttribute('aria-hidden', 'true');
  iframe.setAttribute('tabindex', '-1');
  // Off-screen but rendered with a real size. display:none or a 0x0 frame can print blank pages in some browsers.
  iframe.style.position = 'fixed';
  iframe.style.left = '-10000px';
  iframe.style.top = '0';
  iframe.style.width = '1px';
  iframe.style.height = '1px';
  iframe.style.border = '0';
  iframe.style.opacity = '0';
  iframe.style.pointerEvents = 'none';
  document.body.appendChild(iframe);

  const win = iframe.contentWindow;
  if (!win) {
    iframe.remove();
    printThroughWindow(html);
    return;
  }
  const doc = win.document;
  doc.open();
  doc.write(html);
  doc.close();

  let printed = false;
  let assetTimer: ReturnType<typeof setTimeout> | undefined;
  const cleanup = () => {
    clearTimeout(assetTimer);
    clearTimeout(removeTimer);
    iframe.remove();
  };
  const trigger = () => {
    if (printed) return;
    printed = true;
    clearTimeout(assetTimer);
    try {
      win.focus();
      win.print();
    } catch {
      cleanup();
      printThroughWindow(html);
    }
  };

  // Wait for the logo and other images, with a short limit so a slow image never blocks printing.
  const start = () => {
    const pending = Array.from(doc.images ?? []).filter((img) => !img.complete);
    if (pending.length === 0) {
      trigger();
      return;
    }
    let left = pending.length;
    const onDone = () => {
      left -= 1;
      if (left <= 0) {
        clearTimeout(assetTimer);
        trigger();
      }
    };
    for (const img of pending) {
      img.addEventListener('load', onDone, { once: true });
      img.addEventListener('error', onDone, { once: true });
    }
    assetTimer = setTimeout(trigger, 1500);
  };

  try {
    win.addEventListener('afterprint', cleanup, { once: true });
  } catch {
    // Older browsers may not support afterprint on the frame; the fallback timer still removes it.
  }
  const removeTimer = setTimeout(cleanup, PRINT_FRAME_MAX_AGE_MS);
  setTimeout(start, 120);
}

/** Save an A4 PDF copy of the receipt. */
export async function downloadReceiptPdf(d: ReceiptDoc): Promise<void> {
  const { jsPDF } = await import('jspdf');
  const autoTableMod: any = await import('jspdf-autotable');
  const autoTable = autoTableMod.default ?? autoTableMod;
  const { sale, items, settings, cashierName, customerName, customerPhone } = d;
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const W = doc.internal.pageSize.getWidth();
  const isPending = sale.status === 'pending_credit';
  const isRejected = sale.status === 'rejected';
  const showTax = !!settings.receipt_show_tax && (sale.tax_amount > 0 || !!settings.tax_enabled);

  doc.setFillColor(11, 18, 32);
  doc.rect(0, 0, W, 34, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.text(settings.business_name, 14, 14, { maxWidth: W - 62 });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text(settings.business_address, 14, 21);
  doc.text(`Tel: ${settings.business_phone}${settings.business_email ? `  ·  ${settings.business_email}` : ''}`, 14, 26);
  if (settings.tax_number) doc.text(`TIN: ${settings.tax_number}`, 14, 30.5);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text(isPending || isRejected ? 'CREDIT SALE REQUEST' : 'SALES RECEIPT', W - 14, 15, { align: 'right' });
  doc.setFontSize(10);
  doc.text(sale.receipt_no, W - 14, 22, { align: 'right' });

  doc.setTextColor(30, 41, 59);
  let y = 44;
  doc.setFontSize(9.5);
  doc.setFont('helvetica', 'normal');
  doc.text(`Date: ${formatDate(sale.sold_at, true)}`, 14, y);
  doc.text(`Served by: ${cashierName}`, 14, y + 5);
  doc.text(`Customer: ${customerName || 'Walk-in customer'}${customerPhone ? ` (${customerPhone})` : ''}`, W - 14, y, { align: 'right' });
  if (sale.due_date && sale.credit_amount > 0) doc.text(`Due date: ${formatDate(sale.due_date)}`, W - 14, y + 5, { align: 'right' });

  if (isPending || isRejected) {
    doc.setFillColor(isRejected ? 254 : 255, isRejected ? 242 : 251, isRejected ? 242 : 235);
    doc.roundedRect(14, y + 11, W - 28, 14, 2, 2, 'F');
    doc.setTextColor(isRejected ? 153 : 146, isRejected ? 27 : 64, isRejected ? 27 : 14);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.text(
      isRejected ? 'CREDIT REQUEST REJECTED — NOT A VALID SALE' : 'CREDIT SALE WAITING FOR OWNER APPROVAL — goods are not released and the debt is not active until approved.',
      W / 2,
      y + 19.5,
      { align: 'center' }
    );
    doc.setTextColor(30, 41, 59);
    y += 10;
  }

  autoTable(doc, {
    startY: y + 16,
    head: [['Item', 'Qty', 'Unit price (UGX)', 'Amount (UGX)']],
    body: items.map((it) => [it.product_name + (it.product_sku ? ` (${it.product_sku})` : ''), String(Number(it.quantity)), Math.round(Number(it.unit_price)).toLocaleString('en-UG'), Math.round(Number(it.line_total)).toLocaleString('en-UG')]),
    styles: { fontSize: 9, cellPadding: 2.4, textColor: [30, 41, 59] },
    headStyles: { fillColor: [22, 35, 63], textColor: [255, 255, 255], fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [246, 248, 252] },
    columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' } },
    margin: { left: 14, right: 14, bottom: 20 }
  });

  let ty = ((doc as any).lastAutoTable?.finalY ?? y + 30) + 8;
  const line = (label: string, value: string, bold = false) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(bold ? 10.5 : 9.5);
    doc.text(label, W - 90, ty);
    doc.text(value, W - 14, ty, { align: 'right' });
    ty += bold ? 6.5 : 5.5;
  };
  line('Subtotal', formatUGX(sale.subtotal));
  if (sale.discount > 0) line('Discount', `- ${formatUGX(sale.discount)}`);
  if (showTax) line(`Tax${settings.tax_inclusive ? ' (included)' : ''}${settings.tax_enabled ? ` ${Number(settings.tax_rate) || 0}%` : ''}`, formatUGX(sale.tax_amount));
  line('TOTAL', formatUGX(sale.total), true);
  if (!isRejected) {
    if (isPending) {
      for (const p of sale.pending_payments ?? []) line(`Paid up-front · ${PAYMENT_METHOD_LABELS[p.method] || p.method}`, formatUGX(p.amount));
      line('Credit requested', formatUGX(sale.credit_amount), true);
    } else {
      for (const p of d.payments) line(`Paid · ${PAYMENT_METHOD_LABELS[p.method] || p.method}${p.reference ? ` (${p.reference})` : ''}`, formatUGX(p.amount));
      if (sale.credit_amount > 0) line('Balance on credit', formatUGX(sale.credit_amount), true);
      else line('Amount paid', formatUGX(sale.amount_paid), true);
    }
  }

  const pageH = doc.internal.pageSize.getHeight();
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(100, 116, 139);
  doc.text(settings.receipt_footer || 'Thank you for shopping with us!', W / 2, pageH - 20, { align: 'center', maxWidth: W - 28 });
  if (sale.notes) doc.text(`Note: ${sale.notes}`, 14, Math.min(ty + 8, pageH - 26), { maxWidth: W - 28 });
  doc.setDrawColor(226, 232, 240);
  doc.line(14, pageH - 14, W - 14, pageH - 14);
  doc.text(`${settings.business_name} · ${settings.business_address}`, 14, pageH - 9);
  doc.text('Generated by OJ Electronics POS', W - 14, pageH - 9, { align: 'right' });

  doc.save(`receipt-${sale.receipt_no.replace(/[^a-zA-Z0-9_-]/g, '')}.pdf`);
}
