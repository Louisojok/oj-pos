import { useMemo, useState } from 'react';
import { AlertTriangle, ArrowDownUp, Boxes, ClipboardCheck, History, Package, Search, Warehouse } from 'lucide-react';
import { MOVEMENT_TYPE_LABELS, formatDate, formatUGX, round2 } from '../../shared/calc';
import type { Product } from '../../shared/types';
import { useAuth } from '../lib/auth';
import { inventoryFor, useSnapshot } from '../lib/db';
import { adjustStockAction, stocktakeAction } from '../lib/actions';
import { useToast } from '../components/toast';
import { Alert, Badge, Button, Card, EmptyState, Input, Modal, PageHeader, SearchInput, Select, StatCard, Tabs, Textarea, cx } from '../components/ui';

type TabKey = 'levels' | 'movements';

export default function InventoryPage() {
  const { snapshot } = useSnapshot();
  const { hasPerm } = useAuth();
  const toast = useToast();
  const canManage = hasPerm('inventory.manage');

  const [tab, setTab] = useState<TabKey>('levels');
  const [search, setSearch] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [stockFilter, setStockFilter] = useState<'all' | 'low' | 'out' | 'healthy'>('all');
  const [moveSearch, setMoveSearch] = useState('');
  const [moveType, setMoveType] = useState('');

  const [adjustProduct, setAdjustProduct] = useState<Product | null>(null);
  const [adjType, setAdjType] = useState<'adjustment' | 'damage' | 'customer_return'>('adjustment');
  const [adjQty, setAdjQty] = useState('');
  const [adjNotes, setAdjNotes] = useState('');
  const [adjError, setAdjError] = useState<string | null>(null);
  const [adjSaving, setAdjSaving] = useState(false);

  const [countProduct, setCountProduct] = useState<Product | null>(null);
  const [counted, setCounted] = useState('');
  const [countNotes, setCountNotes] = useState('');
  const [countError, setCountError] = useState<string | null>(null);
  const [countSaving, setCountSaving] = useState(false);

  const catMap = useMemo(() => new Map((snapshot?.categories ?? []).map((c) => [c.id, c.name])), [snapshot]);
  const prodMap = useMemo(() => new Map((snapshot?.products ?? []).map((p) => [p.id, p.name])), [snapshot]);
  const cats = useMemo(() => (snapshot?.categories ?? []).filter((c) => c.is_active).sort((a, b) => a.name.localeCompare(b.name)), [snapshot]);
  const lowDefault = Number(snapshot?.settings.low_stock_threshold) || 5;

  const rows = useMemo(() => {
    if (!snapshot) return [];
    const terms = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return snapshot.products
      .map((p) => {
        const inv = inventoryFor(snapshot, p.id);
        const qty = Number(inv?.quantity ?? p.quantity ?? 0);
        const avgCost = Number(inv?.avg_cost ?? p.avg_cost ?? p.purchase_price ?? 0);
        const reorder = Number(p.min_stock_level) > 0 ? Number(p.min_stock_level) : lowDefault;
        return { product: p, qty, avgCost, reorder, value: round2(Math.max(0, qty) * avgCost) };
      })
      .filter((r) => terms.length === 0 || [r.product.name, r.product.sku, r.product.barcode, r.product.brand].filter(Boolean).join(' ').toLowerCase().split(/\s+/).every((t) => [r.product.name, r.product.sku, r.product.barcode, r.product.brand, catMap.get(r.product.category_id ?? '')].filter(Boolean).join(' ').toLowerCase().includes(t)))
      .filter((r) => !categoryId || r.product.category_id === categoryId)
      .filter((r) => {
        if (stockFilter === 'low') return r.qty <= r.reorder && r.qty > 0;
        if (stockFilter === 'out') return r.qty <= 0;
        if (stockFilter === 'healthy') return r.qty > r.reorder;
        return true;
      })
      .sort((a, b) => Number(a.qty <= a.reorder) - Number(b.qty <= b.reorder) || a.product.name.localeCompare(b.product.name));
  }, [snapshot, search, categoryId, stockFilter, catMap, lowDefault]);

  const activeRows = useMemo(() => rows.filter((r) => r.product.status === 'active'), [rows]);

  const stats = useMemo(() => {
    const all = snapshot?.products.filter((p) => p.status === 'active') ?? [];
    const list = all.map((p) => {
      const inv = snapshot ? inventoryFor(snapshot, p.id) : undefined;
      const qty = Number(inv?.quantity ?? p.quantity ?? 0);
      const avgCost = Number(inv?.avg_cost ?? p.avg_cost ?? p.purchase_price ?? 0);
      const reorder = Number(p.min_stock_level) > 0 ? Number(p.min_stock_level) : lowDefault;
      return { qty, avgCost, reorder };
    });
    return {
      value: round2(list.reduce((s, r) => s + Math.max(0, r.qty) * r.avgCost, 0)),
      units: round2(list.reduce((s, r) => s + Math.max(0, r.qty), 0)),
      low: list.filter((r) => r.qty <= r.reorder && r.qty > 0).length,
      out: list.filter((r) => r.qty <= 0).length
    };
  }, [snapshot, lowDefault]);

  const movements = useMemo(() => {
    if (!snapshot) return [];
    const terms = moveSearch.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return [...snapshot.stock_movements]
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
      .filter((m) => !moveType || m.type === moveType)
      .filter((m) => {
        if (terms.length === 0) return true;
        const hay = [prodMap.get(m.product_id), m.notes, m.reference_type, MOVEMENT_TYPE_LABELS[m.type]].filter(Boolean).join(' ').toLowerCase();
        return terms.every((t) => hay.includes(t));
      });
  }, [snapshot, moveType, moveSearch, prodMap]);

  const openAdjust = (p: Product, type: 'adjustment' | 'damage' | 'customer_return' = 'adjustment') => {
    setAdjustProduct(p);
    setAdjType(type);
    setAdjQty('');
    setAdjNotes('');
    setAdjError(null);
  };

  const saveAdjust = async () => {
    if (!adjustProduct) return;
    setAdjError(null);
    const qty = Number(adjQty);
    if (!adjQty.trim() || !Number.isFinite(qty) || qty === 0) return setAdjError('Enter a quantity change that is not zero. Use a positive number to add stock or a negative number to remove stock.');
    if (adjType === 'damage' && qty > 0) return setAdjError('Damaged goods must reduce stock. Enter a negative quantity.');
    if (adjType === 'customer_return' && qty < 0) return setAdjError('A customer return adds stock back. Enter a positive quantity.');
    if (Math.abs(qty) < 0.001) return setAdjError('Quantity change is too small.');
    setAdjSaving(true);
    try {
      await adjustStockAction(adjustProduct, round2(qty), adjType, adjNotes);
      toast.success(`${adjustProduct.name}: stock ${qty > 0 ? 'increased' : 'reduced'} by ${Math.abs(qty)} ${adjustProduct.unit || 'unit(s)'}.`);
      setAdjustProduct(null);
    } catch (err: any) {
      setAdjError(err?.message || 'Could not adjust stock.');
    } finally {
      setAdjSaving(false);
    }
  };

  const openCount = (p: Product) => {
    setCountProduct(p);
    setCounted('');
    setCountNotes('');
    setCountError(null);
  };

  const saveCount = async () => {
    if (!countProduct || !snapshot) return;
    setCountError(null);
    if (counted.trim() === '' || !Number.isFinite(Number(counted)) || Number(counted) < 0) return setCountError('Enter the physical count. It must be zero or more.');
    setCountSaving(true);
    try {
      const changed = await stocktakeAction(countProduct, Number(counted), countNotes);
      if (changed) toast.success(`Stocktake saved for ${countProduct.name}. The difference was recorded as a stocktake movement.`);
      else toast.info(`${countProduct.name} already matched the counted quantity. No adjustment was needed.`);
      setCountProduct(null);
    } catch (err: any) {
      setCountError(err?.message || 'Could not save the stocktake.');
    } finally {
      setCountSaving(false);
    }
  };

  if (!snapshot) return null;
  const currentQty = adjustProduct ? Number(inventoryFor(snapshot, adjustProduct.id)?.quantity ?? adjustProduct.quantity ?? 0) : 0;
  const countedNow = countProduct ? Number(inventoryFor(snapshot, countProduct.id)?.quantity ?? countProduct.quantity ?? 0) : 0;
  const countDiff = Number.isFinite(Number(counted)) && counted.trim() !== '' ? round2(Number(counted) - countedNow) : 0;

  return (
    <div>
      <PageHeader title="Inventory & Stock Control" subtitle="Live stock balances, average cost, stock value and the full movement history. Adjustments and stocktakes work offline and sync automatically." />

      <div className="mb-5 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard title="Stock value at cost" value={formatUGX(stats.value)} subtitle="Active products · quantity × average cost" icon={<Warehouse className="h-5 w-5" />} tone="brand" />
        <StatCard title="Units in stock" value={stats.units.toLocaleString('en-UG')} subtitle={`${snapshot.products.length} product(s) in catalogue`} icon={<Boxes className="h-5 w-5" />} tone="blue" />
        <StatCard title="Low stock" value={String(stats.low)} subtitle="At or below reorder level" icon={<AlertTriangle className="h-5 w-5" />} tone="amber" />
        <StatCard title="Out of stock" value={String(stats.out)} subtitle="Zero or negative balance" icon={<AlertTriangle className="h-5 w-5" />} tone="red" />
      </div>

      {!snapshot.settings.allow_negative_stock ? null : (
        <div className="mb-4">
          <Alert tone="warning">“Allow negative stock” is turned on in Settings. Products can be sold below zero stock; fix balances with a stocktake or adjustment.</Alert>
        </div>
      )}

      <Card padding={false} className="overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-ink-100 p-4">
          <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
            <Tabs
              value={tab}
              onChange={setTab}
              tabs={[
                { value: 'levels', label: 'Stock levels', count: snapshot.products.length },
                { value: 'movements', label: 'Stock movements', count: snapshot.stock_movements.length }
              ]}
            />
            {tab === 'levels' ? (
              <div className="flex flex-wrap items-center gap-2">
                <SearchInput value={search} onChange={setSearch} placeholder="Product, SKU, barcode…" className="w-full sm:w-64" />
                <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} className="w-[170px]" aria-label="Filter by category">
                  <option value="">All categories</option>
                  {cats.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
                <Select value={stockFilter} onChange={(e) => setStockFilter(e.target.value as any)} className="w-[160px]" aria-label="Filter by stock health">
                  <option value="all">All stock levels</option>
                  <option value="low">Low stock only</option>
                  <option value="out">Out of stock only</option>
                  <option value="healthy">Healthy stock</option>
                </Select>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <SearchInput value={moveSearch} onChange={setMoveSearch} placeholder="Product, note, reference…" className="w-full sm:w-64" />
                <Select value={moveType} onChange={(e) => setMoveType(e.target.value)} className="w-[190px]" aria-label="Filter by movement type">
                  <option value="">All movement types</option>
                  {Object.entries(MOVEMENT_TYPE_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </Select>
              </div>
            )}
          </div>
        </div>

        {tab === 'levels' ? (
          rows.length === 0 ? (
            <EmptyState icon={<Package className="h-6 w-6" />} title={snapshot.products.length === 0 ? 'No products to show' : 'No products match these filters'} description={snapshot.products.length === 0 ? 'Add products in the Products page or import them from Excel.' : 'Try a different search, category or stock filter.'} />
          ) : (
            <>
              <div className="scroll-area overflow-x-auto">
                <table className="table-base min-w-[980px]">
                  <thead>
                    <tr>
                      <th>Product</th>
                      <th>Category</th>
                      <th className="!text-right">In stock</th>
                      <th className="!text-right">Reorder at</th>
                      <th className="!text-right">Avg cost</th>
                      <th className="!text-right">Stock value</th>
                      <th>Health</th>
                      {canManage ? <th className="!text-right">Actions</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(({ product: p, qty, avgCost, reorder, value }) => {
                      const out = qty <= 0;
                      const low = !out && qty <= reorder;
                      return (
                        <tr key={p.id} className={cx(p.status === 'archived' && 'opacity-60')}>
                          <td>
                            <div className="flex items-center gap-3">
                              <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-ink-100">
                                {p.image_url ? <img src={p.image_url} alt="" className="h-full w-full object-cover" /> : <Package className="h-4 w-4 text-ink-400" />}
                              </div>
                              <div className="min-w-0">
                                <p className="font-bold text-ink-900">{p.name}</p>
                                <p className="text-[11px] text-ink-500">{[p.sku, p.unit].filter(Boolean).join(' · ')}{p.status === 'archived' ? ' · Archived' : ''}</p>
                              </div>
                            </div>
                          </td>
                          <td>{p.category_id ? catMap.get(p.category_id) ?? '—' : <span className="text-ink-400">Uncategorised</span>}</td>
                          <td className="text-right font-extrabold tabular-nums text-ink-900">{qty}</td>
                          <td className="text-right tabular-nums text-ink-500">{reorder}</td>
                          <td className="text-right tabular-nums">{formatUGX(avgCost)}</td>
                          <td className="text-right font-semibold tabular-nums">{formatUGX(value)}</td>
                          <td>
                            <Badge tone={out ? 'red' : low ? 'amber' : 'green'}>{out ? 'Out of stock' : low ? 'Low stock' : 'Healthy'}</Badge>
                          </td>
                          {canManage ? (
                            <td className="text-right">
                              <div className="inline-flex gap-1.5">
                                <Button size="sm" variant="outline" onClick={() => openAdjust(p)} icon={<ArrowDownUp className="h-3.5 w-3.5" />}>
                                  Adjust
                                </Button>
                                <Button size="sm" variant="ghost" onClick={() => openCount(p)} icon={<ClipboardCheck className="h-3.5 w-3.5" />}>
                                  Stocktake
                                </Button>
                              </div>
                            </td>
                          ) : null}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="border-t border-ink-100 bg-ink-50/60 px-4 py-3 text-xs text-ink-500">
                Showing {rows.length} product(s). {activeRows.length} active product(s) in the current filter. Average cost is recalculated automatically when purchases are received.
              </div>
            </>
          )
        ) : movements.length === 0 ? (
          <EmptyState icon={<History className="h-6 w-6" />} title={snapshot.stock_movements.length === 0 ? 'No stock movements yet' : 'No movements match these filters'} description="Stock movements are created when you open stock, sell, receive purchases, adjust, record damage, take a stocktake or return goods." />
        ) : (
          <>
            <div className="scroll-area overflow-x-auto">
              <table className="table-base min-w-[960px]">
                <thead>
                  <tr>
                    <th>Date &amp; time</th>
                    <th>Product</th>
                    <th>Type</th>
                    <th className="!text-right">Quantity</th>
                    <th className="!text-right">Unit cost</th>
                    <th>Reference</th>
                    <th>Notes</th>
                    <th>Recorded by</th>
                  </tr>
                </thead>
                <tbody>
                  {movements.slice(0, 400).map((m) => (
                    <tr key={m.id}>
                      <td className="whitespace-nowrap text-xs text-ink-500">{formatDate(m.created_at, true)}</td>
                      <td className="font-semibold text-ink-900">{prodMap.get(m.product_id) || snapshot.products.find((p) => p.id === m.product_id)?.name || 'Unknown product'}</td>
                      <td>
                        <Badge tone={m.type === 'sale' || m.type === 'damage' || m.type === 'purchase_return' || m.quantity < 0 ? 'red' : m.type === 'purchase' || m.type === 'opening' || m.type === 'customer_return' ? 'green' : 'blue'}>{MOVEMENT_TYPE_LABELS[m.type] ?? m.type}</Badge>
                      </td>
                      <td className={cx('text-right font-extrabold tabular-nums', m.quantity > 0 ? 'text-mint-700' : 'text-red-600')}>
                        {m.quantity > 0 ? '+' : ''}
                        {m.quantity}
                      </td>
                      <td className="text-right tabular-nums">{Number(m.unit_cost) > 0 ? formatUGX(m.unit_cost) : '—'}</td>
                      <td className="text-xs text-ink-500">{m.reference_type ? `${m.reference_type.replace(/_/g, ' ')}${m.reference_id ? ` · ${m.reference_id.slice(0, 8)}…` : ''}` : '—'}</td>
                      <td className="max-w-[220px] truncate text-xs text-ink-600" title={m.notes ?? ''}>{m.notes || '—'}</td>
                      <td className="text-xs text-ink-600">{snapshot.users.find((u) => u.id === m.user_id)?.name || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="border-t border-ink-100 bg-ink-50/60 px-4 py-3 text-xs text-ink-500">
              Showing {Math.min(movements.length, 400)} of {movements.length} movement(s), newest first. Older movements are available through reports and backups.
            </div>
          </>
        )}
      </Card>

      {/* Adjust stock modal */}
      <Modal
        open={!!adjustProduct}
        onClose={() => setAdjustProduct(null)}
        title="Adjust stock"
        subtitle={adjustProduct ? `${adjustProduct.name} · current stock ${currentQty} ${adjustProduct.unit || ''}` : ''}
        size="md"
        closeOnBackdrop={false}
        footer={
          <>
            <Button variant="outline" onClick={() => setAdjustProduct(null)} disabled={adjSaving}>
              Cancel
            </Button>
            <Button onClick={() => void saveAdjust()} loading={adjSaving} icon={<ArrowDownUp className="h-4 w-4" />}>
              Save stock adjustment
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {adjError ? <Alert tone="error">{adjError}</Alert> : null}
          <div>
            <span className="label">Reason</span>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { value: 'adjustment', label: 'Correction / other' },
                  { value: 'damage', label: 'Damaged / lost' },
                  { value: 'customer_return', label: 'Customer return' }
                ] as const
              ).map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setAdjType(opt.value)}
                  className={cx('rounded-xl border px-2 py-2.5 text-xs font-bold transition', adjType === opt.value ? 'border-brand-500 bg-brand-50 text-brand-800' : 'border-ink-200 bg-white text-ink-600 hover:border-ink-300')}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
          <Input
            label="Quantity change"
            type="number"
            step="1"
            placeholder={adjType === 'damage' ? 'e.g. -2 (removes 2 from stock)' : adjType === 'customer_return' ? 'e.g. 1 (adds 1 back to stock)' : 'Positive adds stock, negative removes (e.g. -3)'}
            value={adjQty}
            onChange={(e) => setAdjQty(e.target.value)}
            hint={adjType === 'adjustment' ? 'Use this for recount corrections, stock found, or stock written off. Every change is recorded in the audit log and stock movements.' : undefined}
            autoFocus
          />
          {adjQty.trim() !== '' && Number.isFinite(Number(adjQty)) ? (
            <p className="rounded-xl bg-ink-50 px-3.5 py-2.5 text-xs text-ink-600">
              New stock level will be <strong className="text-ink-900">{round2(currentQty + Number(adjQty))} {adjustProduct?.unit || 'unit(s)'}</strong>
              {round2(currentQty + Number(adjQty)) < 0 ? <span className="font-bold text-red-600"> — below zero. Check the quantity.</span> : null}
            </p>
          ) : null}
          <Textarea label="Notes / reason details" value={adjNotes} onChange={(e) => setAdjNotes(e.target.value)} placeholder="Explain why the stock is changing. This helps during audit." />
        </div>
      </Modal>

      {/* Stocktake modal */}
      <Modal
        open={!!countProduct}
        onClose={() => setCountProduct(null)}
        title="Stocktake"
        subtitle={countProduct ? `${countProduct.name} · system stock ${countedNow} ${countProduct.unit || ''}` : ''}
        size="md"
        closeOnBackdrop={false}
        footer={
          <>
            <Button variant="outline" onClick={() => setCountProduct(null)} disabled={countSaving}>
              Cancel
            </Button>
            <Button onClick={() => void saveCount()} loading={countSaving} icon={<ClipboardCheck className="h-4 w-4" />}>
              Save stocktake
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {countError ? <Alert tone="error">{countError}</Alert> : null}
          <Input label="Physical count (quantity actually on the shelf)" type="number" inputMode="decimal" min={0} step="1" placeholder={`System says ${countedNow}`} value={counted} onChange={(e) => setCounted(e.target.value)} autoFocus required />
          {counted.trim() !== '' && Number.isFinite(Number(counted)) && Number(counted) >= 0 ? (
            <div className={cx('rounded-xl px-3.5 py-3 text-sm font-semibold', countDiff === 0 ? 'bg-mint-50 text-mint-800' : countDiff < 0 ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-900')}>
              {countDiff === 0 ? 'The count matches the system. No adjustment needed.' : countDiff < 0 ? `Shortage: ${Math.abs(countDiff)} ${countProduct?.unit || 'unit(s)'} missing. Stock will be reduced.` : `Surplus: ${countDiff} ${countProduct?.unit || 'unit(s)'} extra. Stock will be increased.`}
            </div>
          ) : null}
          <Textarea label="Notes (optional)" value={countNotes} onChange={(e) => setCountNotes(e.target.value)} placeholder="e.g. End of month count with manager" />
          <p className="text-xs leading-relaxed text-ink-500">A stocktake sets the stock to the physical count and records the difference as a “Stocktake” movement, with average cost unchanged. It works offline and syncs automatically.</p>
        </div>
      </Modal>
    </div>
  );
}
