const crypto = require('crypto');
const bcrypt = require('bcrypt');
const { runInTransaction } = require('../../src/config/database');

const BCRYPT_COST = 10;

const BASE_PERMISSIONS = [
  { key: 'branches.view', resource: 'branches', action: 'view', isSensitive: 0, desc: 'View branch details' },
  { key: 'branches.manage', resource: 'branches', action: 'manage', isSensitive: 0, desc: 'Create/update branches' },
  { key: 'farms.view', resource: 'farms', action: 'view', isSensitive: 0, desc: 'View farm details within scope' },
  { key: 'farms.manage', resource: 'farms', action: 'manage', isSensitive: 0, desc: 'Manage farms within scope' },
  { key: 'roles.view', resource: 'roles', action: 'view', isSensitive: 0, desc: 'View role definitions' },
  { key: 'roles.manage', resource: 'roles', action: 'manage', isSensitive: 1, desc: 'Modify role permissions' },
  { key: 'users.view', resource: 'users', action: 'view', isSensitive: 0, desc: 'View staff and farmer accounts' },
  { key: 'users.manage', resource: 'users', action: 'manage', isSensitive: 1, desc: 'Create/disable user accounts' },
  { key: 'auth.temp_credentials.issue', resource: 'auth', action: 'temp_credentials.issue', isSensitive: 1, desc: 'Issue temporary credentials' },
  { key: 'auth.temp_credentials.reveal', resource: 'auth', action: 'temp_credentials.reveal', isSensitive: 1, desc: 'One-time reveal of temporary credentials' },
  { key: 'auth.recovery.issue', resource: 'auth', action: 'recovery.issue', isSensitive: 1, desc: 'Issue authorized password reset token' },
  { key: 'auth.admin_visit.start', resource: 'auth', action: 'admin_visit.start', isSensitive: 1, desc: 'Start protected administrator visit' },
  { key: 'auth.admin_recovery.custodian', resource: 'auth', action: 'admin_recovery.custodian', isSensitive: 1, desc: 'Assign custodian for admin recovery' },
  { key: 'auth.admin_recovery.approve', resource: 'auth', action: 'admin_recovery.approve', isSensitive: 1, desc: 'Custodian approval for admin recovery' },
  { key: 'flock_review.approve.farmer', resource: 'flock_review', action: 'approve.farmer', isSensitive: 0, desc: 'Farmer approval stage' },
  { key: 'flock_review.approve.supervisor', resource: 'flock_review', action: 'approve.supervisor', isSensitive: 0, desc: 'Supervisor approval stage' },
  { key: 'flock_review.approve.branch_manager', resource: 'flock_review', action: 'approve.branch_manager', isSensitive: 0, desc: 'Branch Manager approval stage' },
  { key: 'flock_review.approve.md', resource: 'flock_review', action: 'approve.md', isSensitive: 0, desc: 'MD approval stage' }
];

const BASE_ROLES = [
  {
    code: 'SUPER_ADMIN',
    name: 'System Administrator',
    description: 'Trusted wildcard administrator subject to MFA enrollment policy',
    isWildcardAdmin: 1,
    scopeMode: 'ORGANIZATION',
    perms: [] // wildcard bypasses static list
  },
  {
    code: 'MD',
    name: 'Managing Director',
    description: 'Executive oversight and MD Flock Review stage',
    isWildcardAdmin: 0,
    scopeMode: 'ORGANIZATION',
    perms: ['branches.view', 'farms.view', 'roles.view', 'users.view', 'flock_review.approve.md']
  },
  {
    code: 'BRANCH_MANAGER',
    name: 'Branch Manager',
    description: 'Branch-scoped operations and Branch Manager Flock Review stage',
    isWildcardAdmin: 0,
    scopeMode: 'BRANCH',
    perms: ['branches.view', 'farms.view', 'farms.manage', 'users.view', 'flock_review.approve.branch_manager']
  },
  {
    code: 'SUPERVISOR',
    name: 'Farm Supervisor',
    description: 'Assigned farm supervision and Supervisor Flock Review stage',
    isWildcardAdmin: 0,
    scopeMode: 'ASSIGNED_FARM',
    perms: ['farms.view', 'flock_review.approve.supervisor']
  },
  {
    code: 'FARMER',
    name: 'Farmer',
    description: 'Assigned farm operations and Farmer Flock Review stage',
    isWildcardAdmin: 0,
    scopeMode: 'ASSIGNED_FARM',
    perms: ['farms.view', 'flock_review.approve.farmer']
  }
];

/**
 * Idempotent baseline RBAC & optional initial admin seeder.
 * Reads optional SST_BOOTSTRAP_ADMIN_* from env; never hardcodes production passwords in code.
 */
const seedBaselineRbac = async (customPool) => {
  return runInTransaction(async (conn) => {
    const permMap = new Map();
    for (const perm of BASE_PERMISSIONS) {
      const [existing] = await conn.execute(
        'SELECT id FROM permissions WHERE perm_key = ? LIMIT 1;',
        [perm.key]
      );
      let permId = existing[0]?.id;
      if (!permId) {
        permId = crypto.randomUUID();
        await conn.execute(
          `INSERT INTO permissions (id, perm_key, resource, action, description, is_sensitive, created_at_utc)
           VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3));`,
          [permId, perm.key, perm.resource, perm.action, perm.desc, perm.isSensitive]
        );
      }
      permMap.set(perm.key, permId);
    }

    const roleMap = new Map();
    for (const role of BASE_ROLES) {
      const [existing] = await conn.execute(
        'SELECT id FROM roles WHERE code = ? LIMIT 1;',
        [role.code]
      );
      let roleId = existing[0]?.id;
      if (!roleId) {
        roleId = crypto.randomUUID();
        await conn.execute(
          `INSERT INTO roles (id, code, name, description, is_wildcard_admin, scope_mode, is_system, status, created_at_utc, updated_at_utc)
           VALUES (?, ?, ?, ?, ?, ?, 1, 'ACTIVE', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3));`,
          [roleId, role.code, role.name, role.description, role.isWildcardAdmin, role.scopeMode]
        );
      }
      roleMap.set(role.code, roleId);

      for (const pKey of role.perms) {
        const permId = permMap.get(pKey);
        if (permId) {
          await conn.execute(
            'INSERT IGNORE INTO role_permissions (role_id, permission_id, created_at_utc) VALUES (?, ?, UTC_TIMESTAMP(3));',
            [roleId, permId]
          );
        }
      }
    }

    const bootstrapUser = process.env.SST_BOOTSTRAP_ADMIN_USERNAME;
    const bootstrapPass = process.env.SST_BOOTSTRAP_ADMIN_PASSWORD;
    if (bootstrapUser && bootstrapPass) {
      const [uRows] = await conn.execute('SELECT id FROM users WHERE username = ? LIMIT 1;', [
        bootstrapUser
      ]);
      if (uRows.length === 0) {
        const adminId = crypto.randomUUID();
        const hash = await bcrypt.hash(bootstrapPass, BCRYPT_COST);
        await conn.execute(
          `INSERT INTO users (id, username, full_name, password_hash, role_id, status, must_change_password, created_at_utc, updated_at_utc)
           VALUES (?, ?, 'SST System Admin', ?, ?, 'ACTIVE', 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3));`,
          [adminId, bootstrapUser, hash, roleMap.get('SUPER_ADMIN')]
        );
      }
    }

    return {
      permissionsSeeded: BASE_PERMISSIONS.length,
      rolesSeeded: BASE_ROLES.length
    };
  }, customPool);
};

module.exports = {
  BASE_PERMISSIONS,
  BASE_ROLES,
  seedBaselineRbac
};
