const prisma = require('../config/prisma');

/**
 * Write an audit log entry. Never throws — auditing must not break the request.
 * @param {object} req      Express request (for user, IP, user-agent)
 * @param {string} action   CREATE | UPDATE | DELETE | LOGIN | RECEIVE | ...
 * @param {string} resource products | sales | purchases | users | ...
 * @param {string} [resourceId]
 * @param {object} [data]   { oldData, newData }
 */
async function logAudit(req, action, resource, resourceId = null, { oldData, newData } = {}) {
  try {
    await prisma.auditLog.create({
      data: {
        userId: req.user?.id || null,
        action,
        resource,
        resourceId: resourceId ? String(resourceId) : null,
        oldData: oldData ? JSON.parse(JSON.stringify(oldData)) : undefined,
        newData: newData ? JSON.parse(JSON.stringify(newData)) : undefined,
        ipAddress: (req.headers['x-forwarded-for'] || req.ip || '').toString().split(',')[0].trim() || null,
        userAgent: req.headers['user-agent'] || null,
      },
    });
  } catch (err) {
    console.error('[audit] failed to write log:', err.message);
  }
}

/** Strip secrets before storing a record in the audit log. */
const safeUser = (u) => u && { id: u.id, name: u.name, email: u.email, role: u.role, isActive: u.isActive };

module.exports = { logAudit, safeUser };
