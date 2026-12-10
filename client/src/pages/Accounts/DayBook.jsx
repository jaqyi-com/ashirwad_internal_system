import { useCallback, useEffect, useState } from 'react';
import { Search, X, ArrowDownLeft, ArrowUpRight, ArrowLeftRight, Download, BookOpen, SearchX, Loader2 } from 'lucide-react';
import toast from 'react-hot-toast';
import api from '../../utils/api';
import { useDebounced } from '../../components/Common/popover';
import VoucherDrawer from './VoucherDrawer';
import { ENTRY, PRESETS, rangeFor, inr, modeLabel, fmtDay, downloadCsv } from './accountUtils';
import '../Challans/Challans.css';
import './Accounts.css';

const TABS = [
  { value: '', label: 'All' },
  { value: 'PAYMENT', label: 'Payments' },
  { value: 'RECEIPT', label: 'Receipts' },
  { value: 'TRANSFER', label: 'Transfers' },
  { value: 'EXPENSE', label: 'Expenses' },
];
const PAGE = 50;

export default function DayBook() {
  const [tab, setTab] = useState('');
  const [accountId, setAccountId] = useState('');
  const [preset, setPreset] = useState('month');
  const [range, setRange] = useState(rangeFor('month'));
  const [search, setSearch] = useState('');
  const debounced = useDebounced(search, 300);
  const [accounts, setAccounts] = useState([]);
  const [res, setRes] = useState(null);
  const [more, setMore] = useState(false);
  const [voucher, setVoucher] = useState(null);

  useEffect(() => { api.get('/accounts', { params: { all: 1 } }).then(({ data }) => setAccounts(data.accounts)).catch(() => {}); }, []);

  const params = useCallback((page = 1) => ({
    type: tab && tab !== 'EXPENSE' ? tab : undefined, kind: tab === 'EXPENSE' ? 'EXPENSE' : undefined,
    accountId: accountId || undefined, from: range.from || undefined, to: range.to || undefined,
    search: debounced || undefined, page, limit: PAGE,
  }), [tab, accountId, range.from, range.to, debounced]);

  const load = useCallback(async () => {
    try { setRes((await api.get('/accounts/entries', { params: params() })).data); }
    catch (e) { if (e.response?.status === 403) toast.error('You do not have access to accounts'); setRes({ entries: [], total: 0, totals: {} }); }
  }, [params]);
  useEffect(() => { load(); }, [load]);

  const loadMore = async () => {
    setMore(true);
    try {
      const page = Math.floor(res.entries.length / PAGE) + 1;
      const { data } = await api.get('/accounts/entries', { params: params(page) });
      setRes((r) => ({ ...r, entries: [...r.entries, ...data.entries] }));
    } finally { setMore(false); }
  };

  const exportCsv = async () => {
    const { data } = await api.get('/accounts/entries', { params: { ...params(), limit: 2000 } });
    downloadCsv(`Day book ${range.from || 'all'} to ${range.to || 'today'}.csv`,
      ['Date', 'Voucher', 'Type', 'Particulars', 'Account', 'To account', 'Mode', 'Reference', 'Money in', 'Money out', 'Narration', 'Entered by'],
      data.entries.map((e) => [String(e.date).slice(0, 10), e.voucherNo, ENTRY[e.type].label, e.particulars, e.account?.name, e.toAccount?.name || '',
        modeLabel(e.mode), e.reference || '', e.type === 'RECEIPT' ? Number(e.amount) : '', e.type === 'PAYMENT' ? Number(e.amount) : '',
        e.narration || '', e.createdBy?.name || '']));
  };

  const t = res?.totals || {};
  const filtered = tab || accountId || debounced || preset !== 'all';
  const choose = (p) => { setPreset(p); if (p !== 'custom') setRange(rangeFor(p)); };
  const clear = () => { setTab(''); setAccountId(''); setSearch(''); choose('all'); };

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1>Day Book</h1>
          <p>Every payment, receipt, expense and transfer, newest first.</p>
        </div>
        <div className="ac-actions">
          <button className="btn btn-secondary" onClick={() => setVoucher({ preset: { type: 'TRANSFER' } })}><ArrowLeftRight size={16} /> <span className="lbl">Transfer</span></button>
          <button className="btn btn-secondary" onClick={() => setVoucher({ preset: { type: 'RECEIPT' } })}><ArrowDownLeft size={16} /> <span className="lbl">Receipt</span></button>
          <button className="btn btn-primary" onClick={() => setVoucher({ preset: { type: 'PAYMENT' } })}><ArrowUpRight size={16} /> <span className="lbl">Payment</span></button>
        </div>
      </div>

      <div className="stat-strip">
        <div className="stat-mini"><div className="stat-mini-label">Money in</div><div className="stat-mini-value ac-in">{res ? inr(t.moneyIn) : '—'}</div><div className="stat-mini-sub">{t.counts?.RECEIPT || 0} receipt(s)</div></div>
        <div className="stat-mini"><div className="stat-mini-label">Money out</div><div className="stat-mini-value ac-out">{res ? inr(t.moneyOut) : '—'}</div><div className="stat-mini-sub">{t.counts?.PAYMENT || 0} payment(s)</div></div>
        <div className="stat-mini"><div className="stat-mini-label">Net</div><div className={`stat-mini-value ${(t.moneyIn - t.moneyOut) < 0 ? 'ac-neg' : ''}`}>{res ? inr((t.moneyIn || 0) - (t.moneyOut || 0), { sign: true }) : '—'}</div><div className="stat-mini-sub">In minus out</div></div>
        <div className="stat-mini"><div className="stat-mini-label">Transfers</div><div className="stat-mini-value">{res ? inr(t.transfers) : '—'}</div><div className="stat-mini-sub">{t.counts?.TRANSFER || 0} between your accounts</div></div>
      </div>

      <div className="card card-flush ch-panel">
        <div className="ch-toolbar">
          <div className="segmented" role="tablist" aria-label="Voucher type">
            {TABS.map((x) => (
              <button key={x.value || 'all'} role="tab" aria-selected={tab === x.value} className={tab === x.value ? 'active' : ''} onClick={() => setTab(x.value)}>{x.label}</button>
            ))}
          </div>
          <div className="db-filters">
            <select className="form-select" value={accountId} onChange={(e) => setAccountId(e.target.value)} aria-label="Account">
              <option value="">All accounts</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}{a.isActive ? '' : ' (closed)'}</option>)}
            </select>
            <select className="form-select" value={preset} onChange={(e) => choose(e.target.value)} aria-label="Dates">
              {PRESETS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
            </select>
            {preset === 'custom' && <>
              <input type="date" className="form-input" value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} aria-label="From" />
              <input type="date" className="form-input" value={range.to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} aria-label="To" />
            </>}
            <div className="search-bar ch-search" style={{ minWidth: 200 }}>
              <Search size={16} />
              <input placeholder="Party, bill no., UTR, amount…" value={search} onChange={(e) => setSearch(e.target.value)} />
              {search && <button className="icon-btn" style={{ width: 24, height: 24 }} onClick={() => setSearch('')} aria-label="Clear search"><X size={14} /></button>}
            </div>
            <button className="btn btn-ghost btn-sm" onClick={exportCsv} disabled={!res?.total} title="Export CSV"><Download size={15} /></button>
          </div>
        </div>

        {!res ? (
          <div style={{ display: 'grid', placeItems: 'center', height: 200, borderTop: '1px solid var(--border)' }}><Loader2 size={22} className="spin" /></div>
        ) : res.entries.length === 0 ? (
          <div className="empty-state" style={{ borderTop: '1px solid var(--border)' }}>
            {filtered ? <SearchX size={40} /> : <BookOpen size={40} />}
            <h3>{filtered ? 'Nothing matches' : 'No vouchers yet'}</h3>
            <p>{filtered ? 'Try another date range, account or search.' : 'Record a payment or receipt to start your day book.'}</p>
            {filtered
              ? <button className="btn btn-secondary" onClick={clear}>Show everything</button>
              : <button className="btn btn-primary" onClick={() => setVoucher({ preset: { type: 'PAYMENT' } })}><ArrowUpRight size={16} /> Record payment</button>}
          </div>
        ) : (
          <>
            <div className="table-wrapper">
              <table className="ch-table">
                <thead><tr>
                  <th>Date</th><th>Voucher</th><th>Particulars</th><th className="hide-mobile">Account</th><th className="hide-mobile hide-tablet">Mode</th>
                  <th className="num">In</th><th className="num">Out</th>
                </tr></thead>
                <tbody>
                  {res.entries.map((e) => (
                    <tr key={e.id} onClick={() => setVoucher({ entry: e })}>
                      <td style={{ whiteSpace: 'nowrap' }}>{fmtDay(e.date)}</td>
                      <td>
                        <div className="db-voucher mono">{e.voucherNo}</div>
                        <span className={`badge ${ENTRY[e.type].badge} db-type`}>{e.expenseHead ? 'Expense' : ENTRY[e.type].label}</span>
                      </td>
                      <td><div className="db-part">{e.particulars}</div>{e.narration && <div className="db-narr">{e.narration}</div>}</td>
                      <td className="hide-mobile" style={{ whiteSpace: 'nowrap' }}>{e.type === 'TRANSFER' ? `${e.account?.name} → ${e.toAccount?.name}` : e.account?.name}</td>
                      <td className="hide-mobile hide-tablet" style={{ color: 'var(--text-secondary)', fontSize: 12.5, whiteSpace: 'nowrap' }}>{modeLabel(e.mode)}{e.reference ? ` · ${e.reference}` : ''}</td>
                      <td className="num db-amt ac-in">{e.type === 'RECEIPT' ? inr(e.amount) : e.type === 'TRANSFER' ? <span style={{ color: 'var(--text-muted)' }}>{inr(e.amount)}</span> : ''}</td>
                      <td className="num db-amt ac-out">{e.type === 'PAYMENT' ? inr(e.amount) : e.type === 'TRANSFER' ? <span style={{ color: 'var(--text-muted)' }}>{inr(e.amount)}</span> : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {res.entries.length < res.total
              ? <div className="db-more"><button className="btn btn-secondary btn-sm" onClick={loadMore} disabled={more}>{more ? 'Loading…' : `Show more (${res.total - res.entries.length} left)`}</button></div>
              : <div className="ch-foot">{res.total} voucher{res.total === 1 ? '' : 's'}</div>}
          </>
        )}
      </div>

      {voucher && <VoucherDrawer entry={voucher.entry} preset={voucher.preset} onClose={() => setVoucher(null)} onSaved={load} />}
    </div>
  );
}
