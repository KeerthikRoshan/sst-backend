const { rateLimit } = require('express-rate-limit');
const { pool } = require('../config/database');
const authModel = require('../models/authModel');
const securityWorkflowModel = require('../models/securityWorkflowModel');
const { sha256Hex } = require('../utils/securityCrypto');
const ApiError = require('../utils/ApiError');
const { sendError } = require('../utils/response');

/**
 * Verify Bearer opaque access credential against persisted server sessions & UTC expiry.
 * Never trusts client-provided role, permission, branch, farm, or user headers/params.
 */
const authenticate = async (req, _res, next) => {
  try {
    const authHeader = req.get('Authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw ApiError.unauthorized('Bearer access credential is required.');
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      throw ApiError.unauthorized('Bearer access credential is empty.');
    }

    const tokenHash = sha256Hex(token);
    const session = await authModel.findSessionByAccessHash(pool, tokenHash);
    if (!session || session.revoked_at_utc !== null || !session.is_access_valid) {
      throw ApiError.unauthorized('Session is invalid, expired, or revoked.');
    }

    const userContext = await authModel.loadUserAccessContext(pool, session.user_id);
    if (!userContext || userContext.status !== 'ACTIVE' || userContext.role.status !== 'ACTIVE') {
      throw ApiError.unauthorized('Account or role is inactive.');
    }

    const sessionAccountType = session.account_type || null;
    if (sessionAccountType === 'ADMIN') {
      if (userContext.role.code !== 'SUPER_ADMIN' || !userContext.role.isWildcardAdmin) {
        throw ApiError.unauthorized('Session role mismatch; re-authentication required.');
      }
    } else if (sessionAccountType === 'FARMER') {
      if (
        userContext.role.code !== 'FARMER' ||
        userContext.role.isWildcardAdmin ||
        userContext.assignedFarmIds.length === 0 ||
        userContext.assignedBranchIds.length === 0
      ) {
        throw ApiError.forbidden('Farmer account requires active farm and branch assignments.');
      }
    } else if (
      userContext.role.code === 'FARMER' &&
      (userContext.assignedFarmIds.length === 0 || userContext.assignedBranchIds.length === 0)
    ) {
      throw ApiError.forbidden('Farmer account requires active farm and branch assignments.');
    }

    if (userContext.mustChangePassword) {
      throw ApiError.forbidden('Password change is required before accessing protected resources.');
    }

    await authModel.touchSessionLastSeen(pool, session.id);

    req.auth = {
      sessionId: session.id,
      tokenFamilyId: session.token_family_id,
      accountType: sessionAccountType,
      user: userContext
    };
    return next();
  } catch (err) {
    return next(err);
  }
};

/**
 * Require an active SUPER_ADMIN wildcard administrator account (never satisfied by Farmer/Staff roles).
 */
const requireAdminAccount = (req, _res, next) => {
  const user = req.auth?.user;
  if (!user) {
    return next(ApiError.unauthorized('Authentication required.'));
  }
  if (user.role.code !== 'SUPER_ADMIN' || !user.role.isWildcardAdmin) {
    return next(ApiError.forbidden('Administrator access required.'));
  }
  if (req.auth?.accountType && req.auth.accountType !== 'ADMIN') {
    return next(ApiError.forbidden('Administrator session required.'));
  }
  return next();
};

/**
 * Check permission key against trusted server role permissions (unless wildcard admin).
 */
const requirePermission = (permissionKey) => (req, _res, next) => {
  const user = req.auth?.user;
  if (!user) {
    return next(ApiError.unauthorized('Authentication required.'));
  }
  if (user.role.isWildcardAdmin) {
    return next();
  }
  if (!user.permissions.includes(permissionKey)) {
    return next(ApiError.forbidden(`Missing required permission: ${permissionKey}`));
  }
  return next();
};

/**
 * Check whether user holds any one of the permitted permissions (or wildcard admin).
 */
const requireAnyPermission = (permissionKeys = []) => (req, _res, next) => {
  const user = req.auth?.user;
  if (!user) {
    return next(ApiError.unauthorized('Authentication required.'));
  }
  if (user.role.isWildcardAdmin) {
    return next();
  }
  const allowed = permissionKeys.some((key) => user.permissions.includes(key));
  if (!allowed) {
    return next(ApiError.forbidden(`Missing required permission: ${permissionKeys.join(' or ')}`));
  }
  return next();
};

/**
 * Enforce branch-level isolation independently of client-supplied claims.
 */
const requireBranchScope = (paramKey = 'branchId') => async (req, _res, next) => {
  try {
    const user = req.auth?.user;
    if (!user) {
      throw ApiError.unauthorized('Authentication required.');
    }

    const branchId = req.params?.[paramKey] || req.query?.[paramKey] || req.body?.[paramKey];
    if (!branchId) {
      throw ApiError.badRequest(`Missing branch identifier (${paramKey}).`);
    }

    const branch = await authModel.getBranchById(pool, branchId);
    if (!branch || branch.status !== 'ACTIVE') {
      if (user.role.scopeMode === 'ORGANIZATION') {
        throw ApiError.notFound('Branch not found or inactive.');
      }
      throw ApiError.forbidden('Access denied outside your assigned branch scope.');
    }

    if (user.role.isWildcardAdmin || user.role.scopeMode === 'ORGANIZATION') {
      req.scopedBranch = branch;
      return next();
    }

    if (user.role.scopeMode !== 'BRANCH' || !user.assignedBranchIds.includes(branch.id)) {
      throw ApiError.forbidden('Access denied outside your assigned branch scope.');
    }

    req.scopedBranch = branch;
    return next();
  } catch (err) {
    return next(err);
  }
};

/**
 * Enforce assigned-farm or branch-level farm isolation using server DB assignments.
 */
const requireFarmScope = (paramKey = 'farmId') => async (req, _res, next) => {
  try {
    const user = req.auth?.user;
    if (!user) {
      throw ApiError.unauthorized('Authentication required.');
    }

    const farmId = req.params?.[paramKey] || req.query?.[paramKey] || req.body?.[paramKey];
    if (!farmId) {
      throw ApiError.badRequest(`Missing farm identifier (${paramKey}).`);
    }

    const farm = await authModel.getFarmById(pool, farmId);
    if (!farm || farm.status !== 'ACTIVE') {
      if (user.role.scopeMode === 'ORGANIZATION') {
        throw ApiError.notFound('Farm not found or inactive.');
      }
      throw ApiError.forbidden('Access denied outside your assigned farm scope.');
    }

    if (user.role.isWildcardAdmin || user.role.scopeMode === 'ORGANIZATION') {
      req.scopedFarm = farm;
      return next();
    }

    if (user.role.scopeMode === 'BRANCH') {
      if (!user.assignedBranchIds.includes(farm.branch_id)) {
        throw ApiError.forbidden('Access denied outside your branch farm scope.');
      }
      req.scopedFarm = farm;
      return next();
    }

    if (!user.assignedFarmIds.includes(farm.id)) {
      throw ApiError.forbidden('Access denied outside your assigned farm scope.');
    }

    req.scopedFarm = farm;
    return next();
  } catch (err) {
    return next(err);
  }
};

/**
 * Require an active (<= 15 min) protected administrator visit for the requested pageKey.
 */
const requireActiveAdminVisit = (expectedPageKey = null) => async (req, _res, next) => {
  try {
    const user = req.auth?.user;
    if (!user) {
      throw ApiError.unauthorized('Authentication required.');
    }

    const visitId = req.get('X-Admin-Visit-Id') || req.params?.visitId || null;
    const visit = await securityWorkflowModel.getActiveAdminVisitForUser(pool, user.id, visitId);
    if (!visit) {
      throw ApiError.forbidden('Active protected administrator visit is required or has expired.');
    }

    if (expectedPageKey && visit.page_key !== expectedPageKey) {
      throw ApiError.forbidden('Administrator visit is not valid for this protected page.');
    }

    req.adminVisit = visit;
    return next();
  } catch (err) {
    return next(err);
  }
};

/**
 * Auth rate limiters use express-rate-limit's default in-memory store.
 * Note: In-memory counters are single-process only and reset on backend restart.
 * Configure a shared distributed store (e.g., DB/Redis-backed store) before
 * multi-process or clustered production deployment.
 */
const createAuthRateLimiter = ({ maxEnvKey, defaultMax, message }) =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    max: () => {
      const configured = parseInt(process.env[maxEnvKey] || '', 10);
      if (Number.isInteger(configured) && configured > 0) return configured;
      return process.env.NODE_ENV === 'test' ? 500 : defaultMax;
    },
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) => sendError(res, message, 429)
  });

const loginRateLimiter = createAuthRateLimiter({
  maxEnvKey: 'AUTH_LOGIN_RATE_LIMIT_MAX',
  defaultMax: 25,
  message: 'Too many authentication attempts. Please try again later.'
});

const recoveryRateLimiter = createAuthRateLimiter({
  maxEnvKey: 'AUTH_RECOVERY_RATE_LIMIT_MAX',
  defaultMax: 15,
  message: 'Too many recovery attempts. Please try again later.'
});

module.exports = {
  authenticate,
  requireAdminAccount,
  requirePermission,
  requireAnyPermission,
  requireBranchScope,
  requireFarmScope,
  requireActiveAdminVisit,
  loginRateLimiter,
  recoveryRateLimiter
};
