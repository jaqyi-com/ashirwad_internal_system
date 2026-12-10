// GST helpers: state codes, GSTIN checks, financial year, invoice maths, amount in words.

const STATES = {
  '01': 'Jammu & Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand',
  '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim',
  '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya',
  '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh',
  '24': 'Gujarat', '26': 'Dadra & Nagar Haveli and Daman & Diu', '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa',
  '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry', '35': 'Andaman & Nicobar Islands',
  '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh', '97': 'Other Territory', '96': 'Other Country',
};

const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** Official GSTIN check digit (mod-36 Luhn variant). */
function gstinChecksumOk(g) {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = CHARS.indexOf(g[i]) * (i % 2 ? 2 : 1);
    sum += Math.floor(v / 36) + (v % 36);
  }
  return CHARS[(36 - (sum % 36)) % 36] === g[14];
}

const normGstin = (g) => (typeof g === 'string' ? g.replace(/\s/g, '').toUpperCase() : '');

/** null if fine (or empty), otherwise a message. */
function gstinProblem(g) {
  const v = normGstin(g);
  if (!v) return null;
  if (!GSTIN_RE.test(v)) return 'GSTIN should be 15 characters, like 09ABCDE1234F1Z5.';
  if (!STATES[v.slice(0, 2)]) return 'GSTIN starts with an unknown state code.';
  if (!gstinChecksumOk(v)) return 'GSTIN check digit is wrong — please re-check the number.';
  return null;
}

const stateOfGstin = (g) => { const v = normGstin(g); return STATES[v.slice(0, 2)] ? v.slice(0, 2) : null; };
const stateName = (code) => STATES[code] || '';

/** Indian financial year (1 April – 31 March) for a date: "2026-27". */
function fyOf(d) {
  const y = d.getUTCFullYear(); const start = d.getUTCMonth() >= 3 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/**
 * Work out each line and the totals.
 * Intra-state (seller state = place of supply): CGST + SGST, half each. Otherwise IGST.
 */
function computeInvoice(lines, { interState, roundOff = true }) {
  let taxable = 0; let cgst = 0; let sgst = 0; let igst = 0;
  const out = lines.map((l) => {
    const gross = l.quantity * l.rate;
    const t = r2(gross * (1 - (l.discountPct || 0) / 100));
    const tax = (t * l.gstRate) / 100;
    const line = { ...l, taxable: t, cgst: 0, sgst: 0, igst: 0 };
    if (interState) line.igst = r2(tax);
    else { line.cgst = r2(tax / 2); line.sgst = r2(tax / 2); }
    line.total = r2(t + line.cgst + line.sgst + line.igst);
    taxable += t; cgst += line.cgst; sgst += line.sgst; igst += line.igst;
    return line;
  });
  const exact = r2(taxable + cgst + sgst + igst);
  const grand = roundOff ? Math.round(exact) : exact;
  return {
    lines: out,
    taxableValue: r2(taxable), cgst: r2(cgst), sgst: r2(sgst), igst: r2(igst),
    roundOff: r2(grand - exact), grandTotal: r2(grand),
  };
}

// ─── Amount in words, Indian system (lakh, crore) ───
const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve',
  'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const two = (n) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ' ' + ONES[n % 10] : ''}`);
const three = (n) => [n >= 100 ? `${ONES[Math.floor(n / 100)]} Hundred` : '', two(n % 100)].filter(Boolean).join(' ');
function intWords(n) {
  if (n === 0) return 'Zero';
  const parts = [];
  const crore = Math.floor(n / 1e7); n %= 1e7;
  const lakh = Math.floor(n / 1e5); n %= 1e5;
  const thousand = Math.floor(n / 1e3); n %= 1e3;
  if (crore) parts.push(`${intWords(crore)} Crore`);
  if (lakh) parts.push(`${two(lakh)} Lakh`);
  if (thousand) parts.push(`${two(thousand)} Thousand`);
  if (n) parts.push(three(n));
  return parts.join(' ');
}
function amountInWords(amount) {
  const v = Math.abs(r2(amount));
  const rupees = Math.floor(v); const paise = Math.round((v - rupees) * 100);
  return `Indian Rupees ${intWords(rupees)}${paise ? ` and ${two(paise)} Paise` : ''} Only`;
}

module.exports = { STATES, gstinProblem, normGstin, stateOfGstin, stateName, fyOf, computeInvoice, amountInWords, r2 };
