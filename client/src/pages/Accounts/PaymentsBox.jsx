import { ArrowDownLeft, ArrowUpRight } from 'lucide-react';
import { PAY_STATUS, inr, fmtDay, modeLabel } from './accountUtils';
import './Accounts.css';

/** Paid / due summary and the vouchers recorded against a bill, order or challan. */
export default function PaymentsBox({ total, paid, due, payStatus, payments = [], receipt = false, onRecord, onOpen, disabled }) {
  const st = PAY_STATUS[payStatus] || PAY_STATUS.UNPAID;
  const Icon = receipt ? ArrowDownLeft : ArrowUpRight;
  return (
    <div className="pay-box">
      <div className="pay-box-head">
        <span className={`badge badge-dot ${st.badge}`}>{receipt && payStatus === 'PAID' ? 'Received' : st.label}</span>
        <span>Total <b>{inr(total)}</b></span>
        <span>{receipt ? 'Received' : 'Paid'} <b>{inr(paid)}</b></span>
        <span>Due <b>{inr(due)}</b></span>
        {onRecord && !disabled && (
          <button type="button" className={`btn btn-sm ${due > 0 ? 'btn-primary' : 'btn-secondary'}`} onClick={onRecord}>
            <Icon size={14} /> {receipt ? 'Record receipt' : 'Record payment'}
          </button>
        )}
      </div>
      {payments.length === 0
        ? <div className="pay-empty">No {receipt ? 'receipts' : 'payments'} recorded in Bank &amp; Cash yet.</div>
        : payments.map((p) => (
          <div key={p.id} className="pay-row" onClick={() => onOpen?.(p)} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && onOpen?.(p)}>
            <div className="pay-row-main">
              <div><span className="mono" style={{ fontWeight: 600 }}>{p.voucherNo}</span> · {fmtDay(p.date)}</div>
              <div className="pay-row-sub">{p.account?.name} · {modeLabel(p.mode)}{p.reference ? ` · ${p.reference}` : ''}</div>
            </div>
            <div className="pay-row-amt">{inr(p.amount)}</div>
          </div>
        ))}
    </div>
  );
}

/** Small "Paid / ₹x due" line under an amount in a list. */
export function PayTag({ payStatus, due }) {
  if (!payStatus) return null;
  if (payStatus === 'PAID') return <span className="pay-tag paid">Paid</span>;
  if (payStatus === 'PARTIAL') return <span className="pay-tag partial">{inr(due)} due</span>;
  return <span className="pay-tag unpaid">Unpaid</span>;
}
