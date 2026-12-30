import { useEffect, useMemo, useRef, useState } from 'react';
import { Building2, CheckCircle2, Cloud, CreditCard, DatabaseBackup, ImagePlus, Percent, RefreshCw, RotateCcw, Save, Settings2, Trash2, Upload, Warehouse } from 'lucide-react';
import { defaultAppSettings, enabledPaymentMethods } from '../../shared/calc';
import type { AppSettings, PaymentMethod } from '../../shared/types';
import { useAuth } from '../lib/auth';
import { useSnapshot } from '../lib/db';
import { updateSettingsAction } from '../lib/actions';
import { imageToDataUrl } from '../lib/files';
import { useToast } from '../components/toast';
import { Alert, Button, Card, CardHeader, Input, Modal, PageHeader, Select, Tabs, Textarea, Toggle, cx } from '../components/ui';

type TabKey = 'business' | 'receipt' | 'payments' | 'stock' | 'backups';

const HOURS = Array.from({ length: 24 }, (_, h) => {
  const ampm = h < 12 ? 'AM' : 'PM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return { value: h, label: `${String(h12).padStart(2, '0')}:00 ${ampm}` };
});

export default function SettingsPage() {
  const { snapshot } = useSnapshot();
  const { hasPerm } = useAuth();
  const toast = useToast();
  const canManage = hasPerm('settings.manage');

  const [tab, setTab] = useState<TabKey>('business');
  const [form, setForm] = useState<AppSettings>(() => ({ ...defaultAppSettings(), ...(snapshot?.settings ?? {}) }));
  const [unitsInput, setUnitsInput] = useState((snapshot?.settings.product_units ?? defaultAppSettings().product_units).join(', '));
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [logoTarget, setLogoTarget] = useState<string | null>(null);
  const [logoBusy, setLogoBusy] = useState(false);
  const logoRef = useRef<HTMLInputElement>(null);

  // Reload the form from settings when the tab changes or after the first snapshot arrives.
  useEffect(() => {
    if (!snapshot) return;
    setForm({ ...defaultAppSettings(), ...snapshot.settings });
    setUnitsInput((snapshot.settings.product_units ?? defaultAppSettings().product_units).join(', '));
    setDirty(false);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, snapshot?.settings]);

  const patch = (values: Partial<AppSettings>) => {
    setForm((prev) => ({ ...prev, ...values }));
    setDirty(true);
  };

  const branch = useMemo(() => snapshot?.branches.find((b) => b.id === snapshot.default_branch_id) ?? snapshot?.branches[0], [snapshot]);

  if (!snapshot) return null;

  const reset = () => {
    setForm({ ...defaultAppSettings(), ...snapshot.settings });
    setUnitsInput((snapshot.settings.product_units ?? defaultAppSettings().product_units).join(', '));
    setDirty(false);
    setError(null);
  };

  const onPickLogo = async (file: File | undefined) => {
    if (!file) return;
    setLogoBusy(true);
    try {
      const url = await imageToDataUrl(file, 500, 0.8);
      patch({ business_logo: url });
      toast.success('Logo added. It shows on receipts when “Show logo on receipts” is on.');
    } catch (err: any) {
      toast.error(err?.message || 'Could not use this image.');
    } finally {
      setLogoBusy(false);
      if (logoRef.current) logoRef.current.value = '';
    }
  };

  const validate = (): { values?: Record<string, unknown>; message?: string } => {
    if (tab === 'business') {
      if (!form.business_name.trim()) return { message: 'Business name is required.' };
      if (form.business_name.trim().length > 120) return { message: 'Business name must be 120 characters or less.' };
      if (form.business_email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.business_email.trim())) return { message: 'Enter a valid business email or leave it blank.' };
      return {
        values: {
          business_name: form.business_name.trim(),
          business_address: form.business_address.trim(),
          business_phone: form.business_phone.trim(),
          business_email: form.business_email.trim(),
          tax_number: form.tax_number.trim(),
          business_logo: form.business_logo || ''
        }
      };
    }
    if (tab === 'receipt') {
      const prefix = form.receipt_prefix.trim().toUpperCase();
      if (!/^[A-Z0-9]{1,8}$/.test(prefix)) return { message: 'Receipt prefix must be 1 to 8 capital letters or digits (for example OJ).' };
      const rate = Number(form.tax_rate);
      if (!Number.isFinite(rate) || rate < 0 || rate > 100) return { message: 'Tax rate must be between 0 and 100 percent.' };
      return {
        values: {
          receipt_prefix: prefix,
          receipt_footer: form.receipt_footer.trim(),
          receipt_paper: form.receipt_paper === 'a4' ? 'a4' : '80mm',
          receipt_show_logo: !!form.receipt_show_logo,
          receipt_show_tax: !!form.receipt_show_tax,
          tax_enabled: !!form.tax_enabled,
          tax_rate: Math.round(rate * 100) / 100,
          tax_inclusive: !!form.tax_inclusive
        }
      };
    }
    if (tab === 'payments') {
      const pm = form.payment_methods;
      if (!pm.cash && !pm.mobile_money && !pm.bank) return { message: 'Keep at least one payment method enabled so sales can be paid.' };
      const days = Number(form.credit_default_days);
      if (!Number.isFinite(days) || days < 1 || days > 365) return { message: 'Default credit days must be between 1 and 365.' };
      return {
        values: {
          payment_methods: { cash: !!pm.cash, mobile_money: !!pm.mobile_money, bank: !!pm.bank },
          credit_default_days: Math.round(days)
        }
      };
    }
    if (tab === 'stock') {
      const units = Array.from(new Set(unitsInput.split(',').map((u) => u.trim()).filter(Boolean)));
      if (units.length === 0) return { message: 'Add at least one unit of measure (for example Piece, Box).' };
      if (units.some((u) => u.length > 30)) return { message: 'Each unit name must be 30 characters or less.' };
      const low = Number(form.low_stock_threshold);
      if (!Number.isFinite(low) || low < 0 || low > 100000) return { message: 'Low stock threshold must be between 0 and 100,000.' };
      const interval = Number(form.sync_interval_seconds);
      if (!Number.isFinite(interval) || interval < 10 || interval > 3600) return { message: 'Sync interval must be between 10 and 3600 seconds.' };
      return {
        values: {
          product_units: units,
          low_stock_threshold: Math.round(low),
          allow_negative_stock: !!form.allow_negative_stock,
          sync_interval_seconds: Math.round(interval)
        }
      };
    }
    if (tab === 'backups') {
      const days = Number(form.backup_retention_days);
      if (!Number.isFinite(days) || days < 1 || days > 3650) return { message: 'Backup retention must be between 1 and 3650 days.' };
      const hour = Number(form.backup_hour);
      if (!Number.isInteger(hour) || hour < 0 || hour > 23) return { message: 'Choose an hour between 00:00 and 23:00.' };
      return {
        values: {
          backup_schedule: ['off', 'daily', 'weekly'].includes(form.backup_schedule) ? form.backup_schedule : 'off',
          backup_hour: hour,
          backup_retention_days: Math.round(days),
          backup_cloud_enabled: !!form.backup_cloud_enabled
        }
      };
    }
    return {};
  };

  const save = async () => {
    setError(null);
    const result = validate();
    if (result.message || !result.values) {
      setError(result.message || 'Check the settings.');
      return;
    }
    setSaving(true);
    try {
      await updateSettingsAction(result.values);
      toast.success(tab === 'business' ? 'Business profile saved.' : tab === 'receipt' ? 'Receipt and tax settings saved.' : tab === 'payments' ? 'Payment and credit settings saved.' : tab === 'stock' ? 'Stock and system settings saved.' : 'Backup settings saved.', 'Settings saved');
      setDirty(false);
    } catch (err: any) {
      setError(err?.message || 'Could not save the settings.');
    } finally {
      setSaving(false);
    }
  };

  const enabledList = enabledPaymentMethods(form);

  return (
    <div>
      <PageHeader
        title="System Settings"
        subtitle="Business details, receipts, tax, payment methods, stock rules, sync and backup schedule. Settings are saved in the offline queue and enforced by the server."
        actions={
          <>
            {dirty ? (
              <Button variant="outline" onClick={reset} disabled={saving} icon={<RotateCcw className="h-4 w-4" />}>
                Discard unsaved changes
              </Button>
            ) : null}
            {canManage ? (
              <Button onClick={() => void save()} loading={saving} icon={<Save className="h-4 w-4" />}>
                Save {tab === 'business' ? 'business settings' : tab === 'receipt' ? 'receipt & tax settings' : tab === 'payments' ? 'payment settings' : tab === 'stock' ? 'stock & system settings' : 'backup settings'}
              </Button>
            ) : null}
          </>
        }
      />

      {!canManage ? (
        <div className="mb-4">
          <Alert tone="warning" title="View only">Only the business owner can change system settings. You can look at the current settings here.</Alert>
        </div>
      ) : null}

      <div className="mb-4">
        <Tabs
          value={tab}
          onChange={(v) => setTab(v)}
          tabs={[
            { value: 'business', label: 'Business profile' },
            { value: 'receipt', label: 'Receipt & tax' },
            { value: 'payments', label: 'Payments & credit' },
            { value: 'stock', label: 'Stock & system' },
            { value: 'backups', label: 'Backup schedule' }
          ]}
        />
      </div>

      {error ? (
        <div className="mb-4">
          <Alert tone="error" title="Settings were not saved">{error}</Alert>
        </div>
      ) : null}
      {dirty ? (
        <div className="mb-4">
          <Alert tone="info">You have unsaved changes on this tab. Press the save button at the top right to keep them{typeof navigator !== 'undefined' && !navigator.onLine ? '; they will sync when the internet returns' : ''}.</Alert>
        </div>
      ) : null}

      {tab === 'business' ? (
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
          <Card>
            <CardHeader title="Business profile" subtitle="Shown on receipts, statements and printed reports." icon={<Building2 className="h-5 w-5" />} />
            <div className="grid gap-4 sm:grid-cols-2">
              <Input label="Business name" value={form.business_name} onChange={(e) => patch({ business_name: e.target.value })} disabled={!canManage} required className="sm:col-span-2" />
              <Textarea label="Address" value={form.business_address} onChange={(e) => patch({ business_address: e.target.value })} disabled={!canManage} className="sm:col-span-2" placeholder="e.g. ALERO TOWN BOARD, NWOYA DISTRICT" />
              <Input label="Phone number" value={form.business_phone} onChange={(e) => patch({ business_phone: e.target.value })} disabled={!canManage} placeholder="+256 7xx xxx xxx" />
              <Input label="Email address" type="email" value={form.business_email} onChange={(e) => patch({ business_email: e.target.value })} disabled={!canManage} placeholder="shop@example.com" />
              <Input label="Tax Identification Number (TIN)" value={form.tax_number} onChange={(e) => patch({ tax_number: e.target.value })} disabled={!canManage} placeholder="Optional. Shown on receipts when filled." />
              <div className="rounded-xl border border-ink-100 bg-ink-50 px-3.5 py-3 text-xs text-ink-600">
                <p className="font-bold text-ink-800">Currency</p>
                <p className="mt-1">Uganda Shillings (UGX). All prices, sales and reports use UGX.</p>
              </div>
            </div>
            <div className="mt-5">
              <span className="label">Business logo</span>
              <div className="flex flex-wrap items-center gap-4 rounded-2xl border border-dashed border-ink-200 p-4">
                <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-ink-100 bg-white">
                  {form.business_logo ? <img src={form.business_logo} alt="Business logo" className="h-full w-full object-contain" /> : <ImagePlus className="h-6 w-6 text-ink-400" />}
                </div>
                <div className="min-w-0 flex-1">
                  <input ref={logoRef} type="file" accept="image/*" className="hidden" onChange={(e) => void onPickLogo(e.target.files?.[0])} />
                  {canManage ? (
                    <div className="flex flex-wrap gap-2">
                      <Button variant="outline" size="sm" onClick={() => logoRef.current?.click()} loading={logoBusy} icon={<Upload className="h-3.5 w-3.5" />}>
                        {form.business_logo ? 'Change logo' : 'Upload logo'}
                      </Button>
                      {form.business_logo ? (
                        <Button variant="ghost" size="sm" onClick={() => patch({ business_logo: '' })} icon={<Trash2 className="h-3.5 w-3.5" />}>
                          Remove logo
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                  <p className="mt-2 text-xs leading-relaxed text-ink-500">Square PNG or JPG works best. The logo is resized on this device to about 500 px and stored with settings, so it prints offline. Turn logo printing on or off in “Receipt &amp; tax”.</p>
                </div>
              </div>
            </div>
          </Card>
          <div className="space-y-4">
            <Card>
              <CardHeader title="Shop branch" subtitle="Active selling location" icon={<Building2 className="h-5 w-5" />} />
              <dl className="space-y-3 text-sm">
                <div>
                  <dt className="text-[11px] font-bold uppercase tracking-wider text-ink-500">Branch name</dt>
                  <dd className="mt-0.5 font-bold text-ink-900">{branch?.name || 'Alero Main Shop'}</dd>
                </div>
                <div>
                  <dt className="text-[11px] font-bold uppercase tracking-wider text-ink-500">Location</dt>
                  <dd className="mt-0.5 text-ink-600">{branch?.location || 'Alero Town Board, Nwoya District'}</dd>
                </div>
                {branch?.phone ? (
                  <div>
                    <dt className="text-[11px] font-bold uppercase tracking-wider text-ink-500">Branch phone</dt>
                    <dd className="mt-0.5 text-ink-600">{branch.phone}</dd>
                  </div>
                ) : null}
              </dl>
              <p className="mt-3 text-[11px] leading-relaxed text-ink-500">New sales, stock and purchases are recorded against this branch. Branch details come from the server database; the default shop is set up during installation.</p>
            </Card>
            <Card className="bg-ink-900 text-white">
              <div className="flex items-start gap-3">
                <Settings2 className="mt-0.5 h-5 w-5 shrink-0 text-brand-300" />
                <div>
                  <p className="text-sm font-bold">Settings and the audit trail</p>
                  <p className="mt-1 text-xs leading-relaxed text-ink-300">Every settings change is recorded in the audit trail with your name, the old value and the new value. Tax and receipt changes are effective for new sales only.</p>
                </div>
              </div>
            </Card>
          </div>
        </div>
      ) : null}

      {tab === 'receipt' ? (
        <div className="grid gap-4 xl:grid-cols-2">
          <Card>
            <CardHeader title="Receipt layout" subtitle="Used for printing at the POS and reprinting from Sales." icon={<Percent className="h-5 w-5" />} />
            <div className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <Input
                  label="Receipt prefix"
                  value={form.receipt_prefix}
                  onChange={(e) => patch({ receipt_prefix: e.target.value.toUpperCase() })}
                  disabled={!canManage}
                  maxLength={8}
                  hint="Start of every receipt number, e.g. OJ-XXXX-261229-…"
                />
                <Select label="Receipt paper" value={form.receipt_paper} onChange={(e) => patch({ receipt_paper: e.target.value as '80mm' | 'a4' })} disabled={!canManage}>
                  <option value="80mm">80 mm thermal roll</option>
                  <option value="a4">A4 sheet / PDF</option>
                </Select>
              </div>
              <Textarea label="Receipt footer message" value={form.receipt_footer} onChange={(e) => patch({ receipt_footer: e.target.value })} disabled={!canManage} placeholder="Thank you for shopping with us!" maxLength={300} />
              <Toggle checked={form.receipt_show_logo} onChange={(v) => patch({ receipt_show_logo: v })} label="Show logo on receipts" description="Uses the logo uploaded in the Business profile tab. If no logo is set, the receipt prints without one." disabled={!canManage} />
              <Toggle checked={form.receipt_show_tax} onChange={(v) => patch({ receipt_show_tax: v })} label="Show tax line on receipts" description="Prints the tax amount separately when tax is enabled or the sale has tax." disabled={!canManage} />
              <p className="rounded-xl bg-ink-50 px-3.5 py-2.5 text-xs leading-relaxed text-ink-500">Receipts already printed keep their old text. Changing the footer or paper affects the next print or PDF preview.</p>
            </div>
          </Card>
          <Card>
            <CardHeader title="Tax (VAT) settings" subtitle="Optional. Leave tax off unless your business charges VAT." icon={<Percent className="h-5 w-5" />} />
            <div className="space-y-4">
              <Toggle checked={form.tax_enabled} onChange={(v) => patch({ tax_enabled: v })} label="Charge tax on sales" description="When on, every new sale calculates tax at the rate below. Existing sales are not changed." disabled={!canManage} />
              <div className="grid gap-4 sm:grid-cols-2">
                <Input label="Tax rate (%)" type="number" inputMode="decimal" min={0} max={100} step="0.5" value={form.tax_rate} onChange={(e) => patch({ tax_rate: Number(e.target.value) })} disabled={!canManage || !form.tax_enabled} error={Number(form.tax_rate) < 0 || Number(form.tax_rate) > 100 ? 'Use a value between 0 and 100.' : null} />
                <Select label="How tax is applied" value={form.tax_inclusive ? 'inclusive' : 'exclusive'} onChange={(e) => patch({ tax_inclusive: e.target.value === 'inclusive' })} disabled={!canManage || !form.tax_enabled}>
                  <option value="inclusive">Included in the selling price</option>
                  <option value="exclusive">Added on top of the selling price</option>
                </Select>
              </div>
              <div className="rounded-xl border border-ink-100 bg-ink-50 p-4 text-xs leading-relaxed text-ink-600">
                <p className="font-bold text-ink-800">Example with a UGX 11,800 item at 18%</p>
                <p className="mt-1">Tax included: the customer pays UGX 11,800. Tax inside the price is about UGX 1,800; net revenue is UGX 10,000.</p>
                <p>Tax added on top: the customer pays UGX 13,924 (11,800 + 18% tax of UGX 2,124).</p>
                <p className="mt-2">Profit reports always use net revenue (total minus tax) so tax money is not counted as profit.</p>
              </div>
            </div>
          </Card>
        </div>
      ) : null}

      {tab === 'payments' ? (
        <div className="grid gap-4 xl:grid-cols-2">
          <Card>
            <CardHeader title="Payment methods" subtitle="Ways customers can pay at the POS. At least one must stay on." icon={<CreditCard className="h-5 w-5" />} />
            <div className="space-y-2.5">
              {(['cash', 'mobile_money', 'bank'] as PaymentMethod[]).map((m) => (
                <Toggle
                  key={m}
                  checked={!!form.payment_methods[m]}
                  onChange={(v) => patch({ payment_methods: { ...form.payment_methods, [m]: v } })}
                  label={m === 'cash' ? 'Cash' : m === 'mobile_money' ? 'Mobile Money' : 'Bank transfer'}
                  description={m === 'cash' ? 'Drawer cash. Needs an open cash session at the POS.' : m === 'mobile_money' ? 'MTN MoMo, Airtel Money and similar. A reference number can be recorded.' : 'Bank transfers and cheques. A reference number can be recorded.'}
                  disabled={!canManage}
                />
              ))}
            </div>
            {enabledList.length <= 1 ? (
              <p className="mt-3 rounded-xl bg-amber-50 px-3.5 py-2.5 text-xs font-semibold text-amber-800">Only {enabledList.length ? enabledList.map((m) => (m === 'cash' ? 'Cash' : m === 'mobile_money' ? 'Mobile Money' : 'Bank transfer')).join(', ') : 'none'} is enabled. You cannot turn off the last payment method.</p>
            ) : null}
            <p className="mt-3 text-xs leading-relaxed text-ink-500">Disabled methods are hidden at the POS and in repayment forms. Past payments and reports keep their original method.</p>
          </Card>
          <Card>
            <CardHeader title="Customer credit rules" subtitle="Default terms for credit sale requests. The owner still approves every credit sale." icon={<CreditCard className="h-5 w-5" />} />
            <div className="space-y-4">
              <Input label="Default credit period (days)" type="number" inputMode="numeric" min={1} max={365} step="1" value={form.credit_default_days} onChange={(e) => patch({ credit_default_days: Number(e.target.value) })} disabled={!canManage} hint="Used as the suggested due date when a cashier requests a credit sale. The cashier can change the due date." />
              <Alert tone="info">Customer credit limits are set on each customer by the owner. Approving a credit sale above the limit needs an explicit owner override, which is recorded in the audit trail.</Alert>
            </div>
          </Card>
        </div>
      ) : null}

      {tab === 'stock' ? (
        <div className="grid gap-4 xl:grid-cols-2">
          <Card>
            <CardHeader title="Stock rules" subtitle="How stock alerts and selling below zero behave." icon={<Warehouse className="h-5 w-5" />} />
            <div className="space-y-4">
              <Input label="Units of measure" value={unitsInput} onChange={(e) => { setUnitsInput(e.target.value); setDirty(true); }} disabled={!canManage} placeholder="Piece, Box, Pack, Set, Metre, Kilogram, Litre, Pair" hint="Separate units with commas. These choices appear when adding or editing products." />
              <Input label="Default low-stock threshold" type="number" inputMode="numeric" min={0} step="1" value={form.low_stock_threshold} onChange={(e) => patch({ low_stock_threshold: Number(e.target.value) })} disabled={!canManage} hint="Used for products that do not have their own minimum stock level." />
              <Toggle checked={form.allow_negative_stock} onChange={(v) => patch({ allow_negative_stock: v })} label="Allow selling when stock is zero or negative" description="Turn this on only if you sometimes sell goods before recording the purchase. It lets stock go below zero; low-stock alerts and stock value still show the problem." disabled={!canManage} />
            </div>
          </Card>
          <Card>
            <CardHeader title="Offline sync" subtitle="How often each device checks for new shop data." icon={<RefreshCw className="h-5 w-5" />} />
            <div className="space-y-4">
              <Input label="Sync interval (seconds)" type="number" inputMode="numeric" min={10} max={3600} step={5} value={form.sync_interval_seconds} onChange={(e) => patch({ sync_interval_seconds: Number(e.target.value) })} disabled={!canManage} hint="Minimum 10 seconds. Devices also sync immediately after each new sale or change, when the internet returns and when the app is brought back to the screen." />
              <Alert tone="info">Shorter intervals keep devices closer together but use more mobile data. 20–60 seconds suits most shops. Sync works in the background; staff do not need to press anything.</Alert>
            </div>
          </Card>
        </div>
      ) : null}

      {tab === 'backups' ? (
        <div className="grid gap-4 xl:grid-cols-2">
          <Card>
            <CardHeader title="Automatic backup schedule" subtitle="The server creates an encrypted backup of all business data at the chosen time." icon={<DatabaseBackup className="h-5 w-5" />} />
            <div className="space-y-4">
              <Select label="Frequency" value={form.backup_schedule} onChange={(e) => patch({ backup_schedule: e.target.value as AppSettings['backup_schedule'] })} disabled={!canManage}>
                <option value="off">Off — only manual backups</option>
                <option value="daily">Daily</option>
                <option value="weekly">Weekly (every day is checked; a backup runs if none exists for 7 days)</option>
              </Select>
              <Select label="Time of day (server clock, Uganda time)" value={String(form.backup_hour)} onChange={(e) => patch({ backup_hour: Number(e.target.value) })} disabled={!canManage || form.backup_schedule === 'off'}>
                {HOURS.map((h) => (
                  <option key={h.value} value={h.value}>
                    {h.label}
                  </option>
                ))}
              </Select>
              <Input label="Keep backups for (days)" type="number" inputMode="numeric" min={1} max={3650} step="1" value={form.backup_retention_days} onChange={(e) => patch({ backup_retention_days: Number(e.target.value) })} disabled={!canManage} hint="Backups older than this are removed automatically to save storage space. Download important backups before they expire." />
              <Toggle checked={form.backup_cloud_enabled} onChange={(v) => patch({ backup_cloud_enabled: v })} label="Also upload backups to cloud storage" description="Requires S3-compatible storage details (endpoint, bucket and keys) set on the server by the person who installed the system. If cloud storage is not configured, the local backup still succeeds and the cloud failure is noted in the backup list." disabled={!canManage} />
            </div>
          </Card>
          <div className="space-y-4">
            <Card>
              <CardHeader title="Security information" icon={<Cloud className="h-5 w-5" />} />
              <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-ink-600">
                <li>Backups are encrypted with AES-256-GCM before they are saved. The encryption key is kept on the server, not in this screen.</li>
                <li>If the encryption key is lost, backup files cannot be restored. Store it safely in a password manager or sealed envelope.</li>
                <li>Only the owner can create, download, verify, restore or delete backups.</li>
                <li>Cloud storage details (S3 endpoint, bucket, access key, secret key) are set as environment variables on the server and never shown in the browser.</li>
              </ul>
            </Card>
            <Card className="bg-amber-50 border-amber-200">
              <div className="flex items-start gap-3 text-amber-900">
                <DatabaseBackup className="mt-0.5 h-5 w-5 shrink-0" />
                <div>
                  <p className="text-sm font-bold">Do a manual backup before big changes</p>
                  <p className="mt-1 text-xs leading-relaxed">Automatic backups protect you against loss. A manual backup just before a stocktake, price update, large Excel import or restore gives you a known safe point to return to.</p>
                </div>
              </div>
            </Card>
          </div>
        </div>
      ) : null}

      <Modal open={!!logoTarget} onClose={() => setLogoTarget(null)} title="Logo preview" size="md">
        {logoTarget ? <img src={logoTarget} alt="Logo preview" className="mx-auto max-h-[50vh] rounded-xl border border-ink-100 object-contain" /> : null}
      </Modal>
    </div>
  );
}
