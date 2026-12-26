const express = require('express');
const authController = require('../controllers/authController');
const {
  authenticate,
  requirePermission,
  requireAnyPermission,
  requireBranchScope,
  requireFarmScope,
  requireActiveAdminVisit,
  loginRateLimiter,
  recoveryRateLimiter
} = require('../middleware/authMiddleware');
const { noCacheHeaders, requireSstWriteHeader } = require('../middleware/clientContextMiddleware');
const {
  loginRules,
  refreshRules,
  recoverRules,
  tempCredentialRules,
  issueRecoveryTokenRules,
  adminVisitStartRules,
  assignCustodianRules,
  initiateAdminRecoveryRules,
  approveAdminRecoveryRules,
  cancelAdminRecoveryRules,
  confirmReplacementRules
} = require('../validators/authValidator');

const router = express.Router();

router.use(noCacheHeaders);
router.use(requireSstWriteHeader);

// Core Auth APIs (Phase 4A)
router.post('/login', loginRateLimiter, loginRules, authController.login);
router.post('/refresh', loginRateLimiter, refreshRules, authController.refresh);
router.post('/logout', authenticate, authController.logout);
router.post('/recover', recoveryRateLimiter, recoverRules, authController.recover);

// Temporary Credentials & Password Reset Issuance (Phase 4B — Protected Admin Visit Required)
router.post(
  '/temp-credentials',
  authenticate,
  requirePermission('auth.temp_credentials.issue'),
  requireActiveAdminVisit(),
  tempCredentialRules,
  authController.issueTempCredential
);
router.post(
  '/temp-credentials/:credentialId/reveal',
  authenticate,
  requirePermission('auth.temp_credentials.reveal'),
  requireActiveAdminVisit(),
  authController.revealTempCredential
);
router.post(
  '/recovery-tokens',
  authenticate,
  requirePermission('auth.recovery.issue'),
  requireActiveAdminVisit(),
  issueRecoveryTokenRules,
  authController.issueRecoveryToken
);
router.post(
  '/users/:userId/disable',
  authenticate,
  requirePermission('users.manage'),
  requireActiveAdminVisit(),
  authController.disableUser
);

// Protected Administrator Visit (Max 15 Minutes) (Phase 4B)
router.post(
  '/admin-visit/start',
  authenticate,
  requirePermission('auth.admin_visit.start'),
  adminVisitStartRules,
  authController.startAdminVisit
);
router.post(
  '/admin-visit/:visitId/end',
  authenticate,
  authController.endAdminVisit
);
router.get(
  '/admin-visit/protected-probe',
  authenticate,
  requirePermission('auth.admin_visit.start'),
  requireActiveAdminVisit(),
  authController.verifyAdminVisitPage
);

// Dual-Custodian Admin Authenticator Recovery (10-min Approval + 5-min Replacement) (Phase 4B)
router.post(
  '/admin-recovery/custodian',
  authenticate,
  requirePermission('auth.admin_recovery.custodian'),
  requireActiveAdminVisit(),
  assignCustodianRules,
  authController.assignCustodian
);
router.post(
  '/admin-recovery/cases',
  authenticate,
  requirePermission('auth.admin_recovery.custodian'),
  requireActiveAdminVisit(),
  initiateAdminRecoveryRules,
  authController.initiateAdminRecoveryCase
);
router.post(
  '/admin-recovery/cases/:caseId/approve',
  authenticate,
  requirePermission('auth.admin_recovery.approve'),
  requireActiveAdminVisit(),
  recoveryRateLimiter,
  approveAdminRecoveryRules,
  authController.approveAdminRecoveryCase
);
router.post(
  '/admin-recovery/cases/:caseId/cancel',
  authenticate,
  requireAnyPermission(['auth.admin_recovery.custodian', 'auth.admin_recovery.approve']),
  requireActiveAdminVisit(),
  recoveryRateLimiter,
  cancelAdminRecoveryRules,
  authController.cancelAdminRecoveryCase
);
router.post(
  '/admin-recovery/cases/:caseId/confirm-replacement',
  recoveryRateLimiter,
  confirmReplacementRules,
  authController.confirmAdminAuthenticatorReplacement
);

// Scoped Authorization Guard Verification Routes (No Business Logic)
router.get(
  '/scope/branches/:branchId',
  authenticate,
  requirePermission('branches.view'),
  requireBranchScope('branchId'),
  authController.branchScopeCheck
);
router.get(
  '/scope/farms/:farmId',
  authenticate,
  requirePermission('farms.view'),
  requireFarmScope('farmId'),
  authController.farmScopeCheck
);

module.exports = router;
