const crypto = require('crypto');
const { sanitizeAuditMetadata } = require('../utils/securityCrypto');

const findUsersByIdsForUpdate = async (conn, userIds = []) => {
  const uniqueSorted = Array.from(new Set(userIds.filter(Boolean))).sort();
  if (uniqueSorted.length === 0) return [];
  const placeholders = uniqueSorted.map(() => '?').join(',');
  const [rows] = await conn.execute(
    `SELECT u.id, u.username, u.full_name, u.phone, u.email, u.password_hash,
            u.role_id, u.primary_branch_id, u.status, u.must_change_password,
            u.version,
            r.code AS role_code, r.name AS role_name, r.is_wildcard_admin,
            r.scope_mode, r.status AS role_status
     FROM users u
     INNER JOIN roles r ON r.id = u.role_id
     WHERE u.id IN (${placeholders})
     ORDER BY u.id ASC
     FOR UPDATE;`,
    uniqueSorted
  );
  return rows;
};

const findUserByIdForUpdate = async (conn, userId) => {
  const [rows] = await conn.execute(
    `SELECT u.id, u.username, u.full_name, u.phone, u.email, u.password_hash,
            u.role_id, u.primary_branch_id, u.status, u.must_change_password,
            u.version,
            r.code AS role_code, r.name AS role_name, r.is_wildcard_admin,
            r.scope_mode, r.status AS role_status
     FROM users u
     INNER JOIN roles r ON r.id = u.role_id
     WHERE u.id = ?
     LIMIT 1
     FOR UPDATE;`,
    [userId]
  );
  return rows[0] || null;
};

const findUserByPhoneForUpdate = async (conn, phone) => {
  const [rows] = await conn.execute(
    `SELECT u.id, u.username, u.full_name, u.phone, u.email, u.password_hash,
            u.role_id, u.primary_branch_id, u.status, u.must_change_password,
            u.version,
            r.code AS role_code, r.name AS role_name, r.is_wildcard_admin,
            r.scope_mode, r.status AS role_status
     FROM users u
     INNER JOIN roles r ON r.id = u.role_id
     WHERE u.phone = ?
     LIMIT 1
     FOR UPDATE;`,
    [phone]
  );
  return rows[0] || null;
};

const findUserByUsernameForUpdate = async (conn, username) => {
  const [rows] = await conn.execute(
    `SELECT u.id, u.username, u.full_name, u.phone, u.email, u.password_hash,
            u.role_id, u.primary_branch_id, u.status, u.must_change_password,
            u.authenticator_opt_out, u.authenticator_opt_out_reason, u.version,
            r.code AS role_code, r.name AS role_name, r.is_wildcard_admin,
            r.scope_mode, r.status AS role_status
     FROM users u
     INNER JOIN roles r ON r.id = u.role_id
     WHERE u.username = ?
     LIMIT 1
     FOR UPDATE;`,
    [username]
  );
  return rows[0] || null;
};

const loadUserAccessContext = async (db, userId) => {
  const [userRows] = await db.execute(
    `SELECT u.id, u.username, u.full_name, u.phone, u.email,
            u.role_id, u.primary_branch_id, u.status, u.must_change_password,
            u.authenticator_opt_out, u.version,
            r.code AS role_code, r.name AS role_name, r.is_wildcard_admin,
            r.scope_mode, r.status AS role_status
     FROM users u
     INNER JOIN roles r ON r.id = u.role_id
     WHERE u.id = ?
     LIMIT 1;`,
    [userId]
  );
  const user = userRows[0];
  if (!user) return null;

  const [permRows] = await db.execute(
    `SELECT p.perm_key
     FROM role_permissions rp
     INNER JOIN permissions p ON p.id = rp.permission_id
     WHERE rp.role_id = ?
     ORDER BY p.perm_key ASC;`,
    [user.role_id]
  );

  const [branchRows] = await db.execute(
    `SELECT uba.branch_id
     FROM user_branch_assignments uba
     INNER JOIN branches b ON b.id = uba.branch_id
     WHERE uba.user_id = ? AND uba.is_active = 1 AND b.status = 'ACTIVE';`,
    [userId]
  );

  const [farmRows] = await db.execute(
    `SELECT ufa.farm_id, ufa.branch_id, f.code AS farm_code, f.name AS farm_name
     FROM user_farm_assignments ufa
     INNER JOIN farms f ON f.branch_id = ufa.branch_id AND f.id = ufa.farm_id
     INNER JOIN branches b ON b.id = f.branch_id
     WHERE ufa.user_id = ? AND ufa.is_active = 1 AND f.status = 'ACTIVE' AND b.status = 'ACTIVE';`,
    [userId]
  );

  const branchSet = new Set(branchRows.map((r) => r.branch_id));
  if (user.primary_branch_id) {
    const [primaryRows] = await db.execute(
      `SELECT id FROM branches WHERE id = ? AND status = 'ACTIVE' LIMIT 1;`,
      [user.primary_branch_id]
    );
    if (primaryRows.length > 0) {
      branchSet.add(primaryRows[0].id);
    }
  }

  return {
    id: user.id,
    username: user.username,
    fullName: user.full_name,
    phone: user.phone,
    email: user.email,
    status: user.status,
    mustChangePassword: Boolean(user.must_change_password),
    role: {
      id: user.role_id,
      code: user.role_code,
      name: user.role_name,
      isWildcardAdmin: Boolean(user.is_wildcard_admin),
      scopeMode: user.scope_mode,
      status: user.role_status
    },
    permissions: permRows.map((r) => r.perm_key),
    assignedBranchIds: Array.from(branchSet),
    assignedFarms: farmRows.map((r) => ({
      id: r.farm_id,
      farmId: r.farm_id,
      code: r.farm_code,
      name: r.farm_name,
      branchId: r.branch_id
    })),
    assignedFarmIds: farmRows.map((r) => r.farm_id),
    version: user.version
  };
};

const getMfaStateForUpdate = async (conn, userId) => {
  const [rows] = await conn.execute(
    `SELECT user_id, status, encrypted_secret_pending, setup_proof_hash,
            pending_expires_at_utc, encrypted_secret_active, last_accepted_step, enrolled_at_utc
     FROM user_mfa_state
     WHERE user_id = ?
     LIMIT 1
     FOR UPDATE;`,
    [userId]
  );
  return rows[0] || null;
};

const upsertPendingMfa = async (conn, { userId, encryptedSecretPending, setupProofHash, expiryMinutes = 10 }) => {
  await conn.execute(
    `INSERT INTO user_mfa_state (
      user_id, status, encrypted_secret_pending, setup_proof_hash, pending_expires_at_utc, updated_at_utc
    ) VALUES (?, 'PENDING_ENROLLMENT', ?, ?, DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? MINUTE), UTC_TIMESTAMP(3))
    ON DUPLICATE KEY UPDATE
      status = IF(status = 'ENROLLED', 'ENROLLED', 'PENDING_ENROLLMENT'),
      encrypted_secret_pending = VALUES(encrypted_secret_pending),
      setup_proof_hash = VALUES(setup_proof_hash),
      pending_expires_at_utc = VALUES(pending_expires_at_utc),
      updated_at_utc = UTC_TIMESTAMP(3);`,
    [userId, encryptedSecretPending, setupProofHash, expiryMinutes]
  );
};

const activateEnrolledMfa = async (conn, { userId, encryptedSecretActive, matchedStep }) => {
  await conn.execute(
    `UPDATE user_mfa_state
     SET status = 'ENROLLED',
         encrypted_secret_active = ?,
         encrypted_secret_pending = NULL,
         setup_proof_hash = NULL,
         pending_expires_at_utc = NULL,
         last_accepted_step = ?,
         enrolled_at_utc = UTC_TIMESTAMP(3),
         disabled_at_utc = NULL,
         updated_at_utc = UTC_TIMESTAMP(3)
     WHERE user_id = ?;`,
    [encryptedSecretActive, matchedStep, userId]
  );
};

const updateMfaAcceptedStep = async (conn, userId, matchedStep) => {
  await conn.execute(
    `UPDATE user_mfa_state
     SET last_accepted_step = ?, updated_at_utc = UTC_TIMESTAMP(3)
     WHERE user_id = ?;`,
    [matchedStep, userId]
  );
};

const disableMfaForUser = async (conn, { userId, optOutReason = null }) => {
  await conn.execute(
    `UPDATE user_mfa_state
     SET status = 'DISABLED',
         encrypted_secret_active = NULL,
         encrypted_secret_pending = NULL,
         setup_proof_hash = NULL,
         pending_expires_at_utc = NULL,
         disabled_at_utc = UTC_TIMESTAMP(3),
         updated_at_utc = UTC_TIMESTAMP(3)
     WHERE user_id = ?;`,
    [userId]
  );

  await conn.execute(
    `UPDATE users
     SET authenticator_opt_out = 1,
         authenticator_opt_out_reason = ?,
         version = version + 1,
         updated_at_utc = UTC_TIMESTAMP(3)
     WHERE id = ?;`,
    [optOutReason || 'User disabled enrolled authenticator', userId]
  );
};

const clearMfaStateForRecovery = async (conn, userId) => {
  await conn.execute(
    `INSERT INTO user_mfa_state (
      user_id, status, encrypted_secret_pending, setup_proof_hash, pending_expires_at_utc,
      encrypted_secret_active, last_accepted_step, disabled_at_utc, updated_at_utc
    ) VALUES (?, 'NOT_ENROLLED', NULL, NULL, NULL, NULL, NULL, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))
    ON DUPLICATE KEY UPDATE
      status = 'NOT_ENROLLED',
      encrypted_secret_pending = NULL,
      setup_proof_hash = NULL,
      pending_expires_at_utc = NULL,
      encrypted_secret_active = NULL,
      last_accepted_step = NULL,
      disabled_at_utc = UTC_TIMESTAMP(3),
      updated_at_utc = UTC_TIMESTAMP(3);`,
    [userId]
  );
};

const createAuthSession = async (
  conn,
  {
    sessionId,
    userId,
    tokenFamilyId,
    accessTokenHash,
    refreshTokenHash,
    clientType,
    accountType = null,
    accessTtlMinutes,
    refreshTtlDays,
    rotatedFromSessionId = null
  }
) => {
  await conn.execute(
    `INSERT INTO auth_sessions (
      id, user_id, token_family_id, access_token_hash, refresh_token_hash,
      client_type, account_type, access_expires_at_utc, refresh_expires_at_utc,
      rotated_from_session_id, created_at_utc
    ) VALUES (
      ?, ?, ?, ?, ?,
      ?, ?, DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? MINUTE), DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? DAY),
      ?, UTC_TIMESTAMP(3)
    );`,
    [
      sessionId,
      userId,
      tokenFamilyId,
      accessTokenHash,
      refreshTokenHash,
      clientType || null,
      accountType || null,
      accessTtlMinutes,
      refreshTtlDays,
      rotatedFromSessionId
    ]
  );

  const [rows] = await conn.execute(
    'SELECT access_expires_at_utc, refresh_expires_at_utc FROM auth_sessions WHERE id = ? LIMIT 1;',
    [sessionId]
  );
  return rows[0];
};

const findSessionByAccessHash = async (db, accessTokenHash) => {
  const [rows] = await db.execute(
    `SELECT id, user_id, token_family_id, account_type, access_expires_at_utc, refresh_expires_at_utc,
            revoked_at_utc,
            (access_expires_at_utc > UTC_TIMESTAMP(3)) AS is_access_valid
     FROM auth_sessions
     WHERE access_token_hash = ?
     LIMIT 1;`,
    [accessTokenHash]
  );
  return rows[0] || null;
};

const findSessionByRefreshHashForUpdate = async (conn, refreshTokenHash) => {
  const [rows] = await conn.execute(
    `SELECT id, user_id, token_family_id, client_type, account_type,
            refresh_expires_at_utc, consumed_at_utc, revoked_at_utc,
            revoke_reason, rotated_to_session_id,
            grace_replay_expires_at_utc, grace_replay_encrypted_payload,
            grace_replay_count,
            (refresh_expires_at_utc > UTC_TIMESTAMP(3)) AS is_refresh_valid,
            (grace_replay_expires_at_utc IS NOT NULL AND grace_replay_expires_at_utc > UTC_TIMESTAMP(3)) AS is_grace_active
     FROM auth_sessions
     WHERE refresh_token_hash = ?
     LIMIT 1
     FOR UPDATE;`,
    [refreshTokenHash]
  );
  return rows[0] || null;
};

const findSessionByIdForUpdate = async (conn, sessionId) => {
  const [rows] = await conn.execute(
    `SELECT id, user_id, token_family_id, client_type, account_type,
            access_expires_at_utc, refresh_expires_at_utc,
            consumed_at_utc, revoked_at_utc, revoke_reason,
            (refresh_expires_at_utc > UTC_TIMESTAMP(3)) AS is_refresh_valid
     FROM auth_sessions
     WHERE id = ?
     LIMIT 1
     FOR UPDATE;`,
    [sessionId]
  );
  return rows[0] || null;
};

const markSessionRotatedWithGrace = async (
  conn,
  { sessionId, rotatedToSessionId, graceSeconds, encryptedReplayPayload }
) => {
  await conn.execute(
    `UPDATE auth_sessions
     SET consumed_at_utc = COALESCE(consumed_at_utc, UTC_TIMESTAMP(3)),
         revoked_at_utc = COALESCE(revoked_at_utc, UTC_TIMESTAMP(3)),
         revoke_reason = COALESCE(revoke_reason, 'ROTATED'),
         rotated_to_session_id = ?,
         grace_replay_expires_at_utc = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? SECOND),
         grace_replay_encrypted_payload = ?,
         grace_replay_count = 0
     WHERE id = ?;`,
    [rotatedToSessionId, graceSeconds, encryptedReplayPayload, sessionId]
  );
};

const recordGraceReplayUse = async (conn, { sessionId, wipeAfter = false }) => {
  await conn.execute(
    `UPDATE auth_sessions
     SET grace_replay_count = grace_replay_count + 1,
         grace_replay_encrypted_payload = IF(?, NULL, grace_replay_encrypted_payload),
         grace_replay_expires_at_utc = IF(?, NULL, grace_replay_expires_at_utc)
     WHERE id = ?;`,
    [wipeAfter ? 1 : 0, wipeAfter ? 1 : 0, sessionId]
  );
};

const wipeGraceReplayPayloadForSession = async (conn, sessionId) => {
  await conn.execute(
    `UPDATE auth_sessions
     SET grace_replay_encrypted_payload = NULL,
         grace_replay_expires_at_utc = NULL
     WHERE id = ?;`,
    [sessionId]
  );
};

const consumeAndRevokeSession = async (conn, sessionId, reason) => {
  await conn.execute(
    `UPDATE auth_sessions
     SET consumed_at_utc = COALESCE(consumed_at_utc, UTC_TIMESTAMP(3)),
         revoked_at_utc = COALESCE(revoked_at_utc, UTC_TIMESTAMP(3)),
         revoke_reason = COALESCE(revoke_reason, ?),
         grace_replay_encrypted_payload = NULL,
         grace_replay_expires_at_utc = NULL
     WHERE id = ?;`,
    [reason, sessionId]
  );
};

const revokeSessionFamily = async (conn, tokenFamilyId, reason) => {
  await conn.execute(
    `UPDATE auth_sessions
     SET revoked_at_utc = COALESCE(revoked_at_utc, UTC_TIMESTAMP(3)),
         revoke_reason = COALESCE(revoke_reason, ?),
         grace_replay_encrypted_payload = NULL,
         grace_replay_expires_at_utc = NULL
     WHERE token_family_id = ?;`,
    [reason, tokenFamilyId]
  );
};

const revokeAllUserSessions = async (conn, userId, reason) => {
  await conn.execute(
    `UPDATE auth_sessions
     SET revoked_at_utc = COALESCE(revoked_at_utc, UTC_TIMESTAMP(3)),
         revoke_reason = COALESCE(revoke_reason, ?),
         grace_replay_encrypted_payload = NULL,
         grace_replay_expires_at_utc = NULL
     WHERE user_id = ?;`,
    [reason, userId]
  );
};

const touchSessionLastSeen = async (db, sessionId) => {
  await db.execute(
    'UPDATE auth_sessions SET last_seen_at_utc = UTC_TIMESTAMP(3) WHERE id = ?;',
    [sessionId]
  );
};

const createAuditLog = async (
  db,
  { actorUserId = null, targetUserId = null, branchId = null, farmId = null, eventType, outcome, metadata = null }
) => {
  const cleanMeta = metadata ? JSON.stringify(sanitizeAuditMetadata(metadata)) : null;
  await db.execute(
    `INSERT INTO security_audit_logs (
      id, actor_user_id, target_user_id, branch_id, farm_id, event_type, outcome, metadata_json, created_at_utc
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3));`,
    [crypto.randomUUID(), actorUserId, targetUserId, branchId, farmId, eventType, outcome, cleanMeta]
  );
};

const getBranchById = async (db, branchId) => {
  const [rows] = await db.execute('SELECT id, code, name, status FROM branches WHERE id = ? LIMIT 1;', [branchId]);
  return rows[0] || null;
};

const getFarmById = async (db, farmId) => {
  const [rows] = await db.execute('SELECT id, branch_id, code, name, status FROM farms WHERE id = ? LIMIT 1;', [farmId]);
  return rows[0] || null;
};

const getActiveRoleByCode = async (db, code) => {
  const [rows] = await db.execute(
    `SELECT id, code, name, is_wildcard_admin, scope_mode, status
     FROM roles
     WHERE code = ? AND status = 'ACTIVE'
     LIMIT 1;`,
    [code]
  );
  return rows[0] || null;
};

const listActiveBranchesAndFarms = async (db) => {
  const [branches] = await db.execute(
    `SELECT id, code, name, status
     FROM branches
     WHERE status = 'ACTIVE'
     ORDER BY name ASC, code ASC;`
  );
  const [farms] = await db.execute(
    `SELECT f.id, f.branch_id AS branchId, f.code, f.name, f.status
     FROM farms f
     INNER JOIN branches b ON b.id = f.branch_id
     WHERE f.status = 'ACTIVE' AND b.status = 'ACTIVE'
     ORDER BY f.name ASC, f.code ASC;`
  );
  return { branches, farms };
};

const mapFarmerRow = async (db, row) => {
  const [farmRows] = await db.execute(
    `SELECT ufa.farm_id AS id, ufa.branch_id AS branchId, f.code, f.name
     FROM user_farm_assignments ufa
     INNER JOIN farms f ON f.id = ufa.farm_id AND f.branch_id = ufa.branch_id
     WHERE ufa.user_id = ? AND ufa.is_active = 1
     ORDER BY f.name ASC;`,
    [row.id]
  );
  return {
    id: row.id,
    username: row.username,
    fullName: row.fullName,
    phone: row.phone,
    email: row.email,
    status: row.status,
    primaryBranchId: row.primaryBranchId,
    primaryBranchName: row.primaryBranchName || null,
    mustChangePassword: Boolean(row.mustChangePassword),
    activeSessionCount: Number(row.activeSessionCount || 0),
    assignedFarms: farmRows,
    createdAtUtc: row.createdAtUtc,
    updatedAtUtc: row.updatedAtUtc || row.createdAtUtc
  };
};

const listFarmerAccounts = async (db, { limit = null } = {}) => {
  const limitClause = Number.isInteger(limit) && limit > 0 ? ` LIMIT ${limit}` : '';
  const [rows] = await db.execute(
    `SELECT u.id, u.username, u.full_name AS fullName, u.phone, u.email,
            u.status, u.primary_branch_id AS primaryBranchId, b.name AS primaryBranchName,
            u.must_change_password AS mustChangePassword,
            u.created_at_utc AS createdAtUtc, u.updated_at_utc AS updatedAtUtc,
            (
              SELECT COUNT(*)
              FROM auth_sessions s
              WHERE s.user_id = u.id
                AND s.revoked_at_utc IS NULL
                AND s.refresh_expires_at_utc > UTC_TIMESTAMP(3)
            ) AS activeSessionCount
     FROM users u
     INNER JOIN roles r ON r.id = u.role_id
     LEFT JOIN branches b ON b.id = u.primary_branch_id
     WHERE r.code = 'FARMER'
     ORDER BY u.created_at_utc DESC${limitClause};`
  );
  const farmers = [];
  for (const row of rows) {
    farmers.push(await mapFarmerRow(db, row));
  }
  return farmers;
};

const getFarmerAccountById = async (db, farmerId) => {
  const [rows] = await db.execute(
    `SELECT u.id, u.username, u.full_name AS fullName, u.phone, u.email,
            u.status, u.primary_branch_id AS primaryBranchId, b.name AS primaryBranchName,
            u.must_change_password AS mustChangePassword,
            u.created_at_utc AS createdAtUtc, u.updated_at_utc AS updatedAtUtc,
            (
              SELECT COUNT(*)
              FROM auth_sessions s
              WHERE s.user_id = u.id
                AND s.revoked_at_utc IS NULL
                AND s.refresh_expires_at_utc > UTC_TIMESTAMP(3)
            ) AS activeSessionCount
     FROM users u
     INNER JOIN roles r ON r.id = u.role_id
     LEFT JOIN branches b ON b.id = u.primary_branch_id
     WHERE u.id = ? AND r.code = 'FARMER'
     LIMIT 1;`,
    [farmerId]
  );
  if (!rows[0]) return null;
  return mapFarmerRow(db, rows[0]);
};

const getAdminDashboardStats = async (db) => {
  const [[branchStats]] = await db.execute(
    `SELECT COUNT(*) AS activeBranches FROM branches WHERE status = 'ACTIVE';`
  );
  const [[farmStats]] = await db.execute(
    `SELECT COUNT(*) AS activeFarms
     FROM farms f
     INNER JOIN branches b ON b.id = f.branch_id
     WHERE f.status = 'ACTIVE' AND b.status = 'ACTIVE';`
  );
  const [[farmerStats]] = await db.execute(
    `SELECT
       COUNT(*) AS totalFarmers,
       COALESCE(SUM(CASE WHEN u.status = 'ACTIVE' THEN 1 ELSE 0 END), 0) AS activeFarmers,
       COALESCE(SUM(CASE WHEN u.status = 'DISABLED' THEN 1 ELSE 0 END), 0) AS disabledFarmers,
       COALESCE(SUM(CASE WHEN u.status = 'ACTIVE' AND NOT EXISTS (
         SELECT 1
         FROM user_farm_assignments ufa
         INNER JOIN farms f ON f.id = ufa.farm_id AND f.branch_id = ufa.branch_id AND f.status = 'ACTIVE'
         INNER JOIN branches b ON b.id = f.branch_id AND b.status = 'ACTIVE'
         WHERE ufa.user_id = u.id AND ufa.is_active = 1
       ) THEN 1 ELSE 0 END), 0) AS unassignedFarmers
     FROM users u
     INNER JOIN roles r ON r.id = u.role_id
     WHERE r.code = 'FARMER';`
  );
  const [[adminStats]] = await db.execute(
    `SELECT COUNT(*) AS activeAdmins
     FROM users u
     INNER JOIN roles r ON r.id = u.role_id
     WHERE r.code = 'SUPER_ADMIN' AND r.is_wildcard_admin = 1 AND u.status = 'ACTIVE';`
  );
  const recentFarmers = await listFarmerAccounts(db, { limit: 5 });

  return {
    counts: {
      activeBranches: Number(branchStats.activeBranches || 0),
      activeFarms: Number(farmStats.activeFarms || 0),
      totalFarmers: Number(farmerStats.totalFarmers || 0),
      activeFarmers: Number(farmerStats.activeFarmers || 0),
      disabledFarmers: Number(farmerStats.disabledFarmers || 0),
      unassignedFarmers: Number(farmerStats.unassignedFarmers || 0),
      activeAdmins: Number(adminStats.activeAdmins || 0)
    },
    recentFarmers
  };
};

module.exports = {
  findUsersByIdsForUpdate,
  findUserByIdForUpdate,
  findUserByPhoneForUpdate,
  findUserByUsernameForUpdate,
  loadUserAccessContext,
  getMfaStateForUpdate,
  upsertPendingMfa,
  activateEnrolledMfa,
  updateMfaAcceptedStep,
  disableMfaForUser,
  clearMfaStateForRecovery,
  createAuthSession,
  findSessionByAccessHash,
  findSessionByRefreshHashForUpdate,
  findSessionByIdForUpdate,
  markSessionRotatedWithGrace,
  recordGraceReplayUse,
  wipeGraceReplayPayloadForSession,
  consumeAndRevokeSession,
  revokeSessionFamily,
  revokeAllUserSessions,
  touchSessionLastSeen,
  createAuditLog,
  getBranchById,
  getFarmById,
  getActiveRoleByCode,
  listActiveBranchesAndFarms,
  listFarmerAccounts,
  getFarmerAccountById,
  getAdminDashboardStats
};
