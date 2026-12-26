const mapSupplier = (r) => ({
  id: r.id,
  branchId: r.branch_id || null,
  branchName: r.branch_name || null,
  code: r.code,
  name: r.name,
  contactPerson: r.contact_person || null,
  phone: r.phone || null,
  email: r.email || null,
  address: r.address || null,
  status: r.status,
  version: r.version,
  createdAtUtc: r.created_at_utc,
  updatedAtUtc: r.updated_at_utc
});

const mapItemCategory = (r) => ({
  id: r.id,
  code: r.code,
  name: r.name,
  description: r.description || null,
  parentId: r.parent_id || null,
  parentName: r.parent_name || null,
  status: r.status,
  version: r.version,
  itemCount: Number(r.item_count || 0),
  createdAtUtc: r.created_at_utc,
  updatedAtUtc: r.updated_at_utc
});

const mapUnit = (r) => ({
  id: r.id,
  code: r.code,
  name: r.name,
  shortName: r.short_name,
  allowDecimal: Boolean(r.allow_decimal),
  status: r.status,
  version: r.version,
  createdAtUtc: r.created_at_utc,
  updatedAtUtc: r.updated_at_utc
});

const mapItem = (r) => ({
  id: r.id,
  sku: r.sku,
  name: r.name,
  categoryId: r.category_id,
  categoryName: r.category_name || null,
  unitId: r.unit_id,
  unitName: r.unit_name || null,
  unitShortName: r.unit_short_name || null,
  defaultSupplierId: r.default_supplier_id || null,
  defaultSupplierName: r.default_supplier_name || null,
  itemType: r.item_type,
  tracksExpiry: Boolean(r.tracks_expiry),
  reorderLevel: String(r.reorder_level ?? '0.000'),
  specification: r.specification || null,
  status: r.status,
  version: r.version,
  createdAtUtc: r.created_at_utc,
  updatedAtUtc: r.updated_at_utc
});

const listSuppliers = async (db, { status, branchId, search, allowedBranchIds = null, page = 0, size = 100 } = {}) => {
  const where = [];
  const params = [];
  if (status) {
    where.push('s.status = ?');
    params.push(status);
  }
  if (branchId) {
    where.push('s.branch_id = ?');
    params.push(branchId);
  }
  if (Array.isArray(allowedBranchIds)) {
    if (allowedBranchIds.length === 0) {
      where.push('s.branch_id IS NULL');
    } else {
      where.push(`(s.branch_id IS NULL OR s.branch_id IN (${allowedBranchIds.map(() => '?').join(',')}))`);
      params.push(...allowedBranchIds);
    }
  }
  if (search) {
    where.push("(LOWER(s.code) LIKE ? OR LOWER(s.name) LIKE ? OR LOWER(COALESCE(s.contact_person, '')) LIKE ?)");
    const q = `%${search.toLowerCase()}%`;
    params.push(q, q, q);
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const safeSize = Math.min(100, Math.max(1, Number(size) || 100));
  const safePage = Math.max(0, Number(page) || 0);
  const safeOffset = safePage * safeSize;

  const [[countRow]] = await db.execute(
    `SELECT COUNT(*) AS total FROM suppliers s ${whereSql};`,
    params
  );

  const [rows] = await db.execute(
    `SELECT s.*, b.name AS branch_name
     FROM suppliers s
     LEFT JOIN branches b ON b.id = s.branch_id
     ${whereSql}
     ORDER BY s.name ASC
     LIMIT ${safeSize} OFFSET ${safeOffset};`,
    params
  );

  return {
    items: rows.map(mapSupplier),
    total: Number(countRow.total || 0),
    page: safePage,
    size: safeSize
  };
};

const getSupplierById = async (db, supplierId, forUpdate = false) => {
  const [rows] = await db.execute(
    `SELECT s.*, b.name AS branch_name
     FROM suppliers s
     LEFT JOIN branches b ON b.id = s.branch_id
     WHERE s.id = ?
     LIMIT 1${forUpdate ? ' FOR UPDATE' : ''};`,
    [supplierId]
  );
  return rows[0] ? mapSupplier(rows[0]) : null;
};

const createSupplier = async (conn, data) => {
  await conn.execute(
    `INSERT INTO suppliers (
      id, branch_id, code, name, contact_person, phone, email, address, status, version, created_at_utc, updated_at_utc
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3));`,
    [
      data.id,
      data.branchId || null,
      data.code,
      data.name,
      data.contactPerson || null,
      data.phone || null,
      data.email || null,
      data.address || null,
      data.status || 'ACTIVE'
    ]
  );
  return getSupplierById(conn, data.id);
};

const updateSupplier = async (conn, supplierId, data) => {
  const [res] = await conn.execute(
    `UPDATE suppliers
     SET branch_id = ?, code = ?, name = ?, contact_person = ?, phone = ?, email = ?, address = ?,
         status = ?, version = version + 1, updated_at_utc = UTC_TIMESTAMP(3)
     WHERE id = ? AND version = ?;`,
    [
      data.branchId,
      data.code,
      data.name,
      data.contactPerson,
      data.phone,
      data.email,
      data.address,
      data.status,
      supplierId,
      data.expectedVersion
    ]
  );
  return res.affectedRows === 1;
};

const listItemCategories = async (db, { status, parentId, search } = {}) => {
  const where = [];
  const params = [];
  if (status) {
    where.push('c.status = ?');
    params.push(status);
  }
  if (parentId) {
    where.push('c.parent_id = ?');
    params.push(parentId);
  }
  if (search) {
    where.push('(LOWER(c.code) LIKE ? OR LOWER(c.name) LIKE ?)');
    const q = `%${search.toLowerCase()}%`;
    params.push(q, q);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [rows] = await db.execute(
    `SELECT c.*, p.name AS parent_name,
            (SELECT COUNT(*) FROM items i WHERE i.category_id = c.id) AS item_count
     FROM item_categories c
     LEFT JOIN item_categories p ON p.id = c.parent_id
     ${whereSql}
     ORDER BY c.name ASC;`,
    params
  );
  return rows.map(mapItemCategory);
};

const getItemCategoryById = async (db, categoryId, forUpdate = false) => {
  const [rows] = await db.execute(
    `SELECT c.*, p.name AS parent_name,
            (SELECT COUNT(*) FROM items i WHERE i.category_id = c.id) AS item_count
     FROM item_categories c
     LEFT JOIN item_categories p ON p.id = c.parent_id
     WHERE c.id = ?
     LIMIT 1${forUpdate ? ' FOR UPDATE' : ''};`,
    [categoryId]
  );
  return rows[0] ? mapItemCategory(rows[0]) : null;
};

const createItemCategory = async (conn, data) => {
  await conn.execute(
    `INSERT INTO item_categories (id, code, name, description, parent_id, status, version, created_at_utc, updated_at_utc)
     VALUES (?, ?, ?, ?, ?, ?, 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3));`,
    [data.id, data.code, data.name, data.description || null, data.parentId || null, data.status || 'ACTIVE']
  );
  return getItemCategoryById(conn, data.id);
};

const updateItemCategory = async (conn, categoryId, data) => {
  const [res] = await conn.execute(
    `UPDATE item_categories
     SET code = ?, name = ?, description = ?, parent_id = ?, status = ?,
         version = version + 1, updated_at_utc = UTC_TIMESTAMP(3)
     WHERE id = ? AND version = ?;`,
    [data.code, data.name, data.description, data.parentId, data.status, categoryId, data.expectedVersion]
  );
  return res.affectedRows === 1;
};

const listUnits = async (db, { status, search } = {}) => {
  const where = [];
  const params = [];
  if (status) {
    where.push('status = ?');
    params.push(status);
  }
  if (search) {
    where.push('(LOWER(code) LIKE ? OR LOWER(name) LIKE ? OR LOWER(short_name) LIKE ?)');
    const q = `%${search.toLowerCase()}%`;
    params.push(q, q, q);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [rows] = await db.execute(
    `SELECT * FROM units ${whereSql} ORDER BY name ASC;`,
    params
  );
  return rows.map(mapUnit);
};

const getUnitById = async (db, unitId, forUpdate = false) => {
  const [rows] = await db.execute(
    `SELECT * FROM units WHERE id = ? LIMIT 1${forUpdate ? ' FOR UPDATE' : ''};`,
    [unitId]
  );
  return rows[0] ? mapUnit(rows[0]) : null;
};

const createUnit = async (conn, data) => {
  await conn.execute(
    `INSERT INTO units (id, code, name, short_name, allow_decimal, status, version, created_at_utc, updated_at_utc)
     VALUES (?, ?, ?, ?, ?, ?, 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3));`,
    [data.id, data.code, data.name, data.shortName, data.allowDecimal ? 1 : 0, data.status || 'ACTIVE']
  );
  return getUnitById(conn, data.id);
};

const updateUnit = async (conn, unitId, data) => {
  const [res] = await conn.execute(
    `UPDATE units
     SET code = ?, name = ?, short_name = ?, allow_decimal = ?, status = ?,
         version = version + 1, updated_at_utc = UTC_TIMESTAMP(3)
     WHERE id = ? AND version = ?;`,
    [data.code, data.name, data.shortName, data.allowDecimal ? 1 : 0, data.status, unitId, data.expectedVersion]
  );
  return res.affectedRows === 1;
};

const listItems = async (db, { status, categoryId, itemType, search, page = 0, size = 100 } = {}) => {
  const where = [];
  const params = [];
  if (status) {
    where.push('i.status = ?');
    params.push(status);
  }
  if (categoryId) {
    where.push('i.category_id = ?');
    params.push(categoryId);
  }
  if (itemType) {
    where.push('i.item_type = ?');
    params.push(itemType);
  }
  if (search) {
    where.push('(LOWER(i.sku) LIKE ? OR LOWER(i.name) LIKE ?)');
    const q = `%${search.toLowerCase()}%`;
    params.push(q, q);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const safeSize = Math.min(100, Math.max(1, Number(size) || 100));
  const safePage = Math.max(0, Number(page) || 0);
  const safeOffset = safePage * safeSize;

  const [[countRow]] = await db.execute(
    `SELECT COUNT(*) AS total FROM items i ${whereSql};`,
    params
  );

  const [rows] = await db.execute(
    `SELECT i.*, c.name AS category_name, u.name AS unit_name, u.short_name AS unit_short_name,
            s.name AS default_supplier_name
     FROM items i
     INNER JOIN item_categories c ON c.id = i.category_id
     INNER JOIN units u ON u.id = i.unit_id
     LEFT JOIN suppliers s ON s.id = i.default_supplier_id
     ${whereSql}
     ORDER BY i.name ASC
     LIMIT ${safeSize} OFFSET ${safeOffset};`,
    params
  );

  return {
    items: rows.map(mapItem),
    total: Number(countRow.total || 0),
    page: safePage,
    size: safeSize
  };
};

const getItemById = async (db, itemId, forUpdate = false) => {
  const [rows] = await db.execute(
    `SELECT i.*, c.name AS category_name, u.name AS unit_name, u.short_name AS unit_short_name,
            s.name AS default_supplier_name
     FROM items i
     INNER JOIN item_categories c ON c.id = i.category_id
     INNER JOIN units u ON u.id = i.unit_id
     LEFT JOIN suppliers s ON s.id = i.default_supplier_id
     WHERE i.id = ?
     LIMIT 1${forUpdate ? ' FOR UPDATE' : ''};`,
    [itemId]
  );
  return rows[0] ? mapItem(rows[0]) : null;
};

const createItem = async (conn, data) => {
  await conn.execute(
    `INSERT INTO items (
      id, sku, name, category_id, unit_id, default_supplier_id,
      item_type, tracks_expiry, reorder_level, specification,
      status, version, created_at_utc, updated_at_utc
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3));`,
    [
      data.id,
      data.sku,
      data.name,
      data.categoryId,
      data.unitId,
      data.defaultSupplierId || null,
      data.itemType || 'OTHER',
      data.tracksExpiry ? 1 : 0,
      data.reorderLevel,
      data.specification || null,
      data.status || 'ACTIVE'
    ]
  );
  return getItemById(conn, data.id);
};

const updateItem = async (conn, itemId, data) => {
  const [res] = await conn.execute(
    `UPDATE items
     SET sku = ?, name = ?, category_id = ?, unit_id = ?, default_supplier_id = ?,
         item_type = ?, tracks_expiry = ?, reorder_level = ?, specification = ?,
         status = ?, version = version + 1, updated_at_utc = UTC_TIMESTAMP(3)
     WHERE id = ? AND version = ?;`,
    [
      data.sku,
      data.name,
      data.categoryId,
      data.unitId,
      data.defaultSupplierId,
      data.itemType,
      data.tracksExpiry ? 1 : 0,
      data.reorderLevel,
      data.specification,
      data.status,
      itemId,
      data.expectedVersion
    ]
  );
  return res.affectedRows === 1;
};

module.exports = {
  listSuppliers,
  getSupplierById,
  createSupplier,
  updateSupplier,
  listItemCategories,
  getItemCategoryById,
  createItemCategory,
  updateItemCategory,
  listUnits,
  getUnitById,
  createUnit,
  updateUnit,
  listItems,
  getItemById,
  createItem,
  updateItem
};
