import { Landmark, Wallet } from 'lucide-react';

export const ENTRY = {
  PAYMENT:  { label: 'Payment',  badge: 'badge-red',   short: 'Paid' },
  RECEIPT:  { label: 'Receipt',  badge: 'badge-green', short: 'Received' },
  TRANSFER: { label: 'Transfer', badge: 'badge-blue',  short: 'Moved' },
};

export const MODES = [
  { value: 'CASH', label: 'Cash' },
  { value: 'UPI', label: 'UPI' },
  { value: 'NEFT', label: 'NEFT' },
  { value: 'RTGS', label: 'RTGS' },
  { value: 'IMPS', label: 'IMPS' },
  { value: 'CHEQUE', label: 'Cheque' },
  { value: 'CARD', label: 'Card' },
  { value: 'OTHER', label: 'Other' },
];
export const modeLabel = (m) => MODES.find((x) => x.value === m)?.label || m;
export const refPlaceholder = (m) => ({ CHEQUE: 'Cheque number', UPI: 'UPI reference', NEFT: 'UTR number', RTGS: 'UTR number', IMPS: 'Reference number', CARD: 'Last 4 digits / ref' }[m] || 'Reference (optional)');

export const EXPENSE_HEADS = [
  'Rent', 'Salary & wages', 'Electricity', 'Fuel', 'Transport & freight', 'Repairs & maintenance',
  'Office expenses', 'Telephone & internet', 'Bank charges', 'GST / tax payment', 'Food & tea', 'Other expense',
];

export const PAY_STATUS = {
  UNPAID:  { label: 'Unpaid',      badge: 'badge-red' },
  PARTIAL: { label: 'Part paid',   badge: 'badge-yellow' },
  PAID:    { label: 'Paid',        badge: 'badge-green' },
};

export const AccountIcon = ({ type, size = 18 }) => (type === 'CASH' ? <Wallet size={size} /> : <Landmark size={size} />);

export const maskAcc = (n) => (n ? `•••• ${String(n).replace(/\s/g, '').slice(-4)}` : '');

export const inr = (v, { sign = false } = {}) => {
  const x = Number(v) || 0;
  const s = '₹' + Math.abs(x).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  return x < 0 ? `−${s}` : sign && x > 0 ? `+${s}` : s;
};

// ─── Dates (always local YYYY-MM-DD, which is how vouchers are stored) ───
const pad = (x) => String(x).padStart(2, '0');
export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const today = () => ymd(new Date());
export const dateOnly = (iso) => (iso ? String(iso).slice(0, 10) : '');
export const fmtDay = (iso) => {
  if (!iso) return '—';
  const [y, m, d] = dateOnly(iso).split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
};

export function rangeFor(preset) {
  const now = new Date();
  const y = now.getFullYear(); const m = now.getMonth();
  const fyStart = m >= 3 ? y : y - 1; // Indian financial year: 1 April – 31 March
  switch (preset) {
    case 'today': return { from: today(), to: today() };
    case 'month': return { from: ymd(new Date(y, m, 1)), to: ymd(new Date(y, m + 1, 0)) };
    case 'lastMonth': return { from: ymd(new Date(y, m - 1, 1)), to: ymd(new Date(y, m, 0)) };
    case 'fy': return { from: `${fyStart}-04-01`, to: `${fyStart + 1}-03-31` };
    case 'lastFy': return { from: `${fyStart - 1}-04-01`, to: `${fyStart}-03-31` };
    default: return { from: '', to: '' };
  }
}
export const PRESETS = [
  { value: 'all', label: 'All dates' },
  { value: 'today', label: 'Today' },
  { value: 'month', label: 'This month' },
  { value: 'lastMonth', label: 'Last month' },
  { value: 'fy', label: 'This financial year' },
  { value: 'lastFy', label: 'Last financial year' },
  { value: 'custom', label: 'Custom…' },
];

export function downloadCsv(name, header, rows) {
  const esc = (v) => {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+@]/.test(s) || /^-[^\d.]/.test(s)) s = "'" + s; // keep spreadsheet formulas from running
    return /[",\n']/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = [header, ...rows].map((r) => r.map(esc).join(',')).join('\n');
  const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
