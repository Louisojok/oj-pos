import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CloudOff, Download, FileBarChart2, FileDown, FileSpreadsheet, RefreshCw, ScrollText, Table2 } from 'lucide-react';
import {
  endOfMonthInput,
  formatDate,
  formatNumber,
  formatUGX,
  startOfDayInput,
  startOfMonthInput,
  startOfWeekInput
} from '../../shared/calc';
import type { ReportResult } from '../../shared/types';
import { useAuth } from '../lib/auth';
import { apiFetch } from '../lib/api';
import { useSnapshot } from '../lib/db';
import { exportReportCsv, exportReportExcel, exportReportPdf } from '../lib/files';
import { useToast } from '../components/toast';
import { Alert, Badge, Button, Card, EmptyState, Input, PageHeader, Select, Spinner, cx } from '../components/ui';

interface ReportDef {
  type: string;
  label: string;
  desc: string;
}
interface ReportGroup {
  group: string;
  items: ReportDef[];
}

const REPORT_GROUPS: ReportGroup[] = [
  {
    group: 'Sales',
    items: [
      { type: 'daily_sales', label: 'Daily Sales', desc: 'Sales totals for each day in the selected period.' },
      { type: 'weekly_sales', label: 'Weekly Sales', desc: 'Sales grouped by week (Monday to Sunday).' },
      { type: 'monthly_sales', label: 'Monthly Sales', desc: 'Sales grouped by calendar month.' },
      { type: 'annual_sales', label: 'Annual Sales', desc: 'Sales grouped by year.' }
    ]
  },
  {
    group: 'Profit & Expenses',
    items: [
      { type: 'gross_profit', label: 'Gross Profit', desc: 'Net revenue minus cost of goods sold, by sale.' },
      { type: 'net_profit', label: 'Net Profit', desc: 'Revenue, cost of goods, expenses and net profit by period.' },
      { type: 'expense_analysis', label: 'Expense Analysis', desc: 'Posted expenses grouped by category.' }
    ]
  },
  {
    group: 'Stock & Purchases',
    items: [
      { type: 'inventory_valuation', label: 'Inventory Valuation', desc: 'Stock quantity, average cost and value at cost and retail.' },
      { type: 'stock_movement', label: 'Stock Movement', desc: 'Stock movements by date, type, product and user.' },
      { type: 'low_stock', label: 'Low-Stock Products', desc: 'Active products at or below their reorder level.' },
      { type: 'purchase_history', label: 'Purchase History', desc: 'Purchases, payments, returns and balances.' }
    ]
  },
  {
    group: 'Customers & Suppliers',
    items: [
      { type: 'customer_credit', label: 'Customer Credit', desc: 'Credit sales with balances, due dates and overdue days.' },
      { type: 'customer_repayments', label: 'Customer Repayments', desc: 'Debt repayments received, by method and date.' },
      { type: 'supplier_balances', label: 'Supplier Balances', desc: 'What the shop owes each supplier and purchase totals.' }
    ]
  },
  {
    group: 'Cash & Staff',
    items: [
      { type: 'cashbook', label: 'Cashbook', desc: 'Every cash, mobile money and bank entry in the period.' },
      { type: 'cash_reconciliation', label: 'Cash Reconciliation', desc: 'Closed sessions, expected vs counted cash and variances.' },
      { type: 'payment_reconciliation', label: 'Payment Method Reconciliation', desc: 'Collections by payment method for the period.' },
      { type: 'employee_sales', label: 'Employee Sales Performance', desc: 'Sales count and value by cashier.' }
    ]
  },
  {
    group: 'Owner Only',
    items: [{ type: 'audit_trail', label: 'Audit Trail', desc: 'Who did what and when: logins, sales, prices, approvals, backups and more.' }]
  }
];

function newPresets() {
  const today = startOfDayInput();
  return [
    { key: 'today', label: 'Today', from: today, to: today },
    { key: 'yesterday', label: 'Yesterday', from: startOfDayInput(-1), to: startOfDayInput(-1) },
    { key: 'week', label: 'This week', from: startOfWeekInput(), to: today },
    { key: 'month', label: 'This month', from: startOfMonthInput(), to: today },
    { key: 'last_month', label: 'Last month', from: startOfMonthInput(-1), to: endOfMonthInput(-1) },
    { key: '30days', label: 'Last 30 days', from: startOfDayInput(-29), to: today },
    { key: 'year', label: 'This year', from: `${today.slice(0, 4)}-01-01`, to: `${today.slice(0, 4)}-12-31` }
  ];
}

function cellDisplay(value: unknown, format?: string): string {
  if (value === null || value === undefined || value === '') return '—';
  if (format === 'money') return formatUGX(Number(value));
  if (format === 'number') return formatNumber(Number(value), 2);
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'object') {
    const s = JSON.stringify(value);
    return s.length > 180 ? `${s.slice(0, 180)}…` : s;
  }
  return String(value);
}

export default function ReportsPage({ auditOnly = false }: { auditOnly?: boolean }) {
  const { snapshot } = useSnapshot();
  const { hasPerm } = useAuth();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const canReports = hasPerm('reports.view');
  const canAudit = hasPerm('audit.view');

  const visibleGroups = useMemo(
    () =>
      REPORT_GROUPS.map((g) => ({
        ...g,
        items: g.items.filter((it) => {
          if (it.type === 'audit_trail') return canAudit;
          if (auditOnly) return false;
          return canReports;
        })
      })).filter((g) => g.items.length > 0),
    [auditOnly, canReports, canAudit]
  );
  const visibleTypes = useMemo(() => visibleGroups.flatMap((g) => g.items), [visibleGroups]);

  const requested = params.get('type') || (auditOnly ? 'audit_trail' : '');
  const initialType = visibleTypes.find((r) => r.type === requested)?.type || visibleTypes[0]?.type || '';
  const [type, setType] = useState(initialType);
  const [from, setFrom] = useState(startOfMonthInput());
  const [to, setTo] = useState(startOfDayInput());
  const [report, setReport] = useState<ReportResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState<string | null>(null);
  const presets = useMemo(() => newPresets(), []);

  const selectedDef = visibleTypes.find((r) => r.type === type);
  const online = typeof navigator === 'undefined' ? true : navigator.onLine;
  const [isOnline, setIsOnline] = useState(online);
  useEffect(() => {
    const up = () => setIsOnline(true);
    const down = () => setIsOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);

  // If the URL asks for another report, switch to it.
  useEffect(() => {
    const q = params.get('type');
    if (q && q !== type && visibleTypes.some((r) => r.type === q)) setType(q);
  }, [params, type, visibleTypes]);

  const selectType = (next: string) => {
    setType(next);
    setReport(null);
    setError(null);
    const nextParams = new URLSearchParams(params);
    nextParams.set('type', next);
    setParams(nextParams, { replace: true });
  };

  const rangeValid = !!from && !!to && from <= to;

  useEffect(() => {
    if (!type) return;
    if (!isOnline) {
      setReport(null);
      setLoading(false);
      setError(null);
      return;
    }
    if (!rangeValid) {
      setError('The start date cannot be after the end date.');
      setReport(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    apiFetch<ReportResult>(`/api/reports/${type}?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, { timeoutMs: 60_000 })
      .then((res) => {
        if (!cancelled) setReport(res);
      })
      .catch((err: any) => {
        if (!cancelled) {
          setReport(null);
          setError(err?.message || 'Could not load this report.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [type, from, to, isOnline, rangeValid]);

  if (!snapshot) return null;

  if (visibleTypes.length === 0) {
    return (
      <Card>
        <EmptyState icon={<FileBarChart2 className="h-6 w-6" />} title="No reports available to your role" description="Ask the owner for the “View reports” permission." />
      </Card>
    );
  }

  const applyPreset = (p: { from: string; to: string }) => {
    setFrom(p.from);
    setTo(p.to);
  };

  const refresh = () => {
    // Toggle a re-run by resetting the same range is not enough; reload via direct fetch.
    if (!isOnline || !rangeValid || !type) return;
    setLoading(true);
    setError(null);
    apiFetch<ReportResult>(`/api/reports/${type}?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, { timeoutMs: 60_000 })
      .then((res) => setReport(res))
      .catch((err: any) => {
        setReport(null);
        setError(err?.message || 'Could not load this report.');
      })
      .finally(() => setLoading(false));
  };

  const doExport = async (kind: 'csv' | 'xlsx' | 'pdf') => {
    if (!report) return;
    setExporting(kind);
    try {
      if (kind === 'csv') exportReportCsv(report, snapshot.settings);
      else if (kind === 'xlsx') await exportReportExcel(report, snapshot.settings);
      else await exportReportPdf(report, snapshot.settings);
      toast.success(`Report exported as ${kind === 'xlsx' ? 'Excel' : kind.toUpperCase()}. Check your downloads folder.`);
    } catch (err: any) {
      toast.error(err?.message || 'Could not export the report.');
    } finally {
      setExporting(null);
    }
  };

  const moneyCol = (i: number) => report?.columns[i]?.format === 'money';
  const totals = report?.totals ?? {};

  return (
    <div>
      <PageHeader
        title={auditOnly ? 'Audit Log' : 'Reports'}
        subtitle={
          auditOnly
            ? 'Owner-only trail of important actions: who signed in, sold, changed prices, approved credit, reversed expenses and managed backups.'
            : 'Business reports from the live shop database. Choose a report and period, then export to Excel, PDF or CSV.'
        }
      />

      {!isOnline ? (
        <div className="mb-5">
          <div className="card flex flex-col items-center px-4 py-12 text-center">
            <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-50 text-amber-600">
              <CloudOff className="h-7 w-7" />
            </div>
            <h2 className="text-lg font-extrabold text-ink-900">Reports need an internet connection</h2>
            <p className="mt-1.5 max-w-lg text-sm leading-relaxed text-ink-500">
              Reports are calculated on the shop server from all synced records. Offline sales stay on this device and will be included as soon as they sync. Use the Dashboard for live local figures while offline.
            </p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              <Link to="/sync">
                <Button icon={<RefreshCw className="h-4 w-4" />}>Open Sync Center</Button>
              </Link>
              <Link to="/">
                <Button variant="outline">Back to Dashboard</Button>
              </Link>
            </div>
          </div>
        </div>
      ) : (
        <div className="grid gap-5 xl:grid-cols-[290px_minmax(0,1fr)]">
          {/* Report chooser */}
          <aside className="min-w-0">
            <div className="card overflow-hidden xl:sticky xl:top-20">
              <div className="border-b border-ink-100 px-4 py-3.5">
                <p className="text-[11px] font-bold uppercase tracking-wider text-ink-500">Choose a report</p>
                <div className="mt-2 xl:hidden">
                  <Select value={type} onChange={(e) => selectType(e.target.value)} aria-label="Choose report">
                    {visibleGroups.map((g) => (
                      <optgroup key={g.group} label={g.group}>
                        {g.items.map((it) => (
                          <option key={it.type} value={it.type}>
                            {it.label}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </Select>
                </div>
              </div>
              <nav className="scroll-area hidden max-h-[72vh] overflow-y-auto p-2 xl:block">
                {visibleGroups.map((g) => (
                  <div key={g.group} className="mb-3">
                    <p className="mb-1 px-2.5 text-[10px] font-bold uppercase tracking-[0.14em] text-ink-400">{g.group}</p>
                    <div className="space-y-0.5">
                      {g.items.map((it) => (
                        <button
                          key={it.type}
                          type="button"
                          onClick={() => selectType(it.type)}
                          className={cx(
                            'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] font-semibold transition',
                            type === it.type ? 'bg-brand-50 text-brand-800' : 'text-ink-600 hover:bg-ink-50 hover:text-ink-900'
                          )}
                        >
                          {it.type === 'audit_trail' ? <ScrollText className="h-4 w-4 shrink-0 text-ink-400" /> : <Table2 className="h-4 w-4 shrink-0 text-ink-400" />}
                          <span className="truncate">{it.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </nav>
            </div>
          </aside>

          {/* Report view */}
          <div className="min-w-0">
            <Card className="mb-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-lg font-extrabold tracking-tight text-ink-900">{selectedDef?.label ?? 'Report'}</h2>
                  <p className="mt-0.5 text-sm leading-relaxed text-ink-500">{selectedDef?.desc}</p>
                </div>
                <Badge tone="blue">Uganda time (UTC+3)</Badge>
              </div>
              <div className="mt-4 flex flex-wrap items-end gap-2">
                <Input label="From" type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-[150px]" error={!rangeValid ? 'After end date' : null} />
                <Input label="To" type="date" value={to} onChange={(e) => setTo(e.target.value)} className="w-[150px]" />
                <Button variant="outline" onClick={refresh} loading={loading} icon={<RefreshCw className="h-4 w-4" />}>
                  Run
                </Button>
              </div>
              <div className="no-scrollbar mt-3 flex gap-1.5 overflow-x-auto pb-1">
                {presets.map((p) => {
                  const active = from === p.from && to === p.to;
                  return (
                    <button
                      key={p.key}
                      type="button"
                      onClick={() => applyPreset(p)}
                      className={cx('shrink-0 rounded-full border px-3 py-1.5 text-[11px] font-bold transition', active ? 'border-ink-900 bg-ink-900 text-white' : 'border-ink-200 bg-white text-ink-600 hover:border-ink-300 hover:bg-ink-50')}
                    >
                      {p.label}
                    </button>
                  );
                })}
              </div>
            </Card>

            {error ? (
              <div className="mb-4">
                <Alert tone="error" title="Report could not be loaded">
                  {error}
                </Alert>
              </div>
            ) : null}

            {loading && !report ? (
              <Card className="flex flex-col items-center justify-center gap-3 py-20 text-center">
                <Spinner className="h-7 w-7" />
                <p className="text-sm font-medium text-ink-500">Building {selectedDef?.label ?? 'report'} from the shop records…</p>
              </Card>
            ) : null}

            {report ? (
              <>
                {report.summary && report.summary.length > 0 ? (
                  <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
                    {report.summary.map((s, i) => (
                      <div key={`${s.label}-${i}`} className="card p-4">
                        <p className="text-[10px] font-bold uppercase tracking-wider text-ink-500">{s.label}</p>
                        <p className="mt-1.5 text-lg font-extrabold tracking-tight text-ink-900 xl:text-xl">{typeof s.value === 'number' ? formatUGX(s.value) : s.value}</p>
                      </div>
                    ))}
                  </div>
                ) : null}

                <Card padding={false} className="overflow-hidden">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink-100 px-4 py-3">
                    <div className="min-w-0">
                      <p className="text-sm font-extrabold text-ink-900">{report.title}</p>
                      <p className="text-xs text-ink-500">
                        {formatDate(report.from)} to {formatDate(report.to)} · {report.rows.length} row{report.rows.length === 1 ? '' : 's'}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" onClick={() => void doExport('csv')} loading={exporting === 'csv'} icon={<Download className="h-3.5 w-3.5" />}>
                        CSV
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => void doExport('xlsx')} loading={exporting === 'xlsx'} icon={<FileSpreadsheet className="h-3.5 w-3.5" />}>
                        Excel
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => void doExport('pdf')} loading={exporting === 'pdf'} icon={<FileDown className="h-3.5 w-3.5" />}>
                        PDF
                      </Button>
                    </div>
                  </div>

                  {report.rows.length === 0 ? (
                    <EmptyState icon={<FileBarChart2 className="h-6 w-6" />} title="No records in this period" description="Nothing was recorded for this report between the chosen dates. Try a wider date range." />
                  ) : (
                    <div className={cx('scroll-area overflow-auto', report.type === 'audit_trail' ? 'max-h-[62vh]' : 'max-h-[66vh]')}>
                      <table className="table-base min-w-[760px]">
                        <thead>
                          <tr>
                            {report.columns.map((c) => (
                              <th key={c.key} className={c.align === 'right' || c.format === 'money' || c.format === 'number' ? '!text-right' : c.align === 'center' ? '!text-center' : undefined}>
                                {c.label}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {report.rows.map((row, rIdx) => (
                            <tr key={rIdx}>
                              {report.columns.map((c, cIdx) => {
                                const text = cellDisplay(row[c.key], c.format);
                                const right = c.align === 'right' || c.format === 'money' || c.format === 'number';
                                const long = text.length > 50;
                                return (
                                  <td key={c.key} title={long ? text : undefined} className={cx(right && 'text-right tabular-nums', cIdx === 0 && 'font-semibold text-ink-900', long && 'max-w-[320px] truncate')}>
                                    {text}
                                  </td>
                                );
                              })}
                            </tr>
                          ))}
                        </tbody>
                        {report.totals && Object.keys(report.totals).length > 0 ? (
                          <tfoot>
                            <tr className="bg-ink-50 font-extrabold text-ink-900">
                              {report.columns.map((c, i) => (
                                <td key={c.key} className={cx('sticky bottom-0 border-t border-ink-200 bg-ink-50 px-4 py-3 text-sm', moneyCol(i) && 'text-right tabular-nums')}>
                                  {report.totals![c.key] !== undefined ? (
                                    <>
                                      <span className="mr-1 text-[10px] font-bold uppercase tracking-wider text-ink-500">{i === 0 ? 'Total' : c.label}</span>
                                      {cellDisplay(report.totals![c.key], c.format)}
                                    </>
                                  ) : null}
                                </td>
                              ))}
                            </tr>
                          </tfoot>
                        ) : null}
                      </table>
                    </div>
                  )}
                  {report.summary && report.summary.length > 0 ? (
                    <div className="border-t border-ink-100 bg-ink-50/60 px-4 py-3">
                      <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-ink-500">Report summary</p>
                      <div className="grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
                        {report.summary.map((s, i) => (
                          <div key={`${s.label}-${i}`} className="flex justify-between gap-3">
                            <span className="text-ink-500">{s.label}</span>
                            <span className="font-bold tabular-nums text-ink-800">{typeof s.value === 'number' ? formatUGX(s.value) : s.value}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </Card>
                <p className="mt-3 text-[11px] leading-relaxed text-ink-400">
                  {report.type === 'audit_trail'
                    ? 'The audit trail records security-sensitive actions. It cannot be edited or deleted from the app.'
                    : 'Figures use Uganda time (UTC+3) and include only records that have reached the shop server. Unsynced offline transactions are not included until the device syncs.'}
                </p>
              </>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
