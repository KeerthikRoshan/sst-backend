/**
 * Standard API JSON response helpers
 */

const sendSuccess = (res, message = 'Operation completed successfully.', data = null, statusCode = 200) => {
  return res.status(statusCode).json({
    status: 1,
    success: true,
    message,
    data,
    errors: null,
    timestamp: new Date().toISOString()
  });
};

const sendError = (res, message = 'An error occurred', statusCode = 500, errors = null) => {
  return res.status(statusCode).json({
    status: 0,
    success: false,
    message,
    data: null,
    errors: errors || null,
    timestamp: new Date().toISOString()
  });
};

module.exports = {
  sendSuccess,
  sendError
};
