import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  Banknote,
  BadgeCheck,
  Camera,
  CheckCircle2,
  Landmark,
  Minus,
  Package,
  Pause,
  Play,
  Plus,
  ReceiptText,
  ScanBarcode,
  ShieldAlert,
  ShoppingCart,
  Smartphone,
  Trash2,
  UserPlus,
  Wallet
} from 'lucide-react';
import {
  PAYMENT_METHOD_LABELS,
  calculateTotals,
  enabledPaymentMethods,
  formatDate,
  formatUGX,
  round2,
  startOfDayInput,
  taxSettingsFromApp,
  toDateInput
} from '../../shared/calc';
import type { PaymentMethod, Product, Sale } from '../../shared/types';
import { useAuth } from '../lib/auth';
import { inventoryFor, openSessionFor, useSnapshot } from '../lib/db';
import {
  completeSaleAction,
  createCustomerAction,
  openCashSessionAction,
  requestCreditSaleAction,
  type PaymentInput
} from '../lib/actions';
import { useToast } from '../components/toast';
import ReceiptModal from '../components/ReceiptModal';
import { Alert, Badge, Button, Card, Input, Modal, Select, cx } from '../components/ui';

interface CartLine {
  product_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  price_override: boolean;
}

interface TenderRow {
  key: string;
  method: PaymentMethod;
  amount: string;
  reference: string;
  /** When true the row automatically takes the unpaid remainder of the total. */
  auto: boolean;
}

interface HeldSale {
  id: string;
  heldAt: string;
  label: string;
  cart: CartLine[];
  customerId: string;
  mode: 'paid' | 'credit';
  discount: string;
  notes: string;
  dueDate: string;
  creditPaid: string;
  creditMethod: PaymentMethod;
}

// Held sales are a device convenience, not a business record. They stay in this browser only.
const heldKey = (userId: string) => `oj_pos_held_v1_${userId}`;
function isHeldSale(value: any): value is HeldSale {
  return (
    !!value &&
    typeof value.id === 'string' &&
    typeof value.label === 'string' &&
    Array.isArray(value.cart) &&
    value.cart.every((l: any) => l && typeof l.product_id === 'string' && typeof l.name === 'string')
  );
}
function readHeld(userId: string): HeldSale[] {
  try {
    const raw = localStorage.getItem(heldKey(userId));
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter(isHeldSale).slice(0, 12) : [];
  } catch {
    return [];
  }
}
function writeHeld(userId: string, list: HeldSale[]): void {
  try {
    localStorage.setItem(heldKey(userId), JSON.stringify(list));
  } catch {
    /* storage is full or blocked; the cart stays in memory */
  }
}

const methodIcon = (m: string, cls = 'h-4 w-4') => (m === 'cash' ? <Banknote className={cls} /> : m === 'mobile_money' ? <Smartphone className={cls} /> : <Landmark className={cls} />);

function CameraScannerModal({ open, onClose, onDetect }: { open: boolean; onClose: () => void; onDetect: (code: string) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let stream: MediaStream | null = null;
    let raf = 0;
    let cancelled = false;
    let done = false;
    setError(null);
    (async () => {
      try {
        const BD: any = (window as any).BarcodeDetector;
        if (!BD || !navigator.mediaDevices?.getUserMedia) {
          setError('This browser cannot scan barcodes with the camera. Use a USB barcode scanner or type the code in the scan box.');
          return;
        }
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => undefined);
        }
        let detector: any;
        try {
          detector = new BD({ formats: ['ean_13', 'ean_8', 'code_128', 'code_39', 'upc_a', 'upc_e', 'qr_code', 'itf'] });
        } catch {
          detector = new BD();
        }
        const tick = async () => {
          if (cancelled || done) return;
          try {
            const v = videoRef.current;
            if (v && v.readyState >= 2) {
              const codes = await detector.detect(v);
              const raw = codes?.[0]?.rawValue;
              if (raw) {
                done = true;
                onDetect(String(raw));
                return;
              }
            }
          } catch {
            /* keep trying */
          }
          raf = requestAnimationFrame(() => void tick());
        };
        void tick();
      } catch (err: any) {
        setError(err?.name === 'NotAllowedError' ? 'Camera permission was refused. Allow camera access in the browser, or use a USB scanner.' : err?.message || 'No camera was found on this device.');
      }
    })();
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [open, onDetect]);

  return (
    <Modal open={open} onClose={onClose} title="Scan with camera" subtitle="Point the rear camera at the barcode. Keep the code inside the frame." size="md">
      {error ? (
        <Alert tone="warning">{error}</Alert>
      ) : (
        <div className="overflow-hidden rounded-2xl bg-ink-900">
          <video ref={videoRef} className="aspect-video w-full object-cover" muted playsInline />
        </div>
      )}
      <p className="mt-3 text-center text-xs text-ink-500">Scanning works on Android Chrome and some desktop browsers. A USB keyboard-wedge scanner works everywhere — just click the scan box and scan.</p>
    </Modal>
  );
}

export default function PosPage() {
  const { snapshot } = useSnapshot();
  const { user, hasPerm, online } = useAuth();
  const toast = useToast();

  const [search, setSearch] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [customerId, setCustomerId] = useState('');
  const [mode, setMode] = useState<'paid' | 'credit'>('paid');
  const [discountInput, setDiscountInput] = useState('');
  const [notes, setNotes] = useState('');
  const [tenders, setTenders] = useState<TenderRow[]>([{ key: 'first', method: 'cash', amount: '', reference: '', auto: true }]);
  const [creditPaid, setCreditPaid] = useState('');
  const [creditMethod, setCreditMethod] = useState<PaymentMethod>('cash');
  const [creditRef, setCreditRef] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [receiptSale, setReceiptSale] = useState<Sale | null>(null);
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [newCustomerOpen, setNewCustomerOpen] = useState(false);
  const [ncName, setNcName] = useState('');
  const [ncPhone, setNcPhone] = useState('');
  const [ncLimit, setNcLimit] = useState('');
  const [ncError, setNcError] = useState<string | null>(null);
  const [opening, setOpening] = useState('');
  const [openingNotes, setOpeningNotes] = useState('');
  const [openingBusy, setOpeningBusy] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [held, setHeld] = useState<HeldSale[]>([]);
  const [holdOpen, setHoldOpen] = useState(false);
  const [holdLabel, setHoldLabel] = useState('');
  const scanRef = useRef<HTMLInputElement>(null);
  const cartRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const submitRef = useRef<() => void>(() => {});

  // Each employee sees only their own held sales on this device.
  useEffect(() => {
    setHeld(user?.id ? readHeld(user.id) : []);
  }, [user?.id]);

  const canDiscount = hasPerm('sales.discount');
  const canOverride = hasPerm('sales.price_override');
  const canCreditRequest = hasPerm('credit.request');
  const canManageCustomers = hasPerm('customers.manage');
  const canSetCreditLimit = hasPerm('credit.approve');

  const categories = useMemo(() => snapshot?.categories.filter((c) => c.is_active).sort((a, b) => a.name.localeCompare(b.name)) ?? [], [snapshot]);
  const catName = useMemo(() => new Map((snapshot?.categories ?? []).map((c) => [c.id, c.name])), [snapshot]);

  const activeProducts = useMemo<Array<{ p: Product; qty: number }>>(() => {
    if (!snapshot) return [];
    const terms = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return snapshot.products
      .filter((p) => p.status === 'active')
      .map((p) => ({ p, qty: Number(inventoryFor(snapshot, p.id)?.quantity ?? p.quantity ?? 0) }))
      .filter(({ p }) => (categoryId ? p.category_id === categoryId : true))
      .filter(({ p }) => {
        if (terms.length === 0) return true;
        const hay = [p.name, p.sku, p.barcode, p.product_code, p.brand, p.model, p.category_id ? catName.get(p.category_id) : ''].filter(Boolean).join(' ').toLowerCase();
        return terms.every((t) => hay.includes(t));
      })
      .sort((a, b) => a.p.name.localeCompare(b.p.name));
  }, [snapshot, search, categoryId, catName]);

  // Group-level stock lookup for the cart badges.
  const stockOf = useCallback(
    (productId: string): number => {
      if (!snapshot) return 0;
      const p = snapshot.products.find((x) => x.id === productId);
      return Number(inventoryFor(snapshot, productId)?.quantity ?? p?.quantity ?? 0);
    },
    [snapshot]
  );

  const addProduct = useCallback(
    (product: Product, qty = 1) => {
      if (!snapshot) return;
      const stock = Number(inventoryFor(snapshot, product.id)?.quantity ?? product.quantity ?? 0);
      const allowNeg = !!snapshot.settings.allow_negative_stock;
      setCart((prev) => {
        const existing = prev.find((l) => l.product_id === product.id);
        const nextQty = round2((existing?.quantity ?? 0) + qty);
        if (!allowNeg && nextQty > stock + 0.0001) {
          toast.warning(stock <= 0 ? `${product.name} is out of stock.` : `Only ${stock} ${product.unit || 'unit(s)'} of ${product.name} in stock.`);
          return prev;
        }
        if (existing) return prev.map((l) => (l.product_id === product.id ? { ...l, quantity: nextQty } : l));
        return [...prev, { product_id: product.id, name: product.name, quantity: qty, unit_price: Number(product.selling_price) || 0, price_override: false }];
      });
    },
    [snapshot, toast]
  );

  const handleScan = useCallback(
    (raw: string) => {
      const code = raw.trim();
      if (!code || !snapshot) return;
      const lower = code.toLowerCase();
      const match = snapshot.products.find((p) => p.status === 'active' && [p.barcode, p.sku, p.product_code].some((v) => v && String(v).toLowerCase() === lower));
      if (match) {
        addProduct(match);
        setSearch('');
        if (scanRef.current) scanRef.current.value = '';
      } else {
        toast.error(`No active product matches the code “${code}”. Check the barcode in Products.`);
      }
    },
    [snapshot, addProduct, toast]
  );

  const onCameraDetect = useCallback(
    (code: string) => {
      setScannerOpen(false);
      handleScan(code);
    },
    [handleScan]
  );

  const setQty = (productId: string, qtyRaw: number) => {
    if (!snapshot) return;
    const qty = Number.isFinite(qtyRaw) ? round2(qtyRaw) : 0;
    if (qty <= 0) {
      setCart((prev) => prev.filter((l) => l.product_id !== productId));
      return;
    }
    const stock = stockOf(productId);
    if (!snapshot.settings.allow_negative_stock && qty > stock + 0.0001) {
      toast.warning(`Only ${stock} in stock for this product.`);
      setCart((prev) => prev.map((l) => (l.product_id === productId ? { ...l, quantity: Math.max(stock, 0) } : l)).filter((l) => l.quantity > 0));
      return;
    }
    setCart((prev) => prev.map((l) => (l.product_id === productId ? { ...l, quantity: qty } : l)));
  };

  const setPrice = (productId: string, price: number) => {
    if (!snapshot) return;
    const product = snapshot.products.find((p) => p.id === productId);
    const value = Math.max(0, round2(Number.isFinite(price) ? price : 0));
    setCart((prev) => prev.map((l) => (l.product_id === productId ? { ...l, unit_price: value, price_override: !!product && Math.abs(value - Number(product.selling_price)) > 0.005 } : l)));
  };

  const removeLine = (productId: string) => setCart((prev) => prev.filter((l) => l.product_id !== productId));
  const clearCart = () => {
    setCart([]);
    setDiscountInput('');
    setNotes('');
    setFormError(null);
  };

  const parkSale = (label: string) => {
    if (!user || cart.length === 0) return;
    const entry: HeldSale = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      heldAt: new Date().toISOString(),
      label: label.trim() || `Sale ${held.length + 1}`,
      cart,
      customerId,
      mode,
      discount: discountInput,
      notes,
      dueDate,
      creditPaid,
      creditMethod
    };
    const next = [entry, ...held].slice(0, 12);
    setHeld(next);
    writeHeld(user.id, next);
    setCart([]);
    setDiscountInput('');
    setNotes('');
    setCreditPaid('');
    setCreditRef('');
    setCustomerId('');
    setDueDate('');
    setMode('paid');
    setTenders([{ key: `${Date.now()}`, method: enabledMethods[0] ?? 'cash', amount: '', reference: '', auto: true }]);
    setFormError(null);
    toast.success(`${entry.label} is held. You can serve the next customer.`, 'Sale held');
  };

  const resumeHeld = (entry: HeldSale) => {
    if (cart.length > 0) {
      toast.warning('Hold or clear the current sale before you resume another one.');
      return;
    }
    setCart(entry.cart);
    setCustomerId(entry.customerId);
    setMode(entry.mode);
    setDiscountInput(entry.discount);
    setNotes(entry.notes);
    setDueDate(entry.dueDate);
    setCreditPaid(entry.creditPaid);
    setCreditMethod(entry.creditMethod);
    setTenders([{ key: `${Date.now()}`, method: enabledMethods[0] ?? 'cash', amount: '', reference: '', auto: true }]);
    setFormError(null);
    if (user) {
      const next = held.filter((h) => h.id !== entry.id);
      setHeld(next);
      writeHeld(user.id, next);
    }
    toast.info(`${entry.label} is back in the cart.`);
  };

  const removeHeld = (id: string) => {
    if (!user) return;
    const next = held.filter((h) => h.id !== id);
    setHeld(next);
    writeHeld(user.id, next);
  };

  // ------------------------------- Totals -------------------------------
  const discountValue = canDiscount ? Math.max(0, Number(discountInput) || 0) : 0;
  const totals = useMemo(() => {
    if (!snapshot) return { subtotal: 0, discount: 0, tax_amount: 0, total: 0, base_after_discount: 0, tax_rate: 0, tax_inclusive: false };
    return calculateTotals(cart.map((c) => ({ unit_price: c.unit_price, quantity: c.quantity })), discountValue, taxSettingsFromApp(snapshot.settings));
  }, [snapshot, cart, discountValue]);

  const enabledMethods = useMemo(() => (snapshot ? enabledPaymentMethods(snapshot.settings) : (['cash'] as PaymentMethod[])), [snapshot]);

  // Completed (non-auto) rows plus the single auto row gets the unpaid remainder.
  const fixedTotal = round2(tenders.filter((t) => !t.auto).reduce((s, t) => s + Math.max(0, Number(t.amount) || 0), 0));
  const resolvedTenders = tenders.map((t) => ({ ...t, value: t.auto ? Math.max(0, round2(totals.total - fixedTotal)) : Math.max(0, round2(Number(t.amount) || 0)) }));
  const paidNow = round2(resolvedTenders.reduce((s, t) => s + t.value, 0));
  const changeDue = mode === 'paid' && paidNow > totals.total + 0.015 ? round2(paidNow - totals.total) : 0;
  const unpaid = round2(totals.total - paidNow);
  // Uganda shilling notes that would cover the bill; the first three keep the row short.
  const cashSuggestions = totals.total > 0 ? [1000, 2000, 5000, 10000, 20000, 50000, 100000].filter((n) => n >= totals.total).slice(0, 3) : [];

  const updateTender = (key: string, patch: Partial<TenderRow>) => setTenders((prev) => prev.map((t) => (t.key === key ? { ...t, ...patch } : t)));

  const addTenderRow = () => {
    if (tenders.length >= 3) {
      toast.info('You can split a payment across up to three methods.');
      return;
    }
    const nextMethod = enabledMethods.find((m) => !tenders.some((t) => t.method === m)) ?? enabledMethods[0] ?? 'cash';
    setTenders((prev) => {
      const withFixed = prev.map((t) => {
        if (!t.auto) return t;
        const val = Math.max(0, round2(totals.total - prev.filter((x) => !x.auto).reduce((s, x) => s + Math.max(0, Number(x.amount) || 0), 0)));
        return { ...t, auto: false, amount: String(val) };
      });
      return [...withFixed, { key: `${Date.now()}-${Math.random()}`, method: nextMethod, amount: '', reference: '', auto: true }];
    });
  };

  const removeTenderRow = (key: string) => {
    setTenders((prev) => {
      const left = prev.filter((t) => t.key !== key);
      if (left.length === 0) return [{ key: `${Date.now()}`, method: enabledMethods[0] ?? 'cash', amount: '', reference: '', auto: true }];
      if (left.length === 1) return [{ ...left[0], auto: true, amount: '' }];
      return left;
    });
  };

  // ------------------------------- Credit -------------------------------
  const customer = customerId ? snapshot?.customers.find((c) => c.id === customerId) : undefined;
  const creditUpFront = round2(Math.min(totals.total, Math.max(0, Number(creditPaid) || 0)));
  const creditAmount = round2(Math.max(0, totals.total - creditUpFront));
  const customerAvailable = customer ? round2(Number(customer.credit_limit) - Number(customer.outstanding_balance)) : 0;
  const overLimit = !!customer && creditAmount > customerAvailable + 0.005;

  const switchMode = (next: 'paid' | 'credit') => {
    setMode(next);
    setFormError(null);
    if (next === 'credit' && !dueDate && snapshot) {
      const days = Number(snapshot.settings.credit_default_days) || 14;
      setDueDate(toDateInput(new Date(Date.now() + days * 86400000)));
    }
  };

  const openNewCustomer = () => {
    setNcName('');
    setNcPhone('');
    setNcLimit('');
    setNcError(null);
    setNewCustomerOpen(true);
  };

  const saveNewCustomer = async () => {
    setNcError(null);
    if (!ncName.trim()) return setNcError('Enter the customer name.');
    try {
      const id = await createCustomerAction({ name: ncName.trim(), phone: ncPhone.trim() || null, credit_limit: canSetCreditLimit ? Number(ncLimit) || 0 : 0 });
      setCustomerId(id);
      setNewCustomerOpen(false);
      toast.success(`${ncName.trim()} was added as a customer.`);
    } catch (err: any) {
      setNcError(err?.message || 'Could not save the customer.');
    }
  };

  // ------------------------------- Open session -------------------------------
  const openSession = async () => {
    setOpeningBusy(true);
    try {
      await openCashSessionAction(Number(opening) || 0, openingNotes);
      setOpening('');
      setOpeningNotes('');
      toast.success('Cash session opened. You can start selling.');
    } catch (err: any) {
      toast.error(err?.message || 'Could not open the cash session.');
    } finally {
      setOpeningBusy(false);
    }
  };

  // ------------------------------- Checkout -------------------------------
  const submitSale = async () => {
    setFormError(null);
    if (!snapshot || !user) return;
    if (cart.length === 0) {
      setFormError('Add at least one product to the cart.');
      return;
    }
    // Guard against stale stock in the local snapshot just before queueing.
    for (const line of cart) {
      const stock = stockOf(line.product_id);
      if (!snapshot.settings.allow_negative_stock && line.quantity > stock + 0.0001) {
        setFormError(`Not enough stock for ${line.name}. Available: ${stock}.`);
        return;
      }
    }
    const itemPayload = cart.map((c) => ({ product_id: c.product_id, quantity: c.quantity, unit_price: round2(c.unit_price), price_override: canOverride ? c.price_override : false }));
    setSubmitting(true);
    try {
      if (mode === 'credit') {
        if (!canCreditRequest) {
          setFormError('You do not have permission to request credit sales.');
          return;
        }
        if (!customer) {
          setFormError('Select a registered customer for a credit sale.');
          return;
        }
        if (!customer.is_active) {
          setFormError('This customer account is inactive. Choose another customer.');
          return;
        }
        if (creditAmount <= 0.009) {
          setFormError('There is no unpaid balance. Use “Paid now” for a full payment.');
          return;
        }
        const payments: PaymentInput[] = creditUpFront > 0.004 ? [{ method: creditMethod, amount: creditUpFront, reference: creditRef.trim() || null }] : [];
        const res = await requestCreditSaleAction({
          customerId: customer.id,
          items: itemPayload,
          discount: discountValue,
          payments,
          dueDate: dueDate ? new Date(`${dueDate}T12:00:00`).toISOString() : null,
          notes: notes.trim() || null
        });
        toast.success(`Credit request ${res.receiptNo} sent to the owner for approval.`, 'Waiting for owner approval');
        setReceiptSale(res.sale);
        setReceiptOpen(true);
      } else {
        const payments: PaymentInput[] = [];
        const rows = resolvedTenders.filter((t) => t.value > 0.004);
        for (const r of rows) payments.push({ method: r.method, amount: round2(r.value), reference: r.reference.trim() || null });
        const sum = round2(payments.reduce((s, p) => s + p.amount, 0));
        if (totals.total > 0) {
          if (payments.length === 0) {
            setFormError('Enter how the customer is paying.');
            return;
          }
          if (sum < totals.total - 0.015) {
            setFormError(`Payments are short by ${formatUGX(totals.total - sum)}. Use a credit sale for an unpaid balance.`);
            return;
          }
          if (sum > totals.total + 0.015) {
            if (payments.length === 1 && payments[0].method === 'cash') {
              // Cash tendered above the total: record the total and give change outside the system.
              payments[0].amount = totals.total;
            } else {
              setFormError(`Payments exceed the total by ${formatUGX(sum - totals.total)}. Reduce the amounts (only a single cash payment can include change).`);
              return;
            }
          }
        }
        const res = await completeSaleAction({
          customerId: customerId || null,
          items: itemPayload,
          discount: discountValue,
          payments,
          notes: notes.trim() || null
        });
        toast.success(`Sale ${res.receiptNo} completed for ${formatUGX(res.total)}.`, 'Sale saved');
        setReceiptSale(res.sale);
        setReceiptOpen(true);
      }
      // Reset the form, keep the cash session and mode.
      setCart([]);
      setDiscountInput('');
      setNotes('');
      setCreditPaid('');
      setCreditRef('');
      setCustomerId('');
      setTenders([{ key: `${Date.now()}`, method: enabledMethods[0] ?? 'cash', amount: '', reference: '', auto: true }]);
      setMode('paid');
      setSearch('');
    } catch (err: any) {
      const msg = err?.message || 'Could not save the sale.';
      setFormError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  // Keyboard speed for busy counters: F2 jumps to the scan box, F9 completes the sale.
  submitRef.current = () => {
    void submitSale();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (receiptOpen || newCustomerOpen || scannerOpen || holdOpen) return;
      if (e.key === 'F2') {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      } else if (e.key === 'F9') {
        e.preventDefault();
        submitRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [receiptOpen, newCustomerOpen, scannerOpen, holdOpen]);

  if (!snapshot || !user) return null;

  const session = openSessionFor(snapshot, user.id);
  const userSessionOpen = session && session.status === 'open';
  const expectedCash = userSessionOpen ? round2(snapshot.cashbook.filter((c) => c.session_id === session!.id && c.channel === 'cash').reduce((s, c) => s + Number(c.amount), 0)) : 0;

  // ------------------------------- Gate: open cash session -------------------------------
  if (!userSessionOpen) {
    return (
      <div className="mx-auto max-w-2xl">
        <div className="mb-5">
          <h1 className="text-2xl font-extrabold tracking-tight text-ink-900 sm:text-[28px]">Point of Sale</h1>
          <p className="mt-1 text-sm text-ink-500">Open your cash session to start selling.</p>
        </div>
        <Card className="p-6 sm:p-8">
          <div className="flex items-start gap-4">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-brand-50 text-brand-600">
              <Wallet className="h-6 w-6" />
            </div>
            <div className="min-w-0">
              <h2 className="text-lg font-extrabold text-ink-900">Open a cash session before your first sale</h2>
              <p className="mt-1.5 text-sm leading-relaxed text-ink-500">
                Count the money in the drawer and enter it as the opening balance. Every cash sale, expense and withdrawal is tied to this session, so the end-of-day cash check can show shortages and surpluses.
              </p>
            </div>
          </div>
          {hasPerm('cash.session') ? (
            <div className="mt-6 space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <Input label="Opening cash in drawer (UGX)" name="opening" type="number" inputMode="decimal" min={0} step="100" placeholder="0" value={opening} onChange={(e) => setOpening(e.target.value)} hint="Count all cash in the till before the first sale." />
                <Input label="Notes (optional)" name="opening_notes" placeholder="e.g. Morning shift" value={openingNotes} onChange={(e) => setOpeningNotes(e.target.value)} />
              </div>
              {!online ? (
                <Alert tone="info">You are offline. The session opens on this device now and syncs when the internet returns.</Alert>
              ) : null}
              <div className="flex flex-wrap items-center gap-3">
                <Button size="lg" onClick={() => void openSession()} loading={openingBusy} icon={<CheckCircle2 className="h-5 w-5" />}>
                  Open cash session &amp; start selling
                </Button>
                <p className="text-xs text-ink-500">Opening balance can be UGX 0 if the drawer starts empty.</p>
              </div>
            </div>
          ) : (
            <div className="mt-6">
              <Alert tone="warning">Your role cannot open a cash session. Ask the owner or manager to give you the “Open and close cash session” permission.</Alert>
            </div>
          )}
        </Card>
      </div>
    );
  }

  const hasCameraScanner = typeof window !== 'undefined' && 'BarcodeDetector' in window && !!navigator.mediaDevices?.getUserMedia;
  const lowStockDefault = Number(snapshot.settings.low_stock_threshold) || 5;

  return (
    <div className="pb-24 xl:pb-0">
      {/* Context strip */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-ink-100 bg-white px-4 py-2.5 text-xs shadow-card">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-ink-600">
          <span className="inline-flex items-center gap-1.5 font-bold text-mint-700">
            <span className="h-2 w-2 rounded-full bg-mint-500" /> Cash session open
          </span>
          <span>
            Opened {formatDate(session!.opened_at, true)} · Opening {formatUGX(session!.opening_balance)}
          </span>
          <span className="hidden sm:inline">Cash in drawer now: <strong className="text-ink-800">{formatUGX(expectedCash)}</strong></span>
        </div>
        <div className="flex items-center gap-3">
          {!online ? <Badge tone="amber">Offline · sales saved on this device</Badge> : <Badge tone="green">Online</Badge>}
          <Link to="/cashbook" className="font-bold text-brand-700 hover:underline">
            Close session / cashbook
          </Link>
        </div>
      </div>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_400px]">
        {/* Left: product browser */}
        <div className="min-w-0">
          <div className="card mb-4 p-3 sm:p-4">
            <div className="flex flex-col gap-2 sm:flex-row">
              <div className="relative flex-1">
                <ScanBarcode className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-ink-400" />
                <input
                  ref={scanRef}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      if (search.trim()) {
                        if (activeProducts.length === 1) {
                          addProduct(activeProducts[0].p);
                          setSearch('');
                        } else handleScan(search);
                      }
                    }
                  }}
                  placeholder="Scan barcode or search name, SKU, brand…"
                  className="input h-12 pl-10 pr-3 text-[15px]"
                  autoComplete="off"
                  enterKeyHint="search"
                  aria-label="Scan barcode or search products"
                />
              </div>
              {hasCameraScanner ? (
                <Button variant="outline" size="lg" className="h-12 shrink-0" onClick={() => setScannerOpen(true)} icon={<Camera className="h-5 w-5" />}>
                  Scan with camera
                </Button>
              ) : null}
            </div>
            <div className="no-scrollbar mt-3 flex gap-2 overflow-x-auto pb-1">
              <button
                type="button"
                onClick={() => setCategoryId('')}
                className={cx('shrink-0 rounded-full border px-3.5 py-1.5 text-xs font-bold transition', categoryId === '' ? 'border-ink-900 bg-ink-900 text-white' : 'border-ink-200 bg-white text-ink-600 hover:border-ink-300')}
              >
                All products
              </button>
              {categories.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setCategoryId(c.id)}
                  className={cx('shrink-0 rounded-full border px-3.5 py-1.5 text-xs font-bold transition', categoryId === c.id ? 'border-ink-900 bg-ink-900 text-white' : 'border-ink-200 bg-white text-ink-600 hover:border-ink-300')}
                >
                  {c.name}
                </button>
              ))}
            </div>
          </div>

          {held.length > 0 ? (
            <div className="mb-4 rounded-2xl border border-amber-200 bg-amber-50/70 p-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <p className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-900">
                  <Pause className="h-3.5 w-3.5" /> Held sales ({held.length})
                </p>
                <span className="text-[11px] text-amber-800/80">Saved on this device. Resume one when the customer comes back.</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {held.map((h) => {
                  const units = h.cart.reduce((s, l) => s + l.quantity, 0);
                  const value = h.cart.reduce((s, l) => s + l.unit_price * l.quantity, 0);
                  return (
                    <div key={h.id} className="flex items-center gap-1 rounded-xl border border-amber-200 bg-white py-1 pl-3 pr-1 text-xs shadow-sm">
                      <button type="button" onClick={() => resumeHeld(h)} className="flex items-center gap-2 py-1 font-bold text-ink-800 hover:text-brand-700" title="Put this sale back in the cart">
                        <Play className="h-3.5 w-3.5 text-brand-600" />
                        <span className="max-w-[140px] truncate">{h.label}</span>
                        <span className="font-semibold text-ink-500">
                          {units} item{units === 1 ? '' : 's'} · {formatUGX(value)}
                        </span>
                      </button>
                      <button type="button" onClick={() => removeHeld(h.id)} className="rounded-lg p-1.5 text-ink-400 hover:bg-red-50 hover:text-red-600" aria-label={`Delete held sale ${h.label}`}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          {activeProducts.length === 0 ? (
            <Card className="flex flex-col items-center justify-center px-4 py-16 text-center">
              <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-ink-100 text-ink-400">
                <Package className="h-6 w-6" />
              </div>
              <p className="text-base font-bold text-ink-800">{snapshot.products.length === 0 ? 'No products yet' : 'No products match your search'}</p>
              <p className="mt-1 max-w-sm text-sm text-ink-500">
                {snapshot.products.length === 0 ? 'The owner or manager needs to add products in the Products page (or import the Excel template).' : 'Try a different name or clear the category filter.'}
              </p>
              {search || categoryId ? (
                <Button variant="outline" className="mt-4" onClick={() => { setSearch(''); setCategoryId(''); }}>
                  Clear filters
                </Button>
              ) : null}
            </Card>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5">
              {activeProducts.map(({ p, qty }) => {
                const inCart = cart.find((l) => l.product_id === p.id);
                const out = qty <= 0;
                const low = !out && qty <= (Number(p.min_stock_level) || lowStockDefault);
                const disabled = out && !snapshot.settings.allow_negative_stock;
                return (
                  <button
                    key={p.id}
                    type="button"
                    disabled={disabled}
                    onClick={() => addProduct(p)}
                    className={cx(
                      'group relative flex flex-col overflow-hidden rounded-2xl border bg-white text-left shadow-card transition',
                      disabled ? 'cursor-not-allowed border-ink-100 opacity-60' : 'border-ink-100 hover:-translate-y-0.5 hover:border-brand-300 hover:shadow-lg active:translate-y-0',
                      inCart && 'ring-2 ring-brand-500'
                    )}
                  >
                    <div className="relative flex h-24 items-center justify-center overflow-hidden bg-gradient-to-br from-ink-50 to-brand-50 sm:h-28">
                      {p.image_url ? (
                        <img src={p.image_url} alt="" loading="lazy" className="h-full w-full object-cover" onError={(e) => ((e.currentTarget.style.display = 'none'))} />
                      ) : (
                        <Package className="h-9 w-9 text-brand-300" strokeWidth={1.5} />
                      )}
                      {inCart ? (
                        <span className="absolute right-2 top-2 flex h-7 min-w-[28px] items-center justify-center rounded-full bg-brand-600 px-2 text-xs font-extrabold text-white shadow">×{inCart.quantity}</span>
                      ) : null}
                      {out ? (
                        <span className="absolute left-2 top-2 rounded-full bg-red-600 px-2 py-0.5 text-[10px] font-bold text-white">{snapshot.settings.allow_negative_stock ? 'Stock 0' : 'Out of stock'}</span>
                      ) : low ? (
                        <span className="absolute left-2 top-2 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">Low · {qty}</span>
                      ) : null}
                    </div>
                    <div className="flex flex-1 flex-col px-3 pb-3 pt-2.5">
                      <p className="line-clamp-2 text-[13px] font-bold leading-snug text-ink-900">{p.name}</p>
                      <p className="mt-0.5 truncate text-[11px] text-ink-500">{p.sku || p.brand || catName.get(p.category_id || '') || ' '}</p>
                      <div className="mt-auto flex items-end justify-between gap-2 pt-2">
                        <span className="text-sm font-extrabold tabular-nums text-ink-900">{formatUGX(p.selling_price)}</span>
                        {!out ? <span className="text-[10px] font-semibold text-ink-400">{qty} in stock</span> : null}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right: cart */}
        <aside ref={cartRef} className="min-w-0 scroll-mt-20 xl:sticky xl:top-20 xl:self-start">
          <div className="card overflow-hidden">
            <div className="flex items-center justify-between gap-2 border-b border-ink-100 px-4 py-3.5">
              <div className="flex items-center gap-2">
                <ShoppingCart className="h-5 w-5 text-brand-600" />
                <h2 className="text-[15px] font-extrabold text-ink-900">Current sale</h2>
                <span className="rounded-full bg-ink-100 px-2 py-0.5 text-[11px] font-bold text-ink-600">{cart.length} item{cart.length === 1 ? '' : 's'}</span>
              </div>
              {cart.length > 0 ? (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setHoldLabel('');
                      setHoldOpen(true);
                    }}
                    disabled={submitting}
                    className="inline-flex items-center gap-1 rounded-lg border border-ink-200 px-2 py-1 text-xs font-bold text-ink-600 transition hover:border-ink-300 hover:bg-ink-50"
                    title="Hold this sale and serve another customer"
                  >
                    <Pause className="h-3.5 w-3.5" /> Hold
                  </button>
                  <button type="button" onClick={clearCart} className="text-xs font-bold text-ink-500 hover:text-red-600">
                    Clear cart
                  </button>
                </div>
              ) : null}
            </div>

            <div className="scroll-area max-h-[300px] overflow-y-auto px-4 py-2">
              {cart.length === 0 ? (
                <div className="py-8 text-center">
                  <ShoppingCart className="mx-auto mb-2 h-8 w-8 text-ink-200" />
                  <p className="text-sm font-semibold text-ink-600">Cart is empty</p>
                  <p className="mt-0.5 text-xs text-ink-400">Tap a product or scan a barcode to add it.</p>
                </div>
              ) : (
                <div className="divide-y divide-ink-100">
                  {cart.map((line) => {
                    const stock = stockOf(line.product_id);
                    const product = snapshot.products.find((p) => p.id === line.product_id);
                    return (
                      <div key={line.product_id} className="py-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-[13px] font-bold leading-snug text-ink-900">{line.name}</p>
                            <p className="mt-0.5 text-[11px] text-ink-500">
                              {stock} in stock{line.price_override && product ? ` · list price ${formatUGX(product.selling_price)}` : ''}
                            </p>
                          </div>
                          <button type="button" onClick={() => removeLine(line.product_id)} className="rounded-lg p-1.5 text-ink-400 transition hover:bg-red-50 hover:text-red-600" aria-label={`Remove ${line.name}`}>
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          <div className="inline-flex items-center overflow-hidden rounded-lg border border-ink-200">
                            <button type="button" onClick={() => setQty(line.product_id, line.quantity - 1)} className="flex h-8 w-8 items-center justify-center text-ink-600 hover:bg-ink-100" aria-label="Decrease quantity">
                              <Minus className="h-3.5 w-3.5" />
                            </button>
                            <input
                              type="number"
                              min={0}
                              step="1"
                              value={line.quantity}
                              onChange={(e) => setQty(line.product_id, Number(e.target.value))}
                              className="h-8 w-12 border-x border-ink-200 bg-white text-center text-sm font-bold tabular-nums outline-none focus:bg-brand-50"
                              aria-label={`Quantity for ${line.name}`}
                            />
                            <button type="button" onClick={() => setQty(line.product_id, line.quantity + 1)} className="flex h-8 w-8 items-center justify-center text-ink-600 hover:bg-ink-100" aria-label="Increase quantity">
                              <Plus className="h-3.5 w-3.5" />
                            </button>
                          </div>
                          <span className="text-xs text-ink-400">×</span>
                          {canOverride ? (
                            <div className="relative w-24">
                              <input
                                type="number"
                                min={0}
                                step="100"
                                value={line.unit_price}
                                onChange={(e) => setPrice(line.product_id, Number(e.target.value))}
                                className="input input-sm h-8 w-full pr-1 text-right text-[13px] font-bold tabular-nums"
                                aria-label={`Unit price for ${line.name}`}
                              />
                            </div>
                          ) : (
                            <span className="text-[13px] tabular-nums text-ink-600">{Math.round(line.unit_price).toLocaleString('en-UG')}</span>
                          )}
                          <span className="ml-auto text-sm font-extrabold tabular-nums text-ink-900">{formatUGX(line.unit_price * line.quantity)}</span>
                        </div>
                        {line.price_override ? (
                          <p className="mt-1 inline-flex items-center gap-1 text-[10px] font-bold text-amber-700">
                            <ShieldAlert className="h-3 w-3" /> Changed unit price — recorded as a price override
                          </p>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Customer & sale type */}
            <div className="space-y-3 border-t border-ink-100 bg-ink-50/50 px-4 py-3.5">
              <div>
                <label className="label" htmlFor="pos-customer">
                  Customer {mode === 'credit' ? <span className="text-red-500">*</span> : <span className="font-normal text-ink-400">(optional)</span>}
                </label>
                <div className="flex gap-2">
                  <select id="pos-customer" value={customerId} onChange={(e) => setCustomerId(e.target.value)} className="input h-10 flex-1 py-0 text-sm">
                    <option value="">Walk-in customer</option>
                    {snapshot.customers
                      .filter((c) => c.is_active)
                      .sort((a, b) => a.name.localeCompare(b.name))
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                          {c.phone ? ` · ${c.phone}` : ''}
                        </option>
                      ))}
                  </select>
                  {canManageCustomers ? (
                    <Button variant="outline" className="h-10 shrink-0 px-3" onClick={openNewCustomer} aria-label="Register a new customer" title="Register a new customer">
                      <UserPlus className="h-4 w-4" />
                    </Button>
                  ) : null}
                </div>
                {customer ? (
                  <p className="mt-1.5 text-[11px] text-ink-500">
                    Outstanding <strong className="text-ink-700">{formatUGX(customer.outstanding_balance)}</strong> · Limit {formatUGX(customer.credit_limit)} · Available <strong className={customerAvailable < 0 ? 'text-red-600' : 'text-mint-700'}>{formatUGX(Math.max(0, customerAvailable))}</strong>
                  </p>
                ) : null}
              </div>

              <div className="grid grid-cols-2 gap-1 rounded-xl bg-ink-100 p-1">
                <button
                  type="button"
                  onClick={() => switchMode('paid')}
                  className={cx('flex items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-xs font-bold transition', mode === 'paid' ? 'bg-white text-ink-900 shadow-sm' : 'text-ink-500 hover:text-ink-800')}
                >
                  <Banknote className="h-4 w-4" /> Paid now
                </button>
                <button
                  type="button"
                  onClick={() => switchMode('credit')}
                  disabled={!canCreditRequest}
                  className={cx(
                    'flex items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-xs font-bold transition disabled:cursor-not-allowed disabled:opacity-50',
                    mode === 'credit' ? 'bg-white text-amber-800 shadow-sm' : 'text-ink-500 hover:text-ink-800'
                  )}
                >
                  <BadgeCheck className="h-4 w-4" /> Credit (owner approval)
                </button>
              </div>

              {mode === 'credit' ? (
                <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50/70 p-3">
                  <div className="flex items-start gap-2 text-xs leading-relaxed text-amber-900">
                    <BadgeCheck className="mt-0.5 h-4 w-4 shrink-0" />
                    <p>
                      The goods stay in stock and the debt is <strong>not active</strong> until the owner approves. The customer can pay part now and the rest on credit.
                    </p>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <Input label="Paid now (UGX)" name="credit_paid" type="number" inputMode="decimal" min={0} max={totals.total} step="100" placeholder="0" value={creditPaid} onChange={(e) => setCreditPaid(e.target.value)} />
                    <Select label="Payment method" name="credit_method" value={creditMethod} onChange={(e) => setCreditMethod(e.target.value as PaymentMethod)}>
                      {enabledMethods.map((m) => (
                        <option key={m} value={m}>
                          {PAYMENT_METHOD_LABELS[m]}
                        </option>
                      ))}
                    </Select>
                  </div>
                  {Number(creditPaid) > 0 ? <Input label="Payment reference (optional)" name="credit_ref" placeholder="e.g. MoMo transaction ID" value={creditRef} onChange={(e) => setCreditRef(e.target.value)} /> : null}
                  <Input label="Credit due date" name="due_date" type="date" value={dueDate} min={startOfDayInput()} onChange={(e) => setDueDate(e.target.value)} />
                  {!customer ? (
                    <p className="text-xs font-bold text-amber-900">Choose a registered customer above. Credit sales cannot be given to a walk-in customer.</p>
                  ) : overLimit ? (
                    <p className="flex items-start gap-1.5 text-xs font-bold text-amber-900">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> This credit ({formatUGX(creditAmount)}) is above the customer's available credit ({formatUGX(Math.max(0, customerAvailable))}). The owner can still approve it with “Override credit limit”.
                    </p>
                  ) : null}
                </div>
              ) : (
                <div className="space-y-3">
                  {resolvedTenders.map((t, idx) => (
                    <div key={t.key} className="rounded-xl border border-ink-100 bg-white p-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          value={t.method}
                          onChange={(e) => updateTender(t.key, { method: e.target.value as PaymentMethod })}
                          className="input input-sm h-9 w-[132px] flex-1 py-0 text-xs font-bold"
                          aria-label={`Payment method ${idx + 1}`}
                        >
                          {enabledMethods.map((m) => (
                            <option key={m} value={m}>
                              {PAYMENT_METHOD_LABELS[m]}
                            </option>
                          ))}
                        </select>
                        <div className="relative w-[132px]">
                          <input
                            type="number"
                            inputMode="decimal"
                            min={0}
                            step="100"
                            value={t.auto ? (totals.total > 0 ? resolvedTenders[idx].value : '') : t.amount}
                            placeholder="0"
                            onChange={(e) => updateTender(t.key, { amount: e.target.value, auto: false })}
                            className="input input-sm h-9 w-full py-0 pr-10 text-right text-sm font-bold tabular-nums"
                            aria-label={`Amount for payment ${idx + 1}`}
                          />
                          <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] font-bold text-ink-400">UGX</span>
                        </div>
                        {tenders.length > 1 ? (
                          <button type="button" onClick={() => removeTenderRow(t.key)} className="rounded-lg p-2 text-ink-400 hover:bg-red-50 hover:text-red-600" aria-label="Remove payment row">
                            <Trash2 className="h-4 w-4" />
                          </button>
                        ) : null}
                      </div>
                      {t.method !== 'cash' ? (
                        <input
                          value={t.reference}
                          onChange={(e) => updateTender(t.key, { reference: e.target.value })}
                          placeholder={t.method === 'mobile_money' ? 'Mobile money transaction ID (optional)' : 'Bank / cheque reference (optional)'}
                          className="input input-sm mt-2 h-8 w-full text-xs"
                          aria-label={`Reference for payment ${idx + 1}`}
                        />
                      ) : null}
                      {tenders.length === 1 && t.method === 'cash' && totals.total > 0 ? (
                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                          <span className="text-[11px] font-semibold text-ink-400">Quick cash:</span>
                          <button
                            type="button"
                            onClick={() => updateTender(t.key, { amount: '', auto: true })}
                            className={cx('rounded-lg border px-2 py-1 text-[11px] font-bold transition', t.auto ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-ink-200 bg-white text-ink-600 hover:border-ink-300')}
                          >
                            Exact
                          </button>
                          {cashSuggestions.map((note) => (
                            <button
                              key={note}
                              type="button"
                              onClick={() => updateTender(t.key, { amount: String(note), auto: false })}
                              className={cx(
                                'rounded-lg border px-2 py-1 text-[11px] font-bold tabular-nums transition',
                                !t.auto && Number(t.amount) === note ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-ink-200 bg-white text-ink-600 hover:border-ink-300'
                              )}
                            >
                              {note.toLocaleString('en-UG')}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ))}
                  <div className="flex items-center justify-between gap-2">
                    <button type="button" onClick={addTenderRow} className="text-xs font-bold text-brand-700 hover:underline">
                      + Split payment (another method)
                    </button>
                    {changeDue > 0 ? (
                      <span className="rounded-lg bg-mint-100 px-2.5 py-1 text-xs font-extrabold text-mint-800">Change to give: {formatUGX(changeDue)}</span>
                    ) : unpaid > 0.01 && totals.total > 0 ? (
                      <span className="rounded-lg bg-red-50 px-2.5 py-1 text-xs font-extrabold text-red-700">Still unpaid: {formatUGX(unpaid)}</span>
                    ) : totals.total > 0 ? (
                      <span className="rounded-lg bg-mint-100 px-2.5 py-1 text-xs font-extrabold text-mint-800">Paid in full</span>
                    ) : null}
                  </div>
                </div>
              )}

              <details className="group">
                <summary className="flex cursor-pointer list-none items-center justify-between text-xs font-bold text-ink-600 hover:text-ink-900">
                  <span>Discount &amp; notes</span>
                  <span className="text-ink-400 transition group-open:rotate-180">▾</span>
                </summary>
                <div className="mt-2 space-y-2">
                  {canDiscount ? (
                    <Input label="Discount on this sale (UGX)" name="discount" type="number" inputMode="decimal" min={0} max={Math.max(0, totals.subtotal)} step="100" placeholder="0" value={discountInput} onChange={(e) => setDiscountInput(e.target.value)} error={Number(discountInput) > totals.subtotal ? 'Discount cannot be more than the subtotal.' : null} />
                  ) : (
                    <p className="rounded-lg bg-ink-100 px-3 py-2 text-[11px] text-ink-500">Your role cannot give discounts.</p>
                  )}
                  <Input label="Sale note (optional)" name="sale_note" placeholder="e.g. Warranty details, IMEI, customer request" value={notes} onChange={(e) => setNotes(e.target.value)} />
                </div>
              </details>
            </div>

            {/* Totals + submit */}
            <div className="border-t border-ink-100 bg-white px-4 py-4">
              <div className="space-y-1.5 text-sm">
                <div className="flex justify-between text-ink-600">
                  <span>Subtotal</span>
                  <span className="tabular-nums">{formatUGX(totals.subtotal)}</span>
                </div>
                {totals.discount > 0 ? (
                  <div className="flex justify-between text-ink-600">
                    <span>Discount</span>
                    <span className="tabular-nums">− {formatUGX(totals.discount)}</span>
                  </div>
                ) : null}
                {totals.tax_amount > 0 ? (
                  <div className="flex justify-between text-ink-600">
                    <span>Tax {snapshot.settings.tax_enabled ? `${totals.tax_rate}%` : ''}{totals.tax_inclusive ? ' (included)' : ''}</span>
                    <span className="tabular-nums">{formatUGX(totals.tax_amount)}</span>
                  </div>
                ) : null}
                <div className="flex items-baseline justify-between border-t border-dashed border-ink-200 pt-2">
                  <span className="text-sm font-extrabold text-ink-900">TOTAL</span>
                  <span className="text-2xl font-extrabold tabular-nums tracking-tight text-ink-900">{formatUGX(totals.total)}</span>
                </div>
                {mode === 'credit' && totals.total > 0 ? (
                  <div className="flex justify-between rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs font-bold text-amber-900">
                    <span>Paid now {formatUGX(creditUpFront)} · Credit requested</span>
                    <span className="tabular-nums">{formatUGX(creditAmount)}</span>
                  </div>
                ) : null}
              </div>

              {formError ? (
                <div className="mt-3 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs font-medium text-red-800" role="alert">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{formError}</span>
                </div>
              ) : null}

              <Button
                size="lg"
                variant={mode === 'credit' ? 'dark' : 'primary'}
                className="mt-3.5 w-full"
                loading={submitting}
                disabled={cart.length === 0}
                onClick={() => void submitSale()}
                icon={!submitting ? mode === 'credit' ? <BadgeCheck className="h-5 w-5" /> : <ReceiptText className="h-5 w-5" /> : undefined}
              >
                {mode === 'credit' ? `Request credit approval · ${formatUGX(creditAmount)}` : `Complete sale · ${formatUGX(totals.total)}`}
              </Button>
              <p className="mt-2 text-center text-[11px] leading-relaxed text-ink-400">
                {mode === 'credit' ? 'Saved on this device. The owner approves or rejects it in Credit & Approvals.' : 'Saved on this device first, then synced. The receipt opens after the sale is saved.'}
                <span className="mt-0.5 hidden sm:block">Shortcuts: F2 scan box · F9 complete sale</span>
              </p>
            </div>
          </div>
        </aside>
      </div>

      {/* Mobile cart shortcut */}
      <div className="safe-bottom fixed inset-x-0 bottom-0 z-30 border-t border-ink-200 bg-white/95 px-4 py-3 shadow-[0_-8px_24px_rgba(15,23,42,0.08)] backdrop-blur xl:hidden">
        <button type="button" onClick={() => cartRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })} className="flex h-12 w-full items-center justify-between rounded-xl bg-ink-900 px-4 text-white">
          <span className="flex items-center gap-2 text-sm font-bold">
            <ShoppingCart className="h-4 w-4" /> Review cart ({cart.reduce((s, l) => s + l.quantity, 0)})
          </span>
          <span className="text-base font-extrabold tabular-nums">{formatUGX(totals.total)}</span>
        </button>
      </div>

      <ReceiptModal sale={receiptSale} open={receiptOpen} onClose={() => setReceiptOpen(false)} />
      <CameraScannerModal open={scannerOpen} onClose={() => setScannerOpen(false)} onDetect={onCameraDetect} />

      {/* Hold sale */}
      <Modal
        open={holdOpen}
        onClose={() => setHoldOpen(false)}
        title="Hold this sale"
        subtitle="Park the cart and serve the next customer. Held sales stay on this device, even offline."
        size="sm"
        footer={
          <>
            <Button variant="outline" onClick={() => setHoldOpen(false)}>
              Cancel
            </Button>
            <Button onClick={() => { parkSale(holdLabel); setHoldOpen(false); }} icon={<Pause className="h-4 w-4" />}>
              Hold sale
            </Button>
          </>
        }
      >
        <Input label="Label (optional)" name="hold_label" value={holdLabel} onChange={(e) => setHoldLabel(e.target.value)} placeholder={`e.g. Customer name or “Sale ${held.length + 1}”`} autoFocus />
        <p className="mt-3 text-xs leading-relaxed text-ink-500">
          The cart has {cart.length} line(s) totalling {formatUGX(totals.total)}. Only {user?.name} sees these held sales on this device. Held sales are not sales yet, so they do not touch stock or the cashbook.
        </p>
      </Modal>

      {/* Quick customer registration */}
      <Modal
        open={newCustomerOpen}
        onClose={() => setNewCustomerOpen(false)}
        title="Register a customer"
        subtitle="Customers are needed for credit sales. This works offline and syncs automatically."
        size="md"
        footer={
          <>
            <Button variant="outline" onClick={() => setNewCustomerOpen(false)}>
              Cancel
            </Button>
            <Button onClick={() => void saveNewCustomer()} icon={<UserPlus className="h-4 w-4" />}>
              Save customer
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {ncError ? <Alert tone="error">{ncError}</Alert> : null}
          <Input label="Customer name" name="nc_name" value={ncName} onChange={(e) => setNcName(e.target.value)} placeholder="e.g. Ocan Denis" required autoFocus />
          <Input label="Phone number" name="nc_phone" value={ncPhone} onChange={(e) => setNcPhone(e.target.value)} placeholder="+256 7xx xxx xxx" inputMode="tel" />
          {canSetCreditLimit ? (
            <Input label="Credit limit (UGX)" name="nc_limit" type="number" min={0} step="1000" value={ncLimit} onChange={(e) => setNcLimit(e.target.value)} placeholder="0" hint="Leave 0 if this customer should not get credit yet. The owner can change it later." />
          ) : (
            <p className="rounded-lg bg-ink-100 px-3 py-2 text-xs text-ink-500">The credit limit starts at UGX 0. Only the owner can set a credit limit. The customer can still be registered now and a credit sale requested later.</p>
          )}
        </div>
      </Modal>
    </div>
  );
}
