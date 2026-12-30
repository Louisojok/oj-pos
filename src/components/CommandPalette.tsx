import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowDown, ArrowUp, CornerDownLeft, Package, ReceiptText, RefreshCw, Search, Users, type LucideIcon } from 'lucide-react';
import { formatUGX } from '../../shared/calc';
import { hasAnyPermission, useAuth } from '../lib/auth';
import { NAV_ITEMS } from '../lib/navigation';
import { useSnapshot } from '../lib/db';
import { useSync } from '../lib/syncContext';
import { useToast } from './toast';
import { cx } from './ui';

interface PaletteItem {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon: LucideIcon;
  run: () => void;
}

export default function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { user } = useAuth();
  const { snapshot } = useSnapshot();
  const { syncNow, syncing } = useSync();
  const navigate = useNavigate();
  const toast = useToast();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActive(0);
      const t = window.setTimeout(() => inputRef.current?.focus(), 30);
      return () => window.clearTimeout(t);
    }
  }, [open]);

  // Escape closes the palette even after focus moves to a result button.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const items = useMemo<PaletteItem[]>(() => {
    const q = query.trim().toLowerCase();
    const terms = q.split(/\s+/).filter(Boolean);
    const matches = (...parts: Array<string | null | undefined>) => {
      if (terms.length === 0) return true;
      const hay = parts.filter(Boolean).join(' ').toLowerCase();
      return terms.every((t) => hay.includes(t));
    };
    const go = (to: string) => () => {
      onClose();
      navigate(to);
    };
    const out: PaletteItem[] = [];

    const pages = NAV_ITEMS.filter(
      (p) => (!p.perm?.length || hasAnyPermission(user, p.perm)) && matches(p.label, p.keywords)
    ).slice(0, terms.length === 0 ? 7 : 6);
    for (const p of pages) out.push({ id: `page-${p.to}`, group: 'Pages', label: p.label, icon: p.icon, run: go(p.to) });

    if (matches('Sync now', 'Send waiting changes and pull the latest shop data', 'offline pending')) {
      out.push({
        id: 'act-sync',
        group: 'Actions',
        label: syncing ? 'Syncing…' : 'Sync now',
        hint: 'Send waiting changes and pull the latest shop data',
        icon: RefreshCw,
        run: () => {
          onClose();
          void syncNow();
          toast.info('Sync started. The status pill in the top bar shows the result.');
        }
      });
    }

    if (snapshot && terms.length > 0) {
      const products = snapshot.products
        .filter((p) => p.status === 'active' && matches(p.name, p.sku, p.barcode, p.product_code, p.brand, p.model))
        .slice(0, 5);
      for (const p of products) {
        const qty = Number(snapshot.inventory.find((i) => i.product_id === p.id)?.quantity ?? p.quantity ?? 0);
        out.push({
          id: `product-${p.id}`,
          group: 'Products',
          label: p.name,
          hint: `${formatUGX(p.selling_price)} · ${qty} in stock${p.sku ? ` · ${p.sku}` : ''}`,
          icon: Package,
          run: go(`/products?q=${encodeURIComponent(p.name)}`)
        });
      }
      const customers = snapshot.customers.filter((c) => matches(c.name, c.phone, c.email)).slice(0, 5);
      for (const c of customers) {
        out.push({
          id: `customer-${c.id}`,
          group: 'Customers',
          label: c.name,
          hint: `${c.phone ? `${c.phone} · ` : ''}Owes ${formatUGX(c.outstanding_balance)}`,
          icon: Users,
          run: go(`/customers?q=${encodeURIComponent(c.name)}`)
        });
      }
      const sales = snapshot.sales
        .filter((s) => matches(s.receipt_no, s.customer_name, s.cashier_name))
        .sort((a, b) => new Date(b.sold_at).getTime() - new Date(a.sold_at).getTime())
        .slice(0, 5);
      for (const s of sales) {
        const statusLabel = s.status === 'completed' ? 'Completed' : s.status === 'pending_credit' ? 'Awaiting owner' : s.status === 'reversed' ? 'Refunded' : 'Rejected';
        out.push({
          id: `sale-${s.id}`,
          group: 'Receipts',
          label: s.receipt_no,
          hint: `${s.customer_name || 'Walk-in'} · ${formatUGX(s.total)} · ${statusLabel}`,
          icon: ReceiptText,
          run: go(`/sales?q=${encodeURIComponent(s.receipt_no)}`)
        });
      }
    }
    return out;
  }, [query, snapshot, user, syncing, navigate, onClose, toast, syncNow]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${active}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  if (!open) return null;

  const onInputKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((v) => (items.length ? (v + 1) % items.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((v) => (items.length ? (v - 1 + items.length) % items.length : 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      items[active]?.run();
    }
  };

  let lastGroup = '';
  return (
    <div className="fixed inset-0 z-[70] flex items-start justify-center px-4 pt-[10vh]" role="dialog" aria-modal="true" aria-label="Search and jump to a page">
      <div className="absolute inset-0 bg-ink-900/50 backdrop-blur-sm animate-fade-in" onClick={onClose} />
      <div className="relative w-full max-w-xl overflow-hidden rounded-2xl border border-ink-100 bg-white shadow-pop animate-slide-up">
        <div className="flex items-center gap-3 border-b border-ink-100 px-4">
          <Search className="h-5 w-5 shrink-0 text-ink-400" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onInputKeyDown}
            placeholder="Search products, customers, receipts or pages…"
            className="h-14 flex-1 bg-transparent text-[15px] text-ink-900 outline-none placeholder:text-ink-400"
            aria-label="Search"
            autoComplete="off"
          />
          <kbd className="hidden rounded-md border border-ink-200 bg-ink-50 px-1.5 py-0.5 text-[10px] font-bold text-ink-500 sm:block">Esc</kbd>
        </div>
        <div ref={listRef} className="scroll-area max-h-[60vh] overflow-y-auto p-2">
          {items.length === 0 ? (
            <div className="px-4 py-10 text-center">
              <p className="text-sm font-bold text-ink-700">No matches for “{query.trim()}”</p>
              <p className="mt-1 text-xs text-ink-500">Try a product name, SKU, customer, receipt number or page name.</p>
            </div>
          ) : (
            items.map((item, idx) => {
              const Icon = item.icon;
              const showGroup = item.group !== lastGroup;
              lastGroup = item.group;
              return (
                <div key={item.id}>
                  {showGroup ? <p className="px-3 pb-1 pt-2.5 text-[10px] font-bold uppercase tracking-[0.14em] text-ink-400">{item.group}</p> : null}
                  <button
                    type="button"
                    data-idx={idx}
                    onMouseEnter={() => setActive(idx)}
                    onClick={item.run}
                    className={cx('flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition', idx === active ? 'bg-brand-50 text-ink-900' : 'text-ink-700 hover:bg-ink-50')}
                  >
                    <span className={cx('flex h-8 w-8 shrink-0 items-center justify-center rounded-lg', idx === active ? 'bg-brand-600 text-white' : 'bg-ink-100 text-ink-500')}>
                      <Icon className="h-4 w-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-bold">{item.label}</span>
                      {item.hint ? <span className="block truncate text-[11px] text-ink-500">{item.hint}</span> : null}
                    </span>
                    {idx === active ? <CornerDownLeft className="h-4 w-4 shrink-0 text-brand-600" /> : null}
                  </button>
                </div>
              );
            })
          )}
        </div>
        <div className="flex items-center gap-4 border-t border-ink-100 bg-ink-50/70 px-4 py-2.5 text-[11px] text-ink-500">
          <span className="inline-flex items-center gap-1"><ArrowUp className="h-3 w-3" /><ArrowDown className="h-3 w-3" /> Move</span>
          <span className="inline-flex items-center gap-1"><CornerDownLeft className="h-3 w-3" /> Open</span>
          <span className="ml-auto hidden sm:inline">Works offline with the data on this device</span>
        </div>
      </div>
    </div>
  );
}
