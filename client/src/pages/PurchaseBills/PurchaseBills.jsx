import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import api from '../../utils/api';
import { formatCurrency, formatDate, formatDateTime } from '../../utils/helpers';
import { useAuthStore } from '../../store/authStore';
import {
  Upload, Search, X, Receipt, SearchX, Eye, Trash2, RefreshCw, CheckCircle2, Download,
  ExternalLink, MessageCircle, Globe, AlertTriangle, Plus, ZoomIn, ZoomOut, Loader2, Undo2, FileText, Copy, ArrowUpRight,
} from 'lucide-react';
import toast from 'react-hot-toast';
import Drawer from '../../components/Common/Drawer';
import ActionMenu from '../../components/Common/ActionMenu';
import { useDebounced } from '../../components/Common/popover';
import PaymentsBox, { PayTag } from '../Accounts/PaymentsBox';
import VoucherDrawer from '../Accounts/VoucherDrawer';
import '../Challans/Challans.css';
import './PurchaseBills.css';

const STATUS = {
  PROCESSING:   { label: 'Reading…',     badge: 'badge-gray' },
  NEEDS_REVIEW: { label: 'Needs review', badge: 'badge-yellow' },
  VERIFIED:     { label: 'Verified',     badge: 'badge-green' },
  FAILED:       { label: 'Unreadable',   badge: 'badge-red' },
  DUPLICATE:    { label: 'Duplicate',    badge: 'badge-orange' },
};
const TABS = ['', 'NEEDS_REVIEW', 'VERIFIED', 'FAILED', 'DUPLICATE'];
const STR_FIELDS = ['vendorName', 'vendorGstin', 'vendorPhone', 'vendorAddress', 'buyerName', 'buyerGstin', 'invoiceNumber', 'category', 'paymentMode', 'notes'];
const NUM_FIELDS = ['subtotal', 'cgst', 'sgst', 'igst', 'taxAmount', 'discount', 'otherCharges', 'roundOff', 'totalAmount'];
const num = (v) => (v === null || v === undefined || v === '' ? null : parseFloat(v));
const fmtPhone = (n) => (n ? `+${String(n).replace(/^\+/, '')}` : '');
const whoSent = (b) => (b.source === 'WEB' ? `uploaded by ${b.senderName || 'web'}` : `from ${b.senderName || fmtPhone(b.senderWaNumber)}`);

function toForm(b) {
  const f = {};
  STR_FIELDS.forEach((k) => { f[k] = b[k] ?? ''; });
  NUM_FIELDS.forEach((k) => { f[k] = b[k] === null || b[k] === undefined ? '' : String(parseFloat(b[k])); });
  f.invoiceDate = b.invoiceDate ? String(b.invoiceDate).slice(0, 10) : '';
  f.items = (Array.isArray(b.items) ? b.items : []).map((it) => ({
    description: it.description ?? '', hsn: it.hsn ?? '', quantity: it.quantity ?? '', unit: it.unit ?? '',
    rate: it.rate ?? '', gstPercent: it.gstPercent ?? '', amount: it.amount ?? '',
  }));
  return f;
}

export default function PurchaseBills() {
  const role = useAuthStore((s) => s.user?.role);
  const canDelete = role === 'ADMIN' || role === 'MANAGER';

  const [bills, setBills]         = useState([]);
  const [summary, setSummary]     = useState(null);
  const [total, setTotal]         = useState(0);
  const [loading, setLoading]     = useState(true);
  const [status, setStatus]       = useState('');
  const [search, setSearch]       = useState('');
  const debounced                 = useDebounced(search, 300);
  const [uploading, setUploading] = useState(false);
  const [openId, setOpenId]       = useState(null);
  const fileRef = useRef();

  const load = useCallback(async () => {
    try {
      const { data } = await api.get('/purchase-bills', { params: { status: status || undefined, search: debounced || undefined, limit: 200 } });
      setBills(data.bills); setTotal(data.total); setSummary(data.summary);
    } catch (e) {
      if (e.response?.status === 403) toast.error('You do not have access to purchase bills');
    } finally { setLoading(false); }
  }, [status, debounced]);

  useEffect(() => { load(); }, [load]);

  // While a bill is being read, refresh quietly until it's done.
  const anyProcessing = bills.some((b) => b.status === 'PROCESSING');
  useEffect(() => {
    if (!anyProcessing) return undefined;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [anyProcessing, load]);

  const upload = async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length) return;
    const tooBig = files.filter((f) => f.size > 4 * 1024 * 1024);
    if (tooBig.length) toast.error(`Skipped ${tooBig.map((f) => f.name).join(', ')} (over 4 MB)`);
    const queue = files.filter((f) => f.size <= 4 * 1024 * 1024);
    if (!queue.length) return;

    setUploading(true);
    const t = toast.loading(queue.length > 1 ? `Reading ${queue.length} files…` : 'Uploading and reading bill…');
    const results = [];
    let done = 0;
    // A few at a time: each file is read by the AI on the server.
    for (let i = 0; i < queue.length; i += 3) {
      await Promise.all(queue.slice(i, i + 3).map(async (file) => {
        const fd = new FormData();
        fd.append('file', file);
        try {
          const { data } = await api.post('/purchase-bills', fd);
          results.push({ file, bills: [data, ...(data.extraBills || [])] });
        } catch (err) {
          if (err.response?.status === 409) results.push({ file, duplicateOf: err.response.data.duplicateOf || [] });
          else results.push({ file, error: err.response?.data?.error || 'Upload failed' });
        }
        done += 1;
        if (queue.length > 1) toast.loading(`Reading files… ${done}/${queue.length}`, { id: t });
      }));
    }
    setUploading(false);
    load();

    const bills = results.flatMap((r) => r.bills || []);
    const failedUploads = results.filter((r) => r.error);
    const unreadable = bills.filter((b) => b.status === 'FAILED').length;
    const split = results.filter((r) => (r.bills || []).length > 1);
    const sameFile = results.filter((r) => r.duplicateOf);
    const dupBills = bills.filter((b) => b.status === 'DUPLICATE');
    if (!bills.length) {
      if (sameFile.length) {
        toast.error(sameFile.length === 1
          ? `${sameFile[0].file.name} was already uploaded as ${sameFile[0].duplicateOf.map((b) => b.refNumber).join(', ')} — not saved again`
          : `${sameFile.length} files were already uploaded — not saved again`, { id: t, duration: 7000 });
      } else toast.error(failedUploads[0]?.error || 'Upload failed', { id: t });
      return;
    }

    const newCount = bills.length - dupBills.length;
    const parts = [`${newCount} new bill${newCount === 1 ? '' : 's'} captured`];
    if (dupBills.length) parts.push(`${dupBills.length} duplicate${dupBills.length === 1 ? '' : 's'} of earlier bills (not counted)`);
    if (sameFile.length) parts.push(`${sameFile.length} file${sameFile.length === 1 ? ' was' : 's were'} already uploaded`);
    if (split.length) parts.push(`${split.map((r) => `${r.bills.length} in ${r.file.name}`).join(', ')}`);
    if (unreadable) parts.push(`${unreadable} unreadable`);
    if (failedUploads.length) parts.push(`${failedUploads.length} file${failedUploads.length === 1 ? '' : 's'} failed: ${failedUploads.map((r) => r.file.name).join(', ')}`);
    toast[unreadable || failedUploads.length || dupBills.length || sameFile.length ? 'error' : 'success'](parts.join(' · '), { id: t, duration: 7000 });
    if (bills.length === 1) setOpenId(bills[0].id);
  };

  const remove = async (b) => {
    if (!confirm(`Delete ${b.refNumber}${b.vendorName ? ` (${b.vendorName})` : ''}? The original image is deleted too.`)) return false;
    try {
      await api.delete(`/purchase-bills/${b.id}`);
      toast.success(`${b.refNumber} deleted`);
      load();
      return true;
    } catch (err) { toast.error(err.response?.data?.error || 'Could not delete bill'); return false; }
  };

  const counts = summary?.counts || {};
  const allCount = Object.values(counts).reduce((a, n) => a + n, 0);

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1>Purchase Bills</h1>
          <p>Photos, PDFs and Word files sent to the WhatsApp number are read automatically. Review and verify them here.</p>
        </div>
        <button className="btn btn-primary" onClick={() => fileRef.current.click()} disabled={uploading}>
          {uploading ? <Loader2 size={16} className="spin" /> : <Upload size={16} />} Upload bills
        </button>
        <input ref={fileRef} type="file" multiple hidden onChange={upload}
          accept="image/*,application/pdf,.pdf,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" />
      </div>

      <div className="stat-strip">
        <Stat label="This month" value={summary ? formatCurrency(summary.monthSpend) : '—'} sub={summary ? `${summary.monthCount} bill${summary.monthCount === 1 ? '' : 's'}` : ' '} />
        <Stat label="Total captured" value={summary ? formatCurrency(summary.totalSpend) : '—'} sub={`${allCount - (counts.FAILED || 0) - (counts.DUPLICATE || 0)} bills${counts.DUPLICATE ? ` · ${counts.DUPLICATE} duplicate${counts.DUPLICATE === 1 ? '' : 's'} not counted` : ''}`} />
        <Stat label="Needs review" value={summary ? (counts.NEEDS_REVIEW || 0) : '—'} sub="Check the AI's reading" tone={counts.NEEDS_REVIEW ? 'warn' : undefined} />
        <Stat label="Unreadable" value={summary ? (counts.FAILED || 0) : '—'} sub="Fill in by hand or re-read" tone={counts.FAILED ? 'bad' : undefined} />
      </div>

      <div className="card card-flush pb-panel">
        <div className="ch-toolbar">
          <div className="segmented" role="tablist" aria-label="Filter by status">
            {TABS.map((s) => (
              <button key={s || 'all'} role="tab" aria-selected={status === s} className={status === s ? 'active' : ''} onClick={() => setStatus(s)}>
                {s ? STATUS[s].label : 'All'} <span className="count">{s ? (counts[s] || 0) : allCount}</span>
              </button>
            ))}
          </div>
          <div className="search-bar ch-search">
            <Search size={16} />
            <input placeholder="Vendor, GSTIN, bill no., sender…" value={search} onChange={(e) => setSearch(e.target.value)} />
            {search && <button className="icon-btn" style={{ width: 24, height: 24 }} onClick={() => setSearch('')} aria-label="Clear search"><X size={14} /></button>}
          </div>
        </div>

        {loading ? (
          <div>{[...Array(5)].map((_, i) => (
            <div key={i} style={{ display: 'flex', gap: 14, alignItems: 'center', padding: 16, borderTop: '1px solid var(--border)' }}>
              <div className="skeleton" style={{ width: 40, height: 40, borderRadius: 9 }} />
              <div style={{ flex: 1 }}><div className="skeleton" style={{ height: 13, width: 180, marginBottom: 7 }} /><div className="skeleton" style={{ height: 11, width: 120 }} /></div>
              <div className="skeleton" style={{ height: 13, width: 80 }} />
            </div>
          ))}</div>
        ) : bills.length === 0 ? (
          <div className="empty-state">
            {status || debounced ? <SearchX size={40} /> : <Receipt size={40} />}
            <h3>{status || debounced ? 'No bills match' : 'No bills yet'}</h3>
            <p>{status || debounced
              ? 'Try another status or search term.'
              : 'Send bills to your business WhatsApp number as photos, PDFs or Word files — or upload them here.'}</p>
            {status || debounced
              ? <button className="btn btn-secondary" onClick={() => { setStatus(''); setSearch(''); }}>Clear filters</button>
              : <button className="btn btn-primary" onClick={() => fileRef.current.click()}><Upload size={16} /> Upload bill</button>}
          </div>
        ) : (
          <div className="table-wrapper">
            <table className="ch-table pb-table">
              <thead>
                <tr>
                  <th>Bill</th>
                  <th>Received</th>
                  <th className="num">Amount</th>
                  <th className="hide-mobile">Bill date</th>
                  <th className="hide-mobile hide-tablet">Category</th>
                  <th className="hide-mobile">Status</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {bills.map((b) => (
                  <tr key={b.id} onClick={() => setOpenId(b.id)} className={b.status === 'DUPLICATE' ? 'is-cancelled' : ''}>
                    <td>
                      <div className="pb-cell">
                        <div className={`pb-icon ${b.status === 'FAILED' ? 'bad' : b.status === 'DUPLICATE' ? 'dup' : ''}`}>
                          {b.status === 'PROCESSING' ? <Loader2 size={17} className="spin" /> : b.status === 'DUPLICATE' ? <Copy size={17} /> : /pdf|word/.test(b.file?.mimeType || '') ? <FileText size={17} /> : <Receipt size={17} />}
                        </div>
                        <div style={{ minWidth: 0 }}>
                          <div className="ch-customer truncate">
                            {b.vendorName || (b.status === 'PROCESSING' ? 'Reading bill…' : <span className="text-muted">Unknown vendor</span>)}
                          </div>
                          <div className="ch-sub">
                            <span className="mono">{b.refNumber}</span>
                            {b.invoiceNumber && <span className="hide-mobile">· #{b.invoiceNumber}</span>}
                            {b.duplicateOf && <span className="pb-dup-of"><Copy size={11} /> of {b.duplicateOf.refNumber}</span>}
                            <span className={`badge ${STATUS[b.status].badge} hide-desktop ch-mobile-badge`}>{STATUS[b.status].label}</span>
                          </div>
                        </div>
                      </div>
                    </td>
                    <td>
                      <div className="pb-from">
                        {b.source === 'WHATSAPP' ? <MessageCircle size={13} /> : <Globe size={13} />}
                        <span className="truncate">{b.senderName || fmtPhone(b.senderWaNumber) || 'Web upload'}</span>
                        <span className="text-muted hide-mobile">· {formatDate(b.createdAt)}</span>
                      </div>
                    </td>
                    <td className="num"><span className="ch-amount">{b.totalAmount !== null ? formatCurrency(b.totalAmount) : '—'}</span>{b.totalAmount > 0 && !['DUPLICATE', 'FAILED', 'PROCESSING'].includes(b.status) && <PayTag payStatus={b.payStatus} due={b.due} />}</td>
                    <td className="hide-mobile pb-date">{b.invoiceDate ? formatDate(b.invoiceDate) : '—'}</td>
                    <td className="hide-mobile hide-tablet">{b.category ? <span className="badge badge-gray">{b.category}</span> : <span className="text-muted">—</span>}</td>
                    <td className="hide-mobile"><span className={`badge badge-dot ${STATUS[b.status].badge}`}>{STATUS[b.status].label}</span></td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <div className="row-actions">
                        <ActionMenu items={[
                          { label: 'Open bill', icon: Eye, onClick: () => setOpenId(b.id) },
                          { divider: true, hidden: !canDelete },
                          { label: 'Delete', icon: Trash2, danger: true, hidden: !canDelete, onClick: () => remove(b) },
                        ]} />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="ch-foot">Showing {bills.length} of {total} bills{anyProcessing && ' · refreshing while bills are being read'}</div>
          </div>
        )}
      </div>

      {openId && (
        <BillDrawer
          key={openId}
          id={openId}
          onOpen={setOpenId}
          canDelete={canDelete}
          onClose={() => setOpenId(null)}
          onChanged={load}
          onDelete={async (b) => { if (await remove(b)) setOpenId(null); }}
        />
      )}
    </div>
  );
}

function Stat({ label, value, sub, tone }) {
  const color = tone === 'warn' ? 'var(--yellow-light)' : tone === 'bad' ? 'var(--red-light)' : undefined;
  return (
    <div className="stat-mini">
      <div className="stat-mini-label">{label}</div>
      <div className="stat-mini-value" style={color ? { color } : undefined}>{value}</div>
      <div className="stat-mini-sub">{sub}</div>
    </div>
  );
}

// ─── Detail / review drawer ───────────────────────────────

function BillDrawer({ id, canDelete, onClose, onChanged, onDelete, onOpen }) {
  const [bill, setBill]     = useState(null);
  const [form, setForm]     = useState(null);
  const [fileUrl, setFileUrl] = useState(null);
  const [fileErr, setFileErr] = useState(false);
  const [busy, setBusy]     = useState('');
  const [zoom, setZoom]     = useState(false);
  const [voucher, setVoucher] = useState(null);

  const fetchBill = useCallback(async () => {
    const { data } = await api.get(`/purchase-bills/${id}`);
    setBill(data); setForm(toForm(data));
    return data;
  }, [id]);

  useEffect(() => {
    let url;
    fetchBill().catch(() => { toast.error('Could not load bill'); onClose(); });
    api.get(`/purchase-bills/${id}/file`, { responseType: 'blob' })
      .then(({ data }) => { url = URL.createObjectURL(data); setFileUrl(url); })
      .catch(() => setFileErr(true));
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [id, fetchBill, onClose]);

  // Keep polling while the AI is still reading this bill.
  useEffect(() => {
    if (bill?.status !== 'PROCESSING') return undefined;
    const t = setInterval(() => fetchBill().then((b) => { if (b.status !== 'PROCESSING') onChanged(); }), 4000);
    return () => clearInterval(t);
  }, [bill?.status, fetchBill, onChanged]);

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const setItem = (i, k, v) => setForm((f) => ({ ...f, items: f.items.map((it, idx) => (idx === i ? { ...it, [k]: v } : it)) }));
  const addItem = () => setForm((f) => ({ ...f, items: [...f.items, { description: '', hsn: '', quantity: '', unit: '', rate: '', gstPercent: '', amount: '' }] }));
  const removeItem = (i) => setForm((f) => ({ ...f, items: f.items.filter((_, idx) => idx !== i) }));

  const dirty = useMemo(() => bill && form && JSON.stringify(toForm(bill)) !== JSON.stringify(form), [bill, form]);

  const itemsSum = useMemo(() => (form?.items || []).reduce((a, it) => a + (num(it.amount) || 0), 0), [form?.items]);
  const computedTotal = useMemo(() => {
    if (!form) return null;
    const parts = ['subtotal', 'taxAmount', 'otherCharges', 'roundOff'].map((k) => num(form[k]) || 0);
    const disc = num(form.discount) || 0;
    if (num(form.subtotal) === null) return null;
    return parts.reduce((a, n) => a + n, 0) - disc;
  }, [form]);
  const totalMismatch = computedTotal !== null && num(form?.totalAmount) !== null && Math.abs(computedTotal - num(form.totalAmount)) > 1.5;

  const payload = () => {
    const p = {};
    STR_FIELDS.forEach((k) => { p[k] = form[k]; });
    NUM_FIELDS.forEach((k) => { p[k] = form[k] === '' ? null : form[k]; });
    p.invoiceDate = form.invoiceDate || null;
    p.items = form.items.filter((it) => String(it.description).trim() || it.amount !== '');
    return p;
  };

  const save = async (nextStatus) => {
    setBusy(nextStatus || 'save');
    try {
      const body = payload();
      if (nextStatus) body.status = nextStatus;
      const { data } = await api.put(`/purchase-bills/${id}`, body);
      setBill(data); setForm(toForm(data));
      toast.success(nextStatus === 'VERIFIED' ? `${data.refNumber} verified`
        : nextStatus === 'NEEDS_REVIEW' ? (bill.status === 'DUPLICATE' ? `${data.refNumber} kept as a separate bill` : 'Moved back to review')
        : 'Changes saved');
      onChanged();
    } catch (err) { toast.error(err.response?.data?.error || 'Could not save'); }
    finally { setBusy(''); }
  };

  const reread = async () => {
    if (dirty && !confirm('Re-reading replaces the details with a fresh AI reading. Discard your unsaved edits?')) return;
    if (!dirty && bill.status === 'NEEDS_REVIEW' && !confirm('Re-read this bill with AI? Current details will be replaced.')) return;
    setBusy('reread');
    try {
      const { data } = await api.post(`/purchase-bills/${id}/reprocess`);
      setBill(data); setForm(toForm(data));
      toast[data.status === 'FAILED' ? 'error' : 'success'](data.status === 'FAILED' ? 'Still could not read this bill' : 'Bill re-read');
      onChanged();
    } catch (err) { toast.error(err.response?.data?.error || 'Could not re-read'); }
    finally { setBusy(''); }
  };

  const close = () => { if (dirty && !confirm('Discard unsaved changes?')) return; onClose(); };
  const isPdf = bill?.file?.mimeType === 'application/pdf';
  const isDocx = /wordprocessingml/.test(bill?.file?.mimeType || '');
  const kind = isPdf ? 'PDF' : isDocx ? 'Word file' : 'image';
  const ext = isPdf ? 'pdf' : isDocx ? 'docx' : 'jpg';
  const verified = bill?.status === 'VERIFIED';
  const isDup = bill?.status === 'DUPLICATE';
  const openOther = (otherId) => { if (dirty && !confirm('Discard unsaved changes?')) return; onOpen(otherId); };

  return (
    <Drawer
      open
      onClose={close}
      width={1120}
      closeOnOverlay={false}
      title={bill ? <><span>{bill.vendorName || 'Purchase bill'}</span><span className={`badge badge-dot ${STATUS[bill.status].badge}`}>{STATUS[bill.status].label}</span></> : 'Loading…'}
      subtitle={bill && (
        <span className="pb-subtitle">
          <span className="mono">{bill.refNumber}</span>
          <span>·</span>
          {bill.source === 'WHATSAPP' ? <MessageCircle size={13} /> : <Globe size={13} />}
          <span>{bill.source === 'WHATSAPP' ? `${bill.senderName ? `${bill.senderName} ` : ''}${fmtPhone(bill.senderWaNumber)}` : `Uploaded by ${bill.senderName || 'web'}`}</span>
          <span>·</span>
          <span>{formatDateTime(bill.createdAt)}</span>
        </span>
      )}
      footer={bill && (
        <>
          {canDelete && <button className="btn btn-ghost" style={{ color: 'var(--red-light)' }} onClick={() => onDelete(bill)} disabled={!!busy}><Trash2 size={15} /> <span className="hide-mobile">Delete</span></button>}
          {!verified && !isDup && <button className="btn btn-ghost" onClick={reread} disabled={!!busy || bill.status === 'PROCESSING'}>
            <RefreshCw size={15} className={busy === 'reread' ? 'spin' : ''} /> <span className="hide-mobile">Re-read with AI</span>
          </button>}
          <span className="spacer" />
          {isDup ? (
            <>
              <button className="btn btn-secondary" onClick={() => save()} disabled={!!busy || !dirty}>{busy === 'save' ? 'Saving…' : 'Save'}</button>
              <button className="btn btn-primary" onClick={() => save('NEEDS_REVIEW')} disabled={!!busy}>{busy === 'NEEDS_REVIEW' ? 'Saving…' : 'Not a duplicate'}</button>
            </>
          ) : verified ? (
            <>
              <button className="btn btn-secondary" onClick={() => save('NEEDS_REVIEW')} disabled={!!busy}><Undo2 size={15} /> <span className="hide-mobile">Reopen</span></button>
              <button className="btn btn-primary" onClick={() => save()} disabled={!!busy || !dirty}>{busy === 'save' ? 'Saving…' : 'Save changes'}</button>
            </>
          ) : (
            <>
              <button className="btn btn-secondary" onClick={() => save()} disabled={!!busy || !dirty || bill.status === 'PROCESSING'}>{busy === 'save' ? 'Saving…' : 'Save'}</button>
              <button className="btn btn-primary" onClick={() => save('VERIFIED')} disabled={!!busy || bill.status === 'PROCESSING'}>
                <CheckCircle2 size={15} /> {busy === 'VERIFIED' ? 'Verifying…' : dirty ? 'Save & verify' : 'Mark verified'}
              </button>
            </>
          )}
        </>
      )}
    >
      {!bill || !form ? (
        <div style={{ display: 'grid', placeItems: 'center', height: 300 }}><Loader2 size={22} className="spin" /></div>
      ) : (
        <div className="pb-detail">
          {/* Original */}
          <div className="pb-viewer">
            <div className="pb-viewer-bar">
              <span>Original {kind}{bill.file?.size ? ` · ${(bill.file.size / 1024).toFixed(0)} KB` : ''}</span>
              <div style={{ display: 'flex', gap: 2 }}>
                {!isPdf && !isDocx && fileUrl && <button className="icon-btn" onClick={() => setZoom((z) => !z)} title={zoom ? 'Fit' : 'Zoom'} aria-label={zoom ? 'Fit to panel' : 'Zoom in'}>{zoom ? <ZoomOut size={16} /> : <ZoomIn size={16} />}</button>}
                {fileUrl && !isDocx && <a className="icon-btn" href={fileUrl} target="_blank" rel="noreferrer" title="Open in new tab" aria-label="Open in new tab"><ExternalLink size={16} /></a>}
                {fileUrl && <a className="icon-btn" href={fileUrl} download={bill.file?.fileName || `${bill.refNumber}.${ext}`} title="Download" aria-label="Download"><Download size={16} /></a>}
              </div>
            </div>
            <div className={`pb-viewer-body ${zoom ? 'zoomed' : ''}`}>
              {fileErr ? <div className="text-muted">Original file unavailable</div>
                : !fileUrl ? <Loader2 size={20} className="spin" />
                : isPdf ? <iframe src={fileUrl} title="Bill PDF" />
                : isDocx ? (
                  <div className="pb-docx">
                    <FileText size={34} />
                    <div className="pb-docx-name">{bill.file?.fileName || 'Word document'}</div>
                    <div className="text-muted">Browsers can't preview Word files. Download it to compare with the details.</div>
                    <a className="btn btn-secondary btn-sm" href={fileUrl} download={bill.file?.fileName || `${bill.refNumber}.docx`}><Download size={14} /> Download</a>
                  </div>
                )
                : <img src={fileUrl} alt={`Bill ${bill.refNumber}`} onClick={() => setZoom((z) => !z)} />}
            </div>
          </div>

          {/* Extracted details */}
          <div className="pb-fields">
            {bill.status === 'PROCESSING' && (
              <div className="alert pb-alert-info"><Loader2 size={16} className="spin" /><div>The AI is reading this bill. Details will appear here in a few seconds.</div></div>
            )}
            {bill.errorMessage && (
              <div className="alert alert-error"><AlertTriangle size={16} /><div>{bill.errorMessage}{bill.status === 'FAILED' && ' Type the details in yourself, or try Re-read with AI.'}</div></div>
            )}
            {bill.status === 'NEEDS_REVIEW' && !bill.errorMessage && (
              <div className="alert pb-alert-warn">
                <AlertTriangle size={16} />
                <div>Read by AI{bill.confidence !== null && bill.confidence !== undefined ? ` (${Math.round(bill.confidence * 100)}% confident)` : ''}. Compare with the original, correct anything wrong, then mark it verified.</div>
              </div>
            )}
            {verified && (
              <div className="alert pb-alert-ok"><CheckCircle2 size={16} /><div>Verified {bill.verifiedAt ? formatDateTime(bill.verifiedAt) : ''}</div></div>
            )}
            {isDup && bill.duplicateOf && (
              <div className="alert pb-alert-dup">
                <Copy size={16} />
                <div style={{ flex: 1 }}>
                  <strong>Duplicate — not counted in totals.</strong> Same bill as <DupRef b={bill.duplicateOf} onOpen={openOther} />, received {formatDateTime(bill.duplicateOf.createdAt)} {whoSent(bill.duplicateOf)}.
                  <div className="pb-alert-sub">If this is actually a different bill, choose <b>Not a duplicate</b>. Otherwise you can delete it.</div>
                </div>
              </div>
            )}
            {!isDup && bill.duplicates?.length > 0 && (
              <div className="alert pb-alert-info">
                <Copy size={16} />
                <div>Sent again {bill.duplicates.length} time{bill.duplicates.length === 1 ? '' : 's'}: {bill.duplicates.map((d, i) => (
                  <span key={d.id}>{i > 0 && ', '}<DupRef b={d} onOpen={openOther} /> <span className="text-muted">({formatDate(d.createdAt)}, {whoSent(d)})</span></span>
                ))}. Copies are kept but not counted.</div>
              </div>
            )}
            {!isDup && bill.possibleMatches?.length > 0 && (
              <div className="alert pb-alert-warn">
                <AlertTriangle size={16} />
                <div>Same bill number as {bill.possibleMatches.map((d, i) => <span key={d.id}>{i > 0 && ', '}<DupRef b={d} onOpen={openOther} /></span>)}{bill.notDuplicate ? ' — marked as not a duplicate.' : '. Check this isn\'t the same bill.'}</div>
              </div>
            )}

            <section className="form-section">
              <div className="form-section-head"><div className="form-section-title">Vendor</div></div>
              <div className="form-grid">
                <F label="Vendor name" className="span-2" value={form.vendorName} onChange={(v) => set('vendorName', v)} />
                <F label="GSTIN" mono value={form.vendorGstin} onChange={(v) => set('vendorGstin', v.toUpperCase())} placeholder="15-character GSTIN" />
                <F label="Phone" value={form.vendorPhone} onChange={(v) => set('vendorPhone', v)} />
                <F label="Address" className="span-2" value={form.vendorAddress} onChange={(v) => set('vendorAddress', v)} />
              </div>
            </section>

            <section className="form-section">
              <div className="form-section-head"><div className="form-section-title">Bill</div></div>
              <div className="form-grid">
                <F label="Bill / invoice no." mono value={form.invoiceNumber} onChange={(v) => set('invoiceNumber', v)} />
                <F label="Bill date" type="date" value={form.invoiceDate} onChange={(v) => set('invoiceDate', v)} />
                <F label="Category" value={form.category} onChange={(v) => set('category', v)} placeholder="e.g. Hardware, Fuel" list="pb-categories" />
                <F label="Payment mode" value={form.paymentMode} onChange={(v) => set('paymentMode', v)} placeholder="Cash, UPI, Credit…" />
                <F label="Billed to" value={form.buyerName} onChange={(v) => set('buyerName', v)} />
                <F label="Buyer GSTIN" mono value={form.buyerGstin} onChange={(v) => set('buyerGstin', v.toUpperCase())} />
              </div>
              <datalist id="pb-categories">
                {['Hardware', 'Raw material', 'Electrical', 'Fuel', 'Transport', 'Stationery', 'Food', 'Services', 'Repairs', 'Packaging'].map((c) => <option key={c} value={c} />)}
              </datalist>
            </section>

            <section className="form-section">
              <div className="form-section-head">
                <div className="form-section-title">Items <span className="text-muted" style={{ fontWeight: 500 }}>· {form.items.length}</span></div>
                {form.items.length > 0 && <div className="form-section-desc">Sum {formatCurrency(itemsSum)}</div>}
              </div>
              <div className="pb-items">
                {form.items.length > 0 && (
                  <div className="pb-item pb-item-head hide-mobile">
                    <span>Description</span><span>HSN</span><span className="num">Qty</span><span className="num">Rate</span><span className="num">GST %</span><span className="num">Amount</span><span />
                  </div>
                )}
                {form.items.map((it, i) => (
                  <div key={i} className="pb-item">
                    <input className="form-input" value={it.description} onChange={(e) => setItem(i, 'description', e.target.value)} placeholder="Item" aria-label="Description" />
                    <input className="form-input mono" value={it.hsn} onChange={(e) => setItem(i, 'hsn', e.target.value)} placeholder="HSN" aria-label="HSN" />
                    <input className="form-input num" type="number" step="any" value={it.quantity} onChange={(e) => setItem(i, 'quantity', e.target.value)} placeholder="Qty" aria-label="Quantity" />
                    <input className="form-input num" type="number" step="any" value={it.rate} onChange={(e) => setItem(i, 'rate', e.target.value)} placeholder="Rate" aria-label="Rate" />
                    <input className="form-input num" type="number" step="any" value={it.gstPercent} onChange={(e) => setItem(i, 'gstPercent', e.target.value)} placeholder="GST %" aria-label="GST percent" />
                    <input className="form-input num" type="number" step="any" value={it.amount} onChange={(e) => setItem(i, 'amount', e.target.value)} placeholder="Amount" aria-label="Amount" />
                    <button type="button" className="btn btn-ghost btn-sm btn-icon" onClick={() => removeItem(i)} aria-label="Remove item"><Trash2 size={14} /></button>
                  </div>
                ))}
                <button type="button" className="line-add" onClick={addItem}><Plus size={15} /> Add item</button>
              </div>
            </section>

            <section className="form-section">
              <div className="form-section-head"><div className="form-section-title">Amounts</div></div>
              <div className="form-grid-3">
                <F label="Taxable value" money value={form.subtotal} onChange={(v) => set('subtotal', v)} />
                <F label="CGST" money value={form.cgst} onChange={(v) => set('cgst', v)} />
                <F label="SGST" money value={form.sgst} onChange={(v) => set('sgst', v)} />
                <F label="IGST" money value={form.igst} onChange={(v) => set('igst', v)} />
                <F label="Total GST" money value={form.taxAmount} onChange={(v) => set('taxAmount', v)} />
                <F label="Discount" money value={form.discount} onChange={(v) => set('discount', v)} />
                <F label="Other charges" money value={form.otherCharges} onChange={(v) => set('otherCharges', v)} />
                <F label="Round off" money value={form.roundOff} onChange={(v) => set('roundOff', v)} />
                <F label="Grand total" money strong value={form.totalAmount} onChange={(v) => set('totalAmount', v)} />
              </div>
              {totalMismatch && (
                <div className="form-hint pb-mismatch"><AlertTriangle size={13} /> Taxable value + GST + charges − discount = {formatCurrency(computedTotal)}, which doesn't match the grand total. Check the figures.</div>
              )}
            </section>

            {Number(bill.totalAmount) > 0 && bill.status !== 'DUPLICATE' && bill.status !== 'FAILED' && (
              <section className="form-section">
                <div className="form-section-head"><div className="form-section-title">Payment</div></div>
                <PaymentsBox total={bill.totalAmount} paid={bill.paid} due={bill.due} payStatus={bill.payStatus} payments={bill.payments}
                  onRecord={() => setVoucher({ preset: { type: 'PAYMENT', for: 'bill', purchaseBillId: bill.id, amount: bill.due > 0 ? String(bill.due) : '' } })}
                  onOpen={(entry) => setVoucher({ entry })} />
              </section>
            )}

            <section className="form-section">
              <div className="form-group">
                <label className="form-label" htmlFor="pb-notes">Notes</label>
                <textarea id="pb-notes" className="form-textarea" rows={2} value={form.notes} onChange={(e) => set('notes', e.target.value)} placeholder="Which business / project this was for, etc." />
              </div>
            </section>
          </div>
        </div>
      )}
      {voucher && <VoucherDrawer entry={voucher.entry} preset={voucher.preset} onClose={() => setVoucher(null)} onSaved={async () => {
        // Refresh only the payment figures, so unsaved edits in the form are kept.
        const { data } = await api.get(`/purchase-bills/${id}`);
        setBill((b) => ({ ...b, payments: data.payments, paid: data.paid, due: data.due, payStatus: data.payStatus }));
        onChanged();
      }} />}
    </Drawer>
  );
}

function F({ label, value, onChange, className = '', mono, money, strong, type = 'text', ...rest }) {
  const input = (
    <input
      className={`form-input ${mono ? 'mono' : ''} ${money ? 'num' : ''}`}
      style={strong ? { fontWeight: 700 } : undefined}
      type={money ? 'number' : type}
      step={money ? 'any' : undefined}
      inputMode={money ? 'decimal' : undefined}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      {...rest}
    />
  );
  return (
    <div className={`form-group ${className}`}>
      <label className="form-label">{label}</label>
      {money ? <div className="input-affix"><span className="affix">₹</span>{input}</div> : input}
    </div>
  );
}

function DupRef({ b, onOpen }) {
  return (
    <button type="button" className="pb-dup-ref" onClick={() => onOpen(b.id)} title={`Open ${b.refNumber}`}>
      <span className="mono">{b.refNumber}</span>
      {b.vendorName && <span> · {b.vendorName}</span>}
      {b.totalAmount !== null && b.totalAmount !== undefined && <span> · {formatCurrency(b.totalAmount)}</span>}
      <ArrowUpRight size={12} />
    </button>
  );
}
