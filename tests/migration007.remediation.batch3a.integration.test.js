const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const mysql = require('mysql2/promise');
const dotenv = require('dotenv');

const DISPOSABLE_DB = `_sst_m007_batch3a_${Date.now()}`;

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

describe('Migration 007 Batch 3A API Validation, Pagination & Authz-Before-Lookup (Disposable Database)', () => {
  let server;
  let baseUrl;
  const tag = `b3a_${Date.now()}`;

  let adminTok;
  let branchFinTok;
  let assignedFarmTok;

  let branch1Id;
  let branch2Id;
  let bankGrpId;
  let branch1LedgerAId;
  let branch1LedgerBId;
  let branch2InactiveLedgerId;
  let validFyId;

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
    const farmCatId = crypto.randomUUID();
    const farm1Id = crypto.randomUUID();
    await pool.execute(
      'INSERT INTO branches (id, code, name, status) VALUES (?, ?, ?, ?), (?, ?, ?, ?);',
      [branch1Id, `${tag}_BR1`, 'Batch3A Branch 1', 'ACTIVE', branch2Id, `${tag}_BR2`, 'Batch3A Branch 2', 'ACTIVE']
    );
    await pool.execute('INSERT INTO farm_categories (id, code, name, status) VALUES (?, ?, ?, ?);', [
      farmCatId, `${tag}_FC`, 'Broiler', 'ACTIVE'
    ]);
    await pool.execute('INSERT INTO farms (id, branch_id, category_id, code, name, status) VALUES (?, ?, ?, ?, ?, ?);', [
      farm1Id, branch1Id, farmCatId, `${tag}_F1`, 'Farm 1', 'ACTIVE'
    ]);

    const branchFinRoleId = crypto.randomUUID();
    const farmRoleId = crypto.randomUUID();
    await pool.execute(
      `INSERT INTO roles (id, code, name, description, is_wildcard_admin, scope_mode, is_system, status)
       VALUES
       (?, ?, 'B3A Branch Fin', 'Branch scope', 0, 'BRANCH', 0, 'ACTIVE'),
       (?, ?, 'B3A Farm Role', 'Farm scope', 0, 'ASSIGNED_FARM', 0, 'ACTIVE');`,
      [branchFinRoleId, `${tag}_BR_FIN`, farmRoleId, `${tag}_AF`]
    );
    await pool.execute(
      `INSERT INTO role_permissions (role_id, permission_id)
       SELECT ?, id FROM permissions WHERE perm_key LIKE 'accounting.%';`,
      [branchFinRoleId]
    );
    await pool.execute(
      `INSERT INTO role_permissions (role_id, permission_id)
       SELECT ?, id FROM permissions WHERE perm_key LIKE 'accounting.%';`,
      [farmRoleId]
    );

    const [[superAdminRole]] = await pool.execute("SELECT id FROM roles WHERE code = 'SUPER_ADMIN' LIMIT 1;");
    const hash = await bcrypt.hash('Batch3ATest#1', 10);
    const adminId = crypto.randomUUID();
    const finId = crypto.randomUUID();
    const afId = crypto.randomUUID();

    await pool.execute(
      `INSERT INTO users (id, username, full_name, phone, password_hash, role_id, primary_branch_id, status, must_change_password)
       VALUES
       (?, ?, 'B3A Admin', '9833000001', ?, ?, NULL, 'ACTIVE', 0),
       (?, ?, 'B3A Branch Fin', '9833000002', ?, ?, ?, 'ACTIVE', 0),
       (?, ?, 'B3A Assigned Farm', '9833000003', ?, ?, ?, 'ACTIVE', 0);`,
      [
        adminId, `${tag}_adm`, hash, superAdminRole.id,
        finId, `${tag}_fin`, hash, branchFinRoleId, branch1Id,
        afId, `${tag}_af`, hash, farmRoleId, branch1Id
      ]
    );
    await pool.execute('INSERT INTO user_branch_assignments (user_id, branch_id, is_active) VALUES (?, ?, 1), (?, ?, 1);', [
      finId, branch1Id, afId, branch1Id
    ]);
    await pool.execute('INSERT INTO user_farm_assignments (user_id, branch_id, farm_id, is_active) VALUES (?, ?, ?, 1);', [
      afId, branch1Id, farm1Id
    ]);

    const makeTok = async (userId, accountType = null) => {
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
    assignedFarmTok = await makeTok(afId, null);

    const [[bankGrp]] = await pool.execute("SELECT id FROM account_groups WHERE code = 'BANK_ACCOUNTS' LIMIT 1;");
    bankGrpId = bankGrp.id;
    branch1LedgerAId = crypto.randomUUID();
    branch1LedgerBId = crypto.randomUUID();
    branch2InactiveLedgerId = crypto.randomUUID();

    await pool.execute(
      `INSERT INTO ledgers (id, group_id, branch_id, code, name, ledger_role, party_type, party_id, allow_manual_posting, is_system, status)
       VALUES
       (?, ?, ?, ?, 'B1 Bank A', 'BANK', 'NONE', NULL, 1, 0, 'ACTIVE'),
       (?, ?, ?, ?, 'B1 Bank B', 'BANK', 'NONE', NULL, 1, 0, 'ACTIVE'),
       (?, ?, ?, ?, 'B2 Inactive Bank', 'BANK', 'NONE', NULL, 1, 0, 'INACTIVE');`,
      [
        branch1LedgerAId, bankGrpId, branch1Id, `${tag}_B1A`,
        branch1LedgerBId, bankGrpId, branch1Id, `${tag}_B1B`,
        branch2InactiveLedgerId, bankGrpId, branch2Id, `${tag}_B2I`
      ]
    );

    validFyId = crypto.randomUUID();
    await pool.execute(
      "INSERT INTO financial_years (id, code, start_date_ist, end_date_ist, status) VALUES (?, ?, '2026-04-01', '2027-03-31', 'OPEN');",
      [validFyId, `${tag}_FY26`]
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

  it('Scope A: Malformed branch UUID returns 422 before branch scope; valid unauthorized branch returns 403/404', async () => {
    const malformedAdmin = await reqJson(
      baseUrl,
      'PUT',
      '/api/v1/accounting/branch-tax-profiles/not-a-uuid',
      { stateCode: '33', gstRegistrationType: 'REGULAR' },
      { Authorization: `Bearer ${adminTok}` }
    );
    assert.equal(malformedAdmin.status, 422);

    const malformedBranchUser = await reqJson(
      baseUrl,
      'PUT',
      '/api/v1/accounting/branch-tax-profiles/12345',
      { stateCode: '33', gstRegistrationType: 'REGULAR' },
      { Authorization: `Bearer ${branchFinTok}` }
    );
    assert.equal(malformedBranchUser.status, 422);

    // Valid UUID belonging to unauthorized branch2 -> 403 Forbidden
    const unauthBranch = await reqJson(
      baseUrl,
      'PUT',
      `/api/v1/accounting/branch-tax-profiles/${branch2Id}`,
      { stateCode: '33', gstRegistrationType: 'REGULAR' },
      { Authorization: `Bearer ${branchFinTok}` }
    );
    assert.equal(unauthBranch.status, 403);

    // Valid UUID nonexistent branch as SUPER_ADMIN -> 404 Not Found
    const missingBranchAdmin = await reqJson(
      baseUrl,
      'PUT',
      `/api/v1/accounting/branch-tax-profiles/${crypto.randomUUID()}`,
      { stateCode: '33', gstRegistrationType: 'REGULAR' },
      { Authorization: `Bearer ${adminTok}` }
    );
    assert.equal(missingBranchAdmin.status, 404);

    // Valid authorized branch -> 200 OK
    const validBranch = await reqJson(
      baseUrl,
      'PUT',
      `/api/v1/accounting/branch-tax-profiles/${branch1Id}`,
      { stateCode: '33', gstRegistrationType: 'REGULAR' },
      { Authorization: `Bearer ${branchFinTok}` }
    );
    assert.equal(validBranch.status, 200);
  });

  it('Scope B: Rejects invalid GET UUID/enum filters and invalid dates/date ranges with 422', async () => {
    const adminH = { Authorization: `Bearer ${adminTok}` };

    const badGetQueries = [
      '/api/v1/accounting/branch-tax-profiles?branchId=not-a-uuid',
      '/api/v1/accounting/policy-approvals?policyKey=ACCT-99',
      '/api/v1/accounting/financial-years?status=INVALID',
      '/api/v1/accounting/periods?financialYearId=bad-uuid',
      '/api/v1/accounting/periods?status=BAD_STATUS',
      '/api/v1/accounting/tax-rates?status=BOGUS',
      '/api/v1/accounting/tax-rates?taxability=ZERO_INVALID',
      '/api/v1/accounting/account-groups?status=BOGUS',
      '/api/v1/accounting/account-groups?primaryNature=REVENUE_FAKE',
      '/api/v1/accounting/ledgers?groupId=not-uuid',
      '/api/v1/accounting/ledgers?branchId=not-uuid',
      '/api/v1/accounting/ledgers?ledgerRole=FAKE_ROLE',
      '/api/v1/accounting/ledgers?status=DISABLED',
      '/api/v1/accounting/opening-balances?financialYearId=bad',
      '/api/v1/accounting/opening-balances?branchId=bad'
    ];
    for (const url of badGetQueries) {
      const res = await reqJson(baseUrl, 'GET', url, undefined, adminH);
      assert.equal(res.status, 422, `Expected 422 for GET ${url}, got ${res.status}`);
    }

    // Invalid calendar dates & inverted date ranges on write endpoints -> 422
    const invalidFyDate = await reqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/financial-years',
      { code: `${tag}_BAD_D`, startDateIst: '2026-02-30', endDateIst: '2027-03-31' },
      adminH
    );
    assert.equal(invalidFyDate.status, 422);

    const invertedFyRange = await reqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/financial-years',
      { code: `${tag}_INV_R`, startDateIst: '2028-04-01', endDateIst: '2027-03-31' },
      adminH
    );
    assert.equal(invertedFyRange.status, 422);

    const invertedPeriodRange = await reqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/periods',
      { financialYearId: validFyId, periodCode: '2026-05', startDateIst: '2026-05-31', endDateIst: '2026-05-01' },
      adminH
    );
    assert.equal(invertedPeriodRange.status, 422);

    const invalidObDate = await reqJson(
      baseUrl,
      'PUT',
      '/api/v1/accounting/opening-balances',
      {
        financialYearId: validFyId,
        ledgerId: branch1LedgerAId,
        branchId: branch1Id,
        openingDebit: '100.0000',
        openingCredit: '0.0000',
        asOfDateIst: '2026-04-31'
      },
      { Authorization: `Bearer ${branchFinTok}`, 'Idempotency-Key': crypto.randomUUID() }
    );
    assert.equal(invalidObDate.status, 422);
  });

  it('Scope B & C: Rejects bad pagination values with 422, serves deterministic bounded pages & preserves totals/compatibility', async () => {
    const adminH = { Authorization: `Bearer ${adminTok}` };
    const listEndpoints = [
      '/api/v1/accounting/branch-tax-profiles',
      '/api/v1/accounting/policy-approvals',
      '/api/v1/accounting/financial-years',
      '/api/v1/accounting/periods',
      '/api/v1/accounting/tax-rates',
      '/api/v1/accounting/account-groups',
      '/api/v1/accounting/ledgers',
      '/api/v1/accounting/opening-balances'
    ];

    for (const ep of listEndpoints) {
      for (const badQ of ['?page=-1', '?page=abc', '?size=0', '?size=-5', '?size=101', '?size=abc']) {
        const res = await reqJson(baseUrl, 'GET', `${ep}${badQ}`, undefined, adminH);
        assert.equal(res.status, 422, `Expected 422 for GET ${ep}${badQ}, got ${res.status}`);
      }
    }

    // Seed balanced opening balances across 2 ledgers to verify deterministic pagination + exact totals
    await reqJson(
      baseUrl,
      'PUT',
      '/api/v1/accounting/opening-balances',
      {
        financialYearId: validFyId,
        ledgerId: branch1LedgerAId,
        branchId: branch1Id,
        openingDebit: '5000.0000',
        openingCredit: '0.0000',
        asOfDateIst: '2026-04-01'
      },
      { Authorization: `Bearer ${branchFinTok}`, 'Idempotency-Key': crypto.randomUUID() }
    );
    await reqJson(
      baseUrl,
      'PUT',
      '/api/v1/accounting/opening-balances',
      {
        financialYearId: validFyId,
        ledgerId: branch1LedgerBId,
        branchId: branch1Id,
        openingDebit: '0.0000',
        openingCredit: '5000.0000',
        asOfDateIst: '2026-04-01'
      },
      { Authorization: `Bearer ${branchFinTok}`, 'Idempotency-Key': crypto.randomUUID() }
    );

    const obP0 = await reqJson(
      baseUrl,
      'GET',
      `/api/v1/accounting/opening-balances?financialYearId=${validFyId}&page=0&size=1`,
      undefined,
      { Authorization: `Bearer ${branchFinTok}` }
    );
    const obP1 = await reqJson(
      baseUrl,
      'GET',
      `/api/v1/accounting/opening-balances?financialYearId=${validFyId}&page=1&size=1`,
      undefined,
      { Authorization: `Bearer ${branchFinTok}` }
    );
    assert.equal(obP0.status, 200);
    assert.equal(obP1.status, 200);
    assert.equal(obP0.json.data.openingBalances.length, 1);
    assert.equal(obP1.json.data.openingBalances.length, 1);
    assert.notEqual(obP0.json.data.openingBalances[0].id, obP1.json.data.openingBalances[0].id);
    assert.equal(obP0.json.data.pagination.totalItems, 2);
    assert.equal(obP0.json.data.pagination.totalPages, 2);
    // Totals must still reflect full matching dataset across all pages
    assert.equal(obP0.json.data.totals.totalDebit, '5000.0000');
    assert.equal(obP0.json.data.totals.totalCredit, '5000.0000');
    assert.equal(obP0.json.data.totals.isBalanced, true);

    // Deterministic tax-rates pagination (7 seeded rates -> size=3 produces disjoint ordered pages)
    const tr0 = await reqJson(baseUrl, 'GET', '/api/v1/accounting/tax-rates?page=0&size=3', undefined, adminH);
    const tr1 = await reqJson(baseUrl, 'GET', '/api/v1/accounting/tax-rates?page=1&size=3', undefined, adminH);
    assert.equal(tr0.status, 200);
    assert.equal(tr1.status, 200);
    assert.equal(tr0.json.data.taxRates.length, 3);
    assert.equal(tr1.json.data.taxRates.length, 3);
    assert.equal(tr0.json.data.pagination.totalItems, 7);
    assert.equal(tr0.json.data.pagination.totalPages, 3);
    const ids0 = new Set(tr0.json.data.taxRates.map((x) => x.id));
    for (const row of tr1.json.data.taxRates) {
      assert.equal(ids0.has(row.id), false);
    }

    // Existing unpaginated valid requests retain compatible payload shapes
    const csGet = await reqJson(baseUrl, 'GET', '/api/v1/accounting/company-settings', undefined, adminH);
    assert.equal(csGet.status, 200);
    assert.ok(csGet.json.data.settings);

    const agGet = await reqJson(baseUrl, 'GET', '/api/v1/accounting/account-groups?primaryNature=ASSET', undefined, adminH);
    assert.equal(agGet.status, 200);
    assert.ok(Array.isArray(agGet.json.data.accountGroups));
    assert.ok(agGet.json.data.accountGroups.length > 0);
    assert.equal(agGet.json.data.pagination.page, 0);

    const ledGet = await reqJson(baseUrl, 'GET', '/api/v1/accounting/ledgers?ledgerRole=INVENTORY_CONTROL', undefined, adminH);
    assert.equal(ledGet.status, 200);
    assert.equal(ledGet.json.data.items.length, 1);
  });

  it('Scope D: Cross-branch & ASSIGNED_FARM authorization precedes ledger/FY existence & status checks', async () => {
    // 1. Branch1 user passes unauthorized branch2Id alongside nonexistent/invalid FY & ledger -> 403 (never 400/422)
    const crossBranchBadIds = await reqJson(
      baseUrl,
      'PUT',
      '/api/v1/accounting/opening-balances',
      {
        financialYearId: crypto.randomUUID(),
        ledgerId: crypto.randomUUID(),
        branchId: branch2Id,
        openingDebit: '100.0000',
        openingCredit: '0.0000',
        asOfDateIst: '2026-04-01'
      },
      { Authorization: `Bearer ${branchFinTok}`, 'Idempotency-Key': crypto.randomUUID() }
    );
    assert.equal(crossBranchBadIds.status, 403);

    // 2. Branch1 user passes valid branch1Id + inactive branch2 ledgerId -> 403 (not 400 inactive leak)
    const crossBranchLedgerProbe = await reqJson(
      baseUrl,
      'PUT',
      '/api/v1/accounting/opening-balances',
      {
        financialYearId: validFyId,
        ledgerId: branch2InactiveLedgerId,
        branchId: branch1Id,
        openingDebit: '100.0000',
        openingCredit: '0.0000',
        asOfDateIst: '2026-04-01'
      },
      { Authorization: `Bearer ${branchFinTok}`, 'Idempotency-Key': crypto.randomUUID() }
    );
    assert.equal(crossBranchLedgerProbe.status, 403);

    // 3. Branch1 user tries PATCH /ledgers/:branch2LedgerId with stale version -> 403 (not 409 version leak)
    const crossBranchPatchLedger = await reqJson(
      baseUrl,
      'PATCH',
      `/api/v1/accounting/ledgers/${branch2InactiveLedgerId}`,
      { version: 999, name: 'Probe Version' },
      { Authorization: `Bearer ${branchFinTok}` }
    );
    assert.equal(crossBranchPatchLedger.status, 403);

    // 4. ASSIGNED_FARM user receives 403 before FY/ledger lookup even when supplying invalid IDs
    const assignedFarmProbe = await reqJson(
      baseUrl,
      'PUT',
      '/api/v1/accounting/opening-balances',
      {
        financialYearId: crypto.randomUUID(),
        ledgerId: crypto.randomUUID(),
        branchId: branch1Id,
        openingDebit: '100.0000',
        openingCredit: '0.0000',
        asOfDateIst: '2026-04-01'
      },
      { Authorization: `Bearer ${assignedFarmTok}`, 'Idempotency-Key': crypto.randomUUID() }
    );
    assert.equal(assignedFarmProbe.status, 403);

    const assignedFarmPatchProbe = await reqJson(
      baseUrl,
      'PATCH',
      `/api/v1/accounting/ledgers/${crypto.randomUUID()}`,
      { version: 1, name: 'Probe' },
      { Authorization: `Bearer ${assignedFarmTok}` }
    );
    assert.equal(assignedFarmPatchProbe.status, 403);
  });
});
