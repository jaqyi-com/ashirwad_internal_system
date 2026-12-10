// GST helpers for forms (the server repeats every check).

export const STATES = {
  '01': 'Jammu & Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand',
  '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim',
  '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya',
  '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh',
  '24': 'Gujarat', '26': 'Dadra & Nagar Haveli and Daman & Diu', '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa',
  '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry', '35': 'Andaman & Nicobar Islands',
  '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh', '97': 'Other Territory', '96': 'Other Country',
};
export const STATE_OPTIONS = Object.entries(STATES)
  .sort((a, b) => a[1].localeCompare(b[1]))
  .map(([code, name]) => ({ value: code, label: name, sub: `Code ${code}`, keywords: code }));
export const stateLabel = (code) => (code && STATES[code] ? `${STATES[code]} (${code})` : '—');

export const GST_RATES = [0, 0.25, 3, 5, 12, 18, 28, 40];

const RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const CH = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export function gstinProblem(raw) {
  const g = (raw || '').replace(/\s/g, '').toUpperCase();
  if (!g) return null;
  if (g.length !== 15) return `GSTIN has 15 characters (this has ${g.length}).`;
  if (!RE.test(g)) return 'This does not look like a GSTIN (e.g. 09ABCDE1234F1Z5).';
  if (!STATES[g.slice(0, 2)]) return 'GSTIN starts with an unknown state code.';
  let sum = 0;
  for (let i = 0; i < 14; i++) { const v = CH.indexOf(g[i]) * (i % 2 ? 2 : 1); sum += Math.floor(v / 36) + (v % 36); }
  if (CH[(36 - (sum % 36)) % 36] !== g[14]) return 'GSTIN check digit is wrong — please re-check.';
  return null;
}
export const stateOfGstin = (g) => { const c = (g || '').trim().slice(0, 2); return STATES[c] && (g || '').trim().length >= 2 ? c : null; };

const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const n = (v) => { const x = parseFloat(String(v ?? '').replace(/[,₹\s]/g, '')); return Number.isFinite(x) ? x : 0; };

/** Same maths as the server, for the live totals in the form. */
export function computeInvoice(lines, { interState, roundOff = true }) {
  let taxable = 0; let cgst = 0; let sgst = 0; let igst = 0;
  const out = lines.map((l) => {
    const t = r2(n(l.quantity) * n(l.rate) * (1 - n(l.discountPct) / 100));
    const tax = (t * n(l.gstRate)) / 100;
    const x = { taxable: t, cgst: 0, sgst: 0, igst: 0 };
    if (interState) x.igst = r2(tax); else { x.cgst = r2(tax / 2); x.sgst = r2(tax / 2); }
    x.total = r2(t + x.cgst + x.sgst + x.igst);
    taxable += t; cgst += x.cgst; sgst += x.sgst; igst += x.igst;
    return x;
  });
  const exact = r2(taxable + cgst + sgst + igst);
  const grand = roundOff ? Math.round(exact) : exact;
  return { lines: out, taxableValue: r2(taxable), cgst: r2(cgst), sgst: r2(sgst), igst: r2(igst), roundOff: r2(grand - exact), grandTotal: r2(grand) };
}

export const inr2 = (v) => (Number(v) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
