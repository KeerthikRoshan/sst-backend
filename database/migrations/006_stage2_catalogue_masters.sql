-- SST Poultry Management System — Migration 006: Stage 2 Master Data (Suppliers, Item Categories, Units, Items)
-- Target Engine: MariaDB 10.4.32 (InnoDB, utf8mb4_unicode_ci, UTC DATETIME(3))
-- Covers unblocked catalogue & purchasing masters without inventing tax/GST, valuation,
-- wholesale pricing tiers, or auto-numbering rules (BLK-03/BLK-04).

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

INSERT IGNORE INTO `permissions` (`id`, `perm_key`, `resource`, `action`, `description`, `is_sensitive`, `created_at_utc`)
VALUES
  (UUID(), 'suppliers.view', 'suppliers', 'view', 'View supplier master records', 0, UTC_TIMESTAMP(3)),
  (UUID(), 'suppliers.manage', 'suppliers', 'manage', 'Create and update supplier master records', 0, UTC_TIMESTAMP(3)),
  (UUID(), 'catalogue.view', 'catalogue', 'view', 'View item categories, units and item masters', 0, UTC_TIMESTAMP(3)),
  (UUID(), 'catalogue.manage', 'catalogue', 'manage', 'Create and update item categories, units and items', 0, UTC_TIMESTAMP(3));

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`, `created_at_utc`)
SELECT r.id, p.id, UTC_TIMESTAMP(3)
FROM `roles` r
INNER JOIN `permissions` p ON p.perm_key IN ('suppliers.view', 'suppliers.manage', 'catalogue.view', 'catalogue.manage')
WHERE r.code = 'BRANCH_MANAGER';

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`, `created_at_utc`)
SELECT r.id, p.id, UTC_TIMESTAMP(3)
FROM `roles` r
INNER JOIN `permissions` p ON p.perm_key IN ('suppliers.view', 'catalogue.view')
WHERE r.code IN ('MD', 'SUPERVISOR');
