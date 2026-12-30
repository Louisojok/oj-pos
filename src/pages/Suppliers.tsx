import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Building2, CheckCircle2, Pencil, Plus, Truck, Wallet } from 'lucide-react';
import { formatUGX, round2 } from '../../shared/calc';
import type { Supplier } from '../../shared/types';
import { useAuth } from '../lib/auth';
import { useSnapshot } from '../lib/db';
import { createSupplierAction, updateSupplierAction } from '../lib/actions';
import { useToast } from '../components/toast';
import { Alert, Badge, Button, Card, EmptyState, Input, Modal, PageHeader, SearchInput, Select, StatCard, Textarea, Toggle, cx } from '../components/ui';

export default function SuppliersPage() {
  const { snapshot } = useSnapshot();
  const { hasPerm } = useAuth();
  const toast = useToast();
  const canManage = hasPerm('suppliers.manage');

  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'active' | 'owing' | 'inactive' | 'all'>('active');
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Supplier | null>(null);
  const [name, setName] = useState('');
  const [contact, setContact] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [address, setAddress] = useState('');
  const [notes, setNotes] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const suppliers = useMemo(() => [...(snapshot?.suppliers ?? [])].sort((a, b) => Number(b.balance > 0) - Number(a.balance > 0) || a.name.localeCompare(b.name)), [snapshot]);
  const stats = useMemo(() => {
    const owing = suppliers.filter((s) => Number(s.balance) > 0.009);
    return { total: suppliers.length, active: suppliers.filter((s) => s.is_active).length, owing: owing.length, payable: round2(owing.reduce((sum, s) => sum + Number(s.balance), 0)) };
  }, [suppliers]);

  const filtered = useMemo(() => {
    const terms = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return suppliers.filter((s) => {
      if (filter === 'active' && !s.is_active) return false;
      if (filter === 'inactive' && s.is_active) return false;
      if (filter === 'owing' && Number(s.balance) <= 0.009) return false;
      if (terms.length) {
        const hay = [s.name, s.contact_person, s.phone, s.email, s.address].filter(Boolean).join(' ').toLowerCase();
        if (!terms.every((t) => hay.includes(t))) return false;
      }
      return true;
    });
  }, [suppliers, filter, search]);

  const openAdd = () => {
    setEditing(null);
    setName('');
    setContact('');
    setPhone('');
    setEmail('');
    setAddress('');
    setNotes('');
    setIsActive(true);
    setError(null);
    setFormOpen(true);
  };
  const openEdit = (s: Supplier) => {
    setEditing(s);
    setName(s.name);
    setContact(s.contact_person ?? '');
    setPhone(s.phone ?? '');
    setEmail(s.email ?? '');
    setAddress(s.address ?? '');
    setNotes(s.notes ?? '');
    setIsActive(!!s.is_active);
    setError(null);
    setFormOpen(true);
  };

  const save = async () => {
    setError(null);
    const n = name.trim();
    if (!n) return setError('Supplier name is required.');
    if (email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setError('Enter a valid email address or leave it blank.');
    const dup = suppliers.find((s) => s.id !== editing?.id && s.name.trim().toLowerCase() === n.toLowerCase());
    if (dup) return setError(`A supplier named “${dup.name}” already exists.`);
    setSaving(true);
    try {
      const payload = { name: n, contact_person: contact.trim() || null, phone: phone.trim() || null, email: email.trim() || null, address: address.trim() || null, notes: notes.trim() || null };
      if (editing) {
        await updateSupplierAction(editing, { ...payload, is_active: isActive });
        toast.success(`Supplier “${n}” updated.`);
      } else {
        await createSupplierAction(payload);
        toast.success(`Supplier “${n}” added.`);
      }
      setFormOpen(false);
    } catch (err: any) {
      setError(err?.message || 'Could not save the supplier.');
    } finally {
      setSaving(false);
    }
  };

  if (!snapshot) return null;

  return (
    <div>
      <PageHeader
        title="Suppliers"
        subtitle="Businesses and people you buy stock from. Unpaid purchase balances are tracked here and paid from the Purchases page."
        actions={
          <>
            {hasPerm('purchases.manage') ? (
              <Link to="/purchases">
                <Button variant="outline" icon={<Wallet className="h-4 w-4" />}>Supplier payments</Button>
              </Link>
            ) : null}
            {canManage ? (
              <Button onClick={openAdd} icon={<Plus className="h-4 w-4" />}>
                Add supplier
              </Button>
            ) : null}
          </>
        }
      />

      <div className="mb-5 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard title="Suppliers" value={String(stats.active)} subtitle={`${stats.total - stats.active} inactive`} icon={<Building2 className="h-5 w-5" />} tone="brand" />
        <StatCard title="Total payable" value={formatUGX(stats.payable)} subtitle="Unpaid balance on supplier accounts" icon={<Wallet className="h-5 w-5" />} tone={stats.payable > 0 ? 'amber' : 'green'} />
        <StatCard title="Suppliers to pay" value={String(stats.owing)} subtitle="With an outstanding balance" icon={<Truck className="h-5 w-5" />} tone="blue" />
        <StatCard title="Purchase records" value={String(snapshot.purchases.length)} subtitle="Recorded stock purchases" icon={<Truck className="h-5 w-5" />} tone="ink" />
      </div>

      <Card padding={false} className="overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-ink-100 p-4 sm:flex-row sm:items-center sm:justify-between">
          <SearchInput value={search} onChange={setSearch} placeholder="Name, contact, phone, address…" className="w-full sm:w-80" />
          <Select value={filter} onChange={(e) => setFilter(e.target.value as any)} className="w-full sm:w-52" aria-label="Filter suppliers">
            <option value="active">Active suppliers</option>
            <option value="owing">Suppliers we owe</option>
            <option value="inactive">Inactive suppliers</option>
            <option value="all">All suppliers</option>
          </Select>
        </div>
        {filtered.length === 0 ? (
          <EmptyState icon={<Building2 className="h-6 w-6" />} title={suppliers.length === 0 ? 'No suppliers yet' : 'No suppliers match these filters'} description={suppliers.length === 0 ? 'Add the wholesalers and shops you buy stock from. You can then record purchases on credit and pay them later.' : 'Try another filter or search word.'} action={canManage && suppliers.length === 0 ? <Button onClick={openAdd} icon={<Plus className="h-4 w-4" />}>Add first supplier</Button> : null} />
        ) : (
          <div className="scroll-area overflow-x-auto">
            <table className="table-base min-w-[900px]">
              <thead>
                <tr>
                  <th>Supplier</th>
                  <th>Contact person</th>
                  <th>Phone / email</th>
                  <th>Address</th>
                  <th className="!text-right">Balance owed</th>
                  <th>Status</th>
                  {canManage ? <th className="!text-right">Actions</th> : null}
                </tr>
              </thead>
              <tbody>
                {filtered.map((s) => (
                  <tr key={s.id} className={cx(!s.is_active && 'opacity-60')}>
                    <td>
                      <p className="font-bold text-ink-900">{s.name}</p>
                      {s.notes ? <p className="mt-0.5 max-w-[240px] truncate text-[11px] text-ink-500" title={s.notes}>{s.notes}</p> : null}
                    </td>
                    <td>{s.contact_person || <span className="text-ink-400">—</span>}</td>
                    <td className="text-xs">
                      <div>{s.phone || <span className="text-ink-400">No phone</span>}</div>
                      {s.email ? <div className="text-ink-500">{s.email}</div> : null}
                    </td>
                    <td className="text-xs text-ink-600">{s.address || '—'}</td>
                    <td className={cx('text-right font-extrabold tabular-nums', Number(s.balance) > 0.009 ? 'text-amber-700' : 'text-ink-400')}>{formatUGX(s.balance)}</td>
                    <td><Badge tone={s.is_active ? 'green' : 'gray'}>{s.is_active ? 'Active' : 'Inactive'}</Badge></td>
                    {canManage ? (
                      <td className="text-right">
                        <Button size="sm" variant="outline" onClick={() => openEdit(s)} icon={<Pencil className="h-3.5 w-3.5" />}>
                          Edit
                        </Button>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {filtered.length > 0 ? <div className="border-t border-ink-100 bg-ink-50/60 px-4 py-3 text-xs text-ink-500">Showing {filtered.length} supplier(s). Balances increase when you record an unpaid purchase and decrease with payments or purchase returns.</div> : null}
      </Card>

      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={editing ? 'Edit supplier' : 'Add supplier'}
        subtitle={editing ? editing.name : 'Register a business or person you buy stock from.'}
        size="lg"
        closeOnBackdrop={false}
        footer={
          <>
            <Button variant="outline" onClick={() => setFormOpen(false)} disabled={saving}>
              Cancel
            </Button>
            <Button onClick={() => void save()} loading={saving} icon={<CheckCircle2 className="h-4 w-4" />}>
              {editing ? 'Save changes' : 'Add supplier'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {error ? <Alert tone="error">{error}</Alert> : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <Input label="Supplier / business name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Kampala Phone Hub Ltd" required autoFocus className="sm:col-span-2" />
            <Input label="Contact person" value={contact} onChange={(e) => setContact(e.target.value)} placeholder="e.g. Mr. Okello" />
            <Input label="Phone number" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+256 7xx xxx xxx" inputMode="tel" />
            <Input label="Email (optional)" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            <Input label="Address (optional)" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="e.g. Kikuubo, Kampala" />
            <Textarea label="Notes (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Delivery terms, credit days, sales rep…" className="sm:col-span-2" />
          </div>
          {editing ? (
            <>
              <Toggle checked={isActive} onChange={setIsActive} label="Active supplier" description="Inactive suppliers are hidden when recording new purchases. History and balance are kept." />
              {Number(editing.balance) > 0.009 ? <Alert tone="info">Outstanding balance: <strong>{formatUGX(editing.balance)}</strong>. Record a supplier payment in the Purchases page to reduce it.</Alert> : null}
            </>
          ) : null}
        </div>
      </Modal>
    </div>
  );
}
