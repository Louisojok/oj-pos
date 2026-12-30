import { useMemo, useRef, useState } from 'react';
import { CheckCircle2, Eye, ImagePlus, Pencil, Plus, Receipt, RotateCcw, Trash2, Upload, Wallet } from 'lucide-react';
import { PAYMENT_METHOD_LABELS, enabledPaymentMethods, formatDate, formatUGX, round2, startOfMonthInput, toDateInput } from '../../shared/calc';
import type { Expense, PaymentMethod } from '../../shared/types';
import { useAuth } from '../lib/auth';
import { useSnapshot } from '../lib/db';
import { createExpenseAction, reverseExpenseAction, updateExpenseAction } from '../lib/actions';
import { imageToDataUrl } from '../lib/files';
import { useToast } from '../components/toast';
import { Alert, Badge, Button, Card, EmptyState, Input, Modal, PageHeader, SearchInput, Select, StatCard, Tabs, Textarea, cx } from '../components/ui';

interface ExpenseForm {
  categoryId: string;
  description: string;
  amount: string;
  expenseDate: string;
  paymentMethod: PaymentMethod;
  responsibleUserId: string;
  referenceNo: string;
  notes: string;
  attachmentUrl: string;
}

export default function ExpensesPage() {
  const { snapshot } = useSnapshot();
  const { user, hasPerm } = useAuth();
  const toast = useToast();
  const canManage = hasPerm('expenses.manage');

  const [tab, setTab] = useState<'posted' | 'reversed' | 'all'>('posted');
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Expense | null>(null);
  const [form, setForm] = useState<ExpenseForm>({ categoryId: '', description: '', amount: '', expenseDate: '', paymentMethod: 'cash', responsibleUserId: '', referenceNo: '', notes: '', attachmentUrl: '' });
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [attachBusy, setAttachBusy] = useState(false);
  const attachRef = useRef<HTMLInputElement>(null);

  const [reverseTarget, setReverseTarget] = useState<Expense | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [reverseError, setReverseError] = useState<string | null>(null);
  const [reverseSaving, setReverseSaving] = useState(false);

  const [viewAttachment, setViewAttachment] = useState<Expense | null>(null);

  const enabledMethods = useMemo(() => (snapshot ? enabledPaymentMethods(snapshot.settings) : (['cash'] as PaymentMethod[])), [snapshot]);
  const categories = useMemo(() => [...(snapshot?.expense_categories ?? [])].filter((c) => c.is_active).sort((a, b) => a.name.localeCompare(b.name)), [snapshot]);
  const catMap = useMemo(() => new Map((snapshot?.expense_categories ?? []).map((c) => [c.id, c.name])), [snapshot]);
  const users = useMemo(() => [...(snapshot?.users ?? [])].sort((a, b) => Number(b.is_active) - Number(a.is_active) || a.name.localeCompare(b.name)), [snapshot]);
  const expenses = useMemo(() => [...(snapshot?.expenses ?? [])].sort((a, b) => new Date(b.expense_date).getTime() - new Date(a.expense_date).getTime() || b.created_at.localeCompare(a.created_at)), [snapshot]);

  const stats = useMemo(() => {
    const monthStart = startOfMonthInput();
    const posted = expenses.filter((e) => e.status === 'posted');
    const month = posted.filter((e) => toDateInput(new Date(e.expense_date)) >= monthStart);
    const today = toDateInput(new Date());
    return {
      monthTotal: round2(month.reduce((s, e) => s + Number(e.amount), 0)),
      monthCount: month.length,
      todayTotal: round2(posted.filter((e) => toDateInput(new Date(e.expense_date)) === today).reduce((s, e) => s + Number(e.amount), 0)),
      reversed: expenses.filter((e) => e.status === 'reversed').length
    };
  }, [expenses]);

  const counts = useMemo(() => ({ all: expenses.length, posted: expenses.filter((e) => e.status === 'posted').length, reversed: expenses.filter((e) => e.status === 'reversed').length }), [expenses]);

  const filtered = useMemo(() => {
    const terms = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return expenses.filter((e) => {
      if (tab !== 'all' && e.status !== tab) return false;
      if (categoryFilter && e.category_id !== categoryFilter) return false;
      if (from || to) {
        const d = toDateInput(new Date(e.expense_date));
        if (from && d < from) return false;
        if (to && d > to) return false;
      }
      if (terms.length) {
        const hay = [e.expense_no, e.description, e.category_name || catMap.get(e.category_id), e.reference_no, e.notes, e.responsible_user_name, e.reversal_reason].filter(Boolean).join(' ').toLowerCase();
        if (!terms.every((t) => hay.includes(t))) return false;
      }
      return true;
    });
  }, [expenses, tab, categoryFilter, from, to, search, catMap]);

  const filteredTotal = round2(filtered.filter((e) => e.status === 'posted').reduce((s, e) => s + Number(e.amount), 0));

  if (!snapshot) return null;

  const defaultForm = (): ExpenseForm => ({
    categoryId: categories[0]?.id ?? '',
    description: '',
    amount: '',
    expenseDate: toDateInput(new Date()),
    paymentMethod: enabledMethods[0] ?? 'cash',
    responsibleUserId: user?.id ?? users[0]?.id ?? '',
    referenceNo: '',
    notes: '',
    attachmentUrl: ''
  });

  const openAdd = () => {
    setEditing(null);
    setForm({ ...defaultForm(), categoryId: categoryFilter || categories[0]?.id || '' });
    setFormError(null);
    setFormOpen(true);
  };

  const openEdit = (e: Expense) => {
    setEditing(e);
    setForm({
      categoryId: e.category_id,
      description: e.description,
      amount: String(Number(e.amount) || 0),
      expenseDate: toDateInput(new Date(e.expense_date)),
      paymentMethod: e.payment_method,
      responsibleUserId: e.responsible_user_id,
      referenceNo: e.reference_no ?? '',
      notes: e.notes ?? '',
      attachmentUrl: e.attachment_url ?? ''
    });
    setFormError(null);
    setFormOpen(true);
  };

  const setField = (key: keyof ExpenseForm, value: string) => setForm((prev) => ({ ...prev, [key]: value }));

  const pickAttachment = async (file: File | undefined) => {
    if (!file) return;
    setAttachBusy(true);
    try {
      const url = await imageToDataUrl(file, 900, 0.68);
      if (url.length > 2_400_000) throw new Error('The picture is still too large after resizing. Try a smaller or lower-resolution photo.');
      setField('attachmentUrl', url);
      toast.success('Receipt picture attached.');
    } catch (err: any) {
      toast.error(err?.message || 'Could not attach this picture.');
    } finally {
      setAttachBusy(false);
      if (attachRef.current) attachRef.current.value = '';
    }
  };

  const saveExpense = async () => {
    setFormError(null);
    if (!form.categoryId) return setFormError('Choose an expense category.');
    if (!categories.some((c) => c.id === form.categoryId)) return setFormError('The selected category is inactive. Choose another category.');
    if (!form.description.trim()) return setFormError('Describe what the money was spent on.');
    const amount = round2(Number(form.amount) || 0);
    if (!Number.isFinite(amount) || amount <= 0) return setFormError('Amount must be more than zero.');
    if (!form.expenseDate) return setFormError('Choose the expense date.');
    if (!form.responsibleUserId) return setFormError('Choose the employee responsible for this expense.');
    if (!enabledMethods.includes(form.paymentMethod)) return setFormError('The selected payment method is disabled in settings.');
    const dateIso = new Date(`${form.expenseDate}T12:00:00`).toISOString();
    setSaving(true);
    try {
      if (editing) {
        await updateExpenseAction(editing, {
          category_id: form.categoryId,
          description: form.description.trim(),
          amount,
          expense_date: dateIso,
          payment_method: form.paymentMethod,
          responsible_user_id: form.responsibleUserId,
          reference_no: form.referenceNo.trim() || null,
          notes: form.notes.trim() || null,
          attachment_url: form.attachmentUrl || null
        });
        toast.success(`Expense ${editing.expense_no} updated. Cashbook entries were corrected.`);
      } else {
        await createExpenseAction({
          categoryId: form.categoryId,
          description: form.description.trim(),
          amount,
          expenseDate: dateIso,
          paymentMethod: form.paymentMethod,
          responsibleUserId: form.responsibleUserId,
          referenceNo: form.referenceNo.trim() || null,
          notes: form.notes.trim() || null,
          attachmentUrl: form.attachmentUrl || null
        });
        toast.success(`Expense of ${formatUGX(amount)} recorded. Cashbook updated automatically.`, 'Expense saved');
      }
      setFormOpen(false);
    } catch (err: any) {
      setFormError(err?.message || 'Could not save the expense.');
    } finally {
      setSaving(false);
    }
  };

  const openReverse = (e: Expense) => {
    setReverseTarget(e);
    setReverseReason('');
    setReverseError(null);
  };
  const saveReverse = async () => {
    if (!reverseTarget) return;
    setReverseError(null);
    if (reverseReason.trim().length < 3) return setReverseError('Give a clear reason for reversing this expense.');
    setReverseSaving(true);
    try {
      await reverseExpenseAction(reverseTarget, reverseReason);
      toast.success(`Expense ${reverseTarget.expense_no} reversed. The cashbook was corrected by ${formatUGX(reverseTarget.amount)}.`);
      setReverseTarget(null);
    } catch (err: any) {
      setReverseError(err?.message || 'Could not reverse the expense.');
    } finally {
      setReverseSaving(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Expenses"
        subtitle="Rent, transport, airtime, salaries and other shop costs. Posted expenses reduce profit and update the cashbook; reversed expenses stay in history."
        actions={canManage ? <Button onClick={openAdd} icon={<Plus className="h-4 w-4" />}>Record expense</Button> : null}
      />

      <div className="mb-5 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard title="Expenses this month" value={formatUGX(stats.monthTotal)} subtitle={`${stats.monthCount} posted expense(s)`} icon={<Wallet className="h-5 w-5" />} tone="brand" />
        <StatCard title="Today's expenses" value={formatUGX(stats.todayTotal)} subtitle="Posted today" icon={<Receipt className="h-5 w-5" />} tone="amber" />
        <StatCard title="In this view (posted)" value={formatUGX(filteredTotal)} subtitle={`${filtered.length} record(s) listed`} icon={<Wallet className="h-5 w-5" />} tone="ink" />
        <StatCard title="Reversed expenses" value={String(stats.reversed)} subtitle="Excluded from profit and cashbook" icon={<RotateCcw className="h-5 w-5" />} tone={stats.reversed > 0 ? 'red' : 'green'} />
      </div>

      {!canManage ? (
        <div className="mb-4">
          <Alert tone="info">Your role can view expenses but cannot record, edit or reverse them. Ask the owner for the “Manage expenses” permission.</Alert>
        </div>
      ) : null}

      <Card padding={false} className="overflow-hidden">
        <div className="border-b border-ink-100 p-4">
          <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
            <Tabs
              value={tab}
              onChange={setTab}
              tabs={[
                { value: 'posted', label: 'Posted', count: counts.posted },
                { value: 'reversed', label: 'Reversed', count: counts.reversed },
                { value: 'all', label: 'All expenses', count: counts.all }
              ]}
            />
            <div className="flex flex-wrap items-center gap-2">
              <SearchInput value={search} onChange={setSearch} placeholder="Expense no, description, reference…" className="w-full sm:w-64" />
              <Select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} className="w-[170px]" aria-label="Filter by category">
                <option value="">All categories</option>
                {(snapshot.expense_categories ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
              <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-[144px]" aria-label="From date" />
              <span className="text-xs text-ink-400">to</span>
              <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="w-[144px]" aria-label="To date" />
            </div>
          </div>
        </div>

        {filtered.length === 0 ? (
          <EmptyState
            icon={<Wallet className="h-6 w-6" />}
            title={expenses.length === 0 ? 'No expenses recorded yet' : 'No expenses match these filters'}
            description={expenses.length === 0 ? 'Record shop costs such as rent, transport, airtime and wages as they happen. They reduce profit and the cashbook automatically.' : 'Change the tab, date range, category or search text.'}
            action={canManage && expenses.length === 0 ? <Button onClick={openAdd} icon={<Plus className="h-4 w-4" />}>Record first expense</Button> : null}
          />
        ) : (
          <div className="scroll-area overflow-x-auto">
            <table className="table-base min-w-[1040px]">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Expense no.</th>
                  <th>Category</th>
                  <th>Description</th>
                  <th>Responsible</th>
                  <th>Method</th>
                  <th className="!text-right">Amount</th>
                  <th>Status</th>
                  <th className="!text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((e) => (
                  <tr key={e.id} className={cx(e.status === 'reversed' && 'opacity-70')}>
                    <td className="whitespace-nowrap text-xs">{formatDate(e.expense_date)}</td>
                    <td>
                      <p className="font-bold text-ink-900">{e.expense_no}</p>
                      {e.reference_no ? <p className="text-[11px] text-ink-500">Ref: {e.reference_no}</p> : null}
                    </td>
                    <td>{e.category_name || catMap.get(e.category_id) || '—'}</td>
                    <td>
                      <p className={cx('max-w-[260px] font-semibold text-ink-800', e.status === 'reversed' && 'line-through')}>{e.description}</p>
                      {e.notes ? <p className="max-w-[260px] truncate text-[11px] text-ink-500" title={e.notes}>{e.notes}</p> : null}
                      {e.status === 'reversed' && e.reversal_reason ? <p className="mt-0.5 max-w-[260px] text-[11px] font-semibold text-red-600">Reversed: {e.reversal_reason}</p> : null}
                    </td>
                    <td className="text-xs">{e.responsible_user_name || users.find((u) => u.id === e.responsible_user_id)?.name || '—'}</td>
                    <td className="text-xs">{PAYMENT_METHOD_LABELS[e.payment_method] || e.payment_method}</td>
                    <td className={cx('text-right font-extrabold tabular-nums', e.status === 'reversed' ? 'text-ink-400 line-through' : 'text-ink-900')}>{formatUGX(e.amount)}</td>
                    <td>
                      <Badge tone={e.status === 'posted' ? 'green' : 'red'}>{e.status === 'posted' ? 'Posted' : 'Reversed'}</Badge>
                      {e.sync_status === 'pending' ? <div><Badge tone="amber" className="mt-1">Waiting to sync</Badge></div> : null}
                    </td>
                    <td className="text-right">
                      <div className="inline-flex items-center gap-1">
                        {e.attachment_url ? (
                          <button type="button" onClick={() => setViewAttachment(e)} className="rounded-lg p-2 text-ink-500 hover:bg-ink-100 hover:text-ink-900" title="View receipt picture" aria-label="View receipt picture">
                            <Eye className="h-4 w-4" />
                          </button>
                        ) : null}
                        {canManage && e.status === 'posted' ? (
                          <>
                            <Button size="sm" variant="outline" onClick={() => openEdit(e)} icon={<Pencil className="h-3.5 w-3.5" />}>
                              Edit
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => openReverse(e)} icon={<RotateCcw className="h-3.5 w-3.5" />} className="text-red-600 hover:bg-red-50 hover:text-red-700">
                              Reverse
                            </Button>
                          </>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {filtered.length > 0 ? (
          <div className="border-t border-ink-100 bg-ink-50/60 px-4 py-3 text-xs text-ink-500">
            Showing {filtered.length} expense(s). Reversed expenses are excluded from profit, reports and cashbook totals. Reversal entries preserve the audit trail.
          </div>
        ) : null}
      </Card>

      {/* Add/edit modal */}
      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={editing ? `Edit expense ${editing.expense_no}` : 'Record an expense'}
        subtitle={editing ? 'If the amount, date or payment method changes, the cashbook is corrected with reversing entries.' : 'Record a shop cost. It reduces profit and the cashbook automatically.'}
        size="xl"
        closeOnBackdrop={false}
        footer={
          <>
            <Button variant="outline" onClick={() => setFormOpen(false)} disabled={saving}>
              Cancel
            </Button>
            <Button onClick={() => void saveExpense()} loading={saving} icon={<CheckCircle2 className="h-4 w-4" />}>
              {editing ? 'Save changes' : 'Record expense'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {formError ? <Alert tone="error">{formError}</Alert> : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <Select label="Expense category" value={form.categoryId} onChange={(e) => setField('categoryId', e.target.value)} required>
              <option value="">Choose a category</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
            <Input label="Expense date" type="date" value={form.expenseDate} max={toDateInput(new Date())} onChange={(e) => setField('expenseDate', e.target.value)} required hint="Future dates are allowed if you are recording a scheduled cost." />
            <Input label="Description" value={form.description} onChange={(e) => setField('description', e.target.value)} placeholder="e.g. Boda transport to Kampala for stock" required className="sm:col-span-2" autoFocus />
            <Input label="Amount (UGX)" type="number" inputMode="decimal" min={1} step="100" placeholder="0" value={form.amount} onChange={(e) => setField('amount', e.target.value)} required />
            <Select label="Paid from / method" value={form.paymentMethod} onChange={(e) => setField('paymentMethod', e.target.value)}>
              {enabledMethods.map((m) => (
                <option key={m} value={m}>
                  {PAYMENT_METHOD_LABELS[m]}
                </option>
              ))}
            </Select>
            <Select label="Responsible employee" value={form.responsibleUserId} onChange={(e) => setField('responsibleUserId', e.target.value)} required>
              <option value="">Choose an employee</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                  {!u.is_active ? ' (inactive)' : ''}
                </option>
              ))}
            </Select>
            <Input label="Reference / receipt number (optional)" value={form.referenceNo} onChange={(e) => setField('referenceNo', e.target.value)} placeholder="e.g. Rent receipt 014" />
            <Textarea label="Notes (optional)" value={form.notes} onChange={(e) => setField('notes', e.target.value)} placeholder="Extra details for the record or auditor." className="sm:col-span-2" />
          </div>

          <div>
            <span className="label">Receipt / invoice picture (optional)</span>
            <input ref={attachRef} type="file" accept="image/*" className="hidden" onChange={(e) => void pickAttachment(e.target.files?.[0])} />
            <div className="flex flex-wrap items-center gap-4 rounded-2xl border border-dashed border-ink-200 p-3.5">
              {form.attachmentUrl ? (
                <button type="button" onClick={() => setField('attachmentUrl', '')} className="relative h-20 w-28 shrink-0 overflow-hidden rounded-xl border border-ink-200" title="Remove picture">
                  <img src={form.attachmentUrl} alt="Expense receipt" className="h-full w-full object-cover" />
                  <span className="absolute right-1 top-1 rounded-md bg-ink-900/80 p-1 text-white"><Trash2 className="h-3 w-3" /></span>
                </button>
              ) : (
                <div className="flex h-20 w-28 shrink-0 items-center justify-center rounded-xl bg-ink-100 text-ink-400">
                  <ImagePlus className="h-6 w-6" />
                </div>
              )}
              <div className="min-w-0 flex-1">
                <Button variant="outline" size="sm" onClick={() => attachRef.current?.click()} loading={attachBusy} icon={<Upload className="h-3.5 w-3.5" />}>
                  {form.attachmentUrl ? 'Change picture' : 'Attach receipt picture'}
                </Button>
                <p className="mt-2 text-xs leading-relaxed text-ink-500">Take a photo of the receipt with the phone/computer camera. The picture is resized on this device (about 900 px) so it works offline and stays under the size limit.</p>
              </div>
            </div>
          </div>
        </div>
      </Modal>

      {/* Reverse modal */}
      <Modal
        open={!!reverseTarget}
        onClose={() => setReverseTarget(null)}
        title="Reverse this expense?"
        subtitle={reverseTarget ? `${reverseTarget.expense_no} · ${formatUGX(reverseTarget.amount)} · ${reverseTarget.description}` : ''}
        size="md"
        closeOnBackdrop={false}
        footer={
          <>
            <Button variant="outline" onClick={() => setReverseTarget(null)} disabled={reverseSaving}>
              Cancel
            </Button>
            <Button variant="danger" onClick={() => void saveReverse()} loading={reverseSaving} icon={<RotateCcw className="h-4 w-4" />}>
              Reverse expense
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {reverseError ? <Alert tone="error">{reverseError}</Alert> : null}
          <Alert tone="warning">The expense stays in the list marked “Reversed” for audit, but it will no longer reduce profit. The cashbook receives a reversing entry of +{formatUGX(reverseTarget?.amount ?? 0)}, so the money returns to the drawer total. This cannot be undone from the app.</Alert>
          <Textarea label="Reason for reversal" value={reverseReason} onChange={(e) => setReverseReason(e.target.value)} placeholder="e.g. Recorded the wrong amount; receipt was for transport not rent." required autoFocus />
        </div>
      </Modal>

      {/* Attachment viewer */}
      <Modal open={!!viewAttachment} onClose={() => setViewAttachment(null)} title={viewAttachment ? `Receipt picture · ${viewAttachment.expense_no}` : ''} subtitle={viewAttachment ? `${formatUGX(viewAttachment.amount)} · ${viewAttachment.description}` : ''} size="2xl">
        {viewAttachment?.attachment_url ? <img src={viewAttachment.attachment_url} alt="Expense receipt attached" className="mx-auto max-h-[70vh] rounded-xl border border-ink-100 object-contain" /> : null}
      </Modal>
    </div>
  );
}
