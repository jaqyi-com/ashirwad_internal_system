import { useCallback, useEffect, useState } from 'react';
import { Plus, ArrowDownLeft, ArrowUpRight, ArrowLeftRight, Pencil, FileText, Trash2, Download, Loader2, Landmark, Star } from 'lucide-react';
import toast from 'react-hot-toast';
import api from '../../utils/api';
import { useAuthStore } from '../../store/authStore';
import Drawer from '../../components/Common/Drawer';
import ActionMenu from '../../components/Common/ActionMenu';
import VoucherDrawer from './VoucherDrawer';
import { AccountIcon, ENTRY, PRESETS, rangeFor, inr, maskAcc, modeLabel, fmtDay, today, downloadCsv } from './accountUtils';
import '../Challans/Challans.css';
import './Accounts.css';

export default function Accounts() {
  const role = useAuthStore((s) => s.user?.role);
  const canDelete = role === 'ADMIN' || role === 'MANAGER';
  const [data, setData] = useState(null);
  const [showClosed, setShowClosed] = useState(false);
  const [editAcct, setEditAcct] = useState(null);      // {} = new
  const [statementOf, setStatementOf] = useState(null);
  const [voucher, setVoucher] = useState(null);        // { preset } | { entry }

  const load = useCallback(async () => {
    try { setData((await api.get('/accounts', { params: { all: showClosed ? 1 : undefined } })).data); }
    catch (e) { if (e.response?.status === 403) toast.error('You do not have access to accounts'); setData({ accounts: [], summary: {} }); }
  }, [showClosed]);
  useEffect(() => { load(); }, [load]);

  const s = data?.summary || {};
  const accounts = data?.accounts || [];
  const open = (preset) => setVoucher({ preset });

  const closeAccount = async (a) => {
    if (!confirm(`Remove ${a.name}? If it has vouchers it will be closed and kept for your records.`)) return;
    try { const { data: r } = await api.delete(`/accounts/${a.id}`); toast.success(r.message); load(); }
    catch (err) { toast.error(err.response?.data?.error || 'Could not remove account'); }
  };

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1>Bank &amp; Cash</h1>
          <p>Your bank accounts and cash in hand. Every payment, receipt and transfer updates the balance.</p>
        </div>
        {accounts.length > 0 && (
          <div className="ac-actions">
            <button className="btn btn-secondary" onClick={() => open({ type: 'TRANSFER' })}><ArrowLeftRight size={16} /> <span className="lbl">Transfer</span></button>
            <button className="btn btn-secondary" onClick={() => open({ type: 'RECEIPT' })}><ArrowDownLeft size={16} /> <span className="lbl">Receipt</span></button>
            <button className="btn btn-primary" onClick={() => open({ type: 'PAYMENT' })}><ArrowUpRight size={16} /> <span className="lbl">Payment</span></button>
          </div>
        )}
      </div>

      <div className="stat-strip">
        <Stat label="Total balance" value={data ? inr(s.total) : '—'} neg={s.total < 0} sub="All open accounts" />
        <Stat label="In bank" value={data ? inr(s.bank) : '—'} neg={s.bank < 0} sub={`${accounts.filter((a) => a.type === 'BANK' && a.isActive).length} bank account(s)`} />
        <Stat label="Cash in hand" value={data ? inr(s.cash) : '—'} neg={s.cash < 0} sub={`${accounts.filter((a) => a.type === 'CASH' && a.isActive).length} cash account(s)`} />
        <Stat label="This month" value={data ? <><span className="ac-in">{inr(s.monthIn)}</span> <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>/</span> <span className="ac-out">{inr(s.monthOut)}</span></> : '—'} sub="Received / paid" />
      </div>

      <div className="ac-section-head">
        <h2>Accounts</h2>
        <label className="ac-toggle"><input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} /> Show closed</label>
      </div>

      {!data ? (
        <div className="ac-grid">{[0, 1, 2].map((i) => <div key={i} className="skeleton" style={{ height: 160, borderRadius: 16 }} />)}</div>
      ) : (
        <div className="ac-grid">
          {accounts.map((a) => (
            <div key={a.id} role="button" tabIndex={0} className={`ac-card ${a.isActive ? '' : 'closed'}`}
              onClick={() => setStatementOf(a)} onKeyDown={(e) => e.key === 'Enter' && setStatementOf(a)}>
              <div className="ac-card-top">
                <div className={`ac-icon ${a.type === 'CASH' ? 'cash' : ''}`}><AccountIcon type={a.type} /></div>
                <div style={{ minWidth: 0, flex: 1, paddingRight: 28 }}>
                  <div className="ac-name">
                    {a.name}
                    {a.isDefault && <span className="badge badge-purple" style={{ height: 18, fontSize: 10.5 }}><Star size={10} /> Default</span>}
                    {!a.isActive && <span className="badge badge-gray" style={{ height: 18, fontSize: 10.5 }}>Closed</span>}
                  </div>
                  <div className="ac-meta">
                    {a.type === 'CASH' ? 'Cash' : [a.bankName, maskAcc(a.accountNumber), a.ifsc].filter(Boolean).join(' · ') || 'Bank account'}
                  </div>
                </div>
              </div>
              <div>
                <div className="ac-balance-label">Balance</div>
                <div className={`ac-balance ${a.balance < 0 ? 'ac-neg' : ''}`}>{inr(a.balance)}</div>
              </div>
              <div className="ac-flow">
                <span className="ac-in"><ArrowDownLeft size={12} /> {inr(a.moneyIn)}</span>
                <span className="ac-out"><ArrowUpRight size={12} /> {inr(a.moneyOut)}</span>
                <span className="ac-last">{a.lastEntryAt ? `Last ${fmtDay(a.lastEntryAt)}` : 'No vouchers yet'}</span>
              </div>
              <div className="ac-card-menu" onClick={(e) => e.stopPropagation()}>
                <ActionMenu items={[
                  { label: 'Statement', icon: FileText, onClick: () => setStatementOf(a) },
                  { label: 'Edit account', icon: Pencil, onClick: () => setEditAcct(a) },
                  { label: 'Record payment', icon: ArrowUpRight, hidden: !a.isActive, onClick: () => open({ type: 'PAYMENT', accountId: a.id }) },
                  { label: 'Record receipt', icon: ArrowDownLeft, hidden: !a.isActive, onClick: () => open({ type: 'RECEIPT', accountId: a.id }) },
                  { divider: true, hidden: !canDelete || !a.isActive },
                  { label: 'Remove', icon: Trash2, danger: true, hidden: !canDelete || !a.isActive, onClick: () => closeAccount(a) },
                ]} />
              </div>
            </div>
          ))}
          <button type="button" className="ac-card ac-add-card" onClick={() => setEditAcct({})}>
            <Plus size={22} />
            <b>Add account</b>
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Bank account or cash in hand</span>
          </button>
        </div>
      )}

      {data && accounts.length === 0 && (
        <div className="card" style={{ display: 'flex', gap: 14, alignItems: 'flex-start' }}>
          <Landmark size={22} style={{ color: 'var(--accent-light)', flexShrink: 0, marginTop: 2 }} />
          <div style={{ fontSize: 13.5, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
            <b style={{ color: 'var(--text-primary)' }}>Start by adding your accounts</b> — for example <i>HDFC Current</i> and <i>Cash in hand</i> — with the balance they had on the day you start.
            After that, record each payment for a purchase bill or order, each expense, and each amount received from customers. Balances and statements update on their own.
          </div>
        </div>
      )}

      {editAcct && <AccountForm account={editAcct.id ? editAcct : null} onClose={() => setEditAcct(null)} onSaved={load} />}
      {statementOf && (
        <Statement account={statementOf} onClose={() => setStatementOf(null)}
          onOpenVoucher={(entry) => setVoucher({ entry })}
          onNew={(type) => open({ type, accountId: statementOf.id })}
          onEdit={() => setEditAcct(statementOf)}
          refreshKey={voucher} />
      )}
      {voucher && <VoucherDrawer entry={voucher.entry} preset={voucher.preset} onClose={() => setVoucher(null)} onSaved={load} />}
    </div>
  );
}

function Stat({ label, value, sub, neg }) {
  return (
    <div className="stat-mini">
      <div className="stat-mini-label">{label}</div>
      <div className={`stat-mini-value ${neg ? 'ac-neg' : ''}`}>{value}</div>
      <div className="stat-mini-sub">{sub}</div>
    </div>
  );
}

// ─── Add / edit account ──────────────────────────────────

function AccountForm({ account, onClose, onSaved }) {
  const [f, setF] = useState(() => ({
    type: account?.type || 'BANK', name: account?.name || '', bankName: account?.bankName || '', holderName: account?.holderName || '',
    accountNumber: account?.accountNumber || '', ifsc: account?.ifsc || '', branch: account?.branch || '', upiId: account?.upiId || '',
    openingBalance: account ? String(Number(account.openingBalance)) : '', openingDate: account ? String(account.openingDate).slice(0, 10) : today(),
    isDefault: account?.isDefault || false, isActive: account ? account.isActive : true, notes: account?.notes || '',
  }));
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const bank = f.type === 'BANK';

  const save = async () => {
    if (!f.name.trim()) return toast.error('Give the account a name');
    setBusy(true);
    try {
      if (account) await api.put(`/accounts/${account.id}`, f); else await api.post('/accounts', f);
      toast.success(account ? 'Account updated' : 'Account added');
      onSaved(); onClose();
    } catch (err) { toast.error(err.response?.data?.error || 'Could not save account'); } finally { setBusy(false); }
  };

  return (
    <Drawer open onClose={onClose} width={540} closeOnOverlay={false}
      title={account ? `Edit ${account.name}` : 'Add account'}
      subtitle="Bank details are only for your reference"
      footer={<><span className="spacer" /><button className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : account ? 'Save changes' : 'Add account'}</button></>}>
      <div className="vc-form">
        <div className="vc-types" style={{ gridTemplateColumns: '1fr 1fr' }}>
          {[['BANK', 'Bank account', 'Current, savings, OD'], ['CASH', 'Cash', 'Cash in hand, petty cash']].map(([t, l, sub]) => (
            <button key={t} type="button" className={`vc-type ${t === 'BANK' ? 'transfer' : 'receipt'} ${f.type === t ? 'active' : ''}`}
              onClick={() => setF((x) => ({ ...x, type: t, name: x.name || (t === 'CASH' ? 'Cash in hand' : '') }))}>
              <AccountIcon type={t} size={16} /><span><b>{l}</b><small>{sub}</small></span>
            </button>
          ))}
        </div>
        <div className="form-group">
          <label className="form-label">Account name <span>*</span></label>
          <input className="form-input" value={f.name} onChange={(e) => set('name', e.target.value)} placeholder={bank ? 'e.g. HDFC Current' : 'e.g. Cash in hand'} autoFocus />
        </div>
        {bank && (
          <div className="form-grid">
            <div className="form-group"><label className="form-label">Bank</label><input className="form-input" value={f.bankName} onChange={(e) => set('bankName', e.target.value)} placeholder="HDFC Bank" /></div>
            <div className="form-group"><label className="form-label">Account holder</label><input className="form-input" value={f.holderName} onChange={(e) => set('holderName', e.target.value)} placeholder="Ashirwad Enterprises" /></div>
            <div className="form-group"><label className="form-label">Account number</label><input className="form-input mono" inputMode="numeric" value={f.accountNumber} onChange={(e) => set('accountNumber', e.target.value)} /></div>
            <div className="form-group"><label className="form-label">IFSC</label><input className="form-input mono" value={f.ifsc} onChange={(e) => set('ifsc', e.target.value.toUpperCase())} placeholder="HDFC0001234" maxLength={11} /></div>
            <div className="form-group"><label className="form-label">Branch</label><input className="form-input" value={f.branch} onChange={(e) => set('branch', e.target.value)} /></div>
            <div className="form-group"><label className="form-label">UPI ID</label><input className="form-input" value={f.upiId} onChange={(e) => set('upiId', e.target.value)} placeholder="name@bank" /></div>
          </div>
        )}
        <div className="form-grid">
          <div className="form-group">
            <label className="form-label">Opening balance</label>
            <div className="vc-amount"><span>₹</span><input className="form-input" inputMode="decimal" value={f.openingBalance} onChange={(e) => set('openingBalance', e.target.value)} placeholder="0" /></div>
            <span className="form-hint">Use a minus sign for an overdraft.</span>
          </div>
          <div className="form-group">
            <label className="form-label">As on</label>
            <input type="date" className="form-input" value={f.openingDate} onChange={(e) => set('openingDate', e.target.value)} />
          </div>
        </div>
        <label className="ac-toggle"><input type="checkbox" checked={f.isDefault} onChange={(e) => set('isDefault', e.target.checked)} /> Use this account by default for new payments and receipts</label>
        {account && !account.isActive && (
          <label className="ac-toggle"><input type="checkbox" checked={f.isActive} onChange={(e) => set('isActive', e.target.checked)} /> Account is open (reopen it)</label>
        )}
        <div className="form-group"><label className="form-label">Notes</label><textarea className="form-textarea" rows={2} value={f.notes} onChange={(e) => set('notes', e.target.value)} /></div>
      </div>
    </Drawer>
  );
}

// ─── Account statement ───────────────────────────────────

function Statement({ account, onClose, onOpenVoucher, onNew, onEdit, refreshKey }) {
  const [preset, setPreset] = useState('month');
  const [range, setRange] = useState(rangeFor('month'));
  const [st, setSt] = useState(null);

  const load = useCallback(async () => {
    try { setSt((await api.get(`/accounts/${account.id}/statement`, { params: { from: range.from || undefined, to: range.to || undefined } })).data); }
    catch (err) { toast.error(err.response?.data?.error || 'Could not load statement'); }
  }, [account.id, range.from, range.to]);
  // Reload after a voucher drawer closes (refreshKey goes back to null).
  useEffect(() => { if (!refreshKey) load(); }, [load, refreshKey]);

  const choose = (p) => { setPreset(p); if (p !== 'custom') setRange(rangeFor(p)); };
  const a = st?.account || account;

  const exportCsv = () => {
    if (!st) return;
    downloadCsv(`${a.name} statement ${range.from || 'start'} to ${range.to || today()}.csv`,
      ['Date', 'Voucher', 'Type', 'Particulars', 'Mode', 'Reference', 'Money in', 'Money out', 'Balance', 'Narration'],
      [['', '', '', 'Opening balance', '', '', '', '', st.opening, ''],
        ...st.entries.map((e) => [String(e.date).slice(0, 10), e.voucherNo, ENTRY[e.type].label, e.particulars, modeLabel(e.mode), e.reference || '', e.moneyIn || '', e.moneyOut || '', e.balance, e.narration || '']),
        ['', '', '', 'Closing balance', '', '', st.moneyIn, st.moneyOut, st.closing, '']]);
  };

  return (
    <Drawer open onClose={onClose} width={1000}
      title={<><span className={`ac-icon ${a.type === 'CASH' ? 'cash' : ''}`} style={{ width: 30, height: 30 }}><AccountIcon type={a.type} size={15} /></span><span>{a.name}</span></>}
      subtitle={a.type === 'CASH' ? 'Cash account' : [a.bankName, a.accountNumber, a.ifsc, a.branch].filter(Boolean).join(' · ') || 'Bank account'}
      headerExtra={<button className="btn btn-ghost btn-sm" onClick={onEdit}><Pencil size={14} /> <span className="hide-mobile">Edit</span></button>}
      footer={<>
        <button className="btn btn-ghost" onClick={exportCsv} disabled={!st}><Download size={15} /> Export CSV</button>
        <span className="spacer" />
        {a.isActive && <>
          <button className="btn btn-secondary" onClick={() => onNew('RECEIPT')}><ArrowDownLeft size={15} /> <span className="hide-mobile">Receipt</span></button>
          <button className="btn btn-primary" onClick={() => onNew('PAYMENT')}><ArrowUpRight size={15} /> <span className="hide-mobile">Payment</span></button>
        </>}
      </>}>
      <div className="st-toolbar">
        <select className="form-select" value={preset} onChange={(e) => choose(e.target.value)}>
          {PRESETS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
        </select>
        {preset === 'custom' && <>
          <input type="date" className="form-input" value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} />
          <span style={{ color: 'var(--text-muted)' }}>to</span>
          <input type="date" className="form-input" value={range.to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} />
        </>}
      </div>

      {!st ? <div style={{ display: 'grid', placeItems: 'center', height: 240 }}><Loader2 size={22} className="spin" /></div> : (
        <>
          <div className="st-summary">
            <div><small>Opening</small><b className={st.opening < 0 ? 'ac-neg' : ''}>{inr(st.opening)}</b></div>
            <div><small>Money in</small><b className="ac-in">{inr(st.moneyIn)}</b></div>
            <div><small>Money out</small><b className="ac-out">{inr(st.moneyOut)}</b></div>
            <div><small>Closing</small><b className={st.closing < 0 ? 'ac-neg' : ''}>{inr(st.closing)}</b></div>
          </div>
          <div className="table-wrapper">
            <table className="ch-table st-table">
              <thead><tr><th>Date</th><th>Voucher</th><th>Particulars</th><th className="hide-mobile">Mode</th><th className="num">In</th><th className="num">Out</th><th className="num">Balance</th></tr></thead>
              <tbody>
                <tr className="st-opening"><td>{range.from ? fmtDay(range.from) : fmtDay(a.openingDate)}</td><td /><td>Opening balance</td><td className="hide-mobile" /><td /><td /><td className="num">{inr(st.opening)}</td></tr>
                {st.entries.map((e) => (
                  <tr key={e.id} onClick={() => onOpenVoucher(e)}>
                    <td>{fmtDay(e.date)}</td>
                    <td><span className="db-voucher mono">{e.voucherNo}</span></td>
                    <td className="st-part"><div className="db-part">{e.particulars}</div>{e.narration && <div className="db-narr">{e.narration}</div>}</td>
                    <td className="hide-mobile" style={{ color: 'var(--text-secondary)', fontSize: 12.5 }}>{modeLabel(e.mode)}{e.reference ? ` · ${e.reference}` : ''}</td>
                    <td className="num db-amt ac-in">{e.moneyIn ? inr(e.moneyIn) : ''}</td>
                    <td className="num db-amt ac-out">{e.moneyOut ? inr(e.moneyOut) : ''}</td>
                    <td className={`num db-amt ${e.balance < 0 ? 'ac-neg' : ''}`}>{inr(e.balance)}</td>
                  </tr>
                ))}
                {st.entries.length === 0 && <tr className="st-opening"><td colSpan={7} style={{ textAlign: 'center', padding: 28 }}>No vouchers in this period.</td></tr>}
              </tbody>
              <tfoot><tr><td colSpan={3}>Closing balance</td><td className="hide-mobile" /><td className="num ac-in">{inr(st.moneyIn)}</td><td className="num ac-out">{inr(st.moneyOut)}</td><td className="num">{inr(st.closing)}</td></tr></tfoot>
            </table>
          </div>
        </>
      )}
    </Drawer>
  );
}
