# SST Poultry Farm Management System — Migration 007 Remediation Batch 3A Report

**Date:** 30 December 2026  
**Project:** `D:\keerthik\WORK\sst-backend`  
**Scope:** Batch 3A — API Validation, Pagination, and Authorization-Before-Lookup Safety Fixes (Scopes A–E)  
**Final Status:** **`PASS — BATCH 3A VERIFIED`** *(Deferred items and Migration 008 not started; awaiting separate authorization).*

---

## 1. Files Modified & Created

### Modified Application Files
1. `src/routes/accountingFoundationRoutes.js`
2. `src/validators/accountingFoundationValidator.js`
3. `src/models/accountingFoundationModel.js`
4. `src/services/accountingFoundationService.js`
5. `src/controllers/accountingFoundationController.js`

### Created Test & Report Files
1. `tests/migration007.remediation.batch3a.integration.test.js` *(runs strictly against an isolated disposable `_sst_m007_batch3a_*` DB, dropped in `after()`)*
2. `SST_MIGRATION_007_REMEDIATION_BATCH_3A_REPORT.md`

*(Migrations `001`–`007`, `schema_migrations`, `.env`, `PoultryWholesale`, `mandhiragiri-backend`, production/Hostinger, and deferred Batch 3 items remain untouched.)*

---

## 2. Implemented Changes Summary

### Scope A — Route Middleware Ordering (`PUT /branch-tax-profiles/:branchId`)
- Added `branchTaxProfileParamRules` (`param('branchId').isUUID()`, `validate`) in `src/validators/accountingFoundationValidator.js` and placed it **before** `requireBranchScope('branchId')` in `src/routes/accountingFoundationRoutes.js`.
- Verified malformed `:branchId` values return HTTP `422` without probing `branches` in the database, while valid UUIDs continue through `authenticate` → `requirePermission('accounting.settings.manage')` → `requireBranchScope('branchId')` (`403`/`404`) → `upsertBranchTaxProfileRules`.
- Audited all remaining 22 routes in `accountingFoundationRoutes.js`: none invoke `requireBranchScope`, and all other `:id` param routes validate UUIDs cleanly before reaching services/DB lookups.

### Scope B — `GET` Query Validation Across All 9 Endpoints
Added explicit validator middleware on all 9 accounting `GET` routes in `src/routes/accountingFoundationRoutes.js` and `src/validators/accountingFoundationValidator.js`:
1. `GET /company-settings`: `getCompanySettingsQueryRules`
2. `GET /branch-tax-profiles`: `listBranchTaxProfilesQueryRules` (`branchId` UUID, `page` `>= 0`, `size` `1..100`)
3. `GET /policy-approvals`: `listPolicyApprovalsQueryRules` (`policyKey` in `ACCT-01..ACCT-12`, `page`, `size`)
4. `GET /financial-years`: `listFinancialYearsQueryRules` (`status` in `OPEN | CLOSED`, `page`, `size`)
5. `GET /periods`: `listAccountingPeriodsQueryRules` (`financialYearId` UUID, `status` in `OPEN | SOFT_LOCKED | CLOSED`, `page`, `size`)
6. `GET /tax-rates`: `listTaxRatesQueryRules` (`status` in `ACTIVE | INACTIVE`, `taxability` in `TAXABLE | EXEMPT | NIL_RATED | NON_GST`, `page`, `size`)
7. `GET /account-groups`: `listAccountGroupsQueryRules` (`status` in `ACTIVE | INACTIVE`, `primaryNature` in `ASSET | LIABILITY | EQUITY | INCOME | EXPENSE`, `page`, `size`)
8. `GET /ledgers`: `listLedgersQueryRules` (`status`, `groupId` UUID, `branchId` UUID, `ledgerRole` across all 30 schema roles, `search` string `1..100`, `page`, `size`)
9. `GET /opening-balances`: `listOpeningBalancesQueryRules` (`financialYearId` UUID, `branchId` UUID, `page`, `size`)

Invalid UUIDs, invalid enums, negative `page`, zero/negative/excessive `size` (`> 100`), non-integer pagination inputs, invalid IST dates, and inverted date ranges all reject cleanly with HTTP `422`.

### Scope C — Bounded Deterministic Pagination & Compatibility Preservation
- Added `normalizePagination` (`default page = 0, default size = 100, max size = 100`) and shared `executePaginatedQuery` helper in `src/models/accountingFoundationModel.js`, plus deterministic `, id ASC` ordering tie-breakers across all 8 list queries (including `listLedgers`).
- Implemented paginated model queries (`listBranchTaxProfilesPaginated`, `listPolicyApprovalsPaginated`, `listFinancialYearsPaginated`, `listAccountingPeriodsPaginated`, `listTaxRatesPaginated`, `listAccountGroupsPaginated`, `listOpeningBalancesPaginated`) keeping exact matching `WHERE` predicates between `COUNT(*)` and `LIMIT ? OFFSET ?` row queries.
- Preserved internal array-returning model methods (`listBranchTaxProfiles`, `listPolicyApprovals`, `listOpeningBalances`, etc.) for internal transactional callers (`approvePolicy`, `upsertBranchTaxProfile`, `upsertOpeningBalanceDraft`).
- **Response Compatibility:** Preserved every existing response key (`branchTaxProfiles`, `approvals`, `financialYears`, `periods`, `taxRates`, `accountGroups`, `items` on `/ledgers`, and `openingBalances` + `openingBalancesStatus` + `totals` on `/opening-balances`) while adding `pagination: { page, size, totalItems, totalPages }` alongside the list field on the 7 newly paginated endpoints. `listOpeningBalancesPaginated` aggregates `SUM(opening_debit)` and `SUM(opening_credit)` across ALL matching rows in SQL so `totals` (`totalDebit`, `totalCredit`, `isBalanced`) stay accurate even across multi-page opening-balance sets.

### Scope D — Authorization Before Resource Lookup (`upsertOpeningBalanceDraft` & `updateLedger`)
- **`upsertOpeningBalanceDraft`:** Runs `assertBranchWritableByActor(conn, actor, branchId)` **first** before checking `company_settings`, `financial_years`, or `ledgers` (`403` immediately on unauthorized branch/`ORG`/`ASSIGNED_FARM`). Also verifies `!isOrgWide && ledger && ledger.branchId && !actor.assignedBranchIds.includes(ledger.branchId)` (`403`) *before* `assertLedgerEligibleForOpeningBalance(ledger)`, preventing cross-branch ledger existence/status/nature probing (`400`/`422`).
- **`updateLedger`:** Runs `assertOrgOrBranchReadScope(actor, null)` first (`403` for `ASSIGNED_FARM`), fetches `current`, and executes `assertBranchWritableByActor(conn, actor, current.branchId)` **before** checking `version` (`409`) or `isSystem` (`403`), eliminating cross-branch version/system-flag leakage.

---

## 3. Complete Backend Test Suite Results

### Batch 3A Disposable-Database Suite
```powershell
node --test D:\keerthik\WORK\sst-backend\tests\migration007.remediation.batch3a.integration.test.js
```
- **Result:** **`PASS` (`4 / 4`, Failed: `0`, Skipped: `0`)**

### Complete 12-Suite Backend Run
```powershell
$env:NODE_ENV='test'; $env:TRUST_PROXY_HOPS='1'; node --test --test-concurrency=1 sst-backend/tests/*.test.js
```
*(Run from `D:\keerthik\WORK` against local XAMPP MariaDB `10.4.32` without loading Hostinger `.env`; Batch 1, Batch 2, and Batch 3A suites use isolated disposable DBs dropped on teardown.)*

- **Totals:** **`54` tests, `54` passed, `0` failed, `0` skipped (`12 / 12` suites `PASS`)**
  - `auth.integration.test.js`: **`PASS` (`13 / 13`)**
  - `clientContext.test.js`: **`PASS` (`2 / 2`)**
  - `database.integration.test.js`: **`PASS` (`5 / 5`)**
  - `decimal.test.js`: **`PASS` (`4 / 4`)**
  - `idempotency.integration.test.js`: **`PASS` (`8 / 8`)**
  - `istDate.test.js`: **`PASS` (`5 / 5`)**
  - `migration007.foundation.integration.test.js`: **`PASS` (`3 / 3`)**
  - `migration007.remediation.batch1.integration.test.js`: **`PASS` (`4 / 4`)**
  - `migration007.remediation.batch2.integration.test.js`: **`PASS` (`4 / 4`)**
  - `migration007.remediation.batch3a.integration.test.js`: **`PASS` (`4 / 4`)**
  - `stage1.foundation.integration.test.js`: **`PASS` (`1 / 1`)**
  - `stage2.catalogue.integration.test.js`: **`PASS` (`1 / 1`)**

### Hostinger MariaDB `10.5` Runtime Validation
- **Status:** **`NOT RUN`** *(production/Hostinger intentionally untouched)*.

---

## 4. Database, Migrations & Environment Integrity Verification

- **Migrations `001`–`007` & Checksums:** `git diff -- database/migrations` is empty; only `001`–`007` exist; all 7 SHA-256 checksums in `sst_poultry_db.schema_migrations` match disk files (`match: true`).
- **Database Cleanliness:** `SHOW DATABASES LIKE '_sst_%'` returned `0` leftover disposable DBs; `sst_poultry_db` preserves clean baseline counts (`users = 13`, `branches = 5`, `farms = 4`, `suppliers = 0`, `items = 0`, `financial_years = 0`, `accounting_periods = 0`, `policy_approvals = 0`, `opening_balances = 0`, `branch_tax_profiles = 0`, `ledgers = 25`, `account_groups = 23`).
- **Untouched Systems:** `.env`, Hostinger, `u571023396_sst_poultry_db`, `PoultryWholesale`, and `mandhiragiri-backend` remain untouched.

---

## 5. Explicitly Deferred Items (Not Implemented in Batch 3A)

1. Mandatory `Idempotency-Key` enforcement on remaining write endpoints.
2. Android API client (`PoultryWholesale/src/services/api/client.ts`) modifications.
3. `updateTaxRate` / `updateAccountGroup` / `updateAccountingPeriod` `FOR UPDATE` / `affectedRows` / active-reference deactivation checks.
4. `PUT /branch-tax-profiles/:branchId` update missing-`version` HTTP `422` alignment and branch GSTIN consistency checks.
5. `UTC_TIMESTAMP(3)` alignment replacing JS formatted strings in `approvePolicy` / `updateAccountingPeriod`.
6. Migration `008`, accounting posting workflows, and MariaDB `10.5` live validation.
