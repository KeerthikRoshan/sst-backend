const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const mysql = require('mysql2/promise');
const dotenv = require('dotenv');

const DISPOSABLE_DB = `_sst_m007_batch1_${Date.now()}`;

// Bind app pool strictly to an isolated disposable database BEFORE importing app/database
process.env.NODE_ENV = 'test';
process.env.TRUST_PROXY_HOPS = '1';
process.env.DB_HOST = '127.0.0.1';
process.env.DB_PORT = '3306';
process.env.DB_USER = 'root';
process.env.DB_PASSWORD = '';
process.env.DB_NAME = DISPOSABLE_DB;

dotenv.config();
if (!/^[0-9a-f]{64}$/i.test((process.env.TOTP_ENCRYPTION_KEY || '').trim())) {
  process.env.TOTP_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
}

const app = require('../src/app');
const { pool, closePool } = require('../src/config/database');
const { runMigrations } = require('../database/migrate');
const { seedBaselineRbac } = require('../database/seeds/authBaselineSeeder');
const authModel = require('../src/models/authModel');
const accountingFoundationModel = require('../src/models/accountingFoundationModel');
const { assertPoliciesReady } = require('../src/services/policyGuardService');
const { sha256Hex } = require('../src/utils/securityCrypto');

const ROOT_LOCAL_CREDS = {
  host: '127.0.0.1',
  port: 3306,
  user: 'root',
  password: ''
};

const reqJson = async (baseUrl, method, urlPath, body, headers = {}) => {
  const mergedHeaders = {
    'Content-Type': 'application/json',
    'X-Client': 'android',
    ...(['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)
      ? { 'X-SST': '1', 'Idempotency-Key': crypto.randomUUID() }
      : {}),
    ...headers
  };
  if (mergedHeaders['Idempotency-Key'] === null) {
    delete mergedHeaders['Idempotency-Key'];
  }
  const opts = {
    method,
    headers: mergedHeaders
  };
  if (body !== undefined) {
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(`${baseUrl}${urlPath}`, opts);
  const json = await res.json();
  return { status: res.status, json };
};

describe('Migration 007 Batch 1 Critical Remediation (Disposable Database)', () => {
  let server;
  let baseUrl;
  const tag = `b1_${Date.now()}`;

  let adminTok;
  let branchFinTok;
  let assignedFarmAccountingTok;
  let supervisorTok;
  let farmerTok;

  let branch1Id;
  let branch2Id;
  let farm1Id;
  let assetGroupId;
  let expenseGroupId;
  let bankLedgerBr1Id;
  let bankLedgerBr2Id;
  let cashLedgerOrgId;
  let expenseLedgerOrgId;
  let manualOffNormalOrgId;

  before(async () => {
    const adm = await mysql.createConnection(ROOT_LOCAL_CREDS);
    try {
      await adm.query(`DROP DATABASE IF EXISTS \`${DISPOSABLE_DB}\`;`);
      await adm.query(`CREATE DATABASE \`${DISPOSABLE_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`);
    } finally {
      await adm.end();
    }

    await runMigrations({
      ...ROOT_LOCAL_CREDS,
      database: DISPOSABLE_DB,
      silent: true
    });
    await seedBaselineRbac(pool);

    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;

    // Create isolated branches, category, farm, roles, users, and test ledgers
    branch1Id = crypto.randomUUID();
    branch2Id = crypto.randomUUID();
    const farmCatId = crypto.randomUUID();
    farm1Id = crypto.randomUUID();
    await pool.execute(
      'INSERT INTO branches (id, code, name, status) VALUES (?, ?, ?, ?), (?, ?, ?, ?);',
      [branch1Id, `${tag}_BR1`, 'Batch1 Branch 1', 'ACTIVE', branch2Id, `${tag}_BR2`, 'Batch1 Branch 2', 'ACTIVE']
    );
    await pool.execute(
      'INSERT INTO farm_categories (id, code, name, status) VALUES (?, ?, ?, ?);',
      [farmCatId, `${tag}_FC`, 'Broiler Category', 'ACTIVE']
    );
    await pool.execute(
      'INSERT INTO farms (id, branch_id, category_id, code, name, status) VALUES (?, ?, ?, ?, ?, ?);',
      [farm1Id, branch1Id, farmCatId, `${tag}_F1`, 'Batch1 Farm 1', 'ACTIVE']
    );

    const branchFinRoleId = crypto.randomUUID();
    const assignedFarmAcctRoleId = crypto.randomUUID();
    await pool.execute(
      `INSERT INTO roles (id, code, name, description, is_wildcard_admin, scope_mode, is_system, status)
       VALUES
       (?, ?, 'Test Branch Accountant', 'Branch scope finance', 0, 'BRANCH', 0, 'ACTIVE'),
       (?, ?, 'Test Assigned Farm Acct', 'Farm scope test role', 0, 'ASSIGNED_FARM', 0, 'ACTIVE');`,
      [branchFinRoleId, `${tag}_BR_FIN`, assignedFarmAcctRoleId, `${tag}_AF_ACCT`]
    );

    await pool.execute(
      `INSERT INTO role_permissions (role_id, permission_id)
       SELECT ?, id FROM permissions WHERE perm_key IN (
         'accounting.settings.view', 'accounting.settings.manage',
         'accounting.coa.view', 'accounting.coa.manage',
         'accounting.opening_balances.view', 'accounting.opening_balances.manage'
       );`,
      [branchFinRoleId]
    );
    await pool.execute(
      `INSERT INTO role_permissions (role_id, permission_id)
       SELECT ?, id FROM permissions WHERE perm_key IN (
         'accounting.settings.view', 'accounting.settings.manage',
         'accounting.coa.view', 'accounting.coa.manage',
         'accounting.opening_balances.view', 'accounting.opening_balances.manage'
       );`,
      [assignedFarmAcctRoleId]
    );

    const [[superAdminRole]] = await pool.execute("SELECT id FROM roles WHERE code = 'SUPER_ADMIN' LIMIT 1;");
    const [[supervisorRole]] = await pool.execute("SELECT id FROM roles WHERE code = 'SUPERVISOR' LIMIT 1;");
    const [[farmerRole]] = await pool.execute("SELECT id FROM roles WHERE code = 'FARMER' LIMIT 1;");

    const hash = await bcrypt.hash('Batch1Test#1', 10);
    const adminId = crypto.randomUUID();
    const branchFinId = crypto.randomUUID();
    const assignedFarmUserId = crypto.randomUUID();
    const supUserId = crypto.randomUUID();
    const farmerUserId = crypto.randomUUID();

    await pool.execute(
      `INSERT INTO users (id, username, full_name, phone, password_hash, role_id, primary_branch_id, status, must_change_password)
       VALUES
       (?, ?, 'Batch1 Admin', '9811000001', ?, ?, NULL, 'ACTIVE', 0),
       (?, ?, 'Batch1 Branch Finance', '9811000002', ?, ?, ?, 'ACTIVE', 0),
       (?, ?, 'Batch1 Farm Acct', '9811000003', ?, ?, ?, 'ACTIVE', 0),
       (?, ?, 'Batch1 Supervisor', '9811000004', ?, ?, ?, 'ACTIVE', 0),
       (?, ?, 'Batch1 Farmer', '9811000005', ?, ?, ?, 'ACTIVE', 0);`,
      [
        adminId, `${tag}_adm`, hash, superAdminRole.id,
        branchFinId, `${tag}_fin`, hash, branchFinRoleId, branch1Id,
        assignedFarmUserId, `${tag}_af`, hash, assignedFarmAcctRoleId, branch1Id,
        supUserId, `${tag}_sup`, hash, supervisorRole.id, branch1Id,
        farmerUserId, `${tag}_frm`, hash, farmerRole.id, branch1Id
      ]
    );

    await pool.execute(
      'INSERT INTO user_branch_assignments (user_id, branch_id, is_active) VALUES (?, ?, 1), (?, ?, 1);',
      [branchFinId, branch1Id, assignedFarmUserId, branch1Id]
    );
    await pool.execute(
      'INSERT INTO user_farm_assignments (user_id, branch_id, farm_id, is_active) VALUES (?, ?, ?, 1), (?, ?, ?, 1), (?, ?, ?, 1);',
      [assignedFarmUserId, branch1Id, farm1Id, supUserId, branch1Id, farm1Id, farmerUserId, branch1Id, farm1Id]
    );

    const makeToken = async (userId, accountType = 'ADMIN') => {
      const tok = `ssta_${crypto.randomBytes(14).toString('hex')}`;
      await authModel.createAuthSession(pool, {
        sessionId: crypto.randomUUID(),
        userId,
        tokenFamilyId: crypto.randomUUID(),
        accessTokenHash: sha256Hex(tok),
        refreshTokenHash: sha256Hex(`sstr_${crypto.randomBytes(14).toString('hex')}`),
        clientType: 'android',
        accountType,
        accessTtlMinutes: 15,
        refreshTtlDays: 7
      });
      return tok;
    };

    adminTok = await makeToken(adminId, 'ADMIN');
    branchFinTok = await makeToken(branchFinId, null);
    assignedFarmAccountingTok = await makeToken(assignedFarmUserId, null);
    supervisorTok = await makeToken(supUserId, null);
    farmerTok = await makeToken(farmerUserId, 'FARMER');

    const [[bankGrp]] = await pool.execute("SELECT id FROM account_groups WHERE code = 'BANK_ACCOUNTS' LIMIT 1;");
    const [[cashGrp]] = await pool.execute("SELECT id FROM account_groups WHERE code = 'CASH_IN_HAND' LIMIT 1;");
    const [[expGrp]] = await pool.execute("SELECT id FROM account_groups WHERE code = 'INDIRECT_EXPENSES' LIMIT 1;");
    assetGroupId = bankGrp.id;
    expenseGroupId = expGrp.id;

    bankLedgerBr1Id = crypto.randomUUID();
    bankLedgerBr2Id = crypto.randomUUID();
    cashLedgerOrgId = crypto.randomUUID();
    expenseLedgerOrgId = crypto.randomUUID();
    manualOffNormalOrgId = crypto.randomUUID();

    await pool.execute(
      `INSERT INTO ledgers (id, group_id, branch_id, code, name, ledger_role, party_type, party_id, allow_manual_posting, is_system, status)
       VALUES
       (?, ?, ?, ?, 'Branch 1 Bank', 'BANK', 'NONE', NULL, 1, 0, 'ACTIVE'),
       (?, ?, ?, ?, 'Branch 2 Bank', 'BANK', 'NONE', NULL, 1, 0, 'ACTIVE'),
       (?, ?, NULL, ?, 'HO Main Cash', 'CASH', 'NONE', NULL, 1, 0, 'ACTIVE'),
       (?, ?, NULL, ?, 'Office Rent Expense', 'NORMAL', 'NONE', NULL, 1, 0, 'ACTIVE'),
       (?, ?, NULL, ?, 'Restricted Manual Off Normal', 'NORMAL', 'NONE', NULL, 0, 0, 'ACTIVE');`,
      [
        bankLedgerBr1Id, assetGroupId, branch1Id, `${tag}_BNK1`,
        bankLedgerBr2Id, assetGroupId, branch2Id, `${tag}_BNK2`,
        cashLedgerOrgId, cashGrp.id, `${tag}_CASH_HO`,
        expenseLedgerOrgId, expenseGroupId, `${tag}_EXP_RENT`,
        manualOffNormalOrgId, cashGrp.id, `${tag}_NO_MANUAL`
      ]
    );
  });

  after(async () => {
    try {
      if (server) {
        await new Promise((resolve) => server.close(resolve));
      }
      await closePool();
    } finally {
      const adm = await mysql.createConnection(ROOT_LOCAL_CREDS);
      try {
        await adm.query(`DROP DATABASE IF EXISTS \`${DISPOSABLE_DB}\`;`);
      } finally {
        await adm.end();
      }
    }
  });

  it('Fix A: Structural policy approval bypass guards, closed/locked period detection & 409 posting block', async () => {
    // 1. Unapproved/provisional policies continue returning HTTP 409 when posting readiness is checked
    await assert.rejects(() => assertPoliciesReady(pool), (err) => err.statusCode === 409);

    // 2. Prior approval with NULL effectiveFromFyId before any accounting activity exists succeeds cleanly
    const initialA02 = await reqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/policy-approvals',
      {
        policyKey: 'ACCT-02',
        approvedValue: 'INVOICE',
        approvalReferenceNo: 'B1-INIT-A02',
        approvalNotes: 'Initial approval before any FY/transactions with NULL effectiveFromFyId'
      },
      { Authorization: `Bearer ${adminTok}`, 'Idempotency-Key': crypto.randomUUID() }
    );
    assert.equal(initialA02.status, 201);
    assert.equal(initialA02.json.data.approval.effectiveFromFyId, null);

    // Create FY0 (historical/earlier), FY1 (current active), FY2 (future clean OPEN)
    const fy0 = (await reqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/financial-years',
      { code: `${tag}_FY2526`, startDateIst: '2025-04-01', endDateIst: '2026-03-31' },
      { Authorization: `Bearer ${adminTok}` }
    )).json.data.financialYear;

    const fy1 = (await reqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/financial-years',
      { code: `${tag}_FY2627`, startDateIst: '2026-04-01', endDateIst: '2027-03-31' },
      { Authorization: `Bearer ${adminTok}` }
    )).json.data.financialYear;

    const fy2 = (await reqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/financial-years',
      { code: `${tag}_FY2728`, startDateIst: '2027-04-01', endDateIst: '2028-03-31' },
      { Authorization: `Bearer ${adminTok}` }
    )).json.data.financialYear;

    // 3. Closed or locked period detection activates accounting activity detection
    const period1 = (await reqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/periods',
      { financialYearId: fy1.id, periodCode: '2026-04', startDateIst: '2026-04-01', endDateIst: '2026-04-30' },
      { Authorization: `Bearer ${adminTok}` }
    )).json.data.period;

    const softLock = await reqJson(
      baseUrl,
      'PATCH',
      `/api/v1/accounting/periods/${period1.id}`,
      { version: period1.version, status: 'SOFT_LOCKED' },
      { Authorization: `Bearer ${adminTok}` }
    );
    assert.equal(softLock.status, 200);

    const activityAfterLock = await accountingFoundationModel.detectAccountingActivity(pool);
    assert.equal(activityAfterLock.hasActivity, true);
    assert.ok(activityAfterLock.reasons.includes('LOCKED_OR_CLOSED_PERIOD'));

    // 4. No previous approval + existing accounting activity -> missing effectiveFromFyId blocked (409)
    const noPriorMissingFy = await reqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/policy-approvals',
      {
        policyKey: 'ACCT-01',
        approvedValue: 'FIFO',
        approvalReferenceNo: 'B1-NOPRIOR-1',
        approvalNotes: 'No prior approval row + missing effectiveFromFyId'
      },
      { Authorization: `Bearer ${adminTok}`, 'Idempotency-Key': crypto.randomUUID() }
    );
    assert.equal(noPriorMissingFy.status, 409);

    // 5. No previous approval + existing accounting activity -> targeting active FY1 blocked (409)
    const noPriorActiveFy = await reqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/policy-approvals',
      {
        policyKey: 'ACCT-01',
        approvedValue: 'FIFO',
        approvalReferenceNo: 'B1-NOPRIOR-2',
        approvalNotes: 'Attempt structural change in already-active FY1',
        effectiveFromFyId: fy1.id
      },
      { Authorization: `Bearer ${adminTok}`, 'Idempotency-Key': crypto.randomUUID() }
    );
    assert.equal(noPriorActiveFy.status, 409);

    // 6. Previous approval with NULL effective FY -> missing effectiveFromFyId blocked (409)
    const prevNullMissingFy = await reqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/policy-approvals',
      {
        policyKey: 'ACCT-02',
        approvedValue: 'GRN_ACCRUAL',
        approvalReferenceNo: 'B1-PREVNULL-1',
        approvalNotes: 'Previous NULL FY missing effectiveFromFyId'
      },
      { Authorization: `Bearer ${adminTok}`, 'Idempotency-Key': crypto.randomUUID() }
    );
    assert.equal(prevNullMissingFy.status, 409);

    // 7. Previous approval with NULL effective FY -> targeting active FY1 blocked (409)
    const prevNullActiveFy = await reqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/policy-approvals',
      {
        policyKey: 'ACCT-02',
        approvedValue: 'GRN_ACCRUAL',
        approvalReferenceNo: 'B1-PREVNULL-2',
        approvalNotes: 'Previous NULL FY targeting active FY1',
        effectiveFromFyId: fy1.id
      },
      { Authorization: `Bearer ${adminTok}`, 'Idempotency-Key': crypto.randomUUID() }
    );
    assert.equal(prevNullActiveFy.status, 409);

    // 8. Retroactive earlier FY0 while FY1 already has activity -> blocked (409)
    const retroactiveFy0 = await reqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/policy-approvals',
      {
        policyKey: 'ACCT-02',
        approvedValue: 'GRN_ACCRUAL',
        approvalReferenceNo: 'B1-RETRO-0',
        approvalNotes: 'Retroactive FY0 attempt',
        effectiveFromFyId: fy0.id
      },
      { Authorization: `Bearer ${adminTok}`, 'Idempotency-Key': crypto.randomUUID() }
    );
    assert.equal(retroactiveFy0.status, 409);

    // 9. Valid future OPEN empty FY2 -> succeeds (201) & preserves supersession history + audit log
    const validFutureFy2 = await reqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/policy-approvals',
      {
        policyKey: 'ACCT-02',
        approvedValue: 'GRN_ACCRUAL',
        approvalReferenceNo: 'B1-FUTURE-FY2',
        approvalNotes: 'Approved prospectively from FY2',
        effectiveFromFyId: fy2.id
      },
      { Authorization: `Bearer ${adminTok}`, 'Idempotency-Key': crypto.randomUUID() }
    );
    assert.equal(validFutureFy2.status, 201);
    assert.equal(validFutureFy2.json.data.approval.previousValue, 'INVOICE');
    assert.equal(validFutureFy2.json.data.approval.approvedValue, 'GRN_ACCRUAL');
    assert.equal(validFutureFy2.json.data.approval.transactionsExistedAtChange, true);

    const history = await accountingFoundationModel.listPolicyApprovals(pool, { policyKey: 'ACCT-02' });
    assert.equal(history.length, 2);
    assert.equal(history.filter((h) => h.isCurrentActive).length, 1);

    // Remaining unapproved policies must still block posting with HTTP 409
    await assert.rejects(() => assertPoliciesReady(pool), (err) => err.statusCode === 409);
  });

  it('Fix B: Financial-year date update integrity & concurrent version conflict', async () => {
    const fyEmpty = (await reqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/financial-years',
      { code: `${tag}_FY_B`, startDateIst: '2029-04-01', endDateIst: '2030-03-31' },
      { Authorization: `Bearer ${adminTok}` }
    )).json.data.financialYear;

    // 1. Valid date update without dependent records
    const validUpdate = await reqJson(
      baseUrl,
      'PATCH',
      `/api/v1/accounting/financial-years/${fyEmpty.id}`,
      { version: fyEmpty.version, endDateIst: '2030-04-30' },
      { Authorization: `Bearer ${adminTok}` }
    );
    assert.equal(validUpdate.status, 200);
    assert.equal(validUpdate.json.data.financialYear.endDateIst, '2030-04-30');
    assert.equal(validUpdate.json.data.financialYear.version, 2);

    // 2. Concurrent / conflicting FY updates with identical version -> strictly 1 succeeds, 1 conflicts (409)
    const [u1, u2] = await Promise.all([
      reqJson(
        baseUrl,
        'PATCH',
        `/api/v1/accounting/financial-years/${fyEmpty.id}`,
        { version: 2, endDateIst: '2030-03-31' },
        { Authorization: `Bearer ${adminTok}` }
      ),
      reqJson(
        baseUrl,
        'PATCH',
        `/api/v1/accounting/financial-years/${fyEmpty.id}`,
        { version: 2, endDateIst: '2030-05-31' },
        { Authorization: `Bearer ${adminTok}` }
      )
    ]);
    assert.deepEqual([u1.status, u2.status].sort((a, b) => a - b), [200, 409]);

    const currentFyB = u1.status === 200 ? u1.json.data.financialYear : u2.json.data.financialYear;

    // Create child period in Dec 2029 & opening balance on 2029-04-01
    const childPeriod = await reqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/periods',
      { financialYearId: fyEmpty.id, periodCode: '2029-12', startDateIst: '2029-12-01', endDateIst: '2029-12-31' },
      { Authorization: `Bearer ${adminTok}` }
    );
    assert.equal(childPeriod.status, 201);

    // 3. Shrinking FY endDateIst below child accounting period -> rejected 409 with error code
    const shrinkPeriodConflict = await reqJson(
      baseUrl,
      'PATCH',
      `/api/v1/accounting/financial-years/${fyEmpty.id}`,
      { version: currentFyB.version, endDateIst: '2029-10-31' },
      { Authorization: `Bearer ${adminTok}` }
    );
    assert.equal(shrinkPeriodConflict.status, 409);
    assert.equal(shrinkPeriodConflict.json.errors.code, 'FY_DATES_CONFLICT_PERIODS');

    // Add an opening balance dated 2029-04-01
    const obCreate = await reqJson(
      baseUrl,
      'PUT',
      '/api/v1/accounting/opening-balances',
      {
        financialYearId: fyEmpty.id,
        ledgerId: cashLedgerOrgId,
        branchId: null,
        openingDebit: '5000.0000',
        openingCredit: '0.0000',
        asOfDateIst: '2029-04-01'
      },
      { Authorization: `Bearer ${adminTok}`, 'Idempotency-Key': crypto.randomUUID() }
    );
    assert.equal(obCreate.status, 200);

    // 4. Moving startDateIst beyond existing opening-balance date -> rejected 409
    const moveStartConflict = await reqJson(
      baseUrl,
      'PATCH',
      `/api/v1/accounting/financial-years/${fyEmpty.id}`,
      { version: currentFyB.version, startDateIst: '2029-05-01' },
      { Authorization: `Bearer ${adminTok}` }
    );
    assert.equal(moveStartConflict.status, 409);
    assert.equal(moveStartConflict.json.errors.code, 'FY_DATES_CONFLICT_OPENING_BALANCES');

    // 5. Attempting FY date changes after opening balances are LOCKED_BALANCED -> rejected 409
    await pool.execute("UPDATE company_settings SET opening_balances_status = 'LOCKED_BALANCED' WHERE singleton_key = 1;");
    try {
      const lockedConflict = await reqJson(
        baseUrl,
        'PATCH',
        `/api/v1/accounting/financial-years/${fyEmpty.id}`,
        { version: currentFyB.version, endDateIst: '2030-03-30' },
        { Authorization: `Bearer ${adminTok}` }
      );
      assert.equal(lockedConflict.status, 409);
      assert.equal(lockedConflict.json.errors.code, 'FY_DATES_LOCKED_OPENING_BALANCES');
    } finally {
      await pool.execute("UPDATE company_settings SET opening_balances_status = 'DRAFT' WHERE singleton_key = 1;");
    }
  });

  it('Fix C: Opening-balance optimistic concurrency, date bounds & ledger eligibility', async () => {
    const fyOb = (await reqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/financial-years',
      { code: `${tag}_FY_C`, startDateIst: '2031-04-01', endDateIst: '2032-03-31' },
      { Authorization: `Bearer ${adminTok}` }
    )).json.data.financialYear;

    // 1. Date before FY start -> 422
    const dateBefore = await reqJson(
      baseUrl,
      'PUT',
      '/api/v1/accounting/opening-balances',
      {
        financialYearId: fyOb.id,
        ledgerId: bankLedgerBr1Id,
        branchId: branch1Id,
        openingDebit: '1000.0000',
        openingCredit: '0.0000',
        asOfDateIst: '2031-03-31'
      },
      { Authorization: `Bearer ${branchFinTok}`, 'Idempotency-Key': crypto.randomUUID() }
    );
    assert.equal(dateBefore.status, 422);
    assert.equal(dateBefore.json.errors.code, 'OPENING_BALANCE_DATE_OUTSIDE_FY');

    // 2. Date after FY end -> 422
    const dateAfter = await reqJson(
      baseUrl,
      'PUT',
      '/api/v1/accounting/opening-balances',
      {
        financialYearId: fyOb.id,
        ledgerId: bankLedgerBr1Id,
        branchId: branch1Id,
        openingDebit: '1000.0000',
        openingCredit: '0.0000',
        asOfDateIst: '2032-04-01'
      },
      { Authorization: `Bearer ${branchFinTok}`, 'Idempotency-Key': crypto.randomUUID() }
    );
    assert.equal(dateAfter.status, 422);
    assert.equal(dateAfter.json.errors.code, 'OPENING_BALANCE_DATE_OUTSIDE_FY');

    // 3. Ineligible system control / inventory control / unbilled GRN clearing / P&L / non-manual ledgers -> 422
    const [[sysInv]] = await pool.execute("SELECT id FROM ledgers WHERE code = 'SYS_INVENTORY_CONTROL' LIMIT 1;");
    const [[sysGrn]] = await pool.execute("SELECT id FROM ledgers WHERE code = 'SYS_UNBILLED_GRN_CLEARING' LIMIT 1;");
    for (const badLedgerId of [sysInv.id, sysGrn.id, expenseLedgerOrgId, manualOffNormalOrgId]) {
      const badRes = await reqJson(
        baseUrl,
        'PUT',
        '/api/v1/accounting/opening-balances',
        {
          financialYearId: fyOb.id,
          ledgerId: badLedgerId,
          branchId: null,
          openingDebit: '500.0000',
          openingCredit: '0.0000',
          asOfDateIst: '2031-04-01'
        },
        { Authorization: `Bearer ${adminTok}`, 'Idempotency-Key': crypto.randomUUID() }
      );
      assert.equal(badRes.status, 422);
    }

    // 4. Valid opening-balance draft creation (initial insert succeeds without version; returns version = 1)
    const createKey = crypto.randomUUID();
    const createdOb = await reqJson(
      baseUrl,
      'PUT',
      '/api/v1/accounting/opening-balances',
      {
        financialYearId: fyOb.id,
        ledgerId: bankLedgerBr1Id,
        branchId: branch1Id,
        openingDebit: '25000.2500',
        openingCredit: '0.0000',
        asOfDateIst: '2031-04-01'
      },
      { Authorization: `Bearer ${branchFinTok}`, 'Idempotency-Key': createKey }
    );
    assert.equal(createdOb.status, 200);
    assert.equal(createdOb.json.data.openingBalance.version, 1);
    assert.equal(createdOb.json.data.openingBalance.openingDebit, '25000.2500');

    // Idempotency replay returns identical record
    const replayOb = await reqJson(
      baseUrl,
      'PUT',
      '/api/v1/accounting/opening-balances',
      {
        financialYearId: fyOb.id,
        ledgerId: bankLedgerBr1Id,
        branchId: branch1Id,
        openingDebit: '25000.2500',
        openingCredit: '0.0000',
        asOfDateIst: '2031-04-01'
      },
      { Authorization: `Bearer ${branchFinTok}`, 'Idempotency-Key': createKey }
    );
    assert.equal(replayOb.status, 200);
    assert.equal(replayOb.json.data.openingBalance.id, createdOb.json.data.openingBalance.id);

    // 5. Missing version on update -> 422
    const missingVer = await reqJson(
      baseUrl,
      'PUT',
      '/api/v1/accounting/opening-balances',
      {
        financialYearId: fyOb.id,
        ledgerId: bankLedgerBr1Id,
        branchId: branch1Id,
        openingDebit: '26000.0000',
        openingCredit: '0.0000',
        asOfDateIst: '2031-04-01'
      },
      { Authorization: `Bearer ${branchFinTok}`, 'Idempotency-Key': crypto.randomUUID() }
    );
    assert.equal(missingVer.status, 422);
    assert.equal(missingVer.json.errors.code, 'OPENING_BALANCE_VERSION_REQUIRED');

    // 6. Stale version -> 409
    const staleVer = await reqJson(
      baseUrl,
      'PUT',
      '/api/v1/accounting/opening-balances',
      {
        financialYearId: fyOb.id,
        ledgerId: bankLedgerBr1Id,
        branchId: branch1Id,
        openingDebit: '26000.0000',
        openingCredit: '0.0000',
        asOfDateIst: '2031-04-01',
        version: 99
      },
      { Authorization: `Bearer ${branchFinTok}`, 'Idempotency-Key': crypto.randomUUID() }
    );
    assert.equal(staleVer.status, 409);
    assert.equal(staleVer.json.errors.code, 'OPENING_BALANCE_VERSION_CONFLICT');

    // 7. Correct version -> 200 & version increments to 2
    const validUpdate = await reqJson(
      baseUrl,
      'PUT',
      '/api/v1/accounting/opening-balances',
      {
        financialYearId: fyOb.id,
        ledgerId: bankLedgerBr1Id,
        branchId: branch1Id,
        openingDebit: '27500.7500',
        openingCredit: '0.0000',
        asOfDateIst: '2031-04-01',
        version: 1
      },
      { Authorization: `Bearer ${branchFinTok}`, 'Idempotency-Key': crypto.randomUUID() }
    );
    assert.equal(validUpdate.status, 200);
    assert.equal(validUpdate.json.data.openingBalance.version, 2);

    // 8. Concurrent updates with distinct Idempotency-Keys & identical version 2 -> strictly 1 succeeds, 1 fails 409
    const [c1, c2] = await Promise.all([
      reqJson(
        baseUrl,
        'PUT',
        '/api/v1/accounting/opening-balances',
        {
          financialYearId: fyOb.id,
          ledgerId: bankLedgerBr1Id,
          branchId: branch1Id,
          openingDebit: '28000.0000',
          openingCredit: '0.0000',
          asOfDateIst: '2031-04-01',
          version: 2
        },
        { Authorization: `Bearer ${branchFinTok}`, 'Idempotency-Key': crypto.randomUUID() }
      ),
      reqJson(
        baseUrl,
        'PUT',
        '/api/v1/accounting/opening-balances',
        {
          financialYearId: fyOb.id,
          ledgerId: bankLedgerBr1Id,
          branchId: branch1Id,
          openingDebit: '29000.0000',
          openingCredit: '0.0000',
          asOfDateIst: '2031-04-01',
          version: 2
        },
        { Authorization: `Bearer ${branchFinTok}`, 'Idempotency-Key': crypto.randomUUID() }
      )
    ]);
    assert.deepEqual([c1.status, c2.status].sort((a, b) => a - b), [200, 409]);
  });

  it('Fix D: Strict branch scope enforcement, ASSIGNED_FARM denial & farm workflow preservation', async () => {
    const fyScope = (await reqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/financial-years',
      { code: `${tag}_FY_D`, startDateIst: '2033-04-01', endDateIst: '2034-03-31' },
      { Authorization: `Bearer ${adminTok}` }
    )).json.data.financialYear;

    // 1. SUPER_ADMIN organisation access across branch1, branch2, and ORG (null)
    assert.equal(
      (await reqJson(
        baseUrl,
        'PUT',
        `/api/v1/accounting/branch-tax-profiles/${branch2Id}`,
        { stateCode: '33', gstRegistrationType: 'REGULAR' },
        { Authorization: `Bearer ${adminTok}` }
      )).status,
      200
    );
    assert.equal(
      (await reqJson(
        baseUrl,
        'PUT',
        '/api/v1/accounting/opening-balances',
        {
          financialYearId: fyScope.id,
          ledgerId: cashLedgerOrgId,
          branchId: null,
          openingDebit: '100.0000',
          openingCredit: '0.0000',
          asOfDateIst: '2033-04-01'
        },
        { Authorization: `Bearer ${adminTok}`, 'Idempotency-Key': crypto.randomUUID() }
      )).status,
      200
    );

    // 2. Authorized branch-scoped access (branch1 allowed; ORG and branch2 forbidden + filtered out)
    assert.equal(
      (await reqJson(
        baseUrl,
        'PUT',
        `/api/v1/accounting/branch-tax-profiles/${branch1Id}`,
        { stateCode: '33', gstRegistrationType: 'REGULAR' },
        { Authorization: `Bearer ${branchFinTok}` }
      )).status,
      200
    );
    assert.equal(
      (await reqJson(
        baseUrl,
        'PUT',
        '/api/v1/accounting/opening-balances',
        {
          financialYearId: fyScope.id,
          ledgerId: bankLedgerBr1Id,
          branchId: branch1Id,
          openingDebit: '200.0000',
          openingCredit: '0.0000',
          asOfDateIst: '2033-04-01'
        },
        { Authorization: `Bearer ${branchFinTok}`, 'Idempotency-Key': crypto.randomUUID() }
      )).status,
      200
    );

    const obListBranch = await reqJson(
      baseUrl,
      'GET',
      `/api/v1/accounting/opening-balances?financialYearId=${fyScope.id}`,
      undefined,
      { Authorization: `Bearer ${branchFinTok}` }
    );
    assert.equal(obListBranch.status, 200);
    // Branch user sees ONLY branch1 rows, never ORG (branchId: null) or branch2 rows
    assert.equal(obListBranch.json.data.openingBalances.length, 1);
    assert.equal(obListBranch.json.data.openingBalances[0].branchId, branch1Id);

    // 3. Unauthorized branch access -> 403
    assert.equal(
      (await reqJson(
        baseUrl,
        'PUT',
        `/api/v1/accounting/branch-tax-profiles/${branch2Id}`,
        { stateCode: '33', gstRegistrationType: 'REGULAR' },
        { Authorization: `Bearer ${branchFinTok}` }
      )).status,
      403
    );
    assert.equal(
      (await reqJson(
        baseUrl,
        'GET',
        `/api/v1/accounting/opening-balances?branchId=${branch2Id}`,
        undefined,
        { Authorization: `Bearer ${branchFinTok}` }
      )).status,
      403
    );
    assert.equal(
      (await reqJson(
        baseUrl,
        'PUT',
        '/api/v1/accounting/opening-balances',
        {
          financialYearId: fyScope.id,
          ledgerId: bankLedgerBr2Id,
          branchId: branch2Id,
          openingDebit: '300.0000',
          openingCredit: '0.0000',
          asOfDateIst: '2033-04-01'
        },
        { Authorization: `Bearer ${branchFinTok}`, 'Idempotency-Key': crypto.randomUUID() }
      )).status,
      403
    );

    // 4. ASSIGNED_FARM user attempting branch accounting access (even with accounting perms in test role) -> 403 everywhere
    assert.equal(
      (await reqJson(
        baseUrl,
        'GET',
        '/api/v1/accounting/branch-tax-profiles',
        undefined,
        { Authorization: `Bearer ${assignedFarmAccountingTok}` }
      )).status,
      403
    );
    assert.equal(
      (await reqJson(
        baseUrl,
        'PUT',
        `/api/v1/accounting/branch-tax-profiles/${branch1Id}`,
        { stateCode: '33', gstRegistrationType: 'REGULAR' },
        { Authorization: `Bearer ${assignedFarmAccountingTok}` }
      )).status,
      403
    );
    assert.equal(
      (await reqJson(
        baseUrl,
        'GET',
        '/api/v1/accounting/ledgers',
        undefined,
        { Authorization: `Bearer ${assignedFarmAccountingTok}` }
      )).status,
      403
    );
    assert.equal(
      (await reqJson(
        baseUrl,
        'POST',
        '/api/v1/accounting/ledgers',
        { groupId: assetGroupId, branchId: branch1Id, code: `${tag}_AF_LED`, name: 'Blocked Farm Branch Ledger' },
        { Authorization: `Bearer ${assignedFarmAccountingTok}` }
      )).status,
      403
    );
    assert.equal(
      (await reqJson(
        baseUrl,
        'GET',
        '/api/v1/accounting/opening-balances',
        undefined,
        { Authorization: `Bearer ${assignedFarmAccountingTok}` }
      )).status,
      403
    );
    assert.equal(
      (await reqJson(
        baseUrl,
        'PUT',
        '/api/v1/accounting/opening-balances',
        {
          financialYearId: fyScope.id,
          ledgerId: bankLedgerBr1Id,
          branchId: branch1Id,
          openingDebit: '100.0000',
          openingCredit: '0.0000',
          asOfDateIst: '2033-04-01'
        },
        { Authorization: `Bearer ${assignedFarmAccountingTok}`, 'Idempotency-Key': crypto.randomUUID() }
      )).status,
      403
    );

    // 5. Verify FARMER / SUPERVISOR roles retain ZERO accounting permissions & farm workflows work unaffected
    const [farmAcctPerms] = await pool.execute(
      `SELECT r.code, p.perm_key
       FROM role_permissions rp
       INNER JOIN roles r ON r.id = rp.role_id
       INNER JOIN permissions p ON p.id = rp.permission_id
       WHERE r.code IN ('FARMER', 'SUPERVISOR', 'BRANCH_MANAGER', 'MD')
         AND p.perm_key LIKE 'accounting.%';`
    );
    assert.equal(farmAcctPerms.length, 0);

    const supFarms = await reqJson(baseUrl, 'GET', '/api/v1/farms', undefined, { Authorization: `Bearer ${supervisorTok}` });
    assert.equal(supFarms.status, 200);
    assert.equal(supFarms.json.data.items.length, 1);

    const supFarmDetail = await reqJson(baseUrl, 'GET', `/api/v1/farms/${farm1Id}`, undefined, { Authorization: `Bearer ${supervisorTok}` });
    assert.equal(supFarmDetail.status, 200);
    assert.equal(supFarmDetail.json.data.farm.id, farm1Id);

    const farmerFarms = await reqJson(baseUrl, 'GET', '/api/v1/farms', undefined, { Authorization: `Bearer ${farmerTok}` });
    assert.equal(farmerFarms.status, 200);
    assert.equal(farmerFarms.json.data.items.length, 1);

    const farmerBlockedAcct = await reqJson(
      baseUrl,
      'GET',
      '/api/v1/accounting/company-settings',
      undefined,
      { Authorization: `Bearer ${farmerTok}` }
    );
    assert.equal(farmerBlockedAcct.status, 403);
  });
});
