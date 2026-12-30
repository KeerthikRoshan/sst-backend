const ApiError = require('../utils/ApiError');
const accountingFoundationModel = require('../models/accountingFoundationModel');

const STRUCTURAL_POLICY_KEYS = new Set([
  'ACCT-01',
  'ACCT-02',
  'ACCT-04',
  'ACCT-07',
  'ACCT-09',
  'ACCT-10'
]);

const POLICY_DEFINITIONS = Object.freeze({
  'ACCT-01': {
    settingColumn: 'inventory_valuation_method',
    propName: 'inventoryValuationMethod',
    allowedFinalValues: ['FIFO', 'WEIGHTED_AVERAGE'],
    provisionalValues: ['FIFO_PROVISIONAL']
  },
  'ACCT-02': {
    settingColumn: 'grn_accounting_policy',
    propName: 'grnAccountingPolicy',
    allowedFinalValues: ['INVOICE', 'GRN_ACCRUAL'],
    provisionalValues: ['INVOICE_PROVISIONAL']
  },
  'ACCT-03': {
    settingColumn: 'pre_invoice_consumption_policy',
    propName: 'preInvoiceConsumptionPolicy',
    allowedFinalValues: ['BLOCK_UNTIL_INVOICED', 'ALLOW_PROVISIONAL_PO_COST'],
    provisionalValues: []
  },
  'ACCT-04': {
    settingColumn: 'money_posting_rounding_scale',
    propName: 'moneyPostingRoundingScale',
    allowedFinalValues: ['2', '4'],
    provisionalValues: []
  },
  'ACCT-05': {
    settingColumn: 'gst_rounding_mode',
    propName: 'gstRoundingMode',
    allowedFinalValues: ['LINE_HALF_UP', 'INVOICE_HALF_UP', 'INVOICE_NEAREST_RUPEE'],
    provisionalValues: []
  },
  'ACCT-06': {
    settingColumn: 'itc_reversal_on_writeoff_policy',
    propName: 'itcReversalOnWriteoffPolicy',
    allowedFinalValues: ['AUTO_SEC_17_5_H', 'MANUAL_DECISION', 'NO_AUTO_REVERSAL'],
    provisionalValues: []
  },
  'ACCT-07': {
    settingColumn: 'gst_registration_mode',
    propName: 'gstRegistrationMode',
    allowedFinalValues: ['SINGLE_COMPANY_GSTIN', 'BRANCH_WISE_GSTIN'],
    provisionalValues: []
  },
  'ACCT-08': {
    settingColumn: 'rcm_enabled',
    propName: 'rcmEnabled',
    allowedFinalValues: ['0', '1'],
    provisionalValues: []
  },
  'ACCT-09': {
    settingColumn: 'inter_branch_accounting_policy',
    propName: 'interBranchAccountingPolicy',
    allowedFinalValues: ['PHYSICAL_ONLY', 'INTER_BRANCH_CLEARING'],
    provisionalValues: []
  },
  'ACCT-10': {
    settingColumn: 'inventory_valuation_pool_scope',
    propName: 'inventoryValuationPoolScope',
    allowedFinalValues: ['ORG_WIDE', 'BRANCH_WISE'],
    provisionalValues: []
  },
  'ACCT-11': {
    settingColumn: 'bill_to_ship_to_pos_policy',
    propName: 'billToShipToPosPolicy',
    allowedFinalValues: ['SEC_10_1_B_BILL_TO_STATE'],
    provisionalValues: []
  },
  'ACCT-12': {
    settingColumn: 'sez_and_import_gst_policy',
    propName: 'sezAndImportGstPolicy',
    allowedFinalValues: ['CA_CONFIGURED'],
    provisionalValues: []
  }
});

/**
 * Evaluate whether required policies and opening balances are formally approved
 * without silently activating provisional policies (FIFO_PROVISIONAL / INVOICE_PROVISIONAL).
 */
const evaluatePoliciesReadiness = async (conn, requiredPolicyKeys = Object.keys(POLICY_DEFINITIONS)) => {
  const settings = await accountingFoundationModel.getCompanySettings(conn, false);
  if (!settings) {
    return { ready: false, blockers: ['company_settings row missing.'] };
  }

  const activeApprovals = await accountingFoundationModel.listActivePolicyApprovals(conn);
  const approvalMap = new Map(activeApprovals.map((a) => [a.policyKey, a]));
  const blockers = [];

  if (settings.openingBalancesStatus !== 'LOCKED_BALANCED') {
    blockers.push('Opening balances remain in DRAFT (opening_balances_status != LOCKED_BALANCED).');
  }

  for (const key of requiredPolicyKeys) {
    const def = POLICY_DEFINITIONS[key];
    if (!def) continue;

    const rawVal = settings[def.propName];
    const normalizedVal = rawVal === null || rawVal === undefined
      ? null
      : typeof rawVal === 'boolean'
        ? (rawVal ? '1' : '0')
        : String(rawVal);

    if (normalizedVal === null || normalizedVal === 'UNCONFIGURED' || def.provisionalValues.includes(normalizedVal)) {
      blockers.push(`${key} (${def.settingColumn}) is ${normalizedVal || 'NULL'} and requires formal approval.`);
      continue;
    }

    if (settings.requireAccountantApprovalForPosting) {
      const approval = approvalMap.get(key);
      if (!approval || approval.approvedValue !== normalizedVal) {
        blockers.push(`${key} lacks an active matching approval record in accounting_policy_approvals.`);
      }
    }
  }

  return {
    ready: blockers.length === 0,
    blockers,
    settings,
    activeApprovalCount: activeApprovals.length
  };
};

const assertPoliciesReady = async (conn, requiredPolicyKeys = Object.keys(POLICY_DEFINITIONS)) => {
  const status = await evaluatePoliciesReadiness(conn, requiredPolicyKeys);
  if (!status.ready) {
    throw ApiError.conflict(`Financial posting blocked: ${status.blockers.join(' ')}`);
  }
  return status;
};

module.exports = {
  STRUCTURAL_POLICY_KEYS,
  POLICY_DEFINITIONS,
  evaluatePoliciesReadiness,
  assertPoliciesReady
};
