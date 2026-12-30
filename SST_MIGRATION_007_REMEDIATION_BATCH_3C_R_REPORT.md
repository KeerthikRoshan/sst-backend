# SST Poultry Farm Management System — Migration 007 Batch 3C-R Independent Audit Corrections Report

**Date:** 30 December 2026  
**Project:** `D:\keerthik\WORK\sst-backend` *(Android repo `D:\keerthik\WORK\PoultryWholesale` untouched)*  
**Reference Audit:** [SST_MIGRATION_007_REMEDIATION_BATCH_3C_INDEPENDENT_AUDIT.md](file:///D:/keerthik/WORK/sst-backend/SST_MIGRATION_007_REMEDIATION_BATCH_3C_INDEPENDENT_AUDIT.md)

---

## 1. Category Status & Final Verdict

| Verification Category | Outcome | Basis / Evidence |
|---|---|---|
| Tax-rate `cessPct` immutability fix | **PASS** | `updateTaxRate` now rejects `cessPct` (plus `gstRatePct`, `cgstRatePct`, `sgstRatePct`, `igstRatePct`, `taxability`, `supplyType`, `code`, `effectiveFrom`, `effectiveTo`) with `422` `TAX_RATE_IMMUTABLE_FIELDS`; DB stays unchanged. |
| Tax-rate `voucher_lines` schema safety | **PASS** | `inspectOptionalTableColumns(conn, 'voucher_lines')` verifies both table and `tax_rate_id` column presence; absent in Migration `007` (clean deactivation); incomplete `voucher_lines` fails safely (`409` `TAX_RATE_REF_SCHEMA_INCOMPLETE`) with rollback. |
| Account-group concurrency protection | **PASS** | `getAccountGroupById(..., true)` locks target single row cleanly (`WHERE id = ? LIMIT 1 FOR UPDATE`); `createAccountGroup` & `createLedger` lock parent/target group `FOR UPDATE` before child/ledger insert; concurrent create vs deactivate serializes with zero orphaned active rows. |
| Account-group reactivation under parent | **PASS** | `updateAccountGroup` locks `parent` before `target` when `status === 'ACTIVE'` and blocks reactivation under `INACTIVE` parent (`409` `ACCOUNT_GROUP_PARENT_INACTIVE`); concurrent parent deactivate vs child reactivate serializes deadlock-free. |
| Accounting-period `vouchers` schema safety | **PASS** | `updateAccountingPeriod` inspects `vouchers` table and required `voucher_date_ist`/`status` columns before querying; absent in Migration `007`; incomplete `vouchers` fails safely (`409` `VOUCHER_SCHEMA_INCOMPLETE`) with rollback. |
| Targeted Batch 3C / 3C-R tests | **PASS** | `5/5` passed (`5` suites, `0` failed, `0` skipped) in isolated disposable DB. |
| Full backend regression suite | **PASS** | `62/62` passed across `18` suites (`0` failed, `0` cancelled, `0` skipped, `48.6s`). |
| Android TypeScript compilation | **PASS** | `npx tsc --noEmit` in `D:\keerthik\WORK\PoultryWholesale` exited with code `0`; Android workspace untouched in Batch 3C-R. |
| Migration `001`–`007` & local MariaDB `10.4.32` safety | **PASS** | `7/7` SHA-256 checksums match `sst_poultry_db.schema_migrations`; `0` leftover `_sst_*` DBs; baseline counts preserved. |
| Effective-dated tax-rate scheduling | **LIMITATION / DEFERRED** | `tax_rates` in Migration `007` has no `effective_from`/`effective_to` columns; deferred to separately approved Migration `008+` / CA policy. |
| MariaDB `10.5` / Hostinger production check | **NOT RUN** | Out of scope per restrictions (production/Hostinger not accessed). |

### **Final Verdict**
**`PASS — BATCH 3C-R CORRECTIONS VERIFIED`**

---

## 2. Independent Audit Findings & Exact Corrections

### Finding 1 — Tax rate immutable-field mismatch (`cessRatePct` vs `cessPct`)
- **Problem:** `updateTaxRate` checked `'cessRatePct'` instead of the actual API/validator property `'cessPct'` (`tax_rates.cess_pct`).
- **Correction:** Added `'cessPct'` to `immutableTaxFields` in `updateTaxRate` ([accountingFoundationService.js:1091-1099](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L1091-L1099)), rejecting attempts to mutate `cessPct` with `422` (`TAX_RATE_IMMUTABLE_FIELDS`) alongside `gstRatePct`, `cgstRatePct`, `sgstRatePct`, `igstRatePct`, `taxability`, `supplyType`, `code`, `effectiveFrom`, and `effectiveTo`.

### Finding 2 — Conditional `voucher_lines` reference check schema guard (`updateTaxRate`)
- **Problem:** `updateTaxRate` ran `SHOW TABLES LIKE 'voucher_lines'` and queried `WHERE tax_rate_id = ?` without verifying `tax_rate_id` column existence.
- **Correction:**
  - Added reusable schema-inspection helper `inspectOptionalTableColumns(db, tableName)` in [accountingFoundationModel.js:484-497](file:///D:/keerthik/WORK/sst-backend/src/models/accountingFoundationModel.js#L484-L497) (`SHOW TABLES LIKE ?` followed by `SHOW COLUMNS FROM ...`), exported at [line 863](file:///D:/keerthik/WORK/sst-backend/src/models/accountingFoundationModel.js#L863).
  - Updated `updateTaxRate` ([accountingFoundationService.js:1120-1137](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L1120-L1137)) to skip cleanly when `voucher_lines` is absent (Migration `007`), fail safely with `409` (`TAX_RATE_REF_SCHEMA_INCOMPLETE`) if `voucher_lines` exists without `tax_rate_id`, and check references when both table and column exist.

### Finding 3 — Account-group concurrency protection (`createAccountGroup`, `createLedger`, `updateAccountGroup`)
- **Problem:** `createAccountGroup` and `createLedger` called `getAccountGroupById(conn, ...)` without `FOR UPDATE`, allowing concurrent `updateAccountGroup` deactivation to leave `ACTIVE` child groups or `ACTIVE` ledgers under an `INACTIVE` group. Furthermore, `getAccountGroupById(..., true)` previously used a `LEFT JOIN account_groups p` with `FOR UPDATE`, which could lock parent rows bottom-up if called on a child group.
- **Correction:**
  - Updated `getAccountGroupById(db, id, forUpdate)` ([accountingFoundationModel.js:468-482](file:///D:/keerthik/WORK/sst-backend/src/models/accountingFoundationModel.js#L468-L482)) so `forUpdate = true` locks **only** the target row (`SELECT * FROM account_groups WHERE id = ? LIMIT 1 FOR UPDATE;`) without locking `LEFT JOIN`ed parents.
  - Updated `createAccountGroup` ([accountingFoundationService.js:1182-1190](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L1182-L1190)) to lock `parentId` via `getAccountGroupById(conn, req.body.parentId, true)` in the same transaction before validation and child insertion.
  - Updated `createLedger` ([accountingFoundationService.js:1451-1455](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L1451-L1455)) to lock `groupId` via `getAccountGroupById(conn, req.body.groupId, true)` in the same transaction before validation and ledger insertion.

### Finding 4 — Account-group reactivation under inactive parent (`updateAccountGroup`)
- **Problem:** Reactivating an `INACTIVE` child account group (`status: 'ACTIVE'`) did not lock or verify that its `parentId` remained `ACTIVE`.
- **Correction:** Updated `updateAccountGroup` ([accountingFoundationService.js:1224-1255](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L1224-L1255)) to pre-read `initial`, lock `parentGroup` (`initial.parentId`) **first** when `req.body.status === 'ACTIVE'`, lock `current` (`groupId`) **second**, and reject `INACTIVE -> ACTIVE` if `!parentGroup || parentGroup.status !== 'ACTIVE'` (`409` `ACCOUNT_GROUP_PARENT_INACTIVE`).

### Finding 5 — Accounting-period `vouchers` schema guard (`updateAccountingPeriod`)
- **Problem:** Conditional `vouchers` query on `SOFT_LOCKED -> OPEN` checked `SHOW TABLES LIKE 'vouchers'` without verifying expected columns (`voucher_date_ist`, `status`).
- **Correction:** Updated `updateAccountingPeriod` ([accountingFoundationService.js:971-994](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L971-L994)) to inspect `vouchers` via `inspectOptionalTableColumns(conn, 'vouchers')`. Absent `vouchers` preserves Migration `007` behavior; an existing `vouchers` table missing `voucher_date_ist` or `status` fails safely (`409` `VOUCHER_SCHEMA_INCOMPLETE`) rather than throwing raw SQL errors or silently bypassing posted-voucher protection.

---

## 3. Canonical Lock Ordering (Account Groups & Ledgers)

All account-group and ledger creation/update operations now follow a strict top-down lock order without reverse-order lock acquisition:

1. **Parent `account_groups` row** (`FOR UPDATE` via `getAccountGroupById(..., true)`)
2. **Target `account_groups` row** (`FOR UPDATE` via `getAccountGroupById(..., true)`)
3. **Active child `account_groups`** (`WHERE parent_id = ? AND status = 'ACTIVE' FOR UPDATE`)
4. **Target/child `ledgers`** (`WHERE group_id = ? AND status = 'ACTIVE' FOR UPDATE` or duplicate `code` / insert)
5. **`ledger_opening_balances`** (`JOIN ledgers` `FOR UPDATE`)

Because parent deactivation (`parentId -> child`) and child reactivation (`parentId -> child`) both lock `parentId` first and `child` second (and `getAccountGroupById(..., true)` locks only the single specified row), concurrent parent deactivation vs child reactivation and concurrent group deactivation vs child/ledger creation serialize without `ER_LOCK_DEADLOCK`. No automatic retry loop was introduced; `ER_LOCK_WAIT_TIMEOUT`/`ER_LOCK_DEADLOCK` continues translating to `409 Conflict` via `executeWithIdempotency`.

---

## 4. Concurrency, Rollback & Regression Test Results

### Extended Integration Tests ([tests/migration007.remediation.batch3c.integration.test.js](file:///D:/keerthik/WORK/sst-backend/tests/migration007.remediation.batch3c.integration.test.js))
- **Targeted Batch 3C / 3C-R Run (`$env:NODE_ENV='test'; $env:TRUST_PROXY_HOPS='1'; node --test D:\keerthik\WORK\sst-backend\tests\migration007.remediation.batch3c.integration.test.js`):** **`5/5` passed** (`0` fail, `0` skipped).
- **Verified Behaviors & DB State Assertions:**
  - `cessPct`, `gstRatePct`, `taxability`, `supplyType`, `effectiveFrom` rejected `422` leaving `cess_pct='0.0000'`, `status='ACTIVE'`, `version=1`.
  - Incomplete temporary `voucher_lines` (`id` only) causes `updateTaxRate` deactivation to fail `409` with DB `ACTIVE v1` preserved; after dropping `voucher_lines`, same-key retry succeeds (`200` `INACTIVE v2`) and remains visible via `GET /api/v1/accounting/tax-rates` (`?size=100` and `?status=INACTIVE`) while historical `items.tax_rate_id` stays intact. Same-value `PATCH` confirms `affectedRows === 1` (`version + 1`).
  - Concurrent `updateAccountGroup` deactivation vs `POST /account-groups` child creation serialized cleanly (`(200, 400)` with `0` children under `INACTIVE` parent, OR `(409, 201)` with `ACTIVE` child under `ACTIVE` parent).
  - Concurrent `updateAccountGroup` deactivation vs `POST /ledgers` serialized cleanly (`(200, 400)` with `0` ledgers under `INACTIVE` group, OR `(409, 201)` with `ACTIVE` ledger under `ACTIVE` group).
  - Reactivating `INACTIVE` child under `INACTIVE` parent blocked `409` (DB kept `INACTIVE v2`); after reactivating parent (`200`), retrying with the same `Idempotency-Key` succeeded (`200` `ACTIVE v3`). Concurrent parent deactivation vs child reactivation serialized cleanly (`(200, 409)` both `INACTIVE`, OR `(409, 200)` both `ACTIVE`).
  - Out-of-bounds `409` and `PERIOD_OVERLAP_CONFLICT` (`409`) verified against `accounting_periods` DB rows (`SOFT_LOCKED v2` unchanged); incomplete temporary `vouchers` (`id` only) fails `SOFT_LOCKED -> OPEN` safely (`409`) leaving `locked_at_utc` intact, and after dropping `vouchers`, same-key retry succeeds (`200` `OPEN v3`, `lockedAtUtc: null`).

### Full Backend Test Suite & Android Check
- **Full Backend Run (`$env:NODE_ENV='test'; $env:TRUST_PROXY_HOPS='1'; node --test --test-concurrency=1 sst-backend/tests/*.test.js`):** **`62/62` passed across `18` suites**, `0` failed, `0` cancelled, `0` skipped (`48.6s`). *(An earlier parallel run hit one `409` flake on pre-existing `tests/auth.integration.test.js:431`; standalone `auth.integration.test.js` passed `13/13` and the clean sequential full run passed `62/62`.)*
- **Android Check (`D:\keerthik\WORK\PoultryWholesale`):** `npx tsc --noEmit` exited with code `0`; zero Android files modified.

---

## 5. Migration, Checksum & Database Safety

- **Migrations `001`–`007` SHA-256 Checksums (`sst_poultry_db.schema_migrations`):**
  - `001_auth_rbac_foundation.sql`: `match=true` (`bae67e965862bef14639e1171075357b4a9d9a964726e4c11ccfce15571fb830`)
  - `002_auth_refresh_grace.sql`: `match=true` (`d8c04e62a5e989118912ecf285d75479bdf18e01234df9aa6708fed9f32669b`)
  - `003_users_unique_phone.sql`: `match=true` (`f9cbc1274b6f609dbab6ef56846816e487ecf946cc6152cb9e7af6ddfee2a9eb`)
  - `004_auth_session_account_type.sql`: `match=true` (`3c99b7e5627c0ad8869ec5eb6381b73fa0919148c13dd26abae99f40f909c708`)
  - `005_stage1_foundation_masters.sql`: `match=true` (`6c9314e26871c89000113947ed5142af838f6d19fb24ca562a01bef313d980df`)
  - `006_stage2_catalogue_masters.sql`: `match=true` (`2b776caf912683b9007d76aada6af7123afe392aef40140d8452a0b768d63c4a`)
  - `007_company_fy_gst_coa_foundation.sql`: `match=true` (`e4c2cbb4638bb3b88fe42179071579fb137120ba369c3c7c48caac446c53cef6`)
- **Disposable DB Cleanup:** `leftover_disposable_dbs=0`.
- **Baseline Row Counts (`sst_poultry_db`):** `users=13`, `account_groups=23`, `tax_rates=7`, `voucher_types=10`, `branches=5`, `farms=4`.

---

## 6. Remaining Explicit Limitations (Out of Batch 3C-R Scope)

1. **Effective-Dated Tax-Rate Scheduling:** `tax_rates` in Migration `007` lacks `effective_from`/`effective_to` columns and uses a globally unique `code`. Future effective-dated GST rate schedules and classification-overlap enforcement require a separately approved schema change (`Migration 008+`) and CA sign-off.
2. **MariaDB `10.5` Production Environment:** Not tested in Batch 3C-R (local verification executed against XAMPP `10.4.32-MariaDB`; production/Hostinger untouched).
