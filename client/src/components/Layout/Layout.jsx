import { useCallback, useEffect, useState, Suspense } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence } from 'framer-motion';
import Sidebar from './Sidebar';
import Header from './Header';
import MobileBottomNav from './MobileBottomNav';
import CommandPalette from './CommandPalette';
import AIChatbot from '../Chatbot/AIChatbot';

// Ashirwad AI is switched off for now; set to true to bring it back.
const SHOW_AI = false;
import { useAuthStore } from '../../store/authStore';
import { findPage } from './navConfig';

// Pages that render their own title block (page-header) or a custom hero.
const SELF_TITLED = new Set(['/accounts', '/day-book', '/invoices', 
  '/', '/products', '/purchase-bills', '/download', '/settings', '/audit', '/customers', '/purchases', '/suppliers', '/low-stock',
  '/inventory', '/adjustments', '/categories', '/reports', '/users', '/challans',
]);

export default function Layout() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const { logout } = useAuthStore();
  const page = findPage(pathname) || { label: 'Ashirwad IMS', section: '' };

  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('sb-collapsed') === '1');

  const toggleCollapse = () => {
    setCollapsed((c) => { localStorage.setItem('sb-collapsed', c ? '0' : '1'); return !c; });
  };

  const handleLogout = useCallback(async () => {
    await logout();
    navigate('/login');
  }, [logout, navigate]);

  // Global ⌘K / Ctrl+K
  useEffect(() => {
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Keep the browser tab title in sync
  useEffect(() => {
    document.title = `${page.label} · Ashirwad IMS`;
  }, [page.label]);

  return (
    <div className="layout">
      <div className={`sidebar-overlay ${mobileOpen ? 'mobile-open' : ''}`} onClick={() => setMobileOpen(false)} />

      <Sidebar
        mobileOpen={mobileOpen}
        onClose={() => setMobileOpen(false)}
        collapsed={collapsed}
        onToggleCollapse={toggleCollapse}
        onOpenSearch={() => { setMobileOpen(false); setPaletteOpen(true); }}
        onLogout={handleLogout}
      />

      <div className="main-content">
        <Header
          page={page}
          onOpenMenu={() => setMobileOpen(true)}
          onOpenSearch={() => setPaletteOpen(true)}
          onLogout={handleLogout}
        />
        <main className="page-content">
          <div className="page-inner">
            {!SELF_TITLED.has(pathname) && page.subtitle && (
              <div className="page-intro">
                <h1>{page.label}</h1>
                <p>{page.subtitle}</p>
              </div>
            )}
            <AnimatePresence mode="wait">
              <Suspense fallback={<div className="page-loading" role="status" aria-label="Loading page"><span className="spinner" /></div>}>
                <Outlet key={pathname + search} />
              </Suspense>
            </AnimatePresence>
          </div>
        </main>
      </div>

      <MobileBottomNav onMore={() => setMobileOpen(true)} />
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} onLogout={handleLogout} />
      {SHOW_AI && <AIChatbot />}
    </div>
  );
}
