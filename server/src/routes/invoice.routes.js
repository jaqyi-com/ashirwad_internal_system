// /api/invoices — GST sales invoices (tax invoices), like Tally's sales voucher.
const express = require('express');
const prisma = require('../config/prisma');
const { asyncHandler } = require('../middleware/error.middleware');
const { authenticate, authorize } = require('../middleware/auth.middleware');
const { logAudit } = require('../utils/audit');
const { changeStock, round2, pageParams, httpError, TX_OPTIONS } = require('../utils/stock');
const { STATES, gstinProblem, normGstin, stateOfGstin, fyOf, computeInvoice, amountInWords } = require('../utils/gst');
const { payInfo, paidMap, ENTRY_INCLUDE, decorate } = require('../services/account.service');
const { getProfile } = require('./company.routes');

const router = express.Router();
router.use(authenticate);
const CANCEL_ROLES = ['ADMIN', 'MANAGER', 'ACCOUNTANT'];
const DEMO_FY = 'DEMO'; // sample invoices live in their own series

const str = (v, max = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const num = (v) => (typeof v === 'string' ? parseFloat(v.replace(/[,₹\s]/g, '')) : Number(v));
const dateOrNull = (v, label) => {
  if (v === undefined || v === null || v === '') return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw httpError(400, `${label} is not a valid date.`);
  return d;
};
const fyShort = (fy) => `${fy.slice(2, 4)}-${fy.slice(5, 7)}`; // "2026-27" → "26-27"

const INCLUDE = {
  items: { orderBy: { position: 'asc' }, include: { product: { select: { id: true, name: true, partNumber: true, currentStock: true } } } },
  customer: true,
  sale: { select: { id: true, saleNumber: true } },
  createdBy: { select: { name: true } },
};

// ─── Validate and price the lines ────────────────────────
async function buildLines(tx, items) {
  if (!Array.isArray(items) || !items.length) throw httpError(400, 'Add at least one item.');
  if (items.length > 200) throw httpError(400, 'Too many lines (200 max).');
  const ids = [...new Set(items.map((i) => i.productId).filter(Boolean))];
  const products = ids.length ? await tx.product.findMany({ where: { id: { in: ids } } }) : [];
  const byId = Object.fromEntries(products.map((p) => [p.id, p]));

  return items.map((it, i) => {
    const p = it.productId ? byId[it.productId] : null;
    if (it.productId && !p) throw httpError(400, `Line ${i + 1}: product no longer exists.`);
    const description = str(it.description, 300) || p?.name;
    if (!description) throw httpError(400, `Line ${i + 1}: enter a description.`);
    const quantity = num(it.quantity);
    if (!(quantity > 0) || quantity > 1e7) throw httpError(400, `Line ${i + 1} (${description}): enter a quantity.`);
    if (p && !Number.isInteger(quantity)) throw httpError(400, `Line ${i + 1} (${description}): stock items need a whole-number quantity.`);
    const rate = it.rate === '' || it.rate === undefined || it.rate === null ? Number(p?.price || 0) : num(it.rate);
    if (!(rate >= 0) || rate > 1e10) throw httpError(400, `Line ${i + 1} (${description}): rate is not valid.`);
    const discountPct = it.discountPct === '' || it.discountPct === undefined ? 0 : num(it.discountPct);
    if (!(discountPct >= 0 && discountPct <= 100)) throw httpError(400, `Line ${i + 1}: discount must be 0–100%.`);
    const gstRate = it.gstRate === '' || it.gstRate === undefined || it.gstRate === null ? Number(p?.gstPercent ?? 18) : num(it.gstRate);
    if (!(gstRate >= 0 && gstRate <= 40)) throw httpError(400, `Line ${i + 1}: GST rate must be 0–40%.`);
    const hsn = str(it.hsn, 8) || p?.hsnCode || null;
    if (hsn && !/^\d{4,8}$/.test(hsn)) throw httpError(400, `Line ${i + 1}: HSN/SAC should be 4–8 digits.`);
    return {
      position: i, productId: p?.id || null, description, hsn, quantity, unit: str(it.unit, 12) || p?.unit || 'pcs',
      rate: round2(rate), discountPct: round2(discountPct), gstRate,
    };
  });
}

/** Header fields: buyer snapshot, place of supply, dispatch details. */
async function buildHeader(tx, body, company) {
  const h = {};
  let customer = null;
  if (body.customerId) {
    customer = await tx.customer.findUnique({ where: { id: body.customerId } });
    if (!customer) throw httpError(400, 'That customer no longer exists.');
  }
  h.customerId = customer?.id || null;
  h.buyerName = str(body.buyerName, 160) || customer?.company || customer?.name;
  if (!h.buyerName) throw httpError(400, 'Choose a customer or enter the buyer name.');
  h.buyerAddress = str(body.buyerAddress, 500) ?? ([customer?.address, [customer?.city, customer?.pincode].filter(Boolean).join(' - ')].filter(Boolean).join(', ') || null);
  h.buyerGstin = normGstin(body.buyerGstin ?? customer?.gstNumber ?? '') || null;
  if (h.buyerGstin) { const p = gstinProblem(h.buyerGstin); if (p) throw httpError(400, `Buyer ${p}`); }
  h.buyerPan = str(body.buyerPan, 10) || customer?.panNumber || null;
  h.buyerPhone = str(body.buyerPhone, 40) || customer?.phone || null;
  h.buyerStateCode = (h.buyerGstin && stateOfGstin(h.buyerGstin)) || body.buyerStateCode || customer?.stateCode || null;
  h.shipName = str(body.shipName, 160);
  h.shipAddress = str(body.shipAddress, 500) ?? (customer?.shippingAddress || null);
  h.shipStateCode = body.shipStateCode || (h.shipAddress ? customer?.shippingStateCode : null) || null;

  // Place of supply: where the goods are delivered; defaults to the buyer's state.
  h.placeOfSupply = body.placeOfSupply || h.shipStateCode || h.buyerStateCode || company.stateCode;
  if (!h.placeOfSupply || !STATES[h.placeOfSupply]) throw httpError(400, 'Choose the place of supply (state).');
  for (const k of ['buyerStateCode', 'shipStateCode']) if (h[k] && !STATES[h[k]]) throw httpError(400, 'Unknown state.');
  if (!company.stateCode) throw httpError(400, 'Add your company state in Settings → Company & invoice first.');
  h.interState = h.placeOfSupply !== company.stateCode;
  h.reverseCharge = !!body.reverseCharge;

  for (const [k, max] of [['buyerOrderNo', 60], ['deliveryNote', 60], ['paymentTerms', 120], ['dispatchedVia', 80], ['vehicleNo', 20], ['ewayBillNo', 20], ['lrNo', 40], ['destination', 80]]) {
    h[k] = str(body[k], max);
  }
  if (h.vehicleNo) h.vehicleNo = h.vehicleNo.toUpperCase().replace(/\s+/g, '');
  if (h.ewayBillNo && !/^\d{12}$/.test(h.ewayBillNo)) throw httpError(400, 'E-way bill number has 12 digits.');
  h.buyerOrderDate = dateOrNull(body.buyerOrderDate, 'Order date');
  h.dueDate = dateOrNull(body.dueDate, 'Due date');
  h.notes = str(body.notes, 1000);
  h.terms = body.terms === undefined ? company.invoiceTerms : str(body.terms, 2000);
  return h;
}

function totalsData(lines, interState, roundOff) {
  const t = computeInvoice(lines, { interState, roundOff });
  return {
    lines: t.lines,
    totals: { taxableValue: t.taxableValue, cgst: t.cgst, sgst: t.sgst, igst: t.igst, roundOff: t.roundOff, grandTotal: t.grandTotal },
  };
}

const stockQty = (lines) => {
  const q = {};
  for (const l of lines) if (l.productId) q[l.productId] = (q[l.productId] || 0) + l.quantity;
  return q;
};

async function nextNumber(tx, date, prefix) {
  const fy = fyOf(date);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'invoice:' + fy}))`;
  const last = await tx.invoice.findFirst({ where: { fy }, orderBy: { seq: 'desc' }, select: { seq: true } });
  const seq = (last?.seq || 0) + 1;
  return { fy, seq, invoiceNo: `${prefix}/${fyShort(fy)}/${String(seq).padStart(4, '0')}` };
}

/** Invoice with print extras: amount in words, HSN summary, payments. */
async function full(id) {
  const inv = await prisma.invoice.findUnique({ where: { id }, include: INCLUDE });
  if (!inv) return null;
  const receipts = await prisma.accountEntry.findMany({ where: { invoiceId: id }, include: ENTRY_INCLUDE, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] });
  const received = receipts.reduce((a, e) => a + Number(e.amount), 0);
  const hsn = {};
  for (const it of inv.items) {
    const key = `${it.hsn || '—'}|${Number(it.gstRate)}`;
    const h = hsn[key] || (hsn[key] = { hsn: it.hsn || '', gstRate: Number(it.gstRate), taxable: 0, cgst: 0, sgst: 0, igst: 0 });
    h.taxable += Number(it.taxable); h.cgst += Number(it.cgst); h.sgst += Number(it.sgst); h.igst += Number(it.igst);
  }
  const totalTax = Number(inv.cgst) + Number(inv.sgst) + Number(inv.igst);
  return {
    ...inv,
    receipts: receipts.map(decorate),
    ...payInfo(inv.status === 'CANCELLED' ? 0 : inv.grandTotal, received),
    amountInWords: amountInWords(inv.grandTotal),
    taxInWords: amountInWords(totalTax),
    hsnSummary: Object.values(hsn).map((h) => ({ ...h, taxable: round2(h.taxable), cgst: round2(h.cgst), sgst: round2(h.sgst), igst: round2(h.igst) })),
    company: await getProfile(),
    states: STATES,
  };
}

// ─── List ────────────────────────────────────────────────
router.get('/', asyncHandler(async (req, res) => {
  const { limit, skip } = pageParams(req.query, { defaultLimit: 50, maxLimit: 2000 });
  const where = {};
  if (req.query.status === 'CANCELLED') where.status = 'CANCELLED';
  else if (req.query.status !== 'ALL') where.status = 'ISSUED';
  if (req.query.customerId) where.customerId = req.query.customerId;
  const from = dateOrNull(req.query.from, 'From'); const to = dateOrNull(req.query.to, 'To');
  if (from || to) where.invoiceDate = { ...(from && { gte: from }), ...(to && { lte: new Date(to.getTime() + 86399999) }) };
  const s = str(req.query.search, 80);
  if (s) {
    const like = { contains: s, mode: 'insensitive' };
    where.OR = [{ invoiceNo: like }, { buyerName: like }, { buyerGstin: like }, { vehicleNo: like }, { ewayBillNo: like }, { buyerOrderNo: like }];
  }

  // Payment filter needs paid amounts, so it's applied after reading the page of matches.
  const pay = ['UNPAID', 'PARTIAL', 'PAID'].includes(req.query.pay) ? req.query.pay : null;
  const select = {
    id: true, invoiceNo: true, invoiceDate: true, dueDate: true, status: true, buyerName: true, buyerGstin: true, placeOfSupply: true,
    interState: true, taxableValue: true, cgst: true, sgst: true, igst: true, grandTotal: true, customerId: true, saleId: true, createdAt: true,
  };
  const rows = await prisma.invoice.findMany({ where, select, orderBy: [{ invoiceDate: 'desc' }, { seq: 'desc' }], ...(pay ? { take: 5000 } : { skip, take: limit }) });
  const paid = await paidMap('invoiceId', rows.map((r) => r.id), 'RECEIPT');
  let list = rows.map((r) => ({ ...r, ...payInfo(r.status === 'CANCELLED' ? 0 : r.grandTotal, paid[r.id] || 0) }));
  let total;
  if (pay) { list = list.filter((r) => r.status === 'ISSUED' && r.payStatus === pay); total = list.length; list = list.slice(skip, skip + limit); }
  else total = await prisma.invoice.count({ where });

  // Summary for the cards (issued invoices only)
  const monthStart = new Date(); monthStart.setUTCDate(1); monthStart.setUTCHours(0, 0, 0, 0);
  const fyStart = new Date(`${fyOf(new Date()).slice(0, 4)}-04-01T00:00:00Z`);
  const demoCount = await prisma.invoice.count({ where: { fy: DEMO_FY } });
  const [month, fy, all] = await Promise.all([
    prisma.invoice.aggregate({ where: { status: 'ISSUED', invoiceDate: { gte: monthStart } }, _sum: { grandTotal: true, cgst: true, sgst: true, igst: true }, _count: true }),
    prisma.invoice.aggregate({ where: { status: 'ISSUED', invoiceDate: { gte: fyStart } }, _sum: { grandTotal: true }, _count: true }),
    prisma.invoice.findMany({ where: { status: 'ISSUED' }, select: { id: true, grandTotal: true } }),
  ]);
  const allPaid = await paidMap('invoiceId', all.map((a) => a.id), 'RECEIPT');
  const outstanding = all.reduce((a, r) => a + Math.max(0, Number(r.grandTotal) - (allPaid[r.id] || 0)), 0);
  const n = (v) => round2(Number(v || 0));
  res.json({
    invoices: list, total,
    summary: {
      monthSales: n(month._sum.grandTotal), monthCount: month._count,
      monthGst: n(Number(month._sum.cgst || 0) + Number(month._sum.sgst || 0) + Number(month._sum.igst || 0)),
      fySales: n(fy._sum.grandTotal), fyCount: fy._count,
      demoCount,
      outstanding: n(outstanding), unpaidCount: all.filter((r) => (allPaid[r.id] || 0) < Number(r.grandTotal) - 0.5).length,
    },
  });
}));

// Number the next invoice will get (for the form).
router.get('/next-number', asyncHandler(async (req, res) => {
  const company = await getProfile();
  const date = dateOrNull(req.query.date, 'Date') || new Date();
  const fy = fyOf(date);
  const last = await prisma.invoice.findFirst({ where: { fy }, orderBy: { seq: 'desc' }, select: { seq: true } });
  res.json({ invoiceNo: `${company.invoicePrefix}/${fyShort(fy)}/${String((last?.seq || 0) + 1).padStart(4, '0')}`, fy });
}));

// ─── Demo invoices: a separate "DEMO" series that never uses real numbers or stock ─
const DEMO_NOTE = 'Demo customer — removed with “Remove demo invoices”.';
const DEMO_BUYERS = [
  { name: 'Rakesh Gupta', company: 'Gupta Hardware Stores (Demo)', gstNumber: null, sameState: true, city: 'Ghaziabad', address: 'Shop 14, Navyug Market', pincode: '201001', phone: '9810000001' },
  { name: 'Sunil Patil', company: 'Patil Motors Pvt Ltd (Demo)', gstNumber: '27AAPFU0939F1ZV', city: 'Pune', address: 'Plot 7, MIDC Bhosari', pincode: '411026', phone: '9822000002' },
  { name: 'Walk-in buyer (Demo)', company: null, gstNumber: null, sameState: true, city: null, address: null, phone: null },
  { name: 'Amit Verma', company: 'Verma Fabricators (Demo)', gstNumber: null, sameState: true, city: 'Noida', address: 'B-22, Sector 63', pincode: '201301', phone: '9899000003' },
];

router.post('/demo', authorize('ADMIN', 'MANAGER'), asyncHandler(async (req, res) => {
  const company = await getProfile();
  if (!company.stateCode) throw httpError(400, 'Fill in Settings → Company & invoice first (your state decides the tax).');
  if (await prisma.invoice.count({ where: { fy: DEMO_FY } })) throw httpError(409, 'Demo invoices are already there.');
  const products = await prisma.product.findMany({
    where: { isActive: true, price: { gt: 0 } }, orderBy: { updatedAt: 'desc' }, take: 8,
    select: { id: true, name: true, price: true, hsnCode: true, gstPercent: true, unit: true },
  });
  const item = (i, quantity, extra = {}) => {
    const p = products[i % Math.max(products.length, 1)];
    return p
      ? { productId: p.id, description: p.name, hsn: p.hsnCode || '73269099', quantity, unit: p.unit || 'pcs', rate: Number(p.price), discountPct: 0, gstRate: Number(p.gstPercent ?? 18), ...extra }
      : { productId: null, description: `Steel bracket set ${i + 1}`, hsn: '73269099', quantity, unit: 'pcs', rate: 450 + i * 120, discountPct: 0, gstRate: 18, ...extra };
  };
  const service = (description, hsn, rate) => ({ productId: null, description, hsn, quantity: 1, unit: 'job', rate, discountPct: 0, gstRate: 18 });
  const daysAgo = (n) => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() - n); return d; };

  const created = await prisma.$transaction(async (tx) => {
    const buyers = [];
    for (const b of DEMO_BUYERS) {
      const stateCode = b.gstNumber ? stateOfGstin(b.gstNumber) : company.stateCode;
      buyers.push(await tx.customer.create({
        data: { name: b.name, company: b.company, gstNumber: b.gstNumber, panNumber: b.gstNumber ? b.gstNumber.slice(2, 12) : null, stateCode,
          state: STATES[stateCode], city: b.city, address: b.address, pincode: b.pincode || null, phone: b.phone, notes: DEMO_NOTE },
      }));
    }
    const plans = [
      { buyer: 0, days: 1, items: [item(0, 12), item(1, 6, { discountPct: 5 })], paymentTerms: '30 days', dueIn: 30 },
      { buyer: 1, days: 3, items: [item(2, 25), item(3, 10), service('Freight & packing', '9965', 1500)], paymentTerms: 'Advance',
        dispatchedVia: 'VRL Logistics', vehicleNo: 'UP16AB1234', ewayBillNo: '351234567890', lrNo: 'VRL/88213', destination: 'Pune', buyerOrderNo: 'PO/PM/1182' },
      { buyer: 2, days: 4, items: [item(4, 2)], paymentTerms: 'Cash' },
      { buyer: 3, days: 6, items: [item(5, 40, { discountPct: 10 }), service('Installation charges', '9987', 2500)], paymentTerms: '15 days', dueIn: 15, buyerOrderNo: 'VF-2231' },
      { buyer: 1, days: 9, items: [item(6, 15), item(7, 8)], paymentTerms: '45 days', dueIn: 45, dispatchedVia: 'By road', vehicleNo: 'MH12XY4455' },
    ];
    const out = [];
    let seq = 0;
    for (const pl of plans) {
      seq += 1;
      const c = buyers[pl.buyer];
      const interState = c.stateCode !== company.stateCode;
      const { lines, totals } = totalsData(pl.items.map((l, i) => ({ ...l, position: i })), interState, true);
      const invoiceDate = daysAgo(pl.days);
      out.push(await tx.invoice.create({
        data: {
          invoiceNo: `DEMO/${String(seq).padStart(4, '0')}`, fy: DEMO_FY, seq, invoiceDate, stockDeducted: false,
          dueDate: pl.dueIn ? new Date(invoiceDate.getTime() + pl.dueIn * 86400000) : null,
          customerId: c.id, buyerName: c.company || c.name, buyerAddress: [c.address, [c.city, c.pincode].filter(Boolean).join(' - ')].filter(Boolean).join(', ') || null,
          buyerGstin: c.gstNumber, buyerPan: c.panNumber, buyerPhone: c.phone, buyerStateCode: c.stateCode, placeOfSupply: c.stateCode, interState,
          paymentTerms: pl.paymentTerms, dispatchedVia: pl.dispatchedVia || null, vehicleNo: pl.vehicleNo || null, ewayBillNo: pl.ewayBillNo || null,
          lrNo: pl.lrNo || null, destination: pl.destination || null, buyerOrderNo: pl.buyerOrderNo || null,
          notes: 'Sample invoice to show the layout — not a real sale.', terms: company.invoiceTerms,
          ...totals, createdById: req.user.id, items: { create: lines },
        },
      }));
    }
    return out;
  }, TX_OPTIONS);
  logAudit(req, 'CREATE', 'invoices', 'demo', { newData: { demoInvoices: created.length } });
  res.status(201).json({ created: created.length });
}));

router.delete('/demo', authorize('ADMIN', 'MANAGER'), asyncHandler(async (req, res) => {
  const ids = (await prisma.invoice.findMany({ where: { fy: DEMO_FY }, select: { id: true } })).map((x) => x.id);
  const paid = ids.length ? await prisma.accountEntry.count({ where: { invoiceId: { in: ids } } }) : 0;
  if (paid) throw httpError(400, 'Receipts were recorded against demo invoices. Delete those in the Day Book first.');
  await prisma.$transaction(async (tx) => {
    await tx.invoice.deleteMany({ where: { fy: DEMO_FY } }); // items cascade
    const demoCustomers = await tx.customer.findMany({ where: { notes: DEMO_NOTE }, select: { id: true } });
    for (const c of demoCustomers) {
      const used = await tx.sale.count({ where: { customerId: c.id } }) + await tx.invoice.count({ where: { customerId: c.id } }) + await tx.accountEntry.count({ where: { customerId: c.id } });
      if (used) await tx.customer.update({ where: { id: c.id }, data: { isActive: false } });
      else await tx.customer.delete({ where: { id: c.id } });
    }
  }, TX_OPTIONS);
  logAudit(req, 'DELETE', 'invoices', 'demo', { oldData: { demoInvoices: ids.length } });
  res.json({ removed: ids.length });
}));

router.get('/:id', asyncHandler(async (req, res) => {
  const inv = await full(req.params.id);
  if (!inv) throw httpError(404, 'Invoice not found.');
  res.json(inv);
}));

// ─── Create ──────────────────────────────────────────────
router.post('/', asyncHandler(async (req, res) => {
  const company = await getProfile();
  const invoiceDate = dateOrNull(req.body.invoiceDate, 'Invoice date') || new Date();
  const created = await prisma.$transaction(async (tx) => {
    const header = await buildHeader(tx, req.body, company);
    const { lines, totals } = totalsData(await buildLines(tx, req.body.items), header.interState, req.body.roundOff !== false);

    // Made from a delivery challan: the stock already left with the challan.
    let saleId = null;
    if (req.body.saleId) {
      const sale = await tx.sale.findUnique({ where: { id: req.body.saleId }, select: { id: true, saleNumber: true, status: true } });
      if (!sale) throw httpError(400, 'That challan no longer exists.');
      if (sale.status === 'CANCELLED') throw httpError(400, 'That challan is cancelled.');
      const already = await tx.invoice.findFirst({ where: { saleId: sale.id, status: 'ISSUED' }, select: { invoiceNo: true } });
      if (already) throw httpError(409, `Challan ${sale.saleNumber} is already billed in invoice ${already.invoiceNo}.`);
      saleId = sale.id;
      header.deliveryNote = header.deliveryNote || sale.saleNumber;
    }
    const stockDeducted = !saleId;

    const { fy, seq, invoiceNo } = await nextNumber(tx, invoiceDate, company.invoicePrefix || 'INV');
    const inv = await tx.invoice.create({
      data: {
        ...header, ...totals, invoiceNo, fy, seq, invoiceDate, saleId, stockDeducted, createdById: req.user.id,
        items: { create: lines },
      },
    });
    if (stockDeducted) {
      for (const [pid, qty] of Object.entries(stockQty(lines))) {
        await changeStock(tx, pid, -qty, { transactionType: 'SALE', referenceType: 'INVOICE', referenceId: inv.id, notes: `Invoice ${invoiceNo}`, userId: req.user.id });
      }
    }
    if (saleId) await tx.sale.update({ where: { id: saleId }, data: { status: 'INVOICED' } });
    return inv;
  }, TX_OPTIONS);
  logAudit(req, 'CREATE', 'invoices', created.id, { newData: { invoiceNo: created.invoiceNo, buyerName: created.buyerName, grandTotal: created.grandTotal } });
  res.status(201).json(await full(created.id));
}));

// ─── Edit (number and financial year stay the same) ──────
router.put('/:id', asyncHandler(async (req, res) => {
  const company = await getProfile();
  const updated = await prisma.$transaction(async (tx) => {
    const old = await tx.invoice.findUnique({ where: { id: req.params.id }, include: { items: true } });
    if (!old) throw httpError(404, 'Invoice not found.');
    if (old.status === 'CANCELLED') throw httpError(400, 'A cancelled invoice cannot be edited.');
    const invoiceDate = dateOrNull(req.body.invoiceDate, 'Invoice date') || old.invoiceDate;
    if (old.fy !== DEMO_FY && fyOf(invoiceDate) !== old.fy) throw httpError(400, `The date must stay in financial year ${old.fy} (the number belongs to it).`);
    const header = await buildHeader(tx, req.body, company);
    const { lines, totals } = totalsData(await buildLines(tx, req.body.items), header.interState, req.body.roundOff !== false);

    if (old.stockDeducted) {
      const before = stockQty(old.items.map((i) => ({ productId: i.productId, quantity: Number(i.quantity) })));
      const after = stockQty(lines);
      const ids = new Set([...Object.keys(before), ...Object.keys(after)]);
      const deltas = [...ids].map((pid) => [pid, (before[pid] || 0) - (after[pid] || 0)]);
      for (const [pid, d] of deltas.filter(([, d]) => d > 0)) {
        await changeStock(tx, pid, d, { transactionType: 'RETURN_IN', referenceType: 'INVOICE', referenceId: old.id, notes: `Edited ${old.invoiceNo} (qty reduced)`, userId: req.user.id });
      }
      for (const [pid, d] of deltas.filter(([, d]) => d < 0)) {
        await changeStock(tx, pid, d, { transactionType: 'SALE', referenceType: 'INVOICE', referenceId: old.id, notes: `Edited ${old.invoiceNo} (qty increased)`, userId: req.user.id });
      }
    }
    await tx.invoiceItem.deleteMany({ where: { invoiceId: old.id } });
    return tx.invoice.update({
      where: { id: old.id },
      data: { ...header, ...totals, invoiceDate, deliveryNote: header.deliveryNote || (old.saleId ? old.deliveryNote : null), items: { create: lines } },
    });
  }, TX_OPTIONS);
  logAudit(req, 'UPDATE', 'invoices', updated.id, { newData: { invoiceNo: updated.invoiceNo, grandTotal: updated.grandTotal } });
  res.json(await full(updated.id));
}));

// ─── Cancel (GST: never delete an issued invoice; its number stays used) ─
router.post('/:id/cancel', authorize(...CANCEL_ROLES), asyncHandler(async (req, res) => {
  const inv = await prisma.$transaction(async (tx) => {
    const old = await tx.invoice.findUnique({ where: { id: req.params.id }, include: { items: true } });
    if (!old) throw httpError(404, 'Invoice not found.');
    if (old.status === 'CANCELLED') throw httpError(400, 'Already cancelled.');
    const receipts = await tx.accountEntry.count({ where: { invoiceId: old.id } });
    if (receipts) throw httpError(400, 'Money has been received against this invoice. Delete or move those receipts first (Day Book).');
    if (old.stockDeducted) {
      for (const [pid, qty] of Object.entries(stockQty(old.items.map((i) => ({ productId: i.productId, quantity: Number(i.quantity) }))))) {
        await changeStock(tx, pid, qty, { transactionType: 'RETURN_IN', referenceType: 'INVOICE', referenceId: old.id, notes: `Invoice ${old.invoiceNo} cancelled`, userId: req.user.id });
      }
    }
    if (old.saleId) await tx.sale.update({ where: { id: old.saleId }, data: { status: 'CONFIRMED' } }).catch(() => {});
    return tx.invoice.update({ where: { id: old.id }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: str(req.body?.reason, 300) } });
  }, TX_OPTIONS);
  logAudit(req, 'UPDATE', 'invoices', inv.id, { newData: { status: 'CANCELLED', reason: inv.cancelReason } });
  res.json(await full(inv.id));
}));

module.exports = router;
