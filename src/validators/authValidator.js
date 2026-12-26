const { body, param, validationResult } = require('express-validator');
const ApiError = require('../utils/ApiError');
const { normalizeMobileNumber } = require('../utils/mobileNumber');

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
  body('accountType')
    .isString()
    .customSanitizer((v) => (typeof v === 'string' ? v.trim().toUpperCase() : v))
    .isIn(['ADMIN', 'FARMER'])
    .withMessage('Valid accountType (ADMIN or FARMER) is required.'),
  body('mobileNumber')
    .isString()
    .trim()
    .isLength({ min: 10, max: 32 })
    .withMessage('Valid mobile number is required.')
    .custom((value) => {
      if (!normalizeMobileNumber(value)) {
        throw new Error('Enter a valid 10-digit or E.164 mobile number.');
      }
      return true;
    }),
  body('password')
    .isString()
    .isLength({ min: 1, max: 200 })
    .withMessage('Password is required.'),
  body('changePassword').optional().isBoolean().withMessage('changePassword must be boolean.'),
  body('newPassword')
    .optional({ nullable: true })
    .isString()
    .isLength({ max: 200 }),
  body('confirmPassword')
    .optional({ nullable: true })
    .isString()
    .isLength({ max: 200 }),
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

const approveAdminRecoveryRules = [
  param('caseId').isUUID().withMessage('Valid caseId UUID is required.'),
  body('currentPassword')
    .isString()
    .isLength({ min: 1, max: 200 })
    .withMessage('Current custodian password is required.'),
  handleValidationResult
];

const cancelAdminRecoveryRules = [
  param('caseId').isUUID().withMessage('Valid caseId UUID is required.'),
  body('currentPassword')
    .isString()
    .isLength({ min: 1, max: 200 })
    .withMessage('Current administrator password is required.'),
  body('reason')
    .optional({ nullable: true })
    .isString()
    .trim()
    .isLength({ min: 3, max: 240 })
    .withMessage('Cancellation reason must be between 3 and 240 characters.'),
  handleValidationResult
];

const confirmReplacementRules = [
  param('caseId').isUUID().withMessage('Valid caseId UUID is required.'),
  body('approvalToken').isString().trim().isLength({ min: 20, max: 256 }),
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

const createFarmerRules = [
  body('fullName')
    .isString()
    .trim()
    .isLength({ min: 2, max: 160 })
    .withMessage('Farmer name must be between 2 and 160 characters.'),
  body('mobileNumber')
    .isString()
    .trim()
    .isLength({ min: 10, max: 32 })
    .withMessage('Valid mobile number is required.')
    .custom((value) => {
      if (!normalizeMobileNumber(value)) {
        throw new Error('Enter a valid 10-digit or E.164 mobile number.');
      }
      return true;
    }),
  body('password')
    .isString()
    .isLength({ min: 8, max: 200 })
    .withMessage('Initial password must be at least 8 characters long.'),
  body('branchId').isUUID().withMessage('Valid branchId UUID is required.'),
  body('farmId').isUUID().withMessage('Valid farmId UUID is required.'),
  body('farmIds').optional().isArray({ min: 1, max: 50 }).withMessage('farmIds must be an array of UUIDs.'),
  body('farmIds.*').optional().isUUID().withMessage('Each farmIds entry must be a valid UUID.'),
  body('email').optional({ nullable: true, checkFalsy: true }).isEmail().isLength({ max: 160 }),
  handleValidationResult
];

const farmerIdParamRules = [
  param('farmerId').isUUID().withMessage('Valid farmerId UUID is required.'),
  handleValidationResult
];

const updateFarmerRules = [
  param('farmerId').isUUID().withMessage('Valid farmerId UUID is required.'),
  body('fullName')
    .optional()
    .isString()
    .trim()
    .isLength({ min: 2, max: 160 })
    .withMessage('Farmer name must be between 2 and 160 characters.'),
  body('email').optional({ nullable: true, checkFalsy: true }).isEmail().isLength({ max: 160 }),
  body('branchId').optional().isUUID().withMessage('Valid branchId UUID is required.'),
  body('farmId').optional().isUUID().withMessage('Valid farmId UUID is required.'),
  body('farmIds').optional().isArray({ min: 1, max: 50 }).withMessage('farmIds must be a non-empty array of UUIDs.'),
  body('farmIds.*').optional().isUUID().withMessage('Each farmIds entry must be a valid UUID.'),
  handleValidationResult
];

const resetFarmerPasswordRules = [
  param('farmerId').isUUID().withMessage('Valid farmerId UUID is required.'),
  body('newPassword')
    .isString()
    .isLength({ min: 8, max: 200 })
    .withMessage('New password must be at least 8 characters long.'),
  body('confirmPassword')
    .isString()
    .isLength({ min: 8, max: 200 })
    .withMessage('Password confirmation must be at least 8 characters long.'),
  handleValidationResult
];

const updateFarmerStatusRules = [
  param('farmerId').isUUID().withMessage('Valid farmerId UUID is required.'),
  body('status')
    .isString()
    .customSanitizer((v) => (typeof v === 'string' ? v.trim().toUpperCase() : v))
    .isIn(['ACTIVE', 'DISABLED'])
    .withMessage('Status must be ACTIVE or DISABLED.'),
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
  approveAdminRecoveryRules,
  cancelAdminRecoveryRules,
  confirmReplacementRules,
  createFarmerRules,
  farmerIdParamRules,
  updateFarmerRules,
  resetFarmerPasswordRules,
  updateFarmerStatusRules
};
