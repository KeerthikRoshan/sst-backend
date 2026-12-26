-- SST Poultry Management System — Migration 004: Bind Auth Sessions to Authenticated Account Type
-- Target Engine: MariaDB 10.4.32 (InnoDB, utf8mb4_unicode_ci)
-- Preserves all existing session rows (nullable account_type) while binding newly created sessions
-- so refresh and /me cannot switch account types after authentication.

ALTER TABLE `auth_sessions`
  ADD COLUMN `account_type` VARCHAR(32) NULL AFTER `client_type`;
