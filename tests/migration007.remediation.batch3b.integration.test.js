const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const mysql = require('mysql2/promise');
const dotenv = require('dotenv');

const DISPOSABLE_DB = `_sst_m007_batch3b_${Date.now()}`;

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

// Raw request helper that NEVER auto-injects Idempotency-Key so missing/replay cases are explicit
const rawReqJson = async (baseUrl, method, urlPath, body, headers = {}) => {
  const opts = {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Client': 'android',
      ...(['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) ? { 'X-SST': '1' } : {}),
      ...headers
    }
  };
  if (body !== undefined) {
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(`${baseUrl}${urlPath}`, opts);
  const json = await res.json();
  return { status: res.status, json };
};

describe('Migration 007 Batch 3B Mandatory Accounting Idempotency (Disposable Database)', () => {
  let server;
  let baseUrl;
  const tag = `b3b_${Date.now()}`;

  let adminId;
  let adminTok;
  let branch1Id;
  let assetGroupId;
  let fy1Id;
  let period1Id;
  let taxRate1Id;
  let customGroupId;
  let ledger1Id;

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
    await pool.execute(
      'INSERT INTO branches (id, code, name, status) VALUES (?, ?, ?, ?);',
      [branch1Id, `${tag}_BR1`, 'Batch3B Branch 1', 'ACTIVE']
    );

    const [[superAdminRole]] = await pool.execute("SELECT id FROM roles WHERE code = 'SUPER_ADMIN' LIMIT 1;");
    const hash = await bcrypt.hash('Batch3BTest#1', 10);
    adminId = crypto.randomUUID();
    await pool.execute(
      `INSERT INTO users (id, username, full_name, phone, password_hash, role_id, primary_branch_id, status, must_change_password)
       VALUES (?, ?, 'B3B Admin', '9844000001', ?, ?, NULL, 'ACTIVE', 0);`,
      [adminId, `${tag}_adm`, hash, superAdminRole.id]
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

    const [[bankGrp]] = await pool.execute("SELECT id FROM account_groups WHERE code = 'BANK_ACCOUNTS' LIMIT 1;");
    assetGroupId = bankGrp.id;

    fy1Id = crypto.randomUUID();
    await pool.execute(
      "INSERT INTO financial_years (id, code, start_date_ist, end_date_ist, status) VALUES (?, ?, '2026-04-01', '2027-03-31', 'OPEN');",
      [fy1Id, `${tag}_FY1`]
    );

    period1Id = crypto.randomUUID();
    await pool.execute(
      "INSERT INTO accounting_periods (id, financial_year_id, period_code, start_date_ist, end_date_ist, status) VALUES (?, ?, '2026-04', '2026-04-01', '2026-04-30', 'OPEN');",
      [period1Id, fy1Id]
    );

    taxRate1Id = crypto.randomUUID();
    await pool.execute(
      `INSERT INTO tax_rates (id, code, name, supply_type, taxability, gst_rate_pct, cgst_rate_pct, sgst_rate_pct, igst_rate_pct, cess_pct, is_system, status)
       VALUES (?, ?, 'Custom 1%', 'GOODS', 'TAXABLE', '1.0000', '0.5000', '0.5000', '1.0000', '0.0000', 0, 'ACTIVE');`,
      [taxRate1Id, `${tag}_TR1`]
    );

    customGroupId = crypto.randomUUID();
    await pool.execute(
      `INSERT INTO account_groups (id, code, name, parent_id, primary_nature, normal_balance, affects_gross_profit, is_system, status)
       VALUES (?, ?, 'Custom Asset Group', ?, 'ASSET', 'DR', 0, 0, 'ACTIVE');`,
      [customGroupId, `${tag}_GRP1`, assetGroupId]
    );

    ledger1Id = crypto.randomUUID();
    await pool.execute(
      `INSERT INTO ledgers (id, group_id, branch_id, code, name, ledger_role, party_type, party_id, allow_manual_posting, is_system, status)
       VALUES (?, ?, ?, ?, 'Ledger 1', 'BANK', 'NONE', NULL, 1, 0, 'ACTIVE');`,
      [ledger1Id, assetGroupId, branch1Id, `${tag}_L1`]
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

  it('Enforces Idempotency-Key (400 missing/malformed) across all 14 accounting writes while keeping 9 GETs & Stage 1/2 unaffected', async () => {
    const auth = { Authorization: `Bearer ${adminTok}` };

    const writeCases = [
      ['PATCH', '/api/v1/accounting/company-settings', { version: 1, tradeName: 'No Key Trade' }],
      ['PUT', `/api/v1/accounting/branch-tax-profiles/${branch1Id}`, { stateCode: '33', gstRegistrationType: 'REGULAR' }],
      ['POST', '/api/v1/accounting/policy-approvals', { policyKey: 'ACCT-05', approvedValue: 'INVOICE_HALF_UP', approvalReferenceNo: 'NOKEY-1', approvalNotes: 'No key' }],
      ['POST', '/api/v1/accounting/financial-years', { code: `${tag}_NOKEY_FY`, startDateIst: '2027-04-01', endDateIst: '2028-03-31' }],
      ['PATCH', `/api/v1/accounting/financial-years/${fy1Id}`, { version: 1, code: `${tag}_FY1_NK` }],
      ['POST', '/api/v1/accounting/periods', { financialYearId: fy1Id, periodCode: '2026-05', startDateIst: '2026-05-01', endDateIst: '2026-05-31' }],
      ['PATCH', `/api/v1/accounting/periods/${period1Id}`, { version: 1, status: 'SOFT_LOCKED' }],
      ['POST', '/api/v1/accounting/tax-rates', { code: `${tag}_NK_TR`, name: 'No Key Tax', taxability: 'TAXABLE', gstRatePct: '5.0000', cgstRatePct: '2.5000', sgstRatePct: '2.5000', igstRatePct: '5.0000' }],
      ['PATCH', `/api/v1/accounting/tax-rates/${taxRate1Id}`, { version: 1, name: 'No Key Upd' }],
      ['POST', '/api/v1/accounting/account-groups', { code: `${tag}_NK_GRP`, name: 'No Key Grp', primaryNature: 'ASSET', normalBalance: 'DR' }],
      ['PATCH', `/api/v1/accounting/account-groups/${customGroupId}`, { version: 1, name: 'No Key Grp Upd' }],
      ['POST', '/api/v1/accounting/ledgers', { groupId: assetGroupId, branchId: branch1Id, code: `${tag}_NK_LED`, name: 'No Key Ledger', ledgerRole: 'BANK' }],
      ['PATCH', `/api/v1/accounting/ledgers/${ledger1Id}`, { version: 1, name: 'No Key Ledger Upd' }],
      ['PUT', '/api/v1/accounting/opening-balances', { financialYearId: fy1Id, ledgerId: ledger1Id, branchId: branch1Id, openingDebit: '100.0000', openingCredit: '0.0000', asOfDateIst: '2026-04-01' }]
    ];

    for (const [method, url, body] of writeCases) {
      const missingRes = await rawReqJson(baseUrl, method, url, body, auth);
      assert.equal(missingRes.status, 400, `Expected 400 for missing key on ${method} ${url}, got ${missingRes.status}`);

      const badKeyRes = await rawReqJson(baseUrl, method, url, body, { ...auth, 'Idempotency-Key': 'not-a-uuid' });
      assert.equal(badKeyRes.status, 400, `Expected 400 for malformed key on ${method} ${url}, got ${badKeyRes.status}`);
    }

    // All 9 accounting GET endpoints MUST NOT require Idempotency-Key
    const getUrls = [
      '/api/v1/accounting/company-settings',
      '/api/v1/accounting/branch-tax-profiles',
      '/api/v1/accounting/policy-approvals',
      '/api/v1/accounting/financial-years',
      '/api/v1/accounting/periods',
      '/api/v1/accounting/tax-rates',
      '/api/v1/accounting/account-groups',
      '/api/v1/accounting/ledgers',
      '/api/v1/accounting/opening-balances'
    ];
    for (const url of getUrls) {
      const getRes = await rawReqJson(baseUrl, 'GET', url, undefined, auth);
      assert.equal(getRes.status, 200, `GET ${url} should not require Idempotency-Key`);
    }

    // Stage 1 and Stage 2 POST endpoints MUST remain unaffected (still succeed without Idempotency-Key)
    const stage1NoKey = await rawReqJson(
      baseUrl,
      'POST',
      '/api/v1/branches',
      { code: `${tag}_S1B`, name: 'Stage 1 Optional Key Branch' },
      auth
    );
    assert.equal(stage1NoKey.status, 201);

    const stage2NoKey = await rawReqJson(
      baseUrl,
      'POST',
      '/api/v1/suppliers',
      { code: `${tag}_S2S`, name: 'Stage 2 Optional Key Supplier', branchId: branch1Id },
      auth
    );
    assert.equal(stage2NoKey.status, 201);
  });

  it('Replays identical writes safely, rejects changed payloads (422) & creates distinct entities with independent keys', async () => {
    const auth = { Authorization: `Bearer ${adminTok}` };

    // 1. Valid key + identical replay + changed payload mismatch (422)
    const fyKey = crypto.randomUUID();
    const fyPayload = { code: `${tag}_IDEMP_FY`, startDateIst: '2028-04-01', endDateIst: '2029-03-31' };
    const fy1 = await rawReqJson(baseUrl, 'POST', '/api/v1/accounting/financial-years', fyPayload, {
      ...auth,
      'Idempotency-Key': fyKey
    });
    assert.equal(fy1.status, 201);

    const fyReplay = await rawReqJson(baseUrl, 'POST', '/api/v1/accounting/financial-years', fyPayload, {
      ...auth,
      'Idempotency-Key': fyKey
    });
    assert.equal(fyReplay.status, 201);
    assert.equal(fyReplay.json.data.financialYear.id, fy1.json.data.financialYear.id);

    const fyChanged = await rawReqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/financial-years',
      { code: `${tag}_IDEMP_FY_DIFF`, startDateIst: '2028-04-01', endDateIst: '2029-03-31' },
      { ...auth, 'Idempotency-Key': fyKey }
    );
    assert.equal(fyChanged.status, 422);

    // 2. PATCH replay & changed payload rejection
    const csKey = crypto.randomUUID();
    const csBody = { version: 1, tradeName: 'SST Replayed Trade' };
    const cs1 = await rawReqJson(baseUrl, 'PATCH', '/api/v1/accounting/company-settings', csBody, {
      ...auth,
      'Idempotency-Key': csKey
    });
    assert.equal(cs1.status, 200);
    assert.equal(cs1.json.data.settings.version, 2);

    const csReplay = await rawReqJson(baseUrl, 'PATCH', '/api/v1/accounting/company-settings', csBody, {
      ...auth,
      'Idempotency-Key': csKey
    });
    assert.equal(csReplay.status, 200);
    assert.equal(csReplay.json.data.settings.version, 2);

    const csChanged = await rawReqJson(
      baseUrl,
      'PATCH',
      '/api/v1/accounting/company-settings',
      { version: 1, tradeName: 'Different Payload' },
      { ...auth, 'Idempotency-Key': csKey }
    );
    assert.equal(csChanged.status, 422);

    // 3. Independent commands with different keys create distinct entities
    const t1 = await rawReqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/tax-rates',
      { code: `${tag}_IND1`, name: 'Indep Tax 1', taxability: 'EXEMPT', gstRatePct: '0.0000', cgstRatePct: '0.0000', sgstRatePct: '0.0000', igstRatePct: '0.0000' },
      { ...auth, 'Idempotency-Key': crypto.randomUUID() }
    );
    const t2 = await rawReqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/tax-rates',
      { code: `${tag}_IND2`, name: 'Indep Tax 2', taxability: 'NIL_RATED', gstRatePct: '0.0000', cgstRatePct: '0.0000', sgstRatePct: '0.0000', igstRatePct: '0.0000' },
      { ...auth, 'Idempotency-Key': crypto.randomUUID() }
    );
    assert.equal(t1.status, 201);
    assert.equal(t2.status, 201);
    assert.notEqual(t1.json.data.taxRate.id, t2.json.data.taxRate.id);
  });

  it('Handles concurrent duplicate requests safely & rolls back cleanly for retry on transient/business failures', async () => {
    const auth = { Authorization: `Bearer ${adminTok}` };

    // 1. Concurrent identical POST /ledgers with same Idempotency-Key -> strictly 1 ledger created
    const concKey = crypto.randomUUID();
    const ledBody = {
      groupId: assetGroupId,
      branchId: branch1Id,
      code: `${tag}_CONC_LED`,
      name: 'Concurrent Idemp Ledger',
      ledgerRole: 'BANK'
    };
    const [r1, r2, r3] = await Promise.all([
      rawReqJson(baseUrl, 'POST', '/api/v1/accounting/ledgers', ledBody, { ...auth, 'Idempotency-Key': concKey }),
      rawReqJson(baseUrl, 'POST', '/api/v1/accounting/ledgers', ledBody, { ...auth, 'Idempotency-Key': concKey }),
      rawReqJson(baseUrl, 'POST', '/api/v1/accounting/ledgers', ledBody, { ...auth, 'Idempotency-Key': concKey })
    ]);

    for (const r of [r1, r2, r3]) {
      assert.ok(r.status === 201 || r.status === 409, `Expected 201 or 409, got ${r.status}`);
    }
    const createdWinners = [r1, r2, r3].filter((r) => r.status === 201);
    assert.ok(createdWinners.length >= 1);
    for (const w of createdWinners) {
      assert.equal(w.json.data.ledger.id, createdWinners[0].json.data.ledger.id);
    }

    const [[dbLedCnt]] = await pool.execute('SELECT COUNT(*) AS cnt FROM ledgers WHERE code = ?;', [`${tag}_CONC_LED`]);
    assert.equal(Number(dbLedCnt.cnt), 1);

    // 2. Explicit in-flight (response_status IS NULL) returns 409 Conflict
    const inFlightKey = crypto.randomUUID();
    await pool.execute(
      `INSERT INTO api_idempotency_records (user_id, idempotency_key, http_method, request_path, request_hash, response_status, response_body, created_at)
       VALUES (?, ?, 'POST', '/api/v1/accounting/financial-years', 'fakehash', NULL, NULL, UTC_TIMESTAMP(3));`,
      [adminId, inFlightKey]
    );
    const inFlightRes = await rawReqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/financial-years',
      { code: `${tag}_INFLIGHT`, startDateIst: '2030-04-01', endDateIst: '2031-03-31' },
      { ...auth, 'Idempotency-Key': inFlightKey }
    );
    assert.equal(inFlightRes.status, 409);

    // 3. Rollback on business failure: failed 422 must NOT poison Idempotency-Key
    const recoverKey = crypto.randomUUID();
    const badTax = await rawReqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/tax-rates',
      { code: `${tag}_RECOV`, name: 'Bad Tax', taxability: 'TAXABLE', gstRatePct: '12.0000', cgstRatePct: '5.0000', sgstRatePct: '5.0000', igstRatePct: '12.0000' },
      { ...auth, 'Idempotency-Key': recoverKey }
    );
    assert.equal(badTax.status, 422);

    const fixedTax = await rawReqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/tax-rates',
      { code: `${tag}_RECOV`, name: 'Fixed Tax', taxability: 'TAXABLE', gstRatePct: '12.0000', cgstRatePct: '6.0000', sgstRatePct: '6.0000', igstRatePct: '12.0000' },
      { ...auth, 'Idempotency-Key': recoverKey }
    );
    assert.equal(fixedTax.status, 201);

    // 4. Retry after transient DB lock-wait timeout: failed request rolls back; retrying same key & payload succeeds 201
    const transientKey = crypto.randomUUID();
    const transientBody = { code: `${tag}_TRANSIENT_FY`, startDateIst: '2032-04-01', endDateIst: '2033-03-31' };
    const blockerConn = await mysql.createConnection({ ...ROOT_LOCAL_CREDS, database: DISPOSABLE_DB });
    const poolConnsToTune = [];
    for (let i = 0; i < 10; i += 1) {
      const pc = await pool.getConnection();
      await pc.query('SET SESSION innodb_lock_wait_timeout = 1;');
      poolConnsToTune.push(pc);
    }
    for (const pc of poolConnsToTune) pc.release();

    try {
      await blockerConn.beginTransaction();
      await blockerConn.query('SELECT id FROM company_settings WHERE singleton_key = 1 FOR UPDATE;');

      const timedOutAttempt = await rawReqJson(
        baseUrl,
        'POST',
        '/api/v1/accounting/financial-years',
        transientBody,
        { ...auth, 'Idempotency-Key': transientKey }
      );
      assert.equal(timedOutAttempt.status, 409);

      const [[noPartialFy]] = await pool.execute('SELECT COUNT(*) AS cnt FROM financial_years WHERE code = ?;', [`${tag}_TRANSIENT_FY`]);
      assert.equal(Number(noPartialFy.cnt), 0);

      await blockerConn.rollback();

      // Retry with EXACT SAME transientKey & payload now that transient lock cleared -> succeeds 201!
      const retrySuccess = await rawReqJson(
        baseUrl,
        'POST',
        '/api/v1/accounting/financial-years',
        transientBody,
        { ...auth, 'Idempotency-Key': transientKey }
      );
      assert.equal(retrySuccess.status, 201);

      const [[finalFy]] = await pool.execute('SELECT COUNT(*) AS cnt FROM financial_years WHERE code = ?;', [`${tag}_TRANSIENT_FY`]);
      assert.equal(Number(finalFy.cnt), 1);
    } finally {
      try {
        await blockerConn.rollback();
      } catch (_) {}
      await blockerConn.end();
    }
  });
});
