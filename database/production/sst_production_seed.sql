-- SST Poultry Farm Management System — Production Seed & Migration Registration SQL
-- Import AFTER database/production/sst_production_schema.sql inside Hostinger phpMyAdmin
-- (into your already-selected database, e.g., u571023396_sst_poultry_db).
--
-- IMPORTANT BEFORE RUNNING SECTION 5:
--   Replace the 3 placeholders inside the Section 5 INSERT statement before executing:
--     1) Username placeholder        -> e.g. SSTADMIN (min 3 chars)
--     2) Mobile number placeholder   -> normalized 10-digit Indian mobile (no +91/0/spaces) or E.164
--     3) Bcrypt hash placeholder     -> $2b$10$... hash generated locally with sst-backend's bcrypt
--        Generate locally in D:\keerthik\WORK\sst-backend (password stays out of files/history):
--        node -e "const bcrypt=require('bcrypt'); bcrypt.hash(process.argv[1], 10).then(h=>console.log(h));" "<YOUR_PASSWORD>"

SET NAMES utf8mb4;
SET time_zone = '+00:00';
SET sql_mode = 'STRICT_TRANS_TABLES,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION';

-- ---------------------------------------------------------------------------
-- 1. Register Applied Migrations (001 through 006) in schema_migrations
--    Matches exact SHA-256 checksums expected by database/migrate.js
-- ---------------------------------------------------------------------------
INSERT IGNORE INTO `schema_migrations` (`name`, `checksum_sha256`, `applied_at_utc`)
VALUES
  ('001_auth_rbac_foundation.sql',     'bae67e965862bef14639e1171075357b4a9d9a964726e4c11ccfce15571fb830', UTC_TIMESTAMP(3)),
  ('002_auth_refresh_grace.sql',       'd8c04e62a5e989118912ecf285d75479bdf18e01234df9aa6708fed9f32669b7', UTC_TIMESTAMP(3)),
  ('003_users_unique_phone.sql',       'f9cbc1274b6f609dbab6ef56846816e487ecf946cc6152cb9e7af6ddfee2a9eb', UTC_TIMESTAMP(3)),
  ('004_auth_session_account_type.sql','3c99b7e5627c0ad8869ec5eb6381b73fa0919148c13dd26abae99f40f909c708', UTC_TIMESTAMP(3)),
  ('005_stage1_foundation_masters.sql','6c9314e26871c89000113947ed5142af838f6d19fb24ca562a01bef313d980df', UTC_TIMESTAMP(3)),
  ('006_stage2_catalogue_masters.sql', '2b776caf912683b9007d76aada6af7123afe392aef40140d8452a0b768d63c4a', UTC_TIMESTAMP(3));

-- ---------------------------------------------------------------------------
-- 2. All 24 Permissions (18 Baseline + 2 Stage 1 + 4 Stage 2)
-- ---------------------------------------------------------------------------
INSERT IGNORE INTO `permissions` (`id`, `perm_key`, `resource`, `action`, `description`, `is_sensitive`, `created_at_utc`)
VALUES
  (UUID(), 'branches.view',                   'branches',       'view',                   'View branch details',                                        0, UTC_TIMESTAMP(3)),
  (UUID(), 'branches.manage',                 'branches',       'manage',                 'Create/update branches',                                     0, UTC_TIMESTAMP(3)),
  (UUID(), 'farms.view',                      'farms',          'view',                   'View farm details within scope',                             0, UTC_TIMESTAMP(3)),
  (UUID(), 'farms.manage',                    'farms',          'manage',                 'Manage farms within scope',                                  0, UTC_TIMESTAMP(3)),
  (UUID(), 'roles.view',                      'roles',          'view',                   'View role definitions',                                      0, UTC_TIMESTAMP(3)),
  (UUID(), 'roles.manage',                    'roles',          'manage',                 'Modify role permissions',                                    1, UTC_TIMESTAMP(3)),
  (UUID(), 'users.view',                      'users',          'view',                   'View staff and farmer accounts',                             0, UTC_TIMESTAMP(3)),
  (UUID(), 'users.manage',                    'users',          'manage',                 'Create/disable user accounts',                               1, UTC_TIMESTAMP(3)),
  (UUID(), 'auth.temp_credentials.issue',     'auth',           'temp_credentials.issue', 'Issue temporary credentials',                                1, UTC_TIMESTAMP(3)),
  (UUID(), 'auth.temp_credentials.reveal',    'auth',           'temp_credentials.reveal','One-time reveal of temporary credentials',                   1, UTC_TIMESTAMP(3)),
  (UUID(), 'auth.recovery.issue',             'auth',           'recovery.issue',         'Issue authorized password reset token',                      1, UTC_TIMESTAMP(3)),
  (UUID(), 'auth.admin_visit.start',          'auth',           'admin_visit.start',      'Start protected administrator visit',                        1, UTC_TIMESTAMP(3)),
  (UUID(), 'auth.admin_recovery.custodian',   'auth',           'admin_recovery.custodian','Assign custodian for admin recovery',                       1, UTC_TIMESTAMP(3)),
  (UUID(), 'auth.admin_recovery.approve',     'auth',           'admin_recovery.approve', 'Custodian approval for admin recovery',                      1, UTC_TIMESTAMP(3)),
  (UUID(), 'flock_review.approve.farmer',     'flock_review',   'approve.farmer',         'Farmer approval stage',                                      0, UTC_TIMESTAMP(3)),
  (UUID(), 'flock_review.approve.supervisor', 'flock_review',   'approve.supervisor',     'Supervisor approval stage',                                  0, UTC_TIMESTAMP(3)),
  (UUID(), 'flock_review.approve.branch_manager','flock_review','approve.branch_manager', 'Branch Manager approval stage',                              0, UTC_TIMESTAMP(3)),
  (UUID(), 'flock_review.approve.md',         'flock_review',   'approve.md',             'MD approval stage',                                          0, UTC_TIMESTAMP(3)),
  (UUID(), 'farm_visits.manage',              'farm_visits',    'manage',                 'Schedule and update farm visits within scope',               0, UTC_TIMESTAMP(3)),
  (UUID(), 'farm_activities.manage',          'farm_activities','manage',                 'Create draft farm activities and finalize them',             0, UTC_TIMESTAMP(3)),
  (UUID(), 'suppliers.view',                  'suppliers',      'view',                   'View supplier master records',                               0, UTC_TIMESTAMP(3)),
  (UUID(), 'suppliers.manage',                'suppliers',      'manage',                 'Create and update supplier master records',                  0, UTC_TIMESTAMP(3)),
  (UUID(), 'catalogue.view',                  'catalogue',      'view',                   'View item categories, units and item masters',               0, UTC_TIMESTAMP(3)),
  (UUID(), 'catalogue.manage',                'catalogue',      'manage',                 'Create and update item categories, units and items',         0, UTC_TIMESTAMP(3));

-- ---------------------------------------------------------------------------
-- 3. All 5 Baseline System Roles
-- ---------------------------------------------------------------------------
INSERT IGNORE INTO `roles` (`id`, `code`, `name`, `description`, `is_wildcard_admin`, `scope_mode`, `is_system`, `status`, `created_at_utc`, `updated_at_utc`)
VALUES
  (UUID(), 'SUPER_ADMIN',    'System Administrator', 'Trusted wildcard administrator subject to MFA enrollment policy',  1, 'ORGANIZATION',  1, 'ACTIVE', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3)),
  (UUID(), 'MD',             'Managing Director',    'Executive oversight and MD Flock Review stage',                    0, 'ORGANIZATION',  1, 'ACTIVE', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3)),
  (UUID(), 'BRANCH_MANAGER', 'Branch Manager',       'Branch-scoped operations and Branch Manager Flock Review stage',   0, 'BRANCH',        1, 'ACTIVE', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3)),
  (UUID(), 'SUPERVISOR',     'Farm Supervisor',      'Assigned farm supervision and Supervisor Flock Review stage',      0, 'ASSIGNED_FARM', 1, 'ACTIVE', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3)),
  (UUID(), 'FARMER',         'Farmer',               'Assigned farm operations and Farmer Flock Review stage',           0, 'ASSIGNED_FARM', 1, 'ACTIVE', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3));

-- ---------------------------------------------------------------------------
-- 4. All 26 Role-Permission Mappings (MD=7, BRANCH_MANAGER=11, SUPERVISOR=6, FARMER=2, SUPER_ADMIN=0)
-- ---------------------------------------------------------------------------
INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`, `created_at_utc`)
SELECT r.id, p.id, UTC_TIMESTAMP(3)
FROM `roles` r
INNER JOIN `permissions` p ON p.perm_key IN (
  'branches.view', 'farms.view', 'roles.view', 'users.view', 'flock_review.approve.md',
  'suppliers.view', 'catalogue.view'
)
WHERE r.code = 'MD';

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`, `created_at_utc`)
SELECT r.id, p.id, UTC_TIMESTAMP(3)
FROM `roles` r
INNER JOIN `permissions` p ON p.perm_key IN (
  'branches.view', 'farms.view', 'farms.manage', 'users.view', 'flock_review.approve.branch_manager',
  'farm_visits.manage', 'farm_activities.manage',
  'suppliers.view', 'suppliers.manage', 'catalogue.view', 'catalogue.manage'
)
WHERE r.code = 'BRANCH_MANAGER';

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`, `created_at_utc`)
SELECT r.id, p.id, UTC_TIMESTAMP(3)
FROM `roles` r
INNER JOIN `permissions` p ON p.perm_key IN (
  'farms.view', 'flock_review.approve.supervisor',
  'farm_visits.manage', 'farm_activities.manage',
  'suppliers.view', 'catalogue.view'
)
WHERE r.code = 'SUPERVISOR';

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`, `created_at_utc`)
SELECT r.id, p.id, UTC_TIMESTAMP(3)
FROM `roles` r
INNER JOIN `permissions` p ON p.perm_key IN (
  'farms.view', 'flock_review.approve.farmer'
)
WHERE r.code = 'FARMER';

-- ---------------------------------------------------------------------------
-- 5. Initial Bootstrap SUPER_ADMIN User (must_change_password = 1)
--    Replace the 3 placeholder strings below before running
-- ---------------------------------------------------------------------------
INSERT INTO `users` (
  `id`,
  `username`,
  `full_name`,
  `phone`,
  `password_hash`,
  `role_id`,
  `status`,
  `must_change_password`,
  `version`,
  `created_at_utc`,
  `updated_at_utc`
)
SELECT
  UUID(),
  '<ADMIN_USERNAME>',
  'SST System Admin',
  '<ADMIN_10_DIGIT_PHONE>',
  '<BCRYPT_COST10_HASH>',
  r.id,
  'ACTIVE',
  1,
  1,
  UTC_TIMESTAMP(3),
  UTC_TIMESTAMP(3)
FROM `roles` r
WHERE r.code = 'SUPER_ADMIN'
LIMIT 1;
