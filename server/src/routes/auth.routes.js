const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const prisma = require('../config/prisma');
const { asyncHandler } = require('../middleware/error.middleware');
const { authenticate, authorize } = require('../middleware/auth.middleware');
const { logAudit } = require('../utils/audit');

const ROLES = ['ADMIN', 'MANAGER', 'WAREHOUSE_STAFF', 'ACCOUNTANT', 'SALES_STAFF', 'STAFF'];

// Simple in-memory login throttle: 10 failed attempts per IP+email per 15 minutes.
// (Per serverless instance — a basic brute-force brake, not a hard guarantee.)
const failedLogins = new Map();
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILS = 10;
const loginKey = (req, email) =>
  `${(req.headers['x-forwarded-for'] || req.ip || '').toString().split(',')[0].trim()}|${email}`;
const isLocked = (key) => {
  const entry = failedLogins.get(key);
  if (!entry) return false;
  if (Date.now() - entry.first > LOGIN_WINDOW_MS) { failedLogins.delete(key); return false; }
  return entry.count >= LOGIN_MAX_FAILS;
};
const recordFail = (key) => {
  const entry = failedLogins.get(key);
  if (!entry || Date.now() - entry.first > LOGIN_WINDOW_MS) failedLogins.set(key, { count: 1, first: Date.now() });
  else entry.count += 1;
};

const router = express.Router();

// Stay signed in until you sign out: tokens last a year and are renewed whenever the
// web or the app opens, so an active user is never logged out. Every request still checks
// the user is active, so deactivating a user (Users page) cuts them off straight away.
const ACCESS_TTL = process.env.JWT_ACCESS_TTL || '365d';
const REFRESH_TTL = process.env.JWT_REFRESH_TTL || '365d';

const generateTokens = (userId) => {
  const accessToken = jwt.sign({ userId }, process.env.JWT_SECRET, { expiresIn: ACCESS_TTL });
  const refreshToken = jwt.sign({ userId }, process.env.JWT_REFRESH_SECRET, { expiresIn: REFRESH_TTL });
  return { accessToken, refreshToken };
};

// POST /api/auth/login
router.post('/login', asyncHandler(async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ error: 'Email and password required.' });

  const key = loginKey(req, String(email).toLowerCase());
  if (isLocked(key)) {
    return res.status(429).json({ error: 'Too many failed login attempts. Please try again in 15 minutes.' });
  }

  const user = await prisma.user.findUnique({ where: { email: String(email).toLowerCase() } });
  if (!user || !user.isActive) { recordFail(key); return res.status(401).json({ error: 'Invalid credentials.' }); }

  const valid = await bcrypt.compare(password, user.password);
  if (!valid) { recordFail(key); return res.status(401).json({ error: 'Invalid credentials.' }); }
  failedLogins.delete(key);

  const { accessToken, refreshToken } = generateTokens(user.id);
  await prisma.user.update({ where: { id: user.id }, data: { refreshToken, lastLogin: new Date() } });
  logAudit({ headers: req.headers, ip: req.ip, user }, 'LOGIN', 'auth', user.id);

  res.json({
    accessToken,
    refreshToken,
    user: { id: user.id, name: user.name, email: user.email, role: user.role },
  });
}));

// POST /api/auth/refresh
router.post('/refresh', asyncHandler(async (req, res) => {
  const { refreshToken } = req.body;
  if (!refreshToken) return res.status(401).json({ error: 'Refresh token required.' });

  let decoded;
  try { decoded = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET); }
  catch { return res.status(401).json({ error: 'Session expired. Please sign in again.' }); }
  const user = await prisma.user.findUnique({ where: { id: decoded.userId }, select: { id: true, isActive: true } });

  // Each device keeps its own session (phone and web together), so the token isn't
  // compared with a single stored one; a deactivated user can't renew.
  if (!user || !user.isActive) {
    return res.status(401).json({ error: 'Invalid refresh token.' });
  }

  const tokens = generateTokens(user.id);
  await prisma.user.update({ where: { id: user.id }, data: { refreshToken: tokens.refreshToken } });

  res.json(tokens);
}));

// POST /api/auth/logout
router.post('/logout', asyncHandler(async (req, res) => {
  const { refreshToken } = req.body;
  if (refreshToken) {
    try {
      const decoded = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET);
      await prisma.user.update({ where: { id: decoded.userId }, data: { refreshToken: null } });
    } catch (_) {}
  }
  res.json({ message: 'Logged out successfully.' });
}));

// POST /api/auth/register (admin only for creating users)
router.post('/register', authenticate, authorize('ADMIN'), asyncHandler(async (req, res) => {
  const { name, email, password, role } = req.body;
  if (!name || !email || !password) return res.status(400).json({ error: 'All fields required.' });
  if (role && !ROLES.includes(role)) return res.status(400).json({ error: 'Invalid role.' });
  if (String(password).length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters.' });

  const hashed = await bcrypt.hash(password, 12);
  const user = await prisma.user.create({
    data: { name, email: email.toLowerCase(), password: hashed, role: role || 'STAFF' },
    select: { id: true, name: true, email: true, role: true },
  });

  logAudit(req, 'CREATE', 'users', user.id, { newData: user });
  res.status(201).json({ user });
}));

module.exports = router;
