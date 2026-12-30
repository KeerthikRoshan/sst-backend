const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const mysql = require('mysql2/promise');
const dotenv = require('dotenv');

if (process.env.SST_LOCAL_DEV_TEST === '1') {
  process.env.NODE_ENV = 'test';
  process.env.DB_HOST = '127.0.0.1';
  process.env.DB_PORT = '3306';
  process.env.DB_USER = 'root';
  process.env.DB_PASSWORD = '';
  process.env.DB_NAME = 'sst_poultry_db';
}

dotenv.config();
if (!/^[0-9a-f]{64}$/i.test((process.env.TOTP_ENCRYPTION_KEY || '').trim())) {
  process.env.TOTP_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
}

const app = require('../src/app');
const { pool, createDatabasePool, closePool } = require('../src/config/database');
const { runMigrations, computeSha256 } = require('../database/migrate');
const { seedBaselineRbac } = require('../database/seeds/authBaselineSeeder');
const authModel = require('../src/models/authModel');
const { sha256Hex } = require('../src/utils/securityCrypto');
const { safeRollbackMigration007 } = require('../database/rollback/safeRollback007');
const { runMasterAccountingBackfill } = require('../src/services/accountingBackfillService');
const { evaluatePoliciesReadiness, assertPoliciesReady } = require('../src/services/policyGuardService');

const ROOT_LOCAL_CREDS = {
  host: process.env.DB_HOST || '127.0.0.1',
  port: parseInt(process.env.DB_PORT, 10) || 3306,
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
  if (body !== undefined) opts.body = JSON.stringify(body);
  const res = await fetch(`${baseUrl}${urlPath}`, opts);
  const json = await res.json();
  return { status: res.status, json };
};

describe('Migration 007: DDL Integrity, Generated Columns, CHECKs, Data Preservation, Backfill & Accounting Foundation APIs', () => {
  let server;
  let baseUrl;
  const prefix = `m007_${Date.now()}`;
  const created = {
    openingBalances: [],
    periods: [],
    fys: [],
    ledgers: [],
    groups: [],
    taxRates: [],
    approvals: [],
    branchTaxProfiles: [],
    branches: [],
    users: [],
    roles: []
  };

  let origCompanySettingsBackup = null;

  before(async () => {
    await runMigrations({ silent: true });
    await seedBaselineRbac();
    const [[cs]] = await pool.query('SELECT * FROM company_settings WHERE singleton_key = 1 LIMIT 1;');
    origCompanySettingsBackup = cs;

    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    try {
      // Restore company_settings to original baseline and delete only rows created by this test
      if (origCompanySettingsBackup) {
        await pool.execute(
          `UPDATE company_settings
           SET legal_name = ?, trade_name = ?, pan = ?, gstin = ?, state_code = ?,
               gst_registration_type = ?, books_beginning_date_ist = ?, lut_number = ?,
               lut_valid_from_ist = ?, lut_valid_to_ist = ?,
               inventory_valuation_method = ?, inventory_valuation_pool_scope = ?,
               grn_accounting_policy = ?, pre_invoice_consumption_policy = ?,
               inter_branch_accounting_policy = ?, money_posting_rounding_scale = ?,
               gst_rounding_mode = ?, itc_reversal_on_writeoff_policy = ?,
               gst_registration_mode = ?, rcm_enabled = ?, rcm_itc_claim_timing = ?,
               tds_enabled = ?, bill_to_ship_to_pos_policy = ?, sez_and_import_gst_policy = ?,
               opening_balances_status = ?, require_accountant_approval_for_posting = ?,
               version = ?
           WHERE id = ?;`,
          [
            origCompanySettingsBackup.legal_name,
            origCompanySettingsBackup.trade_name,
            origCompanySettingsBackup.pan,
            origCompanySettingsBackup.gstin,
            origCompanySettingsBackup.state_code,
            origCompanySettingsBackup.gst_registration_type,
            origCompanySettingsBackup.books_beginning_date_ist,
            origCompanySettingsBackup.lut_number,
            origCompanySettingsBackup.lut_valid_from_ist,
            origCompanySettingsBackup.lut_valid_to_ist,
            origCompanySettingsBackup.inventory_valuation_method,
            origCompanySettingsBackup.inventory_valuation_pool_scope,
            origCompanySettingsBackup.grn_accounting_policy,
            origCompanySettingsBackup.pre_invoice_consumption_policy,
            origCompanySettingsBackup.inter_branch_accounting_policy,
            origCompanySettingsBackup.money_posting_rounding_scale,
            origCompanySettingsBackup.gst_rounding_mode,
            origCompanySettingsBackup.itc_reversal_on_writeoff_policy,
            origCompanySettingsBackup.gst_registration_mode,
            origCompanySettingsBackup.rcm_enabled,
            origCompanySettingsBackup.rcm_itc_claim_timing,
            origCompanySettingsBackup.tds_enabled,
            origCompanySettingsBackup.bill_to_ship_to_pos_policy,
            origCompanySettingsBackup.sez_and_import_gst_policy,
            origCompanySettingsBackup.opening_balances_status,
            origCompanySettingsBackup.require_accountant_approval_for_posting,
            origCompanySettingsBackup.version,
            origCompanySettingsBackup.id
          ]
        );
      }

      if (created.openingBalances.length) {
        await pool.query(
          `DELETE FROM ledger_opening_balances WHERE id IN (${created.openingBalances.map(() => '?').join(',')});`,
          created.openingBalances
        );
      }
      if (created.approvals.length) {
        await pool.query(
          `DELETE FROM accounting_policy_approvals WHERE id IN (${created.approvals.map(() => '?').join(',')});`,
          created.approvals
        );
      }
      if (created.periods.length) {
        await pool.query(
          `DELETE FROM accounting_periods WHERE id IN (${created.periods.map(() => '?').join(',')});`,
          created.periods
        );
      }
      if (created.fys.length) {
        await pool.query(
          `DELETE FROM financial_years WHERE id IN (${created.fys.map(() => '?').join(',')});`,
          created.fys
        );
      }
      if (created.ledgers.length) {
        await pool.query(
          `DELETE FROM ledgers WHERE id IN (${created.ledgers.map(() => '?').join(',')});`,
          created.ledgers
        );
      }
      if (created.groups.length) {
        await pool.query(
          `DELETE FROM account_groups WHERE id IN (${created.groups.map(() => '?').join(',')});`,
          created.groups
        );
      }
      if (created.taxRates.length) {
        await pool.query(
          `DELETE FROM tax_rates WHERE id IN (${created.taxRates.map(() => '?').join(',')});`,
          created.taxRates
        );
      }
      if (created.branchTaxProfiles.length) {
        await pool.query(
          `DELETE FROM branch_tax_profiles WHERE id IN (${created.branchTaxProfiles.map(() => '?').join(',')});`,
          created.branchTaxProfiles
        );
      }
      if (created.users.length) {
        const ph = created.users.map(() => '?').join(',');
        await pool.query(`DELETE FROM user_branch_assignments WHERE user_id IN (${ph});`, created.users);
        await pool.query(`DELETE FROM auth_sessions WHERE user_id IN (${ph});`, created.users);
        await pool.query(`DELETE FROM api_idempotency_records WHERE user_id IN (${ph});`, created.users);
        await pool.query(`DELETE FROM security_audit_logs WHERE actor_user_id IN (${ph});`, created.users);
        await pool.query(`DELETE FROM users WHERE id IN (${ph});`, created.users);
      }
      if (created.roles.length) {
        const ph = created.roles.map(() => '?').join(',');
        await pool.query(`DELETE FROM role_permissions WHERE role_id IN (${ph});`, created.roles);
        await pool.query(`DELETE FROM roles WHERE id IN (${ph});`, created.roles);
      }
      if (created.branches.length) {
        await pool.query(
          `DELETE FROM branches WHERE id IN (${created.branches.map(() => '?').join(',')});`,
          created.branches
        );
      }
    } finally {
      if (server) await new Promise((resolve) => server.close(resolve));
      await closePool();
    }
  });

  it('A. Migration Upgrade, Existing-Data Preservation, Partial Failure, Idempotency & Rollback on Disposable DBs', async () => {
    const upgradeDb = `_sst_m007_upgrade_${Date.now()}`;
    const partialDb = `_sst_m007_partial_${Date.now()}`;
    const adm = await mysql.createConnection(ROOT_LOCAL_CREDS);
    const mig001To006Dir = path.join(__dirname, '_tmp_mig_001_006');
    const partialMigDir = path.join(__dirname, '_tmp_mig_partial');

    try {
      await adm.query(`DROP DATABASE IF EXISTS \`${upgradeDb}\``);
      await adm.query(`CREATE DATABASE \`${upgradeDb}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
      await adm.query(`DROP DATABASE IF EXISTS \`${partialDb}\``);
      await adm.query(`CREATE DATABASE \`${partialDb}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);

      // Stage 001-006 only
      fs.mkdirSync(mig001To006Dir, { recursive: true });
      const srcDir = path.join(__dirname, '../database/migrations');
      for (const f of fs.readdirSync(srcDir).filter((x) => /^[0][0][1-6]_.*\.sql$/.test(x))) {
        fs.copyFileSync(path.join(srcDir, f), path.join(mig001To006Dir, f));
      }

      await runMigrations({ ...ROOT_LOCAL_CREDS, database: upgradeDb, migrationsDir: mig001To006Dir, silent: true });

      const upConn = await mysql.createConnection({ ...ROOT_LOCAL_CREDS, database: upgradeDb });
      const brId = crypto.randomUUID();
      const catId = crypto.randomUUID();
      const unitId = crypto.randomUUID();
      const supActiveId = crypto.randomUUID();
      const supInactiveId = crypto.randomUUID();
      const itemId = crypto.randomUUID();
      try {
        await upConn.execute('INSERT INTO branches (id, code, name, status) VALUES (?, ?, ?, ?);', [brId, 'U01', 'Upgrade Branch', 'ACTIVE']);
        await upConn.execute('INSERT INTO item_categories (id, code, name, status) VALUES (?, ?, ?, ?);', [catId, 'CAT01', 'Feeds', 'ACTIVE']);
        await upConn.execute('INSERT INTO units (id, code, name, short_name, status) VALUES (?, ?, ?, ?, ?);', [unitId, 'BAG', 'Bags', 'bag', 'ACTIVE']);
        await upConn.execute('INSERT INTO suppliers (id, branch_id, code, name, status) VALUES (?, ?, ?, ?, ?), (?, ?, ?, ?, ?);', [
          supActiveId, brId, 'SUP_ACT', 'Active Supplier', 'ACTIVE',
          supInactiveId, brId, 'SUP_INACT', 'Inactive Supplier', 'INACTIVE'
        ]);
        await upConn.execute(
          'INSERT INTO items (id, sku, name, category_id, unit_id, item_type, status) VALUES (?, ?, ?, ?, ?, ?, ?);',
          [itemId, 'FEED_01', 'Starter Feed', catId, unitId, 'FEED', 'ACTIVE']
        );
      } finally {
        await upConn.end();
      }

      // Now upgrade to 007 using actual migrations dir
      const upgradeRes = await runMigrations({ ...ROOT_LOCAL_CREDS, database: upgradeDb, silent: true });
      assert.deepEqual(upgradeRes.applied, ['007_company_fy_gst_coa_foundation.sql']);

      // Re-run is idempotent
      const rerunRes = await runMigrations({ ...ROOT_LOCAL_CREDS, database: upgradeDb, silent: true });
      assert.equal(rerunRes.applied.length, 0);
      assert.equal(rerunRes.skipped.length, 7);

      // Verify existing data preserved & unconfigured safely (never marked UNREGISTERED / TAXABLE)
      const checkConn = await mysql.createConnection({ ...ROOT_LOCAL_CREDS, database: upgradeDb });
      try {
        const [mRows] = await checkConn.query('SELECT name, checksum_sha256 FROM schema_migrations ORDER BY name;');
        assert.equal(mRows.length, 7);
        for (const r of mRows) {
          const expected = computeSha256(fs.readFileSync(path.join(srcDir, r.name), 'utf8'));
          assert.equal(r.checksum_sha256, expected);
        }

        const [[supRow]] = await checkConn.execute('SELECT * FROM suppliers WHERE id = ?;', [supActiveId]);
        assert.equal(supRow.gst_registration_type, 'UNCONFIGURED');
        assert.equal(supRow.payable_ledger_id, null);
        assert.equal(supRow.credit_days, null);
        assert.equal(supRow.credit_limit, null);

        const [[itemRow]] = await checkConn.execute('SELECT * FROM items WHERE id = ?;', [itemId]);
        assert.equal(itemRow.gst_supply_type, 'UNCONFIGURED');
        assert.equal(itemRow.taxability, 'UNCONFIGURED');
        assert.equal(itemRow.tax_rate_id, null);
        assert.equal(itemRow.is_inventory_tracked, null);
        assert.equal(itemRow.inventory_ledger_id, null);
        assert.equal(itemRow.expense_cogs_ledger_id, null);
      } finally {
        await checkConn.end();
      }

      // Verify backfill service on upgradeDb (skips inactive supplier & all items, creates zero duplicates on re-run)
      const upPool = createDatabasePool({ ...ROOT_LOCAL_CREDS, database: upgradeDb, connectionLimit: 2 });
      try {
        const bf1 = await runMasterAccountingBackfill({
          apply: true,
          createMissingActiveSupplierLedgers: true,
          targetPool: upPool
        });
        assert.equal(bf1.suppliersInspected, 2);
        assert.equal(bf1.suppliersBackfilled.length, 1);
        assert.equal(bf1.suppliersSkipped.length, 1);
        assert.equal(bf1.itemsSkipped.length, 1);

        // Re-running backfill must never duplicate or overwrite
        const bf2 = await runMasterAccountingBackfill({
          apply: true,
          createMissingActiveSupplierLedgers: true,
          targetPool: upPool
        });
        assert.equal(bf2.suppliersAlreadyConfigured.length, 1);
        assert.equal(bf2.suppliersBackfilled.length, 0);
        assert.equal(bf2.suppliersSkipped.length, 1);

        // Verify safeRollbackMigration007 refuses rollback once supplier AP ledger is mapped
        await assert.rejects(
          () => safeRollbackMigration007({ ...ROOT_LOCAL_CREDS, database: upgradeDb }),
          /Refusing Migration 007 rollback/
        );
      } finally {
        await closePool(upPool);
      }

      // Force rollback cleanly on disposable upgradeDb (verifying disposable rollback DDL)
      const rbRes = await safeRollbackMigration007({
        ...ROOT_LOCAL_CREDS,
        database: upgradeDb,
        allowForceOnDisposableTestDb: true
      });
      assert.equal(rbRes.rolledBack, true);

      // Verify partial migration failure leaves schema_migrations clean of failed file
      fs.mkdirSync(partialMigDir, { recursive: true });
      fs.copyFileSync(path.join(srcDir, '001_auth_rbac_foundation.sql'), path.join(partialMigDir, '001_auth_rbac_foundation.sql'));
      fs.writeFileSync(
        path.join(partialMigDir, '002_bad_partial.sql'),
        'CREATE TABLE `_ok_before_fail` (id INT PRIMARY KEY); CREATE TABLE `_broken_sql` INVALID SYNTAX;'
      );
      await assert.rejects(
        () => runMigrations({ ...ROOT_LOCAL_CREDS, database: partialDb, migrationsDir: partialMigDir, silent: true }),
        /Migration failed in 002_bad_partial\.sql/
      );
      const pConn = await mysql.createConnection({ ...ROOT_LOCAL_CREDS, database: partialDb });
      try {
        const [pMigs] = await pConn.query('SELECT name FROM schema_migrations;');
        assert.deepEqual(pMigs.map((x) => x.name), ['001_auth_rbac_foundation.sql']);
      } finally {
        await pConn.end();
      }
    } finally {
      await adm.query(`DROP DATABASE IF EXISTS \`${upgradeDb}\``);
      await adm.query(`DROP DATABASE IF EXISTS \`${partialDb}\``);
      await adm.end();
      fs.rmSync(mig001To006Dir, { recursive: true, force: true });
      fs.rmSync(partialMigDir, { recursive: true, force: true });
    }
  });

  it('B & C. Generated-Column Uniqueness & MariaDB CHECK Constraint Rejection Tests', async () => {
    const conn = await pool.getConnection();
    const tmpFyId = crypto.randomUUID();
    const tmpUserId = crypto.randomUUID();
    const tmpBr1 = crypto.randomUUID();
    const tmpBr2 = crypto.randomUUID();
    const tmpSupplierId = crypto.randomUUID();
    const tmpRoleId = (await conn.query("SELECT id FROM roles WHERE code='SUPER_ADMIN' LIMIT 1;"))[0][0].id;
    const [[cashGroup]] = await conn.query("SELECT id FROM account_groups WHERE code='CASH_IN_HAND' LIMIT 1;");
    const [[apGroup]] = await conn.query("SELECT id FROM account_groups WHERE code='SUNDRY_CREDITORS' LIMIT 1;");
    const tmpLedgerOrg = crypto.randomUUID();
    const tmpLedgerSup1 = crypto.randomUUID();
    const tmpLedgerSup2 = crypto.randomUUID();

    try {
      await conn.execute('INSERT INTO branches (id, code, name, status) VALUES (?, ?, ?, ?), (?, ?, ?, ?);', [
        tmpBr1, `${prefix}_G1`, 'Gen Branch 1', 'ACTIVE',
        tmpBr2, `${prefix}_G2`, 'Gen Branch 2', 'ACTIVE'
      ]);
      const hash = await bcrypt.hash('CheckTest#1', 10);
      await conn.execute(
        'INSERT INTO users (id, username, full_name, phone, password_hash, role_id, status) VALUES (?, ?, ?, ?, ?, ?, ?);',
        [tmpUserId, `${prefix}_gusr`, 'Gen User', String(9100000000 + Math.floor(Math.random() * 9999999)), hash, tmpRoleId, 'ACTIVE']
      );
      await conn.execute(
        'INSERT INTO financial_years (id, code, start_date_ist, end_date_ist) VALUES (?, ?, ?, ?);',
        [tmpFyId, `${prefix}_FY`, '2026-04-01', '2027-03-31']
      );
      await conn.execute(
        'INSERT INTO ledgers (id, group_id, branch_id, code, name) VALUES (?, ?, NULL, ?, ?);',
        [tmpLedgerOrg, cashGroup.id, `${prefix}_CASH`, 'Test Cash']
      );

      // Generated Column #1: ledger_opening_balances NULL branch uniqueness & multi-branch uniqueness
      await conn.execute(
        `INSERT INTO ledger_opening_balances (id, financial_year_id, ledger_id, branch_id, opening_debit, opening_credit, as_of_date_ist)
         VALUES (?, ?, ?, NULL, '1000.0000', '0.0000', '2026-04-01');`,
        [crypto.randomUUID(), tmpFyId, tmpLedgerOrg]
      );
      await assert.rejects(
        () => conn.execute(
          `INSERT INTO ledger_opening_balances (id, financial_year_id, ledger_id, branch_id, opening_debit, opening_credit, as_of_date_ist)
           VALUES (?, ?, ?, NULL, '2000.0000', '0.0000', '2026-04-01');`,
          [crypto.randomUUID(), tmpFyId, tmpLedgerOrg]
        ),
        (err) => err.code === 'ER_DUP_ENTRY'
      );
      await conn.execute(
        `INSERT INTO ledger_opening_balances (id, financial_year_id, ledger_id, branch_id, opening_debit, opening_credit, as_of_date_ist)
         VALUES (?, ?, ?, ?, '100.0000', '0.0000', '2026-04-01'), (?, ?, ?, ?, '200.0000', '0.0000', '2026-04-01');`,
        [crypto.randomUUID(), tmpFyId, tmpLedgerOrg, tmpBr1, crypto.randomUUID(), tmpFyId, tmpLedgerOrg, tmpBr2]
      );

      // Generated Column #2: document_sequences NULL branch vs branch-specific
      await conn.execute(
        'INSERT INTO document_sequences (id, financial_year_id, branch_id, doc_type, next_number) VALUES (?, ?, NULL, ?, 1);',
        [crypto.randomUUID(), tmpFyId, 'JOURNAL']
      );
      await assert.rejects(
        () => conn.execute(
          'INSERT INTO document_sequences (id, financial_year_id, branch_id, doc_type, next_number) VALUES (?, ?, NULL, ?, 1);',
          [crypto.randomUUID(), tmpFyId, 'JOURNAL']
        ),
        (err) => err.code === 'ER_DUP_ENTRY'
      );
      await conn.execute(
        'INSERT INTO document_sequences (id, financial_year_id, branch_id, doc_type, next_number) VALUES (?, ?, ?, ?, 1), (?, ?, ?, ?, 1);',
        [crypto.randomUUID(), tmpFyId, tmpBr1, 'JOURNAL', crypto.randomUUID(), tmpFyId, tmpBr2, 'JOURNAL']
      );

      // Generated Column #3: accounting_policy_approvals duplicate active policy vs supersession
      const apa1 = crypto.randomUUID();
      await conn.execute(
        `INSERT INTO accounting_policy_approvals (id, policy_key, previous_value, approved_value, approved_by_user_id, approver_role_code, approver_permission_key, approval_reference_no, approval_notes, is_current_active)
         VALUES (?, 'ACCT-05', 'UNCONFIGURED', 'INVOICE_HALF_UP', ?, 'SUPER_ADMIN', 'accounting.policies.approve', 'REF-1', 'Test active', 1);`,
        [apa1, tmpUserId]
      );
      await assert.rejects(
        () => conn.execute(
          `INSERT INTO accounting_policy_approvals (id, policy_key, previous_value, approved_value, approved_by_user_id, approver_role_code, approver_permission_key, approval_reference_no, approval_notes, is_current_active)
           VALUES (?, 'ACCT-05', 'INVOICE_HALF_UP', 'LINE_HALF_UP', ?, 'SUPER_ADMIN', 'accounting.policies.approve', 'REF-2', 'Dup active', 1);`,
          [crypto.randomUUID(), tmpUserId]
        ),
        (err) => err.code === 'ER_DUP_ENTRY'
      );
      await conn.execute('UPDATE accounting_policy_approvals SET is_current_active = 0 WHERE id = ?;', [apa1]);
      await conn.execute(
        `INSERT INTO accounting_policy_approvals (id, policy_key, previous_value, approved_value, approved_by_user_id, approver_role_code, approver_permission_key, approval_reference_no, approval_notes, is_current_active)
         VALUES (?, 'ACCT-05', 'INVOICE_HALF_UP', 'LINE_HALF_UP', ?, 'SUPER_ADMIN', 'accounting.policies.approve', 'REF-2', 'Superseded cleanly', 1);`,
        [crypto.randomUUID(), tmpUserId]
      );

      // Generated Column #4: ledgers active_party_lock duplicate active vs inactive replacement
      await conn.execute(
        `INSERT INTO ledgers (id, group_id, branch_id, code, name, ledger_role, party_type, party_id, status)
         VALUES (?, ?, NULL, ?, 'Party AP 1', 'PAYABLE_SUPPLIER', 'SUPPLIER', ?, 'ACTIVE');`,
        [tmpLedgerSup1, apGroup.id, `${prefix}_SP1`, tmpSupplierId]
      );
      await assert.rejects(
        () => conn.execute(
          `INSERT INTO ledgers (id, group_id, branch_id, code, name, ledger_role, party_type, party_id, status)
           VALUES (?, ?, NULL, ?, 'Party AP Dup', 'PAYABLE_SUPPLIER', 'SUPPLIER', ?, 'ACTIVE');`,
          [crypto.randomUUID(), apGroup.id, `${prefix}_SP2`, tmpSupplierId]
        ),
        (err) => err.code === 'ER_DUP_ENTRY'
      );
      await conn.execute("UPDATE ledgers SET status = 'INACTIVE' WHERE id = ?;", [tmpLedgerSup1]);
      await conn.execute(
        `INSERT INTO ledgers (id, group_id, branch_id, code, name, ledger_role, party_type, party_id, status)
         VALUES (?, ?, NULL, ?, 'Party AP Replacement', 'PAYABLE_SUPPLIER', 'SUPPLIER', ?, 'ACTIVE');`,
        [tmpLedgerSup2, apGroup.id, `${prefix}_SP3`, tmpSupplierId]
      );

      // CHECK Constraints Proof (MariaDB ER_CONSTRAINT_FAILED / errno 4025)
      const isConstraintErr = (err) => err && (err.errno === 4025 || err.code === 'ER_CONSTRAINT_FAILED' || /CONSTRAINT/i.test(err.message));
      await assert.rejects(
        () => conn.execute(
          'INSERT INTO financial_years (id, code, start_date_ist, end_date_ist) VALUES (?, ?, ?, ?);',
          [crypto.randomUUID(), `${prefix}_BAD_FY`, '2027-04-01', '2026-03-31']
        ),
        isConstraintErr
      );
      await assert.rejects(
        () => conn.execute(
          'INSERT INTO accounting_periods (id, financial_year_id, period_code, start_date_ist, end_date_ist) VALUES (?, ?, ?, ?, ?);',
          [crypto.randomUUID(), tmpFyId, '2026-05', '2026-05-31', '2026-05-01']
        ),
        isConstraintErr
      );
      await assert.rejects(
        () => conn.execute(
          `INSERT INTO ledger_opening_balances (id, financial_year_id, ledger_id, branch_id, opening_debit, opening_credit, as_of_date_ist)
           VALUES (?, ?, ?, NULL, '-1.0000', '0.0000', '2026-04-01');`,
          [crypto.randomUUID(), tmpFyId, tmpLedgerSup2]
        ),
        isConstraintErr
      );
      await assert.rejects(
        () => conn.execute(
          `INSERT INTO ledger_opening_balances (id, financial_year_id, ledger_id, branch_id, opening_debit, opening_credit, as_of_date_ist)
           VALUES (?, ?, ?, NULL, '0.0000', '-5.0000', '2026-04-01');`,
          [crypto.randomUUID(), tmpFyId, tmpLedgerSup2]
        ),
        isConstraintErr
      );
      await assert.rejects(
        () => conn.execute(
          `INSERT INTO ledger_opening_balances (id, financial_year_id, ledger_id, branch_id, opening_debit, opening_credit, as_of_date_ist)
           VALUES (?, ?, ?, NULL, '10.0000', '10.0000', '2026-04-01');`,
          [crypto.randomUUID(), tmpFyId, tmpLedgerSup2]
        ),
        isConstraintErr
      );
      await assert.rejects(
        () => conn.execute(
          `INSERT INTO tax_rates (id, code, name, taxability, gst_rate_pct, cgst_rate_pct, sgst_rate_pct, igst_rate_pct, cess_pct)
           VALUES (?, ?, 'Bad Rate', 'TAXABLE', '-5.0000', '0.0000', '0.0000', '0.0000', '0.0000');`,
          [crypto.randomUUID(), `${prefix}_NEG_GST`]
        ),
        isConstraintErr
      );
      await assert.rejects(
        () => conn.execute(
          `INSERT INTO tax_rates (id, code, name, taxability, gst_rate_pct, cgst_rate_pct, sgst_rate_pct, igst_rate_pct, cess_pct)
           VALUES (?, ?, 'Bad Cess', 'TAXABLE', '5.0000', '2.5000', '2.5000', '5.0000', '-1.0000');`,
          [crypto.randomUUID(), `${prefix}_NEG_CESS`]
        ),
        isConstraintErr
      );

      // Verify rollback refuses cleanly while dependent records exist
      await assert.rejects(
        () => safeRollbackMigration007(ROOT_LOCAL_CREDS),
        /Refusing Migration 007 rollback/
      );
    } finally {
      await conn.query('DELETE FROM document_sequences WHERE financial_year_id = ?;', [tmpFyId]);
      await conn.query('DELETE FROM ledger_opening_balances WHERE financial_year_id = ?;', [tmpFyId]);
      await conn.query('DELETE FROM accounting_policy_approvals WHERE approved_by_user_id = ?;', [tmpUserId]);
      await conn.query('DELETE FROM ledgers WHERE id IN (?, ?, ?);', [tmpLedgerOrg, tmpLedgerSup1, tmpLedgerSup2]);
      await conn.query('DELETE FROM financial_years WHERE id = ?;', [tmpFyId]);
      await conn.query('DELETE FROM users WHERE id = ?;', [tmpUserId]);
      await conn.query('DELETE FROM branches WHERE id IN (?, ?);', [tmpBr1, tmpBr2]);
      conn.release();
    }
  });

  it('D & E. Policy Guard, Backfill Safety & Complete Accounting Foundation API Tests', async () => {
    // 1. Provisional defaults remain unapproved & policyGuardService blocks posting
    const initialReadiness = await evaluatePoliciesReadiness(pool);
    assert.equal(initialReadiness.ready, false);
    assert.equal(initialReadiness.settings.inventoryValuationMethod, 'FIFO_PROVISIONAL');
    assert.equal(initialReadiness.settings.grnAccountingPolicy, 'INVOICE_PROVISIONAL');
    await assert.rejects(() => assertPoliciesReady(pool), (err) => err.statusCode === 409);

    // 2. Dry-run & apply backfill on clean dev DB (skips ambiguities cleanly)
    const dryRun = await runMasterAccountingBackfill({ apply: false });
    assert.equal(dryRun.applied, false);
    assert.equal(dryRun.suppliersBackfilled.length, 0);

    // Setup test users & roles
    const adminId = crypto.randomUUID();
    const acctUserId = crypto.randomUUID();
    const branchUserId = crypto.randomUUID();
    const branch1Id = crypto.randomUUID();
    const branch2Id = crypto.randomUUID();
    const acctRoleId = crypto.randomUUID();
    created.users.push(adminId, acctUserId, branchUserId);
    created.branches.push(branch1Id, branch2Id);
    created.roles.push(acctRoleId);

    await pool.execute('INSERT INTO branches (id, code, name, status) VALUES (?, ?, ?, ?), (?, ?, ?, ?);', [
      branch1Id, `${prefix}_B1`, 'API Branch 1', 'ACTIVE',
      branch2Id, `${prefix}_B2`, 'API Branch 2', 'ACTIVE'
    ]);
    await pool.execute(
      `INSERT INTO roles (id, code, name, description, is_wildcard_admin, scope_mode, is_system, status)
       VALUES (?, ?, 'Test Branch Finance', 'Test role', 0, 'BRANCH', 0, 'ACTIVE');`,
      [acctRoleId, `${prefix}_BR_FIN`]
    );
    await pool.execute(
      `INSERT INTO role_permissions (role_id, permission_id)
       SELECT ?, id FROM permissions WHERE perm_key IN (
         'accounting.settings.view', 'accounting.settings.manage',
         'accounting.coa.view', 'accounting.coa.manage',
         'accounting.opening_balances.view', 'accounting.opening_balances.manage'
       );`,
      [acctRoleId]
    );

    const [[adminRole]] = await pool.execute("SELECT id FROM roles WHERE code='SUPER_ADMIN' LIMIT 1;");
    const [[mgrRole]] = await pool.execute("SELECT id FROM roles WHERE code='BRANCH_MANAGER' LIMIT 1;");
    const hash = await bcrypt.hash('Mig007Pass#1', 10);
    const adminPhone = String(9200000000 + Math.floor(Math.random() * 9999999));
    const acctPhone = String(9300000000 + Math.floor(Math.random() * 9999999));
    const mgrPhone = String(9400000000 + Math.floor(Math.random() * 9999999));

    await pool.execute(
      `INSERT INTO users (id, username, full_name, phone, password_hash, role_id, primary_branch_id, status, must_change_password)
       VALUES
       (?, ?, 'M007 Admin', ?, ?, ?, NULL, 'ACTIVE', 0),
       (?, ?, 'M007 Branch Finance', ?, ?, ?, ?, 'ACTIVE', 0),
       (?, ?, 'M007 Branch Mgr', ?, ?, ?, ?, 'ACTIVE', 0);`,
      [
        adminId, `${prefix}_adm`, adminPhone, hash, adminRole.id,
        acctUserId, `${prefix}_fin`, acctPhone, hash, acctRoleId, branch1Id,
        branchUserId, `${prefix}_mgr`, mgrPhone, hash, mgrRole.id, branch1Id
      ]
    );
    await pool.execute('INSERT INTO user_branch_assignments (user_id, branch_id, is_active) VALUES (?, ?, 1), (?, ?, 1);', [
      acctUserId, branch1Id, branchUserId, branch1Id
    ]);

    const adminTok = (await reqJson(baseUrl, 'POST', '/api/v1/auth/login', {
      mobileNumber: adminPhone,
      password: 'Mig007Pass#1',
      accountType: 'ADMIN'
    })).json.data.accessToken;

    const finTok = `ssta_m007fin_${crypto.randomBytes(12).toString('hex')}`;
    await authModel.createAuthSession(pool, {
      sessionId: crypto.randomUUID(),
      userId: acctUserId,
      tokenFamilyId: crypto.randomUUID(),
      accessTokenHash: sha256Hex(finTok),
      refreshTokenHash: sha256Hex(`sstr_m007fin_${crypto.randomBytes(12).toString('hex')}`),
      clientType: 'android',
      accessTtlMinutes: 10,
      refreshTtlDays: 7
    });

    const mgrTok = `ssta_m007mgr_${crypto.randomBytes(12).toString('hex')}`;
    await authModel.createAuthSession(pool, {
      sessionId: crypto.randomUUID(),
      userId: branchUserId,
      tokenFamilyId: crypto.randomUUID(),
      accessTokenHash: sha256Hex(mgrTok),
      refreshTokenHash: sha256Hex(`sstr_m007mgr_${crypto.randomBytes(12).toString('hex')}`),
      clientType: 'android',
      accessTtlMinutes: 10,
      refreshTtlDays: 7
    });

    // Auth & permission gates (GET must NOT require Idempotency-Key)
    assert.equal((await reqJson(baseUrl, 'GET', '/api/v1/accounting/company-settings')).status, 401);
    assert.equal(
      (await reqJson(baseUrl, 'GET', '/api/v1/accounting/company-settings', undefined, { Authorization: `Bearer ${mgrTok}` })).status,
      403
    );

    const csGet = await reqJson(baseUrl, 'GET', '/api/v1/accounting/company-settings', undefined, { Authorization: `Bearer ${adminTok}` });
    assert.equal(csGet.status, 200);
    assert.equal(csGet.json.data.policyReadiness.readyForPosting, false);
    const csVersion = csGet.json.data.settings.version;

    // Update company identity metadata cleanly
    const csPatch = await reqJson(
      baseUrl,
      'PATCH',
      '/api/v1/accounting/company-settings',
      { version: csVersion, tradeName: 'SST Poultry Farms Test', stateCode: '33', gstRegistrationType: 'REGULAR' },
      { Authorization: `Bearer ${adminTok}` }
    );
    assert.equal(csPatch.status, 200);
    assert.equal(csPatch.json.data.settings.inventoryValuationMethod, 'FIFO_PROVISIONAL');

    // Branch tax profile + cross-branch 403 isolation
    const btpOk = await reqJson(
      baseUrl,
      'PUT',
      `/api/v1/accounting/branch-tax-profiles/${branch1Id}`,
      { stateCode: '33', gstRegistrationType: 'REGULAR' },
      { Authorization: `Bearer ${finTok}` }
    );
    assert.equal(btpOk.status, 200);
    created.branchTaxProfiles.push(btpOk.json.data.branchTaxProfile.id);

    const btpCross = await reqJson(
      baseUrl,
      'PUT',
      `/api/v1/accounting/branch-tax-profiles/${branch2Id}`,
      { stateCode: '33', gstRegistrationType: 'REGULAR' },
      { Authorization: `Bearer ${finTok}` }
    );
    assert.equal(btpCross.status, 403);

    // Financial Year & Period CRUD + invalid checks
    const fyRes = await reqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/financial-years',
      { code: `${prefix}_2627`, startDateIst: '2026-04-01', endDateIst: '2027-03-31' },
      { Authorization: `Bearer ${adminTok}` }
    );
    assert.equal(fyRes.status, 201);
    const fyId = fyRes.json.data.financialYear.id;
    created.fys.push(fyId);

    const fyDup = await reqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/financial-years',
      { code: `${prefix}_2627`, startDateIst: '2026-04-01', endDateIst: '2027-03-31' },
      { Authorization: `Bearer ${adminTok}` }
    );
    assert.equal(fyDup.status, 409);

    const perRes = await reqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/periods',
      { financialYearId: fyId, periodCode: '2026-12', startDateIst: '2026-12-01', endDateIst: '2026-12-31' },
      { Authorization: `Bearer ${adminTok}` }
    );
    assert.equal(perRes.status, 201);
    const periodId = perRes.json.data.period.id;
    created.periods.push(periodId);

    // Period outside FY rejected 422
    const badPeriod = await reqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/periods',
      { financialYearId: fyId, periodCode: '2027-05', startDateIst: '2027-05-01', endDateIst: '2027-05-31' },
      { Authorization: `Bearer ${adminTok}` }
    );
    assert.equal(badPeriod.status, 422);

    // Tax Rate CRUD
    const trRes = await reqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/tax-rates',
      { code: `${prefix}_T3`, name: 'Test 3% GST', supplyType: 'GOODS', taxability: 'TAXABLE', gstRatePct: '3.0000', cgstRatePct: '1.5000', sgstRatePct: '1.5000', igstRatePct: '3.0000' },
      { Authorization: `Bearer ${adminTok}` }
    );
    assert.equal(trRes.status, 201);
    created.taxRates.push(trRes.json.data.taxRate.id);

    // Account Groups & Ledgers CRUD
    const grpRes = await reqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/account-groups',
      { code: `${prefix}_GRP`, name: 'Test Bank Group', primaryNature: 'ASSET', normalBalance: 'DR' },
      { Authorization: `Bearer ${adminTok}` }
    );
    assert.equal(grpRes.status, 201);
    const groupId = grpRes.json.data.accountGroup.id;
    created.groups.push(groupId);

    const ledRes = await reqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/ledgers',
      { groupId, branchId: branch1Id, code: `${prefix}_LED1`, name: 'Branch 1 Bank', ledgerRole: 'BANK' },
      { Authorization: `Bearer ${finTok}` }
    );
    assert.equal(ledRes.status, 201);
    const ledgerId = ledRes.json.data.ledger.id;
    created.ledgers.push(ledgerId);

    // Branch user cannot create organization-wide (null branchId) ledger
    const orgLedBlocked = await reqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/ledgers',
      { groupId, branchId: null, code: `${prefix}_ORGLED`, name: 'Org Ledger' },
      { Authorization: `Bearer ${finTok}` }
    );
    assert.equal(orgLedBlocked.status, 403);

    // Opening Balances Draft (Idempotency-Key required, float rejected, replay works)
    const missingKeyOb = await reqJson(
      baseUrl,
      'PUT',
      '/api/v1/accounting/opening-balances',
      { financialYearId: fyId, ledgerId, branchId: branch1Id, openingDebit: '15000.0000', openingCredit: '0.0000', asOfDateIst: '2026-04-01' },
      { Authorization: `Bearer ${finTok}`, 'Idempotency-Key': null }
    );
    assert.equal(missingKeyOb.status, 400);

    const floatOb = await reqJson(
      baseUrl,
      'PUT',
      '/api/v1/accounting/opening-balances',
      { financialYearId: fyId, ledgerId, branchId: branch1Id, openingDebit: 15000.5, openingCredit: '0.0000', asOfDateIst: '2026-04-01' },
      { Authorization: `Bearer ${finTok}`, 'Idempotency-Key': crypto.randomUUID() }
    );
    assert.equal(floatOb.status, 422);

    const obKey = crypto.randomUUID();
    const obOk = await reqJson(
      baseUrl,
      'PUT',
      '/api/v1/accounting/opening-balances',
      { financialYearId: fyId, ledgerId, branchId: branch1Id, openingDebit: '15000.0000', openingCredit: '0.0000', asOfDateIst: '2026-04-01' },
      { Authorization: `Bearer ${finTok}`, 'Idempotency-Key': obKey }
    );
    assert.equal(obOk.status, 200);
    created.openingBalances.push(obOk.json.data.openingBalance.id);

    const obReplay = await reqJson(
      baseUrl,
      'PUT',
      '/api/v1/accounting/opening-balances',
      { financialYearId: fyId, ledgerId, branchId: branch1Id, openingDebit: '15000.0000', openingCredit: '0.0000', asOfDateIst: '2026-04-01' },
      { Authorization: `Bearer ${finTok}`, 'Idempotency-Key': obKey }
    );
    assert.equal(obReplay.status, 200);
    assert.equal(obReplay.json.data.openingBalance.id, obOk.json.data.openingBalance.id);

    // Policy Approval governance + Idempotency + immutable audit history on supersession
    const badProvApproval = await reqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/policy-approvals',
      {
        policyKey: 'ACCT-01',
        approvedValue: 'FIFO_PROVISIONAL',
        approvalReferenceNo: 'TEST-MEMO-1',
        approvalNotes: 'Should reject provisional'
      },
      { Authorization: `Bearer ${adminTok}`, 'Idempotency-Key': crypto.randomUUID() }
    );
    assert.equal(badProvApproval.status, 422);

    const appKey1 = crypto.randomUUID();
    const appRes1 = await reqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/policy-approvals',
      {
        policyKey: 'ACCT-05',
        approvedValue: 'INVOICE_HALF_UP',
        approvalReferenceNo: 'TEST-REF-A05-1',
        approvalNotes: 'Test rounding policy approval 1',
        effectiveFromFyId: fyId
      },
      { Authorization: `Bearer ${adminTok}`, 'Idempotency-Key': appKey1 }
    );
    assert.equal(appRes1.status, 201);
    created.approvals.push(appRes1.json.data.approval.id);

    // Different payload with same Idempotency-Key -> 422
    const appMismatch = await reqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/policy-approvals',
      {
        policyKey: 'ACCT-05',
        approvedValue: 'LINE_HALF_UP',
        approvalReferenceNo: 'TEST-REF-A05-1',
        approvalNotes: 'Payload changed'
      },
      { Authorization: `Bearer ${adminTok}`, 'Idempotency-Key': appKey1 }
    );
    assert.equal(appMismatch.status, 422);

    // Supersede ACCT-05 and confirm security_audit_logs captured ACCOUNTING_POLICY_SUPERSEDED
    const appRes2 = await reqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/policy-approvals',
      {
        policyKey: 'ACCT-05',
        approvedValue: 'LINE_HALF_UP',
        approvalReferenceNo: 'TEST-REF-A05-2',
        approvalNotes: 'Superseding rounding rule',
        effectiveFromFyId: fyId
      },
      { Authorization: `Bearer ${adminTok}`, 'Idempotency-Key': crypto.randomUUID() }
    );
    assert.equal(appRes2.status, 201);
    created.approvals.push(appRes2.json.data.approval.id);

    const [supAudit] = await pool.execute(
      "SELECT event_type, metadata_json FROM security_audit_logs WHERE actor_user_id = ? AND event_type = 'ACCOUNTING_POLICY_SUPERSEDED';",
      [adminId]
    );
    assert.equal(supAudit.length, 1);

    // Branch finance user cannot call POST /policy-approvals (403 missing permission)
    const finApproveBlocked = await reqJson(
      baseUrl,
      'POST',
      '/api/v1/accounting/policy-approvals',
      {
        policyKey: 'ACCT-06',
        approvedValue: 'MANUAL_DECISION',
        approvalReferenceNo: 'TEST-REF-A06',
        approvalNotes: 'Unauthorized attempt'
      },
      { Authorization: `Bearer ${finTok}`, 'Idempotency-Key': crypto.randomUUID() }
    );
    assert.equal(finApproveBlocked.status, 403);
  });
});
