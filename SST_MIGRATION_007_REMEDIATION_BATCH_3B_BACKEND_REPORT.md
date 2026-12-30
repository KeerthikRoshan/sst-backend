# SST Poultry Farm Management System — Migration 007 Batch 3B Backend Idempotency Report

**Date:** 30 December 2026  
**Project:** `D:\keerthik\WORK\sst-backend`  
**Scope:** Batch 3B Phase 2 — Mandatory `Idempotency-Key` Enforcement Across Accounting Write Commands + Complete Idempotency Verification  
**Status:** **`PASS — BATCH 3B BACKEND VERIFIED`** *(Migration 008 not started).*

---

## 1. Files Modified & Created

### Modified Application File
1. `src/services/accountingFoundationService.js` — changed `runAtomicCommand` default parameter from `{ requireKey = false } = {}` to `{ requireKey = true } = {}`, enforcing valid UUID `Idempotency-Key` across all 14 accounting state-changing commands (`POST`, `PUT`, `PATCH`).

### Updated & Created Tests
1. `tests/migration007.foundation.integration.test.js` — supplies per-write UUID `Idempotency-Key` headers by default in `reqJson` while preserving explicit `missingKeyOb` (`Idempotency-Key: null`) rejection test (`400`).
2. `tests/migration007.remediation.batch1.integration.test.js` — supplies per-write UUID `Idempotency-Key` headers cleanly.
3. `tests/migration007.remediation.batch2.integration.test.js` — supplies per-write UUID `Idempotency-Key` headers cleanly.
4. `tests/migration007.remediation.batch3a.integration.test.js` — supplies per-write UUID `Idempotency-Key` headers cleanly.
5. `tests/migration007.remediation.batch3b.integration.test.js` — dedicated disposable-DB (`_sst_m007_batch3b_*`) integration suite covering all mandatory idempotency, concurrency, rollback, and retry guarantees.
6. `SST_MIGRATION_007_REMEDIATION_BATCH_3B_BACKEND_REPORT.md`

---

## 2. Backend Contract Summary

- **Enforced on All 14 Accounting Write Endpoints (`400` on missing/malformed `Idempotency-Key`):**
  - `PATCH /api/v1/accounting/company-settings`
  - `PUT /api/v1/accounting/branch-tax-profiles/:branchId`
  - `POST /api/v1/accounting/policy-approvals`
  - `POST /api/v1/accounting/financial-years` & `PATCH /api/v1/accounting/financial-years/:fyId`
  - `POST /api/v1/accounting/periods` & `PATCH /api/v1/accounting/periods/:periodId`
  - `POST /api/v1/accounting/tax-rates` & `PATCH /api/v1/accounting/tax-rates/:taxRateId`
  - `POST /api/v1/accounting/account-groups` & `PATCH /api/v1/accounting/account-groups/:groupId`
  - `POST /api/v1/accounting/ledgers` & `PATCH /api/v1/accounting/ledgers/:ledgerId`
  - `PUT /api/v1/accounting/opening-balances`
- **Excluded / Untouched:**
  - All `9` accounting `GET` endpoints never invoke `runAtomicCommand` and continue returning `200` without `Idempotency-Key`.
  - Stage 1 (`foundationService.js`) and Stage 2 (`catalogueService.js`) `runAtomicCommand` helpers remain untouched (verified via `POST /api/v1/branches` and `POST /api/v1/suppliers` succeeding `201` without `Idempotency-Key`).
- **Transaction & Rollback Safety (`src/services/apiIdempotencyService.js`):**
  - `executeWithIdempotency` reserves the key in `api_idempotency_records` inside the same InnoDB transaction as `businessFn(conn)`, updates `response_status`/`response_body` before commit, replays identical key+payload requests cleanly, rejects payload mismatches with `422`, rejects in-flight conflicts (`response_status IS NULL` / `ER_LOCK_WAIT_TIMEOUT`) with `409`, and rolls back uncommitted idempotency reservations on business or DB errors so retries with the same key recover cleanly.

---

## 3. Complete Backend Test Suite Results

### Batch 3B Disposable-DB Suite
```powershell
node --test D:\keerthik\WORK\sst-backend\tests\migration007.remediation.batch3b.integration.test.js
```
- **Result:** **`PASS` (`3 / 3`, Failed: `0`, Skipped: `0`)**

### Complete 13-Suite Backend Run
```powershell
$env:NODE_ENV='test'; $env:TRUST_PROXY_HOPS='1'; node --test --test-concurrency=1 sst-backend/tests/*.test.js
```
*(Run from `D:\keerthik\WORK` against local XAMPP MariaDB `10.4.32` without loading Hostinger `.env`.)*

- **Totals:** **`57` tests, `57` passed, `0` failed, `0` skipped (`13 / 13` suites `PASS`)**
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
  - `migration007.remediation.batch3b.integration.test.js`: **`PASS` (`3 / 3`)**
  - `stage1.foundation.integration.test.js`: **`PASS` (`1 / 1`)**
  - `stage2.catalogue.integration.test.js`: **`PASS` (`1 / 1`)**

### Database & Repository Integrity
- Migrations `001`–`007` unchanged; all 7 SHA-256 checksums in `sst_poultry_db.schema_migrations` match disk files identically (`match: true`); `0` leftover `_sst_*` disposable databases; `sst_poultry_db` untouched (`users = 13`, `branches = 5`, `farms = 4`, `suppliers = 0`, `items = 0`, `financial_years = 0`, `accounting_periods = 0`, `policy_approvals = 0`, `opening_balances = 0`).
- `.env`, Hostinger, production DB `u571023396_sst_poultry_db`, and Mandhiragiri untouched.
- **Hostinger MariaDB `10.5` Runtime Validation:** **`NOT RUN`**.
