const jwt = require('jsonwebtoken');
const prisma = require('../config/prisma');

// Who's signed in, remembered briefly per server instance to skip one database trip per request.
const USER_TTL_MS = 30_000;
const users = new Map(); // userId → { at, user }
const findUser = async (id) => {
  const hit = users.get(id);
  if (hit && Date.now() - hit.at < USER_TTL_MS) return hit.user;
  const user = await prisma.user.findUnique({
    where: { id },
    select: { id: true, name: true, email: true, role: true, isActive: true },
  });
  if (users.size > 500) users.clear();
  users.set(id, { at: Date.now(), user });
  return user;
};
const forgetUser = (id) => users.delete(id);

const authenticate = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'No token provided.' });
    }

    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    const user = await findUser(decoded.userId);

    if (!user || !user.isActive) {
      return res.status(401).json({ error: 'User not found or inactive.' });
    }

    req.user = user;
    next();
  } catch (error) {
    next(error);
  }
};

const authorize = (...roles) => (req, res, next) => {
  if (!roles.includes(req.user.role)) {
    return res.status(403).json({ error: 'Insufficient permissions.' });
  }
  next();
};

// For public routes that show extra fields to signed-in staff: returns the user, or null
// for anyone without a valid token (never throws).
const optionalUser = async (req) => {
  try {
    const h = req.headers.authorization;
    if (!h || !h.startsWith('Bearer ')) return null;
    const decoded = jwt.verify(h.split(' ')[1], process.env.JWT_SECRET);
    const user = await findUser(decoded.userId);
    return user && user.isActive ? user : null;
  } catch {
    return null;
  }
};

module.exports = { authenticate, authorize, forgetUser, optionalUser };
