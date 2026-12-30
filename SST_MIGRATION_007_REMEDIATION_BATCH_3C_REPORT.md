# SST Poultry Farm Management System — Migration 007 Batch 3C Remaining Backend Integrity Safeguards Report

**Date:** 30 December 2026  
**Project:** `D:\keerthik\WORK\sst-backend` *(Android repo `D:\keerthik\WORK\PoultryWholesale` verified untouched)*  
**Status:** **`PASS`**

---

## 1. Executive Summary

Batch 3C closes the remaining backend data-integrity, locking, and lifecycle safeguards identified in `SST_MIGRATION_007_REMEDIATION_BATCH_3_API_AUDIT.md` without duplicating fixes already delivered in Batches 1, 2, 3A, or 3B and without inventing accounting/CA policies or modifying Migrations `001`–`007`.

- **Targeted Batch 3C Integration Suite:** `4/4` passed (`0` failed, `0` skipped).
- **Complete Backend Regression Suite:** `61/61` tests passed across `18` suites (`0` failed, `0` skipped, duration `46.1s`).
- **Android Type Check:** `npx tsc --noEmit` exited with code `0` (zero errors; Android workspace untouched).
- **Local MariaDB State (`sst_poultry_db`):** `0` leftover disposable `_sst_*` databases, `7/7` migration SHA-256 checksums intact (`001`–`007`), baseline counts preserved (`users=13`, `account_groups=23`, `tax_rates=7`, `voucher_types=10`, `branches=5`, `farms=4`).

---

## 2. Issue-to-Code Mapping (Batch 1/2/3A/3B vs Batch 3C vs Deferred)

| Finding | Resolution Status | Notes / Location |
|---|---|---|
| `PUT /branch-tax-profiles/:branchId` param UUID validation before `requireBranchScope` | **Already Fixed (Batch 3A)** | `src/routes/accountingFoundationRoutes.js` (`branchTaxProfileParamRules` -> `requireBranchScope('branchId')`) |
| Mandatory UUID `Idempotency-Key` across all 14 accounting write endpoints | **Already Fixed (Batch 3B)** | `src/services/accountingFoundationService.js` (`runAtomicCommand` `{ requireKey = true }`) |
| FY & period creation overlap serialization, FY date update integrity | **Already Fixed (Batch 1 & 2)** | `createFinancialYear`, `updateFinancialYear`, `createAccountingPeriod` |
| Ledger party checks, manual-posting defaults, opening balance branch/authz ordering | **Already Fixed (Batch 1, 2 & 3A)** | `createLedger`, `updateLedger`, `upsertOpeningBalanceDraft` |
| **A.** `upsertBranchTaxProfile`: missing `version` -> `422`, `affectedRows !== 1` / concurrent insert `ER_DUP_ENTRY` -> `409`, non-clearing & GSTIN/state/reg-type consistency | **Implemented (Batch 3C)** | `src/services/accountingFoundationService.js` |
| **B.** `updateTaxRate`: `FOR UPDATE`, `affectedRows === 1`, immutable rate/taxability rejection (`422`), active item/voucher-line deactivation block (`409`) | **Implemented (Batch 3C)** | `src/models/accountingFoundationModel.js`, `src/services/accountingFoundationService.js` |
| **C.** `updateAccountGroup`: `FOR UPDATE`, `affectedRows === 1`, immutable parent/nature/code rejection (`422`), active child/ledger & opening-balance deactivation block (`409`) | **Implemented (Batch 3C)** | `src/models/accountingFoundationModel.js`, `src/services/accountingFoundationService.js` |
| **D.** `updateAccountingPeriod`: canonical lock order (`financial_years` -> `accounting_periods`), `affectedRows === 1`, immutable dates/code/FY (`422`), FY bounds & sibling overlap guards (`409`), closed/reopen guards, SQL `UTC_TIMESTAMP(3)` | **Implemented (Batch 3C)** | `src/services/accountingFoundationService.js` |
| Effective-dated tax rate schedules (`effective_from` / `effective_to`) | **Deferred (Schema/CA)** | No effective-date columns exist in `tax_rates` (Migration `007`). Percentage/taxability edits on existing rates remain blocked (`422`) pending Migration `008+` / CA sign-off. |
| GST registration type transition policy (`REGULAR` <-> `COMPOSITION` <-> `UNREGISTERED`) | **Deferred (Client/CA)** | Transitions between already-configured registration types remain blocked (`409`) pending client/CA migration rules. |
| `approvePolicy` JS `secondaryApprovedAtUtc` timestamp string | **Deferred (Out of Batch 3C A–D Scope)** | Left untouched outside Batch 3C targets. |

---

## 3. Files Modified & Created

### Backend Modified
1. `D:\keerthik\WORK\sst-backend\src\models\accountingFoundationModel.js`
   - Added `forUpdate = false` parameter (`FOR UPDATE` clause) to `getTaxRateById` and `getAccountGroupById`.
2. `D:\keerthik\WORK\sst-backend\src\services\accountingFoundationService.js`
   - **`upsertBranchTaxProfile`:** Added non-clearing guards for existing `gstin` and `stateCode` (`409`), blocked reverting configured `gstRegistrationType` to `UNCONFIGURED` or switching between configured types (`409`), enforced `UNREGISTERED`/`UNCONFIGURED` cannot carry a GSTIN (`422`), enforced `gstin` requires matching `stateCode` prefix (`422`), handled concurrent initial insert `ER_DUP_ENTRY` (`409`), changed missing `version` on updating existing profile to `422` (`BRANCH_TAX_PROFILE_VERSION_REQUIRED`), and verified `updateRes.affectedRows === 1` (`409`).
   - **`updateAccountingPeriod`:** Standardized transaction row-locking order (`financial_years` `FOR UPDATE` -> `accounting_periods` ordered by `id ASC FOR UPDATE`, eliminating reverse-lock deadlock risk against `updateFinancialYear`/`createAccountingPeriod`), validated `affectedRows === 1`, blocked immutable field mutations (`startDateIst`, `endDateIst`, `periodCode`, `financialYearId` -> `422`), verified period-within-FY bounds and non-overlap (`409`), enforced closed-FY and closed-period immutability (`409`), added conditional `vouchers` table check blocking `SOFT_LOCKED -> OPEN` reopen when posted vouchers exist (`409`), and replaced JS timestamp formatting with SQL `UTC_TIMESTAMP(3)`.
   - **`updateTaxRate`:** Acquired `FOR UPDATE` row lock via `getTaxRateById(conn, taxRateId, true)`, blocked edits to immutable tax fields (`code`, `supplyType`, `taxability`, rate percentages, `effectiveFrom`/`effectiveTo` -> `422`), blocked deactivating a tax rate referenced by active `items` (`409`) or future `voucher_lines`, and verified `updateRes.affectedRows === 1` (`409`).
   - **`updateAccountGroup`:** Acquired `FOR UPDATE` row lock via `getAccountGroupById(conn, groupId, true)`, blocked edits to immutable hierarchy/nature fields (`code`, `parentId`, `primaryNature`, `normalBalance`, `affectsGrossProfit` -> `422`), blocked deactivating a group with active child `account_groups`, active `ledgers`, or `ledger_opening_balances` (`409`), and verified `updateRes.affectedRows === 1` (`409`).

### Tests & Documentation Created
3. `D:\keerthik\WORK\sst-backend\tests\migration007.remediation.batch3c.integration.test.js`
   - Isolated disposable database (`_sst_m007_batch3c_*`, dropped in `after()`) covering A–D optimistic concurrency races, concurrent initial branch profile create, cross-branch `403`, system-record `403`, GST validation & non-clearing rules, reference-aware deactivation blocks & rollbacks, immutable field `422` checks, FY->period deadlock-free concurrency, and SQL UTC timestamp / bounds enforcement.
4. `D:\keerthik\WORK\sst-backend\SST_MIGRATION_007_REMEDIATION_BATCH_3C_REPORT.md`

---

## 4. Verification Results

1. **Batch 3C Targeted Suite:**
   - Command: `$env:NODE_ENV='test'; $env:TRUST_PROXY_HOPS='1'; node --test D:\keerthik\WORK\sst-backend\tests\migration007.remediation.batch3c.integration.test.js`
   - Result: `4/4` tests passed (`5` suites, `0` fail, `0` skipped).
2. **Complete Backend Test Suite (`18` suites):**
   - Command: `$env:NODE_ENV='test'; $env:TRUST_PROXY_HOPS='1'; node --test --test-concurrency=1 sst-backend/tests/*.test.js`
   - Result: `61/61` tests passed (`0` fail, `0` cancelled, `0` skipped, duration `46.1s`).
3. **Android TypeScript Compilation (`D:\keerthik\WORK\PoultryWholesale`):**
   - Command: `npx tsc --noEmit`
   - Result: Exit code `0` (zero errors; Android files untouched in Batch 3C).
4. **Database & Migration Integrity (`sst_poultry_db`):**
   - Leftover disposable `_sst_*` databases: `0`.
   - SHA-256 checksums matching `schema_migrations`:
     - `001_auth_rbac_foundation.sql`: match (`bae67e965862...`)
     - `002_auth_refresh_grace.sql`: match (`d8c04e62a5e9...`)
     - `003_users_unique_phone.sql`: match (`f9cbc1274b6f...`)
     - `004_auth_session_account_type.sql`: match (`3c99b7e5627c...`)
     - `005_stage1_foundation_masters.sql`: match (`6c9314e26871...`)
     - `006_stage2_catalogue_masters.sql`: match (`2b776caf9126...`)
     - `007_company_fy_gst_coa_foundation.sql`: match (`e4c2cbb4638b...`)
   - Baseline row counts preserved: `users=13`, `account_groups=23`, `tax_rates=7`, `voucher_types=10`, `branches=5`, `farms=4`.
