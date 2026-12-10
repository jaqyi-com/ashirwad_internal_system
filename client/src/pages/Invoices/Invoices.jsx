import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Plus, Search, Printer, Edit2, Ban, Loader2, FileText, SearchX, Download, Truck, Building2, Sparkles, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import api from '../../utils/api';
import { useAuthStore } from '../../store/authStore';
import Drawer from '../../components/Common/Drawer';
import VoucherDrawer from '../Accounts/VoucherDrawer';
import PaymentsBox, { PayTag } from '../Accounts/PaymentsBox';
import { inr, fmtDay, downloadCsv, dateOnly } from '../Accounts/accountUtils';
import { stateLabel, inr2 } from '../../utils/gst';
import InvoiceForm from './InvoiceForm';
import { printInvoice, COPIES } from './printInvoice';
import './Invoices.css';

const TABS = [
  { value: '', label: 'All issued' },
  { value: 'UNPAID', label: 'Unpaid' },
  { value: 'PARTIAL', label: 'Part paid' },
  { value: 'PAID', label: 'Paid' },
  { value: 'CANCELLED', label: 'Cancelled' },
];

export default function Invoices() {
  const role = useAuthStore((s) => s.user?.role);
  const canMoney = ['ADMIN', 'MANAGER', 'ACCOUNTANT'].includes(role);
  const canDemo = ['ADMIN', 'MANAGER'].includes(role);
  const [demoBusy, setDemoBusy] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();

  const [tab, setTab] = useState('');
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [data, setData] = useState(null);
  const [page, setPage] = useState(1);
  const [form, setForm] = useState(null); // { invoice?, fromChallan? }
  const [viewId, setViewId] = useState(null);

  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 250); return () => clearTimeout(t); }, [search]);
  useEffect(() => { setPage(1); }, [tab, q]);

  const load = useCallback(async () => {
    const params = { page, limit: 50, search: q || undefined };
    if (tab === 'CANCELLED') params.status = 'CANCELLED'; else if (tab) params.pay = tab;
    try { const { data: d } = await api.get('/invoices', { params }); setData(d); } catch { toast.error('Could not load invoices'); setData((x) => x || { invoices: [], total: 0, summary: {} }); }
  }, [page, q, tab]);
  useEffect(() => { load(); }, [load]);

  // Arriving from a challan's "Make invoice" button
  useEffect(() => {
    const ch = location.state?.fromChallan;
    if (ch) { setForm({ fromChallan: ch }); navigate('.', { replace: true, state: null }); }
  }, [location.state, navigate]);

  const sm = data?.summary || {};
  const toggleDemo = async () => {
    const removing = sm.demoCount > 0;
    if (removing && !confirm(`Remove the ${sm.demoCount} demo invoices and demo customers?`)) return;
    setDemoBusy(true);
    try {
      if (removing) { await api.delete('/invoices/demo'); toast.success('Demo invoices removed'); }
      else { const { data: d } = await api.post('/invoices/demo'); toast.success(`${d.created} demo invoices added — open one and press Print`); }
      load();
    } catch (err) { toast.error(err.response?.data?.error || 'Could not do that'); } finally { setDemoBusy(false); }
  };
  const exportCsv = async () => {
    const { data: all } = await api.get('/invoices', { params: { limit: 2000, status: 'ALL', search: q || undefined } });
    downloadCsv(`sales-invoices-${new Date().toISOString().slice(0, 10)}.csv`,
      ['Invoice No', 'Date', 'Buyer', 'GSTIN', 'Place of supply', 'Taxable', 'CGST', 'SGST', 'IGST', 'Total', 'Received', 'Status'],
      all.invoices.map((r) => [r.invoiceNo, dateOnly(r.invoiceDate), r.buyerName, r.buyerGstin || '', stateLabel(r.placeOfSupply), r.taxableValue, r.cgst, r.sgst, r.igst, r.grandTotal, r.paid,
        r.status === 'CANCELLED' ? 'Cancelled' : r.payStatus]));
  };

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1 style={{ fontSize: 22, fontWeight: 700 }}>Sales Invoices</h1>
          <p style={{ color: 'var(--text-secondary)', fontSize: 13 }}>GST tax invoices — create, print and collect payment</p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          {canDemo && data && (
            <button className="btn btn-secondary" onClick={toggleDemo} disabled={demoBusy}
              title={sm.demoCount ? 'Delete the sample invoices and sample customers' : 'Add 5 sample invoices to see how it works. They use their own DEMO numbers and do not touch stock.'}>
              {demoBusy ? <Loader2 size={15} className="spin" /> : sm.demoCount ? <Trash2 size={15} /> : <Sparkles size={15} />}
              {sm.demoCount ? 'Remove demo invoices' : 'Add demo invoices'}
            </button>
          )}
          <button className="btn btn-secondary" onClick={exportCsv} disabled={!data?.total}><Download size={15} /> Export</button>
          <button className="btn btn-primary" onClick={() => setForm({})}><Plus size={16} /> New invoice</button>
        </div>
      </div>

      <div className="stat-strip">
        <Stat label="This month" value={inr(sm.monthSales)} sub={`${sm.monthCount || 0} invoices`} />
        <Stat label="GST this month" value={inr(sm.monthGst)} sub="Output tax to pay" />
        <Stat label="To collect" value={inr(sm.outstanding)} sub={`${sm.unpaidCount || 0} invoices not fully paid`} tone={sm.outstanding > 0 ? 'warn' : ''} />
        <Stat label="This financial year" value={inr(sm.fySales)} sub={`${sm.fyCount || 0} invoices`} />
      </div>

      <div className="card card-flush">
        <div className="ch-toolbar">
          <div className="segmented" role="tablist" aria-label="Filter invoices">
            {TABS.map((t) => <button key={t.value} role="tab" aria-selected={tab === t.value} className={tab === t.value ? 'active' : ''} onClick={() => setTab(t.value)}>{t.label}</button>)}
          </div>
          <div className="search-bar" style={{ maxWidth: 320, marginLeft: 'auto' }}>
            <Search size={15} style={{ color: 'var(--text-muted)' }} />
            <input placeholder="Invoice no., buyer, GSTIN, vehicle…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search invoices" />
          </div>
        </div>

        {!data ? <div style={{ display: 'grid', placeItems: 'center', height: 200 }}><Loader2 className="spin" size={22} /></div>
          : data.invoices.length === 0 ? (
            <div className="empty-state">
              {q || tab ? <SearchX size={40} /> : <FileText size={40} />}
              <h3>{q || tab ? 'No invoices match' : 'No invoices yet'}</h3>
              <p>{q || tab ? 'Try another search or tab.' : 'Make your first GST invoice. Customers, HSN and tax are filled in for you.'}</p>
              {!q && !tab && (
                <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
                  <button className="btn btn-primary" onClick={() => setForm({})}><Plus size={15} /> New invoice</button>
                  {canDemo && <button className="btn btn-secondary" onClick={toggleDemo} disabled={demoBusy}><Sparkles size={15} /> Add demo invoices</button>}
                </div>
              )}
            </div>
          ) : (
            <>
              <div className="table-wrapper">
                <table className="ch-table">
                  <thead><tr><th>Invoice</th><th>Buyer</th><th className="hide-mobile">Tax</th><th className="num">Amount</th><th className="hide-mobile" /></tr></thead>
                  <tbody>
                    {data.invoices.map((r) => (
                      <tr key={r.id} className="clickable" onClick={() => setViewId(r.id)} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setViewId(r.id)}>
                        <td>
                          <div className="ch-number mono">{r.invoiceNo} {r.invoiceNo.startsWith('DEMO/') && <span className="badge badge-yellow" style={{ fontFamily: 'inherit' }}>Demo</span>}</div>
                          <div className="ch-sub">{fmtDay(r.invoiceDate)}{r.saleId && <> · <Truck size={11} style={{ verticalAlign: -1 }} /> challan</>}</div>
                        </td>
                        <td>
                          <div className="ch-customer truncate">{r.buyerName}</div>
                          <div className="ch-sub truncate mono">{r.buyerGstin || <span style={{ fontFamily: 'inherit' }}>Unregistered</span>}</div>
                        </td>
                        <td className="hide-mobile"><span className={`inv-chip ${r.interState ? 'igst' : ''}`}>{r.interState ? 'IGST' : 'CGST+SGST'}</span></td>
                        <td className="num">
                          <div className={`ch-amount ${r.status === 'CANCELLED' ? 'inv-struck' : ''}`}>{inr(r.grandTotal)}</div>
                          {r.status === 'CANCELLED' ? <span className="badge badge-red">Cancelled</span> : <PayTag payStatus={r.payStatus} due={r.due} />}
                        </td>
                        <td className="hide-mobile" onClick={(e) => e.stopPropagation()}>
                          <button className="btn btn-ghost btn-icon btn-sm" title="Print" aria-label={`Print ${r.invoiceNo}`}
                            onClick={() => printInvoice(() => api.get(`/invoices/${r.id}`).then((x) => x.data), ['original'])}><Printer size={15} /></button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="ch-foot">
                Showing {(page - 1) * 50 + 1}–{(page - 1) * 50 + data.invoices.length} of {data.total}
                {data.total > 50 && (
                  <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                    <button className="btn btn-secondary btn-sm" disabled={page === 1} onClick={() => setPage((p) => p - 1)}>Previous</button>
                    <button className="btn btn-secondary btn-sm" disabled={page * 50 >= data.total} onClick={() => setPage((p) => p + 1)}>Next</button>
                  </span>
                )}
              </div>
            </>
          )}
      </div>

      {form && (
        <InvoiceForm invoice={form.invoice} fromChallan={form.fromChallan} onClose={() => setForm(null)}
          onSaved={(inv) => { setForm(null); load(); setViewId(inv.id); }} />
      )}
      {viewId && !form && (
        <InvoiceView id={viewId} canMoney={canMoney} onClose={() => setViewId(null)} onChanged={load}
          onEdit={(inv) => setForm({ invoice: inv })} />
      )}
    </div>
  );
}

function Stat({ label, value, sub, tone }) {
  return (
    <div className="stat-mini">
      <div className="stat-mini-label">{label}</div>
      <div className="stat-mini-value" style={tone === 'warn' ? { color: 'var(--yellow-light)' } : undefined}>{value}</div>
      <div className="stat-mini-sub">{sub}</div>
    </div>
  );
}

function InvoiceView({ id, canMoney, onClose, onChanged, onEdit }) {
  const [inv, setInv] = useState(null);
  const [voucher, setVoucher] = useState(null);
  const [copies, setCopies] = useState(['original']);
  const [printOpen, setPrintOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const printRef = useRef(null);

  const load = useCallback(() => api.get(`/invoices/${id}`).then(({ data }) => setInv(data)).catch(() => { toast.error('Could not open the invoice'); onClose(); }), [id, onClose]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!printOpen) return undefined;
    const off = (e) => { if (!printRef.current?.contains(e.target)) setPrintOpen(false); };
    document.addEventListener('mousedown', off);
    return () => document.removeEventListener('mousedown', off);
  }, [printOpen]);

  const cancel = async () => {
    const reason = prompt(`Cancel invoice ${inv.invoiceNo}?\n\nThe number stays used (GST rules), stock comes back, and it shows as cancelled.\n\nReason:`);
    if (reason === null) return;
    setBusy(true);
    try {
      const { data } = await api.post(`/invoices/${inv.id}/cancel`, { reason });
      setInv(data); onChanged(); toast.success(`${data.invoiceNo} cancelled`);
    } catch (err) { toast.error(err.response?.data?.error || 'Could not cancel'); } finally { setBusy(false); }
  };

  const cancelled = inv?.status === 'CANCELLED';
  return (
    <>
      <Drawer
        open onClose={onClose} width={720}
        title={inv ? <span className="mono">{inv.invoiceNo}</span> : 'Invoice'}
        subtitle={inv && `${fmtDay(inv.invoiceDate)} · ${inv.buyerName}${inv.createdBy?.name ? ` · by ${inv.createdBy.name}` : ''}`}
        headerExtra={inv && (cancelled ? <span className="badge badge-red">Cancelled</span> : <span className={`inv-chip ${inv.interState ? 'igst' : ''}`}>{inv.interState ? 'IGST' : 'CGST + SGST'}</span>)}
        footer={inv && (
          <>
            {!cancelled && canMoney && <button className="btn btn-ghost" style={{ color: 'var(--red-light)' }} onClick={cancel} disabled={busy}><Ban size={15} /> Cancel invoice</button>}
            <span className="spacer" />
            {!cancelled && <button className="btn btn-secondary" onClick={() => onEdit(inv)}><Edit2 size={15} /> Edit</button>}
            <div className="inv-print" ref={printRef}>
              <button className="btn btn-primary" onClick={() => setPrintOpen((v) => !v)} aria-expanded={printOpen}><Printer size={15} /> Print</button>
              {printOpen && (
                <div className="inv-print-menu" role="dialog" aria-label="Copies to print">
                  <div className="inv-print-title">Copies</div>
                  {COPIES.map((c) => (
                    <label key={c.key} className="inv-check">
                      <input type="checkbox" checked={copies.includes(c.key)} onChange={(e) => setCopies((x) => (e.target.checked ? [...x, c.key] : x.filter((k) => k !== c.key)))} />
                      {c.label}
                    </label>
                  ))}
                  <button className="btn btn-primary btn-sm" style={{ width: '100%', marginTop: 8 }} disabled={!copies.length}
                    onClick={() => { printInvoice(inv, copies); setPrintOpen(false); }}>Print {copies.length} {copies.length === 1 ? 'copy' : 'copies'}</button>
                </div>
              )}
            </div>
          </>
        )}
      >
        {!inv ? <div style={{ display: 'grid', placeItems: 'center', height: 240 }}><Loader2 className="spin" size={22} /></div> : (
          <div className="inv-view">
            {inv.fy === 'DEMO' && <div className="alert inv-info"><Sparkles size={16} /><div>Sample invoice — not a real sale. It prints with a SAMPLE stamp and didn't change stock.</div></div>}
            {cancelled && <div className="alert vc-warn"><Ban size={16} /><div>Cancelled {fmtDay(inv.cancelledAt)}{inv.cancelReason ? ` — ${inv.cancelReason}` : ''}. Stock was returned.</div></div>}
            {!inv.company?.gstin && <div className="alert vc-warn"><Building2 size={16} /><div>Your GSTIN isn't set — add it in Settings → Company &amp; invoice before printing.</div></div>}
            <div className="ch-detail-grid">
              <div className="ch-box">
                <div className="ch-box-label">Bill to</div>
                <div className="ch-box-title">{inv.buyerName}</div>
                {inv.buyerAddress && <div className="ch-box-line">{inv.buyerAddress}</div>}
                <div className="ch-box-line">GSTIN <span className="mono">{inv.buyerGstin || 'Unregistered'}</span></div>
                {inv.buyerPhone && <div className="ch-box-line">{inv.buyerPhone}</div>}
                {inv.shipAddress && <div className="ch-box-line" style={{ marginTop: 6 }}><b>Ship to:</b> {inv.shipName ? `${inv.shipName}, ` : ''}{inv.shipAddress}</div>}
              </div>
              <div className="ch-box">
                <div className="ch-box-label">Details</div>
                <div className="ch-box-line">Place of supply <b>{stateLabel(inv.placeOfSupply)}</b></div>
                {inv.dueDate && <div className="ch-box-line">Due <b>{fmtDay(inv.dueDate)}</b></div>}
                {inv.paymentTerms && <div className="ch-box-line">Terms <b>{inv.paymentTerms}</b></div>}
                {inv.sale && <div className="ch-box-line">From challan <b className="mono">{inv.sale.saleNumber}</b></div>}
                {inv.vehicleNo && <div className="ch-box-line">Vehicle <b className="mono">{inv.vehicleNo}</b></div>}
                {inv.ewayBillNo && <div className="ch-box-line">E-way bill <b className="mono">{inv.ewayBillNo}</b></div>}
                {inv.reverseCharge && <div className="ch-box-line"><b>Reverse charge applies</b></div>}
              </div>
            </div>

            <div className="ch-section-label">{inv.items.length} {inv.items.length === 1 ? 'item' : 'items'}</div>
            <div className="table-wrapper">
              <table className="ch-table inv-view-items">
                <thead><tr><th>Item</th><th className="num">Qty</th><th className="num">Rate</th><th className="num">GST</th><th className="num">Taxable</th></tr></thead>
                <tbody>
                  {inv.items.map((it) => (
                    <tr key={it.id}>
                      <td><div className="ch-customer">{it.description}</div><div className="ch-sub">{it.hsn ? `HSN ${it.hsn}` : 'No HSN'}{Number(it.discountPct) ? ` · ${Number(it.discountPct)}% off` : ''}</div></td>
                      <td className="num">{Number(it.quantity)} {it.unit}</td>
                      <td className="num">{inr2(it.rate)}</td>
                      <td className="num">{Number(it.gstRate)}%</td>
                      <td className="num">{inr2(it.taxable)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="inv-totals inv-totals-view">
              <div><span>Taxable value</span><span>{inr2(inv.taxableValue)}</span></div>
              {inv.interState ? <div><span>IGST</span><span>{inr2(inv.igst)}</span></div> : <>
                <div><span>CGST</span><span>{inr2(inv.cgst)}</span></div><div><span>SGST</span><span>{inr2(inv.sgst)}</span></div>
              </>}
              {Number(inv.roundOff) !== 0 && <div><span>Round off</span><span>{inr2(inv.roundOff)}</span></div>}
              <div className="inv-grand"><span>Total</span><span>₹ {inr2(inv.grandTotal)}</span></div>
              <div className="inv-words">{inv.amountInWords}</div>
            </div>

            {!cancelled && (
              <>
                <div className="ch-section-label">Payment</div>
                <PaymentsBox receipt total={Number(inv.grandTotal)} paid={inv.paid} due={inv.due} payStatus={inv.payStatus} payments={inv.receipts}
                  disabled={!canMoney} onRecord={() => setVoucher({ preset: { type: 'RECEIPT', for: 'invoice', invoiceId: inv.id, amount: inv.due > 0 ? String(inv.due) : '', lockType: true } })}
                  onOpen={canMoney ? (p) => setVoucher({ entry: p }) : undefined} />
              </>
            )}
          </div>
        )}
      </Drawer>
      {voucher && <VoucherDrawer entry={voucher.entry} preset={voucher.preset} onClose={() => setVoucher(null)} onSaved={() => { load(); onChanged(); }} />}
    </>
  );
}
