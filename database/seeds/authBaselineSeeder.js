const crypto = require('crypto');
const bcrypt = require('bcrypt');
const { pool, runInTransaction, closePool } = require('../../src/config/database');
const { normalizeMobileNumber } = require('../../src/utils/mobileNumber');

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

    const rawPhone = process.env.SST_BOOTSTRAP_ADMIN_PHONE;
    const rawUsername = process.env.SST_BOOTSTRAP_ADMIN_USERNAME;
    const rawPassword = process.env.SST_BOOTSTRAP_ADMIN_PASSWORD;

    const hasRawPhone = typeof rawPhone === 'string' && rawPhone.length > 0;
    let normalizedPhone = null;
    if (hasRawPhone) {
      normalizedPhone = normalizeMobileNumber(rawPhone);
      if (!normalizedPhone) {
        throw new Error(
          'Invalid SST_BOOTSTRAP_ADMIN_PHONE configuration. Expected a valid 10-digit Indian or E.164 mobile number.'
        );
      }
    }

    const bootstrapUsername =
      typeof rawUsername === 'string' ? rawUsername.trim() : '';
    const bootstrapPassword =
      typeof rawPassword === 'string' ? rawPassword : '';

    if (typeof rawUsername === 'string' && rawUsername.length > 0 && bootstrapUsername.length < 3) {
      throw new Error(
        'Invalid SST_BOOTSTRAP_ADMIN_USERNAME configuration. Expected at least 3 non-whitespace characters.'
      );
    }

    if (bootstrapPassword && bootstrapPassword.length < 8) {
      throw new Error(
        'Invalid SST_BOOTSTRAP_ADMIN_PASSWORD configuration. Initial administrator password must be at least 8 characters long.'
      );
    }

    if (normalizedPhone || bootstrapUsername || bootstrapPassword) {
      const superAdminRoleId = roleMap.get('SUPER_ADMIN');
      if (!superAdminRoleId) {
        throw new Error('SUPER_ADMIN role must exist before bootstrap provisioning.');
      }

      const phoneOwner = normalizedPhone
        ? (
            await conn.execute(
              `SELECT u.id, u.username, u.phone, r.code AS role_code, r.is_wildcard_admin
               FROM users u
               INNER JOIN roles r ON r.id = u.role_id
               WHERE u.phone = ?
               LIMIT 1
               FOR UPDATE;`,
              [normalizedPhone]
            )
          )[0][0] || null
        : null;

      const lookupUsername = bootstrapUsername || normalizedPhone || '';
      const existingByUsername = lookupUsername
        ? (
            await conn.execute(
              `SELECT u.id, u.username, u.phone, r.code AS role_code, r.is_wildcard_admin
               FROM users u
               INNER JOIN roles r ON r.id = u.role_id
               WHERE u.username = ?
               LIMIT 1
               FOR UPDATE;`,
              [lookupUsername]
            )
          )[0][0] || null
        : null;

      if (existingByUsername) {
        if (existingByUsername.role_code !== 'SUPER_ADMIN' || !existingByUsername.is_wildcard_admin) {
          throw new Error('Configured bootstrap target user is not an active SUPER_ADMIN account.');
        }

        if (normalizedPhone) {
          if (existingByUsername.phone === normalizedPhone) {
            // Idempotent repeat execution on the same bootstrap administrator; never overwrites password or phone
          } else if (existingByUsername.phone !== null) {
            throw new Error(
              'Target bootstrap administrator already has a populated mobile number; refusing to overwrite without explicit authorization.'
            );
          } else {
            if (phoneOwner && phoneOwner.id !== existingByUsername.id) {
              throw new Error(
                'Configured SST_BOOTSTRAP_ADMIN_PHONE is already assigned to another user account.'
              );
            }
            await conn.execute(
              `UPDATE users
               SET phone = ?,
                   version = version + 1,
                   updated_at_utc = UTC_TIMESTAMP(3)
               WHERE id = ?;`,
              [normalizedPhone, existingByUsername.id]
            );
          }
        }
      } else {
        if (phoneOwner) {
          throw new Error(
            'Configured SST_BOOTSTRAP_ADMIN_PHONE is already assigned to another user account.'
          );
        }

        if ((bootstrapUsername || bootstrapPassword) && !normalizedPhone) {
          throw new Error(
            'SST_BOOTSTRAP_ADMIN_PHONE is required to provision a new bootstrap administrator.'
          );
        }

        if (normalizedPhone && !bootstrapPassword) {
          if (bootstrapUsername) {
            throw new Error(
              'SST_BOOTSTRAP_ADMIN_USERNAME did not match an existing administrator and SST_BOOTSTRAP_ADMIN_PASSWORD was not provided for initial creation.'
            );
          }
          throw new Error(
            'SST_BOOTSTRAP_ADMIN_USERNAME (to provision an existing admin with NULL phone) or SST_BOOTSTRAP_ADMIN_PASSWORD (for initial admin creation) is required.'
          );
        }

        if (normalizedPhone && bootstrapUsername && bootstrapPassword) {
          const adminId = crypto.randomUUID();
          const hash = await bcrypt.hash(bootstrapPassword, BCRYPT_COST);
          await conn.execute(
            `INSERT INTO users (id, username, full_name, phone, password_hash, role_id, status, must_change_password, created_at_utc, updated_at_utc)
             VALUES (?, ?, 'SST System Admin', ?, ?, ?, 'ACTIVE', 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3));`,
            [adminId, bootstrapUsername, normalizedPhone, hash, superAdminRoleId]
          );
        } else if (normalizedPhone && !bootstrapUsername && bootstrapPassword) {
          throw new Error(
            'SST_BOOTSTRAP_ADMIN_USERNAME is required alongside SST_BOOTSTRAP_ADMIN_PHONE and SST_BOOTSTRAP_ADMIN_PASSWORD.'
          );
        }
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

if (require.main === module) {
  require('dotenv').config();
  const { runMigrations } = require('../migrate');
  runMigrations({ silent: true })
    .then(() => seedBaselineRbac(pool))
    .then((res) => {
      console.log(
        `[Seeder] Baseline RBAC & bootstrap admin check complete (roles=${res.rolesSeeded}, permissions=${res.permissionsSeeded}).`
      );
      return closePool(pool);
    })
    .then(() => process.exit(0))
    .catch(async (err) => {
      console.error('[Seeder Error]:', err.message);
      try {
        await closePool(pool);
      } catch (_) {}
      process.exit(1);
    });
}
