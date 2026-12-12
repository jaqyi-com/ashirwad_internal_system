const express = require('express');
const multer  = require('multer');
const prisma  = require('../config/prisma');
const { Prisma } = require('@prisma/client');
const { asyncHandler } = require('../middleware/error.middleware');
const { authenticate, authorize } = require('../middleware/auth.middleware');
const { pageParams } = require('../utils/stock');
const { logAudit } = require('../utils/audit');
const { MAX_IMAGE_BYTES, saveImage, resolveImageList, pruneImages } = require('../utils/productImages');
const { normalizeModel } = require('../utils/partModel');
const { suggestModel } = require('../services/partModel.service');

const router = express.Router();

// Image-only upload middleware (used only on the images sub-route)
const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_BYTES }, // 5 MB per file
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/')) cb(null, true);
    else cb(new Error('Only image files allowed'), false);
  },
}).fields([
  { name: 'productImages', maxCount: 10 },
  { name: 'designImages',  maxCount: 10 },
]);

const parseIndexArray = (val) => {
  if (!val) return [];
  try {
    const p = typeof val === 'string' ? JSON.parse(val) : val;
    return Array.isArray(p) ? p.filter(x => Number.isInteger(x)) : [];
  } catch { return []; }
};

// ─── GET /api/products/images/:imageId[?w=96|320|800]  (public: <img> tags and the QR page can't send a token) ─
// ?w= returns a small WebP version for thumbnails. Responses are cached by browsers and by
// Vercel's CDN for a year (image ids are random and never change), so each size is
// read from the database only once.
const THUMB_WIDTHS = new Set([96, 160, 320, 480, 800]);
let sharp = null;
try { sharp = require('sharp'); } catch { /* resizing unavailable: originals are served */ }

router.get('/images/:imageId', asyncHandler(async (req, res) => {
  const img = await prisma.productImage.findUnique({
    where: { id: req.params.imageId },
    select: { data: true, mimeType: true, size: true },
  });
  if (!img) return res.status(404).json({ error: 'Image not found.' });

  let body = Buffer.from(img.data);
  let type = img.mimeType;
  const w = parseInt(req.query.w, 10);
  if (sharp && THUMB_WIDTHS.has(w)) {
    try {
      body = await sharp(body).rotate().resize({ width: w, height: w, fit: 'inside', withoutEnlargement: true }).webp({ quality: 78 }).toBuffer();
      type = 'image/webp';
    } catch { /* unreadable by sharp (e.g. HEIC): fall back to the original */ }
  }
  res.set({
    'Content-Type': type,
    'Content-Length': body.length,
    'Cache-Control': 'public, max-age=31536000, s-maxage=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}));

// ─── GET /api/products ─────────────────────
router.get('/', authenticate, asyncHandler(async (req, res) => {
  const { search, categoryId, supplierId } = req.query;
  const { page, limit, skip } = pageParams(req.query);

  const where = { isActive: true };
  if (search) {
    where.OR = [
      { name:       { contains: search, mode: 'insensitive' } },
      { partNumber: { contains: search, mode: 'insensitive' } },
      { company:    { contains: search, mode: 'insensitive' } },
    ];
  }
  if (categoryId) where.categoryId = categoryId;
  if (supplierId) where.supplierId = supplierId;

  const [products, total] = await Promise.all([
    prisma.product.findMany({
      where,
      include: { category: true, supplier: true, coatingType: true },
      orderBy: { name: 'asc' },
      skip, take: limit,
    }),
    prisma.product.count({ where }),
  ]);

  res.json({ products, total, page, totalPages: Math.ceil(total / limit) });
}));

// ─── GET /api/products/low-stock ───────────
router.get('/low-stock', authenticate, asyncHandler(async (req, res) => {
  const products = await prisma.$queryRaw`
    SELECT p.*, c.name as category_name, s.name as supplier_name
    FROM products p
    LEFT JOIN categories c ON p."categoryId" = c.id
    LEFT JOIN suppliers s ON p."supplierId" = s.id
    WHERE p."currentStock" <= p."minStock" AND p."isActive" = true
    ORDER BY p."currentStock" ASC LIMIT 50
  `;
  res.json(products);
}));

// ─── GET /api/products/:id ──────────────────
router.get('/:id', authenticate, asyncHandler(async (req, res) => {
  const product = await prisma.product.findUnique({
    where: { id: req.params.id },
    include: {
      category: true, supplier: true, coatingType: true,
      inventoryTransactions: { orderBy: { createdAt: 'desc' }, take: 10 },
    },
  });
  if (!product) return res.status(404).json({ error: 'Product not found.' });
  res.json(product);
}));

// ─── POST /api/products  (create — JSON body) ─
// Website publishing fields. A product can only go public under a public name, because
// internal names often carry customer names and their part numbers.
const websiteFields = (body, existing = {}) => {
  const out = {};
  if (body.publicName !== undefined) out.publicName = String(body.publicName || '').trim().slice(0, 200) || null;
  if (body.publicDescription !== undefined) out.publicDescription = String(body.publicDescription || '').trim().slice(0, 4000) || null;
  if (body.showOnWebsite !== undefined) out.showOnWebsite = body.showOnWebsite === true || body.showOnWebsite === 'true';
  const show = out.showOnWebsite ?? existing.showOnWebsite ?? false;
  const name = out.publicName !== undefined ? out.publicName : existing.publicName;
  if (show && !name) {
    const err = new Error('Add a public name before showing this product on the website.');
    err.status = 400;
    throw err;
  }
  return out;
};

router.post('/', authenticate, asyncHandler(async (req, res) => {
  let web;
  try { web = websiteFields(req.body); } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  const {
    name, partNumber, description, specifications,
    categoryId, company, supplierId, location,
    price, purchasePrice, gstPercent,
    currentStock, minStock, unit, coatingTypeId, barcode, hsnCode,
    productImages, designImages,
  } = req.body;

  if (!name?.trim()) return res.status(400).json({ error: 'Product name is required.' });

  // One transaction, so a rejected image doesn't leave a half-made product behind.
  // Images sent inline (the mobile app sends data URIs) are stored in product_images.
  const product = await prisma.$transaction(async (tx) => {
    const created = await tx.product.create({
      data: {
        name:          name.trim(),
        partNumber:    partNumber    || null,
        description:   description   || null,
        specifications: specifications || null,
        categoryId:    categoryId    || null,
        company:       company       || null,
        supplierId:    supplierId    || null,
        location:      location      || null,
        price:         parseFloat(price)         || 0,
        purchasePrice: parseFloat(purchasePrice) || 0,
        gstPercent:    parseFloat(gstPercent)    || 18,
        minStock:      Math.max(0, parseInt(minStock) || 0),
        currentStock:  parseInt(currentStock)   || 0,
        unit:          unit || 'pcs',
        coatingTypeId: coatingTypeId || null,
        barcode:       barcode       || null,
        hsnCode:       hsnCode       || null,
        ...web,
      },
    });
    return tx.product.update({
      where: { id: created.id },
      data: {
        productImages: await resolveImageList(tx, created.id, 'product', productImages),
        designImages:  await resolveImageList(tx, created.id, 'design', designImages),
      },
      include: { category: true, supplier: true, coatingType: true },
    });
  }, { timeout: 30000 });

  if (parseInt(currentStock) > 0) {
    await prisma.inventoryTransaction.create({
      data: {
        productId: product.id, transactionType: 'OPENING_STOCK',
        quantity: parseInt(currentStock), previousStock: 0,
        newStock: parseInt(currentStock),
        notes: 'Opening stock on product creation',
        createdById: req.user.id,
      },
    });
  }

  logAudit(req, 'CREATE', 'products', product.id, { newData: { name: product.name, price: product.price, currentStock: product.currentStock } });
  res.status(201).json(product);
}));

// ─── POST /api/products/:id/images  (upload images — multipart) ─
router.post('/:id/images', authenticate, imageUpload, asyncHandler(async (req, res) => {
  const existing = await prisma.product.findUnique({ where: { id: req.params.id } });
  if (!existing) return res.status(404).json({ error: 'Product not found.' });

  // Indices to remove from existing arrays
  const removePIdx = parseIndexArray(req.body.removeProductImageIndices);
  const removeDIdx = parseIndexArray(req.body.removeDesignImageIndices);

  const keptProduct = (existing.productImages || []).filter((_, i) => !removePIdx.includes(i));
  const keptDesign  = (existing.designImages  || []).filter((_, i) => !removeDIdx.includes(i));

  const product = await prisma.$transaction(async (tx) => {
    const save = (files, kind) => Promise.all((files || []).map((f) => saveImage(tx, existing.id, kind, f.buffer, f.mimetype)));
    const productImages = [...keptProduct, ...(await save(req.files?.productImages, 'product'))];
    const designImages  = [...keptDesign,  ...(await save(req.files?.designImages, 'design'))];
    await pruneImages(tx, existing.id, productImages, designImages);
    return tx.product.update({
      where: { id: existing.id },
      data: { productImages, designImages },
      include: { category: true, supplier: true, coatingType: true },
    });
  }, { timeout: 30000 });

  res.json(product);
}));

// ─── POST /api/products/:id/model3d/suggest  (AI reads photos + drawings; nothing is saved) ─
router.post('/:id/model3d/suggest', authenticate, asyncHandler(async (req, res) => {
  res.json(await suggestModel(req.params.id));
}));

// ─── PUT /api/products/:id/model3d  (save the checked 3D model; body null removes it) ─
router.put('/:id/model3d', authenticate, asyncHandler(async (req, res) => {
  const existing = await prisma.product.findUnique({ where: { id: req.params.id }, select: { id: true } });
  if (!existing) return res.status(404).json({ error: 'Product not found.' });
  const body = req.body?.model3d;
  const model3d = body === null ? null : normalizeModel(body);
  const product = await prisma.product.update({ where: { id: existing.id }, data: { model3d: model3d ?? Prisma.DbNull }, select: { id: true, model3d: true } });
  logAudit(req, 'UPDATE', 'products', existing.id, { newData: { model3d: model3d ? 'saved' : 'removed' } });
  res.json(product);
}));

// ─── PUT /api/products/:id  (update metadata — JSON body) ─
router.put('/:id', authenticate, asyncHandler(async (req, res) => {
  const existing = await prisma.product.findUnique({ where: { id: req.params.id } });
  if (!existing) return res.status(404).json({ error: 'Product not found.' });
  let web;
  try { web = websiteFields(req.body, existing); } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }

  const {
    name, partNumber, description, specifications,
    categoryId, company, supplierId, location,
    price, purchasePrice, gstPercent,
    currentStock, minStock,
    unit, coatingTypeId, barcode, hsnCode,
    productImages, designImages,
  } = req.body;

  const product = await prisma.$transaction(async (tx) => {
    const images = {};
    if (productImages !== undefined) images.productImages = await resolveImageList(tx, existing.id, 'product', productImages);
    if (designImages  !== undefined) images.designImages  = await resolveImageList(tx, existing.id, 'design', designImages);
    if (productImages !== undefined || designImages !== undefined) {
      await pruneImages(tx, existing.id, images.productImages ?? existing.productImages, images.designImages ?? existing.designImages);
    }
    return tx.product.update({
      where: { id: req.params.id },
      data: {
        ...images,
        name:          name?.trim()    || existing.name,
        partNumber:    partNumber    !== undefined ? partNumber    || null : existing.partNumber,
        description:   description   !== undefined ? description   : existing.description,
        specifications: specifications !== undefined ? specifications : existing.specifications,
        categoryId:    categoryId    !== undefined ? categoryId    || null : existing.categoryId,
        company:       company       !== undefined ? company       : existing.company,
        supplierId:    supplierId    !== undefined ? supplierId    || null : existing.supplierId,
        location:      location      !== undefined ? location      : existing.location,
        price:         price         !== undefined ? parseFloat(price)         : existing.price,
        purchasePrice: purchasePrice !== undefined ? parseFloat(purchasePrice) : existing.purchasePrice,
        gstPercent:    gstPercent    !== undefined ? parseFloat(gstPercent)    : existing.gstPercent,
        unit:          unit          || existing.unit,
        coatingTypeId: coatingTypeId !== undefined ? coatingTypeId || null : existing.coatingTypeId,
        barcode:       barcode       !== undefined ? barcode       : existing.barcode,
        hsnCode:       hsnCode       !== undefined ? hsnCode       : existing.hsnCode,
        ...web,
        ...(currentStock !== undefined && { currentStock: parseInt(currentStock) }),
        ...(minStock !== undefined && minStock !== '' && Number.isFinite(parseInt(minStock)) && { minStock: Math.max(0, parseInt(minStock)) }),
      },
      include: { category: true, supplier: true, coatingType: true },
    });
  }, { timeout: 30000 });

  // Record adjustment transaction if stock changed
  if (currentStock !== undefined && parseInt(currentStock) !== existing.currentStock) {
    const newQty = parseInt(currentStock);
    const diff   = newQty - existing.currentStock;
    await prisma.inventoryTransaction.create({
      data: {
        productId:       req.params.id,
        transactionType: diff > 0 ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT',
        quantity:        Math.abs(diff),
        previousStock:   existing.currentStock,
        newStock:        newQty,
        notes:           'Manual stock edit',
        createdById:     req.user.id,
      },
    });
  }

  logAudit(req, 'UPDATE', 'products', product.id, {
    oldData: { name: existing.name, price: existing.price, purchasePrice: existing.purchasePrice, gstPercent: existing.gstPercent, currentStock: existing.currentStock },
    newData: { name: product.name, price: product.price, purchasePrice: product.purchasePrice, gstPercent: product.gstPercent, currentStock: product.currentStock },
  });

  res.json(product);
}));

// ─── DELETE /api/products/:id ───────────────
router.delete('/:id', authenticate, authorize('ADMIN', 'MANAGER'), asyncHandler(async (req, res) => {
  await prisma.product.update({ where: { id: req.params.id }, data: { isActive: false } });
  logAudit(req, 'DELETE', 'products', req.params.id);
  res.json({ message: 'Product deleted.' });
}));

module.exports = router;
