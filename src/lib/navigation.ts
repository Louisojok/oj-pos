import {
  ArrowLeftRight,
  BadgeCheck,
  Boxes,
  DatabaseBackup,
  FileBarChart2,
  FolderTree,
  LayoutDashboard,
  Package,
  ReceiptText,
  RefreshCw,
  ScrollText,
  Settings,
  ShieldCheck,
  ShoppingBasket,
  Truck,
  Users,
  Wallet,
  Warehouse,
  type LucideIcon
} from 'lucide-react';

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** Any one of these permissions opens the page. Empty or missing means every signed-in user. */
  perm?: string[];
  end?: boolean;
  /** Extra search words for the command palette. */
  keywords?: string;
}

export interface NavGroup {
  group: string;
  items: NavItem[];
}

export const NAV_GROUPS: NavGroup[] = [
  {
    group: 'Selling',
    items: [
      { to: '/', label: 'Dashboard', icon: LayoutDashboard, perm: ['dashboard.view'], end: true, keywords: 'home overview' },
      { to: '/pos', label: 'Point of Sale', icon: ShoppingBasket, perm: ['sales.process'], keywords: 'sell till checkout new sale' },
      { to: '/sales', label: 'Sales & Receipts', icon: ReceiptText, perm: ['sales.view'], keywords: 'receipts refund history invoices' }
    ]
  },
  {
    group: 'Stock',
    items: [
      { to: '/products', label: 'Products', icon: Package, perm: ['products.view'], keywords: 'stock items prices' },
      { to: '/categories', label: 'Categories', icon: FolderTree, perm: ['categories.manage'], keywords: 'groups subcategories' },
      { to: '/inventory', label: 'Inventory', icon: Warehouse, perm: ['inventory.view'], keywords: 'stock adjustments stocktake' }
    ]
  },
  {
    group: 'Customers & Credit',
    items: [
      { to: '/customers', label: 'Customers', icon: Users, perm: ['customers.view', 'customers.manage'], keywords: 'clients debtors' },
      { to: '/credit', label: 'Credit & Approvals', icon: BadgeCheck, perm: ['credit.request', 'credit.approve', 'credit.repay'], keywords: 'debt approvals repayments' }
    ]
  },
  {
    group: 'Buying',
    items: [
      { to: '/purchases', label: 'Purchases', icon: Truck, perm: ['purchases.view', 'purchases.manage'], keywords: 'supplier orders buying' },
      { to: '/suppliers', label: 'Suppliers', icon: Boxes, perm: ['suppliers.view', 'suppliers.manage'], keywords: 'vendors' }
    ]
  },
  {
    group: 'Money',
    items: [
      { to: '/expenses', label: 'Expenses', icon: Wallet, perm: ['expenses.view', 'expenses.manage'], keywords: 'costs spending' },
      { to: '/cashbook', label: 'Cashbook', icon: ArrowLeftRight, perm: ['cashbook.view', 'cash.session'], keywords: 'cash drawer session close shift' },
      { to: '/reports', label: 'Reports', icon: FileBarChart2, perm: ['reports.view', 'audit.view'], keywords: 'profit sales report export' }
    ]
  },
  {
    group: 'System',
    items: [
      { to: '/employees', label: 'Employees & Roles', icon: ShieldCheck, perm: ['users.manage', 'roles.manage'], keywords: 'staff users permissions' },
      { to: '/audit', label: 'Audit Log', icon: ScrollText, perm: ['audit.view'], keywords: 'history trail' },
      { to: '/sync', label: 'Sync Center', icon: RefreshCw, keywords: 'offline pending conflicts' },
      { to: '/backups', label: 'Backups', icon: DatabaseBackup, perm: ['backups.manage'], keywords: 'restore export' },
      { to: '/settings', label: 'Settings', icon: Settings, perm: ['settings.manage'], keywords: 'business receipt tax' }
    ]
  }
];

export const NAV_ITEMS: NavItem[] = NAV_GROUPS.flatMap((g) => g.items);
