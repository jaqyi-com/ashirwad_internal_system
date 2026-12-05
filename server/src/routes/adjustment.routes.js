const express = require('express');
const prisma = require('../config/prisma');
const { asyncHandler } = require('../middleware/error.middleware');
const { authenticate } = require('../middleware/auth.middleware');
const { changeStock, TX_OPTIONS } = require('../utils/stock');
const { logAudit } = require('../utils/audit');

const router = express.Router();

router.get('/', authenticate, asyncHandler(async (req, res) => {
  const adjustments = await prisma.stockAdjustment.findMany({
    include: { product: { select: { name: true, sku: true } }, adjustedBy: { select: { name: true } } },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });
  res.json(adjustments);
}));

router.post('/', authenticate, asyncHandler(async (req, res) => {
  const { productId, type, quantity, reason, notes } = req.body;
  if (!productId || !type || !quantity || !reason) {
    return res.status(400).json({ error: 'Product, type, quantity and reason are required.' });
  }

  if (!['INCREASE', 'DECREASE'].includes(type)) return res.status(400).json({ error: 'Type must be INCREASE or DECREASE.' });
  const qty = parseInt(quantity, 10);
  if (!Number.isInteger(qty) || qty <= 0) return res.status(400).json({ error: 'Quantity must be a positive whole number.' });

  const product = await prisma.product.findUnique({ where: { id: productId }, select: { id: true } });
  if (!product) return res.status(404).json({ error: 'Product not found.' });

  const adjustment = await prisma.$transaction(async (tx) => {
    const adj = await tx.stockAdjustment.create({
      data: { productId, type, quantity: qty, reason, notes, adjustedById: req.user.id },
    });
    try {
      await changeStock(tx, productId, type === 'INCREASE' ? qty : -qty, {
        transactionType: type === 'INCREASE' ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT',
        referenceType: 'ADJUSTMENT',
        referenceId: adj.id,
        notes: reason,
        userId: req.user.id,
      });
    } catch (err) {
      if (err.statusCode === 400 && err.message.startsWith('Insufficient')) err.message = 'Stock cannot go below 0.';
      throw err;
    }
    return adj;
  }, TX_OPTIONS);

  logAudit(req, 'CREATE', 'adjustments', adjustment.id, { newData: { productId, type, quantity: qty, reason } });
  res.status(201).json(adjustment);
}));

module.exports = router;
