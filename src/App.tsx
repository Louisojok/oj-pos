import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Link, Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { Home, RefreshCw, ShieldAlert } from 'lucide-react';
import { useAuth } from './lib/auth';
import Layout from './components/Layout';
import { Button, Spinner } from './components/ui';
import LoginPage from './pages/Login';
import DashboardPage from './pages/Dashboard';
import PosPage from './pages/POS';
import SalesPage from './pages/Sales';
import ProductsPage from './pages/Products';
import CategoriesPage from './pages/Categories';
import InventoryPage from './pages/Inventory';
import CustomersPage from './pages/Customers';
import CreditPage from './pages/Credit';
import PurchasesPage from './pages/Purchases';
import SuppliersPage from './pages/Suppliers';
import ExpensesPage from './pages/Expenses';
import CashbookPage from './pages/Cashbook';
import ReportsPage from './pages/Reports';
import EmployeesPage from './pages/Employees';
import SyncCenterPage from './pages/SyncCenter';
import BackupsPage from './pages/Backups';
import SettingsPage from './pages/Settings';

function Splash() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-ink-50">
      <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-brand-400 to-brand-600 text-base font-black text-white shadow-lg shadow-brand-600/25">OJ</div>
      <div className="flex items-center gap-2 text-sm font-semibold text-ink-500">
        <Spinner /> Opening OJ Electronics POS…
      </div>
    </div>
  );
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <Splash />;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  return <>{children}</>;
}

function AccessDenied() {
  return (
    <div className="card mx-auto max-w-lg p-8 text-center">
      <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-50 text-amber-600">
        <ShieldAlert className="h-7 w-7" />
      </div>
      <h2 className="text-lg font-extrabold text-ink-900">You do not have access to this page</h2>
      <p className="mt-2 text-sm leading-relaxed text-ink-500">
        Your role does not include the permission for this page. If you need it for your work, ask the owner to update your role in Employees &amp; Roles.
      </p>
      <Link to="/" className="mt-5 inline-block">
        <Button icon={<Home className="h-4 w-4" />}>Go to my home page</Button>
      </Link>
    </div>
  );
}

function RequirePerm({ any, children }: { any: string[]; children: ReactNode }) {
  const { hasPerm } = useAuth();
  if (!any.some((p) => hasPerm(p))) return <AccessDenied />;
  return <>{children}</>;
}

function HomeRoute() {
  const { hasPerm } = useAuth();
  if (hasPerm('dashboard.view')) return <DashboardPage />;
  if (hasPerm('sales.process')) return <Navigate to="/pos" replace />;
  return (
    <div className="card mx-auto max-w-lg p-8 text-center">
      <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-50 text-brand-600">
        <ShieldAlert className="h-7 w-7" />
      </div>
      <h2 className="text-lg font-extrabold text-ink-900">Your account has no pages enabled yet</h2>
      <p className="mt-2 text-sm leading-relaxed text-ink-500">Ask the owner to give your role the permissions you need. You can still use Sync Center to check that this device is connected.</p>
      <Link to="/sync" className="mt-5 inline-block">
        <Button variant="outline" icon={<RefreshCw className="h-4 w-4" />}>Open Sync Center</Button>
      </Link>
    </div>
  );
}

function ReportsRoute({ auditOnly = false }: { auditOnly?: boolean }) {
  const { hasPerm } = useAuth();
  const onlyAudit = auditOnly || (!hasPerm('reports.view') && hasPerm('audit.view'));
  return <ReportsPage auditOnly={onlyAudit} />;
}

function NotFound() {
  return (
    <div className="card mx-auto max-w-lg p-8 text-center">
      <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-ink-100 text-ink-600">
        <Home className="h-7 w-7" />
      </div>
      <h2 className="text-lg font-extrabold text-ink-900">This page does not exist</h2>
      <p className="mt-2 text-sm text-ink-500">The address may be old, or the page moved. Use the menu to find what you need.</p>
      <Link to="/" className="mt-5 inline-block">
        <Button icon={<Home className="h-4 w-4" />}>Back to the shop</Button>
      </Link>
    </div>
  );
}

class AppErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('OJ Electronics POS crashed while drawing a screen:', error, info);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-ink-50 p-5">
          <div className="card w-full max-w-lg p-7 text-center">
            <h2 className="text-lg font-extrabold text-ink-900">Something went wrong on this screen</h2>
            <p className="mt-2 text-sm leading-relaxed text-ink-500">
              Your saved sales and queued changes are safe on this device. Reload the page to continue. If the problem repeats, open Sync Center after reloading and check for changes that need attention.
            </p>
            <p className="mt-3 break-words rounded-xl bg-ink-50 px-3 py-2 text-left font-mono text-[11px] text-ink-600">{String(this.state.error?.message || this.state.error)}</p>
            <Button className="mt-5" onClick={() => window.location.reload()} icon={<RefreshCw className="h-4 w-4" />}>
              Reload the app
            </Button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  return (
    <AppErrorBoundary>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route
          element={
            <RequireAuth>
              <Layout />
            </RequireAuth>
          }
        >
          <Route index element={<HomeRoute />} />
          <Route
            path="pos"
            element={
              <RequirePerm any={['sales.process']}>
                <PosPage />
              </RequirePerm>
            }
          />
          <Route
            path="sales"
            element={
              <RequirePerm any={['sales.view']}>
                <SalesPage />
              </RequirePerm>
            }
          />
          <Route
            path="products"
            element={
              <RequirePerm any={['products.view']}>
                <ProductsPage />
              </RequirePerm>
            }
          />
          <Route
            path="categories"
            element={
              <RequirePerm any={['categories.manage']}>
                <CategoriesPage />
              </RequirePerm>
            }
          />
          <Route
            path="inventory"
            element={
              <RequirePerm any={['inventory.view']}>
                <InventoryPage />
              </RequirePerm>
            }
          />
          <Route
            path="customers"
            element={
              <RequirePerm any={['customers.view', 'customers.manage']}>
                <CustomersPage />
              </RequirePerm>
            }
          />
          <Route
            path="credit"
            element={
              <RequirePerm any={['credit.request', 'credit.approve', 'credit.repay']}>
                <CreditPage />
              </RequirePerm>
            }
          />
          <Route
            path="purchases"
            element={
              <RequirePerm any={['purchases.view', 'purchases.manage']}>
                <PurchasesPage />
              </RequirePerm>
            }
          />
          <Route
            path="suppliers"
            element={
              <RequirePerm any={['suppliers.view', 'suppliers.manage']}>
                <SuppliersPage />
              </RequirePerm>
            }
          />
          <Route
            path="expenses"
            element={
              <RequirePerm any={['expenses.view', 'expenses.manage']}>
                <ExpensesPage />
              </RequirePerm>
            }
          />
          <Route
            path="cashbook"
            element={
              <RequirePerm any={['cashbook.view', 'cash.session']}>
                <CashbookPage />
              </RequirePerm>
            }
          />
          <Route
            path="reports"
            element={
              <RequirePerm any={['reports.view', 'audit.view']}>
                <ReportsRoute />
              </RequirePerm>
            }
          />
          <Route
            path="audit"
            element={
              <RequirePerm any={['audit.view']}>
                <ReportsRoute auditOnly />
              </RequirePerm>
            }
          />
          <Route
            path="employees"
            element={
              <RequirePerm any={['users.manage', 'roles.manage']}>
                <EmployeesPage />
              </RequirePerm>
            }
          />
          <Route path="sync" element={<SyncCenterPage />} />
          <Route
            path="backups"
            element={
              <RequirePerm any={['backups.manage']}>
                <BackupsPage />
              </RequirePerm>
            }
          />
          <Route
            path="settings"
            element={
              <RequirePerm any={['settings.manage']}>
                <SettingsPage />
              </RequirePerm>
            }
          />
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </AppErrorBoundary>
  );
}

export { Outlet };
