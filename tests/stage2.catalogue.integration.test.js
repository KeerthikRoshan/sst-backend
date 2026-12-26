const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const dotenv = require('dotenv');

dotenv.config();
if (!/^[0-9a-f]{64}$/i.test((process.env.TOTP_ENCRYPTION_KEY || '').trim())) {
  process.env.TOTP_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
}

const app = require('../src/app');
const { pool, closePool } = require('../src/config/database');
const { runMigrations } = require('../database/migrate');
const { seedBaselineRbac } = require('../database/seeds/authBaselineSeeder');
const authModel = require('../src/models/authModel');
const { sha256Hex } = require('../src/utils/securityCrypto');

const reqJson = async (baseUrl, method, urlPath, body, headers = {}) => {
  const opts = {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Client': 'android',
      ...(['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) ? { 'X-SST': '1' } : {}),
      ...headers
    }
  };
  if (body !== undefined) opts.body = JSON.stringify(body);
  const res = await fetch(`${baseUrl}${urlPath}`, opts);
  const json = await res.json();
  return { status: res.status, json };
};

describe('Stage 2 Catalogue Masters: Suppliers, Item Categories, Units & Items', () => {
  let server;
  let baseUrl;
  const prefix = `s2_${Date.now()}`;
  const created = { items: [], units: [], categories: [], suppliers: [], farms: [], branches: [], users: [] };

  before(async () => {
    await runMigrations({ silent: true });
    await seedBaselineRbac();
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    try {
      if (created.items.length) {
        await pool.query(`DELETE FROM items WHERE id IN (${created.items.map(() => '?').join(',')});`, created.items);
      }
      if (created.units.length) {
        await pool.query(`DELETE FROM units WHERE id IN (${created.units.map(() => '?').join(',')});`, created.units);
      }
      if (created.categories.length) {
        await pool.query(`DELETE FROM item_categories WHERE id IN (${created.categories.map(() => '?').join(',')});`, created.categories);
      }
      if (created.suppliers.length) {
        await pool.query(`DELETE FROM suppliers WHERE id IN (${created.suppliers.map(() => '?').join(',')});`, created.suppliers);
      }
      if (created.users.length) {
        const ph = created.users.map(() => '?').join(',');
        await pool.query(`DELETE FROM user_farm_assignments WHERE user_id IN (${ph});`, created.users);
        await pool.query(`DELETE FROM user_branch_assignments WHERE user_id IN (${ph});`, created.users);
        await pool.query(`DELETE FROM auth_sessions WHERE user_id IN (${ph});`, created.users);
        await pool.query(`DELETE FROM api_idempotency_records WHERE user_id IN (${ph});`, created.users);
        await pool.query(`DELETE FROM security_audit_logs WHERE actor_user_id IN (${ph});`, created.users);
        await pool.query(`DELETE FROM users WHERE id IN (${ph});`, created.users);
      }
      if (created.farms.length) {
        await pool.query(`DELETE FROM farms WHERE id IN (${created.farms.map(() => '?').join(',')});`, created.farms);
      }
      if (created.branches.length) {
        await pool.query(`DELETE FROM branches WHERE id IN (${created.branches.map(() => '?').join(',')});`, created.branches);
      }
    } finally {
      if (server) await new Promise((resolve) => server.close(resolve));
      await closePool();
    }
  });

  it('verifies Stage 2 CRUD, idempotency, DECIMAL(18,3) validation, optimistic version conflicts, branch isolation, farmer 403 & audit logs', async () => {
    const adminId = crypto.randomUUID();
    const mgrId = crypto.randomUUID();
    const farmerId = crypto.randomUUID();
    const branchAId = crypto.randomUUID();
    const branchBId = crypto.randomUUID();
    const farmAId = crypto.randomUUID();
    created.users.push(adminId, mgrId, farmerId);
    created.branches.push(branchAId, branchBId);
    created.farms.push(farmAId);

    await pool.execute('INSERT INTO branches (id, code, name, status) VALUES (?, ?, ?, ?), (?, ?, ?, ?);', [
      branchAId, `${prefix}_BRA`, 'Branch A', 'ACTIVE',
      branchBId, `${prefix}_BRB`, 'Branch B', 'ACTIVE'
    ]);
    await pool.execute('INSERT INTO farms (id, branch_id, code, name, status) VALUES (?, ?, ?, ?, ?);', [
      farmAId, branchAId, `${prefix}_FA`, 'Farm A', 'ACTIVE'
    ]);

    const [[adminRole]] = await pool.execute("SELECT id FROM roles WHERE code='SUPER_ADMIN' LIMIT 1;");
    const [[mgrRole]] = await pool.execute("SELECT id FROM roles WHERE code='BRANCH_MANAGER' LIMIT 1;");
    const [[farmerRole]] = await pool.execute("SELECT id FROM roles WHERE code='FARMER' LIMIT 1;");
    const hash = await bcrypt.hash('Stage2Pass#1', 10);
    const adminPhone = String(9500000000 + Math.floor(Math.random() * 99999999));
    const mgrPhone = String(9600000000 + Math.floor(Math.random() * 99999999));
    const farmerPhone = String(9700000000 + Math.floor(Math.random() * 99999999));

    await pool.execute(
      `INSERT INTO users (id, username, full_name, phone, password_hash, role_id, primary_branch_id, status, must_change_password)
       VALUES
       (?, ?, 'S2 Admin', ?, ?, ?, NULL, 'ACTIVE', 0),
       (?, ?, 'S2 Branch Mgr', ?, ?, ?, ?, 'ACTIVE', 0),
       (?, ?, 'S2 Farmer', ?, ?, ?, ?, 'ACTIVE', 0);`,
      [
        adminId, `${prefix}_admin`, adminPhone, hash, adminRole.id,
        mgrId, `${prefix}_mgr`, mgrPhone, hash, mgrRole.id, branchAId,
        farmerId, `${prefix}_fmr`, farmerPhone, hash, farmerRole.id, branchAId
      ]
    );
    await pool.execute('INSERT INTO user_branch_assignments (user_id, branch_id, is_active) VALUES (?, ?, 1), (?, ?, 1);', [
      mgrId, branchAId, farmerId, branchAId
    ]);
    await pool.execute('INSERT INTO user_farm_assignments (user_id, farm_id, branch_id, is_active) VALUES (?, ?, ?, 1);', [
      farmerId, farmAId, branchAId
    ]);

    const adminTok = (await reqJson(baseUrl, 'POST', '/api/v1/auth/login', {
      mobileNumber: adminPhone,
      password: 'Stage2Pass#1',
      accountType: 'ADMIN'
    })).json.data.accessToken;
    const farmerTok = (await reqJson(baseUrl, 'POST', '/api/v1/auth/login', {
      mobileNumber: farmerPhone,
      password: 'Stage2Pass#1',
      accountType: 'FARMER'
    })).json.data.accessToken;

    const mgrTok = `ssta_s2mgr_${crypto.randomBytes(12).toString('hex')}`;
    await authModel.createAuthSession(pool, {
      sessionId: crypto.randomUUID(),
      userId: mgrId,
      tokenFamilyId: crypto.randomUUID(),
      accessTokenHash: sha256Hex(mgrTok),
      refreshTokenHash: sha256Hex(`sstr_s2mgr_${crypto.randomBytes(12).toString('hex')}`),
      clientType: 'android',
      accessTtlMinutes: 10,
      refreshTtlDays: 7
    });

    const aHeaders = { Authorization: `Bearer ${adminTok}` };
    const mHeaders = { Authorization: `Bearer ${mgrTok}` };
    const fHeaders = { Authorization: `Bearer ${farmerTok}` };

    // 1. Farmer blocked (403)
    const fSupp = await reqJson(baseUrl, 'GET', '/api/v1/suppliers', undefined, fHeaders);
    assert.equal(fSupp.status, 403);
    const fItems = await reqJson(baseUrl, 'GET', '/api/v1/items', undefined, fHeaders);
    assert.equal(fItems.status, 403);

    // 2. Supplier CRUD + Idempotency + Branch Isolation
    const supKey = crypto.randomUUID();
    const supBody = { code: `${prefix}_SUP1`, name: 'Kongu Feed Mills', branchId: branchAId, contactPerson: 'Selvam', phone: '9842211223' };
    const sup1 = await reqJson(baseUrl, 'POST', '/api/v1/suppliers', supBody, { ...aHeaders, 'Idempotency-Key': supKey });
    assert.equal(sup1.status, 201);
    const sup1Id = sup1.json.data.supplier.id;
    created.suppliers.push(sup1Id);

    const supReplay = await reqJson(baseUrl, 'POST', '/api/v1/suppliers', supBody, { ...aHeaders, 'Idempotency-Key': supKey });
    assert.equal(supReplay.status, 201);
    assert.equal(supReplay.json.data.supplier.id, sup1Id);

    const supMismatch = await reqJson(baseUrl, 'POST', '/api/v1/suppliers', { ...supBody, name: 'Different' }, { ...aHeaders, 'Idempotency-Key': supKey });
    assert.equal(supMismatch.status, 422);

    const mgrOtherBranchSup = await reqJson(baseUrl, 'POST', '/api/v1/suppliers', { code: `${prefix}_SUPB`, name: 'Branch B Mill', branchId: branchBId }, mHeaders);
    assert.equal(mgrOtherBranchSup.status, 403);

    const supUpd = await reqJson(baseUrl, 'PATCH', `/api/v1/suppliers/${sup1Id}`, { name: 'Kongu Feed Mills Pvt Ltd', version: 1 }, aHeaders);
    assert.equal(supUpd.status, 200);
    assert.equal(supUpd.json.data.supplier.version, 2);

    const supStale = await reqJson(baseUrl, 'PATCH', `/api/v1/suppliers/${sup1Id}`, { name: 'Stale', version: 1 }, aHeaders);
    assert.equal(supStale.status, 409);

    // 3. Item Categories & Units
    const catRes = await reqJson(baseUrl, 'POST', '/api/v1/item-categories', { code: `${prefix}_FEED`, name: 'Poultry Feeds' }, aHeaders);
    assert.equal(catRes.status, 201);
    const catId = catRes.json.data.category.id;
    created.categories.push(catId);

    const selfParentRes = await reqJson(baseUrl, 'PATCH', `/api/v1/item-categories/${catId}`, { parentId: catId, version: 1 }, aHeaders);
    assert.equal(selfParentRes.status, 400);

    const unitRes = await reqJson(baseUrl, 'POST', '/api/v1/units', { code: `${prefix}_KG`, name: 'Kilogram', shortName: 'kg', allowDecimal: true }, aHeaders);
    assert.equal(unitRes.status, 201);
    const unitId = unitRes.json.data.unit.id;
    created.units.push(unitId);

    // 4. Items + DECIMAL(18,3) String Validation
    const floatItem = await reqJson(
      baseUrl,
      'POST',
      '/api/v1/items',
      { sku: `${prefix}_BAD`, name: 'Bad Item', categoryId: catId, unitId, reorderLevel: 12.5 },
      aHeaders
    );
    assert.equal(floatItem.status, 422);

    const itemRes = await reqJson(
      baseUrl,
      'POST',
      '/api/v1/items',
      {
        sku: `${prefix}_STR1`,
        name: 'Pre-Starter Crumble Feed',
        categoryId: catId,
        unitId,
        defaultSupplierId: sup1Id,
        itemType: 'FEED',
        tracksExpiry: true,
        reorderLevel: '25.500',
        specification: '50kg moisture-proof bag'
      },
      aHeaders
    );
    assert.equal(itemRes.status, 201);
    assert.equal(itemRes.json.data.item.reorderLevel, '25.500');
    const itemId = itemRes.json.data.item.id;
    created.items.push(itemId);

    const itemUpd = await reqJson(baseUrl, 'PATCH', `/api/v1/items/${itemId}`, { reorderLevel: '30.250', version: 1 }, mHeaders);
    assert.equal(itemUpd.status, 200);
    assert.equal(itemUpd.json.data.item.reorderLevel, '30.250');
    assert.equal(itemUpd.json.data.item.version, 2);

    // 5. Audit verification
    const [auditRows] = await pool.execute('SELECT event_type FROM security_audit_logs WHERE actor_user_id IN (?, ?);', [adminId, mgrId]);
    const events = auditRows.map((r) => r.event_type);
    assert.ok(events.includes('SUPPLIER_CREATE'));
    assert.ok(events.includes('ITEM_CATEGORY_CREATE'));
    assert.ok(events.includes('UNIT_CREATE'));
    assert.ok(events.includes('ITEM_CREATE'));
    assert.ok(events.includes('ITEM_UPDATE'));
  });
});
