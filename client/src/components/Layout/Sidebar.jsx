import { NavLink, Link, useLocation } from 'react-router-dom';
import { useState } from 'react';
import { ChevronDown, PanelLeftClose, PanelLeftOpen, Search, LogOut } from 'lucide-react';
import { useAuthStore } from '../../store/authStore';
import { visibleNav, ROLE_LABELS, initials } from './navConfig';

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

export default function Sidebar({ mobileOpen, onClose, collapsed, onToggleCollapse, onOpenSearch, onLogout }) {
  const { user } = useAuthStore();
  const { pathname } = useLocation();
  const groups = visibleNav(user?.role);

  // Collapsible groups start closed unless they contain the current page.
  const [closed, setClosed] = useState(() => {
    const saved = JSON.parse(localStorage.getItem('sb-closed') || 'null');
    if (saved) return saved;
    return Object.fromEntries(groups.filter((g) => g.collapsible).map((g) => [g.section, true]));
  });
  const toggleGroup = (section) => {
    const next = { ...closed, [section]: !closed[section] };
    setClosed(next);
    localStorage.setItem('sb-closed', JSON.stringify(next));
  };

  return (
    <aside className={`sidebar ${collapsed ? 'collapsed' : ''} ${mobileOpen ? 'mobile-open' : ''}`} aria-label="Sidebar">
      <Link to="/" className="sb-brand" onClick={onClose}>
        <div className="sb-logo">A</div>
        <div className="sb-brand-text sb-hide-collapsed">
          <div className="sb-brand-name">Ashirwad</div>
          <div className="sb-brand-sub">Enterprises · IMS</div>
        </div>
      </Link>

      <button className="sb-search" onClick={onOpenSearch} title="Search (Ctrl+K)">
        <Search size={15} />
        <span className="sb-hide-collapsed">Search…</span>
        <kbd className="kbd sb-hide-collapsed">{isMac ? '⌘' : 'Ctrl'} K</kbd>
      </button>

      <nav className="sb-nav">
        {groups.map((group) => {
          const containsActive = group.items.some((i) => (i.path === '/' ? pathname === '/' : pathname.startsWith(i.path)));
          const isClosed = group.collapsible && closed[group.section] && !containsActive && !collapsed;
          return (
            <div key={group.section} className="sb-group">
              {group.collapsible ? (
                <button className={`sb-group-label ${isClosed ? 'closed' : ''}`} onClick={() => toggleGroup(group.section)}>
                  {group.section}
                  <ChevronDown size={13} />
                </button>
              ) : (
                <div className="sb-group-label">{group.section}</div>
              )}
              {!isClosed && group.items.map(({ label, path, icon: Icon }) => (
                <NavLink
                  key={path}
                  to={path}
                  end={path === '/' || path === '/attendance'}
                  className={({ isActive }) => `sidebar-item ${isActive ? 'active' : ''}`}
                  title={collapsed ? label : undefined}
                  onClick={onClose}
                >
                  <Icon />
                  <span>{label}</span>
                </NavLink>
              ))}
            </div>
          );
        })}
      </nav>

      <div className="sb-footer">
        <div className="sb-user">
          <div className="avatar" title={collapsed ? user?.name : undefined}>{initials(user?.name)}</div>
          <div className="sb-user-info sb-hide-collapsed">
            <div className="sb-user-name">{user?.name}</div>
            <div className="sb-user-role">{ROLE_LABELS[user?.role] || user?.role}</div>
          </div>
          <button className="icon-btn sb-hide-collapsed" onClick={onLogout} title="Sign out">
            <LogOut size={16} />
          </button>
        </div>
        <button
          className="sidebar-item sb-collapse-btn"
          onClick={onToggleCollapse}
          style={{ marginTop: 4, marginLeft: 0, marginRight: 0, width: '100%' }}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
          <span>Collapse</span>
        </button>
      </div>
    </aside>
  );
}
