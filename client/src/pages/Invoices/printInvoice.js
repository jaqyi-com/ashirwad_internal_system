// Tally-style GST tax invoice, printed from a new window (A4, one page per copy).
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QRCodeSVG } from 'qrcode.react';
import { escapeHtml as e } from '../../utils/helpers';
import { STATES, inr2 } from '../../utils/gst';

export const COPIES = [
  { key: 'original', label: 'Original for Recipient' },
  { key: 'duplicate', label: 'Duplicate for Transporter' },
  { key: 'triplicate', label: 'Triplicate for Supplier' },
];

const d = (iso) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }).replace(/ /g, '-') : '');
const st = (code) => (code ? `${e(STATES[code] || '')}, Code : ${e(code)}` : '');
const qty = (q) => { const n = Number(q); return Number.isInteger(n) ? String(n) : n.toFixed(3).replace(/0+$/, ''); };
const lines = (t) => e(t || '').replace(/\n/g, '<br>');

function party(title, name, address, gstin, stateCode, extra = '') {
  return `<div class="blk"><div class="cap">${title}</div><div class="nm">${e(name || '')}</div>
${address ? `<div>${lines(address)}</div>` : ''}
${gstin ? `<div>GSTIN/UIN &nbsp;: <b>${e(gstin)}</b></div>` : ''}
${stateCode ? `<div>State Name : ${st(stateCode)}</div>` : ''}${extra}</div>`;
}

function page(inv, copyLabel, qrSvg) {
  const c = inv.company || {};
  const inter = inv.interState;
  const totalQty = inv.items.reduce((a, it) => a + Number(it.quantity), 0);
  const units = [...new Set(inv.items.map((i) => i.unit).filter(Boolean))];
  const meta = [
    ['Invoice No.', `<b>${e(inv.invoiceNo)}</b>`, 'Dated', `<b>${d(inv.invoiceDate)}</b>`],
    ['Delivery Note', e(inv.deliveryNote), 'Mode/Terms of Payment', e(inv.paymentTerms)],
    ["Buyer's Order No.", e(inv.buyerOrderNo), 'Dated', d(inv.buyerOrderDate)],
    ['Dispatched through', e(inv.dispatchedVia), 'Destination', e(inv.destination)],
    ['Vehicle No.', e(inv.vehicleNo), 'E-Way Bill No.', e(inv.ewayBillNo)],
    ['Bill of Lading/LR-RR No.', e(inv.lrNo), 'Due Date', d(inv.dueDate)],
  ];
  const sellerAddr = [c.addressLine1, c.addressLine2, [c.city, c.pincode].filter(Boolean).join(' - ')].filter(Boolean).join('\n');
  const contact = [c.phone && `Ph: ${c.phone}`, c.email && `E-Mail: ${c.email}`].filter(Boolean).join(' · ');

  const rows = inv.items.map((it, i) => `<tr>
<td class="c">${i + 1}</td><td><b>${e(it.description)}</b></td><td class="c">${e(it.hsn || '')}</td>
<td class="r"><b>${qty(it.quantity)}</b> ${e(it.unit || '')}</td><td class="r">${inr2(it.rate)}</td><td class="c">${e(it.unit || '')}</td>
<td class="r">${Number(it.discountPct) ? `${Number(it.discountPct)}%` : ''}</td><td class="c">${Number(it.gstRate)}%</td><td class="r"><b>${inr2(it.taxable)}</b></td></tr>`).join('');

  // Tax lines under the items, as Tally prints them
  const taxRows = (inter ? [['IGST', inv.igst]] : [['CGST', inv.cgst], ['SGST', inv.sgst]])
    .map(([n, v]) => `<tr class="tax"><td></td><td class="r"><b><i>Output ${n}</i></b></td><td></td><td></td><td></td><td></td><td></td><td></td><td class="r"><b>${inr2(v)}</b></td></tr>`).join('')
    + (Number(inv.roundOff) ? `<tr class="tax"><td></td><td class="r"><i>Round Off</i></td><td></td><td></td><td></td><td></td><td></td><td></td><td class="r">${Number(inv.roundOff) < 0 ? '(-)' : ''}${inr2(Math.abs(Number(inv.roundOff)))}</td></tr>` : '');

  const hsnHead = inter
    ? '<tr><th rowspan="2">HSN/SAC</th><th rowspan="2">Taxable Value</th><th colspan="2">Integrated Tax</th><th rowspan="2">Total Tax Amount</th></tr><tr><th>Rate</th><th>Amount</th></tr>'
    : '<tr><th rowspan="2">HSN/SAC</th><th rowspan="2">Taxable Value</th><th colspan="2">Central Tax</th><th colspan="2">State Tax</th><th rowspan="2">Total Tax Amount</th></tr><tr><th>Rate</th><th>Amount</th><th>Rate</th><th>Amount</th></tr>';
  const hsnRows = inv.hsnSummary.map((h) => inter
    ? `<tr><td>${e(h.hsn)}</td><td class="r">${inr2(h.taxable)}</td><td class="c">${h.gstRate}%</td><td class="r">${inr2(h.igst)}</td><td class="r">${inr2(h.igst)}</td></tr>`
    : `<tr><td>${e(h.hsn)}</td><td class="r">${inr2(h.taxable)}</td><td class="c">${h.gstRate / 2}%</td><td class="r">${inr2(h.cgst)}</td><td class="c">${h.gstRate / 2}%</td><td class="r">${inr2(h.sgst)}</td><td class="r">${inr2(h.cgst + h.sgst)}</td></tr>`).join('');
  const totTax = Number(inv.cgst) + Number(inv.sgst) + Number(inv.igst);
  const hsnTotal = inter
    ? `<tr class="b"><td class="r">Total</td><td class="r">${inr2(inv.taxableValue)}</td><td></td><td class="r">${inr2(inv.igst)}</td><td class="r">${inr2(totTax)}</td></tr>`
    : `<tr class="b"><td class="r">Total</td><td class="r">${inr2(inv.taxableValue)}</td><td></td><td class="r">${inr2(inv.cgst)}</td><td></td><td class="r">${inr2(inv.sgst)}</td><td class="r">${inr2(totTax)}</td></tr>`;

  const bank = c.bankAccountNo ? `<div class="cap" style="margin-top:6px">Company's Bank Details</div>
<table class="kv"><tr><td>Bank Name</td><td>: <b>${e(c.bankName || '')}</b></td></tr><tr><td>A/c No.</td><td>: <b>${e(c.bankAccountNo)}</b></td></tr>
<tr><td>Branch &amp; IFS Code</td><td>: <b>${e([c.bankBranch, c.bankIfsc].filter(Boolean).join(' & '))}</b></td></tr></table>` : '';

  return `<section class="pg">
<div class="top"><span></span><span class="title">TAX INVOICE</span><span class="copy">(${e(copyLabel)})</span></div>
${inv.status === 'CANCELLED' ? '<div class="void">CANCELLED</div>' : ''}
<table class="frame"><tr>
<td class="half">
  <div class="blk seller"><div class="nm big">${e(c.name || '')}</div><div>${lines(sellerAddr)}</div>
  ${c.gstin ? `<div>GSTIN/UIN: <b>${e(c.gstin)}</b></div>` : ''}${c.stateCode ? `<div>State Name : ${st(c.stateCode)}</div>` : ''}
  ${contact ? `<div>${e(contact)}</div>` : ''}</div>
  ${party('Consignee (Ship to)', inv.shipName || inv.buyerName, inv.shipAddress || inv.buyerAddress, inv.shipAddress ? '' : inv.buyerGstin, inv.shipStateCode || inv.buyerStateCode)}
  ${party('Buyer (Bill to)', inv.buyerName, inv.buyerAddress, inv.buyerGstin, inv.buyerStateCode,
    `${inv.buyerPan && !inv.buyerGstin ? `<div>PAN/IT No : ${e(inv.buyerPan)}</div>` : ''}${inv.buyerPhone ? `<div>Contact : ${e(inv.buyerPhone)}</div>` : ''}<div>Place of Supply : <b>${st(inv.placeOfSupply)}</b></div>`)}
</td>
<td class="half meta"><table>${meta.map((r) => `<tr><td><span>${r[0]}</span>${r[1] || '&nbsp;'}</td><td><span>${r[2]}</span>${r[3] || '&nbsp;'}</td></tr>`).join('')}
<tr><td colspan="2" class="terms-cell"><span>Reverse Charge</span>${inv.reverseCharge ? 'Yes' : 'No'}</td></tr></table></td>
</tr></table>

<table class="items">
<thead><tr><th style="width:4%">Sl No.</th><th>Description of Goods / Services</th><th style="width:10%">HSN/SAC</th><th style="width:10%">Quantity</th><th style="width:10%">Rate</th><th style="width:5%">per</th><th style="width:6%">Disc. %</th><th style="width:6%">GST</th><th style="width:13%">Amount</th></tr></thead>
<tbody>${rows}${taxRows}<tr class="fill"><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr></tbody>
<tfoot><tr><td></td><td class="r">Total</td><td></td><td class="r"><b>${qty(totalQty)} ${units.length === 1 ? e(units[0]) : ''}</b></td><td></td><td></td><td></td><td></td><td class="r big">₹ ${inr2(inv.grandTotal)}</td></tr></tfoot>
</table>

<div class="words"><div><span class="cap">Amount Chargeable (in words)</span><span class="eoe">E. &amp; O.E</span></div><b>${e(inv.amountInWords)}</b></div>

<table class="hsn"><thead>${hsnHead}</thead><tbody>${hsnRows}${hsnTotal}</tbody></table>
<div class="words"><span class="cap">Tax Amount (in words) :</span> <b>${e(inv.taxInWords)}</b></div>

<table class="foot"><tr>
<td class="half">${c.pan ? `<div>Company's PAN : <b>${e(c.pan)}</b></div>` : ''}
${inv.notes ? `<div class="cap" style="margin-top:6px">Remarks</div><div>${lines(inv.notes)}</div>` : ''}
${inv.terms ? `<div class="cap" style="margin-top:6px">Terms &amp; Conditions</div><div class="small">${lines(inv.terms)}</div>` : ''}
<div class="cap" style="margin-top:6px">Declaration</div><div class="small">${lines(c.declaration || 'We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.')}</div></td>
<td class="half">${bank}${qrSvg ? `<div class="qr">${qrSvg}<div>Scan to pay ₹ ${inr2(inv.due > 0 ? inv.due : inv.grandTotal)}<br>UPI: ${e(c.upiId)}</div></div>` : ''}
<div class="sign"><div class="r"><b>for ${e(c.name || '')}</b></div><div class="r sig">${e(c.signatory || 'Authorised Signatory')}</div></div></td>
</tr></table>
<div class="cg">SUBJECT TO ${e((c.city || 'LOCAL').toUpperCase())} JURISDICTION · This is a Computer Generated Invoice</div>
</section>`;
}

const CSS = `
@page{size:A4;margin:9mm}
*{box-sizing:border-box}
body{margin:0;font-family:Arial,Helvetica,sans-serif;font-size:10.5px;color:#000;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.pg{position:relative;page-break-after:always;break-after:page}
.pg:last-child{page-break-after:auto;break-after:auto}
.top{display:grid;grid-template-columns:1fr auto 1fr;align-items:end;margin-bottom:3px}
.title{font-size:15px;font-weight:700;letter-spacing:.5px}
.copy{text-align:right;font-style:italic;font-size:10px}
.void{position:absolute;top:38%;left:18%;font-size:72px;font-weight:800;color:rgba(200,0,0,.18);transform:rotate(-24deg);pointer-events:none}
table{border-collapse:collapse;width:100%}
.frame,.items,.hsn,.foot{border:1px solid #000}
.frame>tbody>tr>td{vertical-align:top;border:1px solid #000;padding:0}
.half{width:50%}
.blk{padding:4px 6px;border-bottom:1px solid #000;line-height:1.35}
.blk:last-child{border-bottom:0}
.nm{font-weight:700;font-size:11.5px}.nm.big{font-size:14px}
.cap{font-size:9.5px;color:#222}
.meta table{height:100%}
.meta td{border-bottom:1px solid #000;border-right:1px solid #000;padding:3px 5px;vertical-align:top;width:50%;height:30px}
.meta td:last-child{border-right:0}.meta tr:last-child td{border-bottom:0}
.meta td span{display:block;font-size:9px;color:#333}
.items{border-top:0;margin-top:-1px}
.items th{border:1px solid #000;padding:3px;font-size:9.5px;font-weight:600;text-align:center}
.items td{border-left:1px solid #000;border-right:1px solid #000;padding:3px 4px;vertical-align:top}
.items tr.fill td{height:40px}
.items tfoot td{border:1px solid #000;padding:4px}
.r{text-align:right}.c{text-align:center}.b td{font-weight:700}
.big{font-size:12.5px;font-weight:700}
.words{border:1px solid #000;border-top:0;padding:4px 6px}
.words>div{display:flex;justify-content:space-between}
.eoe{font-style:italic;font-size:9px}
.hsn{border-top:0;margin-top:-1px}
.hsn th,.hsn td{border:1px solid #000;padding:2px 4px;font-size:9.5px}
.hsn th{font-weight:600}
.foot{border-top:0;margin-top:-1px}
.foot>tbody>tr>td{vertical-align:top;padding:5px 6px;border:1px solid #000;border-top:0}
.kv td{padding:1px 4px 1px 0;font-size:10px}
.small{font-size:9.5px}
.qr{display:flex;gap:8px;align-items:center;margin-top:6px;font-size:9.5px}
.qr svg{width:74px;height:74px}
.sign{margin-top:12px;border-top:1px solid #000;padding-top:4px}
.sig{margin-top:34px}
.cg{text-align:center;font-size:9px;margin-top:4px}
@media screen{body{background:#e5e7eb;padding:16px}.pg{background:#fff;max-width:800px;margin:0 auto 16px;padding:18px;box-shadow:0 2px 10px rgba(0,0,0,.15)}}
`;

/** Open the invoice in a new window and print the chosen copies. */
export function printInvoice(inv, copyKeys = ['original']) {
  const c = inv.company || {};
  const amount = inv.due > 0 ? inv.due : Number(inv.grandTotal);
  const qr = c.upiId && inv.status !== 'CANCELLED'
    ? renderToStaticMarkup(createElement(QRCodeSVG, {
      value: `upi://pay?pa=${encodeURIComponent(c.upiId)}&pn=${encodeURIComponent(c.name || '')}&am=${amount.toFixed(2)}&cu=INR&tn=${encodeURIComponent(inv.invoiceNo)}`,
      size: 120, level: 'M',
    }))
    : '';
  const chosen = COPIES.filter((x) => copyKeys.includes(x.key));
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${e(inv.invoiceNo)} · ${e(inv.buyerName)}</title><style>${CSS}</style></head>
<body>${(chosen.length ? chosen : [COPIES[0]]).map((x) => page(inv, x.label, qr)).join('')}</body></html>`;
  const win = window.open('', '_blank');
  if (!win) { alert('Allow pop-ups for this site to print invoices.'); return; }
  win.document.open(); win.document.write(html); win.document.close();
  let done = false;
  const go = () => { if (done) return; done = true; try { win.focus(); win.print(); } catch { /* window closed */ } };
  win.onload = go;
  setTimeout(go, 700);
}
