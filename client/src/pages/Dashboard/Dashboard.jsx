import { useEffect, useState, useCallback } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import api from '../../utils/api';
import { useAuthStore } from '../../store/authStore';
import { formatCurrency, formatNumber, formatDateTime, TRANSACTION_TYPE_LABELS } from '../../utils/helpers';
import {
  Package, TrendingUp, AlertTriangle, ShoppingCart, Wallet, RefreshCw, PackageX,
  ClipboardClock, ArrowRight, Plus, FileSpreadsheet, ArrowUpRight, ArrowDownLeft, History,
} from 'lucide-react';
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import AnimatedPage from '../../components/Common/AnimatedPage';
import './Dashboard.css';

const SERIES = [
  { key: 'sales', name: 'Sales', color: 'var(--chart-1)' },
  { key: 'purchases', name: 'Purchases', color: 'var(--chart-2)' },
];

const wholeINR = (v) => formatCurrency(Math.round(v || 0));

const compactINR = (v) =>
  '₹' + new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 }).format(v || 0);

const greeting = () => {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
};

function ChartTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="dash-tooltip">
      <div className="dash-tooltip-label">{label}</div>
      {payload.map((p) => (
        <div key={p.dataKey} className="dash-tooltip-row">
          <span className="dash-swatch" style={{ background: p.color }} />
          <span className="dash-tooltip-name">{p.name}</span>
          <span className="dash-tooltip-value">{formatCurrency(p.value)}</span>
        </div>
      ))}
    </div>
  );
}

export default function Dashboard() {
  const { user } = useAuthStore();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    setError(false);
    try {
      const { data: d } = await api.get('/dashboard');
      setData(d);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    // Refresh when you come back to this browser tab, so edits made elsewhere show up.
    const onVisible = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [load]);

  if (loading) return <DashboardSkeleton />;
  if (error || !data) {
    return (
      <div className="card empty-state">
        <AlertTriangle size={32} />
        <h3>Couldn’t load the dashboard</h3>
        <p>Check your connection and try again.</p>
        <button className="btn btn-secondary" onClick={() => { setLoading(true); load(); }}><RefreshCw size={15} /> Retry</button>
      </div>
    );
  }

  const { stats, recentTransactions, topProducts, weeklyData } = data;
  const weekSales = weeklyData.reduce((s, d) => s + d.sales, 0);
  const weekPurchases = weeklyData.reduce((s, d) => s + d.purchases, 0);
  const maxStock = Math.max(1, ...topProducts.map((p) => p.currentStock));
  const today = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

  const kpis = [
    { label: 'Inventory value', value: wholeINR(stats.inventoryValue), sub: `${formatNumber(stats.totalStock)} units on hand`, icon: Wallet, tone: 'indigo' },
    { label: "Today's sales", value: wholeINR(stats.todaySales.amount), sub: `${stats.todaySales.count} order${stats.todaySales.count === 1 ? '' : 's'} today`, icon: TrendingUp, tone: 'green' },
    { label: "Today's purchases", value: wholeINR(stats.todayPurchases.amount), sub: `${stats.todayPurchases.count} PO${stats.todayPurchases.count === 1 ? '' : 's'} raised today`, icon: ShoppingCart, tone: 'blue' },
    { label: 'Active products', value: formatNumber(stats.totalProducts), sub: 'In your catalog', icon: Package, tone: 'violet' },
  ];

  const attention = [
    { label: 'Low stock', value: stats.lowStock, hint: 'At or below minimum', icon: AlertTriangle, tone: 'warning', to: '/low-stock' },
    { label: 'Out of stock', value: stats.outOfStock, hint: 'Zero units left', icon: PackageX, tone: 'critical', to: '/low-stock' },
    { label: 'Pending POs', value: stats.pendingOrders, hint: 'Awaiting delivery', icon: ClipboardClock, tone: 'info', to: '/purchases' },
  ];

  return (
    <AnimatedPage>
      {/* Greeting */}
      <div className="dash-hero">
        <div>
          <div className="dash-date">{today}</div>
          <h1 className="dash-title">{greeting()}, {user?.name?.split(' ')[0] || 'there'}</h1>
          <p className="dash-sub">Here’s what’s happening at Ashirwad Enterprises today.</p>
        </div>
        <div className="dash-actions">
          <button className="btn btn-secondary" onClick={() => { setLoading(true); load(); }} title="Refresh">
            <RefreshCw size={15} /> <span className="hide-mobile">Refresh</span>
          </button>
          <button className="btn btn-secondary" onClick={() => navigate('/purchases')}>
            <ShoppingCart size={15} /> New PO
          </button>
          <button className="btn btn-primary" onClick={() => navigate('/challans')}>
            <Plus size={16} /> New Challan
          </button>
        </div>
      </div>

      {/* KPIs */}
      <div className="dash-kpis">
        {kpis.map((k) => (
          <div key={k.label} className={`dash-kpi tone-${k.tone}`}>
            <div className="dash-kpi-top">
              <span className="dash-kpi-label">{k.label}</span>
              <span className="dash-kpi-icon"><k.icon size={17} /></span>
            </div>
            <div className="dash-kpi-value">{k.value}</div>
            <div className="dash-kpi-sub">{k.sub}</div>
          </div>
        ))}
      </div>

      {/* Needs attention */}
      <div className="dash-attention">
        {attention.map((a) => (
          <Link key={a.label} to={a.to} className={`dash-alert status-${a.tone} ${a.value === 0 ? 'is-clear' : ''}`}>
            <span className="dash-alert-icon"><a.icon size={18} /></span>
            <span className="dash-alert-body">
              <span className="dash-alert-value">{formatNumber(a.value)}</span>
              <span className="dash-alert-label">{a.label}</span>
              <span className="dash-alert-hint">{a.value === 0 ? 'All clear' : a.hint}</span>
            </span>
            <ArrowRight size={16} className="dash-alert-arrow" />
          </Link>
        ))}
      </div>

      {/* Chart + top products */}
      <div className="dash-main">
        <div className="card">
          <div className="card-header">
            <div>
              <div className="card-title">Sales vs purchases</div>
              <div className="card-subtitle">Last 7 days</div>
            </div>
            <div className="dash-legend" role="list" aria-label="Legend">
              {SERIES.map((s) => (
                <div key={s.key} className="dash-legend-item" role="listitem">
                  <span className="dash-swatch" style={{ background: s.color }} />
                  <span className="dash-legend-name">{s.name}</span>
                  <span className="dash-legend-value">{wholeINR(s.key === 'sales' ? weekSales : weekPurchases)}</span>
                </div>
              ))}
            </div>
          </div>
          <div className="chart-container" role="img" aria-label={`Sales ${formatCurrency(weekSales)} and purchases ${formatCurrency(weekPurchases)} over the last 7 days`}>
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={weeklyData} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
                <defs>
                  {SERIES.map((s) => (
                    <linearGradient key={s.key} id={`fill-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={s.color} stopOpacity={0.18} />
                      <stop offset="100%" stopColor={s.color} stopOpacity={0} />
                    </linearGradient>
                  ))}
                </defs>
                <CartesianGrid vertical={false} stroke="var(--border)" />
                <XAxis dataKey="date" tick={{ fill: 'var(--text-muted)', fontSize: 11.5 }} axisLine={false} tickLine={false} dy={6} />
                <YAxis tick={{ fill: 'var(--text-muted)', fontSize: 11.5 }} axisLine={false} tickLine={false} tickFormatter={compactINR} width={56} />
                <Tooltip content={<ChartTooltip />} cursor={{ stroke: 'var(--border-light)', strokeWidth: 1 }} />
                {SERIES.map((s) => (
                  <Area
                    key={s.key}
                    type="monotone"
                    dataKey={s.key}
                    name={s.name}
                    stroke={s.color}
                    strokeWidth={2}
                    fill={`url(#fill-${s.key})`}
                    activeDot={{ r: 5, strokeWidth: 2, stroke: 'var(--bg-card)' }}
                    dot={false}
                    animationDuration={600}
                  />
                ))}
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <div>
              <div className="card-title">Top products by stock</div>
              <div className="card-subtitle">Highest units on hand</div>
            </div>
            <Link to="/products" className="btn btn-ghost btn-sm">View all</Link>
          </div>
          {topProducts.length === 0 ? (
            <div className="empty-state" style={{ padding: 30 }}><Package size={28} /><p>No products yet</p></div>
          ) : (
            <div className="dash-top">
              {topProducts.map((p) => (
                <div key={p.id} className="dash-top-row">
                  <div className="dash-top-head">
                    <div style={{ minWidth: 0 }}>
                      <div className="truncate dash-top-name">{p.name}</div>
                      <div className="dash-top-cat">{p.category?.name || 'Uncategorized'}</div>
                    </div>
                    <div className="dash-top-qty">{formatNumber(p.currentStock)}</div>
                  </div>
                  <div className="dash-meter"><span style={{ width: `${(p.currentStock / maxStock) * 100}%` }} /></div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Recent movements */}
      <div className="card card-flush">
        <div className="card-header">
          <div>
            <div className="card-title">Recent stock movements</div>
            <div className="card-subtitle">Latest 10 inventory transactions</div>
          </div>
          <Link to="/inventory" className="btn btn-ghost btn-sm"><History size={14} /> Full ledger</Link>
        </div>
        {recentTransactions.length === 0 ? (
          <div className="empty-state"><FileSpreadsheet size={30} /><p>No stock movements yet</p></div>
        ) : (
          <div className="dash-feed">
            {recentTransactions.map((t) => {
              const meta = TRANSACTION_TYPE_LABELS[t.transactionType] || {};
              const isIn = t.newStock >= t.previousStock;
              return (
                <div key={t.id} className="dash-feed-row">
                  <span className={`dash-feed-icon ${isIn ? 'in' : 'out'}`}>
                    {isIn ? <ArrowDownLeft size={15} /> : <ArrowUpRight size={15} />}
                  </span>
                  <div className="dash-feed-main">
                    <div className="truncate dash-feed-name">{t.product?.name}</div>
                    <div className="dash-feed-meta">
                      {meta.label || t.transactionType?.replaceAll('_', ' ').toLowerCase()} · {t.createdBy?.name || 'System'} · {formatDateTime(t.createdAt)}
                    </div>
                  </div>
                  <div className="dash-feed-qty">
                    <div className={isIn ? 'qty-in' : 'qty-out'}>{isIn ? '+' : '−'}{formatNumber(t.quantity)}</div>
                    <div className="dash-feed-stock">{formatNumber(t.previousStock)} → {formatNumber(t.newStock)}</div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </AnimatedPage>
  );
}

function DashboardSkeleton() {
  return (
    <div>
      <div className="skeleton" style={{ height: 14, width: 180, marginBottom: 10 }} />
      <div className="skeleton" style={{ height: 30, width: 320, marginBottom: 28 }} />
      <div className="dash-kpis">
        {[...Array(4)].map((_, i) => (
          <div key={i} className="dash-kpi">
            <div className="skeleton" style={{ height: 14, width: '50%', marginBottom: 16 }} />
            <div className="skeleton" style={{ height: 28, width: '70%', marginBottom: 10 }} />
            <div className="skeleton" style={{ height: 12, width: '40%' }} />
          </div>
        ))}
      </div>
      <div className="dash-main">
        <div className="card"><div className="skeleton" style={{ height: 300 }} /></div>
        <div className="card"><div className="skeleton" style={{ height: 300 }} /></div>
      </div>
    </div>
  );
}
