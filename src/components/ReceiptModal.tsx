import { useMemo, useState } from 'react';
import { FileDown, Printer } from 'lucide-react';
import type { Sale } from '../../shared/types';
import { useSnapshot } from '../lib/db';
import { buildReceiptDoc, downloadReceiptPdf, printHtml, receiptHtml, type ReceiptDoc } from '../lib/receipt';
import { useToast } from './toast';
import { Button, Modal } from './ui';

export default function ReceiptModal({ sale, open, onClose }: { sale: Sale | null; open: boolean; onClose: () => void }) {
  const { snapshot } = useSnapshot();
  const toast = useToast();
  const [paper, setPaper] = useState<'80mm' | 'a4' | null>(null);
  const [savingPdf, setSavingPdf] = useState(false);

  const docToUse: ReceiptDoc | null = useMemo(() => {
    if (!sale || !snapshot) return null;
    const liveSale = snapshot.sales.find((s) => s.id === sale.id) ?? sale;
    const items = snapshot.sale_items.filter((i) => i.sale_id === liveSale.id);
    const payments = snapshot.payments.filter((p) => p.sale_id === liveSale.id);
    const customer = liveSale.customer_id ? snapshot.customers.find((c) => c.id === liveSale.customer_id) : undefined;
    const cashier = snapshot.users.find((u) => u.id === liveSale.cashier_id);
    return buildReceiptDoc({
      sale: liveSale,
      items,
      payments,
      settings: snapshot.settings,
      cashierName: liveSale.cashier_name || cashier?.name || 'Staff',
      customerName: liveSale.customer_name || customer?.name || null,
      customerPhone: customer?.phone ?? null,
      paper: paper || snapshot.settings.receipt_paper || '80mm'
    });
  }, [sale, snapshot, paper]);

  const activePaper = paper || snapshot?.settings.receipt_paper || '80mm';
  const html = useMemo(() => (docToUse ? receiptHtml(docToUse) : ''), [docToUse]);

  if (!sale) return null;
  const stale = sale.status === 'pending_credit' && docToUse && docToUse.sale.status !== 'pending_credit';

  const onPrint = () => {
    if (!docToUse) return;
    printHtml(receiptHtml({ ...docToUse, paper: activePaper }));
  };

  const onPdf = async () => {
    if (!docToUse) return;
    setSavingPdf(true);
    try {
      await downloadReceiptPdf({ ...docToUse, paper: 'a4' });
    } catch (err: any) {
      toast.error(err?.message || 'Could not create the PDF receipt.');
    } finally {
      setSavingPdf(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Receipt ${docToUse?.sale.receipt_no || sale.receipt_no}`}
      subtitle={
        stale
          ? 'This credit sale has since been decided by the owner. The receipt below shows its current state.'
          : activePaper === 'a4'
            ? 'A4 receipt preview. Print or save as PDF.'
            : '80 mm thermal receipt preview. Print or save as PDF.'
      }
      size="lg"
      footer={
        <>
          <div className="mr-auto flex items-center gap-1 rounded-xl bg-ink-100 p-1">
            {(['80mm', 'a4'] as const).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setPaper(p)}
                className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${activePaper === p ? 'bg-white text-ink-900 shadow-sm' : 'text-ink-500 hover:text-ink-800'}`}
              >
                {p === '80mm' ? '80 mm' : 'A4'}
              </button>
            ))}
          </div>
          <Button variant="outline" onClick={() => void onPdf()} loading={savingPdf} icon={<FileDown className="h-4 w-4" />}>
            PDF
          </Button>
          <Button onClick={onPrint} icon={<Printer className="h-4 w-4" />}>
            Print receipt
          </Button>
        </>
      }
    >
      <div className="overflow-hidden rounded-2xl border border-ink-200 bg-ink-100">
        <iframe title="Receipt preview" srcDoc={html} className="h-[62vh] min-h-[420px] w-full bg-white" sandbox="allow-same-origin" />
      </div>
      <p className="mt-3 text-xs leading-relaxed text-ink-500">
        <strong className="text-ink-700">80 mm thermal:</strong> choose the receipt printer, paper size 80 mm (or Roll), margins None or Minimum, scale 100%, and turn off headers and footers. Keep <strong className="text-ink-700">Paper</strong> in Settings → Receipt &amp; tax on 80 mm for normal receipts.{' '}
        <strong className="text-ink-700">A4:</strong> choose the A4 printer, or choose “Save as PDF” / “Microsoft Print to PDF” to keep a copy. The <strong className="text-ink-700">PDF</strong> button makes an A4 PDF directly.{' '}
        On Android the receipt opens in a new tab for printing; if the print screen does not open, allow pop-ups for this site and try again.
      </p>
    </Modal>
  );
}
