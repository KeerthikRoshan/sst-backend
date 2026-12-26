-- SST Poultry Management System — Migration 003: Unique User Mobile Number Constraint
-- Target Engine: MariaDB 10.4.32 (InnoDB, utf8mb4_unicode_ci)
-- Preserves existing nullable phone column, username column, and historical user_mfa_state table untouched.

ALTER TABLE `users`
  ADD UNIQUE KEY `uq_users_phone` (`phone`);
