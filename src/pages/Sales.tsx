import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { BadgeCheck, Ban, Clock3, ReceiptText, RotateCcw, Search, ShoppingBag, XCircle } from 'lucide-react';
import { PAYMENT_METHOD_LABELS, formatDate, formatUGX, round2, toDateInput } from '../../shared/calc';
import type { PaymentMethod, Sale } from '../../shared/types';
import { useAuth } from '../lib/auth';
import { useSnapshot } from '../lib/db';
import { refundSaleAction } from '../lib/actions';
import { useToast } from '../components/toast';
import ReceiptModal from '../components/ReceiptModal';
import { Alert, Badge, Button, Card, EmptyState, Input, Modal, PageHeader, SearchInput, Select, StatCard, Tabs, Textarea, cx } from '../components/ui';

type StatusFilter = 'all' | 'completed' | 'pending_credit' | 'reversed' | 'rejected';

const statusMeta: Record<string, { label: string; tone: 'green' | 'amber' | 'red' | 'gray' }> = {
  completed: { label: 'Completed', tone: 'green' },
  pending_credit: { label: 'Awaiting approval', tone: 'amber' },
  rejected: { label: 'Rejected', tone: 'red' },
  reversed: { label: 'Refunded', tone: 'gray' }
};

const payStatusLabel: Record<string, string> = {
  paid: 'Paid in full',
  partial_credit: 'Part paid · part credit',
  credit: 'On credit',
  pending: 'Not yet approved'
};

export default function SalesPage() {
  const { snapshot } = useSnapshot();
  const { hasPerm } = useAuth();
  const toast = useToast();
  const canRefund = hasPerm('sales.refund');
  const [searchParams] = useSearchParams();
  const urlQuery = searchParams.get('q') ?? '';
  const [tab, setTab] = useState<StatusFilter>('all');
  const [search, setSearch] = useState(urlQuery);

  // A search from the command palette arrives as ?q=.
  useEffect(() => {
    setSearch(urlQuery);
  }, [urlQuery]);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [cashierId, setCashierId] = useState('');
  const [receiptSale, setReceiptSale] = useState<Sale | null>(null);
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [refundSale, setRefundSale] = useState<Sale | null>(null);
  const [refundMethod, setRefundMethod] = useState<PaymentMethod>('cash');
  const [refundReason, setRefundReason] = useState('');
  const [refundError, setRefundError] = useState<string | null>(null);
  const [refundBusy, setRefundBusy] = useState(false);

  const sales = useMemo(() => {
    if (!snapshot) return [] as Sale[];
    return [...snapshot.sales].sort((a, b) => new Date(b.sold_at).getTime() - new Date(a.sold_at).getTime());
  }, [snapshot]);

  const counts = useMemo(
    () => ({
      all: sales.length,
      completed: sales.filter((s) => s.status === 'completed').length,
      pending_credit: sales.filter((s) => s.status === 'pending_credit').length,
      reversed: sales.filter((s) => s.status === 'reversed').length,
      rejected: sales.filter((s) => s.status === 'rejected').length
    }),
    [sales]
  );

  const cashiers = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of sales) map.set(s.cashier_id, s.cashier_name || snapshot?.users.find((u) => u.id === s.cashier_id)?.name || 'Staff');
    return Array.from(map.entries()).map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [sales, snapshot]);

  const filtered = useMemo(() => {
    const terms = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return sales.filter((s) => {
      if (tab !== 'all' && s.status !== tab) return false;
      if (cashierId && s.cashier_id !== cashierId) return false;
      if (from || to) {
        const d = toDateInput(new Date(s.sold_at));
        if (from && d < from) return false;
        if (to && d > to) return false;
      }
      if (terms.length) {
        const items = snapshot?.sale_items.filter((i) => i.sale_id === s.id).map((i) => i.product_name).join(' ') ?? '';
        const hay = [s.receipt_no, s.customer_name, s.cashier_name, s.notes, items].filter(Boolean).join(' ').toLowerCase();
        if (!terms.every((t) => hay.includes(t))) return false;
      }
      return true;
    });
  }, [sales, tab, search, from, to, cashierId, snapshot]);

  const summary = useMemo(() => {
    const completed = filtered.filter((s) => s.status === 'completed');
    const total = completed.reduce((sum, s) => sum + Number(s.total), 0);
    const credit = completed.reduce((sum, s) => sum + Number(s.credit_amount), 0);
    const cashCollected = completed.reduce((sum, s) => sum + Number(s.amount_paid), 0);
    const pendingTotal = filtered.filter((s) => s.status === 'pending_credit').reduce((sum, s) => sum + Number(s.total), 0);
    return { total, credit, cashCollected, pendingTotal };
  }, [filtered]);

  // Hooks must run on every render, before the snapshot guard below.
  const refundPreview = useMemo(() => {
    if (!refundSale || !snapshot) return { creditBalance: 0, refundAmount: 0, itemCount: 0, unitCount: 0 };
    const credit = snapshot.credit_sales.find((cs) => cs.sale_id === refundSale.id);
    const creditBalance = credit && credit.status === 'approved' ? round2(Number(credit.balance)) : 0;
    const items = snapshot.sale_items.filter((i) => i.sale_id === refundSale.id);
    return {
      creditBalance,
      refundAmount: round2(Math.max(0, Number(refundSale.total) - creditBalance)),
      itemCount: items.length,
      unitCount: round2(items.reduce((sum, i) => sum + Number(i.quantity), 0))
    };
  }, [refundSale, snapshot]);

  if (!snapshot) return null;

  const openReceipt = (sale: Sale) => {
    setReceiptSale(sale);
    setReceiptOpen(true);
  };

  const openRefund = (sale: Sale) => {
    setRefundSale(sale);
    setRefundMethod('cash');
    setRefundReason('');
    setRefundError(null);
  };

  const submitRefund = async () => {
    if (!refundSale) return;
    setRefundError(null);
    if (refundReason.trim().length < 3) {
      setRefundError('Enter the reason for the refund.');
      return;
    }
    setRefundBusy(true);
    try {
      const res = await refundSaleAction({ saleId: refundSale.id, method: refundMethod, reason: refundReason });
      const paidBack = res.refundAmount > 0.009 ? `${formatUGX(res.refundAmount)} paid back` : 'No money paid back';
      const debt = res.creditCancelled > 0.009 ? `, ${formatUGX(res.creditCancelled)} debt cancelled` : '';
      toast.success(`Receipt ${refundSale.receipt_no} was refunded. ${paidBack}${debt}. Stock was returned.`, 'Sale refunded');
      setRefundSale(null);
    } catch (err: any) {
      setRefundError(err?.message || 'Could not refund the sale.');
    } finally {
      setRefundBusy(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Sales & Receipts"
        subtitle="Every sale saved on this device and synced to the shop. Open a sale to reprint or download its receipt."
        actions={
          hasPerm('sales.process') ? (
            <Link to="/pos">
              <Button icon={<ShoppingBag className="h-4 w-4" />}>New sale</Button>
            </Link>
          ) : null
        }
      />

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard title="Completed sales" value={formatUGX(summary.total)} subtitle={`${filtered.filter((s) => s.status === 'completed').length} receipt(s) in this view`} icon={<ReceiptText className="h-5 w-5" />} tone="brand" />
        <StatCard title="Collected at sale" value={formatUGX(summary.cashCollected)} subtitle="Cash, mobile money and bank received" icon={<BadgeCheck className="h-5 w-5" />} tone="green" />
        <StatCard title="Credit given" value={formatUGX(summary.credit)} subtitle="From completed credit sales in this view" icon={<Clock3 className="h-5 w-5" />} tone="amber" />
        <StatCard title="Awaiting owner" value={formatUGX(summary.pendingTotal)} subtitle={`${counts.pending_credit} credit request(s) not yet decided`} icon={<Ban className="h-5 w-5" />} tone="red" />
      </div>

      <Card padding={false} className="overflow-hidden">
        <div className="border-b border-ink-100 p-4">
          <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
            <Tabs
              value={tab}
              onChange={setTab}
              tabs={[
                { value: 'all', label: 'All sales', count: counts.all },
                { value: 'completed', label: 'Completed', count: counts.completed },
                { value: 'pending_credit', label: 'Awaiting owner', count: counts.pending_credit },
                { value: 'reversed', label: 'Refunded', count: counts.reversed },
                { value: 'rejected', label: 'Rejected', count: counts.rejected }
              ]}
            />
            <div className="flex flex-wrap items-center gap-2">
              <SearchInput value={search} onChange={setSearch} placeholder="Receipt, customer, item, cashier…" className="w-full sm:w-64" />
              <Select value={cashierId} onChange={(e) => setCashierId(e.target.value)} className="w-[150px]" aria-label="Filter by cashier">
                <option value="">All cashiers</option>
                {cashiers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
              <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-[144px]" aria-label="From date" />
              <span className="text-xs text-ink-400">to</span>
              <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="w-[144px]" aria-label="To date" />
              {search || from || to || cashierId || tab !== 'all' ? (
                <button
                  type="button"
                  onClick={() => {
                    setSearch('');
                    setFrom('');
                    setTo('');
                    setCashierId('');
                    setTab('all');
                  }}
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-bold text-ink-500 hover:bg-ink-100 hover:text-ink-800"
                >
                  <XCircle className="h-3.5 w-3.5" /> Reset
                </button>
              ) : null}
            </div>
          </div>
        </div>

        {filtered.length === 0 ? (
          <EmptyState
            icon={<Search className="h-6 w-6" />}
            title={sales.length === 0 ? 'No sales recorded yet' : 'No sales match these filters'}
            description={sales.length === 0 ? 'Sales made in the Point of Sale appear here, including offline sales on this device. Receipts can be reprinted at any time.' : 'Change the tab, date range or search text to see other sales.'}
            action={
              sales.length === 0 && hasPerm('sales.process') ? (
                <Link to="/pos">
                  <Button icon={<ShoppingBag className="h-4 w-4" />}>Open Point of Sale</Button>
                </Link>
              ) : null
            }
          />
        ) : (
          <div className="scroll-area overflow-x-auto">
            <table className="table-base min-w-[940px]">
              <thead>
                <tr>
                  <th>Receipt</th>
                  <th>Date &amp; time</th>
                  <th>Customer</th>
                  <th>Cashier</th>
                  <th>Status</th>
                  <th className="!text-right">Total</th>
                  <th className="!text-right">Paid</th>
                  <th className="!text-right">Credit</th>
                  <th className="!text-right">Receipt</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((s) => {
                  const meta = statusMeta[s.status] ?? { label: s.status, tone: 'gray' as const };
                  return (
                    <tr key={s.id} className="cursor-pointer" onClick={() => openReceipt(s)}>
                      <td>
                        <span className="font-bold text-ink-900">{s.receipt_no}</span>
                        {s.sync_status === 'pending' ? <div><Badge tone="amber" className="mt-1">Waiting to sync</Badge></div> : null}
                      </td>
                      <td className="whitespace-nowrap">{formatDate(s.sold_at, true)}</td>
                      <td>{s.customer_name || <span className="text-ink-400">Walk-in</span>}</td>
                      <td>{s.cashier_name || snapshot.users.find((u) => u.id === s.cashier_id)?.name || '—'}</td>
                      <td>
                        <Badge tone={meta.tone}>{meta.label}</Badge>
                        {s.status === 'completed' ? <div className="mt-1 text-[11px] text-ink-500">{payStatusLabel[s.payment_status] ?? s.payment_status}</div> : null}
                        {s.status === 'reversed' ? (
                          <div className="mt-1 max-w-[220px] text-[11px] leading-snug text-ink-500">
                            {Number(s.refund_amount ?? 0) > 0.009
                              ? `${formatUGX(s.refund_amount)} paid back by ${PAYMENT_METHOD_LABELS[s.refund_method ?? 'cash'] || 'cash'}`
                              : 'No money paid back'}
                            {s.refunded_at ? ` · ${formatDate(s.refunded_at, true)}` : ''}
                            {s.refund_reason ? <span className="block truncate" title={s.refund_reason}>Reason: {s.refund_reason}</span> : null}
                          </div>
                        ) : null}
                      </td>
                      <td className={cx('text-right font-bold tabular-nums', s.status === 'rejected' && 'text-ink-400 line-through')}>{formatUGX(s.total)}</td>
                      <td className="text-right tabular-nums">{s.status === 'completed' ? formatUGX(s.amount_paid) : <span className="text-ink-400">—</span>}</td>
                      <td className={cx('text-right font-semibold tabular-nums', s.credit_amount > 0 && s.status === 'completed' ? 'text-amber-700' : 'text-ink-400')}>
                        {s.credit_amount > 0 && s.status === 'completed' ? formatUGX(s.credit_amount) : '—'}
                      </td>
                      <td className="text-right">
                        <div className="flex justify-end gap-1.5">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={(e) => {
                              e.stopPropagation();
                              openReceipt(s);
                            }}
                            icon={<ReceiptText className="h-3.5 w-3.5" />}
                          >
                            View
                          </Button>
                          {canRefund && s.status === 'completed' ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="text-red-600 hover:bg-red-50 hover:text-red-700"
                              onClick={(e) => {
                                e.stopPropagation();
                                openRefund(s);
                              }}
                              icon={<RotateCcw className="h-3.5 w-3.5" />}
                              title="Refund this sale and return the items to stock"
                            >
                              Refund
                            </Button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {filtered.length > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ink-100 bg-ink-50/60 px-4 py-3 text-xs text-ink-500">
            <span>
              Showing {filtered.length} of {sales.length} sale(s) visible to you.
            </span>
            <span>Tap any row to open the receipt. Pending credit sales count as revenue only after owner approval. Refunded sales are excluded.</span>
          </div>
        ) : null}
      </Card>

      <ReceiptModal sale={receiptSale} open={receiptOpen} onClose={() => setReceiptOpen(false)} />

      <Modal
        open={!!refundSale}
        onClose={() => (refundBusy ? undefined : setRefundSale(null))}
        title={`Refund receipt ${refundSale?.receipt_no ?? ''}`}
        subtitle={
          refundPreview.refundAmount > 0.009
            ? 'The whole sale is reversed. Goods go back into stock and the customer is paid back.'
            : 'The whole sale is reversed. Goods go back into stock and the unpaid credit is cancelled.'
        }
        size="md"
        footer={
          <>
            <Button variant="outline" onClick={() => setRefundSale(null)} disabled={refundBusy}>
              Cancel
            </Button>
            <Button variant="danger" onClick={() => void submitRefund()} loading={refundBusy} icon={<RotateCcw className="h-4 w-4" />}>
              {refundPreview.refundAmount > 0.009 ? `Refund ${formatUGX(refundPreview.refundAmount)}` : 'Refund and cancel credit'}
            </Button>
          </>
        }
      >
        {refundSale ? (
          <div className="space-y-4">
            {refundError ? <Alert tone="error">{refundError}</Alert> : null}
            <div className="rounded-xl border border-ink-100 bg-ink-50/70 p-4 text-sm">
              <div className="flex justify-between gap-3 py-0.5 text-ink-600">
                <span>Sale total</span>
                <span className="font-bold tabular-nums text-ink-900">{formatUGX(refundSale.total)}</span>
              </div>
              {refundPreview.creditBalance > 0 ? (
                <div className="flex justify-between gap-3 py-0.5 text-ink-600">
                  <span>Unpaid credit to cancel</span>
                  <span className="font-bold tabular-nums text-amber-700">{formatUGX(refundPreview.creditBalance)}</span>
                </div>
              ) : null}
              <div className="mt-1.5 flex justify-between gap-3 border-t border-dashed border-ink-200 pt-2 text-ink-600">
                <span className="font-bold text-ink-900">Money to pay back</span>
                <span className="text-lg font-extrabold tabular-nums text-ink-900">{formatUGX(refundPreview.refundAmount)}</span>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-ink-500">
                {refundPreview.unitCount} unit(s) from {refundPreview.itemCount} line(s) go back into stock.
              </p>
            </div>
            {refundPreview.refundAmount > 0.009 ? (
              <>
                <Select label="How is the customer paid back?" value={refundMethod} onChange={(e) => setRefundMethod(e.target.value as PaymentMethod)}>
                  <option value="cash">{PAYMENT_METHOD_LABELS.cash}</option>
                  <option value="mobile_money">{PAYMENT_METHOD_LABELS.mobile_money}</option>
                  <option value="bank">{PAYMENT_METHOD_LABELS.bank}</option>
                </Select>
                <p className="text-xs leading-relaxed text-ink-500">
                  The refund is recorded as money out of the {PAYMENT_METHOD_LABELS[refundMethod].toLowerCase()} channel in your cash session. A session opens automatically if you do not have one.
                </p>
              </>
            ) : (
              <Alert tone="info">The customer has not paid anything yet. No money is paid back, so no payment method and no cashbook entry are needed. The unpaid credit is cancelled.</Alert>
            )}
            <Textarea label="Reason for the refund" required placeholder="e.g. Phone did not charge. Item returned in good condition." value={refundReason} onChange={(e) => setRefundReason(e.target.value)} rows={2} />
            <p className="text-xs leading-relaxed text-ink-500">A refund cannot be undone. The receipt stays on record with the status “Refunded”, and the action is written to the audit log.</p>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
