import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus, Trash2, Loader2, UserPlus, Truck, ChevronDown, AlertTriangle } from 'lucide-react';
import toast from 'react-hot-toast';
import api from '../../utils/api';
import Drawer from '../../components/Common/Drawer';
import Combobox from '../../components/Common/Combobox';
import { STATE_OPTIONS, STATES, GST_RATES, computeInvoice, gstinProblem, stateOfGstin, inr2 } from '../../utils/gst';
import { today, dateOnly } from '../Accounts/accountUtils';
import './Invoices.css';

const LINE = { productId: '', description: '', hsn: '', quantity: '1', unit: 'pcs', rate: '', discountPct: '', gstRate: '18' };
const DISPATCH = ['buyerOrderNo', 'buyerOrderDate', 'deliveryNote', 'dispatchedVia', 'vehicleNo', 'ewayBillNo', 'lrNo', 'destination'];
const blank = () => ({
  customerId: '', buyerName: '', buyerAddress: '', buyerGstin: '', buyerPhone: '', buyerStateCode: '',
  shipTo: false, shipName: '', shipAddress: '', shipStateCode: '', placeOfSupply: '',
  invoiceDate: today(), dueDate: '', paymentTerms: '', reverseCharge: false, roundOff: true,
  ...Object.fromEntries(DISPATCH.map((k) => [k, ''])), notes: '', terms: null, saleId: '', items: [{ ...LINE }],
});
const s = (v) => (v === null || v === undefined ? '' : String(v));
const custAddress = (c) => [c?.address, [c?.city, c?.pincode].filter(Boolean).join(' - ')].filter(Boolean).join(', ');

/**
 * Create or edit a GST tax invoice.
 * `invoice`: one to edit. `fromChallan`: a delivery challan (sale with items) to bill.
 */
export default function InvoiceForm({ invoice, fromChallan, onClose, onSaved }) {
  const editing = !!invoice;
  const [company, setCompany] = useState(null);
  const [customers, setCustomers] = useState([]);
  const [products, setProducts] = useState([]);
  const [nextNo, setNextNo] = useState('');
  const [busy, setBusy] = useState(false);
  const [newCust, setNewCust] = useState(null);
  const [showDispatch, setShowDispatch] = useState(false);

  const [f, setF] = useState(() => {
    if (invoice) {
      return {
        ...blank(),
        ...Object.fromEntries(['customerId', 'buyerName', 'buyerAddress', 'buyerGstin', 'buyerPhone', 'buyerStateCode', 'shipName', 'shipAddress', 'shipStateCode',
          'placeOfSupply', 'paymentTerms', 'notes', 'saleId', ...DISPATCH].map((k) => [k, s(invoice[k])])),
        buyerOrderDate: dateOnly(invoice.buyerOrderDate), invoiceDate: dateOnly(invoice.invoiceDate), dueDate: dateOnly(invoice.dueDate),
        shipTo: !!(invoice.shipAddress || invoice.shipName), reverseCharge: invoice.reverseCharge, roundOff: Number(invoice.roundOff) !== 0 || Number.isInteger(Number(invoice.grandTotal)),
        terms: invoice.terms || '',
        items: invoice.items.map((it) => ({
          productId: it.productId || '', description: it.description, hsn: s(it.hsn), quantity: s(Number(it.quantity)), unit: s(it.unit),
          rate: s(Number(it.rate)), discountPct: Number(it.discountPct) ? s(Number(it.discountPct)) : '', gstRate: s(Number(it.gstRate)),
        })),
      };
    }
    return blank();
  });
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));

  useEffect(() => {
    api.get('/company').then(({ data }) => {
      setCompany(data);
      setF((x) => (x.terms === null ? { ...x, terms: data.invoiceTerms || '' } : x));
    }).catch(() => setCompany({}));
    api.get('/customers').then(({ data }) => setCustomers(Array.isArray(data) ? data : [])).catch(() => {});
    api.get('/products', { params: { limit: 2000 } }).then(({ data }) => setProducts(data.products || [])).catch(() => {});
  }, []);

  useEffect(() => {
    if (editing) return;
    api.get('/invoices/next-number', { params: { date: f.invoiceDate } }).then(({ data }) => setNextNo(data.invoiceNo)).catch(() => {});
  }, [f.invoiceDate, editing]);

  const pickCustomer = (id, list = customers) => {
    const c = list.find((x) => x.id === id);
    setF((x) => ({
      ...x, customerId: id || '',
      buyerName: c ? c.company || c.name : '', buyerAddress: c ? custAddress(c) : '', buyerGstin: c?.gstNumber || '',
      buyerPhone: c?.phone || '', buyerStateCode: c?.stateCode || stateOfGstin(c?.gstNumber) || '',
      shipTo: !!c?.shippingAddress, shipName: '', shipAddress: c?.shippingAddress || '', shipStateCode: c?.shippingStateCode || '',
      placeOfSupply: '', paymentTerms: x.paymentTerms || c?.paymentTerms || '',
    }));
  };

  // Bill a delivery challan: customer and items come from it; stock already went out with it.
  useEffect(() => {
    if (!fromChallan || !customers.length && fromChallan.customerId) return;
    setF((x) => {
      if (x.saleId === fromChallan.id) return x;
      const c = customers.find((y) => y.id === fromChallan.customerId);
      return {
        ...x, saleId: fromChallan.id, deliveryNote: fromChallan.saleNumber,
        ...(c && {
          customerId: c.id, buyerName: c.company || c.name, buyerAddress: custAddress(c), buyerGstin: c.gstNumber || '', buyerPhone: c.phone || '',
          buyerStateCode: c.stateCode || stateOfGstin(c.gstNumber) || '', shipTo: !!c.shippingAddress, shipAddress: c.shippingAddress || '', shipStateCode: c.shippingStateCode || '',
        }),
        items: fromChallan.items.map((it) => ({
          productId: it.productId, description: it.product?.name || '', hsn: s(it.product?.hsnCode), quantity: s(it.quantity), unit: it.product?.unit || 'pcs',
          rate: s(Number(it.unitPrice)), discountPct: '', gstRate: s(Number(it.gstPercent ?? it.product?.gstPercent ?? 18)),
        })),
      };
    });
  }, [fromChallan, customers]);

  const custOpts = useMemo(() => customers.map((c) => ({
    value: c.id, label: c.company || c.name, sub: [c.company && c.name, c.gstNumber || 'Unregistered', c.city].filter(Boolean).join(' · '), keywords: `${c.name} ${c.phone || ''} ${c.gstNumber || ''}`,
  })), [customers]);
  const productsById = useMemo(() => Object.fromEntries(products.map((p) => [p.id, p])), [products]);
  const prodOpts = useMemo(() => products.map((p) => ({
    value: p.id, label: p.name, sub: [p.partNumber, `₹${inr2(p.price)}`, `${p.currentStock} in stock`, p.hsnCode && `HSN ${p.hsnCode}`].filter(Boolean).join(' · '), keywords: `${p.partNumber || ''} ${p.hsnCode || ''}`,
  })), [products]);

  const setLine = (i, patch) => setF((x) => ({ ...x, items: x.items.map((l, j) => (j === i ? { ...l, ...patch } : l)) }));
  const pickProduct = (i, id) => {
    const p = productsById[id];
    if (!p) return setLine(i, { productId: '' });
    setLine(i, { productId: p.id, description: p.name, hsn: s(p.hsnCode), unit: p.unit || 'pcs', rate: s(Number(p.price || 0)), gstRate: s(Number(p.gstPercent ?? 18)) });
  };
  const addLine = () => setF((x) => ({ ...x, items: [...x.items, { ...LINE }] }));
  const removeLine = (i) => setF((x) => ({ ...x, items: x.items.length > 1 ? x.items.filter((_, j) => j !== i) : [{ ...LINE }] }));

  // Place of supply → tax type
  const pos = f.placeOfSupply || (f.shipTo && f.shipStateCode) || f.buyerStateCode || company?.stateCode || '';
  const inter = !!(company?.stateCode && pos && pos !== company.stateCode);
  const t = computeInvoice(f.items, { interState: inter, roundOff: f.roundOff });
  const gErr = f.buyerGstin && f.buyerGstin.length >= 15 ? gstinProblem(f.buyerGstin) : null;
  const noCompany = company && !company.stateCode;

  const stockWarn = !f.saleId && f.items.some((l) => {
    const p = productsById[l.productId];
    if (!p) return false;
    const already = editing ? invoice.items.filter((it) => it.productId === p.id).reduce((a, it) => a + Number(it.quantity), 0) : 0;
    return Number(l.quantity) > p.currentStock + already;
  });

  const save = async () => {
    if (!f.buyerName.trim()) return toast.error('Choose a customer or type the buyer name');
    if (gErr) return toast.error(gErr);
    if (!pos) return toast.error('Choose the place of supply');
    const lines = f.items.filter((l) => l.productId || l.description.trim() || Number(l.rate));
    if (!lines.length) return toast.error('Add at least one item');
    const bad = lines.findIndex((l) => !(l.productId || l.description.trim()) || !(Number(l.quantity) > 0));
    if (bad >= 0) return toast.error(`Line ${bad + 1}: choose an item and enter the quantity`);
    const body = {
      ...f, placeOfSupply: pos,
      shipName: f.shipTo ? f.shipName : '', shipAddress: f.shipTo ? f.shipAddress : '', shipStateCode: f.shipTo ? f.shipStateCode : '',
      saleId: f.saleId || undefined, customerId: f.customerId || null, terms: f.terms || '',
      items: lines.map((l) => ({ ...l, productId: l.productId || null })),
    };
    delete body.shipTo;
    setBusy(true);
    try {
      const { data } = editing ? await api.put(`/invoices/${invoice.id}`, body) : await api.post('/invoices', body);
      toast.success(editing ? `${data.invoiceNo} updated` : `Invoice ${data.invoiceNo} saved`);
      onSaved?.(data);
    } catch (err) { toast.error(err.response?.data?.error || 'Could not save the invoice'); } finally { setBusy(false); }
  };

  const createCustomer = async () => {
    if (!newCust.name.trim()) return toast.error('Enter the customer name');
    const p = gstinProblem(newCust.gstNumber); if (p) return toast.error(p);
    try {
      const { data } = await api.post('/customers', newCust);
      const list = [...customers, data].sort((a, b) => a.name.localeCompare(b.name));
      setCustomers(list); pickCustomer(data.id, list); setNewCust(null);
      toast.success(`${data.name} added to customers`);
    } catch (err) { toast.error(err.response?.data?.error || 'Could not add customer'); }
  };

  return (
    <Drawer
      open onClose={onClose} width={1080} closeOnOverlay={false}
      title={editing ? `Edit invoice ${invoice.invoiceNo}` : fromChallan ? `Invoice for challan ${fromChallan.saleNumber}` : 'New sales invoice'}
      subtitle={editing ? 'The invoice number stays the same' : nextNo ? <>Will be numbered <b className="mono">{nextNo}</b></> : 'GST tax invoice'}
      footer={(
        <>
          <div className="inv-foot-total"><span>Invoice total</span><b>₹ {inr2(t.grandTotal)}</b></div>
          <span className="spacer" />
          <button className="btn btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn btn-primary" onClick={save} disabled={busy || !company || noCompany}>
            {busy ? <><Loader2 size={15} className="spin" /> Saving…</> : editing ? 'Save changes' : 'Save invoice'}
          </button>
        </>
      )}
    >
      {!company ? <div style={{ display: 'grid', placeItems: 'center', height: 240 }}><Loader2 className="spin" size={22} /></div> : (
        <div className="inv-form">
          {noCompany && (
            <div className="alert vc-warn"><AlertTriangle size={16} /><div>Add your business GSTIN and state first — they print on the invoice and decide CGST/SGST or IGST. <Link to="/settings" onClick={onClose}>Open Settings</Link></div></div>
          )}
          {fromChallan && <div className="alert inv-info">Stock for these items already left with challan <b>{fromChallan.saleNumber}</b>, so this invoice won't reduce stock again.</div>}

          {/* ── Party & dates ── */}
          <div className="inv-top">
            <div className="inv-card">
              <div className="inv-card-head">
                <span>Buyer (Bill to)</span>
                {!newCust && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setNewCust({ name: '', company: '', gstNumber: '', stateCode: company.stateCode || '', address: '', city: '', pincode: '', phone: '' })}><UserPlus size={14} /> New customer</button>}
              </div>
              {newCust ? (
                <div className="inv-newcust">
                  <div className="form-grid">
                    <div className="form-group"><label className="form-label">Name *</label><input className="form-input" autoFocus value={newCust.name} onChange={(e) => setNewCust({ ...newCust, name: e.target.value })} /></div>
                    <div className="form-group"><label className="form-label">Firm name</label><input className="form-input" value={newCust.company} onChange={(e) => setNewCust({ ...newCust, company: e.target.value })} /></div>
                    <div className="form-group"><label className="form-label">GSTIN</label>
                      <input className="form-input mono" maxLength={15} value={newCust.gstNumber} placeholder="Blank if unregistered"
                        onChange={(e) => { const g = e.target.value.toUpperCase().replace(/\s/g, ''); const sc = stateOfGstin(g); setNewCust({ ...newCust, gstNumber: g, ...(sc && { stateCode: sc }) }); }} /></div>
                    <div className="form-group"><label className="form-label">Phone</label><input className="form-input" value={newCust.phone} onChange={(e) => setNewCust({ ...newCust, phone: e.target.value })} /></div>
                    <div className="form-group" style={{ gridColumn: '1 / -1' }}><label className="form-label">Address</label><input className="form-input" value={newCust.address} onChange={(e) => setNewCust({ ...newCust, address: e.target.value })} /></div>
                    <div className="form-group"><label className="form-label">City</label><input className="form-input" value={newCust.city} onChange={(e) => setNewCust({ ...newCust, city: e.target.value })} /></div>
                    <div className="form-group"><label className="form-label">State *</label><Combobox value={newCust.stateCode} onChange={(v) => setNewCust({ ...newCust, stateCode: v || '' })} options={STATE_OPTIONS} placeholder="State…" /></div>
                  </div>
                  <div className="inv-row-end"><button type="button" className="btn btn-secondary btn-sm" onClick={() => setNewCust(null)}>Cancel</button><button type="button" className="btn btn-primary btn-sm" onClick={createCustomer}>Add customer</button></div>
                </div>
              ) : (
                <>
                  <Combobox value={f.customerId} onChange={(v) => pickCustomer(v)} options={custOpts} placeholder="Choose customer…" searchPlaceholder="Name, phone or GSTIN…" emptyText="No customer — use New customer" />
                  {(f.customerId || f.buyerName) && (
                    <div className="form-grid" style={{ marginTop: 10 }}>
                      <div className="form-group" style={{ gridColumn: '1 / -1' }}><label className="form-label">Name on invoice</label><input className="form-input" value={f.buyerName} onChange={(e) => set('buyerName', e.target.value)} /></div>
                      <div className="form-group" style={{ gridColumn: '1 / -1' }}><label className="form-label">Address</label><textarea className="form-textarea" rows={2} value={f.buyerAddress} onChange={(e) => set('buyerAddress', e.target.value)} /></div>
                      <div className="form-group"><label className="form-label">GSTIN</label>
                        <input className="form-input mono" maxLength={15} value={f.buyerGstin} placeholder="Unregistered"
                          onChange={(e) => { const g = e.target.value.toUpperCase().replace(/\s/g, ''); const sc = stateOfGstin(g); setF((x) => ({ ...x, buyerGstin: g, ...(sc && { buyerStateCode: sc }) })); }} />
                        {gErr && <span className="form-hint" style={{ color: 'var(--red-light)' }}>{gErr}</span>}
                      </div>
                      <div className="form-group"><label className="form-label">State</label><Combobox value={f.buyerStateCode} onChange={(v) => set('buyerStateCode', v || '')} options={STATE_OPTIONS} placeholder="State…" /></div>
                    </div>
                  )}
                  {!f.customerId && !f.buyerName && (
                    <button type="button" className="btn btn-ghost btn-sm" style={{ marginTop: 6 }} onClick={() => set('buyerName', 'Cash')}>Cash sale (walk-in, no customer)</button>
                  )}
                </>
              )}
              <label className="inv-check"><input type="checkbox" checked={f.shipTo} onChange={(e) => set('shipTo', e.target.checked)} /> Deliver to a different address (consignee)</label>
              {f.shipTo && (
                <div className="form-grid">
                  <div className="form-group"><label className="form-label">Consignee name</label><input className="form-input" value={f.shipName} placeholder={f.buyerName} onChange={(e) => set('shipName', e.target.value)} /></div>
                  <div className="form-group"><label className="form-label">Delivery state</label><Combobox value={f.shipStateCode} onChange={(v) => set('shipStateCode', v || '')} options={STATE_OPTIONS} placeholder="State…" /></div>
                  <div className="form-group" style={{ gridColumn: '1 / -1' }}><label className="form-label">Delivery address</label><textarea className="form-textarea" rows={2} value={f.shipAddress} onChange={(e) => set('shipAddress', e.target.value)} /></div>
                </div>
              )}
            </div>

            <div className="inv-card">
              <div className="inv-card-head"><span>Invoice</span></div>
              <div className="form-grid">
                <div className="form-group"><label className="form-label">Invoice date *</label><input type="date" className="form-input" value={f.invoiceDate} onChange={(e) => set('invoiceDate', e.target.value)} /></div>
                <div className="form-group"><label className="form-label">Due date</label><input type="date" className="form-input" value={f.dueDate} min={f.invoiceDate} onChange={(e) => set('dueDate', e.target.value)} /></div>
                <div className="form-group" style={{ gridColumn: '1 / -1' }}>
                  <label className="form-label">Place of supply *</label>
                  <Combobox value={pos} onChange={(v) => set('placeOfSupply', v || '')} options={STATE_OPTIONS} placeholder="State…" />
                  {pos && company.stateCode && (
                    <span className={`inv-taxtype ${inter ? 'igst' : ''}`}>
                      {inter ? `Other state (${STATES[pos]}) → IGST` : `Same state as you → CGST + SGST`}
                    </span>
                  )}
                </div>
                <div className="form-group" style={{ gridColumn: '1 / -1' }}><label className="form-label">Payment terms</label><input className="form-input" value={f.paymentTerms} placeholder="e.g. 30 days, Advance, Cash" onChange={(e) => set('paymentTerms', e.target.value)} /></div>
                <label className="inv-check" style={{ gridColumn: '1 / -1' }}><input type="checkbox" checked={f.reverseCharge} onChange={(e) => set('reverseCharge', e.target.checked)} /> Tax payable on reverse charge</label>
              </div>
            </div>
          </div>

          {/* ── Items ── */}
          <div className="inv-items-wrap">
            <table className="inv-items">
              <thead>
                <tr><th style={{ width: 28 }}>#</th><th>Item / description</th><th style={{ width: 92 }}>HSN/SAC</th><th style={{ width: 74 }}>Qty</th><th style={{ width: 62 }}>Unit</th>
                  <th style={{ width: 100 }}>Rate ₹</th><th style={{ width: 62 }}>Disc %</th><th style={{ width: 72 }}>GST %</th><th style={{ width: 110 }} className="num">Amount ₹</th><th style={{ width: 34 }} /></tr>
              </thead>
              <tbody>
                {f.items.map((l, i) => {
                  const p = productsById[l.productId];
                  return (
                    <tr key={i}>
                      <td className="inv-n">{i + 1}</td>
                      <td>
                        <Combobox value={l.productId} onChange={(v) => pickProduct(i, v)} options={prodOpts} placeholder="Choose product…" searchPlaceholder="Name, part no. or HSN…" emptyText="No product — type a description below" />
                        <input className="form-input inv-desc" value={l.description} placeholder={l.productId ? 'Description on invoice' : 'Or type a service / freight / other item'} onChange={(e) => setLine(i, { description: e.target.value })} />
                        {p && !f.saleId && <div className={`inv-stock ${Number(l.quantity) > p.currentStock ? 'low' : ''}`}>{p.currentStock} in stock</div>}
                      </td>
                      <td><input className="form-input mono" inputMode="numeric" maxLength={8} value={l.hsn} onChange={(e) => setLine(i, { hsn: e.target.value.replace(/\D/g, '') })} /></td>
                      <td><input className="form-input" inputMode="decimal" value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} /></td>
                      <td><input className="form-input" value={l.unit} onChange={(e) => setLine(i, { unit: e.target.value })} /></td>
                      <td><input className="form-input" inputMode="decimal" value={l.rate} onChange={(e) => setLine(i, { rate: e.target.value })} /></td>
                      <td><input className="form-input" inputMode="decimal" value={l.discountPct} placeholder="0" onChange={(e) => setLine(i, { discountPct: e.target.value })} /></td>
                      <td><select className="form-select" value={l.gstRate} onChange={(e) => setLine(i, { gstRate: e.target.value })}>
                        {[...new Set([...GST_RATES, Number(l.gstRate)])].sort((a, b) => a - b).map((r) => <option key={r} value={String(r)}>{r}%</option>)}
                      </select></td>
                      <td className="num inv-amt">{inr2(t.lines[i]?.taxable)}</td>
                      <td><button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label={`Remove line ${i + 1}`} onClick={() => removeLine(i)}><Trash2 size={14} /></button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <button type="button" className="btn btn-secondary btn-sm" onClick={addLine}><Plus size={14} /> Add line</button>
            {stockWarn && <div className="alert vc-warn" style={{ marginTop: 10 }}><AlertTriangle size={16} /><div>Some quantities are more than the stock on hand — the invoice can't be saved until stock is enough.</div></div>}
          </div>

          {/* ── Dispatch, notes, totals ── */}
          <div className="inv-bottom">
            <div>
              <button type="button" className="inv-toggle" onClick={() => setShowDispatch((v) => !v)} aria-expanded={showDispatch}>
                <Truck size={15} /> Order &amp; dispatch details <span className="text-muted">(vehicle, e-way bill, LR…)</span>
                <ChevronDown size={15} style={{ marginLeft: 'auto', transform: showDispatch ? 'rotate(180deg)' : undefined }} />
              </button>
              {showDispatch && (
                <div className="form-grid" style={{ marginTop: 10 }}>
                  <div className="form-group"><label className="form-label">Buyer's order no.</label><input className="form-input" value={f.buyerOrderNo} onChange={(e) => set('buyerOrderNo', e.target.value)} /></div>
                  <div className="form-group"><label className="form-label">Order date</label><input type="date" className="form-input" value={f.buyerOrderDate} onChange={(e) => set('buyerOrderDate', e.target.value)} /></div>
                  <div className="form-group"><label className="form-label">Delivery note / challan</label><input className="form-input" value={f.deliveryNote} onChange={(e) => set('deliveryNote', e.target.value)} /></div>
                  <div className="form-group"><label className="form-label">Dispatched through</label><input className="form-input" value={f.dispatchedVia} placeholder="Transporter / By hand" onChange={(e) => set('dispatchedVia', e.target.value)} /></div>
                  <div className="form-group"><label className="form-label">Vehicle no.</label><input className="form-input mono" value={f.vehicleNo} placeholder="UP16AB1234" onChange={(e) => set('vehicleNo', e.target.value.toUpperCase())} /></div>
                  <div className="form-group"><label className="form-label">E-way bill no.</label><input className="form-input mono" inputMode="numeric" maxLength={12} value={f.ewayBillNo} onChange={(e) => set('ewayBillNo', e.target.value.replace(/\D/g, ''))} />
                    {t.grandTotal > 50000 && inter && !f.ewayBillNo && <span className="form-hint">Goods over ₹50,000 to another state usually need an e-way bill.</span>}</div>
                  <div className="form-group"><label className="form-label">LR / RR no.</label><input className="form-input" value={f.lrNo} onChange={(e) => set('lrNo', e.target.value)} /></div>
                  <div className="form-group"><label className="form-label">Destination</label><input className="form-input" value={f.destination} onChange={(e) => set('destination', e.target.value)} /></div>
                </div>
              )}
              <div className="form-group" style={{ marginTop: 14 }}><label className="form-label">Remarks (printed)</label><textarea className="form-textarea" rows={2} value={f.notes} onChange={(e) => set('notes', e.target.value)} /></div>
              <div className="form-group"><label className="form-label">Terms &amp; conditions</label><textarea className="form-textarea" rows={3} value={f.terms ?? ''} onChange={(e) => set('terms', e.target.value)} /></div>
            </div>

            <div className="inv-totals">
              <div><span>Taxable value</span><span>{inr2(t.taxableValue)}</span></div>
              {inter ? <div><span>IGST</span><span>{inr2(t.igst)}</span></div> : <>
                <div><span>CGST</span><span>{inr2(t.cgst)}</span></div>
                <div><span>SGST</span><span>{inr2(t.sgst)}</span></div>
              </>}
              <div>
                <label className="inv-check" style={{ margin: 0 }}><input type="checkbox" checked={f.roundOff} onChange={(e) => set('roundOff', e.target.checked)} /> Round off</label>
                <span>{t.roundOff > 0 ? '+' : ''}{inr2(t.roundOff)}</span>
              </div>
              <div className="inv-grand"><span>Total</span><span>₹ {inr2(t.grandTotal)}</span></div>
            </div>
          </div>
        </div>
      )}
    </Drawer>
  );
}
