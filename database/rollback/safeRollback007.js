const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const { resolveDbConfig } = require('../../src/config/database');

const ROLLBACK_SQL_PATH = path.join(__dirname, '007_rollback_company_fy_gst_coa_foundation.sql');

/**
 * Safely inspect dependent records added after Migration 007 and refuse rollback
 * unless the database has zero non-seed business records in 007 structures.
 *
 * @param {Object} [options={}]
 * @returns {Promise<{ rolledBack: boolean }>}
 */
const safeRollbackMigration007 = async (options = {}) => {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Migration 007 rollback is strictly prohibited in production.');
  }

  const dbConfig = resolveDbConfig(options);
  const conn = await mysql.createConnection({
    ...dbConfig,
    multipleStatements: true
  });

  try {
    await conn.query("SET time_zone = '+00:00', collation_connection = 'utf8mb4_unicode_ci';");

    const dependencyChecks = [
      ['financial_years', 'SELECT COUNT(*) AS cnt FROM `financial_years`;'],
      ['accounting_periods', 'SELECT COUNT(*) AS cnt FROM `accounting_periods`;'],
      ['accounting_policy_approvals', 'SELECT COUNT(*) AS cnt FROM `accounting_policy_approvals`;'],
      ['ledger_opening_balances', 'SELECT COUNT(*) AS cnt FROM `ledger_opening_balances`;'],
      ['document_sequences', 'SELECT COUNT(*) AS cnt FROM `document_sequences`;'],
      ['branch_tax_profiles', 'SELECT COUNT(*) AS cnt FROM `branch_tax_profiles`;'],
      ['custom_ledgers', 'SELECT COUNT(*) AS cnt FROM `ledgers` WHERE `is_system` = 0;'],
      ['custom_account_groups', 'SELECT COUNT(*) AS cnt FROM `account_groups` WHERE `is_system` = 0;'],
      ['custom_tax_rates', 'SELECT COUNT(*) AS cnt FROM `tax_rates` WHERE `is_system` = 0;'],
      ['custom_voucher_types', 'SELECT COUNT(*) AS cnt FROM `voucher_types` WHERE `is_system` = 0;'],
      [
        'configured_suppliers',
        "SELECT COUNT(*) AS cnt FROM `suppliers` WHERE `payable_ledger_id` IS NOT NULL OR `gstin` IS NOT NULL OR `gst_registration_type` <> 'UNCONFIGURED';"
      ],
      [
        'configured_items',
        "SELECT COUNT(*) AS cnt FROM `items` WHERE `tax_rate_id` IS NOT NULL OR `inventory_ledger_id` IS NOT NULL OR `expense_cogs_ledger_id` IS NOT NULL OR `gst_supply_type` <> 'UNCONFIGURED' OR `taxability` <> 'UNCONFIGURED';"
      ]
    ];

    const blocking = [];
    for (const [label, sql] of dependencyChecks) {
      try {
        const [[row]] = await conn.query(sql);
        if (Number(row?.cnt || 0) > 0) {
          blocking.push(`${label}=${row.cnt}`);
        }
      } catch (err) {
        // Table missing on partial migration state is ignored here; handled explicitly
        if (err.code !== 'ER_NO_SUCH_TABLE' && err.code !== 'ER_BAD_FIELD_ERROR') {
          throw err;
        }
      }
    }

    if (blocking.length > 0 && !options.allowForceOnDisposableTestDb) {
      throw new Error(
        `Refusing Migration 007 rollback: dependent business records exist (${blocking.join(', ')}).`
      );
    }

    const sql = fs.readFileSync(ROLLBACK_SQL_PATH, 'utf8');
    await conn.query(sql);
    return { rolledBack: true };
  } finally {
    await conn.end();
  }
};

module.exports = {
  safeRollbackMigration007
};
