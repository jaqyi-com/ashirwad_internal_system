import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, Package, CornerDownLeft, ArrowUp, ArrowDown, Sun, Moon, LogOut } from 'lucide-react';
import api from '../../utils/api';
import { useAuthStore } from '../../store/authStore';
import { useThemeStore } from '../../store/themeStore';
import { ALL_PAGES, canSee } from './navConfig';
import { formatNumber } from '../../utils/helpers';

export default function CommandPalette({ open, onClose, onLogout }) {
  const navigate = useNavigate();
  const { user } = useAuthStore();
  const { theme, toggleTheme } = useThemeStore();
  const [query, setQuery] = useState('');
  const [products, setProducts] = useState([]);
  const [selected, setSelected] = useState(0);
  const inputRef = useRef(null);
  const listRef = useRef(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setProducts([]);
      setSelected(0);
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [open]);

  // Debounced live product search
  useEffect(() => {
    if (!open || query.trim().length < 2) { setProducts([]); return; }
    const t = setTimeout(async () => {
      try {
        const { data } = await api.get('/products', { params: { search: query.trim(), limit: 6 } });
        setProducts(data.products || []);
      } catch { setProducts([]); }
    }, 220);
    return () => clearTimeout(t);
  }, [query, open]);

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    const match = (s) => !q || s.toLowerCase().includes(q);
    const pages = ALL_PAGES
      .filter((p) => canSee(p, user?.role))
      .filter((p) => match(p.label) || match(p.section) || match(p.subtitle || ''))
      .map((p) => ({ group: 'Pages', key: p.path, icon: p.icon, title: p.label, sub: p.subtitle, run: () => navigate(p.path) }));
    const prods = products.map((p) => ({
      group: 'Products',
      key: `p-${p.id}`,
      icon: Package,
      title: p.name,
      sub: [p.partNumber, p.category?.name, `${formatNumber(p.currentStock)} ${p.unit || 'pcs'} in stock`].filter(Boolean).join(' · '),
      run: () => navigate(`/products?search=${encodeURIComponent(p.name)}`),
    }));
    const actions = [
      { group: 'Actions', key: 'theme', icon: theme === 'dark' ? Sun : Moon, title: theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode', run: toggleTheme },
      { group: 'Actions', key: 'logout', icon: LogOut, title: 'Sign out', run: onLogout },
    ].filter((a) => match(a.title));
    return [...prods, ...pages, ...actions];
  }, [query, products, user?.role, theme, navigate, toggleTheme, onLogout]);

  useEffect(() => { setSelected(0); }, [query, products.length]);

  useEffect(() => {
    listRef.current?.querySelector('.cmdk-item.selected')?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  if (!open) return null;

  const run = (item) => { onClose(); item.run(); };
  const onKeyDown = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setSelected((s) => Math.min(s + 1, items.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSelected((s) => Math.max(s - 1, 0)); }
    else if (e.key === 'Enter' && items[selected]) { e.preventDefault(); run(items[selected]); }
    else if (e.key === 'Escape') onClose();
  };

  let lastGroup = null;
  return (
    <div className="cmdk-overlay" onMouseDown={onClose}>
      <div className="cmdk" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="Command palette">
        <div className="cmdk-input-row">
          <Search size={18} />
          <input
            ref={inputRef}
            autoFocus
            className="cmdk-input"
            placeholder="Search pages, products, actions…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
          />
          <kbd className="kbd">Esc</kbd>
        </div>
        <div className="cmdk-list" ref={listRef}>
          {items.length === 0 ? (
            <div className="cmdk-empty">No results for “{query}”</div>
          ) : items.map((item, idx) => {
            const header = item.group !== lastGroup ? item.group : null;
            lastGroup = item.group;
            const Icon = item.icon;
            return (
              <div key={item.key}>
                {header && <div className="cmdk-group-label">{header}</div>}
                <div
                  className={`cmdk-item ${idx === selected ? 'selected' : ''}`}
                  onMouseMove={() => setSelected(idx)}
                  onClick={() => run(item)}
                >
                  <div className="cmdk-item-icon"><Icon size={15} /></div>
                  <div className="cmdk-item-text">
                    <div className="truncate" style={{ fontWeight: 500 }}>{item.title}</div>
                    {item.sub && <div className="cmdk-item-sub">{item.sub}</div>}
                  </div>
                  {idx === selected && <CornerDownLeft size={14} style={{ color: 'var(--text-muted)' }} />}
                </div>
              </div>
            );
          })}
        </div>
        <div className="cmdk-foot">
          <span><ArrowUp size={12} /><ArrowDown size={12} /> Navigate</span>
          <span><CornerDownLeft size={12} /> Open</span>
          <span style={{ marginLeft: 'auto' }}>Type 2+ letters to search products</span>
        </div>
      </div>
    </div>
  );
}
