const ApiError = require('../utils/ApiError');
const { sendError } = require('../utils/response');

/**
 * 404 Not Found handler for undefined routes
 */
const notFoundHandler = (req, res, next) => {
  next(ApiError.notFound(`Route not found: ${req.method} ${req.originalUrl}`));
};

/**
 * Global centralized error middleware translating MySQL/MariaDB and validation errors
 * into clean client responses without exposing SQL internals or credentials.
 */
const errorHandler = (err, req, res, _next) => {
  let statusCode = err.statusCode || 500;
  let message = err.message || 'Internal Server Error';
  const errors = err.details || null;

  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    statusCode = 400;
    message = 'Invalid JSON payload received.';
  }

  if (err.code) {
    if (err.code === 'ER_DUP_ENTRY') {
      statusCode = 409;
      message = 'Duplicate entry. A record with this identifier already exists.';
    } else if (err.code === 'ER_LOCK_WAIT_TIMEOUT' || err.code === 'ER_LOCK_DEADLOCK') {
      statusCode = 409;
      message = 'Concurrent transaction conflict. Please review latest state and retry.';
    } else if (
      err.code === 'ER_NO_REFERENCED_ROW_2' ||
      err.code === 'ER_ROW_IS_REFERENCED_2' ||
      err.code === 'ER_CONSTRAINT_FAILED' ||
      err.code === 'ER_DATA_TOO_LONG' ||
      err.code === 'ER_WARN_DATA_OUT_OF_RANGE'
    ) {
      statusCode = 400;
      message = 'Database integrity or boundary constraint violation.';
    } else if (
      err.code === 'ECONNREFUSED' ||
      err.code === 'PROTOCOL_CONNECTION_LOST' ||
      err.code === 'ETIMEDOUT'
    ) {
      statusCode = 503;
      message = 'Database service unavailable. Please try again later.';
    }
  }

  if (err.name === 'JsonWebTokenError') {
    statusCode = 401;
    message = 'Invalid access token.';
  } else if (err.name === 'TokenExpiredError') {
    statusCode = 401;
    message = 'Access token has expired.';
  }

  if (statusCode >= 500) {
    console.error(`[Error] ${req.method} ${req.originalUrl}:`, err.code || err.message);
  }

  return sendError(res, message, statusCode, errors);
};

module.exports = {
  notFoundHandler,
  errorHandler
};
