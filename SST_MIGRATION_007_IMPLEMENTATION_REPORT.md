# SST Poultry Farm Management System — Migration 007 Implementation Report

**Date:** 30 December 2026  
**Backend Project:** `D:\keerthik\WORK\sst-backend`  
**Local Database:** `sst_poultry_db` (`10.4.32-MariaDB`)  
**Status:** **Migration `007` IMPLEMENTED & VALIDATED LOCALLY (`42 / 42` tests PASS) — Production untouched. Migration `008` NOT STARTED.**

---

## 1. Initial Repository Inspection
- **Dependencies (`package.json`):** Express `5.1.0`, `mysql2` `3.11.5`, `bcrypt` `6.0.0`, `express-validator` `7.3.2`, `express-rate-limit` `8.7.6`, `dotenv` `16.4.7`, `helmet` `8.0.0`, `cors` `2.8.5`, `morgan` `1.10.1`. Node.js test runner (`node --test --test-concurrency=1 tests/*.test.js`).
- **Baseline Files Inspected:** `database/migrate.js`, `database/migrations/001`–`006`, `database/seeds/authBaselineSeeder.js`, `src/config/database.js`, `src/utils/decimal.js` (`MONEY_SCALE = 4`, `QTY_SCALE = 3`), `src/utils/istDate.js`, `src/utils/response.js`, `src/middleware/authMiddleware.js`, `src/middleware/clientContextMiddleware.js`, `src/middleware/errorMiddleware.js`, `src/services/apiIdempotencyService.js`, `src/services/catalogueService.js`, `src/models/catalogueModel.js`, `src/validators/catalogueValidator.js`, `src/app.js`, and existing `tests/*.test.js`.
- **Environment Finding (Non-Secret):** `D:\keerthik\WORK\sst-backend\.env` currently holds Hostinger target config (`DB_HOST=127.0.0.1`, `DB_PORT=3306`, `DB_NAME=u571023396_sst_poultry_db`, `DB_USER=sst_poultry`, `NODE_ENV=Production`). Local XAMPP MariaDB `10.4.32` hosts `sst_poultry_db` under `root@127.0.0.1`. `.env` was preserved untouched; local commands/tests explicitly targeted local XAMPP `sst_poultry_db` without modifying `.env`.

---

## 2. Existing Schema & Baseline Findings (`sst_poultry_db`)
- **Engine Verified (`SELECT VERSION(), DATABASE()`):** `10.4.32-MariaDB`, database `sst_poultry_db`, InnoDB, `utf8mb4_unicode_ci`.
- **Pre-Migration Record Counts:** `27` tables, `5` branches (`CHAR(36)` PKs), `0` suppliers, `0` items, `5` roles (`SUPER_ADMIN`, `MD`, `BRANCH_MANAGER`, `SUPERVISOR`, `FARMER`), `24` permissions, `26` role-permissions, `6` applied migrations (`001`–`006`).
- **Safe Schema Adjustments Over Raw Draft Defaults:**
  1. `suppliers.gst_registration_type` defaults to **`'UNCONFIGURED'`** (instead of `'UNREGISTERED'`) so existing/future Stage 2 vendors are never falsely classified as unregistered.
  2. `suppliers.credit_days` & `suppliers.credit_limit` default to **`NULL`** (instead of `0`) to distinguish unconfigured terms from zero-credit COD.
  3. `items.gst_supply_type` & `items.taxability` default to **`'UNCONFIGURED'`**, and `items.is_inventory_tracked` defaults to **`NULL`** (`CHECK IS NULL OR IN (0,1)`), avoiding misclassifying exempt poultry feeds/chicks as `TAXABLE`.
  4. `financial_years` is created *before* `accounting_policy_approvals` in `007` so `fk_apa_effective_fy` resolves cleanly in one pass.
  5. MariaDB `10.4.32` rollback drops CHECK constraints using `DROP CONSTRAINT` (MySQL 8 `DROP CHECK` syntax is invalid on MariaDB 10.4).

---

## 3. Files Created
1. `database/migrations/007_company_fy_gst_coa_foundation.sql`
2. `database/rollback/007_rollback_company_fy_gst_coa_foundation.sql`
3. `database/rollback/safeRollback007.js`
4. `database/rollback/007_RECOVERY_NOTE.md`
5. `database/checks/mariadb105_compatibility_check.sql`
6. `src/models/accountingFoundationModel.js`
7. `src/services/policyGuardService.js`
8. `src/services/accountingBackfillService.js`
9. `src/services/accountingFoundationService.js`
10. `src/validators/accountingFoundationValidator.js`
11. `src/controllers/accountingFoundationController.js`
12. `src/routes/accountingFoundationRoutes.js`
13. `tests/migration007.foundation.integration.test.js`
14. `SST_MIGRATION_007_IMPLEMENTATION_REPORT.md`

---

## 4. Files Modified
1. `database/migrate.js` — wraps failing migration file errors with `Migration failed in <filename>: <message>` while preserving `schema_migrations` checksums and blocking partial commits from marking applied.
2. `src/app.js` — mounts `accountingFoundationRoutes` under `/api/v1/accounting`.

*(Zero edits to `001`–`006`, `.env`, `package.json`, `PoultryWholesale`, or `mandhiragiri-backend`.)*

---

## 5. Exact Migration Table Definitions & Alterations (`007`)
- **11 Created Tables (All `ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`, `DECIMAL(18,4)` money, zero triggers/SPs):**
  1. `company_settings` (singleton row: `FIFO_PROVISIONAL`, `INVOICE_PROVISIONAL`, remaining policies `UNCONFIGURED`/`NULL`, `opening_balances_status = 'DRAFT'`, `require_accountant_approval_for_posting = 1`).
  2. `branch_tax_profiles` (`branch_id` -> `branches(id)`).
  3. `financial_years` (`code`, `start_date_ist`, `end_date_ist`, `status`).
  4. `accounting_policy_approvals` (`policy_key`, `previous_value`, `approved_value`, approver identity/permission, `approval_reference_no`, optional `ca_signoff_name`/`ca_membership_or_firm`, optional `secondary_approved_by_user_id`, `effective_from_fy_id`, `is_current_active`, `superseded_by_approval_id`; supersession transitions emit immutable `ACCOUNTING_POLICY_SUPERSEDED` events into `security_audit_logs`).
  5. `accounting_periods` (`financial_year_id`, `period_code`, `start_date_ist`, `end_date_ist`, `status`).
  6. `tax_rates` (seeded with 7 generic system Indian tax slabs; `items.tax_rate_id` kept `NULL`).
  7. `account_groups` (seeded with 23 system Indian CoA groups).
  8. `ledgers` (seeded with 25 system control ledgers, `allow_manual_posting = 0`).
  9. `ledger_opening_balances` (`financial_year_id`, `ledger_id`, `branch_id`, `opening_debit`, `opening_credit`, `as_of_date_ist`, `source`).
  10. `voucher_types` (seeded with 10 system types, `prefix_template = NULL`).
  11. `document_sequences` (`financial_year_id`, `branch_id`, `doc_type`, `next_number`, `zero_pad`).
- **3 Existing Master Tables Extended:**
  - `branches`: `cost_centre_code` (+ `uq_branches_cost_centre`).
  - `suppliers`: `gstin`, `pan`, `gst_registration_type` (`UNCONFIGURED`), `state_code`, `payable_ledger_id` (`NULL`), `credit_days` (`NULL`), `credit_limit` (`NULL`).
  - `items`: `hsn_sac_code`, `tax_rate_id` (`NULL`), `gst_supply_type` (`UNCONFIGURED`), `taxability` (`UNCONFIGURED`), `is_inventory_tracked` (`NULL`), `inventory_ledger_id` (`NULL`), `expense_cogs_ledger_id` (`NULL`).
- **Seeded Permissions (`14` keys added via `INSERT IGNORE`):** `accounting.settings.view/manage`, `accounting.policies.view/approve`, `accounting.fy.view/manage`, `accounting.periods.view/manage`, `accounting.coa.view/manage`, `accounting.tax.view/manage`, `accounting.opening_balances.view/manage`.

---

## 6. Foreign Keys, Indexes, Generated Columns and CHECK Constraints
- **Foreign Keys (all `ON DELETE RESTRICT`):** Verified against `branches(id)`, `users(id)`, `financial_years(id)`, `account_groups(id)`, `ledgers(id)`, `tax_rates(id)`.
- **VIRTUAL Generated Columns & Uniqueness:**
  - `accounting_policy_approvals.active_policy_lock` -> `UNIQUE (active_policy_lock)`
  - `ledger_opening_balances.scope_branch_key` (`COALESCE(branch_id,'ORG')`) -> `UNIQUE (financial_year_id, ledger_id, scope_branch_key)`
  - `document_sequences.scope_branch_key` (`COALESCE(branch_id,'ORG')`) -> `UNIQUE (financial_year_id, scope_branch_key, doc_type)`
  - `ledgers.active_party_lock` (`CONCAT(party_type,':',party_id,':',COALESCE(branch_id,'ORG'))` when `ACTIVE`) -> `UNIQUE (active_party_lock)`
- **CHECK Constraints (Tested & Proven Rejected by MariaDB 10.4.32 `errno 4025`):**
  - `chk_cs_singleton`, `chk_cs_scale`, `chk_cs_lut_dates`
  - `chk_fy_dates` (`end_date_ist >= start_date_ist`)
  - `chk_ap_dates` (`end_date_ist >= start_date_ist`)
  - `chk_apa_active_bool`, `chk_apa_tx_bool`
  - `chk_tr_rates_nonneg` (`gst >= 0, cgst >= 0, sgst >= 0, igst >= 0, cess >= 0`)
  - `chk_lob_amounts` (`opening_debit >= 0 AND opening_credit >= 0 AND NOT (opening_debit > 0 AND opening_credit > 0)`)
  - `chk_ds_next_pos`, `chk_suppliers_credit_limit`, `chk_items_inv_tracked`

---

## 7. Backfill Results & Skipped Records
- **`sst_poultry_db` Inspection:** `0` existing suppliers and `0` existing items — **0 backfilled, 0 skipped, 0 duplicates**.
- **Disposable Upgrade DB Backfill Test (`_sst_m007_upgrade_*` with 2 seeded suppliers & 1 seeded item):**
  - **PASS** — Active supplier (`SUP_ACT`) linked deterministically when enabled; inactive supplier (`SUP_INACT`) **skipped** (`INACTIVE_SUPPLIER_NOT_AUTO_BACKFILLED`); item (`FEED_01`) **skipped** (`LEFT_UNCONFIGURED_REQUIRES_CA_TAX_AND_COA_CLASSIFICATION`); re-run created **0 duplicates** (`suppliersAlreadyConfigured: 1, suppliersBackfilled: 0`).

---

## 8. API Endpoints Implemented (`/api/v1/accounting`)
- `GET /company-settings` (`accounting.settings.view`), `PATCH /company-settings` (`accounting.settings.manage` — identity/GSTIN/PAN/LUT/booksBeginningDateIst only)
- `GET /branch-tax-profiles` (`accounting.settings.view`), `PUT /branch-tax-profiles/:branchId` (`accounting.settings.manage` + `requireBranchScope`)
- `GET /policy-approvals` (`accounting.policies.view`), `POST /policy-approvals` (`accounting.policies.approve` + mandatory `Idempotency-Key`)
- `GET /financial-years`, `POST /financial-years`, `PATCH /financial-years/:fyId` (`accounting.fy.*`)
- `GET /periods`, `POST /periods`, `PATCH /periods/:periodId` (`accounting.periods.*`)
- `GET /tax-rates`, `POST /tax-rates`, `PATCH /tax-rates/:taxRateId` (`accounting.tax.*`)
- `GET /account-groups`, `POST /account-groups`, `PATCH /account-groups/:groupId` (`accounting.coa.*`)
- `GET /ledgers`, `POST /ledgers`, `PATCH /ledgers/:ledgerId` (`accounting.coa.*` + branch scope)
- `GET /opening-balances` (`accounting.opening_balances.view`), `PUT /opening-balances` (`accounting.opening_balances.manage` + mandatory `Idempotency-Key`)

*(No `GET` endpoint requires `Idempotency-Key`; protected write commands use `executeWithIdempotency`; financial posting remains blocked by `policyGuardService` until `008+` & formal CA approvals.)*

---

## 9. Test Commands Executed
1. Disposable probe (apply `001`–`007`, rerun, rollback, reapply): **PASS**
2. `sst_poultry_db` pre/post snapshot + `runMigrations` applying `007`: **PASS**
3. Targeted Migration `007` suite (`$env:SST_LOCAL_DEV_TEST='1'; node --test --test-concurrency=1 tests/migration007.foundation.integration.test.js`): **PASS (`3 / 3`)**
4. Full backend 9-suite run (`Set-Location 'D:\keerthik\WORK'; $env:NODE_ENV='test'; $env:TRUST_PROXY_HOPS='1'; node --test --test-concurrency=1 sst-backend/tests/*.test.js`): **PASS (`42 / 42`)**
5. Separate run of `tests/clientContext.test.js` directly inside `D:\keerthik\WORK\sst-backend`: **PASS (`2 / 2`)**

*(Note: During an intermediate run of the full suite before the final clean `42/42` pass, `stage1.foundation.integration.test.js:289` hit one transient 400 caused by random phone generation collision in that existing test file; on the final consecutive full run, all 42 tests passed cleanly.)*

---

## 10. Test Totals Summary

| Category | Executed | Status | Passed | Failed | Skipped |
|---|---|---|---|---|---|
| Migration `007` Integration Suite (`migration007.foundation.integration.test.js`) | Yes | **PASS** | `3` | `0` | `0` |
| Full Backend Suite (`sst-backend/tests/*.test.js`, all 9 suites) | Yes | **PASS** | `42` | `0` | `0` |
| Hostinger MariaDB `10.5` Runtime Execution | No | **NOT RUN** *(script prepared)* | `0` | `0` | `0` |

---

## 11. Local MariaDB Version & Results
- **Version:** `10.4.32-MariaDB` (`sst_poultry_db`, `38` tables cleanly present).
- **Results:** **PASS** across fresh migration, Stage 2 upgrade, generated columns, CHECK constraints (`errno 4025`), data preservation (`5` branches preserved identically), policy guard blocks (`409`), backfill safety, API RBAC/scope/idempotency tests, and disposable rollback.

---

## 12. MariaDB `10.5` Compatibility Status
- **Status:** **NOT RUN** *(Production Hostinger MariaDB `10.5` environment was intentionally NOT touched and no remote `10.5` disposable server was configured locally).*
- **Compatibility Check Script Prepared:** [mariadb105_compatibility_check.sql](file:///D:/keerthik/WORK/sst-backend/database/checks/mariadb105_compatibility_check.sql) (covers `VIRTUAL` generated columns, `CHECK` enforcement `errno 4025`, index length, charset, and `ALTER TABLE` privileges).
- **Unverified on Live `10.5`:** Live execution of `007_company_fy_gst_coa_foundation.sql` DDL, `ALTER TABLE` privileges of `u571023396_sst_poultry`, and `VIRTUAL` / `CHECK` runtime behavior on Hostinger `10.5`.

---

## 13. Rollback Test Results
- **`safeRollbackMigration007` on disposable DB with existing FY / mapped supplier AP:** **PASS** (correctly **BLOCKED / refused** with `Refusing Migration 007 rollback: dependent business records exist`).
- **`007_rollback_company_fy_gst_coa_foundation.sql` on disposable DB after migration `007`:** **PASS** (dropped added FKs/columns on `branches`/`suppliers`/`items`, dropped all `11` new tables, removed `14` `007` permissions, removed `007` row from `schema_migrations`, preserved `001`–`006` intact; re-apply succeeded cleanly).
- **Recovery documentation:** `database/rollback/007_RECOVERY_NOTE.md` created.

---

## 14. Existing Migration Checksum Verification (`schema_migrations`)

| Migration File | Status | SHA-256 Checksum (`sst_poultry_db`) |
|---|---|---|
| `001_auth_rbac_foundation.sql` | **PASS** (Unchanged) | `bae67e965862bef14639e1171075357b4a9d9a964726e4c11ccfce15571fb830` |
| `002_auth_refresh_grace.sql` | **PASS** (Unchanged) | `d8c04e62a5e989118912ecf285d75479bdf18e01234df9aa6708fed9f32669b7` |
| `003_users_unique_phone.sql` | **PASS** (Unchanged) | `f9cbc1274b6f609dbab6ef56846816e487ecf946cc6152cb9e7af6ddfee2a9eb` |
| `004_auth_session_account_type.sql` | **PASS** (Unchanged) | `3c99b7e5627c0ad8869ec5eb6381b73fa0919148c13dd26abae99f40f909c708` |
| `005_stage1_foundation_masters.sql` | **PASS** (Unchanged) | `6c9314e26871c89000113947ed5142af838f6d19fb24ca562a01bef313d980df` |
| `006_stage2_catalogue_masters.sql` | **PASS** (Unchanged) | `2b776caf912683b9007d76aada6af7123afe392aef40140d8452a0b768d63c4a` |
| `007_company_fy_gst_coa_foundation.sql` | **PASS** (Applied) | `e4c2cbb4638bb3b88fe42179071579fb137120ba369c3c7c48caac446c53cef6` |

---

## 15. Remaining Blockers
- **BLOCKED (Production / CA Governance):**
  - `PROV-01` (`FIFO_PROVISIONAL`), `PROV-02` (`INVOICE_PROVISIONAL`), `ACCT-01`..`ACCT-12`, and `CLNT-01`..`CLNT-05` remain unapproved; `opening_balances_status = 'DRAFT'` (`0` rows in `accounting_policy_approvals`, `0` rows in `financial_years`).
  - Migration `008`+ **NOT APPROVED / NOT STARTED** (double-entry voucher, inventory, purchasing, and `ACCOUNTANT` role migrations await explicit next-step authorization).
  - Hostinger MariaDB `10.5` live validation (`NOT RUN` — production untouched).

---

## 16. Git Status Before and After (`D:\keerthik\WORK\sst-backend`)
- **Before:** `?? postman/` (clean of any other modifications).
- **After:**
  - Modified: `database/migrate.js`, `src/app.js`
  - Untracked: `SST_MIGRATION_007_IMPLEMENTATION_REPORT.md`, `database/checks/`, `database/migrations/007_company_fy_gst_coa_foundation.sql`, `database/rollback/`, `postman/`, `src/controllers/accountingFoundationController.js`, `src/models/accountingFoundationModel.js`, `src/routes/accountingFoundationRoutes.js`, `src/services/accountingBackfillService.js`, `src/services/accountingFoundationService.js`, `src/services/policyGuardService.js`, `src/validators/accountingFoundationValidator.js`, `tests/migration007.foundation.integration.test.js`
- **`PoultryWholesale`:** Pre-existing untouched changes only (zero Migration `007` changes made). No commits or pushes performed.

---

## 17. Production Safety Confirmation
- Confirmed **zero changes were made to production**, Hostinger database `u571023396_sst_poultry_db`, `.env` credentials, Mandhiragiri backend/DB, or Android screens, and **no migrations beyond `007` (`008`–`011`) were created or executed**.
