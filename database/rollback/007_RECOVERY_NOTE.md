# Migration 007 Partial Failure & Rollback Recovery Note

## Why MariaDB DDL Cannot Be Rolled Back via Single `ROLLBACK;`
In MariaDB `10.4.32` / `10.5`, every `CREATE TABLE` and `ALTER TABLE` causes an implicit commit. Therefore:
1. `database/migrate.js` executes `007_company_fy_gst_coa_foundation.sql` sequentially and **does NOT insert the `schema_migrations` row until all statements succeed**.
2. If any DDL statement fails mid-script, `migrate.js` stops immediately, logs the failing migration filename (`007_company_fy_gst_coa_foundation.sql`) and SQL error, and leaves `schema_migrations` without `007` so re-running is cleanly blocked or inspected first.

## Safe Recovery Procedure for Partial `007` Failure
1. Inspect `SHOW TABLES` and `SHOW COLUMNS FROM branches/suppliers/items` in the target DB to identify which objects were created before the failure.
2. **If zero non-seed business records exist:** either complete the remaining idempotent `CREATE TABLE IF NOT EXISTS` statements manually (using an isolated check) or drop only the partially created `007` objects cleanly in reverse order (`11` tables + `ALTER TABLE DROP` for any added columns/FKs on `branches`/`suppliers`/`items`), leaving `001`–`006` completely untouched.
3. **Never run `007_rollback_company_fy_gst_coa_foundation.sql` automatically against a database containing user-entered financial years, periods, custom ledgers, opening balances, approvals, or mapped suppliers/items.** Always check dependent row counts first (enforced programmatically in `database/rollback/safeRollback007.js`).
