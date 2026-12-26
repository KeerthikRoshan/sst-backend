-- SST Poultry Management System — Migration 005: Stage 1 Foundation Masters & Farm Operations
-- Target Engine: MariaDB 10.4.32 (InnoDB, utf8mb4_unicode_ci, UTC DATETIME(3))
-- Preserves all applied 001-004 tables cleanly and adds Regions, Farm Categories,
-- extended Farm master fields, Supervisor assignments, Farm Visits, and Draft->Final Activities.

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

ALTER TABLE `branches`
  ADD COLUMN `region_id` CHAR(36) NULL AFTER `name`,
  ADD KEY `idx_branches_region` (`region_id`),
  ADD CONSTRAINT `fk_branches_region` FOREIGN KEY (`region_id`) REFERENCES `regions` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE `farms`
  ADD COLUMN `region_id` CHAR(36) NULL AFTER `branch_id`,
  ADD COLUMN `category_id` CHAR(36) NULL AFTER `region_id`,
  ADD COLUMN `owner_name` VARCHAR(160) NULL AFTER `name`,
  ADD COLUMN `contact_phone` VARCHAR(32) NULL AFTER `owner_name`,
  ADD COLUMN `address` VARCHAR(255) NULL AFTER `contact_phone`,
  ADD COLUMN `capacity_birds` INT UNSIGNED NOT NULL DEFAULT 0 AFTER `address`,
  ADD COLUMN `registration_date` DATE NULL AFTER `capacity_birds`,
  ADD KEY `idx_farms_branch_status` (`branch_id`, `status`),
  ADD KEY `idx_farms_region` (`region_id`),
  ADD KEY `idx_farms_category` (`category_id`),
  ADD CONSTRAINT `fk_farms_region` FOREIGN KEY (`region_id`) REFERENCES `regions` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  ADD CONSTRAINT `fk_farms_category` FOREIGN KEY (`category_id`) REFERENCES `farm_categories` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT;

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
  CONSTRAINT `fk_fa_farm_branch` FOREIGN KEY (`branch_id`, `farm_id`) REFERENCES `farms` (`branch_id`, `id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_fa_visit` FOREIGN KEY (`visit_id`) REFERENCES `farm_visits` (`id`)
    ON UPDATE RESTRICT ON DELETE SET NULL,
  CONSTRAINT `fk_fa_creator` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_fa_finalizer` FOREIGN KEY (`finalized_by_user_id`) REFERENCES `users` (`id`)
    ON UPDATE RESTRICT ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `permissions` (`id`, `perm_key`, `resource`, `action`, `description`, `is_sensitive`, `created_at_utc`)
VALUES
  (UUID(), 'farm_visits.manage', 'farm_visits', 'manage', 'Schedule and update farm visits within scope', 0, UTC_TIMESTAMP(3)),
  (UUID(), 'farm_activities.manage', 'farm_activities', 'manage', 'Create draft farm activities and finalize them', 0, UTC_TIMESTAMP(3));

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`, `created_at_utc`)
SELECT r.id, p.id, UTC_TIMESTAMP(3)
FROM `roles` r
INNER JOIN `permissions` p ON p.perm_key IN ('farm_visits.manage', 'farm_activities.manage')
WHERE r.code IN ('BRANCH_MANAGER', 'SUPERVISOR');
