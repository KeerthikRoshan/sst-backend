const express = require('express');
const catalogueController = require('../controllers/catalogueController');
const { authenticate, requirePermission } = require('../middleware/authMiddleware');
const { noCacheHeaders, requireSstWriteHeader } = require('../middleware/clientContextMiddleware');
const {
  createSupplierRules,
  updateSupplierRules,
  createItemCategoryRules,
  updateItemCategoryRules,
  createUnitRules,
  updateUnitRules,
  itemIdParamRules,
  createItemRules,
  updateItemRules
} = require('../validators/catalogueValidator');

const router = express.Router();
const guard = [noCacheHeaders, requireSstWriteHeader, authenticate];

// Suppliers
router.get('/suppliers', ...guard, requirePermission('suppliers.view'), catalogueController.listSuppliers);
router.post('/suppliers', ...guard, requirePermission('suppliers.manage'), createSupplierRules, catalogueController.createSupplier);
router.patch('/suppliers/:supplierId', ...guard, requirePermission('suppliers.manage'), updateSupplierRules, catalogueController.updateSupplier);

// Item Categories
router.get('/item-categories', ...guard, requirePermission('catalogue.view'), catalogueController.listItemCategories);
router.post('/item-categories', ...guard, requirePermission('catalogue.manage'), createItemCategoryRules, catalogueController.createItemCategory);
router.patch('/item-categories/:categoryId', ...guard, requirePermission('catalogue.manage'), updateItemCategoryRules, catalogueController.updateItemCategory);

// Units
router.get('/units', ...guard, requirePermission('catalogue.view'), catalogueController.listUnits);
router.post('/units', ...guard, requirePermission('catalogue.manage'), createUnitRules, catalogueController.createUnit);
router.patch('/units/:unitId', ...guard, requirePermission('catalogue.manage'), updateUnitRules, catalogueController.updateUnit);

// Items
router.get('/items', ...guard, requirePermission('catalogue.view'), catalogueController.listItems);
router.get('/items/:itemId', ...guard, requirePermission('catalogue.view'), itemIdParamRules, catalogueController.getItemDetail);
router.post('/items', ...guard, requirePermission('catalogue.manage'), createItemRules, catalogueController.createItem);
router.patch('/items/:itemId', ...guard, requirePermission('catalogue.manage'), updateItemRules, catalogueController.updateItem);

module.exports = router;
