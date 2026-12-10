const express = require('express');
const bcrypt = require('bcryptjs');
const prisma = require('../config/prisma');
const { asyncHandler } = require('../middleware/error.middleware');
const { authenticate, authorize, forgetUser } = require('../middleware/auth.middleware');
const { logAudit, safeUser } = require('../utils/audit');

const ROLES = ['ADMIN', 'MANAGER', 'WAREHOUSE_STAFF', 'ACCOUNTANT', 'SALES_STAFF', 'STAFF'];

const router = express.Router();

router.get('/', authenticate, authorize('ADMIN', 'MANAGER'), asyncHandler(async (req, res) => {
  const users = await prisma.user.findMany({
    select: { id: true, name: true, email: true, role: true, isActive: true, lastLogin: true, createdAt: true },
    orderBy: { createdAt: 'desc' },
  });
  res.json(users);
}));

router.put('/:id', authenticate, authorize('ADMIN'), asyncHandler(async (req, res) => {
  const { name, role, isActive, password } = req.body;
  if (role !== undefined && !ROLES.includes(role)) return res.status(400).json({ error: 'Invalid role.' });
  if (req.params.id === req.user.id && (isActive === false || (role && role !== 'ADMIN'))) {
    return res.status(400).json({ error: 'You cannot deactivate or demote your own account.' });
  }
  const before = await prisma.user.findUnique({ where: { id: req.params.id } });
  if (!before) return res.status(404).json({ error: 'User not found.' });
  const data = { name, role, isActive };
  if (password) {
    if (String(password).length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    data.password = await bcrypt.hash(password, 12);
    data.refreshToken = null; // force re-login everywhere after a password change
  }
  forgetUser(req.params.id);
  const user = await prisma.user.update({
    where: { id: req.params.id },
    data,
    select: { id: true, name: true, email: true, role: true, isActive: true },
  });
  logAudit(req, 'UPDATE', 'users', user.id, { oldData: safeUser(before), newData: { ...safeUser(user), passwordChanged: !!password } });
  res.json(user);
}));

router.delete('/:id', authenticate, authorize('ADMIN'), asyncHandler(async (req, res) => {
  if (req.params.id === req.user.id) return res.status(400).json({ error: 'You cannot deactivate your own account.' });
  forgetUser(req.params.id);
  await prisma.user.update({ where: { id: req.params.id }, data: { isActive: false, refreshToken: null } });
  logAudit(req, 'DELETE', 'users', req.params.id);
  res.json({ message: 'User deactivated.' });
}));

// GET /api/users/me
router.get('/me', authenticate, asyncHandler(async (req, res) => {
  res.json(req.user);
}));

module.exports = router;
