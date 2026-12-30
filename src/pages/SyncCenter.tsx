import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { AlertTriangle, CheckCircle2, CloudOff, Database, RefreshCw, RotateCcw, ShieldAlert, Smartphone, Trash2, Wifi, WifiOff } from 'lucide-react';
import type { SyncQueueItem } from '../../shared/types';
import { formatDate, formatUGX } from '../../shared/calc';
import { db, getDevice, type IssueItem } from '../lib/db';
import { useSync } from '../lib/syncContext';
import { useToast } from '../components/toast';
import { Alert, Badge, Button, Card, CardHeader, ConfirmDialog, EmptyState, PageHeader, StatCard, cx } from '../components/ui';

const TYPE_LABELS: Record<string, string> = {
  'category.create': 'New category',
  'category.update': 'Edit category',
  'category.delete': 'Deactivate category',
  'subcategory.create': 'New subcategory',
  'subcategory.update': 'Edit subcategory',
  'subcategory.delete': 'Deactivate subcategory',
  'product.create': 'New product',
  'product.update': 'Edit product',
  'product.archive': 'Archive product',
  'product.restore': 'Restore product',
  'field.create': 'New custom field',
  'field.update': 'Edit custom field',
  'field.delete': 'Deactivate custom field',
  'customer.create': 'New customer',
  'customer.update': 'Edit customer',
  'supplier.create': 'New supplier',
  'supplier.update': 'Edit supplier',
  'stock.adjust': 'Stock adjustment',
  'stock.stocktake': 'Stocktake',
  'sale.create': 'Sale',
  'credit.request': 'Credit sale request',
  'credit.decide': 'Credit approval decision',
  'credit.repay': 'Debt repayment',
  'purchase.create': 'Purchase',
  'purchase.return': 'Purchase return',
  'supplier.payment': 'Supplier payment',
  'expense.create': 'New expense',
  'expense.update': 'Edit expense',
  'expense.reverse': 'Expense reversal',
  'cash.open': 'Open cash session',
  'cash.close': 'Close cash session',
  'cash.entry': 'Cash deposit / withdrawal',
  'cash.approve': 'Cash reconciliation approval',
  'settings.update': 'Settings change'
};

function opSummary(op: { type: string; payload: Record<string, any>; created_at?: string }): string {
  const p: any = op.payload || {};
  switch (op.type) {
    case 'sale.create':
    case 'credit.request':
      return `Receipt ${p.receipt_no || '—'} · ${Array.isArray(p.items) ? p.items.length : 0} item(s)${p.discount ? ` · discount ${formatUGX(Number(p.discount))}` : ''}`;
    case 'credit.decide':
      return `${p.decision === 'approved' ? 'Approve' : 'Reject'} credit request${p.override_limit ? ' (limit override)' : ''}`;
    case 'credit.repay':
      return `Repayment ${formatUGX(Number(p.amount) || 0)} · ${p.method || ''}`;
    case 'product.create':
    case 'product.update':
    case 'customer.create':
    case 'customer.update':
    case 'supplier.create':
    case 'supplier.update':
    case 'category.create':
    case 'category.update':
    case 'subcategory.create':
    case 'subcategory.update':
    case 'field.create':
    case 'field.update':
      return `${p.name || 'Record'}${p.selling_price !== undefined ? ` · ${formatUGX(Number(p.selling_price))}` : ''}`;
    case 'stock.adjust':
      return `Change ${Number(p.quantity_change) > 0 ? '+' : ''}${p.quantity_change} · ${String(p.reason_type || '').replace(/_/g, ' ')}`;
    case 'stock.stocktake':
      return `Physical count: ${p.counted_quantity}`;
    case 'purchase.create':
      return `Invoice ${p.invoice_no || '—'} · ${Array.isArray(p.items) ? p.items.length : 0} item(s) · paid ${formatUGX(Number(p.paid_amount) || 0)}`;
    case 'purchase.return':
      return `${Array.isArray(p.items) ? p.items.length : 0} item line(s) returned to supplier`;
    case 'supplier.payment':
      return `Payment ${formatUGX(Number(p.amount) || 0)} · ${p.method || ''}`;
    case 'expense.create':
    case 'expense.update':
      return `${formatUGX(Number(p.amount) || 0)}${p.description ? ` · ${String(p.description).slice(0, 60)}` : ''}`;
    case 'expense.reverse':
      return `Reverse expense${p.reason ? `: ${String(p.reason).slice(0, 60)}` : ''}`;
    case 'cash.open':
      return `Opening balance ${formatUGX(Number(p.opening_balance) || 0)}`;
    case 'cash.close':
      return `Counted cash ${formatUGX(Number(p.actual_cash) || 0)}`;
    case 'cash.entry':
      return `${p.type === 'deposit' ? 'Deposit' : 'Withdrawal'} ${formatUGX(Number(p.amount) || 0)}${p.description ? ` · ${String(p.description).slice(0, 50)}` : ''}`;
    case 'cash.approve':
      return 'Approve cash reconciliation';
    case 'settings.update':
      return `Changed ${Object.keys(p.values || {}).length} setting(s)`;
    default:
      return 'Change';
  }
}

export default function SyncCenterPage() {
  const { status, syncing, online, outboxCount, issues, lastSyncAt, lastError, syncNow, retryIssue, discardIssue } = useSync();
  const toast = useToast();
  const [confirm, setConfirm] = useState<{ issue: IssueItem; action: 'force' | 'discard' } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const pending = (useLiveQuery(async () => {
    const rows = await db.outbox.toArray();
    return rows.sort((a, b) => (a.created_at === b.created_at ? (a.client_seq ?? 0) - (b.client_seq ?? 0) : a.created_at.localeCompare(b.created_at)));
  }, []) ?? []) as SyncQueueItem[];

  const device = useMemo(() => getDevice(), []);
  const conflictCount = issues.filter((i) => i.sync_status === 'conflict').length;
  const errorCount = issues.filter((i) => i.sync_status === 'error').length;

  const meta = {
    online: { label: 'ONLINE', tone: 'green' as const, text: 'All changes on this device have reached the shop server. Data on screen is up to date.', icon: <CheckCircle2 className="h-6 w-6" /> },
    offline: { label: 'OFFLINE', tone: 'gray' as const, text: 'You have no internet connection. Keep working normally: sales, receipts, stock changes and expenses are saved on this device. They sync by themselves when the connection returns.', icon: <CloudOff className="h-6 w-6" /> },
    syncing: { label: 'SYNCING', tone: 'blue' as const, text: 'Sending changes to the server and downloading fresh shop data. Keep this device connected.', icon: <RefreshCw className="h-6 w-6 animate-spin" /> },
    pending: { label: 'PENDING', tone: 'amber' as const, text: 'Some changes are still waiting on this device to be sent. They will go automatically when the connection allows.', icon: <AlertTriangle className="h-6 w-6" /> },
    error: { label: 'ERROR', tone: 'red' as const, text: 'Some changes could not be applied or need your review. Open the items below to retry, resolve or discard them.', icon: <ShieldAlert className="h-6 w-6" /> }
  }[status];

  const doRetry = async (issue: IssueItem, force = false) => {
    try {
      await retryIssue(issue.id, force);
      toast.info(force ? 'Retrying with your change forced. Watch the sync status.' : 'Change moved back to the queue and is being retried.');
    } catch (err: any) {
      toast.error(err?.message || 'Could not retry this change.');
    }
  };

  const confirmAction = async () => {
    if (!confirm) return;
    setConfirmBusy(true);
    try {
      if (confirm.action === 'force') {
        await retryIssue(confirm.issue.id, true);
        toast.warning('Your change was sent again with “force”. If the server still refuses it, it returns here with the reason.');
      } else {
        await discardIssue(confirm.issue.id);
        toast.info('The failed change was discarded. Local data refreshes from the server on the next sync.');
      }
      setConfirm(null);
    } finally {
      setConfirmBusy(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Sync Center"
        subtitle="See the sync state of this device, what is still waiting and any change the server refused. Local transactions are never deleted before the server confirms them."
        actions={
          <Button onClick={() => void syncNow()} loading={syncing} disabled={!online} icon={<RefreshCw className="h-4 w-4" />}>
            Sync now
          </Button>
        }
      />

      {/* Status hero */}
      <Card className="mb-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 items-start gap-4">
            <div className={cx('flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl', status === 'online' ? 'bg-mint-50 text-mint-600' : status === 'offline' ? 'bg-ink-100 text-ink-600' : status === 'syncing' ? 'bg-sky-50 text-sky-600' : status === 'pending' ? 'bg-amber-50 text-amber-600' : 'bg-red-50 text-red-600')}>
              {meta.icon}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-extrabold text-ink-900">Device sync state</h2>
                <Badge tone={meta.tone}>{meta.label}</Badge>
                {online ? (
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-mint-700"><Wifi className="h-3.5 w-3.5" /> Internet available</span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-ink-500"><WifiOff className="h-3.5 w-3.5" /> No internet</span>
                )}
              </div>
              <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-ink-600">{meta.text}</p>
              {lastError && online ? (
                <div className="mt-3">
                  <Alert tone="warning" title="Last sync message">{lastError}</Alert>
                </div>
              ) : null}
            </div>
          </div>
          <div className="shrink-0 rounded-2xl bg-ink-50 px-4 py-3 text-xs text-ink-600 sm:min-w-[220px]">
            <p className="flex items-center gap-1.5 font-bold text-ink-800"><Smartphone className="h-3.5 w-3.5" /> This device</p>
            <p className="mt-1 truncate" title={device.id}>{device.name}</p>
            <p className="mt-0.5 font-mono text-[10px] text-ink-400" title={device.id}>ID …{device.id.slice(-12)}</p>
            <p className="mt-2">Last full sync: <strong className="text-ink-800">{lastSyncAt ? formatDate(lastSyncAt, true) : 'Not yet'}</strong></p>
          </div>
        </div>
      </Card>

      <div className="mb-5 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard title="Waiting to send" value={String(outboxCount)} subtitle={outboxCount === 0 ? 'Nothing in the queue' : 'Saved on this device, not yet confirmed'} icon={<RefreshCw className="h-5 w-5" />} tone={outboxCount > 0 ? 'amber' : 'green'} />
        <StatCard title="Needs review" value={String(issues.length)} subtitle={`${conflictCount} conflict(s) · ${errorCount} rejected`} icon={<ShieldAlert className="h-5 w-5" />} tone={issues.length > 0 ? 'red' : 'green'} />
        <StatCard title="Last successful sync" value={lastSyncAt ? formatDate(lastSyncAt, false) : 'Not yet'} subtitle={lastSyncAt ? formatDate(lastSyncAt, true) : online ? 'Use Sync now to pull shop data' : 'Connect to the internet to sync'} icon={<Database className="h-5 w-5" />} tone="blue" />
        <StatCard title="Auto-sync" value={online ? (syncing ? 'Running' : 'Active') : 'Paused'} subtitle="Every 20 seconds, after each sale, and when you reconnect" icon={<Wifi className="h-5 w-5" />} tone={online ? 'green' : 'ink'} />
      </div>

      {!online ? (
        <div className="mb-5">
          <Alert tone="info" title="You can keep working offline">
            Sales, receipts, customers, credit requests, stock adjustments, purchases and expenses are saved safely on this device. Do not clear browser data or uninstall the app while changes are waiting. Sign in again as the same employee while online to send them.
          </Alert>
        </div>
      ) : null}

      {/* Issues */}
      <Card className="mb-5">
        <CardHeader
          title="Changes that need attention"
          subtitle="The server refused these changes, or another device changed the same record first. Retry after fixing the cause, force-apply a conflict, or discard the change."
          icon={<ShieldAlert className="h-5 w-5" />}
          action={issues.length > 0 ? <Badge tone="red">{issues.length} item(s)</Badge> : undefined}
        />
        {issues.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-ink-200">
            <EmptyState icon={<CheckCircle2 className="h-6 w-6" />} title="No problems to review" description="Every change this device sent was accepted by the server. If something is refused later, it will appear here with the reason and what to do." />
          </div>
        ) : (
          <div className="space-y-3">
            {issues.map((issue) => {
              const isConflict = issue.sync_status === 'conflict';
              return (
                <div key={issue.id} className={cx('rounded-2xl border p-4', isConflict ? 'border-amber-200 bg-amber-50/40' : 'border-red-200 bg-red-50/30')}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone={isConflict ? 'amber' : 'red'}>{isConflict ? 'CONFLICT' : 'REJECTED'}</Badge>
                        <h3 className="text-sm font-extrabold text-ink-900">{TYPE_LABELS[issue.type] || issue.type}</h3>
                        {issue.code ? <code className="rounded-md bg-white px-1.5 py-0.5 text-[10px] font-bold text-ink-500 ring-1 ring-inset ring-ink-200">{issue.code}</code> : null}
                      </div>
                      <p className="mt-1 text-xs text-ink-500">
                        Saved on this device {formatDate(issue.created_at, true)} · Failed {issue.failed_at ? formatDate(issue.failed_at, true) : '—'}
                      </p>
                      <p className="mt-1.5 text-sm font-semibold text-ink-800">{opSummary(issue)}</p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" onClick={() => void doRetry(issue, false)} disabled={!online} icon={<RotateCcw className="h-3.5 w-3.5" />} title={!online ? 'Reconnect to retry' : 'Send this change again'}>
                        Retry
                      </Button>
                      {isConflict ? (
                        <Button size="sm" variant="secondary" onClick={() => setConfirm({ issue, action: 'force' })} icon={<ShieldAlert className="h-3.5 w-3.5" />} title="Send again and tell the server to accept your version">
                          Force my change
                        </Button>
                      ) : null}
                      <Button size="sm" variant="ghost" className="text-red-700 hover:bg-red-50" onClick={() => setConfirm({ issue, action: 'discard' })} icon={<Trash2 className="h-3.5 w-3.5" />}>
                        Discard
                      </Button>
                    </div>
                  </div>

                  <div className="mt-3 rounded-xl border border-ink-200/70 bg-white px-3.5 py-3 text-sm leading-relaxed text-ink-800">
                    <span className="font-bold">Why it failed: </span>
                    {issue.error || 'The server did not give a reason.'}
                  </div>

                  <div className="mt-2 grid gap-2 lg:grid-cols-2">
                    <details className="rounded-xl border border-ink-100 bg-white px-3.5 py-2.5 text-xs">
                      <summary className="cursor-pointer font-bold text-ink-700">What this device tried to save</summary>
                      <pre className="scroll-area mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-ink-50 p-2.5 font-mono text-[11px] text-ink-700">{JSON.stringify(issue.payload, null, 2)}</pre>
                    </details>
                    {issue.server_record ? (
                      <details className="rounded-xl border border-ink-100 bg-white px-3.5 py-2.5 text-xs">
                        <summary className="cursor-pointer font-bold text-ink-700">Current version on the server</summary>
                        <pre className="scroll-area mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-ink-50 p-2.5 font-mono text-[11px] text-ink-700">{JSON.stringify(issue.server_record, null, 2)}</pre>
                      </details>
                    ) : (
                      <div className="rounded-xl border border-ink-100 bg-white px-3.5 py-2.5 text-xs text-ink-500">
                        <span className="font-bold text-ink-700">What to do: </span>
                        {issue.code === 'FORBIDDEN'
                          ? 'Your role does not have permission for this action. Ask the owner, or discard this change.'
                          : issue.code === 'VERSION_CONFLICT'
                            ? 'Another device saved a newer version. Retry to accept the server version, or Force to overwrite it.'
                            : 'Read the reason above. Fix the cause (for stock, customer or price) and retry, or discard the change.'}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {/* Pending outbox */}
      <Card className="mb-5">
        <CardHeader title="Saved on this device, waiting to send" subtitle="These changes are saved in the offline queue. They are sent in order, oldest first, and never deleted before the server confirms them." icon={<RefreshCw className="h-5 w-5" />} action={<Badge tone={pending.length > 0 ? 'amber' : 'green'}>{pending.length} pending</Badge>} />
        {pending.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-ink-200">
            <EmptyState icon={<CheckCircle2 className="h-6 w-6" />} title="The queue is empty" description="Every sale, receipt, stock change and expense recorded on this device has been confirmed by the shop server." />
          </div>
        ) : (
          <div className="scroll-area max-h-[420px] overflow-auto rounded-xl border border-ink-100">
            <table className="table-base min-w-[620px]">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Change</th>
                  <th>Details</th>
                  <th>Recorded</th>
                  <th>State</th>
                </tr>
              </thead>
              <tbody>
                {pending.map((op, i) => (
                  <tr key={op.id}>
                    <td className="text-xs text-ink-400">{i + 1}</td>
                    <td className="font-semibold text-ink-900">{TYPE_LABELS[op.type] || op.type}</td>
                    <td className="text-xs text-ink-600">{opSummary(op)}</td>
                    <td className="whitespace-nowrap text-xs text-ink-500">{formatDate(op.created_at, true)}</td>
                    <td>
                      <Badge tone="amber">{syncing ? 'Sending…' : 'Waiting'}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card>
        <CardHeader title="How sync protects your records" icon={<Database className="h-5 w-5" />} />
        <div className="grid gap-3 text-sm leading-relaxed text-ink-600 sm:grid-cols-2">
          <div className="rounded-xl bg-ink-50 p-4">
            <p className="font-bold text-ink-800">Local first</p>
            <p className="mt-1 text-xs">Every action is saved in this device’s database first, with its own ID, device ID, employee ID and time. Selling never waits for the internet.</p>
          </div>
          <div className="rounded-xl bg-ink-50 p-4">
            <p className="font-bold text-ink-800">Safe retries</p>
            <p className="mt-1 text-xs">Each queued change has a unique ID. If a send is interrupted, retrying it cannot create a duplicate sale, payment or expense on the server.</p>
          </div>
          <div className="rounded-xl bg-ink-50 p-4">
            <p className="font-bold text-ink-800">Conflicts are shown, not hidden</p>
            <p className="mt-1 text-xs">If another device changed the same product, price or record first, the server refuses the older change and it appears here for you to retry or force.</p>
          </div>
          <div className="rounded-xl bg-ink-50 p-4">
            <p className="font-bold text-ink-800">Owner-only decisions sync too</p>
            <p className="mt-1 text-xs">Credit approvals, repayments, stocktakes and cash session closings made offline are queued the same way and applied in order on the server.</p>
          </div>
        </div>
      </Card>

      <ConfirmDialog
        open={!!confirm}
        onClose={() => setConfirm(null)}
        onConfirm={confirmAction}
        loading={confirmBusy}
        tone={confirm?.action === 'discard' ? 'danger' : 'primary'}
        title={confirm?.action === 'force' ? 'Force this change onto the server?' : 'Discard this failed change?'}
        confirmLabel={confirm?.action === 'force' ? 'Force my change' : 'Discard change'}
        message={
          confirm?.action === 'force' ? (
            <div className="space-y-2">
              <p>
                <strong>{TYPE_LABELS[confirm.issue.type] || confirm.issue.type}</strong> will be sent again with “force”. The server will apply your values even though another change was saved first.
              </p>
              <p>Use this only when you are sure your version is correct. Your name is recorded in the audit log. If the change breaks another rule (for example not enough stock or no permission), it will come back here with the reason.</p>
            </div>
          ) : (
            <div className="space-y-2">
              <p>
                <strong>{TYPE_LABELS[confirm?.issue.type || ''] || confirm?.issue.type}</strong> will be removed from the review list and will never be sent to the server.
              </p>
              <p>This cannot be undone. The local display corrects itself from the server on the next sync. If this was a sale or payment, the customer receipt for it is not valid on the shop server.</p>
            </div>
          )
        }
      />
    </div>
  );
}
