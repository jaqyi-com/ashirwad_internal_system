// Bank & cash accounts and their vouchers (payments, receipts, transfers).
// Balance of an account = opening + receipts − payments − transfers out + transfers in.

const prisma = require('../config/prisma');
const { round2 } = require('../utils/stock');

const ENTRY_TYPES = ['PAYMENT', 'RECEIPT', 'TRANSFER'];
const MODES = ['CASH', 'UPI', 'NEFT', 'RTGS', 'IMPS', 'CHEQUE', 'CARD', 'OTHER'];
const PREFIX = { PAYMENT: 'PAY', RECEIPT: 'RCT', TRANSFER: 'TRF' };

const n = (v) => (v === null || v === undefined ? 0 : Number(v) || 0);

/** Current balance (and money in / out) of each account. */
async function accountBalances(db = prisma, where = {}) {
  const [accounts, byType, transfersIn] = await Promise.all([
    db.bankAccount.findMany({ where, orderBy: [{ isDefault: 'desc' }, { type: 'asc' }, { name: 'asc' }] }),
    db.accountEntry.groupBy({ by: ['accountId', 'type'], _sum: { amount: true }, _max: { date: true } }),
    db.accountEntry.groupBy({ by: ['toAccountId'], where: { type: 'TRANSFER' }, _sum: { amount: true }, _max: { date: true } }),
  ]);
  return accounts.map((a) => {
    let moneyIn = 0; let moneyOut = 0; let last = null;
    const seen = (d) => { if (d && (!last || d > last)) last = d; };
    for (const g of byType) {
      if (g.accountId !== a.id) continue;
      if (g.type === 'RECEIPT') moneyIn += n(g._sum.amount); else moneyOut += n(g._sum.amount);
      seen(g._max.date);
    }
    for (const g of transfersIn) if (g.toAccountId === a.id) { moneyIn += n(g._sum.amount); seen(g._max.date); }
    return {
      ...a,
      moneyIn: round2(moneyIn),
      moneyOut: round2(moneyOut),
      balance: round2(n(a.openingBalance) + moneyIn - moneyOut),
      lastEntryAt: last,
    };
  });
}

/** Signed effect of an entry on one account: + money in, − money out, 0 if unrelated. */
function effectOn(entry, accountId) {
  const amt = n(entry.amount);
  if (entry.type === 'TRANSFER') {
    if (entry.accountId === accountId) return -amt;
    if (entry.toAccountId === accountId) return amt;
    return 0;
  }
  if (entry.accountId !== accountId) return 0;
  return entry.type === 'RECEIPT' ? amt : -amt;
}

const ENTRY_INCLUDE = {
  account: { select: { id: true, name: true, type: true } },
  toAccount: { select: { id: true, name: true, type: true } },
  supplier: { select: { id: true, name: true } },
  customer: { select: { id: true, name: true, company: true } },
  purchaseBill: { select: { id: true, refNumber: true, vendorName: true, invoiceNumber: true, totalAmount: true } },
  purchaseOrder: { select: { id: true, poNumber: true, totalAmount: true, supplier: { select: { name: true } } } },
  sale: { select: { id: true, saleNumber: true, type: true, totalAmount: true } },
  invoice: { select: { id: true, invoiceNo: true, grandTotal: true, buyerName: true } },
  createdBy: { select: { name: true } },
};

/** What the voucher was for, in words, like Tally's "Particulars" column. */
function particulars(e) {
  if (e.type === 'TRANSFER') return `${e.account?.name || 'Account'} → ${e.toAccount?.name || 'Account'}`;
  if (e.type === 'PAYMENT') {
    if (e.purchaseBill) return [e.purchaseBill.vendorName || e.partyName, `Bill ${e.purchaseBill.invoiceNumber ? '#' + e.purchaseBill.invoiceNumber : e.purchaseBill.refNumber}`].filter(Boolean).join(' · ');
    if (e.purchaseOrder) return [e.purchaseOrder.supplier?.name, `PO ${e.purchaseOrder.poNumber}`].filter(Boolean).join(' · ');
    if (e.expenseHead) return [e.expenseHead, e.partyName].filter(Boolean).join(' · ');
    return e.supplier?.name || e.partyName || 'Payment';
  }
  const who = e.customer?.name || e.partyName || e.invoice?.buyerName;
  if (e.invoice) return [who, `Invoice ${e.invoice.invoiceNo}`].filter(Boolean).join(' · ');
  if (e.sale) return [who, `${e.sale.type === 'CHALLAN' ? 'Challan' : 'Sale'} ${e.sale.saleNumber}`].filter(Boolean).join(' · ');
  return who || 'Receipt';
}

const decorate = (e) => ({ ...e, particulars: particulars(e) });

/** Paid so far against each bill / order / sale id. */
async function paidMap(field, ids, type, db = prisma) {
  if (!ids.length) return {};
  const rows = await db.accountEntry.groupBy({ by: [field], where: { [field]: { in: ids }, type }, _sum: { amount: true } });
  return Object.fromEntries(rows.map((r) => [r[field], round2(n(r._sum.amount))]));
}

/** { paid, due, payStatus } for a document total and the amount paid against it. */
function payInfo(total, paid) {
  const t = round2(n(total)); const p = round2(n(paid));
  const due = round2(Math.max(0, t - p));
  const payStatus = p <= 0 ? 'UNPAID' : due <= 0.5 ? 'PAID' : 'PARTIAL';
  return { paid: p, due, payStatus };
}

async function withPayInfo(list, { field, type, totalOf = (x) => x.totalAmount }, db = prisma) {
  const map = await paidMap(field, list.map((x) => x.id), type, db);
  return list.map((x) => ({ ...x, ...payInfo(totalOf(x), map[x.id] || 0) }));
}

module.exports = {
  ENTRY_TYPES, MODES, PREFIX, ENTRY_INCLUDE,
  accountBalances, effectOn, particulars, decorate, paidMap, payInfo, withPayInfo,
};
