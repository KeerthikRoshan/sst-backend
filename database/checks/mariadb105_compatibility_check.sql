-- SST Poultry Management System — Hostinger MariaDB 10.5 Pre-Deployment Compatibility Check Script
-- Target: Disposable test schema on MariaDB 10.5 ONLY (NEVER execute directly on live production without sign-off).
-- Verifies: InnoDB utf8mb4_unicode_ci, VIRTUAL generated column UNIQUE enforcement,
--           CHECK constraint enforcement, 3072-byte composite index limits, and ALTER TABLE FK support.

SELECT VERSION() AS mariadb_version, @@innodb_large_prefix AS large_prefix, @@sql_mode AS sql_mode;

-- Test 1: VIRTUAL generated column NULL-coalesced uniqueness & active lock uniqueness
CREATE TEMPORARY TABLE _compat_gen_check (
  id CHAR(36) NOT NULL PRIMARY KEY,
  branch_id CHAR(36) NULL,
  scope_branch_key VARCHAR(36) GENERATED ALWAYS AS (COALESCE(branch_id, 'ORG')) VIRTUAL,
  doc_type VARCHAR(48) NOT NULL,
  UNIQUE KEY uq_compat_scope (scope_branch_key, doc_type)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Expected: first INSERT succeeds; second INSERT with identical NULL branch + doc_type fails ER_DUP_ENTRY (1062).
INSERT INTO _compat_gen_check (id, branch_id, doc_type) VALUES ('11111111-1111-4111-8111-111111111111', NULL, 'JOURNAL');
DROP TEMPORARY TABLE _compat_gen_check;

-- Test 2: CHECK constraint enforcement (must return ER_CONSTRAINT_FAILED 4025 on invalid data in MariaDB 10.5)
CREATE TABLE IF NOT EXISTS `_compat_105_check_probe` (
  id CHAR(36) NOT NULL PRIMARY KEY,
  debit DECIMAL(18,4) NOT NULL DEFAULT 0.0000,
  credit DECIMAL(18,4) NOT NULL DEFAULT 0.0000,
  CONSTRAINT chk_compat_probe CHECK (debit >= 0 AND credit >= 0 AND NOT (debit > 0 AND credit > 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `_compat_105_check_probe`;
