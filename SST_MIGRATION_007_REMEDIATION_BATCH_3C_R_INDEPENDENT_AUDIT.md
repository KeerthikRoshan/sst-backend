# SST Poultry Farm Management System — Migration 007 Batch 3C-R Independent Verification Audit

**Audit Date:** 30 December 2026  
**Audited Project:** `D:\keerthik\WORK\sst-backend` *(Strictly READ-ONLY verification; zero source, test, migration, `.env`, Android, or database modifications performed)*  
**Inspected Files:**
- [SST_MIGRATION_007_REMEDIATION_BATCH_3C_R_REPORT.md](file:///D:/keerthik/WORK/sst-backend/SST_MIGRATION_007_REMEDIATION_BATCH_3C_R_REPORT.md)
- [SST_MIGRATION_007_REMEDIATION_BATCH_3C_INDEPENDENT_AUDIT.md](file:///D:/keerthik/WORK/sst-backend/SST_MIGRATION_007_REMEDIATION_BATCH_3C_INDEPENDENT_AUDIT.md)
- [src/services/accountingFoundationService.js](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js)
- [src/models/accountingFoundationModel.js](file:///D:/keerthik/WORK/sst-backend/src/models/accountingFoundationModel.js)
- [src/validators/accountingFoundationValidator.js](file:///D:/keerthik/WORK/sst-backend/src/validators/accountingFoundationValidator.js)
- [src/services/apiIdempotencyService.js](file:///D:/keerthik/WORK/sst-backend/src/services/apiIdempotencyService.js)
- [database/migrations/007_company_fy_gst_coa_foundation.sql](file:///D:/keerthik/WORK/sst-backend/database/migrations/007_company_fy_gst_coa_foundation.sql)
- [tests/migration007.remediation.batch3c.integration.test.js](file:///D:/keerthik/WORK/sst-backend/tests/migration007.remediation.batch3c.integration.test.js)

---

## Executive Summary & Domain Verdicts

| Audit Domain | Verdict | Verified Basis |
|---|---|---|
| 1. Tax-rate validation | **PASS** | `cessPct` and all immutable rate/taxability/effective fields reject with `422` (`TAX_RATE_IMMUTABLE_FIELDS`), DB rows remain unchanged, mutable fields & historical `GET` visibility work, no unsupported effective-dated workflow added. |
| 2. Account-group locking & concurrency | **PASS** | Strict top-down lock order (`parent -> target -> children -> ledgers -> opening_balances`) and single-row `getAccountGroupById(..., true)` prevent deadlocks and orphan active children/ledgers across all 5 concurrency scenarios; all callers receive required fields. |
| 3. Optional schema guards | **PASS** | `inspectOptionalTableColumns` rejects unsafe identifiers, inspects active connection schema via `SHOW TABLES LIKE ?` + `SHOW COLUMNS`, handles absent tables cleanly under `007`, and fails safely (`409` + rollback) on incomplete `voucher_lines` or `vouchers` tables. |
| 4. Accounting-period safeguards | **PASS** | Canonical `financial_years -> accounting_periods ORDER BY id ASC` lock order intact; overlap, bounds, closed-period, closed-FY, and SQL `UTC_TIMESTAMP(3)` guards hold; conditional `vouchers` guard preserves `007` behavior. |
| 5. Test quality & full regression | **PASS** | Targeted Batch 3C/3C-R tests (`5/5`) assert real MariaDB row states alongside HTTP status codes and same-key retry after rollback; full backend suite passed `62/62` (`18` suites, `45.9s`); Android `npx tsc --noEmit` passed (`0` errors). |
| 6. Migration & database safety | **PASS** | `001`–`007` unmodified; `7/7` SHA-256 checksums match `sst_poultry_db.schema_migrations`; baseline counts preserved; `0` leftover `_sst_*` DBs; MariaDB `10.5` remains **NOT RUN**. |

### **Final Overall Verdict**
**`PASS — BATCH 3C-R INDEPENDENTLY VERIFIED`**

---

## 1. Tax-Rate Validation (`PASS`)

- **Immutable Fields ([accountingFoundationService.js:1091-1099](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L1091-L1099)):** `immutableTaxFields` checks `'code'`, `'supplyType'`, `'taxability'`, `'gstRatePct'`, `'cgstRatePct'`, `'sgstRatePct'`, `'igstRatePct'`, **`'cessPct'`**, `'cessRatePct'`, `'effectiveFrom'`, and `'effectiveTo'`. Matches validator (`createTaxRateRules`, [accountingFoundationValidator.js:211](file:///D:/keerthik/WORK/sst-backend/src/validators/accountingFoundationValidator.js#L211)), mapper (`mapTaxRate`, [accountingFoundationModel.js:122](file:///D:/keerthik/WORK/sst-backend/src/models/accountingFoundationModel.js#L122)), and schema (`tax_rates.cess_pct`). Rejects mutations with `422` (`TAX_RATE_IMMUTABLE_FIELDS`) inside `runAtomicCommand` before mutating rows.
- **Mutable Fields & Rollback ([lines 1101-1145](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L1101-L1145)):** `name`, `hsnSacDefault`, and `status` remain updatable under `FOR UPDATE` (`getTaxRateById(conn, taxRateId, true)`), `expectedVersion === current.version`, `isSystem === false` (`403`), and `updateRes.affectedRows === 1`. Failed updates roll back atomically inside `executeWithIdempotency`.
- **Historical Visibility & No Effective-Date Workflow:** `listTaxRatesPaginated` ([accountingFoundationModel.js:730-750](file:///D:/keerthik/WORK/sst-backend/src/models/accountingFoundationModel.js#L730-L750)) returns `INACTIVE` rates alongside `ACTIVE` rates when unfiltered (or when `?status=INACTIVE`), while `items.tax_rate_id` FK (`ON DELETE RESTRICT`) stays valid. No effective-dated schema or workflow was introduced.
- **Reference Guard (`voucher_lines.tax_rate_id`):** Deactivation blocks on active `items` (`409` `TAX_RATE_IN_USE_ITEMS`) and inspects `voucher_lines` via `inspectOptionalTableColumns(conn, 'voucher_lines')` (`lines 1124-1137`).

---

## 2. Account-Group Locking & Concurrency (`PASS`)

### `getAccountGroupById` Caller Verification
All 9 references across `src/` ([accountingFoundationModel.js:468-482](file:///D:/keerthik/WORK/sst-backend/src/models/accountingFoundationModel.js#L468-L482), [accountingFoundationService.js](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js)):
- `forUpdate = true` (`SELECT * FROM account_groups WHERE id = ? LIMIT 1 FOR UPDATE;` — locks only the target row, eliminating accidental `LEFT JOIN` parent row locks):
  - `createAccountGroup` ([line 1184](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L1184)): locks `parentId`, validates `parent.status === 'ACTIVE'` and `parent.primaryNature === req.body.primaryNature`. Does not need `parentName`.
  - `updateAccountGroup` ([line 1235](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L1235), [line 1238](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L1238)): locks `parentGroup` (`initial.parentId`) first when `req.body.status === 'ACTIVE'`, then locks `current` (`groupId`). Validates `version`, `isSystem`, and `parentGroup.status === 'ACTIVE'` on reactivation. Does not need `parentName`.
  - `createLedger` ([line 1450](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L1450)): locks `groupId`, validates `group.status === 'ACTIVE'` and `group.primaryNature` inside `validateLedgerRoleGroupAndParty`. Does not need `parentName`.
- `forUpdate = false` (retains `LEFT JOIN account_groups p ON p.id = ag.parent_id` and populates `parentName`):
  - Response fetches at `createAccountGroup` ([line 1206](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L1206)) and `updateAccountGroup` ([line 1299](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L1299)), plus unlocked pre-read `initial` ([line 1228](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L1228)).

### Concurrency Scenario Matrix
All paths share the strict partial order: **`Parent Group (FOR UPDATE) -> Target Group (FOR UPDATE) -> Active Children (FOR UPDATE) -> Ledgers (FOR UPDATE) -> Opening Balances (FOR UPDATE)`**:

1. **Parent deactivation vs child-group creation:** `updateAccountGroup(parentId, INACTIVE)` locks `parentId`; `createAccountGroup(parentId)` locks `parentId`. Serialized strictly: either parent deactivates (`200`) and child creation fails (`400`), or child inserts (`201` `ACTIVE`) and parent deactivation fails (`409` `ACCOUNT_GROUP_IN_USE_CHILDREN`).
2. **Parent deactivation vs ledger creation:** `updateAccountGroup(groupId, INACTIVE)` locks `groupId`; `createLedger(groupId)` locks `groupId`. Serialized strictly: either group deactivates (`200`) and ledger creation fails (`400`), or ledger inserts (`201` `ACTIVE`) and deactivation fails (`409` `ACCOUNT_GROUP_IN_USE_LEDGERS`).
3. **Parent deactivation vs child reactivation:** `updateAccountGroup(parentId, INACTIVE)` locks `parentId` then child rows (`WHERE parent_id = ?`); `updateAccountGroup(childId, ACTIVE)` pre-reads `initial.parentId` unlocked, locks `parentId` first, then locks `childId`. Identical lock order (`parentId -> childId`) prevents deadlocks and guarantees either both `INACTIVE` or both `ACTIVE`.
4. **Child deactivation vs child creation (child as parent of grandchild):** `updateAccountGroup(childId, INACTIVE)` locks `childId`; `createAccountGroup(parentId = childId)` locks `childId` first (`line 1184`). Serialized cleanly; no grandchild created under `INACTIVE` child.
5. **Concurrent updates to same group:** Both transactions lock `groupId` (`and initial.parentId` first if `status === 'ACTIVE'`), winner updates with `WHERE id = ? AND version = ?` (`affectedRows === 1`, `version + 1`), loser fails version check (`409`).

**Transaction & Lock Failure Handling ([apiIdempotencyService.js:76-170](file:///D:/keerthik/WORK/sst-backend/src/services/apiIdempotencyService.js#L76-L170)):** Both the `api_idempotency_records` row and business writes execute inside one transaction on `conn`. Any `ApiError`, `ER_LOCK_WAIT_TIMEOUT`, or `ER_LOCK_DEADLOCK` executes `conn.rollback()`, releases `conn`, and returns `4xx`/`409` (`Never` treated as success).

---

## 3. Optional Schema Guards (`PASS`)

**Inspected Implementation ([accountingFoundationModel.js:486-499](file:///D:/keerthik/WORK/sst-backend/src/models/accountingFoundationModel.js#L486-L499)):**
```js
const inspectOptionalTableColumns = async (db, tableName) => {
  if (!/^[a-zA-Z0-9_]+$/.test(tableName)) {
    throw new Error(`Invalid table identifier: ${tableName}`);
  }
  const [tables] = await db.query('SHOW TABLES LIKE ?;', [tableName]);
  if (tables.length === 0) {
    return { exists: false, columns: new Set() };
  }
  const [colRows] = await db.query(`SHOW COLUMNS FROM \`${tableName}\`;`);
  return {
    exists: true,
    columns: new Set(colRows.map((row) => String(row.Field)))
  };
};
```
- **SQL Injection & Schema Binding:** Identifier validated by strict `^[a-zA-Z0-9_]+$` regex; `SHOW TABLES LIKE ?` uses parameterized binding on `conn` (bound to the pool's active `database` in the same session); table/column queries never execute unless `SHOW TABLES` finds the table and `columns.has(...)` matches required columns.
- **Verified Callers:**
  - `updateTaxRate` ([accountingFoundationService.js:1124-1137](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L1124-L1137)): checks `voucher_lines` and `tax_rate_id`; fails safely with `409` (`TAX_RATE_REF_SCHEMA_INCOMPLETE`) when `voucher_lines` exists without `tax_rate_id`; skips cleanly when absent under `007`.
  - `updateAccountingPeriod` ([accountingFoundationService.js:972-993](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L972-L993)): checks `vouchers` and `['voucher_date_ist', 'status']`; fails safely with `409` (`VOUCHER_SCHEMA_INCOMPLETE`) when incomplete; skips cleanly when absent under `007`.
- **Exception Handling:** All thrown `ApiError.conflict` errors execute `conn.rollback()` and `conn.release()` inside `executeWithIdempotency`.

---

## 4. Accounting-Period Safeguards (`PASS`)

- **Lock Order ([accountingFoundationService.js:799-825](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L799-L825)):** Pre-reads `initial` unlocked (`404` if missing), locks `financial_years` (`FOR UPDATE`), then locks `accounting_periods WHERE financial_year_id = ? ORDER BY id ASC FOR UPDATE` — consistent with `updateFinancialYear` (`company_settings -> financial_years -> accounting_periods`) and `createAccountingPeriod` (`financial_years -> accounting_periods`).
- **Lifecycle, Bounds, Overlap & Timestamps ([lines 920-1015](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L920-L1015)):** Enforces immutable dates/code/`financialYearId` (`422`), FY bounds (`409` `PERIOD_OUTSIDE_FY_BOUNDS`), sibling non-overlap (`409` `PERIOD_OVERLAP_CONFLICT`), `CLOSED` FY immutability (`409` `FY_CLOSED_IMMUTABLE`), `CLOSED` period immutability (`409` `PERIOD_CLOSED_IMMUTABLE`), `affectedRows === 1`, and SQL `UTC_TIMESTAMP(3)` on `+00:00` DB sessions.

---

## 5. Test Quality Audit (`PASS` — With Documented Minor Gaps)

Reviewed all 5 integration tests in [tests/migration007.remediation.batch3c.integration.test.js](file:///D:/keerthik/WORK/sst-backend/tests/migration007.remediation.batch3c.integration.test.js) (`lines 288-919`):
- **DB-State Proof Confirmed:** Every scenario queries MariaDB directly (`tax_rates.cess_pct`, `status`, `version`; `account_groups` parent/child `status` and row counts; `ledgers` row counts; `items.tax_rate_id`; `accounting_periods.status`, `version`, `locked_at_utc`; `branch_tax_profiles` count & `version`) rather than checking HTTP status alone, and retries previously blocked commands using the **same `Idempotency-Key`** after clearing the blocker.
- **Confirmed Coverage:**
  - Concurrent deactivation vs `createAccountGroup` & `createLedger` (verified both DB states and response pairs).
  - Concurrent parent deactivation vs child reactivation + reactivation blocked under `INACTIVE` parent & allowed under `ACTIVE` parent.
  - Incomplete temporary `voucher_lines` and `vouchers` tables (`409` + DB unchanged + cleanup drop + retry succeeding).
  - `cessPct` & other immutable fields (`422`), rollback (`cess_pct` & `version` intact), historical inactive tax-rate visibility (`GET /tax-rates` + `?status=INACTIVE`), `PERIOD_OVERLAP_CONFLICT`, same-value `affectedRows === 1`.
- **Minor Remaining Test Gaps:**
  - Explicit `ER_LOCK_WAIT_TIMEOUT` / `ER_LOCK_DEADLOCK` injection against `PATCH /account-groups` or `PATCH /periods` is not forced inside `batch3c.integration.test.js` (real MariaDB timeout/deadlock translation is already proved directly against the shared engine in `tests/gate5.db.integration.test.js`).
  - Rolled-back `account_groups` reactivation failure does not explicitly assert `security_audit_logs` absence (though full transaction rollback prevents partial writes).
  - 3-level nested (`Grandparent -> Parent -> Child`) simultaneous concurrency test is not present (covered inductively by single-row lock + parent-before-child ordering).

---

## 6. Observed Regression & Database Integrity Results

1. **Targeted Batch 3C / 3C-R Suite:**
   - Command: `$env:NODE_ENV='test'; $env:TRUST_PROXY_HOPS='1'; node --test D:\keerthik\WORK\sst-backend\tests\migration007.remediation.batch3c.integration.test.js`
   - Result: **`5/5` passed** (`5` suites, `0` failed, `0` skipped, `4.2s`).
2. **Full Backend Test Suite:**
   - Command: `$env:NODE_ENV='test'; $env:TRUST_PROXY_HOPS='1'; node --test --test-concurrency=1 sst-backend/tests/*.test.js`
   - Result: **`62/62` passed across `18` suites** (`0` failed, `0` cancelled, `0` skipped, `45.9s`).
3. **Android TypeScript Check (`D:\keerthik\WORK\PoultryWholesale`):**
   - Command: `npx tsc --noEmit`
   - Result: Exit code `0`; zero Android files modified.
4. **Local MariaDB (`10.4.32-MariaDB`, `sst_poultry_db`):**
   - Leftover disposable `_sst_*` DBs: **`0`**.
   - Baseline row counts: `users=13`, `account_groups=23`, `tax_rates=7`, `voucher_types=10`, `branches=5`, `farms=4`.
   - Stored SHA-256 Checksums vs On-Disk SQL (`001`–`007`):
     - `001_auth_rbac_foundation.sql`: `match=true` (`bae67e965862bef14639e1171075357b4a9d9a964726e4c11ccfce15571fb830`)
     - `002_auth_refresh_grace.sql`: `match=true` (`d8c04e62a5e989118912ecf285d75479bdf18e01234df9aa6708fed9f32669b`)
     - `003_users_unique_phone.sql`: `match=true` (`f9cbc1274b6f609dbab6ef56846816e487ecf946cc6152cb9e7af6ddfee2a9eb`)
     - `004_auth_session_account_type.sql`: `match=true` (`3c99b7e5627c0ad8869ec5eb6381b73fa0919148c13dd26abae99f40f909c708`)
     - `005_stage1_foundation_masters.sql`: `match=true` (`6c9314e26871c89000113947ed5142af838f6d19fb24ca562a01bef313d980df`)
     - `006_stage2_catalogue_masters.sql`: `match=true` (`2b776caf912683b9007d76aada6af7123afe392aef40140d8452a0b768d63c4a`)
     - `007_company_fy_gst_coa_foundation.sql`: `match=true` (`e4c2cbb4638bb3b88fe42179071579fb137120ba369c3c7c48caac446c53cef6`)
5. **MariaDB `10.5` / Hostinger Production:** **NOT RUN** (excluded by strict audit scope).

---

## Remaining Gaps & Recommendations (Non-Blocking for Batch 3C-R)

1. **`assertLedgerCanDeactivate` ([accountingFoundationService.js:1545-1555](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L1545-L1555)):** Align its conditional `SHOW TABLES LIKE 'voucher_lines'` check to use `inspectOptionalTableColumns(conn, 'voucher_lines')` (`ledger_id`) when implementing Migration `008+` voucher posting (kept untouched in Batch 3C-R as out of scope).
2. **Effective-Dated Tax Rates:** `tax_rates` effective dating (`effective_from` / `effective_to` and overlap rules) remains deferred to separately approved Migration `008+` / CA policy.
3. **Production Engine Verification:** Validate Migration `007` + full accounting foundation against MariaDB `10.5` prior to production cutover.
