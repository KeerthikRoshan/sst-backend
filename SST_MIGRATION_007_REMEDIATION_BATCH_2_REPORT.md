# SST Poultry Farm Management System — Migration 007 Remediation Batch 2 Report

**Date:** 30 December 2026  
**Project:** `D:\keerthik\WORK\sst-backend`  
**Scope:** Batch 2 High-Priority Accounting Integrity Fixes (Scopes A, B, C, D, and E)  
**Final Status:** **`PASS — BATCH 2 VERIFIED`** *(Batch 3 / Migration 008 not started; awaits explicit authorization).*

---

## 1. Files Modified & Created

### Modified Application Files
1. `src/services/accountingFoundationService.js`
2. `src/services/accountingBackfillService.js`

### Created Test & Report Files
1. `tests/migration007.remediation.batch2.integration.test.js` *(executes strictly against an isolated disposable `_sst_m007_batch2_*` database, dropped in `after()`)*
2. `SST_MIGRATION_007_REMEDIATION_BATCH_2_REPORT.md`

*(No schema changes or new migrations were needed; migrations `001`–`007`, `schema_migrations`, `.env`, `PoultryWholesale`, `mandhiragiri-backend`, and production/Hostinger remain completely untouched.)*

---

## 2. Exact Functions & Behaviors Implemented

### Scope A — Ledger Integrity (`src/services/accountingFoundationService.js`)
- **`validateLedgerRoleGroupAndParty` & `createLedger`:**
  - Enforces strict pairing between `ledgerRole`, `group.primaryNature`, `partyType`, and `partyId`:
    - `CASH` / `BANK` → requires `ASSET` group and `partyType = 'NONE'`.
    - `PAYABLE_SUPPLIER` → requires `LIABILITY` group and `partyType = 'SUPPLIER'`.
    - `RECEIVABLE_CUSTOMER` → requires `ASSET` group and `partyType` in `['FARM', 'FARMER']`.
    - `NORMAL` (and non-party roles) → prohibits non-`NONE` `partyType`.
  - Validates existing active party records (`FOR UPDATE`) without inventing new roles or classifications:
    - `SUPPLIER`: must exist in `suppliers` with `status = 'ACTIVE'` and matching `branch_id` when branch-pinned (`422` `LEDGER_PARTY_NOT_FOUND` / `LEDGER_PARTY_INACTIVE` / `LEDGER_PARTY_BRANCH_MISMATCH`).
    - `FARM`: must exist in `farms` with `status = 'ACTIVE'` and matching `branch_id` if ledger is branch-scoped (`422`).
    - `FARMER`: must exist in `users` paired with active `FARMER` role and `status = 'ACTIVE'` (`422`).
  - Fixes `allowManualPosting` default: when omitted on `PAYABLE_SUPPLIER`, `RECEIVABLE_CUSTOMER`, or any party-linked ledger (`partyType !== 'NONE'`), defaults to `0` (`false`); non-party `NORMAL`/`CASH`/`BANK` ledgers retain default `1` (`true`).
  - Locks `SELECT id FROM ledgers WHERE code = ? LIMIT 1 FOR UPDATE`.
- **`assertLedgerCanDeactivate` & `updateLedger`:**
  - Locks the ledger row (`getLedgerById(conn, ledgerId, true)`) inside the transaction and checks `affectedRows === 1`.
  - Prevents setting `status = 'INACTIVE'` (`409 Conflict`) when referenced by `ledger_opening_balances` (`LEDGER_IN_USE_OPENING_BALANCES`), `ACTIVE` `suppliers.payable_ledger_id` (`LEDGER_IN_USE_SUPPLIER`), `ACTIVE` `items.inventory_ledger_id` / `expense_cogs_ledger_id` (`LEDGER_IN_USE_ITEM`), or `voucher_lines` when present (`LEDGER_IN_USE_VOUCHERS`).

### Scope B — Company GST Identity Integrity (`src/services/accountingFoundationService.js`)
- **`updateCompanyIdentitySettings`:**
  - Blocks clearing an already-configured `gstin` (`409` `COMPANY_GSTIN_CLEAR_FORBIDDEN`) or `stateCode` (`409` `COMPANY_STATE_CODE_CLEAR_FORBIDDEN`).
  - Blocks reverting a configured `gstRegistrationType` (`REGULAR`, `COMPOSITION`, `UNREGISTERED`) back to `'UNCONFIGURED'` (`409` `COMPANY_GST_REG_REVERT_FORBIDDEN`).
  - Rejects unsupported post-configuration registration transitions (`REGULAR` ↔ `COMPOSITION` ↔ `UNREGISTERED`, `409` `COMPANY_GST_REG_TRANSITION_UNSUPPORTED`) because cancellation/transition accounting rules are unresolved pending CA/client sign-off.
  - Rejects `UNREGISTERED` holding a `GSTIN` (`422` `COMPANY_UNREGISTERED_CANNOT_HAVE_GSTIN`).
  - Enforces GSTIN consistency without auto-inventing fields: requires explicit `stateCode` whenever `gstin` is present (`422` `COMPANY_STATE_CODE_REQUIRED_WITH_GSTIN`), validates `stateCode === gstin.slice(0, 2)` (`422` `COMPANY_GSTIN_STATE_MISMATCH`), and validates `pan === gstin.slice(2, 12)` when `pan` is set (`422` `COMPANY_GSTIN_PAN_MISMATCH`).
  - Preserves existing `UPDATE ... WHERE id = ? AND version = ?` check with `affectedRows === 1` guard.

### Scope C — Accounting Backfill Concurrency (`src/services/accountingBackfillService.js`)
- **`runMasterAccountingBackfill`:**
  - Acquires `FOR UPDATE` locks inside `runInTransaction` when `apply === true` in canonical hierarchy order:
    1. `account_groups` (`code = 'SUNDRY_CREDITORS'`) `FOR UPDATE`
    2. `suppliers ORDER BY id ASC FOR UPDATE`
    3. `ledgers` (`party_type = 'SUPPLIER' AND party_id = ? AND status = 'ACTIVE' ORDER BY id ASC FOR UPDATE` and `code = ? LIMIT 1 FOR UPDATE`)
    4. `items ORDER BY id ASC FOR UPDATE`
  - Verifies `affectedRows === 1` on `UPDATE suppliers ... WHERE id = ? AND payable_ledger_id IS NULL`.
  - Preserves dry-run (`apply: false`) safety, zero-fabrication rules, idempotent retries (`suppliersAlreadyConfigured`), and full rollback on mid-transaction failure.

### Scope D — Financial-Year & Accounting-Period Concurrency (`src/services/accountingFoundationService.js`)
- **`createFinancialYear`:**
  - Acquires `getCompanySettings(conn, true)` (`company_settings WHERE singleton_key = 1 FOR UPDATE`) first inside the transaction, serializing concurrent FY creations through the guaranteed singleton parent row instead of relying on empty-range InnoDB gap locks, followed by `FOR UPDATE` on duplicate-code and overlap queries. Preserves `409` `FY_DATES_OVERLAP`.
- **`createAccountingPeriod`:**
  - Retains `getFinancialYearById(conn, req.body.financialYearId, true)` parent FY row lock (`financial_years` `FOR UPDATE`) and adds `FOR UPDATE` to duplicate-code (`PERIOD_CODE_DUPLICATE`) and overlap (`PERIOD_DATES_OVERLAP`) queries on `accounting_periods`. Matches canonical lock order (`company_settings` → `financial_years` → `accounting_periods`).

---

## 3. Complete Backend Test Suite Results

### Focused Batch 2 Suite
```powershell
node --test D:\keerthik\WORK\sst-backend\tests\migration007.remediation.batch2.integration.test.js
```
- **Result:** **`PASS` (`4 / 4`, Failed: `0`, Skipped: `0`)**

### Complete 11-Suite Backend Run
```powershell
$env:NODE_ENV='test'; $env:TRUST_PROXY_HOPS='1'; node --test --test-concurrency=1 sst-backend/tests/*.test.js
```
*(Run from `D:\keerthik\WORK` against local XAMPP MariaDB `10.4.32` without loading Hostinger `.env`; Batch 1 and Batch 2 suites run against isolated disposable DBs dropped on teardown.)*

- **Totals:** **`50` tests, `50` passed, `0` failed, `0` skipped (`11 / 11` suites `PASS`)**
  - `auth.integration.test.js`: **`PASS` (`13 / 13`)**
  - `clientContext.test.js`: **`PASS` (`2 / 2`)**
  - `database.integration.test.js`: **`PASS` (`5 / 5`)**
  - `decimal.test.js`: **`PASS` (`4 / 4`)**
  - `idempotency.integration.test.js`: **`PASS` (`8 / 8`)**
  - `istDate.test.js`: **`PASS` (`5 / 5`)**
  - `migration007.foundation.integration.test.js`: **`PASS` (`3 / 3`)**
  - `migration007.remediation.batch1.integration.test.js`: **`PASS` (`4 / 4`)**
  - `migration007.remediation.batch2.integration.test.js`: **`PASS` (`4 / 4`)**
  - `stage1.foundation.integration.test.js`: **`PASS` (`1 / 1`)**
  - `stage2.catalogue.integration.test.js`: **`PASS` (`1 / 1`)**

### Hostinger MariaDB `10.5` Runtime Validation
- **Status:** **`NOT RUN`** *(production/Hostinger intentionally untouched)*.

---

## 4. Database, Migrations & Environment Integrity Verification

- **Migrations `001`–`007`:** `git -C D:\keerthik\WORK\sst-backend diff -- database/migrations` returned empty; `008+` does not exist.
- **Checksums (`sst_poultry_db.schema_migrations`):** All 7 digests match local SQL files (`match: true` for `001`–`007`).
- **Database Cleanliness:** `SHOW DATABASES LIKE '_sst_%'` returned `0` leftover disposable DBs; `sst_poultry_db` preserves clean baseline counts (`users = 13`, `branches = 5`, `farms = 4`, `suppliers = 0`, `items = 0`, `financial_years = 0`, `accounting_periods = 0`, `policy_approvals = 0`, `opening_balances = 0`, `branch_tax_profiles = 0`, `ledgers = 25`, `account_groups = 23`).
- **Untouched Targets:** `.env`, Hostinger, `u571023396_sst_poultry_db`, `PoultryWholesale`, and `mandhiragiri-backend` remain untouched.

---

## 5. Remaining Scope Outside Batch 2 (Deferred / Unresolved)

- **Unresolved GST / Governance Decisions:** Formal CA/client rules for switching configured GST registration types (`REGULAR` ↔ `COMPOSITION` ↔ `UNREGISTERED`), CA/MD countersignature policy, `PROV-01`, `PROV-02`, `ACCT-01`..`ACCT-12`, `CLNT-01`..`CLNT-05`, voucher numbering prefixes, and `ACCOUNTANT` role permissions.
- **Remaining Medium/Batch 3 Items (not started per stop condition):** Broad `Idempotency-Key` enforcement on remaining master endpoints, follow-up DB `CHECK` constraints, `PUT /branch-tax-profiles/:branchId` route validator ordering, `GET` query validators & pagination on non-ledger lists, SQL `UTC_TIMESTAMP(3)` alignment in `approvePolicy`/`updateAccountingPeriod`, and live MariaDB `10.5` negative compatibility probe execution.
