const asyncHandler = require('../utils/asyncHandler');
const { sendSuccess } = require('../utils/response');
const accountingFoundationService = require('../services/accountingFoundationService');

const getCompanySettings = asyncHandler(async (_req, res) => {
  const data = await accountingFoundationService.getCompanySettingsSummary();
  return sendSuccess(res, 'Company accounting settings fetched.', data);
});

const updateCompanySettings = asyncHandler(async (req, res) => {
  const outcome = await accountingFoundationService.updateCompanyIdentitySettings(req);
  return sendSuccess(res, 'Company identity settings updated.', outcome.body, outcome.statusCode);
});

const listBranchTaxProfiles = asyncHandler(async (req, res) => {
  const result = await accountingFoundationService.listBranchTaxProfiles(req.auth.user, req.query);
  return sendSuccess(res, 'Branch tax profiles fetched.', {
    branchTaxProfiles: result.items,
    pagination: result.pagination
  });
});

const upsertBranchTaxProfile = asyncHandler(async (req, res) => {
  const outcome = await accountingFoundationService.upsertBranchTaxProfile(req);
  return sendSuccess(res, 'Branch tax profile saved.', outcome.body, outcome.statusCode);
});

const listPolicyApprovals = asyncHandler(async (req, res) => {
  const result = await accountingFoundationService.listPolicyApprovals(req.query);
  return sendSuccess(res, 'Accounting policy approval history fetched.', {
    approvals: result.items,
    pagination: result.pagination
  });
});

const approvePolicy = asyncHandler(async (req, res) => {
  const outcome = await accountingFoundationService.approvePolicy(req);
  return sendSuccess(res, 'Accounting policy approval recorded.', outcome.body, outcome.statusCode);
});

const listFinancialYears = asyncHandler(async (req, res) => {
  const result = await accountingFoundationService.listFinancialYears(req.query);
  return sendSuccess(res, 'Financial years fetched.', {
    financialYears: result.items,
    pagination: result.pagination
  });
});

const createFinancialYear = asyncHandler(async (req, res) => {
  const outcome = await accountingFoundationService.createFinancialYear(req);
  return sendSuccess(res, 'Financial year created.', outcome.body, outcome.statusCode);
});

const updateFinancialYear = asyncHandler(async (req, res) => {
  const outcome = await accountingFoundationService.updateFinancialYear(req);
  return sendSuccess(res, 'Financial year updated.', outcome.body, outcome.statusCode);
});

const listAccountingPeriods = asyncHandler(async (req, res) => {
  const result = await accountingFoundationService.listAccountingPeriods(req.query);
  return sendSuccess(res, 'Accounting periods fetched.', {
    periods: result.items,
    pagination: result.pagination
  });
});

const createAccountingPeriod = asyncHandler(async (req, res) => {
  const outcome = await accountingFoundationService.createAccountingPeriod(req);
  return sendSuccess(res, 'Accounting period created.', outcome.body, outcome.statusCode);
});

const updateAccountingPeriod = asyncHandler(async (req, res) => {
  const outcome = await accountingFoundationService.updateAccountingPeriod(req);
  return sendSuccess(res, 'Accounting period updated.', outcome.body, outcome.statusCode);
});

const listTaxRates = asyncHandler(async (req, res) => {
  const result = await accountingFoundationService.listTaxRates(req.query);
  return sendSuccess(res, 'Tax rates fetched.', {
    taxRates: result.items,
    pagination: result.pagination
  });
});

const createTaxRate = asyncHandler(async (req, res) => {
  const outcome = await accountingFoundationService.createTaxRate(req);
  return sendSuccess(res, 'Tax rate created.', outcome.body, outcome.statusCode);
});

const updateTaxRate = asyncHandler(async (req, res) => {
  const outcome = await accountingFoundationService.updateTaxRate(req);
  return sendSuccess(res, 'Tax rate updated.', outcome.body, outcome.statusCode);
});

const listAccountGroups = asyncHandler(async (req, res) => {
  const result = await accountingFoundationService.listAccountGroups(req.query);
  return sendSuccess(res, 'Account groups fetched.', {
    accountGroups: result.items,
    pagination: result.pagination
  });
});

const createAccountGroup = asyncHandler(async (req, res) => {
  const outcome = await accountingFoundationService.createAccountGroup(req);
  return sendSuccess(res, 'Account group created.', outcome.body, outcome.statusCode);
});

const updateAccountGroup = asyncHandler(async (req, res) => {
  const outcome = await accountingFoundationService.updateAccountGroup(req);
  return sendSuccess(res, 'Account group updated.', outcome.body, outcome.statusCode);
});

const listLedgers = asyncHandler(async (req, res) => {
  const data = await accountingFoundationService.listLedgers(req.auth.user, req.query);
  return sendSuccess(res, 'Ledgers fetched.', data);
});

const createLedger = asyncHandler(async (req, res) => {
  const outcome = await accountingFoundationService.createLedger(req);
  return sendSuccess(res, 'Ledger created.', outcome.body, outcome.statusCode);
});

const updateLedger = asyncHandler(async (req, res) => {
  const outcome = await accountingFoundationService.updateLedger(req);
  return sendSuccess(res, 'Ledger updated.', outcome.body, outcome.statusCode);
});

const listOpeningBalances = asyncHandler(async (req, res) => {
  const data = await accountingFoundationService.listOpeningBalances(req.auth.user, req.query);
  return sendSuccess(res, 'Opening balances fetched.', data);
});

const upsertOpeningBalanceDraft = asyncHandler(async (req, res) => {
  const outcome = await accountingFoundationService.upsertOpeningBalanceDraft(req);
  return sendSuccess(res, 'Opening balance draft saved.', outcome.body, outcome.statusCode);
});

module.exports = {
  getCompanySettings,
  updateCompanySettings,
  listBranchTaxProfiles,
  upsertBranchTaxProfile,
  listPolicyApprovals,
  approvePolicy,
  listFinancialYears,
  createFinancialYear,
  updateFinancialYear,
  listAccountingPeriods,
  createAccountingPeriod,
  updateAccountingPeriod,
  listTaxRates,
  createTaxRate,
  updateTaxRate,
  listAccountGroups,
  createAccountGroup,
  updateAccountGroup,
  listLedgers,
  createLedger,
  updateLedger,
  listOpeningBalances,
  upsertOpeningBalanceDraft
};
