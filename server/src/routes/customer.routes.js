const express = require('express');
const prisma = require('../config/prisma');
const { asyncHandler } = require('../middleware/error.middleware');
const { authenticate, authorize } = require('../middleware/auth.middleware');
const { logAudit } = require('../utils/audit');
const { httpError } = require('../utils/stock');
const { gstinProblem, normGstin, stateOfGstin, stateName, STATES } = require('../utils/gst');

const TEXT_FIELDS = ['name', 'company', 'phone', 'email', 'address', 'city', 'state', 'pincode', 'gstNumber', 'panNumber', 'shippingAddress', 'contactPerson', 'paymentTerms', 'notes'];

/** Only known fields; GSTIN checked and its state filled in. */
function customerData(body, partial = false) {
  const data = {};
  for (const k of TEXT_FIELDS) {
    if (body[k] === undefined) continue;
    const v = typeof body[k] === 'string' ? body[k].trim().slice(0, ['address', 'shippingAddress', 'notes'].includes(k) ? 1000 : 120) : null;
    data[k] = v || null;
  }
  if (!partial && !data.name) throw httpError(400, 'Customer name is required.');
  if (partial && body.name !== undefined && !data.name) throw httpError(400, 'Customer name is required.');
  if (data.gstNumber) {
    data.gstNumber = normGstin(data.gstNumber);
    const problem = gstinProblem(data.gstNumber);
    if (problem) throw httpError(400, problem);
    if (!data.panNumber) data.panNumber = data.gstNumber.slice(2, 12); // PAN is inside the GSTIN
  }
  if (data.panNumber) data.panNumber = data.panNumber.toUpperCase();
  for (const k of ['stateCode', 'shippingStateCode']) {
    if (body[k] === undefined) continue;
    if (body[k] && !STATES[body[k]]) throw httpError(400, 'Unknown state.');
    data[k] = body[k] || null;
  }
  // The GSTIN decides the state; keep the state name in step with the code.
  const fromGstin = data.gstNumber && stateOfGstin(data.gstNumber);
  if (fromGstin) data.stateCode = fromGstin;
  if (data.stateCode) data.state = stateName(data.stateCode);
  if (body.creditLimit !== undefined) data.creditLimit = Math.max(0, parseFloat(body.creditLimit) || 0);
  return data;
}

const router = express.Router();

router.get('/', authenticate, asyncHandler(async (req, res) => {
  const { search } = req.query;
  const where = { isActive: true };
  if (search) {
    where.OR = [
      { name: { contains: search, mode: 'insensitive' } },
      { company: { contains: search, mode: 'insensitive' } },
      { email: { contains: search, mode: 'insensitive' } },
      { phone: { contains: search, mode: 'insensitive' } },
      { gstNumber: { contains: search, mode: 'insensitive' } },
    ];
  }
  const customers = await prisma.customer.findMany({
    where,
    include: { _count: { select: { sales: true, invoices: true } } },
    orderBy: { name: 'asc' },
  });
  res.json(customers);
}));

router.post('/', authenticate, asyncHandler(async (req, res) => {
  const customer = await prisma.customer.create({ data: customerData(req.body) });
  logAudit(req, 'CREATE', 'customers', customer.id, { newData: { name: customer.name, gstNumber: customer.gstNumber } });
  res.status(201).json(customer);
}));

router.put('/:id', authenticate, asyncHandler(async (req, res) => {
  const customer = await prisma.customer.update({ where: { id: req.params.id }, data: customerData(req.body, true) });
  res.json(customer);
}));

router.delete('/:id', authenticate, authorize('ADMIN', 'MANAGER'), asyncHandler(async (req, res) => {
  logAudit(req, 'DELETE', 'customers', req.params.id);
  await prisma.customer.update({ where: { id: req.params.id }, data: { isActive: false } });
  res.json({ message: 'Customer deleted.' });
}));

module.exports = router;
