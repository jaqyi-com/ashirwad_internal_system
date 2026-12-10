// /api/company — the seller details printed on invoices (one record).
const express = require('express');
const prisma = require('../config/prisma');
const { asyncHandler } = require('../middleware/error.middleware');
const { authenticate, authorize } = require('../middleware/auth.middleware');
const { logAudit } = require('../utils/audit');
const { httpError } = require('../utils/stock');
const { gstinProblem, normGstin, stateOfGstin, stateName, STATES } = require('../utils/gst');

const router = express.Router();

const FIELDS = {
  name: 120, addressLine1: 200, addressLine2: 200, city: 80, pincode: 10, gstin: 15, pan: 10, phone: 60, email: 120,
  website: 120, bankName: 80, bankAccountNo: 40, bankIfsc: 11, bankBranch: 80, upiId: 80, invoicePrefix: 6,
  invoiceTerms: 2000, declaration: 1000, signatory: 120,
};

const getProfile = () => prisma.companyProfile.upsert({ where: { id: 'default' }, update: {}, create: { id: 'default' } });

router.get('/', authenticate, asyncHandler(async (req, res) => {
  res.json({ ...(await getProfile()), states: STATES });
}));

router.put('/', authenticate, authorize('ADMIN', 'MANAGER'), asyncHandler(async (req, res) => {
  const data = {};
  for (const [k, max] of Object.entries(FIELDS)) {
    if (req.body[k] === undefined) continue;
    const v = typeof req.body[k] === 'string' ? req.body[k].trim().slice(0, max) : '';
    data[k] = v || null;
  }
  if (data.name === null) throw httpError(400, 'Company name is required.');
  if (data.invoicePrefix === null) data.invoicePrefix = 'INV';
  if (data.invoicePrefix && !/^[A-Za-z0-9/-]{1,6}$/.test(data.invoicePrefix)) {
    throw httpError(400, 'Invoice prefix: up to 6 letters or numbers (/ and - allowed).');
  }
  if (data.gstin) {
    data.gstin = normGstin(data.gstin);
    const problem = gstinProblem(data.gstin);
    if (problem) throw httpError(400, problem);
    data.pan = data.pan || data.gstin.slice(2, 12);
  }
  if (data.bankIfsc) data.bankIfsc = data.bankIfsc.toUpperCase();
  if (data.pan) data.pan = data.pan.toUpperCase();
  if (req.body.stateCode !== undefined) {
    if (req.body.stateCode && !STATES[req.body.stateCode]) throw httpError(400, 'Unknown state.');
    data.stateCode = req.body.stateCode || null;
  }
  const fromGstin = data.gstin && stateOfGstin(data.gstin);
  if (fromGstin) data.stateCode = fromGstin;
  if (data.stateCode !== undefined) data.state = data.stateCode ? stateName(data.stateCode) : null;

  const before = await getProfile();
  const profile = await prisma.companyProfile.update({ where: { id: 'default' }, data });
  logAudit(req, 'UPDATE', 'company_profile', 'default', {
    oldData: { name: before.name, gstin: before.gstin, stateCode: before.stateCode },
    newData: { name: profile.name, gstin: profile.gstin, stateCode: profile.stateCode },
  });
  res.json({ ...profile, states: STATES });
}));

module.exports = router;
module.exports.getProfile = getProfile;
