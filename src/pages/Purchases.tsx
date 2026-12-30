import { useMemo, useState } from 'react';
import {
  ArrowDownToLine,
  CheckCircle2,
  Eye,
  PackagePlus,
  Plus,
  RotateCcw,
  Trash2,
  Truck,
  Undo2,
  Wallet
} from 'lucide-react';
import { PAYMENT_METHOD_LABELS, enabledPaymentMethods, formatDate, formatUGX, round2, startOfMonthInput, toDateInput } from '../../shared/calc';
import type { PaymentMethod, Purchase } from '../../shared/types';
import { useAuth } from '../lib/auth';
import { inventoryFor, useSnapshot } from '../lib/db';
import { createPurchaseAction, paySupplierAction, returnPurchaseAction } from '../lib/actions';
import { useToast } from '../components/toast';
import { Alert, Badge, Button, Card, EmptyState, Input, Modal, PageHeader, SearchInput, Select, StatCard, Tabs, Textarea, cx } from '../components/ui';

type TabKey = 'purchases' | 'payments';

interface DraftLine {
  key: string;
  product_id: string;
  quantity: string;
  unit_cost: string;
}

export default function PurchasesPage() {
  const { snapshot } = useSnapshot();
  const { hasPerm } = useAuth();
  const toast = useToast();
  const canManage = hasPerm('purchases.manage');

  const [tab, setTab] = useState<TabKey>('purchases');
  const [search, setSearch] = useState('');
  const [supplierFilter, setSupplierFilter] = useState('');

  // New purchase modal
  const [newOpen, setNewOpen] = useState(false);
  const [supplierId, setSupplierId] = useState('');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [pickProductId, setPickProductId] = useState('');
  const [paidAmount, setPaidAmount] = useState('');
  const [payMethod, setPayMethod] = useState<PaymentMethod>('cash');
  const [notes, setNotes] = useState('');
  const [newError, setNewError] = useState<string | null>(null);
  const [newSaving, setNewSaving] = useState(false);

  // Detail modal
  const [detailId, setDetailId] = useState<string | null>(null);

  // Return modal
  const [returnPurchase, setReturnPurchase] = useState<Purchase | null>(null);
  const [returnQty, setReturnQty] = useState<Record<string, string>>({});
  const [returnNotes, setReturnNotes] = useState('');
  const [returnError, setReturnError] = useState<string | null>(null);
  const [returnSaving, setReturnSaving] = useState(false);

  // Supplier payment modal
  const [payOpen, setPayOpen] = useState(false);
  const [paySupplierId, setPaySupplierId] = useState('');
  const [payAmount, setPayAmount] = useState('');
  const [payMethodChoice, setPayMethodChoice] = useState<PaymentMethod>('cash');
  const [payRef, setPayRef] = useState('');
  const [payNotes, setPayNotes] = useState('');
  const [payError, setPayError] = useState<string | null>(null);
  const [paySaving, setPaySaving] = useState(false);

  const enabledMethods = useMemo(() => (snapshot ? enabledPaymentMethods(snapshot.settings) : (['cash'] as PaymentMethod[])), [snapshot]);
  const supplierMap = useMemo(() => new Map((snapshot?.suppliers ?? []).map((s) => [s.id, s])), [snapshot]);
  const productMap = useMemo(() => new Map((snapshot?.products ?? []).map((p) => [p.id, p])), [snapshot]);
  const activeSuppliers = useMemo(() => (snapshot?.suppliers ?? []).filter((s) => s.is_active).sort((a, b) => a.name.localeCompare(b.name)), [snapshot]);
  const activeProducts = useMemo(() => (snapshot?.products ?? []).filter((p) => p.status === 'active').sort((a, b) => a.name.localeCompare(b.name)), [snapshot]);

  const purchases = useMemo(() => [...(snapshot?.purchases ?? [])].sort((a, b) => new Date(b.purchase_date).getTime() - new Date(a.purchase_date).getTime()), [snapshot]);
  const supplierPayments = useMemo(() => [...(snapshot?.supplier_payments ?? [])].sort((a, b) => new Date(b.paid_at).getTime() - new Date(a.paid_at).getTime()), [snapshot]);

  const stats = useMemo(() => {
    const monthStart = startOfMonthInput();
    const month = purchases.filter((p) => toDateInput(new Date(p.purchase_date)) >= monthStart);
    const monthTotal = round2(month.reduce((s, p) => s + Number(p.total), 0));
    const monthPaid = round2(supplierPayments.filter((p) => toDateInput(new Date(p.paid_at)) >= monthStart).reduce((s, p) => s + Number(p.amount), 0));
    const payable = round2((snapshot?.suppliers ?? []).reduce((s, x) => s + Math.max(0, Number(x.balance)), 0));
    const returns = round2(purchases.reduce((s, p) => s + Number(p.return_total || 0), 0));
    return { monthTotal, monthPaid, payable, returns };
  }, [purchases, supplierPayments, snapshot]);

  const term = search.trim().toLowerCase();
  const filteredPurchases = purchases.filter((p) => {
    if (supplierFilter && p.supplier_id !== supplierFilter) return false;
    if (!term) return true;
    const hay = [p.purchase_no, p.supplier_name, p.invoice_no, p.notes, p.recorded_by_name, creditLabel(p)].filter(Boolean).join(' ').toLowerCase();
    return hay.includes(term);
  });
  const filteredPayments = supplierPayments.filter((p) => {
    if (supplierFilter && p.supplier_id !== supplierFilter) return false;
    if (!term) return true;
    const hay = [supplierMap.get(p.supplier_id)?.name, p.reference, p.notes, PAYMENT_METHOD_LABELS[p.method], p.purchase_id ? purchases.find((x) => x.id === p.purchase_id)?.purchase_no : ''].filter(Boolean).join(' ').toLowerCase();
    return hay.includes(term);
  });

  function creditLabel(p: Purchase): string {
    return Number(p.paid_amount) < Number(p.total) - 0.005 ? 'Unpaid balance' : 'Paid';
  }

  if (!snapshot) return null;

  const detail = detailId ? purchases.find((p) => p.id === detailId) : undefined;
  const detailItems = detail ? snapshot.purchase_items.filter((i) => i.purchase_id === detail.id) : [];
  const detailPayments = detail ? snapshot.supplier_payments.filter((p) => p.purchase_id === detail.id).sort((a, b) => b.paid_at.localeCompare(a.paid_at)) : [];
  const detailBalance = detail ? round2(Number(detail.total) - Number(detail.paid_amount) - Number(detail.return_total || 0)) : 0;

  // ------------------------------- New purchase -------------------------------
  const openNew = () => {
    setSupplierId('');
    setInvoiceNo('');
    setLines([]);
    setPickProductId('');
    setPaidAmount('');
    setPayMethod(enabledMethods[0] ?? 'cash');
    setNotes('');
    setNewError(null);
    setNewOpen(true);
  };

  const addProductLine = () => {
    if (!pickProductId) return;
    const product = productMap.get(pickProductId);
    if (!product) return;
    if (lines.some((l) => l.product_id === pickProductId)) {
      toast.info(`${product.name} is already on this purchase. Change its quantity in the list.`);
      return;
    }
    setLines((prev) => [...prev, { key: `${Date.now()}-${Math.random()}`, product_id: product.id, quantity: '1', unit_cost: String(Number(product.purchase_price) || 0) }]);
    setPickProductId('');
  };

  const draftTotal = round2(lines.reduce((s, l) => s + (Number(l.quantity) || 0) * (Number(l.unit_cost) || 0), 0));
  const paidNumber = round2(Number(paidAmount) || 0);

  const savePurchase = async () => {
    setNewError(null);
    if (lines.length === 0) return setNewError('Add at least one product to the purchase.');
    for (const l of lines) {
      const product = productMap.get(l.product_id);
      const qty = Number(l.quantity);
      const cost = Number(l.unit_cost);
      if (!product) return setNewError('A product on this purchase no longer exists.');
      if (!Number.isFinite(qty) || qty <= 0) return setNewError(`Quantity for ${product.name} must be more than zero.`);
      if (!Number.isFinite(cost) || cost < 0) return setNewError(`Unit cost for ${product.name} must be 0 or more.`);
    }
    if (!Number.isFinite(Number(paidAmount)) || paidNumber < 0) return setNewError('Amount paid must be 0 or more.');
    if (paidNumber > draftTotal + 0.005) return setNewError(`Amount paid (${formatUGX(paidNumber)}) cannot be more than the purchase total (${formatUGX(draftTotal)}).`);
    if (!supplierId && paidNumber < draftTotal - 0.005) return setNewError('Choose a supplier for an unpaid purchase. A purchase without a supplier must be fully paid.');
    setNewSaving(true);
    try {
      await createPurchaseAction({
        supplierId: supplierId || null,
        invoiceNo: invoiceNo.trim() || null,
        items: lines.map((l) => ({ product_id: l.product_id, quantity: Number(l.quantity), unit_cost: round2(Number(l.unit_cost)) })),
        paidAmount: paidNumber,
        paymentMethod: payMethod,
        notes: notes.trim() || null
      });
      toast.success(`Purchase recorded for ${formatUGX(draftTotal)}. Stock and supplier balance are updated.`, 'Purchase saved');
      setNewOpen(false);
    } catch (err: any) {
      setNewError(err?.message || 'Could not record the purchase.');
    } finally {
      setNewSaving(false);
    }
  };

  // ------------------------------- Return -------------------------------
  const openReturn = (p: Purchase) => {
    setReturnPurchase(p);
    setReturnQty({});
    setReturnNotes('');
    setReturnError(null);
  };
  const returnLines = returnPurchase ? snapshot.purchase_items.filter((i) => i.purchase_id === returnPurchase.id) : [];
  const returnValue = round2(returnLines.reduce((s, it) => s + Math.min(Math.max(Number(returnQty[it.id]) || 0, 0), it.quantity - it.returned_qty) * Number(it.unit_cost), 0));

  const saveReturn = async () => {
    if (!returnPurchase) return;
    setReturnError(null);
    const items: Array<{ purchase_item_id: string; quantity: number }> = [];
    for (const it of returnLines) {
      const qty = Number(returnQty[it.id]) || 0;
      if (qty < 0) return setReturnError(`Returned quantity for ${it.product_name} cannot be negative.`);
      const remaining = it.quantity - it.returned_qty;
      if (qty > remaining + 0.0001) return setReturnError(`You can return at most ${remaining} of ${it.product_name}.`);
      if (qty > 0) items.push({ purchase_item_id: it.id, quantity: qty });
    }
    if (items.length === 0) return setReturnError('Enter the quantity being returned for at least one item.');
    setReturnSaving(true);
    try {
      await returnPurchaseAction(returnPurchase, items, returnNotes);
      toast.success(`Return recorded for ${formatUGX(returnValue)}. Stock was reduced and the supplier balance adjusted.`, 'Purchase return saved');
      setReturnPurchase(null);
    } catch (err: any) {
      setReturnError(err?.message || 'Could not record the return.');
    } finally {
      setReturnSaving(false);
    }
  };

  // ------------------------------- Supplier payment -------------------------------
  const owingSuppliers = activeSuppliers.filter((s) => Number(s.balance) > 0.009);
  const openPay = (supplierIdValue = '') => {
    setPaySupplierId(supplierIdValue);
    setPayAmount('');
    setPayMethodChoice(enabledMethods[0] ?? 'cash');
    setPayRef('');
    setPayNotes('');
    setPayError(null);
    setPayOpen(true);
  };
  const paySupplier = paySupplierId ? supplierMap.get(paySupplierId) : undefined;

  const saveSupplierPayment = async () => {
    setPayError(null);
    if (!paySupplier) return setPayError('Choose the supplier being paid.');
    const amount = round2(Number(payAmount) || 0);
    if (!Number.isFinite(amount) || amount <= 0) return setPayError('Enter a payment amount more than zero.');
    if (amount > Number(paySupplier.balance) + 0.009) return setPayError(`Payment is more than the outstanding balance (${formatUGX(paySupplier.balance)}).`);
    setPaySaving(true);
    try {
      await paySupplierAction({ supplierId: paySupplier.id, amount, method: payMethodChoice, reference: payRef.trim() || null, notes: payNotes.trim() || null });
      toast.success(`${formatUGX(amount)} paid to ${paySupplier.name}. New balance: ${formatUGX(Math.max(0, Number(paySupplier.balance) - amount))}.`, 'Supplier payment recorded');
      setPayOpen(false);
    } catch (err: any) {
      setPayError(err?.message || 'Could not record the payment.');
    } finally {
      setPaySaving(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Purchases & Suppliers"
        subtitle="Record stock bought from suppliers, track unpaid invoices, return faulty goods and pay suppliers. Stock and average cost update automatically."
        actions={
          canManage ? (
            <>
              <Button variant="outline" onClick={() => openPay()} icon={<Wallet className="h-4 w-4" />} disabled={owingSuppliers.length === 0} title={owingSuppliers.length === 0 ? 'No supplier has an outstanding balance' : undefined}>
                Pay supplier
              </Button>
              <Button onClick={openNew} icon={<PackagePlus className="h-4 w-4" />}>
                Record purchase
              </Button>
            </>
          ) : null
        }
      />

      <div className="mb-5 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard title="Purchases this month" value={formatUGX(stats.monthTotal)} subtitle="Stock bought at cost" icon={<Truck className="h-5 w-5" />} tone="brand" />
        <StatCard title="Paid to suppliers this month" value={formatUGX(stats.monthPaid)} subtitle="Cash, mobile money and bank" icon={<Wallet className="h-5 w-5" />} tone="green" />
        <StatCard title="Owed to suppliers" value={formatUGX(stats.payable)} subtitle={`${owingSuppliers.length} supplier(s) with a balance`} icon={<ArrowDownToLine className="h-5 w-5" />} tone={stats.payable > 0 ? 'amber' : 'green'} />
        <StatCard title="Purchase returns" value={formatUGX(stats.returns)} subtitle="Value of goods returned to suppliers" icon={<Undo2 className="h-5 w-5" />} tone="ink" />
      </div>

      <Card padding={false} className="overflow-hidden">
        <div className="border-b border-ink-100 p-4">
          <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
            <Tabs
              value={tab}
              onChange={setTab}
              tabs={[
                { value: 'purchases', label: 'Purchase history', count: purchases.length },
                { value: 'payments', label: 'Supplier payments', count: supplierPayments.length }
              ]}
            />
            <div className="flex flex-wrap items-center gap-2">
              <SearchInput value={search} onChange={setSearch} placeholder={tab === 'purchases' ? 'Purchase no, supplier, invoice…' : 'Supplier, reference, note…'} className="w-full sm:w-72" />
              <Select value={supplierFilter} onChange={(e) => setSupplierFilter(e.target.value)} className="w-[190px]" aria-label="Filter by supplier">
                <option value="">All suppliers</option>
                {(snapshot.suppliers ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
                <option value="__none">No supplier</option>
              </Select>
            </div>
          </div>
        </div>

        {tab === 'purchases' ? (
          filteredPurchases.length === 0 ? (
            <EmptyState
              icon={<Truck className="h-6 w-6" />}
              title={purchases.length === 0 ? 'No purchases recorded yet' : 'No purchases match these filters'}
              description={purchases.length === 0 ? 'When stock arrives, record the purchase here. Quantities and average cost update at once, even offline.' : 'Try another search word or supplier.'}
              action={canManage && purchases.length === 0 ? <Button onClick={openNew} icon={<Plus className="h-4 w-4" />}>Record first purchase</Button> : null}
            />
          ) : (
            <>
              <div className="scroll-area overflow-x-auto">
                <table className="table-base min-w-[1040px]">
                  <thead>
                    <tr>
                      <th>Purchase</th>
                      <th>Date</th>
                      <th>Supplier</th>
                      <th>Invoice no.</th>
                      <th className="!text-right">Total</th>
                      <th className="!text-right">Paid</th>
                      <th className="!text-right">Returned</th>
                      <th className="!text-right">Balance</th>
                      <th>Recorded by</th>
                      <th className="!text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredPurchases.map((p) => {
                      const itemCount = snapshot.purchase_items.filter((i) => i.purchase_id === p.id).length;
                      const balance = round2(Number(p.total) - Number(p.paid_amount) - Number(p.return_total || 0));
                      return (
                        <tr key={p.id} className="cursor-pointer" onClick={() => setDetailId(p.id)}>
                          <td>
                            <span className="font-bold text-ink-900">{p.purchase_no}</span>
                            <div className="text-[11px] text-ink-500">{itemCount} product line(s)</div>
                          </td>
                          <td className="whitespace-nowrap text-xs">{formatDate(p.purchase_date)}</td>
                          <td>{p.supplier_name || supplierMap.get(p.supplier_id ?? '')?.name || <span className="text-ink-400">Cash purchase (no supplier)</span>}</td>
                          <td className="text-xs">{p.invoice_no || '—'}</td>
                          <td className="text-right font-bold tabular-nums">{formatUGX(p.total)}</td>
                          <td className="text-right tabular-nums text-mint-700">{formatUGX(p.paid_amount)}</td>
                          <td className={cx('text-right tabular-nums', Number(p.return_total) > 0 ? 'text-amber-700' : 'text-ink-400')}>{Number(p.return_total) > 0 ? formatUGX(p.return_total) : '—'}</td>
                          <td className={cx('text-right font-extrabold tabular-nums', balance > 0.009 ? 'text-amber-700' : balance < -0.009 ? 'text-mint-700' : 'text-ink-400')}>{formatUGX(balance)}</td>
                          <td className="text-xs text-ink-600">{p.recorded_by_name || '—'}</td>
                          <td className="text-right">
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={(e) => {
                                e.stopPropagation();
                                setDetailId(p.id);
                              }}
                              icon={<Eye className="h-3.5 w-3.5" />}
                            >
                              View
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="border-t border-ink-100 bg-ink-50/60 px-4 py-3 text-xs text-ink-500">Showing {filteredPurchases.length} purchase(s). Balance = total − paid − returns. A negative balance means the supplier owes you credit to use on a future purchase.</div>
            </>
          )
        ) : filteredPayments.length === 0 ? (
          <EmptyState icon={<Wallet className="h-6 w-6" />} title={supplierPayments.length === 0 ? 'No supplier payments yet' : 'No supplier payments match these filters'} description="Payments made at the time of purchase and later payments to reduce a supplier balance are listed here." />
        ) : (
          <>
            <div className="scroll-area overflow-x-auto">
              <table className="table-base min-w-[860px]">
                <thead>
                  <tr>
                    <th>Date &amp; time</th>
                    <th>Supplier</th>
                    <th>Purchase</th>
                    <th>Method</th>
                    <th>Reference</th>
                    <th>Note</th>
                    <th>Recorded by</th>
                    <th className="!text-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredPayments.map((p) => (
                    <tr key={p.id}>
                      <td className="whitespace-nowrap text-xs">{formatDate(p.paid_at, true)}</td>
                      <td className="font-bold text-ink-900">{supplierMap.get(p.supplier_id)?.name || 'Supplier'}</td>
                      <td className="text-xs">{p.purchase_id ? purchases.find((x) => x.id === p.purchase_id)?.purchase_no || '—' : <span className="text-ink-400">On account</span>}</td>
                      <td>{PAYMENT_METHOD_LABELS[p.method] || p.method}</td>
                      <td className="text-xs text-ink-500">{p.reference || '—'}</td>
                      <td className="max-w-[220px] truncate text-xs text-ink-500" title={p.notes ?? ''}>{p.notes || '—'}</td>
                      <td className="text-xs text-ink-600">{snapshot.users.find((u) => u.id === p.recorded_by)?.name || '—'}</td>
                      <td className="text-right font-extrabold tabular-nums text-ink-900">{formatUGX(p.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="border-t border-ink-100 bg-ink-50/60 px-4 py-3 text-xs text-ink-500">Showing {filteredPayments.length} payment(s). Supplier payments are added to the cashbook automatically.</div>
          </>
        )}
      </Card>

      {/* ---------------------------- New purchase modal ---------------------------- */}
      <Modal
        open={newOpen}
        onClose={() => setNewOpen(false)}
        title="Record a purchase"
        subtitle="Stock arrives from a supplier. Add each product, the quantity received and the cost price."
        size="3xl"
        closeOnBackdrop={false}
        footer={
          <>
            <Button variant="outline" onClick={() => setNewOpen(false)} disabled={newSaving}>
              Cancel
            </Button>
            <Button onClick={() => void savePurchase()} loading={newSaving} icon={<CheckCircle2 className="h-4 w-4" />}>
              Save purchase · {formatUGX(draftTotal)}
            </Button>
          </>
        }
      >
        <div className="space-y-5">
          {newError ? <Alert tone="error">{newError}</Alert> : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <Select label="Supplier" value={supplierId} onChange={(e) => setSupplierId(e.target.value)} hint="Leave empty only for a fully paid cash purchase with no supplier account.">
              <option value="">No supplier (fully paid cash purchase)</option>
              {activeSuppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                  {Number(s.balance) > 0.009 ? ` — balance ${formatUGX(s.balance)}` : ''}
                </option>
              ))}
            </Select>
            <Input label="Supplier invoice / delivery note number (optional)" value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} placeholder="e.g. INV-4471" />
          </div>

          <section>
            <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-ink-500">Products received</h3>
            <div className="flex flex-col gap-2 sm:flex-row">
              <select value={pickProductId} onChange={(e) => setPickProductId(e.target.value)} className="input flex-1" aria-label="Choose product to add">
                <option value="">Choose a product to add…</option>
                {activeProducts.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {p.sku ? ` · ${p.sku}` : ''} — current stock {inventoryFor(snapshot, p.id)?.quantity ?? p.quantity ?? 0}
                  </option>
                ))}
              </select>
              <Button variant="secondary" onClick={addProductLine} disabled={!pickProductId} icon={<Plus className="h-4 w-4" />}>
                Add product
              </Button>
            </div>
            {lines.length === 0 ? (
              <div className="mt-3 rounded-xl border-2 border-dashed border-ink-200 px-4 py-7 text-center text-sm text-ink-500">No products added yet. Choose a product above and add it.</div>
            ) : (
              <div className="mt-3 overflow-hidden rounded-xl border border-ink-100">
                <div className="scroll-area overflow-x-auto">
                  <table className="table-base min-w-[680px]">
                    <thead>
                      <tr>
                        <th>Product</th>
                        <th className="!text-right">Quantity received</th>
                        <th className="!text-right">Unit cost (UGX)</th>
                        <th className="!text-right">Line total</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {lines.map((l) => {
                        const product = productMap.get(l.product_id);
                        const lineTotal = (Number(l.quantity) || 0) * (Number(l.unit_cost) || 0);
                        return (
                          <tr key={l.key}>
                            <td>
                              <p className="font-bold text-ink-900">{product?.name || 'Unknown product'}</p>
                              <p className="text-[11px] text-ink-500">
                                Current stock {inventoryFor(snapshot, l.product_id)?.quantity ?? product?.quantity ?? 0} · old cost {formatUGX(product?.purchase_price ?? 0)}
                              </p>
                            </td>
                            <td className="text-right">
                              <input type="number" min={0.001} step="1" value={l.quantity} onChange={(e) => setLines((prev) => prev.map((x) => (x.key === l.key ? { ...x, quantity: e.target.value } : x)))} className="input input-sm ml-auto h-9 w-24 text-right font-bold tabular-nums" aria-label={`Quantity for ${product?.name ?? 'product'}`} />
                            </td>
                            <td className="text-right">
                              <input type="number" min={0} step="100" value={l.unit_cost} onChange={(e) => setLines((prev) => prev.map((x) => (x.key === l.key ? { ...x, unit_cost: e.target.value } : x)))} className="input input-sm ml-auto h-9 w-28 text-right font-semibold tabular-nums" aria-label={`Unit cost for ${product?.name ?? 'product'}`} />
                            </td>
                            <td className="text-right font-extrabold tabular-nums text-ink-900">{formatUGX(lineTotal)}</td>
                            <td className="text-right">
                              <button type="button" onClick={() => setLines((prev) => prev.filter((x) => x.key !== l.key))} className="rounded-lg p-2 text-ink-400 hover:bg-red-50 hover:text-red-600" aria-label="Remove line">
                                <Trash2 className="h-4 w-4" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
            <div className="mt-3 flex items-center justify-between rounded-xl bg-ink-900 px-4 py-3 text-white">
              <span className="text-sm font-bold">Purchase total ({lines.length} line{lines.length === 1 ? '' : 's'})</span>
              <span className="text-xl font-extrabold tabular-nums">{formatUGX(draftTotal)}</span>
            </div>
            <p className="mt-1.5 text-[11px] text-ink-500">Average cost is recalculated automatically from current stock and this purchase cost. Selling prices are not changed automatically.</p>
          </section>

          <section className="grid gap-4 sm:grid-cols-3">
            <div className="sm:col-span-1">
              <Input
                label="Amount paid now (UGX)"
                type="number"
                inputMode="decimal"
                min={0}
                step="100"
                placeholder="0"
                value={paidAmount}
                onChange={(e) => setPaidAmount(e.target.value)}
                error={paidNumber > draftTotal + 0.005 ? 'Cannot be more than the purchase total.' : null}
                hint={paidNumber < draftTotal - 0.005 ? `Unpaid: ${formatUGX(draftTotal - paidNumber)} added to supplier balance.` : paidNumber > 0 ? 'Paid in full.' : 'Leave 0 to buy on credit from the supplier.'}
              />
              <div className="mt-2 flex gap-2">
                <button type="button" className="rounded-lg bg-ink-100 px-2.5 py-1 text-xs font-bold text-ink-700 hover:bg-ink-200" onClick={() => setPaidAmount(String(draftTotal))}>
                  Pay full
                </button>
                <button type="button" className="rounded-lg bg-ink-100 px-2.5 py-1 text-xs font-bold text-ink-700 hover:bg-ink-200" onClick={() => setPaidAmount('0')}>
                  Pay nothing (credit)
                </button>
              </div>
            </div>
            <Select label="Payment method" value={payMethod} onChange={(e) => setPayMethod(e.target.value as PaymentMethod)} disabled={paidNumber <= 0}>
              {enabledMethods.map((m) => (
                <option key={m} value={m}>
                  {PAYMENT_METHOD_LABELS[m]}
                </option>
              ))}
            </Select>
            <Textarea label="Notes (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Delivery details, transporter, condition…" />
          </section>
        </div>
      </Modal>

      {/* ---------------------------- Detail modal ---------------------------- */}
      <Modal
        open={!!detailId && !!detail}
        onClose={() => setDetailId(null)}
        title={detail ? `Purchase ${detail.purchase_no}` : 'Purchase'}
        subtitle={detail ? `${formatDate(detail.purchase_date, true)} · ${detail.supplier_name || supplierMap.get(detail.supplier_id ?? '')?.name || 'No supplier (cash purchase)'}${detail.invoice_no ? ` · Invoice ${detail.invoice_no}` : ''}` : ''}
        size="2xl"
        footer={
          detail ? (
            <>
              <Button variant="outline" onClick={() => setDetailId(null)}>
                Close
              </Button>
              {canManage && detailItems.some((i) => i.quantity - i.returned_qty > 0) ? (
                <Button variant="secondary" onClick={() => { setDetailId(null); openReturn(detail); }} icon={<RotateCcw className="h-4 w-4" />}>
                  Return items
                </Button>
              ) : null}
              {canManage && detail.supplier_id && Number(supplierMap.get(detail.supplier_id)?.balance ?? 0) > 0.009 ? (
                <Button onClick={() => { setDetailId(null); openPay(detail.supplier_id!); }} icon={<Wallet className="h-4 w-4" />}>
                  Pay supplier
                </Button>
              ) : null}
            </>
          ) : null
        }
      >
        {detail ? (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-xl bg-ink-50 p-3">
                <p className="text-[10px] font-bold uppercase tracking-wider text-ink-500">Total</p>
                <p className="mt-1 text-base font-extrabold text-ink-900">{formatUGX(detail.total)}</p>
              </div>
              <div className="rounded-xl bg-ink-50 p-3">
                <p className="text-[10px] font-bold uppercase tracking-wider text-ink-500">Paid</p>
                <p className="mt-1 text-base font-extrabold text-mint-700">{formatUGX(detail.paid_amount)}</p>
              </div>
              <div className="rounded-xl bg-ink-50 p-3">
                <p className="text-[10px] font-bold uppercase tracking-wider text-ink-500">Returned</p>
                <p className="mt-1 text-base font-extrabold text-amber-700">{formatUGX(detail.return_total || 0)}</p>
              </div>
              <div className="rounded-xl bg-ink-50 p-3">
                <p className="text-[10px] font-bold uppercase tracking-wider text-ink-500">Balance on this purchase</p>
                <p className={cx('mt-1 text-base font-extrabold', detailBalance > 0.009 ? 'text-amber-700' : detailBalance < -0.009 ? 'text-mint-700' : 'text-ink-900')}>{formatUGX(detailBalance)}</p>
              </div>
            </div>
            {detail.notes ? <p className="rounded-xl bg-ink-50 px-3.5 py-2.5 text-xs text-ink-600"><strong>Note:</strong> {detail.notes}</p> : null}

            <div className="scroll-area overflow-x-auto rounded-xl border border-ink-100">
              <table className="table-base min-w-[620px]">
                <thead>
                  <tr>
                    <th>Product</th>
                    <th className="!text-right">Qty received</th>
                    <th className="!text-right">Returned</th>
                    <th className="!text-right">Unit cost</th>
                    <th className="!text-right">Line total</th>
                  </tr>
                </thead>
                <tbody>
                  {detailItems.map((it) => (
                    <tr key={it.id}>
                      <td className="font-semibold text-ink-900">{it.product_name}</td>
                      <td className="text-right tabular-nums">{it.quantity}</td>
                      <td className={cx('text-right tabular-nums', it.returned_qty > 0 ? 'font-bold text-amber-700' : 'text-ink-400')}>{it.returned_qty || '—'}</td>
                      <td className="text-right tabular-nums">{formatUGX(it.unit_cost)}</td>
                      <td className="text-right font-bold tabular-nums">{formatUGX(it.line_total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <section>
              <h4 className="mb-2 text-xs font-bold uppercase tracking-wider text-ink-500">Payments for this purchase ({detailPayments.length})</h4>
              {detailPayments.length === 0 ? (
                <p className="rounded-xl border border-dashed border-ink-200 px-4 py-3 text-center text-xs text-ink-500">No payment is linked to this purchase yet. Supplier payments made on account are listed under Supplier payments.</p>
              ) : (
                <div className="scroll-area overflow-x-auto rounded-xl border border-ink-100">
                  <table className="table-base min-w-[520px]">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Method</th>
                        <th>Reference</th>
                        <th>Note</th>
                        <th className="!text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detailPayments.map((p) => (
                        <tr key={p.id}>
                          <td className="whitespace-nowrap text-xs">{formatDate(p.paid_at, true)}</td>
                          <td>{PAYMENT_METHOD_LABELS[p.method] || p.method}</td>
                          <td className="text-xs text-ink-500">{p.reference || '—'}</td>
                          <td className="text-xs text-ink-500">{p.notes || '—'}</td>
                          <td className="text-right font-bold tabular-nums">{formatUGX(p.amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
            <p className="text-[11px] text-ink-400">Recorded by {detail.recorded_by_name || '—'}. Supplier account balance currently: {detail.supplier_id ? formatUGX(supplierMap.get(detail.supplier_id)?.balance ?? 0) : 'no supplier account'}.</p>
          </div>
        ) : null}
      </Modal>

      {/* ---------------------------- Return modal ---------------------------- */}
      <Modal
        open={!!returnPurchase}
        onClose={() => setReturnPurchase(null)}
        title="Return items to supplier"
        subtitle={returnPurchase ? `${returnPurchase.purchase_no} · ${returnPurchase.supplier_name || supplierMap.get(returnPurchase.supplier_id ?? '')?.name || 'No supplier'}` : ''}
        size="lg"
        closeOnBackdrop={false}
        footer={
          <>
            <Button variant="outline" onClick={() => setReturnPurchase(null)} disabled={returnSaving}>
              Cancel
            </Button>
            <Button variant="danger" onClick={() => void saveReturn()} loading={returnSaving} icon={<RotateCcw className="h-4 w-4" />}>
              Record return{returnValue > 0 ? ` · ${formatUGX(returnValue)}` : ''}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {returnError ? <Alert tone="error">{returnError}</Alert> : null}
          <Alert tone="warning">Returned goods are taken out of stock at their purchase cost. The supplier balance is reduced by the return value. If you already paid the supplier in full, the balance becomes a credit with that supplier to use on a future purchase.</Alert>
          <div className="scroll-area overflow-x-auto rounded-xl border border-ink-100">
            <table className="table-base min-w-[560px]">
              <thead>
                <tr>
                  <th>Product</th>
                  <th className="!text-right">Received</th>
                  <th className="!text-right">Already returned</th>
                  <th className="!text-right">Can return</th>
                  <th className="!text-right">Return now</th>
                </tr>
              </thead>
              <tbody>
                {returnLines.map((it) => {
                  const remaining = it.quantity - it.returned_qty;
                  return (
                    <tr key={it.id}>
                      <td>
                        <p className="font-bold text-ink-900">{it.product_name}</p>
                        <p className="text-[11px] text-ink-500">{formatUGX(it.unit_cost)} each · in stock now {inventoryFor(snapshot, it.product_id)?.quantity ?? 0}</p>
                      </td>
                      <td className="text-right tabular-nums">{it.quantity}</td>
                      <td className="text-right tabular-nums">{it.returned_qty}</td>
                      <td className="text-right font-semibold tabular-nums">{remaining}</td>
                      <td className="text-right">
                        <input
                          type="number"
                          min={0}
                          max={remaining}
                          step="1"
                          value={returnQty[it.id] ?? ''}
                          placeholder="0"
                          disabled={remaining <= 0}
                          onChange={(e) => setReturnQty((prev) => ({ ...prev, [it.id]: e.target.value }))}
                          className="input input-sm ml-auto h-9 w-24 text-right font-bold tabular-nums"
                          aria-label={`Return quantity for ${it.product_name}`}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex items-center justify-between rounded-xl bg-ink-50 px-4 py-3 text-sm">
            <span className="font-semibold text-ink-600">Value of goods being returned</span>
            <span className="text-lg font-extrabold tabular-nums text-ink-900">{formatUGX(returnValue)}</span>
          </div>
          <Textarea label="Reason / notes" value={returnNotes} onChange={(e) => setReturnNotes(e.target.value)} placeholder="e.g. 2 faulty chargers returned, supplier credit note #12" />
        </div>
      </Modal>

      {/* ---------------------------- Supplier payment modal ---------------------------- */}
      <Modal
        open={payOpen}
        onClose={() => setPayOpen(false)}
        title="Pay a supplier"
        subtitle="Reduce what the shop owes a supplier. The payment is added to the cashbook automatically."
        size="md"
        closeOnBackdrop={false}
        footer={
          <>
            <Button variant="outline" onClick={() => setPayOpen(false)} disabled={paySaving}>
              Cancel
            </Button>
            <Button onClick={() => void saveSupplierPayment()} loading={paySaving} icon={<Wallet className="h-4 w-4" />}>
              Record supplier payment
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {payError ? <Alert tone="error">{payError}</Alert> : null}
          {owingSuppliers.length === 0 ? (
            <Alert tone="info">No active supplier has an outstanding balance to pay. Balances increase when you record an unpaid purchase.</Alert>
          ) : (
            <>
              <Select label="Supplier" value={paySupplierId} onChange={(e) => { setPaySupplierId(e.target.value); setPayError(null); }} required>
                <option value="">Choose a supplier with a balance</option>
                {owingSuppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} — owed {formatUGX(s.balance)}
                  </option>
                ))}
              </Select>
              {paySupplier ? (
                <div className="rounded-xl bg-ink-50 px-4 py-3 text-sm">
                  <span className="text-ink-500">Outstanding balance: </span>
                  <strong className="text-amber-700">{formatUGX(paySupplier.balance)}</strong>
                </div>
              ) : null}
              <Input
                label="Amount to pay (UGX)"
                type="number"
                inputMode="decimal"
                min={0}
                step="100"
                placeholder="0"
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
                required
                error={paySupplier && Number(payAmount) > Number(paySupplier.balance) + 0.009 ? `More than the outstanding balance (${formatUGX(paySupplier.balance)}).` : null}
                hint={paySupplier ? `Maximum ${formatUGX(paySupplier.balance)}` : undefined}
              />
              {paySupplier && Number(payAmount) > 0 ? (
                <button type="button" className="text-xs font-bold text-brand-700 hover:underline" onClick={() => setPayAmount(String(paySupplier.balance))}>
                  Pay the full balance ({formatUGX(paySupplier.balance)})
                </button>
              ) : null}
              <div className="grid gap-4 sm:grid-cols-2">
                <Select label="Payment method" value={payMethodChoice} onChange={(e) => setPayMethodChoice(e.target.value as PaymentMethod)}>
                  {enabledMethods.map((m) => (
                    <option key={m} value={m}>
                      {PAYMENT_METHOD_LABELS[m]}
                    </option>
                  ))}
                </Select>
                {payMethodChoice !== 'cash' ? <Input label="Reference (optional)" placeholder={payMethodChoice === 'mobile_money' ? 'Mobile money transaction ID' : 'Bank slip number'} value={payRef} onChange={(e) => setPayRef(e.target.value)} /> : <div />}
              </div>
              <Input label="Note (optional)" value={payNotes} onChange={(e) => setPayNotes(e.target.value)} placeholder="e.g. Part payment on invoice INV-4471" />
            </>
          )}
        </div>
      </Modal>
    </div>
  );
}
