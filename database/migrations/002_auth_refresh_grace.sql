-- SST Poultry Management System — Migration 002: Scoped Idempotent Refresh Rotation Grace
-- Target Engine: MariaDB 10.4.32 (InnoDB, utf8mb4_unicode_ci, UTC DATETIME(3))
-- Stores encrypted AES-256-GCM replay envelope strictly for narrow duplicate-retry window;
-- never stores plaintext refresh tokens in ordinary columns.

ALTER TABLE `auth_sessions`
  ADD COLUMN `rotated_to_session_id` CHAR(36) NULL AFTER `rotated_from_session_id`,
  ADD COLUMN `grace_replay_expires_at_utc` DATETIME(3) NULL AFTER `revoke_reason`,
  ADD COLUMN `grace_replay_encrypted_payload` TEXT NULL AFTER `grace_replay_expires_at_utc`,
  ADD COLUMN `grace_replay_count` INT NOT NULL DEFAULT 0 AFTER `grace_replay_encrypted_payload`,
  ADD KEY `idx_sessions_rotated_to` (`rotated_to_session_id`);
