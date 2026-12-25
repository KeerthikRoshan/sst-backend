-- SST Poultry Management System — Migration 001: Auth, RBAC, Scopes & Security Foundation
-- Target Engine: MariaDB 10.4.32 (InnoDB, utf8mb4_unicode_ci, UTC DATETIME(3))
-- Scope: Authentication, dynamic RBAC, branch/farm organization references, sessions,
--        TOTP authenticator state, temporary credentials, protected admin visits,
--        dual-custodian admin recovery, permanent API idempotency, and audit logs.

CREATE TABLE IF NOT EXISTS `branches` (
  `id` CHAR(36) NOT NULL,
  `code` VARCHAR(32) NOT NULL,
  `name` VARCHAR(120) NOT NULL,
  `status` ENUM('ACTIVE', 'INACTIVE') NOT NULL DEFAULT 'ACTIVE',
  `version` INT NOT NULL DEFAULT 1,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_branches_code` (`code`),
  KEY `idx_branches_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `farms` (
  `id` CHAR(36) NOT NULL,
  `branch_id` CHAR(36) NOT NULL,
  `code` VARCHAR(40) NOT NULL,
  `name` VARCHAR(160) NOT NULL,
  `status` ENUM('ACTIVE', 'INACTIVE') NOT NULL DEFAULT 'ACTIVE',
  `version` INT NOT NULL DEFAULT 1,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_farms_code` (`code`),
  UNIQUE KEY `uq_farms_branch_farm` (`branch_id`, `id`),
  KEY `idx_farms_status` (`status`),
  CONSTRAINT `fk_farms_branch` FOREIGN KEY (`branch_id`) REFERENCES `branches` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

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
  KEY `idx_users_role_status` (`role_id`, `status`),
  KEY `idx_users_primary_branch` (`primary_branch_id`),
  CONSTRAINT `fk_users_role` FOREIGN KEY (`role_id`) REFERENCES `roles` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_users_primary_branch` FOREIGN KEY (`primary_branch_id`) REFERENCES `branches` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `user_branch_assignments` (
  `user_id` CHAR(36) NOT NULL,
  `branch_id` CHAR(36) NOT NULL,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `assigned_by_user_id` CHAR(36) NULL,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`user_id`, `branch_id`),
  KEY `idx_uba_branch_active` (`branch_id`, `is_active`),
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
  CONSTRAINT `fk_ufa_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE CASCADE,
  CONSTRAINT `fk_ufa_farm_branch` FOREIGN KEY (`branch_id`, `farm_id`) REFERENCES `farms` (`branch_id`, `id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_ufa_assigned_by` FOREIGN KEY (`assigned_by_user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `auth_sessions` (
  `id` CHAR(36) NOT NULL,
  `user_id` CHAR(36) NOT NULL,
  `token_family_id` CHAR(36) NOT NULL,
  `access_token_hash` CHAR(64) NOT NULL,
  `refresh_token_hash` CHAR(64) NOT NULL,
  `client_type` VARCHAR(32) NULL,
  `access_expires_at_utc` DATETIME(3) NOT NULL,
  `refresh_expires_at_utc` DATETIME(3) NOT NULL,
  `rotated_from_session_id` CHAR(36) NULL,
  `consumed_at_utc` DATETIME(3) NULL,
  `revoked_at_utc` DATETIME(3) NULL,
  `revoke_reason` VARCHAR(120) NULL,
  `last_seen_at_utc` DATETIME(3) NULL,
  `created_at_utc` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_sessions_access_hash` (`access_token_hash`),
  UNIQUE KEY `uq_sessions_refresh_hash` (`refresh_token_hash`),
  KEY `idx_sessions_user_active` (`user_id`, `revoked_at_utc`),
  KEY `idx_sessions_family` (`token_family_id`),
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
  CONSTRAINT `chk_arc_custodian_distinct` CHECK (`target_admin_user_id` <> `custodian_user_id`),
  CONSTRAINT `fk_arc_target` FOREIGN KEY (`target_admin_user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE CASCADE,
  CONSTRAINT `fk_arc_custodian` FOREIGN KEY (`custodian_user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_arc_initiator` FOREIGN KEY (`initiated_by_user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Permanent idempotency storage matching src/services/apiIdempotencyService.js exactly
CREATE TABLE IF NOT EXISTS `api_idempotency_records` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `user_id` VARCHAR(64) NOT NULL,
  `idempotency_key` CHAR(36) NOT NULL,
  `http_method` VARCHAR(10) NOT NULL,
  `request_path` VARCHAR(255) NOT NULL,
  `request_hash` CHAR(64) NOT NULL,
  `response_status` INT NULL,
  `response_body` LONGTEXT NULL,
  `created_at` DATETIME(3) NOT NULL,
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
