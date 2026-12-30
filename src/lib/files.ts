import { formatDate, formatUGX } from '../../shared/calc';
import type { AppSettings, ReportResult } from '../../shared/types';

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function formatBytes(bytes: number | null | undefined): string {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

/** Resize an image on the device and return a compressed data URL (works offline). */
export async function imageToDataUrl(file: File, maxSize = 700, quality = 0.82): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('Choose an image file (PNG, JPG or WebP).');
  if (file.size > 10 * 1024 * 1024) throw new Error('This image is larger than 10 MB. Choose a smaller image.');
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read the image.'));
    reader.readAsDataURL(file);
  });
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Could not open the image.'));
    image.src = dataUrl;
  });
  const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return dataUrl;
  // White background so transparent PNG logos look right when converted to JPEG.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  return canvas.toDataURL('image/jpeg', quality);
}

// ------------------------------- Report exports -------------------------------

function cellText(value: unknown, format?: string): string {
  if (value === null || value === undefined) return '';
  if (format === 'money') return Math.round(Number(value) || 0).toLocaleString('en-UG');
  if (format === 'number') return Number(value).toLocaleString('en-UG', { maximumFractionDigits: 2 });
  return String(value);
}

function safeFileName(s: string): string {
  return s.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase();
}

export function exportReportCsv(report: ReportResult, settings: AppSettings): void {
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines: string[] = [];
  lines.push(esc(settings.business_name));
  lines.push(esc(`${report.title}${report.from ? ` from ${report.from} to ${report.to}` : ''}`));
  lines.push('');
  lines.push(report.columns.map((c) => esc(c.label)).join(','));
  for (const row of report.rows) {
    lines.push(report.columns.map((c) => esc(c.format === 'money' || c.format === 'number' ? Number(row[c.key]) || 0 : row[c.key])).join(','));
  }
  if (report.totals && Object.keys(report.totals).length > 0) {
    lines.push('');
    lines.push(report.columns.map((c) => (report.totals![c.key] !== undefined ? esc(`${c.label} total`) : '')).join(','));
    lines.push(report.columns.map((c) => (report.totals![c.key] !== undefined ? esc(report.totals![c.key]) : '')).join(','));
  }
  if (report.summary?.length) {
    lines.push('');
    for (const s of report.summary) lines.push(`${esc(s.label)},${esc(s.value)}`);
  }
  const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  downloadBlob(blob, `${safeFileName(report.type)}-${report.from || 'report'}-to-${report.to || 'today'}.csv`);
}

export async function exportReportExcel(report: ReportResult, settings: AppSettings): Promise<void> {
  const ExcelJSMod: any = await import('exceljs');
  const ExcelJS = ExcelJSMod.default ?? ExcelJSMod;
  const wb = new ExcelJS.Workbook();
  wb.creator = settings.business_name;
  wb.created = new Date();
  const ws = wb.addWorksheet(report.title.slice(0, 31));
  const colCount = report.columns.length;
  ws.mergeCells(1, 1, 1, colCount);
  ws.getCell(1, 1).value = settings.business_name;
  ws.getCell(1, 1).font = { bold: true, size: 14, color: { argb: 'FF0B1220' } };
  ws.mergeCells(2, 1, 2, colCount);
  ws.getCell(2, 1).value = `${report.title}${report.from ? ` · ${report.from} to ${report.to}` : ''}`;
  ws.getCell(2, 1).font = { bold: true, size: 11, color: { argb: 'FF48608F' } };
  ws.addRow([]);
  const header = ws.addRow(report.columns.map((c) => c.label));
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.eachCell((cell: any) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF16233F' } };
    cell.alignment = { vertical: 'middle' };
  });
  for (const r of report.rows) {
    const row = ws.addRow(report.columns.map((c) => (c.format === 'money' || c.format === 'number' ? Number(r[c.key]) || 0 : r[c.key] ?? '')));
    row.eachCell((cell: any) => {
      cell.alignment = { vertical: 'top', wrapText: true };
    });
  }
  if (report.totals && Object.keys(report.totals).length > 0) {
    ws.addRow([]);
    const totalRow = ws.addRow(report.columns.map((c) => (report.totals![c.key] !== undefined ? `Total: ${cellText(report.totals![c.key], c.format)}` : '')));
    totalRow.font = { bold: true };
  }
  if (report.summary?.length) {
    ws.addRow([]);
    for (const s of report.summary) {
      const row = ws.addRow([s.label, s.value]);
      row.getCell(1).font = { bold: true };
    }
  }
  ws.columns.forEach((col: any, idx: number) => {
    const fmt = report.columns[idx]?.format;
    col.width = fmt === 'money' ? 18 : fmt === 'number' ? 13 : idx === 0 ? 20 : 26;
    if (fmt === 'money' || fmt === 'number') col.numFmt = '#,##0.##';
  });
  const buffer = await wb.xlsx.writeBuffer();
  downloadBlob(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `${safeFileName(report.type)}-${report.from || 'report'}-to-${report.to || 'today'}.xlsx`);
}

export async function exportReportPdf(report: ReportResult, settings: AppSettings): Promise<void> {
  const { jsPDF } = await import('jspdf');
  const autoTableMod: any = await import('jspdf-autotable');
  const autoTable = autoTableMod.default ?? autoTableMod;
  const landscape = report.columns.length > 5;
  const doc = new jsPDF({ orientation: landscape ? 'landscape' : 'portrait', unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  doc.setFillColor(11, 18, 32);
  doc.rect(0, 0, pageW, 26, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text(settings.business_name, 12, 11);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text(`${report.title}${report.from ? `  ·  ${formatDate(report.from)} to ${formatDate(report.to)}` : ''}`, 12, 18);
  doc.text(`Generated ${formatDate(new Date(), true)}`, pageW - 12, 18, { align: 'right' });
  doc.setTextColor(30, 41, 59);

  const body = report.rows.map((r) => report.columns.map((c) => cellText(r[c.key], c.format)));
  const columnStyles: Record<number, any> = {};
  report.columns.forEach((c, i) => {
    columnStyles[i] = { halign: c.align === 'right' || c.format === 'money' || c.format === 'number' ? 'right' : 'left' };
  });
  autoTable(doc, {
    startY: 32,
    head: [report.columns.map((c) => c.label)],
    body: body.length ? body : [report.columns.map((_, i) => (i === 0 ? 'No records in this period' : ''))],
    styles: { fontSize: 7.5, cellPadding: 1.8, overflow: 'linebreak', textColor: [30, 41, 59] },
    headStyles: { fillColor: [22, 35, 63], textColor: [255, 255, 255], fontSize: 7.5, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [244, 246, 251] },
    columnStyles,
    margin: { left: 10, right: 10, bottom: 16 },
    didDrawPage: () => {
      const page = doc.getNumberOfPages();
      doc.setFontSize(7.5);
      doc.setTextColor(120, 130, 150);
      doc.text(`${settings.business_name} · ${settings.business_address}`, 10, doc.internal.pageSize.getHeight() - 7);
      doc.text(`Page ${page}`, pageW - 10, doc.internal.pageSize.getHeight() - 7, { align: 'right' });
      doc.setTextColor(30, 41, 59);
    }
  });

  let y = ((doc as any).lastAutoTable?.finalY ?? 40) + 7;
  const pageH = doc.internal.pageSize.getHeight();
  const addLine = (label: string, value: string, bold = false) => {
    if (y > pageH - 20) {
      doc.addPage();
      y = 20;
    }
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(9);
    doc.text(label, pageW - 95, y);
    doc.text(value, pageW - 12, y, { align: 'right' });
    y += 5.5;
  };
  if (report.totals && Object.keys(report.totals).length > 0) {
    y += 2;
    for (const c of report.columns) {
      if (report.totals[c.key] !== undefined) addLine(`Total ${c.label}`, cellText(report.totals[c.key], c.format), true);
    }
  }
  for (const s of report.summary ?? []) {
    addLine(s.label, typeof s.value === 'number' ? formatUGX(s.value) : String(s.value), true);
  }
  doc.save(`${safeFileName(report.type)}-${report.from || 'report'}-to-${report.to || 'today'}.pdf`);
}
