const { body, param, validationResult } = require('express-validator');
const ApiError = require('../utils/ApiError');

const validate = (req, _res, next) => {
  const result = validationResult(req);
  if (!result.isEmpty()) {
    const details = result.array({ onlyFirstError: true }).map((e) => ({
      field: e.path,
      message: e.msg
    }));
    return next(ApiError.unprocessable(details[0]?.message || 'Request validation failed.', details));
  }
  return next();
};

const createRegionRules = [
  body('code').isString().trim().isLength({ min: 2, max: 32 }).withMessage('Region code (2-32 chars) is required.'),
  body('name').isString().trim().isLength({ min: 2, max: 120 }).withMessage('Region name is required.'),
  body('status').optional().isIn(['ACTIVE', 'INACTIVE']),
  validate
];

const updateRegionRules = [
  param('regionId').isUUID().withMessage('Valid regionId UUID is required.'),
  body('version').isInt({ min: 1 }).withMessage('Positive integer version is required.'),
  body('code').optional().isString().trim().isLength({ min: 2, max: 32 }),
  body('name').optional().isString().trim().isLength({ min: 2, max: 120 }),
  body('status').optional().isIn(['ACTIVE', 'INACTIVE']),
  validate
];

const createFarmCategoryRules = [
  body('code').isString().trim().isLength({ min: 2, max: 32 }).withMessage('Category code (2-32 chars) is required.'),
  body('name').isString().trim().isLength({ min: 2, max: 120 }).withMessage('Category name is required.'),
  body('description').optional({ values: 'null' }).isString().isLength({ max: 255 }),
  body('status').optional().isIn(['ACTIVE', 'INACTIVE']),
  validate
];

const updateFarmCategoryRules = [
  param('categoryId').isUUID().withMessage('Valid categoryId UUID is required.'),
  body('version').isInt({ min: 1 }).withMessage('Positive integer version is required.'),
  body('code').optional().isString().trim().isLength({ min: 2, max: 32 }),
  body('name').optional().isString().trim().isLength({ min: 2, max: 120 }),
  body('description').optional({ values: 'null' }).isString().isLength({ max: 255 }),
  body('status').optional().isIn(['ACTIVE', 'INACTIVE']),
  validate
];

const createBranchRules = [
  body('code').isString().trim().isLength({ min: 2, max: 32 }).withMessage('Branch code (2-32 chars) is required.'),
  body('name').isString().trim().isLength({ min: 2, max: 120 }).withMessage('Branch name is required.'),
  body('regionId').optional({ values: 'null' }).isUUID(),
  body('status').optional().isIn(['ACTIVE', 'INACTIVE']),
  validate
];

const updateBranchRules = [
  param('branchId').isUUID().withMessage('Valid branchId UUID is required.'),
  body('version').isInt({ min: 1 }).withMessage('Positive integer version is required.'),
  body('code').optional().isString().trim().isLength({ min: 2, max: 32 }),
  body('name').optional().isString().trim().isLength({ min: 2, max: 120 }),
  body('regionId').optional({ values: 'null' }).isUUID(),
  body('status').optional().isIn(['ACTIVE', 'INACTIVE']),
  validate
];

const farmIdParamRules = [
  param('farmId').isUUID().withMessage('Valid farmId UUID is required.'),
  validate
];

const createFarmRules = [
  body('branchId').isUUID().withMessage('Valid branchId UUID is required.'),
  body('regionId').optional({ values: 'null' }).isUUID(),
  body('categoryId').optional({ values: 'null' }).isUUID(),
  body('code').isString().trim().isLength({ min: 2, max: 40 }).withMessage('Farm code (2-40 chars) is required.'),
  body('name').isString().trim().isLength({ min: 2, max: 160 }).withMessage('Farm name is required.'),
  body('ownerName').optional({ values: 'null' }).isString().trim().isLength({ max: 160 }),
  body('contactPhone').optional({ values: 'null' }).isString().trim().isLength({ max: 32 }),
  body('address').optional({ values: 'null' }).isString().trim().isLength({ max: 255 }),
  body('capacityBirds').optional().isInt({ min: 0 }).withMessage('Bird capacity must be >= 0.'),
  body('registrationDate').optional({ values: 'null' }).matches(/^\d{4}-\d{2}-\d{2}$/),
  body('status').optional().isIn(['ACTIVE', 'INACTIVE']),
  validate
];

const updateFarmRules = [
  param('farmId').isUUID().withMessage('Valid farmId UUID is required.'),
  body('version').isInt({ min: 1 }).withMessage('Positive integer version is required.'),
  body('regionId').optional({ values: 'null' }).isUUID(),
  body('categoryId').optional({ values: 'null' }).isUUID(),
  body('code').optional().isString().trim().isLength({ min: 2, max: 40 }),
  body('name').optional().isString().trim().isLength({ min: 2, max: 160 }),
  body('ownerName').optional({ values: 'null' }).isString().trim().isLength({ max: 160 }),
  body('contactPhone').optional({ values: 'null' }).isString().trim().isLength({ max: 32 }),
  body('address').optional({ values: 'null' }).isString().trim().isLength({ max: 255 }),
  body('capacityBirds').optional().isInt({ min: 0 }),
  body('registrationDate').optional({ values: 'null' }).matches(/^\d{4}-\d{2}-\d{2}$/),
  body('status').optional().isIn(['ACTIVE', 'INACTIVE']),
  validate
];

const syncFarmUsersRules = [
  param('farmId').isUUID().withMessage('Valid farmId UUID is required.'),
  body('userIds').isArray().withMessage('userIds array is required.'),
  body('userIds.*').isUUID().withMessage('Each userId must be a valid UUID.'),
  validate
];

const createVisitRules = [
  param('farmId').isUUID().withMessage('Valid farmId UUID is required.'),
  body('visitorUserId').optional().isUUID(),
  body('visitDateIst').matches(/^\d{4}-\d{2}-\d{2}$/).withMessage('visitDateIst (YYYY-MM-DD) is required.'),
  body('purpose').isString().trim().isLength({ min: 2, max: 255 }).withMessage('Visit purpose is required.'),
  body('status').optional().isIn(['SCHEDULED', 'COMPLETED', 'CANCELLED']),
  body('notes').optional({ values: 'null' }).isString(),
  validate
];

const updateVisitRules = [
  param('visitId').isUUID().withMessage('Valid visitId UUID is required.'),
  body('version').isInt({ min: 1 }).withMessage('Positive integer version is required.'),
  body('visitDateIst').optional().matches(/^\d{4}-\d{2}-\d{2}$/),
  body('purpose').optional().isString().trim().isLength({ min: 2, max: 255 }),
  body('status').optional().isIn(['SCHEDULED', 'COMPLETED', 'CANCELLED']),
  body('notes').optional({ values: 'null' }).isString(),
  validate
];

const createActivityRules = [
  param('farmId').isUUID().withMessage('Valid farmId UUID is required.'),
  body('visitId').optional({ values: 'null' }).isUUID(),
  body('activityType').isString().trim().isLength({ min: 2, max: 80 }).withMessage('activityType is required.'),
  body('activityDateIst').matches(/^\d{4}-\d{2}-\d{2}$/).withMessage('activityDateIst (YYYY-MM-DD) is required.'),
  body('title').isString().trim().isLength({ min: 2, max: 160 }).withMessage('title is required.'),
  body('notes').optional({ values: 'null' }).isString(),
  validate
];

const updateActivityRules = [
  param('activityId').isUUID().withMessage('Valid activityId UUID is required.'),
  body('version').isInt({ min: 1 }).withMessage('Positive integer version is required.'),
  body('visitId').optional({ values: 'null' }).isUUID(),
  body('activityType').optional().isString().trim().isLength({ min: 2, max: 80 }),
  body('activityDateIst').optional().matches(/^\d{4}-\d{2}-\d{2}$/),
  body('title').optional().isString().trim().isLength({ min: 2, max: 160 }),
  body('notes').optional({ values: 'null' }).isString(),
  validate
];

const finalizeActivityRules = [
  param('activityId').isUUID().withMessage('Valid activityId UUID is required.'),
  body('version').isInt({ min: 1 }).withMessage('Positive integer version is required.'),
  validate
];

const staffIdParamRules = [
  param('userId').isUUID().withMessage('Valid userId UUID is required.'),
  validate
];

const createStaffRules = [
  body('fullName').isString().trim().isLength({ min: 2, max: 160 }).withMessage('Full name is required.'),
  body('mobileNumber').isString().trim().notEmpty().withMessage('Mobile number is required.'),
  body('password').isString().isLength({ min: 8, max: 128 }).withMessage('Password (8-128 chars) is required.'),
  body('roleCode').isString().trim().notEmpty().withMessage('roleCode is required.'),
  body('username').optional().isString().trim().isLength({ min: 3, max: 80 }),
  body('email').optional({ values: 'null' }).isEmail(),
  body('primaryBranchId').optional({ values: 'null' }).isUUID(),
  body('branchIds').optional().isArray(),
  body('branchIds.*').isUUID(),
  body('farmIds').optional().isArray(),
  body('farmIds.*').isUUID(),
  body('mustChangePassword').optional().isBoolean(),
  validate
];

const updateStaffRules = [
  param('userId').isUUID().withMessage('Valid userId UUID is required.'),
  body('version').isInt({ min: 1 }).withMessage('Positive integer version is required.'),
  body('fullName').optional().isString().trim().isLength({ min: 2, max: 160 }),
  body('mobileNumber').optional().isString().trim().notEmpty(),
  body('email').optional({ values: 'null' }).isEmail(),
  body('roleCode').optional().isString().trim().notEmpty(),
  body('primaryBranchId').optional({ values: 'null' }).isUUID(),
  body('branchIds').optional().isArray(),
  body('branchIds.*').isUUID(),
  body('farmIds').optional().isArray(),
  body('farmIds.*').isUUID(),
  validate
];

const updateStaffScopesRules = [
  param('userId').isUUID().withMessage('Valid userId UUID is required.'),
  body('primaryBranchId').optional({ values: 'null' }).isUUID(),
  body('branchIds').optional().isArray(),
  body('branchIds.*').isUUID(),
  body('farmIds').optional().isArray(),
  body('farmIds.*').isUUID(),
  validate
];

const updateStaffStatusRules = [
  param('userId').isUUID().withMessage('Valid userId UUID is required.'),
  body('status').isIn(['ACTIVE', 'DISABLED']).withMessage('Status must be ACTIVE or DISABLED.'),
  validate
];

module.exports = {
  createRegionRules,
  updateRegionRules,
  createFarmCategoryRules,
  updateFarmCategoryRules,
  createBranchRules,
  updateBranchRules,
  farmIdParamRules,
  createFarmRules,
  updateFarmRules,
  syncFarmUsersRules,
  createVisitRules,
  updateVisitRules,
  createActivityRules,
  updateActivityRules,
  finalizeActivityRules,
  staffIdParamRules,
  createStaffRules,
  updateStaffRules,
  updateStaffScopesRules,
  updateStaffStatusRules
};
