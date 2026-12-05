import { NavLink } from 'react-router-dom';
import { LayoutDashboard, Package, FileSpreadsheet, ShoppingCart, Menu } from 'lucide-react';

const NAV_ITEMS = [
  { to: '/', icon: LayoutDashboard, label: 'Home', end: true },
  { to: '/products', icon: Package, label: 'Products' },
  { to: '/challans', icon: FileSpreadsheet, label: 'Challans' },
  { to: '/purchases', icon: ShoppingCart, label: 'Purchases' },
];

export default function MobileBottomNav({ onMore }) {
  return (
    <nav className="mobile-bottom-nav" aria-label="Main navigation">
      {NAV_ITEMS.map(({ to, icon: Icon, label, end }) => (
        <NavLink key={to} to={to} end={end} className={({ isActive }) => `mobile-nav-item${isActive ? ' active' : ''}`}>
          <Icon size={21} strokeWidth={1.9} />
          <span>{label}</span>
        </NavLink>
      ))}
      <button className="mobile-nav-item" onClick={onMore}>
        <Menu size={21} strokeWidth={1.9} />
        <span>More</span>
      </button>
    </nav>
  );
}
