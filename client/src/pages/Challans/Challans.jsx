import { useState, useEffect, useMemo, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../../utils/api';
import { formatCurrency, formatDate, formatDateTime, getStatusBadge, escapeHtml } from '../../utils/helpers';
import {
  Plus, Trash2, Eye, Edit2, Search, Printer, ClipboardList, X, FileText, SearchX,
  Phone, Mail, MapPin, AlertTriangle, User, ArrowDownLeft, ReceiptText,
} from 'lucide-react';
import toast from 'react-hot-toast';
import ChallanPrintView from '../../components/Sales/ChallanPrintView';
import Drawer from '../../components/Common/Drawer';
import Combobox from '../../components/Common/Combobox';
import ActionMenu from '../../components/Common/ActionMenu';
import VoucherDrawer from '../Accounts/VoucherDrawer';
import { useAuthStore } from '../../store/authStore';
import './Challans.css';

const STATUSES = ['CONFIRMED', 'INVOICED', 'PAID', 'CANCELLED'];
const STATUS_LABEL = { CONFIRMED: 'Confirmed', INVOICED: 'Invoiced', PAID: 'Paid', CANCELLED: 'Cancelled', DRAFT: 'Draft' };
const EMPTY_ITEM = { productId: '', quantity: 1, unitPrice: 0 };
const EMPTY_FORM = { customerId: '', status: 'CONFIRMED', notes: '', discount: '0', items: [] };
const num = (v) => parseFloat(v) || 0;

export default function Challans() {
  const [challans, setChallans]     = useState([]);
  const [loading, setLoading]       = useState(true);
  const [customers, setCustomers]   = useState([]);
  const [products, setProducts]     = useState([]);
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch]         = useState('');

  const [detail, setDetail]         = useState(null);
  const [receipt, setReceipt]       = useState(null);
  const navigate = useNavigate();
  const role = useAuthStore((st) => st.user?.role);
  const canReceive = ['ADMIN', 'MANAGER', 'ACCOUNTANT'].includes(role);
  const [showForm, setShowForm]     = useState(false);
  const [editingSale, setEditingSale] = useState(null);
  const [form, setForm]             = useState(EMPTY_FORM);
  const [saving, setSaving]         = useState(false);
  const [printChallanSale, setPrintChallanSale] = useState(null);

  // ─── Data ────────────────────────────────────
  const load = useCallback(async () => {
    try {
      const { data } = await api.get('/sales', { params: { type: 'CHALLAN', limit: 500 } });
      setChallans(data.sales);
    } catch (e) { console.error(e); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    Promise.all([api.get('/customers'), api.get('/products', { params: { limit: 1500 } })])
      .then(([c, p]) => { setCustomers(c.data); setProducts(p.data.products); })
      .catch(() => {});
  }, []);

  const productsById = useMemo(() => Object.fromEntries(products.map((p) => [p.id, p])), [products]);

  const counts = useMemo(() => {
    const c = { '': challans.length };
    STATUSES.forEach((s) => { c[s] = 0; });
    challans.forEach((s) => { c[s.status] = (c[s.status] || 0) + 1; });
    return c;
  }, [challans]);

  const stats = useMemo(() => {
    const live = challans.filter((s) => s.status !== 'CANCELLED');
    const billed = live.reduce((a, s) => a + num(s.totalAmount), 0);
    const collected = live.reduce((a, s) => a + num(s.paidAmount), 0);
    const now = new Date();
    const thisMonth = live.filter((s) => {
      const d = new Date(s.createdAt);
      return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
    });
    return {
      billed, collected,
      outstanding: Math.max(0, billed - collected),
      monthCount: thisMonth.length,
      monthValue: thisMonth.reduce((a, s) => a + num(s.totalAmount), 0),
      unpaid: live.filter((s) => num(s.paidAmount) < num(s.totalAmount)).length,
    };
  }, [challans]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return challans.filter((s) => {
      if (statusFilter && s.status !== statusFilter) return false;
      if (!q) return true;
      return s.saleNumber.toLowerCase().includes(q)
        || s.customer?.name?.toLowerCase().includes(q)
        || s.customer?.company?.toLowerCase().includes(q)
        || s.customer?.phone?.includes(q);
    });
  }, [challans, statusFilter, search]);

  // ─── Actions ─────────────────────────────────
  const openCreate = () => {
    setEditingSale(null);
    setForm({ ...EMPTY_FORM, items: [{ ...EMPTY_ITEM }] });
    setShowForm(true);
  };

  const openEdit = (s) => {
    setDetail(null);
    setEditingSale(s);
    setForm({
      customerId: s.customerId || '',
      status: s.status || 'CONFIRMED',
      notes: s.notes || '',
      discount: String(num(s.discount)),
      items: (s.items || []).map((it) => ({ productId: it.productId, quantity: it.quantity, unitPrice: num(it.unitPrice) })),
    });
    setShowForm(true);
  };

  const handleDelete = async (s) => {
    if (!confirm(`Delete challan ${s.saleNumber}? Its stock will be returned to inventory.`)) return;
    try {
      await api.delete(`/sales/${s.id}`);
      toast.success(`${s.saleNumber} deleted`);
      if (detail?.id === s.id) setDetail(null);
      load();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not delete challan');
    }
  };

  const handlePrintChallan = (sale) => {
    setPrintChallanSale(sale);
    setTimeout(() => {
      window.print();
      setTimeout(() => setPrintChallanSale(null), 1000);
    }, 150);
  };

  // ─── Form items ──────────────────────────────
  const setItems = (fn) => setForm((f) => ({ ...f, items: fn(f.items) }));
  const addItem = () => setItems((items) => [...items, { ...EMPTY_ITEM }]);
  const removeItem = (i) => setItems((items) => items.filter((_, idx) => idx !== i));
  const updateItem = (i, field, val) => setItems((items) => items.map((it, idx) => {
    if (idx !== i) return it;
    const next = { ...it, [field]: val };
    if (field === 'productId') {
      const prod = productsById[val];
      if (prod) next.unitPrice = num(prod.price);
    }
    return next;
  }));

  // Quantity originally on this challan per product (so editing doesn't flag its own stock as missing)
  const originalQty = useMemo(() => {
    const m = {};
    (editingSale?.items || []).forEach((it) => { m[it.productId] = (m[it.productId] || 0) + it.quantity; });
    return m;
  }, [editingSale]);

  const requestedQty = useMemo(() => {
    const m = {};
    form.items.forEach((it) => { if (it.productId) m[it.productId] = (m[it.productId] || 0) + (parseInt(it.quantity, 10) || 0); });
    return m;
  }, [form.items]);

  const available = (pid) => (productsById[pid]?.currentStock ?? 0) + (originalQty[pid] || 0);

  const totals = useMemo(() => {
    let subtotal = 0; let gst = 0;
    form.items.forEach((it) => {
      const line = (parseInt(it.quantity, 10) || 0) * num(it.unitPrice);
      subtotal += line;
      const pct = productsById[it.productId]?.gstPercent;
      gst += (line * (pct !== undefined ? num(pct) : 18)) / 100;
    });
    const discount = num(form.discount);
    return { subtotal, gst, discount, total: subtotal + gst - discount };
  }, [form.items, form.discount, productsById]);

  const shortages = Object.entries(requestedQty).filter(([pid, q]) => productsById[pid] && q > available(pid));

  const handleSubmit = async (e) => {
    e.preventDefault();
    const items = form.items.filter((it) => it.productId);
    if (items.length === 0) { toast.error('Add at least one product'); return; }
    if (items.length !== form.items.length) { toast.error('Pick a product for every line, or remove empty lines'); return; }
    if (items.some((it) => !(parseInt(it.quantity, 10) > 0))) { toast.error('Quantities must be at least 1'); return; }
    setSaving(true);
    try {
      const payload = {
        ...form,
        type: 'CHALLAN',
        discount: num(form.discount),
        items: items.map((it) => ({ ...it, quantity: parseInt(it.quantity, 10) || 1, unitPrice: num(it.unitPrice) })),
      };
      if (editingSale) {
        await api.put(`/sales/${editingSale.id}`, payload);
        toast.success(`${editingSale.saleNumber} updated`);
      } else {
        const { data } = await api.post('/sales', payload);
        toast.success(`${data?.saleNumber || 'Challan'} created`);
      }
      setShowForm(false);
      load();
      api.get('/products', { params: { limit: 1500 } }).then((r) => setProducts(r.data.products)).catch(() => {});
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not save challan');
    } finally { setSaving(false); }
  };

  // ─── Printable A4 summary (opens a new window) ──
  const downloadPDF = (sale) => {
    const customer = sale.customer;
    const items = sale.items || [];
    const subtotal = items.reduce((s, it) => s + num(it.unitPrice) * it.quantity, 0);
    const gst = num(sale.gstAmount);
    const discount = num(sale.discount);
    const total = num(sale.totalAmount);
    const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"/><title>Challan - ${escapeHtml(sale.saleNumber)}</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}body{font-family:Inter,Arial,sans-serif;font-size:13px;color:#111827;padding:32px}
.header{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:28px;padding-bottom:20px;border-bottom:2px solid #4f46e5}
.company-name{font-size:22px;font-weight:800;color:#4f46e5}.company-sub{font-size:12px;color:#6b7280;margin-top:2px}
.title{font-size:18px;font-weight:700;text-align:right}.num{font-size:13px;color:#6b7280;margin-top:4px;text-align:right}
.meta{display:grid;grid-template-columns:1fr 1fr;gap:20px;margin-bottom:24px}.box{background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;padding:14px}
.box-title{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:#6b7280;margin-bottom:8px}
.row{display:flex;justify-content:space-between;margin-bottom:4px;font-size:12px}.row span:last-child{font-weight:600}
table{width:100%;border-collapse:collapse;margin-bottom:20px}thead th{background:#f3f4f6;padding:10px 12px;text-align:left;font-size:11px;font-weight:700;text-transform:uppercase;color:#374151}
tbody td{padding:10px 12px;border-bottom:1px solid #e5e7eb;font-size:12px}.totals{display:flex;justify-content:flex-end}.tb{width:280px}
.tr{display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid #e5e7eb}.tt{display:flex;justify-content:space-between;padding:10px 0;font-size:16px;font-weight:800;color:#4f46e5}
.notes{margin-top:24px;padding:14px;background:#f9fafb;border-radius:8px;border:1px solid #e5e7eb;font-size:12px;color:#4b5563}
.footer{margin-top:32px;text-align:center;font-size:11px;color:#9ca3af;border-top:1px solid #e5e7eb;padding-top:16px}@media print{body{padding:16px}}
</style></head><body>
<div class="header"><div><div class="company-name">Ashirwad Enterprises</div><div class="company-sub">Delivery Challan</div></div>
<div><div class="title">DELIVERY CHALLAN</div><div class="num">${escapeHtml(sale.saleNumber)} · ${escapeHtml(sale.status)}</div></div></div>
<div class="meta"><div class="box"><div class="box-title">Deliver to</div>
${customer ? `<div style="font-weight:700;font-size:14px;margin-bottom:6px">${escapeHtml(customer.name)}</div>
${customer.company ? `<div style="color:#6b7280">${escapeHtml(customer.company)}</div>` : ''}
${customer.phone ? `<div style="color:#6b7280">${escapeHtml(customer.phone)}</div>` : ''}
${customer.address ? `<div style="color:#6b7280">${escapeHtml(customer.address)}</div>` : ''}
${customer.city || customer.state ? `<div style="color:#6b7280">${escapeHtml([customer.city, customer.state].filter(Boolean).join(', '))}</div>` : ''}
${customer.gstNumber ? `<div style="color:#6b7280;margin-top:4px">GSTIN: ${escapeHtml(customer.gstNumber)}</div>` : ''}` : '<div style="color:#6b7280">Walk-in customer</div>'}
</div><div class="box"><div class="box-title">Details</div>
<div class="row"><span>Challan no.</span><span>${escapeHtml(sale.saleNumber)}</span></div>
<div class="row"><span>Date</span><span>${formatDate(sale.createdAt)}</span></div>
<div class="row"><span>Paid</span><span>${formatCurrency(sale.paidAmount)}</span></div>
${sale.createdBy ? `<div class="row"><span>Created by</span><span>${escapeHtml(sale.createdBy.name)}</span></div>` : ''}
</div></div>
<table><thead><tr><th>#</th><th>Product</th><th>Part no.</th><th style="text-align:center">Qty</th><th style="text-align:right">Rate</th><th style="text-align:center">GST</th><th style="text-align:right">Amount</th></tr></thead><tbody>
${items.map((it, i) => `<tr><td>${i + 1}</td><td><strong>${escapeHtml(it.product?.name || '—')}</strong></td><td style="color:#6b7280">${escapeHtml(it.product?.partNumber || '—')}</td>
<td style="text-align:center">${it.quantity} ${escapeHtml(it.product?.unit || '')}</td><td style="text-align:right">${formatCurrency(it.unitPrice)}</td>
<td style="text-align:center">${num(it.gstPercent)}%</td><td style="text-align:right;font-weight:600">${formatCurrency(it.totalPrice)}</td></tr>`).join('')}
</tbody></table>
<div class="totals"><div class="tb"><div class="tr"><span>Subtotal</span><span>${formatCurrency(subtotal)}</span></div>
<div class="tr"><span>GST</span><span>${formatCurrency(gst)}</span></div>
${discount > 0 ? `<div class="tr" style="color:#16a34a"><span>Discount</span><span>− ${formatCurrency(discount)}</span></div>` : ''}
<div class="tt"><span>Total</span><span>${formatCurrency(total)}</span></div></div></div>
${sale.notes ? `<div class="notes"><strong>Notes:</strong> ${escapeHtml(sale.notes)}</div>` : ''}
<div class="footer">Generated ${escapeHtml(new Date().toLocaleString('en-IN'))} · Ashirwad Enterprises IMS</div></body></html>`;
    const win = window.open('', '_blank');
    if (!win) { toast.error('Allow pop-ups to open the A4 summary'); return; }
    win.document.write(html);
    win.document.close();
    win.focus();
    setTimeout(() => win.print(), 500);
  };

  const rowActions = (s) => [
    { label: 'View details', icon: Eye, onClick: () => setDetail(s) },
    { label: 'Edit challan', icon: Edit2, onClick: () => openEdit(s) },
    { label: 'Print challan', icon: Printer, onClick: () => handlePrintChallan(s) },
    { label: 'A4 summary', icon: FileText, onClick: () => downloadPDF(s) },
    { divider: true },
    { label: 'Delete', icon: Trash2, danger: true, onClick: () => handleDelete(s) },
  ];

  const customerOptions = useMemo(() => [
    { value: '', label: 'Walk-in customer', sub: 'No account' },
    ...customers.map((c) => ({ value: c.id, label: c.name, sub: [c.company, c.phone].filter(Boolean).join(' · '), keywords: c.city })),
  ], [customers]);

  const productOptions = useMemo(() => products.map((p) => ({
    value: p.id,
    label: p.name,
    sub: [p.partNumber, p.company].filter(Boolean).join(' · '),
    meta: <><div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{formatCurrency(p.price)}</div><div style={{ color: p.currentStock > 0 ? 'var(--text-muted)' : 'var(--red-light)' }}>{p.currentStock} {p.unit} in stock</div></>,
    keywords: p.barcode,
  })), [products]);

  // ─── Render ──────────────────────────────────
  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1>Delivery Challans</h1>
          <p>Create, track and print delivery challans</p>
        </div>
        <button className="btn btn-primary" onClick={openCreate}><Plus size={16} /> New challan</button>
      </div>

      <div className="stat-strip">
        <StatMini label="This month" value={loading ? '—' : stats.monthCount} sub={loading ? ' ' : `${formatCurrency(stats.monthValue)} billed`} />
        <StatMini label="Total billed" value={loading ? '—' : formatCurrency(stats.billed)} sub={`${counts[''] - (counts.CANCELLED || 0)} active challans`} />
        <StatMini label="Collected" value={loading ? '—' : formatCurrency(stats.collected)} sub={stats.billed ? `${Math.round((stats.collected / stats.billed) * 100)}% of billed` : ' '} />
        <StatMini label="Outstanding" value={loading ? '—' : formatCurrency(stats.outstanding)} sub={`${stats.unpaid} unpaid`} tone={stats.outstanding > 0 ? 'warn' : undefined} />
      </div>

      <div className="card card-flush ch-panel">
        <div className="ch-toolbar">
          <div className="segmented" role="tablist" aria-label="Filter by status">
            {['', ...STATUSES].map((s) => (
              <button key={s || 'all'} role="tab" aria-selected={statusFilter === s} className={statusFilter === s ? 'active' : ''} onClick={() => setStatusFilter(s)}>
                {s ? STATUS_LABEL[s] : 'All'} <span className="count">{counts[s] || 0}</span>
              </button>
            ))}
          </div>
          <div className="search-bar ch-search">
            <Search size={16} />
            <input placeholder="Challan no., customer or phone…" value={search} onChange={(e) => setSearch(e.target.value)} />
            {search && <button className="icon-btn" style={{ width: 24, height: 24 }} onClick={() => setSearch('')} aria-label="Clear search"><X size={14} /></button>}
          </div>
        </div>

        {loading ? (
          <div>{[...Array(6)].map((_, i) => (
            <div key={i} style={{ display: 'flex', gap: 16, alignItems: 'center', padding: '16px', borderTop: '1px solid var(--border)' }}>
              <div style={{ flex: 1 }}><div className="skeleton" style={{ height: 13, width: 140, marginBottom: 7 }} /><div className="skeleton" style={{ height: 11, width: 90 }} /></div>
              <div className="skeleton" style={{ height: 13, width: 160 }} />
              <div className="skeleton" style={{ height: 13, width: 80 }} />
            </div>
          ))}</div>
        ) : filtered.length === 0 ? (
          <div className="empty-state">
            {challans.length ? <SearchX size={40} /> : <ClipboardList size={40} />}
            <h3>{challans.length ? 'No challans match' : 'No challans yet'}</h3>
            <p>{challans.length ? 'Try another status or search term.' : 'Create your first delivery challan to dispatch stock.'}</p>
            {challans.length
              ? <button className="btn btn-secondary" onClick={() => { setSearch(''); setStatusFilter(''); }}>Clear filters</button>
              : <button className="btn btn-primary" onClick={openCreate}><Plus size={16} /> New challan</button>}
          </div>
        ) : (
          <div className="table-wrapper">
            <table className="ch-table">
              <thead>
                <tr>
                  <th>Challan</th>
                  <th>Customer</th>
                  <th className="num">Amount</th>
                  <th className="hide-mobile">Payment</th>
                  <th className="hide-mobile hide-tablet num">Items</th>
                  <th className="hide-mobile">Status</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {filtered.map((s) => {
                  const total = num(s.totalAmount); const paid = num(s.paidAmount);
                  const pct = total > 0 ? Math.min(100, (paid / total) * 100) : 0;
                  return (
                    <tr key={s.id} onClick={() => setDetail(s)} className={s.status === 'CANCELLED' ? 'is-cancelled' : ''}>
                      <td>
                        <div>
                          <div className="ch-number mono">{s.saleNumber}</div>
                          <div className="ch-sub">{formatDate(s.createdAt)} <span className={`badge ${getStatusBadge(s.status)} hide-desktop ch-mobile-badge`}>{STATUS_LABEL[s.status] || s.status}</span></div>
                        </div>
                      </td>
                      <td>
                        <div style={{ minWidth: 0 }}>
                          <div className="ch-customer truncate">{s.customer?.name || <span className="text-muted">Walk-in customer</span>}</div>
                          {s.customer?.company && <div className="ch-sub truncate hide-mobile">{s.customer.company}</div>}
                        </div>
                      </td>
                      <td className="num"><span className="ch-amount">{formatCurrency(total)}</span></td>
                      <td className="hide-mobile">
                        <div className="pay-cell" title={`${formatCurrency(paid)} of ${formatCurrency(total)} paid`}>
                          <div className="pay-bar"><span style={{ width: `${pct}%` }} className={pct >= 100 ? 'full' : ''} /></div>
                          <span className="pay-label">{pct >= 100 ? 'Paid' : paid > 0 ? `${formatCurrency(paid)} paid` : 'Unpaid'}</span>
                        </div>
                      </td>
                      <td className="hide-mobile hide-tablet num ch-sub" style={{ fontSize: 13 }}>{s.items?.length || 0}</td>
                      <td className="hide-mobile"><span className={`badge badge-dot ${getStatusBadge(s.status)}`}>{STATUS_LABEL[s.status] || s.status}</span></td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <div className="row-actions">
                          <button className="btn btn-ghost btn-sm btn-icon" title="Print challan" onClick={() => handlePrintChallan(s)}><Printer size={15} /></button>
                          <ActionMenu items={rowActions(s)} />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <div className="ch-foot">Showing {filtered.length} of {challans.length} challans</div>
          </div>
        )}
      </div>

      {/* ─── Detail drawer ─── */}
      <Drawer
        open={!!detail}
        onClose={() => setDetail(null)}
        width={680}
        title={detail && <><span className="mono">{detail.saleNumber}</span><span className={`badge badge-dot ${getStatusBadge(detail.status)}`}>{STATUS_LABEL[detail.status] || detail.status}</span></>}
        subtitle={detail && `Created ${formatDateTime(detail.createdAt)}${detail.createdBy ? ` by ${detail.createdBy.name}` : ''}`}
        footer={detail && (
          <>
            <button className="btn btn-ghost" style={{ color: 'var(--red-light)' }} onClick={() => handleDelete(detail)}><Trash2 size={15} /> <span className="hide-mobile">Delete</span></button>
            <span className="spacer" />
            <button className="btn btn-secondary" onClick={() => downloadPDF(detail)}><FileText size={15} /> <span className="hide-mobile">A4</span></button>
            <button className="btn btn-secondary" onClick={() => openEdit(detail)}><Edit2 size={15} /> Edit</button>
            {detail.status === 'CONFIRMED' && (
              <button className="btn btn-secondary" title="Make a GST tax invoice from this challan" onClick={() => navigate('/invoices', { state: { fromChallan: detail } })}>
                <ReceiptText size={15} /> <span className="hide-mobile">Make invoice</span>
              </button>
            )}
            <button className="btn btn-primary" onClick={() => handlePrintChallan(detail)}><Printer size={15} /> Print</button>
          </>
        )}
      >
        {detail && <ChallanDetail sale={detail} onReceive={canReceive && detail.status !== 'CANCELLED' && num(detail.totalAmount) > num(detail.paidAmount)
          ? () => setReceipt({ type: 'RECEIPT', for: 'sale', saleId: detail.id, amount: String(Math.round((num(detail.totalAmount) - num(detail.paidAmount)) * 100) / 100) })
          : undefined} />}
        {receipt && <VoucherDrawer preset={receipt} onClose={() => setReceipt(null)} onSaved={async () => {
          // The receipt also updates the challan's paid amount on the server.
          const { data } = await api.get(`/sales/${receipt.saleId}`).catch(() => ({ data: null }));
          if (data) setDetail((d) => (d && d.id === data.id ? { ...d, paidAmount: data.paidAmount } : d));
          load();
        }} />}
      </Drawer>

      {/* ─── Create / edit drawer ─── */}
      <Drawer
        open={showForm}
        onClose={() => !saving && setShowForm(false)}
        width={760}
        closeOnOverlay={false}
        title={editingSale ? <>Edit <span className="mono">{editingSale.saleNumber}</span></> : 'New delivery challan'}
        subtitle={editingSale ? 'Stock is adjusted for any quantity changes' : 'Stock is deducted when the challan is created'}
        footer={(
          <>
            <div className="ch-form-total hide-mobile">
              <span>{form.items.filter((i) => i.productId).length} item{form.items.filter((i) => i.productId).length === 1 ? '' : 's'}</span>
              <strong>{formatCurrency(totals.total)}</strong>
            </div>
            <span className="spacer" />
            <button type="button" className="btn btn-secondary" onClick={() => setShowForm(false)} disabled={saving}>Cancel</button>
            <button type="submit" form="challan-form" className="btn btn-primary" disabled={saving || !form.items.some((i) => i.productId)}>
              {saving ? 'Saving…' : editingSale ? 'Save changes' : 'Create challan'}
            </button>
          </>
        )}
      >
        <form id="challan-form" onSubmit={handleSubmit}>
          <section className="form-section">
            <div className="form-section-head"><div className="form-section-title">Customer</div></div>
            <Combobox value={form.customerId} onChange={(v) => setForm((f) => ({ ...f, customerId: v }))} options={customerOptions}
              placeholder="Walk-in customer" searchPlaceholder="Search name, company, phone…" />
          </section>

          <section className="form-section">
            <div className="form-section-head">
              <div className="form-section-title">Items</div>
              <div className="form-section-desc">Prices default to the product's selling price</div>
            </div>

            <div className="line-items">
              <div className="line-head hide-mobile">
                <span>Product</span><span className="num">Qty</span><span className="num">Rate (₹)</span><span className="num">Amount</span><span />
              </div>
              {form.items.map((item, i) => {
                const prod = productsById[item.productId];
                const short = prod && requestedQty[item.productId] > available(item.productId);
                const line = (parseInt(item.quantity, 10) || 0) * num(item.unitPrice);
                return (
                  <div key={i} className={`line-row ${short ? 'is-short' : ''}`}>
                    <div className="line-product">
                      <Combobox value={item.productId} onChange={(v) => updateItem(i, 'productId', v)} options={productOptions}
                        placeholder="Select a product" searchPlaceholder="Search name, part no., barcode…" />
                      {prod && (
                        <div className={`line-stock ${short ? 'short' : ''}`}>
                          {short && <AlertTriangle size={12} />}
                          {available(item.productId)} {prod.unit} available · {num(prod.gstPercent)}% GST
                        </div>
                      )}
                    </div>
                    <div className="line-field">
                      <label className="hide-desktop">Qty</label>
                      <input type="number" min="1" inputMode="numeric" className="form-input num" value={item.quantity} onChange={(e) => updateItem(i, 'quantity', e.target.value)} aria-label="Quantity" />
                    </div>
                    <div className="line-field">
                      <label className="hide-desktop">Rate (₹)</label>
                      <input type="number" min="0" step="0.01" inputMode="decimal" className="form-input num" value={item.unitPrice} onChange={(e) => updateItem(i, 'unitPrice', e.target.value)} aria-label="Unit price" />
                    </div>
                    <div className="line-amount">{formatCurrency(line)}</div>
                    <button type="button" className="btn btn-ghost btn-sm btn-icon line-remove" onClick={() => removeItem(i)} aria-label="Remove line" disabled={form.items.length === 1 && !item.productId}><Trash2 size={15} /></button>
                  </div>
                );
              })}
              <button type="button" className="line-add" onClick={addItem}><Plus size={15} /> Add line</button>
            </div>

            {shortages.length > 0 && (
              <div className="alert alert-error" style={{ marginTop: 12 }}>
                <AlertTriangle size={16} />
                <div>Not enough stock for {shortages.map(([pid]) => productsById[pid].name).join(', ')}. The challan will be rejected unless quantities are reduced.</div>
              </div>
            )}

            <div className="ch-summary">
              <div className="ch-summary-row"><span>Subtotal</span><span>{formatCurrency(totals.subtotal)}</span></div>
              <div className="ch-summary-row"><span>GST <span className="text-muted">(per product rate)</span></span><span>{formatCurrency(totals.gst)}</span></div>
              <div className="ch-summary-row">
                <label htmlFor="ch-discount">Discount</label>
                <div className="input-affix" style={{ width: 130 }}><span className="affix">₹</span>
                  <input id="ch-discount" type="number" min="0" step="0.01" inputMode="decimal" className="form-input num" value={form.discount} onChange={(e) => setForm((f) => ({ ...f, discount: e.target.value }))} />
                </div>
              </div>
              <div className="ch-summary-total"><span>Total</span><span>{formatCurrency(totals.total)}</span></div>
            </div>
          </section>

          <section className="form-section">
            <div className="form-group">
              <label className="form-label" htmlFor="ch-notes">Notes</label>
              <textarea id="ch-notes" className="form-textarea" rows={2} value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} placeholder="Vehicle number, delivery instructions…" />
            </div>
          </section>
        </form>
      </Drawer>

      {printChallanSale && <ChallanPrintView sale={printChallanSale} />}
    </div>
  );
}

function StatMini({ label, value, sub, tone }) {
  return (
    <div className="stat-mini">
      <div className="stat-mini-label">{label}</div>
      <div className="stat-mini-value" style={tone === 'warn' ? { color: 'var(--yellow-light)' } : undefined}>{value}</div>
      <div className="stat-mini-sub">{sub}</div>
    </div>
  );
}

function ChallanDetail({ sale, onReceive }) {
  const c = sale.customer;
  const total = num(sale.totalAmount); const paid = num(sale.paidAmount);
  const pct = total > 0 ? Math.min(100, (paid / total) * 100) : 0;
  return (
    <div className="ch-detail">
      <div className="ch-detail-grid">
        <div className="ch-box">
          <div className="ch-box-label"><User size={13} /> Customer</div>
          {c ? (
            <>
              <div className="ch-box-title">{c.name}</div>
              {c.company && <div className="ch-box-line">{c.company}</div>}
              {c.phone && <div className="ch-box-line"><Phone size={13} /> {c.phone}</div>}
              {c.email && <div className="ch-box-line"><Mail size={13} /> {c.email}</div>}
              {(c.city || c.state) && <div className="ch-box-line"><MapPin size={13} /> {[c.city, c.state].filter(Boolean).join(', ')}</div>}
              {c.gstNumber && <div className="ch-box-line">GSTIN <span className="mono">{c.gstNumber}</span></div>}
            </>
          ) : <div className="ch-box-title text-muted">Walk-in customer</div>}
        </div>
        <div className="ch-box">
          <div className="ch-box-label">Payment</div>
          <div className="ch-box-title">{formatCurrency(paid)} <span className="text-muted" style={{ fontWeight: 500, fontSize: 13 }}>of {formatCurrency(total)}</span></div>
          <div className="pay-bar" style={{ marginTop: 10 }}><span style={{ width: `${pct}%` }} className={pct >= 100 ? 'full' : ''} /></div>
          <div className="ch-box-line" style={{ marginTop: 8 }}>
            {pct >= 100 ? 'Fully paid' : `${formatCurrency(Math.max(0, total - paid))} outstanding`}
          </div>
          {onReceive && <button type="button" className="btn btn-primary btn-sm" style={{ marginTop: 10 }} onClick={onReceive}><ArrowDownLeft size={14} /> Record receipt</button>}
        </div>
      </div>

      <div className="ch-section-label">{sale.items?.length || 0} items</div>
      <div className="ch-items">
        {(sale.items || []).map((it, i) => (
          <div key={it.id || i} className="ch-item">
            <div style={{ minWidth: 0, flex: 1 }}>
              <div className="ch-item-name truncate">{it.product?.name || '—'}</div>
              <div className="ch-sub">
                {it.product?.partNumber && <span className="mono">{it.product.partNumber} · </span>}
                {it.quantity} {it.product?.unit || ''} × {formatCurrency(it.unitPrice)} · {num(it.gstPercent)}% GST
              </div>
            </div>
            <div className="ch-item-total">{formatCurrency(it.totalPrice)}</div>
          </div>
        ))}
      </div>

      <div className="ch-summary" style={{ marginTop: 16 }}>
        <div className="ch-summary-row"><span>Subtotal</span><span>{formatCurrency(sale.subtotal)}</span></div>
        <div className="ch-summary-row"><span>GST</span><span>{formatCurrency(sale.gstAmount)}</span></div>
        {num(sale.discount) > 0 && <div className="ch-summary-row"><span>Discount</span><span style={{ color: 'var(--green-light)' }}>− {formatCurrency(sale.discount)}</span></div>}
        <div className="ch-summary-total"><span>Total</span><span>{formatCurrency(sale.totalAmount)}</span></div>
      </div>

      {sale.notes && (
        <>
          <div className="ch-section-label">Notes</div>
          <div className="ch-notes">{sale.notes}</div>
        </>
      )}
    </div>
  );
}
