-- SST Poultry Management System — DEVELOPMENT-ONLY Rollback for Migration 007
-- WARNING: Execute ONLY against a disposable / clean development database where zero
-- dependent accounting business records exist. Preserves 001-006 tables & checksums cleanly.

-- 1. Drop added Foreign Keys on extended existing master tables
ALTER TABLE `items`
  DROP FOREIGN KEY `fk_items_tax_rate`,
  DROP FOREIGN KEY `fk_items_inventory_ledger`,
  DROP FOREIGN KEY `fk_items_expense_cogs_ledger`,
  DROP CONSTRAINT `chk_items_inv_tracked`,
  DROP KEY `idx_items_tax_rate`,
  DROP KEY `idx_items_inv_ledger`,
  DROP KEY `idx_items_exp_ledger`,
  DROP COLUMN `expense_cogs_ledger_id`,
  DROP COLUMN `inventory_ledger_id`,
  DROP COLUMN `is_inventory_tracked`,
  DROP COLUMN `taxability`,
  DROP COLUMN `gst_supply_type`,
  DROP COLUMN `tax_rate_id`,
  DROP COLUMN `hsn_sac_code`;

ALTER TABLE `suppliers`
  DROP FOREIGN KEY `fk_suppliers_payable_ledger`,
  DROP CONSTRAINT `chk_suppliers_credit_limit`,
  DROP KEY `idx_suppliers_payable_ledger`,
  DROP COLUMN `credit_limit`,
  DROP COLUMN `credit_days`,
  DROP COLUMN `payable_ledger_id`,
  DROP COLUMN `state_code`,
  DROP COLUMN `gst_registration_type`,
  DROP COLUMN `pan`,
  DROP COLUMN `gstin`;

ALTER TABLE `branches`
  DROP KEY `uq_branches_cost_centre`,
  DROP COLUMN `cost_centre_code`;

-- 2. Drop the 11 tables added by Migration 007 in reverse FK order
DROP TABLE IF EXISTS `document_sequences`;
DROP TABLE IF EXISTS `voucher_types`;
DROP TABLE IF EXISTS `ledger_opening_balances`;
DROP TABLE IF EXISTS `ledgers`;
DROP TABLE IF EXISTS `account_groups`;
DROP TABLE IF EXISTS `tax_rates`;
DROP TABLE IF EXISTS `accounting_periods`;
DROP TABLE IF EXISTS `accounting_policy_approvals`;
DROP TABLE IF EXISTS `financial_years`;
DROP TABLE IF EXISTS `branch_tax_profiles`;
DROP TABLE IF EXISTS `company_settings`;

-- 3. Remove only 007 accounting.* permissions & their mappings (001-006 untouched)
DELETE rp FROM `role_permissions` rp
INNER JOIN `permissions` p ON p.`id` = rp.`permission_id`
WHERE p.`perm_key` IN (
  'accounting.settings.view', 'accounting.settings.manage',
  'accounting.policies.view', 'accounting.policies.approve',
  'accounting.fy.view', 'accounting.fy.manage',
  'accounting.periods.view', 'accounting.periods.manage',
  'accounting.coa.view', 'accounting.coa.manage',
  'accounting.tax.view', 'accounting.tax.manage',
  'accounting.opening_balances.view', 'accounting.opening_balances.manage'
);

DELETE FROM `permissions`
WHERE `perm_key` IN (
  'accounting.settings.view', 'accounting.settings.manage',
  'accounting.policies.view', 'accounting.policies.approve',
  'accounting.fy.view', 'accounting.fy.manage',
  'accounting.periods.view', 'accounting.periods.manage',
  'accounting.coa.view', 'accounting.coa.manage',
  'accounting.tax.view', 'accounting.tax.manage',
  'accounting.opening_balances.view', 'accounting.opening_balances.manage'
);

-- 4. Remove Migration 007 tracking record (preserves 001-006 rows and SHA-256 checksums)
DELETE FROM `schema_migrations`
WHERE `name` = '007_company_fy_gst_coa_foundation.sql';
