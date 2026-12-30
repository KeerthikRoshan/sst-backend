const express = require('express');
const controller = require('../controllers/accountingFoundationController');
const { authenticate, requirePermission, requireBranchScope } = require('../middleware/authMiddleware');
const { noCacheHeaders, requireSstWriteHeader } = require('../middleware/clientContextMiddleware');
const {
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
} = require('../validators/accountingFoundationValidator');

const router = express.Router();
const guard = [noCacheHeaders, requireSstWriteHeader, authenticate];

// Company Settings & Branch Tax Profiles
router.get('/company-settings', ...guard, requirePermission('accounting.settings.view'), getCompanySettingsQueryRules, controller.getCompanySettings);
router.patch('/company-settings', ...guard, requirePermission('accounting.settings.manage'), updateCompanySettingsRules, controller.updateCompanySettings);

router.get('/branch-tax-profiles', ...guard, requirePermission('accounting.settings.view'), listBranchTaxProfilesQueryRules, controller.listBranchTaxProfiles);
router.put(
  '/branch-tax-profiles/:branchId',
  ...guard,
  requirePermission('accounting.settings.manage'),
  branchTaxProfileParamRules,
  requireBranchScope('branchId'),
  upsertBranchTaxProfileRules,
  controller.upsertBranchTaxProfile
);

// Policy Approvals
router.get('/policy-approvals', ...guard, requirePermission('accounting.policies.view'), listPolicyApprovalsQueryRules, controller.listPolicyApprovals);
router.post('/policy-approvals', ...guard, requirePermission('accounting.policies.approve'), approvePolicyRules, controller.approvePolicy);

// Financial Years
router.get('/financial-years', ...guard, requirePermission('accounting.fy.view'), listFinancialYearsQueryRules, controller.listFinancialYears);
router.post('/financial-years', ...guard, requirePermission('accounting.fy.manage'), createFyRules, controller.createFinancialYear);
router.patch('/financial-years/:fyId', ...guard, requirePermission('accounting.fy.manage'), updateFyRules, controller.updateFinancialYear);

// Accounting Periods
router.get('/periods', ...guard, requirePermission('accounting.periods.view'), listAccountingPeriodsQueryRules, controller.listAccountingPeriods);
router.post('/periods', ...guard, requirePermission('accounting.periods.manage'), createPeriodRules, controller.createAccountingPeriod);
router.patch('/periods/:periodId', ...guard, requirePermission('accounting.periods.manage'), updatePeriodRules, controller.updateAccountingPeriod);

// Tax Rates
router.get('/tax-rates', ...guard, requirePermission('accounting.tax.view'), listTaxRatesQueryRules, controller.listTaxRates);
router.post('/tax-rates', ...guard, requirePermission('accounting.tax.manage'), createTaxRateRules, controller.createTaxRate);
router.patch('/tax-rates/:taxRateId', ...guard, requirePermission('accounting.tax.manage'), updateTaxRateRules, controller.updateTaxRate);

// Chart of Accounts: Account Groups & Ledgers
router.get('/account-groups', ...guard, requirePermission('accounting.coa.view'), listAccountGroupsQueryRules, controller.listAccountGroups);
router.post('/account-groups', ...guard, requirePermission('accounting.coa.manage'), createAccountGroupRules, controller.createAccountGroup);
router.patch('/account-groups/:groupId', ...guard, requirePermission('accounting.coa.manage'), updateAccountGroupRules, controller.updateAccountGroup);

router.get('/ledgers', ...guard, requirePermission('accounting.coa.view'), listLedgersQueryRules, controller.listLedgers);
router.post('/ledgers', ...guard, requirePermission('accounting.coa.manage'), createLedgerRules, controller.createLedger);
router.patch('/ledgers/:ledgerId', ...guard, requirePermission('accounting.coa.manage'), updateLedgerRules, controller.updateLedger);

// Draft Opening Balances
router.get('/opening-balances', ...guard, requirePermission('accounting.opening_balances.view'), listOpeningBalancesQueryRules, controller.listOpeningBalances);
router.put('/opening-balances', ...guard, requirePermission('accounting.opening_balances.manage'), upsertOpeningBalanceRules, controller.upsertOpeningBalanceDraft);

module.exports = router;
