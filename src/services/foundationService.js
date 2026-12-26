const crypto = require('crypto');
const bcrypt = require('bcrypt');
const { pool, runInTransaction } = require('../config/database');
const ApiError = require('../utils/ApiError');
const authModel = require('../models/authModel');
const foundationModel = require('../models/foundationModel');
const { normalizeMobileNumber } = require('../utils/mobileNumber');
const { parseStrictIstDate } = require('../utils/istDate');
const { executeWithIdempotency } = require('./apiIdempotencyService');

const assertValidIstDate = (raw) => {
  try {
    return parseStrictIstDate(String(raw)).normalized;
  } catch (err) {
    throw ApiError.badRequest(err.message);
  }
};

const BCRYPT_COST = 10;

const runAtomicCommand = async (req, tableName, fn) => {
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
        tableName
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

const ensureFarmAccess = async (db, actor, farmId, forUpdate = false) => {
  const farm = await foundationModel.getFarmDetail(db, farmId, forUpdate);
  if (!farm) {
    if (actor.role.isWildcardAdmin || actor.role.scopeMode === 'ORGANIZATION') {
      throw ApiError.notFound('Farm not found.');
    }
    throw ApiError.forbidden('Access denied outside your assigned farm scope.');
  }

  if (actor.role.isWildcardAdmin || actor.role.scopeMode === 'ORGANIZATION') {
    return farm;
  }
  if (actor.role.scopeMode === 'BRANCH') {
    if (!actor.assignedBranchIds.includes(farm.branchId)) {
      throw ApiError.forbidden('Access denied outside your assigned branch scope.');
    }
    return farm;
  }
  if (!actor.assignedFarmIds.includes(farm.id)) {
    throw ApiError.forbidden('Access denied outside your assigned farm scope.');
  }
  return farm;
};

const syncUserScopeAssignmentsInTx = async (
  conn,
  { targetUserId, targetRoleCode, primaryBranchId, branchIds = [], farmIds = [], actorUserId }
) => {
  const distinctBranches = Array.from(new Set([primaryBranchId, ...branchIds].filter(Boolean)));
  const verifiedBranchSet = new Set();

  for (const bId of distinctBranches) {
    const branch = await authModel.getBranchById(conn, bId);
    if (!branch || branch.status !== 'ACTIVE') {
      throw ApiError.badRequest(`Branch ${bId} is invalid or inactive.`);
    }
    verifiedBranchSet.add(branch.id);
  }

  const distinctFarms = Array.from(new Set(farmIds.filter(Boolean)));
  const verifiedFarms = [];
  for (const fId of distinctFarms) {
    const farm = await authModel.getFarmById(conn, fId);
    if (!farm || farm.status !== 'ACTIVE') {
      throw ApiError.badRequest(`Farm ${fId} is invalid or inactive.`);
    }
    verifiedFarms.push(farm);
    verifiedBranchSet.add(farm.branch_id);
  }

  await conn.execute(
    'UPDATE user_branch_assignments SET is_active = 0, updated_at_utc = UTC_TIMESTAMP(3) WHERE user_id = ?;',
    [targetUserId]
  );
  for (const bId of verifiedBranchSet) {
    await conn.execute(
      `INSERT INTO user_branch_assignments (
        user_id, branch_id, is_active, assigned_by_user_id, created_at_utc, updated_at_utc
      ) VALUES (?, ?, 1, ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))
      ON DUPLICATE KEY UPDATE
        is_active = 1,
        assigned_by_user_id = VALUES(assigned_by_user_id),
        updated_at_utc = UTC_TIMESTAMP(3);`,
      [targetUserId, bId, actorUserId]
    );
  }

  await conn.execute(
    'UPDATE user_farm_assignments SET is_active = 0, updated_at_utc = UTC_TIMESTAMP(3) WHERE user_id = ?;',
    [targetUserId]
  );
  await conn.execute(
    'UPDATE farm_supervisor_assignments SET is_active = 0, updated_at_utc = UTC_TIMESTAMP(3) WHERE user_id = ?;',
    [targetUserId]
  );

  for (const farm of verifiedFarms) {
    await conn.execute(
      `INSERT INTO user_farm_assignments (
        user_id, farm_id, branch_id, is_active, assigned_by_user_id, created_at_utc, updated_at_utc
      ) VALUES (?, ?, ?, 1, ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))
      ON DUPLICATE KEY UPDATE
        branch_id = VALUES(branch_id),
        is_active = 1,
        assigned_by_user_id = VALUES(assigned_by_user_id),
        updated_at_utc = UTC_TIMESTAMP(3);`,
      [targetUserId, farm.id, farm.branch_id, actorUserId]
    );
    if (targetRoleCode === 'SUPERVISOR') {
      await conn.execute(
        `INSERT INTO farm_supervisor_assignments (
          farm_id, branch_id, user_id, is_active, assigned_by_user_id, created_at_utc, updated_at_utc
        ) VALUES (?, ?, ?, 1, ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))
        ON DUPLICATE KEY UPDATE
          branch_id = VALUES(branch_id),
          is_active = 1,
          assigned_by_user_id = VALUES(assigned_by_user_id),
          updated_at_utc = UTC_TIMESTAMP(3);`,
        [farm.id, farm.branch_id, targetUserId, actorUserId]
      );
    }
  }

  const nextPrimaryBranch =
    primaryBranchId && verifiedBranchSet.has(primaryBranchId)
      ? primaryBranchId
      : verifiedFarms[0]?.branch_id || Array.from(verifiedBranchSet)[0] || null;

  return nextPrimaryBranch;
};

const listRegions = async (query) => foundationModel.listRegions(pool, query);

const createRegion = async (req) => {
  return runAtomicCommand(req, 'api_idempotency_records', async (conn) => {
    const code = String(req.body.code).trim().toUpperCase();
    const name = String(req.body.name).trim();
    const status = req.body.status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE';
    const [dup] = await conn.execute('SELECT id FROM regions WHERE code = ? LIMIT 1;', [code]);
    if (dup.length > 0) {
      throw ApiError.conflict(`Region code "${code}" already exists.`);
    }
    const region = await foundationModel.createRegion(conn, {
      id: crypto.randomUUID(),
      code,
      name,
      status
    });
    await authModel.createAuditLog(conn, {
      actorUserId: req.auth.user.id,
      eventType: 'REGION_CREATE',
      outcome: 'SUCCESS',
      metadata: { regionId: region.id, code }
    });
    return { statusCode: 201, body: { region } };
  });
};

const updateRegion = async (req) => {
  const { regionId } = req.params;
  const expectedVersion = Number(req.body.version);
  return runInTransaction(async (conn) => {
    const existing = await foundationModel.getRegionById(conn, regionId, true);
    if (!existing) throw ApiError.notFound('Region not found.');
    if (existing.version !== expectedVersion) {
      throw ApiError.conflict('Region was modified by another request. Reload latest data and retry.');
    }

    const nextCode = req.body.code !== undefined ? String(req.body.code).trim().toUpperCase() : existing.code;
    const nextName = req.body.name !== undefined ? String(req.body.name).trim() : existing.name;
    const nextStatus = req.body.status !== undefined ? req.body.status : existing.status;

    if (nextCode !== existing.code) {
      const [dup] = await conn.execute('SELECT id FROM regions WHERE code = ? AND id <> ? LIMIT 1;', [nextCode, regionId]);
      if (dup.length > 0) throw ApiError.conflict(`Region code "${nextCode}" already exists.`);
    }

    const updated = await foundationModel.updateRegion(conn, regionId, {
      code: nextCode,
      name: nextName,
      status: nextStatus,
      expectedVersion
    });
    if (!updated) throw ApiError.conflict('Concurrent update conflict on region.');

    const region = await foundationModel.getRegionById(conn, regionId);
    await authModel.createAuditLog(conn, {
      actorUserId: req.auth.user.id,
      eventType: 'REGION_UPDATE',
      outcome: 'SUCCESS',
      metadata: { regionId, version: region.version }
    });
    return { region };
  });
};

const listFarmCategories = async (query) => foundationModel.listFarmCategories(pool, query);

const createFarmCategory = async (req) => {
  return runAtomicCommand(req, 'api_idempotency_records', async (conn) => {
    const code = String(req.body.code).trim().toUpperCase();
    const name = String(req.body.name).trim();
    const description = req.body.description ? String(req.body.description).trim() : null;
    const status = req.body.status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE';
    const [dup] = await conn.execute('SELECT id FROM farm_categories WHERE code = ? LIMIT 1;', [code]);
    if (dup.length > 0) throw ApiError.conflict(`Farm category code "${code}" already exists.`);

    const category = await foundationModel.createFarmCategory(conn, {
      id: crypto.randomUUID(),
      code,
      name,
      description,
      status
    });
    await authModel.createAuditLog(conn, {
      actorUserId: req.auth.user.id,
      eventType: 'FARM_CATEGORY_CREATE',
      outcome: 'SUCCESS',
      metadata: { categoryId: category.id, code }
    });
    return { statusCode: 201, body: { category } };
  });
};

const updateFarmCategory = async (req) => {
  const { categoryId } = req.params;
  const expectedVersion = Number(req.body.version);
  return runInTransaction(async (conn) => {
    const existing = await foundationModel.getFarmCategoryById(conn, categoryId, true);
    if (!existing) throw ApiError.notFound('Farm category not found.');
    if (existing.version !== expectedVersion) {
      throw ApiError.conflict('Farm category was modified concurrently. Reload latest state and retry.');
    }

    const nextCode = req.body.code !== undefined ? String(req.body.code).trim().toUpperCase() : existing.code;
    const nextName = req.body.name !== undefined ? String(req.body.name).trim() : existing.name;
    const nextDescription =
      req.body.description !== undefined
        ? req.body.description
          ? String(req.body.description).trim()
          : null
        : existing.description;
    const nextStatus = req.body.status !== undefined ? req.body.status : existing.status;

    if (nextCode !== existing.code) {
      const [dup] = await conn.execute('SELECT id FROM farm_categories WHERE code = ? AND id <> ? LIMIT 1;', [nextCode, categoryId]);
      if (dup.length > 0) throw ApiError.conflict(`Farm category code "${nextCode}" already exists.`);
    }

    const ok = await foundationModel.updateFarmCategory(conn, categoryId, {
      code: nextCode,
      name: nextName,
      description: nextDescription,
      status: nextStatus,
      expectedVersion
    });
    if (!ok) throw ApiError.conflict('Concurrent update conflict on farm category.');

    const category = await foundationModel.getFarmCategoryById(conn, categoryId);
    await authModel.createAuditLog(conn, {
      actorUserId: req.auth.user.id,
      eventType: 'FARM_CATEGORY_UPDATE',
      outcome: 'SUCCESS',
      metadata: { categoryId, version: category.version }
    });
    return { category };
  });
};

const listBranches = async (actor, query) => {
  const allowedBranchIds =
    actor.role.isWildcardAdmin || actor.role.scopeMode === 'ORGANIZATION'
      ? null
      : actor.assignedBranchIds;
  return foundationModel.listBranches(pool, { ...query, allowedBranchIds });
};

const createBranch = async (req) => {
  return runAtomicCommand(req, 'api_idempotency_records', async (conn) => {
    const code = String(req.body.code).trim().toUpperCase();
    const name = String(req.body.name).trim();
    const regionId = req.body.regionId || null;
    const status = req.body.status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE';

    if (regionId) {
      const region = await foundationModel.getRegionById(conn, regionId);
      if (!region || region.status !== 'ACTIVE') {
        throw ApiError.badRequest('Selected region is invalid or inactive.');
      }
    }

    const [dup] = await conn.execute('SELECT id FROM branches WHERE code = ? LIMIT 1;', [code]);
    if (dup.length > 0) throw ApiError.conflict(`Branch code "${code}" already exists.`);

    const branch = await foundationModel.createBranch(conn, {
      id: crypto.randomUUID(),
      code,
      name,
      regionId,
      status
    });
    await authModel.createAuditLog(conn, {
      actorUserId: req.auth.user.id,
      branchId: branch.id,
      eventType: 'BRANCH_CREATE',
      outcome: 'SUCCESS',
      metadata: { branchId: branch.id, code }
    });
    return { statusCode: 201, body: { branch } };
  });
};

const updateBranch = async (req) => {
  const { branchId } = req.params;
  const expectedVersion = Number(req.body.version);
  return runInTransaction(async (conn) => {
    const existing = await foundationModel.getBranchDetail(conn, branchId, true);
    if (!existing) throw ApiError.notFound('Branch not found.');
    if (existing.version !== expectedVersion) {
      throw ApiError.conflict('Branch was modified concurrently. Reload latest state and retry.');
    }

    const nextCode = req.body.code !== undefined ? String(req.body.code).trim().toUpperCase() : existing.code;
    const nextName = req.body.name !== undefined ? String(req.body.name).trim() : existing.name;
    const nextRegionId = req.body.regionId !== undefined ? req.body.regionId || null : existing.regionId;
    const nextStatus = req.body.status !== undefined ? req.body.status : existing.status;

    if (nextRegionId) {
      const region = await foundationModel.getRegionById(conn, nextRegionId);
      if (!region || region.status !== 'ACTIVE') {
        throw ApiError.badRequest('Selected region is invalid or inactive.');
      }
    }

    if (nextCode !== existing.code) {
      const [dup] = await conn.execute('SELECT id FROM branches WHERE code = ? AND id <> ? LIMIT 1;', [nextCode, branchId]);
      if (dup.length > 0) throw ApiError.conflict(`Branch code "${nextCode}" already exists.`);
    }

    const ok = await foundationModel.updateBranch(conn, branchId, {
      code: nextCode,
      name: nextName,
      regionId: nextRegionId,
      status: nextStatus,
      expectedVersion
    });
    if (!ok) throw ApiError.conflict('Concurrent update conflict on branch.');

    const branch = await foundationModel.getBranchDetail(conn, branchId);
    await authModel.createAuditLog(conn, {
      actorUserId: req.auth.user.id,
      branchId: branch.id,
      eventType: 'BRANCH_UPDATE',
      outcome: 'SUCCESS',
      metadata: { branchId, version: branch.version }
    });
    return { branch };
  });
};

const listFarms = async (actor, query) => {
  const filters = {
    status: query.status || undefined,
    branchId: query.branchId || undefined,
    regionId: query.regionId || undefined,
    categoryId: query.categoryId || undefined,
    search: query.search || undefined,
    page: query.page !== undefined ? Number(query.page) : 0,
    size: query.size !== undefined ? Number(query.size) : 100
  };

  if (actor.role.scopeMode === 'BRANCH' && !actor.role.isWildcardAdmin) {
    if (filters.branchId && !actor.assignedBranchIds.includes(filters.branchId)) {
      throw ApiError.forbidden('Access denied outside your assigned branch scope.');
    }
    filters.allowedBranchIds = actor.assignedBranchIds;
  } else if (actor.role.scopeMode === 'ASSIGNED_FARM' && !actor.role.isWildcardAdmin) {
    filters.allowedFarmIds = actor.assignedFarmIds;
  }

  return foundationModel.listFarms(pool, filters);
};

const getFarmDetail = async (actor, farmId) => {
  return ensureFarmAccess(pool, actor, farmId);
};

const createFarm = async (req) => {
  const actor = req.auth.user;
  return runAtomicCommand(req, 'api_idempotency_records', async (conn) => {
    const branchId = String(req.body.branchId);
    const branch = await foundationModel.getBranchDetail(conn, branchId);
    if (!branch || branch.status !== 'ACTIVE') {
      throw ApiError.badRequest('Selected branch is invalid or inactive.');
    }
    if (!actor.role.isWildcardAdmin && actor.role.scopeMode !== 'ORGANIZATION') {
      if (actor.role.scopeMode !== 'BRANCH' || !actor.assignedBranchIds.includes(branch.id)) {
        throw ApiError.forbidden('Access denied outside your assigned branch scope.');
      }
    }

    const regionId = req.body.regionId || branch.regionId || null;
    if (regionId) {
      const region = await foundationModel.getRegionById(conn, regionId);
      if (!region || region.status !== 'ACTIVE') {
        throw ApiError.badRequest('Selected region is invalid or inactive.');
      }
    }

    const categoryId = req.body.categoryId || null;
    if (categoryId) {
      const cat = await foundationModel.getFarmCategoryById(conn, categoryId);
      if (!cat || cat.status !== 'ACTIVE') {
        throw ApiError.badRequest('Selected farm category is invalid or inactive.');
      }
    }

    const code = String(req.body.code).trim().toUpperCase();
    const [dup] = await conn.execute('SELECT id FROM farms WHERE code = ? LIMIT 1;', [code]);
    if (dup.length > 0) {
      throw ApiError.conflict(`Farm code "${code}" already exists.`);
    }

    let contactPhone = null;
    if (req.body.contactPhone) {
      contactPhone = normalizeMobileNumber(String(req.body.contactPhone));
      if (!contactPhone) throw ApiError.badRequest('Valid contact mobile number is required.');
    }

    let registrationDate = null;
    if (req.body.registrationDate) {
      registrationDate = assertValidIstDate(req.body.registrationDate);
    }

    const capacityBirds = req.body.capacityBirds !== undefined ? Number(req.body.capacityBirds) : 0;
    if (!Number.isInteger(capacityBirds) || capacityBirds < 0) {
      throw ApiError.badRequest('Bird capacity must be a non-negative integer.');
    }

    const farm = await foundationModel.createFarm(conn, {
      id: crypto.randomUUID(),
      branchId: branch.id,
      regionId,
      categoryId,
      code,
      name: String(req.body.name).trim(),
      ownerName: req.body.ownerName ? String(req.body.ownerName).trim() : null,
      contactPhone,
      address: req.body.address ? String(req.body.address).trim() : null,
      capacityBirds,
      registrationDate,
      status: req.body.status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE'
    });

    await authModel.createAuditLog(conn, {
      actorUserId: actor.id,
      branchId: farm.branchId,
      farmId: farm.id,
      eventType: 'FARM_CREATE',
      outcome: 'SUCCESS',
      metadata: { farmId: farm.id, code: farm.code }
    });
    return { statusCode: 201, body: { farm } };
  });
};

const updateFarm = async (req) => {
  const actor = req.auth.user;
  const { farmId } = req.params;
  const expectedVersion = Number(req.body.version);

  return runInTransaction(async (conn) => {
    const existing = await ensureFarmAccess(conn, actor, farmId, true);
    if (existing.version !== expectedVersion) {
      throw ApiError.conflict('Farm was modified concurrently. Reload latest state and retry.');
    }

    const nextCode = req.body.code !== undefined ? String(req.body.code).trim().toUpperCase() : existing.code;
    if (nextCode !== existing.code) {
      const [dup] = await conn.execute('SELECT id FROM farms WHERE code = ? AND id <> ? LIMIT 1;', [nextCode, farmId]);
      if (dup.length > 0) throw ApiError.conflict(`Farm code "${nextCode}" already exists.`);
    }

    const nextRegionId = req.body.regionId !== undefined ? req.body.regionId || null : existing.regionId;
    if (nextRegionId) {
      const region = await foundationModel.getRegionById(conn, nextRegionId);
      if (!region || region.status !== 'ACTIVE') throw ApiError.badRequest('Selected region is invalid or inactive.');
    }

    const nextCategoryId = req.body.categoryId !== undefined ? req.body.categoryId || null : existing.categoryId;
    if (nextCategoryId) {
      const cat = await foundationModel.getFarmCategoryById(conn, nextCategoryId);
      if (!cat || cat.status !== 'ACTIVE') throw ApiError.badRequest('Selected farm category is invalid or inactive.');
    }

    let nextPhone = existing.contactPhone;
    if (req.body.contactPhone !== undefined) {
      if (!req.body.contactPhone) {
        nextPhone = null;
      } else {
        nextPhone = normalizeMobileNumber(String(req.body.contactPhone));
        if (!nextPhone) throw ApiError.badRequest('Valid contact mobile number is required.');
      }
    }

    let nextRegDate = existing.registrationDate;
    if (req.body.registrationDate !== undefined) {
      if (!req.body.registrationDate) {
        nextRegDate = null;
      } else {
        nextRegDate = assertValidIstDate(req.body.registrationDate);
      }
    }

    const nextCapacity =
      req.body.capacityBirds !== undefined ? Number(req.body.capacityBirds) : existing.capacityBirds;
    if (!Number.isInteger(nextCapacity) || nextCapacity < 0) {
      throw ApiError.badRequest('Bird capacity must be a non-negative integer.');
    }

    const ok = await foundationModel.updateFarm(conn, farmId, {
      regionId: nextRegionId,
      categoryId: nextCategoryId,
      code: nextCode,
      name: req.body.name !== undefined ? String(req.body.name).trim() : existing.name,
      ownerName:
        req.body.ownerName !== undefined ? (req.body.ownerName ? String(req.body.ownerName).trim() : null) : existing.ownerName,
      contactPhone: nextPhone,
      address: req.body.address !== undefined ? (req.body.address ? String(req.body.address).trim() : null) : existing.address,
      capacityBirds: nextCapacity,
      registrationDate: nextRegDate,
      status: req.body.status !== undefined ? req.body.status : existing.status,
      expectedVersion
    });
    if (!ok) throw ApiError.conflict('Concurrent update conflict on farm.');

    const farm = await foundationModel.getFarmDetail(conn, farmId);
    await authModel.createAuditLog(conn, {
      actorUserId: actor.id,
      branchId: farm.branchId,
      farmId: farm.id,
      eventType: 'FARM_UPDATE',
      outcome: 'SUCCESS',
      metadata: { farmId, version: farm.version }
    });
    return { farm };
  });
};

const assignFarmSupervisors = async (actor, farmId, userIds = []) => {
  return runInTransaction(async (conn) => {
    const farm = await ensureFarmAccess(conn, actor, farmId, true);
    const uniqueIds = Array.from(new Set(userIds.filter(Boolean)));
    if (uniqueIds.length > 0) {
      const users = await authModel.findUsersByIdsForUpdate(conn, uniqueIds);
      if (users.length !== uniqueIds.length) {
        throw ApiError.badRequest('One or more selected supervisors do not exist.');
      }
      for (const u of users) {
        if (u.status !== 'ACTIVE' || u.role_code !== 'SUPERVISOR') {
          throw ApiError.badRequest(`User "${u.full_name}" is not an active SUPERVISOR.`);
        }
      }
    }

    await foundationModel.replaceFarmSupervisors(conn, {
      farmId: farm.id,
      branchId: farm.branchId,
      userIds: uniqueIds,
      assignedByUserId: actor.id
    });

    await authModel.createAuditLog(conn, {
      actorUserId: actor.id,
      branchId: farm.branchId,
      farmId: farm.id,
      eventType: 'FARM_SUPERVISORS_SYNC',
      outcome: 'SUCCESS',
      metadata: { farmId: farm.id, count: uniqueIds.length }
    });
    return foundationModel.getFarmDetail(conn, farmId);
  });
};

const assignFarmFarmers = async (actor, farmId, userIds = []) => {
  return runInTransaction(async (conn) => {
    const farm = await ensureFarmAccess(conn, actor, farmId, true);
    const uniqueIds = Array.from(new Set(userIds.filter(Boolean)));
    if (uniqueIds.length > 0) {
      const users = await authModel.findUsersByIdsForUpdate(conn, uniqueIds);
      if (users.length !== uniqueIds.length) {
        throw ApiError.badRequest('One or more selected farmers do not exist.');
      }
      for (const u of users) {
        if (u.role_code !== 'FARMER') {
          throw ApiError.badRequest(`User "${u.full_name}" is not a FARMER account.`);
        }
      }
    }

    await foundationModel.replaceFarmFarmers(conn, {
      farmId: farm.id,
      branchId: farm.branchId,
      userIds: uniqueIds,
      assignedByUserId: actor.id
    });

    await authModel.createAuditLog(conn, {
      actorUserId: actor.id,
      branchId: farm.branchId,
      farmId: farm.id,
      eventType: 'FARM_FARMERS_SYNC',
      outcome: 'SUCCESS',
      metadata: { farmId: farm.id, count: uniqueIds.length }
    });
    return foundationModel.getFarmDetail(conn, farmId);
  });
};

const listFarmVisits = async (actor, farmId) => {
  await ensureFarmAccess(pool, actor, farmId);
  return foundationModel.listFarmVisits(pool, farmId);
};

const createFarmVisit = async (req) => {
  const actor = req.auth.user;
  const { farmId } = req.params;
  return runAtomicCommand(req, 'api_idempotency_records', async (conn) => {
    const farm = await ensureFarmAccess(conn, actor, farmId, false);
    const visitorUserId = req.body.visitorUserId || actor.id;
    const visitor = await authModel.findUserByIdForUpdate(conn, visitorUserId);
    if (!visitor || visitor.status !== 'ACTIVE' || visitor.role_code === 'FARMER') {
      throw ApiError.badRequest('Visitor must be an active staff account.');
    }

    const visitDateIst = assertValidIstDate(req.body.visitDateIst);
    const visit = await foundationModel.createFarmVisit(conn, {
      branchId: farm.branchId,
      farmId: farm.id,
      visitorUserId: visitor.id,
      visitDateIst,
      purpose: String(req.body.purpose).trim(),
      status: req.body.status || 'SCHEDULED',
      notes: req.body.notes ? String(req.body.notes).trim() : null,
      createdByUserId: actor.id
    });

    await authModel.createAuditLog(conn, {
      actorUserId: actor.id,
      branchId: farm.branchId,
      farmId: farm.id,
      eventType: 'FARM_VISIT_CREATE',
      outcome: 'SUCCESS',
      metadata: { visitId: visit.id, visitorUserId: visitor.id }
    });
    return { statusCode: 201, body: { visit } };
  });
};

const updateFarmVisit = async (req) => {
  const actor = req.auth.user;
  const { visitId } = req.params;
  const expectedVersion = Number(req.body.version);
  return runInTransaction(async (conn) => {
    const existing = await foundationModel.getFarmVisitById(conn, visitId, true);
    if (!existing) throw ApiError.notFound('Farm visit not found.');
    await ensureFarmAccess(conn, actor, existing.farmId, false);
    if (existing.version !== expectedVersion) {
      throw ApiError.conflict('Farm visit was modified concurrently. Reload latest state and retry.');
    }

    const nextDate =
      req.body.visitDateIst !== undefined
        ? assertValidIstDate(req.body.visitDateIst)
        : existing.visitDateIst;

    const ok = await foundationModel.updateFarmVisit(conn, visitId, {
      visitDateIst: nextDate,
      purpose: req.body.purpose !== undefined ? String(req.body.purpose).trim() : existing.purpose,
      status: req.body.status !== undefined ? req.body.status : existing.status,
      notes: req.body.notes !== undefined ? (req.body.notes ? String(req.body.notes).trim() : null) : existing.notes,
      expectedVersion
    });
    if (!ok) throw ApiError.conflict('Concurrent update conflict on farm visit.');

    const visit = await foundationModel.getFarmVisitById(conn, visitId);
    await authModel.createAuditLog(conn, {
      actorUserId: actor.id,
      branchId: visit.branchId,
      farmId: visit.farmId,
      eventType: 'FARM_VISIT_UPDATE',
      outcome: 'SUCCESS',
      metadata: { visitId, status: visit.status, version: visit.version }
    });
    return { visit };
  });
};

const listFarmActivities = async (actor, farmId) => {
  await ensureFarmAccess(pool, actor, farmId);
  return foundationModel.listFarmActivities(pool, farmId);
};

const createFarmActivity = async (req) => {
  const actor = req.auth.user;
  const { farmId } = req.params;
  return runAtomicCommand(req, 'api_idempotency_records', async (conn) => {
    const farm = await ensureFarmAccess(conn, actor, farmId, false);
    if (req.body.visitId) {
      const visit = await foundationModel.getFarmVisitById(conn, req.body.visitId);
      if (!visit || visit.farmId !== farm.id) {
        throw ApiError.badRequest('Linked farm visit does not belong to this farm.');
      }
    }
    const activityDateIst = assertValidIstDate(req.body.activityDateIst);

    const activity = await foundationModel.createFarmActivity(conn, {
      branchId: farm.branchId,
      farmId: farm.id,
      visitId: req.body.visitId || null,
      activityType: String(req.body.activityType).trim().toUpperCase(),
      activityDateIst,
      title: String(req.body.title).trim(),
      notes: req.body.notes ? String(req.body.notes).trim() : null,
      createdByUserId: actor.id
    });

    await authModel.createAuditLog(conn, {
      actorUserId: actor.id,
      branchId: farm.branchId,
      farmId: farm.id,
      eventType: 'FARM_ACTIVITY_CREATE_DRAFT',
      outcome: 'SUCCESS',
      metadata: { activityId: activity.id, status: activity.status }
    });
    return { statusCode: 201, body: { activity } };
  });
};

const updateDraftFarmActivity = async (req) => {
  const actor = req.auth.user;
  const { activityId } = req.params;
  const expectedVersion = Number(req.body.version);
  return runInTransaction(async (conn) => {
    const existing = await foundationModel.getFarmActivityById(conn, activityId, true);
    if (!existing) throw ApiError.notFound('Farm activity not found.');
    await ensureFarmAccess(conn, actor, existing.farmId, false);

    if (existing.status !== 'DRAFT') {
      throw ApiError.conflict('Finalized farm activities are locked and cannot be edited.');
    }
    if (existing.version !== expectedVersion) {
      throw ApiError.conflict('Farm activity was modified concurrently. Reload latest state and retry.');
    }

    const nextVisitId = req.body.visitId !== undefined ? req.body.visitId || null : existing.visitId;
    if (nextVisitId) {
      const visit = await foundationModel.getFarmVisitById(conn, nextVisitId);
      if (!visit || visit.farmId !== existing.farmId) {
        throw ApiError.badRequest('Linked farm visit does not belong to this farm.');
      }
    }

    const nextDate =
      req.body.activityDateIst !== undefined
        ? assertValidIstDate(req.body.activityDateIst)
        : existing.activityDateIst;

    const ok = await foundationModel.updateDraftFarmActivity(conn, activityId, {
      visitId: nextVisitId,
      activityType: req.body.activityType !== undefined ? String(req.body.activityType).trim().toUpperCase() : existing.activityType,
      activityDateIst: nextDate,
      title: req.body.title !== undefined ? String(req.body.title).trim() : existing.title,
      notes: req.body.notes !== undefined ? (req.body.notes ? String(req.body.notes).trim() : null) : existing.notes,
      expectedVersion
    });
    if (!ok) throw ApiError.conflict('Unable to update draft activity due to concurrent modification.');

    const activity = await foundationModel.getFarmActivityById(conn, activityId);
    await authModel.createAuditLog(conn, {
      actorUserId: actor.id,
      branchId: activity.branchId,
      farmId: activity.farmId,
      eventType: 'FARM_ACTIVITY_UPDATE_DRAFT',
      outcome: 'SUCCESS',
      metadata: { activityId, version: activity.version }
    });
    return { activity };
  });
};

const finalizeFarmActivity = async (req) => {
  const actor = req.auth.user;
  const { activityId } = req.params;
  const expectedVersion = Number(req.body.version);
  return runAtomicCommand(req, 'api_idempotency_records', async (conn) => {
    const existing = await foundationModel.getFarmActivityById(conn, activityId, true);
    if (!existing) throw ApiError.notFound('Farm activity not found.');
    await ensureFarmAccess(conn, actor, existing.farmId, false);

    if (existing.status === 'FINAL') {
      throw ApiError.conflict('Farm activity is already finalized.');
    }
    if (existing.version !== expectedVersion) {
      throw ApiError.conflict('Farm activity was modified concurrently. Reload latest state and retry.');
    }

    const ok = await foundationModel.finalizeFarmActivity(conn, activityId, {
      finalizedByUserId: actor.id,
      expectedVersion
    });
    if (!ok) throw ApiError.conflict('Unable to finalize farm activity concurrently.');

    const activity = await foundationModel.getFarmActivityById(conn, activityId);
    await authModel.createAuditLog(conn, {
      actorUserId: actor.id,
      branchId: activity.branchId,
      farmId: activity.farmId,
      eventType: 'FARM_ACTIVITY_FINALIZE',
      outcome: 'SUCCESS',
      metadata: { activityId, version: activity.version }
    });
    return { statusCode: 200, body: { activity } };
  });
};

const listRolesAndPermissions = async () => {
  const [roles, permissions] = await Promise.all([
    foundationModel.listRolesWithPermissions(pool),
    foundationModel.listPermissions(pool)
  ]);
  return { roles, permissions };
};

const listStaff = async (query) => foundationModel.listStaffUsers(pool, query);

const getStaffDetail = async (userId) => {
  const staff = await foundationModel.getStaffUserById(pool, userId);
  if (!staff) throw ApiError.notFound('User account not found.');
  return staff;
};

const createStaffUser = async (req) => {
  const actor = req.auth.user;
  return runAtomicCommand(req, 'api_idempotency_records', async (conn) => {
    const roleCode = String(req.body.roleCode).trim().toUpperCase();
    const role = await authModel.getActiveRoleByCode(conn, roleCode);
    if (!role) throw ApiError.badRequest(`Active role "${roleCode}" not found.`);

    const normalizedPhone = normalizeMobileNumber(String(req.body.mobileNumber));
    if (!normalizedPhone) throw ApiError.badRequest('Enter a valid 10-digit registered mobile number.');

    const [dupPhone] = await conn.execute('SELECT id FROM users WHERE phone = ? LIMIT 1;', [normalizedPhone]);
    if (dupPhone.length > 0) throw ApiError.conflict('Mobile number is already registered.');

    const username = req.body.username
      ? String(req.body.username).trim()
      : `${roleCode.toLowerCase()}_${normalizedPhone}`;
    const [dupUser] = await conn.execute('SELECT id FROM users WHERE username = ? LIMIT 1;', [username]);
    if (dupUser.length > 0) throw ApiError.conflict('Username is already registered.');

    const userId = crypto.randomUUID();
    const passwordHash = await bcrypt.hash(String(req.body.password), BCRYPT_COST);

    const branchIds = Array.isArray(req.body.branchIds) ? req.body.branchIds : [];
    const farmIds = Array.isArray(req.body.farmIds) ? req.body.farmIds : [];
    const primaryBranchId = req.body.primaryBranchId || branchIds[0] || null;

    if ((role.scope_mode === 'BRANCH' || roleCode === 'FARMER') && !primaryBranchId && branchIds.length === 0) {
      throw ApiError.badRequest(`Role "${roleCode}" requires at least one branch assignment.`);
    }
    if ((roleCode === 'FARMER' || roleCode === 'SUPERVISOR') && farmIds.length === 0) {
      throw ApiError.badRequest(`Role "${roleCode}" requires at least one assigned farm.`);
    }

    let resolvedPrimaryBranch = null;
    if (primaryBranchId) {
      const b = await authModel.getBranchById(conn, primaryBranchId);
      if (!b || b.status !== 'ACTIVE') throw ApiError.badRequest('Primary branch is invalid or inactive.');
      resolvedPrimaryBranch = b.id;
    }

    await conn.execute(
      `INSERT INTO users (
        id, username, full_name, phone, email, password_hash, role_id,
        primary_branch_id, status, must_change_password, version, created_at_utc, updated_at_utc
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3));`,
      [
        userId,
        username,
        String(req.body.fullName).trim(),
        normalizedPhone,
        req.body.email ? String(req.body.email).trim() : null,
        passwordHash,
        role.id,
        resolvedPrimaryBranch,
        req.body.mustChangePassword && roleCode !== 'FARMER' ? 1 : 0
      ]
    );

    const finalPrimaryBranch = await syncUserScopeAssignmentsInTx(conn, {
      targetUserId: userId,
      targetRoleCode: roleCode,
      primaryBranchId: resolvedPrimaryBranch,
      branchIds,
      farmIds,
      actorUserId: actor.id
    });

    if (finalPrimaryBranch !== resolvedPrimaryBranch) {
      await conn.execute('UPDATE users SET primary_branch_id = ? WHERE id = ?;', [finalPrimaryBranch, userId]);
    }

    const user = await foundationModel.getStaffUserById(conn, userId);
    await authModel.createAuditLog(conn, {
      actorUserId: actor.id,
      targetUserId: userId,
      branchId: finalPrimaryBranch,
      eventType: 'STAFF_ACCOUNT_CREATE',
      outcome: 'SUCCESS',
      metadata: { targetUserId: userId, roleCode }
    });
    return { statusCode: 201, body: { user } };
  });
};

const updateStaffUser = async (req) => {
  const actor = req.auth.user;
  const { userId } = req.params;
  const expectedVersion = Number(req.body.version);

  return runInTransaction(async (conn) => {
    const existing = await authModel.findUserByIdForUpdate(conn, userId);
    if (!existing) throw ApiError.notFound('User account not found.');
    if (existing.version !== expectedVersion) {
      throw ApiError.conflict('User account was modified concurrently. Reload latest state and retry.');
    }

    let nextRole = {
      id: existing.role_id,
      code: existing.role_code,
      is_wildcard_admin: existing.is_wildcard_admin,
      scope_mode: existing.scope_mode
    };
    if (req.body.roleCode !== undefined && String(req.body.roleCode).trim().toUpperCase() !== existing.role_code) {
      const requestedRoleCode = String(req.body.roleCode).trim().toUpperCase();
      if (userId === actor.id && existing.is_wildcard_admin) {
        throw ApiError.badRequest('Administrator cannot demote their own active role.');
      }
      if (existing.is_wildcard_admin && existing.status === 'ACTIVE') {
        const [activeAdmins] = await conn.execute(
          `SELECT u.id
           FROM users u
           INNER JOIN roles r ON r.id = u.role_id
           WHERE r.code = 'SUPER_ADMIN' AND r.is_wildcard_admin = 1 AND u.status = 'ACTIVE'
           ORDER BY u.id ASC
           FOR UPDATE;`
        );
        if (activeAdmins.length <= 1 && activeAdmins.some((row) => row.id === existing.id)) {
          throw ApiError.conflict('Cannot change role of the last active organization administrator.');
        }
      }
      const roleRow = await authModel.getActiveRoleByCode(conn, requestedRoleCode);
      if (!roleRow) throw ApiError.badRequest(`Active role "${requestedRoleCode}" not found.`);
      nextRole = roleRow;
    }

    let nextPhone = existing.phone;
    if (req.body.mobileNumber !== undefined) {
      nextPhone = normalizeMobileNumber(String(req.body.mobileNumber));
      if (!nextPhone) throw ApiError.badRequest('Valid 10-digit mobile number is required.');
      if (nextPhone !== existing.phone) {
        const [dup] = await conn.execute('SELECT id FROM users WHERE phone = ? AND id <> ? LIMIT 1;', [nextPhone, userId]);
        if (dup.length > 0) throw ApiError.conflict('Mobile number is already registered.');
      }
    }

    const nextFullName = req.body.fullName !== undefined ? String(req.body.fullName).trim() : existing.full_name;
    const nextEmail =
      req.body.email !== undefined ? (req.body.email ? String(req.body.email).trim() : null) : existing.email;

    let nextPrimaryBranchId =
      req.body.primaryBranchId !== undefined ? req.body.primaryBranchId || null : existing.primary_branch_id;
    if (nextPrimaryBranchId) {
      const b = await authModel.getBranchById(conn, nextPrimaryBranchId);
      if (!b || b.status !== 'ACTIVE') throw ApiError.badRequest('Selected branch is invalid or inactive.');
    }

    await conn.execute(
      `UPDATE users
       SET full_name = ?, phone = ?, email = ?, role_id = ?, primary_branch_id = ?,
           version = version + 1, updated_at_utc = UTC_TIMESTAMP(3)
       WHERE id = ? AND version = ?;`,
      [nextFullName, nextPhone, nextEmail, nextRole.id, nextPrimaryBranchId, userId, expectedVersion]
    );

    if (req.body.branchIds !== undefined || req.body.farmIds !== undefined || req.body.primaryBranchId !== undefined) {
      const current = await foundationModel.getStaffUserById(conn, userId);
      const bIds = req.body.branchIds !== undefined ? req.body.branchIds : current.assignedBranchIds;
      const fIds = req.body.farmIds !== undefined ? req.body.farmIds : current.assignedFarmIds;
      const syncedBranch = await syncUserScopeAssignmentsInTx(conn, {
        targetUserId: userId,
        targetRoleCode: nextRole.code,
        primaryBranchId: nextPrimaryBranchId,
        branchIds: bIds,
        farmIds: fIds,
        actorUserId: actor.id
      });
      if (syncedBranch !== nextPrimaryBranchId) {
        await conn.execute('UPDATE users SET primary_branch_id = ? WHERE id = ?;', [syncedBranch, userId]);
      }
    }

    if (nextRole.id !== existing.role_id || req.body.branchIds !== undefined || req.body.farmIds !== undefined) {
      await authModel.revokeAllUserSessions(conn, userId, 'STAFF_SCOPE_OR_ROLE_UPDATED');
    }

    const user = await foundationModel.getStaffUserById(conn, userId);
    await authModel.createAuditLog(conn, {
      actorUserId: actor.id,
      targetUserId: userId,
      branchId: user.primaryBranchId,
      eventType: 'STAFF_ACCOUNT_UPDATE',
      outcome: 'SUCCESS',
      metadata: { targetUserId: userId, roleCode: user.role.code, version: user.version }
    });
    return { user };
  });
};

const updateStaffScopes = async (req) => {
  const actor = req.auth.user;
  const { userId } = req.params;
  return runInTransaction(async (conn) => {
    const existing = await authModel.findUserByIdForUpdate(conn, userId);
    if (!existing) throw ApiError.notFound('User account not found.');

    const nextPrimaryBranch = await syncUserScopeAssignmentsInTx(conn, {
      targetUserId: userId,
      targetRoleCode: existing.role_code,
      primaryBranchId: req.body.primaryBranchId || null,
      branchIds: req.body.branchIds || [],
      farmIds: req.body.farmIds || [],
      actorUserId: actor.id
    });

    await conn.execute(
      'UPDATE users SET primary_branch_id = ?, version = version + 1, updated_at_utc = UTC_TIMESTAMP(3) WHERE id = ?;',
      [nextPrimaryBranch, userId]
    );
    await authModel.revokeAllUserSessions(conn, userId, 'STAFF_SCOPE_UPDATED');

    const user = await foundationModel.getStaffUserById(conn, userId);
    await authModel.createAuditLog(conn, {
      actorUserId: actor.id,
      targetUserId: userId,
      branchId: nextPrimaryBranch,
      eventType: 'STAFF_SCOPES_SYNC',
      outcome: 'SUCCESS',
      metadata: {
        targetUserId: userId,
        branchCount: user.assignedBranchIds.length,
        farmCount: user.assignedFarmIds.length
      }
    });
    return { user };
  });
};

const setStaffStatus = async (req) => {
  const actor = req.auth.user;
  const { userId } = req.params;
  const nextStatus = String(req.body.status).trim().toUpperCase();

  return runInTransaction(async (conn) => {
    const target = await authModel.findUserByIdForUpdate(conn, userId);
    if (!target) throw ApiError.notFound('User account not found.');

    if (target.id === actor.id && nextStatus === 'DISABLED') {
      throw ApiError.badRequest('Administrators cannot disable their own active account.');
    }

    if (nextStatus === 'DISABLED' && target.is_wildcard_admin && target.status === 'ACTIVE') {
      const [activeAdmins] = await conn.execute(
        `SELECT u.id
         FROM users u
         INNER JOIN roles r ON r.id = u.role_id
         WHERE r.code = 'SUPER_ADMIN' AND r.is_wildcard_admin = 1 AND u.status = 'ACTIVE'
         ORDER BY u.id ASC
         FOR UPDATE;`
      );
      if (activeAdmins.length <= 1 && activeAdmins.some((row) => row.id === target.id)) {
        throw ApiError.conflict('Cannot disable the last active organization administrator.');
      }
    }

    await conn.execute(
      `UPDATE users
       SET status = ?,
           disabled_at_utc = IF(? = 'DISABLED', UTC_TIMESTAMP(3), NULL),
           version = version + 1,
           updated_at_utc = UTC_TIMESTAMP(3)
       WHERE id = ?;`,
      [nextStatus, nextStatus, userId]
    );

    if (nextStatus === 'DISABLED') {
      await authModel.revokeAllUserSessions(conn, userId, 'USER_DISABLED_BY_ADMIN');
    }

    const user = await foundationModel.getStaffUserById(conn, userId);
    await authModel.createAuditLog(conn, {
      actorUserId: actor.id,
      targetUserId: userId,
      eventType: nextStatus === 'DISABLED' ? 'STAFF_DISABLE' : 'STAFF_ACTIVATE',
      outcome: 'SUCCESS',
      metadata: { targetUserId: userId, status: nextStatus }
    });
    return { user };
  });
};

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
