import {
  LayoutDashboard, Package, Tags, Truck, ShoppingCart, Users, FileText, BarChart3,
  Settings, ArrowLeftRight, UserCheck, ClipboardList, FileSpreadsheet, History,
  Fingerprint, UsersRound, MonitorSmartphone, Smartphone, MessageSquare, AlertTriangle, Receipt, Landmark, BookOpen, ReceiptText } from 'lucide-react';

/**
 * Single source of truth for navigation: used by the sidebar, the command palette
 * and the header breadcrumbs. `roles` limits visibility (the server enforces it too).
 */
export const NAV = [
  {
    section: 'Overview',
    items: [
      { label: 'Dashboard', path: '/', icon: LayoutDashboard, subtitle: 'Business overview at a glance' },
    ],
  },
  {
    section: 'Inventory',
    items: [
      { label: 'Products', path: '/products', icon: Package, subtitle: 'Your complete product catalog' },
      { label: 'Categories', path: '/categories', icon: Tags, subtitle: 'Organize products by category' },
      { label: 'Low Stock', path: '/low-stock', icon: AlertTriangle, subtitle: 'Products that need restocking' },
      { label: 'Stock Movements', path: '/inventory', icon: History, subtitle: 'Complete inventory ledger' },
      { label: 'Adjustments', path: '/adjustments', icon: ArrowLeftRight, subtitle: 'Correct stock discrepancies' },
    ],
  },
  {
    section: 'Purchasing',
    items: [
      { label: 'Purchase Orders', path: '/purchases', icon: ShoppingCart, subtitle: 'Orders and goods receiving' },
      { label: 'Suppliers', path: '/suppliers', icon: Truck, subtitle: 'Vendors and supplier contacts' },
      { label: 'Purchase Bills', path: '/purchase-bills', icon: Receipt, subtitle: 'Bills captured from WhatsApp', roles: ['ADMIN', 'MANAGER', 'ACCOUNTANT'] },
    ],
  },
  {
    section: 'Sales',
    items: [
      { label: 'Sales Invoices', path: '/invoices', icon: ReceiptText, subtitle: 'GST tax invoices' },
      { label: 'Delivery Challans', path: '/challans', icon: FileSpreadsheet, subtitle: 'Challans and sale orders' },
      { label: 'Customers', path: '/customers', icon: UserCheck, subtitle: 'Customer accounts' },
      { label: 'Complaints', path: '/complaints', icon: MessageSquare, subtitle: 'Past WhatsApp support tickets' },
    ],
  },
  {
    section: 'Accounts',
    items: [
      { label: 'Bank & Cash', path: '/accounts', icon: Landmark, subtitle: 'Bank accounts, cash and balances', roles: ['ADMIN', 'MANAGER', 'ACCOUNTANT'] },
      { label: 'Day Book', path: '/day-book', icon: BookOpen, subtitle: 'Payments, receipts and transfers', roles: ['ADMIN', 'MANAGER', 'ACCOUNTANT'] },
    ],
  },
  {
    section: 'Insights',
    items: [
      { label: 'Reports', path: '/reports', icon: BarChart3, subtitle: 'Analytics and business insights' },
    ],
  },
  {
    section: 'Attendance',
    collapsible: true,
    items: [
      { label: 'Live Attendance', path: '/attendance', icon: Fingerprint, subtitle: 'Live punch feed for today' },
      { label: 'Attendance Report', path: '/attendance/report', icon: FileText, subtitle: 'Date-range attendance analysis' },
      { label: 'Employees', path: '/attendance/employees', icon: UsersRound, subtitle: 'Employees on the biometric device' },
      { label: 'Devices', path: '/attendance/devices', icon: MonitorSmartphone, subtitle: 'Biometric attendance devices' },
    ],
  },
  {
    section: 'Administration',
    collapsible: true,
    items: [
      { label: 'Users', path: '/users', icon: Users, subtitle: 'Team access and roles', roles: ['ADMIN', 'MANAGER'] },
      { label: 'Audit Logs', path: '/audit', icon: ClipboardList, subtitle: 'System activity history', roles: ['ADMIN', 'MANAGER'] },
      { label: 'Settings', path: '/settings', icon: Settings, subtitle: 'Configure your system' },
      { label: 'Mobile App', path: '/download', icon: Smartphone, subtitle: 'Get the Android app' },
    ],
  },
];

export const canSee = (item, role) => !item.roles || item.roles.includes(role);

export const visibleNav = (role) =>
  NAV.map((g) => ({ ...g, items: g.items.filter((i) => canSee(i, role)) })).filter((g) => g.items.length);

export const ALL_PAGES = NAV.flatMap((g) => g.items.map((i) => ({ ...i, section: g.section })));

export const findPage = (pathname) => ALL_PAGES.find((p) => p.path === pathname);

export const ROLE_LABELS = {
  ADMIN: 'Administrator',
  MANAGER: 'Manager',
  WAREHOUSE_STAFF: 'Warehouse',
  ACCOUNTANT: 'Accountant',
  SALES_STAFF: 'Sales',
  STAFF: 'Staff',
};

export const initials = (name = '') =>
  name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') || '?';
