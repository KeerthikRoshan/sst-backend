const ApiError = require('../utils/ApiError');

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Shared non-invasive request metadata extractor for Android / REST clients.
 * Attaches sanitized protocol context without assuming auth token schemas.
 */
const extractClientContext = (req, res, next) => {
  const rawClient = req.get('X-Client');
  const rawSst = req.get('X-SST');
  const rawIdempotencyKey = req.get('Idempotency-Key');

  req.clientContext = {
    clientType: rawClient ? String(rawClient).trim().toLowerCase() : null,
    isAndroidClient: String(rawClient || '').trim().toLowerCase() === 'android',
    hasSstWriteHeader: String(rawSst || '').trim() === '1',
    idempotencyKey: rawIdempotencyKey ? String(rawIdempotencyKey).trim() : null
  };

  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
};

/**
 * Enforce strict no-store cache headers for future authentication/token endpoints.
 */
const noCacheHeaders = (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
};

/**
 * Enforce X-SST: 1 on state-changing API routes once domain endpoints are registered.
 */
const requireSstWriteHeader = (req, _res, next) => {
  if (WRITE_METHODS.has(req.method.toUpperCase()) && !req.clientContext?.hasSstWriteHeader) {
    return next(ApiError.badRequest('Header X-SST: 1 is required on write operations.'));
  }
  return next();
};

module.exports = {
  extractClientContext,
  noCacheHeaders,
  requireSstWriteHeader
};
