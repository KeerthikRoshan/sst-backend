const asyncHandler = require('../utils/asyncHandler');
const { sendSuccess } = require('../utils/response');
const foundationService = require('../services/foundationService');

const listRegions = asyncHandler(async (req, res) => {
  const regions = await foundationService.listRegions(req.query);
  return sendSuccess(res, 'Regions fetched.', { regions });
});

const createRegion = asyncHandler(async (req, res) => {
  const outcome = await foundationService.createRegion(req);
  return sendSuccess(res, 'Region created.', outcome.body, outcome.statusCode);
});

const updateRegion = asyncHandler(async (req, res) => {
  const data = await foundationService.updateRegion(req);
  return sendSuccess(res, 'Region updated.', data);
});

const listFarmCategories = asyncHandler(async (req, res) => {
  const categories = await foundationService.listFarmCategories(req.query);
  return sendSuccess(res, 'Farm categories fetched.', { categories });
});

const createFarmCategory = asyncHandler(async (req, res) => {
  const outcome = await foundationService.createFarmCategory(req);
  return sendSuccess(res, 'Farm category created.', outcome.body, outcome.statusCode);
});

const updateFarmCategory = asyncHandler(async (req, res) => {
  const data = await foundationService.updateFarmCategory(req);
  return sendSuccess(res, 'Farm category updated.', data);
});

const listBranches = asyncHandler(async (req, res) => {
  const branches = await foundationService.listBranches(req.auth.user, req.query);
  return sendSuccess(res, 'Branches fetched.', { branches });
});

const createBranch = asyncHandler(async (req, res) => {
  const outcome = await foundationService.createBranch(req);
  return sendSuccess(res, 'Branch created.', outcome.body, outcome.statusCode);
});

const updateBranch = asyncHandler(async (req, res) => {
  const data = await foundationService.updateBranch(req);
  return sendSuccess(res, 'Branch updated.', data);
});

const listFarms = asyncHandler(async (req, res) => {
  const data = await foundationService.listFarms(req.auth.user, req.query);
  return sendSuccess(res, 'Farms fetched.', data);
});

const getFarmDetail = asyncHandler(async (req, res) => {
  const farm = await foundationService.getFarmDetail(req.auth.user, req.params.farmId);
  return sendSuccess(res, 'Farm details fetched.', { farm });
});

const createFarm = asyncHandler(async (req, res) => {
  const outcome = await foundationService.createFarm(req);
  return sendSuccess(res, 'Farm created.', outcome.body, outcome.statusCode);
});

const updateFarm = asyncHandler(async (req, res) => {
  const data = await foundationService.updateFarm(req);
  return sendSuccess(res, 'Farm updated.', data);
});

const assignFarmSupervisors = asyncHandler(async (req, res) => {
  const farm = await foundationService.assignFarmSupervisors(
    req.auth.user,
    req.params.farmId,
    req.body.userIds
  );
  return sendSuccess(res, 'Farm supervisors updated.', { farm });
});

const assignFarmFarmers = asyncHandler(async (req, res) => {
  const farm = await foundationService.assignFarmFarmers(
    req.auth.user,
    req.params.farmId,
    req.body.userIds
  );
  return sendSuccess(res, 'Farm farmers updated.', { farm });
});

const listFarmVisits = asyncHandler(async (req, res) => {
  const visits = await foundationService.listFarmVisits(req.auth.user, req.params.farmId);
  return sendSuccess(res, 'Farm visits fetched.', { visits });
});

const createFarmVisit = asyncHandler(async (req, res) => {
  const outcome = await foundationService.createFarmVisit(req);
  return sendSuccess(res, 'Farm visit recorded.', outcome.body, outcome.statusCode);
});

const updateFarmVisit = asyncHandler(async (req, res) => {
  const data = await foundationService.updateFarmVisit(req);
  return sendSuccess(res, 'Farm visit updated.', data);
});

const listFarmActivities = asyncHandler(async (req, res) => {
  const activities = await foundationService.listFarmActivities(req.auth.user, req.params.farmId);
  return sendSuccess(res, 'Farm activities fetched.', { activities });
});

const createFarmActivity = asyncHandler(async (req, res) => {
  const outcome = await foundationService.createFarmActivity(req);
  return sendSuccess(res, 'Draft farm activity created.', outcome.body, outcome.statusCode);
});

const updateDraftFarmActivity = asyncHandler(async (req, res) => {
  const data = await foundationService.updateDraftFarmActivity(req);
  return sendSuccess(res, 'Draft farm activity updated.', data);
});

const finalizeFarmActivity = asyncHandler(async (req, res) => {
  const outcome = await foundationService.finalizeFarmActivity(req);
  return sendSuccess(res, 'Farm activity finalized.', outcome.body, outcome.statusCode);
});

const listRolesAndPermissions = asyncHandler(async (_req, res) => {
  const data = await foundationService.listRolesAndPermissions();
  return sendSuccess(res, 'Roles and permissions fetched.', data);
});

const listStaff = asyncHandler(async (req, res) => {
  const data = await foundationService.listStaff(req.query);
  return sendSuccess(res, 'Staff accounts fetched.', data);
});

const getStaffDetail = asyncHandler(async (req, res) => {
  const user = await foundationService.getStaffDetail(req.params.userId);
  return sendSuccess(res, 'User details fetched.', { user });
});

const createStaffUser = asyncHandler(async (req, res) => {
  const outcome = await foundationService.createStaffUser(req);
  return sendSuccess(res, 'User account created.', outcome.body, outcome.statusCode);
});

const updateStaffUser = asyncHandler(async (req, res) => {
  const data = await foundationService.updateStaffUser(req);
  return sendSuccess(res, 'User account updated.', data);
});

const updateStaffScopes = asyncHandler(async (req, res) => {
  const data = await foundationService.updateStaffScopes(req);
  return sendSuccess(res, 'User scope assignments updated.', data);
});

const setStaffStatus = asyncHandler(async (req, res) => {
  const data = await foundationService.setStaffStatus(req);
  return sendSuccess(res, 'User status updated.', data);
});

module.exports = {
  listRegions,
  createRegion,
  updateRegion,
  listFarmCategories,
  createFarmCategory,
  updateFarmCategory,
  listBranches,
  createBranch,
  updateBranch,
  listFarms,
  getFarmDetail,
  createFarm,
  updateFarm,
  assignFarmSupervisors,
  assignFarmFarmers,
  listFarmVisits,
  createFarmVisit,
  updateFarmVisit,
  listFarmActivities,
  createFarmActivity,
  updateDraftFarmActivity,
  finalizeFarmActivity,
  listRolesAndPermissions,
  listStaff,
  getStaffDetail,
  createStaffUser,
  updateStaffUser,
  updateStaffScopes,
  setStaffStatus
};
