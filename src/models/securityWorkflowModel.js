const crypto = require('crypto');

const createTemporaryCredentialRecord = async (
  conn,
  { id, targetUserId, issuedByUserId, encryptedOncePayload, revealTtlMinutes = 10 }
) => {
  await conn.execute(
    `INSERT INTO temporary_credentials (
      id, target_user_id, issued_by_user_id, encrypted_once_payload,
      reveal_expires_at_utc, created_at_utc
    ) VALUES (?, ?, ?, ?, DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? MINUTE), UTC_TIMESTAMP(3));`,
    [id, targetUserId, issuedByUserId, encryptedOncePayload, revealTtlMinutes]
  );

  const [rows] = await conn.execute(
    'SELECT reveal_expires_at_utc FROM temporary_credentials WHERE id = ? LIMIT 1;',
    [id]
  );
  return rows[0];
};

const getTemporaryCredentialForUpdate = async (conn, credentialId) => {
  const [rows] = await conn.execute(
    `SELECT id, target_user_id, issued_by_user_id, encrypted_once_payload,
            reveal_expires_at_utc, revealed_at_utc, consumed_at_utc,
            (reveal_expires_at_utc > UTC_TIMESTAMP(3)) AS is_reveal_window_open
     FROM temporary_credentials
     WHERE id = ?
     LIMIT 1
     FOR UPDATE;`,
    [credentialId]
  );
  return rows[0] || null;
};

const markTemporaryCredentialRevealedAndWipe = async (conn, credentialId) => {
  await conn.execute(
    `UPDATE temporary_credentials
     SET encrypted_once_payload = NULL,
         revealed_at_utc = UTC_TIMESTAMP(3)
     WHERE id = ?;`,
    [credentialId]
  );
};

const consumeTemporaryCredentialsForUser = async (conn, userId) => {
  await conn.execute(
    `UPDATE temporary_credentials
     SET encrypted_once_payload = NULL,
         consumed_at_utc = COALESCE(consumed_at_utc, UTC_TIMESTAMP(3))
     WHERE target_user_id = ? AND consumed_at_utc IS NULL;`,
    [userId]
  );
};

const createPasswordRecoveryTokenRecord = async (
  conn,
  { id, userId, issuedByUserId, tokenHash, caseReference = null, ttlMinutes = 30 }
) => {
  await conn.execute(
    `INSERT INTO password_recovery_tokens (
      id, user_id, issued_by_user_id, token_hash, case_reference,
      expires_at_utc, created_at_utc
    ) VALUES (?, ?, ?, ?, ?, DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? MINUTE), UTC_TIMESTAMP(3));`,
    [id, userId, issuedByUserId, tokenHash, caseReference, ttlMinutes]
  );

  const [rows] = await conn.execute(
    'SELECT expires_at_utc FROM password_recovery_tokens WHERE id = ? LIMIT 1;',
    [id]
  );
  return rows[0];
};

const findRecoveryTokenByHashForUpdate = async (conn, tokenHash) => {
  const [rows] = await conn.execute(
    `SELECT id, user_id, issued_by_user_id, expires_at_utc, consumed_at_utc, revoked_at_utc,
            (expires_at_utc > UTC_TIMESTAMP(3)) AS is_not_expired
     FROM password_recovery_tokens
     WHERE token_hash = ?
     LIMIT 1
     FOR UPDATE;`,
    [tokenHash]
  );
  return rows[0] || null;
};

const consumeRecoveryToken = async (conn, tokenId) => {
  await conn.execute(
    'UPDATE password_recovery_tokens SET consumed_at_utc = UTC_TIMESTAMP(3) WHERE id = ?;',
    [tokenId]
  );
};

const revokePendingRecoveryTokensForUser = async (conn, userId) => {
  await conn.execute(
    `UPDATE password_recovery_tokens
     SET revoked_at_utc = UTC_TIMESTAMP(3)
     WHERE user_id = ? AND consumed_at_utc IS NULL AND revoked_at_utc IS NULL;`,
    [userId]
  );
};

const expireAndEndActiveVisitsForUser = async (conn, userId) => {
  await conn.execute(
    `UPDATE admin_protected_visits
     SET status = IF(expires_at_utc <= UTC_TIMESTAMP(3), 'EXPIRED', 'ENDED'),
         ended_at_utc = COALESCE(ended_at_utc, UTC_TIMESTAMP(3))
     WHERE user_id = ? AND status = 'ACTIVE';`,
    [userId]
  );
};

const createAdminVisit = async (conn, { visitId, userId, pageKey, durationMinutes = 15 }) => {
  await expireAndEndActiveVisitsForUser(conn, userId);

  await conn.execute(
    `INSERT INTO admin_protected_visits (
      id, user_id, page_key, status, started_at_utc, expires_at_utc, created_at_utc
    ) VALUES (?, ?, ?, 'ACTIVE', UTC_TIMESTAMP(3), DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? MINUTE), UTC_TIMESTAMP(3));`,
    [visitId, userId, pageKey, durationMinutes]
  );

  const [rows] = await conn.execute(
    'SELECT id, page_key, status, started_at_utc, expires_at_utc FROM admin_protected_visits WHERE id = ? LIMIT 1;',
    [visitId]
  );
  return rows[0];
};

const getActiveAdminVisitForUser = async (db, userId, visitId = null) => {
  await db.execute(
    `UPDATE admin_protected_visits
     SET status = 'EXPIRED'
     WHERE user_id = ? AND status = 'ACTIVE' AND expires_at_utc <= UTC_TIMESTAMP(3);`,
    [userId]
  );

  const query = visitId
    ? `SELECT id, user_id, page_key, status, started_at_utc, expires_at_utc
       FROM admin_protected_visits
       WHERE id = ? AND user_id = ? AND status = 'ACTIVE' AND expires_at_utc > UTC_TIMESTAMP(3)
       LIMIT 1;`
    : `SELECT id, user_id, page_key, status, started_at_utc, expires_at_utc
       FROM admin_protected_visits
       WHERE user_id = ? AND status = 'ACTIVE' AND expires_at_utc > UTC_TIMESTAMP(3)
       ORDER BY started_at_utc DESC
       LIMIT 1;`;

  const params = visitId ? [visitId, userId] : [userId];
  const [rows] = await db.execute(query, params);
  return rows[0] || null;
};

const endAdminVisitById = async (conn, { visitId, userId }) => {
  await conn.execute(
    `UPDATE admin_protected_visits
     SET status = IF(expires_at_utc <= UTC_TIMESTAMP(3), 'EXPIRED', 'ENDED'),
         ended_at_utc = COALESCE(ended_at_utc, UTC_TIMESTAMP(3))
     WHERE id = ? AND user_id = ? AND status = 'ACTIVE';`,
    [visitId, userId]
  );
  const [rows] = await conn.execute(
    'SELECT id, page_key, status, started_at_utc, expires_at_utc, ended_at_utc FROM admin_protected_visits WHERE id = ? LIMIT 1;',
    [visitId]
  );
  return rows[0] || null;
};

const upsertAdminCustodian = async (conn, { adminUserId, custodianUserId, assignedByUserId }) => {
  await conn.execute(
    `INSERT INTO admin_custodians (
      admin_user_id, custodian_user_id, assigned_by_user_id, is_active, created_at_utc, updated_at_utc
    ) VALUES (?, ?, ?, 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))
    ON DUPLICATE KEY UPDATE
      custodian_user_id = VALUES(custodian_user_id),
      assigned_by_user_id = VALUES(assigned_by_user_id),
      is_active = 1,
      updated_at_utc = UTC_TIMESTAMP(3);`,
    [adminUserId, custodianUserId, assignedByUserId]
  );
};

const getActiveCustodianForAdmin = async (db, adminUserId) => {
  const [rows] = await db.execute(
    `SELECT ac.admin_user_id, ac.custodian_user_id, ac.is_active, u.status AS custodian_status
     FROM admin_custodians ac
     INNER JOIN users u ON u.id = ac.custodian_user_id
     WHERE ac.admin_user_id = ? AND ac.is_active = 1
     LIMIT 1;`,
    [adminUserId]
  );
  return rows[0] || null;
};

const createAdminRecoveryCase = async (
  conn,
  { caseId, targetAdminUserId, custodianUserId, initiatedByUserId, caseReference }
) => {
  await conn.execute(
    `INSERT INTO admin_recovery_cases (
      id, target_admin_user_id, custodian_user_id, initiated_by_user_id,
      case_reference, status, created_at_utc
    ) VALUES (?, ?, ?, ?, ?, 'PENDING_APPROVAL', UTC_TIMESTAMP(3));`,
    [caseId, targetAdminUserId, custodianUserId, initiatedByUserId, caseReference]
  );
};

const getAdminRecoveryCaseMeta = async (db, caseId) => {
  const [rows] = await db.execute(
    `SELECT id, target_admin_user_id, custodian_user_id, initiated_by_user_id
     FROM admin_recovery_cases
     WHERE id = ?
     LIMIT 1;`,
    [caseId]
  );
  return rows[0] || null;
};

const getAdminRecoveryCaseForUpdate = async (conn, caseId) => {
  const [rows] = await conn.execute(
    `SELECT id, target_admin_user_id, custodian_user_id, initiated_by_user_id,
            case_reference, status, approval_token_hash,
            approved_at_utc, approval_expires_at_utc, replacement_deadline_utc, confirmed_at_utc, created_at_utc,
            (approval_expires_at_utc IS NOT NULL AND approval_expires_at_utc > UTC_TIMESTAMP(3)) AS is_approval_active,
            (replacement_deadline_utc IS NOT NULL AND replacement_deadline_utc > UTC_TIMESTAMP(3)) AS is_replacement_active
     FROM admin_recovery_cases
     WHERE id = ?
     LIMIT 1
     FOR UPDATE;`,
    [caseId]
  );
  return rows[0] || null;
};

const supersedeOpenAdminRecoveryCases = async (conn, { targetAdminUserId }) => {
  const [openRows] = await conn.execute(
    `SELECT id, case_reference, status
     FROM admin_recovery_cases
     WHERE target_admin_user_id = ? AND status IN ('PENDING_APPROVAL', 'APPROVED')
     ORDER BY id ASC
     FOR UPDATE;`,
    [targetAdminUserId]
  );

  if (openRows.length > 0) {
    await conn.execute(
      `UPDATE admin_recovery_cases
       SET status = 'CANCELLED',
           approval_token_hash = NULL,
           approval_expires_at_utc = NULL,
           replacement_deadline_utc = NULL
       WHERE target_admin_user_id = ? AND status IN ('PENDING_APPROVAL', 'APPROVED');`,
      [targetAdminUserId]
    );
  }

  return openRows;
};

const hasNewerRecoveryCaseForTarget = async (conn, { targetAdminUserId, caseId, afterCreatedAtUtc }) => {
  const [rows] = await conn.execute(
    `SELECT id
     FROM admin_recovery_cases
     WHERE target_admin_user_id = ?
       AND id <> ?
       AND (
         (created_at_utc > ? AND status IN ('PENDING_APPROVAL', 'APPROVED', 'CONFIRMED'))
         OR status IN ('PENDING_APPROVAL', 'APPROVED')
       )
     LIMIT 1;`,
    [targetAdminUserId, caseId, afterCreatedAtUtc]
  );
  return rows.length > 0;
};

const approveAdminRecoveryCase = async (
  conn,
  { caseId, approvalTokenHash, approvalWindowMinutes = 10, replacementConfirmMinutes = 5 }
) => {
  await conn.execute(
    `UPDATE admin_recovery_cases
     SET status = 'APPROVED',
         approval_token_hash = ?,
         approved_at_utc = UTC_TIMESTAMP(3),
         approval_expires_at_utc = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? MINUTE),
         replacement_deadline_utc = LEAST(
           DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? MINUTE),
           DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? MINUTE)
         )
     WHERE id = ?;`,
    [
      approvalTokenHash,
      approvalWindowMinutes,
      replacementConfirmMinutes,
      approvalWindowMinutes,
      caseId
    ]
  );

  const [rows] = await conn.execute(
    'SELECT approved_at_utc, approval_expires_at_utc, replacement_deadline_utc FROM admin_recovery_cases WHERE id = ? LIMIT 1;',
    [caseId]
  );
  return rows[0];
};

const markAdminRecoveryCaseExpired = async (conn, caseId) => {
  await conn.execute(
    `UPDATE admin_recovery_cases
     SET status = 'EXPIRED',
         approval_token_hash = NULL
     WHERE id = ? AND status = 'APPROVED';`,
    [caseId]
  );
};

const cancelAdminRecoveryCase = async (conn, caseId) => {
  await conn.execute(
    `UPDATE admin_recovery_cases
     SET status = 'CANCELLED',
         approval_token_hash = NULL,
         approval_expires_at_utc = NULL,
         replacement_deadline_utc = NULL
     WHERE id = ? AND status IN ('PENDING_APPROVAL', 'APPROVED');`,
    [caseId]
  );
};

const confirmAdminRecoveryCase = async (conn, caseId) => {
  await conn.execute(
    `UPDATE admin_recovery_cases
     SET status = 'CONFIRMED',
         approval_token_hash = NULL,
         confirmed_at_utc = UTC_TIMESTAMP(3)
     WHERE id = ?;`,
    [caseId]
  );
};

module.exports = {
  createTemporaryCredentialRecord,
  getTemporaryCredentialForUpdate,
  markTemporaryCredentialRevealedAndWipe,
  consumeTemporaryCredentialsForUser,
  createPasswordRecoveryTokenRecord,
  findRecoveryTokenByHashForUpdate,
  consumeRecoveryToken,
  revokePendingRecoveryTokensForUser,
  createAdminVisit,
  getActiveAdminVisitForUser,
  endAdminVisitById,
  upsertAdminCustodian,
  getActiveCustodianForAdmin,
  createAdminRecoveryCase,
  getAdminRecoveryCaseMeta,
  getAdminRecoveryCaseForUpdate,
  supersedeOpenAdminRecoveryCases,
  hasNewerRecoveryCaseForTarget,
  approveAdminRecoveryCase,
  markAdminRecoveryCaseExpired,
  cancelAdminRecoveryCase,
  confirmAdminRecoveryCase
};
