/**
 * Stock helpers — every stock movement goes through here so that
 * (a) the change is atomic (no read-then-write races between concurrent requests),
 * (b) stock can never go negative, and
 * (c) an InventoryTransaction ledger row is always written.
 *
 * Must be called with a Prisma transaction client (`tx`) from prisma.$transaction(async tx => ...).
 */

const httpError = (statusCode, message) => Object.assign(new Error(message), { statusCode });

/**
 * Apply a signed stock delta to a product and record it in the ledger.
 * @param {object} tx Prisma transaction client
 * @param {string} productId
 * @param {number} delta  positive = stock in, negative = stock out
 * @param {object} meta   { transactionType, referenceType, referenceId, notes, userId }
 */
async function changeStock(tx, productId, delta, meta = {}) {
  delta = parseInt(delta, 10);
  if (!delta) return null;

  if (delta < 0) {
    // Guarded atomic decrement: only succeeds if enough stock is available right now.
    const { count } = await tx.product.updateMany({
      where: { id: productId, currentStock: { gte: -delta } },
      data: { currentStock: { decrement: -delta } },
    });
    if (count === 0) {
      const p = await tx.product.findUnique({ where: { id: productId }, select: { name: true, currentStock: true } });
      if (!p) throw httpError(400, `Product not found: ${productId}`);
      throw httpError(400, `Insufficient stock for ${p.name}. Available: ${p.currentStock}`);
    }
  } else {
    await tx.product.update({ where: { id: productId }, data: { currentStock: { increment: delta } } });
  }

  const product = await tx.product.findUnique({ where: { id: productId }, select: { currentStock: true } });

  await tx.inventoryTransaction.create({
    data: {
      productId,
      transactionType: meta.transactionType || (delta > 0 ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT'),
      quantity: Math.abs(delta),
      previousStock: product.currentStock - delta,
      newStock: product.currentStock,
      referenceType: meta.referenceType || null,
      referenceId: meta.referenceId || null,
      notes: meta.notes || null,
      createdById: meta.userId || null,
    },
  });

  return product;
}

/**
 * Next sequential document number for the current year, e.g. SALE-2026-00042.
 * Based on the highest existing number (not count()), so deletions never cause collisions.
 */
async function nextDocNumber(tx, model, field, prefix) {
  const yearPrefix = `${prefix}-${new Date().getFullYear()}-`;
  // Serialize number allocation per prefix until this transaction ends, so concurrent
  // requests can't read the same "last" number. Released automatically on commit/rollback.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'docnum:' + yearPrefix}))`;
  const last = await tx[model].findFirst({
    where: { [field]: { startsWith: yearPrefix } },
    orderBy: { [field]: 'desc' },
    select: { [field]: true },
  });
  const lastSeq = last ? parseInt(last[field].slice(yearPrefix.length), 10) || 0 : 0;
  return `${yearPrefix}${String(lastSeq + 1).padStart(5, '0')}`;
}

/** Retry a function when two requests race for the same unique document number. */
async function withDocNumberRetry(fn, attempts = 3) {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (err.code === 'P2002' && i < attempts - 1) continue;
      throw err;
    }
  }
}

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/** Clamp pagination params so a single request can't dump an entire table. */
const pageParams = (query, { defaultLimit = 20, maxLimit = 2000 } = {}) => {
  const page = Math.max(parseInt(query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(query.limit, 10) || defaultLimit, 1), maxLimit);
  return { page, limit, skip: (page - 1) * limit };
};

const TX_OPTIONS = { timeout: 20000, maxWait: 10000 };

module.exports = { changeStock, nextDocNumber, withDocNumberRetry, round2, pageParams, httpError, TX_OPTIONS };
