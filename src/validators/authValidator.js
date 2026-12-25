const { body, param, validationResult } = require('express-validator');
const ApiError = require('../utils/ApiError');

const handleValidationResult = (req, _res, next) => {
  const result = validationResult(req);
  if (!result.isEmpty()) {
    const details = result.array().map((e) => ({
      field: e.path,
      message: e.msg
    }));
    return next(ApiError.unprocessable('Request validation failed.', details));
  }
  return next();
};

const loginRules = [
  body('username')
    .isString()
    .trim()
    .isLength({ min: 2, max: 80 })
    .withMessage('Valid username is required.'),
  body('password')
    .isString()
    .isLength({ min: 1, max: 200 })
    .withMessage('Password is required.'),
  body('changePassword').optional().isBoolean().withMessage('changePassword must be boolean.'),
  body('enroll').optional().isBoolean().withMessage('enroll must be boolean.'),
  body('disableAuthenticator')
    .optional()
    .isBoolean()
    .withMessage('disableAuthenticator must be boolean.'),
  body('newPassword')
    .optional({ nullable: true })
    .isString()
    .isLength({ max: 200 }),
  body('confirmPassword')
    .optional({ nullable: true })
    .isString()
    .isLength({ max: 200 }),
  body('code')
    .optional({ nullable: true })
    .isString()
    .trim()
    .matches(/^\d{6}$/)
    .withMessage('Authenticator code must be a 6-digit number.'),
  body('setup').optional({ nullable: true }).isString().trim().isLength({ min: 8, max: 200 }),
  handleValidationResult
];

const refreshRules = [
  body('refreshToken')
    .isString()
    .trim()
    .isLength({ min: 20, max: 256 })
    .withMessage('Valid refreshToken is required.'),
  handleValidationResult
];

const recoverRules = [
  body('token')
    .isString()
    .trim()
    .isLength({ min: 20, max: 256 })
    .withMessage('Recovery reset token is required.'),
  body('newPassword')
    .isString()
    .isLength({ min: 8, max: 200 })
    .withMessage('New password must be at least 8 characters.'),
  body('confirmPassword')
    .isString()
    .isLength({ min: 8, max: 200 })
    .withMessage('Password confirmation is required.'),
  handleValidationResult
];

const tempCredentialRules = [
  body('targetUserId').isUUID().withMessage('Valid targetUserId UUID is required.'),
  handleValidationResult
];

const issueRecoveryTokenRules = [
  body('targetUserId').isUUID().withMessage('Valid targetUserId UUID is required.'),
  body('caseReference').optional({ nullable: true }).isString().trim().isLength({ max: 120 }),
  handleValidationResult
];

const adminVisitStartRules = [
  body('pageKey')
    .isString()
    .trim()
    .isLength({ min: 2, max: 120 })
    .withMessage('Valid protected pageKey is required.'),
  handleValidationResult
];

const assignCustodianRules = [
  body('adminUserId').isUUID().withMessage('Valid adminUserId UUID is required.'),
  body('custodianUserId').isUUID().withMessage('Valid custodianUserId UUID is required.'),
  handleValidationResult
];

const initiateAdminRecoveryRules = [
  body('targetAdminUserId').isUUID().withMessage('Valid targetAdminUserId UUID is required.'),
  body('caseReference')
    .isString()
    .trim()
    .isLength({ min: 3, max: 120 })
    .withMessage('Valid caseReference is required.'),
  handleValidationResult
];

const confirmReplacementRules = [
  param('caseId').isUUID().withMessage('Valid caseId UUID is required.'),
  body('approvalToken').isString().trim().isLength({ min: 20, max: 256 }),
  body('code')
    .optional({ nullable: true })
    .isString()
    .trim()
    .matches(/^\d{6}$/),
  body('setup').optional({ nullable: true }).isString().trim().isLength({ min: 8, max: 200 }),
  handleValidationResult
];

module.exports = {
  loginRules,
  refreshRules,
  recoverRules,
  tempCredentialRules,
  issueRecoveryTokenRules,
  adminVisitStartRules,
  assignCustodianRules,
  initiateAdminRecoveryRules,
  confirmReplacementRules
};
