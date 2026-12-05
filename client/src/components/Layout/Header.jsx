import { useEffect, useState, useCallback } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Bell, LogOut, Settings, Sun, Moon, Search, Menu, ChevronDown, Smartphone, PackageX, CheckCircle2 } from 'lucide-react';
import { useAuthStore } from '../../store/authStore';
import { useThemeStore } from '../../store/themeStore';
import api from '../../utils/api';
import { ROLE_LABELS, initials } from './navConfig';

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

export default function Header({ page, onOpenMenu, onOpenSearch, onLogout }) {
  const { user } = useAuthStore();
  const { theme, toggleTheme } = useThemeStore();
  const navigate = useNavigate();
  const [menu, setMenu] = useState(null); // 'user' | 'notif' | null
  const [lowStock, setLowStock] = useState([]);

  const loadAlerts = useCallback(async () => {
    try {
      const { data } = await api.get('/products/low-stock');
      setLowStock(Array.isArray(data) ? data : []);
    } catch { /* non-critical */ }
  }, []);

  useEffect(() => {
    loadAlerts();
    const t = setInterval(loadAlerts, 5 * 60 * 1000);
    return () => clearInterval(t);
  }, [loadAlerts]);

  const toggle = (name) => {
    setMenu((m) => (m === name ? null : name));
    if (name === 'notif') loadAlerts();
  };
  const go = (path) => { setMenu(null); navigate(path); };

  return (
    <header className="header">
      <div className="header-left">
        <button className="icon-btn header-menu-btn" onClick={onOpenMenu} aria-label="Open menu">
          <Menu size={19} />
        </button>
        <div className="crumbs">
          {page.section && <><span className="crumbs-section">{page.section}</span><span className="crumbs-sep">/</span></>}
          <span className="crumbs-page">{page.label}</span>
        </div>
      </div>

      <div className="header-right">
        <button className="header-search" onClick={onOpenSearch}>
          <Search size={15} />
          <span>Search or jump to…</span>
          <kbd className="kbd">{isMac ? '⌘' : 'Ctrl'} K</kbd>
        </button>
        <button className="icon-btn hide-desktop" onClick={onOpenSearch} aria-label="Search">
          <Search size={18} />
        </button>

        <button className="icon-btn" onClick={toggleTheme} title={theme === 'dark' ? 'Light mode' : 'Dark mode'} aria-label="Toggle theme">
          {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
        </button>

        {/* Notifications: low-stock alerts */}
        <div className="dropdown">
          <button className={`icon-btn ${menu === 'notif' ? 'active' : ''}`} onClick={() => toggle('notif')} aria-label="Notifications">
            <Bell size={18} />
            {lowStock.length > 0 && <span className="notif-count">{lowStock.length > 9 ? '9+' : lowStock.length}</span>}
          </button>
          {menu === 'notif' && (
            <>
              <div className="popover-backdrop" onClick={() => setMenu(null)} />
              <div className="popover" style={{ width: 340 }}>
                <div className="popover-head">
                  <div className="popover-title">Stock alerts</div>
                  <div className="popover-sub">
                    {lowStock.length ? `${lowStock.length} product${lowStock.length > 1 ? 's' : ''} at or below minimum stock` : 'Everything is well stocked'}
                  </div>
                </div>
                <div className="popover-body">
                  {lowStock.length === 0 ? (
                    <div className="empty-state" style={{ padding: '28px 16px' }}>
                      <CheckCircle2 size={28} style={{ color: 'var(--green)', opacity: 1 }} />
                      <p>No low-stock products</p>
                    </div>
                  ) : lowStock.slice(0, 8).map((p) => (
                    <div key={p.id} className="notif-item" onClick={() => go('/low-stock')}>
                      <div className="cmdk-item-icon" style={{ color: p.currentStock <= 0 ? 'var(--red)' : 'var(--yellow)' }}>
                        <PackageX size={15} />
                      </div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="truncate" style={{ fontWeight: 600 }}>{p.name}</div>
                        <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{p.category_name || 'Uncategorized'}</div>
                      </div>
                      <span className={`badge ${p.currentStock <= 0 ? 'badge-red' : 'badge-yellow'}`}>
                        {p.currentStock <= 0 ? 'Out' : `${p.currentStock} left`}
                      </span>
                    </div>
                  ))}
                </div>
                {lowStock.length > 0 && (
                  <div className="popover-foot">
                    <button className="btn btn-secondary btn-sm btn-block" onClick={() => go('/low-stock')}>View all low-stock items</button>
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* User menu */}
        <div className="dropdown">
          <button className="header-user" onClick={() => toggle('user')} aria-label="Account menu">
            <div className="avatar avatar-sm">{initials(user?.name)}</div>
            <span className="header-user-name">{user?.name?.split(' ')[0]}</span>
            <ChevronDown size={14} className="hide-mobile" style={{ color: 'var(--text-muted)' }} />
          </button>
          {menu === 'user' && (
            <>
              <div className="popover-backdrop" onClick={() => setMenu(null)} />
              <div className="dropdown-menu" style={{ minWidth: 240 }}>
                <div style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '10px 10px 12px' }}>
                  <div className="avatar avatar-lg">{initials(user?.name)}</div>
                  <div style={{ minWidth: 0 }}>
                    <div className="truncate" style={{ fontWeight: 600, fontSize: 13.5 }}>{user?.name}</div>
                    <div className="truncate" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{user?.email}</div>
                    <span className="badge badge-blue" style={{ marginTop: 6 }}>{ROLE_LABELS[user?.role] || user?.role}</span>
                  </div>
                </div>
                <div className="dropdown-sep" />
                <button className="dropdown-item" onClick={() => go('/settings')}><Settings size={15} /> Settings</button>
                <Link className="dropdown-item" to="/download" onClick={() => setMenu(null)}><Smartphone size={15} /> Get the mobile app</Link>
                <button className="dropdown-item" onClick={() => { toggleTheme(); setMenu(null); }}>
                  {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />} {theme === 'dark' ? 'Light mode' : 'Dark mode'}
                </button>
                <div className="dropdown-sep" />
                <button className="dropdown-item danger" onClick={() => { setMenu(null); onLogout(); }}><LogOut size={15} /> Sign out</button>
              </div>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
