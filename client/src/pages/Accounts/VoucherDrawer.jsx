import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDownLeft, ArrowUpRight, ArrowLeftRight, Trash2, Loader2, AlertTriangle, Landmark } from 'lucide-react';
import toast from 'react-hot-toast';
import api from '../../utils/api';
import { useAuthStore } from '../../store/authStore';
import Drawer from '../../components/Common/Drawer';
import Combobox from '../../components/Common/Combobox';
import { ENTRY, MODES, EXPENSE_HEADS, refPlaceholder, inr, today, dateOnly, fmtDay } from './accountUtils';
import './Accounts.css';

const PAY_FOR = [
  { value: 'bill', label: 'Purchase bill' },
  { value: 'po', label: 'Purchase order' },
  { value: 'expense', label: 'Expense' },
  { value: 'supplier', label: 'Supplier' },
  { value: 'other', label: 'Other' },
];
const RECEIVE_FROM = [
  { value: 'invoice', label: 'Invoice' },
  { value: 'sale', label: 'Challan' },
  { value: 'customer', label: 'Customer' },
  { value: 'other', label: 'Other' },
];

function forOf(e) {
  if (e.type === 'PAYMENT') return e.purchaseBillId ? 'bill' : e.purchaseOrderId ? 'po' : e.expenseHead ? 'expense' : e.supplierId ? 'supplier' : 'other';
  if (e.type === 'RECEIPT') return e.invoiceId ? 'invoice' : e.saleId ? 'sale' : e.customerId ? 'customer' : 'other';
  return '';
}

const blank = (type) => ({
  type, accountId: '', toAccountId: '', amount: '', date: today(), mode: type === 'TRANSFER' ? 'CASH' : 'UPI',
  reference: '', narration: '', partyName: '', for: type === 'PAYMENT' ? 'bill' : type === 'RECEIPT' ? 'invoice' : '',
  purchaseBillId: '', purchaseOrderId: '', saleId: '', invoiceId: '', supplierId: '', customerId: '', expenseHead: '',
});

/**
 * Record or edit a payment, receipt or transfer.
 * `entry`: an existing voucher to edit. `preset`: fields for a new one (e.g. { type: 'PAYMENT', purchaseBillId }).
 */
export default function VoucherDrawer({ entry, preset, onClose, onSaved }) {
  const role = useAuthStore((s) => s.user?.role);
  const canDelete = role === 'ADMIN' || role === 'MANAGER';
  const editing = !!entry;

  const [form, setForm] = useState(() => {
    if (entry) {
      return {
        ...blank(entry.type),
        ...Object.fromEntries(['accountId', 'toAccountId', 'reference', 'narration', 'partyName', 'purchaseBillId', 'purchaseOrderId', 'saleId', 'invoiceId', 'supplierId', 'customerId', 'expenseHead']
          .map((k) => [k, entry[k] || ''])),
        amount: String(Number(entry.amount)), date: dateOnly(entry.date), mode: entry.mode, for: forOf(entry),
      };
    }
    const f = { ...blank(preset?.type || 'PAYMENT'), ...(preset || {}) };
    if (!preset?.for) f.for = forOf({ ...f, type: f.type }) || f.for;
    if (f.type === 'PAYMENT' && !f.purchaseBillId && !f.purchaseOrderId && !f.supplierId && !preset?.for) f.for = 'bill';
    if (f.type === 'RECEIPT' && !f.invoiceId && !f.saleId && !f.customerId && !preset?.for) f.for = 'invoice';
    return f;
  });
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  const [accounts, setAccounts] = useState(null);
  const [payables, setPayables] = useState({ bills: [], orders: [] });
  const [sales, setSales] = useState([]);
  const [invoices, setInvoices] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [busy, setBusy] = useState('');

  useEffect(() => {
    api.get('/accounts').then(({ data }) => {
      setAccounts(data.accounts);
      if (!entry && !form.accountId) {
        const def = data.accounts.find((a) => a.isDefault) || data.accounts[0];
        const cash = data.accounts.find((a) => a.type === 'CASH');
        const bank = data.accounts.find((a) => a.type === 'BANK');
        setForm((f) => (f.accountId ? f : {
          ...f,
          // A transfer starts as "bank → cash" (a withdrawal), the most common one.
          accountId: f.type === 'TRANSFER' ? (bank || def)?.id || '' : def?.id || '',
          toAccountId: f.type === 'TRANSFER' ? (cash && cash.id !== (bank || def)?.id ? cash.id : '') : f.toAccountId,
        }));
      }
    }).catch(() => setAccounts([]));
    api.get('/accounts/payables').then(({ data }) => setPayables(data)).catch(() => {});
    api.get('/accounts/receivables').then(({ data }) => { setSales(data.sales); setInvoices(data.invoices || []); }).catch(() => {});
    api.get('/suppliers').then(({ data }) => setSuppliers(Array.isArray(data) ? data : data.suppliers || [])).catch(() => {});
    api.get('/customers').then(({ data }) => setCustomers(Array.isArray(data) ? data : data.customers || [])).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Linked documents: keep the one being edited in the list even when it's fully paid.
  const billOpts = useMemo(() => payables.bills
    .filter((b) => b.due > 0 || b.id === form.purchaseBillId)
    .map((b) => ({
      value: b.id,
      label: `${b.vendorName || 'Unknown vendor'}${b.invoiceNumber ? ` · #${b.invoiceNumber}` : ''}`,
      sub: `${b.refNumber} · ${b.due > 0 ? `${inr(b.due)} due of ${inr(b.totalAmount)}` : 'paid'}`,
      keywords: `${b.refNumber} ${b.invoiceNumber || ''}`,
    })), [payables.bills, form.purchaseBillId]);
  const poOpts = useMemo(() => payables.orders
    .filter((o) => o.due > 0 || o.id === form.purchaseOrderId)
    .map((o) => ({ value: o.id, label: `${o.poNumber} · ${o.supplier?.name || ''}`, sub: o.due > 0 ? `${inr(o.due)} due of ${inr(o.totalAmount)}` : 'paid' })), [payables.orders, form.purchaseOrderId]);
  const saleOpts = useMemo(() => sales
    .filter((x) => x.due > 0 || x.id === form.saleId)
    .map((x) => ({ value: x.id, label: `${x.saleNumber} · ${x.customer?.name || 'Walk-in'}`, sub: x.due > 0 ? `${inr(x.due)} due of ${inr(x.totalAmount)}` : 'paid', keywords: x.customer?.company })), [sales, form.saleId]);
  const invOpts = useMemo(() => invoices
    .filter((x) => x.due > 0 || x.id === form.invoiceId)
    .map((x) => ({ value: x.id, label: `${x.invoiceNo} · ${x.buyerName}`, sub: x.due > 0 ? `${inr(x.due)} due of ${inr(x.totalAmount)}` : 'paid' })), [invoices, form.invoiceId]);
  const supOpts = useMemo(() => suppliers.map((s) => ({ value: s.id, label: s.name, sub: [s.company, s.phone].filter(Boolean).join(' · ') })), [suppliers]);
  const custOpts = useMemo(() => customers.map((c) => ({ value: c.id, label: c.name, sub: [c.company, c.phone].filter(Boolean).join(' · ') })), [customers]);
  const acctOpts = useMemo(() => (accounts || [])
    .filter((a) => a.isActive || a.id === form.accountId || a.id === form.toAccountId)
    .map((a) => ({ value: a.id, label: a.name, sub: inr(a.balance) })), [accounts, form.accountId, form.toAccountId]);

  // Picking a bill / order / challan fills in what's still due.
  const pickDoc = (key, id, list) => {
    const doc = list.find((d) => d.id === id);
    setForm((f) => ({ ...f, [key]: id || '', amount: !f.amount && doc?.due > 0 ? String(doc.due) : f.amount }));
  };

  const linked = form.type === 'PAYMENT'
    ? (form.for === 'bill' ? payables.bills.find((b) => b.id === form.purchaseBillId) : form.for === 'po' ? payables.orders.find((o) => o.id === form.purchaseOrderId) : null)
    : form.type === 'RECEIPT' && form.for === 'sale' ? sales.find((x) => x.id === form.saleId)
    : form.type === 'RECEIPT' && form.for === 'invoice' ? invoices.find((x) => x.id === form.invoiceId) : null;
  // When editing, what this voucher already contributes isn't "extra".
  const ownShare = editing && linked && (entry.purchaseBillId === linked.id || entry.purchaseOrderId === linked.id || entry.saleId === linked.id || entry.invoiceId === linked.id) ? Number(entry.amount) : 0;
  const over = linked && Number(form.amount) > linked.due + ownShare + 0.5;
  const fromAcct = accounts?.find((a) => a.id === form.accountId);
  const goesNegative = fromAcct && form.type !== 'RECEIPT' && fromAcct.type === 'CASH'
    && fromAcct.balance + (editing && entry.accountId === fromAcct.id ? Number(entry.amount) : 0) - Number(form.amount || 0) < 0;

  const save = async () => {
    const amount = parseFloat(String(form.amount).replace(/[,₹\s]/g, ''));
    if (!form.accountId) return toast.error(form.type === 'RECEIPT' ? 'Choose the account the money went into' : 'Choose the account the money came from');
    if (!(amount > 0)) return toast.error('Enter the amount');
    const body = {
      type: form.type, accountId: form.accountId, amount, date: form.date, mode: form.mode,
      reference: form.reference, narration: form.narration,
      toAccountId: null, partyName: null, purchaseBillId: null, purchaseOrderId: null, saleId: null, invoiceId: null, supplierId: null, customerId: null, expenseHead: null,
    };
    if (form.type === 'TRANSFER') {
      if (!form.toAccountId) return toast.error('Choose the account the money went to');
      body.toAccountId = form.toAccountId;
    } else if (form.type === 'PAYMENT') {
      if (form.for === 'bill') { if (!form.purchaseBillId) return toast.error('Choose the bill'); body.purchaseBillId = form.purchaseBillId; }
      if (form.for === 'po') { if (!form.purchaseOrderId) return toast.error('Choose the purchase order'); body.purchaseOrderId = form.purchaseOrderId; }
      if (form.for === 'expense') { if (!form.expenseHead.trim()) return toast.error('Say what the expense was for'); body.expenseHead = form.expenseHead; body.partyName = form.partyName; }
      if (form.for === 'supplier') { if (!form.supplierId) return toast.error('Choose the supplier'); body.supplierId = form.supplierId; }
      if (form.for === 'other') { if (!form.partyName.trim()) return toast.error('Say who was paid'); body.partyName = form.partyName; }
    } else {
      if (form.for === 'invoice') { if (!form.invoiceId) return toast.error('Choose the invoice'); body.invoiceId = form.invoiceId; }
      if (form.for === 'sale') { if (!form.saleId) return toast.error('Choose the challan'); body.saleId = form.saleId; }
      if (form.for === 'customer') { if (!form.customerId) return toast.error('Choose the customer'); body.customerId = form.customerId; }
      if (form.for === 'other') { if (!form.partyName.trim()) return toast.error('Say who paid you'); body.partyName = form.partyName; }
    }
    setBusy('save');
    try {
      const { data } = editing ? await api.put(`/accounts/entries/${entry.id}`, body) : await api.post('/accounts/entries', body);
      toast.success(editing ? `${data.voucherNo} updated` : `${ENTRY[data.type].label} ${data.voucherNo} saved`);
      onSaved?.(data);
      onClose();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not save');
    } finally { setBusy(''); }
  };

  const remove = async () => {
    if (!confirm(`Delete voucher ${entry.voucherNo}? Account balances will be recalculated.`)) return;
    setBusy('delete');
    try {
      await api.delete(`/accounts/entries/${entry.id}`);
      toast.success(`${entry.voucherNo} deleted`);
      onSaved?.(null);
      onClose();
    } catch (err) { toast.error(err.response?.data?.error || 'Could not delete'); } finally { setBusy(''); }
  };

  const T = form.type;
  const title = editing ? `${ENTRY[T].label} ${entry.voucherNo}` : T === 'PAYMENT' ? 'Record payment' : T === 'RECEIPT' ? 'Record receipt' : 'Transfer between accounts';
  const noAccounts = accounts && accounts.length === 0;

  return (
    <Drawer
      open
      onClose={onClose}
      width={560}
      closeOnOverlay={false}
      title={title}
      subtitle={editing ? `Created ${fmtDay(entry.createdAt)}${entry.createdBy?.name ? ` by ${entry.createdBy.name}` : ''}` : 'Saved to the Day Book and the account statement'}
      footer={!noAccounts && (
        <>
          {editing && canDelete && <button className="btn btn-ghost" style={{ color: 'var(--red-light)' }} onClick={remove} disabled={!!busy}><Trash2 size={15} /> Delete</button>}
          <span className="spacer" />
          <button className="btn btn-secondary" onClick={onClose} disabled={!!busy}>Cancel</button>
          <button className="btn btn-primary" onClick={save} disabled={!!busy || !accounts}>
            {busy === 'save' ? <><Loader2 size={15} className="spin" /> Saving…</> : editing ? 'Save changes' : `Save ${ENTRY[T].label.toLowerCase()}`}
          </button>
        </>
      )}
    >
      {!accounts ? (
        <div style={{ display: 'grid', placeItems: 'center', height: 240 }}><Loader2 size={22} className="spin" /></div>
      ) : noAccounts ? (
        <div className="empty-state">
          <Landmark size={40} />
          <h3>Add an account first</h3>
          <p>Add your bank accounts and cash in hand, with their opening balances. Then you can record payments and receipts.</p>
          <Link to="/accounts" className="btn btn-primary" onClick={onClose}>Go to Bank &amp; Cash</Link>
        </div>
      ) : (
        <div className="vc-form">
          {!editing && !preset?.lockType && (
            <div className="vc-types" role="tablist" aria-label="Voucher type">
              {[
                ['PAYMENT', ArrowUpRight, 'Payment', 'Money out'],
                ['RECEIPT', ArrowDownLeft, 'Receipt', 'Money in'],
                ['TRANSFER', ArrowLeftRight, 'Transfer', 'Between accounts'],
              ].map(([t, Icon, label, sub]) => (
                <button key={t} type="button" role="tab" aria-selected={T === t} className={`vc-type ${t.toLowerCase()} ${T === t ? 'active' : ''}`}
                  onClick={() => setForm((f) => ({ ...blank(t), accountId: f.accountId, amount: f.amount, date: f.date }))}>
                  <Icon size={16} /><span><b>{label}</b><small>{sub}</small></span>
                </button>
              ))}
            </div>
          )}

          {T !== 'TRANSFER' && (
            <div className="form-group">
              <label className="form-label">{T === 'PAYMENT' ? 'Paid for' : 'Received from'}</label>
              <div className="segmented vc-for">
                {(T === 'PAYMENT' ? PAY_FOR : RECEIVE_FROM).map((o) => (
                  <button key={o.value} type="button" className={form.for === o.value ? 'active' : ''} onClick={() => set('for', o.value)}>{o.label}</button>
                ))}
              </div>
            </div>
          )}

          {T === 'PAYMENT' && form.for === 'bill' && (
            <div className="form-group">
              <label className="form-label">Purchase bill <span>*</span></label>
              <Combobox value={form.purchaseBillId} onChange={(v) => pickDoc('purchaseBillId', v, payables.bills)} options={billOpts}
                placeholder="Choose a bill…" searchPlaceholder="Vendor, bill no. or PB number…" emptyText="No unpaid bills" />
            </div>
          )}
          {T === 'PAYMENT' && form.for === 'po' && (
            <div className="form-group">
              <label className="form-label">Purchase order <span>*</span></label>
              <Combobox value={form.purchaseOrderId} onChange={(v) => pickDoc('purchaseOrderId', v, payables.orders)} options={poOpts}
                placeholder="Choose an order…" searchPlaceholder="PO number or supplier…" emptyText="No unpaid orders" />
            </div>
          )}
          {T === 'PAYMENT' && form.for === 'expense' && (
            <div className="form-grid">
              <div className="form-group">
                <label className="form-label">Expense <span>*</span></label>
                <input className="form-input" list="vc-expense-heads" value={form.expenseHead} onChange={(e) => set('expenseHead', e.target.value)} placeholder="Rent, Fuel, Salary…" />
                <datalist id="vc-expense-heads">{EXPENSE_HEADS.map((h) => <option key={h} value={h} />)}</datalist>
              </div>
              <div className="form-group">
                <label className="form-label">Paid to</label>
                <input className="form-input" value={form.partyName} onChange={(e) => set('partyName', e.target.value)} placeholder="Optional" />
              </div>
            </div>
          )}
          {T === 'PAYMENT' && form.for === 'supplier' && (
            <div className="form-group">
              <label className="form-label">Supplier <span>*</span></label>
              <Combobox value={form.supplierId} onChange={(v) => set('supplierId', v || '')} options={supOpts} placeholder="Choose a supplier…" searchPlaceholder="Search suppliers…" />
              <span className="form-hint">An advance or a payment not tied to one bill.</span>
            </div>
          )}
          {T === 'RECEIPT' && form.for === 'invoice' && (
            <div className="form-group">
              <label className="form-label">Sales invoice <span>*</span></label>
              <Combobox value={form.invoiceId} onChange={(v) => pickDoc('invoiceId', v, invoices)} options={invOpts}
                placeholder="Choose an invoice…" searchPlaceholder="Invoice no. or buyer…" emptyText="No invoices with money due" />
            </div>
          )}
          {T === 'RECEIPT' && form.for === 'sale' && (
            <div className="form-group">
              <label className="form-label">Challan <span>*</span></label>
              <Combobox value={form.saleId} onChange={(v) => pickDoc('saleId', v, sales)} options={saleOpts}
                placeholder="Choose a challan…" searchPlaceholder="Challan no. or customer…" emptyText="No challans with money due" />
              <span className="form-hint">The challan's paid amount is updated too.</span>
            </div>
          )}
          {T === 'RECEIPT' && form.for === 'customer' && (
            <div className="form-group">
              <label className="form-label">Customer <span>*</span></label>
              <Combobox value={form.customerId} onChange={(v) => set('customerId', v || '')} options={custOpts} placeholder="Choose a customer…" searchPlaceholder="Search customers…" />
            </div>
          )}
          {T !== 'TRANSFER' && form.for === 'other' && (
            <div className="form-group">
              <label className="form-label">{T === 'PAYMENT' ? 'Paid to' : 'Received from'} <span>*</span></label>
              <input className="form-input" value={form.partyName} onChange={(e) => set('partyName', e.target.value)} placeholder="Name of person or business" />
            </div>
          )}

          <div className="form-grid">
            <div className="form-group">
              <label className="form-label">{T === 'RECEIPT' ? 'Into account' : 'From account'} <span>*</span></label>
              <Combobox value={form.accountId} onChange={(v) => set('accountId', v || '')} options={acctOpts} placeholder="Choose account…" />
            </div>
            {T === 'TRANSFER' ? (
              <div className="form-group">
                <label className="form-label">To account <span>*</span></label>
                <Combobox value={form.toAccountId} onChange={(v) => set('toAccountId', v || '')} options={acctOpts.filter((o) => o.value !== form.accountId)} placeholder="Choose account…" />
              </div>
            ) : (
              <div className="form-group">
                <label className="form-label">Date <span>*</span></label>
                <input type="date" className="form-input" value={form.date} onChange={(e) => set('date', e.target.value)} />
              </div>
            )}
            <div className="form-group">
              <label className="form-label">Amount <span>*</span></label>
              <div className="vc-amount">
                <span>₹</span>
                <input className="form-input" inputMode="decimal" value={form.amount} onChange={(e) => set('amount', e.target.value)} placeholder="0" />
              </div>
            </div>
            {T === 'TRANSFER' && (
              <div className="form-group">
                <label className="form-label">Date <span>*</span></label>
                <input type="date" className="form-input" value={form.date} onChange={(e) => set('date', e.target.value)} />
              </div>
            )}
            <div className="form-group">
              <label className="form-label">Mode</label>
              <select className="form-select" value={form.mode} onChange={(e) => set('mode', e.target.value)}>
                {MODES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
            </div>
            {form.mode !== 'CASH' && (
              <div className="form-group">
                <label className="form-label">Reference</label>
                <input className="form-input mono" value={form.reference} onChange={(e) => set('reference', e.target.value)} placeholder={refPlaceholder(form.mode)} />
              </div>
            )}
          </div>

          {linked && (
            <div className="vc-linked">
              <span>Total <b>{inr(linked.totalAmount)}</b></span>
              <span>Already {T === 'RECEIPT' ? 'received' : 'paid'} <b>{inr(linked.paid - ownShare)}</b></span>
              <span>Due <b>{inr(linked.due + ownShare)}</b></span>
            </div>
          )}
          {over && <div className="alert vc-warn"><AlertTriangle size={16} /><div>This is more than what's due. It will be saved, and the extra shows as paid in advance.</div></div>}
          {goesNegative && <div className="alert vc-warn"><AlertTriangle size={16} /><div>{fromAcct.name} would go below zero.</div></div>}

          <div className="form-group">
            <label className="form-label">Narration</label>
            <textarea className="form-textarea" rows={2} value={form.narration} onChange={(e) => set('narration', e.target.value)} placeholder="Optional note, e.g. “Advance for March order”" />
          </div>
        </div>
      )}
    </Drawer>
  );
}
