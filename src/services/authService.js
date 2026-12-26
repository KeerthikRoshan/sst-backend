const crypto = require('crypto');
const { pool, runInTransaction } = require('../config/database');
const authModel = require('../models/authModel');
const securityWorkflowModel = require('../models/securityWorkflowModel');
const ApiError = require('../utils/ApiError');
const {
  generateOpaqueToken,
  sha256Hex,
  hashPassword,
  verifyPassword,
  encryptSecret,
  decryptSecret,
  encryptScopedSecret,
  decryptScopedSecret
} = require('../utils/securityCrypto');
const { normalizeMobileNumber } = require('../utils/mobileNumber');

const REFRESH_GRACE_PURPOSE = 'sst-refresh-grace-v1';
// Precomputed valid cost-10 bcrypt hash used when phone is unknown to mitigate timing side channels
const DUMMY_BCRYPT_HASH = '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';
const getAccessTtlMinutes = () => parseInt(process.env.ACCESS_TOKEN_TTL_MINUTES, 10) || 10;
const getRefreshTtlDays = () => parseInt(process.env.REFRESH_TOKEN_TTL_DAYS, 10) || 7;
const getRefreshRetryGraceSeconds = () => {
  const val = parseInt(process.env.REFRESH_RETRY_GRACE_SECONDS || '', 10);
  if (Number.isInteger(val) && val >= 1 && val <= 60) return val;
  return 15;
};
const getRefreshRetryMaxCount = () => {
  const val = parseInt(process.env.REFRESH_RETRY_MAX_COUNT || '', 10);
  if (Number.isInteger(val) && val >= 1 && val <= 5) return val;
  return 2;
};

const ADMIN_VISIT_MAX_MINUTES = 15;
const ADMIN_APPROVAL_TTL_MINUTES = 10;
const ADMIN_REPLACEMENT_CONFIRM_MINUTES = 5;

const deriveAccountTypeFromContext = (ctx) => {
  if (!ctx?.role?.code) return 'RESTRICTED';
  if (ctx.role.code === 'SUPER_ADMIN' && ctx.role.isWildcardAdmin) return 'ADMIN';
  if (ctx.role.code === 'FARMER' && !ctx.role.isWildcardAdmin) return 'FARMER';
  return 'RESTRICTED';
};

const isSessionContextAuthorized = (userContext, sessionAccountType) => {
  if (!userContext || userContext.status !== 'ACTIVE' || userContext.role.status !== 'ACTIVE') {
    return false;
  }
  const actualType = deriveAccountTypeFromContext(userContext);
  if (sessionAccountType === 'ADMIN') {
    return actualType === 'ADMIN';
  }
  if (sessionAccountType === 'FARMER') {
    return (
      actualType === 'FARMER' &&
      userContext.assignedBranchIds.length > 0 &&
      userContext.assignedFarmIds.length > 0
    );
  }
  if (actualType === 'FARMER') {
    return userContext.assignedBranchIds.length > 0 && userContext.assignedFarmIds.length > 0;
  }
  return true;
};

const buildSafeAccountPayload = (ctx) => ({
  id: ctx.id,
  username: ctx.username,
  fullName: ctx.fullName,
  phone: ctx.phone,
  email: ctx.email,
  status: ctx.status,
  accountType: deriveAccountTypeFromContext(ctx),
  role: {
    id: ctx.role.id,
    code: ctx.role.code,
    name: ctx.role.name,
    isWildcardAdmin: ctx.role.isWildcardAdmin,
    scopeMode: ctx.role.scopeMode
  },
  permissions: ctx.permissions,
  assignedBranchIds: ctx.assignedBranchIds,
  assignedFarms: ctx.assignedFarms,
  assignedFarmIds: ctx.assignedFarmIds
});

const issueSessionInTransaction = async (
  conn,
  {
    userId,
    clientType,
    accountType = null,
    tokenFamilyId = null,
    rotatedFromSessionId = null,
    includeSessionMeta = false
  }
) => {
  const accessTtlMinutes = getAccessTtlMinutes();
  const refreshTtlDays = getRefreshTtlDays();
  const accessToken = generateOpaqueToken('ssta');
  const refreshToken = generateOpaqueToken('sstr');
  const sessionId = crypto.randomUUID();
  const familyId = tokenFamilyId || crypto.randomUUID();

  const userContext = await authModel.loadUserAccessContext(conn, userId);
  const resolvedAccountType = accountType || deriveAccountTypeFromContext(userContext);

  const timestamps = await authModel.createAuthSession(conn, {
    sessionId,
    userId,
    tokenFamilyId: familyId,
    accessTokenHash: sha256Hex(accessToken),
    refreshTokenHash: sha256Hex(refreshToken),
    clientType,
    accountType: resolvedAccountType,
    accessTtlMinutes,
    refreshTtlDays,
    rotatedFromSessionId
  });

  const payload = {
    authStatus: 'AUTHENTICATED',
    tokenType: 'Bearer',
    accessToken,
    refreshToken,
    accessExpiresInSeconds: accessTtlMinutes * 60,
    refreshExpiresInSeconds: refreshTtlDays * 86400,
    accessExpiresAtUtc: timestamps.access_expires_at_utc,
    refreshExpiresAtUtc: timestamps.refresh_expires_at_utc,
    user: buildSafeAccountPayload(userContext)
  };

  if (includeSessionMeta) {
    return { sessionId, tokenFamilyId: familyId, payload };
  }
  return payload;
};

/**
 * Unified SST password-only login handler accepting mobile number, password, and explicit accountType ('ADMIN' | 'FARMER'),
 * supporting forced temporary-password changes (gated strictly on changePassword === true),
 * server-side role/scope verification, and generic 401 failure parity to prevent enumeration.
 */
const login = async (input, clientType = 'android') => {
  const normalizedPhone = normalizeMobileNumber(input.mobileNumber);
  const password = String(input.password || '');
  const accountType =
    typeof input.accountType === 'string' ? input.accountType.trim().toUpperCase() : '';
  const changePassword = input.changePassword === true;
  const newPassword = input.newPassword ? String(input.newPassword) : '';
  const confirmPassword = input.confirmPassword ? String(input.confirmPassword) : '';

  if (!normalizedPhone || !password || (accountType !== 'ADMIN' && accountType !== 'FARMER')) {
    throw ApiError.unauthorized('Invalid mobile number or password.');
  }

  return runInTransaction(async (conn) => {
    const user = await authModel.findUserByPhoneForUpdate(conn, normalizedPhone);
    const candidateHash = user ? user.password_hash : DUMMY_BCRYPT_HASH;
    const passwordValid = await verifyPassword(password, candidateHash);
    const passwordMatches = Boolean(user) && passwordValid;

    if (!user || !passwordMatches) {
      // Persist failed login audit outside tx rollback so audit log survives 401 throw
      await authModel.createAuditLog(pool, {
        targetUserId: user ? user.id : null,
        eventType: 'AUTH_LOGIN',
        outcome: 'FAILED',
        metadata: { reason: 'INVALID_CREDENTIALS', accountType }
      });
      throw ApiError.unauthorized('Invalid mobile number or password.');
    }

    if (user.status !== 'ACTIVE' || user.role_status !== 'ACTIVE') {
      await authModel.createAuditLog(pool, {
        actorUserId: user.id,
        targetUserId: user.id,
        eventType: 'AUTH_LOGIN',
        outcome: 'DENIED',
        metadata: { reason: 'ACCOUNT_OR_ROLE_INACTIVE', accountType }
      });
      throw ApiError.unauthorized('Invalid mobile number or password.');
    }

    if (accountType === 'ADMIN') {
      if (user.role_code !== 'SUPER_ADMIN' || !user.is_wildcard_admin) {
        await authModel.createAuditLog(pool, {
          actorUserId: user.id,
          targetUserId: user.id,
          eventType: 'AUTH_LOGIN',
          outcome: 'DENIED',
          metadata: { reason: 'ACCOUNT_TYPE_MISMATCH', accountType, actualRole: user.role_code }
        });
        throw ApiError.unauthorized('Invalid mobile number or password.');
      }
    } else if (accountType === 'FARMER') {
      if (user.role_code !== 'FARMER' || user.is_wildcard_admin) {
        await authModel.createAuditLog(pool, {
          actorUserId: user.id,
          targetUserId: user.id,
          eventType: 'AUTH_LOGIN',
          outcome: 'DENIED',
          metadata: { reason: 'ACCOUNT_TYPE_MISMATCH', accountType, actualRole: user.role_code }
        });
        throw ApiError.unauthorized('Invalid mobile number or password.');
      }

      const farmerContext = await authModel.loadUserAccessContext(conn, user.id);
      if (
        !farmerContext ||
        farmerContext.assignedBranchIds.length === 0 ||
        farmerContext.assignedFarmIds.length === 0
      ) {
        await authModel.createAuditLog(pool, {
          actorUserId: user.id,
          targetUserId: user.id,
          eventType: 'AUTH_LOGIN',
          outcome: 'DENIED',
          metadata: { reason: 'NO_ACTIVE_FARM_ASSIGNMENT', accountType }
        });
        throw ApiError.unauthorized('Invalid mobile number or password.');
      }
    }

    // Password change only triggers when changePassword === true (protects against autofill newPassword fields).
    // Farmers are strictly forbidden from changing/resetting passwords independently.
    if (changePassword) {
      if (accountType === 'FARMER' || user.role_code === 'FARMER') {
        throw ApiError.forbidden('Farmer accounts cannot change passwords independently. Contact an administrator.');
      }
      if (newPassword.length < 8) {
        throw ApiError.unprocessable('New password must be at least 8 characters long.');
      }
      if (newPassword !== confirmPassword) {
        throw ApiError.unprocessable('New password and confirmation do not match.');
      }
      if (newPassword === password) {
        throw ApiError.unprocessable('New password must differ from current password.');
      }

      const nextHash = await hashPassword(newPassword);
      await conn.execute(
        `UPDATE users
         SET password_hash = ?,
             must_change_password = 0,
             password_changed_at_utc = UTC_TIMESTAMP(3),
             version = version + 1,
             updated_at_utc = UTC_TIMESTAMP(3)
         WHERE id = ?;`,
        [nextHash, user.id]
      );
      await securityWorkflowModel.consumeTemporaryCredentialsForUser(conn, user.id);
      await authModel.revokeAllUserSessions(conn, user.id, 'PASSWORD_CHANGED');
      await securityWorkflowModel.revokePendingRecoveryTokensForUser(conn, user.id);
      await authModel.createAuditLog(conn, {
        actorUserId: user.id,
        targetUserId: user.id,
        eventType: 'PASSWORD_CHANGED',
        outcome: 'SUCCESS',
        metadata: { forced: Boolean(user.must_change_password) }
      });
      user.must_change_password = 0;
    }

    if (user.must_change_password) {
      return {
        authStatus: 'FORCE_PASSWORD_CHANGE',
        requiresPasswordChange: true
      };
    }

    const sessionPayload = await issueSessionInTransaction(conn, {
      userId: user.id,
      clientType,
      accountType
    });

    await authModel.createAuditLog(conn, {
      actorUserId: user.id,
      targetUserId: user.id,
      eventType: 'AUTH_LOGIN',
      outcome: 'SUCCESS',
      metadata: { roleCode: user.role_code, accountType }
    });

    return sessionPayload;
  });
};

/**
 * Rotate refresh credential inside a single FOR UPDATE transaction.
 * Supports a tightly bounded AES-256-GCM encrypted idempotent retry window
 * for simultaneous duplicate requests or dropped HTTP responses while
 * revoking the entire token family on genuine reuse outside the grace invariants.
 */
const refreshSession = async (refreshToken, clientType = 'android') => {
  const tokenHash = sha256Hex(String(refreshToken || '').trim());
  const graceSeconds = getRefreshRetryGraceSeconds();
  const maxGraceCount = getRefreshRetryMaxCount();

  const outcome = await runInTransaction(async (conn) => {
    const existing = await authModel.findSessionByRefreshHashForUpdate(conn, tokenHash);
    if (!existing) {
      return { rejectedStatus: 401, message: 'Invalid refresh credential.' };
    }

    // Handle already-consumed / rotated / revoked token inside the lock
    if (existing.consumed_at_utc !== null || existing.revoked_at_utc !== null) {
      const canCheckGrace =
        existing.revoke_reason === 'ROTATED' &&
        existing.rotated_to_session_id !== null &&
        existing.grace_replay_encrypted_payload !== null &&
        Boolean(existing.is_grace_active) &&
        Number(existing.grace_replay_count || 0) < maxGraceCount;

      if (canCheckGrace) {
        const successor = await authModel.findSessionByIdForUpdate(conn, existing.rotated_to_session_id);
        const userContext = await authModel.loadUserAccessContext(conn, existing.user_id);

        if (!isSessionContextAuthorized(userContext, existing.account_type)) {
          await authModel.revokeAllUserSessions(conn, existing.user_id, 'SESSION_ROLE_MISMATCH_OR_INACTIVE');
          return { rejectedStatus: 401, message: 'Account is inactive, disabled, or no longer matches session role.' };
        }

        const successorUsable =
          successor &&
          successor.consumed_at_utc === null &&
          successor.revoked_at_utc === null &&
          Boolean(successor.is_refresh_valid);

        if (successorUsable) {
          const decryptedRaw = decryptScopedSecret(
            existing.grace_replay_encrypted_payload,
            REFRESH_GRACE_PURPOSE
          );
          const replayPair = JSON.parse(decryptedRaw);
          const nextCount = Number(existing.grace_replay_count || 0) + 1;
          await authModel.recordGraceReplayUse(conn, {
            sessionId: existing.id,
            wipeAfter: nextCount >= maxGraceCount
          });
          await authModel.createAuditLog(conn, {
            actorUserId: existing.user_id,
            targetUserId: existing.user_id,
            eventType: 'AUTH_REFRESH',
            outcome: 'GRACE_REPLAY',
            metadata: {
              tokenFamilyId: existing.token_family_id,
              rotatedToSessionId: successor.id,
              graceReplayCount: nextCount
            }
          });

          const accessTtlMinutes = getAccessTtlMinutes();
          const refreshTtlDays = getRefreshTtlDays();
          return {
            rejectedStatus: null,
            payload: {
              authStatus: 'AUTHENTICATED',
              tokenType: 'Bearer',
              accessToken: replayPair.accessToken,
              refreshToken: replayPair.refreshToken,
              accessExpiresInSeconds: accessTtlMinutes * 60,
              refreshExpiresInSeconds: refreshTtlDays * 86400,
              accessExpiresAtUtc: successor.access_expires_at_utc,
              refreshExpiresAtUtc: successor.refresh_expires_at_utc,
              user: buildSafeAccountPayload(userContext)
            }
          };
        }
      }

      // Genuine reuse outside permitted retry invariants -> wipe encrypted payload & revoke full family
      await authModel.wipeGraceReplayPayloadForSession(conn, existing.id);
      await authModel.revokeSessionFamily(conn, existing.token_family_id, 'REFRESH_REUSE_DETECTED');
      await authModel.createAuditLog(conn, {
        actorUserId: existing.user_id,
        targetUserId: existing.user_id,
        eventType: 'AUTH_REFRESH',
        outcome: 'REUSE_REVOKED',
        metadata: { tokenFamilyId: existing.token_family_id }
      });
      return { rejectedStatus: 401, message: 'Refresh credential revoked or already used.' };
    }

    if (!existing.is_refresh_valid) {
      await authModel.consumeAndRevokeSession(conn, existing.id, 'REFRESH_EXPIRED');
      return { rejectedStatus: 401, message: 'Refresh credential has expired.' };
    }

    const userContext = await authModel.loadUserAccessContext(conn, existing.user_id);
    if (!isSessionContextAuthorized(userContext, existing.account_type)) {
      await authModel.revokeAllUserSessions(conn, existing.user_id, 'SESSION_ROLE_MISMATCH_OR_INACTIVE');
      return { rejectedStatus: 401, message: 'Account is inactive, disabled, or no longer matches session role.' };
    }

    const { sessionId: newSessionId, payload: sessionPayload } = await issueSessionInTransaction(
      conn,
      {
        userId: existing.user_id,
        clientType: clientType || existing.client_type,
        accountType: existing.account_type,
        tokenFamilyId: existing.token_family_id,
        rotatedFromSessionId: existing.id,
        includeSessionMeta: true
      }
    );

    const encryptedReplayPayload = encryptScopedSecret(
      JSON.stringify({
        accessToken: sessionPayload.accessToken,
        refreshToken: sessionPayload.refreshToken
      }),
      REFRESH_GRACE_PURPOSE
    );

    await authModel.markSessionRotatedWithGrace(conn, {
      sessionId: existing.id,
      rotatedToSessionId: newSessionId,
      graceSeconds,
      encryptedReplayPayload
    });

    return { rejectedStatus: null, payload: sessionPayload };
  });

  if (outcome.rejectedStatus) {
    throw ApiError.unauthorized(outcome.message);
  }
  return outcome.payload;
};

const logout = async ({ sessionId, userId }) => {
  return runInTransaction(async (conn) => {
    await authModel.consumeAndRevokeSession(conn, sessionId, 'LOGOUT');
    await authModel.createAuditLog(conn, {
      actorUserId: userId,
      targetUserId: userId,
      eventType: 'AUTH_LOGOUT',
      outcome: 'SUCCESS'
    });
    return { loggedOut: true };
  });
};

/**
 * Issue administrator-authorized reset token for password recovery.
 */
const issuePasswordRecoveryToken = async ({ actorUserId, targetUserId, caseReference = null, ttlMinutes = 30 }) => {
  return runInTransaction(async (conn) => {
    const user = await authModel.loadUserAccessContext(conn, targetUserId);
    if (!user) {
      throw ApiError.notFound('Target user account not found.');
    }

    await securityWorkflowModel.revokePendingRecoveryTokensForUser(conn, targetUserId);

    const rawResetToken = generateOpaqueToken('sstrst');
    const tokenId = crypto.randomUUID();
    const record = await securityWorkflowModel.createPasswordRecoveryTokenRecord(conn, {
      id: tokenId,
      userId: targetUserId,
      issuedByUserId: actorUserId,
      tokenHash: sha256Hex(rawResetToken),
      caseReference,
      ttlMinutes
    });

    await authModel.createAuditLog(conn, {
      actorUserId,
      targetUserId,
      eventType: 'PASSWORD_RECOVERY_ISSUED',
      outcome: 'SUCCESS',
      metadata: { tokenId, caseReference }
    });

    return {
      recoveryId: tokenId,
      resetToken: rawResetToken,
      expiresAtUtc: record.expires_at_utc
    };
  });
};

/**
 * Consume reset token and update password atomically, revoking active sessions.
 */
const recoverPassword = async ({ token, newPassword, confirmPassword }) => {
  if (String(newPassword || '').length < 8) {
    throw ApiError.unprocessable('New password must be at least 8 characters long.');
  }
  if (newPassword !== confirmPassword) {
    throw ApiError.unprocessable('New password and confirmation do not match.');
  }

  return runInTransaction(async (conn) => {
    const tokenRow = await securityWorkflowModel.findRecoveryTokenByHashForUpdate(
      conn,
      sha256Hex(String(token || '').trim())
    );
    if (!tokenRow) {
      throw ApiError.unauthorized('Invalid password recovery token.');
    }
    if (tokenRow.revoked_at_utc !== null || tokenRow.consumed_at_utc !== null || !tokenRow.is_not_expired) {
      throw ApiError.unauthorized('Password recovery token is expired or already consumed.');
    }

    const userContext = await authModel.loadUserAccessContext(conn, tokenRow.user_id);
    if (!userContext || userContext.status !== 'ACTIVE') {
      throw ApiError.forbidden('Account is disabled or inactive.');
    }

    const newHash = await hashPassword(newPassword);
    await conn.execute(
      `UPDATE users
       SET password_hash = ?,
           must_change_password = 0,
           password_changed_at_utc = UTC_TIMESTAMP(3),
           version = version + 1,
           updated_at_utc = UTC_TIMESTAMP(3)
       WHERE id = ?;`,
      [newHash, userContext.id]
    );

    await securityWorkflowModel.consumeRecoveryToken(conn, tokenRow.id);
    await securityWorkflowModel.consumeTemporaryCredentialsForUser(conn, userContext.id);
    await authModel.revokeAllUserSessions(conn, userContext.id, 'PASSWORD_RECOVERED');
    await authModel.createAuditLog(conn, {
      actorUserId: userContext.id,
      targetUserId: userContext.id,
      eventType: 'PASSWORD_RECOVERED',
      outcome: 'SUCCESS'
    });

    return { passwordRecovered: true };
  });
};

const executeIssueTemporaryCredential = async (
  conn,
  { actorUserId, targetUserId, revealTtlMinutes = 10 }
) => {
  const targetUser = await authModel.loadUserAccessContext(conn, targetUserId);
  if (!targetUser) {
    throw ApiError.notFound('Target user not found.');
  }

  const rawTempPassword = `Sst#${crypto.randomBytes(6).toString('hex')}`;
  const tempHash = await hashPassword(rawTempPassword);

  await conn.execute(
    `UPDATE users
     SET password_hash = ?,
         must_change_password = 1,
         version = version + 1,
         updated_at_utc = UTC_TIMESTAMP(3)
     WHERE id = ?;`,
    [tempHash, targetUserId]
  );

  await securityWorkflowModel.consumeTemporaryCredentialsForUser(conn, targetUserId);
  await authModel.revokeAllUserSessions(conn, targetUserId, 'TEMP_CREDENTIAL_ISSUED');

  const credentialId = crypto.randomUUID();
  const record = await securityWorkflowModel.createTemporaryCredentialRecord(conn, {
    id: credentialId,
    targetUserId,
    issuedByUserId: actorUserId,
    encryptedOncePayload: encryptSecret(rawTempPassword),
    revealTtlMinutes
  });

  await authModel.createAuditLog(conn, {
    actorUserId,
    targetUserId,
    eventType: 'TEMP_CREDENTIAL_ISSUED',
    outcome: 'SUCCESS',
    metadata: { credentialId }
  });

  return {
    credentialId,
    targetUserId,
    revealExpiresAtUtc: record.reveal_expires_at_utc
  };
};

const issueTemporaryCredential = async ({
  actorUserId,
  targetUserId,
  revealTtlMinutes = 10,
  connection = null
}) => {
  if (connection) {
    return executeIssueTemporaryCredential(connection, {
      actorUserId,
      targetUserId,
      revealTtlMinutes
    });
  }
  return runInTransaction(async (conn) =>
    executeIssueTemporaryCredential(conn, {
      actorUserId,
      targetUserId,
      revealTtlMinutes
    })
  );
};

const revealTemporaryCredentialOnce = async ({ actorUserId, credentialId }) => {
  return runInTransaction(async (conn) => {
    const row = await securityWorkflowModel.getTemporaryCredentialForUpdate(conn, credentialId);
    if (!row) {
      throw ApiError.notFound('Temporary credential record not found.');
    }
    if (
      !row.encrypted_once_payload ||
      row.revealed_at_utc !== null ||
      row.consumed_at_utc !== null ||
      !row.is_reveal_window_open
    ) {
      throw ApiError.forbidden('Temporary credential reveal window has expired or was already consumed.');
    }

    const plainTempPassword = decryptSecret(row.encrypted_once_payload);
    await securityWorkflowModel.markTemporaryCredentialRevealedAndWipe(conn, credentialId);

    await authModel.createAuditLog(conn, {
      actorUserId,
      targetUserId: row.target_user_id,
      eventType: 'TEMP_CREDENTIAL_REVEALED',
      outcome: 'SUCCESS',
      metadata: { credentialId }
    });

    return {
      credentialId,
      temporaryPassword: plainTempPassword
    };
  });
};

const startAdminVisit = async ({ userId, pageKey }) => {
  return runInTransaction(async (conn) => {
    const visitId = crypto.randomUUID();
    const visit = await securityWorkflowModel.createAdminVisit(conn, {
      visitId,
      userId,
      pageKey,
      durationMinutes: ADMIN_VISIT_MAX_MINUTES
    });
    await authModel.createAuditLog(conn, {
      actorUserId: userId,
      targetUserId: userId,
      eventType: 'ADMIN_VISIT_STARTED',
      outcome: 'SUCCESS',
      metadata: { visitId, pageKey }
    });
    return visit;
  });
};

const endAdminVisit = async ({ userId, visitId }) => {
  return runInTransaction(async (conn) => {
    const visit = await securityWorkflowModel.endAdminVisitById(conn, { visitId, userId });
    if (!visit) {
      throw ApiError.notFound('Protected administrator visit not found.');
    }
    await authModel.createAuditLog(conn, {
      actorUserId: userId,
      targetUserId: userId,
      eventType: 'ADMIN_VISIT_ENDED',
      outcome: 'SUCCESS',
      metadata: { visitId, status: visit.status }
    });
    return visit;
  });
};

const assignAdminCustodian = async ({ assignedByUserId, adminUserId, custodianUserId }) => {
  if (adminUserId === custodianUserId) {
    throw ApiError.unprocessable('Administrator custodian must be a distinct active administrator.');
  }

  return runInTransaction(async (conn) => {
    const adminCtx = await authModel.loadUserAccessContext(conn, adminUserId);
    const custodianCtx = await authModel.loadUserAccessContext(conn, custodianUserId);

    if (!adminCtx || adminCtx.status !== 'ACTIVE' || !adminCtx.role.isWildcardAdmin) {
      throw ApiError.badRequest('Target administrator must be an active administrator account.');
    }
    if (!custodianCtx || custodianCtx.status !== 'ACTIVE' || !custodianCtx.role.isWildcardAdmin) {
      throw ApiError.badRequest('Assigned custodian must be a separate active administrator account.');
    }

    await securityWorkflowModel.upsertAdminCustodian(conn, {
      adminUserId,
      custodianUserId,
      assignedByUserId
    });

    await authModel.createAuditLog(conn, {
      actorUserId: assignedByUserId,
      targetUserId: adminUserId,
      eventType: 'ADMIN_CUSTODIAN_ASSIGNED',
      outcome: 'SUCCESS',
      metadata: { custodianUserId }
    });

    return { adminUserId, custodianUserId, active: true };
  });
};

const initiateAdminRecoveryCase = async ({ initiatedByUserId, targetAdminUserId, caseReference }) => {
  return runInTransaction(async (conn) => {
    // Global Lock Order: Tier 1 users (sorted ascending by id) -> Tier 2 admin_recovery_cases (sorted ascending by id)
    const [targetAdmin] = await authModel.findUsersByIdsForUpdate(conn, [targetAdminUserId]);
    if (
      !targetAdmin ||
      targetAdmin.status !== 'ACTIVE' ||
      targetAdmin.role_status !== 'ACTIVE' ||
      !targetAdmin.is_wildcard_admin
    ) {
      throw ApiError.badRequest('Target administrator account is not eligible for recovery.');
    }

    const custodianRow = await securityWorkflowModel.getActiveCustodianForAdmin(conn, targetAdminUserId);
    if (!custodianRow || custodianRow.custodian_status !== 'ACTIVE') {
      throw ApiError.badRequest('No active administrator custodian is assigned for target administrator.');
    }
    if (custodianRow.custodian_user_id === targetAdminUserId) {
      throw ApiError.forbidden('Target administrator cannot serve as own custodian.');
    }

    const custodianCtx = await authModel.loadUserAccessContext(conn, custodianRow.custodian_user_id);
    if (
      !custodianCtx ||
      custodianCtx.status !== 'ACTIVE' ||
      custodianCtx.role.status !== 'ACTIVE' ||
      !custodianCtx.role.isWildcardAdmin
    ) {
      throw ApiError.badRequest('Assigned administrator custodian is not active or eligible.');
    }

    const cleanCaseReference = String(caseReference).trim();
    const caseId = crypto.randomUUID();
    const supersededCases = await securityWorkflowModel.supersedeOpenAdminRecoveryCases(conn, {
      targetAdminUserId
    });

    for (const oldCase of supersededCases) {
      await authModel.createAuditLog(conn, {
        actorUserId: initiatedByUserId,
        targetUserId: targetAdminUserId,
        eventType: 'ADMIN_RECOVERY_SUPERSEDED',
        outcome: 'CANCELLED',
        metadata: {
          caseId: oldCase.id,
          caseReference: oldCase.case_reference,
          previousStatus: oldCase.status,
          supersededByCaseId: caseId,
          reason: 'SUPERSEDED_BY_NEW_RECOVERY_CASE'
        }
      });
    }

    await securityWorkflowModel.createAdminRecoveryCase(conn, {
      caseId,
      targetAdminUserId,
      custodianUserId: custodianRow.custodian_user_id,
      initiatedByUserId,
      caseReference: cleanCaseReference
    });

    await authModel.createAuditLog(conn, {
      actorUserId: initiatedByUserId,
      targetUserId: targetAdminUserId,
      eventType: 'ADMIN_RECOVERY_INITIATED',
      outcome: 'PENDING_APPROVAL',
      metadata: {
        caseId,
        caseReference: cleanCaseReference,
        custodianUserId: custodianRow.custodian_user_id,
        supersededCount: supersededCases.length
      }
    });

    return {
      caseId,
      targetAdminUserId,
      custodianUserId: custodianRow.custodian_user_id,
      caseReference: cleanCaseReference,
      status: 'PENDING_APPROVAL',
      supersededCount: supersededCases.length
    };
  });
};

/**
 * Dual-custodian recovery approval & out-of-band token issuance.
 *
 * Recovery Token Handoff Policy:
 * - Only the assigned active custodian (`actorUserId === row.custodian_user_id`) who passes
 *   Bearer auth, `auth.admin_recovery.approve`, an active 15-minute protected visit, and fresh
 *   `currentPassword` verification receives the single-use raw `approvalToken` once in the response.
 * - `sst-backend` persists strictly the SHA-256 hash in `admin_recovery_cases.approval_token_hash`
 *   with a 5-minute replacement deadline (`replacement_deadline_utc`, capped at 10m approval window).
 * - Target identity verification & out-of-band delivery remain manual custodian verification/handoff;
 *   no automated SMS/Email/OTP delivery channel is approved in this release.
 */
const approveAdminRecoveryCase = async ({ actorUserId, caseId, currentPassword }) => {
  const outcome = await runInTransaction(async (conn) => {
    const caseMeta = await securityWorkflowModel.getAdminRecoveryCaseMeta(conn, caseId);
    const lockedUsers = await authModel.findUsersByIdsForUpdate(conn, [
      actorUserId,
      caseMeta?.target_admin_user_id
    ]);
    const userById = new Map(lockedUsers.map((u) => [u.id, u]));
    const actor = userById.get(actorUserId) || null;
    const candidateHash = actor ? actor.password_hash : DUMMY_BCRYPT_HASH;
    const passwordValid = await verifyPassword(String(currentPassword || ''), candidateHash);

    if (
      !actor ||
      actor.status !== 'ACTIVE' ||
      actor.role_status !== 'ACTIVE' ||
      !actor.is_wildcard_admin ||
      !passwordValid
    ) {
      await authModel.createAuditLog(pool, {
        actorUserId,
        targetUserId: actorUserId,
        eventType: 'ADMIN_RECOVERY_APPROVAL_FAILED',
        outcome: 'DENIED',
        metadata: { caseId, reason: 'INVALID_CUSTODIAN_CREDENTIALS' }
      });
      return {
        rejectedStatus: 401,
        message: 'Administrator recovery approval authentication failed.'
      };
    }

    if (!caseMeta) {
      return {
        rejectedStatus: 404,
        message: 'Administrator recovery case not found.'
      };
    }

    const row = await securityWorkflowModel.getAdminRecoveryCaseForUpdate(conn, caseId);
    if (!row || row.target_admin_user_id !== caseMeta.target_admin_user_id) {
      return {
        rejectedStatus: 404,
        message: 'Administrator recovery case not found.'
      };
    }
    if (actorUserId === row.target_admin_user_id || actorUserId !== row.custodian_user_id) {
      await authModel.createAuditLog(pool, {
        actorUserId,
        targetUserId: row.target_admin_user_id,
        eventType: 'ADMIN_RECOVERY_APPROVAL_FAILED',
        outcome: 'DENIED',
        metadata: { caseId, reason: 'NOT_ASSIGNED_CUSTODIAN' }
      });
      return {
        rejectedStatus: 403,
        message: 'Only the assigned independent custodian can approve this recovery case.'
      };
    }

    const activeCustodian = await securityWorkflowModel.getActiveCustodianForAdmin(
      conn,
      row.target_admin_user_id
    );
    if (!activeCustodian || activeCustodian.custodian_user_id !== actorUserId) {
      return {
        rejectedStatus: 403,
        message: 'Assigned independent custodian verification failed.'
      };
    }

    const targetAdmin = userById.get(row.target_admin_user_id) || null;
    if (
      !targetAdmin ||
      targetAdmin.status !== 'ACTIVE' ||
      targetAdmin.role_status !== 'ACTIVE' ||
      !targetAdmin.is_wildcard_admin
    ) {
      return {
        rejectedStatus: 403,
        message: 'Target administrator account is no longer eligible for recovery.'
      };
    }

    const hasNewer = await securityWorkflowModel.hasNewerRecoveryCaseForTarget(conn, {
      targetAdminUserId: row.target_admin_user_id,
      caseId,
      afterCreatedAtUtc: row.created_at_utc
    });
    if (hasNewer || row.status === 'CANCELLED') {
      return {
        rejectedStatus: 409,
        message: 'Recovery case has been cancelled or superseded.'
      };
    }

    if (row.status === 'APPROVED' && (!row.is_approval_active || !row.is_replacement_active)) {
      await securityWorkflowModel.markAdminRecoveryCaseExpired(conn, caseId);
      await authModel.createAuditLog(conn, {
        actorUserId,
        targetUserId: row.target_admin_user_id,
        eventType: 'ADMIN_RECOVERY_EXPIRED',
        outcome: 'EXPIRED',
        metadata: { caseId, caseReference: row.case_reference }
      });
      return {
        rejectedStatus: 409,
        message: 'Recovery case has expired and can no longer be approved.'
      };
    }

    if (row.status === 'EXPIRED') {
      return {
        rejectedStatus: 409,
        message: 'Recovery case has expired and can no longer be approved.'
      };
    }

    if (row.status !== 'PENDING_APPROVAL') {
      return {
        rejectedStatus: 409,
        message: `Recovery case cannot be approved in status ${row.status}.`
      };
    }

    const approvalToken = generateOpaqueToken('sstrappr');
    const times = await securityWorkflowModel.approveAdminRecoveryCase(conn, {
      caseId,
      approvalTokenHash: sha256Hex(approvalToken),
      approvalWindowMinutes: ADMIN_APPROVAL_TTL_MINUTES,
      replacementConfirmMinutes: ADMIN_REPLACEMENT_CONFIRM_MINUTES
    });

    await authModel.createAuditLog(conn, {
      actorUserId,
      targetUserId: row.target_admin_user_id,
      eventType: 'ADMIN_RECOVERY_APPROVED',
      outcome: 'APPROVED',
      metadata: { caseId, caseReference: row.case_reference }
    });

    return {
      rejectedStatus: null,
      payload: {
        caseId,
        status: 'APPROVED',
        approvalToken,
        approvedAtUtc: times.approved_at_utc,
        approvalExpiresAtUtc: times.approval_expires_at_utc,
        replacementDeadlineUtc: times.replacement_deadline_utc
      }
    };
  });

  if (outcome.rejectedStatus === 401) throw ApiError.unauthorized(outcome.message);
  if (outcome.rejectedStatus === 403) throw ApiError.forbidden(outcome.message);
  if (outcome.rejectedStatus === 404) throw ApiError.notFound(outcome.message);
  if (outcome.rejectedStatus === 409) throw ApiError.conflict(outcome.message);
  return outcome.payload;
};

const cancelAdminRecoveryCase = async ({ actorUserId, caseId, currentPassword, reason = null }) => {
  const cleanReason = reason ? String(reason).trim() : 'Cancelled by authorized administrator';

  const outcome = await runInTransaction(async (conn) => {
    const caseMeta = await securityWorkflowModel.getAdminRecoveryCaseMeta(conn, caseId);
    const lockedUsers = await authModel.findUsersByIdsForUpdate(conn, [
      actorUserId,
      caseMeta?.target_admin_user_id
    ]);
    const userById = new Map(lockedUsers.map((u) => [u.id, u]));
    const actor = userById.get(actorUserId) || null;
    const candidateHash = actor ? actor.password_hash : DUMMY_BCRYPT_HASH;
    const passwordValid = await verifyPassword(String(currentPassword || ''), candidateHash);

    if (!actor || actor.status !== 'ACTIVE' || actor.role_status !== 'ACTIVE' || !passwordValid) {
      await authModel.createAuditLog(pool, {
        actorUserId,
        targetUserId: actorUserId,
        eventType: 'ADMIN_RECOVERY_CANCEL_FAILED',
        outcome: 'DENIED',
        metadata: { caseId, reason: 'INVALID_CREDENTIALS' }
      });
      return {
        rejectedStatus: 401,
        message: 'Administrator authentication failed.'
      };
    }

    if (!caseMeta) {
      return {
        rejectedStatus: 404,
        message: 'Administrator recovery case not found.'
      };
    }

    const row = await securityWorkflowModel.getAdminRecoveryCaseForUpdate(conn, caseId);
    if (!row || row.target_admin_user_id !== caseMeta.target_admin_user_id) {
      return {
        rejectedStatus: 404,
        message: 'Administrator recovery case not found.'
      };
    }

    const isCaseParticipant =
      actorUserId === row.target_admin_user_id ||
      actorUserId === row.custodian_user_id ||
      actorUserId === row.initiated_by_user_id;

    if (!isCaseParticipant) {
      await authModel.createAuditLog(pool, {
        actorUserId,
        targetUserId: row.target_admin_user_id,
        eventType: 'ADMIN_RECOVERY_CANCEL_FAILED',
        outcome: 'DENIED',
        metadata: { caseId, reason: 'UNRELATED_ACTOR_FORBIDDEN' }
      });
      return {
        rejectedStatus: 403,
        message: 'You are not authorized to cancel this administrator recovery case.'
      };
    }

    if (row.status === 'CONFIRMED') {
      return {
        rejectedStatus: 409,
        message: 'Completed administrator recovery case cannot be cancelled.'
      };
    }

    if (row.status === 'CANCELLED') {
      return {
        rejectedStatus: 409,
        message: 'Administrator recovery case is already cancelled or superseded.'
      };
    }

    if (row.status === 'APPROVED' && (!row.is_approval_active || !row.is_replacement_active)) {
      await securityWorkflowModel.markAdminRecoveryCaseExpired(conn, caseId);
      await authModel.createAuditLog(conn, {
        actorUserId,
        targetUserId: row.target_admin_user_id,
        eventType: 'ADMIN_RECOVERY_EXPIRED',
        outcome: 'EXPIRED',
        metadata: { caseId, caseReference: row.case_reference }
      });
      return {
        rejectedStatus: 409,
        message: 'Expired administrator recovery case cannot be cancelled.'
      };
    }

    if (row.status === 'EXPIRED') {
      return {
        rejectedStatus: 409,
        message: 'Expired administrator recovery case cannot be cancelled.'
      };
    }

    await securityWorkflowModel.cancelAdminRecoveryCase(conn, caseId);
    const cancelledAtUtc = new Date().toISOString();

    await authModel.createAuditLog(conn, {
      actorUserId,
      targetUserId: row.target_admin_user_id,
      eventType: 'ADMIN_RECOVERY_CANCELLED',
      outcome: 'CANCELLED',
      metadata: {
        caseId,
        caseReference: row.case_reference,
        previousStatus: row.status,
        reason: cleanReason,
        cancelledAtUtc
      }
    });

    return {
      rejectedStatus: null,
      payload: {
        caseId,
        status: 'CANCELLED',
        reason: cleanReason,
        cancelledAtUtc,
        invalidatedApprovalCredentials: true
      }
    };
  });

  if (outcome.rejectedStatus === 401) throw ApiError.unauthorized(outcome.message);
  if (outcome.rejectedStatus === 403) throw ApiError.forbidden(outcome.message);
  if (outcome.rejectedStatus === 404) throw ApiError.notFound(outcome.message);
  if (outcome.rejectedStatus === 409) throw ApiError.conflict(outcome.message);
  return outcome.payload;
};

const confirmAdminAuthenticatorReplacement = async ({ caseId, approvalToken, newPassword, confirmPassword }) => {
  if (String(newPassword || '').length < 8) {
    throw ApiError.unprocessable('New password must be at least 8 characters long.');
  }
  if (newPassword !== confirmPassword) {
    throw ApiError.unprocessable('New password and confirmation do not match.');
  }

  const outcome = await runInTransaction(async (conn) => {
    // Global Lock Order: resolve target user first without locks -> Tier 1 users -> Tier 2 admin_recovery_cases
    const caseMeta = await securityWorkflowModel.getAdminRecoveryCaseMeta(conn, caseId);
    if (!caseMeta) {
      return { rejectedStatus: 404, message: 'Administrator recovery case not found.' };
    }

    const [targetAdmin] = await authModel.findUsersByIdsForUpdate(conn, [
      caseMeta.target_admin_user_id
    ]);

    const row = await securityWorkflowModel.getAdminRecoveryCaseForUpdate(conn, caseId);
    if (!row || row.target_admin_user_id !== caseMeta.target_admin_user_id) {
      return { rejectedStatus: 404, message: 'Administrator recovery case not found.' };
    }

    const hasNewer = await securityWorkflowModel.hasNewerRecoveryCaseForTarget(conn, {
      targetAdminUserId: row.target_admin_user_id,
      caseId,
      afterCreatedAtUtc: row.created_at_utc
    });
    if (hasNewer || row.status === 'CANCELLED') {
      return {
        rejectedStatus: 409,
        message: 'Recovery case has been cancelled or superseded.'
      };
    }

    if (row.status === 'CONFIRMED') {
      return {
        rejectedStatus: 409,
        message: 'Recovery case approval is not active or has already been used.'
      };
    }

    if (row.status === 'EXPIRED') {
      return {
        rejectedStatus: 401,
        message: 'Recovery approval or 5-minute replacement window has expired.'
      };
    }

    if (row.status !== 'APPROVED') {
      return {
        rejectedStatus: 409,
        message: 'Recovery case approval is not active or has already been used.'
      };
    }

    if (!row.is_approval_active || !row.is_replacement_active) {
      await securityWorkflowModel.markAdminRecoveryCaseExpired(conn, caseId);
      await authModel.createAuditLog(conn, {
        actorUserId: row.target_admin_user_id,
        targetUserId: row.target_admin_user_id,
        eventType: 'ADMIN_RECOVERY_EXPIRED',
        outcome: 'EXPIRED',
        metadata: { caseId, caseReference: row.case_reference }
      });
      return {
        rejectedStatus: 401,
        message: 'Recovery approval or 5-minute replacement window has expired.'
      };
    }

    if (!approvalToken || !row.approval_token_hash || sha256Hex(approvalToken) !== row.approval_token_hash) {
      return {
        rejectedStatus: 401,
        message: 'Invalid one-time recovery approval token.'
      };
    }

    if (
      !targetAdmin ||
      targetAdmin.status !== 'ACTIVE' ||
      targetAdmin.role_status !== 'ACTIVE' ||
      !targetAdmin.is_wildcard_admin
    ) {
      return {
        rejectedStatus: 403,
        message: 'Target administrator account is not eligible for recovery.'
      };
    }

    const newHash = await hashPassword(newPassword);
    await conn.execute(
      `UPDATE users
       SET password_hash = ?,
           must_change_password = 0,
           password_changed_at_utc = UTC_TIMESTAMP(3),
           version = version + 1,
           updated_at_utc = UTC_TIMESTAMP(3)
       WHERE id = ?;`,
      [newHash, row.target_admin_user_id]
    );

    await securityWorkflowModel.confirmAdminRecoveryCase(conn, caseId);
    await securityWorkflowModel.consumeTemporaryCredentialsForUser(conn, row.target_admin_user_id);
    await authModel.revokeAllUserSessions(conn, row.target_admin_user_id, 'ADMIN_RECOVERY_CONFIRMED');
    await securityWorkflowModel.revokePendingRecoveryTokensForUser(conn, row.target_admin_user_id);

    await authModel.createAuditLog(conn, {
      actorUserId: row.target_admin_user_id,
      targetUserId: row.target_admin_user_id,
      eventType: 'ADMIN_RECOVERY_CONFIRMED',
      outcome: 'SUCCESS',
      metadata: { caseId, caseReference: row.case_reference }
    });

    return {
      rejectedStatus: null,
      payload: {
        caseId,
        status: 'CONFIRMED',
        passwordReset: true,
        sessionsRevoked: true
      }
    };
  });

  if (outcome.rejectedStatus === 401) throw ApiError.unauthorized(outcome.message);
  if (outcome.rejectedStatus === 403) throw ApiError.forbidden(outcome.message);
  if (outcome.rejectedStatus === 404) throw ApiError.notFound(outcome.message);
  if (outcome.rejectedStatus === 409) throw ApiError.conflict(outcome.message);
  return outcome.payload;
};

const setUserDisabledStatus = async ({ actorUserId, targetUserId, disabled }) => {
  if (disabled && actorUserId === targetUserId) {
    throw ApiError.forbidden('Administrators cannot disable their own account.');
  }

  return runInTransaction(async (conn) => {
    // Lock all active organization wildcard admins deterministically to prevent concurrent last-admin bypass
    const [activeOrgAdmins] = await conn.execute(
      `SELECT u.id
       FROM users u
       INNER JOIN roles r ON r.id = u.role_id
       WHERE u.status = 'ACTIVE'
         AND r.is_wildcard_admin = 1
         AND r.scope_mode = 'ORGANIZATION'
         AND r.status = 'ACTIVE'
       ORDER BY u.id ASC
       FOR UPDATE;`
    );

    const [actorRows] = await conn.execute(
      'SELECT id, status FROM users WHERE id = ? LIMIT 1 FOR UPDATE;',
      [actorUserId]
    );
    if (!actorRows[0] || actorRows[0].status !== 'ACTIVE') {
      throw ApiError.unauthorized('Acting administrator account is no longer active.');
    }

    await conn.execute('SELECT id FROM users WHERE id = ? LIMIT 1 FOR UPDATE;', [targetUserId]);

    const target = await authModel.loadUserAccessContext(conn, targetUserId);
    if (!target) {
      throw ApiError.notFound('User not found.');
    }

    if (disabled) {
      const isActiveWildcardOrgAdmin = activeOrgAdmins.some((row) => row.id === targetUserId);
      if (isActiveWildcardOrgAdmin && activeOrgAdmins.length <= 1) {
        throw ApiError.conflict('Cannot disable the last active organization administrator.');
      }
    }

    const nextStatus = disabled ? 'DISABLED' : 'ACTIVE';
    await conn.execute(
      `UPDATE users
       SET status = ?,
           disabled_at_utc = IF(? = 'DISABLED', UTC_TIMESTAMP(3), NULL),
           version = version + 1,
           updated_at_utc = UTC_TIMESTAMP(3)
       WHERE id = ?;`,
      [nextStatus, nextStatus, targetUserId]
    );

    if (disabled) {
      await authModel.revokeAllUserSessions(conn, targetUserId, 'ACCOUNT_DISABLED');
    }

    await authModel.createAuditLog(conn, {
      actorUserId,
      targetUserId,
      eventType: disabled ? 'USER_DISABLED' : 'USER_ENABLED',
      outcome: 'SUCCESS'
    });

    return { userId: targetUserId, status: nextStatus };
  });
};

const getFarmerCreationOptions = async () => {
  return authModel.listActiveBranchesAndFarms(pool);
};

const listFarmerAccounts = async () => {
  return authModel.listFarmerAccounts(pool);
};

const resolveVerifiedBranchAndFarms = async (conn, branchId, rawFarmIds) => {
  const targetFarmIds = Array.from(new Set((Array.isArray(rawFarmIds) ? rawFarmIds : []).filter(Boolean)));
  if (targetFarmIds.length === 0) {
    throw ApiError.unprocessable('At least one active farm assignment is required.');
  }

  const primaryBranch = await authModel.getBranchById(conn, branchId);
  if (!primaryBranch || primaryBranch.status !== 'ACTIVE') {
    throw ApiError.unprocessable('Selected branch does not exist or is inactive.');
  }

  const verifiedFarms = [];
  const branchSet = new Set([branchId]);
  for (const fId of targetFarmIds) {
    const farm = await authModel.getFarmById(conn, fId);
    if (!farm || farm.status !== 'ACTIVE') {
      throw ApiError.unprocessable('One or more selected farms do not exist or are inactive.');
    }
    if (farm.branch_id !== branchId) {
      throw ApiError.unprocessable('Selected farm does not belong to the specified branch.');
    }
    verifiedFarms.push(farm);
    branchSet.add(farm.branch_id);
  }
  return { branchSet, verifiedFarms };
};

const syncFarmerAssignmentsInTx = async (conn, { userId, actorUserId, branchSet, verifiedFarms }) => {
  await conn.execute('UPDATE user_branch_assignments SET is_active = 0, updated_at_utc = UTC_TIMESTAMP(3) WHERE user_id = ?;', [userId]);
  for (const assignedBranchId of branchSet) {
    await conn.execute(
      `INSERT INTO user_branch_assignments (
        user_id, branch_id, is_active, assigned_by_user_id, created_at_utc, updated_at_utc
      ) VALUES (?, ?, 1, ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))
      ON DUPLICATE KEY UPDATE
        is_active = 1,
        assigned_by_user_id = VALUES(assigned_by_user_id),
        updated_at_utc = UTC_TIMESTAMP(3);`,
      [userId, assignedBranchId, actorUserId]
    );
  }

  await conn.execute('UPDATE user_farm_assignments SET is_active = 0, updated_at_utc = UTC_TIMESTAMP(3) WHERE user_id = ?;', [userId]);
  for (const farm of verifiedFarms) {
    await conn.execute(
      `INSERT INTO user_farm_assignments (
        user_id, farm_id, branch_id, is_active, assigned_by_user_id, created_at_utc, updated_at_utc
      ) VALUES (?, ?, ?, 1, ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))
      ON DUPLICATE KEY UPDATE
        is_active = 1,
        branch_id = VALUES(branch_id),
        assigned_by_user_id = VALUES(assigned_by_user_id),
        updated_at_utc = UTC_TIMESTAMP(3);`,
      [userId, farm.id, farm.branch_id, actorUserId]
    );
  }
};

const createFarmerAccount = async ({
  actorUserId,
  fullName,
  mobileNumber,
  password,
  branchId,
  farmId,
  farmIds = [],
  email = null
}) => {
  const cleanName = typeof fullName === 'string' ? fullName.trim() : '';
  const normalizedPhone = normalizeMobileNumber(mobileNumber);
  const rawPassword = typeof password === 'string' ? password : '';
  const cleanEmail = email && typeof email === 'string' && email.trim() ? email.trim() : null;

  if (cleanName.length < 2) {
    throw ApiError.unprocessable('Farmer name must be at least 2 characters long.');
  }
  if (!normalizedPhone) {
    throw ApiError.unprocessable('Enter a valid 10-digit or E.164 mobile number.');
  }
  if (rawPassword.length < 8) {
    throw ApiError.unprocessable('Initial password must be at least 8 characters long.');
  }

  const combinedFarmIds = [farmId, ...(Array.isArray(farmIds) ? farmIds : [])];

  return runInTransaction(async (conn) => {
    const farmerRole = await authModel.getActiveRoleByCode(conn, 'FARMER');
    if (!farmerRole) {
      throw ApiError.badRequest('FARMER role is missing or inactive.');
    }

    const { branchSet, verifiedFarms } = await resolveVerifiedBranchAndFarms(conn, branchId, combinedFarmIds);

    const existingPhoneUser = await authModel.findUserByPhoneForUpdate(conn, normalizedPhone);
    if (existingPhoneUser) {
      throw ApiError.conflict('Mobile number is already registered to another account.');
    }

    let username = `farmer_${normalizedPhone}`;
    const existingByUsername = await authModel.findUserByUsernameForUpdate(conn, username);
    if (existingByUsername) {
      username = `farmer_${normalizedPhone}_${crypto.randomBytes(3).toString('hex')}`;
    }

    const newUserId = crypto.randomUUID();
    const passwordHash = await hashPassword(rawPassword);

    await conn.execute(
      `INSERT INTO users (
        id, username, full_name, phone, email, password_hash, role_id,
        primary_branch_id, status, must_change_password, created_at_utc, updated_at_utc
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', 0, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3));`,
      [newUserId, username, cleanName, normalizedPhone, cleanEmail, passwordHash, farmerRole.id, branchId]
    );

    await syncFarmerAssignmentsInTx(conn, {
      userId: newUserId,
      actorUserId,
      branchSet,
      verifiedFarms
    });

    await authModel.createAuditLog(conn, {
      actorUserId,
      targetUserId: newUserId,
      branchId,
      farmId: verifiedFarms[0].id,
      eventType: 'FARMER_ACCOUNT_CREATED',
      outcome: 'SUCCESS',
      metadata: {
        roleCode: 'FARMER',
        branchId,
        farmIds: verifiedFarms.map((f) => f.id)
      }
    });

    const createdContext = await authModel.loadUserAccessContext(conn, newUserId);
    return {
      user: buildSafeAccountPayload(createdContext)
    };
  });
};

const getAdminDashboardSummary = async () => {
  const stats = await authModel.getAdminDashboardStats(pool);
  return {
    counts: stats.counts,
    recentFarmers: stats.recentFarmers,
    domainModuleStatus: {
      orders: 'PENDING_API',
      inventory: 'PENDING_API',
      catalogue: 'PENDING_API',
      deliveries: 'PENDING_API',
      payments: 'PENDING_API',
      reports: 'PENDING_API'
    }
  };
};

const getFarmerAccountDetail = async (farmerId) => {
  const farmer = await authModel.getFarmerAccountById(pool, farmerId);
  if (!farmer) {
    throw ApiError.notFound('Farmer / Customer account not found.');
  }
  return farmer;
};

const updateFarmerAccount = async ({
  actorUserId,
  farmerId,
  fullName,
  email,
  branchId,
  farmId,
  farmIds
}) => {
  return runInTransaction(async (conn) => {
    const targetUser = await authModel.findUserByIdForUpdate(conn, farmerId);
    if (!targetUser || targetUser.role_code !== 'FARMER') {
      throw ApiError.notFound('Farmer / Customer account not found.');
    }

    const nextName = fullName !== undefined ? String(fullName).trim() : targetUser.full_name;
    if (nextName.length < 2) {
      throw ApiError.unprocessable('Farmer name must be at least 2 characters long.');
    }
    const nextEmail =
      email === undefined
        ? targetUser.email
        : email && String(email).trim()
        ? String(email).trim()
        : null;

    const wantsScopeUpdate = branchId !== undefined || farmId !== undefined || farmIds !== undefined;
    const effectiveBranchId = branchId || targetUser.primary_branch_id;
    let verifiedFarms = null;
    let branchSet = null;

    if (wantsScopeUpdate) {
      if (!effectiveBranchId) {
        throw ApiError.unprocessable('Valid branchId UUID is required when updating farm access.');
      }
      const combinedFarmIds = [
        ...(farmId ? [farmId] : []),
        ...(Array.isArray(farmIds) ? farmIds : [])
      ];
      if (combinedFarmIds.length === 0) {
        throw ApiError.unprocessable('At least one active farm assignment must remain active.');
      }
      const verified = await resolveVerifiedBranchAndFarms(conn, effectiveBranchId, combinedFarmIds);
      branchSet = verified.branchSet;
      verifiedFarms = verified.verifiedFarms;
    }

    await conn.execute(
      `UPDATE users
       SET full_name = ?,
           email = ?,
           primary_branch_id = ?,
           version = version + 1,
           updated_at_utc = UTC_TIMESTAMP(3)
       WHERE id = ?;`,
      [nextName, nextEmail, effectiveBranchId, farmerId]
    );

    if (wantsScopeUpdate && branchSet && verifiedFarms) {
      await syncFarmerAssignmentsInTx(conn, {
        userId: farmerId,
        actorUserId,
        branchSet,
        verifiedFarms
      });
      // Invalidate existing sessions so farm-scope changes take effect immediately
      await authModel.revokeAllUserSessions(conn, farmerId, 'FARMER_SCOPE_UPDATED');
    }

    await authModel.createAuditLog(conn, {
      actorUserId,
      targetUserId: farmerId,
      branchId: effectiveBranchId,
      farmId: verifiedFarms ? verifiedFarms[0].id : null,
      eventType: 'FARMER_ACCOUNT_UPDATED',
      outcome: 'SUCCESS',
      metadata: {
        updatedFields: [
          fullName !== undefined ? 'fullName' : null,
          email !== undefined ? 'email' : null,
          wantsScopeUpdate ? 'farmAssignments' : null
        ].filter(Boolean),
        farmIds: verifiedFarms ? verifiedFarms.map((f) => f.id) : undefined
      }
    });

    const farmer = await authModel.getFarmerAccountById(conn, farmerId);
    return { farmer };
  });
};

const resetFarmerPasswordByAdmin = async ({
  actorUserId,
  farmerId,
  newPassword,
  confirmPassword
}) => {
  const rawNew = typeof newPassword === 'string' ? newPassword : '';
  const rawConfirm = typeof confirmPassword === 'string' ? confirmPassword : '';
  if (rawNew.length < 8) {
    throw ApiError.unprocessable('New password must be at least 8 characters long.');
  }
  if (rawNew !== rawConfirm) {
    throw ApiError.unprocessable('New password and confirmation do not match.');
  }

  return runInTransaction(async (conn) => {
    const targetUser = await authModel.findUserByIdForUpdate(conn, farmerId);
    if (!targetUser || targetUser.role_code !== 'FARMER') {
      throw ApiError.notFound('Farmer / Customer account not found.');
    }

    const newHash = await hashPassword(rawNew);
    await conn.execute(
      `UPDATE users
       SET password_hash = ?,
           must_change_password = 0,
           password_changed_at_utc = UTC_TIMESTAMP(3),
           version = version + 1,
           updated_at_utc = UTC_TIMESTAMP(3)
       WHERE id = ?;`,
      [newHash, farmerId]
    );
    await securityWorkflowModel.consumeTemporaryCredentialsForUser(conn, farmerId);
    await securityWorkflowModel.revokePendingRecoveryTokensForUser(conn, farmerId);
    await authModel.revokeAllUserSessions(conn, farmerId, 'ADMIN_FARMER_PASSWORD_RESET');

    await authModel.createAuditLog(conn, {
      actorUserId,
      targetUserId: farmerId,
      branchId: targetUser.primary_branch_id,
      eventType: 'FARMER_PASSWORD_RESET',
      outcome: 'SUCCESS',
      metadata: { roleCode: 'FARMER', adminControlled: true }
    });

    const farmer = await authModel.getFarmerAccountById(conn, farmerId);
    return { reset: true, farmer };
  });
};

const setFarmerAccountStatus = async ({ actorUserId, farmerId, status }) => {
  const nextStatus = String(status || '').trim().toUpperCase();
  if (!['ACTIVE', 'DISABLED'].includes(nextStatus)) {
    throw ApiError.unprocessable('Status must be ACTIVE or DISABLED.');
  }

  return runInTransaction(async (conn) => {
    const targetUser = await authModel.findUserByIdForUpdate(conn, farmerId);
    if (!targetUser || targetUser.role_code !== 'FARMER') {
      throw ApiError.notFound('Farmer / Customer account not found.');
    }

    await conn.execute(
      `UPDATE users
       SET status = ?,
           disabled_at_utc = IF(? = 'DISABLED', UTC_TIMESTAMP(3), NULL),
           version = version + 1,
           updated_at_utc = UTC_TIMESTAMP(3)
       WHERE id = ?;`,
      [nextStatus, nextStatus, farmerId]
    );

    if (nextStatus === 'DISABLED') {
      await authModel.revokeAllUserSessions(conn, farmerId, 'ACCOUNT_DISABLED');
    }

    await authModel.createAuditLog(conn, {
      actorUserId,
      targetUserId: farmerId,
      branchId: targetUser.primary_branch_id,
      eventType: nextStatus === 'DISABLED' ? 'FARMER_ACCOUNT_DISABLED' : 'FARMER_ACCOUNT_ENABLED',
      outcome: 'SUCCESS',
      metadata: { status: nextStatus }
    });

    const farmer = await authModel.getFarmerAccountById(conn, farmerId);
    return { farmer };
  });
};

module.exports = {
  buildSafeAccountPayload,
  login,
  refreshSession,
  logout,
  issuePasswordRecoveryToken,
  recoverPassword,
  issueTemporaryCredential,
  revealTemporaryCredentialOnce,
  startAdminVisit,
  endAdminVisit,
  assignAdminCustodian,
  initiateAdminRecoveryCase,
  approveAdminRecoveryCase,
  cancelAdminRecoveryCase,
  confirmAdminAuthenticatorReplacement,
  setUserDisabledStatus,
  getFarmerCreationOptions,
  listFarmerAccounts,
  createFarmerAccount,
  getAdminDashboardSummary,
  getFarmerAccountDetail,
  updateFarmerAccount,
  resetFarmerPasswordByAdmin,
  setFarmerAccountStatus
};
