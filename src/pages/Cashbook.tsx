import { useMemo, useState } from 'react';
import {
  ArrowDownCircle,
  ArrowUpCircle,
  Banknote,
  CheckCircle2,
  Clock3,
  Landmark,
  LockKeyhole,
  Printer,
  Smartphone,
  Wallet
} from 'lucide-react';
import {
  CASHBOOK_TYPE_LABELS,
  CHANNEL_LABELS,
  formatDate,
  formatTime,
  formatUGX,
  round2,
  startOfDayInput,
  startOfMonthInput,
  startOfWeekInput,
  toDateInput
} from '../../shared/calc';
import type { CashbookEntry, PaymentMethod } from '../../shared/types';
import { useAuth } from '../lib/auth';
import { openSessionFor, useSnapshot } from '../lib/db';
import { cashEntryAction, closeCashSessionAction, openCashSessionAction } from '../lib/actions';
import { printHtml } from '../lib/receipt';
import { useToast } from '../components/toast';
import { Alert, Badge, Button, Card, CardHeader, EmptyState, Input, Modal, PageHeader, SearchInput, Select, StatCard, Tabs, Textarea, cx } from '../components/ui';

type TabKey = 'cashbook' | 'sessions';

function esc(v: unknown): string {
  return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export default function CashbookPage() {
  const { snapshot } = useSnapshot();
  const { user, hasPerm } = useAuth();
  const toast = useToast();
  const canSession = hasPerm('cash.session');
  const canView = hasPerm('cashbook.view');
  const canManageCash = hasPerm('cashbook.manage');
  const canApprove = hasPerm('cashbook.approve');

  const [tab, setTab] = useState<TabKey>('cashbook');
  const [from, setFrom] = useState(startOfDayInput());
  const [to, setTo] = useState(startOfDayInput());
  const [channel, setChannel] = useState('');
  const [entryType, setEntryType] = useState('');
  const [search, setSearch] = useState('');
  const [sessionFilter, setSessionFilter] = useState<'all' | 'open' | 'closed'>('all');

  // own open session form
  const [opening, setOpening] = useState('');
  const [openingNotes, setOpeningNotes] = useState('');
  const [openBusy, setOpenBusy] = useState(false);

  // close modal
  const [closeOpen, setCloseOpen] = useState(false);
  const [actualCash, setActualCash] = useState('');
  const [closeNotes, setCloseNotes] = useState('');
  const [closeError, setCloseError] = useState<string | null>(null);
  const [closeBusy, setCloseBusy] = useState(false);

  // cash movement modal
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveType, setMoveType] = useState<'deposit' | 'withdrawal'>('withdrawal');
  const [moveAmount, setMoveAmount] = useState('');
  const [moveDesc, setMoveDesc] = useState('');
  const [moveError, setMoveError] = useState<string | null>(null);
  const [moveBusy, setMoveBusy] = useState(false);

  const today = startOfDayInput();
  const mySession = snapshot && user ? openSessionFor(snapshot, user.id) : undefined;

  const entries = useMemo(() => {
    if (!snapshot) return [] as CashbookEntry[];
    const terms = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return [...snapshot.cashbook]
      .filter((c) => {
        const d = toDateInput(new Date(c.entry_date));
        if (from && d < from) return false;
        if (to && d > to) return false;
        if (channel && c.channel !== channel) return false;
        if (entryType && c.type !== entryType) return false;
        if (terms.length) {
          const sess = snapshot.cash_sessions.find((s) => s.id === c.session_id);
          const usr = snapshot.users.find((u) => u.id === c.user_id);
          const hay = [c.description, CASHBOOK_TYPE_LABELS[c.type], CHANNEL_LABELS[c.channel], sess?.user_name, usr?.name].filter(Boolean).join(' ').toLowerCase();
          if (!terms.every((t) => hay.includes(t))) return false;
        }
        return true;
      })
      .sort((a, b) => new Date(b.entry_date).getTime() - new Date(a.entry_date).getTime() || b.created_at.localeCompare(a.created_at));
  }, [snapshot, from, to, channel, entryType, search]);

  const totals = useMemo(() => {
    const byChannel: { cash: number; mobile_money: number; bank: number } = { cash: 0, mobile_money: 0, bank: 0 };
    for (const e of entries) {
      const ch = e.channel as 'cash' | 'mobile_money' | 'bank';
      byChannel[ch] = round2((byChannel[ch] ?? 0) + Number(e.amount));
    }
    return { cash: byChannel.cash, mobile_money: byChannel.mobile_money, bank: byChannel.bank, net: round2(entries.reduce((s, e) => s + Number(e.amount), 0)) };
  }, [entries]);

  const todayTotals = useMemo(() => {
    const byChannel = { cash: 0, mobile_money: 0, bank: 0 } as Record<string, number>;
    for (const c of snapshot?.cashbook ?? []) {
      if (toDateInput(new Date(c.entry_date)) === today) byChannel[c.channel] = round2((byChannel[c.channel] ?? 0) + Number(c.amount));
    }
    return byChannel;
  }, [snapshot, today]);

  const myBreakdown = useMemo(() => {
    if (!snapshot || !mySession) return null;
    const rows = snapshot.cashbook.filter((c) => c.session_id === mySession.id);
    const by = (ch: string, type?: string) => round2(rows.filter((c) => c.channel === ch && (!type || c.type === type)).reduce((s, c) => s + Number(c.amount), 0));
    return {
      cash: by('cash'),
      cashSales: by('cash', 'sale'),
      cashRepayments: by('cash', 'credit_repayment'),
      cashExpenses: by('cash', 'expense') + by('cash', 'expense_reversal'),
      cashWithdrawals: by('cash', 'withdrawal'),
      cashDeposits: by('cash', 'deposit'),
      cashSuppliers: by('cash', 'supplier_payment'),
      cashOther: by('cash', 'adjustment') + by('cash', 'closing'),
      mobile: by('mobile_money'),
      bank: by('bank')
    };
  }, [snapshot, mySession]);

  const sessions = useMemo(() => {
    if (!snapshot) return [];
    const terms = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return [...snapshot.cash_sessions]
      .filter((s) => (sessionFilter === 'all' ? true : s.status === sessionFilter))
      .filter((s) => {
        if (!terms.length) return true;
        const hay = [s.user_name, snapshot.users.find((u) => u.id === s.user_id)?.name, s.status, s.notes].filter(Boolean).join(' ').toLowerCase();
        return terms.every((t) => hay.includes(t));
      })
      .sort((a, b) => b.opened_at.localeCompare(a.opened_at));
  }, [snapshot, sessionFilter, search]);

  const reconFor = (sessionId: string) => snapshot?.cash_reconciliations.find((r) => r.session_id === sessionId);

  if (!snapshot || !user) return null;

  const openCount = snapshot.cash_sessions.filter((s) => s.status === 'open').length;

  const openSession = async () => {
    setOpenBusy(true);
    try {
      await openCashSessionAction(Number(opening) || 0, openingNotes);
      toast.success('Cash session opened with opening balance ' + formatUGX(Number(opening) || 0) + '.');
      setOpening('');
      setOpeningNotes('');
    } catch (err: any) {
      toast.error(err?.message || 'Could not open the cash session.');
    } finally {
      setOpenBusy(false);
    }
  };

  const expectedCash = myBreakdown?.cash ?? 0;
  const counted = round2(Number(actualCash) || 0);
  const variance = round2(counted - expectedCash);

  const submitClose = async () => {
    if (!mySession) return;
    setCloseError(null);
    if (actualCash.trim() === '' || !Number.isFinite(Number(actualCash)) || Number(actualCash) < 0) return setCloseError('Enter the cash you actually counted. It must be 0 or more.');
    setCloseBusy(true);
    try {
      await closeCashSessionAction(mySession.id, counted, closeNotes);
      if (Math.abs(variance) < 0.005) toast.success('Cash session closed and balanced. The closing is recorded.');
      else if (canApprove) toast.success(`Cash session closed with a ${variance < 0 ? 'shortage' : 'surplus'} of ${formatUGX(Math.abs(variance))}. You are the owner, so the reconciliation is approved.`);
      else toast.warning(`Cash session closed with a ${variance < 0 ? 'shortage' : 'surplus'} of ${formatUGX(Math.abs(variance))}. The owner must approve the reconciliation.`, 'Waiting for owner approval');
      setCloseOpen(false);
      setActualCash('');
      setCloseNotes('');
    } catch (err: any) {
      setCloseError(err?.message || 'Could not close the cash session.');
    } finally {
      setCloseBusy(false);
    }
  };

  const openMove = (type: 'deposit' | 'withdrawal') => {
    setMoveType(type);
    setMoveAmount('');
    setMoveDesc('');
    setMoveError(null);
    setMoveOpen(true);
  };
  const submitMove = async () => {
    setMoveError(null);
    const amount = round2(Number(moveAmount) || 0);
    if (amount <= 0) return setMoveError('Amount must be more than zero.');
    if (!moveDesc.trim()) return setMoveError(moveType === 'deposit' ? 'Describe where the money came from (e.g. owner top-up, bank withdrawal).' : 'Describe what the money was used for.');
    setMoveBusy(true);
    try {
      await cashEntryAction(moveType, amount, moveDesc);
      toast.success(`${moveType === 'deposit' ? 'Cash deposit' : 'Cash withdrawal'} of ${formatUGX(amount)} recorded.`);
      setMoveOpen(false);
    } catch (err: any) {
      setMoveError(err?.message || 'Could not record the cash movement.');
    } finally {
      setMoveBusy(false);
    }
  };

  const printMySession = () => {
    if (!mySession || !myBreakdown) return;
    const rows = snapshot.cashbook.filter((c) => c.session_id === mySession.id).sort((a, b) => a.entry_date.localeCompare(b.entry_date));
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Cash session summary</title><style>
      body{font-family:'Segoe UI',Arial,sans-serif;color:#111827;margin:20px;font-size:12px}
      h1{font-size:17px;margin:0 0 2px} h2{font-size:13px;margin:16px 0 6px;border-bottom:1.5px solid #111827;padding-bottom:3px}
      .muted{color:#6b7280} table{width:100%;border-collapse:collapse} th,td{padding:4px 6px;border-bottom:1px solid #e5e7eb;text-align:left} th{background:#f3f4f6;font-size:10px;text-transform:uppercase} .num{text-align:right;white-space:nowrap}
      .box{display:flex;gap:20px;flex-wrap:wrap;margin:10px 0;padding:8px 10px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px}.box b{display:block;font-size:14px}
    </style></head><body>
      <h1>${esc(snapshot.settings.business_name)} — CASH SESSION SUMMARY</h1>
      <div class="muted">${esc(snapshot.settings.business_address)} · Printed ${esc(formatDate(new Date(), true))}</div>
      <div class="box"><div><span class="muted">Cashier</span><b>${esc(mySession.user_name || user.name)}</b></div><div><span class="muted">Opened</span><b>${esc(formatDate(mySession.opened_at, true))}</b></div><div><span class="muted">Opening cash</span><b>${esc(formatUGX(mySession.opening_balance))}</b></div><div><span class="muted">Expected cash now</span><b>${esc(formatUGX(myBreakdown.cash))}</b></div><div><span class="muted">Mobile money</span><b>${esc(formatUGX(myBreakdown.mobile))}</b></div><div><span class="muted">Bank</span><b>${esc(formatUGX(myBreakdown.bank))}</b></div></div>
      <h2>Cash breakdown</h2>
      <table><tbody>
        <tr><td>Opening balance</td><td class="num">${esc(formatUGX(mySession.opening_balance))}</td></tr>
        <tr><td>Cash sales</td><td class="num">${esc(formatUGX(myBreakdown.cashSales))}</td></tr>
        <tr><td>Debt repayments (cash)</td><td class="num">${esc(formatUGX(myBreakdown.cashRepayments))}</td></tr>
        <tr><td>Cash deposits</td><td class="num">${esc(formatUGX(myBreakdown.cashDeposits))}</td></tr>
        <tr><td>Cash expenses (net)</td><td class="num">${esc(formatUGX(myBreakdown.cashExpenses))}</td></tr>
        <tr><td>Supplier payments (cash)</td><td class="num">${esc(formatUGX(myBreakdown.cashSuppliers))}</td></tr>
        <tr><td>Withdrawals</td><td class="num">${esc(formatUGX(myBreakdown.cashWithdrawals))}</td></tr>
        <tr><td><b>Expected cash in drawer</b></td><td class="num"><b>${esc(formatUGX(myBreakdown.cash))}</b></td></tr>
      </tbody></table>
      <h2>All entries in this session (${rows.length})</h2>
      <table><thead><tr><th>Time</th><th>Type</th><th>Description</th><th>Channel</th><th class="num">Amount</th></tr></thead><tbody>
      ${rows.map((c) => `<tr><td>${esc(formatDate(c.entry_date, true))}</td><td>${esc(CASHBOOK_TYPE_LABELS[c.type] || c.type)}</td><td>${esc(c.description)}</td><td>${esc(CHANNEL_LABELS[c.channel] || c.channel)}</td><td class="num">${esc(formatUGX(c.amount))}</td></tr>`).join('')}
      </tbody></table>
      <p class="muted" style="margin-top:14px">Closing expected cash equals the opening balance plus all cash receipts minus all cash payments recorded in this session.</p>
    </body></html>`;
    printHtml(html);
  };

  const rangeShortcut = (kind: 'today' | 'week' | 'month' | 'all') => {
    if (kind === 'today') {
      setFrom(today);
      setTo(today);
    } else if (kind === 'week') {
      setFrom(startOfWeekInput());
      setTo(today);
    } else if (kind === 'month') {
      setFrom(startOfMonthInput());
      setTo(today);
    } else {
      setFrom('');
      setTo('');
    }
  };

  return (
    <div>
      <PageHeader
        title="Cashbook & Session Reconciliation"
        subtitle="Every shilling that moves through the drawer, mobile money and bank is recorded here automatically: sales, debt repayments, expenses, purchases and cash transfers."
        actions={
          canManageCash && mySession ? (
            <>
              <Button variant="outline" onClick={() => openMove('deposit')} icon={<ArrowDownCircle className="h-4 w-4" />}>
                Cash deposit
              </Button>
              <Button variant="outline" onClick={() => openMove('withdrawal')} icon={<ArrowUpCircle className="h-4 w-4" />}>
                Cash withdrawal
              </Button>
            </>
          ) : null
        }
      />

      <div className="mb-5 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard title="Cash movement today" value={formatUGX(todayTotals.cash)} subtitle="Net cash in/out of the drawer today" icon={<Banknote className="h-5 w-5" />} tone="brand" />
        <StatCard title="Mobile money today" value={formatUGX(todayTotals.mobile_money)} subtitle="Net mobile money received today" icon={<Smartphone className="h-5 w-5" />} tone="blue" />
        <StatCard title="Bank today" value={formatUGX(todayTotals.bank)} subtitle="Net bank transfers today" icon={<Landmark className="h-5 w-5" />} tone="green" />
        <StatCard title="Open cash sessions" value={String(openCount)} subtitle={mySession ? 'Your session is open' : 'You have no open session'} icon={<Clock3 className="h-5 w-5" />} tone={mySession ? 'green' : 'amber'} />
      </div>

      {/* My session card */}
      {mySession && myBreakdown ? (
        <Card className="mb-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base font-extrabold text-ink-900">Your open cash session</h3>
                <Badge tone="green">Open</Badge>
              </div>
              <p className="mt-1 text-xs text-ink-500">
                Opened {formatDate(mySession.opened_at, true)} by {mySession.user_name || user.name} · Opening balance {formatUGX(mySession.opening_balance)}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={printMySession} icon={<Printer className="h-4 w-4" />}>
                Print summary
              </Button>
              {canSession ? (
                <Button variant="dark" onClick={() => { setActualCash(''); setCloseNotes(''); setCloseError(null); setCloseOpen(true); }} icon={<LockKeyhole className="h-4 w-4" />}>
                  Close session &amp; count cash
                </Button>
              ) : null}
            </div>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
            {[
              { label: 'Expected cash in drawer', value: myBreakdown.cash, strong: true },
              { label: 'Cash sales', value: myBreakdown.cashSales },
              { label: 'Cash debt repayments', value: myBreakdown.cashRepayments },
              { label: 'Cash expenses (net)', value: myBreakdown.cashExpenses },
              { label: 'Supplier payments (cash)', value: myBreakdown.cashSuppliers },
              { label: 'Withdrawals', value: myBreakdown.cashWithdrawals },
              { label: 'Deposits', value: myBreakdown.cashDeposits },
              { label: 'Mobile money (session)', value: myBreakdown.mobile },
              { label: 'Bank (session)', value: myBreakdown.bank }
            ].map((item) => (
              <div key={item.label} className={cx('rounded-xl px-3 py-2.5', item.strong ? 'bg-ink-900 text-white' : 'bg-ink-50')}>
                <p className={cx('text-[10px] font-bold uppercase tracking-wider', item.strong ? 'text-ink-300' : 'text-ink-500')}>{item.label}</p>
                <p className={cx('mt-1 text-sm font-extrabold tabular-nums', item.strong ? 'text-white' : Number(item.value) < 0 ? 'text-red-600' : 'text-ink-900')}>{formatUGX(item.value)}</p>
              </div>
            ))}
          </div>
          <p className="mt-3 text-[11px] leading-relaxed text-ink-500">
            Expected cash = opening balance + cash sales + cash debt repayments + deposits + expense reversals − cash expenses − supplier payments − withdrawals. Mobile money and bank amounts are not part of the cash drawer count.
          </p>
        </Card>
      ) : canSession ? (
        <Card className="mb-5">
          <CardHeader title="Open a cash session" subtitle="Start a new session for your shift. Count the money in the drawer and enter it as the opening balance." icon={<Wallet className="h-5 w-5" />} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Input label="Opening cash in drawer (UGX)" type="number" inputMode="decimal" min={0} step="100" placeholder="0" value={opening} onChange={(e) => setOpening(e.target.value)} hint="Enter 0 if the drawer starts empty." />
            <Input label="Notes (optional)" placeholder="e.g. Morning shift, Alero shop" value={openingNotes} onChange={(e) => setOpeningNotes(e.target.value)} />
          </div>
          <div className="mt-4">
            <Button onClick={() => void openSession()} loading={openBusy} icon={<CheckCircle2 className="h-4 w-4" />}>
              Open cash session
            </Button>
          </div>
        </Card>
      ) : (
        <div className="mb-5">
          <Alert tone="info">You do not have permission to open a cash session. Ask the owner or manager to open one for selling or to show you the cashbook.</Alert>
        </div>
      )}

      {!canView ? (
        <Alert tone="info" title="Cashbook access is limited">Your role can open and close your own cash session. The full cashbook and other cashiers' sessions are visible to owners and managers.</Alert>
      ) : (
        <Card padding={false} className="overflow-hidden">
          <div className="border-b border-ink-100 p-4">
            <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
              <Tabs
                value={tab}
                onChange={setTab}
                tabs={[
                  { value: 'cashbook', label: 'Cashbook entries', count: snapshot.cashbook.length },
                  { value: 'sessions', label: 'Sessions & reconciliation', count: snapshot.cash_sessions.length }
                ]}
              />
              <SearchInput value={search} onChange={setSearch} placeholder={tab === 'cashbook' ? 'Description, type, cashier…' : 'Cashier, status, note…'} className="w-full sm:w-72" />
            </div>

            {tab === 'cashbook' ? (
              <div className="mt-3 flex flex-wrap items-end gap-2">
                <div>
                  <span className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-ink-500">Date range</span>
                  <div className="flex flex-wrap items-center gap-2">
                    <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-[148px]" aria-label="From date" />
                    <span className="text-xs text-ink-400">to</span>
                    <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="w-[148px]" aria-label="To date" />
                    {(
                      [
                        ['today', 'Today'],
                        ['week', 'This week'],
                        ['month', 'This month'],
                        ['all', 'All dates']
                      ] as const
                    ).map(([k, label]) => (
                      <button key={k} type="button" onClick={() => rangeShortcut(k)} className="rounded-lg border border-ink-200 bg-white px-2.5 py-2 text-[11px] font-bold text-ink-600 hover:bg-ink-50">
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <Select value={channel} onChange={(e) => setChannel(e.target.value)} className="w-[160px]" aria-label="Filter by channel">
                  <option value="">All channels</option>
                  <option value="cash">Cash</option>
                  <option value="mobile_money">Mobile Money</option>
                  <option value="bank">Bank</option>
                </Select>
                <Select value={entryType} onChange={(e) => setEntryType(e.target.value)} className="w-[190px]" aria-label="Filter by entry type">
                  <option value="">All entry types</option>
                  {Object.entries(CASHBOOK_TYPE_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </Select>
              </div>
            ) : (
              <div className="mt-3 flex flex-wrap gap-2">
                <Select value={sessionFilter} onChange={(e) => setSessionFilter(e.target.value as any)} className="w-[180px]" aria-label="Filter sessions">
                  <option value="all">All sessions</option>
                  <option value="open">Open sessions</option>
                  <option value="closed">Closed sessions</option>
                </Select>
              </div>
            )}
          </div>

          {tab === 'cashbook' ? (
            <>
              <div className="grid grid-cols-2 gap-px border-b border-ink-100 bg-ink-100 sm:grid-cols-4">
                {[
                  { label: 'Cash net', value: totals.cash },
                  { label: 'Mobile money net', value: totals.mobile_money },
                  { label: 'Bank net', value: totals.bank },
                  { label: 'Total net movement', value: totals.net }
                ].map((x) => (
                  <div key={x.label} className="bg-white px-4 py-3">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-ink-500">{x.label}</p>
                    <p className={cx('mt-1 text-base font-extrabold tabular-nums', x.value < 0 ? 'text-red-600' : 'text-ink-900')}>{formatUGX(x.value)}</p>
                  </div>
                ))}
              </div>
              {entries.length === 0 ? (
                <EmptyState icon={<Wallet className="h-6 w-6" />} title={snapshot.cashbook.length === 0 ? 'No cashbook entries yet' : 'No entries match these filters'} description="Cashbook entries are created automatically by sales, debt repayments, expenses, purchases, supplier payments, deposits and withdrawals." />
              ) : (
                <>
                  <div className="scroll-area overflow-x-auto">
                    <table className="table-base min-w-[980px]">
                      <thead>
                        <tr>
                          <th>Date &amp; time</th>
                          <th>Type</th>
                          <th>Description</th>
                          <th>Channel</th>
                          <th>Session / cashier</th>
                          <th>Recorded by</th>
                          <th className="!text-right">Amount</th>
                        </tr>
                      </thead>
                      <tbody>
                        {entries.slice(0, 500).map((c) => {
                          const sess = snapshot.cash_sessions.find((s) => s.id === c.session_id);
                          return (
                            <tr key={c.id}>
                              <td className="whitespace-nowrap text-xs">{formatDate(c.entry_date, true)}</td>
                              <td>
                                <Badge tone={c.type === 'opening' || c.type === 'closing' ? 'gray' : Number(c.amount) >= 0 ? 'green' : 'red'}>{CASHBOOK_TYPE_LABELS[c.type] || c.type}</Badge>
                              </td>
                              <td className="max-w-[280px]">
                                <p className="truncate font-semibold text-ink-800" title={c.description}>{c.description}</p>
                              </td>
                              <td className="text-xs">{CHANNEL_LABELS[c.channel] || c.channel}</td>
                              <td className="text-xs text-ink-500">{sess ? `${sess.user_name || snapshot.users.find((u) => u.id === sess.user_id)?.name || 'Staff'} · ${formatTime(sess.opened_at)}` : '—'}</td>
                              <td className="text-xs text-ink-600">{snapshot.users.find((u) => u.id === c.user_id)?.name || '—'}</td>
                              <td className={cx('text-right font-extrabold tabular-nums', Number(c.amount) < 0 ? 'text-red-600' : 'text-mint-700')}>{Number(c.amount) > 0 ? '+' : ''}{formatUGX(c.amount)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <div className="border-t border-ink-100 bg-ink-50/60 px-4 py-3 text-xs text-ink-500">
                    Showing {Math.min(entries.length, 500)} of {entries.length} entries in the selected range, newest first. Positive amounts increase money; negative amounts reduce it.
                  </div>
                </>
              )}
            </>
          ) : (
            <>
              {sessions.length === 0 ? (
                <EmptyState icon={<Clock3 className="h-6 w-6" />} title="No cash sessions found" description="Open a cash session to start selling and tracking the cash drawer." />
              ) : (
                <div className="scroll-area overflow-x-auto">
                  <table className="table-base min-w-[1040px]">
                    <thead>
                      <tr>
                        <th>Cashier</th>
                        <th>Opened</th>
                        <th>Closed</th>
                        <th className="!text-right">Opening</th>
                        <th className="!text-right">Expected cash</th>
                        <th className="!text-right">Counted cash</th>
                        <th className="!text-right">Variance</th>
                        <th>Status</th>
                        <th>Reconciliation</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sessions.slice(0, 200).map((s) => {
                        const recon = reconFor(s.id);
                        const varianceVal = s.variance ?? recon?.variance ?? null;
                        return (
                          <tr key={s.id}>
                            <td>
                              <p className="font-bold text-ink-900">{s.user_name || snapshot.users.find((u) => u.id === s.user_id)?.name || 'Staff'}</p>
                              {s.notes ? <p className="max-w-[200px] truncate text-[11px] text-ink-500" title={s.notes}>{s.notes}</p> : null}
                            </td>
                            <td className="whitespace-nowrap text-xs">{formatDate(s.opened_at, true)}</td>
                            <td className="whitespace-nowrap text-xs">{s.closed_at ? formatDate(s.closed_at, true) : <span className="text-ink-400">—</span>}</td>
                            <td className="text-right tabular-nums">{formatUGX(s.opening_balance)}</td>
                            <td className="text-right tabular-nums">{s.closing_expected != null ? formatUGX(s.closing_expected) : <span className="text-ink-400">—</span>}</td>
                            <td className="text-right tabular-nums">{s.closing_actual != null ? formatUGX(s.closing_actual) : <span className="text-ink-400">—</span>}</td>
                            <td className={cx('text-right font-bold tabular-nums', varianceVal == null ? 'text-ink-400' : varianceVal < 0 ? 'text-red-600' : varianceVal > 0 ? 'text-amber-700' : 'text-mint-700')}>{varianceVal != null ? formatUGX(varianceVal) : '—'}</td>
                            <td>
                              <Badge tone={s.status === 'open' ? 'green' : 'gray'}>{s.status === 'open' ? 'Open' : 'Closed'}</Badge>
                            </td>
                            <td>
                              {s.status === 'open' ? (
                                <span className="text-xs text-ink-400">In progress</span>
                              ) : recon ? (
                                <Badge tone={recon.status === 'approved' ? 'green' : 'amber'}>{recon.status === 'approved' ? 'Approved' : 'Waiting for owner'}</Badge>
                              ) : (
                                <span className="text-xs text-ink-400">—</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="border-t border-ink-100 bg-ink-50/60 px-4 py-3 text-xs text-ink-500">Closed sessions show the expected drawer cash, the counted cash and the variance. Non-zero variances wait for owner approval in Credit &amp; Approvals.</div>
            </>
          )}
        </Card>
      )}

      {/* Close session modal */}
      <Modal
        open={closeOpen}
        onClose={() => setCloseOpen(false)}
        title="Close cash session & reconcile"
        subtitle={mySession ? `Opened ${formatDate(mySession.opened_at, true)} · opening balance ${formatUGX(mySession.opening_balance)}` : ''}
        size="md"
        closeOnBackdrop={false}
        footer={
          <>
            <Button variant="outline" onClick={() => setCloseOpen(false)} disabled={closeBusy}>
              Back to session
            </Button>
            <Button variant="dark" onClick={() => void submitClose()} loading={closeBusy} icon={<LockKeyhole className="h-4 w-4" />}>
              Close session
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {closeError ? <Alert tone="error">{closeError}</Alert> : null}
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-xl bg-ink-50 p-3">
              <p className="text-[10px] font-bold uppercase tracking-wider text-ink-500">Expected cash in drawer</p>
              <p className="mt-1 text-lg font-extrabold tabular-nums text-ink-900">{formatUGX(expectedCash)}</p>
              <p className="mt-0.5 text-[11px] text-ink-500">From recorded cash movements</p>
            </div>
            <div className="rounded-xl bg-ink-50 p-3">
              <p className="text-[10px] font-bold uppercase tracking-wider text-ink-500">Mobile money / bank in session</p>
              <p className="mt-1 text-sm font-extrabold tabular-nums text-ink-900">{formatUGX((myBreakdown?.mobile ?? 0) + (myBreakdown?.bank ?? 0))}</p>
              <p className="mt-0.5 text-[11px] text-ink-500">Not part of the cash count</p>
            </div>
          </div>
          <Input label="Cash actually counted in the drawer (UGX)" type="number" inputMode="decimal" min={0} step="100" placeholder="0" value={actualCash} onChange={(e) => setActualCash(e.target.value)} required autoFocus hint="Count all notes and coins physically in the drawer. Do not include mobile money or bank balances." />
          {actualCash.trim() !== '' && Number.isFinite(Number(actualCash)) && Number(actualCash) >= 0 ? (
            <div className={cx('rounded-xl px-4 py-3 text-sm font-bold', Math.abs(variance) < 0.005 ? 'bg-mint-50 text-mint-800' : variance < 0 ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-900')}>
              {Math.abs(variance) < 0.005 ? 'Balanced — counted cash matches expected cash.' : variance < 0 ? `Shortage of ${formatUGX(Math.abs(variance))} (counted is less than expected).` : `Surplus of ${formatUGX(variance)} (counted is more than expected).`}
            </div>
          ) : null}
          {actualCash.trim() !== '' && Math.abs(variance) >= 0.005 ? (
            <Alert tone="warning">
              {canApprove ? 'As owner, closing with a variance will be automatically approved and recorded against your name.' : 'A non-zero variance needs owner approval. The session closes now and the reconciliation waits for the owner in Credit & Approvals.'}
            </Alert>
          ) : null}
          <Textarea label="Closing note (optional, explain any shortage or surplus)" value={closeNotes} onChange={(e) => setCloseNotes(e.target.value)} placeholder="e.g. UGX 2,000 shortage — change given without recording; cashier to repay." />
          <p className="text-[11px] leading-relaxed text-ink-500">After closing, you cannot record more sales or cash movements in this session. Open a new session for the next shift. Closing works offline and syncs when online.</p>
        </div>
      </Modal>

      {/* Cash movement modal */}
      <Modal
        open={moveOpen}
        onClose={() => setMoveOpen(false)}
        title={moveType === 'deposit' ? 'Cash deposit (add money to drawer)' : 'Cash withdrawal (remove money from drawer)'}
        subtitle={moveType === 'deposit' ? 'Money put into the drawer that is not a sale, for example an owner top-up or bank withdrawal.' : 'Money taken out of the drawer that is not an expense, for example banking the day’s cash or owner pickup.'}
        size="md"
        closeOnBackdrop={false}
        footer={
          <>
            <Button variant="outline" onClick={() => setMoveOpen(false)} disabled={moveBusy}>
              Cancel
            </Button>
            <Button onClick={() => void submitMove()} loading={moveBusy} icon={moveType === 'deposit' ? <ArrowDownCircle className="h-4 w-4" /> : <ArrowUpCircle className="h-4 w-4" />}>
              {moveType === 'deposit' ? 'Record deposit' : 'Record withdrawal'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {moveError ? <Alert tone="error">{moveError}</Alert> : null}
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={() => setMoveType('deposit')} className={cx('rounded-xl border px-3 py-2.5 text-sm font-bold transition', moveType === 'deposit' ? 'border-mint-500 bg-mint-50 text-mint-800' : 'border-ink-200 bg-white text-ink-600 hover:border-ink-300')}>
              Deposit (add cash)
            </button>
            <button type="button" onClick={() => setMoveType('withdrawal')} className={cx('rounded-xl border px-3 py-2.5 text-sm font-bold transition', moveType === 'withdrawal' ? 'border-red-500 bg-red-50 text-red-700' : 'border-ink-200 bg-white text-ink-600 hover:border-ink-300')}>
              Withdrawal (remove cash)
            </button>
          </div>
          <div className="rounded-xl bg-ink-50 px-4 py-3 text-sm">
            <span className="text-ink-500">Cash currently expected in your drawer: </span>
            <strong className="text-ink-900">{formatUGX(expectedCash)}</strong>
          </div>
          <Input label="Amount (UGX)" type="number" inputMode="decimal" min={1} step="100" placeholder="0" value={moveAmount} onChange={(e) => setMoveAmount(e.target.value)} required autoFocus error={moveType === 'withdrawal' && Number(moveAmount) > expectedCash + 0.009 ? `You cannot withdraw more than the expected cash (${formatUGX(expectedCash)}).` : null} />
          <Textarea label={moveType === 'deposit' ? 'Source / description' : 'Purpose / description'} value={moveDesc} onChange={(e) => setMoveDesc(e.target.value)} placeholder={moveType === 'deposit' ? 'e.g. Owner added change, or cash withdrawn from Stanbic bank' : 'e.g. Banking daily cash, owner took cash for stock purchase'} required />
          <p className="text-[11px] leading-relaxed text-ink-500">Deposits increase expected drawer cash. Withdrawals reduce it. For business costs such as rent or transport, use the Expenses page instead so profit is reduced too.</p>
        </div>
      </Modal>
    </div>
  );
}
