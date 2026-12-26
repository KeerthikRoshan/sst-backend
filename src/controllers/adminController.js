const asyncHandler = require('../utils/asyncHandler');
const { sendSuccess } = require('../utils/response');
const authService = require('../services/authService');

const getDashboardSummary = asyncHandler(async (_req, res) => {
  const summary = await authService.getAdminDashboardSummary();
  return sendSuccess(res, 'Admin dashboard summary loaded.', summary, 200);
});

const getFarmerCreationOptions = asyncHandler(async (_req, res) => {
  const options = await authService.getFarmerCreationOptions();
  return sendSuccess(res, 'Active branches and farms loaded.', options, 200);
});

const listFarmers = asyncHandler(async (_req, res) => {
  const farmers = await authService.listFarmerAccounts();
  return sendSuccess(res, 'Farmer accounts loaded.', { farmers }, 200);
});

const getFarmerDetail = asyncHandler(async (req, res) => {
  const farmer = await authService.getFarmerAccountDetail(req.params.farmerId);
  return sendSuccess(res, 'Farmer account details loaded.', { farmer }, 200);
});

const createFarmer = asyncHandler(async (req, res) => {
  const result = await authService.createFarmerAccount({
    actorUserId: req.auth.user.id,
    fullName: req.body.fullName,
    mobileNumber: req.body.mobileNumber,
    password: req.body.password,
    branchId: req.body.branchId,
    farmId: req.body.farmId,
    farmIds: req.body.farmIds,
    email: req.body.email
  });
  return sendSuccess(res, 'Farmer account created successfully.', result, 201);
});

const updateFarmer = asyncHandler(async (req, res) => {
  const result = await authService.updateFarmerAccount({
    actorUserId: req.auth.user.id,
    farmerId: req.params.farmerId,
    fullName: req.body.fullName,
    email: req.body.email,
    branchId: req.body.branchId,
    farmId: req.body.farmId,
    farmIds: req.body.farmIds
  });
  return sendSuccess(res, 'Farmer account updated successfully.', result, 200);
});

const resetFarmerPassword = asyncHandler(async (req, res) => {
  const result = await authService.resetFarmerPasswordByAdmin({
    actorUserId: req.auth.user.id,
    farmerId: req.params.farmerId,
    newPassword: req.body.newPassword,
    confirmPassword: req.body.confirmPassword
  });
  return sendSuccess(res, 'Farmer password reset successfully.', result, 200);
});

const updateFarmerStatus = asyncHandler(async (req, res) => {
  const result = await authService.setFarmerAccountStatus({
    actorUserId: req.auth.user.id,
    farmerId: req.params.farmerId,
    status: req.body.status
  });
  return sendSuccess(res, 'Farmer account status updated successfully.', result, 200);
});

module.exports = {
  getDashboardSummary,
  getFarmerCreationOptions,
  listFarmers,
  getFarmerDetail,
  createFarmer,
  updateFarmer,
  resetFarmerPassword,
  updateFarmerStatus
};
