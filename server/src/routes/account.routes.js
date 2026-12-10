// /api/accounts — bank & cash accounts, statements and vouchers (payments, receipts, transfers).
const express = require('express');
const prisma = require('../config/prisma');
const { asyncHandler } = require('../middleware/error.middleware');
const { authenticate, authorize } = require('../middleware/auth.middleware');
const { logAudit } = require('../utils/audit');
const { nextDocNumber, withDocNumberRetry, round2, pageParams, httpError, TX_OPTIONS } = require('../utils/stock');
const {
  ENTRY_TYPES, MODES, PREFIX, ENTRY_INCLUDE, accountBalances, effectOn, decorate, payInfo, paidMap,
} = require('../services/account.service');

const router = express.Router();
const USE_ROLES = ['ADMIN', 'MANAGER', 'ACCOUNTANT'];
const DELETE_ROLES = ['ADMIN', 'MANAGER'];
router.use(authenticate, authorize(...USE_ROLES));

const str = (v, max = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const money = (v) => {
  const x = typeof v === 'string' ? parseFloat(v.replace(/[,₹\s]/g, '')) : Number(v);
  return Number.isFinite(x) ? round2(x) : NaN;
};
const parseDate = (v, fallback) => {
  if (v === undefined || v === null || v === '') return fallback;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};
// Dates are sent as YYYY-MM-DD (stored as UTC midnight), so "to" covers that whole day.
const endOfDay = (d) => { const x = new Date(d); x.setUTCHours(23, 59, 59, 999); return x; };

// ─── Accounts ────────────────────────────────────────────

function accountData(body, existing) {
  const name = str(body.name, 80);
  if (!existing && !name) throw httpError(400, 'Account name is required.');
  const type = body.type === undefined ? existing?.type || 'BANK' : body.type;
  if (!['BANK', 'CASH'].includes(type)) throw httpError(400, 'Type must be Bank or Cash.');
  const data = { type };
  if (name) data.name = name;
  for (const k of ['bankName', 'accountNumber', 'ifsc', 'branch', 'holderName', 'upiId', 'notes']) {
    if (body[k] !== undefined) data[k] = str(body[k], k === 'notes' ? 1000 : 80);
  }
  if (data.ifsc) data.ifsc = data.ifsc.toUpperCase();
  if (body.openingBalance !== undefined) {
    const ob = body.openingBalance === '' || body.openingBalance === null ? 0 : money(body.openingBalance);
    if (Number.isNaN(ob) || Math.abs(ob) > 1e12) throw httpError(400, 'Opening balance is not a valid amount.');
    data.openingBalance = ob;
  }
  if (body.openingDate !== undefined) {
    const d = parseDate(body.openingDate, new Date());
    if (!d) throw httpError(400, 'Opening date is not valid.');
    data.openingDate = d;
  }
  if (body.isDefault !== undefined) data.isDefault = !!body.isDefault;
  if (body.isActive !== undefined) data.isActive = !!body.isActive;
  return data;
}

router.get('/', asyncHandler(async (req, res) => {
  const all = req.query.all === '1';
  const accounts = await accountBalances(prisma, all ? {} : { isActive: true });
  const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);
  const month = await prisma.accountEntry.groupBy({ by: ['type'], where: { date: { gte: monthStart }, type: { in: ['PAYMENT', 'RECEIPT'] } }, _sum: { amount: true } });
  const sum = (t) => round2(Number(month.find((m) => m.type === t)?._sum.amount || 0));
  const live = accounts.filter((a) => a.isActive);
  const total = (type) => round2(live.filter((a) => !type || a.type === type).reduce((s, a) => s + a.balance, 0));
  res.json({
    accounts,
    summary: { total: total(), bank: total('BANK'), cash: total('CASH'), monthIn: sum('RECEIPT'), monthOut: sum('PAYMENT') },
  });
}));

router.post('/', asyncHandler(async (req, res) => {
  const data = accountData(req.body);
  const account = await prisma.$transaction(async (tx) => {
    if (data.isDefault) await tx.bankAccount.updateMany({ data: { isDefault: false } });
    return tx.bankAccount.create({ data });
  });
  logAudit(req, 'CREATE', 'accounts', account.id, { newData: { name: account.name, type: account.type, openingBalance: account.openingBalance } });
  res.status(201).json(account);
}));

router.put('/:id', asyncHandler(async (req, res) => {
  const existing = await prisma.bankAccount.findUnique({ where: { id: req.params.id } });
  if (!existing) throw httpError(404, 'Account not found.');
  const data = accountData(req.body, existing);
  const account = await prisma.$transaction(async (tx) => {
    if (data.isDefault) await tx.bankAccount.updateMany({ where: { id: { not: existing.id } }, data: { isDefault: false } });
    return tx.bankAccount.update({ where: { id: existing.id }, data });
  });
  logAudit(req, 'UPDATE', 'accounts', account.id, {
    oldData: { name: existing.name, openingBalance: existing.openingBalance, isActive: existing.isActive },
    newData: { name: account.name, openingBalance: account.openingBalance, isActive: account.isActive },
  });
  res.json(account);
}));

// An account with vouchers is closed (hidden), never deleted, so its history stays intact.
router.delete('/:id', authorize(...DELETE_ROLES), asyncHandler(async (req, res) => {
  const existing = await prisma.bankAccount.findUnique({ where: { id: req.params.id } });
  if (!existing) throw httpError(404, 'Account not found.');
  const used = await prisma.accountEntry.count({ where: { OR: [{ accountId: existing.id }, { toAccountId: existing.id }] } });
  if (used) {
    await prisma.bankAccount.update({ where: { id: existing.id }, data: { isActive: false, isDefault: false } });
    logAudit(req, 'UPDATE', 'accounts', existing.id, { newData: { isActive: false } });
    return res.json({ message: `Account closed. Its ${used} voucher${used === 1 ? '' : 's'} are kept.`, closed: true });
  }
  await prisma.bankAccount.delete({ where: { id: existing.id } });
  logAudit(req, 'DELETE', 'accounts', existing.id, { oldData: { name: existing.name } });
  res.json({ message: 'Account deleted.', deleted: true });
}));

// ─── Statement (one account, running balance) ────────────

router.get('/:id/statement', asyncHandler(async (req, res) => {
  const [account] = await accountBalances(prisma, { id: req.params.id });
  if (!account) throw httpError(404, 'Account not found.');
  const from = parseDate(req.query.from, null);
  const to = req.query.to ? endOfDay(parseDate(req.query.to, new Date()) || new Date()) : null;
  const mine = { OR: [{ accountId: account.id }, { toAccountId: account.id }] };

  let opening = Number(account.openingBalance);
  if (from) {
    const before = await prisma.accountEntry.findMany({ where: { ...mine, date: { lt: from } }, select: { type: true, amount: true, accountId: true, toAccountId: true } });
    opening += before.reduce((s, e) => s + effectOn(e, account.id), 0);
  }
  const rows = await prisma.accountEntry.findMany({
    where: { ...mine, date: { ...(from && { gte: from }), ...(to && { lte: to }) } },
    include: ENTRY_INCLUDE,
    orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
    take: 5000,
  });
  let running = opening; let moneyIn = 0; let moneyOut = 0;
  const entries = rows.map((e) => {
    const eff = effectOn(e, account.id);
    running += eff;
    if (eff > 0) moneyIn += eff; else moneyOut -= eff;
    return { ...decorate(e), moneyIn: eff > 0 ? round2(eff) : 0, moneyOut: eff < 0 ? round2(-eff) : 0, balance: round2(running) };
  });
  res.json({ account, opening: round2(opening), moneyIn: round2(moneyIn), moneyOut: round2(moneyOut), closing: round2(running), entries });
}));

// ─── Vouchers (Day Book) ─────────────────────────────────

function entryFilter(q) {
  const where = {};
  if (ENTRY_TYPES.includes(q.type)) where.type = q.type;
  if (q.kind === 'EXPENSE') { where.type = 'PAYMENT'; where.expenseHead = { not: null }; }
  if (q.accountId) where.OR = [{ accountId: q.accountId }, { toAccountId: q.accountId }];
  const from = parseDate(q.from, null); const to = q.to ? parseDate(q.to, null) : null;
  if (from || to) where.date = { ...(from && { gte: from }), ...(to && { lte: endOfDay(to) }) };
  for (const k of ['purchaseBillId', 'purchaseOrderId', 'saleId', 'invoiceId', 'supplierId', 'customerId']) if (q[k]) where[k] = q[k];
  const s = str(q.search, 80);
  if (s) {
    const like = { contains: s, mode: 'insensitive' };
    const amt = money(s);
    const OR = [
      { voucherNo: like }, { reference: like }, { partyName: like }, { narration: like }, { expenseHead: like },
      { supplier: { name: like } }, { customer: { name: like } },
      { purchaseBill: { OR: [{ vendorName: like }, { invoiceNumber: like }, { refNumber: like }] } },
      { purchaseOrder: { poNumber: like } }, { sale: { saleNumber: like } }, { invoice: { invoiceNo: like } },
      ...(Number.isFinite(amt) && amt > 0 ? [{ amount: amt }] : []),
    ];
    return where.OR ? { AND: [{ OR: where.OR }, { OR }], ...Object.fromEntries(Object.entries(where).filter(([k]) => k !== 'OR')) } : { ...where, OR };
  }
  return where;
}

router.get('/entries', asyncHandler(async (req, res) => {
  const { limit, skip } = pageParams(req.query, { defaultLimit: 50, maxLimit: 2000 });
  const where = entryFilter(req.query);
  const [rows, total, sums] = await Promise.all([
    prisma.accountEntry.findMany({ where, include: ENTRY_INCLUDE, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], skip, take: limit }),
    prisma.accountEntry.count({ where }),
    prisma.accountEntry.groupBy({ by: ['type'], where, _sum: { amount: true }, _count: { _all: true } }),
  ]);
  const t = (type) => sums.find((s) => s.type === type);
  res.json({
    entries: rows.map(decorate),
    total,
    totals: {
      moneyIn: round2(Number(t('RECEIPT')?._sum.amount || 0)),
      moneyOut: round2(Number(t('PAYMENT')?._sum.amount || 0)),
      transfers: round2(Number(t('TRANSFER')?._sum.amount || 0)),
      counts: Object.fromEntries(ENTRY_TYPES.map((k) => [k, t(k)?._count._all || 0])),
    },
  });
}));

router.get('/entries/:id', asyncHandler(async (req, res) => {
  const e = await prisma.accountEntry.findUnique({ where: { id: req.params.id }, include: ENTRY_INCLUDE });
  if (!e) throw httpError(404, 'Voucher not found.');
  res.json(decorate(e));
}));

/** Validate a voucher and work out its links. Returns Prisma data. */
async function entryData(tx, body, existing) {
  const type = existing ? existing.type : body.type;
  if (!ENTRY_TYPES.includes(type)) throw httpError(400, 'Choose Payment, Receipt or Transfer.');

  const amount = money(body.amount ?? existing?.amount);
  if (!Number.isFinite(amount) || amount <= 0) throw httpError(400, 'Enter an amount above zero.');
  if (amount > 1e12) throw httpError(400, 'Amount is too large.');
  const date = parseDate(body.date, existing?.date || new Date());
  if (!date) throw httpError(400, 'Date is not valid.');
  const mode = body.mode === undefined ? existing?.mode || 'OTHER' : body.mode;
  if (!MODES.includes(mode)) throw httpError(400, 'Payment mode is not valid.');

  const accountId = body.accountId ?? existing?.accountId;
  const account = accountId && await tx.bankAccount.findUnique({ where: { id: accountId } });
  if (!account) throw httpError(400, type === 'RECEIPT' ? 'Choose the account the money went into.' : 'Choose the account the money came from.');
  if (!account.isActive && accountId !== existing?.accountId) throw httpError(400, `${account.name} is closed.`);

  const pick = (k) => (body[k] === undefined ? existing?.[k] ?? null : body[k] || null);
  const data = {
    type, amount, date, mode, accountId,
    reference: str(pick('reference'), 80),
    narration: str(pick('narration'), 1000),
    toAccountId: null, partyName: null, supplierId: null, customerId: null,
    purchaseBillId: null, purchaseOrderId: null, saleId: null, invoiceId: null, expenseHead: null,
  };

  if (type === 'TRANSFER') {
    const toId = pick('toAccountId');
    const to = toId && await tx.bankAccount.findUnique({ where: { id: toId } });
    if (!to) throw httpError(400, 'Choose the account the money went to.');
    if (to.id === account.id) throw httpError(400, 'Choose two different accounts.');
    if (!to.isActive && toId !== existing?.toAccountId) throw httpError(400, `${to.name} is closed.`);
    data.toAccountId = to.id;
    return data;
  }

  data.partyName = str(pick('partyName'), 120);

  if (type === 'PAYMENT') {
    const billId = pick('purchaseBillId'); const poId = pick('purchaseOrderId');
    if (billId && poId) throw httpError(400, 'Link a payment to a bill or an order, not both.');
    if (billId) {
      const bill = await tx.purchaseBill.findUnique({ where: { id: billId }, select: { id: true, status: true, vendorName: true } });
      if (!bill) throw httpError(400, 'That purchase bill no longer exists.');
      if (bill.status === 'DUPLICATE') throw httpError(400, 'That bill is a duplicate — pay the original bill instead.');
      data.purchaseBillId = bill.id;
      data.partyName = data.partyName || bill.vendorName;
    } else if (poId) {
      const po = await tx.purchaseOrder.findUnique({ where: { id: poId }, select: { id: true, status: true, supplierId: true } });
      if (!po) throw httpError(400, 'That purchase order no longer exists.');
      if (po.status === 'CANCELLED' && poId !== existing?.purchaseOrderId) throw httpError(400, 'That purchase order is cancelled.');
      data.purchaseOrderId = po.id;
      data.supplierId = po.supplierId;
    } else {
      data.expenseHead = str(pick('expenseHead'), 80);
    }
    const supId = !data.supplierId && pick('supplierId');
    if (supId) {
      const sup = await tx.supplier.findUnique({ where: { id: supId }, select: { id: true } });
      if (!sup) throw httpError(400, 'That supplier no longer exists.');
      data.supplierId = sup.id;
    }
    if (!data.purchaseBillId && !data.purchaseOrderId && !data.expenseHead && !data.supplierId && !data.partyName) {
      throw httpError(400, 'Say who was paid or what it was for.');
    }
    return data;
  }

  // RECEIPT
  const invoiceId = pick('invoiceId');
  if (invoiceId) {
    const inv = await tx.invoice.findUnique({ where: { id: invoiceId }, select: { id: true, status: true, customerId: true, buyerName: true } });
    if (!inv) throw httpError(400, 'That invoice no longer exists.');
    if (inv.status === 'CANCELLED' && invoiceId !== existing?.invoiceId) throw httpError(400, 'That invoice is cancelled.');
    data.invoiceId = inv.id;
    data.customerId = inv.customerId;
    data.partyName = data.partyName || (inv.customerId ? null : inv.buyerName);
  }
  const saleId = !invoiceId && pick('saleId');
  if (saleId) {
    const sale = await tx.sale.findUnique({ where: { id: saleId }, select: { id: true, status: true, customerId: true } });
    if (!sale) throw httpError(400, 'That challan no longer exists.');
    if (sale.status === 'CANCELLED' && saleId !== existing?.saleId) throw httpError(400, 'That challan is cancelled.');
    data.saleId = sale.id;
    data.customerId = sale.customerId;
  }
  const custId = !data.customerId && pick('customerId');
  if (custId) {
    const c = await tx.customer.findUnique({ where: { id: custId }, select: { id: true } });
    if (!c) throw httpError(400, 'That customer no longer exists.');
    data.customerId = c.id;
  }
  if (!data.invoiceId && !data.saleId && !data.customerId && !data.partyName) throw httpError(400, 'Say who paid you.');
  return data;
}

/** Keep the challan's "paid" figure in step with the receipts recorded against it. */
async function syncSalePaid(tx, saleId, delta) {
  if (!saleId || !delta) return;
  const sale = await tx.sale.findUnique({ where: { id: saleId }, select: { paidAmount: true } });
  if (!sale) return;
  await tx.sale.update({ where: { id: saleId }, data: { paidAmount: Math.max(0, round2(Number(sale.paidAmount) + delta)) } });
}

router.post('/entries', asyncHandler(async (req, res) => {
  const entry = await withDocNumberRetry(() => prisma.$transaction(async (tx) => {
    const data = await entryData(tx, req.body);
    const created = await tx.accountEntry.create({
      data: { ...data, voucherNo: await nextDocNumber(tx, 'accountEntry', 'voucherNo', PREFIX[data.type]), createdById: req.user.id },
      include: ENTRY_INCLUDE,
    });
    await syncSalePaid(tx, created.saleId, Number(created.amount));
    return created;
  }, TX_OPTIONS));
  logAudit(req, 'CREATE', 'account_entries', entry.id, { newData: { voucherNo: entry.voucherNo, type: entry.type, amount: entry.amount, accountId: entry.accountId } });
  res.status(201).json(decorate(entry));
}));

router.put('/entries/:id', asyncHandler(async (req, res) => {
  const { before, entry } = await prisma.$transaction(async (tx) => {
    const old = await tx.accountEntry.findUnique({ where: { id: req.params.id } });
    if (!old) throw httpError(404, 'Voucher not found.');
    const data = await entryData(tx, req.body, old);
    const updated = await tx.accountEntry.update({ where: { id: old.id }, data, include: ENTRY_INCLUDE });
    await syncSalePaid(tx, old.saleId, -Number(old.amount));
    await syncSalePaid(tx, updated.saleId, Number(updated.amount));
    return { before: old, entry: updated };
  }, TX_OPTIONS);
  logAudit(req, 'UPDATE', 'account_entries', entry.id, {
    oldData: { amount: before.amount, accountId: before.accountId, date: before.date },
    newData: { amount: entry.amount, accountId: entry.accountId, date: entry.date },
  });
  res.json(decorate(entry));
}));

router.delete('/entries/:id', authorize(...DELETE_ROLES), asyncHandler(async (req, res) => {
  const old = await prisma.$transaction(async (tx) => {
    const e = await tx.accountEntry.findUnique({ where: { id: req.params.id } });
    if (!e) throw httpError(404, 'Voucher not found.');
    await tx.accountEntry.delete({ where: { id: e.id } });
    await syncSalePaid(tx, e.saleId, -Number(e.amount));
    return e;
  }, TX_OPTIONS);
  logAudit(req, 'DELETE', 'account_entries', old.id, { oldData: { voucherNo: old.voucherNo, type: old.type, amount: old.amount } });
  res.json({ message: `Voucher ${old.voucherNo} deleted.` });
}));

// ─── Pickers: what can be paid / received against ────────

// Bills and purchase orders with money still to pay (or the one already linked).
router.get('/payables', asyncHandler(async (req, res) => {
  const s = str(req.query.search, 80);
  const like = s && { contains: s, mode: 'insensitive' };
  const [bills, orders] = await Promise.all([
    prisma.purchaseBill.findMany({
      where: { status: { in: ['NEEDS_REVIEW', 'VERIFIED'] }, totalAmount: { gt: 0 }, ...(like && { OR: [{ vendorName: like }, { invoiceNumber: like }, { refNumber: like }] }) },
      select: { id: true, refNumber: true, vendorName: true, invoiceNumber: true, invoiceDate: true, totalAmount: true, createdAt: true },
      orderBy: { createdAt: 'desc' }, take: 300,
    }),
    prisma.purchaseOrder.findMany({
      where: { status: { not: 'CANCELLED' }, totalAmount: { gt: 0 }, ...(like && { OR: [{ poNumber: like }, { supplier: { name: like } }] }) },
      select: { id: true, poNumber: true, totalAmount: true, orderDate: true, supplierId: true, supplier: { select: { name: true } } },
      orderBy: { createdAt: 'desc' }, take: 300,
    }),
  ]);
  const [billPaid, poPaid] = await Promise.all([
    paidMap('purchaseBillId', bills.map((b) => b.id), 'PAYMENT'),
    paidMap('purchaseOrderId', orders.map((o) => o.id), 'PAYMENT'),
  ]);
  res.json({
    bills: bills.map((b) => ({ ...b, ...payInfo(b.totalAmount, billPaid[b.id] || 0) })),
    orders: orders.map((o) => ({ ...o, ...payInfo(o.totalAmount, poPaid[o.id] || 0) })),
  });
}));

// Invoices and challans with money still to collect.
router.get('/receivables', asyncHandler(async (req, res) => {
  const s = str(req.query.search, 80);
  const like = s && { contains: s, mode: 'insensitive' };
  const [sales, invoices] = await Promise.all([
    prisma.sale.findMany({
      where: {
        status: { not: 'CANCELLED' }, totalAmount: { gt: 0 },
        ...(req.query.customerId && { customerId: req.query.customerId }),
        ...(like && { OR: [{ saleNumber: like }, { customer: { name: like } }] }),
      },
      select: { id: true, saleNumber: true, type: true, saleDate: true, totalAmount: true, paidAmount: true, customerId: true, customer: { select: { name: true, company: true } } },
      orderBy: { createdAt: 'desc' }, take: 300,
    }),
    prisma.invoice.findMany({
      where: {
        status: 'ISSUED',
        ...(req.query.customerId && { customerId: req.query.customerId }),
        ...(like && { OR: [{ invoiceNo: like }, { buyerName: like }] }),
      },
      select: { id: true, invoiceNo: true, invoiceDate: true, grandTotal: true, buyerName: true, customerId: true },
      orderBy: [{ invoiceDate: 'desc' }, { seq: 'desc' }], take: 300,
    }),
  ]);
  const invPaid = await paidMap('invoiceId', invoices.map((i) => i.id), 'RECEIPT');
  res.json({
    sales: sales.map((x) => ({ ...x, ...payInfo(x.totalAmount, x.paidAmount) })),
    invoices: invoices.map((x) => ({ ...x, totalAmount: x.grandTotal, ...payInfo(x.grandTotal, invPaid[x.id] || 0) })),
  });
}));

module.exports = router;
