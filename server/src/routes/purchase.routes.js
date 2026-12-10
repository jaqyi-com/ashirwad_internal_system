const express = require('express');
const prisma = require('../config/prisma');
const { asyncHandler } = require('../middleware/error.middleware');
const { authenticate, authorize } = require('../middleware/auth.middleware');
const {
  changeStock, nextDocNumber, withDocNumberRetry, round2, pageParams, httpError, TX_OPTIONS,
} = require('../utils/stock');
const { logAudit } = require('../utils/audit');

const PO_STATUSES = ['DRAFT', 'PENDING', 'APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED'];

const { withPayInfo, payInfo, ENTRY_INCLUDE, decorate } = require('../services/account.service');
const router = express.Router();

// GET /api/purchases
router.get('/', authenticate, asyncHandler(async (req, res) => {
  const { status, supplierId } = req.query;
  const { page, limit, skip } = pageParams(req.query);
  const where = {};
  if (status) where.status = status;
  if (supplierId) where.supplierId = supplierId;

  const [orders, total] = await Promise.all([
    prisma.purchaseOrder.findMany({
      where,
      include: { supplier: true, items: { include: { product: true } } },
      orderBy: { createdAt: 'desc' },
      skip,
      take: limit,
    }),
    prisma.purchaseOrder.count({ where }),
  ]);
  res.json({ orders: await withPayInfo(orders, { field: 'purchaseOrderId', type: 'PAYMENT' }), total, page, totalPages: Math.ceil(total / limit) });
}));

// GET /api/purchases/:id
router.get('/:id', authenticate, asyncHandler(async (req, res) => {
  const order = await prisma.purchaseOrder.findUnique({
    where: { id: req.params.id },
    include: { supplier: true, items: { include: { product: { include: { category: true } } } }, createdBy: { select: { name: true } } },
  });
  if (!order) return res.status(404).json({ error: 'Purchase order not found.' });
  const payments = await prisma.accountEntry.findMany({
    where: { purchaseOrderId: order.id }, include: ENTRY_INCLUDE, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
  });
  const paid = payments.reduce((a, e) => a + Number(e.amount), 0);
  res.json({ ...order, payments: payments.map(decorate), ...payInfo(order.totalAmount, paid) });
}));

// POST /api/purchases
router.post('/', authenticate, asyncHandler(async (req, res) => {
  const { supplierId, items, notes, expectedDate } = req.body;
  if (!supplierId || !items?.length) return res.status(400).json({ error: 'Supplier and items required.' });

  let subtotal = 0;
  const itemsData = items.map((item) => {
    const qty = parseInt(item.quantity, 10);
    const price = parseFloat(item.unitPrice);
    if (!item.productId || !Number.isInteger(qty) || qty <= 0) throw httpError(400, 'Each item needs a product and a positive quantity.');
    if (!Number.isFinite(price) || price < 0) throw httpError(400, 'Each item needs a valid unit price.');
    const total = round2(qty * price);
    subtotal += total;
    return { productId: item.productId, orderedQty: qty, unitPrice: price, totalPrice: total };
  });

  const productIds = [...new Set(itemsData.map(i => i.productId))];
  const products = await prisma.product.findMany({ where: { id: { in: productIds } }, select: { id: true, gstPercent: true } });
  if (products.length !== productIds.length) return res.status(400).json({ error: 'One or more products were not found.' });
  const gstMap = Object.fromEntries(products.map(p => [p.id, parseFloat(p.gstPercent)]));
  const gstAmount = round2(itemsData.reduce((g, it) => g + (it.totalPrice * (gstMap[it.productId] ?? 18)) / 100, 0));
  subtotal = round2(subtotal);

  const order = await withDocNumberRetry(() => prisma.$transaction(async (tx) => {
    const poNumber = await nextDocNumber(tx, 'purchaseOrder', 'poNumber', 'PO');
    return tx.purchaseOrder.create({
      data: {
        poNumber,
        supplierId,
        notes,
        expectedDate: expectedDate ? new Date(expectedDate) : null,
        subtotal,
        gstAmount,
        totalAmount: round2(subtotal + gstAmount),
        createdById: req.user.id,
        items: { create: itemsData },
      },
      include: { supplier: true, items: { include: { product: true } } },
    });
  }, TX_OPTIONS));

  logAudit(req, 'CREATE', 'purchases', order.id, { newData: { poNumber: order.poNumber, totalAmount: order.totalAmount } });
  res.status(201).json(order);
}));

// PATCH /api/purchases/:id/status
router.patch('/:id/status', authenticate, asyncHandler(async (req, res) => {
  const { status } = req.body;
  if (!PO_STATUSES.includes(status)) return res.status(400).json({ error: 'Invalid status.' });
  const order = await prisma.purchaseOrder.update({
    where: { id: req.params.id },
    data: { status },
  });
  logAudit(req, 'UPDATE', 'purchases', order.id, { newData: { status } });
  res.json(order);
}));

// POST /api/purchases/:id/receive — Goods receiving
router.post('/:id/receive', authenticate, asyncHandler(async (req, res) => {
  const { receivedItems } = req.body; // [{ purchaseOrderItemId, productId, receivedQty }]
  if (!Array.isArray(receivedItems) || receivedItems.length === 0) {
    return res.status(400).json({ error: 'No received items provided.' });
  }

  const order = await prisma.$transaction(async (tx) => {
    const order = await tx.purchaseOrder.findUnique({ where: { id: req.params.id }, include: { items: true } });
    if (!order) throw httpError(404, 'Order not found.');
    if (order.status === 'CANCELLED') throw httpError(400, 'Cannot receive goods on a cancelled purchase order.');

    const itemsById = Object.fromEntries(order.items.map(i => [i.id, i]));
    for (const received of receivedItems) {
      const qty = parseInt(received.receivedQty, 10);
      if (!Number.isInteger(qty) || qty <= 0) continue;

      const poItem = itemsById[received.purchaseOrderItemId];
      if (!poItem) throw httpError(400, 'Item does not belong to this purchase order.');
      const remaining = poItem.orderedQty - poItem.receivedQty;
      if (qty > remaining) {
        throw httpError(400, `Cannot receive ${qty} — only ${Math.max(remaining, 0)} remaining on this order line.`);
      }

      await tx.purchaseOrderItem.update({
        where: { id: poItem.id },
        data: { receivedQty: { increment: qty } },
      });
      poItem.receivedQty += qty;

      // Product always comes from the PO line, never from the request body.
      await changeStock(tx, poItem.productId, qty, {
        transactionType: 'PURCHASE',
        referenceType: 'PURCHASE_ORDER',
        referenceId: order.id,
        notes: `Received via ${order.poNumber}`,
        userId: req.user.id,
      });
    }

    const isFullyReceived = order.items.every(i => i.receivedQty >= i.orderedQty);
    const isPartiallyReceived = order.items.some(i => i.receivedQty > 0);
    await tx.purchaseOrder.update({
      where: { id: order.id },
      data: {
        status: isFullyReceived ? 'RECEIVED' : isPartiallyReceived ? 'PARTIALLY_RECEIVED' : order.status,
        receivedDate: isFullyReceived ? new Date() : null,
      },
    });
    return order;
  }, TX_OPTIONS);

  logAudit(req, 'RECEIVE', 'purchases', order.id, { newData: { poNumber: order.poNumber, receivedItems } });
  res.json({ message: 'Goods received successfully.' });
}));

// PUT /api/purchases/:id (update order details and items)
router.put('/:id', authenticate, asyncHandler(async (req, res) => {
  const { supplierId, items, notes, expectedDate, status } = req.body;
  const existing = await prisma.purchaseOrder.findUnique({
    where: { id: req.params.id },
    include: { items: true },
  });
  if (!existing) return res.status(404).json({ error: 'Purchase order not found.' });
  if (status !== undefined && status !== '' && !PO_STATUSES.includes(status)) {
    return res.status(400).json({ error: 'Invalid status.' });
  }
  if (items && items.length > 0 && existing.items.some(i => i.receivedQty > 0)) {
    return res.status(400).json({ error: 'Items cannot be changed after goods have been received on this order.' });
  }

  let subtotal = 0;
  let gstAmount = 0;
  let itemsData = undefined;

  if (items && items.length > 0) {
    itemsData = items.map((item) => {
      const qty = parseInt(item.quantity || item.orderedQty) || 1;
      const price = parseFloat(item.unitPrice) || 0;
      const total = qty * price;
      subtotal += total;
      return { productId: item.productId, orderedQty: qty, unitPrice: price, totalPrice: total };
    });

    const productIds = items.map(i => i.productId);
    const products = await prisma.product.findMany({ where: { id: { in: productIds } }, select: { id: true, gstPercent: true } });
    const gstMap = Object.fromEntries(products.map(p => [p.id, parseFloat(p.gstPercent)]));
    items.forEach(item => {
      const qty = parseInt(item.quantity || item.orderedQty) || 1;
      const price = parseFloat(item.unitPrice) || 0;
      const gst = (qty * price * (gstMap[item.productId] || 18)) / 100;
      gstAmount += gst;
    });

    await prisma.purchaseOrderItem.deleteMany({
      where: { purchaseOrderId: req.params.id },
    });
  } else {
    subtotal = parseFloat(existing.subtotal);
    gstAmount = parseFloat(existing.gstAmount);
  }

  const updatedOrder = await prisma.purchaseOrder.update({
    where: { id: req.params.id },
    data: {
      supplierId: supplierId || existing.supplierId,
      notes: notes !== undefined ? notes : existing.notes,
      expectedDate: expectedDate ? new Date(expectedDate) : existing.expectedDate,
      status: status || existing.status,
      subtotal,
      gstAmount,
      totalAmount: subtotal + gstAmount,
      items: itemsData ? { create: itemsData } : undefined,
    },
    include: { supplier: true, items: { include: { product: true } } },
  });

  logAudit(req, 'UPDATE', 'purchases', updatedOrder.id, { newData: { poNumber: updatedOrder.poNumber, totalAmount: updatedOrder.totalAmount } });
  res.json(updatedOrder);
}));

// DELETE /api/purchases/:id (cancel or delete)
router.delete('/:id', authenticate, authorize('ADMIN', 'MANAGER'), asyncHandler(async (req, res) => {
  const { hard } = req.query;
  const order = await prisma.purchaseOrder.findUnique({ where: { id: req.params.id }, include: { items: true } });
  if (!order) return res.status(404).json({ error: 'Purchase order not found.' });

  if (hard === 'true') {
    if (order.items.some(i => i.receivedQty > 0)) {
      return res.status(400).json({ error: 'Cannot permanently delete an order that has received goods. Cancel it or adjust stock instead.' });
    }
    await prisma.$transaction([
      prisma.purchaseOrderItem.deleteMany({ where: { purchaseOrderId: order.id } }),
      prisma.purchaseOrder.delete({ where: { id: order.id } }),
    ]);
    logAudit(req, 'DELETE', 'purchases', order.id, { oldData: order });
    return res.json({ message: 'Purchase order deleted permanently.' });
  }
  await prisma.purchaseOrder.update({ where: { id: order.id }, data: { status: 'CANCELLED' } });
  logAudit(req, 'CANCEL', 'purchases', order.id, { oldData: { status: order.status } });
  res.json({ message: 'Purchase order cancelled.' });
}));

module.exports = router;
