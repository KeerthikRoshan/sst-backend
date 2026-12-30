# SST Poultry Farm Management System — Migration 007 Batch 3 Accounting API Contract, Idempotency & Authorization Audit

**Date:** 30 December 2026  
**Project:** `D:\keerthik\WORK\sst-backend` (plus read-only mobile client compatibility check in `D:\keerthik\WORK\PoultryWholesale`)  
**Mode:** Strictly Read-Only Audit *(zero source files, tests, migrations, `.env`, or databases modified)*  
**Final Audit Status:** **`PASS — API AUDIT COMPLETE`**

---

## 1. Audited Surface Summary

- **Mounted Accounting Router:** `/api/v1/accounting` ([src/app.js:88](file:///D:/keerthik/WORK/sst-backend/src/app.js#L88)) → [src/routes/accountingFoundationRoutes.js](file:///D:/keerthik/WORK/sst-backend/src/routes/accountingFoundationRoutes.js) (`23` endpoints: `9` `GET`, `5` `POST`, `2` `PUT`, `7` `PATCH`, `0` `DELETE`).
- **Unexposed / Deferred Migration 007 Surfaces (Confirmed Zero HTTP Routes):**
  - `voucher_types` (`src/routes/` has no `/voucher-types` endpoints yet; prefixes remain `NULL` pending `CLNT-04`).
  - `document_sequences` (`src/routes/` has no `/document-sequences` endpoints yet; sequence allocation awaits Migration `008+` / `CLNT-04`).
  - `accountingBackfillService.runMasterAccountingBackfill` ([src/services/accountingBackfillService.js](file:///D:/keerthik/WORK/sst-backend/src/services/accountingBackfillService.js)): internal/script service only; no HTTP route exposed.
- **Mobile API Client Reviewed:** [PoultryWholesale/src/services/api/client.ts](file:///D:/keerthik/WORK/PoultryWholesale/src/services/api/client.ts) (`apiClient`, `attachSharedInterceptors`, `withCommandConfig`). No accounting screen/API module (`accountingApi.ts`) exists in mobile yet.

---

## 2. Complete Endpoint Matrix (`/api/v1/accounting`)

| Endpoint | Auth (JWT/Bearer) | Exact Permission | Scope | `X-SST: 1` | Idempotency | Validation & Ordering | Pagination | Test Coverage (Existing vs Missing) | Finding |
|---|---|---|---|---|---|---|---|---|---|
| `GET /company-settings` | Bearer (`authenticate`) | `accounting.settings.view` | Org / Perm | Not req (`GET`) | Not req | None needed | N/A (singleton) | **Existing:** `007`, `Batch 2`<br>**Missing:** None critical | **PASS** |
| `PATCH /company-settings` | Bearer (`authenticate`) | `accounting.settings.manage` | Org / Perm | **Req** (`app.js:83` + guard) | Optional (`requireKey: false`) | `updateCompanySettingsRules` (`validator.js:20-32`) | N/A | **Existing:** `007`, `Batch 2`<br>**Missing:** Duplicate retry w/ same `Idempotency-Key`, mismatch `422`, missing `X-SST` | **FAIL** *(Idempotency not mandatory)* |
| `GET /branch-tax-profiles` | Bearer (`authenticate`) | `accounting.settings.view` | Org or `BRANCH` (`ASSIGNED_FARM` `403`) | Not req | Not req | **None** (`query.branchId` unvalidated) | **None** (unbounded) | **Existing:** `Batch 1` (`ASSIGNED_FARM` `403`)<br>**Missing:** Invalid `branchId` UUID, `BRANCH` happy-path list | **FAIL** |
| `PUT /branch-tax-profiles/:branchId` | Bearer (`authenticate`) | `accounting.settings.manage` | `requireBranchScope` + Org/`BRANCH` | **Req** | Optional (`requireKey: false`) | **`requireBranchScope` runs BEFORE `upsertBranchTaxProfileRules`** (`routes.js:33-34`); update missing `version` returns `409` instead of `422`; no GSTIN/state rules | N/A | **Existing:** `007`, `Batch 1`<br>**Missing:** Malformed `:branchId` UUID (`422` vs `404`/`403`), missing/stale `version`, GSTIN mismatch, idempotency | **FAIL** |
| `GET /policy-approvals` | Bearer (`authenticate`) | `accounting.policies.view` | Org / Perm | Not req | Not req | **None** (`query.policyKey` unvalidated) | **None** (unbounded) | **Existing:** Model only (`Batch 1`)<br>**Missing:** All HTTP API, filter & invalid `policyKey` tests | **FAIL** |
| `POST /policy-approvals` | Bearer (`authenticate`) | `accounting.policies.approve` | Org / Perm | **Req** | **Mandatory** (`requireKey: true`, `service.js:472`) | `approvePolicyRules` (`validator.js:46-57`) | N/A | **Existing:** `007`, `Batch 1`<br>**Missing:** Concurrent in-flight same-key `409`, missing `Idempotency-Key` `400` | **PASS** *(minor JS timestamp formatting)* |
| `GET /financial-years` | Bearer (`authenticate`) | `accounting.fy.view` | Org / Perm | Not req | Not req | **None** (`query.status` unvalidated) | **None** (unbounded) | **Existing:** None via HTTP<br>**Missing:** All HTTP list/filter/invalid `status` tests | **FAIL** |
| `POST /financial-years` | Bearer (`authenticate`) | `accounting.fy.manage` | Org / Perm | **Req** | Optional (`requireKey: false`) | `createFyRules` (`validator.js:59-64`) | N/A | **Existing:** `007`, `Batch 1`, `Batch 2`<br>**Missing:** Duplicate retry w/ `Idempotency-Key` & mismatch `422` | **FAIL** *(Idempotency not mandatory)* |
| `PATCH /financial-years/:fyId` | Bearer (`authenticate`) | `accounting.fy.manage` | Org / Perm | **Req** | Optional (`requireKey: false`) | `updateFyRules` (`validator.js:66-73`) | N/A | **Existing:** `Batch 1`<br>**Missing:** Idempotency replay, closed FY `409`, overlap on update `409`, bad UUID `422` | **FAIL** *(Idempotency not mandatory)* |
| `GET /periods` | Bearer (`authenticate`) | `accounting.periods.view` | Org / Perm | Not req | Not req | **None** (`financialYearId`, `status` unvalidated) | **None** (unbounded) | **Existing:** None via HTTP<br>**Missing:** All HTTP list/filter/invalid UUID tests | **FAIL** |
| `POST /periods` | Bearer (`authenticate`) | `accounting.periods.manage` | Org / Perm | **Req** | Optional (`requireKey: false`) | `createPeriodRules` (`validator.js:75-81`) | N/A | **Existing:** `007`, `Batch 1`, `Batch 2`<br>**Missing:** Sequential overlap HTTP test, duplicate retry w/ `Idempotency-Key` | **FAIL** *(Idempotency not mandatory)* |
| `PATCH /periods/:periodId` | Bearer (`authenticate`) | `accounting.periods.manage` | Org / Perm | **Req** | Optional (`requireKey: false`) | `updatePeriodRules` (`validator.js:83-88`) | N/A | **Existing:** `Batch 1` (soft-lock only)<br>**Missing:** Closed-period reopen `409`, stale version `409`, idempotency, `affectedRows` check | **FAIL** *(Idempotency not mandatory)* |
| `GET /tax-rates` | Bearer (`authenticate`) | `accounting.tax.view` | Org / Perm | Not req | Not req | **None** (`status`, `taxability` unvalidated) | **None** (unbounded) | **Existing:** None via HTTP<br>**Missing:** All HTTP list/filter tests | **FAIL** |
| `POST /tax-rates` | Bearer (`authenticate`) | `accounting.tax.manage` | Org / Perm | **Req** | Optional (`requireKey: false`) | `createTaxRateRules` (`validator.js:90-104`) | N/A | **Existing:** `007` (happy path)<br>**Missing:** Sum mismatch `422`, non-taxable >0 `422`, float rejection `422`, idempotency | **FAIL** *(Idempotency not mandatory)* |
| `PATCH /tax-rates/:taxRateId` | Bearer (`authenticate`) | `accounting.tax.manage` | Org / Perm | **Req** | Optional (`requireKey: false`) | `updateTaxRateRules` (`validator.js:106-113`) | N/A | **Existing:** None<br>**Missing:** System tax rate `403`, version `409`, active item ref check, idempotency | **FAIL** |
| `GET /account-groups` | Bearer (`authenticate`) | `accounting.coa.view` | Org / Perm | Not req | Not req | **None** (`status`, `primaryNature` unvalidated) | **None** (unbounded) | **Existing:** None via HTTP<br>**Missing:** All HTTP list/filter tests | **FAIL** |
| `POST /account-groups` | Bearer (`authenticate`) | `accounting.coa.manage` | Org / Perm | **Req** | Optional (`requireKey: false`) | `createAccountGroupRules` (`validator.js:115-123`) | N/A | **Existing:** `007` (happy path)<br>**Missing:** Parent nature mismatch `422`, dup code `409`, idempotency | **FAIL** *(Idempotency not mandatory)* |
| `PATCH /account-groups/:groupId` | Bearer (`authenticate`) | `accounting.coa.manage` | Org / Perm | **Req** | Optional (`requireKey: false`) | `updateAccountGroupRules` (`validator.js:125-131`) | N/A | **Existing:** None<br>**Missing:** System group `403`, version `409`, active child/ledger check, idempotency | **FAIL** |
| `GET /ledgers` | Bearer (`authenticate`) | `accounting.coa.view` | Org or `BRANCH` (shared `NULL` + assigned; `ASSIGNED_FARM` `403`) | Not req | Not req | **None** (`page`/`size`/`UUID`/`enum` silent clamp) | `size` max `100` (`model.js:512`) | **Existing:** `Batch 1` (`ASSIGNED_FARM` `403`)<br>**Missing:** Pagination boundaries (`size=101`, `page=-1`), invalid UUIDs/enums, `BRANCH` filtering | **FAIL** |
| `POST /ledgers` | Bearer (`authenticate`) | `accounting.coa.manage` | Org or `BRANCH` (`ASSIGNED_FARM` `403`) | **Req** | Optional (`requireKey: false`) | `createLedgerRules` (`validator.js:133-146`) | N/A | **Existing:** `007`, `Batch 1`, `Batch 2`<br>**Missing:** Duplicate retry w/ `Idempotency-Key`, invalid `gstin`/`stateCode` | **FAIL** *(Idempotency not mandatory)* |
| `PATCH /ledgers/:ledgerId` | Bearer (`authenticate`) | `accounting.coa.manage` | Org or `BRANCH` (`ASSIGNED_FARM` `403`) | **Req** | Optional (`requireKey: false`) | `updateLedgerRules` (`validator.js:148-155`) | N/A | **Existing:** `Batch 2`<br>**Missing:** Cross-branch `PATCH` `403`, system ledger `403`, version `409`, idempotency | **FAIL** *(Idempotency not mandatory)* |
| `GET /opening-balances` | Bearer (`authenticate`) | `accounting.opening_balances.view` | Org or `BRANCH` (strictly `assignedBranchIds`; `ASSIGNED_FARM` `403`) | Not req | Not req | **None** (`financialYearId`, `branchId` unvalidated) | **None** (unbounded) | **Existing:** `Batch 1` (branch isolation, `ASSIGNED_FARM` `403`)<br>**Missing:** Invalid query UUIDs, `page`/`size` limits | **FAIL** |
| `PUT /opening-balances` | Bearer (`authenticate`) | `accounting.opening_balances.manage` | Org or `BRANCH` (`ASSIGNED_FARM` `403`) | **Req** | **Mandatory** (`requireKey: true`, `service.js:1511`) | `upsertOpeningBalanceRules` (`validator.js:157-167`); minor oracle: `getLedgerById` precedes `assertBranchWritableByActor` | N/A | **Existing:** `007`, `Batch 1`, `Batch 2`<br>**Missing:** Concurrent identical `Idempotency-Key` `409`, missing `X-SST`, `LOCKED_BALANCED` HTTP test | **FAIL** *(check ordering minor oracle)* |

---

## 3. Audit Findings by Severity (Exact File & Line References)

### High Findings

1. **Inconsistent `Idempotency-Key` Enforcement Across `12 / 14` Accounting Write Endpoints**
   - **Location:** [accountingFoundationService.js:19-44](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L19-L44) (`runAtomicCommand`), vs callers at lines `209`, `309`, `555`, `598`, `769`, `863`, `926`, `965`, `1018`, `1219`, `1347` (all omit `{ requireKey: true }`).
   - **Detail:** Only `approvePolicy` (`line 472`) and `upsertOpeningBalanceDraft` (`line 1511`) enforce `requireKey: true`. Retrying `POST /financial-years`, `POST /periods`, `POST /tax-rates`, `POST /account-groups`, or `POST /ledgers` after a dropped response without an `Idempotency-Key` produces `409` duplicate errors instead of replaying `201`; retrying `PATCH`/`PUT` produces `409` version mismatches instead of replaying `200`.

2. **Mobile Client Sends `Idempotency-Key` Opt-In Only (`withCommandConfig`), Risking `400` Failures**
   - **Location:** [PoultryWholesale/src/services/api/client.ts:154-160](file:///D:/keerthik/WORK/PoultryWholesale/src/services/api/client.ts#L154-L160) & `lines 266-278`.
   - **Detail:** The Axios request interceptor adds `X-SST: 1` automatically for all `POST|PUT|PATCH|DELETE` calls, **but does NOT auto-generate `Idempotency-Key`**. Callers must manually pass `withCommandConfig(...)`. Any future accounting UI screen calling `apiClient.post('/accounting/policy-approvals', ...)` or `apiClient.put('/accounting/opening-balances', ...)` without `withCommandConfig()` will immediately receive `400 Header Idempotency-Key must be a valid UUID.` (On 401 refresh retry at `lines 195-210`, any `Idempotency-Key` already present in `originalConfig.headers` is preserved cleanly.)

3. **Validator / Middleware Ordering Defect on `PUT /branch-tax-profiles/:branchId`**
   - **Location:** [accountingFoundationRoutes.js:31-38](file:///D:/keerthik/WORK/sst-backend/src/routes/accountingFoundationRoutes.js#L31-L38), [authMiddleware.js:126-156](file:///D:/keerthik/WORK/sst-backend/src/middleware/authMiddleware.js#L126-L156), [accountingFoundationValidator.js:34-44](file:///D:/keerthik/WORK/sst-backend/src/validators/accountingFoundationValidator.js#L34-L44).
   - **Detail:** `requireBranchScope('branchId')` executes **before** `upsertBranchTaxProfileRules` (`param('branchId').isUUID()`). Sending a malformed `:branchId` triggers a DB query first and returns `404` (`ORGANIZATION`) or `403` (`BRANCH`) instead of `422 Unprocessable Entity`.

4. **Missing Query Parameter Validation Across All `GET` Endpoints**
   - **Location:** [accountingFoundationRoutes.js:27-69](file:///D:/keerthik/WORK/sst-backend/src/routes/accountingFoundationRoutes.js#L27-L69), [accountingFoundationValidator.js](file:///D:/keerthik/WORK/sst-backend/src/validators/accountingFoundationValidator.js), [accountingFoundationService.js:1049-1050](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L1049-L1050), [accountingFoundationModel.js:512-513](file:///D:/keerthik/WORK/sst-backend/src/models/accountingFoundationModel.js#L512-L513).
   - **Detail:** Zero `query(...)` validators exist. Invalid UUIDs (`branchId`, `financialYearId`, `groupId`), invalid enums (`policyKey`, `status`, `taxability`, `primaryNature`, `ledgerRole`), negative `page`, and `size > 100` / non-numeric `page` silently return `200 []` or silently clamp via `Math.min(100, Math.max(1, Number(size) || 100))` instead of failing cleanly with `422`.

### Medium Findings

1. **Unbounded Result Sets on `7 / 8` Accounting List Endpoints**
   - **Location:** [accountingFoundationModel.js:194-240](file:///D:/keerthik/WORK/sst-backend/src/models/accountingFoundationModel.js#L194-L240), `372-460`, `555-580` (`listBranchTaxProfiles`, `listPolicyApprovals`, `listFinancialYears`, `listAccountingPeriods`, `listTaxRates`, `listAccountGroups`, `listOpeningBalances`). Only `listLedgers` (`lines 511-536`) is paginated.
2. **Branch Tax Profile Validation & Version Inconsistencies (`upsertBranchTaxProfile`)**
   - **Location:** [accountingFoundationService.js:306-360](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L306-L360).
   - **Detail:** Missing `version` on updating an existing profile throws `409 Conflict` (`line 337`) instead of `422`; `UPDATE branch_tax_profiles` (`lines 340-345`) lacks `affectedRows === 1` verification; and unlike company settings, `upsertBranchTaxProfile` lacks checks preventing clearing configured `gstin`/`stateCode`, reverting `gstRegistrationType` to `UNCONFIGURED`, or saving mismatched `stateCode` vs `gstin`.
3. **Cross-Branch Ledger Status Oracle in `upsertOpeningBalanceDraft`**
   - **Location:** [accountingFoundationService.js:1412-1416](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L1412-L1416).
   - **Detail:** `getLedgerById` and `assertLedgerEligibleForOpeningBalance` execute *before* `assertBranchWritableByActor(conn, actor, branchId)`. A branch user submitting an unauthorized `branchId` with a probing `ledgerId` learns whether the ledger is inactive/system/P&L (`400`/`422`) before hitting `403`.
4. **Missing `FOR UPDATE`, `affectedRows === 1`, & Active-Reference Deactivation Checks in `updateTaxRate`, `updateAccountGroup`, `updateAccountingPeriod`**
   - **Location:** [accountingFoundationService.js:796-830](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L796-L830), `926-957`, `1008-1041`.
   - **Detail:** `updateTaxRate` and `updateAccountGroup` read `current` without `FOR UPDATE`, none of the three check `affectedRows === 1`, `updateAccountGroup` does not block deactivating a parent group with active child groups or ledgers, and `updateTaxRate` does not block deactivating a tax rate referenced by active `items`.
5. **JS Timestamp Formatting Instead of SQL `UTC_TIMESTAMP(3)` + `api_idempotency_records.request_path` `VARCHAR(255)`**
   - **Location:** `approvePolicy` ([accountingFoundationService.js:441](file:///D:/keerthik/WORK/sst-backend/src/services/accountingFoundationService.js#L441)), `updateAccountingPeriod` (`line 814`), `runAtomicCommand` (`line 29`), [001_auth_rbac_foundation.sql:285](file:///D:/keerthik/WORK/sst-backend/database/migrations/001_auth_rbac_foundation.sql#L285).
   - **Detail:** Secondary approval & period lock timestamps format via `new Date().toISOString().slice(0, 23).replace('T', ' ')` rather than `UTC_TIMESTAMP(3)`. Additionally, storing `req.originalUrl` into `request_path VARCHAR(255)` could trigger `ER_DATA_TOO_LONG` (`400`) if long query strings are ever attached to write requests.

### Low Findings & Verified Controls (`PASS`)

- **Mixed `400` vs `422` for Foreign-Key Reference Lookups:** Missing/inactive `groupId`, `parentId`, `financialYearId`, `branchId`, `ledgerId`, `effectiveFromFyId` return `400`, whereas Batch 1/2 domain checks return `422` or `409` with `{ code }` details in `errors`.
- **Idempotency Core Engine (`PASS`):** `executeWithIdempotency` ([apiIdempotencyService.js:76-170](file:///D:/keerthik/WORK/sst-backend/src/services/apiIdempotencyService.js#L76-L170)) cleanly combines the `api_idempotency_records` row and business write in one transaction, rolls back uncommitted reservations on any error (zero poisoned error records), rejects key+payload mismatches with `422`, and rejects concurrent in-flight keys with `409`. Zero `GET` routes require idempotency keys.
- **Authorization & Headers (`PASS`):** `authenticate`, `requirePermission`, `requireSstWriteHeader` (`X-SST: 1`), `SUPER_ADMIN` wildcard bypass, `ASSIGNED_FARM` denial, and `FARMER`/`SUPERVISOR` `0`-grant isolation are all verified.

---

## 4. Test-Gap Report (Missing Coverage Across Accounting APIs)

1. **Duplicate Write & Same-Key Payload-Mismatch Tests:** Missing HTTP idempotency replay / mismatch (`422`) tests for the 12 non-mandatory write endpoints (`company-settings`, `branch-tax-profiles`, `financial-years`, `periods`, `tax-rates`, `account-groups`, `ledgers`), and missing **concurrent identical `Idempotency-Key` (`409` in-flight)** HTTP test on `POST /policy-approvals` and `PUT /opening-balances`.
2. **Missing / Malformed `X-SST` Header Tests on Accounting Routes:** None of the `migration007*` suites omit or corrupt `X-SST: 1` against `/api/v1/accounting/*` (relying solely on generic coverage in `clientContext.test.js`).
3. **Full HTTP Coverage Gaps:** `GET /policy-approvals`, `GET /financial-years`, `GET /periods`, `GET /tax-rates`, `PATCH /tax-rates/:taxRateId`, `GET /account-groups`, and `PATCH /account-groups/:groupId` currently have **zero** HTTP endpoint integration tests.
4. **Query Validation & Pagination Tests:** No tests pass invalid UUIDs, invalid enums, negative `page`, or `size=101` / `size=0` to any accounting `GET` route.
5. **Authorization / Scope Gaps:** Missing cross-branch `PATCH /ledgers/:ledgerId` `403` test, missing malformed `:branchId` UUID test on `PUT /branch-tax-profiles/:branchId`, and missing branch-scoped test for `GET /branch-tax-profiles` happy-path return.
6. **Invalid State Transitions & Validation Tests:** Missing HTTP tests for `PATCH /periods/:periodId` `CLOSED -> OPEN` `409`, `POST /tax-rates` rate-sum mismatch / JS-float `422`, `POST /account-groups` cross-nature parent mismatch `422`, `PUT /opening-balances` when `opening_balances_status = 'LOCKED_BALANCED'` `409`, and `PUT /branch-tax-profiles/:branchId` missing/stale `version` `409`.

---

## 5. Proposed Remediation Sequence (Wait for Approval Before Implementing)

1. **Mobile Client & Write Idempotency Standardization:**
   - Decide policy (keep `Idempotency-Key` mandatory on all accounting `POST`/`PUT`/`PATCH` routes or `POST`+critical `PUT`/`PATCH` only) and update `runAtomicCommand` + [client.ts](file:///D:/keerthik/WORK/PoultryWholesale/src/services/api/client.ts) (`auto` key injection on writes unless supplied, if approved for mobile) — without breaking existing non-accounting Stage 1/2 mobile or backend tests.
2. **Route Ordering & `PUT /branch-tax-profiles/:branchId` Parity:**
   - Reorder `upsertBranchTaxProfileRules` **before** `requireBranchScope('branchId')` in [accountingFoundationRoutes.js:31-38](file:///D:/keerthik/WORK/sst-backend/src/routes/accountingFoundationRoutes.js#L31-L38); normalize missing `version` (`422`), `affectedRows === 1`, and apply branch GSTIN consistency rules aligned with Batch 2 company identity rules.
3. **Query Validators, Bounded Pagination & Oracle Fix:**
   - Add `query(...)` `express-validator` rules (`accountingFoundationValidator.js`) across all 8 filterable `GET` routes; paginate unbounded lists consistently (with capped `size` and clear pagination envelope); reorder `assertBranchWritableByActor` before `getLedgerById` in `upsertOpeningBalanceDraft`.
4. **Master Update Integrity & Timestamps:**
   - Add `FOR UPDATE`, `affectedRows === 1`, and active-reference deactivation checks to `updateTaxRate` and `updateAccountGroup`; align JS `secondaryApprovedAtUtc` / `lockedAtUtc` strings to SQL `UTC_TIMESTAMP(3)`.
5. **Test-Gap Closure Suite:**
   - Create a dedicated disposable-DB Batch 3 integration test covering all untested endpoints, header/idempotency/concurrency cases, invalid queries, pagination boundaries, cross-branch `PATCH` `403`, and invalid transitions.

---

## 6. Unresolved Business-Rule Questions

1. Should `Idempotency-Key` be mandatory across **all** 14 accounting write endpoints (`POST`, `PUT`, and `PATCH`), or only `POST` + critical `PUT` endpoints?
2. Should `PUT /branch-tax-profiles/:branchId` follow the identical non-clearing / non-downgrade GST rules as `PATCH /company-settings`, and what is the approved workflow when a company or branch legitimately surrenders or upgrades a GSTIN (`REGULAR` ↔ `COMPOSITION` ↔ `UNREGISTERED`)?
3. Under what exact authorization/lifecycle rules may a `SOFT_LOCKED` or `CLOSED` accounting period be modified or reopened, and when should `updateAccountGroup` / `updateTaxRate` block deactivation?
4. When `GET` list endpoints (`policy-approvals`, `financial-years`, `periods`, `tax-rates`, `account-groups`, `opening-balances`) are paginated, do existing/planned UI consumers expect `{ items, page, size, totalItems, totalPages }` (matching `GET /ledgers`) or non-breaking wrapped metadata?
5. When are `voucher_types`, `document_sequences` (`CLNT-04`), and admin HTTP triggers for `accountingBackfillService` scheduled for exposure (Migration `008+` vs Batch 3)?
