-- SST Poultry Management System — Migration 007: Company, FY, Periods, GST, CoA & Sequence Foundation
-- Target Engine: MariaDB 10.4.32 (InnoDB, utf8mb4_unicode_ci, UTC DATETIME(3))
-- Preserves all applied 001-006 tables and data cleanly; leaves all business policies
-- unconfigured or explicitly PROVISIONAL until formal CA/client approval.
-- Zero triggers, zero stored procedures, zero SUPER-privilege requirements.

-- 1. Company Settings (Singleton configuration row; unconfigured / provisional defaults only)
CREATE TABLE IF NOT EXISTS `company_settings` (
  `id` CHAR(36) NOT NULL,
  `singleton_key` TINYINT NOT NULL DEFAULT 1,
  `legal_name` VARCHAR(200) NULL,
  `trade_name` VARCHAR(200) NULL,
  `pan` VARCHAR(10) NULL,
  `gstin` VARCHAR(15) NULL,
  `state_code` CHAR(2) NULL,
  `gst_registration_type` ENUM('UNCONFIGURED', 'REGULAR', 'COMPOSITION', 'UNREGISTERED') NOT NULL DEFAULT 'UNCONFIGURED',
  `books_beginning_date_ist` DATE NULL,
  `base_currency` CHAR(3) NOT NULL DEFAULT 'INR',
  `lut_number` VARCHAR(64) NULL,
  `lut_valid_from_ist` DATE NULL,
  `lut_valid_to_ist` DATE NULL,
  `inventory_valuation_method` ENUM('UNCONFIGURED', 'FIFO_PROVISIONAL', 'FIFO', 'WEIGHTED_AVERAGE') NOT NULL DEFAULT 'UNCONFIGURED',
  `inventory_valuation_pool_scope` ENUM('UNCONFIGURED', 'ORG_WIDE', 'BRANCH_WISE') NOT NULL DEFAULT 'UNCONFIGURED',
  `grn_accounting_policy` ENUM('UNCONFIGURED', 'INVOICE_PROVISIONAL', 'INVOICE', 'GRN_ACCRUAL') NOT NULL DEFAULT 'UNCONFIGURED',
  `pre_invoice_consumption_policy` ENUM('UNCONFIGURED', 'BLOCK_UNTIL_INVOICED', 'ALLOW_PROVISIONAL_PO_COST') NOT NULL DEFAULT 'UNCONFIGURED',
  `inter_branch_accounting_policy` ENUM('UNCONFIGURED', 'PHYSICAL_ONLY', 'INTER_BRANCH_CLEARING') NOT NULL DEFAULT 'UNCONFIGURED',
  `money_posting_rounding_scale` TINYINT NULL DEFAULT NULL,
  `gst_rounding_mode` ENUM('UNCONFIGURED', 'LINE_HALF_UP', 'INVOICE_HALF_UP', 'INVOICE_NEAREST_RUPEE') NOT NULL DEFAULT 'UNCONFIGURED',
  `itc_reversal_on_writeoff_policy` ENUM('UNCONFIGURED', 'AUTO_SEC_17_5_H', 'MANUAL_DECISION', 'NO_AUTO_REVERSAL') NOT NULL DEFAULT 'UNCONFIGURED',
  `gst_registration_mode` ENUM('UNCONFIGURED', 'SINGLE_COMPANY_GSTIN', 'BRANCH_WISE_GSTIN') NOT NULL DEFAULT 'UNCONFIGURED',
  `rcm_enabled` TINYINT(1) NULL DEFAULT NULL,
  `rcm_itc_claim_timing` ENUM('UNCONFIGURED', 'ACCRUAL', 'CASH_PAYMENT_CHALLAN') NOT NULL DEFAULT 'UNCONFIGURED',
  `tds_enabled` TINYINT(1) NULL DEFAULT NULL,
  `bill_to_ship_to_pos_policy` ENUM('UNCONFIGURED', 'SEC_10_1_B_BILL_TO_STATE') NOT NULL DEFAULT 'UNCONFIGURED',
  `sez_and_import_gst_policy` ENUM('UNCONFIGURED', 'CA_CONFIGURED') NOT NULL DEFAULT 'UNCONFIGURED',
  `opening_balances_status` ENUM('DRAFT', 'LOCKED_BALANCED') NOT NULL DEFAULT 'DRAFT',
  `require_accountant_approval_for_posting` TINYINT(1) NOT NULL DEFAULT 1,
  `version` INT NOT NULL DEFAULT 1,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_company_settings_singleton` (`singleton_key`),
  CONSTRAINT `chk_cs_singleton` CHECK (`singleton_key` = 1),
  CONSTRAINT `chk_cs_scale` CHECK (`money_posting_rounding_scale` IS NULL OR `money_posting_rounding_scale` IN (2, 4)),
  CONSTRAINT `chk_cs_lut_dates` CHECK (`lut_valid_to_ist` IS NULL OR `lut_valid_from_ist` IS NULL OR `lut_valid_to_ist` >= `lut_valid_from_ist`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. Branch Tax Profiles (Optional branch-wise GSTIN when BRANCH_WISE_GSTIN selected)
CREATE TABLE IF NOT EXISTS `branch_tax_profiles` (
  `id` CHAR(36) NOT NULL,
  `branch_id` CHAR(36) NOT NULL,
  `gstin` VARCHAR(15) NULL,
  `state_code` CHAR(2) NULL,
  `gst_registration_type` ENUM('UNCONFIGURED', 'REGULAR', 'COMPOSITION', 'UNREGISTERED') NOT NULL DEFAULT 'UNCONFIGURED',
  `legal_name` VARCHAR(200) NULL,
  `status` ENUM('ACTIVE', 'INACTIVE') NOT NULL DEFAULT 'ACTIVE',
  `version` INT NOT NULL DEFAULT 1,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_btp_branch` (`branch_id`),
  KEY `idx_btp_status` (`status`),
  CONSTRAINT `fk_btp_branch` FOREIGN KEY (`branch_id`) REFERENCES `branches` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Financial Years (Created before accounting_policy_approvals so effective_from_fy_id FK resolves)
CREATE TABLE IF NOT EXISTS `financial_years` (
  `id` CHAR(36) NOT NULL,
  `code` VARCHAR(32) NOT NULL,
  `start_date_ist` DATE NOT NULL,
  `end_date_ist` DATE NOT NULL,
  `status` ENUM('OPEN', 'CLOSED') NOT NULL DEFAULT 'OPEN',
  `closing_voucher_id` CHAR(36) NULL,
  `closed_at_utc` DATETIME(3) NULL,
  `closed_by_user_id` CHAR(36) NULL,
  `version` INT NOT NULL DEFAULT 1,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_fy_code` (`code`),
  KEY `idx_fy_dates_status` (`start_date_ist`, `end_date_ist`, `status`),
  CONSTRAINT `chk_fy_dates` CHECK (`end_date_ist` >= `start_date_ist`),
  CONSTRAINT `fk_fy_closed_by` FOREIGN KEY (`closed_by_user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Per-Policy Governance Approvals (paired with immutable security_audit_logs transitions)
CREATE TABLE IF NOT EXISTS `accounting_policy_approvals` (
  `id` CHAR(36) NOT NULL,
  `policy_key` ENUM('ACCT-01', 'ACCT-02', 'ACCT-03', 'ACCT-04', 'ACCT-05', 'ACCT-06', 'ACCT-07', 'ACCT-08', 'ACCT-09', 'ACCT-10', 'ACCT-11', 'ACCT-12') NOT NULL,
  `previous_value` VARCHAR(100) NULL,
  `approved_value` VARCHAR(100) NOT NULL,
  `approved_by_user_id` CHAR(36) NOT NULL,
  `approver_role_code` VARCHAR(64) NOT NULL,
  `approver_permission_key` VARCHAR(120) NOT NULL,
  `approved_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `approval_reference_no` VARCHAR(120) NOT NULL,
  `ca_signoff_name` VARCHAR(160) NULL,
  `ca_membership_or_firm` VARCHAR(160) NULL,
  `approval_notes` TEXT NOT NULL,
  `secondary_approved_by_user_id` CHAR(36) NULL,
  `secondary_approved_at_utc` DATETIME(3) NULL,
  `effective_from_fy_id` CHAR(36) NULL,
  `transactions_existed_at_change` TINYINT(1) NOT NULL DEFAULT 0,
  `is_current_active` TINYINT(1) NOT NULL DEFAULT 1,
  `active_policy_lock` VARCHAR(32) GENERATED ALWAYS AS (IF(`is_current_active` = 1, `policy_key`, NULL)) VIRTUAL,
  `superseded_by_approval_id` CHAR(36) NULL,
  `superseded_at_utc` DATETIME(3) NULL,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_apa_active_policy` (`active_policy_lock`),
  KEY `idx_apa_policy_created` (`policy_key`, `created_at_utc`),
  KEY `idx_apa_fy` (`effective_from_fy_id`),
  CONSTRAINT `chk_apa_active_bool` CHECK (`is_current_active` IN (0, 1)),
  CONSTRAINT `chk_apa_tx_bool` CHECK (`transactions_existed_at_change` IN (0, 1)),
  CONSTRAINT `fk_apa_approved_by` FOREIGN KEY (`approved_by_user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_apa_secondary_approved_by` FOREIGN KEY (`secondary_approved_by_user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_apa_effective_fy` FOREIGN KEY (`effective_from_fy_id`) REFERENCES `financial_years` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Accounting Periods
CREATE TABLE IF NOT EXISTS `accounting_periods` (
  `id` CHAR(36) NOT NULL,
  `financial_year_id` CHAR(36) NOT NULL,
  `period_code` VARCHAR(16) NOT NULL,
  `start_date_ist` DATE NOT NULL,
  `end_date_ist` DATE NOT NULL,
  `status` ENUM('OPEN', 'SOFT_LOCKED', 'CLOSED') NOT NULL DEFAULT 'OPEN',
  `locked_at_utc` DATETIME(3) NULL,
  `locked_by_user_id` CHAR(36) NULL,
  `version` INT NOT NULL DEFAULT 1,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_ap_fy_code` (`financial_year_id`, `period_code`),
  KEY `idx_ap_fy_dates` (`financial_year_id`, `start_date_ist`, `end_date_ist`),
  CONSTRAINT `chk_ap_dates` CHECK (`end_date_ist` >= `start_date_ist`),
  CONSTRAINT `fk_ap_fy` FOREIGN KEY (`financial_year_id`) REFERENCES `financial_years` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_ap_locked_by` FOREIGN KEY (`locked_by_user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. GST Tax Rate Masters
CREATE TABLE IF NOT EXISTS `tax_rates` (
  `id` CHAR(36) NOT NULL,
  `code` VARCHAR(40) NOT NULL,
  `name` VARCHAR(120) NOT NULL,
  `hsn_sac_default` VARCHAR(16) NULL,
  `supply_type` ENUM('GOODS', 'SERVICE', 'BOTH') NOT NULL DEFAULT 'GOODS',
  `taxability` ENUM('TAXABLE', 'EXEMPT', 'NIL_RATED', 'NON_GST') NOT NULL DEFAULT 'TAXABLE',
  `gst_rate_pct` DECIMAL(7,4) NOT NULL DEFAULT 0.0000,
  `cgst_rate_pct` DECIMAL(7,4) NOT NULL DEFAULT 0.0000,
  `sgst_rate_pct` DECIMAL(7,4) NOT NULL DEFAULT 0.0000,
  `igst_rate_pct` DECIMAL(7,4) NOT NULL DEFAULT 0.0000,
  `cess_pct` DECIMAL(7,4) NOT NULL DEFAULT 0.0000,
  `is_system` TINYINT(1) NOT NULL DEFAULT 0,
  `status` ENUM('ACTIVE', 'INACTIVE') NOT NULL DEFAULT 'ACTIVE',
  `version` INT NOT NULL DEFAULT 1,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_tax_rates_code` (`code`),
  KEY `idx_tr_taxability_hsn` (`taxability`, `hsn_sac_default`),
  CONSTRAINT `chk_tr_rates_nonneg` CHECK (
    `gst_rate_pct` >= 0 AND `cgst_rate_pct` >= 0 AND `sgst_rate_pct` >= 0 AND `igst_rate_pct` >= 0 AND `cess_pct` >= 0
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. Account Groups (Hierarchical Chart of Accounts Groups)
CREATE TABLE IF NOT EXISTS `account_groups` (
  `id` CHAR(36) NOT NULL,
  `code` VARCHAR(48) NOT NULL,
  `name` VARCHAR(140) NOT NULL,
  `parent_id` CHAR(36) NULL,
  `primary_nature` ENUM('ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE') NOT NULL,
  `normal_balance` ENUM('DR', 'CR') NOT NULL,
  `affects_gross_profit` TINYINT(1) NOT NULL DEFAULT 0,
  `is_system` TINYINT(1) NOT NULL DEFAULT 0,
  `status` ENUM('ACTIVE', 'INACTIVE') NOT NULL DEFAULT 'ACTIVE',
  `version` INT NOT NULL DEFAULT 1,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_ag_code` (`code`),
  KEY `idx_ag_parent` (`parent_id`),
  KEY `idx_ag_nature_status` (`primary_nature`, `status`),
  CONSTRAINT `fk_ag_parent` FOREIGN KEY (`parent_id`) REFERENCES `account_groups` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 8. Ledgers & Sub-Ledgers
CREATE TABLE IF NOT EXISTS `ledgers` (
  `id` CHAR(36) NOT NULL,
  `group_id` CHAR(36) NOT NULL,
  `branch_id` CHAR(36) NULL,
  `code` VARCHAR(64) NOT NULL,
  `name` VARCHAR(160) NOT NULL,
  `ledger_role` ENUM(
    'NORMAL',
    'CASH',
    'BANK',
    'INVENTORY_CONTROL',
    'UNBILLED_GRN_CLEARING',
    'PURCHASE_EXPENSE',
    'PURCHASE_RATE_VARIANCE',
    'PURCHASE_RETURN_RATE_VARIANCE',
    'FARM_FEED_EXPENSE',
    'FARM_MED_EXPENSE',
    'FARM_CONSUMABLE_EXPENSE',
    'STOCK_LOSS_DAMAGED',
    'STOCK_LOSS_EXPIRED',
    'STOCK_AUDIT_GAIN_LOSS',
    'INPUT_CGST',
    'INPUT_SGST',
    'INPUT_IGST',
    'INPUT_CESS',
    'INELIGIBLE_ITC_EXPENSE',
    'OUTPUT_CGST',
    'OUTPUT_SGST',
    'OUTPUT_IGST',
    'RCM_LIABILITY',
    'RCM_DEFERRED_INPUT_TAX',
    'CUSTOMS_BOE_DUTY_CLEARING',
    'PAYABLE_SUPPLIER',
    'RECEIVABLE_CUSTOMER',
    'INTER_BRANCH_CLEARING',
    'ROUND_OFF',
    'RETAINED_EARNINGS'
  ) NOT NULL DEFAULT 'NORMAL',
  `party_type` ENUM('NONE', 'SUPPLIER', 'FARM', 'FARMER') NOT NULL DEFAULT 'NONE',
  `party_id` CHAR(36) NULL,
  `gstin` VARCHAR(15) NULL,
  `state_code` CHAR(2) NULL,
  `allow_manual_posting` TINYINT(1) NOT NULL DEFAULT 1,
  `is_system` TINYINT(1) NOT NULL DEFAULT 0,
  `status` ENUM('ACTIVE', 'INACTIVE') NOT NULL DEFAULT 'ACTIVE',
  `active_party_lock` VARCHAR(100) GENERATED ALWAYS AS (
    IF(`party_type` <> 'NONE' AND `party_id` IS NOT NULL AND `status` = 'ACTIVE',
       CONCAT(`party_type`, ':', `party_id`, ':', COALESCE(`branch_id`, 'ORG')),
       NULL)
  ) VIRTUAL,
  `version` INT NOT NULL DEFAULT 1,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_ledgers_code` (`code`),
  UNIQUE KEY `uq_ledgers_active_party` (`active_party_lock`),
  KEY `idx_ledgers_group_status` (`group_id`, `status`),
  KEY `idx_ledgers_role_branch` (`ledger_role`, `branch_id`),
  CONSTRAINT `fk_ledgers_group` FOREIGN KEY (`group_id`) REFERENCES `account_groups` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_ledgers_branch` FOREIGN KEY (`branch_id`) REFERENCES `branches` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 9. Ledger Opening Balances (Draft -> Balanced Lock Gate)
CREATE TABLE IF NOT EXISTS `ledger_opening_balances` (
  `id` CHAR(36) NOT NULL,
  `financial_year_id` CHAR(36) NOT NULL,
  `ledger_id` CHAR(36) NOT NULL,
  `branch_id` CHAR(36) NULL,
  `scope_branch_key` VARCHAR(36) GENERATED ALWAYS AS (COALESCE(`branch_id`, 'ORG')) VIRTUAL,
  `opening_debit` DECIMAL(18,4) NOT NULL DEFAULT 0.0000,
  `opening_credit` DECIMAL(18,4) NOT NULL DEFAULT 0.0000,
  `as_of_date_ist` DATE NOT NULL,
  `source` ENUM('INITIAL_CUTOVER', 'FY_CARRY_FORWARD') NOT NULL DEFAULT 'INITIAL_CUTOVER',
  `created_by_user_id` CHAR(36) NULL,
  `version` INT NOT NULL DEFAULT 1,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_lob_fy_ledger_scope` (`financial_year_id`, `ledger_id`, `scope_branch_key`),
  KEY `idx_lob_ledger` (`ledger_id`),
  KEY `idx_lob_branch` (`branch_id`),
  CONSTRAINT `chk_lob_amounts` CHECK (
    `opening_debit` >= 0 AND `opening_credit` >= 0 AND NOT (`opening_debit` > 0 AND `opening_credit` > 0)
  ),
  CONSTRAINT `fk_lob_fy` FOREIGN KEY (`financial_year_id`) REFERENCES `financial_years` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_lob_ledger` FOREIGN KEY (`ledger_id`) REFERENCES `ledgers` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_lob_branch` FOREIGN KEY (`branch_id`) REFERENCES `branches` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_lob_created_by` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 10. Voucher Types (Prefix templates intentionally NULL until CLNT-04 sign-off)
CREATE TABLE IF NOT EXISTS `voucher_types` (
  `id` CHAR(36) NOT NULL,
  `code` VARCHAR(40) NOT NULL,
  `name` VARCHAR(120) NOT NULL,
  `nature` ENUM('PAYMENT', 'RECEIPT', 'CONTRA', 'JOURNAL', 'PURCHASE', 'DEBIT_NOTE', 'SALES', 'CREDIT_NOTE', 'STOCK_JOURNAL', 'FY_CLOSE') NOT NULL,
  `prefix_template` VARCHAR(40) NULL,
  `is_system` TINYINT(1) NOT NULL DEFAULT 1,
  `status` ENUM('ACTIVE', 'INACTIVE') NOT NULL DEFAULT 'ACTIVE',
  `version` INT NOT NULL DEFAULT 1,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_vt_code` (`code`),
  KEY `idx_vt_nature_status` (`nature`, `status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 11. Document Sequences (FY + scope_branch_key + doc_type uniqueness via VIRTUAL COALESCE)
CREATE TABLE IF NOT EXISTS `document_sequences` (
  `id` CHAR(36) NOT NULL,
  `financial_year_id` CHAR(36) NOT NULL,
  `branch_id` CHAR(36) NULL,
  `scope_branch_key` VARCHAR(36) GENERATED ALWAYS AS (COALESCE(`branch_id`, 'ORG')) VIRTUAL,
  `doc_type` VARCHAR(48) NOT NULL,
  `prefix` VARCHAR(40) NULL,
  `next_number` INT UNSIGNED NOT NULL DEFAULT 1,
  `zero_pad` INT UNSIGNED NOT NULL DEFAULT 4,
  `version` INT NOT NULL DEFAULT 1,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_ds_fy_scope_doc` (`financial_year_id`, `scope_branch_key`, `doc_type`),
  KEY `idx_ds_branch` (`branch_id`),
  CONSTRAINT `chk_ds_next_pos` CHECK (`next_number` >= 1 AND `zero_pad` >= 1),
  CONSTRAINT `fk_ds_fy` FOREIGN KEY (`financial_year_id`) REFERENCES `financial_years` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_ds_branch` FOREIGN KEY (`branch_id`) REFERENCES `branches` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 12. Extend Existing Master Tables Safely (Zero fabricated classifications on existing rows)
ALTER TABLE `branches`
  ADD COLUMN `cost_centre_code` VARCHAR(32) NULL AFTER `name`,
  ADD UNIQUE KEY `uq_branches_cost_centre` (`cost_centre_code`);

ALTER TABLE `suppliers`
  ADD COLUMN `gstin` VARCHAR(15) NULL AFTER `address`,
  ADD COLUMN `pan` VARCHAR(10) NULL AFTER `gstin`,
  ADD COLUMN `gst_registration_type` ENUM('UNCONFIGURED', 'REGULAR', 'COMPOSITION', 'UNREGISTERED', 'SEZ_UNIT_OR_DEV', 'OVERSEAS') NOT NULL DEFAULT 'UNCONFIGURED' AFTER `pan`,
  ADD COLUMN `state_code` CHAR(2) NULL AFTER `gst_registration_type`,
  ADD COLUMN `payable_ledger_id` CHAR(36) NULL AFTER `state_code`,
  ADD COLUMN `credit_days` INT UNSIGNED NULL DEFAULT NULL AFTER `payable_ledger_id`,
  ADD COLUMN `credit_limit` DECIMAL(18,4) NULL DEFAULT NULL AFTER `credit_days`,
  ADD KEY `idx_suppliers_payable_ledger` (`payable_ledger_id`),
  ADD CONSTRAINT `chk_suppliers_credit_limit` CHECK (`credit_limit` IS NULL OR `credit_limit` >= 0),
  ADD CONSTRAINT `fk_suppliers_payable_ledger` FOREIGN KEY (`payable_ledger_id`) REFERENCES `ledgers` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE `items`
  ADD COLUMN `hsn_sac_code` VARCHAR(16) NULL AFTER `specification`,
  ADD COLUMN `tax_rate_id` CHAR(36) NULL AFTER `hsn_sac_code`,
  ADD COLUMN `gst_supply_type` ENUM('UNCONFIGURED', 'GOODS', 'SERVICE') NOT NULL DEFAULT 'UNCONFIGURED' AFTER `tax_rate_id`,
  ADD COLUMN `taxability` ENUM('UNCONFIGURED', 'TAXABLE', 'EXEMPT', 'NIL_RATED', 'NON_GST') NOT NULL DEFAULT 'UNCONFIGURED' AFTER `gst_supply_type`,
  ADD COLUMN `is_inventory_tracked` TINYINT(1) NULL DEFAULT NULL AFTER `taxability`,
  ADD COLUMN `inventory_ledger_id` CHAR(36) NULL AFTER `is_inventory_tracked`,
  ADD COLUMN `expense_cogs_ledger_id` CHAR(36) NULL AFTER `inventory_ledger_id`,
  ADD KEY `idx_items_tax_rate` (`tax_rate_id`),
  ADD KEY `idx_items_inv_ledger` (`inventory_ledger_id`),
  ADD KEY `idx_items_exp_ledger` (`expense_cogs_ledger_id`),
  ADD CONSTRAINT `chk_items_inv_tracked` CHECK (`is_inventory_tracked` IS NULL OR `is_inventory_tracked` IN (0, 1)),
  ADD CONSTRAINT `fk_items_tax_rate` FOREIGN KEY (`tax_rate_id`) REFERENCES `tax_rates` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  ADD CONSTRAINT `fk_items_inventory_ledger` FOREIGN KEY (`inventory_ledger_id`) REFERENCES `ledgers` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  ADD CONSTRAINT `fk_items_expense_cogs_ledger` FOREIGN KEY (`expense_cogs_ledger_id`) REFERENCES `ledgers` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT;

-- 13. Seed Unconfigured Singleton Company Settings Row (FIFO_PROVISIONAL & INVOICE_PROVISIONAL only)
INSERT IGNORE INTO `company_settings` (
  `id`, `singleton_key`, `base_currency`,
  `gst_registration_type`, `inventory_valuation_method`, `inventory_valuation_pool_scope`,
  `grn_accounting_policy`, `pre_invoice_consumption_policy`, `inter_branch_accounting_policy`,
  `money_posting_rounding_scale`, `gst_rounding_mode`, `itc_reversal_on_writeoff_policy`,
  `gst_registration_mode`, `rcm_enabled`, `rcm_itc_claim_timing`, `tds_enabled`,
  `bill_to_ship_to_pos_policy`, `sez_and_import_gst_policy`,
  `opening_balances_status`, `require_accountant_approval_for_posting`
) VALUES (
  '00700000-0000-4000-8000-000000000001', 1, 'INR',
  'UNCONFIGURED', 'FIFO_PROVISIONAL', 'UNCONFIGURED',
  'INVOICE_PROVISIONAL', 'UNCONFIGURED', 'UNCONFIGURED',
  NULL, 'UNCONFIGURED', 'UNCONFIGURED',
  'UNCONFIGURED', NULL, 'UNCONFIGURED', NULL,
  'UNCONFIGURED', 'UNCONFIGURED',
  'DRAFT', 1
);

-- 14. Seed System Account Groups (Fixed deterministic UUIDs; idempotent via INSERT IGNORE)
INSERT IGNORE INTO `account_groups` (`id`, `code`, `name`, `parent_id`, `primary_nature`, `normal_balance`, `affects_gross_profit`, `is_system`)
VALUES
  ('00710000-0000-4000-8000-000000000001', 'ASSETS', 'Assets', NULL, 'ASSET', 'DR', 0, 1),
  ('00710000-0000-4000-8000-000000000002', 'LIABILITIES', 'Liabilities', NULL, 'LIABILITY', 'CR', 0, 1),
  ('00710000-0000-4000-8000-000000000003', 'EQUITY', 'Capital & Equity', NULL, 'EQUITY', 'CR', 0, 1),
  ('00710000-0000-4000-8000-000000000004', 'INCOME', 'Income', NULL, 'INCOME', 'CR', 0, 1),
  ('00710000-0000-4000-8000-000000000005', 'EXPENSES', 'Expenses', NULL, 'EXPENSE', 'DR', 0, 1),
  ('00710000-0000-4000-8000-000000000011', 'CURRENT_ASSETS', 'Current Assets', '00710000-0000-4000-8000-000000000001', 'ASSET', 'DR', 0, 1),
  ('00710000-0000-4000-8000-000000000012', 'CASH_IN_HAND', 'Cash-in-Hand', '00710000-0000-4000-8000-000000000011', 'ASSET', 'DR', 0, 1),
  ('00710000-0000-4000-8000-000000000013', 'BANK_ACCOUNTS', 'Bank Accounts', '00710000-0000-4000-8000-000000000011', 'ASSET', 'DR', 0, 1),
  ('00710000-0000-4000-8000-000000000014', 'INVENTORY_ASSETS', 'Stock-in-Hand', '00710000-0000-4000-8000-000000000011', 'ASSET', 'DR', 1, 1),
  ('00710000-0000-4000-8000-000000000015', 'GST_INPUT_CREDITS', 'Duties & Taxes (Input GST)', '00710000-0000-4000-8000-000000000011', 'ASSET', 'DR', 0, 1),
  ('00710000-0000-4000-8000-000000000016', 'SUNDRY_DEBTORS', 'Sundry Debtors', '00710000-0000-4000-8000-000000000011', 'ASSET', 'DR', 0, 1),
  ('00710000-0000-4000-8000-000000000021', 'CURRENT_LIABILITIES', 'Current Liabilities', '00710000-0000-4000-8000-000000000002', 'LIABILITY', 'CR', 0, 1),
  ('00710000-0000-4000-8000-000000000022', 'SUNDRY_CREDITORS', 'Sundry Creditors', '00710000-0000-4000-8000-000000000021', 'LIABILITY', 'CR', 0, 1),
  ('00710000-0000-4000-8000-000000000023', 'GST_DUTIES_PAYABLE', 'Duties & Taxes (Payable / RCM)', '00710000-0000-4000-8000-000000000021', 'LIABILITY', 'CR', 0, 1),
  ('00710000-0000-4000-8000-000000000031', 'CAPITAL_ACCOUNT', 'Capital Account', '00710000-0000-4000-8000-000000000003', 'EQUITY', 'CR', 0, 1),
  ('00710000-0000-4000-8000-000000000032', 'RESERVES_SURPLUS', 'Reserves & Surplus', '00710000-0000-4000-8000-000000000003', 'EQUITY', 'CR', 0, 1),
  ('00710000-0000-4000-8000-000000000041', 'DIRECT_INCOME', 'Direct Incomes', '00710000-0000-4000-8000-000000000004', 'INCOME', 'CR', 1, 1),
  ('00710000-0000-4000-8000-000000000042', 'INDIRECT_INCOME', 'Indirect Incomes', '00710000-0000-4000-8000-000000000004', 'INCOME', 'CR', 0, 1),
  ('00710000-0000-4000-8000-000000000051', 'DIRECT_EXPENSES', 'Direct Expenses', '00710000-0000-4000-8000-000000000005', 'EXPENSE', 'DR', 1, 1),
  ('00710000-0000-4000-8000-000000000052', 'PURCHASES', 'Purchase Accounts', '00710000-0000-4000-8000-000000000005', 'EXPENSE', 'DR', 1, 1),
  ('00710000-0000-4000-8000-000000000053', 'FARM_DIRECT_EXPENSES', 'Farm Operations & Feed Expenses', '00710000-0000-4000-8000-000000000051', 'EXPENSE', 'DR', 1, 1),
  ('00710000-0000-4000-8000-000000000054', 'INDIRECT_EXPENSES', 'Indirect Expenses', '00710000-0000-4000-8000-000000000005', 'EXPENSE', 'DR', 0, 1),
  ('00710000-0000-4000-8000-000000000055', 'STOCK_LOSSES_VARIANCES', 'Inventory Losses & Rate Variances', '00710000-0000-4000-8000-000000000051', 'EXPENSE', 'DR', 1, 1);

-- 15. Seed System Control Ledgers Only (Zero party/bank/cash opening balances invented)
INSERT IGNORE INTO `ledgers` (`id`, `group_id`, `branch_id`, `code`, `name`, `ledger_role`, `party_type`, `party_id`, `allow_manual_posting`, `is_system`)
VALUES
  ('00720000-0000-4000-8000-000000000001', '00710000-0000-4000-8000-000000000014', NULL, 'SYS_INVENTORY_CONTROL', 'Inventory Control Account', 'INVENTORY_CONTROL', 'NONE', NULL, 0, 1),
  ('00720000-0000-4000-8000-000000000002', '00710000-0000-4000-8000-000000000021', NULL, 'SYS_UNBILLED_GRN_CLEARING', 'Unbilled GRN Clearing', 'UNBILLED_GRN_CLEARING', 'NONE', NULL, 0, 1),
  ('00720000-0000-4000-8000-000000000003', '00710000-0000-4000-8000-000000000052', NULL, 'SYS_PURCHASE_EXPENSE', 'Purchase Control Account', 'PURCHASE_EXPENSE', 'NONE', NULL, 0, 1),
  ('00720000-0000-4000-8000-000000000004', '00710000-0000-4000-8000-000000000055', NULL, 'SYS_PURCHASE_RATE_VARIANCE', 'Purchase Rate Variance', 'PURCHASE_RATE_VARIANCE', 'NONE', NULL, 0, 1),
  ('00720000-0000-4000-8000-000000000005', '00710000-0000-4000-8000-000000000055', NULL, 'SYS_PURCHASE_RETURN_VARIANCE', 'Purchase Return Rate Variance', 'PURCHASE_RETURN_RATE_VARIANCE', 'NONE', NULL, 0, 1),
  ('00720000-0000-4000-8000-000000000006', '00710000-0000-4000-8000-000000000053', NULL, 'SYS_FARM_FEED_EXPENSE', 'Farm Feed Consumption Expense', 'FARM_FEED_EXPENSE', 'NONE', NULL, 0, 1),
  ('00720000-0000-4000-8000-000000000007', '00710000-0000-4000-8000-000000000053', NULL, 'SYS_FARM_MED_EXPENSE', 'Farm Medicine & Vaccine Expense', 'FARM_MED_EXPENSE', 'NONE', NULL, 0, 1),
  ('00720000-0000-4000-8000-000000000008', '00710000-0000-4000-8000-000000000053', NULL, 'SYS_FARM_CONSUMABLE_EXPENSE', 'Farm Consumables Expense', 'FARM_CONSUMABLE_EXPENSE', 'NONE', NULL, 0, 1),
  ('00720000-0000-4000-8000-000000000009', '00710000-0000-4000-8000-000000000055', NULL, 'SYS_STOCK_LOSS_DAMAGED', 'Damaged Stock Write-Off Loss', 'STOCK_LOSS_DAMAGED', 'NONE', NULL, 0, 1),
  ('00720000-0000-4000-8000-000000000010', '00710000-0000-4000-8000-000000000055', NULL, 'SYS_STOCK_LOSS_EXPIRED', 'Expired Stock Write-Off Loss', 'STOCK_LOSS_EXPIRED', 'NONE', NULL, 0, 1),
  ('00720000-0000-4000-8000-000000000011', '00710000-0000-4000-8000-000000000055', NULL, 'SYS_STOCK_AUDIT_GAIN_LOSS', 'Stock Audit Adjustment Gain/Loss', 'STOCK_AUDIT_GAIN_LOSS', 'NONE', NULL, 0, 1),
  ('00720000-0000-4000-8000-000000000012', '00710000-0000-4000-8000-000000000015', NULL, 'SYS_INPUT_CGST', 'Input CGST', 'INPUT_CGST', 'NONE', NULL, 0, 1),
  ('00720000-0000-4000-8000-000000000013', '00710000-0000-4000-8000-000000000015', NULL, 'SYS_INPUT_SGST', 'Input SGST', 'INPUT_SGST', 'NONE', NULL, 0, 1),
  ('00720000-0000-4000-8000-000000000014', '00710000-0000-4000-8000-000000000015', NULL, 'SYS_INPUT_IGST', 'Input IGST', 'INPUT_IGST', 'NONE', NULL, 0, 1),
  ('00720000-0000-4000-8000-000000000015', '00710000-0000-4000-8000-000000000015', NULL, 'SYS_INPUT_CESS', 'Input GST Cess', 'INPUT_CESS', 'NONE', NULL, 0, 1),
  ('00720000-0000-4000-8000-000000000016', '00710000-0000-4000-8000-000000000054', NULL, 'SYS_INELIGIBLE_ITC_EXPENSE', 'Ineligible ITC Loss (Sec 17(5))', 'INELIGIBLE_ITC_EXPENSE', 'NONE', NULL, 0, 1),
  ('00720000-0000-4000-8000-000000000017', '00710000-0000-4000-8000-000000000023', NULL, 'SYS_OUTPUT_CGST', 'Output CGST', 'OUTPUT_CGST', 'NONE', NULL, 0, 1),
  ('00720000-0000-4000-8000-000000000018', '00710000-0000-4000-8000-000000000023', NULL, 'SYS_OUTPUT_SGST', 'Output SGST', 'OUTPUT_SGST', 'NONE', NULL, 0, 1),
  ('00720000-0000-4000-8000-000000000019', '00710000-0000-4000-8000-000000000023', NULL, 'SYS_OUTPUT_IGST', 'Output IGST', 'OUTPUT_IGST', 'NONE', NULL, 0, 1),
  ('00720000-0000-4000-8000-000000000020', '00710000-0000-4000-8000-000000000023', NULL, 'SYS_RCM_LIABILITY', 'RCM Output Tax Payable', 'RCM_LIABILITY', 'NONE', NULL, 0, 1),
  ('00720000-0000-4000-8000-000000000021', '00710000-0000-4000-8000-000000000015', NULL, 'SYS_RCM_DEFERRED_INPUT_TAX', 'RCM Deferred Input Tax Credit', 'RCM_DEFERRED_INPUT_TAX', 'NONE', NULL, 0, 1),
  ('00720000-0000-4000-8000-000000000022', '00710000-0000-4000-8000-000000000023', NULL, 'SYS_CUSTOMS_BOE_DUTY_CLEARING', 'Customs BOE Duty & IGST Clearing', 'CUSTOMS_BOE_DUTY_CLEARING', 'NONE', NULL, 0, 1),
  ('00720000-0000-4000-8000-000000000023', '00710000-0000-4000-8000-000000000021', NULL, 'SYS_INTER_BRANCH_CLEARING', 'Inter-Branch Clearing Account', 'INTER_BRANCH_CLEARING', 'NONE', NULL, 0, 1),
  ('00720000-0000-4000-8000-000000000024', '00710000-0000-4000-8000-000000000054', NULL, 'SYS_ROUND_OFF', 'Round-Off Account', 'ROUND_OFF', 'NONE', NULL, 0, 1),
  ('00720000-0000-4000-8000-000000000025', '00710000-0000-4000-8000-000000000032', NULL, 'SYS_RETAINED_EARNINGS', 'Retained Earnings / Surplus', 'RETAINED_EARNINGS', 'NONE', NULL, 0, 1);

-- 16. Seed Reference GST Tax Rate Definitions (Items remain unmapped with tax_rate_id = NULL)
INSERT IGNORE INTO `tax_rates` (`id`, `code`, `name`, `supply_type`, `taxability`, `gst_rate_pct`, `cgst_rate_pct`, `sgst_rate_pct`, `igst_rate_pct`, `cess_pct`, `is_system`)
VALUES
  ('00730000-0000-4000-8000-000000000001', 'GST_EXEMPT_0', 'GST Exempt (0%)', 'BOTH', 'EXEMPT', 0.0000, 0.0000, 0.0000, 0.0000, 0.0000, 1),
  ('00730000-0000-4000-8000-000000000002', 'GST_NIL_0', 'Nil Rated (0%)', 'BOTH', 'NIL_RATED', 0.0000, 0.0000, 0.0000, 0.0000, 0.0000, 1),
  ('00730000-0000-4000-8000-000000000003', 'NON_GST_0', 'Non-GST Supply', 'BOTH', 'NON_GST', 0.0000, 0.0000, 0.0000, 0.0000, 0.0000, 1),
  ('00730000-0000-4000-8000-000000000004', 'GST_5', 'GST 5% (2.5% CGST + 2.5% SGST)', 'BOTH', 'TAXABLE', 5.0000, 2.5000, 2.5000, 5.0000, 0.0000, 1),
  ('00730000-0000-4000-8000-000000000005', 'GST_12', 'GST 12% (6% CGST + 6% SGST)', 'BOTH', 'TAXABLE', 12.0000, 6.0000, 6.0000, 12.0000, 0.0000, 1),
  ('00730000-0000-4000-8000-000000000006', 'GST_18', 'GST 18% (9% CGST + 9% SGST)', 'BOTH', 'TAXABLE', 18.0000, 9.0000, 9.0000, 18.0000, 0.0000, 1),
  ('00730000-0000-4000-8000-000000000007', 'GST_28', 'GST 28% (14% CGST + 14% SGST)', 'BOTH', 'TAXABLE', 28.0000, 14.0000, 14.0000, 28.0000, 0.0000, 1);

-- 17. Seed System Voucher Types (Prefixes NULL pending CLNT-04)
INSERT IGNORE INTO `voucher_types` (`id`, `code`, `name`, `nature`, `prefix_template`, `is_system`)
VALUES
  ('00740000-0000-4000-8000-000000000001', 'PAYMENT', 'Payment Voucher', 'PAYMENT', NULL, 1),
  ('00740000-0000-4000-8000-000000000002', 'RECEIPT', 'Receipt Voucher', 'RECEIPT', NULL, 1),
  ('00740000-0000-4000-8000-000000000003', 'CONTRA', 'Contra Voucher', 'CONTRA', NULL, 1),
  ('00740000-0000-4000-8000-000000000004', 'JOURNAL', 'Journal Voucher', 'JOURNAL', NULL, 1),
  ('00740000-0000-4000-8000-000000000005', 'PURCHASE', 'Purchase Voucher', 'PURCHASE', NULL, 1),
  ('00740000-0000-4000-8000-000000000006', 'DEBIT_NOTE', 'Purchase Return / Debit Note', 'DEBIT_NOTE', NULL, 1),
  ('00740000-0000-4000-8000-000000000007', 'SALES', 'Sales Voucher', 'SALES', NULL, 1),
  ('00740000-0000-4000-8000-000000000008', 'CREDIT_NOTE', 'Sales Return / Credit Note', 'CREDIT_NOTE', NULL, 1),
  ('00740000-0000-4000-8000-000000000009', 'STOCK_JOURNAL', 'Inventory / Consumption Journal', 'STOCK_JOURNAL', NULL, 1),
  ('00740000-0000-4000-8000-000000000010', 'FY_CLOSE', 'Financial Year Closing Voucher', 'FY_CLOSE', NULL, 1);

-- 18. Seed Accounting Foundation Permissions (RBAC for Migration 007 APIs; role assignments remain explicit)
INSERT IGNORE INTO `permissions` (`id`, `perm_key`, `resource`, `action`, `description`, `is_sensitive`, `created_at_utc`)
VALUES
  (UUID(), 'accounting.settings.view', 'accounting', 'settings.view', 'View company accounting settings and branch tax profiles', 0, UTC_TIMESTAMP(3)),
  (UUID(), 'accounting.settings.manage', 'accounting', 'settings.manage', 'Update company identity, GSTIN and branch tax profiles', 1, UTC_TIMESTAMP(3)),
  (UUID(), 'accounting.policies.view', 'accounting', 'policies.view', 'View accounting policy approval history', 0, UTC_TIMESTAMP(3)),
  (UUID(), 'accounting.policies.approve', 'accounting', 'policies.approve', 'Submit accountant/CA policy approval records', 1, UTC_TIMESTAMP(3)),
  (UUID(), 'accounting.fy.view', 'accounting', 'fy.view', 'View financial years', 0, UTC_TIMESTAMP(3)),
  (UUID(), 'accounting.fy.manage', 'accounting', 'fy.manage', 'Create and manage financial years', 1, UTC_TIMESTAMP(3)),
  (UUID(), 'accounting.periods.view', 'accounting', 'periods.view', 'View accounting periods', 0, UTC_TIMESTAMP(3)),
  (UUID(), 'accounting.periods.manage', 'accounting', 'periods.manage', 'Create and lock accounting periods', 1, UTC_TIMESTAMP(3)),
  (UUID(), 'accounting.coa.view', 'accounting', 'coa.view', 'View account groups and ledgers', 0, UTC_TIMESTAMP(3)),
  (UUID(), 'accounting.coa.manage', 'accounting', 'coa.manage', 'Create and update account groups and ledgers', 1, UTC_TIMESTAMP(3)),
  (UUID(), 'accounting.tax.view', 'accounting', 'tax.view', 'View GST tax rate masters', 0, UTC_TIMESTAMP(3)),
  (UUID(), 'accounting.tax.manage', 'accounting', 'tax.manage', 'Create and update GST tax rate masters', 1, UTC_TIMESTAMP(3)),
  (UUID(), 'accounting.opening_balances.view', 'accounting', 'opening_balances.view', 'View ledger opening balances', 0, UTC_TIMESTAMP(3)),
  (UUID(), 'accounting.opening_balances.manage', 'accounting', 'opening_balances.manage', 'Create and edit draft ledger opening balances', 1, UTC_TIMESTAMP(3));
