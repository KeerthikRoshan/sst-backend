const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const mysql = require('mysql2/promise');
const dotenv = require('dotenv');

const DISPOSABLE_DB = `_sst_m007_batch2_${Date.now()}`;

// Bind app/database pool strictly to isolated disposable database BEFORE importing src/app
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
const { runMasterAccountingBackfill } = require('../src/services/accountingBackfillService');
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

describe('Migration 007 Batch 2 High-Priority Accounting Integrity (Disposable Database)', () => {
  let server;
  let baseUrl;
  const tag = `b2_${Date.now()}`;

  let adminTok;
  let branch1Id;
  let branch2Id;
  let assetGroupId;
  let liabilityGroupId;
  let expenseGroupId;

  let activeSupplierId;
  let inactiveSupplierId;
  let activeFarmId;
  let inactiveFarmId;
  let activeFarmerId;
  let inactiveFarmerId;
  let nonFarmerUserId;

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

    branch1Id = crypto.randomUUID();
    branch2Id = crypto.randomUUID();
    await pool.execute(
      'INSERT INTO branches (id, code, name, status) VALUES (?, ?, ?, ?), (?, ?, ?, ?);',
      [branch1Id, `${tag}_BR1`, 'Batch2 Branch 1', 'ACTIVE', branch2Id, `${tag}_BR2`, 'Batch2 Branch 2', 'ACTIVE']
    );

    const farmCatId = crypto.randomUUID();
    await pool.execute(
      'INSERT INTO farm_categories (id, code, name, status) VALUES (?, ?, ?, ?);',
      [farmCatId, `${tag}_FC`, 'Broiler', 'ACTIVE']
    );

    activeFarmId = crypto.randomUUID();
    inactiveFarmId = crypto.randomUUID();
    await pool.execute(
      'INSERT INTO farms (id, branch_id, category_id, code, name, status) VALUES (?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?);',
      [
        activeFarmId, branch1Id, farmCatId, `${tag}_AF`, 'Active Farm', 'ACTIVE',
        inactiveFarmId, branch1Id, farmCatId, `${tag}_IF`, 'Inactive Farm', 'INACTIVE'
      ]
    );

    activeSupplierId = crypto.randomUUID();
    inactiveSupplierId = crypto.randomUUID();
    await pool.execute(
      'INSERT INTO suppliers (id, branch_id, code, name, status) VALUES (?, ?, ?, ?, ?), (?, ?, ?, ?, ?);',
      [
        activeSupplierId, branch1Id, `${tag}_ASUP`, 'Active Supplier', 'ACTIVE',
        inactiveSupplierId, branch1Id, `${tag}_ISUP`, 'Inactive Supplier', 'INACTIVE'
      ]
    );

    const [[superAdminRole]] = await pool.execute("SELECT id FROM roles WHERE code = 'SUPER_ADMIN' LIMIT 1;");
    const [[farmerRole]] = await pool.execute("SELECT id FROM roles WHERE code = 'FARMER' LIMIT 1;");
    const [[mgrRole]] = await pool.execute("SELECT id FROM roles WHERE code = 'BRANCH_MANAGER' LIMIT 1;");

    const hash = await bcrypt.hash('Batch2Test#1', 10);
    const adminId = crypto.randomUUID();
    activeFarmerId = crypto.randomUUID();
    inactiveFarmerId = crypto.randomUUID();
    nonFarmerUserId = crypto.randomUUID();

    await pool.execute(
      `INSERT INTO users (id, username, full_name, phone, password_hash, role_id, primary_branch_id, status, must_change_password)
       VALUES
       (?, ?, 'Batch2 Admin', '9822000001', ?, ?, NULL, 'ACTIVE', 0),
       (?, ?, 'Active Farmer', '9822000002', ?, ?, ?, 'ACTIVE', 0),
       (?, ?, 'Disabled Farmer', '9822000003', ?, ?, ?, 'DISABLED', 0),
       (?, ?, 'Branch Mgr Not Farmer', '9822000004', ?, ?, ?, 'ACTIVE', 0);`,
      [
        adminId, `${tag}_adm`, hash, superAdminRole.id,
        activeFarmerId, `${tag}_afrm`, hash, farmerRole.id, branch1Id,
        inactiveFarmerId, `${tag}_ifrm`, hash, farmerRole.id, branch1Id,
        nonFarmerUserId, `${tag}_mgr`, hash, mgrRole.id, branch1Id
      ]
    );

    adminTok = `ssta_${crypto.randomBytes(14).toString('hex')}`;
    await authModel.createAuthSession(pool, {
      sessionId: crypto.randomUUID(),
      userId: adminId,
      tokenFamilyId: crypto.randomUUID(),
      accessTokenHash: sha256Hex(adminTok),
      refreshTokenHash: sha256Hex(`sstr_${crypto.randomBytes(14).toString('hex')}`),
      clientType: 'android',
      accountType: 'ADMIN',
      accessTtlMinutes: 15,
      refreshTtlDays: 7
    });

    const [[assetGrp]] = await pool.execute("SELECT id FROM account_groups WHERE code = 'BANK_ACCOUNTS' LIMIT 1;");
    const [[liabGrp]] = await pool.execute("SELECT id FROM account_groups WHERE code = 'SUNDRY_CREDITORS' LIMIT 1;");
    const [[expGrp]] = await pool.execute("SELECT id FROM account_groups WHERE code = 'INDIRECT_EXPENSES' LIMIT 1;");
    assetGroupId = assetGrp.id;
    liabilityGroupId = liabGrp.id;
    expenseGroupId = expGrp.id;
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

  it('Scope A: Ledger party existence, role/nature alignment, manual-posting defaults & deactivation block', async () => {
    const auth = { Authorization: `Bearer ${adminTok}` };

    // 1. Nonexistent & inactive party references -> rejected 422
    const fakeSup = await reqJson(baseUrl, 'POST', '/api/v1/accounting/ledgers', {
      groupId: liabilityGroupId,
      branchId: branch1Id,
      code: `${tag}_FAKE_SUP`,
      name: 'Fake Supplier Ledger',
      ledgerRole: 'PAYABLE_SUPPLIER',
      partyType: 'SUPPLIER',
      partyId: crypto.randomUUID()
    }, auth);
    assert.equal(fakeSup.status, 422);
    assert.equal(fakeSup.json.errors.code, 'LEDGER_PARTY_NOT_FOUND');

    const inactSup = await reqJson(baseUrl, 'POST', '/api/v1/accounting/ledgers', {
      groupId: liabilityGroupId,
      branchId: branch1Id,
      code: `${tag}_INACT_SUP`,
      name: 'Inactive Supplier Ledger',
      ledgerRole: 'PAYABLE_SUPPLIER',
      partyType: 'SUPPLIER',
      partyId: inactiveSupplierId
    }, auth);
    assert.equal(inactSup.status, 422);
    assert.equal(inactSup.json.errors.code, 'LEDGER_PARTY_INACTIVE');

    const inactFarm = await reqJson(baseUrl, 'POST', '/api/v1/accounting/ledgers', {
      groupId: assetGroupId,
      branchId: branch1Id,
      code: `${tag}_INACT_FRM`,
      name: 'Inactive Farm AR',
      ledgerRole: 'RECEIVABLE_CUSTOMER',
      partyType: 'FARM',
      partyId: inactiveFarmId
    }, auth);
    assert.equal(inactFarm.status, 422);
    assert.equal(inactFarm.json.errors.code, 'LEDGER_PARTY_INACTIVE');

    const nonFarmer = await reqJson(baseUrl, 'POST', '/api/v1/accounting/ledgers', {
      groupId: assetGroupId,
      branchId: branch1Id,
      code: `${tag}_NOT_FRMR`,
      name: 'Manager As Farmer AR',
      ledgerRole: 'RECEIVABLE_CUSTOMER',
      partyType: 'FARMER',
      partyId: nonFarmerUserId
    }, auth);
    assert.equal(nonFarmer.status, 422);
    assert.equal(nonFarmer.json.errors.code, 'LEDGER_PARTY_NOT_FOUND');

    const inactFarmer = await reqJson(baseUrl, 'POST', '/api/v1/accounting/ledgers', {
      groupId: assetGroupId,
      branchId: branch1Id,
      code: `${tag}_INACT_FRMR`,
      name: 'Disabled Farmer AR',
      ledgerRole: 'RECEIVABLE_CUSTOMER',
      partyType: 'FARMER',
      partyId: inactiveFarmerId
    }, auth);
    assert.equal(inactFarmer.status, 422);
    assert.equal(inactFarmer.json.errors.code, 'LEDGER_PARTY_INACTIVE');

    // Cross-branch supplier/farm mismatch -> rejected 422
    const crossBranchSup = await reqJson(baseUrl, 'POST', '/api/v1/accounting/ledgers', {
      groupId: liabilityGroupId,
      branchId: branch2Id,
      code: `${tag}_CROSS_SUP`,
      name: 'Cross Branch Supplier',
      ledgerRole: 'PAYABLE_SUPPLIER',
      partyType: 'SUPPLIER',
      partyId: activeSupplierId
    }, auth);
    assert.equal(crossBranchSup.status, 422);
    assert.equal(crossBranchSup.json.errors.code, 'LEDGER_PARTY_BRANCH_MISMATCH');

    // 2. Role/account group/nature incompatibility -> rejected 422
    const bankInExp = await reqJson(baseUrl, 'POST', '/api/v1/accounting/ledgers', {
      groupId: expenseGroupId,
      branchId: branch1Id,
      code: `${tag}_BNK_EXP`,
      name: 'Invalid Bank In Expense',
      ledgerRole: 'BANK'
    }, auth);
    assert.equal(bankInExp.status, 422);
    assert.equal(bankInExp.json.errors.code, 'LEDGER_ROLE_NATURE_MISMATCH');

    const apInAsset = await reqJson(baseUrl, 'POST', '/api/v1/accounting/ledgers', {
      groupId: assetGroupId,
      branchId: branch1Id,
      code: `${tag}_AP_AST`,
      name: 'Invalid AP In Asset',
      ledgerRole: 'PAYABLE_SUPPLIER',
      partyType: 'SUPPLIER',
      partyId: activeSupplierId
    }, auth);
    assert.equal(apInAsset.status, 422);
    assert.equal(apInAsset.json.errors.code, 'LEDGER_ROLE_NATURE_MISMATCH');

    const apMissingPartyType = await reqJson(baseUrl, 'POST', '/api/v1/accounting/ledgers', {
      groupId: liabilityGroupId,
      branchId: branch1Id,
      code: `${tag}_AP_NOPTY`,
      name: 'AP Without Party',
      ledgerRole: 'PAYABLE_SUPPLIER'
    }, auth);
    assert.equal(apMissingPartyType.status, 422);
    assert.equal(apMissingPartyType.json.errors.code, 'LEDGER_ROLE_PARTY_MISMATCH');

    // 3. Manual-posting defaults: supplier/customer party ledgers default false; NORMAL/BANK default true
    const validSupLedger = await reqJson(baseUrl, 'POST', '/api/v1/accounting/ledgers', {
      groupId: liabilityGroupId,
      branchId: branch1Id,
      code: `${tag}_AP_OK`,
      name: 'Active Supplier AP',
      ledgerRole: 'PAYABLE_SUPPLIER',
      partyType: 'SUPPLIER',
      partyId: activeSupplierId
    }, auth);
    assert.equal(validSupLedger.status, 201);
    assert.equal(validSupLedger.json.data.ledger.allowManualPosting, false);

    const validArLedger = await reqJson(baseUrl, 'POST', '/api/v1/accounting/ledgers', {
      groupId: assetGroupId,
      branchId: branch1Id,
      code: `${tag}_AR_OK`,
      name: 'Active Farm AR',
      ledgerRole: 'RECEIVABLE_CUSTOMER',
      partyType: 'FARM',
      partyId: activeFarmId
    }, auth);
    assert.equal(validArLedger.status, 201);
    assert.equal(validArLedger.json.data.ledger.allowManualPosting, false);

    const validNormalLedger = await reqJson(baseUrl, 'POST', '/api/v1/accounting/ledgers', {
      groupId: assetGroupId,
      branchId: branch1Id,
      code: `${tag}_BANK_OK`,
      name: 'Normal Bank Ledger',
      ledgerRole: 'BANK'
    }, auth);
    assert.equal(validNormalLedger.status, 201);
    assert.equal(validNormalLedger.json.data.ledger.allowManualPosting, true);

    // 4. Referenced-ledger deactivation blocked (409) when opening balance or supplier link exists
    const fy = (await reqJson(baseUrl, 'POST', '/api/v1/accounting/financial-years', {
      code: `${tag}_FY_L`,
      startDateIst: '2026-04-01',
      endDateIst: '2027-03-31'
    }, auth)).json.data.financialYear;

    const ob = await reqJson(baseUrl, 'PUT', '/api/v1/accounting/opening-balances', {
      financialYearId: fy.id,
      ledgerId: validNormalLedger.json.data.ledger.id,
      branchId: branch1Id,
      openingDebit: '1000.0000',
      openingCredit: '0.0000',
      asOfDateIst: '2026-04-01'
    }, { ...auth, 'Idempotency-Key': crypto.randomUUID() });
    assert.equal(ob.status, 200);

    const deactObBlocked = await reqJson(
      baseUrl,
      'PATCH',
      `/api/v1/accounting/ledgers/${validNormalLedger.json.data.ledger.id}`,
      { version: 1, status: 'INACTIVE' },
      auth
    );
    assert.equal(deactObBlocked.status, 409);
    assert.equal(deactObBlocked.json.errors.code, 'LEDGER_IN_USE_OPENING_BALANCES');

    // Link supplier payable ledger -> deactivation blocked 409; unreferenced AR ledger -> allowed 200
    await pool.execute(
      'UPDATE suppliers SET payable_ledger_id = ? WHERE id = ?;',
      [validSupLedger.json.data.ledger.id, activeSupplierId]
    );
    const deactSupBlocked = await reqJson(
      baseUrl,
      'PATCH',
      `/api/v1/accounting/ledgers/${validSupLedger.json.data.ledger.id}`,
      { version: 1, status: 'INACTIVE' },
      auth
    );
    assert.equal(deactSupBlocked.status, 409);
    assert.equal(deactSupBlocked.json.errors.code, 'LEDGER_IN_USE_SUPPLIER');

    const deactUnrefOk = await reqJson(
      baseUrl,
      'PATCH',
      `/api/v1/accounting/ledgers/${validArLedger.json.data.ledger.id}`,
      { version: 1, status: 'INACTIVE' },
      auth
    );
    assert.equal(deactUnrefOk.status, 200);
    assert.equal(deactUnrefOk.json.data.ledger.status, 'INACTIVE');
  });

  it('Scope B: Company GST identity clearing protection, state/PAN validation & invalid transition blocks', async () => {
    const auth = { Authorization: `Bearer ${adminTok}` };
    const cs0 = (await reqJson(baseUrl, 'GET', '/api/v1/accounting/company-settings', undefined, auth)).json.data.settings;

    // 1. Mismatched stateCode vs GSTIN state prefix -> 422
    const mismatchState = await reqJson(baseUrl, 'PATCH', '/api/v1/accounting/company-settings', {
      version: cs0.version,
      gstRegistrationType: 'REGULAR',
      gstin: '33AABCS1234F1Z5',
      stateCode: '29',
      pan: 'AABCS1234F'
    }, auth);
    assert.equal(mismatchState.status, 422);
    assert.equal(mismatchState.json.errors.code, 'COMPANY_GSTIN_STATE_MISMATCH');

    // 2. Setting GSTIN without stateCode -> 422 (no automatic state invention)
    const missingStateWithGstin = await reqJson(baseUrl, 'PATCH', '/api/v1/accounting/company-settings', {
      version: cs0.version,
      gstRegistrationType: 'REGULAR',
      gstin: '33AABCS1234F1Z5'
    }, auth);
    assert.equal(missingStateWithGstin.status, 422);
    assert.equal(missingStateWithGstin.json.errors.code, 'COMPANY_STATE_CODE_REQUIRED_WITH_GSTIN');

    // 3. Valid initial GST configuration -> 200
    const csConfigured = await reqJson(baseUrl, 'PATCH', '/api/v1/accounting/company-settings', {
      version: cs0.version,
      legalName: 'SST Poultry Farms Pvt Ltd',
      gstRegistrationType: 'REGULAR',
      gstin: '33AABCS1234F1Z5',
      stateCode: '33',
      pan: 'AABCS1234F'
    }, auth);
    assert.equal(csConfigured.status, 200);
    const ver1 = csConfigured.json.data.settings.version;

    // 4. Clearing configured GSTIN or stateCode -> 409
    const clearGstin = await reqJson(baseUrl, 'PATCH', '/api/v1/accounting/company-settings', {
      version: ver1,
      gstin: null
    }, auth);
    assert.equal(clearGstin.status, 409);
    assert.equal(clearGstin.json.errors.code, 'COMPANY_GSTIN_CLEAR_FORBIDDEN');

    const clearState = await reqJson(baseUrl, 'PATCH', '/api/v1/accounting/company-settings', {
      version: ver1,
      stateCode: null
    }, auth);
    assert.equal(clearState.status, 409);
    assert.equal(clearState.json.errors.code, 'COMPANY_STATE_CODE_CLEAR_FORBIDDEN');

    // 5. Reverting configured REGULAR back to UNCONFIGURED or switching to UNREGISTERED -> 409
    const revertUnconf = await reqJson(baseUrl, 'PATCH', '/api/v1/accounting/company-settings', {
      version: ver1,
      gstRegistrationType: 'UNCONFIGURED'
    }, auth);
    assert.equal(revertUnconf.status, 409);
    assert.equal(revertUnconf.json.errors.code, 'COMPANY_GST_REG_REVERT_FORBIDDEN');

    const switchUnreg = await reqJson(baseUrl, 'PATCH', '/api/v1/accounting/company-settings', {
      version: ver1,
      gstRegistrationType: 'UNREGISTERED'
    }, auth);
    assert.equal(switchUnreg.status, 409);
    assert.equal(switchUnreg.json.errors.code, 'COMPANY_GST_REG_TRANSITION_UNSUPPORTED');
  });

  it('Scope C: Concurrent accounting backfill serialization, rollback & idempotent retry', async () => {
    // Create a fresh active unlinked supplier for backfill concurrency test
    const bfSupId = crypto.randomUUID();
    const bfSupCode = `BF_${Date.now()}`;
    await pool.execute(
      'INSERT INTO suppliers (id, branch_id, code, name, status) VALUES (?, ?, ?, ?, ?);',
      [bfSupId, branch1Id, bfSupCode, 'Concurrent Backfill Vendor', 'ACTIVE']
    );

    // 1. Concurrent backfill runs -> strictly ONE creates & links the supplier AP ledger, zero duplicate errors
    const [bf1, bf2, bf3] = await Promise.all([
      runMasterAccountingBackfill({ apply: true, createMissingActiveSupplierLedgers: true }),
      runMasterAccountingBackfill({ apply: true, createMissingActiveSupplierLedgers: true }),
      runMasterAccountingBackfill({ apply: true, createMissingActiveSupplierLedgers: true })
    ]);

    const totalCreatedAcrossRuns =
      bf1.suppliersBackfilled.length +
      bf2.suppliersBackfilled.length +
      bf3.suppliersBackfilled.length;
    assert.equal(totalCreatedAcrossRuns, 1);

    const [supLedgers] = await pool.execute(
      "SELECT id, allow_manual_posting FROM ledgers WHERE party_type = 'SUPPLIER' AND party_id = ?;",
      [bfSupId]
    );
    assert.equal(supLedgers.length, 1);
    assert.equal(supLedgers[0].allow_manual_posting, 0);

    // 2. Rollback & Retry test: simulate DB failure after ledger INSERT via pool wrapper -> zero partial ledger committed; retry cleanly succeeds
    const rbSupId = crypto.randomUUID();
    const rbSupCode = `RB_${Date.now()}`;
    await pool.execute(
      'INSERT INTO suppliers (id, branch_id, code, name, status) VALUES (?, ?, ?, ?, ?);',
      [rbSupId, branch1Id, rbSupCode, 'Rollback Retry Vendor', 'ACTIVE']
    );

    const failingPool = {
      getConnection: async () => {
        const realConn = await pool.getConnection();
        const origExecute = realConn.execute.bind(realConn);
        realConn.execute = async (sql, params) => {
          if (typeof sql === 'string' && sql.includes('UPDATE suppliers SET payable_ledger_id')) {
            const err = new Error('Simulated mid-backfill update failure');
            err.code = 'ER_LOCK_WAIT_TIMEOUT';
            throw err;
          }
          return origExecute(sql, params);
        };
        const origRelease = realConn.release.bind(realConn);
        realConn.release = () => {
          realConn.execute = origExecute;
          return origRelease();
        };
        return realConn;
      }
    };

    await assert.rejects(() =>
      runMasterAccountingBackfill({
        apply: true,
        createMissingActiveSupplierLedgers: true,
        targetPool: failingPool
      })
    );

    const [afterRollbackLedgers] = await pool.execute(
      "SELECT id FROM ledgers WHERE party_type = 'SUPPLIER' AND party_id = ?;",
      [rbSupId]
    );
    assert.equal(afterRollbackLedgers.length, 0);
    const [[afterRollbackSup]] = await pool.execute(
      'SELECT payable_ledger_id FROM suppliers WHERE id = ?;',
      [rbSupId]
    );
    assert.equal(afterRollbackSup.payable_ledger_id, null);

    // Clean retry without invalid actor succeeds atomically
    const retryRes = await runMasterAccountingBackfill({
      apply: true,
      createMissingActiveSupplierLedgers: true
    });
    assert.equal(retryRes.suppliersBackfilled.some((s) => s.supplierId === rbSupId), true);
  });

  it('Scope D: Concurrent overlapping FY creation & concurrent overlapping period creation', async () => {
    const auth = { Authorization: `Bearer ${adminTok}` };

    // 1. Concurrent overlapping FY creation (distinct codes, overlapping dates) -> strictly 1 succeeds (201), 2 fail (409)
    const fyResults = await Promise.all([
      reqJson(baseUrl, 'POST', '/api/v1/accounting/financial-years', {
        code: `${tag}_RACE_FY_1`,
        startDateIst: '2035-04-01',
        endDateIst: '2036-03-31'
      }, auth),
      reqJson(baseUrl, 'POST', '/api/v1/accounting/financial-years', {
        code: `${tag}_RACE_FY_2`,
        startDateIst: '2035-06-01',
        endDateIst: '2036-05-31'
      }, auth),
      reqJson(baseUrl, 'POST', '/api/v1/accounting/financial-years', {
        code: `${tag}_RACE_FY_3`,
        startDateIst: '2035-01-01',
        endDateIst: '2035-12-31'
      }, auth)
    ]);

    const fyStatuses = fyResults.map((r) => r.status).sort((a, b) => a - b);
    assert.deepEqual(fyStatuses, [201, 409, 409]);

    const winnerFy = fyResults.find((r) => r.status === 201).json.data.financialYear;

    // 2. Concurrent overlapping accounting-period creation within the same FY -> strictly 1 succeeds (201), 2 fail (409)
    const periodResults = await Promise.all([
      reqJson(baseUrl, 'POST', '/api/v1/accounting/periods', {
        financialYearId: winnerFy.id,
        periodCode: '2035-04A',
        startDateIst: `${winnerFy.startDateIst.slice(0, 7)}-01`,
        endDateIst: `${winnerFy.startDateIst.slice(0, 7)}-28`
      }, auth),
      reqJson(baseUrl, 'POST', '/api/v1/accounting/periods', {
        financialYearId: winnerFy.id,
        periodCode: '2035-04B',
        startDateIst: `${winnerFy.startDateIst.slice(0, 7)}-10`,
        endDateIst: `${winnerFy.startDateIst.slice(0, 7)}-20`
      }, auth),
      reqJson(baseUrl, 'POST', '/api/v1/accounting/periods', {
        financialYearId: winnerFy.id,
        periodCode: '2035-04C',
        startDateIst: `${winnerFy.startDateIst.slice(0, 7)}-05`,
        endDateIst: `${winnerFy.startDateIst.slice(0, 7)}-25`
      }, auth)
    ]);

    const periodStatuses = periodResults.map((r) => r.status).sort((a, b) => a - b);
    assert.deepEqual(periodStatuses, [201, 409, 409]);
  });
});
