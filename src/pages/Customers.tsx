import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { BadgeCheck, CheckCircle2, FileText, Pencil, Plus, Printer, UserPlus, Users, Wallet } from 'lucide-react';
import { PAYMENT_METHOD_LABELS, formatDate, formatUGX, round2, toDateInput } from '../../shared/calc';
import type { Customer } from '../../shared/types';
import { useAuth } from '../lib/auth';
import { useSnapshot } from '../lib/db';
import { createCustomerAction, updateCustomerAction } from '../lib/actions';
import { printHtml } from '../lib/receipt';
import { useToast } from '../components/toast';
import { Alert, Badge, Button, Card, EmptyState, Input, Modal, PageHeader, SearchInput, Select, StatCard, Textarea, Toggle, cx } from '../components/ui';

function esc(v: unknown): string {
  return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export default function CustomersPage() {
  const { snapshot } = useSnapshot();
  const { hasPerm } = useAuth();
  const toast = useToast();
  const canManage = hasPerm('customers.manage');
  const canSetLimit = hasPerm('credit.approve');
  const canRepay = hasPerm('credit.repay');

  const [searchParams] = useSearchParams();
  const urlQuery = searchParams.get('q') ?? '';
  const [search, setSearch] = useState(urlQuery);
  const [filter, setFilter] = useState<'all' | 'owing' | 'over_limit' | 'inactive'>('all');

  // A search from the command palette arrives as ?q=.
  useEffect(() => {
    setSearch(urlQuery);
  }, [urlQuery]);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Customer | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [address, setAddress] = useState('');
  const [creditLimit, setCreditLimit] = useState('0');
  const [notes, setNotes] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [statementCustomer, setStatementCustomer] = useState<Customer | null>(null);

  const customers = useMemo(() => [...(snapshot?.customers ?? [])].sort((a, b) => a.name.localeCompare(b.name)), [snapshot]);

  const stats = useMemo(() => {
    const owing = customers.filter((c) => Number(c.outstanding_balance) > 0.009);
    const over = owing.filter((c) => Number(c.outstanding_balance) > Number(c.credit_limit) + 0.005);
    return {
      total: customers.length,
      active: customers.filter((c) => c.is_active).length,
      owing: owing.length,
      debt: round2(owing.reduce((s, c) => s + Number(c.outstanding_balance), 0)),
      over: over.length
    };
  }, [customers]);

  const filtered = useMemo(() => {
    const terms = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return customers.filter((c) => {
      if (filter === 'owing' && Number(c.outstanding_balance) <= 0.009) return false;
      if (filter === 'over_limit' && !(Number(c.outstanding_balance) > Number(c.credit_limit) + 0.005)) return false;
      if (filter === 'inactive' && c.is_active) return false;
      if (filter === 'all' && !c.is_active) return false;
      if (terms.length) {
        const hay = [c.name, c.phone, c.email, c.address].filter(Boolean).join(' ').toLowerCase();
        if (!terms.every((t) => hay.includes(t))) return false;
      }
      return true;
    });
  }, [customers, filter, search]);

  const openAdd = () => {
    setEditing(null);
    setName('');
    setPhone('');
    setEmail('');
    setAddress('');
    setCreditLimit('0');
    setNotes('');
    setIsActive(true);
    setFormError(null);
    setFormOpen(true);
  };

  const openEdit = (c: Customer) => {
    setEditing(c);
    setName(c.name);
    setPhone(c.phone ?? '');
    setEmail(c.email ?? '');
    setAddress(c.address ?? '');
    setCreditLimit(String(Number(c.credit_limit) || 0));
    setNotes(c.notes ?? '');
    setIsActive(!!c.is_active);
    setFormError(null);
    setFormOpen(true);
  };

  const save = async () => {
    setFormError(null);
    const n = name.trim();
    if (!n) return setFormError('Customer name is required.');
    if (phone.trim() && !/^[+0-9()\-\s]{7,20}$/.test(phone.trim())) return setFormError('Enter a valid phone number (digits, spaces, +, - allowed).');
    if (email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setFormError('Enter a valid email address or leave it blank.');
    const limit = Number(creditLimit);
    if (canSetLimit && (!Number.isFinite(limit) || limit < 0)) return setFormError('Credit limit must be 0 or more.');
    const dup = customers.find((c) => c.id !== editing?.id && c.name.trim().toLowerCase() === n.toLowerCase() && (c.phone ?? '').trim().toLowerCase() === phone.trim().toLowerCase());
    if (dup) return setFormError('A customer with the same name and phone number already exists.');
    setSaving(true);
    try {
      if (editing) {
        const changes: Record<string, any> = { name: n, phone: phone.trim() || null, email: email.trim() || null, address: address.trim() || null, notes: notes.trim() || null, is_active: isActive };
        if (canSetLimit) changes.credit_limit = round2(limit);
        if (canSetLimit && round2(limit) < Number(editing.outstanding_balance) - 0.005 && Number(editing.outstanding_balance) > 0) {
          setFormError(`The new credit limit (${formatUGX(limit)}) is below the customer's outstanding balance (${formatUGX(editing.outstanding_balance)}). This is allowed, but new credit sales will need an owner override until the debt is reduced.`);
          // Continue saving: the warning is shown, not blocking.
        }
        await updateCustomerAction(editing, changes);
        toast.success(`Customer “${n}” updated.`);
      } else {
        await createCustomerAction({
          name: n,
          phone: phone.trim() || null,
          email: email.trim() || null,
          address: address.trim() || null,
          notes: notes.trim() || null,
          credit_limit: canSetLimit ? round2(limit) : 0
        });
        toast.success(`Customer “${n}” added.`);
      }
      setFormOpen(false);
    } catch (err: any) {
      setFormError(err?.message || 'Could not save the customer.');
    } finally {
      setSaving(false);
    }
  };

  const printStatement = (c: Customer) => {
    if (!snapshot) return;
    const credits = snapshot.credit_sales.filter((x) => x.customer_id === c.id).sort((a, b) => b.created_at.localeCompare(a.created_at));
    const repayments = snapshot.credit_payments.filter((x) => x.customer_id === c.id).sort((a, b) => b.paid_at.localeCompare(a.paid_at));
    const sales = snapshot.sales.filter((s) => s.customer_id === c.id && (s.status === 'completed' || s.status === 'pending_credit')).sort((a, b) => b.sold_at.localeCompare(a.sold_at));
    const now = Date.now();
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Statement — ${esc(c.name)}</title><style>
      body{font-family:'Segoe UI',Arial,sans-serif;color:#111827;margin:24px;font-size:12px}
      h1{font-size:18px;margin:0} h2{font-size:13px;margin:22px 0 6px;border-bottom:1.5px solid #111827;padding-bottom:4px}
      .top{display:flex;justify-content:space-between;gap:20px;border-bottom:2px solid #111827;padding-bottom:12px}
      .muted{color:#6b7280} table{width:100%;border-collapse:collapse;margin-top:6px} th,td{padding:5px 6px;border-bottom:1px solid #e5e7eb;text-align:left;vertical-align:top} th{background:#f3f4f6;font-size:10px;text-transform:uppercase;letter-spacing:.04em} .num{text-align:right;white-space:nowrap}
      .box{display:flex;gap:24px;flex-wrap:wrap;margin-top:12px;padding:10px 12px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px}
      .box b{display:block;font-size:14px} @media print{margin:10mm}
    </style></head><body>
      <div class="top"><div><h1>${esc(snapshot.settings.business_name)}</h1><div class="muted">${esc(snapshot.settings.business_address)}<br/>Tel: ${esc(snapshot.settings.business_phone)}${snapshot.settings.business_email ? ' · ' + esc(snapshot.settings.business_email) : ''}</div></div>
      <div style="text-align:right"><h1>CUSTOMER STATEMENT</h1><div class="muted">Printed ${esc(formatDate(new Date(), true))}</div></div></div>
      <div class="box"><div><span class="muted">Customer</span><b>${esc(c.name)}</b>${esc(c.phone || 'No phone')}${c.address ? '<br/>' + esc(c.address) : ''}</div>
      <div><span class="muted">Outstanding balance</span><b>${esc(formatUGX(c.outstanding_balance))}</b></div>
      <div><span class="muted">Credit limit</span><b>${esc(formatUGX(c.credit_limit))}</b>Available: ${esc(formatUGX(Math.max(0, Number(c.credit_limit) - Number(c.outstanding_balance))))}</div></div>
      <h2>Credit sales (${credits.length})</h2>
      ${credits.length ? `<table><thead><tr><th>Date</th><th>Receipt</th><th>Status</th><th>Due date</th><th class="num">Credit</th><th class="num">Paid</th><th class="num">Balance</th></tr></thead><tbody>${credits.map((x) => `<tr><td>${esc(formatDate(x.created_at))}</td><td>${esc(x.receipt_no || '—')}</td><td>${esc(x.status === 'cancelled' ? 'Refunded' : x.status)}</td><td>${esc(formatDate(x.due_date))}</td><td class="num">${esc(formatUGX(x.principal))}</td><td class="num">${esc(formatUGX(x.amount_paid))}</td><td class="num"><b>${esc(formatUGX(x.balance))}</b></td></tr>`).join('')}</tbody></table>` : '<p class="muted">No credit sales.</p>'}
      <h2>Repayments (${repayments.length})</h2>
      ${repayments.length ? `<table><thead><tr><th>Date</th><th>Method</th><th>Reference</th><th>Note</th><th class="num">Amount</th></tr></thead><tbody>${repayments.map((p) => `<tr><td>${esc(formatDate(p.paid_at, true))}</td><td>${esc(PAYMENT_METHOD_LABELS[p.method] || p.method)}</td><td>${esc(p.reference || '—')}</td><td>${esc(p.notes || '—')}</td><td class="num">${esc(formatUGX(p.amount))}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No repayments yet.</p>'}
      <h2>Purchases (${sales.length})</h2>
      ${sales.length ? `<table><thead><tr><th>Date</th><th>Receipt</th><th>Status</th><th class="num">Total</th><th class="num">Paid</th><th class="num">Credit</th></tr></thead><tbody>${sales.slice(0, 60).map((s) => `<tr><td>${esc(formatDate(s.sold_at))}</td><td>${esc(s.receipt_no)}</td><td>${esc(s.status === 'pending_credit' ? 'Awaiting approval' : s.status)}</td><td class="num">${esc(formatUGX(s.total))}</td><td class="num">${esc(formatUGX(s.amount_paid))}</td><td class="num">${esc(formatUGX(s.credit_amount))}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No purchases recorded.</p>'}
      <p class="muted" style="margin-top:18px">This statement is generated from shop records on this device at the time of printing. Pending credit requests are not part of the outstanding balance until approved.</p>
    </body></html>`;
    printHtml(html);
    void now;
  };

  if (!snapshot) return null;

  const stCredits = statementCustomer ? snapshot.credit_sales.filter((x) => x.customer_id === statementCustomer.id).sort((a, b) => b.created_at.localeCompare(a.created_at)) : [];
  const stRepay = statementCustomer ? snapshot.credit_payments.filter((x) => x.customer_id === statementCustomer.id).sort((a, b) => b.paid_at.localeCompare(a.paid_at)) : [];
  const stSales = statementCustomer ? snapshot.sales.filter((s) => s.customer_id === statementCustomer.id).sort((a, b) => b.sold_at.localeCompare(a.sold_at)).slice(0, 20) : [];
  const stLive = statementCustomer ? customers.find((c) => c.id === statementCustomer.id) ?? statementCustomer : null;

  return (
    <div>
      <PageHeader
        title="Customers & Debtors"
        subtitle="Customer records, credit limits, outstanding balances and account statements. Every credit sale still needs owner approval."
        actions={
          <>
            {canRepay ? (
              <Link to="/credit">
                <Button variant="outline" icon={<Wallet className="h-4 w-4" />}>Receive repayment</Button>
              </Link>
            ) : null}
            {canManage ? (
              <Button onClick={openAdd} icon={<UserPlus className="h-4 w-4" />}>
                Add customer
              </Button>
            ) : null}
          </>
        }
      />

      <div className="mb-5 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard title="Customers" value={String(stats.active)} subtitle={`${stats.total - stats.active} inactive account(s)`} icon={<Users className="h-5 w-5" />} tone="brand" />
        <StatCard title="Total outstanding" value={formatUGX(stats.debt)} subtitle="Approved credit not yet repaid" icon={<Wallet className="h-5 w-5" />} tone="amber" />
        <StatCard title="Customers owing" value={String(stats.owing)} subtitle="With a balance above zero" icon={<FileText className="h-5 w-5" />} tone="blue" />
        <StatCard title="Over credit limit" value={String(stats.over)} subtitle="Outstanding above their limit" icon={<BadgeCheck className="h-5 w-5" />} tone={stats.over > 0 ? 'red' : 'green'} />
      </div>

      <Card padding={false} className="overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-ink-100 p-4 sm:flex-row sm:items-center sm:justify-between">
          <SearchInput value={search} onChange={setSearch} placeholder="Name, phone, email, address…" className="w-full sm:w-80" />
          <Select value={filter} onChange={(e) => setFilter(e.target.value as any)} className="w-full sm:w-52" aria-label="Filter customers">
            <option value="all">All active customers</option>
            <option value="owing">Customers owing</option>
            <option value="over_limit">Over credit limit</option>
            <option value="inactive">Inactive customers</option>
          </Select>
        </div>

        {filtered.length === 0 ? (
          <EmptyState
            icon={<Users className="h-6 w-6" />}
            title={customers.length === 0 ? 'No customers yet' : 'No customers match these filters'}
            description={customers.length === 0 ? 'Register customers to track their purchases, credit sales and repayments. Customers can be added at the POS too.' : 'Try another filter or search word.'}
            action={canManage && customers.length === 0 ? <Button onClick={openAdd} icon={<Plus className="h-4 w-4" />}>Add first customer</Button> : null}
          />
        ) : (
          <div className="scroll-area overflow-x-auto">
            <table className="table-base min-w-[980px]">
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Contact</th>
                  <th className="!text-right">Credit limit</th>
                  <th className="!text-right">Outstanding</th>
                  <th className="!text-right">Available credit</th>
                  <th>Status</th>
                  <th className="!text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((c) => {
                  const outstanding = Number(c.outstanding_balance) || 0;
                  const limit = Number(c.credit_limit) || 0;
                  const available = round2(limit - outstanding);
                  const over = outstanding > limit + 0.005;
                  return (
                    <tr key={c.id} className={cx(!c.is_active && 'opacity-60')}>
                      <td>
                        <p className="font-bold text-ink-900">{c.name}</p>
                        {c.address ? <p className="mt-0.5 text-[11px] text-ink-500">{c.address}</p> : null}
                      </td>
                      <td className="text-xs">
                        <div>{c.phone || <span className="text-ink-400">No phone</span>}</div>
                        {c.email ? <div className="text-ink-500">{c.email}</div> : null}
                      </td>
                      <td className="text-right tabular-nums">{formatUGX(limit)}</td>
                      <td className={cx('text-right font-extrabold tabular-nums', outstanding > 0 ? (over ? 'text-red-700' : 'text-amber-700') : 'text-ink-400')}>{formatUGX(outstanding)}</td>
                      <td className={cx('text-right font-semibold tabular-nums', available < 0 ? 'text-red-600' : 'text-mint-700')}>{formatUGX(available)}</td>
                      <td>
                        <div className="flex flex-wrap gap-1">
                          <Badge tone={c.is_active ? 'green' : 'gray'}>{c.is_active ? 'Active' : 'Inactive'}</Badge>
                          {over ? <Badge tone="red">Over limit</Badge> : null}
                        </div>
                      </td>
                      <td className="text-right">
                        <div className="inline-flex gap-1.5">
                          <Button size="sm" variant="outline" onClick={() => setStatementCustomer(c)} icon={<FileText className="h-3.5 w-3.5" />}>
                            Statement
                          </Button>
                          {canManage ? (
                            <Button size="sm" variant="ghost" onClick={() => openEdit(c)} icon={<Pencil className="h-3.5 w-3.5" />}>
                              Edit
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
        {filtered.length > 0 ? <div className="border-t border-ink-100 bg-ink-50/60 px-4 py-3 text-xs text-ink-500">Showing {filtered.length} customer(s). Outstanding balances include approved credit sales only; pending requests are shown in Credit &amp; Approvals.</div> : null}
      </Card>

      {/* Add/edit customer modal */}
      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={editing ? 'Edit customer' : 'Add customer'}
        subtitle={editing ? editing.name : 'Register a customer for purchases and credit sales.'}
        size="lg"
        closeOnBackdrop={false}
        footer={
          <>
            <Button variant="outline" onClick={() => setFormOpen(false)} disabled={saving}>
              Cancel
            </Button>
            <Button onClick={() => void save()} loading={saving} icon={<CheckCircle2 className="h-4 w-4" />}>
              {editing ? 'Save changes' : 'Add customer'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {formError ? <Alert tone={formError.includes('allowed, but') ? 'warning' : 'error'}>{formError}</Alert> : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <Input label="Full name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Aciro Grace" required autoFocus />
            <Input label="Phone number" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+256 7xx xxx xxx" inputMode="tel" hint="Used to identify the customer and follow up on debts." />
            <Input label="Email (optional)" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="customer@example.com" />
            <Input label="Address / village (optional)" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="e.g. Alero, Nwoya" />
            {canSetLimit ? <Input label="Credit limit (UGX)" type="number" inputMode="decimal" min={0} step="1000" value={creditLimit} onChange={(e) => setCreditLimit(e.target.value)} hint="Maximum approved credit this customer may owe at once. Set 0 to allow no new credit until reviewed." /> : <div className="rounded-xl border border-ink-100 bg-ink-50 px-3.5 py-3 text-xs leading-relaxed text-ink-500 sm:col-span-1">Credit limit: <strong className="text-ink-800">{editing ? formatUGX(editing.credit_limit) : 'UGX 0'}</strong><br />Only the owner can change credit limits.</div>}
            <Textarea label="Notes (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Any helpful background about this customer." className="sm:col-span-2" />
          </div>
          {editing ? (
            <>
              <Toggle checked={isActive} onChange={setIsActive} label="Active customer" description="Inactive customers cannot receive new credit sales. Their history and balances are kept." />
              {Number(editing.outstanding_balance) > 0 ? <Alert tone="info">Outstanding balance: <strong>{formatUGX(editing.outstanding_balance)}</strong>. Repayments are recorded in Credit &amp; Approvals and reduce this balance automatically.</Alert> : null}
            </>
          ) : null}
        </div>
      </Modal>

      {/* Statement modal */}
      <Modal
        open={!!statementCustomer}
        onClose={() => setStatementCustomer(null)}
        title={`Statement · ${stLive?.name ?? ''}`}
        subtitle="Credit sales, repayments and recent purchases for this customer."
        size="2xl"
        footer={
          <>
            <Button variant="outline" onClick={() => setStatementCustomer(null)}>
              Close
            </Button>
            {canRepay && stLive ? (
              <Link to="/credit">
                <Button variant="secondary" icon={<Wallet className="h-4 w-4" />}>Go to repayments</Button>
              </Link>
            ) : null}
            <Button onClick={() => stLive && printStatement(stLive)} icon={<Printer className="h-4 w-4" />}>
              Print statement
            </Button>
          </>
        }
      >
        {stLive ? (
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-xl bg-ink-50 p-3">
                <p className="text-[10px] font-bold uppercase tracking-wider text-ink-500">Outstanding</p>
                <p className="mt-1 text-base font-extrabold text-ink-900">{formatUGX(stLive.outstanding_balance)}</p>
              </div>
              <div className="rounded-xl bg-ink-50 p-3">
                <p className="text-[10px] font-bold uppercase tracking-wider text-ink-500">Credit limit</p>
                <p className="mt-1 text-base font-extrabold text-ink-900">{formatUGX(stLive.credit_limit)}</p>
              </div>
              <div className="rounded-xl bg-ink-50 p-3">
                <p className="text-[10px] font-bold uppercase tracking-wider text-ink-500">Available credit</p>
                <p className={cx('mt-1 text-base font-extrabold', Number(stLive.credit_limit) - Number(stLive.outstanding_balance) < 0 ? 'text-red-600' : 'text-mint-700')}>{formatUGX(Number(stLive.credit_limit) - Number(stLive.outstanding_balance))}</p>
              </div>
              <div className="rounded-xl bg-ink-50 p-3">
                <p className="text-[10px] font-bold uppercase tracking-wider text-ink-500">Contact</p>
                <p className="mt-1 truncate text-xs font-semibold text-ink-800">{stLive.phone || 'No phone'}</p>
                <p className="truncate text-[11px] text-ink-500">{stLive.address || ''}</p>
              </div>
            </div>

            <section>
              <h4 className="mb-2 text-xs font-bold uppercase tracking-wider text-ink-500">Credit sales ({stCredits.length})</h4>
              {stCredits.length === 0 ? (
                <p className="rounded-xl border border-dashed border-ink-200 px-4 py-4 text-center text-xs text-ink-500">No credit sales for this customer yet.</p>
              ) : (
                <div className="scroll-area overflow-x-auto rounded-xl border border-ink-100">
                  <table className="table-base min-w-[680px]">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Receipt</th>
                        <th>Status</th>
                        <th>Due date</th>
                        <th className="!text-right">Credit</th>
                        <th className="!text-right">Paid</th>
                        <th className="!text-right">Balance</th>
                      </tr>
                    </thead>
                    <tbody>
                      {stCredits.map((x) => {
                        const overdue = x.status === 'approved' && Number(x.balance) > 0.009 && x.due_date && new Date(x.due_date).getTime() < Date.now();
                        const days = overdue && x.due_date ? Math.max(1, Math.floor((Date.now() - new Date(x.due_date).getTime()) / 86400000)) : 0;
                        return (
                          <tr key={x.id}>
                            <td className="whitespace-nowrap text-xs">{formatDate(x.created_at)}</td>
                            <td className="font-semibold">{x.receipt_no || '—'}</td>
                            <td>
                              <Badge tone={x.status === 'pending' ? 'amber' : x.status === 'rejected' ? 'red' : x.status === 'paid' ? 'green' : x.status === 'cancelled' ? 'gray' : 'blue'}>
                                {x.status === 'pending' ? 'Awaiting owner' : x.status === 'paid' ? 'Paid' : x.status === 'cancelled' ? 'Refunded' : x.status}
                              </Badge>
                              {overdue ? <div className="mt-1 text-[10px] font-bold text-red-600">{days} day(s) overdue</div> : null}
                            </td>
                            <td className="whitespace-nowrap text-xs">{formatDate(x.due_date)}</td>
                            <td className="text-right tabular-nums">{formatUGX(x.principal)}</td>
                            <td className="text-right tabular-nums">{formatUGX(x.amount_paid)}</td>
                            <td className="text-right font-bold tabular-nums">{formatUGX(x.balance)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section>
              <h4 className="mb-2 text-xs font-bold uppercase tracking-wider text-ink-500">Repayments ({stRepay.length})</h4>
              {stRepay.length === 0 ? (
                <p className="rounded-xl border border-dashed border-ink-200 px-4 py-4 text-center text-xs text-ink-500">No repayments received yet.</p>
              ) : (
                <div className="scroll-area overflow-x-auto rounded-xl border border-ink-100">
                  <table className="table-base min-w-[560px]">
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
                      {stRepay.map((p) => (
                        <tr key={p.id}>
                          <td className="whitespace-nowrap text-xs">{formatDate(p.paid_at, true)}</td>
                          <td>{PAYMENT_METHOD_LABELS[p.method] || p.method}</td>
                          <td className="text-xs text-ink-500">{p.reference || '—'}</td>
                          <td className="text-xs text-ink-500">{p.notes || '—'}</td>
                          <td className="text-right font-bold tabular-nums text-mint-700">{formatUGX(p.amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section>
              <h4 className="mb-2 text-xs font-bold uppercase tracking-wider text-ink-500">Recent purchases ({stSales.length}{stSales.length === 20 ? ' latest' : ''})</h4>
              {stSales.length === 0 ? (
                <p className="rounded-xl border border-dashed border-ink-200 px-4 py-4 text-center text-xs text-ink-500">No purchases recorded for this customer.</p>
              ) : (
                <div className="scroll-area overflow-x-auto rounded-xl border border-ink-100">
                  <table className="table-base min-w-[560px]">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Receipt</th>
                        <th>Status</th>
                        <th className="!text-right">Total</th>
                        <th className="!text-right">Paid</th>
                        <th className="!text-right">Credit</th>
                      </tr>
                    </thead>
                    <tbody>
                      {stSales.map((s) => (
                        <tr key={s.id}>
                          <td className="whitespace-nowrap text-xs">{formatDate(s.sold_at, true)}</td>
                          <td className="font-semibold">{s.receipt_no}</td>
                          <td>
                            <Badge tone={s.status === 'completed' ? 'green' : s.status === 'pending_credit' ? 'amber' : 'red'}>{s.status === 'pending_credit' ? 'Awaiting owner' : s.status}</Badge>
                          </td>
                          <td className="text-right tabular-nums">{formatUGX(s.total)}</td>
                          <td className="text-right tabular-nums">{formatUGX(s.amount_paid)}</td>
                          <td className="text-right font-semibold tabular-nums">{formatUGX(s.credit_amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
            <p className="text-[11px] text-ink-400">Statement date range: all records currently synced to this device. Use the Print statement button for a dated copy for the customer.</p>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
