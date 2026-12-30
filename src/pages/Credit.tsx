import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  BadgeCheck,
  Banknote,
  CheckCircle2,
  Clock3,
  FileText,
  History,
  ReceiptText,
  ShieldAlert,
  UserRound,
  Wallet,
  XCircle
} from 'lucide-react';
import { PAYMENT_METHOD_LABELS, ageInDays, enabledPaymentMethods, formatDate, formatUGX, round2 } from '../../shared/calc';
import type { Approval, CreditSale, PaymentMethod } from '../../shared/types';
import { useAuth } from '../lib/auth';
import { inventoryFor, useSnapshot } from '../lib/db';
import { approveReconciliationAction, decideCreditAction, repayCreditAction } from '../lib/actions';
import { useToast } from '../components/toast';
import { Alert, Badge, Button, Card, EmptyState, Input, Modal, PageHeader, SearchInput, Select, StatCard, Tabs, Textarea, Toggle, cx } from '../components/ui';

type TabKey = 'approvals' | 'debtors' | 'repayments' | 'reconciliations';

function overdueDays(cs: CreditSale): number {
  if (cs.status !== 'approved' || Number(cs.balance) <= 0.009 || !cs.due_date) return 0;
  const due = new Date(cs.due_date).getTime();
  if (Number.isNaN(due) || due >= Date.now()) return 0;
  return Math.max(1, Math.floor((Date.now() - due) / 86400000));
}

export default function CreditPage() {
  const { snapshot } = useSnapshot();
  const { hasPerm } = useAuth();
  const toast = useToast();
  const canApprove = hasPerm('credit.approve');
  const canRepay = hasPerm('credit.repay');

  const [tab, setTab] = useState<TabKey>('approvals');
  const [search, setSearch] = useState('');
  const [debtorFilter, setDebtorFilter] = useState<'open' | 'overdue' | 'paid' | 'all'>('open');
  const [showDecided, setShowDecided] = useState(false);

  // Decision modal
  const [decisionTarget, setDecisionTarget] = useState<{ approvalId: string; decision: 'approved' | 'rejected' } | null>(null);
  const [decisionNotes, setDecisionNotes] = useState('');
  const [overrideLimit, setOverrideLimit] = useState(false);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [decisionSaving, setDecisionSaving] = useState(false);

  // Repayment modal
  const [repayOpen, setRepayOpen] = useState(false);
  const [repayCustomerId, setRepayCustomerId] = useState('');
  const [repayCreditSaleId, setRepayCreditSaleId] = useState<string | null>(null);
  const [repayAmount, setRepayAmount] = useState('');
  const [repayMethod, setRepayMethod] = useState<PaymentMethod>('cash');
  const [repayRef, setRepayRef] = useState('');
  const [repayNotes, setRepayNotes] = useState('');
  const [repayError, setRepayError] = useState<string | null>(null);
  const [repaySaving, setRepaySaving] = useState(false);

  // Reconciliation modal
  const [reconApprovalId, setReconApprovalId] = useState<string | null>(null);
  const [reconNotes, setReconNotes] = useState('');
  const [reconError, setReconError] = useState<string | null>(null);
  const [reconSaving, setReconSaving] = useState(false);

  const enabledMethods = useMemo(() => (snapshot ? enabledPaymentMethods(snapshot.settings) : (['cash'] as PaymentMethod[])), [snapshot]);
  const customerMap = useMemo(() => new Map((snapshot?.customers ?? []).map((c) => [c.id, c])), [snapshot]);

  const creditApprovals = useMemo(
    () => [...(snapshot?.approvals ?? [])].filter((a) => a.type === 'credit_sale').sort((a, b) => b.requested_at.localeCompare(a.requested_at)),
    [snapshot]
  );
  const pendingCredit = creditApprovals.filter((a) => a.status === 'pending');
  const decidedCredit = creditApprovals.filter((a) => a.status !== 'pending');
  const pendingRecon = useMemo(() => (snapshot?.approvals ?? []).filter((a) => a.type === 'cash_reconciliation' && a.status === 'pending').sort((a, b) => b.requested_at.localeCompare(a.requested_at)), [snapshot]);

  const debtors = useMemo(() => {
    const list = (snapshot?.credit_sales ?? []).filter((cs) => cs.status !== 'pending' && cs.status !== 'rejected');
    return [...list].sort((a, b) => overdueDays(b) - overdueDays(a) || b.created_at.localeCompare(a.created_at));
  }, [snapshot]);

  const repayments = useMemo(() => [...(snapshot?.credit_payments ?? [])].sort((a, b) => b.paid_at.localeCompare(a.paid_at)), [snapshot]);

  const stats = useMemo(() => {
    const pendingTotal = pendingCredit.reduce((s, a) => s + Number((a.details as any)?.credit_amount ?? 0), 0);
    const outstanding = (snapshot?.customers ?? []).reduce((s, c) => s + Math.max(0, Number(c.outstanding_balance)), 0);
    const overdue = debtors.filter((d) => overdueDays(d) > 0).reduce((s, d) => s + Number(d.balance), 0);
    const overdueCount = debtors.filter((d) => overdueDays(d) > 0).length;
    return { pendingTotal, outstanding, overdue, overdueCount };
  }, [pendingCredit, snapshot, debtors]);

  const term = search.trim().toLowerCase();
  const filteredDebtors = debtors.filter((d) => {
    if (debtorFilter === 'open' && !(d.status === 'approved' && Number(d.balance) > 0.009)) return false;
    if (debtorFilter === 'overdue' && overdueDays(d) <= 0) return false;
    if (debtorFilter === 'paid' && d.status !== 'paid') return false;
    if (term) {
      const hay = [d.customer_name, d.customer_phone, d.receipt_no].filter(Boolean).join(' ').toLowerCase();
      if (!hay.includes(term)) return false;
    }
    return true;
  });
  const filteredRepayments = repayments.filter((p) => {
    if (!term) return true;
    const hay = [p.customer_name, p.reference, p.notes, PAYMENT_METHOD_LABELS[p.method]].filter(Boolean).join(' ').toLowerCase();
    return hay.includes(term);
  });

  if (!snapshot) return null;

  // Fresh objects for modals
  const decisionApproval: Approval | undefined = decisionTarget ? snapshot.approvals.find((a) => a.id === decisionTarget.approvalId) : undefined;
  const decisionDetails: any = decisionApproval?.details ?? {};
  const decisionCredit: CreditSale | undefined = decisionApproval ? snapshot.credit_sales.find((cs) => cs.id === decisionApproval.reference_id) : undefined;
  const decisionCustomer = decisionCredit ? customerMap.get(decisionCredit.customer_id) : undefined;
  const decisionSale = decisionCredit ? snapshot.sales.find((s) => s.id === decisionCredit.sale_id) : undefined;
  const decisionSaleItems = decisionSale ? snapshot.sale_items.filter((i) => i.sale_id === decisionSale.id) : [];
  const decisionCreditAmount = Number(decisionCredit?.principal ?? decisionDetails.credit_amount ?? 0);
  const decisionExceeds = !!decisionCustomer && Number(decisionCustomer.outstanding_balance) + decisionCreditAmount > Number(decisionCustomer.credit_limit) + 0.005;
  const decisionShortages =
    decisionTarget?.decision === 'approved' && !snapshot.settings.allow_negative_stock
      ? decisionSaleItems
          .map((it) => ({ item: it, stock: Number(inventoryFor(snapshot, it.product_id)?.quantity ?? snapshot.products.find((p) => p.id === it.product_id)?.quantity ?? 0) }))
          .filter((x) => x.item.quantity > x.stock + 0.0001)
      : [];

  const reconApproval = reconApprovalId ? snapshot.approvals.find((a) => a.id === reconApprovalId) : undefined;
  const reconDetails: any = reconApproval?.details ?? {};

  // ------------------------------- Actions -------------------------------
  const openDecision = (approval: Approval, decision: 'approved' | 'rejected') => {
    setDecisionTarget({ approvalId: approval.id, decision });
    setDecisionNotes('');
    setOverrideLimit(false);
    setDecisionError(null);
  };

  const submitDecision = async () => {
    if (!decisionTarget || !decisionApproval || !decisionCredit || !decisionSale) return;
    setDecisionError(null);
    const decision = decisionTarget.decision;
    if (decision === 'rejected' && !decisionNotes.trim()) {
      setDecisionError('Give a short reason so the cashier and customer understand why the credit was rejected.');
      return;
    }
    if (decision === 'approved') {
      if (decisionShortages.length > 0) {
        setDecisionError(`Not enough stock to release this sale: ${decisionShortages.map((x) => `${x.item.product_name} (need ${x.item.quantity}, have ${x.stock})`).join('; ')}. Reject the request, or wait until stock is received.`);
        return;
      }
      if (decisionExceeds && !overrideLimit) {
        setDecisionError('This approval takes the customer over their credit limit. Tick “Override credit limit” to approve it anyway, or update the customer limit first.');
        return;
      }
      if (decisionExceeds && overrideLimit && !canApprove) {
        setDecisionError('Only the owner can override a credit limit.');
        return;
      }
    }
    setDecisionSaving(true);
    try {
      await decideCreditAction(decisionApproval, decision, decisionNotes, decision === 'approved' && overrideLimit);
      if (decision === 'approved') toast.success(`${decisionCustomer?.name ?? 'Customer'}'s credit sale ${decisionSale.receipt_no} approved. Stock, debt and cash are updated.`, 'Credit approved');
      else toast.success(`Credit request ${decisionSale.receipt_no} rejected. Stock and debt were not changed.`, 'Credit rejected');
      setDecisionTarget(null);
    } catch (err: any) {
      setDecisionError(err?.message || 'Could not save the decision.');
    } finally {
      setDecisionSaving(false);
    }
  };

  const openRepay = (customerId = '', creditSaleId: string | null = null) => {
    setRepayCustomerId(customerId);
    setRepayCreditSaleId(creditSaleId);
    setRepayAmount('');
    setRepayMethod(enabledMethods[0] ?? 'cash');
    setRepayRef('');
    setRepayNotes('');
    setRepayError(null);
    setRepayOpen(true);
  };

  const repayCustomer = repayCustomerId ? customerMap.get(repayCustomerId) : undefined;
  // No hook here: this sits below the snapshot guard and only runs when snapshot exists.
  const repayOpenCredits: CreditSale[] = !repayCustomerId
    ? []
    : snapshot.credit_sales
        .filter((cs) => cs.customer_id === repayCustomerId && cs.status === 'approved' && Number(cs.balance) > 0.009 && (!repayCreditSaleId || cs.id === repayCreditSaleId))
        .sort((a, b) => {
          const ad = a.due_date ? new Date(a.due_date).getTime() : Number.MAX_SAFE_INTEGER;
          const bd = b.due_date ? new Date(b.due_date).getTime() : Number.MAX_SAFE_INTEGER;
          return ad - bd || a.created_at.localeCompare(b.created_at);
        });

  const repaymentAmount = round2(Number(repayAmount) || 0);
  const repayAllocationPreview = (() => {
    let left = repaymentAmount;
    const out: Array<{ receipt: string; due?: string | null; amount: number; after: number }> = [];
    for (const cs of repayOpenCredits) {
      if (left <= 0.0001) break;
      const alloc = round2(Math.min(Number(cs.balance), left));
      out.push({ receipt: cs.receipt_no || 'Credit sale', due: cs.due_date, amount: alloc, after: round2(Number(cs.balance) - alloc) });
      left = round2(left - alloc);
    }
    return out;
  })();
  const repayOpenTotal = round2(repayOpenCredits.reduce((s, cs) => s + Number(cs.balance), 0));

  const submitRepay = async () => {
    setRepayError(null);
    if (!repayCustomer) return setRepayError('Choose the customer who is paying.');
    if (!Number.isFinite(Number(repayAmount)) || repaymentAmount <= 0) return setRepayError('Enter a repayment amount greater than zero.');
    if (repaymentAmount > Number(repayCustomer.outstanding_balance) + 0.009) return setRepayError(`The repayment is more than the customer's outstanding balance (${formatUGX(repayCustomer.outstanding_balance)}).`);
    if (repayCreditSaleId && repaymentAmount > repayOpenTotal + 0.009) return setRepayError(`This repayment is more than the balance on the selected credit sale (${formatUGX(repayOpenTotal)}).`);
    setRepaySaving(true);
    try {
      await repayCreditAction({ customerId: repayCustomer.id, amount: repaymentAmount, method: repayMethod, reference: repayRef.trim() || null, notes: repayNotes.trim() || null, creditSaleId: repayCreditSaleId });
      toast.success(`${formatUGX(repaymentAmount)} received from ${repayCustomer.name}. New outstanding balance: ${formatUGX(Math.max(0, Number(repayCustomer.outstanding_balance) - repaymentAmount))}.`, 'Repayment recorded');
      setRepayOpen(false);
    } catch (err: any) {
      setRepayError(err?.message || 'Could not record the repayment.');
    } finally {
      setRepaySaving(false);
    }
  };

  const openRecon = (approval: Approval) => {
    setReconApprovalId(approval.id);
    setReconNotes('');
    setReconError(null);
  };
  const submitRecon = async () => {
    if (!reconApproval) return;
    setReconSaving(true);
    try {
      await approveReconciliationAction(reconApproval, reconNotes);
      toast.success('Cash reconciliation approved.');
      setReconApprovalId(null);
    } catch (err: any) {
      setReconError(err?.message || 'Could not approve the reconciliation.');
    } finally {
      setReconSaving(false);
    }
  };

  const owingCustomers = [...(snapshot.customers ?? [])].filter((c) => Number(c.outstanding_balance) > 0.009 && c.is_active).sort((a, b) => a.name.localeCompare(b.name));

  // ------------------------------- Render -------------------------------
  const renderApprovalCard = (a: Approval, decided: boolean) => {
    const d: any = a.details ?? {};
    const liveCustomer = d.customer_id ? customerMap.get(d.customer_id) : undefined;
    const over = liveCustomer ? Number(liveCustomer.outstanding_balance) + Number(d.credit_amount ?? 0) > Number(liveCustomer.credit_limit) + 0.005 : false;
    return (
      <div key={a.id} className="rounded-2xl border border-ink-100 bg-white p-4 shadow-card sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[15px] font-extrabold text-ink-900">{d.customer_name || 'Customer'}</h3>
              <Badge tone={a.status === 'pending' ? 'amber' : a.status === 'approved' ? 'green' : 'red'}>{a.status === 'pending' ? 'Waiting for owner' : a.status === 'approved' ? 'Approved' : 'Rejected'}</Badge>
              {over && a.status === 'pending' ? <Badge tone="red">Over credit limit</Badge> : null}
              {d.override_limit ? <Badge tone="violet">Limit overridden</Badge> : null}
            </div>
            <p className="mt-1 text-xs text-ink-500">
              Receipt <strong className="text-ink-700">{d.receipt_no || '—'}</strong> · Requested by {a.requested_by_name || 'staff'} · {formatDate(a.requested_at, true)}
            </p>
            {d.customer_phone ? <p className="mt-0.5 text-xs text-ink-500">Customer phone: {d.customer_phone}</p> : null}
          </div>
          <div className="text-right">
            <p className="text-[10px] font-bold uppercase tracking-wider text-ink-500">Credit requested</p>
            <p className="text-xl font-extrabold tabular-nums text-amber-700">{formatUGX(Number(d.credit_amount) || 0)}</p>
            <p className="text-[11px] text-ink-500">Sale total {formatUGX(Number(d.total) || 0)} · paid now {formatUGX(Number(d.non_credit_amount) || 0)}</p>
          </div>
        </div>

        <div className="mt-3 grid gap-3 rounded-xl bg-ink-50/80 p-3 text-xs sm:grid-cols-2">
          <div>
            <p className="font-bold text-ink-700">Items ({Array.isArray(d.items) ? d.items.length : d.item_count ?? 0})</p>
            <ul className="mt-1 space-y-0.5 text-ink-600">
              {(Array.isArray(d.items) ? d.items : []).slice(0, 6).map((it: any, i: number) => (
                <li key={i}>
                  {it.quantity} × {it.name} @ {formatUGX(it.unit_price)}
                </li>
              ))}
              {Array.isArray(d.items) && d.items.length > 6 ? <li className="text-ink-400">+ {d.items.length - 6} more item(s)</li> : null}
            </ul>
          </div>
          <div className="space-y-1 text-ink-600">
            <p>
              <span className="font-bold text-ink-700">Due date:</span> {formatDate(d.due_date)}
            </p>
            <p>
              <span className="font-bold text-ink-700">Credit limit:</span> {formatUGX(Number(liveCustomer?.credit_limit ?? d.customer_credit_limit) || 0)} · Outstanding {formatUGX(Number(liveCustomer?.outstanding_balance ?? d.customer_outstanding) || 0)}
            </p>
            {over ? (
              <p className="flex items-start gap-1 font-semibold text-amber-800">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> Approving needs an explicit credit limit override.
              </p>
            ) : null}
            {a.status !== 'pending' ? (
              <p>
                <span className="font-bold text-ink-700">{a.status === 'approved' ? 'Approved' : 'Rejected'} by</span> {a.decided_by_name || 'owner'} · {formatDate(a.decided_at, true)}
              </p>
            ) : null}
            {a.notes ? <p><span className="font-bold text-ink-700">Note:</span> {a.notes}</p> : null}
          </div>
        </div>

        {decided ? null : !canApprove ? (
          <p className="mt-3 flex items-center gap-1.5 text-xs font-semibold text-ink-500">
            <ShieldAlert className="h-4 w-4" /> Only the owner can approve or reject credit sales. The request waits until the owner decides.
          </p>
        ) : (
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <Button variant="outline" className="text-red-700 hover:bg-red-50" onClick={() => openDecision(a, 'rejected')} icon={<XCircle className="h-4 w-4" />}>
              Reject
            </Button>
            <Button variant="success" onClick={() => openDecision(a, 'approved')} icon={<CheckCircle2 className="h-4 w-4" />}>
              Approve credit sale
            </Button>
          </div>
        )}
      </div>
    );
  };

  return (
    <div>
      <PageHeader
        title="Credit & Approvals"
        subtitle="Every credit sale waits here for the owner. Approving checks stock and the customer's credit limit before releasing goods and recording the debt."
        actions={
          canRepay ? (
            <Button onClick={() => openRepay()} icon={<Wallet className="h-4 w-4" />}>
              Receive repayment
            </Button>
          ) : null
        }
      />

      <div className="mb-5 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard title="Credit awaiting owner" value={formatUGX(stats.pendingTotal)} subtitle={`${pendingCredit.length} request(s) waiting`} icon={<Clock3 className="h-5 w-5" />} tone={pendingCredit.length > 0 ? 'amber' : 'green'} />
        <StatCard title="Outstanding customer debt" value={formatUGX(stats.outstanding)} subtitle="Approved credit not yet repaid" icon={<UsersIcon />} tone="brand" />
        <StatCard title="Overdue debt" value={formatUGX(stats.overdue)} subtitle={`${stats.overdueCount} credit sale(s) past due date`} icon={<AlertTriangle className="h-5 w-5" />} tone={stats.overdueCount > 0 ? 'red' : 'green'} />
        <StatCard title="Cash reconciliations" value={String(pendingRecon.length)} subtitle="Waiting for owner approval" icon={<Banknote className="h-5 w-5" />} tone={pendingRecon.length > 0 ? 'amber' : 'green'} />
      </div>

      {!canApprove ? (
        <div className="mb-4">
          <Alert tone="info" title="Credit approval is owner-only">You can request credit sales and record repayments according to your permissions. Only the owner account can approve or reject credit requests and cash reconciliations.</Alert>
        </div>
      ) : null}

      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Tabs
          value={tab}
          onChange={(v) => {
            setTab(v);
            setSearch('');
          }}
          tabs={[
            { value: 'approvals', label: 'Credit approvals', count: pendingCredit.length },
            { value: 'debtors', label: 'Debtors & credit sales', count: debtors.filter((d) => d.status === 'approved' && Number(d.balance) > 0.009).length },
            { value: 'repayments', label: 'Repayments', count: repayments.length },
            ...(canApprove ? [{ value: 'reconciliations' as TabKey, label: 'Cash reconciliations', count: pendingRecon.length }] : [])
          ]}
        />
        {tab !== 'approvals' && tab !== 'reconciliations' ? <SearchInput value={search} onChange={setSearch} placeholder="Customer, receipt, reference…" className="w-full sm:w-72" /> : null}
        {tab === 'debtors' ? (
          <Select value={debtorFilter} onChange={(e) => setDebtorFilter(e.target.value as any)} className="w-full sm:w-48" aria-label="Filter credit sales">
            <option value="open">Open balances</option>
            <option value="overdue">Overdue only</option>
            <option value="paid">Fully paid</option>
            <option value="all">All credit sales</option>
          </Select>
        ) : null}
      </div>

      {/* ---------------------------- Approvals tab ---------------------------- */}
      {tab === 'approvals' ? (
        <div className="space-y-4">
          {pendingCredit.length === 0 ? (
            <Card>
              <EmptyState icon={<BadgeCheck className="h-6 w-6" />} title="No credit requests waiting" description="When a cashier requests a credit sale at the POS, it appears here for the owner to approve or reject. Goods stay in stock and no debt is created until then." />
            </Card>
          ) : (
            pendingCredit.map((a) => renderApprovalCard(a, false))
          )}

          {decidedCredit.length > 0 ? (
            <div className="pt-2">
              <button type="button" onClick={() => setShowDecided((v) => !v)} className="inline-flex items-center gap-2 rounded-xl border border-ink-200 bg-white px-3.5 py-2 text-xs font-bold text-ink-700 hover:bg-ink-50">
                <History className="h-4 w-4" />
                {showDecided ? 'Hide' : 'Show'} decided requests ({decidedCredit.length})
              </button>
              {showDecided ? <div className="mt-3 space-y-3">{decidedCredit.slice(0, 40).map((a) => renderApprovalCard(a, true))}</div> : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* ---------------------------- Debtors tab ---------------------------- */}
      {tab === 'debtors' ? (
        <Card padding={false} className="overflow-hidden">
          {filteredDebtors.length === 0 ? (
            <EmptyState icon={<UserRound className="h-6 w-6" />} title={debtors.length === 0 ? 'No credit sales yet' : 'No credit sales match these filters'} description={debtors.length === 0 ? 'Approved credit sales appear here with their running balances and due dates.' : 'Try another filter or search word.'} />
          ) : (
            <div className="scroll-area overflow-x-auto">
              <table className="table-base min-w-[1040px]">
                <thead>
                  <tr>
                    <th>Customer</th>
                    <th>Receipt</th>
                    <th>Sale date</th>
                    <th>Due date</th>
                    <th>Status</th>
                    <th className="!text-right">Credit</th>
                    <th className="!text-right">Paid</th>
                    <th className="!text-right">Balance</th>
                    <th className="!text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredDebtors.map((cs) => {
                    const od = overdueDays(cs);
                    return (
                      <tr key={cs.id}>
                        <td>
                          <p className="font-bold text-ink-900">{cs.customer_name || customerMap.get(cs.customer_id)?.name || 'Customer'}</p>
                          <p className="text-[11px] text-ink-500">{cs.customer_phone || customerMap.get(cs.customer_id)?.phone || 'No phone'}</p>
                        </td>
                        <td className="font-semibold">{cs.receipt_no || '—'}</td>
                        <td className="whitespace-nowrap text-xs">{formatDate(cs.created_at)}</td>
                        <td className="whitespace-nowrap text-xs">{formatDate(cs.due_date)}</td>
                        <td>
                          <Badge tone={cs.status === 'paid' ? 'green' : cs.status === 'cancelled' ? 'gray' : od > 0 ? 'red' : 'blue'}>
                            {cs.status === 'paid' ? 'Paid' : cs.status === 'cancelled' ? 'Cancelled' : od > 0 ? 'Overdue' : 'Open'}
                          </Badge>
                          {od > 0 ? <div className="mt-1 text-[10px] font-bold text-red-600">{od} day(s) late</div> : null}
                        </td>
                        <td className="text-right tabular-nums">{formatUGX(cs.principal)}</td>
                        <td className="text-right tabular-nums text-mint-700">{formatUGX(cs.amount_paid)}</td>
                        <td className={cx('text-right font-extrabold tabular-nums', Number(cs.balance) > 0.009 ? 'text-amber-700' : 'text-ink-400')}>{formatUGX(cs.balance)}</td>
                        <td className="text-right">
                          {canRepay && cs.status === 'approved' && Number(cs.balance) > 0.009 ? (
                            <Button size="sm" variant="outline" onClick={() => openRepay(cs.customer_id, cs.id)} icon={<Wallet className="h-3.5 w-3.5" />}>
                              Repay {formatUGX(cs.balance).replace('UGX ', '')}
                            </Button>
                          ) : (
                            <span className="text-xs text-ink-400">{cs.status === 'paid' ? 'Settled' : cs.status === 'cancelled' ? 'Refunded' : '—'}</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {filteredDebtors.length > 0 ? <div className="border-t border-ink-100 bg-ink-50/60 px-4 py-3 text-xs text-ink-500">Showing {filteredDebtors.length} credit sale(s). Pending requests are excluded until the owner approves them. Credit sales on refunded receipts show as Cancelled. Overdue means the due date has passed and a balance remains.</div> : null}
        </Card>
      ) : null}

      {/* ---------------------------- Repayments tab ---------------------------- */}
      {tab === 'repayments' ? (
        <Card padding={false} className="overflow-hidden">
          {filteredRepayments.length === 0 ? (
            <EmptyState icon={<Wallet className="h-6 w-6" />} title={repayments.length === 0 ? 'No repayments recorded yet' : 'No repayments match your search'} description="Repayments reduce the customer's oldest credit sales first. Cash, mobile money and bank repayments are added to the cashbook automatically." action={canRepay && owingCustomers.length > 0 ? <Button onClick={() => openRepay()} icon={<Wallet className="h-4 w-4" />}>Receive repayment</Button> : undefined} />
          ) : (
            <div className="scroll-area overflow-x-auto">
              <table className="table-base min-w-[860px]">
                <thead>
                  <tr>
                    <th>Date &amp; time</th>
                    <th>Customer</th>
                    <th>Method</th>
                    <th>Reference</th>
                    <th>Note</th>
                    <th>Received by</th>
                    <th className="!text-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRepayments.map((p) => {
                    const cs = snapshot.credit_sales.find((x) => x.id === p.credit_sale_id);
                    return (
                      <tr key={p.id}>
                        <td className="whitespace-nowrap text-xs">{formatDate(p.paid_at, true)}</td>
                        <td>
                          <p className="font-bold text-ink-900">{p.customer_name || customerMap.get(p.customer_id)?.name || 'Customer'}</p>
                          {cs?.receipt_no ? <p className="text-[11px] text-ink-500">Receipt {cs.receipt_no}</p> : null}
                        </td>
                        <td>{PAYMENT_METHOD_LABELS[p.method] || p.method}</td>
                        <td className="text-xs text-ink-500">{p.reference || '—'}</td>
                        <td className="max-w-[220px] truncate text-xs text-ink-500" title={p.notes ?? ''}>{p.notes || '—'}</td>
                        <td className="text-xs text-ink-600">{snapshot.users.find((u) => u.id === p.received_by)?.name || '—'}</td>
                        <td className="text-right font-extrabold tabular-nums text-mint-700">{formatUGX(p.amount)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {filteredRepayments.length > 0 ? <div className="border-t border-ink-100 bg-ink-50/60 px-4 py-3 text-xs text-ink-500">Showing {filteredRepayments.length} repayment(s). One payment may cover several credit sales; each allocation is listed separately.</div> : null}
        </Card>
      ) : null}

      {/* ---------------------------- Reconciliations tab ---------------------------- */}
      {tab === 'reconciliations' && canApprove ? (
        <div className="space-y-4">
          {pendingRecon.length === 0 ? (
            <Card>
              <EmptyState icon={<Banknote className="h-6 w-6" />} title="No cash reconciliations waiting" description="When a cashier closes a session, the expected cash, counted cash and any shortage or surplus appear here for the owner to review. Managers' and attendants' closings wait for approval; the owner's own closings are approved automatically." />
            </Card>
          ) : (
            pendingRecon.map((a) => {
              const d: any = a.details ?? {};
              const variance = Number(d.variance) || 0;
              const recon = snapshot.cash_reconciliations.find((r) => r.id === a.reference_id);
              return (
                <Card key={a.id}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-[15px] font-extrabold text-ink-900">Cash session closing · {d.cashier_name || a.requested_by_name || 'Staff'}</h3>
                        <Badge tone={variance < 0 ? 'red' : variance > 0 ? 'amber' : 'green'}>{variance < 0 ? 'Shortage' : variance > 0 ? 'Surplus' : 'Balanced'}</Badge>
                      </div>
                      <p className="mt-1 text-xs text-ink-500">Submitted {formatDate(a.requested_at, true)}</p>
                    </div>
                    <div className="text-right">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-ink-500">Variance</p>
                      <p className={cx('text-xl font-extrabold tabular-nums', variance < 0 ? 'text-red-600' : variance > 0 ? 'text-amber-700' : 'text-mint-700')}>{formatUGX(variance)}</p>
                    </div>
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-3 rounded-xl bg-ink-50/80 p-3 text-xs sm:grid-cols-4">
                    <div>
                      <p className="text-ink-500">Opening balance</p>
                      <p className="mt-0.5 font-bold text-ink-900">{formatUGX(Number(snapshot.cash_sessions.find((s) => s.id === recon?.session_id)?.opening_balance ?? 0))}</p>
                    </div>
                    <div>
                      <p className="text-ink-500">Expected in drawer</p>
                      <p className="mt-0.5 font-bold text-ink-900">{formatUGX(Number(d.expected_cash ?? recon?.expected_cash) || 0)}</p>
                    </div>
                    <div>
                      <p className="text-ink-500">Counted cash</p>
                      <p className="mt-0.5 font-bold text-ink-900">{formatUGX(Number(d.actual_cash ?? recon?.actual_cash) || 0)}</p>
                    </div>
                    <div>
                      <p className="text-ink-500">Session</p>
                      <p className="mt-0.5 truncate text-[11px] text-ink-600">{d.session_id ? `#${String(d.session_id).slice(0, 8)}` : '—'}</p>
                    </div>
                  </div>
                  {d.notes ? <p className="mt-2 text-xs text-ink-600"><strong>Cashier note:</strong> {d.notes}</p> : null}
                  <div className="mt-4 flex justify-end">
                    <Button variant="success" onClick={() => openRecon(a)} icon={<CheckCircle2 className="h-4 w-4" />}>
                      Review &amp; approve reconciliation
                    </Button>
                  </div>
                </Card>
              );
            })
          )}

          <Card padding={false}>
            <div className="border-b border-ink-100 px-4 py-3">
              <h3 className="text-sm font-extrabold text-ink-900">Reconciliation history</h3>
              <p className="text-xs text-ink-500">Closed cash sessions and their approval status</p>
            </div>
            {snapshot.cash_reconciliations.length === 0 ? (
              <EmptyState icon={<FileText className="h-6 w-6" />} title="No closed sessions yet" description="Reconciliations appear after a cashier closes a cash session." />
            ) : (
              <div className="scroll-area max-h-[420px] overflow-auto">
                <table className="table-base min-w-[840px]">
                  <thead>
                    <tr>
                      <th>Closed at</th>
                      <th>Closed by</th>
                      <th className="!text-right">Expected</th>
                      <th className="!text-right">Counted</th>
                      <th className="!text-right">Variance</th>
                      <th>Status</th>
                      <th>Approved by</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...snapshot.cash_reconciliations].sort((a, b) => b.closed_at.localeCompare(a.closed_at)).slice(0, 60).map((r) => (
                      <tr key={r.id}>
                        <td className="whitespace-nowrap text-xs">{formatDate(r.closed_at, true)}</td>
                        <td>{r.closed_by_name || snapshot.users.find((u) => u.id === r.closed_by)?.name || '—'}</td>
                        <td className="text-right tabular-nums">{formatUGX(r.expected_cash)}</td>
                        <td className="text-right tabular-nums">{formatUGX(r.actual_cash)}</td>
                        <td className={cx('text-right font-bold tabular-nums', Number(r.variance) < 0 ? 'text-red-600' : Number(r.variance) > 0 ? 'text-amber-700' : 'text-mint-700')}>{formatUGX(r.variance)}</td>
                        <td>
                          <Badge tone={r.status === 'approved' ? 'green' : 'amber'}>{r.status === 'approved' ? 'Approved' : 'Waiting for owner'}</Badge>
                        </td>
                        <td className="text-xs text-ink-600">{r.approved_by ? snapshot.users.find((u) => u.id === r.approved_by)?.name || '—' : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      ) : null}

      {/* ---------------------------- Decision modal ---------------------------- */}
      <Modal
        open={!!decisionTarget && !!decisionApproval}
        onClose={() => setDecisionTarget(null)}
        title={decisionTarget?.decision === 'approved' ? 'Approve credit sale' : 'Reject credit request'}
        subtitle={decisionCredit && decisionCustomer ? `${decisionCustomer.name} · ${decisionSale?.receipt_no || ''} · credit ${formatUGX(decisionCreditAmount)}` : ''}
        size="lg"
        closeOnBackdrop={false}
        footer={
          <>
            <Button variant="outline" onClick={() => setDecisionTarget(null)} disabled={decisionSaving}>
              Cancel
            </Button>
            <Button variant={decisionTarget?.decision === 'approved' ? 'success' : 'danger'} onClick={() => void submitDecision()} loading={decisionSaving} icon={decisionTarget?.decision === 'approved' ? <CheckCircle2 className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}>
              {decisionTarget?.decision === 'approved' ? 'Approve and release goods' : 'Reject credit request'}
            </Button>
          </>
        }
      >
        {decisionTarget && decisionApproval && decisionCredit && decisionSale && decisionCustomer ? (
          <div className="space-y-4">
            {decisionError ? <Alert tone="error">{decisionError}</Alert> : null}
            <div className="grid gap-3 rounded-xl bg-ink-50 p-4 text-sm sm:grid-cols-3">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-ink-500">Sale total</p>
                <p className="mt-1 font-extrabold text-ink-900">{formatUGX(decisionSale.total)}</p>
              </div>
              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-ink-500">Paid up-front</p>
                <p className="mt-1 font-extrabold text-ink-900">{formatUGX(Number(decisionDetails.non_credit_amount) || 0)}</p>
              </div>
              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-ink-500">Credit to add to debt</p>
                <p className="mt-1 font-extrabold text-amber-700">{formatUGX(decisionCreditAmount)}</p>
              </div>
            </div>

            {decisionTarget.decision === 'approved' ? (
              <>
                <div className="rounded-xl border border-ink-100 p-3 text-xs">
                  <p className="mb-1.5 font-bold text-ink-800">Items to release from stock</p>
                  <ul className="space-y-1">
                    {decisionSaleItems.map((it) => {
                      const stock = Number(inventoryFor(snapshot, it.product_id)?.quantity ?? snapshot.products.find((p) => p.id === it.product_id)?.quantity ?? 0);
                      const short = it.quantity > stock + 0.0001 && !snapshot.settings.allow_negative_stock;
                      return (
                        <li key={it.id} className={cx('flex justify-between gap-3', short && 'font-semibold text-red-600')}>
                          <span>
                            {it.quantity} × {it.product_name}
                          </span>
                          <span className="tabular-nums">{stock} in stock{short ? ' — not enough' : ''}</span>
                        </li>
                      );
                    })}
                  </ul>
                </div>

                <div className="grid gap-2 rounded-xl border border-ink-100 p-3 text-xs sm:grid-cols-2">
                  <p>
                    <span className="text-ink-500">Outstanding now:</span> <strong className="text-ink-900">{formatUGX(decisionCustomer.outstanding_balance)}</strong>
                  </p>
                  <p>
                    <span className="text-ink-500">Credit limit:</span> <strong className="text-ink-900">{formatUGX(decisionCustomer.credit_limit)}</strong>
                  </p>
                  <p>
                    <span className="text-ink-500">Outstanding after approval:</span>{' '}
                    <strong className={decisionExceeds ? 'text-red-600' : 'text-ink-900'}>{formatUGX(Number(decisionCustomer.outstanding_balance) + decisionCreditAmount)}</strong>
                  </p>
                  <p>
                    <span className="text-ink-500">Due date:</span> <strong className="text-ink-900">{formatDate(decisionCredit.due_date)}</strong>
                  </p>
                </div>

                {decisionExceeds ? (
                  <div className="space-y-2">
                    <Alert tone="warning" title="This approval goes over the customer's credit limit">The outstanding balance plus this credit is above the limit of {formatUGX(decisionCustomer.credit_limit)}. You can update the customer's limit in Customers, or override the limit for this approval only.</Alert>
                    <Toggle checked={overrideLimit} onChange={setOverrideLimit} label="Override credit limit for this approval" description="The override is recorded on the approval and in the audit log with your name." />
                  </div>
                ) : null}

                {decisionShortages.length > 0 ? (
                  <Alert tone="error" title="Not enough stock to approve">The goods cannot be released because stock is too low for: {decisionShortages.map((x) => `${x.item.product_name} (need ${x.item.quantity}, have ${x.stock})`).join('; ')}. Reject this request, or receive stock first.</Alert>
                ) : null}

                <Alert tone="info">Approving will: deduct stock and record cost of goods, activate the credit sale and add {formatUGX(decisionCreditAmount)} to {decisionCustomer.name}'s debt, record the up-front payment {Number(decisionDetails.non_credit_amount) > 0 ? `of ${formatUGX(Number(decisionDetails.non_credit_amount))} ` : ''}into the cashbook, and mark the receipt as completed. It syncs automatically when online.</Alert>
              </>
            ) : (
              <Alert tone="warning">Rejecting will cancel this credit request. Stock is not changed, no debt is created and any up-front payment is not recorded as received. The request stays in history as rejected.</Alert>
            )}

            <Textarea label={decisionTarget.decision === 'rejected' ? 'Reason for rejection (required)' : 'Note for the record (optional)'} value={decisionNotes} onChange={(e) => setDecisionNotes(e.target.value)} placeholder={decisionTarget.decision === 'rejected' ? 'e.g. Customer has an unpaid balance; come back on Friday.' : 'e.g. Approved by phone, customer known to the shop.'} required={decisionTarget.decision === 'rejected'} />
          </div>
        ) : (
          <p className="text-sm text-ink-500">This request could not be found on this device. Refresh the data and try again.</p>
        )}
      </Modal>

      {/* ---------------------------- Repayment modal ---------------------------- */}
      <Modal
        open={repayOpen}
        onClose={() => setRepayOpen(false)}
        title="Receive debt repayment"
        subtitle="Reduce a customer's outstanding credit. The payment is added to the cashbook and the oldest due credit is cleared first."
        size="lg"
        closeOnBackdrop={false}
        footer={
          <>
            <Button variant="outline" onClick={() => setRepayOpen(false)} disabled={repaySaving}>
              Cancel
            </Button>
            <Button onClick={() => void submitRepay()} loading={repaySaving} icon={<Wallet className="h-4 w-4" />}>
              Record repayment{repaymentAmount > 0 ? ` · ${formatUGX(repaymentAmount)}` : ''}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {repayError ? <Alert tone="error">{repayError}</Alert> : null}
          {repayCreditSaleId ? (
            <div className="flex items-center justify-between gap-3 rounded-xl bg-ink-50 px-3.5 py-2.5 text-xs">
              <span className="text-ink-600">Paying a specific credit sale{repayOpenCredits[0]?.receipt_no ? ` (${repayOpenCredits[0].receipt_no})` : ''}</span>
              {!repayCustomerId ? <button type="button" className="font-bold text-brand-700 hover:underline" onClick={() => setRepayCreditSaleId(null)}>Pay any open credit instead</button> : null}
            </div>
          ) : null}
          <Select
            label="Customer"
            value={repayCustomerId}
            onChange={(e) => {
              setRepayCustomerId(e.target.value);
              if (repayCreditSaleId) setRepayCreditSaleId(null);
              setRepayError(null);
            }}
            required
            disabled={!!repayCreditSaleId}
          >
            <option value="">Choose a customer with an outstanding balance</option>
            {owingCustomers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.phone ? ` · ${c.phone}` : ''} — owes {formatUGX(c.outstanding_balance)}
              </option>
            ))}
          </Select>
          {repayCustomer ? (
            <div className="grid gap-3 rounded-xl border border-ink-100 p-3 text-xs sm:grid-cols-3">
              <div>
                <p className="text-ink-500">Outstanding balance</p>
                <p className="mt-0.5 text-base font-extrabold text-amber-700">{formatUGX(repayCustomer.outstanding_balance)}</p>
              </div>
              <div>
                <p className="text-ink-500">Open on selected sale</p>
                <p className="mt-0.5 text-base font-extrabold text-ink-900">{formatUGX(repayOpenTotal)}</p>
              </div>
              <div>
                <p className="text-ink-500">Credit limit</p>
                <p className="mt-0.5 text-base font-extrabold text-ink-900">{formatUGX(repayCustomer.credit_limit)}</p>
              </div>
            </div>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              label="Amount received (UGX)"
              type="number"
              inputMode="decimal"
              min={0}
              step="100"
              placeholder="0"
              value={repayAmount}
              onChange={(e) => setRepayAmount(e.target.value)}
              required
              error={repayCustomer && repaymentAmount > Number(repayCustomer.outstanding_balance) + 0.009 ? `More than the outstanding balance (${formatUGX(repayCustomer.outstanding_balance)}).` : null}
              hint={repayCustomer ? `Maximum ${formatUGX(repayCustomer.outstanding_balance)}` : undefined}
            />
            <Select label="Payment method" value={repayMethod} onChange={(e) => setRepayMethod(e.target.value as PaymentMethod)}>
              {enabledMethods.map((m) => (
                <option key={m} value={m}>
                  {PAYMENT_METHOD_LABELS[m]}
                </option>
              ))}
            </Select>
          </div>
          {repaymentAmount > 0 && repayCustomer ? (
            <div className="rounded-xl border border-ink-100 p-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-bold text-ink-800">How this payment will be applied</p>
                <button type="button" className="text-xs font-bold text-brand-700 hover:underline" onClick={() => setRepayAmount(String(Math.min(repayCustomer.outstanding_balance, repayCreditSaleId ? repayOpenTotal : repayCustomer.outstanding_balance)))}>
                  Pay full balance
                </button>
              </div>
              {repayAllocationPreview.length === 0 ? (
                <p className="text-xs font-semibold text-red-600">No open approved credit sale is available for this amount{repayCreditSaleId ? ' on the selected sale' : ''}. Choose another customer or clear the specific sale selection.</p>
              ) : (
                <ul className="space-y-1.5 text-xs">
                  {repayAllocationPreview.map((a, i) => (
                    <li key={i} className="flex items-center justify-between gap-3">
                      <span className="text-ink-600">
                        {a.receipt} <span className="text-ink-400">· due {formatDate(a.due)}</span>
                      </span>
                      <span className="tabular-nums">
                        <strong className="text-mint-700">{formatUGX(a.amount)}</strong> <span className="text-ink-400">→ balance {formatUGX(a.after)}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {repaymentAmount > repayOpenTotal + 0.009 && !repayCreditSaleId ? (
                <p className="mt-2 text-xs font-semibold text-red-600">This amount is more than the open credit sales ({formatUGX(repayOpenTotal)}). Reduce the amount.</p>
              ) : null}
            </div>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2">
            {repayMethod !== 'cash' ? <Input label="Payment reference (optional)" placeholder={repayMethod === 'mobile_money' ? 'Mobile money transaction ID' : 'Bank slip / cheque number'} value={repayRef} onChange={(e) => setRepayRef(e.target.value)} /> : <div />}
            <Input label="Note (optional)" placeholder="e.g. Paid in shop, receipt copy given" value={repayNotes} onChange={(e) => setRepayNotes(e.target.value)} className="sm:col-span-2" />
          </div>
          <p className="text-[11px] leading-relaxed text-ink-500">This works offline. If you do not have an open cash session, a zero-balance session is opened automatically so the repayment still appears in the cashbook and closing count.</p>
        </div>
      </Modal>

      {/* ---------------------------- Reconciliation modal ---------------------------- */}
      <Modal
        open={!!reconApprovalId && !!reconApproval}
        onClose={() => setReconApprovalId(null)}
        title="Approve cash reconciliation"
        subtitle={reconApproval ? `Closed by ${reconDetails.cashier_name || reconApproval.requested_by_name || 'staff'} · ${formatDate(reconApproval.requested_at, true)}` : ''}
        size="md"
        closeOnBackdrop={false}
        footer={
          <>
            <Button variant="outline" onClick={() => setReconApprovalId(null)} disabled={reconSaving}>
              Cancel
            </Button>
            <Button variant="success" onClick={() => void submitRecon()} loading={reconSaving} icon={<CheckCircle2 className="h-4 w-4" />}>
              Approve reconciliation
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {reconError ? <Alert tone="error">{reconError}</Alert> : null}
          <div className="grid grid-cols-3 gap-3 text-sm">
            <div className="rounded-xl bg-ink-50 p-3">
              <p className="text-[10px] font-bold uppercase tracking-wider text-ink-500">Expected</p>
              <p className="mt-1 font-extrabold text-ink-900">{formatUGX(Number(reconDetails.expected_cash) || 0)}</p>
            </div>
            <div className="rounded-xl bg-ink-50 p-3">
              <p className="text-[10px] font-bold uppercase tracking-wider text-ink-500">Counted</p>
              <p className="mt-1 font-extrabold text-ink-900">{formatUGX(Number(reconDetails.actual_cash) || 0)}</p>
            </div>
            <div className={cx('rounded-xl p-3', Number(reconDetails.variance) < 0 ? 'bg-red-50' : Number(reconDetails.variance) > 0 ? 'bg-amber-50' : 'bg-mint-50')}>
              <p className="text-[10px] font-bold uppercase tracking-wider text-ink-500">Variance</p>
              <p className={cx('mt-1 font-extrabold', Number(reconDetails.variance) < 0 ? 'text-red-700' : Number(reconDetails.variance) > 0 ? 'text-amber-800' : 'text-mint-700')}>{formatUGX(Number(reconDetails.variance) || 0)}</p>
            </div>
          </div>
          {reconDetails.notes ? <p className="rounded-xl bg-ink-50 px-3.5 py-2.5 text-xs text-ink-600"><strong>Cashier note:</strong> {reconDetails.notes}</p> : null}
          <Alert tone="info">Approving confirms that the owner has reviewed the cash count and accepts the {Number(reconDetails.variance) < 0 ? 'shortage' : Number(reconDetails.variance) > 0 ? 'surplus' : 'balanced count'}. The approval is recorded against your name.</Alert>
          <Textarea label="Owner note (optional)" value={reconNotes} onChange={(e) => setReconNotes(e.target.value)} placeholder="e.g. Shortage discussed with cashier, to be recovered." />
        </div>
      </Modal>
    </div>
  );
}

function UsersIcon() {
  return <UserRound className="h-5 w-5" />;
}
