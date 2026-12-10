const express = require('express');
const multer = require('multer');
const prisma = require('../config/prisma');
const { asyncHandler } = require('../middleware/error.middleware');
const { authenticate, authorize } = require('../middleware/auth.middleware');
const { pageParams, httpError, round2, TX_OPTIONS } = require('../utils/stock');
const { logAudit } = require('../utils/audit');
const billService = require('../services/bill.service');

const { withPayInfo, payInfo, ENTRY_INCLUDE, decorate } = require('../services/account.service');
const router = express.Router();

// Bills belong to the group's other businesses — finance roles only.
const VIEW_ROLES = ['ADMIN', 'MANAGER', 'ACCOUNTANT'];
const DELETE_ROLES = ['ADMIN', 'MANAGER'];
router.use(authenticate, authorize(...VIEW_ROLES));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: billService.MAX_FILE_BYTES, files: 1 },
  fileFilter: (req, file, cb) => {
    file.mimetype = billService.normalizeMime(file.mimetype, file.originalname);
    if (billService.SUPPORTED_MIME.test(file.mimetype)) cb(null, true);
    else cb(httpError(400, 'Upload a photo (JPG, PNG, WEBP, HEIC), a PDF or a Word (.docx) file.'), false);
  },
}).single('file');

const STATUSES = ['PROCESSING', 'NEEDS_REVIEW', 'VERIFIED', 'FAILED', 'DUPLICATE'];
const listSelect = {
  id: true, refNumber: true, source: true, status: true, senderWaNumber: true, senderName: true,
  vendorName: true, vendorGstin: true, invoiceNumber: true, invoiceDate: true, category: true,
  taxAmount: true, totalAmount: true, confidence: true, errorMessage: true, createdAt: true,
  file: { select: { mimeType: true, size: true } },
  duplicateOf: { select: { id: true, refNumber: true } },
};
const detailInclude = {
  file: { select: { fileName: true, mimeType: true, size: true } },
  duplicateOf: { select: billService.DUP_SELECT },
  duplicates: { select: billService.DUP_SELECT, orderBy: { createdAt: 'asc' } },
};

/** Other bills with the same bill number that weren't auto-flagged (e.g. after a manual edit). */
async function possibleMatches(bill) {
  if (!bill.invoiceKey || bill.status === 'DUPLICATE') return [];
  const linked = new Set([bill.id, bill.duplicateOfId, ...(bill.duplicates || []).map((d) => d.id)].filter(Boolean));
  const rows = await prisma.purchaseBill.findMany({ where: { invoiceKey: bill.invoiceKey }, select: billService.DUP_SELECT, orderBy: { createdAt: 'asc' }, take: 10 });
  return rows.filter((r) => !linked.has(r.id));
}

function buildWhere(q) {
  const where = {};
  if (STATUSES.includes(q.status)) where.status = q.status;
  if (q.source === 'WHATSAPP' || q.source === 'WEB') where.source = q.source;
  if (q.from || q.to) {
    where.createdAt = {};
    if (q.from) where.createdAt.gte = new Date(q.from);
    if (q.to) { const t = new Date(q.to); t.setHours(23, 59, 59, 999); where.createdAt.lte = t; }
  }
  const s = (q.search || '').trim();
  if (s) {
    where.OR = ['refNumber', 'vendorName', 'vendorGstin', 'invoiceNumber', 'senderName', 'senderWaNumber', 'category', 'notes']
      .map((f) => ({ [f]: { contains: s, mode: 'insensitive' } }));
  }
  return where;
}

// Detail extras: likely duplicates, and the payments made against this bill.
async function withExtras(bill) {
  const payments = await prisma.accountEntry.findMany({
    where: { purchaseBillId: bill.id }, include: ENTRY_INCLUDE, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
  });
  const paid = payments.reduce((a, e) => a + Number(e.amount), 0);
  return { ...bill, possibleMatches: await possibleMatches(bill), payments: payments.map(decorate), ...payInfo(bill.totalAmount, paid) };
}

// GET /api/purchase-bills — list (never includes file bytes) + summary
router.get('/', asyncHandler(async (req, res) => {
  const { page, limit, skip } = pageParams(req.query, { defaultLimit: 50, maxLimit: 500 });
  const where = buildWhere(req.query);
  const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);

  const [bills, total, all, month, byStatus] = await Promise.all([
    prisma.purchaseBill.findMany({ where, select: listSelect, orderBy: { createdAt: 'desc' }, skip, take: limit }),
    prisma.purchaseBill.count({ where }),
    prisma.purchaseBill.aggregate({ where: { status: { notIn: ['FAILED', 'DUPLICATE'] } }, _sum: { totalAmount: true }, _count: true }),
    prisma.purchaseBill.aggregate({ where: { createdAt: { gte: monthStart }, status: { not: 'DUPLICATE' } }, _sum: { totalAmount: true }, _count: true }),
    prisma.purchaseBill.groupBy({ by: ['status'], _count: true }),
  ]);

  res.json({
    bills: await withPayInfo(bills, { field: 'purchaseBillId', type: 'PAYMENT' }), total, page, totalPages: Math.ceil(total / limit),
    summary: {
      totalSpend: all._sum.totalAmount || 0,
      monthCount: month._count,
      monthSpend: month._sum.totalAmount || 0,
      counts: Object.fromEntries(byStatus.map((r) => [r.status, r._count])),
    },
  });
}));

// GET /api/purchase-bills/:id — full record (without file bytes)
router.get('/:id', asyncHandler(async (req, res) => {
  const bill = await prisma.purchaseBill.findUnique({ where: { id: req.params.id }, include: detailInclude });
  if (!bill) return res.status(404).json({ error: 'Bill not found.' });
  res.json(await withExtras(bill));
}));

// GET /api/purchase-bills/:id/file — the original image / PDF
router.get('/:id/file', asyncHandler(async (req, res) => {
  const file = await prisma.purchaseBillFile.findUnique({ where: { billId: req.params.id } });
  if (!file) return res.status(404).json({ error: 'File not found.' });
  res.set({
    'Content-Type': file.mimeType,
    'Content-Length': file.size,
    'Cache-Control': 'private, max-age=86400',
    'Content-Disposition': `inline; filename="${(file.fileName || `bill-${req.params.id}`).replace(/["\\\r\n]/g, '')}"`,
  });
  res.send(Buffer.from(file.data));
}));

// POST /api/purchase-bills — upload a bill from the web app
router.post('/', (req, res, next) => upload(req, res, (err) => {
  if (err) return next(err.code === 'LIMIT_FILE_SIZE' ? httpError(400, 'File too large (max 4 MB).') : err);
  next();
}), asyncHandler(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Choose a bill image or PDF to upload.' });
  const bill = await billService.createBill({
    buffer: req.file.buffer,
    mimeType: req.file.mimetype,
    fileName: req.file.originalname,
    source: 'WEB',
    uploadedById: req.user.id,
    senderName: req.user.name,
    notes: req.body.notes,
  });
  if (bill.duplicateFile) {
    const o = bill.originals;
    return res.status(409).json({
      error: o.length === 1 ? `This exact file was already uploaded as ${o[0].refNumber}.` : `This exact file was already uploaded (${o.map((b) => b.refNumber).join(', ')}).`,
      duplicateOf: o,
    });
  }
  logAudit(req, 'CREATE', 'purchase_bills', bill.id, { newData: { refNumber: bill.refNumber, status: bill.status, extraBills: (bill.extraBills || []).map((b) => b.refNumber) } });
  res.status(201).json(bill);
}));

// PUT /api/purchase-bills/:id — correct extracted fields / mark verified
const STR_FIELDS = ['vendorName', 'vendorGstin', 'vendorPhone', 'vendorAddress', 'buyerName', 'buyerGstin', 'invoiceNumber', 'category', 'paymentMode', 'notes'];
const NUM_FIELDS = ['subtotal', 'cgst', 'sgst', 'igst', 'taxAmount', 'discount', 'otherCharges', 'roundOff', 'totalAmount'];

router.put('/:id', asyncHandler(async (req, res) => {
  const before = await prisma.purchaseBill.findUnique({ where: { id: req.params.id }, select: { id: true, status: true, totalAmount: true, vendorName: true, invoiceNumber: true, duplicateOfId: true } });
  if (!before) return res.status(404).json({ error: 'Bill not found.' });
  const b = req.body || {};
  const data = {};

  for (const f of STR_FIELDS) if (f in b) data[f] = b[f] === null || String(b[f]).trim() === '' ? null : String(b[f]).trim().slice(0, f === 'vendorAddress' || f === 'notes' ? 1000 : 200);
  for (const f of NUM_FIELDS) {
    if (!(f in b)) continue;
    if (b[f] === null || b[f] === '') { data[f] = null; continue; }
    const n = parseFloat(b[f]);
    if (!Number.isFinite(n)) return res.status(400).json({ error: `Invalid number for ${f}.` });
    data[f] = round2(n);
  }
  if ('invoiceDate' in b) {
    if (!b.invoiceDate) data.invoiceDate = null;
    else {
      const d = new Date(b.invoiceDate);
      if (Number.isNaN(d.getTime())) return res.status(400).json({ error: 'Invalid bill date.' });
      data.invoiceDate = d;
    }
  }
  if ('items' in b) {
    if (!Array.isArray(b.items)) return res.status(400).json({ error: 'items must be a list.' });
    data.items = billService.mapExtraction({ items: b.items }).items;
  }
  if ('invoiceNumber' in data) data.invoiceKey = billService.invoiceKeyOf(data.invoiceNumber);
  if ('status' in b) {
    if (!['NEEDS_REVIEW', 'VERIFIED'].includes(b.status)) return res.status(400).json({ error: 'Invalid status.' });
    if (before.status === 'DUPLICATE') { data.duplicateOfId = null; data.notDuplicate = true; } // "Not a duplicate"
    data.status = b.status;
    data.verifiedAt = b.status === 'VERIFIED' ? new Date() : null;
    data.verifiedById = b.status === 'VERIFIED' ? req.user.id : null;
    if (b.status === 'VERIFIED') data.errorMessage = null;
  }

  const bill = await prisma.purchaseBill.update({ where: { id: req.params.id }, data, include: detailInclude });
  logAudit(req, 'UPDATE', 'purchase_bills', bill.id, { oldData: before, newData: { status: bill.status, totalAmount: bill.totalAmount, vendorName: bill.vendorName, invoiceNumber: bill.invoiceNumber, duplicateOfId: bill.duplicateOfId } });
  res.json(await withExtras(bill));
}));

// POST /api/purchase-bills/:id/reprocess — run AI reading again (overwrites extracted fields)
router.post('/:id/reprocess', asyncHandler(async (req, res) => {
  const exists = await prisma.purchaseBill.findUnique({ where: { id: req.params.id }, select: { id: true, status: true } });
  if (!exists) return res.status(404).json({ error: 'Bill not found.' });
  if (exists.status === 'VERIFIED') return res.status(400).json({ error: 'This bill is verified. Mark it as needing review before re-reading it.' });
  await prisma.purchaseBill.update({ where: { id: exists.id }, data: { status: 'PROCESSING', errorMessage: null } });
  await billService.processBill(exists.id, { split: false });
  const bill = await prisma.purchaseBill.findUnique({ where: { id: exists.id }, include: detailInclude });
  logAudit(req, 'UPDATE', 'purchase_bills', bill.id, { newData: { reprocessed: true, status: bill.status } });
  res.json(await withExtras(bill));
}));

// DELETE /api/purchase-bills/:id
router.delete('/:id', authorize(...DELETE_ROLES), asyncHandler(async (req, res) => {
  const bill = await prisma.purchaseBill.findUnique({ where: { id: req.params.id }, select: { id: true, refNumber: true, vendorName: true, totalAmount: true } });
  if (!bill) return res.status(404).json({ error: 'Bill not found.' });
  // If this was the original of some duplicates, the earliest copy becomes the new original.
  const promoted = await prisma.$transaction(async (tx) => {
    const dups = await tx.purchaseBill.findMany({ where: { duplicateOfId: bill.id }, orderBy: { createdAt: 'asc' }, select: { id: true, refNumber: true } });
    if (dups.length) {
      const [first, ...rest] = dups;
      await tx.purchaseBill.update({ where: { id: first.id }, data: { status: 'NEEDS_REVIEW', duplicateOfId: null } });
      if (rest.length) await tx.purchaseBill.updateMany({ where: { id: { in: rest.map((d) => d.id) } }, data: { duplicateOfId: first.id } });
    }
    await tx.purchaseBill.delete({ where: { id: bill.id } });
    return dups[0] || null;
  }, TX_OPTIONS);
  logAudit(req, 'DELETE', 'purchase_bills', bill.id, { oldData: bill, newData: promoted ? { promotedOriginal: promoted.refNumber } : undefined });
  res.json({ message: promoted ? `Bill deleted. ${promoted.refNumber} is now the original.` : 'Bill deleted.', promoted });
}));

module.exports = router;
