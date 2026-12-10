const express = require('express');
const prisma = require('../config/prisma');
const { asyncHandler } = require('../middleware/error.middleware');
const { authenticate, authorize } = require('../middleware/auth.middleware');
const {
  changeStock, nextDocNumber, withDocNumberRetry, round2, pageParams, httpError, TX_OPTIONS,
} = require('../utils/stock');
const { logAudit } = require('../utils/audit');

const router = express.Router();

const SALE_STATUSES = ['DRAFT', 'CONFIRMED', 'INVOICED', 'PAID', 'CANCELLED'];
const DOC_TYPES = ['SALE', 'CHALLAN'];

/**
 * Validate incoming line items and compute totals using current product data.
 * Returns { itemsData, subtotal, gstAmount, qtyByProduct }.
 */
async function buildItems(tx, items, { gstFallback, zeroPriceMeansDefault } = {}) {
  if (!Array.isArray(items) || items.length === 0) throw httpError(400, 'Sale items required.');

  const ids = [...new Set(items.map((i) => i.productId))];
  const products = await tx.product.findMany({ where: { id: { in: ids } } });
  const byId = Object.fromEntries(products.map((p) => [p.id, p]));

  let subtotal = 0;
  let gstAmount = 0;
  const itemsData = [];
  const qtyByProduct = {};

  for (const item of items) {
    const product = byId[item.productId];
    if (!product) throw httpError(400, `Product not found: ${item.productId}`);

    const qty = parseInt(item.quantity, 10);
    if (!Number.isInteger(qty) || qty <= 0) throw httpError(400, `Invalid quantity for ${product.name}.`);

    const hasPrice = zeroPriceMeansDefault
      ? !!parseFloat(item.unitPrice) // legacy create behaviour: 0/empty → product price
      : item.unitPrice !== undefined && item.unitPrice !== null && item.unitPrice !== '';
    const unitPrice = hasPrice ? parseFloat(item.unitPrice) : parseFloat(product.price);
    if (!Number.isFinite(unitPrice) || unitPrice < 0) throw httpError(400, `Invalid price for ${product.name}.`);

    const gstPct = gstFallback && item.gstPercent !== undefined && item.gstPercent !== ''
      ? parseFloat(item.gstPercent)
      : parseFloat(product.gstPercent);

    const itemTotal = round2(qty * unitPrice);
    const itemGst = round2((itemTotal * (Number.isFinite(gstPct) ? gstPct : 18)) / 100);
    subtotal += itemTotal;
    gstAmount += itemGst;
    qtyByProduct[item.productId] = (qtyByProduct[item.productId] || 0) + qty;

    itemsData.push({
      productId: item.productId,
      quantity: qty,
      unitPrice,
      gstPercent: Number.isFinite(gstPct) ? gstPct : 18,
      totalPrice: round2(itemTotal + itemGst),
    });
  }

  return { itemsData, subtotal: round2(subtotal), gstAmount: round2(gstAmount), qtyByProduct };
}

router.get('/', authenticate, asyncHandler(async (req, res) => {
  const { status, customerId, type = 'SALE' } = req.query;
  const { page, limit, skip } = pageParams(req.query);
  const where = { type: DOC_TYPES.includes(type) ? type : 'SALE' };
  if (status) where.status = status;
  if (customerId) where.customerId = customerId;

  const [sales, total] = await Promise.all([
    prisma.sale.findMany({
      where,
      include: { customer: true, items: { include: { product: true } } },
      orderBy: { createdAt: 'desc' },
      skip,
      take: limit,
    }),
    prisma.sale.count({ where }),
  ]);
  res.json({ sales, total, page, totalPages: Math.ceil(total / limit) });
}));

router.get('/:id', authenticate, asyncHandler(async (req, res) => {
  const sale = await prisma.sale.findUnique({
    where: { id: req.params.id },
    include: { customer: true, items: { include: { product: true } }, createdBy: { select: { name: true } } },
  });
  if (!sale) return res.status(404).json({ error: 'Sale not found.' });
  res.json(sale);
}));

// POST /api/sales — create sale/challan and deduct stock atomically
router.post('/', authenticate, asyncHandler(async (req, res) => {
  const { customerId, items, notes, discount = 0 } = req.body;
  const type = DOC_TYPES.includes(req.body.type) ? req.body.type : 'SALE';
  if (!items?.length) return res.status(400).json({ error: 'Sale items required.' });
  const discountAmt = round2(parseFloat(discount) || 0);

  const sale = await withDocNumberRetry(() => prisma.$transaction(async (tx) => {
    const { itemsData, subtotal, gstAmount, qtyByProduct } = await buildItems(tx, items, { zeroPriceMeansDefault: true });
    const saleNumber = await nextDocNumber(tx, 'sale', 'saleNumber', type === 'CHALLAN' ? 'CH' : 'SALE');

    const created = await tx.sale.create({
      data: {
        saleNumber,
        customerId: customerId || null,
        type,
        notes,
        discount: discountAmt,
        subtotal,
        gstAmount,
        totalAmount: round2(subtotal + gstAmount - discountAmt),
        status: 'CONFIRMED',
        createdById: req.user.id,
        items: { create: itemsData },
      },
      include: { customer: true, items: { include: { product: true } } },
    });

    // Guarded atomic decrement — throws (and rolls back everything) if stock is insufficient.
    for (const [productId, qty] of Object.entries(qtyByProduct)) {
      await changeStock(tx, productId, -qty, {
        transactionType: 'SALE',
        referenceType: 'SALE',
        referenceId: created.id,
        notes: `Sold via ${saleNumber}`,
        userId: req.user.id,
      });
    }
    return created;
  }, TX_OPTIONS));

  logAudit(req, 'CREATE', 'sales', sale.id, { newData: { saleNumber: sale.saleNumber, type, totalAmount: sale.totalAmount } });
  res.status(201).json(sale);
}));

router.patch('/:id/status', authenticate, asyncHandler(async (req, res) => {
  const { status, paidAmount } = req.body;
  if (status !== undefined && !SALE_STATUSES.includes(status)) {
    return res.status(400).json({ error: 'Invalid status.' });
  }
  const before = await prisma.sale.findUnique({ where: { id: req.params.id }, select: { status: true, paidAmount: true } });
  if (!before) return res.status(404).json({ error: 'Sale not found.' });

  const sale = await prisma.sale.update({
    where: { id: req.params.id },
    data: {
      ...(status !== undefined && { status }),
      ...(paidAmount !== undefined && { paidAmount: parseFloat(paidAmount) || 0 }),
    },
  });
  logAudit(req, 'UPDATE', 'sales', sale.id, { oldData: before, newData: { status: sale.status, paidAmount: sale.paidAmount } });
  res.json(sale);
}));

// PUT /api/sales/:id — edit sale; stock is adjusted by the difference in quantities
router.put('/:id', authenticate, asyncHandler(async (req, res) => {
  const { customerId, items, notes, discount = 0, status, paidAmount } = req.body;
  if (status !== undefined && status !== '' && !SALE_STATUSES.includes(status)) {
    return res.status(400).json({ error: 'Invalid status.' });
  }
  const discountAmt = round2(parseFloat(discount) || 0);

  const updated = await prisma.$transaction(async (tx) => {
    const existing = await tx.sale.findUnique({ where: { id: req.params.id }, include: { items: true } });
    if (!existing) throw httpError(404, 'Sale not found.');
    if (items && items.length > 0) {
      const billed = await tx.invoice.findFirst({ where: { saleId: existing.id, status: 'ISSUED' }, select: { invoiceNo: true } });
      if (billed) throw httpError(400, `Items can't change: this challan is billed in invoice ${billed.invoiceNo}. Edit the invoice instead.`);
    }

    const updateData = {
      customerId: customerId || null,
      notes,
      discount: discountAmt,
      ...(status && { status }),
      ...(paidAmount !== undefined && { paidAmount: parseFloat(paidAmount) || 0 }),
    };

    if (items && items.length > 0) {
      const { itemsData, subtotal, gstAmount, qtyByProduct } = await buildItems(tx, items, { gstFallback: true });

      const oldQty = {};
      for (const it of existing.items) oldQty[it.productId] = (oldQty[it.productId] || 0) + it.quantity;

      // Return stock first (so swapping products doesn't spuriously fail), then take new stock.
      const productIds = new Set([...Object.keys(oldQty), ...Object.keys(qtyByProduct)]);
      const deltas = [...productIds].map((pid) => [pid, (oldQty[pid] || 0) - (qtyByProduct[pid] || 0)]);
      for (const [pid, delta] of deltas.filter(([, d]) => d > 0)) {
        await changeStock(tx, pid, delta, {
          transactionType: 'RETURN_IN', referenceType: 'SALE', referenceId: existing.id,
          notes: `Edited ${existing.saleNumber} (qty reduced)`, userId: req.user.id,
        });
      }
      for (const [pid, delta] of deltas.filter(([, d]) => d < 0)) {
        await changeStock(tx, pid, delta, {
          transactionType: 'SALE', referenceType: 'SALE', referenceId: existing.id,
          notes: `Edited ${existing.saleNumber} (qty increased)`, userId: req.user.id,
        });
      }

      await tx.saleItem.deleteMany({ where: { saleId: existing.id } });
      updateData.subtotal = subtotal;
      updateData.gstAmount = gstAmount;
      updateData.totalAmount = round2(subtotal + gstAmount - discountAmt);
      updateData.items = { create: itemsData };
    } else {
      updateData.totalAmount = round2(parseFloat(existing.subtotal) + parseFloat(existing.gstAmount) - discountAmt);
    }

    return tx.sale.update({
      where: { id: existing.id },
      data: updateData,
      include: { customer: true, items: { include: { product: true } } },
    });
  }, TX_OPTIONS);

  logAudit(req, 'UPDATE', 'sales', updated.id, { newData: { saleNumber: updated.saleNumber, totalAmount: updated.totalAmount } });
  res.json(updated);
}));

// DELETE /api/sales/:id — deletes the document and RETURNS its stock (ledger history is kept)
router.delete('/:id', authenticate, authorize('ADMIN', 'MANAGER'), asyncHandler(async (req, res) => {
  const deleted = await prisma.$transaction(async (tx) => {
    const sale = await tx.sale.findUnique({ where: { id: req.params.id }, include: { items: true } });
    if (!sale) throw httpError(404, 'Sale not found.');
    const billed = await tx.invoice.findFirst({ where: { saleId: sale.id, status: 'ISSUED' }, select: { invoiceNo: true } });
    if (billed) throw httpError(400, `This challan is billed in invoice ${billed.invoiceNo}. Cancel that invoice first.`);

    const qtyByProduct = {};
    for (const it of sale.items) qtyByProduct[it.productId] = (qtyByProduct[it.productId] || 0) + it.quantity;
    for (const [productId, qty] of Object.entries(qtyByProduct)) {
      await changeStock(tx, productId, qty, {
        transactionType: 'RETURN_IN', referenceType: 'SALE', referenceId: sale.id,
        notes: `Stock returned — ${sale.saleNumber} deleted`, userId: req.user.id,
      });
    }

    await tx.sale.delete({ where: { id: sale.id } }); // sale items cascade
    return sale;
  }, TX_OPTIONS);

  logAudit(req, 'DELETE', 'sales', deleted.id, {
    oldData: { saleNumber: deleted.saleNumber, type: deleted.type, totalAmount: deleted.totalAmount, items: deleted.items },
  });
  res.json({ message: 'Sale order deleted.' });
}));

module.exports = router;
