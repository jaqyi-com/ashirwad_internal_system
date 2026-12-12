const express = require('express');
const prisma = require('../config/prisma');
const { asyncHandler } = require('../middleware/error.middleware');
const { optionalUser } = require('../middleware/auth.middleware');

const router = express.Router();

/**
 * GET /api/public/products/:id
 * Public — no authentication required (QR labels).
 * Anyone sees the product description; selling price, GST, stock and shelf location
 * are added only for signed-in staff.
 */
router.get('/products/:id', asyncHandler(async (req, res) => {
  const staff = await optionalUser(req);
  const product = await prisma.product.findUnique({
    where: { id: req.params.id, isActive: true },
    select: {
      id: true,
      name: true,
      partNumber: true,
      description: true,
      specifications: true,
      company: true,
      unit: true,
      barcode: true,
      productImages: true,
      designImages: true,
      category: { select: { name: true } },
      coatingType: { select: { name: true } },
      createdAt: true,
      ...(staff && { price: true, gstPercent: true, currentStock: true, location: true }),
    },
  });

  if (!product) return res.status(404).json({ error: 'Product not found.' });
  res.set('Cache-Control', 'private, no-store');
  res.json(product);
}));

/**
 * GET /api/public/catalog
 * Public product catalogue for the company website.
 * Only products ticked "Show on website" that have a public name. Internal names, part
 * numbers, specifications, design drawings, prices, stock, suppliers and shelf locations
 * are never included.
 */
/** The 3D description without staff notes, or null unless it is marked for the website. */
function publicModel(m) {
  if (!m || typeof m !== 'object' || m.showOnWebsite !== true) return null;
  const { notes, confidence, source, showOnWebsite, ...shape } = m;
  return shape;
}

const publicRef = (id) => `AE-${id.slice(-6).toUpperCase()}`;

router.get('/catalog', asyncHandler(async (req, res) => {
  const rows = await prisma.product.findMany({
    where: { isActive: true, showOnWebsite: true, publicName: { not: null } },
    select: {
      id: true,
      publicName: true,
      publicDescription: true,
      unit: true,
      productImages: true,
      model3d: true,
      updatedAt: true,
      category: { select: { id: true, name: true } },
      coatingType: { select: { name: true } },
    },
    orderBy: { publicName: 'asc' },
  });

  const products = rows
    .filter((p) => p.publicName && p.publicName.trim())
    .map((p) => ({
      id: p.id,
      ref: publicRef(p.id),
      name: p.publicName.trim(),
      description: p.publicDescription || null,
      category: p.category ? { id: p.category.id, name: p.category.name } : null,
      finish: p.coatingType?.name || null,
      unit: p.unit,
      images: (p.productImages || []).filter((u) => typeof u === 'string'),
      // Only when staff ticked it: a customer's own design should not go public by default.
      model3d: publicModel(p.model3d),
      updatedAt: p.updatedAt,
    }));

  const counts = new Map();
  for (const p of products) {
    if (!p.category) continue;
    const c = counts.get(p.category.id) || { ...p.category, count: 0 };
    c.count++;
    counts.set(p.category.id, c);
  }

  // The website caches this itself; CDN may also cache briefly.
  res.set('Cache-Control', 'public, max-age=60, s-maxage=60, stale-while-revalidate=300');
  res.json({
    generatedAt: new Date().toISOString(),
    total: products.length,
    categories: [...counts.values()].sort((a, b) => a.name.localeCompare(b.name)),
    products,
  });
}));

/**
 * GET /api/public/company
 * Contact details for the website footer and contact page. No bank, PAN or UPI details.
 */
router.get('/company', asyncHandler(async (req, res) => {
  const c = await prisma.companyProfile.findUnique({
    where: { id: 'default' },
    select: {
      name: true, addressLine1: true, addressLine2: true, city: true, state: true,
      pincode: true, gstin: true, phone: true, email: true, website: true,
    },
  });
  res.set('Cache-Control', 'public, max-age=300, s-maxage=300, stale-while-revalidate=3600');
  res.json(c || {});
}));

// Public endpoint to view a specific Challan by ID
router.get('/challan/:id', asyncHandler(async (req, res) => {
  const sale = await prisma.sale.findUnique({
    where: { id: req.params.id },
    include: { 
      customer: {
        select: {
          name: true,
          company: true,
          phone: true,
          email: true,
          address: true,
        }
      }, 
      items: { 
        include: { 
          product: {
            select: { name: true, unit: true }
          } 
        } 
      },
    },
  });

  if (!sale || sale.type !== 'CHALLAN') {
    return res.status(404).json({ error: 'Challan not found or invalid type.' });
  }

  // Return safe data without sensitive internal flags
  res.json({
    id: sale.id,
    saleNumber: sale.saleNumber,
    saleDate: sale.saleDate,
    status: sale.status,
    subtotal: sale.subtotal,
    gstAmount: sale.gstAmount,
    totalAmount: sale.totalAmount,
    customer: sale.customer,
    items: sale.items.map(item => ({
      productName: item.product?.name,
      unit: item.product?.unit,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      totalPrice: item.totalPrice
    }))
  });
}));

module.exports = router;
