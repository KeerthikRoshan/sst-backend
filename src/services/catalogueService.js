const crypto = require('crypto');
const { pool, runInTransaction } = require('../config/database');
const ApiError = require('../utils/ApiError');
const authModel = require('../models/authModel');
const catalogueModel = require('../models/catalogueModel');
const { normalizeMobileNumber } = require('../utils/mobileNumber');
const { parseDecimalToScaled, formatScaledToDecimal, QTY_SCALE } = require('../utils/decimal');
const { executeWithIdempotency } = require('./apiIdempotencyService');

const runAtomicCommand = async (req, fn) => {
  const key = req.get('Idempotency-Key');
  if (key) {
    return executeWithIdempotency(
      pool,
      {
        userId: req.auth.user.id,
        idempotencyKey: key,
        httpMethod: req.method,
        requestPath: req.originalUrl,
        query: req.query,
        body: req.body,
        tableName: 'api_idempotency_records'
      },
      fn
    );
  }
  const result = await runInTransaction(fn);
  return {
    isReplay: false,
    statusCode: result.statusCode || 200,
    body: result.body
  };
};

const normalizeNonNegativeQty = (raw, fieldName = 'reorderLevel') => {
  if (raw === undefined || raw === null || raw === '') {
    return '0.000';
  }
  try {
    const scaled = parseDecimalToScaled(String(raw), QTY_SCALE);
    if (scaled < 0n) {
      throw ApiError.badRequest(`${fieldName} cannot be negative.`);
    }
    return formatScaledToDecimal(scaled, QTY_SCALE);
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw ApiError.badRequest(`${fieldName} must be a valid decimal string (up to 3 decimal places).`);
  }
};

const listSuppliers = async (actor, query) => {
  const filters = {
    status: query.status || undefined,
    branchId: query.branchId || undefined,
    search: query.search || undefined,
    page: query.page !== undefined ? Number(query.page) : 0,
    size: query.size !== undefined ? Number(query.size) : 100
  };
  if (!actor.role.isWildcardAdmin && actor.role.scopeMode !== 'ORGANIZATION') {
    if (filters.branchId && !actor.assignedBranchIds.includes(filters.branchId)) {
      throw ApiError.forbidden('Access denied outside your assigned branch scope.');
    }
    filters.allowedBranchIds = actor.assignedBranchIds;
  }
  return catalogueModel.listSuppliers(pool, filters);
};

const createSupplier = async (req) => {
  const actor = req.auth.user;
  return runAtomicCommand(req, async (conn) => {
    const branchId = req.body.branchId || null;
    if (branchId) {
      const b = await authModel.getBranchById(conn, branchId);
      if (!b || b.status !== 'ACTIVE') {
        throw ApiError.badRequest('Selected branch is invalid or inactive.');
      }
      if (!actor.role.isWildcardAdmin && actor.role.scopeMode !== 'ORGANIZATION') {
        if (!actor.assignedBranchIds.includes(branchId)) {
          throw ApiError.forbidden('Access denied outside your assigned branch scope.');
        }
      }
    } else if (!actor.role.isWildcardAdmin && actor.role.scopeMode !== 'ORGANIZATION') {
      throw ApiError.forbidden('Branch-scoped users must associate suppliers with their assigned branch.');
    }

    const code = String(req.body.code).trim().toUpperCase();
    const [dup] = await conn.execute('SELECT id FROM suppliers WHERE code = ? LIMIT 1;', [code]);
    if (dup.length > 0) throw ApiError.conflict(`Supplier code "${code}" already exists.`);

    let phone = null;
    if (req.body.phone) {
      phone = normalizeMobileNumber(String(req.body.phone));
      if (!phone) throw ApiError.badRequest('Valid phone number is required.');
    }

    const supplier = await catalogueModel.createSupplier(conn, {
      id: crypto.randomUUID(),
      branchId,
      code,
      name: String(req.body.name).trim(),
      contactPerson: req.body.contactPerson ? String(req.body.contactPerson).trim() : null,
      phone,
      email: req.body.email ? String(req.body.email).trim() : null,
      address: req.body.address ? String(req.body.address).trim() : null,
      status: req.body.status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE'
    });

    await authModel.createAuditLog(conn, {
      actorUserId: actor.id,
      branchId: supplier.branchId,
      eventType: 'SUPPLIER_CREATE',
      outcome: 'SUCCESS',
      metadata: { supplierId: supplier.id, code: supplier.code }
    });
    return { statusCode: 201, body: { supplier } };
  });
};

const updateSupplier = async (req) => {
  const actor = req.auth.user;
  const { supplierId } = req.params;
  const expectedVersion = Number(req.body.version);
  return runInTransaction(async (conn) => {
    const existing = await catalogueModel.getSupplierById(conn, supplierId, true);
    if (!existing) throw ApiError.notFound('Supplier not found.');

    if (!actor.role.isWildcardAdmin && actor.role.scopeMode !== 'ORGANIZATION') {
      if (!existing.branchId || !actor.assignedBranchIds.includes(existing.branchId)) {
        throw ApiError.forbidden('Access denied outside your assigned branch scope.');
      }
    }
    if (existing.version !== expectedVersion) {
      throw ApiError.conflict('Supplier was modified concurrently. Reload latest state and retry.');
    }

    const nextCode = req.body.code !== undefined ? String(req.body.code).trim().toUpperCase() : existing.code;
    if (nextCode !== existing.code) {
      const [dup] = await conn.execute('SELECT id FROM suppliers WHERE code = ? AND id <> ? LIMIT 1;', [nextCode, supplierId]);
      if (dup.length > 0) throw ApiError.conflict(`Supplier code "${nextCode}" already exists.`);
    }

    let nextBranchId = req.body.branchId !== undefined ? req.body.branchId || null : existing.branchId;
    if (nextBranchId) {
      const b = await authModel.getBranchById(conn, nextBranchId);
      if (!b || b.status !== 'ACTIVE') throw ApiError.badRequest('Selected branch is invalid or inactive.');
      if (!actor.role.isWildcardAdmin && actor.role.scopeMode !== 'ORGANIZATION') {
        if (!actor.assignedBranchIds.includes(nextBranchId)) {
          throw ApiError.forbidden('Access denied outside your assigned branch scope.');
        }
      }
    }

    let nextPhone = existing.phone;
    if (req.body.phone !== undefined) {
      if (!req.body.phone) nextPhone = null;
      else {
        nextPhone = normalizeMobileNumber(String(req.body.phone));
        if (!nextPhone) throw ApiError.badRequest('Valid phone number is required.');
      }
    }

    const ok = await catalogueModel.updateSupplier(conn, supplierId, {
      branchId: nextBranchId,
      code: nextCode,
      name: req.body.name !== undefined ? String(req.body.name).trim() : existing.name,
      contactPerson:
        req.body.contactPerson !== undefined
          ? req.body.contactPerson
            ? String(req.body.contactPerson).trim()
            : null
          : existing.contactPerson,
      phone: nextPhone,
      email: req.body.email !== undefined ? (req.body.email ? String(req.body.email).trim() : null) : existing.email,
      address: req.body.address !== undefined ? (req.body.address ? String(req.body.address).trim() : null) : existing.address,
      status: req.body.status !== undefined ? req.body.status : existing.status,
      expectedVersion
    });
    if (!ok) throw ApiError.conflict('Concurrent update conflict on supplier.');

    const supplier = await catalogueModel.getSupplierById(conn, supplierId);
    await authModel.createAuditLog(conn, {
      actorUserId: actor.id,
      branchId: supplier.branchId,
      eventType: 'SUPPLIER_UPDATE',
      outcome: 'SUCCESS',
      metadata: { supplierId, version: supplier.version }
    });
    return { supplier };
  });
};

const listItemCategories = async (query) => catalogueModel.listItemCategories(pool, query);

const createItemCategory = async (req) => {
  return runAtomicCommand(req, async (conn) => {
    const code = String(req.body.code).trim().toUpperCase();
    const [dup] = await conn.execute('SELECT id FROM item_categories WHERE code = ? LIMIT 1;', [code]);
    if (dup.length > 0) throw ApiError.conflict(`Item category code "${code}" already exists.`);

    const parentId = req.body.parentId || null;
    if (parentId) {
      const parent = await catalogueModel.getItemCategoryById(conn, parentId);
      if (!parent || parent.status !== 'ACTIVE') {
        throw ApiError.badRequest('Selected parent category is invalid or inactive.');
      }
    }

    const category = await catalogueModel.createItemCategory(conn, {
      id: crypto.randomUUID(),
      code,
      name: String(req.body.name).trim(),
      description: req.body.description ? String(req.body.description).trim() : null,
      parentId,
      status: req.body.status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE'
    });
    await authModel.createAuditLog(conn, {
      actorUserId: req.auth.user.id,
      eventType: 'ITEM_CATEGORY_CREATE',
      outcome: 'SUCCESS',
      metadata: { categoryId: category.id, code }
    });
    return { statusCode: 201, body: { category } };
  });
};

const updateItemCategory = async (req) => {
  const { categoryId } = req.params;
  const expectedVersion = Number(req.body.version);
  return runInTransaction(async (conn) => {
    const existing = await catalogueModel.getItemCategoryById(conn, categoryId, true);
    if (!existing) throw ApiError.notFound('Item category not found.');
    if (existing.version !== expectedVersion) {
      throw ApiError.conflict('Item category was modified concurrently. Reload latest state and retry.');
    }

    const nextCode = req.body.code !== undefined ? String(req.body.code).trim().toUpperCase() : existing.code;
    if (nextCode !== existing.code) {
      const [dup] = await conn.execute('SELECT id FROM item_categories WHERE code = ? AND id <> ? LIMIT 1;', [nextCode, categoryId]);
      if (dup.length > 0) throw ApiError.conflict(`Item category code "${nextCode}" already exists.`);
    }

    const nextParentId = req.body.parentId !== undefined ? req.body.parentId || null : existing.parentId;
    if (nextParentId === categoryId) {
      throw ApiError.badRequest('Category cannot be its own parent.');
    }
    if (nextParentId) {
      const parent = await catalogueModel.getItemCategoryById(conn, nextParentId);
      if (!parent) throw ApiError.badRequest('Parent category not found.');
    }

    const ok = await catalogueModel.updateItemCategory(conn, categoryId, {
      code: nextCode,
      name: req.body.name !== undefined ? String(req.body.name).trim() : existing.name,
      description:
        req.body.description !== undefined
          ? req.body.description
            ? String(req.body.description).trim()
            : null
          : existing.description,
      parentId: nextParentId,
      status: req.body.status !== undefined ? req.body.status : existing.status,
      expectedVersion
    });
    if (!ok) throw ApiError.conflict('Concurrent update conflict on item category.');

    const category = await catalogueModel.getItemCategoryById(conn, categoryId);
    await authModel.createAuditLog(conn, {
      actorUserId: req.auth.user.id,
      eventType: 'ITEM_CATEGORY_UPDATE',
      outcome: 'SUCCESS',
      metadata: { categoryId, version: category.version }
    });
    return { category };
  });
};

const listUnits = async (query) => catalogueModel.listUnits(pool, query);

const createUnit = async (req) => {
  return runAtomicCommand(req, async (conn) => {
    const code = String(req.body.code).trim().toUpperCase();
    const [dup] = await conn.execute('SELECT id FROM units WHERE code = ? LIMIT 1;', [code]);
    if (dup.length > 0) throw ApiError.conflict(`Unit code "${code}" already exists.`);

    const unit = await catalogueModel.createUnit(conn, {
      id: crypto.randomUUID(),
      code,
      name: String(req.body.name).trim(),
      shortName: String(req.body.shortName).trim(),
      allowDecimal: req.body.allowDecimal !== undefined ? Boolean(req.body.allowDecimal) : true,
      status: req.body.status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE'
    });
    await authModel.createAuditLog(conn, {
      actorUserId: req.auth.user.id,
      eventType: 'UNIT_CREATE',
      outcome: 'SUCCESS',
      metadata: { unitId: unit.id, code }
    });
    return { statusCode: 201, body: { unit } };
  });
};

const updateUnit = async (req) => {
  const { unitId } = req.params;
  const expectedVersion = Number(req.body.version);
  return runInTransaction(async (conn) => {
    const existing = await catalogueModel.getUnitById(conn, unitId, true);
    if (!existing) throw ApiError.notFound('Unit not found.');
    if (existing.version !== expectedVersion) {
      throw ApiError.conflict('Unit was modified concurrently. Reload latest state and retry.');
    }

    const nextCode = req.body.code !== undefined ? String(req.body.code).trim().toUpperCase() : existing.code;
    if (nextCode !== existing.code) {
      const [dup] = await conn.execute('SELECT id FROM units WHERE code = ? AND id <> ? LIMIT 1;', [nextCode, unitId]);
      if (dup.length > 0) throw ApiError.conflict(`Unit code "${nextCode}" already exists.`);
    }

    const ok = await catalogueModel.updateUnit(conn, unitId, {
      code: nextCode,
      name: req.body.name !== undefined ? String(req.body.name).trim() : existing.name,
      shortName: req.body.shortName !== undefined ? String(req.body.shortName).trim() : existing.shortName,
      allowDecimal: req.body.allowDecimal !== undefined ? Boolean(req.body.allowDecimal) : existing.allowDecimal,
      status: req.body.status !== undefined ? req.body.status : existing.status,
      expectedVersion
    });
    if (!ok) throw ApiError.conflict('Concurrent update conflict on unit.');

    const unit = await catalogueModel.getUnitById(conn, unitId);
    await authModel.createAuditLog(conn, {
      actorUserId: req.auth.user.id,
      eventType: 'UNIT_UPDATE',
      outcome: 'SUCCESS',
      metadata: { unitId, version: unit.version }
    });
    return { unit };
  });
};

const listItems = async (query) => catalogueModel.listItems(pool, query);

const getItemDetail = async (itemId) => {
  const item = await catalogueModel.getItemById(pool, itemId);
  if (!item) throw ApiError.notFound('Item not found.');
  return item;
};

const createItem = async (req) => {
  return runAtomicCommand(req, async (conn) => {
    const sku = String(req.body.sku).trim().toUpperCase();
    const [dup] = await conn.execute('SELECT id FROM items WHERE sku = ? LIMIT 1;', [sku]);
    if (dup.length > 0) throw ApiError.conflict(`Item SKU "${sku}" already exists.`);

    const category = await catalogueModel.getItemCategoryById(conn, req.body.categoryId);
    if (!category || category.status !== 'ACTIVE') {
      throw ApiError.badRequest('Selected item category is invalid or inactive.');
    }

    const unit = await catalogueModel.getUnitById(conn, req.body.unitId);
    if (!unit || unit.status !== 'ACTIVE') {
      throw ApiError.badRequest('Selected unit is invalid or inactive.');
    }

    const defaultSupplierId = req.body.defaultSupplierId || null;
    if (defaultSupplierId) {
      const sup = await catalogueModel.getSupplierById(conn, defaultSupplierId);
      if (!sup || sup.status !== 'ACTIVE') {
        throw ApiError.badRequest('Selected default supplier is invalid or inactive.');
      }
    }

    const reorderLevel = normalizeNonNegativeQty(req.body.reorderLevel, 'reorderLevel');
    const item = await catalogueModel.createItem(conn, {
      id: crypto.randomUUID(),
      sku,
      name: String(req.body.name).trim(),
      categoryId: category.id,
      unitId: unit.id,
      defaultSupplierId,
      itemType: req.body.itemType || 'OTHER',
      tracksExpiry: Boolean(req.body.tracksExpiry),
      reorderLevel,
      specification: req.body.specification ? String(req.body.specification).trim() : null,
      status: req.body.status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE'
    });

    await authModel.createAuditLog(conn, {
      actorUserId: req.auth.user.id,
      eventType: 'ITEM_CREATE',
      outcome: 'SUCCESS',
      metadata: { itemId: item.id, sku: item.sku }
    });
    return { statusCode: 201, body: { item } };
  });
};

const updateItem = async (req) => {
  const { itemId } = req.params;
  const expectedVersion = Number(req.body.version);
  return runInTransaction(async (conn) => {
    const existing = await catalogueModel.getItemById(conn, itemId, true);
    if (!existing) throw ApiError.notFound('Item not found.');
    if (existing.version !== expectedVersion) {
      throw ApiError.conflict('Item was modified concurrently. Reload latest state and retry.');
    }

    const nextSku = req.body.sku !== undefined ? String(req.body.sku).trim().toUpperCase() : existing.sku;
    if (nextSku !== existing.sku) {
      const [dup] = await conn.execute('SELECT id FROM items WHERE sku = ? AND id <> ? LIMIT 1;', [nextSku, itemId]);
      if (dup.length > 0) throw ApiError.conflict(`Item SKU "${nextSku}" already exists.`);
    }

    const nextCategoryId = req.body.categoryId !== undefined ? req.body.categoryId : existing.categoryId;
    const category = await catalogueModel.getItemCategoryById(conn, nextCategoryId);
    if (!category) throw ApiError.badRequest('Selected item category not found.');

    const nextUnitId = req.body.unitId !== undefined ? req.body.unitId : existing.unitId;
    const unit = await catalogueModel.getUnitById(conn, nextUnitId);
    if (!unit) throw ApiError.badRequest('Selected unit not found.');

    const nextSupplierId =
      req.body.defaultSupplierId !== undefined ? req.body.defaultSupplierId || null : existing.defaultSupplierId;
    if (nextSupplierId) {
      const sup = await catalogueModel.getSupplierById(conn, nextSupplierId);
      if (!sup) throw ApiError.badRequest('Selected default supplier not found.');
    }

    const nextReorder =
      req.body.reorderLevel !== undefined
        ? normalizeNonNegativeQty(req.body.reorderLevel, 'reorderLevel')
        : existing.reorderLevel;

    const ok = await catalogueModel.updateItem(conn, itemId, {
      sku: nextSku,
      name: req.body.name !== undefined ? String(req.body.name).trim() : existing.name,
      categoryId: nextCategoryId,
      unitId: nextUnitId,
      defaultSupplierId: nextSupplierId,
      itemType: req.body.itemType !== undefined ? req.body.itemType : existing.itemType,
      tracksExpiry: req.body.tracksExpiry !== undefined ? Boolean(req.body.tracksExpiry) : existing.tracksExpiry,
      reorderLevel: nextReorder,
      specification:
        req.body.specification !== undefined
          ? req.body.specification
            ? String(req.body.specification).trim()
            : null
          : existing.specification,
      status: req.body.status !== undefined ? req.body.status : existing.status,
      expectedVersion
    });
    if (!ok) throw ApiError.conflict('Concurrent update conflict on item.');

    const item = await catalogueModel.getItemById(conn, itemId);
    await authModel.createAuditLog(conn, {
      actorUserId: req.auth.user.id,
      eventType: 'ITEM_UPDATE',
      outcome: 'SUCCESS',
      metadata: { itemId, version: item.version }
    });
    return { item };
  });
};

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
