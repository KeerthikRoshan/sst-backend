# SST Poultry Farm Management System — Migration 007 Critical Remediation Batch 1 Report

**Date:** 30 December 2026  
**Project:** `D:\keerthik\WORK\sst-backend`  
**Scope:** Batch 1 Critical Fixes A, B, C, and D + Verification Closure (`stage1` test phone generator fix, complete `46/46` suite execution, independent read-only diff review, repository/DB integrity verification)  
**Final Status:** **`PASS — BATCH 1 VERIFICATION CLOSED`** *(Migration 007 still awaits remaining Batch 2 High/Medium remediations, CA/client governance sign-offs, and MariaDB 10.5 validation before authorizing Migration 008).*

---

## 1. Files Modified & Created

### Application Source Files Modified (Batch 1 Critical Fixes Only)
1. `src/models/accountingFoundationModel.js`
2. `src/validators/accountingFoundationValidator.js`
3. `src/services/accountingFoundationService.js`

### Test & Report Files Modified / Created
1. `tests/migration007.remediation.batch1.integration.test.js` *(runs strictly against an isolated disposable `_sst_m007_batch1_*` database, dropped on teardown)*
2. `tests/stage1.foundation.integration.test.js` *(test-only correction: deterministic valid 10-digit unique mobile-number helper replacing random 11-digit overflow)*
3. `SST_MIGRATION_007_REMEDIATION_BATCH_1_REPORT.md`

*(Migrations `001`–`007`, `schema_migrations`, `.env`, `PoultryWholesale`, `mandhiragiri-backend`, production/Hostinger, and remaining high/medium-priority findings were not modified.)*

---

## 2. Exact Functions Changed & Stage 1 Test Correction

### Production Accounting Functions (Batch 1)
- **`src/models/accountingFoundationModel.js`:**
  - Added `detectAccountingActivity(db)`, `detectFinancialYearActivity(db, financialYearId, forUpdate = false)`, and `listFinancialYearsWithActivity(db)`.
  - Updated `hasPostedOrActiveTransactions(db)` to delegate to `detectAccountingActivity(db)`.
  - Updated `getLedgerById(db, id, forUpdate = false)` to support `FOR UPDATE` row locking.
  - Updated `listOpeningBalances(db, filters)` so `BRANCH`-scoped `allowedBranchIds` filters strictly to `lob.branch_id IN (...)` (never returning `branch_id IS NULL` org-wide rows).
- **`src/validators/accountingFoundationValidator.js`:**
  - Updated `upsertOpeningBalanceRules` to validate optional positive integer `version` (`isInt({ min: 1 })`).
- **`src/services/accountingFoundationService.js`:**
  - Added `assertOrgOrBranchReadScope(actor, requestedBranchId)` and updated `assertBranchWritableByActor(conn, actor, branchId)`.
  - Updated `listBranchTaxProfiles`, `listLedgers`, and `listOpeningBalances` to enforce `assertOrgOrBranchReadScope`.
  - Updated `approvePolicy`, `createFinancialYear`, and `updateFinancialYear`.
  - Added `assertLedgerEligibleForOpeningBalance(ledger)` and updated `upsertOpeningBalanceDraft`.

### Stage 1 Test-Only Generator Correction (`tests/stage1.foundation.integration.test.js`)
- **Defect Found:** Lines `107` and `250–252` generated random numbers using `9200000000 + Math.floor(Math.random() * 899999999)` and `9300000000 + Math.floor(Math.random() * 899999999)`, which exceeded 10 digits (`10000000000`–`10199999998`) roughly 11–22% of the time and were correctly rejected with HTTP `400` by `normalizeMobileNumber`.
- **Correction:** Replaced the random math with deterministic slot-prefixed `nextTestPhone(slot)` (`9${slot}1${runSeed7}` derived from `Date.now()` + `process.pid` with `assert.match(num, /^\d{10}$/)`) for slots `0..3` (`adminPhone`, `mgrPhone`, `supPhone`, `farmerPhone`). Production validation (`src/utils/mobileNumber.js` and staff creation APIs) was left untouched.

---

## 3. Batch 1 Fixes Summary

1. **Fix A — Structural Accounting Policy Approval Bypass:** `detectAccountingActivity` now includes `SOFT_LOCKED`/`CLOSED` periods, `CLOSED` FYs, `ledger_opening_balances`, `LOCKED_BALANCED` opening-balance status, and future operational tables (`vouchers`, `goods_receipt_notes`, `inventory_cost_layers`). Once accounting activity exists, structural changes (`ACCT-01`, `ACCT-02`, `ACCT-04`, `ACCT-07`, `ACCT-09`, `ACCT-10`) fail closed (`409`) without a valid, `OPEN`, non-active, non-retroactive `effectiveFromFyId`, even if `!priorActive` or `priorActive.effective_from_fy_id` is `NULL`. Provisional/unapproved policies remain blocked (`409`), optional CA/secondary metadata was preserved without inventing new governance rules, and supersession history + `ACCOUNTING_POLICY_SUPERSEDED` audit logging remain intact.
2. **Fix B — Financial-Year Date Update Integrity:** `updateFinancialYear` executes inside one transaction acquiring `FOR UPDATE` locks in canonical hierarchy order (`company_settings` → `financial_years` → `accounting_periods` → `ledger_opening_balances` → `accounting_policy_approvals`), blocking `CLOSED` FY edits, `LOCKED_BALANCED` date edits, edits when non-`OPEN` periods or policy approvals exist, or date changes that orphan child `accounting_periods` or `ledger_opening_balances.as_of_date_ist` (`409` with explicit `errors.code`), while preserving `FOR UPDATE` overlap checks and `affectedRows === 1` optimistic version locking.
3. **Fix C — Opening-Balance Optimistic Concurrency & Validation:** `upsertOpeningBalanceDraft` locks the target ledger `FOR UPDATE`, rejects `is_system = 1` ledgers, control roles (`INELIGIBLE_OPENING_BALANCE_ROLES`), `INCOME`/`EXPENSE` P&L ledgers, and disabled-manual non-party ledgers (`422`), validates `asOfDateIst` within `[fy.startDateIst, fy.endDateIst]` (`422`), requires `version` on updates (`422`), rejects stale `version` (`409` with `WHERE id = ? AND version = ?`), maps concurrent initial-insert `ER_DUP_ENTRY` races to `409`, and preserves exact `DECIMAL(18,4)` string handling and idempotency.
4. **Fix D — Branch Scope Enforcement:** `assertOrgOrBranchReadScope` and `assertBranchWritableByActor` enforce `isWildcardAdmin || scopeMode === 'ORGANIZATION'` for org-wide access and strictly `scopeMode === 'BRANCH'` for `assignedBranchIds`, rejecting `ASSIGNED_FARM` with `403` across branch tax profiles, ledgers, and opening balances. `listOpeningBalances` restricts `BRANCH` users strictly to `lob.branch_id IN (...)`. Non-accounting farm workflows and `FARMER`/`SUPERVISOR` permissions (`0` `accounting.*` grants) remain unaffected.

---

## 4. Complete Backend Test Results

### Command 1 — Stage 1 Standalone Verification
```powershell
$env:NODE_ENV='test'; $env:TRUST_PROXY_HOPS='1'; node --test D:\keerthik\WORK\sst-backend\tests\stage1.foundation.integration.test.js
```
- **Result:** **`PASS` (`1 / 1`, Failed: `0`, Skipped: `0`)**

### Command 2 — Complete 10-Suite Backend Test Suite
```powershell
$env:NODE_ENV='test'; $env:TRUST_PROXY_HOPS='1'; node --test --test-concurrency=1 sst-backend/tests/*.test.js
```
*(Executed from `D:\keerthik\WORK` against local XAMPP MariaDB `10.4.32` without loading Hostinger `.env`; Batch 1 integration suite targets isolated disposable DB `_sst_m007_batch1_*`.)*
- **Totals:** **`46` tests, `46` passed, `0` failed, `0` skipped (`10 / 10` suites `PASS`)**
  - `auth.integration.test.js`: **`PASS` (`13 / 13`)**
  - `clientContext.test.js`: **`PASS` (`2 / 2`)**
  - `database.integration.test.js`: **`PASS` (`5 / 5`)**
  - `decimal.test.js`: **`PASS` (`4 / 4`)**
  - `idempotency.integration.test.js`: **`PASS` (`8 / 8`)**
  - `istDate.test.js`: **`PASS` (`5 / 5`)**
  - `migration007.foundation.integration.test.js`: **`PASS` (`3 / 3`)**
  - `migration007.remediation.batch1.integration.test.js`: **`PASS` (`4 / 4`)**
  - `stage1.foundation.integration.test.js`: **`PASS` (`1 / 1`)**
  - `stage2.catalogue.integration.test.js`: **`PASS` (`1 / 1`)**

### Hostinger MariaDB `10.5` Runtime Validation
- **Status:** **`NOT RUN`** *(production/Hostinger intentionally untouched per restrictions).*

---

## 5. Independent Read-Only Diff Review Findings (Fixes A–D)

Inspected the exact current implementations of `accountingFoundationModel.js`, `accountingFoundationValidator.js`, `accountingFoundationService.js`, and `migration007.remediation.batch1.integration.test.js`:

1. **Structural policy fail-closed checks:** Confirmed `approvePolicy` rejects missing `effectiveFromFyId`, active/closed target FYs, and retroactive FYs (`409`) whenever accounting activity exists, even when `!priorActive` or `priorActive.effective_from_fy_id === null`.
2. **Governance restraint:** Confirmed `caSignoffName`, `caMembershipOrFirm`, and `secondaryApprovedByUserId` remain optional metadata fields with zero invented CA or dual-approver mandates; provisional/unapproved policies continue to return `409` from `assertPoliciesReady`.
3. **FY update & opening-balance integrity:** Confirmed `updateFinancialYear` prevents shrinking/moving FY bounds past child `accounting_periods` or `ledger_opening_balances` (`409`) and blocks edits once `LOCKED_BALANCED`, closed, or locked-period states exist. Confirmed `upsertOpeningBalanceDraft` requires `version` on update (`422` missing, `409` stale) and blocks system/control/P&L ledgers (`422`) and out-of-FY dates (`422`).
4. **Branch vs `ASSIGNED_FARM` vs `ORGANIZATION` isolation:** Confirmed `ASSIGNED_FARM` users are blocked (`403`) across branch tax profiles, ledgers, and opening balances even if a test role grants `accounting.*` permissions, while `ORGANIZATION`/`SUPER_ADMIN` and `BRANCH` access scopes work consistently.
5. **Remaining minor observations noted without modifying code:**
   - Under InnoDB `REPEATABLE READ`, `createFinancialYear`'s `SELECT ... FOR UPDATE` overlap query prevents overlapping an existing matching row cleanly, whereas two simultaneous empty-range inserts with overlapping non-identical dates depend on gap-lock behavior on `idx_fy_dates_status` if triggered concurrently.
   - `listFinancialYearsWithActivity` inspects `financial_years.status = 'CLOSED'`, locked/closed `accounting_periods`, and `ledger_opening_balances`; future `008+` migrations adding `vouchers` should also extend this cross-FY query.
   - Future client/CA cutover sign-off should explicitly confirm whether `PAYABLE_SUPPLIER` / `RECEIVABLE_CUSTOMER` opening balances are entered directly via `/opening-balances` or generated from open bill-by-bill cutover schedules.

---

## 6. Repository & Database Integrity Verification

Read-only checks verified:
- **Migrations `001`–`007` unchanged:** `git -C D:\keerthik\WORK\sst-backend diff -- database/migrations` returned empty; directory contains strictly `001`–`007` (`008+` absent).
- **Checksum consistency (`sst_poultry_db.schema_migrations`):** All 7 SHA-256 digests match disk files identically (`match: true` for `001`–`007`).
- **Database cleanliness:** `SHOW DATABASES LIKE '_sst_%'` returned `0` leftover disposable DBs. `sst_poultry_db` holds clean baseline state (`users = 13`, `branches = 5`, `farms = 4`, `suppliers = 0`, `items = 0`, `financial_years = 0`, `accounting_periods = 0`, `accounting_policy_approvals = 0`, `opening_balances = 0`, `branch_tax_profiles = 0`, `ledgers = 25`, `account_groups = 23`, `acct_permissions = 14`, `acct_role_grants = 0`, `inventory_valuation_method = 'FIFO_PROVISIONAL'`, `grn_accounting_policy = 'INVOICE_PROVISIONAL'`, `opening_balances_status = 'DRAFT'`).
- **Untouched targets:** `.env`, Hostinger, `u571023396_sst_poultry_db`, `PoultryWholesale`, and `mandhiragiri-backend` remain untouched.

---

## 7. Remaining Risks, Pending Decisions & Unimplemented Audit Items

- **`NOT RUN` Item:** Live MariaDB `10.5` DDL compatibility verification (`database/checks/mariadb105_compatibility_check.sql`).
- **Pending CA / Client Governance Decisions:** Sign-offs for `PROV-01`, `PROV-02`, `ACCT-01`..`ACCT-12`, `CLNT-01`..`CLNT-05`, voucher numbering prefixes (`prefix_template = NULL`), `ACCOUNTANT` role provisioning/permissions, and formal CA/MD approval authority rules.
- **Remaining High & Medium Audit Findings (Reserved for Batch 2; NOT implemented here):**
  - High: `createLedger`/`updateLedger` party existence check, role/nature alignment, and default `allowManualPosting = false` for party sub-ledgers; `updateCompanyIdentitySettings` nullable/unconfigured GST field guards; `accountingBackfillService` `FOR UPDATE` row locking; `Idempotency-Key` requirement across remaining master creation/mutation endpoints.
  - Medium: Follow-up schema DDL `CHECK` constraints, `PUT /branch-tax-profiles/:branchId` validator-before-scope middleware order, `GET` query validators & list pagination, SQL `UTC_TIMESTAMP(3)` alignment in `approvePolicy`/`updateAccountingPeriod`, negative probes in `mariadb105_compatibility_check.sql`.
