-- SST Poultry Farm Management System — Production Schema Initialization (Stages 1 & 2)
-- Derived strictly from migrations 001 through 006 and migrate.js (schema_migrations).
-- Target Engines: MariaDB 10.4+ (tested on 10.4.32-MariaDB) / MySQL 8.0.16+ (InnoDB, utf8mb4_unicode_ci)
-- Timezone / Precision Policy:
--   - Application database pool enforces SET time_zone = '+00:00' and dateStrings: true.
--   - All UTC audit/session timestamps use DATETIME(3); IST business dates use DATE.
--   - Precision-sensitive quantities use DECIMAL(18,3).
-- Import Notes:
--   - Contains SCHEMA DDL ONLY (zero seed/dev users, passwords, credentials, or secrets).
--   - Does NOT execute CREATE DATABASE or USE so Hostinger hPanel / phpMyAdmin pre-selected DBs work cleanly.
--   - Ordered parent-before-child so all foreign keys succeed with FOREIGN_KEY_CHECKS = 1.
--   - After importing into an empty Hostinger database, run the documented post-import RBAC seed
--     and migration-tracking procedure (do not skip roles/permissions initialization).

SET NAMES utf8mb4;
SET time_zone = '+00:00';
SET sql_mode = 'STRICT_TRANS_TABLES,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION';

-- ---------------------------------------------------------------------------
-- 1. Migration Tracking Table (Created by database/migrate.js)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(255) NOT NULL,
  `checksum_sha256` CHAR(64) NOT NULL,
  `applied_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `name` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- 2. Geographic & Organization Masters (Migrations 001 & 005)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `regions` (
  `id` CHAR(36) NOT NULL,
  `code` VARCHAR(32) NOT NULL,
  `name` VARCHAR(120) NOT NULL,
  `status` ENUM('ACTIVE', 'INACTIVE') NOT NULL DEFAULT 'ACTIVE',
  `version` INT NOT NULL DEFAULT 1,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_regions_code` (`code`),
  KEY `idx_regions_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `farm_categories` (
  `id` CHAR(36) NOT NULL,
  `code` VARCHAR(32) NOT NULL,
  `name` VARCHAR(120) NOT NULL,
  `description` VARCHAR(255) NULL,
  `status` ENUM('ACTIVE', 'INACTIVE') NOT NULL DEFAULT 'ACTIVE',
  `version` INT NOT NULL DEFAULT 1,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_farm_categories_code` (`code`),
  KEY `idx_farm_categories_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `branches` (
  `id` CHAR(36) NOT NULL,
  `code` VARCHAR(32) NOT NULL,
  `name` VARCHAR(120) NOT NULL,
  `region_id` CHAR(36) NULL,
  `status` ENUM('ACTIVE', 'INACTIVE') NOT NULL DEFAULT 'ACTIVE',
  `version` INT NOT NULL DEFAULT 1,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_branches_code` (`code`),
  KEY `idx_branches_status` (`status`),
  KEY `idx_branches_region` (`region_id`),
  CONSTRAINT `fk_branches_region` FOREIGN KEY (`region_id`) REFERENCES `regions` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `farms` (
  `id` CHAR(36) NOT NULL,
  `branch_id` CHAR(36) NOT NULL,
  `region_id` CHAR(36) NULL,
  `category_id` CHAR(36) NULL,
  `code` VARCHAR(40) NOT NULL,
  `name` VARCHAR(160) NOT NULL,
  `owner_name` VARCHAR(160) NULL,
  `contact_phone` VARCHAR(32) NULL,
  `address` VARCHAR(255) NULL,
  `capacity_birds` INT UNSIGNED NOT NULL DEFAULT 0,
  `registration_date` DATE NULL,
  `status` ENUM('ACTIVE', 'INACTIVE') NOT NULL DEFAULT 'ACTIVE',
  `version` INT NOT NULL DEFAULT 1,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_farms_code` (`code`),
  UNIQUE KEY `uq_farms_branch_farm` (`branch_id`, `id`),
  KEY `idx_farms_status` (`status`),
  KEY `idx_farms_branch_status` (`branch_id`, `status`),
  KEY `idx_farms_region` (`region_id`),
  KEY `idx_farms_category` (`category_id`),
  CONSTRAINT `fk_farms_branch` FOREIGN KEY (`branch_id`) REFERENCES `branches` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_farms_region` FOREIGN KEY (`region_id`) REFERENCES `regions` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_farms_category` FOREIGN KEY (`category_id`) REFERENCES `farm_categories` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- 3. RBAC & Identity Tables (Migrations 001 & 003)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `roles` (
  `id` CHAR(36) NOT NULL,
  `code` VARCHAR(64) NOT NULL,
  `name` VARCHAR(120) NOT NULL,
  `description` VARCHAR(255) NULL,
  `is_wildcard_admin` TINYINT(1) NOT NULL DEFAULT 0,
  `scope_mode` ENUM('ORGANIZATION', 'BRANCH', 'ASSIGNED_FARM') NOT NULL DEFAULT 'ASSIGNED_FARM',
  `is_system` TINYINT(1) NOT NULL DEFAULT 1,
  `status` ENUM('ACTIVE', 'INACTIVE') NOT NULL DEFAULT 'ACTIVE',
  `version` INT NOT NULL DEFAULT 1,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_roles_code` (`code`),
  KEY `idx_roles_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `permissions` (
  `id` CHAR(36) NOT NULL,
  `perm_key` VARCHAR(120) NOT NULL,
  `resource` VARCHAR(64) NOT NULL,
  `action` VARCHAR(64) NOT NULL,
  `description` VARCHAR(255) NULL,
  `is_sensitive` TINYINT(1) NOT NULL DEFAULT 0,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_permissions_key` (`perm_key`),
  KEY `idx_permissions_resource` (`resource`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `role_permissions` (
  `role_id` CHAR(36) NOT NULL,
  `permission_id` CHAR(36) NOT NULL,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`role_id`, `permission_id`),
  KEY `fk_rp_permission` (`permission_id`),
  CONSTRAINT `fk_rp_role` FOREIGN KEY (`role_id`) REFERENCES `roles` (`id`)
    ON UPDATE RESTRICT ON DELETE CASCADE,
  CONSTRAINT `fk_rp_permission` FOREIGN KEY (`permission_id`) REFERENCES `permissions` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `users` (
  `id` CHAR(36) NOT NULL,
  `username` VARCHAR(80) NOT NULL,
  `full_name` VARCHAR(160) NOT NULL,
  `phone` VARCHAR(32) NULL,
  `email` VARCHAR(160) NULL,
  `password_hash` VARCHAR(255) NOT NULL,
  `role_id` CHAR(36) NOT NULL,
  `primary_branch_id` CHAR(36) NULL,
  `status` ENUM('ACTIVE', 'DISABLED') NOT NULL DEFAULT 'ACTIVE',
  `must_change_password` TINYINT(1) NOT NULL DEFAULT 0,
  `authenticator_opt_out` TINYINT(1) NOT NULL DEFAULT 0,
  `authenticator_opt_out_reason` VARCHAR(255) NULL,
  `password_changed_at_utc` DATETIME(3) NULL,
  `disabled_at_utc` DATETIME(3) NULL,
  `version` INT NOT NULL DEFAULT 1,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_users_username` (`username`),
  UNIQUE KEY `uq_users_phone` (`phone`),
  KEY `idx_users_role_status` (`role_id`, `status`),
  KEY `idx_users_primary_branch` (`primary_branch_id`),
  CONSTRAINT `fk_users_role` FOREIGN KEY (`role_id`) REFERENCES `roles` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_users_primary_branch` FOREIGN KEY (`primary_branch_id`) REFERENCES `branches` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- 4. User Scopes, Farm Assignments, Visits & Activities (Migrations 001 & 005)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `user_branch_assignments` (
  `user_id` CHAR(36) NOT NULL,
  `branch_id` CHAR(36) NOT NULL,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `assigned_by_user_id` CHAR(36) NULL,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`user_id`, `branch_id`),
  KEY `idx_uba_branch_active` (`branch_id`, `is_active`),
  KEY `fk_uba_assigned_by` (`assigned_by_user_id`),
  CONSTRAINT `fk_uba_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE CASCADE,
  CONSTRAINT `fk_uba_branch` FOREIGN KEY (`branch_id`) REFERENCES `branches` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_uba_assigned_by` FOREIGN KEY (`assigned_by_user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `user_farm_assignments` (
  `user_id` CHAR(36) NOT NULL,
  `farm_id` CHAR(36) NOT NULL,
  `branch_id` CHAR(36) NOT NULL,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `assigned_by_user_id` CHAR(36) NULL,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`user_id`, `farm_id`),
  KEY `idx_ufa_farm_active` (`farm_id`, `is_active`),
  KEY `idx_ufa_branch_farm` (`branch_id`, `farm_id`),
  KEY `fk_ufa_assigned_by` (`assigned_by_user_id`),
  CONSTRAINT `fk_ufa_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE CASCADE,
  CONSTRAINT `fk_ufa_farm_branch` FOREIGN KEY (`branch_id`, `farm_id`) REFERENCES `farms` (`branch_id`, `id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_ufa_assigned_by` FOREIGN KEY (`assigned_by_user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `farm_supervisor_assignments` (
  `farm_id` CHAR(36) NOT NULL,
  `branch_id` CHAR(36) NOT NULL,
  `user_id` CHAR(36) NOT NULL,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `assigned_by_user_id` CHAR(36) NULL,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`farm_id`, `user_id`),
  KEY `idx_fsa_user_active` (`user_id`, `is_active`),
  KEY `idx_fsa_branch_farm` (`branch_id`, `farm_id`),
  KEY `fk_fsa_assigned_by` (`assigned_by_user_id`),
  CONSTRAINT `fk_fsa_farm_branch` FOREIGN KEY (`branch_id`, `farm_id`) REFERENCES `farms` (`branch_id`, `id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_fsa_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE CASCADE,
  CONSTRAINT `fk_fsa_assigned_by` FOREIGN KEY (`assigned_by_user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `farm_visits` (
  `id` CHAR(36) NOT NULL,
  `branch_id` CHAR(36) NOT NULL,
  `farm_id` CHAR(36) NOT NULL,
  `visitor_user_id` CHAR(36) NOT NULL,
  `visit_date_ist` DATE NOT NULL,
  `purpose` VARCHAR(255) NOT NULL,
  `status` ENUM('SCHEDULED', 'COMPLETED', 'CANCELLED') NOT NULL DEFAULT 'SCHEDULED',
  `notes` TEXT NULL,
  `version` INT NOT NULL DEFAULT 1,
  `created_by_user_id` CHAR(36) NOT NULL,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `idx_fv_farm_date` (`farm_id`, `visit_date_ist`),
  KEY `idx_fv_branch_farm` (`branch_id`, `farm_id`),
  KEY `idx_fv_visitor` (`visitor_user_id`, `visit_date_ist`),
  KEY `fk_fv_creator` (`created_by_user_id`),
  CONSTRAINT `fk_fv_farm_branch` FOREIGN KEY (`branch_id`, `farm_id`) REFERENCES `farms` (`branch_id`, `id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_fv_visitor` FOREIGN KEY (`visitor_user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_fv_creator` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `farm_activities` (
  `id` CHAR(36) NOT NULL,
  `branch_id` CHAR(36) NOT NULL,
  `farm_id` CHAR(36) NOT NULL,
  `visit_id` CHAR(36) NULL,
  `activity_type` VARCHAR(80) NOT NULL,
  `activity_date_ist` DATE NOT NULL,
  `title` VARCHAR(160) NOT NULL,
  `notes` TEXT NULL,
  `status` ENUM('DRAFT', 'FINAL') NOT NULL DEFAULT 'DRAFT',
  `finalized_at_utc` DATETIME(3) NULL,
  `finalized_by_user_id` CHAR(36) NULL,
  `created_by_user_id` CHAR(36) NOT NULL,
  `version` INT NOT NULL DEFAULT 1,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `idx_fa_farm_date` (`farm_id`, `activity_date_ist`),
  KEY `idx_fa_branch_farm_status` (`branch_id`, `farm_id`, `status`),
  KEY `fk_fa_visit` (`visit_id`),
  KEY `fk_fa_creator` (`created_by_user_id`),
  KEY `fk_fa_finalizer` (`finalized_by_user_id`),
  CONSTRAINT `fk_fa_farm_branch` FOREIGN KEY (`branch_id`, `farm_id`) REFERENCES `farms` (`branch_id`, `id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_fa_visit` FOREIGN KEY (`visit_id`) REFERENCES `farm_visits` (`id`)
    ON UPDATE RESTRICT ON DELETE SET NULL,
  CONSTRAINT `fk_fa_creator` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_fa_finalizer` FOREIGN KEY (`finalized_by_user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- 5. Sessions, Security Recovery, Idempotency & Audit (Migrations 001, 002 & 004)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `auth_sessions` (
  `id` CHAR(36) NOT NULL,
  `user_id` CHAR(36) NOT NULL,
  `token_family_id` CHAR(36) NOT NULL,
  `access_token_hash` CHAR(64) NOT NULL,
  `refresh_token_hash` CHAR(64) NOT NULL,
  `client_type` VARCHAR(32) NULL,
  `account_type` VARCHAR(32) NULL,
  `access_expires_at_utc` DATETIME(3) NOT NULL,
  `refresh_expires_at_utc` DATETIME(3) NOT NULL,
  `rotated_from_session_id` CHAR(36) NULL,
  `rotated_to_session_id` CHAR(36) NULL,
  `consumed_at_utc` DATETIME(3) NULL,
  `revoked_at_utc` DATETIME(3) NULL,
  `revoke_reason` VARCHAR(120) NULL,
  `grace_replay_expires_at_utc` DATETIME(3) NULL,
  `grace_replay_encrypted_payload` TEXT NULL,
  `grace_replay_count` INT NOT NULL DEFAULT 0,
  `last_seen_at_utc` DATETIME(3) NULL,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_sessions_access_hash` (`access_token_hash`),
  UNIQUE KEY `uq_sessions_refresh_hash` (`refresh_token_hash`),
  KEY `idx_sessions_user_active` (`user_id`, `revoked_at_utc`),
  KEY `idx_sessions_family` (`token_family_id`),
  KEY `idx_sessions_rotated_to` (`rotated_to_session_id`),
  CONSTRAINT `fk_sessions_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `user_mfa_state` (
  `user_id` CHAR(36) NOT NULL,
  `status` ENUM('NOT_ENROLLED', 'PENDING_ENROLLMENT', 'ENROLLED', 'DISABLED') NOT NULL DEFAULT 'NOT_ENROLLED',
  `encrypted_secret_pending` TEXT NULL,
  `setup_proof_hash` CHAR(64) NULL,
  `pending_expires_at_utc` DATETIME(3) NULL,
  `encrypted_secret_active` TEXT NULL,
  `last_accepted_step` BIGINT NULL,
  `enrolled_at_utc` DATETIME(3) NULL,
  `disabled_at_utc` DATETIME(3) NULL,
  `updated_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`user_id`),
  CONSTRAINT `fk_mfa_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `temporary_credentials` (
  `id` CHAR(36) NOT NULL,
  `target_user_id` CHAR(36) NOT NULL,
  `issued_by_user_id` CHAR(36) NOT NULL,
  `encrypted_once_payload` TEXT NULL,
  `reveal_expires_at_utc` DATETIME(3) NOT NULL,
  `revealed_at_utc` DATETIME(3) NULL,
  `consumed_at_utc` DATETIME(3) NULL,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `idx_temp_cred_target` (`target_user_id`, `created_at_utc`),
  KEY `fk_tc_issued_by` (`issued_by_user_id`),
  CONSTRAINT `fk_tc_target_user` FOREIGN KEY (`target_user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE CASCADE,
  CONSTRAINT `fk_tc_issued_by` FOREIGN KEY (`issued_by_user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `password_recovery_tokens` (
  `id` CHAR(36) NOT NULL,
  `user_id` CHAR(36) NOT NULL,
  `issued_by_user_id` CHAR(36) NOT NULL,
  `token_hash` CHAR(64) NOT NULL,
  `case_reference` VARCHAR(120) NULL,
  `expires_at_utc` DATETIME(3) NOT NULL,
  `consumed_at_utc` DATETIME(3) NULL,
  `revoked_at_utc` DATETIME(3) NULL,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_recovery_token_hash` (`token_hash`),
  KEY `idx_recovery_user` (`user_id`, `expires_at_utc`),
  KEY `fk_prt_issuer` (`issued_by_user_id`),
  CONSTRAINT `fk_prt_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE CASCADE,
  CONSTRAINT `fk_prt_issuer` FOREIGN KEY (`issued_by_user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `admin_protected_visits` (
  `id` CHAR(36) NOT NULL,
  `user_id` CHAR(36) NOT NULL,
  `page_key` VARCHAR(120) NOT NULL,
  `status` ENUM('ACTIVE', 'ENDED', 'EXPIRED') NOT NULL DEFAULT 'ACTIVE',
  `started_at_utc` DATETIME(3) NOT NULL,
  `expires_at_utc` DATETIME(3) NOT NULL,
  `ended_at_utc` DATETIME(3) NULL,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `idx_apv_user_status` (`user_id`, `status`, `expires_at_utc`),
  CONSTRAINT `fk_apv_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `admin_custodians` (
  `admin_user_id` CHAR(36) NOT NULL,
  `custodian_user_id` CHAR(36) NOT NULL,
  `assigned_by_user_id` CHAR(36) NOT NULL,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`admin_user_id`),
  KEY `idx_custodian_user` (`custodian_user_id`, `is_active`),
  KEY `fk_ac_assigned_by` (`assigned_by_user_id`),
  CONSTRAINT `chk_custodian_distinct` CHECK (`admin_user_id` <> `custodian_user_id`),
  CONSTRAINT `fk_ac_admin` FOREIGN KEY (`admin_user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE CASCADE,
  CONSTRAINT `fk_ac_custodian` FOREIGN KEY (`custodian_user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_ac_assigned_by` FOREIGN KEY (`assigned_by_user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `admin_recovery_cases` (
  `id` CHAR(36) NOT NULL,
  `target_admin_user_id` CHAR(36) NOT NULL,
  `custodian_user_id` CHAR(36) NOT NULL,
  `initiated_by_user_id` CHAR(36) NOT NULL,
  `case_reference` VARCHAR(120) NOT NULL,
  `status` ENUM('PENDING_APPROVAL', 'APPROVED', 'CONFIRMED', 'EXPIRED', 'CANCELLED') NOT NULL DEFAULT 'PENDING_APPROVAL',
  `approval_token_hash` CHAR(64) NULL,
  `approved_at_utc` DATETIME(3) NULL,
  `approval_expires_at_utc` DATETIME(3) NULL,
  `replacement_deadline_utc` DATETIME(3) NULL,
  `confirmed_at_utc` DATETIME(3) NULL,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_arc_case_ref` (`case_reference`),
  KEY `idx_arc_target_status` (`target_admin_user_id`, `status`),
  KEY `fk_arc_custodian` (`custodian_user_id`),
  KEY `fk_arc_initiator` (`initiated_by_user_id`),
  CONSTRAINT `chk_arc_custodian_distinct` CHECK (`target_admin_user_id` <> `custodian_user_id`),
  CONSTRAINT `fk_arc_target` FOREIGN KEY (`target_admin_user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE CASCADE,
  CONSTRAINT `fk_arc_custodian` FOREIGN KEY (`custodian_user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_arc_initiator` FOREIGN KEY (`initiated_by_user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `api_idempotency_records` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `user_id` VARCHAR(64) NOT NULL,
  `idempotency_key` CHAR(36) NOT NULL,
  `http_method` VARCHAR(10) NOT NULL,
  `request_path` VARCHAR(255) NOT NULL,
  `request_hash` CHAR(64) NOT NULL,
  `response_status` INT NULL,
  `response_body` LONGTEXT NULL,
  `created_at` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_idemp` (`user_id`, `idempotency_key`, `http_method`, `request_path`),
  KEY `idx_idemp_created` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `security_audit_logs` (
  `id` CHAR(36) NOT NULL,
  `actor_user_id` CHAR(36) NULL,
  `target_user_id` CHAR(36) NULL,
  `branch_id` CHAR(36) NULL,
  `farm_id` CHAR(36) NULL,
  `event_type` VARCHAR(80) NOT NULL,
  `outcome` VARCHAR(32) NOT NULL,
  `metadata_json` LONGTEXT NULL,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `idx_sal_event_time` (`event_type`, `created_at_utc`),
  KEY `idx_sal_actor` (`actor_user_id`, `created_at_utc`),
  KEY `idx_sal_target` (`target_user_id`, `created_at_utc`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- 6. Stage 2 Catalogue & Purchasing Masters (Migration 006)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `suppliers` (
  `id` CHAR(36) NOT NULL,
  `branch_id` CHAR(36) NULL,
  `code` VARCHAR(40) NOT NULL,
  `name` VARCHAR(160) NOT NULL,
  `contact_person` VARCHAR(160) NULL,
  `phone` VARCHAR(32) NULL,
  `email` VARCHAR(160) NULL,
  `address` VARCHAR(255) NULL,
  `status` ENUM('ACTIVE', 'INACTIVE') NOT NULL DEFAULT 'ACTIVE',
  `version` INT NOT NULL DEFAULT 1,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_suppliers_code` (`code`),
  KEY `idx_suppliers_status` (`status`),
  KEY `idx_suppliers_branch` (`branch_id`),
  CONSTRAINT `fk_suppliers_branch` FOREIGN KEY (`branch_id`) REFERENCES `branches` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `item_categories` (
  `id` CHAR(36) NOT NULL,
  `code` VARCHAR(40) NOT NULL,
  `name` VARCHAR(120) NOT NULL,
  `description` VARCHAR(255) NULL,
  `parent_id` CHAR(36) NULL,
  `status` ENUM('ACTIVE', 'INACTIVE') NOT NULL DEFAULT 'ACTIVE',
  `version` INT NOT NULL DEFAULT 1,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_item_categories_code` (`code`),
  KEY `idx_item_categories_parent` (`parent_id`),
  KEY `idx_item_categories_status` (`status`),
  CONSTRAINT `fk_ic_parent` FOREIGN KEY (`parent_id`) REFERENCES `item_categories` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `units` (
  `id` CHAR(36) NOT NULL,
  `code` VARCHAR(24) NOT NULL,
  `name` VARCHAR(80) NOT NULL,
  `short_name` VARCHAR(24) NOT NULL,
  `allow_decimal` TINYINT(1) NOT NULL DEFAULT 1,
  `status` ENUM('ACTIVE', 'INACTIVE') NOT NULL DEFAULT 'ACTIVE',
  `version` INT NOT NULL DEFAULT 1,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_units_code` (`code`),
  KEY `idx_units_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `items` (
  `id` CHAR(36) NOT NULL,
  `sku` VARCHAR(64) NOT NULL,
  `name` VARCHAR(160) NOT NULL,
  `category_id` CHAR(36) NOT NULL,
  `unit_id` CHAR(36) NOT NULL,
  `default_supplier_id` CHAR(36) NULL,
  `item_type` ENUM('FEED', 'MEDICINE', 'CHICK', 'EQUIPMENT', 'CONSUMABLE', 'OTHER') NOT NULL DEFAULT 'OTHER',
  `tracks_expiry` TINYINT(1) NOT NULL DEFAULT 0,
  `reorder_level` DECIMAL(18,3) NOT NULL DEFAULT 0.000,
  `specification` TEXT NULL,
  `status` ENUM('ACTIVE', 'INACTIVE') NOT NULL DEFAULT 'ACTIVE',
  `version` INT NOT NULL DEFAULT 1,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_items_sku` (`sku`),
  KEY `idx_items_category_status` (`category_id`, `status`),
  KEY `idx_items_unit` (`unit_id`),
  KEY `idx_items_supplier` (`default_supplier_id`),
  CONSTRAINT `fk_items_category` FOREIGN KEY (`category_id`) REFERENCES `item_categories` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_items_unit` FOREIGN KEY (`unit_id`) REFERENCES `units` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_items_supplier` FOREIGN KEY (`default_supplier_id`) REFERENCES `suppliers` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
