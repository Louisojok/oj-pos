import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { ChevronDown, CloudOff, KeyRound, LogOut, Menu, PanelLeftClose, PanelLeftOpen, Plus, RefreshCw, Search, Store, X } from 'lucide-react';
import { hasAnyPermission, hasPermission, useAuth } from '../lib/auth';
import { NAV_GROUPS, NAV_ITEMS } from '../lib/navigation';
import { countOutbox, useSnapshot } from '../lib/db';
import { useSync } from '../lib/syncContext';
import { apiFetch } from '../lib/api';
import { useToast } from './toast';
import CommandPalette from './CommandPalette';
import { Alert, Button, ConfirmDialog, Input, Modal, Skeleton, cx, initials } from './ui';

const STATUS_META: Record<string, { label: string; className: string; dot: string }> = {
  online: { label: 'ONLINE', className: 'border-mint-200 bg-mint-50 text-mint-800 hover:bg-mint-100', dot: 'bg-mint-500' },
  offline: { label: 'OFFLINE', className: 'border-ink-200 bg-white text-ink-600 hover:bg-ink-50', dot: 'bg-ink-400' },
  syncing: { label: 'SYNCING', className: 'border-sky-200 bg-sky-50 text-sky-800 hover:bg-sky-100', dot: 'bg-sky-500 animate-pulse' },
  pending: { label: 'PENDING', className: 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100', dot: 'bg-amber-500' },
  error: { label: 'ERROR', className: 'border-red-200 bg-red-50 text-red-800 hover:bg-red-100', dot: 'bg-red-500' }
};

function SyncPill() {
  const { status, outboxCount, issues } = useSync();
  const navigate = useNavigate();
  const meta = STATUS_META[status];
  const count = status === 'error' ? issues.length + outboxCount : outboxCount;
  return (
    <button
      type="button"
      onClick={() => navigate('/sync')}
      className={cx('inline-flex h-9 items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-extrabold tracking-wide transition sm:px-3', meta.className)}
      title="Open sync status"
    >
      <span className={cx('h-2 w-2 rounded-full', meta.dot)} />
      <span>{meta.label}</span>
      {count > 0 ? <span className="rounded-full bg-black/10 px-1.5 py-0.5 text-[10px]">{count}</span> : null}
    </button>
  );
}

function ChangePasswordModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const toast = useToast();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setCurrent('');
      setNext('');
      setConfirm('');
      setError(null);
    }
  }, [open]);

  const submit = async () => {
    setError(null);
    if (next.length < 8) return setError('New password must be at least 8 characters.');
    if (next !== confirm) return setError('The new passwords do not match.');
    setBusy(true);
    try {
      await apiFetch('/api/auth/change-password', { method: 'POST', body: JSON.stringify({ current_password: current, new_password: next }) });
      toast.success('Your password was changed. Other sessions were signed out.');
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Could not change the password.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Change your password"
      subtitle="Use at least 8 characters. You will stay signed in on this device."
      size="sm"
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} loading={busy} icon={<KeyRound className="h-4 w-4" />}>
            Change password
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {error ? <Alert tone="error">{error}</Alert> : null}
        <Input label="Current password" type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" required />
        <Input label="New password" type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" required />
        <Input label="Confirm new password" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required />
        <p className="text-xs text-ink-500">Changing your password needs an internet connection. It is not saved in the offline queue.</p>
      </div>
    </Modal>
  );
}

function FirstSyncGate() {
  const { syncNow, status, lastError, syncing } = useSync();
  const { logout, online } = useAuth();
  const { loading } = useSnapshot();
  if (loading) {
    return (
      <div aria-busy="true" aria-label="Opening local data store">
        <div className="mb-5 space-y-2">
          <Skeleton className="h-8 w-56" />
          <Skeleton className="h-4 w-80 max-w-full" />
        </div>
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="card p-5">
              <Skeleton className="h-3 w-24" />
              <Skeleton className="mt-3 h-7 w-32" />
              <Skeleton className="mt-2 h-3 w-20" />
            </div>
          ))}
        </div>
        <div className="mt-4 grid gap-4 lg:grid-cols-3">
          <div className="card p-5 lg:col-span-2">
            <Skeleton className="h-5 w-48" />
            <Skeleton className="mt-4 h-[220px] w-full" />
          </div>
          <div className="card p-5">
            <Skeleton className="h-5 w-40" />
            <Skeleton className="mt-4 h-[220px] w-full" />
          </div>
        </div>
        <p className="mt-5 text-center text-sm font-medium text-ink-500">Opening local data store…</p>
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-lg py-16">
      <div className="card p-8 text-center">
        <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-50 text-brand-600">{online ? <RefreshCw className={cx('h-6 w-6', syncing && 'animate-spin')} /> : <CloudOff className="h-6 w-6" />}</div>
        <h2 className="text-lg font-extrabold text-ink-900">{online ? 'Getting your shop data ready' : 'This device has not been set up yet'}</h2>
        <p className="mt-2 text-sm leading-relaxed text-ink-500">
          {online
            ? 'The first sync downloads products, customers and settings to this device so the POS can work offline later.'
            : 'Connect to the internet once and sign in. The first sync will store the shop data on this device for offline use.'}
        </p>
        {lastError ? (
          <div className="mt-4">
            <Alert tone="warning">{lastError}</Alert>
          </div>
        ) : null}
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          <Button onClick={() => void syncNow()} loading={syncing} icon={<RefreshCw className="h-4 w-4" />} disabled={!online}>
            Try sync now
          </Button>
          <Button variant="outline" onClick={() => void logout()}>
            Sign out
          </Button>
        </div>
      </div>
    </div>
  );
}

export default function Layout() {
  const { user, logout, refreshUser } = useAuth();
  const { snapshot } = useSnapshot();
  const { outboxCount } = useSync();
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [logoutConfirm, setLogoutConfirm] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [collapsed, setCollapsedState] = useState(() => {
    try {
      return localStorage.getItem('oj_sidebar_collapsed') === '1';
    } catch {
      return false;
    }
  });
  const menuRef = useRef<HTMLDivElement>(null);

  const setCollapsed = (value: boolean) => {
    setCollapsedState(value);
    try {
      localStorage.setItem('oj_sidebar_collapsed', value ? '1' : '0');
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const canOpen = (item: (typeof NAV_ITEMS)[number]) => !item.perm?.length || hasAnyPermission(user, item.perm);
  const canQuickSale = hasPermission(user, 'sales.process');
  const visibleNav = useMemo(() => NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter(canOpen) })).filter((g) => g.items.length > 0), [user]);
  const closePalette = useCallback(() => setPaletteOpen(false), []);

  const pageTitle = useMemo(() => {
    const match = NAV_ITEMS.find((item) => (item.to === '/' ? location.pathname === '/' : location.pathname.startsWith(item.to)));
    return match?.label ?? 'OJ Electronics POS';
  }, [location.pathname]);

  useEffect(() => {
    setDrawerOpen(false);
    setMenuOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, []);

  const doLogout = async () => {
    setLoggingOut(true);
    try {
      await logout();
      navigate('/login', { replace: true });
    } finally {
      setLoggingOut(false);
      setLogoutConfirm(false);
    }
  };

  const handleLogoutClick = async () => {
    setMenuOpen(false);
    const pending = await countOutbox().catch(() => 0);
    if (pending > 0) setLogoutConfirm(true);
    else void doLogout();
  };

  const branchName = snapshot?.branches.find((b) => b.id === snapshot.default_branch_id)?.name || 'Alero Main Shop';

  const renderSidebar = (rail: boolean) => (
    <div className="flex h-full flex-col bg-ink-900 text-white">
      <div className={cx('flex items-center gap-3 pt-5', rail ? 'justify-center px-2 pb-4' : 'px-5 pb-4')}>
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-brand-400 to-brand-600 text-sm font-black tracking-tight text-white shadow-lg shadow-brand-900/40">OJ</div>
        {!rail ? (
          <>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[15px] font-extrabold leading-tight tracking-tight">OJ Electronics</p>
              <p className="truncate text-[11px] font-medium text-ink-300">POS &amp; Business Manager</p>
            </div>
            <button type="button" onClick={() => setDrawerOpen(false)} className="ml-auto rounded-lg p-2 text-ink-300 hover:bg-white/10 hover:text-white lg:hidden" aria-label="Close menu">
              <X className="h-5 w-5" />
            </button>
          </>
        ) : null}
      </div>
      {canQuickSale ? (
        rail ? (
          <div className="flex justify-center pb-3">
            <Link to="/pos" title="New sale" aria-label="New sale" className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-600 text-white shadow-lg shadow-brand-900/30 transition hover:bg-brand-500">
              <Plus className="h-5 w-5" />
            </Link>
          </div>
        ) : (
          <div className="px-4 pb-4">
            <Link to="/pos" className="flex h-10 items-center justify-center gap-2 rounded-xl bg-brand-600 text-sm font-bold text-white shadow-lg shadow-brand-900/30 transition hover:bg-brand-500">
              <Plus className="h-4 w-4" /> New sale
            </Link>
          </div>
        )
      ) : null}
      <nav className={cx('scroll-area flex-1 overflow-y-auto pb-4', rail ? 'px-2' : 'px-3')} aria-label="Main menu">
        {visibleNav.map((group, groupIdx) => (
          <div key={group.group} className={cx(rail ? cx('mb-2 pt-2', groupIdx > 0 && 'border-t border-white/[0.07]') : 'mb-4')}>
            {!rail ? <p className="mb-1.5 px-3 text-[10px] font-bold uppercase tracking-[0.16em] text-ink-400">{group.group}</p> : null}
            <div className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = item.icon;
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.end}
                    title={rail ? item.label : undefined}
                    aria-label={item.label}
                    className={({ isActive }) =>
                      cx(
                        'group relative flex items-center rounded-xl text-[13.5px] font-semibold transition',
                        rail ? 'justify-center px-2 py-2.5' : 'gap-3 px-3 py-2.5',
                        isActive ? 'bg-brand-500/20 text-white' : 'text-ink-200 hover:bg-white/5 hover:text-white'
                      )
                    }
                  >
                    {({ isActive }) => (
                      <>
                        {isActive ? <span className="absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-brand-400" /> : null}
                        <Icon className={cx('h-[18px] w-[18px] shrink-0', isActive ? 'text-brand-300' : 'text-ink-400 group-hover:text-ink-200')} />
                        {!rail ? <span className="truncate">{item.label}</span> : null}
                      </>
                    )}
                  </NavLink>
                );
              })}
            </div>
          </div>
        ))}
      </nav>
      <div className={cx('border-t border-white/10', rail ? 'px-2 py-3' : 'px-4 py-3.5')}>
        {rail ? (
          <div className="flex flex-col items-center gap-2">
            <div title={user?.name} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-500/25 text-xs font-bold text-white">
              {initials(user?.name)}
            </div>
            <button type="button" onClick={() => setCollapsed(false)} title="Expand menu" aria-label="Expand menu" className="hidden rounded-lg p-2 text-ink-300 hover:bg-white/10 hover:text-white lg:inline-flex">
              <PanelLeftOpen className="h-4 w-4" />
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/10 text-xs font-bold text-white">{initials(user?.name)}</div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-bold">{user?.name}</p>
              <p className="truncate text-[11px] text-ink-300">{user?.role_name}</p>
            </div>
            <button type="button" onClick={() => setCollapsed(true)} title="Collapse menu" aria-label="Collapse menu" className="hidden rounded-lg p-2 text-ink-300 hover:bg-white/10 hover:text-white lg:inline-flex">
              <PanelLeftClose className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-ink-50">
      {/* Desktop sidebar */}
      <aside className={cx('fixed inset-y-0 left-0 z-30 hidden transition-[width] duration-200 lg:block', collapsed ? 'w-[76px]' : 'w-64')}>{renderSidebar(collapsed)}</aside>

      {/* Mobile drawer */}
      {drawerOpen ? (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-ink-900/60 backdrop-blur-sm animate-fade-in" onClick={() => setDrawerOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-[280px] max-w-[86vw] shadow-pop animate-fade-in">{renderSidebar(false)}</aside>
        </div>
      ) : null}

      <div className={cx('transition-[padding] duration-200', collapsed ? 'lg:pl-[76px]' : 'lg:pl-64')}>
        <header className="sticky top-0 z-20 border-b border-ink-100 bg-white/85 backdrop-blur-lg">
          <div className="flex h-16 items-center gap-3 px-4 sm:px-6 lg:px-8">
            <button type="button" onClick={() => setDrawerOpen(true)} className="rounded-xl border border-ink-200 p-2 text-ink-600 hover:bg-ink-50 lg:hidden" aria-label="Open menu">
              <Menu className="h-5 w-5" />
            </button>
            <div className="min-w-0 flex-1">
              <p className="truncate text-base font-extrabold tracking-tight text-ink-900 sm:text-lg">{pageTitle}</p>
              <p className="hidden items-center gap-1.5 truncate text-xs text-ink-500 sm:flex">
                <Store className="h-3.5 w-3.5" /> {branchName}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPaletteOpen(true)}
                className="hidden h-9 w-56 items-center gap-2 rounded-xl border border-ink-200 bg-white px-3 text-left text-xs font-medium text-ink-400 transition hover:border-ink-300 hover:text-ink-600 md:flex xl:w-72"
                aria-label="Search products, customers and pages"
              >
                <Search className="h-4 w-4 shrink-0" />
                <span className="flex-1 truncate">Search products, customers…</span>
                <kbd className="rounded-md border border-ink-200 bg-ink-50 px-1.5 py-0.5 font-sans text-[10px] font-bold text-ink-500">Ctrl K</kbd>
              </button>
              <button type="button" onClick={() => setPaletteOpen(true)} className="rounded-xl border border-ink-200 bg-white p-2 text-ink-600 hover:bg-ink-50 md:hidden" aria-label="Search">
                <Search className="h-5 w-5" />
              </button>
              <SyncPill />
              <div className="relative" ref={menuRef}>
                <button
                  type="button"
                  onClick={() => setMenuOpen((v) => !v)}
                  className="flex items-center gap-2 rounded-xl border border-ink-200 bg-white py-1.5 pl-1.5 pr-2 text-left transition hover:bg-ink-50"
                  aria-label="Account menu"
                >
                  <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-ink-900 text-xs font-bold text-white">{initials(user?.name)}</span>
                  <span className="hidden max-w-[130px] md:block">
                    <span className="block truncate text-xs font-bold text-ink-800">{user?.name}</span>
                    <span className="block truncate text-[10px] text-ink-500">{user?.role_name}</span>
                  </span>
                  <ChevronDown className="h-4 w-4 text-ink-400" />
                </button>
                {menuOpen ? (
                  <div className="absolute right-0 top-12 z-30 w-64 overflow-hidden rounded-2xl border border-ink-100 bg-white shadow-pop animate-fade-in">
                    <div className="border-b border-ink-100 px-4 py-3">
                      <p className="truncate text-sm font-bold text-ink-900">{user?.name}</p>
                      <p className="truncate text-xs text-ink-500">{user?.email}</p>
                      <span className="mt-1.5 inline-flex rounded-full bg-brand-50 px-2 py-0.5 text-[10px] font-bold text-brand-700">{user?.role_name}</span>
                    </div>
                    <div className="p-1.5">
                      <button type="button" onClick={() => { setMenuOpen(false); void refreshUser().then(() => toast.info('Your permissions are refreshed.')); }} className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-ink-700 hover:bg-ink-50">
                        <RefreshCw className="h-4 w-4 text-ink-400" /> Refresh my permissions
                      </button>
                      <button type="button" onClick={() => { setMenuOpen(false); setPasswordOpen(true); }} className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-ink-700 hover:bg-ink-50">
                        <KeyRound className="h-4 w-4 text-ink-400" /> Change password
                      </button>
                      <button type="button" onClick={() => void handleLogoutClick()} className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-semibold text-red-600 hover:bg-red-50">
                        <LogOut className="h-4 w-4" /> Sign out
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1500px] px-4 py-5 sm:px-6 sm:py-6 lg:px-8">
          {snapshot ? <Outlet /> : <FirstSyncGate />}
        </main>
      </div>

      <CommandPalette open={paletteOpen} onClose={closePalette} />
      <ChangePasswordModal open={passwordOpen} onClose={() => setPasswordOpen(false)} />
      <ConfirmDialog
        open={logoutConfirm}
        onClose={() => setLogoutConfirm(false)}
        onConfirm={doLogout}
        loading={loggingOut}
        title="You have unsynced changes"
        confirmLabel="Sign out anyway"
        message={
          <div className="space-y-2">
            <p>
              {outboxCount} change{outboxCount === 1 ? '' : 's'} on this device {outboxCount === 1 ? 'has' : 'have'} not reached the server yet.
            </p>
            <p>They stay saved on this device. Sign in again as the same employee, while online, to sync them. Another employee cannot sync these changes.</p>
          </div>
        }
      />
    </div>
  );
}
