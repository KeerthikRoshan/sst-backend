const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const mysql = require('mysql2/promise');
const dotenv = require('dotenv');

const DISPOSABLE_DB = `_sst_m007_batch3c_${Date.now()}`;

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

describe('Migration 007 Batch 3C Remaining Backend Integrity Safeguards (Disposable Database)', () => {
  let server;
  let baseUrl;
  const tag = `b3c_${Date.now()}`;

  let adminId;
  let adminTok;
  let branchFinTok;

  let branch1Id;
  let branch2Id;
  let branch3Id;

  let systemGroupId;
  let customParentGroupId;
  let customChildGroupId;
  let freeGroupId;
  let activeLedgerInParentId;
  let obLedgerGroupId;
  let obLedgerId;

  let systemTaxRateId;
  let inUseTaxRateId;
  let freeTaxRateId;
  let activeItemId;

  let openFyId;
  let closedFyId;
  let openPeriodId;
  let secondOpenPeriodId;
  let periodInClosedFyId;

  before(async () => {
    const adm = await mysql.createConnection(ROOT_LOCAL_CREDS);
    try {
      await adm.query(`DROP DATABASE IF EXISTS \`${DISPOSABLE_DB}\`;`);
      await adm.query(`CREATE DATABASE \`${DISPOSABLE_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`);
    } finally {
      await adm.end();
    }

    await runMigrations({ ...ROOT_LOCAL_CREDS, database: DISPOSABLE_DB, silent: true });
    await seedBaselineRbac(pool);

    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;

    branch1Id = crypto.randomUUID();
    branch2Id = crypto.randomUUID();
    branch3Id = crypto.randomUUID();
    await pool.execute(
      'INSERT INTO branches (id, code, name, status) VALUES (?, ?, ?, ?), (?, ?, ?, ?), (?, ?, ?, ?);',
      [
        branch1Id, `${tag}_BR1`, 'Batch3C Branch 1', 'ACTIVE',
        branch2Id, `${tag}_BR2`, 'Batch3C Branch 2', 'ACTIVE',
        branch3Id, `${tag}_BR3`, 'Batch3C Branch 3', 'ACTIVE'
      ]
    );

    const branchFinRoleId = crypto.randomUUID();
    await pool.execute(
      `INSERT INTO roles (id, code, name, description, is_wildcard_admin, scope_mode, is_system, status)
       VALUES (?, ?, 'B3C Branch Fin', 'Branch scope', 0, 'BRANCH', 0, 'ACTIVE');`,
      [branchFinRoleId, `${tag}_BR_FIN`]
    );
    await pool.execute(
      `INSERT INTO role_permissions (role_id, permission_id)
       SELECT ?, id FROM permissions WHERE perm_key LIKE 'accounting.%';`,
      [branchFinRoleId]
    );

    const [[superAdminRole]] = await pool.execute("SELECT id FROM roles WHERE code = 'SUPER_ADMIN' LIMIT 1;");
    const hash = await bcrypt.hash('Batch3CTest#1', 10);
    adminId = crypto.randomUUID();
    const finId = crypto.randomUUID();

    await pool.execute(
      `INSERT INTO users (id, username, full_name, phone, password_hash, role_id, primary_branch_id, status, must_change_password)
       VALUES
       (?, ?, 'B3C Admin', '9855000001', ?, ?, NULL, 'ACTIVE', 0),
       (?, ?, 'B3C Branch Fin', '9855000002', ?, ?, ?, 'ACTIVE', 0);`,
      [
        adminId, `${tag}_adm`, hash, superAdminRole.id,
        finId, `${tag}_fin`, hash, branchFinRoleId, branch1Id
      ]
    );
    await pool.execute('INSERT INTO user_branch_assignments (user_id, branch_id, is_active) VALUES (?, ?, 1);', [
      finId, branch1Id
    ]);

    const makeTok = async (userId, accountType = 'ADMIN') => {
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
    adminTok = await makeTok(adminId, 'ADMIN');
    branchFinTok = await makeTok(finId, null);

    // Account Groups seed
    const [[bankGrp]] = await pool.execute("SELECT id FROM account_groups WHERE code = 'BANK_ACCOUNTS' AND is_system = 1 LIMIT 1;");
    systemGroupId = bankGrp.id;

    customParentGroupId = crypto.randomUUID();
    customChildGroupId = crypto.randomUUID();
    freeGroupId = crypto.randomUUID();
    obLedgerGroupId = crypto.randomUUID();

    await pool.execute(
      `INSERT INTO account_groups (id, code, name, parent_id, primary_nature, normal_balance, affects_gross_profit, is_system, status)
       VALUES
       (?, ?, 'Custom Parent Group', ?, 'ASSET', 'DR', 0, 0, 'ACTIVE'),
       (?, ?, 'Free Custom Group', ?, 'ASSET', 'DR', 0, 0, 'ACTIVE'),
       (?, ?, 'OB Custom Group', ?, 'ASSET', 'DR', 0, 0, 'ACTIVE');`,
      [
        customParentGroupId, `${tag}_GRP_PAR`, systemGroupId,
        freeGroupId, `${tag}_GRP_FREE`, systemGroupId,
        obLedgerGroupId, `${tag}_GRP_OB`, systemGroupId
      ]
    );
    await pool.execute(
      `INSERT INTO account_groups (id, code, name, parent_id, primary_nature, normal_balance, affects_gross_profit, is_system, status)
       VALUES (?, ?, 'Custom Child Group', ?, 'ASSET', 'DR', 0, 0, 'ACTIVE');`,
      [customChildGroupId, `${tag}_GRP_CHD`, customParentGroupId]
    );

    activeLedgerInParentId = crypto.randomUUID();
    obLedgerId = crypto.randomUUID();
    await pool.execute(
      `INSERT INTO ledgers (id, group_id, branch_id, code, name, ledger_role, party_type, party_id, allow_manual_posting, is_system, status)
       VALUES
       (?, ?, ?, ?, 'Ledger In Parent', 'BANK', 'NONE', NULL, 1, 0, 'ACTIVE'),
       (?, ?, ?, ?, 'Ledger With OB', 'BANK', 'NONE', NULL, 1, 0, 'INACTIVE');`,
      [
        activeLedgerInParentId, customParentGroupId, branch1Id, `${tag}_L_PAR`,
        obLedgerId, obLedgerGroupId, branch1Id, `${tag}_L_OB`
      ]
    );

    // Tax rates + item reference seed
    const [[sysTax]] = await pool.execute('SELECT id FROM tax_rates WHERE is_system = 1 LIMIT 1;');
    systemTaxRateId = sysTax.id;

    inUseTaxRateId = crypto.randomUUID();
    freeTaxRateId = crypto.randomUUID();
    await pool.execute(
      `INSERT INTO tax_rates (id, code, name, hsn_sac_default, supply_type, taxability, gst_rate_pct, cgst_rate_pct, sgst_rate_pct, igst_rate_pct, cess_pct, is_system, status)
       VALUES
       (?, ?, 'In-Use Custom 5%', '2309', 'GOODS', 'TAXABLE', '5.0000', '2.5000', '2.5000', '5.0000', '0.0000', 0, 'ACTIVE'),
       (?, ?, 'Free Custom 12%', '2309', 'GOODS', 'TAXABLE', '12.0000', '6.0000', '6.0000', '12.0000', '0.0000', 0, 'ACTIVE');`,
      [inUseTaxRateId, `${tag}_TR_USE`, freeTaxRateId, `${tag}_TR_FREE`]
    );

    const catId = crypto.randomUUID();
    const unitId = crypto.randomUUID();
    activeItemId = crypto.randomUUID();
    await pool.execute(
      'INSERT INTO item_categories (id, code, name, status) VALUES (?, ?, ?, ?);',
      [catId, `${tag}_ICAT`, 'Feed Category', 'ACTIVE']
    );
    await pool.execute(
      'INSERT INTO units (id, code, name, short_name, allow_decimal, status) VALUES (?, ?, ?, ?, 1, ?);',
      [unitId, `${tag}_UOM`, 'Kilogram', 'KG', 'ACTIVE']
    );
    await pool.execute(
      `INSERT INTO items (id, sku, name, category_id, unit_id, item_type, tax_rate_id, status)
       VALUES (?, ?, 'Broiler Starter Feed', ?, ?, 'FEED', ?, 'ACTIVE');`,
      [activeItemId, `${tag}_SKU`, catId, unitId, inUseTaxRateId]
    );

    // Financial Years & Accounting Periods seed
    openFyId = crypto.randomUUID();
    closedFyId = crypto.randomUUID();
    await pool.execute(
      `INSERT INTO financial_years (id, code, start_date_ist, end_date_ist, status)
       VALUES
       (?, ?, '2026-04-01', '2027-03-31', 'OPEN'),
       (?, ?, '2025-04-01', '2026-03-31', 'CLOSED');`,
      [openFyId, `${tag}_FY_OPEN`, closedFyId, `${tag}_FY_CLOSED`]
    );

    await pool.execute(
      `INSERT INTO ledger_opening_balances (id, financial_year_id, ledger_id, opening_debit, opening_credit, as_of_date_ist)
       VALUES (?, ?, ?, '5000.0000', '0.0000', '2026-04-01');`,
      [crypto.randomUUID(), openFyId, obLedgerId]
    );

    openPeriodId = crypto.randomUUID();
    secondOpenPeriodId = crypto.randomUUID();
    periodInClosedFyId = crypto.randomUUID();
    await pool.execute(
      `INSERT INTO accounting_periods (id, financial_year_id, period_code, start_date_ist, end_date_ist, status)
       VALUES
       (?, ?, '2026-04', '2026-04-01', '2026-04-30', 'OPEN'),
       (?, ?, '2026-05', '2026-05-01', '2026-05-31', 'OPEN'),
       (?, ?, '2026-03', '2026-03-01', '2026-03-31', 'OPEN');`,
      [openPeriodId, openFyId, secondOpenPeriodId, openFyId, periodInClosedFyId, closedFyId]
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

  describe('A. Branch Tax Profile safeguards', () => {
    it('enforces concurrent initial insert protection, version checks, GST rules, non-clearing, and cross-branch 403', async () => {
      const adminAuth = { Authorization: `Bearer ${adminTok}` };
      const branchFinAuth = { Authorization: `Bearer ${branchFinTok}` };

      // Cross-branch update blocked before DB mutations (403)
      const crossRes = await reqJson(baseUrl, 'PUT', `/api/v1/accounting/branch-tax-profiles/${branch2Id}`, {
        stateCode: '33',
        gstRegistrationType: 'REGULAR'
      }, branchFinAuth);
      assert.equal(crossRes.status, 403);

      // Unregistered with GSTIN rejected (422)
      const unregGstin = await reqJson(baseUrl, 'PUT', `/api/v1/accounting/branch-tax-profiles/${branch1Id}`, {
        gstin: '33AABCU9603R1ZM',
        stateCode: '33',
        gstRegistrationType: 'UNREGISTERED'
      }, adminAuth);
      assert.equal(unregGstin.status, 422);

      // GSTIN without stateCode rejected (422)
      const noStateRes = await reqJson(baseUrl, 'PUT', `/api/v1/accounting/branch-tax-profiles/${branch1Id}`, {
        gstin: '33AABCU9603R1ZM',
        gstRegistrationType: 'REGULAR'
      }, adminAuth);
      assert.equal(noStateRes.status, 422);

      // GSTIN prefix vs stateCode mismatch rejected (422)
      const mismatchRes = await reqJson(baseUrl, 'PUT', `/api/v1/accounting/branch-tax-profiles/${branch1Id}`, {
        gstin: '33AABCU9603R1ZM',
        stateCode: '29',
        gstRegistrationType: 'REGULAR'
      }, adminAuth);
      assert.equal(mismatchRes.status, 422);

      // Concurrent initial creation race on branch3: 1 succeeds (200), 1 fails cleanly (409)
      const [c1, c2] = await Promise.all([
        reqJson(baseUrl, 'PUT', `/api/v1/accounting/branch-tax-profiles/${branch3Id}`, {
          gstin: '33AABCU9603R1ZM',
          stateCode: '33',
          gstRegistrationType: 'REGULAR',
          legalName: 'SST Branch 3 Race'
        }, adminAuth),
        reqJson(baseUrl, 'PUT', `/api/v1/accounting/branch-tax-profiles/${branch3Id}`, {
          gstin: '33AABCU9603R1ZM',
          stateCode: '33',
          gstRegistrationType: 'REGULAR',
          legalName: 'SST Branch 3 Race'
        }, adminAuth)
      ]);
      const createStatuses = [c1.status, c2.status].sort((a, b) => a - b);
      assert.equal(createStatuses[0], 200);
      assert.ok([409, 422].includes(createStatuses[1]));
      const [[b3Count]] = await pool.execute('SELECT COUNT(*) AS cnt FROM branch_tax_profiles WHERE branch_id = ?;', [branch3Id]);
      assert.equal(Number(b3Count.cnt), 1);

      // Create valid profile on branch1
      const createKey = crypto.randomUUID();
      const createRes = await reqJson(baseUrl, 'PUT', `/api/v1/accounting/branch-tax-profiles/${branch1Id}`, {
        gstin: '33AABCU9603R1ZM',
        stateCode: '33',
        gstRegistrationType: 'REGULAR',
        legalName: 'SST Poultry Dharapuram Unit 1'
      }, { ...adminAuth, 'Idempotency-Key': createKey });
      assert.equal(createRes.status, 200);
      assert.equal(createRes.json.data.branchTaxProfile.version, 1);

      // Missing version on existing profile -> 422
      const missingVer = await reqJson(baseUrl, 'PUT', `/api/v1/accounting/branch-tax-profiles/${branch1Id}`, {
        legalName: 'Updated Without Version'
      }, adminAuth);
      assert.equal(missingVer.status, 422);

      // Clearing GSTIN or stateCode -> 409
      const clearGstin = await reqJson(baseUrl, 'PUT', `/api/v1/accounting/branch-tax-profiles/${branch1Id}`, {
        version: 1,
        gstin: null
      }, adminAuth);
      assert.equal(clearGstin.status, 409);

      const clearState = await reqJson(baseUrl, 'PUT', `/api/v1/accounting/branch-tax-profiles/${branch1Id}`, {
        version: 1,
        stateCode: null
      }, adminAuth);
      assert.equal(clearState.status, 409);

      // Reverting REGULAR -> UNCONFIGURED or switching REGULAR -> COMPOSITION -> 409
      const revertReg = await reqJson(baseUrl, 'PUT', `/api/v1/accounting/branch-tax-profiles/${branch1Id}`, {
        version: 1,
        gstRegistrationType: 'UNCONFIGURED'
      }, adminAuth);
      assert.equal(revertReg.status, 409);

      const switchReg = await reqJson(baseUrl, 'PUT', `/api/v1/accounting/branch-tax-profiles/${branch1Id}`, {
        version: 1,
        gstRegistrationType: 'COMPOSITION'
      }, adminAuth);
      assert.equal(switchReg.status, 409);

      // Failed command above did not advance version; concurrent update race with version=1
      const updKey = crypto.randomUUID();
      const [u1, u2] = await Promise.all([
        reqJson(baseUrl, 'PUT', `/api/v1/accounting/branch-tax-profiles/${branch1Id}`, {
          version: 1,
          legalName: 'SST Updated A'
        }, { ...adminAuth, 'Idempotency-Key': updKey }),
        reqJson(baseUrl, 'PUT', `/api/v1/accounting/branch-tax-profiles/${branch1Id}`, {
          version: 1,
          legalName: 'SST Updated B'
        }, adminAuth)
      ]);
      const updStatuses = [u1.status, u2.status].sort((a, b) => a - b);
      assert.deepEqual(updStatuses, [200, 409]);

      // Idempotency replay of failed or succeeded updKey if u1 won
      if (u1.status === 200) {
        const replay = await reqJson(baseUrl, 'PUT', `/api/v1/accounting/branch-tax-profiles/${branch1Id}`, {
          version: 1,
          legalName: 'SST Updated A'
        }, { ...adminAuth, 'Idempotency-Key': updKey });
        assert.equal(replay.status, 200);
        assert.equal(replay.json.data.branchTaxProfile.version, 2);

        const mismatch = await reqJson(baseUrl, 'PUT', `/api/v1/accounting/branch-tax-profiles/${branch1Id}`, {
          version: 1,
          legalName: 'Tampered Payload'
        }, { ...adminAuth, 'Idempotency-Key': updKey });
        assert.equal(mismatch.status, 422);
      }
    });
  });

  describe('B. Tax Rate update safeguards', () => {
    it('enforces row locks, immutable tax percentages, system protection, active item deactivation blocks, and races', async () => {
      const adminAuth = { Authorization: `Bearer ${adminTok}` };

      // Missing ID -> 404
      const notFound = await reqJson(baseUrl, 'PATCH', `/api/v1/accounting/tax-rates/${crypto.randomUUID()}`, {
        version: 1,
        name: 'Ghost Tax'
      }, adminAuth);
      assert.equal(notFound.status, 404);

      // System tax rate -> 403
      const sysRes = await reqJson(baseUrl, 'PATCH', `/api/v1/accounting/tax-rates/${systemTaxRateId}`, {
        version: 1,
        name: 'Hacked System GST'
      }, adminAuth);
      assert.equal(sysRes.status, 403);

      // Immutable percentages / taxability / cessPct / effective dates -> 422 with DB unchanged
      const immutPayloads = [
        { version: 1, gstRatePct: '18.0000' },
        { version: 1, cessPct: '2.0000' },
        { version: 1, taxability: 'EXEMPT' },
        { version: 1, supplyType: 'SERVICE' },
        { version: 1, effectiveFrom: '2026-04-01' }
      ];
      for (const badPayload of immutPayloads) {
        const immutRes = await reqJson(baseUrl, 'PATCH', `/api/v1/accounting/tax-rates/${inUseTaxRateId}`, badPayload, adminAuth);
        assert.equal(immutRes.status, 422);
      }
      const [[trBeforeDeact]] = await pool.execute('SELECT cess_pct, status, version FROM tax_rates WHERE id = ?;', [inUseTaxRateId]);
      assert.equal(String(trBeforeDeact.cess_pct), '0.0000');
      assert.equal(trBeforeDeact.status, 'ACTIVE');
      assert.equal(trBeforeDeact.version, 1);

      // Deactivating tax rate referenced by ACTIVE item -> 409 + clean rollback
      const blockedDeactKey = crypto.randomUUID();
      const blockedDeact = await reqJson(baseUrl, 'PATCH', `/api/v1/accounting/tax-rates/${inUseTaxRateId}`, {
        version: 1,
        status: 'INACTIVE'
      }, { ...adminAuth, 'Idempotency-Key': blockedDeactKey });
      assert.equal(blockedDeact.status, 409);

      // Ensure tax rate remains ACTIVE v1 in DB and failed key does not poison retry
      const [[trCheck]] = await pool.execute('SELECT status, version FROM tax_rates WHERE id = ?;', [inUseTaxRateId]);
      assert.equal(trCheck.status, 'ACTIVE');
      assert.equal(trCheck.version, 1);

      // Deactivate the referencing item directly in DB
      await pool.execute("UPDATE items SET status = 'INACTIVE' WHERE id = ?;", [activeItemId]);

      // Incomplete optional voucher_lines schema guard: if table exists without tax_rate_id, fail safely (409) with rollback
      try {
        await pool.query('CREATE TABLE `voucher_lines` (`id` CHAR(36) NOT NULL PRIMARY KEY) ENGINE=InnoDB;');
        const incompleteVlRes = await reqJson(baseUrl, 'PATCH', `/api/v1/accounting/tax-rates/${inUseTaxRateId}`, {
          version: 1,
          status: 'INACTIVE'
        }, { ...adminAuth, 'Idempotency-Key': blockedDeactKey });
        assert.equal(incompleteVlRes.status, 409);
        const [[trAfterIncomplete]] = await pool.execute('SELECT status, version FROM tax_rates WHERE id = ?;', [inUseTaxRateId]);
        assert.equal(trAfterIncomplete.status, 'ACTIVE');
        assert.equal(trAfterIncomplete.version, 1);
      } finally {
        await pool.query('DROP TABLE IF EXISTS `voucher_lines`;');
      }

      // Without voucher_lines table (Migration 007 state) and no active items, retry deactivation succeeds cleanly
      const retryDeact = await reqJson(baseUrl, 'PATCH', `/api/v1/accounting/tax-rates/${inUseTaxRateId}`, {
        version: 1,
        status: 'INACTIVE'
      }, { ...adminAuth, 'Idempotency-Key': blockedDeactKey });
      assert.equal(retryDeact.status, 200);
      assert.equal(retryDeact.json.data.taxRate.status, 'INACTIVE');
      assert.equal(retryDeact.json.data.taxRate.version, 2);

      // Inactive historical tax rate remains visible through GET /tax-rates & linked in DB to historical item
      const allTaxRes = await reqJson(baseUrl, 'GET', '/api/v1/accounting/tax-rates?size=100', undefined, adminAuth);
      assert.equal(allTaxRes.status, 200);
      const histRate = allTaxRes.json.data.taxRates.find((r) => r.id === inUseTaxRateId);
      assert.ok(histRate);
      assert.equal(histRate.status, 'INACTIVE');
      const inactiveTaxRes = await reqJson(baseUrl, 'GET', '/api/v1/accounting/tax-rates?status=INACTIVE&size=100', undefined, adminAuth);
      assert.equal(inactiveTaxRes.status, 200);
      assert.ok(inactiveTaxRes.json.data.taxRates.some((r) => r.id === inUseTaxRateId));
      const [[linkedItem]] = await pool.execute('SELECT tax_rate_id FROM items WHERE id = ?;', [activeItemId]);
      assert.equal(linkedItem.tax_rate_id, inUseTaxRateId);

      // Concurrent update race on freeTaxRateId
      const [r1, r2] = await Promise.all([
        reqJson(baseUrl, 'PATCH', `/api/v1/accounting/tax-rates/${freeTaxRateId}`, {
          version: 1,
          name: 'Updated Free 12% A',
          hsnSacDefault: '230990'
        }, adminAuth),
        reqJson(baseUrl, 'PATCH', `/api/v1/accounting/tax-rates/${freeTaxRateId}`, {
          version: 1,
          name: 'Updated Free 12% B'
        }, adminAuth)
      ]);
      const statuses = [r1.status, r2.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [200, 409]);

      // Same-value update still advances version (MariaDB affectedRows === 1 because version = version + 1)
      const winnerTax = r1.status === 200 ? r1.json.data.taxRate : r2.json.data.taxRate;
      const sameValRes = await reqJson(baseUrl, 'PATCH', `/api/v1/accounting/tax-rates/${freeTaxRateId}`, {
        version: winnerTax.version,
        name: winnerTax.name
      }, adminAuth);
      assert.equal(sameValRes.status, 200);
      assert.equal(sameValRes.json.data.taxRate.version, winnerTax.version + 1);
    });
  });

  describe('C. Account Group update safeguards', () => {
    it('enforces row locks, system protection, hierarchy/nature immutability, child/ledger/OB deactivation guards, and races', async () => {
      const adminAuth = { Authorization: `Bearer ${adminTok}` };

      // Missing ID -> 404
      const notFound = await reqJson(baseUrl, 'PATCH', `/api/v1/accounting/account-groups/${crypto.randomUUID()}`, {
        version: 1,
        name: 'Missing Group'
      }, adminAuth);
      assert.equal(notFound.status, 404);

      // System group -> 403
      const sysRes = await reqJson(baseUrl, 'PATCH', `/api/v1/accounting/account-groups/${systemGroupId}`, {
        version: 1,
        name: 'Modified Bank Accounts'
      }, adminAuth);
      assert.equal(sysRes.status, 403);

      // Immutable parentId / primaryNature / normalBalance -> 422
      const immutRes = await reqJson(baseUrl, 'PATCH', `/api/v1/accounting/account-groups/${freeGroupId}`, {
        version: 1,
        primaryNature: 'LIABILITY'
      }, adminAuth);
      assert.equal(immutRes.status, 422);

      // Deactivating parent group with active child -> 409
      const blockChild = await reqJson(baseUrl, 'PATCH', `/api/v1/accounting/account-groups/${customParentGroupId}`, {
        version: 1,
        status: 'INACTIVE'
      }, adminAuth);
      assert.equal(blockChild.status, 409);

      // Deactivate child group cleanly first (no child/ledgers)
      const deactChild = await reqJson(baseUrl, 'PATCH', `/api/v1/accounting/account-groups/${customChildGroupId}`, {
        version: 1,
        status: 'INACTIVE'
      }, adminAuth);
      assert.equal(deactChild.status, 200);
      assert.equal(deactChild.json.data.accountGroup.status, 'INACTIVE');

      // Now deactivating parent group still blocked (409) by active ledger
      const blockLedger = await reqJson(baseUrl, 'PATCH', `/api/v1/accounting/account-groups/${customParentGroupId}`, {
        version: 1,
        status: 'INACTIVE'
      }, adminAuth);
      assert.equal(blockLedger.status, 409);

      // Deactivating group with inactive ledger that has opening balance -> still blocked (409)
      const blockOb = await reqJson(baseUrl, 'PATCH', `/api/v1/accounting/account-groups/${obLedgerGroupId}`, {
        version: 1,
        status: 'INACTIVE'
      }, adminAuth);
      assert.equal(blockOb.status, 409);

      // Concurrent update race on freeGroupId (one renames & deactivates, one renames -> 200 + 409)
      const [g1, g2] = await Promise.all([
        reqJson(baseUrl, 'PATCH', `/api/v1/accounting/account-groups/${freeGroupId}`, {
          version: 1,
          name: 'Free Custom Renamed A',
          status: 'INACTIVE'
        }, adminAuth),
        reqJson(baseUrl, 'PATCH', `/api/v1/accounting/account-groups/${freeGroupId}`, {
          version: 1,
          name: 'Free Custom Renamed B'
        }, adminAuth)
      ]);
      const statuses = [g1.status, g2.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [200, 409]);
    });

    it('serializes concurrent group deactivation vs child/ledger creation and enforces parent-active reactivation rules', async () => {
      const adminAuth = { Authorization: `Bearer ${adminTok}` };

      // 1. Concurrent group deactivation vs child-group creation
      const raceParentForChild = await reqJson(baseUrl, 'POST', '/api/v1/accounting/account-groups', {
        code: `${tag}_RACE_PC`,
        name: 'Race Parent For Child',
        parentId: systemGroupId,
        primaryNature: 'ASSET',
        normalBalance: 'DR'
      }, adminAuth);
      assert.equal(raceParentForChild.status, 201);
      const rpcId = raceParentForChild.json.data.accountGroup.id;

      const [deactRes1, createChildRes] = await Promise.all([
        reqJson(baseUrl, 'PATCH', `/api/v1/accounting/account-groups/${rpcId}`, {
          version: 1,
          status: 'INACTIVE'
        }, adminAuth),
        reqJson(baseUrl, 'POST', '/api/v1/accounting/account-groups', {
          code: `${tag}_RACE_CH`,
          name: 'Race Child Group',
          parentId: rpcId,
          primaryNature: 'ASSET',
          normalBalance: 'DR'
        }, adminAuth)
      ]);
      const [[rpcRow]] = await pool.execute('SELECT status FROM account_groups WHERE id = ?;', [rpcId]);
      const [rpcChildren] = await pool.execute('SELECT status FROM account_groups WHERE parent_id = ?;', [rpcId]);
      if (deactRes1.status === 200) {
        assert.equal(createChildRes.status, 400);
        assert.equal(rpcRow.status, 'INACTIVE');
        assert.equal(rpcChildren.length, 0);
      } else {
        assert.equal(deactRes1.status, 409);
        assert.equal(createChildRes.status, 201);
        assert.equal(rpcRow.status, 'ACTIVE');
        assert.equal(rpcChildren.length, 1);
        assert.equal(rpcChildren[0].status, 'ACTIVE');
      }

      // 2. Concurrent group deactivation vs ledger creation
      const raceGroupForLedger = await reqJson(baseUrl, 'POST', '/api/v1/accounting/account-groups', {
        code: `${tag}_RACE_GL`,
        name: 'Race Group For Ledger',
        parentId: systemGroupId,
        primaryNature: 'ASSET',
        normalBalance: 'DR'
      }, adminAuth);
      assert.equal(raceGroupForLedger.status, 201);
      const rglId = raceGroupForLedger.json.data.accountGroup.id;

      const [deactRes2, createLedgerRes] = await Promise.all([
        reqJson(baseUrl, 'PATCH', `/api/v1/accounting/account-groups/${rglId}`, {
          version: 1,
          status: 'INACTIVE'
        }, adminAuth),
        reqJson(baseUrl, 'POST', '/api/v1/accounting/ledgers', {
          groupId: rglId,
          branchId: branch1Id,
          code: `${tag}_RACE_LDG`,
          name: 'Race Ledger',
          ledgerRole: 'BANK'
        }, adminAuth)
      ]);
      const [[rglRow]] = await pool.execute('SELECT status FROM account_groups WHERE id = ?;', [rglId]);
      const [rglLedgers] = await pool.execute('SELECT status FROM ledgers WHERE group_id = ?;', [rglId]);
      if (deactRes2.status === 200) {
        assert.equal(createLedgerRes.status, 400);
        assert.equal(rglRow.status, 'INACTIVE');
        assert.equal(rglLedgers.length, 0);
      } else {
        assert.equal(deactRes2.status, 409);
        assert.equal(createLedgerRes.status, 201);
        assert.equal(rglRow.status, 'ACTIVE');
        assert.equal(rglLedgers.length, 1);
        assert.equal(rglLedgers[0].status, 'ACTIVE');
      }

      // 3. Reactivation under INACTIVE parent rejected (409 + DB rollback), then succeeds under ACTIVE parent
      const reactParent = await reqJson(baseUrl, 'POST', '/api/v1/accounting/account-groups', {
        code: `${tag}_REACT_P`,
        name: 'Reactivation Parent',
        parentId: systemGroupId,
        primaryNature: 'ASSET',
        normalBalance: 'DR'
      }, adminAuth);
      assert.equal(reactParent.status, 201);
      const rpId = reactParent.json.data.accountGroup.id;

      const reactChild = await reqJson(baseUrl, 'POST', '/api/v1/accounting/account-groups', {
        code: `${tag}_REACT_C`,
        name: 'Reactivation Child',
        parentId: rpId,
        primaryNature: 'ASSET',
        normalBalance: 'DR'
      }, adminAuth);
      assert.equal(reactChild.status, 201);
      const rcId = reactChild.json.data.accountGroup.id;

      // Deactivate child, then parent
      const deactRc = await reqJson(baseUrl, 'PATCH', `/api/v1/accounting/account-groups/${rcId}`, {
        version: 1,
        status: 'INACTIVE'
      }, adminAuth);
      assert.equal(deactRc.status, 200);
      const deactRp = await reqJson(baseUrl, 'PATCH', `/api/v1/accounting/account-groups/${rpId}`, {
        version: 1,
        status: 'INACTIVE'
      }, adminAuth);
      assert.equal(deactRp.status, 200);

      // Attempt child reactivation while parent is INACTIVE -> 409 + rollback
      const reactKey = crypto.randomUUID();
      const blockedReact = await reqJson(baseUrl, 'PATCH', `/api/v1/accounting/account-groups/${rcId}`, {
        version: 2,
        status: 'ACTIVE'
      }, { ...adminAuth, 'Idempotency-Key': reactKey });
      assert.equal(blockedReact.status, 409);
      const [[rcStillInactive]] = await pool.execute('SELECT status, version FROM account_groups WHERE id = ?;', [rcId]);
      assert.equal(rcStillInactive.status, 'INACTIVE');
      assert.equal(rcStillInactive.version, 2);

      // Reactivate parent -> 200, then retry child reactivation with same key -> 200
      const reactRp = await reqJson(baseUrl, 'PATCH', `/api/v1/accounting/account-groups/${rpId}`, {
        version: 2,
        status: 'ACTIVE'
      }, adminAuth);
      assert.equal(reactRp.status, 200);

      const okReact = await reqJson(baseUrl, 'PATCH', `/api/v1/accounting/account-groups/${rcId}`, {
        version: 2,
        status: 'ACTIVE'
      }, { ...adminAuth, 'Idempotency-Key': reactKey });
      assert.equal(okReact.status, 200);
      assert.equal(okReact.json.data.accountGroup.status, 'ACTIVE');
      assert.equal(okReact.json.data.accountGroup.version, 3);

      // 4. Concurrent parent deactivation vs child reactivation (zero deadlocks, never ACTIVE child under INACTIVE parent)
      const deactRcAgain = await reqJson(baseUrl, 'PATCH', `/api/v1/accounting/account-groups/${rcId}`, {
        version: 3,
        status: 'INACTIVE'
      }, adminAuth);
      assert.equal(deactRcAgain.status, 200);

      const [parentDeactRace, childReactRace] = await Promise.all([
        reqJson(baseUrl, 'PATCH', `/api/v1/accounting/account-groups/${rpId}`, {
          version: 3,
          status: 'INACTIVE'
        }, adminAuth),
        reqJson(baseUrl, 'PATCH', `/api/v1/accounting/account-groups/${rcId}`, {
          version: 4,
          status: 'ACTIVE'
        }, adminAuth)
      ]);
      const [[finalParent]] = await pool.execute('SELECT status FROM account_groups WHERE id = ?;', [rpId]);
      const [[finalChild]] = await pool.execute('SELECT status FROM account_groups WHERE id = ?;', [rcId]);
      if (parentDeactRace.status === 200) {
        assert.equal(childReactRace.status, 409);
        assert.equal(finalParent.status, 'INACTIVE');
        assert.equal(finalChild.status, 'INACTIVE');
      } else {
        assert.equal(parentDeactRace.status, 409);
        assert.equal(childReactRace.status, 200);
        assert.equal(finalParent.status, 'ACTIVE');
        assert.equal(finalChild.status, 'ACTIVE');
      }
    });
  });

  describe('D. Accounting Period update safeguards & lock ordering', () => {
    it('enforces FY->period lock ordering, SQL UTC lock timestamps, lifecycle immutability, bounds/overlap checks, and races', async () => {
      const adminAuth = { Authorization: `Bearer ${adminTok}` };

      // Missing ID -> 404
      const notFound = await reqJson(baseUrl, 'PATCH', `/api/v1/accounting/periods/${crypto.randomUUID()}`, {
        version: 1,
        status: 'SOFT_LOCKED'
      }, adminAuth);
      assert.equal(notFound.status, 404);

      // Immutable period dates/code/FY -> 422
      const immutRes = await reqJson(baseUrl, 'PATCH', `/api/v1/accounting/periods/${openPeriodId}`, {
        version: 1,
        status: 'SOFT_LOCKED',
        startDateIst: '2026-04-02'
      }, adminAuth);
      assert.equal(immutRes.status, 422);

      // Period inside CLOSED FY cannot be updated -> 409
      const closedFyRes = await reqJson(baseUrl, 'PATCH', `/api/v1/accounting/periods/${periodInClosedFyId}`, {
        version: 1,
        status: 'SOFT_LOCKED'
      }, adminAuth);
      assert.equal(closedFyRes.status, 409);

      // OPEN -> SOFT_LOCKED sets lockedAtUtc and lockedByUserId
      const softRes = await reqJson(baseUrl, 'PATCH', `/api/v1/accounting/periods/${openPeriodId}`, {
        version: 1,
        status: 'SOFT_LOCKED'
      }, adminAuth);
      assert.equal(softRes.status, 200);
      assert.equal(softRes.json.data.period.status, 'SOFT_LOCKED');
      assert.equal(softRes.json.data.period.version, 2);
      assert.ok(softRes.json.data.period.lockedAtUtc);
      assert.equal(softRes.json.data.period.lockedByUserId, adminId);

      // SOFT_LOCKED -> OPEN clears lockedAtUtc and lockedByUserId
      const reopenRes = await reqJson(baseUrl, 'PATCH', `/api/v1/accounting/periods/${openPeriodId}`, {
        version: 2,
        status: 'OPEN'
      }, adminAuth);
      assert.equal(reopenRes.status, 200);
      assert.equal(reopenRes.json.data.period.status, 'OPEN');
      assert.equal(reopenRes.json.data.period.version, 3);
      assert.equal(reopenRes.json.data.period.lockedAtUtc, null);
      assert.equal(reopenRes.json.data.period.lockedByUserId, null);

      // Concurrent period race: one SOFT_LOCKs (200), concurrent loser gets 409
      const [p1, p2] = await Promise.all([
        reqJson(baseUrl, 'PATCH', `/api/v1/accounting/periods/${openPeriodId}`, {
          version: 3,
          status: 'CLOSED'
        }, adminAuth),
        reqJson(baseUrl, 'PATCH', `/api/v1/accounting/periods/${openPeriodId}`, {
          version: 3,
          status: 'SOFT_LOCKED'
        }, adminAuth)
      ]);
      const pStatuses = [p1.status, p2.status].sort((a, b) => a - b);
      assert.deepEqual(pStatuses, [200, 409]);

      // Verify CLOSED cannot be reopened (409)
      const winner = p1.status === 200 ? p1.json.data.period : p2.json.data.period;
      if (winner.status === 'SOFT_LOCKED') {
        const closeNow = await reqJson(baseUrl, 'PATCH', `/api/v1/accounting/periods/${openPeriodId}`, {
          version: winner.version,
          status: 'CLOSED'
        }, adminAuth);
        assert.equal(closeNow.status, 200);
      }
      const [[closedPeriodRow]] = await pool.execute('SELECT status, version FROM accounting_periods WHERE id = ?;', [openPeriodId]);
      assert.equal(closedPeriodRow.status, 'CLOSED');

      const reopenClosed = await reqJson(baseUrl, 'PATCH', `/api/v1/accounting/periods/${openPeriodId}`, {
        version: closedPeriodRow.version,
        status: 'OPEN'
      }, adminAuth);
      assert.equal(reopenClosed.status, 409);

      // Concurrent period update + FY update (verifies canonical FY -> period lock ordering prevents deadlocks)
      const [fyRace, perRace] = await Promise.all([
        reqJson(baseUrl, 'PATCH', `/api/v1/accounting/financial-years/${openFyId}`, {
          version: 1,
          code: `${tag}_FY_OPEN_REN`
        }, adminAuth),
        reqJson(baseUrl, 'PATCH', `/api/v1/accounting/periods/${secondOpenPeriodId}`, {
          version: 1,
          status: 'SOFT_LOCKED'
        }, adminAuth)
      ]);
      assert.equal(fyRace.status, 200);
      assert.equal(perRace.status, 200);

      // Bounds guard: if legacy/corrupted period falls outside FY dates, update returns 409 cleanly & rolls back
      await pool.execute("UPDATE accounting_periods SET start_date_ist = '2026-03-15' WHERE id = ?;", [secondOpenPeriodId]);
      const outBounds = await reqJson(baseUrl, 'PATCH', `/api/v1/accounting/periods/${secondOpenPeriodId}`, {
        version: 2,
        status: 'CLOSED'
      }, adminAuth);
      assert.equal(outBounds.status, 409);
      const [[secStillSoft]] = await pool.execute('SELECT status, version FROM accounting_periods WHERE id = ?;', [secondOpenPeriodId]);
      assert.equal(secStillSoft.status, 'SOFT_LOCKED');
      assert.equal(secStillSoft.version, 2);

      // Overlap conflict guard: restore valid start_date_ist but overlap openPeriodId ('2026-04-15'..), verify 409 & rollback
      await pool.execute("UPDATE accounting_periods SET start_date_ist = '2026-04-15' WHERE id = ?;", [secondOpenPeriodId]);
      const overlapRes = await reqJson(baseUrl, 'PATCH', `/api/v1/accounting/periods/${secondOpenPeriodId}`, {
        version: 2,
        status: 'CLOSED'
      }, adminAuth);
      assert.equal(overlapRes.status, 409);
      const [[secAfterOverlap]] = await pool.execute('SELECT status, version FROM accounting_periods WHERE id = ?;', [secondOpenPeriodId]);
      assert.equal(secAfterOverlap.status, 'SOFT_LOCKED');
      assert.equal(secAfterOverlap.version, 2);

      // Restore non-overlapping dates on secondOpenPeriodId ('2026-05-01'..'2026-05-31')
      await pool.execute("UPDATE accounting_periods SET start_date_ist = '2026-05-01' WHERE id = ?;", [secondOpenPeriodId]);

      // Incomplete optional vouchers schema guard on SOFT_LOCKED -> OPEN: fails safely (409) & rolls back
      const reopenSecondKey = crypto.randomUUID();
      try {
        await pool.query('CREATE TABLE `vouchers` (`id` CHAR(36) NOT NULL PRIMARY KEY) ENGINE=InnoDB;');
        const incompleteVoucherRes = await reqJson(baseUrl, 'PATCH', `/api/v1/accounting/periods/${secondOpenPeriodId}`, {
          version: 2,
          status: 'OPEN'
        }, { ...adminAuth, 'Idempotency-Key': reopenSecondKey });
        assert.equal(incompleteVoucherRes.status, 409);
        const [[secStillLocked]] = await pool.execute('SELECT status, version, locked_at_utc FROM accounting_periods WHERE id = ?;', [secondOpenPeriodId]);
        assert.equal(secStillLocked.status, 'SOFT_LOCKED');
        assert.equal(secStillLocked.version, 2);
        assert.ok(secStillLocked.locked_at_utc);
      } finally {
        await pool.query('DROP TABLE IF EXISTS `vouchers`;');
      }

      // Without vouchers table (Migration 007 state), retrying SOFT_LOCKED -> OPEN with same key succeeds cleanly
      const reopenSecondOk = await reqJson(baseUrl, 'PATCH', `/api/v1/accounting/periods/${secondOpenPeriodId}`, {
        version: 2,
        status: 'OPEN'
      }, { ...adminAuth, 'Idempotency-Key': reopenSecondKey });
      assert.equal(reopenSecondOk.status, 200);
      assert.equal(reopenSecondOk.json.data.period.status, 'OPEN');
      assert.equal(reopenSecondOk.json.data.period.version, 3);
      assert.equal(reopenSecondOk.json.data.period.lockedAtUtc, null);
    });
  });
});
