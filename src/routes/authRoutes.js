const express = require('express');
const authController = require('../controllers/authController');
const {
  authenticate,
  requirePermission,
  requireBranchScope,
  requireFarmScope,
  requireActiveAdminVisit,
  loginRateLimiter,
  recoveryRateLimiter
} = require('../middleware/authMiddleware');
const { noCacheHeaders } = require('../middleware/clientContextMiddleware');
const {
  loginRules,
  refreshRules,
  recoverRules,
  tempCredentialRules,
  issueRecoveryTokenRules,
  adminVisitStartRules,
  assignCustodianRules,
  initiateAdminRecoveryRules,
  confirmReplacementRules
} = require('../validators/authValidator');

const router = express.Router();

router.use(noCacheHeaders);

// Core Auth APIs (Phase 4A)
router.post('/login', loginRateLimiter, loginRules, authController.login);
router.post('/refresh', loginRateLimiter, refreshRules, authController.refresh);
router.post('/logout', authenticate, authController.logout);
router.post('/recover', recoveryRateLimiter, recoverRules, authController.recover);

// Temporary Credentials & Password Reset Issuance (Phase 4B)
router.post(
  '/temp-credentials',
  authenticate,
  requirePermission('auth.temp_credentials.issue'),
  tempCredentialRules,
  authController.issueTempCredential
);
router.post(
  '/temp-credentials/:credentialId/reveal',
  authenticate,
  requirePermission('auth.temp_credentials.reveal'),
  authController.revealTempCredential
);
router.post(
  '/recovery-tokens',
  authenticate,
  requirePermission('auth.recovery.issue'),
  issueRecoveryTokenRules,
  authController.issueRecoveryToken
);
router.post(
  '/users/:userId/disable',
  authenticate,
  requirePermission('users.manage'),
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
  assignCustodianRules,
  authController.assignCustodian
);
router.post(
  '/admin-recovery/cases',
  authenticate,
  requirePermission('auth.admin_recovery.custodian'),
  initiateAdminRecoveryRules,
  authController.initiateAdminRecoveryCase
);
router.post(
  '/admin-recovery/cases/:caseId/approve',
  authenticate,
  requirePermission('auth.admin_recovery.approve'),
  authController.approveAdminRecoveryCase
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
