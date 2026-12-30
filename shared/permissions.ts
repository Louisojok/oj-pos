export interface PermissionDef {
  key: string;
  name: string;
  description: string;
  group_name: string;
  owner_only: boolean;
}

export const PERMISSIONS: PermissionDef[] = [
  { key: 'dashboard.view', name: 'View dashboard', description: 'See business performance cards and charts.', group_name: 'Overview', owner_only: false },
  { key: 'sales.process', name: 'Process sales', description: 'Use the POS screen and complete sales.', group_name: 'Sales', owner_only: false },
  { key: 'sales.view', name: 'View sales', description: 'See sales history and print receipts.', group_name: 'Sales', owner_only: false },
  { key: 'sales.view_all', name: 'View all sales', description: 'See sales made by every employee. Without it, only own sales are visible.', group_name: 'Sales', owner_only: false },
  { key: 'sales.discount', name: 'Give discounts', description: 'Apply a discount to a sale.', group_name: 'Sales', owner_only: false },
  { key: 'sales.price_override', name: 'Change sale price', description: 'Change the unit price of an item during a sale.', group_name: 'Sales', owner_only: false },
  { key: 'sales.refund', name: 'Refund a sale', description: 'Reverse a completed sale, return its items to stock and pay the money back.', group_name: 'Sales', owner_only: false },
  { key: 'products.view', name: 'View products', description: 'Search and view products and stock levels.', group_name: 'Products', owner_only: false },
  { key: 'products.manage', name: 'Manage products', description: 'Add, edit, archive and import products.', group_name: 'Products', owner_only: false },
  { key: 'prices.change', name: 'Change selling prices', description: 'Change purchase, selling and wholesale prices of existing products.', group_name: 'Products', owner_only: false },
  { key: 'categories.manage', name: 'Manage categories', description: 'Create, edit and deactivate categories and subcategories.', group_name: 'Products', owner_only: false },
  { key: 'fields.manage', name: 'Manage custom product fields', description: 'Define extra product fields without changing code.', group_name: 'Products', owner_only: true },
  { key: 'inventory.view', name: 'View inventory', description: 'See stock balances and stock movements.', group_name: 'Inventory', owner_only: false },
  { key: 'inventory.manage', name: 'Manage inventory', description: 'Adjust stock, record damage, returns and stocktakes.', group_name: 'Inventory', owner_only: false },
  { key: 'customers.view', name: 'View customers', description: 'See customer records, balances and statements.', group_name: 'Customers', owner_only: false },
  { key: 'customers.manage', name: 'Manage customers', description: 'Register and edit customers.', group_name: 'Customers', owner_only: false },
  { key: 'credit.request', name: 'Request credit sales', description: 'Submit a credit sale for owner approval.', group_name: 'Credit', owner_only: false },
  { key: 'credit.repay', name: 'Receive debt repayments', description: 'Record customer repayments against outstanding credit.', group_name: 'Credit', owner_only: false },
  { key: 'credit.approve', name: 'Approve credit sales', description: 'Approve or reject credit sale requests and repayments over limit.', group_name: 'Credit', owner_only: true },
  { key: 'suppliers.view', name: 'View suppliers', description: 'See supplier records and balances.', group_name: 'Purchases', owner_only: false },
  { key: 'suppliers.manage', name: 'Manage suppliers', description: 'Register and edit suppliers.', group_name: 'Purchases', owner_only: false },
  { key: 'purchases.view', name: 'View purchases', description: 'See purchase history and supplier invoices.', group_name: 'Purchases', owner_only: false },
  { key: 'purchases.manage', name: 'Manage purchases', description: 'Record purchases, purchase returns and supplier payments.', group_name: 'Purchases', owner_only: false },
  { key: 'expenses.view', name: 'View expenses', description: 'See recorded business expenses.', group_name: 'Finance', owner_only: false },
  { key: 'expenses.manage', name: 'Manage expenses', description: 'Record, edit and reverse business expenses.', group_name: 'Finance', owner_only: false },
  { key: 'cash.session', name: 'Open and close cash session', description: 'Open and close own cash session and reconcile counted cash.', group_name: 'Finance', owner_only: false },
  { key: 'cashbook.view', name: 'View cashbook', description: 'See all cash, mobile money and bank entries and reconciliations.', group_name: 'Finance', owner_only: false },
  { key: 'cashbook.manage', name: 'Manage cashbook', description: 'Record withdrawals, deposits and other cashbook entries.', group_name: 'Finance', owner_only: false },
  { key: 'cashbook.approve', name: 'Approve cash reconciliation', description: 'Approve cash shortages, surpluses and reconciliation records.', group_name: 'Finance', owner_only: true },
  { key: 'reports.view', name: 'View reports', description: 'View business and financial reports and export them.', group_name: 'Reports', owner_only: false },
  { key: 'audit.view', name: 'View audit log', description: 'Review the audit trail of important actions.', group_name: 'Administration', owner_only: true },
  { key: 'users.manage', name: 'Manage employees', description: 'Create, edit, deactivate employees and assign roles.', group_name: 'Administration', owner_only: true },
  { key: 'roles.manage', name: 'Manage role permissions', description: 'Configure what managers and attendants can do.', group_name: 'Administration', owner_only: true },
  { key: 'settings.manage', name: 'Manage system settings', description: 'Change business, receipt, tax and system preferences.', group_name: 'Administration', owner_only: true },
  { key: 'branches.manage', name: 'Manage branches', description: 'Add and edit business branches.', group_name: 'Administration', owner_only: true },
  { key: 'backups.manage', name: 'Manage backups', description: 'Create, verify, download and restore backups.', group_name: 'Administration', owner_only: true }
];

export const OWNER_ONLY_PERMISSIONS = new Set(PERMISSIONS.filter((p) => p.owner_only).map((p) => p.key));

export const DEFAULT_ROLE_PERMISSIONS: Record<'manager' | 'attendant', string[]> = {
  manager: [
    'dashboard.view',
    'sales.process',
    'sales.view',
    'sales.view_all',
    'sales.discount',
    'sales.refund',
    'products.view',
    'products.manage',
    'categories.manage',
    'inventory.view',
    'inventory.manage',
    'customers.view',
    'customers.manage',
    'credit.request',
    'credit.repay',
    'suppliers.view',
    'purchases.view',
    'purchases.manage',
    'expenses.view',
    'expenses.manage',
    'cash.session',
    'cashbook.view',
    'cashbook.manage',
    'reports.view'
  ],
  attendant: [
    'sales.process',
    'sales.view',
    'products.view',
    'inventory.view',
    'customers.view',
    'customers.manage',
    'credit.request',
    'cash.session'
  ]
};

export const ROLE_IDS = {
  owner: '10000000-0000-4000-8000-000000000001',
  manager: '10000000-0000-4000-8000-000000000002',
  attendant: '10000000-0000-4000-8000-000000000003'
} as const;

export const PERMISSION_LABELS: Record<string, string> = Object.fromEntries(PERMISSIONS.map((p) => [p.key, p.name]));
