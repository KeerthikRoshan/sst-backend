const express = require('express');
const adminController = require('../controllers/adminController');
const {
  authenticate,
  requireAdminAccount,
  requirePermission
} = require('../middleware/authMiddleware');
const { noCacheHeaders, requireSstWriteHeader } = require('../middleware/clientContextMiddleware');
const {
  createFarmerRules,
  farmerIdParamRules,
  updateFarmerRules,
  resetFarmerPasswordRules,
  updateFarmerStatusRules
} = require('../validators/authValidator');

const router = express.Router();

router.use(noCacheHeaders);
router.use(requireSstWriteHeader);
router.use(authenticate);
router.use(requireAdminAccount);
router.use(requirePermission('users.manage'));

router.get('/dashboard', adminController.getDashboardSummary);
router.get('/farmers/options', adminController.getFarmerCreationOptions);
router.get('/farmers', adminController.listFarmers);
router.get('/farmers/:farmerId', farmerIdParamRules, adminController.getFarmerDetail);
router.post('/farmers', createFarmerRules, adminController.createFarmer);
router.patch('/farmers/:farmerId', updateFarmerRules, adminController.updateFarmer);
router.post('/farmers/:farmerId/reset-password', resetFarmerPasswordRules, adminController.resetFarmerPassword);
router.post('/farmers/:farmerId/status', updateFarmerStatusRules, adminController.updateFarmerStatus);

module.exports = router;
