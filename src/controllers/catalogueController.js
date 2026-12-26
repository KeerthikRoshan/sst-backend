const asyncHandler = require('../utils/asyncHandler');
const { sendSuccess } = require('../utils/response');
const catalogueService = require('../services/catalogueService');

const listSuppliers = asyncHandler(async (req, res) => {
  const data = await catalogueService.listSuppliers(req.auth.user, req.query);
  return sendSuccess(res, 'Suppliers fetched.', data);
});

const createSupplier = asyncHandler(async (req, res) => {
  const outcome = await catalogueService.createSupplier(req);
  return sendSuccess(res, 'Supplier created.', outcome.body, outcome.statusCode);
});

const updateSupplier = asyncHandler(async (req, res) => {
  const data = await catalogueService.updateSupplier(req);
  return sendSuccess(res, 'Supplier updated.', data);
});

const listItemCategories = asyncHandler(async (req, res) => {
  const categories = await catalogueService.listItemCategories(req.query);
  return sendSuccess(res, 'Item categories fetched.', { categories });
});

const createItemCategory = asyncHandler(async (req, res) => {
  const outcome = await catalogueService.createItemCategory(req);
  return sendSuccess(res, 'Item category created.', outcome.body, outcome.statusCode);
});

const updateItemCategory = asyncHandler(async (req, res) => {
  const data = await catalogueService.updateItemCategory(req);
  return sendSuccess(res, 'Item category updated.', data);
});

const listUnits = asyncHandler(async (req, res) => {
  const units = await catalogueService.listUnits(req.query);
  return sendSuccess(res, 'Units fetched.', { units });
});

const createUnit = asyncHandler(async (req, res) => {
  const outcome = await catalogueService.createUnit(req);
  return sendSuccess(res, 'Unit created.', outcome.body, outcome.statusCode);
});

const updateUnit = asyncHandler(async (req, res) => {
  const data = await catalogueService.updateUnit(req);
  return sendSuccess(res, 'Unit updated.', data);
});

const listItems = asyncHandler(async (req, res) => {
  const data = await catalogueService.listItems(req.query);
  return sendSuccess(res, 'Items fetched.', data);
});

const getItemDetail = asyncHandler(async (req, res) => {
  const item = await catalogueService.getItemDetail(req.params.itemId);
  return sendSuccess(res, 'Item details fetched.', { item });
});

const createItem = asyncHandler(async (req, res) => {
  const outcome = await catalogueService.createItem(req);
  return sendSuccess(res, 'Item created.', outcome.body, outcome.statusCode);
});

const updateItem = asyncHandler(async (req, res) => {
  const data = await catalogueService.updateItem(req);
  return sendSuccess(res, 'Item updated.', data);
});

module.exports = {
  listSuppliers,
  createSupplier,
  updateSupplier,
  listItemCategories,
  createItemCategory,
  updateItemCategory,
  listUnits,
  createUnit,
  updateUnit,
  listItems,
  getItemDetail,
  createItem,
  updateItem
};
