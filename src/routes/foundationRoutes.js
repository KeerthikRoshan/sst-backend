const express = require('express');
const foundationController = require('../controllers/foundationController');
const {
  authenticate,
  requirePermission,
  requireAnyPermission
} = require('../middleware/authMiddleware');
const { noCacheHeaders, requireSstWriteHeader } = require('../middleware/clientContextMiddleware');
const {
  createRegionRules,
  updateRegionRules,
  createFarmCategoryRules,
  updateFarmCategoryRules,
  createBranchRules,
  updateBranchRules,
  farmIdParamRules,
  createFarmRules,
  updateFarmRules,
  syncFarmUsersRules,
  createVisitRules,
  updateVisitRules,
  createActivityRules,
  updateActivityRules,
  finalizeActivityRules,
  staffIdParamRules,
  createStaffRules,
  updateStaffRules,
  updateStaffScopesRules,
  updateStaffStatusRules
} = require('../validators/foundationValidator');

const router = express.Router();
const guard = [noCacheHeaders, requireSstWriteHeader, authenticate];

// Roles & Permissions inspection
router.get('/roles', ...guard, requirePermission('roles.view'), foundationController.listRolesAndPermissions);
router.get('/permissions', ...guard, requirePermission('roles.view'), foundationController.listRolesAndPermissions);

// Regions
router.get('/regions', ...guard, requireAnyPermission(['branches.view', 'farms.view']), foundationController.listRegions);
router.post('/regions', ...guard, requirePermission('branches.manage'), createRegionRules, foundationController.createRegion);
router.patch('/regions/:regionId', ...guard, requirePermission('branches.manage'), updateRegionRules, foundationController.updateRegion);

// Farm Categories
router.get('/farm-categories', ...guard, requireAnyPermission(['branches.view', 'farms.view']), foundationController.listFarmCategories);
router.post('/farm-categories', ...guard, requireAnyPermission(['branches.manage', 'farms.manage']), createFarmCategoryRules, foundationController.createFarmCategory);
router.patch('/farm-categories/:categoryId', ...guard, requireAnyPermission(['branches.manage', 'farms.manage']), updateFarmCategoryRules, foundationController.updateFarmCategory);

// Branches
router.get('/branches', ...guard, requirePermission('branches.view'), foundationController.listBranches);
router.post('/branches', ...guard, requirePermission('branches.manage'), createBranchRules, foundationController.createBranch);
router.patch('/branches/:branchId', ...guard, requirePermission('branches.manage'), updateBranchRules, foundationController.updateBranch);

// Farms & Assignments
router.get('/farms', ...guard, requirePermission('farms.view'), foundationController.listFarms);
router.get('/farms/:farmId', ...guard, requirePermission('farms.view'), farmIdParamRules, foundationController.getFarmDetail);
router.post('/farms', ...guard, requirePermission('farms.manage'), createFarmRules, foundationController.createFarm);
router.patch('/farms/:farmId', ...guard, requirePermission('farms.manage'), updateFarmRules, foundationController.updateFarm);
router.put('/farms/:farmId/supervisors', ...guard, requirePermission('farms.manage'), syncFarmUsersRules, foundationController.assignFarmSupervisors);
router.put('/farms/:farmId/farmers', ...guard, requirePermission('users.manage'), syncFarmUsersRules, foundationController.assignFarmFarmers);

// Farm Visits & Draft->Final Activities
router.get('/farms/:farmId/visits', ...guard, requirePermission('farms.view'), farmIdParamRules, foundationController.listFarmVisits);
router.post('/farms/:farmId/visits', ...guard, requirePermission('farm_visits.manage'), createVisitRules, foundationController.createFarmVisit);
router.patch('/farm-visits/:visitId', ...guard, requirePermission('farm_visits.manage'), updateVisitRules, foundationController.updateFarmVisit);

router.get('/farms/:farmId/activities', ...guard, requirePermission('farms.view'), farmIdParamRules, foundationController.listFarmActivities);
router.post('/farms/:farmId/activities', ...guard, requirePermission('farm_activities.manage'), createActivityRules, foundationController.createFarmActivity);
router.patch('/farm-activities/:activityId', ...guard, requirePermission('farm_activities.manage'), updateActivityRules, foundationController.updateDraftFarmActivity);
router.post('/farm-activities/:activityId/finalize', ...guard, requirePermission('farm_activities.manage'), finalizeActivityRules, foundationController.finalizeFarmActivity);

// Staff & Access Administration
router.get('/staff', ...guard, requirePermission('users.view'), foundationController.listStaff);
router.get('/staff/:userId', ...guard, requirePermission('users.view'), staffIdParamRules, foundationController.getStaffDetail);
router.post('/staff', ...guard, requirePermission('users.manage'), createStaffRules, foundationController.createStaffUser);
router.patch('/staff/:userId', ...guard, requirePermission('users.manage'), updateStaffRules, foundationController.updateStaffUser);
router.put('/staff/:userId/scopes', ...guard, requirePermission('users.manage'), updateStaffScopesRules, foundationController.updateStaffScopes);
router.post('/staff/:userId/status', ...guard, requirePermission('users.manage'), updateStaffStatusRules, foundationController.setStaffStatus);

module.exports = router;
