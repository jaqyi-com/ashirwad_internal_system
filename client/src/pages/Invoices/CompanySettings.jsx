import { useEffect, useState } from 'react';
import { Building2, Loader2, CheckCircle2 } from 'lucide-react';
import toast from 'react-hot-toast';
import api from '../../utils/api';
import { useAuthStore } from '../../store/authStore';
import Combobox from '../../components/Common/Combobox';
import { STATE_OPTIONS, gstinProblem, stateOfGstin } from '../../utils/gst';
import '../Challans/Challans.css';

const KEYS = ['name', 'addressLine1', 'addressLine2', 'city', 'stateCode', 'pincode', 'gstin', 'pan', 'phone', 'email', 'website',
  'bankName', 'bankAccountNo', 'bankIfsc', 'bankBranch', 'upiId', 'invoicePrefix', 'invoiceTerms', 'declaration', 'signatory'];

/** Seller details printed on every invoice (Settings → Company & invoice). */
export default function CompanySettings() {
  const canEdit = ['ADMIN', 'MANAGER'].includes(useAuthStore((s) => s.user?.role));
  const [f, setF] = useState(null);
  const [saved, setSaved] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get('/company').then(({ data }) => {
      const x = Object.fromEntries(KEYS.map((k) => [k, data[k] ?? '']));
      setF(x); setSaved(x);
    }).catch(() => toast.error('Could not load company details'));
  }, []);

  if (!f) return <div className="card" style={{ display: 'grid', placeItems: 'center', height: 160, marginBottom: 20 }}><Loader2 className="spin" size={20} /></div>;

  const set = (k, v) => setF((x) => {
    const next = { ...x, [k]: v };
    if (k === 'gstin') { const sc = stateOfGstin(v.toUpperCase()); if (sc && v.trim().length >= 2) next.stateCode = sc; }
    return next;
  });
  const dirty = JSON.stringify(f) !== JSON.stringify(saved);
  const gErr = f.gstin && f.gstin.trim().length >= 15 ? gstinProblem(f.gstin) : null;

  const save = async () => {
    if (!f.name.trim()) return toast.error('Company name is required');
    if (!f.stateCode) return toast.error('Choose your state — it decides CGST/SGST or IGST');
    setBusy(true);
    try {
      const { data } = await api.put('/company', f);
      const x = Object.fromEntries(KEYS.map((k) => [k, data[k] ?? '']));
      setF(x); setSaved(x);
      toast.success('Company details saved');
    } catch (err) { toast.error(err.response?.data?.error || 'Could not save'); } finally { setBusy(false); }
  };

  const In = ({ k, label, ph, mono, span, max, upper }) => (
    <div className="form-group" style={span ? { gridColumn: '1 / -1' } : undefined}>
      <label className="form-label" htmlFor={`co-${k}`}>{label}</label>
      <input id={`co-${k}`} className={`form-input ${mono ? 'mono' : ''}`} value={f[k]} maxLength={max} placeholder={ph} disabled={!canEdit}
        onChange={(e) => set(k, upper ? e.target.value.toUpperCase() : e.target.value)} />
    </div>
  );

  return (
    <div className="card" style={{ marginBottom: 20 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
        <Building2 size={18} style={{ color: 'var(--accent-light)' }} />
        <div style={{ fontWeight: 700, fontSize: 15 }}>Company &amp; invoice</div>
        {!f.gstin || !f.stateCode ? <span className="badge badge-yellow" style={{ marginLeft: 'auto' }}>Needed for invoices</span>
          : <span className="badge badge-green" style={{ marginLeft: 'auto' }}><CheckCircle2 size={11} /> Ready</span>}
      </div>
      <p style={{ color: 'var(--text-secondary)', fontSize: 13, marginBottom: 16 }}>Printed at the top and bottom of every sales invoice.</p>

      <div className="form-grid">
        {In({ k: 'name', label: 'Business name *', span: true })}
        {/* Inline calls (not <In/>) so inputs keep focus while typing */}
        {In({ k: 'gstin', label: 'GSTIN', ph: '09ABCDE1234F1Z5', mono: true, max: 15, upper: true })}
        {In({ k: 'pan', label: 'PAN', ph: 'From GSTIN if blank', mono: true, max: 10, upper: true })}
        {gErr && <div className="form-hint" style={{ gridColumn: '1 / -1', color: 'var(--red-light)', marginTop: -8 }}>{gErr}</div>}
        {In({ k: 'addressLine1', label: 'Address line 1', span: true })}
        {In({ k: 'addressLine2', label: 'Address line 2', span: true })}
        {In({ k: 'city', label: 'City' })}
        {In({ k: 'pincode', label: 'PIN code', max: 6 })}
        <div className="form-group" style={{ gridColumn: '1 / -1' }}>
          <label className="form-label">State * <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>· same state as the buyer → CGST + SGST, other state → IGST</span></label>
          <Combobox value={f.stateCode} onChange={(v) => set('stateCode', v || '')} options={STATE_OPTIONS} placeholder="Choose state…" searchPlaceholder="Search state or code…" />
        </div>
        {In({ k: 'phone', label: 'Phone' })}
        {In({ k: 'email', label: 'Email' })}
      </div>

      <div className="ch-section-label">Bank details on invoice</div>
      <div className="form-grid">
        {In({ k: 'bankName', label: 'Bank' })}
        {In({ k: 'bankBranch', label: 'Branch' })}
        {In({ k: 'bankAccountNo', label: 'Account number', mono: true })}
        {In({ k: 'bankIfsc', label: 'IFSC', mono: true, max: 11, upper: true })}
        {In({ k: 'upiId', label: 'UPI ID (adds a scan-to-pay QR)', ph: 'name@bank', span: true })}
      </div>

      <div className="ch-section-label">Invoice</div>
      <div className="form-grid">
        <div className="form-group">
          <label className="form-label">Number prefix</label>
          <input className="form-input mono" value={f.invoicePrefix} maxLength={6} disabled={!canEdit} onChange={(e) => set('invoicePrefix', e.target.value.toUpperCase())} />
          <span className="form-hint">Invoices are numbered {f.invoicePrefix || 'INV'}/26-27/0001, restarting each financial year.</span>
        </div>
        {In({ k: 'signatory', label: 'Signatory line', ph: 'Authorised Signatory' })}
        <div className="form-group" style={{ gridColumn: '1 / -1' }}>
          <label className="form-label">Terms &amp; conditions</label>
          <textarea className="form-textarea" rows={3} value={f.invoiceTerms} disabled={!canEdit} onChange={(e) => set('invoiceTerms', e.target.value)}
            placeholder={'1. Goods once sold will not be taken back.\n2. Interest @18% p.a. on payments after the due date.\n3. Subject to local jurisdiction.'} />
        </div>
        <div className="form-group" style={{ gridColumn: '1 / -1' }}>
          <label className="form-label">Declaration</label>
          <textarea className="form-textarea" rows={2} value={f.declaration} disabled={!canEdit} onChange={(e) => set('declaration', e.target.value)}
            placeholder="We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct." />
        </div>
      </div>

      {canEdit && (
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}>
          <button className="btn btn-primary" onClick={save} disabled={busy || !dirty}>{busy ? 'Saving…' : dirty ? 'Save company details' : 'Saved'}</button>
        </div>
      )}
    </div>
  );
}
