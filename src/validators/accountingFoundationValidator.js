const { body, param, query, validationResult } = require('express-validator');
const ApiError = require('../utils/ApiError');

const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
const STATE_CODE_REGEX = /^[0-9]{2}$/;
const ALL_POLICY_KEYS = [
  'ACCT-01', 'ACCT-02', 'ACCT-03', 'ACCT-04', 'ACCT-05', 'ACCT-06',
  'ACCT-07', 'ACCT-08', 'ACCT-09', 'ACCT-10', 'ACCT-11', 'ACCT-12'
];
const ALL_LEDGER_ROLES = [
  'NORMAL', 'CASH', 'BANK', 'INVENTORY_CONTROL', 'UNBILLED_GRN_CLEARING',
  'PURCHASE_EXPENSE', 'PURCHASE_RATE_VARIANCE', 'PURCHASE_RETURN_RATE_VARIANCE',
  'FARM_FEED_EXPENSE', 'FARM_MED_EXPENSE', 'FARM_CONSUMABLE_EXPENSE',
  'STOCK_LOSS_DAMAGED', 'STOCK_LOSS_EXPIRED', 'STOCK_AUDIT_GAIN_LOSS',
  'INPUT_CGST', 'INPUT_SGST', 'INPUT_IGST', 'INPUT_CESS', 'INELIGIBLE_ITC_EXPENSE',
  'OUTPUT_CGST', 'OUTPUT_SGST', 'OUTPUT_IGST', 'RCM_LIABILITY', 'RCM_DEFERRED_INPUT_TAX',
  'CUSTOMS_BOE_DUTY_CLEARING', 'PAYABLE_SUPPLIER', 'RECEIVABLE_CUSTOMER',
  'INTER_BRANCH_CLEARING', 'ROUND_OFF', 'RETAINED_EARNINGS'
];

const paginationQueryRules = [
  query('page')
    .optional()
    .isInt({ min: 0 })
    .withMessage('page must be a non-negative integer (>= 0).'),
  query('size')
    .optional()
    .isInt({ min: 1, max: 100 })
    .withMessage('size must be an integer between 1 and 100.')
];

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

const updateCompanySettingsRules = [
  body('version').isInt({ min: 1 }).withMessage('Positive integer version is required.'),
  body('legalName').optional({ values: 'null' }).isString().trim().isLength({ min: 2, max: 200 }),
  body('tradeName').optional({ values: 'null' }).isString().trim().isLength({ min: 1, max: 200 }),
  body('pan').optional({ values: 'null' }).matches(PAN_REGEX).withMessage('Valid 10-character PAN is required.'),
  body('gstin').optional({ values: 'null' }).matches(GSTIN_REGEX).withMessage('Valid 15-character GSTIN is required.'),
  body('stateCode').optional({ values: 'null' }).matches(STATE_CODE_REGEX).withMessage('Valid 2-digit GST stateCode is required.'),
  body('gstRegistrationType').optional().isIn(['UNCONFIGURED', 'REGULAR', 'COMPOSITION', 'UNREGISTERED']),
  body('booksBeginningDateIst').optional({ values: 'null' }).isString(),
  body('lutNumber').optional({ values: 'null' }).isString().trim().isLength({ min: 2, max: 64 }),
  body('lutValidFromIst').optional({ values: 'null' }).isString(),
  body('lutValidToIst').optional({ values: 'null' }).isString(),
  validate
];

const branchTaxProfileParamRules = [
  param('branchId').isUUID().withMessage('Valid branchId UUID is required.'),
  validate
];

const upsertBranchTaxProfileRules = [
  param('branchId').isUUID().withMessage('Valid branchId UUID is required.'),
  body('version').optional().isInt({ min: 1 }),
  body('gstin').optional({ values: 'null' }).matches(GSTIN_REGEX).withMessage('Valid 15-character GSTIN is required.'),
  body('stateCode').optional({ values: 'null' }).matches(STATE_CODE_REGEX).withMessage('Valid 2-digit stateCode is required.'),
  body('gstRegistrationType').optional().isIn(['UNCONFIGURED', 'REGULAR', 'COMPOSITION', 'UNREGISTERED']),
  body('legalName').optional({ values: 'null' }).isString().trim().isLength({ max: 200 }),
  body('status').optional().isIn(['ACTIVE', 'INACTIVE']),
  validate
];

const getCompanySettingsQueryRules = [validate];

const listBranchTaxProfilesQueryRules = [
  query('branchId').optional().isUUID().withMessage('branchId query filter must be a valid UUID.'),
  ...paginationQueryRules,
  validate
];

const listPolicyApprovalsQueryRules = [
  query('policyKey')
    .optional()
    .isIn(ALL_POLICY_KEYS)
    .withMessage('policyKey query filter must be one of ACCT-01..ACCT-12.'),
  ...paginationQueryRules,
  validate
];

const listFinancialYearsQueryRules = [
  query('status')
    .optional()
    .isIn(['OPEN', 'CLOSED'])
    .withMessage('status query filter must be OPEN or CLOSED.'),
  ...paginationQueryRules,
  validate
];

const listAccountingPeriodsQueryRules = [
  query('financialYearId').optional().isUUID().withMessage('financialYearId query filter must be a valid UUID.'),
  query('status')
    .optional()
    .isIn(['OPEN', 'SOFT_LOCKED', 'CLOSED'])
    .withMessage('status query filter must be OPEN, SOFT_LOCKED, or CLOSED.'),
  ...paginationQueryRules,
  validate
];

const listTaxRatesQueryRules = [
  query('status').optional().isIn(['ACTIVE', 'INACTIVE']).withMessage('status query filter must be ACTIVE or INACTIVE.'),
  query('taxability')
    .optional()
    .isIn(['TAXABLE', 'EXEMPT', 'NIL_RATED', 'NON_GST'])
    .withMessage('taxability query filter must be TAXABLE, EXEMPT, NIL_RATED, or NON_GST.'),
  ...paginationQueryRules,
  validate
];

const listAccountGroupsQueryRules = [
  query('status').optional().isIn(['ACTIVE', 'INACTIVE']).withMessage('status query filter must be ACTIVE or INACTIVE.'),
  query('primaryNature')
    .optional()
    .isIn(['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE'])
    .withMessage('primaryNature query filter must be ASSET, LIABILITY, EQUITY, INCOME, or EXPENSE.'),
  ...paginationQueryRules,
  validate
];

const listLedgersQueryRules = [
  query('status').optional().isIn(['ACTIVE', 'INACTIVE']).withMessage('status query filter must be ACTIVE or INACTIVE.'),
  query('groupId').optional().isUUID().withMessage('groupId query filter must be a valid UUID.'),
  query('branchId').optional().isUUID().withMessage('branchId query filter must be a valid UUID.'),
  query('ledgerRole')
    .optional()
    .isIn(ALL_LEDGER_ROLES)
    .withMessage('ledgerRole query filter is invalid.'),
  query('search')
    .optional()
    .isString()
    .trim()
    .isLength({ min: 1, max: 100 })
    .withMessage('search query filter must be 1 to 100 characters.'),
  ...paginationQueryRules,
  validate
];

const listOpeningBalancesQueryRules = [
  query('financialYearId').optional().isUUID().withMessage('financialYearId query filter must be a valid UUID.'),
  query('branchId').optional().isUUID().withMessage('branchId query filter must be a valid UUID.'),
  ...paginationQueryRules,
  validate
];

const approvePolicyRules = [
  body('policyKey')
    .isIn(['ACCT-01', 'ACCT-02', 'ACCT-03', 'ACCT-04', 'ACCT-05', 'ACCT-06', 'ACCT-07', 'ACCT-08', 'ACCT-09', 'ACCT-10', 'ACCT-11', 'ACCT-12'])
    .withMessage('Valid policyKey (ACCT-01..ACCT-12) is required.'),
  body('approvedValue').isString().trim().isLength({ min: 1, max: 100 }).withMessage('approvedValue is required.'),
  body('approvalReferenceNo').isString().trim().isLength({ min: 3, max: 120 }).withMessage('Supporting approvalReferenceNo (3-120 chars) is required.'),
  body('approvalNotes').isString().trim().isLength({ min: 3, max: 1000 }).withMessage('approvalNotes is required.'),
  body('caSignoffName').optional({ values: 'null' }).isString().trim().isLength({ min: 2, max: 160 }),
  body('caMembershipOrFirm').optional({ values: 'null' }).isString().trim().isLength({ min: 2, max: 160 }),
  body('secondaryApprovedByUserId').optional({ values: 'null' }).isUUID(),
  body('effectiveFromFyId').optional({ values: 'null' }).isUUID(),
  validate
];

const createFyRules = [
  body('code').isString().trim().isLength({ min: 4, max: 32 }).withMessage('Financial year code is required.'),
  body('startDateIst').isString().notEmpty().withMessage('startDateIst is required.'),
  body('endDateIst').isString().notEmpty().withMessage('endDateIst is required.'),
  validate
];

const updateFyRules = [
  param('fyId').isUUID().withMessage('Valid fyId UUID is required.'),
  body('version').isInt({ min: 1 }).withMessage('Positive integer version is required.'),
  body('code').optional().isString().trim().isLength({ min: 4, max: 32 }),
  body('startDateIst').optional().isString(),
  body('endDateIst').optional().isString(),
  validate
];

const createPeriodRules = [
  body('financialYearId').isUUID().withMessage('Valid financialYearId UUID is required.'),
  body('periodCode').isString().trim().isLength({ min: 4, max: 16 }).withMessage('periodCode is required.'),
  body('startDateIst').isString().notEmpty().withMessage('startDateIst is required.'),
  body('endDateIst').isString().notEmpty().withMessage('endDateIst is required.'),
  validate
];

const updatePeriodRules = [
  param('periodId').isUUID().withMessage('Valid periodId UUID is required.'),
  body('version').isInt({ min: 1 }).withMessage('Positive integer version is required.'),
  body('status').isIn(['OPEN', 'SOFT_LOCKED', 'CLOSED']).withMessage('Valid period status is required.'),
  validate
];

const createTaxRateRules = [
  body('code').isString().trim().isLength({ min: 2, max: 40 }).withMessage('Tax rate code is required.'),
  body('name').isString().trim().isLength({ min: 2, max: 120 }).withMessage('Tax rate name is required.'),
  body('hsnSacDefault').optional({ values: 'null' }).isString().trim().isLength({ max: 16 }),
  body('supplyType').optional().isIn(['GOODS', 'SERVICE', 'BOTH']),
  body('taxability').isIn(['TAXABLE', 'EXEMPT', 'NIL_RATED', 'NON_GST']).withMessage('Valid taxability is required.'),
  body('gstRatePct').isString().withMessage('gstRatePct must be a decimal string.'),
  body('cgstRatePct').isString().withMessage('cgstRatePct must be a decimal string.'),
  body('sgstRatePct').isString().withMessage('sgstRatePct must be a decimal string.'),
  body('igstRatePct').isString().withMessage('igstRatePct must be a decimal string.'),
  body('cessPct').optional().isString(),
  body('status').optional().isIn(['ACTIVE', 'INACTIVE']),
  validate
];

const updateTaxRateRules = [
  param('taxRateId').isUUID().withMessage('Valid taxRateId UUID is required.'),
  body('version').isInt({ min: 1 }).withMessage('Positive integer version is required.'),
  body('name').optional().isString().trim().isLength({ min: 2, max: 120 }),
  body('hsnSacDefault').optional({ values: 'null' }).isString().trim().isLength({ max: 16 }),
  body('status').optional().isIn(['ACTIVE', 'INACTIVE']),
  validate
];

const createAccountGroupRules = [
  body('code').isString().trim().isLength({ min: 2, max: 48 }).withMessage('Group code is required.'),
  body('name').isString().trim().isLength({ min: 2, max: 140 }).withMessage('Group name is required.'),
  body('parentId').optional({ values: 'null' }).isUUID(),
  body('primaryNature').isIn(['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE']).withMessage('Valid primaryNature is required.'),
  body('normalBalance').isIn(['DR', 'CR']).withMessage('Valid normalBalance (DR|CR) is required.'),
  body('affectsGrossProfit').optional().isBoolean(),
  validate
];

const updateAccountGroupRules = [
  param('groupId').isUUID().withMessage('Valid groupId UUID is required.'),
  body('version').isInt({ min: 1 }).withMessage('Positive integer version is required.'),
  body('name').optional().isString().trim().isLength({ min: 2, max: 140 }),
  body('status').optional().isIn(['ACTIVE', 'INACTIVE']),
  validate
];

const createLedgerRules = [
  body('groupId').isUUID().withMessage('Valid groupId UUID is required.'),
  body('branchId').optional({ values: 'null' }).isUUID(),
  body('code').isString().trim().isLength({ min: 2, max: 64 }).withMessage('Ledger code is required.'),
  body('name').isString().trim().isLength({ min: 2, max: 160 }).withMessage('Ledger name is required.'),
  body('ledgerRole').optional().isIn(['NORMAL', 'CASH', 'BANK', 'PAYABLE_SUPPLIER', 'RECEIVABLE_CUSTOMER']),
  body('partyType').optional().isIn(['NONE', 'SUPPLIER', 'FARM', 'FARMER']),
  body('partyId').optional({ values: 'null' }).isUUID(),
  body('gstin').optional({ values: 'null' }).matches(GSTIN_REGEX),
  body('stateCode').optional({ values: 'null' }).matches(STATE_CODE_REGEX),
  body('allowManualPosting').optional().isBoolean(),
  body('status').optional().isIn(['ACTIVE', 'INACTIVE']),
  validate
];

const updateLedgerRules = [
  param('ledgerId').isUUID().withMessage('Valid ledgerId UUID is required.'),
  body('version').isInt({ min: 1 }).withMessage('Positive integer version is required.'),
  body('name').optional().isString().trim().isLength({ min: 2, max: 160 }),
  body('allowManualPosting').optional().isBoolean(),
  body('status').optional().isIn(['ACTIVE', 'INACTIVE']),
  validate
];

const upsertOpeningBalanceRules = [
  body('financialYearId').isUUID().withMessage('Valid financialYearId UUID is required.'),
  body('ledgerId').isUUID().withMessage('Valid ledgerId UUID is required.'),
  body('branchId').optional({ values: 'null' }).isUUID(),
  body('openingDebit').isString().withMessage('openingDebit must be an exact decimal string.'),
  body('openingCredit').isString().withMessage('openingCredit must be an exact decimal string.'),
  body('asOfDateIst').isString().notEmpty().withMessage('asOfDateIst is required.'),
  body('version').optional().isInt({ min: 1 }).withMessage('Positive integer version is required when updating an existing opening balance.'),
  validate
];

module.exports = {
  branchTaxProfileParamRules,
  getCompanySettingsQueryRules,
  listBranchTaxProfilesQueryRules,
  listPolicyApprovalsQueryRules,
  listFinancialYearsQueryRules,
  listAccountingPeriodsQueryRules,
  listTaxRatesQueryRules,
  listAccountGroupsQueryRules,
  listLedgersQueryRules,
  listOpeningBalancesQueryRules,
  updateCompanySettingsRules,
  upsertBranchTaxProfileRules,
  approvePolicyRules,
  createFyRules,
  updateFyRules,
  createPeriodRules,
  updatePeriodRules,
  createTaxRateRules,
  updateTaxRateRules,
  createAccountGroupRules,
  updateAccountGroupRules,
  createLedgerRules,
  updateLedgerRules,
  upsertOpeningBalanceRules
};
