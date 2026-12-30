# SST Poultry Farm Management System — Migration 007 Batch 3C Independent Security & Integrity Audit

**Audit Date:** 30 December 2026  
**Audited Project:** `D:\keerthik\WORK\sst-backend` *(Strictly READ-ONLY audit; zero source, test, migration, `.env`, Android, or database modifications performed)*  
**Audited Artifacts & Code:**
- [SST_MIGRATION_007_REMEDIATION_BATCH_3C_REPORT.md](file:///D:/keerthik/WORK/sst-backend/SST_MIGRATION_007_REMEDIATION_BATCH_3C_REPORT.md)
- [src/services/accountingFoundationService.js](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js)
- [src/models/accountingFoundationModel.js](file:///D:/keerthik/WORK/sst-backend/src/models/accountingFoundationModel.js)
- [src/validators/accountingFoundationValidator.js](file:///D:/keerthik/WORK/sst-backend/src/validators/accountingFoundationValidator.js)
- [src/routes/accountingFoundationRoutes.js](file:///D:/keerthik/WORK/sst-backend/src/routes/accountingFoundationRoutes.js)
- [src/middleware/authMiddleware.js](file:///D:/keerthik/WORK/sst-backend/src/middleware/authMiddleware.js)
- [src/config/database.js](file:///D:/keerthik/WORK/sst-backend/src/config/database.js)
- [src/services/apiIdempotencyService.js](file:///D:/keerthik/WORK/sst-backend/src/services/apiIdempotencyService.js)
- [database/migrations/007_company_fy_gst_coa_foundation.sql](file:///D:/keerthik/WORK/sst-backend/database/migrations/007_company_fy_gst_coa_foundation.sql)
- [tests/migration007.remediation.batch3c.integration.test.js](file:///D:/keerthik/WORK/sst-backend/tests/migration007.remediation.batch3c.integration.test.js)

---

## Executive Summary & Separate Verdicts

| Audit Area | Verdict | Key Summary |
|---|---|---|
| 1. Tax rate lifecycle | **NEEDS CORRECTION** | Immutable-field guard checks `'cessRatePct'` instead of validator/schema field `'cessPct'`; conditional `voucher_lines` check omits `SHOW COLUMNS` guard; effective-dated tax rates unsupported in `007` schema. |
| 2. Account group lifecycle | **FAIL** | `updateAccountGroup` allows reactivating an `INACTIVE` child under an `INACTIVE` parent; `createAccountGroup` & `createLedger` read `account_groups` without `FOR UPDATE`, allowing concurrent deactivation to leave `ACTIVE` child groups/ledgers under an `INACTIVE` group. |
| 3. Branch tax profile integrity | **PASS** | Param UUID validation precedes `requireBranchScope`; version enforcement (`422`/`409`), `affectedRows === 1`, concurrent first-create handling, GST/non-clearing rules, and atomic rollback hold. |
| 4. Accounting period integrity | **PASS (with minor notes)** | Canonical lock order (`company_settings` -> `financial_years` -> `accounting_periods ORDER BY id ASC`) eliminates reverse-lock deadlocks; `UTC_TIMESTAMP(3)`, bounds, overlap, and closed guards hold; conditional `vouchers` guard is no-op under `007` and lacks `SHOW COLUMNS` verification. |
| 5. Schema compatibility | **PASS (MariaDB 10.4.32)** | All `007` tables/columns match live local MariaDB `10.4.32-MariaDB`; future tables (`vouchers`, `voucher_lines`) are absent and gated behind `SHOW TABLES LIKE`; **MariaDB 10.5 compatibility remains NOT RUN**. |
| 6. Test coverage | **NEEDS SUPPLEMENTAL TESTS** | Full backend suite passed `61/61` (`18` suites), but Batch 3C tests omit `cessPct`/`effectiveFrom`, inactive tax-rate historical listing, `Account Group` / `Accounting Period` rollback checks, concurrent `updateAccountGroup` vs `createLedger`/`createAccountGroup`, `PERIOD_OVERLAP_CONFLICT`, and same-value `affectedRows === 1` checks. |
| 7. Migration / database safety | **PASS** | Migrations `001`–`007` unchanged; `7/7` stored SHA-256 checksums match; `0` leftover `_sst_*` DBs; baseline `sst_poultry_db` counts preserved; Hostinger/production untouched. |

### **Final Overall Verdict**
`FAIL — BATCH 3C REQUIRES CORRECTION`

Batch 3C significantly improves concurrency safety and validation across all four target operations, and `upsertBranchTaxProfile` and `updateAccountingPeriod` satisfy their core invariants. However, independent inspection identified concrete defects in the account-group concurrency/reactivation lifecycle (`createAccountGroup`, `createLedger`, `updateAccountGroup`), a field-name mismatch in `updateTaxRate` (`cessRatePct` vs `cessPct`), fragile conditional future-table queries lacking column checks, and verified test-coverage gaps.

---

## 1. Tax Rate Lifecycle Audit (`NEEDS CORRECTION`)

**Inspected Paths:** `listTaxRates` ([accountingFoundationService.js:1009-1018](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L1009-L1018)), `createTaxRate` (`lines 1020-1075`), `updateTaxRate` (`lines 1077-1153`), `listTaxRatesPaginated` ([accountingFoundationModel.js:730-750](file:///D:/keerthik/WORK/sst-backend/src/models/accountingFoundationModel.js#L730-L750)), `getTaxRateById` (`lines 438-442`), `createTaxRateRules`/`updateTaxRateRules` ([accountingFoundationValidator.js:199-227](file:///D:/keerthik/WORK/sst-backend/src/validators/accountingFoundationValidator.js#L199-L227)), `tax_rates` DDL ([007_company_fy_gst_coa_foundation.sql:147-171](file:///D:/keerthik/WORK/sst-backend/database/migrations/007_company_fy_gst_coa_foundation.sql#L147-L171)).

### Verified Controls
- `updateTaxRate` locks the target row via `accountingFoundationModel.getTaxRateById(conn, taxRateId, true)` (`SELECT ... FOR UPDATE`), enforces optimistic `version` equality and `updateRes.affectedRows === 1`, blocks system tax rates (`is_system = 1`) with `403`, and blocks deactivation (`ACTIVE -> INACTIVE`) when referenced by `ACTIVE` `items` (`SELECT id FROM items WHERE tax_rate_id = ? AND status = 'ACTIVE' LIMIT 1 FOR UPDATE;` -> `409` `TAX_RATE_IN_USE_ITEMS`).
- Deactivation is soft (`status = 'INACTIVE'`); `fk_items_tax_rate` uses `ON UPDATE RESTRICT ON DELETE RESTRICT`, and `listTaxRatesPaginated` returns both `ACTIVE` and `INACTIVE` tax rates when `status` filter is omitted, preserving historical reporting access.

### Findings & Documented Limitations
1. **[Medium] Field-name mismatch bypasses `cessPct` immutability guard (`updateTaxRate`)**
   - **Location:** [accountingFoundationService.js:1081-1088](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L1081-L1088) vs [accountingFoundationValidator.js:211](file:///D:/keerthik/WORK/sst-backend/src/validators/accountingFoundationValidator.js#L211) & [accountingFoundationModel.js:122](file:///D:/keerthik/WORK/sst-backend/src/models/accountingFoundationModel.js#L122).
   - **Evidence:** `immutableTaxFields` lists `'cessRatePct'`, whereas `createTaxRateRules`, `createTaxRate`, `tax_rates.cess_pct`, and `mapTaxRate` use **`cessPct`**. Sending `{ version: 1, cessPct: '2.0000' }` to `PATCH /api/v1/accounting/tax-rates/:taxRateId` passes `updateTaxRateRules` (`body` allows unknown fields unless stripped/checked), bypasses `TAX_RATE_IMMUTABLE_FIELDS`, and returns `200` (mutating `version` and `updated_at_utc` without changing `cess_pct` and without rejecting an invalid percentage-change attempt with `422`).
2. **[Medium] Conditional `voucher_lines` reference check omits column verification & other transaction tables**
   - **Location:** [accountingFoundationService.js:1116-1126](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L1116-L1126).
   - **Evidence:** `updateTaxRate` executes `SHOW TABLES LIKE 'voucher_lines';` and immediately queries `SELECT id FROM voucher_lines WHERE tax_rate_id = ? LIMIT 1 FOR UPDATE;`. Unlike `detectFinancialYearActivity` ([accountingFoundationModel.js:331-340](file:///D:/keerthik/WORK/sst-backend/src/models/accountingFoundationModel.js#L331-L340)), it does not verify `SHOW COLUMNS FROM voucher_lines LIKE 'tax_rate_id'`, nor does it check other potential GST line tables (`purchase_invoice_lines`, `grn_lines`, `sales_invoice_lines`). Under Migration `007`, `voucher_lines` does not exist so the block is a safe no-op; if a future migration defines `voucher_lines` with another FK column name, deactivation will throw `ER_BAD_FIELD_ERROR` (`500`/`400`) instead of `409`.
3. **[Schema Limitation — Unresolved] Effective-dated tax rate schedules unsupported in Migration `007`**
   - **Location:** [007_company_fy_gst_coa_foundation.sql:147-171](file:///D:/keerthik/WORK/sst-backend/database/migrations/007_company_fy_gst_coa_foundation.sql#L147-L171).
   - **Evidence:** `tax_rates` has no `effective_from` or `effective_to` columns and enforces `UNIQUE KEY uq_tax_rates_code (code)`. `POST /api/v1/accounting/tax-rates` cannot create effective-dated versions of the same tax classification or detect overlapping date ranges across `(supply_type, taxability, hsn_sac_default)`. Until Migration `008+` / CA sign-off introduces effective dating, future rate changes must be entered under a distinct `code`. (No stage 2 `items` route writes `items.tax_rate_id` concurrently in `007`.)

---

## 2. Account Group Lifecycle Audit (`FAIL`)

**Inspected Paths:** `listAccountGroups` ([accountingFoundationService.js:1155-1163](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L1155-L1163)), `createAccountGroup` (`lines 1165-1203`), `updateAccountGroup` (`lines 1205-1275`), `createLedger` (`lines 1397-1467`), `assertLedgerCanDeactivate` & `updateLedger` (`lines 1469-1567`), `getAccountGroupById` ([accountingFoundationModel.js:461-470](file:///D:/keerthik/WORK/sst-backend/src/models/accountingFoundationModel.js#L461-L470)), `account_groups` & `ledgers` DDL ([007_company_fy_gst_coa_foundation.sql:173-259](file:///D:/keerthik/WORK/sst-backend/database/migrations/007_company_fy_gst_coa_foundation.sql#L173-L259)).

### Verified Controls
- `updateAccountGroup` acquires `FOR UPDATE` on the target `account_groups` row, enforces optimistic `version` and `updateRes.affectedRows === 1`, protects system groups (`is_system = 1` -> `403`), and rejects `code`, `parentId`, `primaryNature`, `normalBalance`, and `affectsGrossProfit` edits (`422` `ACCOUNT_GROUP_IMMUTABLE_FIELDS`), while permitting `name` and `status` administration.
- Deactivation (`ACTIVE -> INACTIVE`) blocks when `ACTIVE` child `account_groups` exist (`409` `ACCOUNT_GROUP_IN_USE_CHILDREN`), when `ACTIVE` `ledgers` exist (`409` `ACCOUNT_GROUP_IN_USE_LEDGERS`), or when any ledger in the group has `ledger_opening_balances` (`409` `ACCOUNT_GROUP_IN_USE_OPENING_BALANCES`). System/FK `RESTRICT` ensures inactive groups/ledgers remain intact for historical references.

### Findings
1. **[High] Concurrent `updateAccountGroup` deactivation vs `createLedger` / `createAccountGroup` can orphan active hierarchy under an `INACTIVE` group**
   - **Location:** `createAccountGroup` ([accountingFoundationService.js:1174](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L1174)) and `createLedger` ([accountingFoundationService.js:1402](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L1402)).
   - **Evidence:** Both `createAccountGroup` (`getAccountGroupById(conn, req.body.parentId)`) and `createLedger` (`getAccountGroupById(conn, req.body.groupId)`) read the parent/target `account_groups` row **without `forUpdate = true`** (no `FOR UPDATE` lock). Under InnoDB `REPEATABLE READ`:
     1. Transaction A (`POST /ledgers` or `POST /account-groups`) performs a non-locking snapshot `SELECT` on `account_groups`, observing `status = 'ACTIVE'`.
     2. Transaction B (`PATCH /account-groups/:groupId` with `status: 'INACTIVE'`) locks the `account_groups` row `FOR UPDATE`, finds no `ACTIVE` children/ledgers/opening balances yet, updates `status = 'INACTIVE'`, and commits.
     3. Transaction A inserts an `ACTIVE` ledger or child group referencing that now-`INACTIVE` group (`fk_ledgers_group` / `fk_ag_parent` only require the row to exist, not `status = 'ACTIVE'`) and commits.
2. **[Medium] Reactivating an `INACTIVE` child account group does not check whether `parentId` is `ACTIVE`**
   - **Location:** [accountingFoundationService.js:1218-1255](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L1218-L1255).
   - **Evidence:** When `current.status === 'INACTIVE'` and `req.body.status === 'ACTIVE'`, `updateAccountGroup` never checks `current.parentId`. If Child B was deactivated, Parent A was then deactivated (allowed because B was `INACTIVE`), and Child B is subsequently reactivated, Child B becomes `ACTIVE` under an `INACTIVE` parent — contradicting the hierarchy rule enforced in `createAccountGroup` (`line 1175`).
3. **[Low] Conditional historical `voucher_lines` reference check absent on inactive-ledger group deactivation**
   - **Evidence:** If an `INACTIVE` ledger in a custom group were ever linked to future `voucher_lines`, `updateAccountGroup` would allow deactivating the parent group while the FK (`ON DELETE RESTRICT`) still preserves the parent row for historical reporting (`assertLedgerCanDeactivate` already guards `voucher_lines` on active->inactive ledger transition). Documented for awareness when Migration `008+` adds `vouchers`/`voucher_lines`.

---

## 3. Branch Tax Profile Integrity Audit (`PASS`)

**Inspected Paths:** `PUT /branch-tax-profiles/:branchId` route ([accountingFoundationRoutes.js:34-42](file:///D:/keerthik/WORK/sst-backend/src/routes/accountingFoundationRoutes.js#L34-L42)), `requireBranchScope` ([authMiddleware.js:126-156](file:///D:/keerthik/WORK/sst-backend/src/middleware/authMiddleware.js#L126-L156)), `branchTaxProfileParamRules` & `upsertBranchTaxProfileRules` ([accountingFoundationValidator.js:58-76](file:///D:/keerthik/WORK/sst-backend/src/validators/accountingFoundationValidator.js#L58-L76)), `upsertBranchTaxProfile` ([accountingFoundationService.js:318-442](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L318-L442)).

### Verified Controls
- **Authz before sensitive data:** Middleware runs `guard` (`authenticate`) -> `requirePermission('accounting.settings.manage')` -> `branchTaxProfileParamRules` (`422` on malformed UUID) -> `requireBranchScope('branchId')` (`403` cross-branch / non-branch-or-org user; `404` nonexistent/inactive branch for `ORGANIZATION` scope) -> `upsertBranchTaxProfileRules` -> service `assertBranchWritableByActor(conn, actor, branchId)`. Unauthorized callers receive `403` before `branch_tax_profiles` rows are read.
- **Version & MariaDB `affectedRows`:** Updates to existing profiles fail with `422` (`BRANCH_TAX_PROFILE_VERSION_REQUIRED`) if `version` is omitted and `409` (`BRANCH_TAX_PROFILE_VERSION_CONFLICT`) on mismatch. Because the `UPDATE` always increments `version = version + 1`, `updateRes.affectedRows` in `mysql2/promise` + MariaDB equals `1` on match even if payload fields match existing values, and `0` on concurrent version loss (`line 416`).
- **Concurrent initial insert:** `SELECT ... WHERE branch_id = ? LIMIT 1 FOR UPDATE` plus `ER_DUP_ENTRY` handling (`409` `BRANCH_TAX_PROFILE_CONCURRENT_CREATE`) and missing-version rejection (`422`) when winner commits first guarantee at most one `branch_tax_profiles` row per `branch_id` under `uq_btp_branch`. *(Minor contract note: if two concurrent initial requests both supply `version: 1`, the second request sees `current.version === 1` after the first commits and performs a valid v1->v2 update; callers omit `version` on initial creation.)*
- **GSTIN/state/registration & rollback:** Rejects clearing non-null `gstin` (`409`), clearing non-null `stateCode` (`409`), reverting configured `gstRegistrationType` to `UNCONFIGURED` (`409`), switching between configured registration types (`409` pending GST policy), `UNREGISTERED`/`UNCONFIGURED` holding a GSTIN (`422`), GSTIN without `stateCode` (`422`), and GSTIN 2-digit prefix vs `stateCode` mismatch (`422`). Executed inside `executeWithIdempotency`, which rolls back cleanly on any `ApiError` or DB failure.

---

## 4. Accounting Period Integrity Audit (`PASS (with minor notes)`)

**Inspected Paths:** `approvePolicy` ([accountingFoundationService.js:477-513](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L477-L513)), `createFinancialYear` (`lines 586-630`), `updateFinancialYear` (`lines 632-739`), `createAccountingPeriod` (`lines 750-797`), `updateAccountingPeriod` (`lines 799-900` + `961-1000`), `detectFinancialYearActivity` ([accountingFoundationModel.js:304-349](file:///D:/keerthik/WORK/sst-backend/src/models/accountingFoundationModel.js#L304-L349)), `database.js` & `apiIdempotencyService.js`.

### Verified Controls
- **Consistent lock ordering across FY & period flows:**
  - `createFinancialYear`: `company_settings -> financial_years`
  - `updateFinancialYear`: `company_settings -> financial_years -> accounting_periods -> ledger_opening_balances -> accounting_policy_approvals`
  - `createAccountingPeriod`: `financial_years -> accounting_periods`
  - `updateAccountingPeriod`: pre-reads unlocked `initial` to resolve `financialYearId`, then locks `financial_years` (`FOR UPDATE`), then locks `accounting_periods WHERE financial_year_id = ? ORDER BY id ASC FOR UPDATE`.
  - Because every FY/period mutating path acquires `financial_years` `FOR UPDATE` **before** `accounting_periods`, concurrent `updateFinancialYear`, `createAccountingPeriod`, and `updateAccountingPeriod` serialize on the parent FY row and cannot deadlock by lock inversion.
- **Immutability, bounds, overlap & timestamps:** `updateAccountingPeriod` blocks edits to `startDateIst`, `endDateIst`, `periodCode`, and `financialYearId` (`422` `PERIOD_IDENTITY_IMMUTABLE`), enforces FY bounds (`409` `PERIOD_OUTSIDE_FY_BOUNDS`) and sibling non-overlap (`409` `PERIOD_OVERLAP_CONFLICT`) under the locked FY & periods snapshot, blocks changes inside `CLOSED` FYs (`409` `FY_CLOSED_IMMUTABLE`), blocks reopening `CLOSED` periods (`409` `PERIOD_CLOSED_IMMUTABLE`), uses SQL `UTC_TIMESTAMP(3)` for `locked_at_utc` and `updated_at_utc` on UTC `+00:00` sessions (compatible with `DATETIME(3)`), and checks `updateRes.affectedRows === 1`.
- **Rollback, release & retry policy:** `executeWithIdempotency` and `runInTransaction` roll back on error, release connections in `finally`, and map `ER_LOCK_WAIT_TIMEOUT` / `ER_LOCK_DEADLOCK` to HTTP `409 Conflict` (`Concurrent transaction lock conflict. Please retry.`) without inventing an automatic backend retry loop.

### Minor Notes / Future Coupling Risk
- **[Medium — Future Schema Risk] Conditional `vouchers` query assumes column layout without `SHOW COLUMNS` guard**
  - **Location:** [accountingFoundationService.js:972-984](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L972-L984).
  - **Evidence:** On `SOFT_LOCKED -> OPEN`, `updateAccountingPeriod` checks `SHOW TABLES LIKE 'vouchers';` and runs `SELECT id FROM vouchers WHERE voucher_date_ist >= ? AND voucher_date_ist <= ? AND status = 'POSTED' LIMIT 1 FOR UPDATE;`. In Migration `007`, `vouchers` is absent so the query never executes; unlike `detectFinancialYearActivity` (`SHOW COLUMNS FROM ... LIKE 'financial_year_id'`), it does not check whether `voucher_date_ist` / `status` (or `accounting_period_id`) exist before querying when Migration `008+` creates `vouchers`, and it cannot be verified against a real `vouchers` schema today.
- **[Low] `updateFinancialYear` period scan omits `ORDER BY id ASC`**
  - **Location:** [accountingFoundationService.js:673](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L673).
  - **Evidence:** `SELECT ... FROM accounting_periods WHERE financial_year_id = ? FOR UPDATE;` omits `ORDER BY id ASC`, unlike `updateAccountingPeriod:811`. Mitigated because `updateFinancialYear` already holds an exclusive `FOR UPDATE` lock on the parent `financial_years` row first.

---

## 5. Schema Compatibility Audit (`PASS — MariaDB 10.4.32 Only; 10.5 NOT RUN`)

Live verification against local XAMPP **`10.4.32-MariaDB`** (`sst_poultry_db`):

| Object | Live `10.4.32-MariaDB` Status | Compatibility Verification |
|---|---|---|
| `items` | **Present** (`006` + `007`) | Columns verified (`tax_rate_id:char(36)`, `inventory_ledger_id:char(36)`, `expense_cogs_ledger_id:char(36)`, `status:enum('ACTIVE','INACTIVE')`); matches `updateTaxRate` & `assertLedgerCanDeactivate`. |
| `voucher_lines` | **ABSENT** | Gated by `SHOW TABLES LIKE 'voucher_lines'`; safe no-op in `007`, but lacks `SHOW COLUMNS` check in `updateTaxRate` (`lines 1116-1120`) and `assertLedgerCanDeactivate` (`lines 1515-1520`). |
| `vouchers` | **ABSENT** | Gated by `SHOW TABLES LIKE 'vouchers'`; safe no-op in `007`, but `updateAccountingPeriod` (`lines 972-978`) assumes `voucher_date_ist` and `status = 'POSTED'` without `SHOW COLUMNS` verification. |
| `ledger_opening_balances` | **Present** (`007`) | Columns verified (`financial_year_id:char(36)`, `ledger_id:char(36)`, `branch_id:char(36)`, `scope_branch_key:varchar(36)`, `opening_debit:decimal(18,4)`, `opening_credit:decimal(18,4)`, `as_of_date_ist:date`); matches `updateAccountGroup` `JOIN` & `assertLedgerCanDeactivate`. |
| `account_groups` | **Present** (`007`) | Columns verified (`id`, `code`, `name`, `parent_id`, `primary_nature`, `normal_balance`, `affects_gross_profit`, `is_system`, `status`, `version`, `updated_at_utc`). |
| `ledgers` | **Present** (`007`) | Columns verified (`id`, `group_id`, `branch_id`, `code`, `name`, `ledger_role`, `party_type`, `party_id`, `status`, `active_party_lock`, `version`). |
| `financial_years` | **Present** (`007`) | Columns verified (`id`, `code`, `start_date_ist:date`, `end_date_ist:date`, `status:enum('OPEN','CLOSED')`, `version`). |
| `accounting_periods` | **Present** (`007`) | Columns verified (`id`, `financial_year_id`, `period_code`, `start_date_ist:date`, `end_date_ist:date`, `status:enum('OPEN','SOFT_LOCKED','CLOSED')`, `locked_at_utc:datetime(3)`, `locked_by_user_id:char(36)`, `version`). |
| `branch_tax_profiles` | **Present** (`007`) | Columns verified (`id`, `branch_id`, `gstin`, `state_code`, `gst_registration_type`, `legal_name`, `status`, `version`, `updated_at_utc`). |
| `tax_rates` | **Present** (`007`) | Columns verified (`id`, `code`, `name`, `hsn_sac_default`, `supply_type`, `taxability`, `gst_rate_pct`..`cess_pct`, `is_system`, `status`, `version`); **no effective-date columns exist**. |

**MariaDB 10.5 Production Compatibility:** **NOT RUN** in this read-only audit (no production or Hostinger access permitted).

---

## 6. Test Quality & Full Regression Verification (`NEEDS SUPPLEMENTAL TESTS`)

### Full Backend Test Execution (Observed Live)
- **Command:** `$env:NODE_ENV='test'; $env:TRUST_PROXY_HOPS='1'; node --test --test-concurrency=1 sst-backend/tests/*.test.js`
- **Observed Result:** `61` tests passed across `18` suites, `0` failed, `0` cancelled, `0` skipped (`45.7s`). Batch 3C tests (`4/4` across `5` sub-suites) passed inside a disposable database dropped cleanly (`post_suite_leftover_dbs=0`).

### Batch 3C Coverage Assessment & Identified Missing Tests
| Area | Tested in Batch 3C | Missing / Unverified Cases |
|---|---|---|
| Concurrent updates | Concurrent first-create & update races on `branch_tax_profiles`, concurrent updates on `tax_rates`, `account_groups`, `accounting_periods`, and concurrent `PATCH /financial-years` + `PATCH /periods`. | Concurrent `updateAccountGroup` deactivation vs `createLedger` / `createAccountGroup` (exposes the missing `FOR UPDATE` race); concurrent `updateTaxRate` deactivation vs item attachment (when item GST APIs exist). |
| Transaction rollback | Failed `tax_rates` deactivation confirms `ACTIVE v1`, unchanged DB, and same-key retry after item deactivation. Failed `branch_tax_profiles` guards leave `version === 1`. | Explicit DB-state + audit-log-absence rollback checks and same-key retry tests on failed `Account Group` and `Accounting Period` updates. |
| Cross-branch access | `branchFinTok` (`branch1Id`) -> `PUT /branch-tax-profiles/${branch2Id}` returns `403`. | `ASSIGNED_FARM` / cross-role `403` regression check explicitly on Batch 3C `PATCH /tax-rates`, `PATCH /account-groups`, `PATCH /periods` (covered on `branch-tax-profiles`/`ledgers`/`opening-balances` in Batches 1 & 3A). |
| Historical reference protection | `ACTIVE` `items` block on `tax_rates` deactivation; active child groups, active `ledgers`, and `ledger_opening_balances` block on `account_groups` deactivation. | Verification that deactivated (`INACTIVE`) `tax_rates` remain fetchable via `GET /tax-rates` alongside inactive `items` for historical reporting; verification of `updateAccountGroup` reactivation under an `INACTIVE` parent; conditional `voucher_lines` / `vouchers` tests (blocked while absent in `007`). |
| Effective-dated tax-rate lifecycle | Rejecting `gstRatePct` on `PATCH /tax-rates/:taxRateId` (`422`). | **`cessPct` rejection test** (would catch the `'cessRatePct'` bug!), `effectiveFrom`/`effectiveTo` rejection test, and `POST /tax-rates` workflow test creating a replacement code for a future rate change. |
| FY/period lock ordering & overlap races | Concurrent `PATCH /financial-years` (rename) + `PATCH /periods` (status); simulated out-of-bounds `409`. | Concurrent `PATCH /financial-years` **date-shrink** vs `PATCH /periods`, concurrent `PATCH /periods` vs `POST /periods`, and `PERIOD_OVERLAP_CONFLICT` HTTP test. |
| MariaDB `affectedRows` | Version mismatch (`409`) via concurrent race tests. | Explicit same-value update test (`{ version, name: current.name }` -> `200`, `version + 1`, proving `affectedRows === 1` without spurious conflict). |

---

## 7. Migration & Database Integrity Verification (`PASS`)

- **Uncommitted Migration / Repo Check (`git status -s`):** Migrations `001`–`006` are untouched; `007_company_fy_gst_coa_foundation.sql` matches its stored checksum; Android workspace (`D:\keerthik\WORK\PoultryWholesale`) was not modified by Batch 3C; `.env` was not altered; Hostinger/production was not accessed.
- **Stored Checksums (`sst_poultry_db.schema_migrations`) vs On-Disk Files:**
  - `001_auth_rbac_foundation.sql`: `match=true` (`bae67e965862bef14639e1171075357b4a9d9a964726e4c11ccfce15571fb830`)
  - `002_auth_refresh_grace.sql`: `match=true` (`d8c04e62a5e989118912ecf285d75479bdf18e01234df9aa6708fed9f32669b`)
  - `003_users_unique_phone.sql`: `match=true` (`f9cbc1274b6f609dbab6ef56846816e487ecf946cc6152cb9e7af6ddfee2a9eb`)
  - `004_auth_session_account_type.sql`: `match=true` (`3c99b7e5627c0ad8869ec5eb6381b73fa0919148c13dd26abae99f40f909c708`)
  - `005_stage1_foundation_masters.sql`: `match=true` (`6c9314e26871c89000113947ed5142af838f6d19fb24ca562a01bef313d980df`)
  - `006_stage2_catalogue_masters.sql`: `match=true` (`2b776caf912683b9007d76aada6af7123afe392aef40140d8452a0b768d63c4a`)
  - `007_company_fy_gst_coa_foundation.sql`: `match=true` (`e4c2cbb4638bb3b88fe42179071579fb137120ba369c3c7c48caac446c53cef6`)
- **Disposable DB Cleanup:** `0` leftover `_sst_*` databases (verified before and after full test suite run).
- **Local Baseline Row Counts (`sst_poultry_db`):** `users=13`, `account_groups=23`, `tax_rates=7`, `voucher_types=10`, `branches=5`, `farms=4`.

---

## Unresolved Issues & Required Corrections Before Closure

1. **Account Group Hierarchy & Concurrency Fix:**
   - Pass `forUpdate = true` to `getAccountGroupById(conn, ..., true)` in `createAccountGroup` ([line 1174](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L1174)) and `createLedger` ([line 1402](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L1402)), checking `group.status === 'ACTIVE'` under the row lock.
   - In `updateAccountGroup` ([lines 1218-1255](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L1218-L1255)), when reactivating (`INACTIVE -> ACTIVE`), lock and verify `current.parentId` is still `ACTIVE` (`409` if parent is `INACTIVE`).
2. **Tax Rate `cessPct` Typo Fix:**
   - Change `'cessRatePct'` to `'cessPct'` (or accept both) in `immutableTaxFields` inside `updateTaxRate` ([line 1082](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L1082)).
3. **Future-Table Conditional Guard Hardening:**
   - Add `SHOW COLUMNS` guards before querying `voucher_lines.tax_rate_id` (`updateTaxRate`), `voucher_lines.ledger_id` (`assertLedgerCanDeactivate`), and `vouchers.voucher_date_ist` / `status` (`updateAccountingPeriod`), mirroring `detectFinancialYearActivity`, and revisit alongside Migration `008+` when GST/voucher tables are introduced.
4. **Pending Client / CA Decisions (Unchanged):**
   - Effective-dated GST tax rate scheduling (`tax_rates` effective-date schema & overlap rules) and GST registration-type transition policy (`REGULAR` <-> `COMPOSITION` <-> `UNREGISTERED`) remain blocked pending formal client/CA specification and Migration `008+`.
5. **Batch 3C Regression Test Additions:**
   - Add tests for concurrent `updateAccountGroup` deactivation vs `createLedger`/`createAccountGroup`, child reactivation under an `INACTIVE` parent, `cessPct` immutability rejection (`422`), `GET /tax-rates` inactive historical visibility, `PERIOD_OVERLAP_CONFLICT`, concurrent FY date-shrink vs period update, and same-value `affectedRows === 1` updates.
