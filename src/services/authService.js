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
  decryptSecret
} = require('../utils/securityCrypto');
const {
  generateTotpSecretBase32,
  buildOtpAuthUri,
  verifyTotpCode
} = require('../utils/totp');

const getAccessTtlMinutes = () => parseInt(process.env.ACCESS_TOKEN_TTL_MINUTES, 10) || 10;
const getRefreshTtlDays = () => parseInt(process.env.REFRESH_TOKEN_TTL_DAYS, 10) || 7;

const ADMIN_VISIT_MAX_MINUTES = 15;
const ADMIN_APPROVAL_TTL_MINUTES = 10;
const ADMIN_REPLACEMENT_CONFIRM_MINUTES = 5;

const buildSafeAccountPayload = (ctx) => ({
  id: ctx.id,
  username: ctx.username,
  fullName: ctx.fullName,
  phone: ctx.phone,
  email: ctx.email,
  status: ctx.status,
  mfaStatus: ctx.mfaStatus,
  authenticatorOptOut: ctx.authenticatorOptOut,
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

const issueSessionInTransaction = async (conn, { userId, clientType, tokenFamilyId = null, rotatedFromSessionId = null }) => {
  const accessTtlMinutes = getAccessTtlMinutes();
  const refreshTtlDays = getRefreshTtlDays();
  const accessToken = generateOpaqueToken('ssta');
  const refreshToken = generateOpaqueToken('sstr');
  const sessionId = crypto.randomUUID();
  const familyId = tokenFamilyId || crypto.randomUUID();

  const timestamps = await authModel.createAuthSession(conn, {
    sessionId,
    userId,
    tokenFamilyId: familyId,
    accessTokenHash: sha256Hex(accessToken),
    refreshTokenHash: sha256Hex(refreshToken),
    clientType,
    accessTtlMinutes,
    refreshTtlDays,
    rotatedFromSessionId
  });

  const userContext = await authModel.loadUserAccessContext(conn, userId);

  return {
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
};

/**
 * Unified SST login handler supporting password verification, forced temporary-password change,
 * voluntary password change (strictly gated on changePassword === true), TOTP enrollment/verification,
 * replay rejection, and authenticator disablement.
 */
const login = async (input, clientType = 'android') => {
  const username = String(input.username || '').trim();
  const password = String(input.password || '');
  const changePassword = input.changePassword === true;
  const enroll = input.enroll === true;
  const disableAuthenticator = input.disableAuthenticator === true;
  const newPassword = input.newPassword ? String(input.newPassword) : '';
  const confirmPassword = input.confirmPassword ? String(input.confirmPassword) : '';
  const code = input.code ? String(input.code).trim() : '';
  const setup = input.setup ? String(input.setup).trim() : '';

  return runInTransaction(async (conn) => {
    const user = await authModel.findUserByUsernameForUpdate(conn, username);
    const passwordMatches = user ? await verifyPassword(password, user.password_hash) : false;

    if (!user || !passwordMatches) {
      // Persist failed login audit outside tx rollback so audit log survives 401 throw
      await authModel.createAuditLog(pool, {
        targetUserId: user ? user.id : null,
        eventType: 'AUTH_LOGIN',
        outcome: 'FAILED',
        metadata: { username, reason: 'INVALID_CREDENTIALS' }
      });
      // Generic message prevents username enumeration
      throw ApiError.unauthorized('Invalid username or password.');
    }

    if (user.status !== 'ACTIVE' || user.role_status !== 'ACTIVE') {
      await authModel.createAuditLog(pool, {
        actorUserId: user.id,
        targetUserId: user.id,
        eventType: 'AUTH_LOGIN',
        outcome: 'DENIED',
        metadata: { reason: 'ACCOUNT_OR_ROLE_INACTIVE' }
      });
      throw ApiError.forbidden('Account is disabled or inactive.');
    }

    // Password change only triggers when changePassword === true (protects against autofill newPassword fields)
    if (changePassword) {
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

    const mfaState = await authModel.getMfaStateForUpdate(conn, user.id);
    const currentMfaStatus = mfaState?.status || 'NOT_ENROLLED';

    if (disableAuthenticator) {
      if (currentMfaStatus !== 'ENROLLED' || !mfaState?.encrypted_secret_active) {
        throw ApiError.badRequest('Authenticator is not currently enrolled.');
      }
      if (!code) {
        throw ApiError.unprocessable('Current authenticator code is required to disable authenticator.');
      }

      const activeSecret = decryptSecret(mfaState.encrypted_secret_active);
      const check = verifyTotpCode(activeSecret, code, {
        lastAcceptedStep: mfaState.last_accepted_step
      });
      if (!check.valid) {
        await authModel.createAuditLog(pool, {
          actorUserId: user.id,
          targetUserId: user.id,
          eventType: 'MFA_DISABLE',
          outcome: 'FAILED',
          metadata: { reason: check.reason }
        });
        throw ApiError.unauthorized('Invalid or already-used authenticator code.');
      }

      await authModel.disableMfaForUser(conn, {
        userId: user.id,
        optOutReason: 'Disabled with verified TOTP code'
      });
      await authModel.revokeAllUserSessions(conn, user.id, 'MFA_DISABLED');
      await securityWorkflowModel.revokePendingRecoveryTokensForUser(conn, user.id);
      await authModel.createAuditLog(conn, {
        actorUserId: user.id,
        targetUserId: user.id,
        eventType: 'MFA_DISABLE',
        outcome: 'SUCCESS',
        metadata: { optOutRecorded: true }
      });

      return issueSessionInTransaction(conn, { userId: user.id, clientType });
    }

    const requiresWildcardEnrollment =
      Boolean(user.is_wildcard_admin) &&
      !user.authenticator_opt_out &&
      currentMfaStatus !== 'ENROLLED';

    if ((enroll || requiresWildcardEnrollment) && currentMfaStatus !== 'ENROLLED') {
      // Complete enrollment if proof + verified TOTP code supplied
      if (setup && code) {
        if (currentMfaStatus !== 'PENDING_ENROLLMENT' || !mfaState?.encrypted_secret_pending) {
          throw ApiError.badRequest('No pending authenticator enrollment found.');
        }

        const [expRows] = await conn.execute(
          'SELECT (pending_expires_at_utc > UTC_TIMESTAMP(3)) AS is_valid FROM user_mfa_state WHERE user_id = ?;',
          [user.id]
        );
        if (!expRows[0]?.is_valid) {
          throw ApiError.unauthorized('Authenticator enrollment setup proof has expired.');
        }

        if (sha256Hex(setup) !== mfaState.setup_proof_hash) {
          throw ApiError.unauthorized('Invalid authenticator enrollment setup proof.');
        }

        const pendingSecret = decryptSecret(mfaState.encrypted_secret_pending);
        const check = verifyTotpCode(pendingSecret, code);
        if (!check.valid) {
          throw ApiError.unauthorized('Invalid authenticator verification code.');
        }

        await authModel.activateEnrolledMfa(conn, {
          userId: user.id,
          encryptedSecretActive: encryptSecret(pendingSecret),
          matchedStep: check.matchedStep
        });
        await securityWorkflowModel.revokePendingRecoveryTokensForUser(conn, user.id);
        await authModel.createAuditLog(conn, {
          actorUserId: user.id,
          targetUserId: user.id,
          eventType: 'MFA_ENROLLED',
          outcome: 'SUCCESS'
        });

        return issueSessionInTransaction(conn, { userId: user.id, clientType });
      }

      // Start enrollment and emit setup secret/URI/proof strictly during authorized login challenge
      const secretBase32 = generateTotpSecretBase32();
      const setupProof = generateOpaqueToken('mfastp');
      await authModel.upsertPendingMfa(conn, {
        userId: user.id,
        encryptedSecretPending: encryptSecret(secretBase32),
        setupProofHash: sha256Hex(setupProof),
        expiryMinutes: 10
      });

      const [pendingRow] = await conn.execute(
        'SELECT pending_expires_at_utc FROM user_mfa_state WHERE user_id = ? LIMIT 1;',
        [user.id]
      );

      await authModel.createAuditLog(conn, {
        actorUserId: user.id,
        targetUserId: user.id,
        eventType: 'MFA_ENROLL_STARTED',
        outcome: 'PENDING'
      });

      return {
        authStatus: 'MFA_ENROLL_REQUIRED',
        requiresAuthenticatorEnrollment: true,
        enrollment: {
          issuer: 'SST Poultry Farms',
          accountName: user.username,
          manualEntryKey: secretBase32,
          otpauthUri: buildOtpAuthUri({
            issuer: 'SST Poultry Farms',
            accountName: user.username,
            secretBase32
          }),
          setupProof,
          expiresAtUtc: pendingRow[0].pending_expires_at_utc
        }
      };
    }

    if (currentMfaStatus === 'ENROLLED') {
      if (!code) {
        return {
          authStatus: 'MFA_CODE_REQUIRED',
          requiresAuthenticatorCode: true
        };
      }

      const activeSecret = decryptSecret(mfaState.encrypted_secret_active);
      const check = verifyTotpCode(activeSecret, code, {
        lastAcceptedStep: mfaState.last_accepted_step
      });
      if (!check.valid) {
        await authModel.createAuditLog(pool, {
          actorUserId: user.id,
          targetUserId: user.id,
          eventType: 'AUTH_MFA_VERIFY',
          outcome: 'FAILED',
          metadata: { reason: check.reason }
        });
        throw ApiError.unauthorized(
          check.reason === 'REPLAY_DETECTED'
            ? 'Authenticator code has already been used.'
            : 'Invalid authenticator code.'
        );
      }

      await authModel.updateMfaAcceptedStep(conn, user.id, check.matchedStep);
    }

    const sessionPayload = await issueSessionInTransaction(conn, {
      userId: user.id,
      clientType
    });

    await authModel.createAuditLog(conn, {
      actorUserId: user.id,
      targetUserId: user.id,
      eventType: 'AUTH_LOGIN',
      outcome: 'SUCCESS',
      metadata: { roleCode: user.role_code }
    });

    return sessionPayload;
  });
};

/**
 * Rotate refresh credential inside a single FOR UPDATE transaction.
 * Reused or already-consumed refresh tokens revoke the entire token family immediately.
 */
const refreshSession = async (refreshToken, clientType = 'android') => {
  const tokenHash = sha256Hex(String(refreshToken || '').trim());

  const outcome = await runInTransaction(async (conn) => {
    const existing = await authModel.findSessionByRefreshHashForUpdate(conn, tokenHash);
    if (!existing) {
      return { rejectedStatus: 401, message: 'Invalid refresh credential.' };
    }

    // Commit security revocations cleanly inside transaction before returning rejection!
    if (existing.consumed_at_utc !== null || existing.revoked_at_utc !== null) {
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
    if (!userContext || userContext.status !== 'ACTIVE' || userContext.role.status !== 'ACTIVE') {
      await authModel.revokeAllUserSessions(conn, existing.user_id, 'ACCOUNT_DISABLED');
      return { rejectedStatus: 401, message: 'Account is inactive or disabled.' };
    }

    await authModel.consumeAndRevokeSession(conn, existing.id, 'ROTATED');
    const sessionPayload = await issueSessionInTransaction(conn, {
      userId: existing.user_id,
      clientType: clientType || existing.client_type,
      tokenFamilyId: existing.token_family_id,
      rotatedFromSessionId: existing.id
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

const issueTemporaryCredential = async ({ actorUserId, targetUserId, revealTtlMinutes = 10 }) => {
  return runInTransaction(async (conn) => {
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
  });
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
    const custodianRow = await securityWorkflowModel.getActiveCustodianForAdmin(conn, targetAdminUserId);
    if (!custodianRow || custodianRow.custodian_status !== 'ACTIVE') {
      throw ApiError.badRequest('No active administrator custodian is assigned for target administrator.');
    }
    if (custodianRow.custodian_user_id === targetAdminUserId) {
      throw ApiError.forbidden('Target administrator cannot serve as own custodian.');
    }

    const caseId = crypto.randomUUID();
    await securityWorkflowModel.createAdminRecoveryCase(conn, {
      caseId,
      targetAdminUserId,
      custodianUserId: custodianRow.custodian_user_id,
      initiatedByUserId,
      caseReference: String(caseReference).trim()
    });

    await authModel.createAuditLog(conn, {
      actorUserId: initiatedByUserId,
      targetUserId: targetAdminUserId,
      eventType: 'ADMIN_RECOVERY_INITIATED',
      outcome: 'PENDING_APPROVAL',
      metadata: { caseId, caseReference, custodianUserId: custodianRow.custodian_user_id }
    });

    return {
      caseId,
      targetAdminUserId,
      custodianUserId: custodianRow.custodian_user_id,
      caseReference: String(caseReference).trim(),
      status: 'PENDING_APPROVAL'
    };
  });
};

const approveAdminRecoveryCase = async ({ actorUserId, caseId }) => {
  return runInTransaction(async (conn) => {
    const row = await securityWorkflowModel.getAdminRecoveryCaseForUpdate(conn, caseId);
    if (!row) {
      throw ApiError.notFound('Administrator recovery case not found.');
    }
    if (actorUserId === row.target_admin_user_id || actorUserId !== row.custodian_user_id) {
      throw ApiError.forbidden('Only the assigned independent custodian can approve this recovery case.');
    }
    if (row.status !== 'PENDING_APPROVAL') {
      throw ApiError.conflict(`Recovery case cannot be approved in status ${row.status}.`);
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
      caseId,
      status: 'APPROVED',
      approvalToken,
      approvedAtUtc: times.approved_at_utc,
      approvalExpiresAtUtc: times.approval_expires_at_utc,
      replacementDeadlineUtc: times.replacement_deadline_utc
    };
  });
};

const confirmAdminAuthenticatorReplacement = async ({ caseId, approvalToken, code, setup }) => {
  return runInTransaction(async (conn) => {
    const row = await securityWorkflowModel.getAdminRecoveryCaseForUpdate(conn, caseId);
    if (!row) {
      throw ApiError.notFound('Administrator recovery case not found.');
    }
    if (row.status !== 'APPROVED') {
      throw ApiError.conflict('Recovery case approval is not active or has already been used.');
    }
    if (!row.is_approval_active || !row.is_replacement_active) {
      await securityWorkflowModel.markAdminRecoveryCaseExpired(pool, caseId);
      throw ApiError.unauthorized('Recovery approval or 5-minute replacement window has expired.');
    }
    if (!approvalToken || sha256Hex(approvalToken) !== row.approval_token_hash) {
      throw ApiError.unauthorized('Invalid one-time recovery approval token.');
    }

    const targetCtx = await authModel.loadUserAccessContext(conn, row.target_admin_user_id);
    if (!targetCtx || targetCtx.status !== 'ACTIVE') {
      throw ApiError.forbidden('Target administrator account is inactive.');
    }

    const mfaState = await authModel.getMfaStateForUpdate(conn, row.target_admin_user_id);

    // Step 1 (optional): if setup & code not provided, issue replacement enrollment secret + setupProof
    if (!setup || !code) {
      const replacementSecret = generateTotpSecretBase32();
      const setupProof = generateOpaqueToken('mfarpl');
      await authModel.upsertPendingMfa(conn, {
        userId: row.target_admin_user_id,
        encryptedSecretPending: encryptSecret(replacementSecret),
        setupProofHash: sha256Hex(setupProof),
        expiryMinutes: ADMIN_REPLACEMENT_CONFIRM_MINUTES
      });

      return {
        caseId,
        status: 'REPLACEMENT_ENROLL_PENDING',
        replacementDeadlineUtc: row.replacement_deadline_utc,
        enrollment: {
          issuer: 'SST Poultry Farms',
          accountName: targetCtx.username,
          manualEntryKey: replacementSecret,
          otpauthUri: buildOtpAuthUri({
            issuer: 'SST Poultry Farms',
            accountName: targetCtx.username,
            secretBase32: replacementSecret
          }),
          setupProof
        }
      };
    }

    if (!mfaState?.encrypted_secret_pending || sha256Hex(setup) !== mfaState.setup_proof_hash) {
      throw ApiError.unauthorized('Invalid replacement setup proof.');
    }

    const pendingSecret = decryptSecret(mfaState.encrypted_secret_pending);
    const check = verifyTotpCode(pendingSecret, code);
    if (!check.valid) {
      throw ApiError.unauthorized('Invalid authenticator verification code for replacement.');
    }

    await authModel.activateEnrolledMfa(conn, {
      userId: row.target_admin_user_id,
      encryptedSecretActive: encryptSecret(pendingSecret),
      matchedStep: check.matchedStep
    });
    await securityWorkflowModel.confirmAdminRecoveryCase(conn, caseId);
    await authModel.revokeAllUserSessions(conn, row.target_admin_user_id, 'ADMIN_MFA_REPLACED');
    await securityWorkflowModel.revokePendingRecoveryTokensForUser(conn, row.target_admin_user_id);

    await authModel.createAuditLog(conn, {
      actorUserId: row.target_admin_user_id,
      targetUserId: row.target_admin_user_id,
      eventType: 'ADMIN_RECOVERY_CONFIRMED',
      outcome: 'SUCCESS',
      metadata: { caseId, caseReference: row.case_reference }
    });

    return {
      caseId,
      status: 'CONFIRMED',
      mfaReplaced: true,
      sessionsRevoked: true
    };
  });
};

const setUserDisabledStatus = async ({ actorUserId, targetUserId, disabled }) => {
  return runInTransaction(async (conn) => {
    const target = await authModel.loadUserAccessContext(conn, targetUserId);
    if (!target) {
      throw ApiError.notFound('User not found.');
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
  confirmAdminAuthenticatorReplacement,
  setUserDisabledStatus
};
