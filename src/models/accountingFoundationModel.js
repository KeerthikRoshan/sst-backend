const mapCompanySettings = (r) =>
  r
    ? {
        id: r.id,
        legalName: r.legal_name || null,
        tradeName: r.trade_name || null,
        pan: r.pan || null,
        gstin: r.gstin || null,
        stateCode: r.state_code || null,
        gstRegistrationType: r.gst_registration_type,
        booksBeginningDateIst: r.books_beginning_date_ist || null,
        baseCurrency: r.base_currency,
        lutNumber: r.lut_number || null,
        lutValidFromIst: r.lut_valid_from_ist || null,
        lutValidToIst: r.lut_valid_to_ist || null,
        inventoryValuationMethod: r.inventory_valuation_method,
        inventoryValuationPoolScope: r.inventory_valuation_pool_scope,
        grnAccountingPolicy: r.grn_accounting_policy,
        preInvoiceConsumptionPolicy: r.pre_invoice_consumption_policy,
        interBranchAccountingPolicy: r.inter_branch_accounting_policy,
        moneyPostingRoundingScale: r.money_posting_rounding_scale === null ? null : Number(r.money_posting_rounding_scale),
        gstRoundingMode: r.gst_rounding_mode,
        itcReversalOnWriteoffPolicy: r.itc_reversal_on_writeoff_policy,
        gstRegistrationMode: r.gst_registration_mode,
        rcmEnabled: r.rcm_enabled === null ? null : Boolean(r.rcm_enabled),
        rcmItcClaimTiming: r.rcm_itc_claim_timing,
        tdsEnabled: r.tds_enabled === null ? null : Boolean(r.tds_enabled),
        billToShipToPosPolicy: r.bill_to_ship_to_pos_policy,
        sezAndImportGstPolicy: r.sez_and_import_gst_policy,
        openingBalancesStatus: r.opening_balances_status,
        requireAccountantApprovalForPosting: Boolean(r.require_accountant_approval_for_posting),
        version: r.version,
        createdAtUtc: r.created_at_utc,
        updatedAtUtc: r.updated_at_utc
      }
    : null;

const mapBranchTaxProfile = (r) => ({
  id: r.id,
  branchId: r.branch_id,
  branchCode: r.branch_code || null,
  branchName: r.branch_name || null,
  gstin: r.gstin || null,
  stateCode: r.state_code || null,
  gstRegistrationType: r.gst_registration_type,
  legalName: r.legal_name || null,
  status: r.status,
  version: r.version,
  createdAtUtc: r.created_at_utc,
  updatedAtUtc: r.updated_at_utc
});

const mapPolicyApproval = (r) => ({
  id: r.id,
  policyKey: r.policy_key,
  previousValue: r.previous_value || null,
  approvedValue: r.approved_value,
  approvedByUserId: r.approved_by_user_id,
  approvedByUsername: r.approved_by_username || null,
  approverRoleCode: r.approver_role_code,
  approverPermissionKey: r.approver_permission_key,
  approvedAtUtc: r.approved_at_utc,
  approvalReferenceNo: r.approval_reference_no,
  caSignoffName: r.ca_signoff_name || null,
  caMembershipOrFirm: r.ca_membership_or_firm || null,
  approvalNotes: r.approval_notes,
  secondaryApprovedByUserId: r.secondary_approved_by_user_id || null,
  secondaryApprovedAtUtc: r.secondary_approved_at_utc || null,
  effectiveFromFyId: r.effective_from_fy_id || null,
  effectiveFromFyCode: r.effective_from_fy_code || null,
  transactionsExistedAtChange: Boolean(r.transactions_existed_at_change),
  isCurrentActive: Boolean(r.is_current_active),
  supersededByApprovalId: r.superseded_by_approval_id || null,
  supersededAtUtc: r.superseded_at_utc || null,
  createdAtUtc: r.created_at_utc
});

const mapFinancialYear = (r) => ({
  id: r.id,
  code: r.code,
  startDateIst: r.start_date_ist,
  endDateIst: r.end_date_ist,
  status: r.status,
  closingVoucherId: r.closing_voucher_id || null,
  closedAtUtc: r.closed_at_utc || null,
  closedByUserId: r.closed_by_user_id || null,
  version: r.version,
  createdAtUtc: r.created_at_utc,
  updatedAtUtc: r.updated_at_utc
});

const mapAccountingPeriod = (r) => ({
  id: r.id,
  financialYearId: r.financial_year_id,
  financialYearCode: r.financial_year_code || null,
  periodCode: r.period_code,
  startDateIst: r.start_date_ist,
  endDateIst: r.end_date_ist,
  status: r.status,
  lockedAtUtc: r.locked_at_utc || null,
  lockedByUserId: r.locked_by_user_id || null,
  version: r.version,
  createdAtUtc: r.created_at_utc,
  updatedAtUtc: r.updated_at_utc
});

const mapTaxRate = (r) => ({
  id: r.id,
  code: r.code,
  name: r.name,
  hsnSacDefault: r.hsn_sac_default || null,
  supplyType: r.supply_type,
  taxability: r.taxability,
  gstRatePct: String(r.gst_rate_pct),
  cgstRatePct: String(r.cgst_rate_pct),
  sgstRatePct: String(r.sgst_rate_pct),
  igstRatePct: String(r.igst_rate_pct),
  cessPct: String(r.cess_pct),
  isSystem: Boolean(r.is_system),
  status: r.status,
  version: r.version,
  createdAtUtc: r.created_at_utc,
  updatedAtUtc: r.updated_at_utc
});

const mapAccountGroup = (r) => ({
  id: r.id,
  code: r.code,
  name: r.name,
  parentId: r.parent_id || null,
  parentName: r.parent_name || null,
  primaryNature: r.primary_nature,
  normalBalance: r.normal_balance,
  affectsGrossProfit: Boolean(r.affects_gross_profit),
  isSystem: Boolean(r.is_system),
  status: r.status,
  version: r.version,
  createdAtUtc: r.created_at_utc,
  updatedAtUtc: r.updated_at_utc
});

const mapLedger = (r) => ({
  id: r.id,
  groupId: r.group_id,
  groupCode: r.group_code || null,
  groupName: r.group_name || null,
  primaryNature: r.primary_nature || null,
  branchId: r.branch_id || null,
  branchName: r.branch_name || null,
  code: r.code,
  name: r.name,
  ledgerRole: r.ledger_role,
  partyType: r.party_type,
  partyId: r.party_id || null,
  gstin: r.gstin || null,
  stateCode: r.state_code || null,
  allowManualPosting: Boolean(r.allow_manual_posting),
  isSystem: Boolean(r.is_system),
  status: r.status,
  version: r.version,
  createdAtUtc: r.created_at_utc,
  updatedAtUtc: r.updated_at_utc
});

const mapOpeningBalance = (r) => ({
  id: r.id,
  financialYearId: r.financial_year_id,
  financialYearCode: r.financial_year_code || null,
  ledgerId: r.ledger_id,
  ledgerCode: r.ledger_code || null,
  ledgerName: r.ledger_name || null,
  branchId: r.branch_id || null,
  branchName: r.branch_name || null,
  scopeBranchKey: r.scope_branch_key,
  openingDebit: String(r.opening_debit),
  openingCredit: String(r.opening_credit),
  asOfDateIst: r.as_of_date_ist,
  source: r.source,
  createdByUserId: r.created_by_user_id || null,
  version: r.version,
  createdAtUtc: r.created_at_utc,
  updatedAtUtc: r.updated_at_utc
});

const getCompanySettings = async (db, forUpdate = false) => {
  const suffix = forUpdate ? ' FOR UPDATE' : '';
  const [rows] = await db.execute(
    `SELECT * FROM company_settings WHERE singleton_key = 1 LIMIT 1${suffix};`
  );
  return mapCompanySettings(rows[0] || null);
};

const listBranchTaxProfiles = async (db, { allowedBranchIds = null, branchId = null } = {}) => {
  const where = [];
  const params = [];
  if (branchId) {
    where.push('btp.branch_id = ?');
    params.push(branchId);
  }
  if (Array.isArray(allowedBranchIds)) {
    if (allowedBranchIds.length === 0) return [];
    where.push(`btp.branch_id IN (${allowedBranchIds.map(() => '?').join(',')})`);
    params.push(...allowedBranchIds);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [rows] = await db.execute(
    `SELECT btp.*, b.code AS branch_code, b.name AS branch_name
     FROM branch_tax_profiles btp
     INNER JOIN branches b ON b.id = btp.branch_id
     ${whereSql}
     ORDER BY b.name ASC;`,
    params
  );
  return rows.map(mapBranchTaxProfile);
};

const listPolicyApprovals = async (db, { policyKey = null } = {}) => {
  const where = [];
  const params = [];
  if (policyKey) {
    where.push('apa.policy_key = ?');
    params.push(policyKey);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [rows] = await db.execute(
    `SELECT apa.*, u.username AS approved_by_username, fy.code AS effective_from_fy_code
     FROM accounting_policy_approvals apa
     INNER JOIN users u ON u.id = apa.approved_by_user_id
     LEFT JOIN financial_years fy ON fy.id = apa.effective_from_fy_id
     ${whereSql}
     ORDER BY apa.approved_at_utc DESC, apa.created_at_utc DESC;`,
    params
  );
  return rows.map(mapPolicyApproval);
};

const listActivePolicyApprovals = async (db) => {
  const [rows] = await db.execute(
    `SELECT apa.*, u.username AS approved_by_username, fy.code AS effective_from_fy_code
     FROM accounting_policy_approvals apa
     INNER JOIN users u ON u.id = apa.approved_by_user_id
     LEFT JOIN financial_years fy ON fy.id = apa.effective_from_fy_id
     WHERE apa.is_current_active = 1
     ORDER BY apa.policy_key ASC;`
  );
  return rows.map(mapPolicyApproval);
};

const detectAccountingActivity = async (db) => {
  const reasons = [];
  const [[cs]] = await db.execute(
    'SELECT opening_balances_status FROM company_settings WHERE singleton_key = 1 LIMIT 1;'
  );
  if (cs && cs.opening_balances_status === 'LOCKED_BALANCED') {
    reasons.push('LOCKED_OPENING_BALANCES');
  }

  const [[closedFy]] = await db.execute(
    "SELECT id FROM financial_years WHERE status = 'CLOSED' LIMIT 1;"
  );
  if (closedFy) {
    reasons.push('CLOSED_FINANCIAL_YEAR');
  }

  const [[lockedPeriod]] = await db.execute(
    "SELECT id FROM accounting_periods WHERE status IN ('SOFT_LOCKED', 'CLOSED') LIMIT 1;"
  );
  if (lockedPeriod) {
    reasons.push('LOCKED_OR_CLOSED_PERIOD');
  }

  const [[obRow]] = await db.execute(
    'SELECT id FROM ledger_opening_balances LIMIT 1;'
  );
  if (obRow) {
    reasons.push('EXISTING_OPENING_BALANCES');
  }

  // Safely check future phase operational tables when present without breaking 007 standalone
  const checks = [
    ['vouchers', "SELECT 1 AS hit FROM vouchers WHERE status = 'POSTED' LIMIT 1;"],
    ['goods_receipt_notes', "SELECT 1 AS hit FROM goods_receipt_notes WHERE status = 'CONFIRMED' LIMIT 1;"],
    ['inventory_cost_layers', 'SELECT 1 AS hit FROM inventory_cost_layers LIMIT 1;']
  ];
  for (const [tableName, sql] of checks) {
    const [exists] = await db.query('SHOW TABLES LIKE ?;', [tableName]);
    if (exists.length > 0) {
      const [hits] = await db.query(sql);
      if (hits.length > 0) {
        reasons.push(`ACTIVE_${tableName.toUpperCase()}`);
      }
    }
  }

  return {
    hasActivity: reasons.length > 0,
    reasons
  };
};

const hasPostedOrActiveTransactions = async (db) => {
  const activity = await detectAccountingActivity(db);
  return activity.hasActivity;
};

const detectFinancialYearActivity = async (db, financialYearId, forUpdate = false) => {
  const suffix = forUpdate ? ' FOR UPDATE' : '';
  const reasons = [];

  const [lockedPeriods] = await db.execute(
    `SELECT id, period_code, status FROM accounting_periods WHERE financial_year_id = ? AND status IN ('SOFT_LOCKED', 'CLOSED') LIMIT 1${suffix};`,
    [financialYearId]
  );
  if (lockedPeriods.length > 0) {
    reasons.push(`PERIOD_${lockedPeriods[0].status}:${lockedPeriods[0].period_code}`);
  }

  const [obRows] = await db.execute(
    `SELECT id FROM ledger_opening_balances WHERE financial_year_id = ? LIMIT 1${suffix};`,
    [financialYearId]
  );
  if (obRows.length > 0) {
    reasons.push('OPENING_BALANCES_EXIST');
  }

  const operationalChecks = [
    ['vouchers', "status = 'POSTED'"],
    ['goods_receipt_notes', "status = 'CONFIRMED'"],
    ['inventory_cost_layers', '1 = 1']
  ];
  for (const [tableName, predicate] of operationalChecks) {
    const [tableExists] = await db.query('SHOW TABLES LIKE ?;', [tableName]);
    if (tableExists.length > 0) {
      const [fyCol] = await db.query(`SHOW COLUMNS FROM \`${tableName}\` LIKE 'financial_year_id';`);
      if (fyCol.length > 0) {
        const [hits] = await db.execute(
          `SELECT 1 AS hit FROM \`${tableName}\` WHERE financial_year_id = ? AND ${predicate} LIMIT 1;`,
          [financialYearId]
        );
        if (hits.length > 0) {
          reasons.push(`ACTIVE_${tableName.toUpperCase()}`);
        }
      }
    }
  }

  return {
    hasActivity: reasons.length > 0,
    reasons
  };
};

const listFinancialYearsWithActivity = async (db) => {
  const [fys] = await db.execute(
    `SELECT DISTINCT fy.id, fy.code, fy.start_date_ist, fy.end_date_ist, fy.status
     FROM financial_years fy
     LEFT JOIN accounting_periods ap
       ON ap.financial_year_id = fy.id AND ap.status IN ('SOFT_LOCKED', 'CLOSED')
     LEFT JOIN ledger_opening_balances lob
       ON lob.financial_year_id = fy.id
     WHERE fy.status = 'CLOSED'
        OR ap.id IS NOT NULL
        OR lob.id IS NOT NULL
     ORDER BY fy.start_date_ist ASC;`
  );
  return fys.map(mapFinancialYear);
};

const listFinancialYears = async (db, { status } = {}) => {
  const where = status ? 'WHERE status = ?' : '';
  const params = status ? [status] : [];
  const [rows] = await db.execute(
    `SELECT * FROM financial_years ${where} ORDER BY start_date_ist DESC;`,
    params
  );
  return rows.map(mapFinancialYear);
};

const getFinancialYearById = async (db, id, forUpdate = false) => {
  const suffix = forUpdate ? ' FOR UPDATE' : '';
  const [rows] = await db.execute(`SELECT * FROM financial_years WHERE id = ? LIMIT 1${suffix};`, [id]);
  return rows[0] ? mapFinancialYear(rows[0]) : null;
};

const listAccountingPeriods = async (db, { financialYearId, status } = {}) => {
  const where = [];
  const params = [];
  if (financialYearId) {
    where.push('ap.financial_year_id = ?');
    params.push(financialYearId);
  }
  if (status) {
    where.push('ap.status = ?');
    params.push(status);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [rows] = await db.execute(
    `SELECT ap.*, fy.code AS financial_year_code
     FROM accounting_periods ap
     INNER JOIN financial_years fy ON fy.id = ap.financial_year_id
     ${whereSql}
     ORDER BY ap.start_date_ist ASC;`,
    params
  );
  return rows.map(mapAccountingPeriod);
};

const getAccountingPeriodById = async (db, id, forUpdate = false) => {
  const suffix = forUpdate ? ' FOR UPDATE' : '';
  const [rows] = await db.execute(
    `SELECT ap.*, fy.code AS financial_year_code
     FROM accounting_periods ap
     INNER JOIN financial_years fy ON fy.id = ap.financial_year_id
     WHERE ap.id = ? LIMIT 1${suffix};`,
    [id]
  );
  return rows[0] ? mapAccountingPeriod(rows[0]) : null;
};

const listTaxRates = async (db, { status, taxability } = {}) => {
  const where = [];
  const params = [];
  if (status) {
    where.push('status = ?');
    params.push(status);
  }
  if (taxability) {
    where.push('taxability = ?');
    params.push(taxability);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [rows] = await db.execute(
    `SELECT * FROM tax_rates ${whereSql} ORDER BY gst_rate_pct ASC, code ASC;`,
    params
  );
  return rows.map(mapTaxRate);
};

const getTaxRateById = async (db, id, forUpdate = false) => {
  const lockClause = forUpdate ? ' FOR UPDATE' : '';
  const [rows] = await db.execute(`SELECT * FROM tax_rates WHERE id = ? LIMIT 1${lockClause};`, [id]);
  return rows[0] ? mapTaxRate(rows[0]) : null;
};

const listAccountGroups = async (db, { status, primaryNature } = {}) => {
  const where = [];
  const params = [];
  if (status) {
    where.push('ag.status = ?');
    params.push(status);
  }
  if (primaryNature) {
    where.push('ag.primary_nature = ?');
    params.push(primaryNature);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [rows] = await db.execute(
    `SELECT ag.*, p.name AS parent_name
     FROM account_groups ag
     LEFT JOIN account_groups p ON p.id = ag.parent_id
     ${whereSql}
     ORDER BY ag.primary_nature ASC, ag.code ASC;`,
    params
  );
  return rows.map(mapAccountGroup);
};

const getAccountGroupById = async (db, id, forUpdate = false) => {
  if (forUpdate) {
    const [rows] = await db.execute(
      'SELECT * FROM account_groups WHERE id = ? LIMIT 1 FOR UPDATE;',
      [id]
    );
    return rows[0] ? mapAccountGroup(rows[0]) : null;
  }
  const [rows] = await db.execute(
    `SELECT ag.*, p.name AS parent_name
     FROM account_groups ag
     LEFT JOIN account_groups p ON p.id = ag.parent_id
     WHERE ag.id = ? LIMIT 1;`,
    [id]
  );
  return rows[0] ? mapAccountGroup(rows[0]) : null;
};

const inspectOptionalTableColumns = async (db, tableName) => {
  if (!/^[a-zA-Z0-9_]+$/.test(tableName)) {
    throw new Error(`Invalid table identifier: ${tableName}`);
  }
  const [tables] = await db.query('SHOW TABLES LIKE ?;', [tableName]);
  if (tables.length === 0) {
    return { exists: false, columns: new Set() };
  }
  const [colRows] = await db.query(`SHOW COLUMNS FROM \`${tableName}\`;`);
  return {
    exists: true,
    columns: new Set(colRows.map((row) => String(row.Field)))
  };
};

const listLedgers = async (db, { status, groupId, branchId, ledgerRole, search, allowedBranchIds = null, page = 0, size = 100 } = {}) => {
  const where = [];
  const params = [];
  if (status) {
    where.push('l.status = ?');
    params.push(status);
  }
  if (groupId) {
    where.push('l.group_id = ?');
    params.push(groupId);
  }
  if (branchId) {
    where.push('l.branch_id = ?');
    params.push(branchId);
  }
  if (ledgerRole) {
    where.push('l.ledger_role = ?');
    params.push(ledgerRole);
  }
  if (Array.isArray(allowedBranchIds)) {
    if (allowedBranchIds.length === 0) {
      where.push('l.branch_id IS NULL');
    } else {
      where.push(`(l.branch_id IS NULL OR l.branch_id IN (${allowedBranchIds.map(() => '?').join(',')}))`);
      params.push(...allowedBranchIds);
    }
  }
  if (search) {
    where.push('(LOWER(l.code) LIKE ? OR LOWER(l.name) LIKE ?)');
    const q = `%${search.toLowerCase()}%`;
    params.push(q, q);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const { safePage, safeSize, safeOffset } = normalizePagination({ page, size });

  const [[countRow]] = await db.execute(
    `SELECT COUNT(*) AS total FROM ledgers l ${whereSql};`,
    params
  );

  const [rows] = await db.execute(
    `SELECT l.*, ag.code AS group_code, ag.name AS group_name, ag.primary_nature, b.name AS branch_name
     FROM ledgers l
     INNER JOIN account_groups ag ON ag.id = l.group_id
     LEFT JOIN branches b ON b.id = l.branch_id
     ${whereSql}
     ORDER BY l.code ASC, l.id ASC
     LIMIT ? OFFSET ?;`,
    [...params, safeSize, safeOffset]
  );

  return {
    items: rows.map(mapLedger),
    page: safePage,
    size: safeSize,
    totalItems: Number(countRow.total || 0),
    totalPages: Math.ceil(Number(countRow.total || 0) / safeSize)
  };
};

const getLedgerById = async (db, id, forUpdate = false) => {
  const suffix = forUpdate ? ' FOR UPDATE' : '';
  const [rows] = await db.execute(
    `SELECT l.*, ag.code AS group_code, ag.name AS group_name, ag.primary_nature, b.name AS branch_name
     FROM ledgers l
     INNER JOIN account_groups ag ON ag.id = l.group_id
     LEFT JOIN branches b ON b.id = l.branch_id
     WHERE l.id = ? LIMIT 1${suffix};`,
    [id]
  );
  return rows[0] ? mapLedger(rows[0]) : null;
};

const listOpeningBalances = async (db, { financialYearId, branchId = null, allowedBranchIds = null } = {}) => {
  const where = [];
  const params = [];
  if (financialYearId) {
    where.push('lob.financial_year_id = ?');
    params.push(financialYearId);
  }
  if (branchId) {
    where.push('lob.branch_id = ?');
    params.push(branchId);
  }
  if (Array.isArray(allowedBranchIds)) {
    if (allowedBranchIds.length === 0) {
      return [];
    }
    where.push(`lob.branch_id IN (${allowedBranchIds.map(() => '?').join(',')})`);
    params.push(...allowedBranchIds);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [rows] = await db.execute(
    `SELECT lob.*, fy.code AS financial_year_code, l.code AS ledger_code, l.name AS ledger_name, b.name AS branch_name
     FROM ledger_opening_balances lob
     INNER JOIN financial_years fy ON fy.id = lob.financial_year_id
     INNER JOIN ledgers l ON l.id = lob.ledger_id
     LEFT JOIN branches b ON b.id = lob.branch_id
     ${whereSql}
     ORDER BY l.code ASC, lob.scope_branch_key ASC;`,
    params
  );
  return rows.map(mapOpeningBalance);
};

const normalizePagination = ({ page = 0, size = 100 } = {}) => {
  const safeSize = Math.min(100, Math.max(1, Number(size) || 100));
  const safePage = Math.max(0, Number(page) || 0);
  return {
    safePage,
    safeSize,
    safeOffset: safePage * safeSize
  };
};

const executePaginatedQuery = async (
  db,
  { fromSql, whereSql = '', selectSql, orderBySql, params = [], mapper, page = 0, size = 100 }
) => {
  const { safePage, safeSize, safeOffset } = normalizePagination({ page, size });
  const [[countRow]] = await db.execute(
    `SELECT COUNT(*) AS total ${fromSql} ${whereSql};`,
    params
  );
  const [rows] = await db.execute(
    `SELECT ${selectSql} ${fromSql} ${whereSql} ORDER BY ${orderBySql} LIMIT ? OFFSET ?;`,
    [...params, safeSize, safeOffset]
  );
  const totalItems = Number(countRow.total || 0);
  return {
    items: rows.map(mapper),
    pagination: {
      page: safePage,
      size: safeSize,
      totalItems,
      totalPages: Math.ceil(totalItems / safeSize)
    }
  };
};

const listBranchTaxProfilesPaginated = async (db, { allowedBranchIds = null, branchId = null, page = 0, size = 100 } = {}) => {
  const { safePage, safeSize } = normalizePagination({ page, size });
  const where = [];
  const params = [];
  if (branchId) {
    where.push('btp.branch_id = ?');
    params.push(branchId);
  }
  if (Array.isArray(allowedBranchIds)) {
    if (allowedBranchIds.length === 0) {
      return { items: [], pagination: { page: safePage, size: safeSize, totalItems: 0, totalPages: 0 } };
    }
    where.push(`btp.branch_id IN (${allowedBranchIds.map(() => '?').join(',')})`);
    params.push(...allowedBranchIds);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  return executePaginatedQuery(db, {
    fromSql: 'FROM branch_tax_profiles btp INNER JOIN branches b ON b.id = btp.branch_id',
    whereSql,
    selectSql: 'btp.*, b.code AS branch_code, b.name AS branch_name',
    orderBySql: 'b.name ASC, btp.id ASC',
    params,
    mapper: mapBranchTaxProfile,
    page: safePage,
    size: safeSize
  });
};

const listPolicyApprovalsPaginated = async (db, { policyKey = null, page = 0, size = 100 } = {}) => {
  const where = [];
  const params = [];
  if (policyKey) {
    where.push('apa.policy_key = ?');
    params.push(policyKey);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  return executePaginatedQuery(db, {
    fromSql: 'FROM accounting_policy_approvals apa INNER JOIN users u ON u.id = apa.approved_by_user_id LEFT JOIN financial_years fy ON fy.id = apa.effective_from_fy_id',
    whereSql,
    selectSql: 'apa.*, u.username AS approved_by_username, fy.code AS effective_from_fy_code',
    orderBySql: 'apa.approved_at_utc DESC, apa.created_at_utc DESC, apa.id ASC',
    params,
    mapper: mapPolicyApproval,
    page,
    size
  });
};

const listFinancialYearsPaginated = async (db, { status, page = 0, size = 100 } = {}) => {
  const whereSql = status ? 'WHERE status = ?' : '';
  const params = status ? [status] : [];
  return executePaginatedQuery(db, {
    fromSql: 'FROM financial_years',
    whereSql,
    selectSql: '*',
    orderBySql: 'start_date_ist DESC, id ASC',
    params,
    mapper: mapFinancialYear,
    page,
    size
  });
};

const listAccountingPeriodsPaginated = async (db, { financialYearId, status, page = 0, size = 100 } = {}) => {
  const where = [];
  const params = [];
  if (financialYearId) {
    where.push('ap.financial_year_id = ?');
    params.push(financialYearId);
  }
  if (status) {
    where.push('ap.status = ?');
    params.push(status);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  return executePaginatedQuery(db, {
    fromSql: 'FROM accounting_periods ap INNER JOIN financial_years fy ON fy.id = ap.financial_year_id',
    whereSql,
    selectSql: 'ap.*, fy.code AS financial_year_code',
    orderBySql: 'ap.start_date_ist ASC, ap.id ASC',
    params,
    mapper: mapAccountingPeriod,
    page,
    size
  });
};

const listTaxRatesPaginated = async (db, { status, taxability, page = 0, size = 100 } = {}) => {
  const where = [];
  const params = [];
  if (status) {
    where.push('status = ?');
    params.push(status);
  }
  if (taxability) {
    where.push('taxability = ?');
    params.push(taxability);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  return executePaginatedQuery(db, {
    fromSql: 'FROM tax_rates',
    whereSql,
    selectSql: '*',
    orderBySql: 'gst_rate_pct ASC, code ASC, id ASC',
    params,
    mapper: mapTaxRate,
    page,
    size
  });
};

const listAccountGroupsPaginated = async (db, { status, primaryNature, page = 0, size = 100 } = {}) => {
  const where = [];
  const params = [];
  if (status) {
    where.push('ag.status = ?');
    params.push(status);
  }
  if (primaryNature) {
    where.push('ag.primary_nature = ?');
    params.push(primaryNature);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  return executePaginatedQuery(db, {
    fromSql: 'FROM account_groups ag LEFT JOIN account_groups p ON p.id = ag.parent_id',
    whereSql,
    selectSql: 'ag.*, p.name AS parent_name',
    orderBySql: 'ag.primary_nature ASC, ag.code ASC, ag.id ASC',
    params,
    mapper: mapAccountGroup,
    page,
    size
  });
};

const listOpeningBalancesPaginated = async (db, { financialYearId, branchId = null, allowedBranchIds = null, page = 0, size = 100 } = {}) => {
  const { safePage, safeSize, safeOffset } = normalizePagination({ page, size });
  const where = [];
  const params = [];
  if (financialYearId) {
    where.push('lob.financial_year_id = ?');
    params.push(financialYearId);
  }
  if (branchId) {
    where.push('lob.branch_id = ?');
    params.push(branchId);
  }
  if (Array.isArray(allowedBranchIds)) {
    if (allowedBranchIds.length === 0) {
      return {
        items: [],
        totalDebit: '0.0000',
        totalCredit: '0.0000',
        pagination: { page: safePage, size: safeSize, totalItems: 0, totalPages: 0 }
      };
    }
    where.push(`lob.branch_id IN (${allowedBranchIds.map(() => '?').join(',')})`);
    params.push(...allowedBranchIds);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [[aggRow]] = await db.execute(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(lob.opening_debit), 0.0000) AS total_debit,
            COALESCE(SUM(lob.opening_credit), 0.0000) AS total_credit
     FROM ledger_opening_balances lob
     ${whereSql};`,
    params
  );

  const [rows] = await db.execute(
    `SELECT lob.*, fy.code AS financial_year_code, l.code AS ledger_code, l.name AS ledger_name, b.name AS branch_name
     FROM ledger_opening_balances lob
     INNER JOIN financial_years fy ON fy.id = lob.financial_year_id
     INNER JOIN ledgers l ON l.id = lob.ledger_id
     LEFT JOIN branches b ON b.id = lob.branch_id
     ${whereSql}
     ORDER BY l.code ASC, lob.scope_branch_key ASC, lob.id ASC
     LIMIT ? OFFSET ?;`,
    [...params, safeSize, safeOffset]
  );

  const totalItems = Number(aggRow.total || 0);
  return {
    items: rows.map(mapOpeningBalance),
    totalDebit: String(aggRow.total_debit),
    totalCredit: String(aggRow.total_credit),
    pagination: {
      page: safePage,
      size: safeSize,
      totalItems,
      totalPages: Math.ceil(totalItems / safeSize)
    }
  };
};

module.exports = {
  mapCompanySettings,
  mapBranchTaxProfile,
  mapPolicyApproval,
  mapFinancialYear,
  mapAccountingPeriod,
  mapTaxRate,
  mapAccountGroup,
  mapLedger,
  mapOpeningBalance,
  normalizePagination,
  getCompanySettings,
  listBranchTaxProfiles,
  listBranchTaxProfilesPaginated,
  listPolicyApprovals,
  listPolicyApprovalsPaginated,
  listActivePolicyApprovals,
  detectAccountingActivity,
  hasPostedOrActiveTransactions,
  detectFinancialYearActivity,
  listFinancialYearsWithActivity,
  listFinancialYears,
  listFinancialYearsPaginated,
  getFinancialYearById,
  listAccountingPeriods,
  listAccountingPeriodsPaginated,
  getAccountingPeriodById,
  listTaxRates,
  listTaxRatesPaginated,
  getTaxRateById,
  listAccountGroups,
  listAccountGroupsPaginated,
  getAccountGroupById,
  inspectOptionalTableColumns,
  listLedgers,
  getLedgerById,
  listOpeningBalances,
  listOpeningBalancesPaginated
};
