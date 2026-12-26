const asyncHandler = require('../utils/asyncHandler');
const { sendSuccess } = require('../utils/response');
const authService = require('../services/authService');
const { executeWithIdempotency } = require('../services/apiIdempotencyService');
const { pool } = require('../config/database');

const login = asyncHandler(async (req, res) => {
  const clientType = req.clientContext?.clientType || 'unknown';
  const result = await authService.login(
    {
      accountType: req.body.accountType,
      mobileNumber: req.body.mobileNumber,
      password: req.body.password,
      changePassword: req.body.changePassword,
      newPassword: req.body.newPassword,
      confirmPassword: req.body.confirmPassword
    },
    clientType
  );
  return sendSuccess(res, 'Authentication processed.', result, 200);
});

const refresh = asyncHandler(async (req, res) => {
  const clientType = req.clientContext?.clientType || 'unknown';
  const result = await authService.refreshSession(req.body.refreshToken, clientType);
  return sendSuccess(res, 'Session refreshed successfully.', result, 200);
});

const logout = asyncHandler(async (req, res) => {
  const result = await authService.logout({
    sessionId: req.auth.sessionId,
    userId: req.auth.user.id
  });
  return sendSuccess(res, 'Logged out successfully.', result, 200);
});

const recover = asyncHandler(async (req, res) => {
  const result = await authService.recoverPassword(req.body);
  return sendSuccess(res, 'Password reset completed successfully.', result, 200);
});

const getMe = asyncHandler(async (req, res) => {
  return sendSuccess(res, 'Authenticated account context loaded.', {
    user: authService.buildSafeAccountPayload(req.auth.user)
  });
});

const issueTempCredential = asyncHandler(async (req, res) => {
  const actorUserId = req.auth.user.id;
  const idempKey = req.clientContext?.idempotencyKey;

  if (idempKey) {
    const wrapped = await executeWithIdempotency(
      pool,
      {
        userId: actorUserId,
        idempotencyKey: idempKey,
        httpMethod: req.method,
        requestPath: req.originalUrl,
        body: req.body
      },
      async (txConn) => {
        const result = await authService.issueTemporaryCredential({
          actorUserId,
          targetUserId: req.body.targetUserId,
          connection: txConn
        });
        return { statusCode: 201, body: { status: 1, success: true, message: 'Temporary credential issued.', data: result } };
      }
    );
    return res.status(wrapped.statusCode).json(wrapped.body);
  }

  const result = await authService.issueTemporaryCredential({
    actorUserId,
    targetUserId: req.body.targetUserId
  });
  return sendSuccess(res, 'Temporary credential issued.', result, 201);
});

const revealTempCredential = asyncHandler(async (req, res) => {
  const result = await authService.revealTemporaryCredentialOnce({
    actorUserId: req.auth.user.id,
    credentialId: req.params.credentialId
  });
  return sendSuccess(res, 'Temporary credential revealed once.', result, 200);
});

const issueRecoveryToken = asyncHandler(async (req, res) => {
  const result = await authService.issuePasswordRecoveryToken({
    actorUserId: req.auth.user.id,
    targetUserId: req.body.targetUserId,
    caseReference: req.body.caseReference || null
  });
  return sendSuccess(res, 'Password recovery token issued.', result, 201);
});

const startAdminVisit = asyncHandler(async (req, res) => {
  const result = await authService.startAdminVisit({
    userId: req.auth.user.id,
    pageKey: req.body.pageKey
  });
  return sendSuccess(res, 'Protected administrator visit started.', result, 201);
});

const endAdminVisit = asyncHandler(async (req, res) => {
  const result = await authService.endAdminVisit({
    userId: req.auth.user.id,
    visitId: req.params.visitId
  });
  return sendSuccess(res, 'Protected administrator visit ended.', result, 200);
});

const verifyAdminVisitPage = asyncHandler(async (req, res) => {
  return sendSuccess(res, 'Protected administrator visit active.', {
    visitId: req.adminVisit.id,
    pageKey: req.adminVisit.page_key,
    expiresAtUtc: req.adminVisit.expires_at_utc
  });
});

const assignCustodian = asyncHandler(async (req, res) => {
  const result = await authService.assignAdminCustodian({
    assignedByUserId: req.auth.user.id,
    adminUserId: req.body.adminUserId,
    custodianUserId: req.body.custodianUserId
  });
  return sendSuccess(res, 'Administrator custodian assigned.', result, 200);
});

const initiateAdminRecoveryCase = asyncHandler(async (req, res) => {
  const result = await authService.initiateAdminRecoveryCase({
    initiatedByUserId: req.auth.user.id,
    targetAdminUserId: req.body.targetAdminUserId,
    caseReference: req.body.caseReference
  });
  return sendSuccess(res, 'Administrator recovery case initiated.', result, 201);
});

const approveAdminRecoveryCase = asyncHandler(async (req, res) => {
  const result = await authService.approveAdminRecoveryCase({
    actorUserId: req.auth.user.id,
    caseId: req.params.caseId,
    currentPassword: req.body.currentPassword
  });
  return sendSuccess(res, 'Administrator recovery case approved by custodian.', result, 200);
});

const cancelAdminRecoveryCase = asyncHandler(async (req, res) => {
  const result = await authService.cancelAdminRecoveryCase({
    actorUserId: req.auth.user.id,
    caseId: req.params.caseId,
    currentPassword: req.body.currentPassword,
    reason: req.body.reason || null
  });
  return sendSuccess(res, 'Administrator recovery case cancelled.', result, 200);
});

const confirmAdminAuthenticatorReplacement = asyncHandler(async (req, res) => {
  const result = await authService.confirmAdminAuthenticatorReplacement({
    caseId: req.params.caseId,
    approvalToken: req.body.approvalToken,
    newPassword: req.body.newPassword,
    confirmPassword: req.body.confirmPassword
  });
  return sendSuccess(res, 'Administrator recovery password reset confirmed.', result, 200);
});

const disableUser = asyncHandler(async (req, res) => {
  const result = await authService.setUserDisabledStatus({
    actorUserId: req.auth.user.id,
    targetUserId: req.params.userId,
    disabled: true
  });
  return sendSuccess(res, 'User account disabled and sessions revoked.', result, 200);
});

const branchScopeCheck = asyncHandler(async (req, res) => {
  return sendSuccess(res, 'Branch scope authorized.', {
    branch: req.scopedBranch
  });
});

const farmScopeCheck = asyncHandler(async (req, res) => {
  return sendSuccess(res, 'Farm scope authorized.', {
    farm: req.scopedFarm
  });
});

module.exports = {
  login,
  refresh,
  logout,
  recover,
  getMe,
  issueTempCredential,
  revealTempCredential,
  issueRecoveryToken,
  startAdminVisit,
  endAdminVisit,
  verifyAdminVisitPage,
  assignCustodian,
  initiateAdminRecoveryCase,
  approveAdminRecoveryCase,
  cancelAdminRecoveryCase,
  confirmAdminAuthenticatorReplacement,
  disableUser,
  branchScopeCheck,
  farmScopeCheck
};
