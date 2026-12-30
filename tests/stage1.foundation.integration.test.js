const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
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

const requestJson = async (baseUrl, method, urlPath, body, headers = {}) => {
  const opts = {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Client': 'android',
      ...(['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) ? { 'X-SST': '1' } : {}),
      ...headers
    }
  };
  if (body !== undefined) {
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(`${baseUrl}${urlPath}`, opts);
  const json = await res.json();
  return { status: res.status, json };
};

describe('Stage 1 Foundation: Masters, Farms, Staff/RBAC, Visits & Draft->Final Activities', () => {
  let server;
  let baseUrl;
  const prefix = `s1_${Date.now()}`;
  const runSeed7 = String((Date.now() * 13 + process.pid) % 10000000).padStart(7, '0');
  const nextTestPhone = (slot) => {
    const num = `9${slot}1${runSeed7}`;
    assert.match(num, /^\d{10}$/);
    return num;
  };
  const createdIds = {
    activities: [],
    visits: [],
    farms: [],
    branches: [],
    categories: [],
    regions: [],
    users: []
  };

  before(async () => {
    await runMigrations({ silent: true });
    await seedBaselineRbac();
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    try {
      if (createdIds.activities.length) {
        await pool.query(
          `DELETE FROM farm_activities WHERE id IN (${createdIds.activities.map(() => '?').join(',')});`,
          createdIds.activities
        );
      }
      if (createdIds.visits.length) {
        await pool.query(
          `DELETE FROM farm_visits WHERE id IN (${createdIds.visits.map(() => '?').join(',')});`,
          createdIds.visits
        );
      }
      if (createdIds.users.length) {
        const ph = createdIds.users.map(() => '?').join(',');
        await pool.query(`DELETE FROM farm_supervisor_assignments WHERE user_id IN (${ph});`, createdIds.users);
        await pool.query(`DELETE FROM user_farm_assignments WHERE user_id IN (${ph});`, createdIds.users);
        await pool.query(`DELETE FROM user_branch_assignments WHERE user_id IN (${ph});`, createdIds.users);
        await pool.query(`DELETE FROM auth_sessions WHERE user_id IN (${ph});`, createdIds.users);
        await pool.query(`DELETE FROM security_audit_logs WHERE actor_user_id IN (${ph}) OR target_user_id IN (${ph});`, [...createdIds.users, ...createdIds.users]);
        await pool.query(`DELETE FROM users WHERE id IN (${ph});`, createdIds.users);
      }
      if (createdIds.farms.length) {
        const ph = createdIds.farms.map(() => '?').join(',');
        await pool.query(`DELETE FROM farms WHERE id IN (${ph});`, createdIds.farms);
      }
      if (createdIds.branches.length) {
        const ph = createdIds.branches.map(() => '?').join(',');
        await pool.query(`DELETE FROM branches WHERE id IN (${ph});`, createdIds.branches);
      }
      if (createdIds.categories.length) {
        const ph = createdIds.categories.map(() => '?').join(',');
        await pool.query(`DELETE FROM farm_categories WHERE id IN (${ph});`, createdIds.categories);
      }
      if (createdIds.regions.length) {
        const ph = createdIds.regions.map(() => '?').join(',');
        await pool.query(`DELETE FROM regions WHERE id IN (${ph});`, createdIds.regions);
      }
    } finally {
      if (server) await new Promise((resolve) => server.close(resolve));
      await closePool();
    }
  });

  it('enforces Stage 1 masters CRUD, idempotency, optimistic version locks, scope isolation, staff safety & draft->final activities', async () => {
    const bcrypt = require('bcrypt');
    const adminId = crypto.randomUUID();
    const adminPhone = nextTestPhone(0);
    createdIds.users.push(adminId);

    const [adminRoleRows] = await pool.execute(`SELECT id FROM roles WHERE code = 'SUPER_ADMIN' LIMIT 1;`);
    const hash = await bcrypt.hash('Stage1Admin#Pass1', 10);
    await pool.execute(
      `INSERT INTO users (id, username, full_name, phone, password_hash, role_id, status, must_change_password)
       VALUES (?, ?, 'Stage 1 Admin', ?, ?, ?, 'ACTIVE', 0);`,
      [adminId, `${prefix}_admin`, adminPhone, hash, adminRoleRows[0].id]
    );

    const loginAdmin = await requestJson(baseUrl, 'POST', '/api/v1/auth/login', {
      mobileNumber: adminPhone,
      password: 'Stage1Admin#Pass1',
      accountType: 'ADMIN'
    });
    assert.equal(loginAdmin.status, 200);
    const adminTok = loginAdmin.json.data.accessToken;
    const authHeader = { Authorization: `Bearer ${adminTok}` };

    // 1. Roles & Permissions inspection
    const rolesRes = await requestJson(baseUrl, 'GET', '/api/v1/roles', undefined, authHeader);
    assert.equal(rolesRes.status, 200);
    assert.ok(rolesRes.json.data.roles.some((r) => r.code === 'BRANCH_MANAGER'));
    assert.ok(rolesRes.json.data.permissions.some((p) => p.permKey === 'farm_activities.manage'));

    // 2. Region CRUD + Idempotency + Version Conflict
    const regKey = crypto.randomUUID();
    const regBody = { code: `${prefix}_REG`, name: 'Kongu Poultry Zone' };
    const reg1 = await requestJson(baseUrl, 'POST', '/api/v1/regions', regBody, {
      ...authHeader,
      'Idempotency-Key': regKey
    });
    assert.equal(reg1.status, 201);
    const regionId = reg1.json.data.region.id;
    createdIds.regions.push(regionId);

    const regReplay = await requestJson(baseUrl, 'POST', '/api/v1/regions', regBody, {
      ...authHeader,
      'Idempotency-Key': regKey
    });
    assert.equal(regReplay.status, 201);
    assert.equal(regReplay.json.data.region.id, regionId);

    const regMismatch = await requestJson(
      baseUrl,
      'POST',
      '/api/v1/regions',
      { code: `${prefix}_REG2`, name: 'Mismatch' },
      { ...authHeader, 'Idempotency-Key': regKey }
    );
    assert.equal(regMismatch.status, 422);

    const regUpd = await requestJson(
      baseUrl,
      'PATCH',
      `/api/v1/regions/${regionId}`,
      { name: 'Kongu Zone Updated', version: 1 },
      authHeader
    );
    assert.equal(regUpd.status, 200);
    assert.equal(regUpd.json.data.region.version, 2);

    const regStale = await requestJson(
      baseUrl,
      'PATCH',
      `/api/v1/regions/${regionId}`,
      { name: 'Stale Write', version: 1 },
      authHeader
    );
    assert.equal(regStale.status, 409);

    // 3. Farm Category + Two Branches
    const catRes = await requestJson(
      baseUrl,
      'POST',
      '/api/v1/farm-categories',
      { code: `${prefix}_BRL`, name: 'Broiler Unit', description: 'Commercial broiler farm' },
      authHeader
    );
    assert.equal(catRes.status, 201);
    const categoryId = catRes.json.data.category.id;
    createdIds.categories.push(categoryId);

    const brARes = await requestJson(
      baseUrl,
      'POST',
      '/api/v1/branches',
      { code: `${prefix}_BRA`, name: 'Dharapuram North Branch', regionId },
      authHeader
    );
    assert.equal(brARes.status, 201);
    const branchAId = brARes.json.data.branch.id;
    createdIds.branches.push(branchAId);

    const brBRes = await requestJson(
      baseUrl,
      'POST',
      '/api/v1/branches',
      { code: `${prefix}_BRB`, name: 'Pollachi South Branch', regionId },
      authHeader
    );
    assert.equal(brBRes.status, 201);
    const branchBId = brBRes.json.data.branch.id;
    createdIds.branches.push(branchBId);

    // 4. Farms in Branch A and Branch B
    const farmARes = await requestJson(
      baseUrl,
      'POST',
      '/api/v1/farms',
      {
        branchId: branchAId,
        regionId,
        categoryId,
        code: `${prefix}_FA1`,
        name: 'Murugan Poultry Unit 1',
        ownerName: 'Murugan K',
        contactPhone: '9843011223',
        address: 'Kangayam Road, Dharapuram',
        capacityBirds: 15000,
        registrationDate: '2026-12-01'
      },
      authHeader
    );
    assert.equal(farmARes.status, 201);
    const farmAId = farmARes.json.data.farm.id;
    createdIds.farms.push(farmAId);

    const farmBRes = await requestJson(
      baseUrl,
      'POST',
      '/api/v1/farms',
      {
        branchId: branchBId,
        code: `${prefix}_FB1`,
        name: 'Pollachi Partner Shed',
        capacityBirds: 8000
      },
      authHeader
    );
    assert.equal(farmBRes.status, 201);
    const farmBId = farmBRes.json.data.farm.id;
    createdIds.farms.push(farmBId);

    // 5. Create Staff: BRANCH_MANAGER (Branch A), SUPERVISOR (Farm A) & FARMER (Farm A)
    const mgrPhone = nextTestPhone(1);
    const supPhone = nextTestPhone(2);
    const farmerPhone = nextTestPhone(3);

    const mgrRes = await requestJson(
      baseUrl,
      'POST',
      '/api/v1/staff',
      {
        fullName: 'North Branch Manager',
        mobileNumber: mgrPhone,
        password: 'MgrPassword#1',
        roleCode: 'BRANCH_MANAGER',
        primaryBranchId: branchAId,
        branchIds: [branchAId]
      },
      authHeader
    );
    assert.equal(mgrRes.status, 201);
    const mgrId = mgrRes.json.data.user.id;
    createdIds.users.push(mgrId);

    const supRes = await requestJson(
      baseUrl,
      'POST',
      '/api/v1/staff',
      {
        fullName: 'Field Supervisor A',
        mobileNumber: supPhone,
        password: 'SupPassword#1',
        roleCode: 'SUPERVISOR',
        primaryBranchId: branchAId,
        farmIds: [farmAId]
      },
      authHeader
    );
    assert.equal(supRes.status, 201);
    const supId = supRes.json.data.user.id;
    createdIds.users.push(supId);

    const farmerRes = await requestJson(
      baseUrl,
      'POST',
      '/api/v1/staff',
      {
        fullName: 'Partner Farmer A',
        mobileNumber: farmerPhone,
        password: 'FarmerPass#1',
        roleCode: 'FARMER',
        primaryBranchId: branchAId,
        farmIds: [farmAId]
      },
      authHeader
    );
    assert.equal(farmerRes.status, 201);
    const farmerId = farmerRes.json.data.user.id;
    createdIds.users.push(farmerId);

    // 6. Verify Supervisor & Branch Manager Scope Enforcement (server sessions per Stage A login policy)
    const mgrTok = `ssta_s1mgr_${crypto.randomBytes(12).toString('hex')}`;
    const supTok = `ssta_s1sup_${crypto.randomBytes(12).toString('hex')}`;
    await authModel.createAuthSession(pool, {
      sessionId: crypto.randomUUID(),
      userId: mgrId,
      tokenFamilyId: crypto.randomUUID(),
      accessTokenHash: sha256Hex(mgrTok),
      refreshTokenHash: sha256Hex(`sstr_s1mgr_${crypto.randomBytes(12).toString('hex')}`),
      clientType: 'android',
      accessTtlMinutes: 10,
      refreshTtlDays: 7
    });
    await authModel.createAuthSession(pool, {
      sessionId: crypto.randomUUID(),
      userId: supId,
      tokenFamilyId: crypto.randomUUID(),
      accessTokenHash: sha256Hex(supTok),
      refreshTokenHash: sha256Hex(`sstr_s1sup_${crypto.randomBytes(12).toString('hex')}`),
      clientType: 'android',
      accessTtlMinutes: 10,
      refreshTtlDays: 7
    });
    const mgrHeaders = { Authorization: `Bearer ${mgrTok}` };

    const mgrFarmA = await requestJson(baseUrl, 'GET', `/api/v1/farms/${farmAId}`, undefined, mgrHeaders);
    assert.equal(mgrFarmA.status, 200);
    const mgrFarmB = await requestJson(baseUrl, 'GET', `/api/v1/farms/${farmBId}`, undefined, mgrHeaders);
    assert.equal(mgrFarmB.status, 403);
    const mgrBranchCreate = await requestJson(
      baseUrl,
      'POST',
      '/api/v1/branches',
      { code: `${prefix}_X`, name: 'Blocked Branch' },
      mgrHeaders
    );
    assert.equal(mgrBranchCreate.status, 403);

    const supHeaders = { Authorization: `Bearer ${supTok}` };

    const supFarmB = await requestJson(baseUrl, 'GET', `/api/v1/farms/${farmBId}/activities`, undefined, supHeaders);
    assert.equal(supFarmB.status, 403);

    // 7. Visits & Draft->Final Activities Lifecycle on Farm A
    const visitRes = await requestJson(
      baseUrl,
      'POST',
      `/api/v1/farms/${farmAId}/visits`,
      {
        visitorUserId: supId,
        visitDateIst: '2026-12-26',
        purpose: 'Biosecurity & litter check',
        notes: 'Initial inspection scheduled'
      },
      supHeaders
    );
    assert.equal(visitRes.status, 201);
    const visitId = visitRes.json.data.visit.id;
    createdIds.visits.push(visitId);

    const draftAct = await requestJson(
      baseUrl,
      'POST',
      `/api/v1/farms/${farmAId}/activities`,
      {
        visitId,
        activityType: 'INSPECTION',
        activityDateIst: '2026-12-26',
        title: 'Shed 1 Disinfection Check',
        notes: 'Draft entry pending sign-off'
      },
      supHeaders
    );
    assert.equal(draftAct.status, 201);
    assert.equal(draftAct.json.data.activity.status, 'DRAFT');
    const actId = draftAct.json.data.activity.id;
    createdIds.activities.push(actId);

    const draftUpd = await requestJson(
      baseUrl,
      'PATCH',
      `/api/v1/farm-activities/${actId}`,
      { title: 'Shed 1 Disinfection Verified', version: 1 },
      supHeaders
    );
    assert.equal(draftUpd.status, 200);
    assert.equal(draftUpd.json.data.activity.version, 2);

    const finalized = await requestJson(
      baseUrl,
      'POST',
      `/api/v1/farm-activities/${actId}/finalize`,
      { version: 2 },
      supHeaders
    );
    assert.equal(finalized.status, 200);
    assert.equal(finalized.json.data.activity.status, 'FINAL');

    // Editing FINAL activity MUST return 409 Conflict
    const postFinalEdit = await requestJson(
      baseUrl,
      'PATCH',
      `/api/v1/farm-activities/${actId}`,
      { title: 'Illegal Tamper', version: 3 },
      authHeader
    );
    assert.equal(postFinalEdit.status, 409);

    // 8. Farmer is blocked from staff & farm write APIs (403)
    const fLogin = await requestJson(baseUrl, 'POST', '/api/v1/auth/login', {
      mobileNumber: farmerPhone,
      password: 'FarmerPass#1',
      accountType: 'FARMER'
    });
    assert.equal(fLogin.status, 200);
    const fHeaders = { Authorization: `Bearer ${fLogin.json.data.accessToken}` };
    const farmerStaffBlock = await requestJson(baseUrl, 'GET', '/api/v1/staff', undefined, fHeaders);
    assert.equal(farmerStaffBlock.status, 403);
    const farmerCreateActBlock = await requestJson(
      baseUrl,
      'POST',
      `/api/v1/farms/${farmAId}/activities`,
      { activityType: 'INSPECTION', activityDateIst: '2026-12-26', title: 'Forbidden' },
      fHeaders
    );
    assert.equal(farmerCreateActBlock.status, 403);

    // 9. Self-disable blocked + Staff status disable revokes session
    const selfDisable = await requestJson(
      baseUrl,
      'POST',
      `/api/v1/staff/${adminId}/status`,
      { status: 'DISABLED' },
      authHeader
    );
    assert.equal(selfDisable.status, 400);

    const disableSup = await requestJson(
      baseUrl,
      'POST',
      `/api/v1/staff/${supId}/status`,
      { status: 'DISABLED' },
      authHeader
    );
    assert.equal(disableSup.status, 200);
    const revokedSupCheck = await requestJson(baseUrl, 'GET', '/api/v1/me', undefined, supHeaders);
    assert.equal(revokedSupCheck.status, 401);

    // 10. Audit trail populated
    const [auditRows] = await pool.execute(
      `SELECT event_type FROM security_audit_logs WHERE actor_user_id IN (?, ?)`,
      [adminId, supId]
    );
    const events = auditRows.map((r) => r.event_type);
    assert.ok(events.includes('FARM_CREATE'));
    assert.ok(events.includes('FARM_ACTIVITY_FINALIZE'));
    assert.ok(events.includes('STAFF_DISABLE'));
  });
});
