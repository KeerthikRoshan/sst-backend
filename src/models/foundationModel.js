const crypto = require('crypto');

const mapRegion = (r) => ({
  id: r.id,
  code: r.code,
  name: r.name,
  status: r.status,
  version: r.version,
  createdAtUtc: r.created_at_utc,
  updatedAtUtc: r.updated_at_utc
});

const mapFarmCategory = (r) => ({
  id: r.id,
  code: r.code,
  name: r.name,
  description: r.description || null,
  status: r.status,
  version: r.version,
  createdAtUtc: r.created_at_utc,
  updatedAtUtc: r.updated_at_utc
});

const mapBranch = (r) => ({
  id: r.id,
  code: r.code,
  name: r.name,
  regionId: r.region_id || null,
  regionName: r.region_name || null,
  status: r.status,
  version: r.version,
  createdAtUtc: r.created_at_utc,
  updatedAtUtc: r.updated_at_utc
});

const mapFarm = (r) => ({
  id: r.id,
  branchId: r.branch_id,
  branchCode: r.branch_code || null,
  branchName: r.branch_name || null,
  regionId: r.region_id || null,
  regionName: r.region_name || null,
  categoryId: r.category_id || null,
  categoryName: r.category_name || null,
  code: r.code,
  name: r.name,
  ownerName: r.owner_name || null,
  contactPhone: r.contact_phone || null,
  address: r.address || null,
  capacityBirds: Number(r.capacity_birds || 0),
  registrationDate: r.registration_date || null,
  status: r.status,
  version: r.version,
  supervisorCount: Number(r.supervisor_count || 0),
  farmerCount: Number(r.farmer_count || 0),
  createdAtUtc: r.created_at_utc,
  updatedAtUtc: r.updated_at_utc
});

const mapVisit = (r) => ({
  id: r.id,
  branchId: r.branch_id,
  farmId: r.farm_id,
  visitorUserId: r.visitor_user_id,
  visitorName: r.visitor_name || null,
  visitorRoleCode: r.visitor_role_code || null,
  visitDateIst: r.visit_date_ist,
  purpose: r.purpose,
  status: r.status,
  notes: r.notes || null,
  version: r.version,
  createdByUserId: r.created_by_user_id,
  createdAtUtc: r.created_at_utc,
  updatedAtUtc: r.updated_at_utc
});

const mapActivity = (r) => ({
  id: r.id,
  branchId: r.branch_id,
  farmId: r.farm_id,
  visitId: r.visit_id || null,
  activityType: r.activity_type,
  activityDateIst: r.activity_date_ist,
  title: r.title,
  notes: r.notes || null,
  status: r.status,
  finalizedAtUtc: r.finalized_at_utc || null,
  finalizedByUserId: r.finalized_by_user_id || null,
  finalizedByName: r.finalized_by_name || null,
  createdByUserId: r.created_by_user_id,
  createdByName: r.created_by_name || null,
  version: r.version,
  createdAtUtc: r.created_at_utc,
  updatedAtUtc: r.updated_at_utc
});

const listRegions = async (db, { status, search } = {}) => {
  const where = [];
  const params = [];
  if (status) {
    where.push('status = ?');
    params.push(status);
  }
  if (search) {
    where.push('(LOWER(code) LIKE ? OR LOWER(name) LIKE ?)');
    const q = `%${search.toLowerCase()}%`;
    params.push(q, q);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [rows] = await db.execute(
    `SELECT id, code, name, status, version, created_at_utc, updated_at_utc
     FROM regions
     ${whereSql}
     ORDER BY name ASC;`,
    params
  );
  return rows.map(mapRegion);
};

const getRegionById = async (db, regionId, forUpdate = false) => {
  const [rows] = await db.execute(
    `SELECT id, code, name, status, version, created_at_utc, updated_at_utc
     FROM regions WHERE id = ? LIMIT 1${forUpdate ? ' FOR UPDATE' : ''};`,
    [regionId]
  );
  return rows[0] ? mapRegion(rows[0]) : null;
};

const createRegion = async (conn, { id, code, name, status = 'ACTIVE' }) => {
  await conn.execute(
    `INSERT INTO regions (id, code, name, status, version, created_at_utc, updated_at_utc)
     VALUES (?, ?, ?, ?, 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3));`,
    [id, code, name, status]
  );
  return getRegionById(conn, id);
};

const updateRegion = async (conn, regionId, { code, name, status, expectedVersion }) => {
  const [res] = await conn.execute(
    `UPDATE regions
     SET code = ?, name = ?, status = ?, version = version + 1, updated_at_utc = UTC_TIMESTAMP(3)
     WHERE id = ? AND version = ?;`,
    [code, name, status, regionId, expectedVersion]
  );
  return res.affectedRows === 1;
};

const listFarmCategories = async (db, { status, search } = {}) => {
  const where = [];
  const params = [];
  if (status) {
    where.push('status = ?');
    params.push(status);
  }
  if (search) {
    where.push('(LOWER(code) LIKE ? OR LOWER(name) LIKE ?)');
    const q = `%${search.toLowerCase()}%`;
    params.push(q, q);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [rows] = await db.execute(
    `SELECT id, code, name, description, status, version, created_at_utc, updated_at_utc
     FROM farm_categories
     ${whereSql}
     ORDER BY name ASC;`,
    params
  );
  return rows.map(mapFarmCategory);
};

const getFarmCategoryById = async (db, categoryId, forUpdate = false) => {
  const [rows] = await db.execute(
    `SELECT id, code, name, description, status, version, created_at_utc, updated_at_utc
     FROM farm_categories WHERE id = ? LIMIT 1${forUpdate ? ' FOR UPDATE' : ''};`,
    [categoryId]
  );
  return rows[0] ? mapFarmCategory(rows[0]) : null;
};

const createFarmCategory = async (conn, { id, code, name, description = null, status = 'ACTIVE' }) => {
  await conn.execute(
    `INSERT INTO farm_categories (id, code, name, description, status, version, created_at_utc, updated_at_utc)
     VALUES (?, ?, ?, ?, ?, 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3));`,
    [id, code, name, description, status]
  );
  return getFarmCategoryById(conn, id);
};

const updateFarmCategory = async (conn, categoryId, { code, name, description, status, expectedVersion }) => {
  const [res] = await conn.execute(
    `UPDATE farm_categories
     SET code = ?, name = ?, description = ?, status = ?, version = version + 1, updated_at_utc = UTC_TIMESTAMP(3)
     WHERE id = ? AND version = ?;`,
    [code, name, description, status, categoryId, expectedVersion]
  );
  return res.affectedRows === 1;
};

const listBranches = async (db, { status, regionId, search, allowedBranchIds = null } = {}) => {
  const where = [];
  const params = [];
  if (status) {
    where.push('b.status = ?');
    params.push(status);
  }
  if (regionId) {
    where.push('b.region_id = ?');
    params.push(regionId);
  }
  if (search) {
    where.push('(LOWER(b.code) LIKE ? OR LOWER(b.name) LIKE ?)');
    const q = `%${search.toLowerCase()}%`;
    params.push(q, q);
  }
  if (Array.isArray(allowedBranchIds)) {
    if (allowedBranchIds.length === 0) return [];
    where.push(`b.id IN (${allowedBranchIds.map(() => '?').join(',')})`);
    params.push(...allowedBranchIds);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [rows] = await db.execute(
    `SELECT b.id, b.code, b.name, b.region_id, r.name AS region_name,
            b.status, b.version, b.created_at_utc, b.updated_at_utc
     FROM branches b
     LEFT JOIN regions r ON r.id = b.region_id
     ${whereSql}
     ORDER BY b.name ASC;`,
    params
  );
  return rows.map(mapBranch);
};

const getBranchDetail = async (db, branchId, forUpdate = false) => {
  const [rows] = await db.execute(
    `SELECT b.id, b.code, b.name, b.region_id, r.name AS region_name,
            b.status, b.version, b.created_at_utc, b.updated_at_utc
     FROM branches b
     LEFT JOIN regions r ON r.id = b.region_id
     WHERE b.id = ?
     LIMIT 1${forUpdate ? ' FOR UPDATE' : ''};`,
    [branchId]
  );
  return rows[0] ? mapBranch(rows[0]) : null;
};

const createBranch = async (conn, { id, code, name, regionId = null, status = 'ACTIVE' }) => {
  await conn.execute(
    `INSERT INTO branches (id, code, name, region_id, status, version, created_at_utc, updated_at_utc)
     VALUES (?, ?, ?, ?, ?, 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3));`,
    [id, code, name, regionId, status]
  );
  return getBranchDetail(conn, id);
};

const updateBranch = async (conn, branchId, { code, name, regionId, status, expectedVersion }) => {
  const [res] = await conn.execute(
    `UPDATE branches
     SET code = ?, name = ?, region_id = ?, status = ?, version = version + 1, updated_at_utc = UTC_TIMESTAMP(3)
     WHERE id = ? AND version = ?;`,
    [code, name, regionId, status, branchId, expectedVersion]
  );
  return res.affectedRows === 1;
};

const listFarms = async (
  db,
  {
    status,
    branchId,
    regionId,
    categoryId,
    search,
    allowedBranchIds = null,
    allowedFarmIds = null,
    page = 0,
    size = 100
  } = {}
) => {
  const where = [];
  const params = [];
  if (status) {
    where.push('f.status = ?');
    params.push(status);
  }
  if (branchId) {
    where.push('f.branch_id = ?');
    params.push(branchId);
  }
  if (regionId) {
    where.push('f.region_id = ?');
    params.push(regionId);
  }
  if (categoryId) {
    where.push('f.category_id = ?');
    params.push(categoryId);
  }
  if (search) {
    where.push('(LOWER(f.code) LIKE ? OR LOWER(f.name) LIKE ? OR LOWER(COALESCE(f.owner_name, \'\')) LIKE ?)');
    const q = `%${search.toLowerCase()}%`;
    params.push(q, q, q);
  }
  if (Array.isArray(allowedBranchIds)) {
    if (allowedBranchIds.length === 0) return { items: [], total: 0, page, size };
    where.push(`f.branch_id IN (${allowedBranchIds.map(() => '?').join(',')})`);
    params.push(...allowedBranchIds);
  }
  if (Array.isArray(allowedFarmIds)) {
    if (allowedFarmIds.length === 0) return { items: [], total: 0, page, size };
    where.push(`f.id IN (${allowedFarmIds.map(() => '?').join(',')})`);
    params.push(...allowedFarmIds);
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const safeSize = Math.min(100, Math.max(1, Number(size) || 100));
  const safePage = Math.max(0, Number(page) || 0);
  const safeOffset = safePage * safeSize;

  const [[countRow]] = await db.execute(
    `SELECT COUNT(*) AS total FROM farms f ${whereSql};`,
    params
  );

  const [rows] = await db.execute(
    `SELECT f.id, f.branch_id, b.code AS branch_code, b.name AS branch_name,
            f.region_id, r.name AS region_name, f.category_id, fc.name AS category_name,
            f.code, f.name, f.owner_name, f.contact_phone, f.address,
            f.capacity_birds, f.registration_date, f.status, f.version,
            f.created_at_utc, f.updated_at_utc,
            (SELECT COUNT(*) FROM farm_supervisor_assignments fsa INNER JOIN users u ON u.id = fsa.user_id WHERE fsa.farm_id = f.id AND fsa.is_active = 1 AND u.status = 'ACTIVE') AS supervisor_count,
            (SELECT COUNT(*) FROM user_farm_assignments ufa INNER JOIN users u ON u.id = ufa.user_id INNER JOIN roles rl ON rl.id = u.role_id WHERE ufa.farm_id = f.id AND ufa.is_active = 1 AND rl.code = 'FARMER') AS farmer_count
     FROM farms f
     INNER JOIN branches b ON b.id = f.branch_id
     LEFT JOIN regions r ON r.id = f.region_id
     LEFT JOIN farm_categories fc ON fc.id = f.category_id
     ${whereSql}
     ORDER BY f.name ASC
     LIMIT ${safeSize} OFFSET ${safeOffset};`,
    params
  );

  return {
    items: rows.map(mapFarm),
    total: Number(countRow.total || 0),
    page: safePage,
    size: safeSize
  };
};

const getFarmDetail = async (db, farmId, forUpdate = false) => {
  const [rows] = await db.execute(
    `SELECT f.id, f.branch_id, b.code AS branch_code, b.name AS branch_name,
            f.region_id, r.name AS region_name, f.category_id, fc.name AS category_name,
            f.code, f.name, f.owner_name, f.contact_phone, f.address,
            f.capacity_birds, f.registration_date, f.status, f.version,
            f.created_at_utc, f.updated_at_utc,
            0 AS supervisor_count, 0 AS farmer_count
     FROM farms f
     INNER JOIN branches b ON b.id = f.branch_id
     LEFT JOIN regions r ON r.id = f.region_id
     LEFT JOIN farm_categories fc ON fc.id = f.category_id
     WHERE f.id = ?
     LIMIT 1${forUpdate ? ' FOR UPDATE' : ''};`,
    [farmId]
  );
  if (!rows[0]) return null;
  const farm = mapFarm(rows[0]);

  const [supervisors] = await db.execute(
    `SELECT u.id, u.username, u.full_name, u.phone, u.status, r.code AS role_code
     FROM farm_supervisor_assignments fsa
     INNER JOIN users u ON u.id = fsa.user_id
     INNER JOIN roles r ON r.id = u.role_id
     WHERE fsa.farm_id = ? AND fsa.is_active = 1
     ORDER BY u.full_name ASC;`,
    [farmId]
  );

  const [farmers] = await db.execute(
    `SELECT u.id, u.username, u.full_name, u.phone, u.status
     FROM user_farm_assignments ufa
     INNER JOIN users u ON u.id = ufa.user_id
     INNER JOIN roles r ON r.id = u.role_id
     WHERE ufa.farm_id = ? AND ufa.is_active = 1 AND r.code = 'FARMER'
     ORDER BY u.full_name ASC;`,
    [farmId]
  );

  farm.supervisors = supervisors.map((s) => ({
    id: s.id,
    username: s.username,
    fullName: s.full_name,
    phone: s.phone,
    status: s.status,
    roleCode: s.role_code
  }));
  farm.farmers = farmers.map((f) => ({
    id: f.id,
    username: f.username,
    fullName: f.full_name,
    phone: f.phone,
    status: f.status
  }));
  farm.supervisorCount = farm.supervisors.length;
  farm.farmerCount = farm.farmers.length;
  return farm;
};

const createFarm = async (
  conn,
  {
    id,
    branchId,
    regionId = null,
    categoryId = null,
    code,
    name,
    ownerName = null,
    contactPhone = null,
    address = null,
    capacityBirds = 0,
    registrationDate = null,
    status = 'ACTIVE'
  }
) => {
  await conn.execute(
    `INSERT INTO farms (
      id, branch_id, region_id, category_id, code, name,
      owner_name, contact_phone, address, capacity_birds, registration_date,
      status, version, created_at_utc, updated_at_utc
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3));`,
    [
      id,
      branchId,
      regionId,
      categoryId,
      code,
      name,
      ownerName,
      contactPhone,
      address,
      capacityBirds,
      registrationDate,
      status
    ]
  );
  return getFarmDetail(conn, id);
};

const updateFarm = async (
  conn,
  farmId,
  {
    regionId,
    categoryId,
    code,
    name,
    ownerName,
    contactPhone,
    address,
    capacityBirds,
    registrationDate,
    status,
    expectedVersion
  }
) => {
  const [res] = await conn.execute(
    `UPDATE farms
     SET region_id = ?, category_id = ?, code = ?, name = ?,
         owner_name = ?, contact_phone = ?, address = ?, capacity_birds = ?, registration_date = ?,
         status = ?, version = version + 1, updated_at_utc = UTC_TIMESTAMP(3)
     WHERE id = ? AND version = ?;`,
    [
      regionId,
      categoryId,
      code,
      name,
      ownerName,
      contactPhone,
      address,
      capacityBirds,
      registrationDate,
      status,
      farmId,
      expectedVersion
    ]
  );
  return res.affectedRows === 1;
};

const replaceFarmSupervisors = async (conn, { farmId, branchId, userIds, assignedByUserId }) => {
  await conn.execute(
    `UPDATE farm_supervisor_assignments
     SET is_active = 0, updated_at_utc = UTC_TIMESTAMP(3)
     WHERE farm_id = ?;`,
    [farmId]
  );

  for (const userId of userIds) {
    await conn.execute(
      `INSERT INTO farm_supervisor_assignments (
        farm_id, branch_id, user_id, is_active, assigned_by_user_id, created_at_utc, updated_at_utc
      ) VALUES (?, ?, ?, 1, ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))
      ON DUPLICATE KEY UPDATE
        branch_id = VALUES(branch_id),
        is_active = 1,
        assigned_by_user_id = VALUES(assigned_by_user_id),
        updated_at_utc = UTC_TIMESTAMP(3);`,
      [farmId, branchId, userId, assignedByUserId]
    );
    await conn.execute(
      `INSERT INTO user_farm_assignments (
        user_id, farm_id, branch_id, is_active, assigned_by_user_id, created_at_utc, updated_at_utc
      ) VALUES (?, ?, ?, 1, ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))
      ON DUPLICATE KEY UPDATE
        branch_id = VALUES(branch_id),
        is_active = 1,
        assigned_by_user_id = VALUES(assigned_by_user_id),
        updated_at_utc = UTC_TIMESTAMP(3);`,
      [userId, farmId, branchId, assignedByUserId]
    );
  }
};

const replaceFarmFarmers = async (conn, { farmId, branchId, userIds, assignedByUserId }) => {
  await conn.execute(
    `UPDATE user_farm_assignments ufa
     INNER JOIN users u ON u.id = ufa.user_id
     INNER JOIN roles r ON r.id = u.role_id
     SET ufa.is_active = 0, ufa.updated_at_utc = UTC_TIMESTAMP(3)
     WHERE ufa.farm_id = ? AND r.code = 'FARMER';`,
    [farmId]
  );

  for (const userId of userIds) {
    await conn.execute(
      `INSERT INTO user_farm_assignments (
        user_id, farm_id, branch_id, is_active, assigned_by_user_id, created_at_utc, updated_at_utc
      ) VALUES (?, ?, ?, 1, ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))
      ON DUPLICATE KEY UPDATE
        branch_id = VALUES(branch_id),
        is_active = 1,
        assigned_by_user_id = VALUES(assigned_by_user_id),
        updated_at_utc = UTC_TIMESTAMP(3);`,
      [userId, farmId, branchId, assignedByUserId]
    );
    await conn.execute(
      `INSERT INTO user_branch_assignments (
        user_id, branch_id, is_active, assigned_by_user_id, created_at_utc, updated_at_utc
      ) VALUES (?, ?, 1, ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))
      ON DUPLICATE KEY UPDATE
        is_active = 1,
        assigned_by_user_id = VALUES(assigned_by_user_id),
        updated_at_utc = UTC_TIMESTAMP(3);`,
      [userId, branchId, assignedByUserId]
    );
  }
};

const listFarmVisits = async (db, farmId) => {
  const [rows] = await db.execute(
    `SELECT v.*, u.full_name AS visitor_name, r.code AS visitor_role_code
     FROM farm_visits v
     INNER JOIN users u ON u.id = v.visitor_user_id
     INNER JOIN roles r ON r.id = u.role_id
     WHERE v.farm_id = ?
     ORDER BY v.visit_date_ist DESC, v.created_at_utc DESC;`,
    [farmId]
  );
  return rows.map(mapVisit);
};

const getFarmVisitById = async (db, visitId, forUpdate = false) => {
  const [rows] = await db.execute(
    `SELECT v.*, u.full_name AS visitor_name, r.code AS visitor_role_code
     FROM farm_visits v
     INNER JOIN users u ON u.id = v.visitor_user_id
     INNER JOIN roles r ON r.id = u.role_id
     WHERE v.id = ?
     LIMIT 1${forUpdate ? ' FOR UPDATE' : ''};`,
    [visitId]
  );
  return rows[0] ? mapVisit(rows[0]) : null;
};

const createFarmVisit = async (conn, data) => {
  const id = data.id || crypto.randomUUID();
  await conn.execute(
    `INSERT INTO farm_visits (
      id, branch_id, farm_id, visitor_user_id, visit_date_ist,
      purpose, status, notes, version, created_by_user_id, created_at_utc, updated_at_utc
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3));`,
    [
      id,
      data.branchId,
      data.farmId,
      data.visitorUserId,
      data.visitDateIst,
      data.purpose,
      data.status || 'SCHEDULED',
      data.notes || null,
      data.createdByUserId
    ]
  );
  return getFarmVisitById(conn, id);
};

const updateFarmVisit = async (conn, visitId, { visitDateIst, purpose, status, notes, expectedVersion }) => {
  const [res] = await conn.execute(
    `UPDATE farm_visits
     SET visit_date_ist = ?, purpose = ?, status = ?, notes = ?,
         version = version + 1, updated_at_utc = UTC_TIMESTAMP(3)
     WHERE id = ? AND version = ?;`,
    [visitDateIst, purpose, status, notes, visitId, expectedVersion]
  );
  return res.affectedRows === 1;
};

const listFarmActivities = async (db, farmId) => {
  const [rows] = await db.execute(
    `SELECT a.*, cu.full_name AS created_by_name, fu.full_name AS finalized_by_name
     FROM farm_activities a
     INNER JOIN users cu ON cu.id = a.created_by_user_id
     LEFT JOIN users fu ON fu.id = a.finalized_by_user_id
     WHERE a.farm_id = ?
     ORDER BY a.activity_date_ist DESC, a.created_at_utc DESC;`,
    [farmId]
  );
  return rows.map(mapActivity);
};

const getFarmActivityById = async (db, activityId, forUpdate = false) => {
  const [rows] = await db.execute(
    `SELECT a.*, cu.full_name AS created_by_name, fu.full_name AS finalized_by_name
     FROM farm_activities a
     INNER JOIN users cu ON cu.id = a.created_by_user_id
     LEFT JOIN users fu ON fu.id = a.finalized_by_user_id
     WHERE a.id = ?
     LIMIT 1${forUpdate ? ' FOR UPDATE' : ''};`,
    [activityId]
  );
  return rows[0] ? mapActivity(rows[0]) : null;
};

const createFarmActivity = async (conn, data) => {
  const id = data.id || crypto.randomUUID();
  await conn.execute(
    `INSERT INTO farm_activities (
      id, branch_id, farm_id, visit_id, activity_type, activity_date_ist,
      title, notes, status, created_by_user_id, version, created_at_utc, updated_at_utc
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3));`,
    [
      id,
      data.branchId,
      data.farmId,
      data.visitId || null,
      data.activityType,
      data.activityDateIst,
      data.title,
      data.notes || null,
      data.createdByUserId
    ]
  );
  return getFarmActivityById(conn, id);
};

const updateDraftFarmActivity = async (
  conn,
  activityId,
  { visitId, activityType, activityDateIst, title, notes, expectedVersion }
) => {
  const [res] = await conn.execute(
    `UPDATE farm_activities
     SET visit_id = ?, activity_type = ?, activity_date_ist = ?, title = ?, notes = ?,
         version = version + 1, updated_at_utc = UTC_TIMESTAMP(3)
     WHERE id = ? AND status = 'DRAFT' AND version = ?;`,
    [visitId, activityType, activityDateIst, title, notes, activityId, expectedVersion]
  );
  return res.affectedRows === 1;
};

const finalizeFarmActivity = async (conn, activityId, { finalizedByUserId, expectedVersion }) => {
  const [res] = await conn.execute(
    `UPDATE farm_activities
     SET status = 'FINAL',
         finalized_at_utc = UTC_TIMESTAMP(3),
         finalized_by_user_id = ?,
         version = version + 1,
         updated_at_utc = UTC_TIMESTAMP(3)
     WHERE id = ? AND status = 'DRAFT' AND version = ?;`,
    [finalizedByUserId, activityId, expectedVersion]
  );
  return res.affectedRows === 1;
};

const listRolesWithPermissions = async (db) => {
  const [roles] = await db.execute(
    `SELECT id, code, name, description, is_wildcard_admin, scope_mode, is_system, status, version
     FROM roles
     ORDER BY is_wildcard_admin DESC, code ASC;`
  );
  const [rpRows] = await db.execute(
    `SELECT rp.role_id, p.id, p.perm_key, p.resource, p.action, p.description, p.is_sensitive
     FROM role_permissions rp
     INNER JOIN permissions p ON p.id = rp.permission_id
     ORDER BY p.perm_key ASC;`
  );

  const byRole = new Map();
  for (const row of rpRows) {
    if (!byRole.has(row.role_id)) byRole.set(row.role_id, []);
    byRole.get(row.role_id).push({
      id: row.id,
      permKey: row.perm_key,
      resource: row.resource,
      action: row.action,
      description: row.description,
      isSensitive: Boolean(row.is_sensitive)
    });
  }

  return roles.map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    description: r.description,
    isWildcardAdmin: Boolean(r.is_wildcard_admin),
    scopeMode: r.scope_mode,
    isSystem: Boolean(r.is_system),
    status: r.status,
    version: r.version,
    permissions: byRole.get(r.id) || []
  }));
};

const listPermissions = async (db) => {
  const [rows] = await db.execute(
    `SELECT id, perm_key, resource, action, description, is_sensitive
     FROM permissions
     ORDER BY perm_key ASC;`
  );
  return rows.map((r) => ({
    id: r.id,
    permKey: r.perm_key,
    resource: r.resource,
    action: r.action,
    description: r.description,
    isSensitive: Boolean(r.is_sensitive)
  }));
};

const mapStaffSummary = async (db, row) => {
  const [branchRows] = await db.execute(
    `SELECT b.id, b.code, b.name
     FROM user_branch_assignments uba
     INNER JOIN branches b ON b.id = uba.branch_id
     WHERE uba.user_id = ? AND uba.is_active = 1
     ORDER BY b.name ASC;`,
    [row.id]
  );
  const [farmRows] = await db.execute(
    `SELECT f.id, f.branch_id, f.code, f.name
     FROM user_farm_assignments ufa
     INNER JOIN farms f ON f.id = ufa.farm_id AND f.branch_id = ufa.branch_id
     WHERE ufa.user_id = ? AND ufa.is_active = 1
     ORDER BY f.name ASC;`,
    [row.id]
  );

  return {
    id: row.id,
    username: row.username,
    fullName: row.full_name,
    phone: row.phone,
    email: row.email,
    status: row.status,
    mustChangePassword: Boolean(row.must_change_password),
    primaryBranchId: row.primary_branch_id || null,
    primaryBranchName: row.primary_branch_name || null,
    role: {
      id: row.role_id,
      code: row.role_code,
      name: row.role_name,
      isWildcardAdmin: Boolean(row.is_wildcard_admin),
      scopeMode: row.scope_mode,
      status: row.role_status
    },
    assignedBranches: branchRows,
    assignedBranchIds: branchRows.map((b) => b.id),
    assignedFarms: farmRows.map((f) => ({
      id: f.id,
      farmId: f.id,
      branchId: f.branch_id,
      code: f.code,
      name: f.name
    })),
    assignedFarmIds: farmRows.map((f) => f.id),
    version: row.version,
    createdAtUtc: row.created_at_utc,
    updatedAtUtc: row.updated_at_utc
  };
};

const listStaffUsers = async (db, { roleCode, status, branchId, search, page = 0, size = 100 } = {}) => {
  const where = [];
  const params = [];
  if (roleCode) {
    where.push('r.code = ?');
    params.push(roleCode);
  }
  if (status) {
    where.push('u.status = ?');
    params.push(status);
  }
  if (branchId) {
    where.push('(u.primary_branch_id = ? OR EXISTS (SELECT 1 FROM user_branch_assignments uba WHERE uba.user_id = u.id AND uba.branch_id = ? AND uba.is_active = 1))');
    params.push(branchId, branchId);
  }
  if (search) {
    where.push('(LOWER(u.full_name) LIKE ? OR LOWER(u.username) LIKE ? OR LOWER(COALESCE(u.phone, \'\')) LIKE ?)');
    const q = `%${search.toLowerCase()}%`;
    params.push(q, q, q);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const safeSize = Math.min(100, Math.max(1, Number(size) || 100));
  const safePage = Math.max(0, Number(page) || 0);
  const safeOffset = safePage * safeSize;

  const [[countRow]] = await db.execute(
    `SELECT COUNT(*) AS total
     FROM users u
     INNER JOIN roles r ON r.id = u.role_id
     ${whereSql};`,
    params
  );

  const [rows] = await db.execute(
    `SELECT u.id, u.username, u.full_name, u.phone, u.email, u.status,
            u.must_change_password, u.primary_branch_id, b.name AS primary_branch_name,
            u.role_id, r.code AS role_code, r.name AS role_name,
            r.is_wildcard_admin, r.scope_mode, r.status AS role_status,
            u.version, u.created_at_utc, u.updated_at_utc
     FROM users u
     INNER JOIN roles r ON r.id = u.role_id
     LEFT JOIN branches b ON b.id = u.primary_branch_id
     ${whereSql}
     ORDER BY u.created_at_utc DESC
     LIMIT ${safeSize} OFFSET ${safeOffset};`,
    params
  );

  const items = [];
  for (const row of rows) {
    items.push(await mapStaffSummary(db, row));
  }
  return {
    items,
    total: Number(countRow.total || 0),
    page: safePage,
    size: safeSize
  };
};

const getStaffUserById = async (db, userId) => {
  const [rows] = await db.execute(
    `SELECT u.id, u.username, u.full_name, u.phone, u.email, u.status,
            u.must_change_password, u.primary_branch_id, b.name AS primary_branch_name,
            u.role_id, r.code AS role_code, r.name AS role_name,
            r.is_wildcard_admin, r.scope_mode, r.status AS role_status,
            u.version, u.created_at_utc, u.updated_at_utc
     FROM users u
     INNER JOIN roles r ON r.id = u.role_id
     LEFT JOIN branches b ON b.id = u.primary_branch_id
     WHERE u.id = ?
     LIMIT 1;`,
    [userId]
  );
  if (!rows[0]) return null;
  return mapStaffSummary(db, rows[0]);
};

module.exports = {
  listRegions,
  getRegionById,
  createRegion,
  updateRegion,
  listFarmCategories,
  getFarmCategoryById,
  createFarmCategory,
  updateFarmCategory,
  listBranches,
  getBranchDetail,
  createBranch,
  updateBranch,
  listFarms,
  getFarmDetail,
  createFarm,
  updateFarm,
  replaceFarmSupervisors,
  replaceFarmFarmers,
  listFarmVisits,
  getFarmVisitById,
  createFarmVisit,
  updateFarmVisit,
  listFarmActivities,
  getFarmActivityById,
  createFarmActivity,
  updateDraftFarmActivity,
  finalizeFarmActivity,
  listRolesWithPermissions,
  listPermissions,
  listStaffUsers,
  getStaffUserById
};
