import { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, CloudOff, KeyRound, Pencil, Plus, RefreshCw, ShieldCheck, UserPlus, Users } from 'lucide-react';
import { PERMISSIONS, PERMISSION_LABELS, type PermissionDef } from '../../shared/permissions';
import { formatDate } from '../../shared/calc';
import type { AppUser } from '../../shared/types';
import { apiFetch } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useSync } from '../lib/syncContext';
import { useToast } from '../components/toast';
import { Alert, Badge, Button, Card, EmptyState, Input, Modal, PageHeader, SearchInput, Select, Spinner, Tabs, Textarea, Toggle, cx } from '../components/ui';

interface ApiRole {
  id: string;
  key: string;
  name: string;
  description: string;
  is_system: boolean;
  permissions: string[];
  user_count: number;
}

const GROUP_ORDER = ['Overview', 'Sales', 'Products', 'Inventory', 'Customers', 'Credit', 'Purchases', 'Finance', 'Reports', 'Administration'];
function sortPermissions(list: PermissionDef[]): Array<{ group: string; items: PermissionDef[] }> {
  const map = new Map<string, PermissionDef[]>();
  for (const p of list) {
    const arr = map.get(p.group_name) ?? [];
    arr.push(p);
    map.set(p.group_name, arr);
  }
  return Array.from(map.entries())
    .sort((a, b) => {
      const ai = GROUP_ORDER.indexOf(a[0]);
      const bi = GROUP_ORDER.indexOf(b[0]);
      return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
    })
    .map(([group, items]) => ({ group, items }));
}

export default function EmployeesPage() {
  const { user, online, refreshUser, hasPerm } = useAuth();
  const { syncNow } = useSync();
  const toast = useToast();
  const canUsers = hasPerm('users.manage');
  const canRoles = hasPerm('roles.manage');

  const [tab, setTab] = useState<'employees' | 'roles'>('employees');
  const [users, setUsers] = useState<AppUser[]>([]);
  const [roles, setRoles] = useState<ApiRole[]>([]);
  const [permissions, setPermissions] = useState<PermissionDef[]>(PERMISSIONS);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState('');

  // User modal
  const [userOpen, setUserOpen] = useState(false);
  const [editUser, setEditUser] = useState<AppUser | null>(null);
  const [uName, setUName] = useState('');
  const [uEmail, setUEmail] = useState('');
  const [uPhone, setUPhone] = useState('');
  const [uRoleId, setURoleId] = useState('');
  const [uPassword, setUPassword] = useState('');
  const [uActive, setUActive] = useState(true);
  const [uError, setUError] = useState<string | null>(null);
  const [uSaving, setUSaving] = useState(false);

  // Reset password modal
  const [resetUser, setResetUser] = useState<AppUser | null>(null);
  const [resetPw, setResetPw] = useState('');
  const [resetPw2, setResetPw2] = useState('');
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetSaving, setResetSaving] = useState(false);

  // Role editor modal
  const [editRole, setEditRole] = useState<ApiRole | null>(null);
  const [rolePerms, setRolePerms] = useState<Set<string>>(new Set());
  const [roleError, setRoleError] = useState<string | null>(null);
  const [roleSaving, setRoleSaving] = useState(false);
  const [roleSearch, setRoleSearch] = useState('');

  const load = useCallback(async () => {
    if (!online) {
      setLoadError(null);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const [uRes, rRes] = await Promise.all([apiFetch<{ users: AppUser[] }>('/api/users'), apiFetch<{ roles: ApiRole[]; permissions: PermissionDef[] }>('/api/roles')]);
      setUsers(uRes.users ?? []);
      setRoles(rRes.roles ?? []);
      if (Array.isArray(rRes.permissions) && rRes.permissions.length) setPermissions(rRes.permissions);
    } catch (err: any) {
      setLoadError(err?.message || 'Could not load employees and roles.');
    } finally {
      setLoading(false);
    }
  }, [online]);

  useEffect(() => {
    void load();
  }, [load]);

  const grouped = useMemo(() => sortPermissions(permissions), [permissions]);

  const filteredUsers = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return users;
    return users.filter((u) => [u.name, u.email, u.phone, u.role_name, u.role_key].filter(Boolean).join(' ').toLowerCase().includes(term));
  }, [users, search]);

  const openAddUser = () => {
    setEditUser(null);
    setUName('');
    setUEmail('');
    setUPhone('');
    const defaultRole = roles.find((r) => r.key === 'attendant') ?? roles[0];
    setURoleId(defaultRole?.id ?? '');
    setUPassword('');
    setUActive(true);
    setUError(null);
    setUserOpen(true);
  };
  const openEditUser = (u: AppUser) => {
    setEditUser(u);
    setUName(u.name);
    setUEmail(u.email);
    setUPhone(u.phone ?? '');
    setURoleId(u.role_id);
    setUPassword('');
    setUActive(!!u.is_active);
    setUError(null);
    setUserOpen(true);
  };

  const saveUser = async () => {
    setUError(null);
    const name = uName.trim();
    if (!name) return setUError('Enter the employee’s full name.');
    if (!editUser && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(uEmail.trim())) return setUError('Enter a valid email address for sign-in.');
    if (!uRoleId) return setUError('Choose a role.');
    if (!editUser && uPassword.length < 8) return setUError('The first password must be at least 8 characters.');
    setUSaving(true);
    try {
      if (editUser) {
        const body: Record<string, any> = { name, phone: uPhone.trim() || null, role_id: uRoleId, is_active: uActive };
        const res = await apiFetch<{ user: AppUser }>(`/api/users/${editUser.id}`, { method: 'PATCH', body: JSON.stringify(body) });
        toast.success(`${res.user?.name || name} was updated.${!uActive && editUser.is_active ? ' Their sessions were signed out.' : ''}`);
      } else {
        const res = await apiFetch<{ user: AppUser }>('/api/users', {
          method: 'POST',
          body: JSON.stringify({ name, email: uEmail.trim().toLowerCase(), phone: uPhone.trim() || null, role_id: uRoleId, password: uPassword, is_active: uActive })
        });
        toast.success(`${res.user?.name || name} was added. Share the first password privately; they must change it after signing in.`, 'Employee added');
      }
      setUserOpen(false);
      await load();
      void syncNow();
      if (editUser?.id === user?.id) await refreshUser();
    } catch (err: any) {
      setUError(err?.message || 'Could not save the employee.');
    } finally {
      setUSaving(false);
    }
  };

  const toggleActive = async (u: AppUser) => {
    try {
      await apiFetch(`/api/users/${u.id}`, { method: 'PATCH', body: JSON.stringify({ is_active: !u.is_active }) });
      toast.success(`${u.name} was ${u.is_active ? 'deactivated and signed out' : 'activated'}.`);
      await load();
      void syncNow();
    } catch (err: any) {
      toast.error(err?.message || 'Could not change the employee status.');
    }
  };

  const openReset = (u: AppUser) => {
    setResetUser(u);
    setResetPw('');
    setResetPw2('');
    setResetError(null);
  };
  const saveReset = async () => {
    if (!resetUser) return;
    setResetError(null);
    if (resetPw.length < 8) return setResetError('The new password must be at least 8 characters.');
    if (resetPw !== resetPw2) return setResetError('The two passwords do not match.');
    setResetSaving(true);
    try {
      await apiFetch(`/api/users/${resetUser.id}`, { method: 'PATCH', body: JSON.stringify({ password: resetPw }) });
      toast.success(`${resetUser.name}'s password was reset. Their sessions were signed out; they must change the password after signing in.`);
      setResetUser(null);
      await load();
    } catch (err: any) {
      setResetError(err?.message || 'Could not reset the password.');
    } finally {
      setResetSaving(false);
    }
  };

  const openRole = (r: ApiRole) => {
    setEditRole(r);
    setRolePerms(new Set(r.key === 'owner' ? permissions.map((p) => p.key) : r.permissions));
    setRoleError(null);
    setRoleSearch('');
  };
  const togglePerm = (key: string, ownerOnly: boolean) => {
    if (editRole?.key === 'owner' || ownerOnly) return;
    setRolePerms((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const saveRole = async () => {
    if (!editRole) return;
    setRoleError(null);
    const chosen = Array.from(rolePerms).filter((k) => {
      const def = permissions.find((p) => p.key === k);
      return def && !def.owner_only;
    });
    setRoleSaving(true);
    try {
      const res = await apiFetch<{ role: ApiRole }>(`/api/roles/${editRole.id}/permissions`, { method: 'PUT', body: JSON.stringify({ permissions: chosen }) });
      toast.success(`Permissions for ${res.role?.name || editRole.name} were saved. Staff see the change after their next sync or permission refresh.`);
      setEditRole(null);
      await load();
      await refreshUser();
      void syncNow();
    } catch (err: any) {
      setRoleError(err?.message || 'Could not save role permissions.');
    } finally {
      setRoleSaving(false);
    }
  };

  const filteredGroups = useMemo(() => {
    const term = roleSearch.trim().toLowerCase();
    if (!term) return grouped;
    return grouped
      .map((g) => ({ group: g.group, items: g.items.filter((p) => p.name.toLowerCase().includes(term) || p.key.includes(term) || p.description.toLowerCase().includes(term)) }))
      .filter((g) => g.items.length > 0);
  }, [grouped, roleSearch]);

  if (!online) {
    return (
      <div>
        <PageHeader title="Employees & Roles" subtitle="Add employee accounts, assign roles and control exactly what managers and attendants can do." />
        <Card>
          <div className="flex flex-col items-center px-4 py-12 text-center">
            <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-50 text-amber-600">
              <CloudOff className="h-7 w-7" />
            </div>
            <h2 className="text-lg font-extrabold text-ink-900">Employee management needs an internet connection</h2>
            <p className="mt-1.5 max-w-lg text-sm leading-relaxed text-ink-500">
              Accounts and permissions are managed on the shop server for security. You can still sign in offline with an existing account and use the app. Connect to the internet to add employees or change roles.
            </p>
            <Button className="mt-4" variant="outline" onClick={() => void load()} icon={<RefreshCw className="h-4 w-4" />}>
              Try again
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Employees & Roles"
        subtitle="Add employee accounts, assign roles and control exactly what managers and attendants can do. Only the owner can approve credit and change these settings."
        actions={
          <>
            <Button variant="outline" onClick={() => void load()} loading={loading} icon={<RefreshCw className="h-4 w-4" />}>
              Refresh
            </Button>
            {tab === 'employees' && canUsers ? (
              <Button onClick={openAddUser} icon={<UserPlus className="h-4 w-4" />}>
                Add employee
              </Button>
            ) : null}
          </>
        }
      />

      {loadError ? (
        <div className="mb-4">
          <Alert tone="error" title="Could not load data" action={<Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>}>
            {loadError}
          </Alert>
        </div>
      ) : null}

      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Tabs
          value={tab}
          onChange={(v) => {
            setTab(v);
            setSearch('');
          }}
          tabs={[
            { value: 'employees', label: 'Employees', count: users.length },
            { value: 'roles', label: 'Roles & permissions', count: roles.length }
          ]}
        />
        {tab === 'employees' ? <SearchInput value={search} onChange={setSearch} placeholder="Name, email, role…" className="w-full sm:w-72" /> : null}
      </div>

      {loading && users.length === 0 && roles.length === 0 ? (
        <Card className="flex items-center justify-center gap-3 py-16 text-sm text-ink-500">
          <Spinner /> Loading employees and roles…
        </Card>
      ) : tab === 'employees' ? (
        <Card padding={false} className="overflow-hidden">
          {filteredUsers.length === 0 ? (
            <EmptyState icon={<Users className="h-6 w-6" />} title={users.length === 0 ? 'No employees loaded yet' : 'No employees match your search'} description={users.length === 0 ? 'Use “Refresh” to load the employee list from the shop server.' : 'Try a different name, email or role.'} />
          ) : (
            <div className="scroll-area overflow-x-auto">
              <table className="table-base min-w-[960px]">
                <thead>
                  <tr>
                    <th>Employee</th>
                    <th>Role</th>
                    <th>Phone</th>
                    <th>Status</th>
                    <th>Last sign-in</th>
                    <th className="!text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredUsers.map((u) => {
                    const isSelf = u.id === user?.id;
                    return (
                      <tr key={u.id} className={cx(!u.is_active && 'opacity-60')}>
                        <td>
                          <p className="font-bold text-ink-900">
                            {u.name} {isSelf ? <Badge tone="blue" className="ml-1">You</Badge> : null}
                          </p>
                          <p className="text-[11px] text-ink-500">{u.email}</p>
                        </td>
                        <td>
                          <Badge tone={u.role_key === 'owner' ? 'violet' : u.role_key === 'manager' ? 'blue' : 'gray'}>{u.role_name || u.role_key || 'Staff'}</Badge>
                        </td>
                        <td className="text-xs">{u.phone || '—'}</td>
                        <td>
                          <div className="flex flex-wrap gap-1">
                            <Badge tone={u.is_active ? 'green' : 'gray'}>{u.is_active ? 'Active' : 'Inactive'}</Badge>
                            {u.must_change_password ? <Badge tone="amber">Must change password</Badge> : null}
                          </div>
                        </td>
                        <td className="whitespace-nowrap text-xs text-ink-500">{u.last_login_at ? formatDate(u.last_login_at, true) : 'Never'}</td>
                        <td className="text-right">
                          {canUsers ? (
                            <div className="inline-flex flex-wrap justify-end gap-1.5">
                              <Button size="sm" variant="outline" onClick={() => openEditUser(u)} icon={<Pencil className="h-3.5 w-3.5" />}>
                                Edit
                              </Button>
                              {!isSelf ? (
                                <>
                                  <Button size="sm" variant="ghost" onClick={() => openReset(u)} icon={<KeyRound className="h-3.5 w-3.5" />}>
                                    Reset password
                                  </Button>
                                  <Button size="sm" variant="ghost" onClick={() => void toggleActive(u)} icon={<CheckCircle2 className="h-3.5 w-3.5" />} className={u.is_active ? 'text-red-600 hover:bg-red-50' : 'text-mint-700 hover:bg-mint-50'}>
                                    {u.is_active ? 'Deactivate' : 'Activate'}
                                  </Button>
                                </>
                              ) : null}
                            </div>
                          ) : (
                            <span className="text-xs text-ink-400">View only</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {filteredUsers.length > 0 ? (
            <div className="border-t border-ink-100 bg-ink-50/60 px-4 py-3 text-xs text-ink-500">
              Showing {filteredUsers.length} employee(s). Use “Change password” in your account menu to change your own password. Resetting another employee’s password signs them out everywhere.
            </div>
          ) : null}
        </Card>
      ) : (
        <div className="space-y-4">
          <Alert tone="info" title="How roles work">
            The <strong>Owner</strong> always has full access. You can configure <strong>Manager</strong> and <strong>Shop Attendant</strong> permissions, or use custom roles created in the database. Owner-only controls — credit approval, cash reconciliation approval, audit log, employees, settings, custom fields and backups — can never be given to other roles.
          </Alert>
          <div className="grid gap-4 lg:grid-cols-3">
            {roles.map((r) => {
              const isOwner = r.key === 'owner';
              const editable = canRoles && !isOwner;
              return (
                <Card key={r.id} className="flex flex-col">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3">
                      <div className={cx('flex h-11 w-11 shrink-0 items-center justify-center rounded-xl', isOwner ? 'bg-violet-50 text-violet-600' : 'bg-brand-50 text-brand-600')}>
                        <ShieldCheck className="h-5 w-5" />
                      </div>
                      <div>
                        <h3 className="text-base font-extrabold text-ink-900">{r.name}</h3>
                        <p className="mt-0.5 text-xs leading-relaxed text-ink-500">{isOwner ? 'Full access to every part of the system. Cannot be limited.' : r.description || 'Custom role.'}</p>
                      </div>
                    </div>
                    {r.is_system ? <Badge tone="gray">System</Badge> : <Badge tone="blue">Custom</Badge>}
                  </div>
                  <div className="mt-4 flex flex-wrap gap-2 text-xs">
                    <span className="rounded-lg bg-ink-100 px-2.5 py-1 font-semibold text-ink-700">{r.user_count} employee(s)</span>
                    <span className="rounded-lg bg-ink-100 px-2.5 py-1 font-semibold text-ink-700">{isOwner ? 'All permissions' : `${r.permissions.length} permission(s)`}</span>
                  </div>
                  <div className="mt-4 flex flex-wrap gap-1.5">
                    {isOwner ? (
                      <span className="text-xs text-ink-500">Credit approval, backup restore, audit trail, employee management and all other actions.</span>
                    ) : (
                      r.permissions.slice(0, 8).map((p) => (
                        <span key={p} className="rounded-md bg-ink-50 px-2 py-0.5 text-[10px] font-semibold text-ink-600 ring-1 ring-inset ring-ink-100">
                          {PERMISSION_LABELS[p] ?? p}
                        </span>
                      ))
                    )}
                    {!isOwner && r.permissions.length > 8 ? <span className="rounded-md bg-ink-50 px-2 py-0.5 text-[10px] font-bold text-ink-500 ring-1 ring-inset ring-ink-100">+{r.permissions.length - 8} more</span> : null}
                  </div>
                  <div className="mt-4 border-t border-ink-100 pt-3">
                    <Button variant={editable ? 'outline' : 'ghost'} size="sm" onClick={() => openRole(r)} icon={editable ? <Pencil className="h-3.5 w-3.5" /> : <ShieldCheck className="h-3.5 w-3.5" />}>
                      {editable ? 'Edit permissions' : 'View permissions'}
                    </Button>
                  </div>
                </Card>
              );
            })}
          </div>
        </div>
      )}

      {/* User modal */}
      <Modal
        open={userOpen}
        onClose={() => setUserOpen(false)}
        title={editUser ? `Edit employee · ${editUser.name}` : 'Add employee'}
        subtitle={editUser ? 'Changes apply immediately. Deactivating signs the employee out on all devices.' : 'The employee signs in with this email and first password, then should change the password.'}
        size="lg"
        closeOnBackdrop={false}
        footer={
          <>
            <Button variant="outline" onClick={() => setUserOpen(false)} disabled={uSaving}>
              Cancel
            </Button>
            <Button onClick={() => void saveUser()} loading={uSaving} icon={<CheckCircle2 className="h-4 w-4" />}>
              {editUser ? 'Save changes' : 'Add employee'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {uError ? <Alert tone="error">{uError}</Alert> : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <Input label="Full name" value={uName} onChange={(e) => setUName(e.target.value)} placeholder="e.g. Auma Sharon" required autoFocus />
            <Input label="Email (used to sign in)" type="email" value={uEmail} onChange={(e) => setUEmail(e.target.value)} placeholder="name@ojelectronics.ug" required disabled={!!editUser} hint={editUser ? 'Email cannot be changed after the account is created.' : undefined} />
            <Input label="Phone number (optional)" value={uPhone} onChange={(e) => setUPhone(e.target.value)} placeholder="+256 7xx xxx xxx" inputMode="tel" />
            <Select label="Role" value={uRoleId} onChange={(e) => setURoleId(e.target.value)} required>
              <option value="">Choose a role</option>
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </Select>
            {!editUser ? (
              <Input label="First password" type="text" value={uPassword} onChange={(e) => setUPassword(e.target.value)} placeholder="At least 8 characters" required hint="Share it privately. The employee must change it after signing in." className="sm:col-span-2" />
            ) : null}
          </div>
          {editUser ? (
            <Toggle checked={uActive} onChange={setUActive} label="Active account" description="Inactive employees cannot sign in, and any open sessions are signed out. Their sales, receipts and audit history are kept." disabled={editUser.id === user?.id} />
          ) : null}
          {editUser && editUser.role_key === 'owner' ? <Alert tone="warning">This is an owner account. The system will not allow the last active owner to be deactivated or changed to another role.</Alert> : null}
        </div>
      </Modal>

      {/* Reset password modal */}
      <Modal
        open={!!resetUser}
        onClose={() => setResetUser(null)}
        title={`Reset password · ${resetUser?.name ?? ''}`}
        subtitle="The employee will be signed out on all devices. Give them the new password privately."
        size="md"
        closeOnBackdrop={false}
        footer={
          <>
            <Button variant="outline" onClick={() => setResetUser(null)} disabled={resetSaving}>
              Cancel
            </Button>
            <Button variant="danger" onClick={() => void saveReset()} loading={resetSaving} icon={<KeyRound className="h-4 w-4" />}>
              Reset password
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {resetError ? <Alert tone="error">{resetError}</Alert> : null}
          <Input label="New temporary password" type="text" value={resetPw} onChange={(e) => setResetPw(e.target.value)} placeholder="At least 8 characters" required autoFocus />
          <Input label="Repeat new password" type="text" value={resetPw2} onChange={(e) => setResetPw2(e.target.value)} required />
          <p className="text-xs leading-relaxed text-ink-500">The employee must change this password after signing in. Their previous sessions and offline sign-in expire immediately.</p>
        </div>
      </Modal>

      {/* Role editor modal */}
      <Modal
        open={!!editRole}
        onClose={() => setEditRole(null)}
        title={editRole ? `${editRole.key === 'owner' ? 'View' : 'Edit'} permissions · ${editRole.name}` : ''}
        subtitle={editRole?.key === 'owner' ? 'The owner role always has full access and cannot be limited.' : 'Tick what this role can do. Owner-only controls are locked. Changes apply after each employee’s next sync or permission refresh.'}
        size="3xl"
        closeOnBackdrop={false}
        footer={
          editRole?.key === 'owner' ? (
            <Button onClick={() => setEditRole(null)}>Close</Button>
          ) : (
            <>
              <Button variant="outline" onClick={() => setEditRole(null)} disabled={roleSaving}>
                Cancel
              </Button>
              <Button onClick={() => void saveRole()} loading={roleSaving} icon={<CheckCircle2 className="h-4 w-4" />}>
                Save permissions ({Array.from(rolePerms).filter((k) => !permissions.find((p) => p.key === k)?.owner_only).length})
              </Button>
            </>
          )
        }
      >
        {editRole ? (
          <div className="space-y-4">
            {roleError ? <Alert tone="error">{roleError}</Alert> : null}
            <SearchInput value={roleSearch} onChange={setRoleSearch} placeholder="Find a permission…" />
            <div className="scroll-area max-h-[56vh] space-y-4 overflow-y-auto pr-1">
              {filteredGroups.map((g) => (
                <section key={g.group}>
                  <h4 className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-ink-500">{g.group}</h4>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {g.items.map((p) => {
                      const locked = editRole.key === 'owner' || p.owner_only;
                      const checked = editRole.key === 'owner' ? true : p.owner_only ? false : rolePerms.has(p.key);
                      return (
                        <div key={p.key} className={cx('flex items-start gap-3 rounded-xl border px-3 py-2.5', checked && !locked ? 'border-brand-200 bg-brand-50/50' : locked ? 'border-ink-100 bg-ink-50/60' : 'border-ink-100 bg-white')}>
                          <input
                            id={`perm-${p.key}`}
                            type="checkbox"
                            checked={checked}
                            disabled={locked}
                            onChange={() => togglePerm(p.key, p.owner_only)}
                            className="mt-0.5 h-4 w-4 shrink-0 rounded border-ink-300 accent-brand-600 focus:ring-brand-500 disabled:opacity-50"
                          />
                          <label htmlFor={`perm-${p.key}`} className={cx('min-w-0 cursor-pointer select-none', locked && 'cursor-not-allowed')}>
                            <span className="flex flex-wrap items-center gap-1.5 text-[13px] font-bold text-ink-800">
                              {p.name}
                              {p.owner_only ? <Badge tone="violet">Owner only</Badge> : null}
                            </span>
                            <span className="mt-0.5 block text-[11px] leading-relaxed text-ink-500">{p.description}</span>
                          </label>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
              {filteredGroups.length === 0 ? <p className="py-8 text-center text-sm text-ink-500">No permissions match “{roleSearch}”.</p> : null}
            </div>
            {editRole.key !== 'owner' ? (
              <Alert tone="info">Remember: every new credit sale still needs the owner’s approval, even if a role can request credit sales. Permissions are checked on the server for every action.</Alert>
            ) : null}
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
