import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  BadgeCheck,
  Banknote,
  Boxes,
  Clock3,
  Package,
  Plus,
  ReceiptText,
  ShoppingBasket,
  TrendingDown,
  TrendingUp,
  Users,
  Wallet,
  Warehouse
} from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import {
  PAYMENT_METHOD_LABELS,
  endOfMonthInput,
  formatDate,
  formatUGX,
  startOfDayInput,
  startOfMonthInput,
  toDateInput
} from '../../shared/calc';
import { useAuth } from '../lib/auth';
import { inventoryFor, useSnapshot } from '../lib/db';
import { Badge, Button, Card, CardHeader, EmptyState, Money, PageHeader, StatCard, cx } from '../components/ui';

const PIE_COLORS = ['#3474ef', '#10b981', '#8b5cf6', '#f59e0b'];
const BRAND_HEX = '#3474ef';
const PROFIT_HEX = '#10b981';

function greeting(): string {
  const h = new Date().getHours();
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

export default function DashboardPage() {
  const { snapshot } = useSnapshot();
  const { user, hasPerm } = useAuth();
  const [trendDays, setTrendDays] = useState<7 | 30>(7);

  const data = useMemo(() => {
    if (!snapshot) return null;
    const today = startOfDayInput();
    const monthStart = startOfMonthInput();
    const monthEnd = endOfMonthInput();
    const lowDefault = Number(snapshot.settings.low_stock_threshold) || 5;

    const completed = snapshot.sales.filter((s) => s.status === 'completed');
    const itemsBySale = new Map<string, typeof snapshot.sale_items>();
    for (const it of snapshot.sale_items) {
      const arr = itemsBySale.get(it.sale_id);
      if (arr) arr.push(it);
      else itemsBySale.set(it.sale_id, [it]);
    }
    const cogsFor = (saleId: string) => (itemsBySale.get(saleId) ?? []).reduce((sum, it) => sum + Number(it.unit_cost) * Number(it.quantity), 0);

    const postedExpenses = snapshot.expenses.filter((e) => e.status === 'posted');
    const expenseTotalOn = (date: string) => postedExpenses.filter((e) => toDateInput(new Date(e.expense_date)) === date).reduce((s, e) => s + Number(e.amount), 0);

    const salesOn = (date: string) => completed.filter((s) => toDateInput(new Date(s.sold_at)) === date);
    const profitOn = (date: string) => {
      const daySales = salesOn(date);
      const net = daySales.reduce((s, x) => s + Number(x.total) - Number(x.tax_amount), 0);
      const cogs = daySales.reduce((s, x) => s + cogsFor(x.id), 0);
      return round(net - cogs - expenseTotalOn(date));
    };

    const todaySales = salesOn(today);
    const todayTotal = round(todaySales.reduce((s, x) => s + Number(x.total), 0));
    const todayProfit = profitOn(today);
    const yesterday = startOfDayInput(-1);
    const yesterdayTotal = round(salesOn(yesterday).reduce((s, x) => s + Number(x.total), 0));

    const monthSales = completed.filter((s) => {
      const d = toDateInput(new Date(s.sold_at));
      return d >= monthStart && d <= monthEnd;
    });
    const monthTotal = round(monthSales.reduce((s, x) => s + Number(x.total), 0));
    const monthNet = monthSales.reduce((s, x) => s + Number(x.total) - Number(x.tax_amount), 0);
    const monthCogs = monthSales.reduce((s, x) => s + cogsFor(x.id), 0);
    const monthExpenses = postedExpenses
      .filter((e) => {
        const d = toDateInput(new Date(e.expense_date));
        return d >= monthStart && d <= monthEnd;
      })
      .reduce((s, e) => s + Number(e.amount), 0);
    const monthProfit = round(monthNet - monthCogs - monthExpenses);

    const trend = Array.from({ length: trendDays }, (_, idx) => {
      const date = startOfDayInput(-(trendDays - 1 - idx));
      const ds = salesOn(date);
      const dt = new Date(`${date}T12:00:00`);
      return {
        day: new Intl.DateTimeFormat('en-GB', { weekday: 'short' }).format(dt),
        label: trendDays === 7 ? new Intl.DateTimeFormat('en-GB', { weekday: 'short' }).format(dt) : `${dt.getDate()}/${dt.getMonth() + 1}`,
        date,
        sales: round(ds.reduce((s, x) => s + Number(x.total), 0)),
        profit: profitOn(date)
      };
    });

    const monthStartIso = new Date(`${monthStart}T00:00:00`).getTime();
    const payMix = snapshot.payments
      .filter((p) => {
        const sale = snapshot.sales.find((s) => s.id === p.sale_id);
        return sale?.status === 'completed' && new Date(sale.sold_at).getTime() >= monthStartIso;
      })
      .reduce<Record<string, number>>((acc, p) => {
        acc[p.method] = round((acc[p.method] ?? 0) + Number(p.amount));
        return acc;
      }, {});
    const pie = Object.entries(payMix)
      .filter(([, v]) => v > 0)
      .map(([method, value]) => ({ name: PAYMENT_METHOD_LABELS[method] || method, value }));

    const stockRows = snapshot.products
      .filter((p) => p.status === 'active')
      .map((p) => {
        const qty = Number(inventoryFor(snapshot, p.id)?.quantity ?? p.quantity ?? 0);
        return { product: p, qty, reorder: Number(p.min_stock_level) > 0 ? Number(p.min_stock_level) : lowDefault };
      });
    const stockValue = round(stockRows.reduce((s, r) => s + Math.max(0, r.qty) * Number(r.product.purchase_price || inventoryFor(snapshot, r.product.id)?.avg_cost || 0), 0));
    const stockUnits = stockRows.reduce((s, r) => s + Math.max(0, r.qty), 0);
    const lowStock = stockRows.filter((r) => r.qty <= r.reorder).sort((a, b) => a.qty - b.qty);
    const outOfStock = stockRows.filter((r) => r.qty <= 0).length;

    const debt = round(snapshot.customers.reduce((s, c) => s + Math.max(0, Number(c.outstanding_balance)), 0));
    const debtors = snapshot.customers.filter((c) => Number(c.outstanding_balance) > 0.009).length;
    const pendingCredit = snapshot.approvals.filter((a) => a.type === 'credit_sale' && a.status === 'pending');
    const pendingOther = snapshot.approvals.filter((a) => a.type !== 'credit_sale' && a.status === 'pending');
    const openSessions = snapshot.cash_sessions.filter((s) => s.status === 'open');

    const topProducts = (() => {
      const map = new Map<string, { name: string; qty: number; revenue: number }>();
      for (const s of monthSales) {
        for (const it of itemsBySale.get(s.id) ?? []) {
          const cur = map.get(it.product_id) ?? { name: it.product_name, qty: 0, revenue: 0 };
          cur.qty += Number(it.quantity);
          cur.revenue += Number(it.line_total);
          map.set(it.product_id, cur);
        }
      }
      return Array.from(map.values()).sort((a, b) => b.revenue - a.revenue).slice(0, 5);
    })();

    const recentSales = [...snapshot.sales].sort((a, b) => new Date(b.sold_at).getTime() - new Date(a.sold_at).getTime()).slice(0, 6);
    const ownOpen = openSessions.find((s) => s.user_id === user?.id);

    return {
      todayTotal,
      todayProfit,
      yesterdayTotal,
      todayCount: todaySales.length,
      monthTotal,
      monthProfit,
      monthCount: monthSales.length,
      monthExpenses,
      trend,
      pie,
      stockValue,
      stockUnits,
      lowStock,
      outOfStock,
      stockCount: stockRows.length,
      debt,
      debtors,
      pendingCredit,
      pendingOther,
      recentSales,
      topProducts,
      ownOpen,
      cachedAt: snapshot.cached_at
    };
  }, [snapshot, user?.id, trendDays]);

  if (!snapshot || !data) return null;

  const delta = data.todayTotal - data.yesterdayTotal;
  const deltaPct = data.yesterdayTotal > 0 ? Math.round((delta / data.yesterdayTotal) * 100) : null;

  return (
    <div>
      <PageHeader
        title={`${greeting()}, ${user?.name?.split(' ')[0] || 'there'}`}
        subtitle={`${formatDate(new Date(), false)} · Alero Town Board shop. Figures update as sales, purchases and expenses are recorded, even offline.`}
        actions={
          <>
            {hasPerm('sales.process') ? (
              <Link to="/pos">
                <Button icon={<ShoppingBasket className="h-4 w-4" />}>New sale</Button>
              </Link>
            ) : null}
            {hasPerm('products.manage') ? (
              <Link to="/products">
                <Button variant="outline" icon={<Plus className="h-4 w-4" />}>Add product</Button>
              </Link>
            ) : null}
          </>
        }
      />

      {!data.ownOpen && hasPerm('sales.process') ? (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <span className="flex items-start gap-2">
            <Wallet className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              <strong>No open cash session.</strong> Open one before your first sale so the cash drawer can be checked at closing.
            </span>
          </span>
          <Link to="/pos" className="shrink-0 font-bold text-amber-900 underline underline-offset-2">
            Open cash session
          </Link>
        </div>
      ) : null}

      {/* KPI cards */}
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard
          title="Today's sales"
          value={formatUGX(data.todayTotal)}
          subtitle={
            <span className="flex flex-wrap items-center gap-1.5">
              <span>{data.todayCount} sale{data.todayCount === 1 ? '' : 's'}</span>
              {deltaPct !== null ? (
                <span className={cx('inline-flex items-center gap-0.5 font-bold', delta >= 0 ? 'text-mint-600' : 'text-red-600')}>
                  {delta >= 0 ? <TrendingUp className="h-3 w-3" /> : <TrendingDown className="h-3 w-3" />}
                  {Math.abs(deltaPct)}% vs yesterday
                </span>
              ) : null}
            </span>
          }
          icon={<ReceiptText className="h-5 w-5" />}
          tone="brand"
        />
        <StatCard
          title="Today's profit"
          value={formatUGX(data.todayProfit)}
          subtitle={<span className={data.todayProfit < 0 ? 'font-semibold text-red-600' : ''}>Sales − cost of goods − expenses today</span>}
          icon={data.todayProfit >= 0 ? <TrendingUp className="h-5 w-5" /> : <TrendingDown className="h-5 w-5" />}
          tone={data.todayProfit >= 0 ? 'green' : 'red'}
        />
        <StatCard title="This month's sales" value={formatUGX(data.monthTotal)} subtitle={`${data.monthCount} completed sale${data.monthCount === 1 ? '' : 's'}`} icon={<Banknote className="h-5 w-5" />} tone="blue" />
        <StatCard title="This month's profit" value={formatUGX(data.monthProfit)} subtitle={`After ${formatUGX(data.monthExpenses)} expenses`} icon={<Wallet className="h-5 w-5" />} tone={data.monthProfit >= 0 ? 'green' : 'red'} />
      </div>

      <div className="mt-3 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Link to="/inventory" className="card block p-4 transition hover:-translate-y-0.5 hover:shadow-lg sm:p-5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-ink-500">Stock value at cost</p>
              <p className="mt-1.5 text-xl font-extrabold tracking-tight text-ink-900 sm:text-2xl">{formatUGX(data.stockValue)}</p>
              <p className="mt-1 text-xs text-ink-500">
                {data.stockUnits.toLocaleString('en-UG')} unit(s) · {data.stockCount} product(s)
              </p>
            </div>
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-ink-100 text-ink-700">
              <Warehouse className="h-5 w-5" />
            </div>
          </div>
          {data.outOfStock > 0 ? (
            <p className="mt-2 inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 text-[11px] font-bold text-red-700">
              <AlertTriangle className="h-3 w-3" /> {data.outOfStock} out of stock
            </p>
          ) : (
            <p className="mt-2 text-[11px] font-semibold text-mint-700">All products have stock</p>
          )}
        </Link>
        <Link to="/credit" className="card block p-4 transition hover:-translate-y-0.5 hover:shadow-lg sm:p-5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-ink-500">Customer debt</p>
              <p className="mt-1.5 text-xl font-extrabold tracking-tight text-ink-900 sm:text-2xl">{formatUGX(data.debt)}</p>
              <p className="mt-1 text-xs text-ink-500">{data.debtors} customer(s) owing</p>
            </div>
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-600">
              <Users className="h-5 w-5" />
            </div>
          </div>
          {data.pendingCredit.length > 0 ? (
            <p className="mt-2 text-[11px] font-bold text-amber-700">{data.pendingCredit.length} credit request(s) awaiting the owner</p>
          ) : (
            <p className="mt-2 text-[11px] text-ink-500">No credit requests waiting</p>
          )}
        </Link>
        <Link to="/credit" className="card block p-4 transition hover:-translate-y-0.5 hover:shadow-lg sm:p-5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-ink-500">Pending approvals</p>
              <p className="mt-1.5 text-xl font-extrabold tracking-tight text-ink-900 sm:text-2xl">{data.pendingCredit.length + data.pendingOther.length}</p>
              <p className="mt-1 text-xs text-ink-500">{data.pendingCredit.length} credit · {data.pendingOther.length} cash reconciliation</p>
            </div>
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-violet-50 text-violet-600">
              <BadgeCheck className="h-5 w-5" />
            </div>
          </div>
          <p className="mt-2 inline-flex items-center gap-1 text-[11px] font-bold text-brand-700">
            Open Credit &amp; Approvals <ArrowRight className="h-3 w-3" />
          </p>
        </Link>
        <Link to="/inventory" className="card block p-4 transition hover:-translate-y-0.5 hover:shadow-lg sm:p-5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-ink-500">Low stock alerts</p>
              <p className="mt-1.5 text-xl font-extrabold tracking-tight text-ink-900 sm:text-2xl">{data.lowStock.length}</p>
              <p className="mt-1 text-xs text-ink-500">At or below reorder level</p>
            </div>
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-red-50 text-red-600">
              <AlertTriangle className="h-5 w-5" />
            </div>
          </div>
          <p className="mt-2 text-[11px] text-ink-500">Restock before these run out</p>
        </Link>
      </div>

      {/* Charts */}
      <div className="mt-5 grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader
            title={`Sales and profit — last ${trendDays} days`}
            subtitle="Completed sales including approved credit. Profit is after cost of goods and posted expenses. Refunded sales are excluded."
            icon={<TrendingUp className="h-5 w-5" />}
            action={
              <div className="flex items-center gap-1 rounded-xl bg-ink-100 p-1" role="group" aria-label="Chart period">
                {([7, 30] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setTrendDays(d)}
                    className={cx('rounded-lg px-3 py-1.5 text-xs font-bold transition', trendDays === d ? 'bg-white text-ink-900 shadow-sm' : 'text-ink-500 hover:text-ink-800')}
                  >
                    {d} days
                  </button>
                ))}
              </div>
            }
          />
          {data.trend.every((t) => t.sales === 0) ? (
            <EmptyState icon={<ReceiptText className="h-6 w-6" />} title={`No sales in the last ${trendDays} days`} description="Complete a sale in the Point of Sale and it will appear here at once." />
          ) : (
            <div className="h-[260px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.trend} margin={{ top: 6, right: 4, left: -12, bottom: 0 }} barGap={trendDays === 30 ? 1 : 4} barCategoryGap={trendDays === 30 ? '18%' : '20%'}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e7ecf5" />
                  <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: '#667699' }} interval={trendDays === 30 ? 'preserveStartEnd' : 0} minTickGap={trendDays === 30 ? 18 : 0} />
                  <YAxis tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: '#667699' }} tickFormatter={(v: number) => (v >= 1_000_000 ? `${(v / 1_000_000).toFixed(1)}M` : v >= 1000 ? `${Math.round(v / 1000)}K` : String(v))} />
                  <Tooltip
                    cursor={{ fill: 'rgba(52,116,239,0.06)' }}
                    formatter={(value: any, name: any) => [formatUGX(Number(value)), name === 'sales' ? 'Sales' : 'Profit']}
                    labelFormatter={(_label: any, payload: any) => (payload?.[0]?.payload ? formatDate(payload[0].payload.date) : '')}
                    contentStyle={{ borderRadius: 12, border: '1px solid #e2e8f0', fontSize: 12, boxShadow: '0 12px 32px rgba(15,23,42,0.12)' }}
                  />
                  <Bar dataKey="sales" fill={BRAND_HEX} radius={trendDays === 7 ? [6, 6, 0, 0] : [2, 2, 0, 0]} maxBarSize={trendDays === 7 ? 34 : 9} name="sales" />
                  <Bar dataKey="profit" fill={PROFIT_HEX} radius={trendDays === 7 ? [6, 6, 0, 0] : [2, 2, 0, 0]} maxBarSize={trendDays === 7 ? 34 : 9} name="profit" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-4 text-xs text-ink-500">
            <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: BRAND_HEX }} /> Sales</span>
            <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: PROFIT_HEX }} /> Profit</span>
          </div>
        </Card>

        <Card>
          <CardHeader title="How customers paid this month" subtitle="Completed sales only. Credit is collected later and shown under debt." icon={<Banknote className="h-5 w-5" />} />
          {data.pie.length === 0 ? (
            <EmptyState icon={<Banknote className="h-6 w-6" />} title="No payments yet this month" description="Payment methods appear after your first completed sale this month." />
          ) : (
            <>
              <div className="h-[190px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={data.pie} dataKey="value" nameKey="name" innerRadius={52} outerRadius={82} paddingAngle={2} strokeWidth={0}>
                      {data.pie.map((_, i) => (
                        <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} />
                      ))}
                    </Pie>
                    <Tooltip formatter={(value: any) => formatUGX(Number(value))} contentStyle={{ borderRadius: 12, border: '1px solid #e2e8f0', fontSize: 12 }} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div className="mt-2 space-y-1.5">
                {data.pie.map((p, i) => {
                  const total = data.pie.reduce((s, x) => s + x.value, 0);
                  return (
                    <div key={p.name} className="flex items-center justify-between gap-2 text-xs">
                      <span className="inline-flex items-center gap-2 font-semibold text-ink-700">
                        <span className="h-2.5 w-2.5 rounded-full" style={{ background: PIE_COLORS[i % PIE_COLORS.length] }} />
                        {p.name}
                      </span>
                      <span className="tabular-nums text-ink-600">
                        {formatUGX(p.value)} <span className="text-ink-400">· {total ? Math.round((p.value / total) * 100) : 0}%</span>
                      </span>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </Card>
      </div>

      {/* Lists */}
      <div className="mt-5 grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2" padding={false}>
          <div className="p-5 pb-3">
            <CardHeader className="!mb-0" title="Recent sales" subtitle="Latest receipts from this device and the shop" action={<Link to="/sales" className="text-xs font-bold text-brand-700 hover:underline">View all</Link>} icon={<ReceiptText className="h-5 w-5" />} />
          </div>
          {data.recentSales.length === 0 ? (
            <EmptyState icon={<ReceiptText className="h-6 w-6" />} title="No sales yet" description="Start selling in the Point of Sale. Sales appear here immediately, even offline." action={hasPerm('sales.process') ? <Link to="/pos"><Button icon={<ShoppingBasket className="h-4 w-4" />}>Open Point of Sale</Button></Link> : undefined} />
          ) : (
            <div className="scroll-area overflow-x-auto">
              <table className="table-base min-w-[620px]">
                <thead>
                  <tr>
                    <th>Receipt</th>
                    <th>Customer</th>
                    <th>Cashier</th>
                    <th className="!text-right">Total</th>
                    <th>Status</th>
                    <th>Time</th>
                  </tr>
                </thead>
                <tbody>
                  {data.recentSales.map((s) => (
                    <tr key={s.id}>
                      <td className="font-bold text-ink-900">{s.receipt_no}</td>
                      <td>{s.customer_name || <span className="text-ink-400">Walk-in</span>}</td>
                      <td>{s.cashier_name || '—'}</td>
                      <td className="text-right font-bold tabular-nums">{formatUGX(s.total)}</td>
                      <td>
                        <Badge tone={s.status === 'completed' ? 'green' : s.status === 'pending_credit' ? 'amber' : 'red'}>{s.status === 'completed' ? 'Completed' : s.status === 'pending_credit' ? 'Awaiting owner' : s.status === 'rejected' ? 'Rejected' : 'Reversed'}</Badge>
                      </td>
                      <td className="whitespace-nowrap text-xs text-ink-500">{formatDate(s.sold_at, true)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card padding={false}>
          <div className="p-5 pb-2">
            <CardHeader className="!mb-0" title="Low stock" subtitle="Active products at or below their reorder level" action={<Link to="/inventory" className="text-xs font-bold text-brand-700 hover:underline">Inventory</Link>} icon={<AlertTriangle className="h-5 w-5" />} />
          </div>
          {data.lowStock.length === 0 ? (
            <EmptyState icon={<Package className="h-6 w-6" />} title="Stock levels are healthy" description="No active product is at or below its reorder level right now." />
          ) : (
            <div className="divide-y divide-ink-100 px-5 pb-2">
              {data.lowStock.slice(0, 7).map(({ product, qty, reorder }) => (
                <div key={product.id} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="min-w-0">
                    <p className="truncate text-[13px] font-bold text-ink-900">{product.name}</p>
                    <p className="text-[11px] text-ink-500">Reorder at {reorder} {product.unit || 'pcs'} · {product.sku || product.product_code || 'No code'}</p>
                  </div>
                  <span className={cx('shrink-0 rounded-full px-2.5 py-1 text-[11px] font-extrabold tabular-nums', qty <= 0 ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-800')}>
                    {qty} left
                  </span>
                </div>
              ))}
              {data.lowStock.length > 7 ? <p className="py-2 text-[11px] text-ink-500">+ {data.lowStock.length - 7} more product(s) need attention.</p> : null}
            </div>
          )}
        </Card>
      </div>

      <div className="mt-5 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Top products this month" subtitle="By sales value from completed sales" icon={<Boxes className="h-5 w-5" />} />
          {data.topProducts.length === 0 ? (
            <EmptyState icon={<Boxes className="h-6 w-6" />} title="No product sales this month yet" />
          ) : (
            <div className="space-y-3">
              {data.topProducts.map((p, i) => {
                const max = data.topProducts[0].revenue || 1;
                return (
                  <div key={`${p.name}-${i}`}>
                    <div className="flex items-center justify-between gap-3 text-sm">
                      <span className="truncate font-semibold text-ink-800">
                        <span className="mr-1.5 text-xs font-bold text-ink-400">{i + 1}.</span>
                        {p.name}
                      </span>
                      <span className="shrink-0 tabular-nums text-ink-600">{formatUGX(p.revenue)}</span>
                    </div>
                    <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-ink-100">
                      <div className="h-full rounded-full bg-brand-500" style={{ width: `${Math.max(4, Math.round((p.revenue / max) * 100))}%` }} />
                    </div>
                    <p className="mt-1 text-[11px] text-ink-500">{p.qty} unit(s) sold</p>
                  </div>
                );
              })}
            </div>
          )}
        </Card>

        <Card>
          <CardHeader
            title="Waiting for the owner"
            subtitle="Credit requests and cash reconciliations that need an owner decision"
            action={<Link to="/credit" className="text-xs font-bold text-brand-700 hover:underline">Open approvals</Link>}
            icon={<Clock3 className="h-5 w-5" />}
          />
          {data.pendingCredit.length + data.pendingOther.length === 0 ? (
            <EmptyState icon={<BadgeCheck className="h-6 w-6" />} title="Nothing is waiting for approval" description="New credit sales and cash session closings will appear here for the owner." />
          ) : (
            <div className="divide-y divide-ink-100">
              {data.pendingCredit.slice(0, 4).map((a) => {
                const d: any = a.details || {};
                return (
                  <div key={a.id} className="flex items-center justify-between gap-3 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-bold text-ink-900">Credit · {d.customer_name || 'Customer'}</p>
                      <p className="text-[11px] text-ink-500">
                        {d.receipt_no} · {a.requested_by_name} · {formatDate(a.requested_at, true)}
                      </p>
                    </div>
                    <div className="text-right">
                      <Money value={Number(d.credit_amount) || 0} className="text-sm font-bold text-amber-700" />
                      <p className="text-[10px] text-ink-400">credit requested</p>
                    </div>
                  </div>
                );
              })}
              {data.pendingOther.slice(0, 3).map((a) => {
                const d: any = a.details || {};
                return (
                  <div key={a.id} className="flex items-center justify-between gap-3 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-bold text-ink-900">Cash reconciliation · {a.requested_by_name}</p>
                      <p className="text-[11px] text-ink-500">{formatDate(a.requested_at, true)}</p>
                    </div>
                    <Badge tone={Number(d.variance) < 0 ? 'red' : Number(d.variance) > 0 ? 'amber' : 'green'}>
                      Variance {formatUGX(Number(d.variance) || 0)}
                    </Badge>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      </div>

      <p className="mt-6 text-center text-[11px] text-ink-400">
        Local figures are calculated on this device from synced and offline records{data.cachedAt ? ` · last full sync ${formatDate(data.cachedAt, true)}` : ''}. Reports use Uganda time (UTC+3) when generated on the server.
      </p>
    </div>
  );
}
