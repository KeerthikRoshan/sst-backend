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

const createSupplierRules = [
  body('code').isString().trim().isLength({ min: 2, max: 40 }).withMessage('Supplier code (2-40 chars) is required.'),
  body('name').isString().trim().isLength({ min: 2, max: 160 }).withMessage('Supplier name is required.'),
  body('branchId').optional({ values: 'null' }).isUUID(),
  body('contactPerson').optional({ values: 'null' }).isString().trim().isLength({ max: 160 }),
  body('phone').optional({ values: 'null' }).isString().trim().isLength({ max: 32 }),
  body('email').optional({ values: 'null' }).isEmail(),
  body('address').optional({ values: 'null' }).isString().trim().isLength({ max: 255 }),
  body('status').optional().isIn(['ACTIVE', 'INACTIVE']),
  validate
];

const updateSupplierRules = [
  param('supplierId').isUUID().withMessage('Valid supplierId UUID is required.'),
  body('version').isInt({ min: 1 }).withMessage('Positive integer version is required.'),
  body('code').optional().isString().trim().isLength({ min: 2, max: 40 }),
  body('name').optional().isString().trim().isLength({ min: 2, max: 160 }),
  body('branchId').optional({ values: 'null' }).isUUID(),
  body('contactPerson').optional({ values: 'null' }).isString().trim().isLength({ max: 160 }),
  body('phone').optional({ values: 'null' }).isString().trim().isLength({ max: 32 }),
  body('email').optional({ values: 'null' }).isEmail(),
  body('address').optional({ values: 'null' }).isString().trim().isLength({ max: 255 }),
  body('status').optional().isIn(['ACTIVE', 'INACTIVE']),
  validate
];

const createItemCategoryRules = [
  body('code').isString().trim().isLength({ min: 2, max: 40 }).withMessage('Category code (2-40 chars) is required.'),
  body('name').isString().trim().isLength({ min: 2, max: 120 }).withMessage('Category name is required.'),
  body('description').optional({ values: 'null' }).isString().trim().isLength({ max: 255 }),
  body('parentId').optional({ values: 'null' }).isUUID(),
  body('status').optional().isIn(['ACTIVE', 'INACTIVE']),
  validate
];

const updateItemCategoryRules = [
  param('categoryId').isUUID().withMessage('Valid categoryId UUID is required.'),
  body('version').isInt({ min: 1 }).withMessage('Positive integer version is required.'),
  body('code').optional().isString().trim().isLength({ min: 2, max: 40 }),
  body('name').optional().isString().trim().isLength({ min: 2, max: 120 }),
  body('description').optional({ values: 'null' }).isString().trim().isLength({ max: 255 }),
  body('parentId').optional({ values: 'null' }).isUUID(),
  body('status').optional().isIn(['ACTIVE', 'INACTIVE']),
  validate
];

const createUnitRules = [
  body('code').isString().trim().isLength({ min: 1, max: 24 }).withMessage('Unit code is required.'),
  body('name').isString().trim().isLength({ min: 1, max: 80 }).withMessage('Unit name is required.'),
  body('shortName').isString().trim().isLength({ min: 1, max: 24 }).withMessage('Short name is required.'),
  body('allowDecimal').optional().isBoolean(),
  body('status').optional().isIn(['ACTIVE', 'INACTIVE']),
  validate
];

const updateUnitRules = [
  param('unitId').isUUID().withMessage('Valid unitId UUID is required.'),
  body('version').isInt({ min: 1 }).withMessage('Positive integer version is required.'),
  body('code').optional().isString().trim().isLength({ min: 1, max: 24 }),
  body('name').optional().isString().trim().isLength({ min: 1, max: 80 }),
  body('shortName').optional().isString().trim().isLength({ min: 1, max: 24 }),
  body('allowDecimal').optional().isBoolean(),
  body('status').optional().isIn(['ACTIVE', 'INACTIVE']),
  validate
];

const itemIdParamRules = [
  param('itemId').isUUID().withMessage('Valid itemId UUID is required.'),
  validate
];

const createItemRules = [
  body('sku').isString().trim().isLength({ min: 2, max: 64 }).withMessage('Item SKU is required.'),
  body('name').isString().trim().isLength({ min: 2, max: 160 }).withMessage('Item name is required.'),
  body('categoryId').isUUID().withMessage('Valid categoryId UUID is required.'),
  body('unitId').isUUID().withMessage('Valid unitId UUID is required.'),
  body('defaultSupplierId').optional({ values: 'null' }).isUUID(),
  body('itemType').optional().isIn(['FEED', 'MEDICINE', 'CHICK', 'EQUIPMENT', 'CONSUMABLE', 'OTHER']),
  body('tracksExpiry').optional().isBoolean(),
  body('reorderLevel').optional().isString().withMessage('reorderLevel must be a decimal string.'),
  body('specification').optional({ values: 'null' }).isString(),
  body('status').optional().isIn(['ACTIVE', 'INACTIVE']),
  validate
];

const updateItemRules = [
  param('itemId').isUUID().withMessage('Valid itemId UUID is required.'),
  body('version').isInt({ min: 1 }).withMessage('Positive integer version is required.'),
  body('sku').optional().isString().trim().isLength({ min: 2, max: 64 }),
  body('name').optional().isString().trim().isLength({ min: 2, max: 160 }),
  body('categoryId').optional().isUUID(),
  body('unitId').optional().isUUID(),
  body('defaultSupplierId').optional({ values: 'null' }).isUUID(),
  body('itemType').optional().isIn(['FEED', 'MEDICINE', 'CHICK', 'EQUIPMENT', 'CONSUMABLE', 'OTHER']),
  body('tracksExpiry').optional().isBoolean(),
  body('reorderLevel').optional().isString(),
  body('specification').optional({ values: 'null' }).isString(),
  body('status').optional().isIn(['ACTIVE', 'INACTIVE']),
  validate
];

module.exports = {
  createSupplierRules,
  updateSupplierRules,
  createItemCategoryRules,
  updateItemCategoryRules,
  createUnitRules,
  updateUnitRules,
  itemIdParamRules,
  createItemRules,
  updateItemRules
};
