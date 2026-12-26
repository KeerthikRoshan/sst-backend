const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const dotenv = require('dotenv');

dotenv.config();
if (!/^[0-9a-f]{64}$/i.test((process.env.TOTP_ENCRYPTION_KEY || '').trim())) {
  process.env.TOTP_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
}

const app = require('../src/app');
const { pool, runInTransaction, closePool } = require('../src/config/database');
const { runMigrations } = require('../database/migrate');
const { seedBaselineRbac } = require('../database/seeds/authBaselineSeeder');
const { hashPassword, verifyPassword, sha256Hex } = require('../src/utils/securityCrypto');
const authModel = require('../src/models/authModel');
const securityWorkflowModel = require('../src/models/securityWorkflowModel');
const authService = require('../src/services/authService');
const { executeWithIdempotency } = require('../src/services/apiIdempotencyService');

const postJson = async (baseUrl, path, body, headers = {}) => {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Client': 'android',
      'X-SST': '1',
      ...headers
    },
    body: JSON.stringify(body)
  });
  const json = await res.json();
  return { status: res.status, json };
};

const patchJson = async (baseUrl, path, body, headers = {}) => {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'X-Client': 'android',
      'X-SST': '1',
      ...headers
    },
    body: JSON.stringify(body)
  });
  const json = await res.json();
  return { status: res.status, json };
};

const getJson = async (baseUrl, path, headers = {}) => {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'GET',
    headers: {
      'X-Client': 'android',
      ...headers
    }
  });
  const json = await res.json();
  return { status: res.status, json };
};

describe('Phase 4 Stage C Password-Only Auth, Customer Login Block, RBAC, Scopes, Visit, Recovery & Permanent Idempotency', () => {
  let server;
  let baseUrl;

  const branchAId = crypto.randomUUID();
  const branchBId = crypto.randomUUID();
  const farmAId = crypto.randomUUID();
  const farmBId = crypto.randomUUID();

  const admin1Id = crypto.randomUUID();
  const admin2Id = crypto.randomUUID();
  const admin3Id = crypto.randomUUID();
  const branchMgrId = crypto.randomUUID();
  const supervisorId = crypto.randomUUID();
  const farmerId = crypto.randomUUID();
  const disabledAdminId = crypto.randomUUID();
  const tempUserId = crypto.randomUUID();
  const inactiveRoleId = crypto.randomUUID();
  const inactiveRoleUserId = crypto.randomUUID();

  const testPrefix = `p4c_${Date.now()}`;
  const phoneSeed = String(Date.now()).slice(-7);
  const admin1Phone = `9${phoneSeed}01`;
  const admin2Phone = `9${phoneSeed}02`;
  const mgrPhone = `9${phoneSeed}03`;
  const supervisorPhone = `9${phoneSeed}04`;
  const farmerPhone = `9${phoneSeed}05`;
  const disabledAdminPhone = `9${phoneSeed}06`;
  const tempPhone = `9${phoneSeed}07`;
  const admin3Phone = `9${phoneSeed}08`;
  const inactiveRolePhone = `9${phoneSeed}09`;
  const unknownPhone = '9998887776';

  const allUserIds = [
    admin1Id,
    admin2Id,
    admin3Id,
    branchMgrId,
    supervisorId,
    farmerId,
    disabledAdminId,
    tempUserId,
    inactiveRoleUserId
  ];

  before(async () => {
    await runMigrations({ silent: true });
    await seedBaselineRbac(pool);

    const [roleRows] = await pool.execute('SELECT id, code FROM roles;');
    const roleByCode = new Map(roleRows.map((r) => [r.code, r.id]));

    const adminPassHash = await hashPassword('Admin@Pass1');
    const admin2PassHash = await hashPassword('AdminTwo@Pass2');
    const admin3PassHash = await hashPassword('AdminThree@Pass3');
    const mgrPassHash = await hashPassword('Manager@Pass1');
    const supPassHash = await hashPassword('Supervisor@Pass1');
    const farmerPassHash = await hashPassword('Farmer@Pass1');
    const tempPassHash = await hashPassword('TempInit#123');

    await pool.execute(
      `INSERT INTO branches (id, code, name, status) VALUES (?, ?, 'Branch Alpha', 'ACTIVE'), (?, ?, 'Branch Beta', 'ACTIVE');`,
      [branchAId, `${testPrefix}_BRA`, branchBId, `${testPrefix}_BRB`]
    );
    await pool.execute(
      `INSERT INTO farms (id, branch_id, code, name, status) VALUES (?, ?, ?, 'Farm Alpha-1', 'ACTIVE'), (?, ?, ?, 'Farm Beta-1', 'ACTIVE');`,
      [farmAId, branchAId, `${testPrefix}_FRMA`, farmBId, branchBId, `${testPrefix}_FRMB`]
    );
    await pool.execute(
      `INSERT INTO roles (id, code, name, is_wildcard_admin, scope_mode, is_system, status)
       VALUES (?, ?, 'Inactive Role', 0, 'ORGANIZATION', 0, 'INACTIVE');`,
      [inactiveRoleId, `${testPrefix}_INACTIVE_ROLE`]
    );

    await pool.execute(
      `INSERT INTO users (id, username, full_name, phone, password_hash, role_id, primary_branch_id, status, must_change_password)
       VALUES
         (?, ?, 'Admin One', ?, ?, ?, NULL, 'ACTIVE', 0),
         (?, ?, 'Admin Two', ?, ?, ?, NULL, 'ACTIVE', 0),
         (?, ?, 'Admin Three Unrelated', ?, ?, ?, NULL, 'ACTIVE', 0),
         (?, ?, 'Manager Branch A', ?, ?, ?, ?, 'ACTIVE', 0),
         (?, ?, 'Supervisor Farm A', ?, ?, ?, ?, 'ACTIVE', 0),
         (?, ?, 'Customer Farmer A', ?, ?, ?, ?, 'ACTIVE', 0),
         (?, ?, 'Disabled Admin', ?, ?, ?, NULL, 'DISABLED', 0),
         (?, ?, 'Forced Temp Manager', ?, ?, ?, ?, 'ACTIVE', 1),
         (?, ?, 'Inactive Role User', ?, ?, ?, NULL, 'ACTIVE', 0);`,
      [
        admin1Id, `${testPrefix}_admin1`, admin1Phone, adminPassHash, roleByCode.get('SUPER_ADMIN'),
        admin2Id, `${testPrefix}_admin2`, admin2Phone, admin2PassHash, roleByCode.get('SUPER_ADMIN'),
        admin3Id, `${testPrefix}_admin3`, admin3Phone, admin3PassHash, roleByCode.get('SUPER_ADMIN'),
        branchMgrId, `${testPrefix}_mgr_a`, mgrPhone, mgrPassHash, roleByCode.get('BRANCH_MANAGER'), branchAId,
        supervisorId, `${testPrefix}_sup_a`, supervisorPhone, supPassHash, roleByCode.get('SUPERVISOR'), branchAId,
        farmerId, `${testPrefix}_farmer_a`, farmerPhone, farmerPassHash, roleByCode.get('FARMER'), branchAId,
        disabledAdminId, `${testPrefix}_dis_admin`, disabledAdminPhone, adminPassHash, roleByCode.get('SUPER_ADMIN'),
        tempUserId, `${testPrefix}_temp`, tempPhone, tempPassHash, roleByCode.get('SUPER_ADMIN'), null,
        inactiveRoleUserId, `${testPrefix}_inactive_role_u`, inactiveRolePhone, adminPassHash, inactiveRoleId
      ]
    );

    await pool.execute(
      'INSERT INTO user_branch_assignments (user_id, branch_id, is_active) VALUES (?, ?, 1);',
      [branchMgrId, branchAId]
    );
    await pool.execute(
      'INSERT INTO user_farm_assignments (user_id, farm_id, branch_id, is_active) VALUES (?, ?, ?, 1), (?, ?, ?, 1);',
      [supervisorId, farmAId, branchAId, farmerId, farmAId, branchAId]
    );

    // Seed a legacy ENROLLED row in historical user_mfa_state for admin2 to verify Stage C leaves table intact but ignores TOTP
    await pool.execute(
      `INSERT INTO user_mfa_state (user_id, status, encrypted_secret_active, last_accepted_step)
       VALUES (?, 'ENROLLED', 'legacy_unused_ciphertext', 123456);`,
      [admin2Id]
    );

    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    try {
      if (server) {
        server.closeAllConnections?.();
        await new Promise((resolve) => server.close(resolve));
      }
      const qn = allUserIds.map(() => '?').join(',');
      await pool.execute(
        `DELETE FROM security_audit_logs WHERE actor_user_id IN (${qn}) OR target_user_id IN (${qn});`,
        [...allUserIds, ...allUserIds]
      );
      await pool.execute(
        `DELETE FROM api_idempotency_records WHERE user_id IN (${qn});`,
        allUserIds
      );
      await pool.execute(
        `DELETE FROM temporary_credentials WHERE target_user_id IN (${qn}) OR issued_by_user_id IN (${qn});`,
        [...allUserIds, ...allUserIds]
      );
      await pool.execute(
        `DELETE FROM password_recovery_tokens WHERE user_id IN (${qn}) OR issued_by_user_id IN (${qn});`,
        [...allUserIds, ...allUserIds]
      );
      await pool.execute('DELETE FROM admin_recovery_cases WHERE target_admin_user_id IN (?,?,?);', [admin1Id, admin2Id, admin3Id]);
      await pool.execute('DELETE FROM admin_custodians WHERE admin_user_id IN (?,?,?);', [admin1Id, admin2Id, admin3Id]);
      await pool.execute(`DELETE FROM users WHERE id IN (${qn});`, allUserIds);
      await pool.execute('DELETE FROM roles WHERE id = ?;', [inactiveRoleId]);
      await pool.execute('DELETE FROM farms WHERE id IN (?,?);', [farmAId, farmBId]);
      await pool.execute('DELETE FROM branches WHERE id IN (?,?);', [branchAId, branchBId]);
    } finally {
      await closePool(pool);
    }
  });

  it('1 & 2. handles mobile+password login with accountType +91 normalization, generic 401 parity, validation errors, unique phone & zero secret exposure', async () => {
    const formattedPhone = `+91 ${admin1Phone.slice(0, 5)}-${admin1Phone.slice(5)}`;
    const ok = await postJson(baseUrl, '/api/v1/auth/login', {
      accountType: 'ADMIN',
      mobileNumber: formattedPhone,
      password: 'Admin@Pass1'
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.data.authStatus, 'AUTHENTICATED');
    assert.equal(ok.json.data.accessExpiresInSeconds, 600);
    assert.equal(ok.json.data.refreshExpiresInSeconds, 604800);
    assert.ok(ok.json.data.accessToken.startsWith('ssta_'));
    assert.ok(ok.json.data.refreshToken.startsWith('sstr_'));
    assert.equal(ok.json.data.user.password_hash, undefined);
    assert.equal(ok.json.data.user.mfaStatus, undefined);
    assert.equal(ok.json.data.user.authenticatorOptOut, undefined);
    assert.equal(ok.json.data.user.accountType, 'ADMIN');
    assert.equal(ok.json.data.user.phone, admin1Phone);

    // Legacy user_mfa_state row for admin2 does NOT trigger any TOTP/MFA challenge
    const admin2Direct = await postJson(baseUrl, '/api/v1/auth/login', {
      accountType: 'ADMIN',
      mobileNumber: admin2Phone,
      password: 'AdminTwo@Pass2'
    });
    assert.equal(admin2Direct.status, 200);
    assert.equal(admin2Direct.json.data.authStatus, 'AUTHENTICATED');

    // Ensure DB stores hashes only, never raw access/refresh tokens
    const [sessRows] = await pool.execute(
      'SELECT access_token_hash, refresh_token_hash, account_type FROM auth_sessions WHERE user_id = ? LIMIT 1;',
      [admin1Id]
    );
    assert.equal(sessRows.length, 1);
    assert.equal(sessRows[0].account_type, 'ADMIN');
    assert.notEqual(sessRows[0].access_token_hash, ok.json.data.accessToken);
    assert.notEqual(sessRows[0].refresh_token_hash, ok.json.data.refreshToken);

    // Wrong password vs unknown mobile MUST yield identical generic 401 message
    const badPass = await postJson(baseUrl, '/api/v1/auth/login', {
      accountType: 'ADMIN',
      mobileNumber: admin1Phone,
      password: 'WrongPassword!'
    });
    const noUser = await postJson(baseUrl, '/api/v1/auth/login', {
      accountType: 'ADMIN',
      mobileNumber: unknownPhone,
      password: 'WrongPassword!'
    });
    assert.equal(badPass.status, 401);
    assert.equal(noUser.status, 401);
    assert.equal(badPass.json.message, noUser.json.message);

    // Invalid phone format, missing accountType & empty password rejected with 422
    const badFormat = await postJson(baseUrl, '/api/v1/auth/login', {
      accountType: 'ADMIN',
      mobileNumber: '12345',
      password: 'Admin@Pass1'
    });
    assert.equal(badFormat.status, 422);

    const missingType = await postJson(baseUrl, '/api/v1/auth/login', {
      mobileNumber: admin1Phone,
      password: 'Admin@Pass1'
    });
    assert.equal(missingType.status, 422);

    const emptyPass = await postJson(baseUrl, '/api/v1/auth/login', {
      accountType: 'ADMIN',
      mobileNumber: admin1Phone,
      password: ''
    });
    assert.equal(emptyPass.status, 422);

    // Duplicate mobile number prevented at database layer by uq_users_phone
    await assert.rejects(
      pool.execute(
        `INSERT INTO users (id, username, full_name, phone, password_hash, role_id, status)
         SELECT ?, ?, 'Duplicate Phone', ?, ?, id, 'ACTIVE' FROM roles WHERE code = 'FARMER' LIMIT 1;`,
        [crypto.randomUUID(), `${testPrefix}_dup`, admin1Phone, await hashPassword('Dup@Pass1')]
      ),
      (err) => err && err.code === 'ER_DUP_ENTRY'
    );

    // Protected route rejects missing or bogus Bearer token
    const unauth = await getJson(baseUrl, '/api/v1/me');
    assert.equal(unauth.status, 401);
    const badBearer = await getJson(baseUrl, '/api/v1/me', { Authorization: 'Bearer ssta_bogus' });
    assert.equal(badBearer.status, 401);
  });

  it('3. prevents accountType mismatch, disabled, and inactive-role enumeration cleanly', async () => {
    // All ineligible/mismatch/wrong login paths MUST return identical generic 401 message & status
    const failureCases = [
      { label: 'unknown mobile', accountType: 'ADMIN', mobileNumber: unknownPhone, password: 'WrongPassword!' },
      { label: 'admin wrong password', accountType: 'ADMIN', mobileNumber: admin1Phone, password: 'WrongPassword!' },
      { label: 'admin selection with farmer creds', accountType: 'ADMIN', mobileNumber: farmerPhone, password: 'Farmer@Pass1' },
      { label: 'farmer selection with admin creds', accountType: 'FARMER', mobileNumber: admin1Phone, password: 'Admin@Pass1' },
      { label: 'farmer wrong password', accountType: 'FARMER', mobileNumber: farmerPhone, password: 'WrongPassword!' },
      { label: 'disabled wrong password', accountType: 'ADMIN', mobileNumber: disabledAdminPhone, password: 'WrongPassword!' },
      { label: 'disabled valid password', accountType: 'ADMIN', mobileNumber: disabledAdminPhone, password: 'Admin@Pass1' },
      { label: 'inactive role valid password', accountType: 'ADMIN', mobileNumber: inactiveRolePhone, password: 'Admin@Pass1' }
    ];

    const baselineRes = await postJson(baseUrl, '/api/v1/auth/login', {
      accountType: 'ADMIN',
      mobileNumber: unknownPhone,
      password: 'WrongPassword!'
    });
    assert.equal(baselineRes.status, 401);
    assert.equal(baselineRes.json.success, false);
    assert.equal(baselineRes.json.message, 'Invalid mobile number or password.');

    for (const c of failureCases) {
      const res = await postJson(baseUrl, '/api/v1/auth/login', {
        accountType: c.accountType,
        mobileNumber: c.mobileNumber,
        password: c.password
      });
      assert.equal(res.status, 401, `${c.label} status mismatch`);
      assert.equal(res.json.success, false, `${c.label} success mismatch`);
      assert.equal(res.json.status, baselineRes.json.status, `${c.label} envelope status mismatch`);
      assert.equal(res.json.message, baselineRes.json.message, `${c.label} message mismatch`);
      assert.equal(res.json.data?.accessToken, undefined, `${c.label} leaked accessToken`);
      assert.equal(res.json.data?.refreshToken, undefined, `${c.label} leaked refreshToken`);
    }

    const [blockedSessions] = await pool.execute(
      'SELECT COUNT(*) AS cnt FROM auth_sessions WHERE user_id IN (?, ?, ?);',
      [farmerId, disabledAdminId, inactiveRoleUserId]
    );
    assert.equal(Number(blockedSessions[0].cnt), 0);
  });

  it('4 & 5. enforces forced temp-password change directly to AUTHENTICATED (no TOTP) and ignores autofilled newPassword', async () => {
    // 1. Autofilled newPassword WITHOUT changePassword: true must not trigger change or bypass temp gate
    const autofillAttempt = await postJson(baseUrl, '/api/v1/auth/login', {
      accountType: 'ADMIN',
      mobileNumber: tempPhone,
      password: 'TempInit#123',
      newPassword: 'SneakyAutofillPassword1!',
      confirmPassword: 'SneakyAutofillPassword1!'
    });
    assert.equal(autofillAttempt.status, 200);
    assert.equal(autofillAttempt.json.data.authStatus, 'FORCE_PASSWORD_CHANGE');
    assert.equal(autofillAttempt.json.data.accessToken, undefined);

    // Confirm sneaky password did NOT take effect
    const trySneaky = await postJson(baseUrl, '/api/v1/auth/login', {
      accountType: 'ADMIN',
      mobileNumber: tempPhone,
      password: 'SneakyAutofillPassword1!'
    });
    assert.equal(trySneaky.status, 401);

    // 2. Explicit changePassword: true transitions straight to AUTHENTICATED without any MFA step
    const changed = await postJson(baseUrl, '/api/v1/auth/login', {
      accountType: 'ADMIN',
      mobileNumber: tempPhone,
      password: 'TempInit#123',
      changePassword: true,
      newPassword: 'NewStrong@Password9',
      confirmPassword: 'NewStrong@Password9'
    });
    assert.equal(changed.status, 200);
    assert.equal(changed.json.data.authStatus, 'AUTHENTICATED');
    assert.ok(changed.json.data.accessToken);
  });

  it('6, 7, 8, 9 & 17 + Stage B: verifies idempotent concurrent refresh, X-SST enforcement, encrypted grace window, genuine reuse revocation, tx atomicity, expiry & logout', async () => {
    // Stage B HTTP X-SST enforcement on /api/v1 writes + read/health bypass
    const missingSstRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Client': 'android' },
      body: JSON.stringify({ accountType: 'FARMER', mobileNumber: farmerPhone, password: 'Farmer@Pass1' })
    });
    assert.equal(missingSstRes.status, 400);

    const wrongSstRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Client': 'android', 'X-SST': 'false' },
      body: JSON.stringify({ accountType: 'FARMER', mobileNumber: farmerPhone, password: 'Farmer@Pass1' })
    });
    assert.equal(wrongSstRes.status, 400);

    const healthRootRes = await getJson(baseUrl, '/health');
    const healthV1Res = await getJson(baseUrl, '/api/v1/health');
    assert.equal(healthRootRes.status, 200);
    assert.equal(healthV1Res.status, 200);

    const loginRes = await postJson(baseUrl, '/api/v1/auth/login', {
      accountType: 'FARMER',
      mobileNumber: farmerPhone,
      password: 'Farmer@Pass1'
    });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.json.data.user.accountType, 'FARMER');
    const rt1 = loginRes.json.data.refreshToken;
    const at1 = loginRes.json.data.accessToken;

    const [s1RowBefore] = await pool.execute(
      'SELECT id, token_family_id FROM auth_sessions WHERE refresh_token_hash = ? LIMIT 1;',
      [sha256Hex(rt1)]
    );
    const s1Id = s1RowBefore[0].id;
    const familyId = s1RowBefore[0].token_family_id;

    // Concurrent simultaneous refresh with same rt1 -> both return 200 with SAME rotated pair, 1 rotation in DB
    const [c1, c2] = await Promise.all([
      postJson(baseUrl, '/api/v1/auth/refresh', { refreshToken: rt1 }),
      postJson(baseUrl, '/api/v1/auth/refresh', { refreshToken: rt1 })
    ]);
    assert.equal(c1.status, 200);
    assert.equal(c2.status, 200);
    assert.equal(c1.json.data.accessToken, c2.json.data.accessToken);
    assert.equal(c1.json.data.refreshToken, c2.json.data.refreshToken);

    const at2 = c1.json.data.accessToken;
    const rt2 = c1.json.data.refreshToken;
    assert.notEqual(rt2, rt1);
    assert.notEqual(at2, at1);

    // Exactly ONE child session created in same token_family_id
    const [familyRowsAfterRace] = await pool.execute(
      'SELECT id, rotated_from_session_id, token_family_id FROM auth_sessions WHERE token_family_id = ?;',
      [familyId]
    );
    assert.equal(familyRowsAfterRace.length, 2);
    assert.equal(
      familyRowsAfterRace.filter((r) => r.rotated_from_session_id === s1Id).length,
      1
    );

    // Verify encrypted replay envelope never holds plaintext tokens
    const [s1GraceRow] = await pool.execute(
      'SELECT grace_replay_encrypted_payload, grace_replay_count FROM auth_sessions WHERE id = ? LIMIT 1;',
      [s1Id]
    );
    assert.ok(s1GraceRow[0].grace_replay_encrypted_payload);
    assert.equal(s1GraceRow[0].grace_replay_encrypted_payload.includes(rt2), false);
    assert.equal(s1GraceRow[0].grace_replay_encrypted_payload.includes(at2), false);

    // Winner access token MUST remain valid immediately after concurrent race
    const meWinner = await getJson(baseUrl, '/api/v1/me', { Authorization: `Bearer ${at2}` });
    assert.equal(meWinner.status, 200);

    // Lost-response duplicate retry within grace window (cap=2) still returns consistent pair without extra rotation
    const lostRetry = await postJson(baseUrl, '/api/v1/auth/refresh', { refreshToken: rt1 });
    assert.equal(lostRetry.status, 200);
    assert.equal(lostRetry.json.data.accessToken, at2);
    assert.equal(lostRetry.json.data.refreshToken, rt2);

    // Winner refresh token MUST remain valid and rotate cleanly forward to rt3/at3
    const rotateForward = await postJson(baseUrl, '/api/v1/auth/refresh', { refreshToken: rt2 });
    assert.equal(rotateForward.status, 200);
    const at3 = rotateForward.json.data.accessToken;
    const rt3 = rotateForward.json.data.refreshToken;
    assert.notEqual(rt3, rt2);

    // Genuine later reuse of rt1 AFTER rt2 rotated to rt3 revokes ENTIRE family!
    const lateReuseRes = await postJson(baseUrl, '/api/v1/auth/refresh', { refreshToken: rt1 });
    assert.equal(lateReuseRes.status, 401);

    const meAfterReuse = await getJson(baseUrl, '/api/v1/me', { Authorization: `Bearer ${at3}` });
    assert.equal(meAfterReuse.status, 401);
    const rt3AfterReuse = await postJson(baseUrl, '/api/v1/auth/refresh', { refreshToken: rt3 });
    assert.equal(rt3AfterReuse.status, 401);

    // Grace-window expiry check on fresh session -> expired grace reuse revokes family!
    const loginGrace = await postJson(baseUrl, '/api/v1/auth/login', {
      accountType: 'FARMER',
      mobileNumber: farmerPhone,
      password: 'Farmer@Pass1'
    });
    const grRt1 = loginGrace.json.data.refreshToken;
    const grRot = await postJson(baseUrl, '/api/v1/auth/refresh', { refreshToken: grRt1 });
    assert.equal(grRot.status, 200);
    await pool.execute(
      `UPDATE auth_sessions SET grace_replay_expires_at_utc = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 5 SECOND) WHERE refresh_token_hash = ?;`,
      [sha256Hex(grRt1)]
    );
    const expiredGraceReuse = await postJson(baseUrl, '/api/v1/auth/refresh', { refreshToken: grRt1 });
    assert.equal(expiredGraceReuse.status, 401);
    const grMeAfter = await getJson(baseUrl, '/api/v1/me', {
      Authorization: `Bearer ${grRot.json.data.accessToken}`
    });
    assert.equal(grMeAfter.status, 401);

    // Logout revokes session & wipes grace payload
    const login2 = await postJson(baseUrl, '/api/v1/auth/login', {
      accountType: 'FARMER',
      mobileNumber: farmerPhone,
      password: 'Farmer@Pass1'
    });
    const out = await postJson(baseUrl, '/api/v1/auth/logout', {}, {
      Authorization: `Bearer ${login2.json.data.accessToken}`
    });
    assert.equal(out.status, 200);

    const meAfterLogout = await getJson(baseUrl, '/api/v1/me', {
      Authorization: `Bearer ${login2.json.data.accessToken}`
    });
    assert.equal(meAfterLogout.status, 401);
    const rtAfterLogout = await postJson(baseUrl, '/api/v1/auth/refresh', {
      refreshToken: login2.json.data.refreshToken
    });
    assert.equal(rtAfterLogout.status, 401);

    // Expired refresh token + mid-rotation rollback integrity
    const login3 = await postJson(baseUrl, '/api/v1/auth/login', {
      accountType: 'FARMER',
      mobileNumber: farmerPhone,
      password: 'Farmer@Pass1'
    });
    const txRt = login3.json.data.refreshToken;
    const txRtHash = sha256Hex(txRt);

    await assert.rejects(
      runInTransaction(async (conn) => {
        const sRow = await authModel.findSessionByRefreshHashForUpdate(conn, txRtHash);
        await authModel.createAuthSession(conn, {
          sessionId: crypto.randomUUID(),
          userId: farmerId,
          tokenFamilyId: sRow.token_family_id,
          accessTokenHash: sha256Hex('partial_at'),
          refreshTokenHash: sha256Hex('partial_rt'),
          clientType: 'android',
          accountType: 'FARMER',
          accessTtlMinutes: 10,
          refreshTtlDays: 7,
          rotatedFromSessionId: sRow.id
        });
        throw new Error('Simulated mid-rotation failure');
      }),
      /Simulated mid-rotation failure/
    );
    const [rolledBackCheck] = await pool.execute(
      'SELECT consumed_at_utc, revoked_at_utc FROM auth_sessions WHERE refresh_token_hash = ? LIMIT 1;',
      [txRtHash]
    );
    assert.equal(rolledBackCheck[0].consumed_at_utc, null);
    assert.equal(rolledBackCheck[0].revoked_at_utc, null);

    await pool.execute(
      `UPDATE auth_sessions SET refresh_expires_at_utc = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 MINUTE) WHERE refresh_token_hash = ?;`,
      [txRtHash]
    );
    const expRefresh = await postJson(baseUrl, '/api/v1/auth/refresh', {
      refreshToken: txRt
    });
    assert.equal(expRefresh.status, 401);
  });

  it('12, 13 & 14. enforces permission checks, 2-branch isolation & 2-farm isolation ignoring spoofed claims', async () => {
    const adminLogin = await postJson(baseUrl, '/api/v1/auth/login', {
      accountType: 'ADMIN',
      mobileNumber: admin1Phone,
      password: 'Admin@Pass1'
    });
    const farmerLogin = await postJson(baseUrl, '/api/v1/auth/login', {
      accountType: 'FARMER',
      mobileNumber: farmerPhone,
      password: 'Farmer@Pass1'
    });

    // Server-side sessions for BRANCH_MANAGER / SUPERVISOR scope verification
    const mgrTok = `ssta_mgr_${crypto.randomBytes(12).toString('hex')}`;
    const supTok = `ssta_sup_${crypto.randomBytes(12).toString('hex')}`;
    await authModel.createAuthSession(pool, {
      sessionId: crypto.randomUUID(),
      userId: branchMgrId,
      tokenFamilyId: crypto.randomUUID(),
      accessTokenHash: sha256Hex(mgrTok),
      refreshTokenHash: sha256Hex(`sstr_mgr_${crypto.randomBytes(12).toString('hex')}`),
      clientType: 'android',
      accessTtlMinutes: 10,
      refreshTtlDays: 7
    });
    await authModel.createAuthSession(pool, {
      sessionId: crypto.randomUUID(),
      userId: supervisorId,
      tokenFamilyId: crypto.randomUUID(),
      accessTokenHash: sha256Hex(supTok),
      refreshTokenHash: sha256Hex(`sstr_sup_${crypto.randomBytes(12).toString('hex')}`),
      clientType: 'android',
      accessTtlMinutes: 10,
      refreshTtlDays: 7
    });

    const adminTok = adminLogin.json.data.accessToken;
    const farmerTok = farmerLogin.json.data.accessToken;

    // Permission deny: non-admin & farmer lack admin permissions even when spoofing X-Role headers
    const farmerAdminDeny = await postJson(
      baseUrl,
      '/api/v1/auth/admin-visit/start',
      { pageKey: 'SECURITY_CONSOLE' },
      { Authorization: `Bearer ${farmerTok}`, 'X-Role': 'SUPER_ADMIN' }
    );
    const mgrAdminDeny = await postJson(
      baseUrl,
      '/api/v1/auth/temp-credentials',
      { targetUserId: supervisorId, role: 'SUPER_ADMIN' },
      { Authorization: `Bearer ${mgrTok}`, 'X-Role': 'SUPER_ADMIN' }
    );
    assert.equal(farmerAdminDeny.status, 403);
    assert.equal(mgrAdminDeny.status, 403);

    // Farmer assigned to farmAId can access farmAId, denied branchA & farmBId
    const farmerBranchA = await getJson(baseUrl, `/api/v1/auth/scope/branches/${branchAId}`, {
      Authorization: `Bearer ${farmerTok}`
    });
    const farmerFarmA = await getJson(baseUrl, `/api/v1/auth/scope/farms/${farmAId}`, {
      Authorization: `Bearer ${farmerTok}`
    });
    const farmerFarmB = await getJson(baseUrl, `/api/v1/auth/scope/farms/${farmBId}`, {
      Authorization: `Bearer ${farmerTok}`
    });
    assert.equal(farmerBranchA.status, 403);
    assert.equal(farmerFarmA.status, 200);
    assert.equal(farmerFarmB.status, 403);

    // Branch isolation: mgr assigned ONLY to branchAId
    const mgrBranchA = await getJson(baseUrl, `/api/v1/auth/scope/branches/${branchAId}`, {
      Authorization: `Bearer ${mgrTok}`
    });
    const mgrBranchB = await getJson(baseUrl, `/api/v1/auth/scope/branches/${branchBId}`, {
      Authorization: `Bearer ${mgrTok}`
    });
    assert.equal(mgrBranchA.status, 200);
    assert.equal(mgrBranchB.status, 403);

    // Farm isolation via branch for mgr (farmA in branchA allowed, farmB in branchB forbidden)
    const mgrFarmA = await getJson(baseUrl, `/api/v1/auth/scope/farms/${farmAId}`, {
      Authorization: `Bearer ${mgrTok}`
    });
    const mgrFarmB = await getJson(baseUrl, `/api/v1/auth/scope/farms/${farmBId}`, {
      Authorization: `Bearer ${mgrTok}`
    });
    assert.equal(mgrFarmA.status, 200);
    assert.equal(mgrFarmB.status, 403);

    // Assigned-farm isolation: supervisor assigned ONLY to farmAId (cannot access branch endpoint or farmB)
    const supBranchA = await getJson(baseUrl, `/api/v1/auth/scope/branches/${branchAId}`, {
      Authorization: `Bearer ${supTok}`
    });
    const supFarmA = await getJson(baseUrl, `/api/v1/auth/scope/farms/${farmAId}`, {
      Authorization: `Bearer ${supTok}`
    });
    const supFarmB = await getJson(baseUrl, `/api/v1/auth/scope/farms/${farmBId}`, {
      Authorization: `Bearer ${supTok}`
    });
    assert.equal(supBranchA.status, 403);
    assert.equal(supFarmA.status, 200);
    assert.equal(supFarmB.status, 403);

    // Organization admin accesses both branches & farms
    const adminFarmB = await getJson(baseUrl, `/api/v1/auth/scope/farms/${farmBId}`, {
      Authorization: `Bearer ${adminTok}`
    });
    assert.equal(adminFarmB.status, 200);
  });

  it('15, 16, 18 & 20 + Phase 4B + Stage C: validates temp credentials reveal-once, admin visit enforcement, password-only custodian admin recovery, disablement, recovery token, permanent idempotency & audit scrubbing', async () => {
    const admin1Login = await postJson(baseUrl, '/api/v1/auth/login', {
      accountType: 'ADMIN',
      mobileNumber: admin1Phone,
      password: 'Admin@Pass1'
    });
    const admin2Login = await postJson(baseUrl, '/api/v1/auth/login', {
      accountType: 'ADMIN',
      mobileNumber: admin2Phone,
      password: 'AdminTwo@Pass2'
    });
    const admin1Tok = admin1Login.json.data.accessToken;
    const admin2Tok = admin2Login.json.data.accessToken;

    // Admin-sensitive endpoints MUST reject without an active protected visit (403)
    const noVisitPlaceholderId = crypto.randomUUID();
    const noVisitCalls = await Promise.all([
      postJson(baseUrl, '/api/v1/auth/temp-credentials', { targetUserId: supervisorId }, { Authorization: `Bearer ${admin1Tok}` }),
      postJson(baseUrl, `/api/v1/auth/temp-credentials/${noVisitPlaceholderId}/reveal`, {}, { Authorization: `Bearer ${admin1Tok}` }),
      postJson(baseUrl, '/api/v1/auth/recovery-tokens', { targetUserId: supervisorId }, { Authorization: `Bearer ${admin1Tok}` }),
      postJson(baseUrl, `/api/v1/auth/users/${supervisorId}/disable`, {}, { Authorization: `Bearer ${admin1Tok}` }),
      postJson(baseUrl, '/api/v1/auth/admin-recovery/custodian', { adminUserId: admin1Id, custodianUserId: admin2Id }, { Authorization: `Bearer ${admin1Tok}` }),
      postJson(baseUrl, '/api/v1/auth/admin-recovery/cases', { targetAdminUserId: admin1Id, caseReference: `ARC-NOVISIT-${testPrefix}` }, { Authorization: `Bearer ${admin2Tok}` }),
      postJson(baseUrl, `/api/v1/auth/admin-recovery/cases/${noVisitPlaceholderId}/approve`, { currentPassword: 'AdminTwo@Pass2' }, { Authorization: `Bearer ${admin2Tok}` }),
      postJson(baseUrl, `/api/v1/auth/admin-recovery/cases/${noVisitPlaceholderId}/cancel`, { currentPassword: 'AdminTwo@Pass2' }, { Authorization: `Bearer ${admin2Tok}` })
    ]);
    for (const r of noVisitCalls) {
      assert.equal(r.status, 403);
    }

    // Start active protected admin visits for admin1 & admin2
    const v1Start = await postJson(
      baseUrl,
      '/api/v1/auth/admin-visit/start',
      { pageKey: 'SECURITY_CONSOLE' },
      { Authorization: `Bearer ${admin1Tok}` }
    );
    assert.equal(v1Start.status, 201);
    const admin1VisitId = v1Start.json.data.id;

    const v2Start = await postJson(
      baseUrl,
      '/api/v1/auth/admin-visit/start',
      { pageKey: 'SECURITY_CONSOLE' },
      { Authorization: `Bearer ${admin2Tok}` }
    );
    assert.equal(v2Start.status, 201);
    const admin2VisitId = v2Start.json.data.id;

    // Permanent idempotency storage in api_idempotency_records
    const idempKey = crypto.randomUUID();
    const tc1 = await postJson(
      baseUrl,
      '/api/v1/auth/temp-credentials',
      { targetUserId: supervisorId },
      { Authorization: `Bearer ${admin1Tok}`, 'X-Admin-Visit-Id': admin1VisitId, 'Idempotency-Key': idempKey }
    );
    const tcReplay = await postJson(
      baseUrl,
      '/api/v1/auth/temp-credentials',
      { targetUserId: supervisorId },
      { Authorization: `Bearer ${admin1Tok}`, 'X-Admin-Visit-Id': admin1VisitId, 'Idempotency-Key': idempKey }
    );
    assert.equal(tc1.status, 201);
    assert.equal(tcReplay.status, 201);
    assert.equal(tc1.json.data.credentialId, tcReplay.json.data.credentialId);

    const [permIdempRows] = await pool.execute(
      'SELECT response_status FROM api_idempotency_records WHERE idempotency_key = ?;',
      [idempKey]
    );
    assert.equal(permIdempRows.length, 1);
    assert.equal(permIdempRows[0].response_status, 201);

    // Temp credential one-time reveal then wipe
    const rev1 = await postJson(
      baseUrl,
      `/api/v1/auth/temp-credentials/${tc1.json.data.credentialId}/reveal`,
      {},
      { Authorization: `Bearer ${admin1Tok}`, 'X-Admin-Visit-Id': admin1VisitId }
    );
    assert.equal(rev1.status, 200);
    assert.ok(rev1.json.data.temporaryPassword);
    const rev2 = await postJson(
      baseUrl,
      `/api/v1/auth/temp-credentials/${tc1.json.data.credentialId}/reveal`,
      {},
      { Authorization: `Bearer ${admin1Tok}`, 'X-Admin-Visit-Id': admin1VisitId }
    );
    assert.equal(rev2.status, 403);

    // Password recovery token issue, consume & reject reuse
    const issuedRec = await postJson(
      baseUrl,
      '/api/v1/auth/recovery-tokens',
      { targetUserId: supervisorId, caseReference: `CASE-${testPrefix}` },
      { Authorization: `Bearer ${admin1Tok}`, 'X-Admin-Visit-Id': admin1VisitId }
    );
    assert.equal(issuedRec.status, 201);
    const resetTok = issuedRec.json.data.resetToken;

    const recOk = await postJson(baseUrl, '/api/v1/auth/recover', {
      token: resetTok,
      newPassword: 'Recovered@Pass2',
      confirmPassword: 'Recovered@Pass2'
    });
    assert.equal(recOk.status, 200);

    // Reuse reset token rejected (401)
    const recReuse = await postJson(baseUrl, '/api/v1/auth/recover', {
      token: resetTok,
      newPassword: 'Recovered@Pass3',
      confirmPassword: 'Recovered@Pass3'
    });
    assert.equal(recReuse.status, 401);

    // Protected Admin Visit probe active + end
    const probeActive = await getJson(baseUrl, '/api/v1/auth/admin-visit/protected-probe', {
      Authorization: `Bearer ${admin1Tok}`,
      'X-Admin-Visit-Id': admin1VisitId
    });
    assert.equal(probeActive.status, 200);

    // Dual-Custodian Admin Recovery (admin1 custodian = admin2; password-only confirmation without TOTP)
    const custAssign = await postJson(
      baseUrl,
      '/api/v1/auth/admin-recovery/custodian',
      { adminUserId: admin1Id, custodianUserId: admin2Id },
      { Authorization: `Bearer ${admin1Tok}`, 'X-Admin-Visit-Id': admin1VisitId }
    );
    assert.equal(custAssign.status, 200);

    // End admin1 visit and verify protected-probe now denies
    await postJson(baseUrl, `/api/v1/auth/admin-visit/${admin1VisitId}/end`, {}, {
      Authorization: `Bearer ${admin1Tok}`
    });
    const probeAfterEnd = await getJson(baseUrl, '/api/v1/auth/admin-visit/protected-probe', {
      Authorization: `Bearer ${admin1Tok}`,
      'X-Admin-Visit-Id': admin1VisitId
    });
    assert.equal(probeAfterEnd.status, 403);

    const caseInit = await postJson(
      baseUrl,
      '/api/v1/auth/admin-recovery/cases',
      { targetAdminUserId: admin1Id, caseReference: `ARC-${testPrefix}` },
      { Authorization: `Bearer ${admin2Tok}`, 'X-Admin-Visit-Id': admin2VisitId }
    );
    assert.equal(caseInit.status, 201);
    const caseId = caseInit.json.data.caseId;

    // Target admin CANNOT approve their own recovery (even with fresh visit)
    const v1Fresh = await postJson(
      baseUrl,
      '/api/v1/auth/admin-visit/start',
      { pageKey: 'SECURITY_CONSOLE' },
      { Authorization: `Bearer ${admin1Tok}` }
    );
    const selfApprove = await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${caseId}/approve`,
      { currentPassword: 'Admin@Pass1' },
      { Authorization: `Bearer ${admin1Tok}`, 'X-Admin-Visit-Id': v1Fresh.json.data.id }
    );
    assert.equal(selfApprove.status, 403);

    // Custodian wrong password OR target admin's password rejected cleanly without revealing password validity
    const badCustPass = await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${caseId}/approve`,
      { currentPassword: 'Admin@Pass1' },
      { Authorization: `Bearer ${admin2Tok}`, 'X-Admin-Visit-Id': admin2VisitId }
    );
    assert.equal(badCustPass.status, 401);

    // Custodian approves with fresh password verification -> password-only confirmation completes recovery without TOTP
    const custApprove = await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${caseId}/approve`,
      { currentPassword: 'AdminTwo@Pass2' },
      { Authorization: `Bearer ${admin2Tok}`, 'X-Admin-Visit-Id': admin2VisitId }
    );
    assert.equal(custApprove.status, 200);
    const approvalToken = custApprove.json.data.approvalToken;

    const rplConfirm = await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${caseId}/confirm-replacement`,
      {
        approvalToken,
        newPassword: 'AdminRecovered#Password1',
        confirmPassword: 'AdminRecovered#Password1'
      }
    );
    assert.equal(rplConfirm.status, 200);
    assert.equal(rplConfirm.json.data.sessionsRevoked, true);

    // Admin1 prior session revoked by password recovery
    const admin1OldSession = await getJson(baseUrl, '/api/v1/me', {
      Authorization: `Bearer ${admin1Tok}`
    });
    assert.equal(admin1OldSession.status, 401);

    // New password works via mobile+password login immediately with no TOTP step
    const admin1Relogin = await postJson(baseUrl, '/api/v1/auth/login', {
      accountType: 'ADMIN',
      mobileNumber: admin1Phone,
      password: 'AdminRecovered#Password1'
    });
    assert.equal(admin1Relogin.status, 200);
    assert.equal(admin1Relogin.json.data.authStatus, 'AUTHENTICATED');

    // Single-use approval rejected on second attempt
    const rplReuse = await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${caseId}/confirm-replacement`,
      {
        approvalToken,
        newPassword: 'AdminRecovered#Password2',
        confirmPassword: 'AdminRecovered#Password2'
      }
    );
    assert.equal(rplReuse.status, 409);

    // Disabling active user invalidates sessions immediately
    const supLiveTok = `ssta_sup_disable_${crypto.randomBytes(12).toString('hex')}`;
    const supLiveRt = `sstr_sup_disable_${crypto.randomBytes(12).toString('hex')}`;
    await authModel.createAuthSession(pool, {
      sessionId: crypto.randomUUID(),
      userId: supervisorId,
      tokenFamilyId: crypto.randomUUID(),
      accessTokenHash: sha256Hex(supLiveTok),
      refreshTokenHash: sha256Hex(supLiveRt),
      clientType: 'android',
      accessTtlMinutes: 10,
      refreshTtlDays: 7
    });
    const disableRes = await postJson(
      baseUrl,
      `/api/v1/auth/users/${supervisorId}/disable`,
      {},
      { Authorization: `Bearer ${admin2Tok}`, 'X-Admin-Visit-Id': admin2VisitId }
    );
    assert.equal(disableRes.status, 200);
    const meWhenDisabled = await getJson(baseUrl, '/api/v1/me', {
      Authorization: `Bearer ${supLiveTok}`
    });
    const rtWhenDisabled = await postJson(baseUrl, '/api/v1/auth/refresh', {
      refreshToken: supLiveRt
    });
    assert.equal(meWhenDisabled.status, 401);
    assert.equal(rtWhenDisabled.status, 401);

    // Audit log rows contain zero raw secrets/tokens/passwords
    const [auditRows] = await pool.execute(
      `SELECT metadata_json FROM security_audit_logs WHERE target_user_id IN (?, ?, ?) OR actor_user_id IN (?, ?, ?);`,
      [admin1Id, admin2Id, supervisorId, admin1Id, admin2Id, supervisorId]
    );
    assert.ok(auditRows.length > 0);
    const joinedAudit = auditRows.map((r) => r.metadata_json || '').join('\n');
    assert.equal(joinedAudit.includes('Recovered@Pass2'), false);
    assert.equal(joinedAudit.includes('AdminRecovered#Password1'), false);
    assert.equal(joinedAudit.includes('AdminTwo@Pass2'), false);
    assert.equal(joinedAudit.includes(resetTok), false);
    assert.equal(joinedAudit.includes(approvalToken), false);
  });

  it('Remediation B & C (1-14): validates custodian password checks, cancellation, superseding, concurrency & rollback', async () => {
    const a1Login = await postJson(baseUrl, '/api/v1/auth/login', {
      accountType: 'ADMIN',
      mobileNumber: admin1Phone,
      password: 'AdminRecovered#Password1'
    });
    const a2Login = await postJson(baseUrl, '/api/v1/auth/login', {
      accountType: 'ADMIN',
      mobileNumber: admin2Phone,
      password: 'AdminTwo@Pass2'
    });
    const a3Login = await postJson(baseUrl, '/api/v1/auth/login', {
      accountType: 'ADMIN',
      mobileNumber: admin3Phone,
      password: 'AdminThree@Pass3'
    });

    const a1Tok = a1Login.json.data.accessToken;
    const a2Tok = a2Login.json.data.accessToken;
    const a3Tok = a3Login.json.data.accessToken;

    const v1 = (await postJson(baseUrl, '/api/v1/auth/admin-visit/start', { pageKey: 'SECURITY_CONSOLE' }, { Authorization: `Bearer ${a1Tok}` })).json.data.id;
    const v2 = (await postJson(baseUrl, '/api/v1/auth/admin-visit/start', { pageKey: 'SECURITY_CONSOLE' }, { Authorization: `Bearer ${a2Tok}` })).json.data.id;
    const v3 = (await postJson(baseUrl, '/api/v1/auth/admin-visit/start', { pageKey: 'SECURITY_CONSOLE' }, { Authorization: `Bearer ${a3Tok}` })).json.data.id;

    // 1. New recovery case creation
    const c1 = await postJson(
      baseUrl,
      '/api/v1/auth/admin-recovery/cases',
      { targetAdminUserId: admin1Id, caseReference: `ARC-C1-${testPrefix}` },
      { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 }
    );
    assert.equal(c1.status, 201);
    const c1Id = c1.json.data.caseId;

    // 2 & 4. Existing PENDING_APPROVAL case superseded by new case -> old case cannot be approved
    const c2 = await postJson(
      baseUrl,
      '/api/v1/auth/admin-recovery/cases',
      { targetAdminUserId: admin1Id, caseReference: `ARC-C2-${testPrefix}` },
      { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 }
    );
    assert.equal(c2.status, 201);
    assert.equal(c2.json.data.supersededCount, 1);
    const c2Id = c2.json.data.caseId;

    const [c1Row] = await pool.execute('SELECT status, approval_token_hash FROM admin_recovery_cases WHERE id = ?;', [c1Id]);
    assert.equal(c1Row[0].status, 'CANCELLED');
    assert.equal(c1Row[0].approval_token_hash, null);

    const approveSuperseded = await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${c1Id}/approve`,
      { currentPassword: 'AdminTwo@Pass2' },
      { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 }
    );
    assert.equal(approveSuperseded.status, 409);

    // 3 & 5. Existing APPROVED case superseded by new case -> old approval token rejected on replacement
    const c2Approve = await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${c2Id}/approve`,
      { currentPassword: 'AdminTwo@Pass2' },
      { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 }
    );
    assert.equal(c2Approve.status, 200);
    const c2OldToken = c2Approve.json.data.approvalToken;

    const c3 = await postJson(
      baseUrl,
      '/api/v1/auth/admin-recovery/cases',
      { targetAdminUserId: admin1Id, caseReference: `ARC-C3-${testPrefix}` },
      { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 }
    );
    assert.equal(c3.status, 201);
    const c3Id = c3.json.data.caseId;

    const [c2SupRow] = await pool.execute('SELECT status, approval_token_hash, approval_expires_at_utc, replacement_deadline_utc FROM admin_recovery_cases WHERE id = ?;', [c2Id]);
    assert.equal(c2SupRow[0].status, 'CANCELLED');
    assert.equal(c2SupRow[0].approval_token_hash, null);
    assert.equal(c2SupRow[0].approval_expires_at_utc, null);
    assert.equal(c2SupRow[0].replacement_deadline_utc, null);

    const confirmSuperseded = await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${c2Id}/confirm-replacement`,
      { approvalToken: c2OldToken, newPassword: 'ShouldFail@Pass1', confirmPassword: 'ShouldFail@Pass1' }
    );
    assert.equal(confirmSuperseded.status, 409);

    // 6. Explicit cancellation of PENDING_APPROVAL case + unrelated admin denied + wrong password denied
    const unrelatedCancel = await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${c3Id}/cancel`,
      { currentPassword: 'AdminThree@Pass3', reason: 'Unauthorized third party attempt' },
      { Authorization: `Bearer ${a3Tok}`, 'X-Admin-Visit-Id': v3 }
    );
    assert.equal(unrelatedCancel.status, 403);

    const badPassCancel = await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${c3Id}/cancel`,
      { currentPassword: 'WrongPassword!', reason: 'Bad password' },
      { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 }
    );
    assert.equal(badPassCancel.status, 401);

    const cancelPending = await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${c3Id}/cancel`,
      { currentPassword: 'AdminTwo@Pass2', reason: 'Duplicate pending request' },
      { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 }
    );
    assert.equal(cancelPending.status, 200);
    assert.equal(cancelPending.json.data.status, 'CANCELLED');

    const alreadyCancelled = await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${c3Id}/cancel`,
      { currentPassword: 'AdminTwo@Pass2', reason: 'Second cancel' },
      { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 }
    );
    assert.equal(alreadyCancelled.status, 409);

    // 7 & 8. Explicit cancellation of APPROVED case invalidates approval credentials
    const c4 = await postJson(
      baseUrl,
      '/api/v1/auth/admin-recovery/cases',
      { targetAdminUserId: admin1Id, caseReference: `ARC-C4-${testPrefix}` },
      { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 }
    );
    const c4Id = c4.json.data.caseId;
    const c4Approve = await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${c4Id}/approve`,
      { currentPassword: 'AdminTwo@Pass2' },
      { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 }
    );
    const c4Tok = c4Approve.json.data.approvalToken;

    const cancelApproved = await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${c4Id}/cancel`,
      { currentPassword: 'AdminRecovered#Password1', reason: 'Target admin no longer needs reset' },
      { Authorization: `Bearer ${a1Tok}`, 'X-Admin-Visit-Id': v1 }
    );
    assert.equal(cancelApproved.status, 200);

    const [c4Row] = await pool.execute('SELECT status, approval_token_hash FROM admin_recovery_cases WHERE id = ?;', [c4Id]);
    assert.equal(c4Row[0].status, 'CANCELLED');
    assert.equal(c4Row[0].approval_token_hash, null);

    const confirmCancelled = await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${c4Id}/confirm-replacement`,
      { approvalToken: c4Tok, newPassword: 'ShouldFail@Pass2', confirmPassword: 'ShouldFail@Pass2' }
    );
    assert.equal(confirmCancelled.status, 409);

    // 10. Expired APPROVED case cannot be confirmed or cancelled and transitions to EXPIRED
    const c5 = await postJson(
      baseUrl,
      '/api/v1/auth/admin-recovery/cases',
      { targetAdminUserId: admin1Id, caseReference: `ARC-C5-${testPrefix}` },
      { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 }
    );
    const c5Id = c5.json.data.caseId;
    const c5Approve = await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${c5Id}/approve`,
      { currentPassword: 'AdminTwo@Pass2' },
      { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 }
    );
    const c5Tok = c5Approve.json.data.approvalToken;
    await pool.execute(
      `UPDATE admin_recovery_cases SET replacement_deadline_utc = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 5 SECOND) WHERE id = ?;`,
      [c5Id]
    );
    const confirmExpired = await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${c5Id}/confirm-replacement`,
      { approvalToken: c5Tok, newPassword: 'ExpiredAttempt@Pass1', confirmPassword: 'ExpiredAttempt@Pass1' }
    );
    assert.equal(confirmExpired.status, 401);
    const [c5Row] = await pool.execute('SELECT status, approval_token_hash FROM admin_recovery_cases WHERE id = ?;', [c5Id]);
    assert.equal(c5Row[0].status, 'EXPIRED');
    assert.equal(c5Row[0].approval_token_hash, null);

    const approveExpired = await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${c5Id}/approve`,
      { currentPassword: 'AdminTwo@Pass2' },
      { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 }
    );
    assert.equal(approveExpired.status, 409);

    // 13. Simultaneous case-creation requests cannot leave multiple active cases
    const [sim1, sim2] = await Promise.all([
      postJson(
        baseUrl,
        '/api/v1/auth/admin-recovery/cases',
        { targetAdminUserId: admin1Id, caseReference: `ARC-SIM1-${testPrefix}` },
        { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 }
      ),
      postJson(
        baseUrl,
        '/api/v1/auth/admin-recovery/cases',
        { targetAdminUserId: admin1Id, caseReference: `ARC-SIM2-${testPrefix}` },
        { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 }
      )
    ]);
    assert.equal(sim1.status, 201);
    assert.equal(sim2.status, 201);
    const [openCasesAfterRace] = await pool.execute(
      `SELECT id, status FROM admin_recovery_cases WHERE target_admin_user_id = ? AND status IN ('PENDING_APPROVAL', 'APPROVED');`,
      [admin1Id]
    );
    assert.equal(openCasesAfterRace.length, 1);
    const liveCaseId = openCasesAfterRace[0].id;

    // 14. Failed transaction during superseding + creation leaves prior case intact & no partial case created
    await assert.rejects(
      runInTransaction(async (conn) => {
        await authModel.findUserByIdForUpdate(conn, admin1Id);
        await securityWorkflowModel.supersedeOpenAdminRecoveryCases(conn, { targetAdminUserId: admin1Id });
        throw new Error('Simulated recovery tx failure');
      }),
      /Simulated recovery tx failure/
    );
    const [afterRollbackCheck] = await pool.execute(
      'SELECT id, status FROM admin_recovery_cases WHERE id = ?;',
      [liveCaseId]
    );
    assert.equal(afterRollbackCheck[0].status, 'PENDING_APPROVAL');

    // 11 & 12. Target self-approval denied (403) + concurrent approval of same case allows strictly one winner
    const v1Fresh = (await postJson(baseUrl, '/api/v1/auth/admin-visit/start', { pageKey: 'SECURITY_CONSOLE' }, { Authorization: `Bearer ${a1Tok}` })).json.data.id;
    const targetSelf = await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${liveCaseId}/approve`,
      { currentPassword: 'AdminRecovered#Password1' },
      { Authorization: `Bearer ${a1Tok}`, 'X-Admin-Visit-Id': v1Fresh }
    );
    assert.equal(targetSelf.status, 403);

    const [ca1, ca2] = await Promise.all([
      postJson(baseUrl, `/api/v1/auth/admin-recovery/cases/${liveCaseId}/approve`, { currentPassword: 'AdminTwo@Pass2' }, { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 }),
      postJson(baseUrl, `/api/v1/auth/admin-recovery/cases/${liveCaseId}/approve`, { currentPassword: 'AdminTwo@Pass2' }, { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 })
    ]);
    assert.equal([ca1, ca2].filter((r) => r.status === 200).length, 1);
    assert.equal([ca1, ca2].filter((r) => r.status === 409).length, 1);
    const winnerApproveTok = ca1.status === 200 ? ca1.json.data.approvalToken : ca2.json.data.approvalToken;

    // 9. Complete liveCaseId -> CONFIRMED -> cancel attempt MUST fail (409)
    const confirmLive = await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${liveCaseId}/confirm-replacement`,
      { approvalToken: winnerApproveTok, newPassword: 'AdminRecovered#Password1', confirmPassword: 'AdminRecovered#Password1' }
    );
    assert.equal(confirmLive.status, 200);
    const cancelConfirmed = await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${liveCaseId}/cancel`,
      { currentPassword: 'AdminTwo@Pass2', reason: 'Attempt cancel after completion' },
      { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 }
    );
    assert.equal(cancelConfirmed.status, 409);

    // Ensure no approval/cancel audit logs leaked currentPassword values
    const [secAudit] = await pool.execute(
      `SELECT metadata_json FROM security_audit_logs WHERE target_user_id IN (?, ?) OR actor_user_id IN (?, ?);`,
      [admin1Id, admin2Id, admin1Id, admin2Id]
    );
    const secAuditText = secAudit.map((r) => r.metadata_json || '').join('\n');
    assert.equal(secAuditText.includes('AdminTwo@Pass2'), false);
    assert.equal(secAuditText.includes('AdminThree@Pass3'), false);
    assert.equal(secAuditText.includes(winnerApproveTok), false);
    assert.equal(secAuditText.includes(c2OldToken), false);
  });

  it('Hardening (1-8): enforces unrelated-admin approval block, standardized lock-order races, expired cancel & cross-admin visit isolation', async () => {
    const a1Login = await postJson(baseUrl, '/api/v1/auth/login', {
      mobileNumber: admin1Phone,
      password: 'AdminRecovered#Password1',
      accountType: 'ADMIN'
    });
    const a2Login = await postJson(baseUrl, '/api/v1/auth/login', {
      mobileNumber: admin2Phone,
      password: 'AdminTwo@Pass2',
      accountType: 'ADMIN'
    });
    const a3Login = await postJson(baseUrl, '/api/v1/auth/login', {
      mobileNumber: admin3Phone,
      password: 'AdminThree@Pass3',
      accountType: 'ADMIN'
    });

    const a1Tok = a1Login.json.data.accessToken;
    const a2Tok = a2Login.json.data.accessToken;
    const a3Tok = a3Login.json.data.accessToken;

    const v1 = (await postJson(baseUrl, '/api/v1/auth/admin-visit/start', { pageKey: 'SECURITY_CONSOLE' }, { Authorization: `Bearer ${a1Tok}` })).json.data.id;
    const v2 = (await postJson(baseUrl, '/api/v1/auth/admin-visit/start', { pageKey: 'SECURITY_CONSOLE' }, { Authorization: `Bearer ${a2Tok}` })).json.data.id;
    const v3 = (await postJson(baseUrl, '/api/v1/auth/admin-visit/start', { pageKey: 'SECURITY_CONSOLE' }, { Authorization: `Bearer ${a3Tok}` })).json.data.id;

    // 8. Cross-admin protected visit theft rejected (403)
    const crossVisitAttempt = await postJson(
      baseUrl,
      '/api/v1/auth/admin-recovery/cases',
      { targetAdminUserId: admin1Id, caseReference: `ARC-XVISIT-${testPrefix}` },
      { Authorization: `Bearer ${a3Tok}`, 'X-Admin-Visit-Id': v2 }
    );
    assert.equal(crossVisitAttempt.status, 403);

    // 1. Unrelated third administrator (admin3) attempting approval -> 403, DB stays PENDING_APPROVAL with NULL token hash
    const h1 = (await postJson(
      baseUrl,
      '/api/v1/auth/admin-recovery/cases',
      { targetAdminUserId: admin1Id, caseReference: `ARC-H1-${testPrefix}` },
      { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 }
    )).json.data.caseId;

    const unrelatedApprove = await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${h1}/approve`,
      { currentPassword: 'AdminThree@Pass3' },
      { Authorization: `Bearer ${a3Tok}`, 'X-Admin-Visit-Id': v3 }
    );
    assert.equal(unrelatedApprove.status, 403);
    const [h1Db] = await pool.execute('SELECT status, approval_token_hash FROM admin_recovery_cases WHERE id = ?;', [h1]);
    assert.equal(h1Db[0].status, 'PENDING_APPROVAL');
    assert.equal(h1Db[0].approval_token_hash, null);

    // 2. Concurrent approval + cancellation on same case -> no deadlock, clean final DB CANCELLED with NULL token hash
    const [acApprove, acCancel] = await Promise.all([
      postJson(
        baseUrl,
        `/api/v1/auth/admin-recovery/cases/${h1}/approve`,
        { currentPassword: 'AdminTwo@Pass2' },
        { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 }
      ),
      postJson(
        baseUrl,
        `/api/v1/auth/admin-recovery/cases/${h1}/cancel`,
        { currentPassword: 'AdminRecovered#Password1', reason: 'Concurrent cancel race' },
        { Authorization: `Bearer ${a1Tok}`, 'X-Admin-Visit-Id': v1 }
      )
    ]);
    assert.equal(acCancel.status, 200);
    assert.ok([200, 409].includes(acApprove.status));
    assert.notEqual(acApprove.json.message, 'Concurrent transaction conflict. Please review latest state and retry.');
    const [h1AfterAc] = await pool.execute('SELECT status, approval_token_hash FROM admin_recovery_cases WHERE id = ?;', [h1]);
    assert.equal(h1AfterAc[0].status, 'CANCELLED');
    assert.equal(h1AfterAc[0].approval_token_hash, null);
    if (acApprove.status === 200) {
      const rejectAfterAc = await postJson(
        baseUrl,
        `/api/v1/auth/admin-recovery/cases/${h1}/confirm-replacement`,
        { approvalToken: acApprove.json.data.approvalToken, newPassword: 'ShouldFailRace@Pass1', confirmPassword: 'ShouldFailRace@Pass1' }
      );
      assert.equal(rejectAfterAc.status, 409);
    }

    // 3 & 6. Concurrent confirmation + new recovery initiation -> standardized lock order serializes with zero deadlocks
    const h2 = (await postJson(
      baseUrl,
      '/api/v1/auth/admin-recovery/cases',
      { targetAdminUserId: admin1Id, caseReference: `ARC-H2-${testPrefix}` },
      { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 }
    )).json.data.caseId;
    const h2Tok = (await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${h2}/approve`,
      { currentPassword: 'AdminTwo@Pass2' },
      { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 }
    )).json.data.approvalToken;

    const [ciConfirm, ciInit] = await Promise.all([
      postJson(
        baseUrl,
        `/api/v1/auth/admin-recovery/cases/${h2}/confirm-replacement`,
        { approvalToken: h2Tok, newPassword: 'RaceConfirm@Pass1', confirmPassword: 'RaceConfirm@Pass1' }
      ),
      postJson(
        baseUrl,
        '/api/v1/auth/admin-recovery/cases',
        { targetAdminUserId: admin1Id, caseReference: `ARC-H3-${testPrefix}` },
        { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 }
      )
    ]);
    assert.equal(ciInit.status, 201);
    assert.ok([200, 409].includes(ciConfirm.status));
    assert.notEqual(ciConfirm.json.message, 'Concurrent transaction conflict. Please review latest state and retry.');
    const [h2Db] = await pool.execute('SELECT status, approval_token_hash FROM admin_recovery_cases WHERE id = ?;', [h2]);
    assert.equal(h2Db[0].status, ciConfirm.status === 200 ? 'CONFIRMED' : 'CANCELLED');
    assert.equal(h2Db[0].approval_token_hash, null);
    const [openAfterCi] = await pool.execute(
      `SELECT id, status FROM admin_recovery_cases WHERE target_admin_user_id = ? AND status IN ('PENDING_APPROVAL', 'APPROVED');`,
      [admin1Id]
    );
    assert.equal(openAfterCi.length, 1);
    assert.equal(openAfterCi[0].id, ciInit.json.data.caseId);

    // Refresh a1Tok cleanly for next step (using whichever password won the race)
    const a1CurrPass = ciConfirm.status === 200 ? 'RaceConfirm@Pass1' : 'AdminRecovered#Password1';
    const a1Fresh = await postJson(baseUrl, '/api/v1/auth/login', {
      mobileNumber: admin1Phone,
      password: a1CurrPass,
      accountType: 'ADMIN'
    });
    const a1Tok2 = a1Fresh.json.data.accessToken;
    const v1Fresh2 = (await postJson(baseUrl, '/api/v1/auth/admin-visit/start', { pageKey: 'SECURITY_CONSOLE' }, { Authorization: `Bearer ${a1Tok2}` })).json.data.id;

    // 4a & 6. Concurrent confirmation + custodian cancellation -> strictly 1 succeeds (200), 1 conflicts (409), 0 deadlocks
    const h3Id = ciInit.json.data.caseId;
    const h3Tok = (await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${h3Id}/approve`,
      { currentPassword: 'AdminTwo@Pass2' },
      { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 }
    )).json.data.approvalToken;

    const [ccConfirm, ccCancel] = await Promise.all([
      postJson(
        baseUrl,
        `/api/v1/auth/admin-recovery/cases/${h3Id}/confirm-replacement`,
        { approvalToken: h3Tok, newPassword: 'RaceCancelConfirm@Pass1', confirmPassword: 'RaceCancelConfirm@Pass1' }
      ),
      postJson(
        baseUrl,
        `/api/v1/auth/admin-recovery/cases/${h3Id}/cancel`,
        { currentPassword: 'AdminTwo@Pass2', reason: 'Concurrent custodian confirm vs cancel' },
        { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 }
      )
    ]);
    assert.equal([ccConfirm, ccCancel].filter((r) => r.status === 200).length, 1);
    assert.equal([ccConfirm, ccCancel].filter((r) => r.status === 409).length, 1);
    assert.notEqual(ccConfirm.json.message, 'Concurrent transaction conflict. Please review latest state and retry.');
    assert.notEqual(ccCancel.json.message, 'Concurrent transaction conflict. Please review latest state and retry.');

    const [h3Db] = await pool.execute('SELECT status, approval_token_hash FROM admin_recovery_cases WHERE id = ?;', [h3Id]);
    assert.equal(h3Db[0].status, ccConfirm.status === 200 ? 'CONFIRMED' : 'CANCELLED');
    assert.equal(h3Db[0].approval_token_hash, null);

    // 4b. Concurrent confirmation + target-admin cancellation -> strictly 1 succeeds, no deadlock
    const a1PostCcPass = ccConfirm.status === 200 ? 'RaceCancelConfirm@Pass1' : a1CurrPass;
    const a1PostCcLogin = await postJson(baseUrl, '/api/v1/auth/login', {
      mobileNumber: admin1Phone,
      password: a1PostCcPass,
      accountType: 'ADMIN'
    });
    const a1Tok3 = a1PostCcLogin.json.data.accessToken;
    const v1Fresh3 = (await postJson(baseUrl, '/api/v1/auth/admin-visit/start', { pageKey: 'SECURITY_CONSOLE' }, { Authorization: `Bearer ${a1Tok3}` })).json.data.id;

    const h3bId = (await postJson(
      baseUrl,
      '/api/v1/auth/admin-recovery/cases',
      { targetAdminUserId: admin1Id, caseReference: `ARC-H3B-${testPrefix}` },
      { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 }
    )).json.data.caseId;
    const h3bTok = (await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${h3bId}/approve`,
      { currentPassword: 'AdminTwo@Pass2' },
      { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 }
    )).json.data.approvalToken;

    const [ccTargetConfirm, ccTargetCancel] = await Promise.all([
      postJson(
        baseUrl,
        `/api/v1/auth/admin-recovery/cases/${h3bId}/confirm-replacement`,
        { approvalToken: h3bTok, newPassword: 'RaceTargetConfirm@Pass1', confirmPassword: 'RaceTargetConfirm@Pass1' }
      ),
      postJson(
        baseUrl,
        `/api/v1/auth/admin-recovery/cases/${h3bId}/cancel`,
        { currentPassword: a1PostCcPass, reason: 'Concurrent target confirm vs cancel' },
        { Authorization: `Bearer ${a1Tok3}`, 'X-Admin-Visit-Id': v1Fresh3 }
      )
    ]);
    assert.equal([ccTargetConfirm, ccTargetCancel].filter((r) => r.status === 200).length, 1);
    assert.ok(
      (ccTargetConfirm.status === 200 && ccTargetCancel.status === 401) ||
      (ccTargetCancel.status === 200 && ccTargetConfirm.status === 409)
    );
    assert.notEqual(ccTargetConfirm.json.message, 'Concurrent transaction conflict. Please review latest state and retry.');
    const [h3bDb] = await pool.execute('SELECT status, approval_token_hash FROM admin_recovery_cases WHERE id = ?;', [h3bId]);
    assert.equal(h3bDb[0].status, ccTargetConfirm.status === 200 ? 'CONFIRMED' : 'CANCELLED');
    assert.equal(h3bDb[0].approval_token_hash, null);

    // 5. Expired APPROVED recovery cancellation -> 409, transitions atomically to EXPIRED with NULL token hash
    const h4Id = (await postJson(
      baseUrl,
      '/api/v1/auth/admin-recovery/cases',
      { targetAdminUserId: admin1Id, caseReference: `ARC-H4-${testPrefix}` },
      { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 }
    )).json.data.caseId;
    const h4Tok = (await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${h4Id}/approve`,
      { currentPassword: 'AdminTwo@Pass2' },
      { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 }
    )).json.data.approvalToken;
    await pool.execute(
      `UPDATE admin_recovery_cases SET approval_expires_at_utc = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 5 SECOND), replacement_deadline_utc = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 5 SECOND) WHERE id = ?;`,
      [h4Id]
    );
    const cancelExpired = await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${h4Id}/cancel`,
      { currentPassword: 'AdminTwo@Pass2', reason: 'Attempt cancel after expiry' },
      { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 }
    );
    assert.equal(cancelExpired.status, 409);
    const [h4Db] = await pool.execute('SELECT status, approval_token_hash FROM admin_recovery_cases WHERE id = ?;', [h4Id]);
    assert.equal(h4Db[0].status, 'EXPIRED');
    assert.equal(h4Db[0].approval_token_hash, null);
    const confirmAfterExpiredCancel = await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${h4Id}/confirm-replacement`,
      { approvalToken: h4Tok, newPassword: 'FailExpired@Pass1', confirmPassword: 'FailExpired@Pass1' }
    );
    assert.equal(confirmAfterExpiredCancel.status, 401);

    // Restore admin1 password deterministically via final approved recovery for Stage A regressions test
    const hFinalId = (await postJson(
      baseUrl,
      '/api/v1/auth/admin-recovery/cases',
      { targetAdminUserId: admin1Id, caseReference: `ARC-HFIN-${testPrefix}` },
      { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 }
    )).json.data.caseId;
    const hFinalTok = (await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${hFinalId}/approve`,
      { currentPassword: 'AdminTwo@Pass2' },
      { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2 }
    )).json.data.approvalToken;
    const hFinalConfirm = await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${hFinalId}/confirm-replacement`,
      { approvalToken: hFinalTok, newPassword: 'AdminRecovered#Password1', confirmPassword: 'AdminRecovered#Password1' }
    );
    assert.equal(hFinalConfirm.status, 200);

    // 7. Verify all terminal case tokens are NULL in DB and rejected on confirm-replacement
    const [terminalRows] = await pool.execute(
      `SELECT id, status, approval_token_hash FROM admin_recovery_cases WHERE id IN (?, ?, ?, ?, ?);`,
      [h1, h2, h3Id, h4Id, hFinalId]
    );
    for (const tr of terminalRows) {
      assert.equal(tr.approval_token_hash, null, `Expected NULL token hash for terminal case ${tr.id}`);
    }
    const replayFinal = await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${hFinalId}/confirm-replacement`,
      { approvalToken: hFinalTok, newPassword: 'ReplayAttempt@Pass1', confirmPassword: 'ReplayAttempt@Pass1' }
    );
    assert.equal(replayFinal.status, 409);
  });

  it('Remediation D (1-7): validates strict bootstrap mobile provisioning, conflict checks & idempotent repeat runs', async () => {
    const savedEnv = {
      phone: process.env.SST_BOOTSTRAP_ADMIN_PHONE,
      user: process.env.SST_BOOTSTRAP_ADMIN_USERNAME,
      pass: process.env.SST_BOOTSTRAP_ADMIN_PASSWORD
    };
    const cleanupUsernames = [];
    const bsSeed = String(Date.now()).slice(-7);
    const bsPhoneValid = `8${bsSeed}11`;
    const bsPhoneExistingNull = `8${bsSeed}12`;
    const bsPhonePopulated = `8${bsSeed}13`;
    const bsPhonePopulatedNew = `8${bsSeed}14`;

    try {
      // 1. Missing bootstrap configuration skips admin creation cleanly
      delete process.env.SST_BOOTSTRAP_ADMIN_PHONE;
      delete process.env.SST_BOOTSTRAP_ADMIN_USERNAME;
      delete process.env.SST_BOOTSTRAP_ADMIN_PASSWORD;
      const missingRes = await seedBaselineRbac(pool);
      assert.equal(missingRes.rolesSeeded, 5);

      // 2. Invalid configured phone fails fast without partial inserts
      process.env.SST_BOOTSTRAP_ADMIN_PHONE = '12345';
      process.env.SST_BOOTSTRAP_ADMIN_USERNAME = `${testPrefix}_bs_bad`;
      process.env.SST_BOOTSTRAP_ADMIN_PASSWORD = 'Bootstrap@Pass1';
      await assert.rejects(() => seedBaselineRbac(pool), /Invalid SST_BOOTSTRAP_ADMIN_PHONE/i);
      const [badCheck] = await pool.execute('SELECT id FROM users WHERE username = ?;', [`${testPrefix}_bs_bad`]);
      assert.equal(badCheck.length, 0);

      // 3. Valid bootstrap phone creates SUPER_ADMIN with normalized phone & supports repeat idempotent execution
      const bsUser1 = `${testPrefix}_bs_ok`;
      cleanupUsernames.push(bsUser1);
      process.env.SST_BOOTSTRAP_ADMIN_PHONE = `+91 ${bsPhoneValid.slice(0, 5)} ${bsPhoneValid.slice(5)}`;
      process.env.SST_BOOTSTRAP_ADMIN_USERNAME = bsUser1;
      process.env.SST_BOOTSTRAP_ADMIN_PASSWORD = 'Bootstrap@Pass1';
      await seedBaselineRbac(pool);
      await seedBaselineRbac(pool); // Repeat run must not duplicate or fail

      const [okRows] = await pool.execute(
        'SELECT id, phone, must_change_password FROM users WHERE username = ?;',
        [bsUser1]
      );
      assert.equal(okRows.length, 1);
      assert.equal(okRows[0].phone, bsPhoneValid);
      assert.equal(okRows[0].must_change_password, 1);

      // 4. Duplicate phone fails fast when phone already belongs to another user
      const bsDup = `${testPrefix}_bs_dup`;
      cleanupUsernames.push(bsDup);
      process.env.SST_BOOTSTRAP_ADMIN_PHONE = bsPhoneValid;
      process.env.SST_BOOTSTRAP_ADMIN_USERNAME = bsDup;
      process.env.SST_BOOTSTRAP_ADMIN_PASSWORD = 'Bootstrap@Pass1';
      await assert.rejects(() => seedBaselineRbac(pool), /already assigned/i);

      // 5. Existing administrator with NULL phone is provisioned safely when matched unambiguously
      const [superRoleRows] = await pool.execute(`SELECT id FROM roles WHERE code = 'SUPER_ADMIN' LIMIT 1;`);
      const nullAdminId = crypto.randomUUID();
      const nullAdminUser = `${testPrefix}_bs_null_admin`;
      cleanupUsernames.push(nullAdminUser);
      await pool.execute(
        `INSERT INTO users (id, username, full_name, phone, password_hash, role_id, status)
         VALUES (?, ?, 'Legacy Null Phone Admin', NULL, ?, ?, 'ACTIVE');`,
        [nullAdminId, nullAdminUser, await hashPassword('LegacyNull@Pass1'), superRoleRows[0].id]
      );
      delete process.env.SST_BOOTSTRAP_ADMIN_PASSWORD;
      process.env.SST_BOOTSTRAP_ADMIN_USERNAME = nullAdminUser;
      process.env.SST_BOOTSTRAP_ADMIN_PHONE = bsPhoneExistingNull;
      await seedBaselineRbac(pool);

      const [provisionedRows] = await pool.execute('SELECT phone FROM users WHERE id = ?;', [nullAdminId]);
      assert.equal(provisionedRows[0].phone, bsPhoneExistingNull);

      // 6. Existing administrator with populated phone refuses overwrite to a different number
      const popAdminId = crypto.randomUUID();
      const popAdminUser = `${testPrefix}_bs_pop_admin`;
      cleanupUsernames.push(popAdminUser);
      await pool.execute(
        `INSERT INTO users (id, username, full_name, phone, password_hash, role_id, status)
         VALUES (?, ?, 'Populated Admin', ?, ?, ?, 'ACTIVE');`,
        [popAdminId, popAdminUser, bsPhonePopulated, await hashPassword('Pop@Pass1'), superRoleRows[0].id]
      );
      process.env.SST_BOOTSTRAP_ADMIN_USERNAME = popAdminUser;
      process.env.SST_BOOTSTRAP_ADMIN_PHONE = bsPhonePopulatedNew;
      await assert.rejects(() => seedBaselineRbac(pool), /refusing to overwrite/i);

      const [popStillIntact] = await pool.execute('SELECT phone FROM users WHERE id = ?;', [popAdminId]);
      assert.equal(popStillIntact[0].phone, bsPhonePopulated);
    } finally {
      if (savedEnv.phone === undefined) delete process.env.SST_BOOTSTRAP_ADMIN_PHONE;
      else process.env.SST_BOOTSTRAP_ADMIN_PHONE = savedEnv.phone;
      if (savedEnv.user === undefined) delete process.env.SST_BOOTSTRAP_ADMIN_USERNAME;
      else process.env.SST_BOOTSTRAP_ADMIN_USERNAME = savedEnv.user;
      if (savedEnv.pass === undefined) delete process.env.SST_BOOTSTRAP_ADMIN_PASSWORD;
      else process.env.SST_BOOTSTRAP_ADMIN_PASSWORD = savedEnv.pass;

      for (const uname of cleanupUsernames) {
        await pool.execute('DELETE FROM users WHERE username = ?;', [uname]);
      }
    }
  });

  it('Transaction Integrity: proves single-connection atomic temp-credential issuance, rollback on failures, replay & payload conflict', async () => {
    const idempTargetId = crypto.randomUUID();
    const idempTargetPhone = `7${phoneSeed}21`;
    const initialTargetPassHash = await hashPassword('IdempTarget@1');
    const [supRoleRows] = await pool.execute(`SELECT id FROM roles WHERE code = 'SUPERVISOR' LIMIT 1;`);

    await pool.execute(
      `INSERT INTO users (id, username, full_name, phone, password_hash, role_id, primary_branch_id, status, must_change_password)
       VALUES (?, ?, 'Idemp Target Supervisor', ?, ?, ?, ?, 'ACTIVE', 0);`,
      [idempTargetId, `${testPrefix}_idemp_target`, idempTargetPhone, initialTargetPassHash, supRoleRows[0].id, branchAId]
    );

    try {
      const a1Login = await postJson(baseUrl, '/api/v1/auth/login', {
        mobileNumber: admin1Phone,
        password: 'AdminRecovered#Password1',
        accountType: 'ADMIN'
      });
      const a1Tok = a1Login.json.data.accessToken;
      const v1 = (await postJson(baseUrl, '/api/v1/auth/admin-visit/start', { pageKey: 'SECURITY_CONSOLE' }, { Authorization: `Bearer ${a1Tok}` })).json.data.id;
      // 1 & 6. Single-connection / zero-nested-tx proof + atomic commit of credential & idempotency record
      const keyOk = crypto.randomUUID();
      const origGetConnection = pool.getConnection.bind(pool);
      let explicitGetConnCount = 0;
      let beginTxCount = 0;
      let commitCount = 0;
      let rollbackCount = 0;

      pool.getConnection = async () => {
        explicitGetConnCount += 1;
        const conn = await origGetConnection();
        const origBegin = conn.beginTransaction.bind(conn);
        const origCommit = conn.commit.bind(conn);
        const origRollback = conn.rollback.bind(conn);
        conn.beginTransaction = async (...args) => {
          beginTxCount += 1;
          return origBegin(...args);
        };
        conn.commit = async (...args) => {
          commitCount += 1;
          return origCommit(...args);
        };
        conn.rollback = async (...args) => {
          rollbackCount += 1;
          return origRollback(...args);
        };
        return conn;
      };

      let tcOk;
      try {
        tcOk = await postJson(
          baseUrl,
          '/api/v1/auth/temp-credentials',
          { targetUserId: idempTargetId },
          { Authorization: `Bearer ${a1Tok}`, 'X-Admin-Visit-Id': v1, 'Idempotency-Key': keyOk }
        );
      } finally {
        pool.getConnection = origGetConnection;
      }

      assert.equal(tcOk.status, 201);
      assert.equal(explicitGetConnCount, 1);
      assert.equal(beginTxCount, 1);
      assert.equal(commitCount, 1);
      assert.equal(rollbackCount, 0);

      const [credRowsAfterOk] = await pool.execute(
        'SELECT id FROM temporary_credentials WHERE target_user_id = ?;',
        [idempTargetId]
      );
      const [userAfterOk] = await pool.execute(
        'SELECT must_change_password FROM users WHERE id = ?;',
        [idempTargetId]
      );
      const [idempRowAfterOk] = await pool.execute(
        'SELECT response_status FROM api_idempotency_records WHERE idempotency_key = ?;',
        [keyOk]
      );
      assert.equal(credRowsAfterOk.length, 1);
      assert.equal(credRowsAfterOk[0].id, tcOk.json.data.credentialId);
      assert.equal(userAfterOk[0].must_change_password, 1);
      assert.equal(idempRowAfterOk.length, 1);
      assert.equal(idempRowAfterOk[0].response_status, 201);

      // 4. Repeating same request with same key returns same credential without creating a second credential
      const tcReplay = await postJson(
        baseUrl,
        '/api/v1/auth/temp-credentials',
        { targetUserId: idempTargetId },
        { Authorization: `Bearer ${a1Tok}`, 'X-Admin-Visit-Id': v1, 'Idempotency-Key': keyOk }
      );
      assert.equal(tcReplay.status, 201);
      assert.equal(tcReplay.json.data.credentialId, tcOk.json.data.credentialId);
      const [credCountAfterReplay] = await pool.execute(
        'SELECT COUNT(*) AS cnt FROM temporary_credentials WHERE target_user_id = ?;',
        [idempTargetId]
      );
      assert.equal(Number(credCountAfterReplay[0].cnt), 1);

      // 5. Reusing same key with different payload returns HTTP 422 and creates no credential
      const [supCredBefore] = await pool.execute(
        'SELECT COUNT(*) AS cnt FROM temporary_credentials WHERE target_user_id = ?;',
        [supervisorId]
      );
      const tcMismatch = await postJson(
        baseUrl,
        '/api/v1/auth/temp-credentials',
        { targetUserId: supervisorId },
        { Authorization: `Bearer ${a1Tok}`, 'X-Admin-Visit-Id': v1, 'Idempotency-Key': keyOk }
      );
      assert.equal(tcMismatch.status, 422);
      const [supCredAfter] = await pool.execute(
        'SELECT COUNT(*) AS cnt FROM temporary_credentials WHERE target_user_id = ?;',
        [supervisorId]
      );
      assert.equal(Number(supCredAfter[0].cnt), Number(supCredBefore[0].cnt));

      // 2a. Credential validation/lookup failure rolls back idempotency row too (404 on unknown targetUserId)
      const keyMissingTarget = crypto.randomUUID();
      const tcMissing = await postJson(
        baseUrl,
        '/api/v1/auth/temp-credentials',
        { targetUserId: crypto.randomUUID() },
        { Authorization: `Bearer ${a1Tok}`, 'X-Admin-Visit-Id': v1, 'Idempotency-Key': keyMissingTarget }
      );
      assert.equal(tcMissing.status, 404);
      const [missingIdempRows] = await pool.execute(
        'SELECT COUNT(*) AS cnt FROM api_idempotency_records WHERE idempotency_key = ?;',
        [keyMissingTarget]
      );
      assert.equal(Number(missingIdempRows[0].cnt), 0);

      // Reset target user cleanly with known hash, must_change_password = 0 & an active session
      await pool.execute(
        'UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?;',
        [initialTargetPassHash, idempTargetId]
      );
      const activeSessId = crypto.randomUUID();
      await authModel.createAuthSession(pool, {
        sessionId: activeSessId,
        userId: idempTargetId,
        tokenFamilyId: crypto.randomUUID(),
        accessTokenHash: sha256Hex(`ssta_idemp_stay_${activeSessId}`),
        refreshTokenHash: sha256Hex(`sstr_idemp_stay_${activeSessId}`),
        clientType: 'android',
        accessTtlMinutes: 10,
        refreshTtlDays: 7
      });

      const [beforeFailUser] = await pool.execute(
        'SELECT password_hash, must_change_password, version FROM users WHERE id = ?;',
        [idempTargetId]
      );
      const [beforeFailCreds] = await pool.execute(
        'SELECT COUNT(*) AS cnt FROM temporary_credentials WHERE target_user_id = ?;',
        [idempTargetId]
      );
      const [beforeFailAudits] = await pool.execute(
        `SELECT COUNT(*) AS cnt FROM security_audit_logs WHERE target_user_id = ? AND event_type = 'TEMP_CREDENTIAL_ISSUED';`,
        [idempTargetId]
      );

      // 2b. Mid-credential failure inside executeWithIdempotency rolls back ALL credential & idempotency mutations
      const keyMidFail = crypto.randomUUID();
      await assert.rejects(
        executeWithIdempotency(
          pool,
          {
            userId: admin1Id,
            idempotencyKey: keyMidFail,
            httpMethod: 'POST',
            requestPath: '/api/v1/auth/temp-credentials',
            body: { targetUserId: idempTargetId }
          },
          async (txConn) => {
            await authService.issueTemporaryCredential({
              actorUserId: admin1Id,
              targetUserId: idempTargetId,
              connection: txConn
            });
            throw new Error('Simulated mid-credential issuance failure');
          }
        ),
        /Simulated mid-credential issuance failure/
      );

      // 3. Simulated idempotency response-persistence failure over HTTP ALSO rolls back credential, user, session & audit mutations!
      const keyPersistFail = crypto.randomUUID();
      const origGetConnPersist = pool.getConnection.bind(pool);
      let persistRollbackObserved = false;
      pool.getConnection = async () => {
        const conn = await origGetConnPersist();
        const origExecute = conn.execute.bind(conn);
        const origRollback = conn.rollback.bind(conn);
        conn.execute = async (sql, params) => {
          if (String(sql).includes('UPDATE') && String(sql).includes('api_idempotency_records')) {
            throw new Error('Simulated idempotency response persistence failure');
          }
          return origExecute(sql, params);
        };
        conn.rollback = async (...args) => {
          persistRollbackObserved = true;
          return origRollback(...args);
        };
        return conn;
      };

      let tcPersistFail;
      try {
        tcPersistFail = await postJson(
          baseUrl,
          '/api/v1/auth/temp-credentials',
          { targetUserId: idempTargetId },
          { Authorization: `Bearer ${a1Tok}`, 'X-Admin-Visit-Id': v1, 'Idempotency-Key': keyPersistFail }
        );
      } finally {
        pool.getConnection = origGetConnPersist;
      }

      assert.equal(tcPersistFail.status, 500);
      assert.equal(persistRollbackObserved, true);

      const [afterFailUser] = await pool.execute(
        'SELECT password_hash, must_change_password, version FROM users WHERE id = ?;',
        [idempTargetId]
      );
      const [afterFailCreds] = await pool.execute(
        'SELECT COUNT(*) AS cnt FROM temporary_credentials WHERE target_user_id = ?;',
        [idempTargetId]
      );
      const [afterFailSess] = await pool.execute(
        'SELECT revoked_at_utc FROM auth_sessions WHERE id = ?;',
        [activeSessId]
      );
      const [afterFailAudits] = await pool.execute(
        `SELECT COUNT(*) AS cnt FROM security_audit_logs WHERE target_user_id = ? AND event_type = 'TEMP_CREDENTIAL_ISSUED';`,
        [idempTargetId]
      );
      const [afterFailIdemp] = await pool.execute(
        'SELECT COUNT(*) AS cnt FROM api_idempotency_records WHERE idempotency_key IN (?, ?);',
        [keyMidFail, keyPersistFail]
      );

      assert.equal(afterFailUser[0].password_hash, beforeFailUser[0].password_hash);
      assert.equal(afterFailUser[0].must_change_password, 0);
      assert.equal(afterFailUser[0].version, beforeFailUser[0].version);
      assert.equal(Number(afterFailCreds[0].cnt), Number(beforeFailCreds[0].cnt));
      assert.equal(afterFailSess[0].revoked_at_utc, null);
      assert.equal(Number(afterFailAudits[0].cnt), Number(beforeFailAudits[0].cnt));
      assert.equal(Number(afterFailIdemp[0].cnt), 0);

      // Standalone invocation without explicit connection still manages its own transaction
      const standaloneRes = await authService.issueTemporaryCredential({
        actorUserId: admin1Id,
        targetUserId: idempTargetId
      });
      assert.ok(standaloneRes.credentialId);
      const [afterStandalone] = await pool.execute(
        'SELECT id FROM temporary_credentials WHERE id = ?;',
        [standaloneRes.credentialId]
      );
      assert.equal(afterStandalone.length, 1);
    } finally {
      await pool.execute('DELETE FROM security_audit_logs WHERE actor_user_id = ? OR target_user_id = ?;', [idempTargetId, idempTargetId]);
      await pool.execute('DELETE FROM temporary_credentials WHERE target_user_id = ?;', [idempTargetId]);
      await pool.execute('DELETE FROM users WHERE id = ?;', [idempTargetId]);
    }
  });

  it('Phase 5 Stage A (1-15): verifies role-aware Admin/Farmer login, Admin Farmer provisioning, unassigned block & role-locked refresh', async () => {
    const adminLogin = await postJson(baseUrl, '/api/v1/auth/login', {
      mobileNumber: admin1Phone,
      password: 'AdminRecovered#Password1',
      accountType: 'ADMIN'
    });
    assert.equal(adminLogin.status, 200);
    assert.equal(adminLogin.json.data.user.accountType, 'ADMIN');
    const adminToken = adminLogin.json.data.accessToken;

    // Cross-type login rejects cleanly with identical 401 parity
    const crossAdminAsFarmer = await postJson(baseUrl, '/api/v1/auth/login', {
      mobileNumber: admin1Phone,
      password: 'AdminRecovered#Password1',
      accountType: 'FARMER'
    });
    assert.equal(crossAdminAsFarmer.status, 401);
    assert.equal(crossAdminAsFarmer.json.message, 'Invalid mobile number or password.');

    const crossFarmerAsAdmin = await postJson(baseUrl, '/api/v1/auth/login', {
      mobileNumber: farmerPhone,
      password: 'Farmer@Pass1',
      accountType: 'ADMIN'
    });
    assert.equal(crossFarmerAsAdmin.status, 401);
    assert.equal(crossFarmerAsAdmin.json.message, 'Invalid mobile number or password.');

    // Invalid accountType rejected with 422
    const invalidTypeRes = await postJson(baseUrl, '/api/v1/auth/login', {
      mobileNumber: admin1Phone,
      password: 'AdminRecovered#Password1',
      accountType: 'STAFF'
    });
    assert.equal(invalidTypeRes.status, 422);

    // Existing FARMER logs in when accountType === 'FARMER' and cannot access /admin/farmers*
    const existingFarmerLogin = await postJson(baseUrl, '/api/v1/auth/login', {
      mobileNumber: farmerPhone,
      password: 'Farmer@Pass1',
      accountType: 'FARMER'
    });
    assert.equal(existingFarmerLogin.status, 200);
    assert.equal(existingFarmerLogin.json.data.user.accountType, 'FARMER');
    const existingFarmerTok = existingFarmerLogin.json.data.accessToken;

    const unauthOpts = await getJson(baseUrl, '/api/v1/admin/farmers/options');
    assert.equal(unauthOpts.status, 401);

    const farmerForbiddenOpts = await getJson(baseUrl, '/api/v1/admin/farmers/options', {
      Authorization: `Bearer ${existingFarmerTok}`
    });
    assert.equal(farmerForbiddenOpts.status, 403);

    const farmerForbiddenCreate = await postJson(
      baseUrl,
      '/api/v1/admin/farmers',
      { fullName: 'Nope Farmer', mobileNumber: `9${phoneSeed}91`, password: 'FarmerNew@Password1', branchId: branchAId, farmId: farmAId },
      { Authorization: `Bearer ${existingFarmerTok}` }
    );
    assert.equal(farmerForbiddenCreate.status, 403);

    // Admin fetches options and enforces X-SST + validation on POST /admin/farmers
    const optsRes = await getJson(baseUrl, '/api/v1/admin/farmers/options', {
      Authorization: `Bearer ${adminToken}`
    });
    assert.equal(optsRes.status, 200);
    assert.ok(optsRes.json.data.branches.some((b) => b.id === branchAId));
    assert.ok(optsRes.json.data.farms.some((f) => f.id === farmAId && f.branchId === branchAId));

    const newFarmerPhone = `8${phoneSeed}33`;
    const missingSstCreate = await fetch(`${baseUrl}/api/v1/admin/farmers`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`
      },
      body: JSON.stringify({
        fullName: 'No Header Farmer',
        mobileNumber: newFarmerPhone,
        password: 'CreatedFarmer@1',
        branchId: branchAId,
        farmId: farmAId
      })
    });
    assert.equal(missingSstCreate.status, 400);

    const mismatchedFarmRes = await postJson(
      baseUrl,
      '/api/v1/admin/farmers',
      {
        fullName: 'Mismatch Farm Farmer',
        mobileNumber: newFarmerPhone,
        password: 'CreatedFarmer@1',
        branchId: branchAId,
        farmId: farmBId
      },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.equal(mismatchedFarmRes.status, 422);

    let createdFarmerId = null;
    try {
      const createdRes = await postJson(
        baseUrl,
        '/api/v1/admin/farmers',
        {
          fullName: 'Dharapuram Stage A Farmer',
          mobileNumber: `+91 ${newFarmerPhone}`,
          password: 'CreatedFarmer@1',
          branchId: branchAId,
          farmId: farmAId
        },
        { Authorization: `Bearer ${adminToken}` }
      );
      assert.equal(createdRes.status, 201);
      createdFarmerId = createdRes.json.data.user.id;
      assert.equal(createdRes.json.data.user.phone, newFarmerPhone);
      assert.equal(createdRes.json.data.user.accountType, 'FARMER');
      assert.equal('passwordHash' in createdRes.json.data.user, false);
      assert.equal('password_hash' in createdRes.json.data.user, false);
      assert.equal(JSON.stringify(createdRes.json).includes('CreatedFarmer@1'), false);

      const [dbUserRows] = await pool.execute('SELECT password_hash, status, must_change_password FROM users WHERE id = ?;', [createdFarmerId]);
      assert.equal(dbUserRows[0].status, 'ACTIVE');
      assert.equal(dbUserRows[0].must_change_password, 0);
      assert.equal(await verifyPassword('CreatedFarmer@1', dbUserRows[0].password_hash), true);

      // Duplicate mobile fails 409
      const dupFarmerRes = await postJson(
        baseUrl,
        '/api/v1/admin/farmers',
        {
          fullName: 'Duplicate Mobile Farmer',
          mobileNumber: newFarmerPhone,
          password: 'CreatedFarmer@1',
          branchId: branchAId,
          farmId: farmAId
        },
        { Authorization: `Bearer ${adminToken}` }
      );
      assert.equal(dupFarmerRes.status, 409);

      // GET /admin/farmers includes new farmer without password fields
      const listRes = await getJson(baseUrl, '/api/v1/admin/farmers', {
        Authorization: `Bearer ${adminToken}`
      });
      assert.equal(listRes.status, 200);
      const foundFarmer = listRes.json.data.farmers.find((f) => f.id === createdFarmerId);
      assert.ok(foundFarmer);
      assert.equal(foundFarmer.assignedFarms[0].name, 'Farm Alpha-1');
      assert.equal('password_hash' in foundFarmer, false);

      // Newly created farmer logs in cleanly with FARMER accountType, checks /me & refreshes session
      const newFarmerLogin = await postJson(baseUrl, '/api/v1/auth/login', {
        mobileNumber: newFarmerPhone,
        password: 'CreatedFarmer@1',
        accountType: 'FARMER'
      });
      assert.equal(newFarmerLogin.status, 200);
      assert.equal(newFarmerLogin.json.data.user.accountType, 'FARMER');
      assert.ok(newFarmerLogin.json.data.user.assignedFarmIds.includes(farmAId));

      const fTok = newFarmerLogin.json.data.accessToken;
      const fRef = newFarmerLogin.json.data.refreshToken;
      const fMe = await getJson(baseUrl, '/api/v1/me', { Authorization: `Bearer ${fTok}` });
      assert.equal(fMe.status, 200);
      assert.equal(fMe.json.data.user.accountType, 'FARMER');

      const fRefresh = await postJson(baseUrl, '/api/v1/auth/refresh', { refreshToken: fRef });
      assert.equal(fRefresh.status, 200);
      assert.equal(fRefresh.json.data.user.accountType, 'FARMER');

      const [sessRows] = await pool.execute(
        'SELECT account_type FROM auth_sessions WHERE user_id = ? AND revoked_at_utc IS NULL ORDER BY created_at_utc DESC LIMIT 1;',
        [createdFarmerId]
      );
      assert.equal(sessRows[0].account_type, 'FARMER');

      // Role-lock check: mutating farmer role to SUPER_ADMIN must invalidate existing FARMER session
      const [superRole] = await pool.execute(`SELECT id FROM roles WHERE code = 'SUPER_ADMIN' LIMIT 1;`);
      const [farmerRole] = await pool.execute(`SELECT id FROM roles WHERE code = 'FARMER' LIMIT 1;`);
      await pool.execute('UPDATE users SET role_id = ? WHERE id = ?;', [superRole[0].id, createdFarmerId]);
      const roleTamperedRefresh = await postJson(baseUrl, '/api/v1/auth/refresh', {
        refreshToken: fRefresh.json.data.refreshToken
      });
      assert.equal([401, 403].includes(roleTamperedRefresh.status), true);

      // Restore role, start a fresh FARMER session, then deactivate farm assignment to verify active-session 403 & login 401
      await pool.execute('UPDATE users SET role_id = ? WHERE id = ?;', [farmerRole[0].id, createdFarmerId]);
      const fActiveAgain = await postJson(baseUrl, '/api/v1/auth/login', {
        mobileNumber: newFarmerPhone,
        password: 'CreatedFarmer@1',
        accountType: 'FARMER'
      });
      assert.equal(fActiveAgain.status, 200);

      await pool.execute('UPDATE user_farm_assignments SET is_active = 0 WHERE user_id = ?;', [createdFarmerId]);

      const unassignedMe = await getJson(baseUrl, '/api/v1/me', {
        Authorization: `Bearer ${fActiveAgain.json.data.accessToken}`
      });
      assert.equal(unassignedMe.status, 403);

      const unassignedLogin = await postJson(baseUrl, '/api/v1/auth/login', {
        mobileNumber: newFarmerPhone,
        password: 'CreatedFarmer@1',
        accountType: 'FARMER'
      });
      assert.equal(unassignedLogin.status, 401);
      assert.equal(unassignedLogin.json.message, 'Invalid mobile number or password.');
    } finally {
      if (createdFarmerId) {
        await pool.execute('DELETE FROM security_audit_logs WHERE actor_user_id = ? OR target_user_id = ?;', [createdFarmerId, createdFarmerId]);
        await pool.execute('DELETE FROM auth_sessions WHERE user_id = ?;', [createdFarmerId]);
        await pool.execute('DELETE FROM user_farm_assignments WHERE user_id = ?;', [createdFarmerId]);
        await pool.execute('DELETE FROM user_branch_assignments WHERE user_id = ?;', [createdFarmerId]);
        await pool.execute('DELETE FROM users WHERE id = ?;', [createdFarmerId]);
      }
    }
  });

  it('Pre-Production Audit (1-12): verifies live Admin dashboard counts, Farmer detail/update, Admin password reset, status toggle, scope revocation & Farmer self-reset block', async () => {
    const adminLogin = await postJson(baseUrl, '/api/v1/auth/login', {
      mobileNumber: admin1Phone,
      password: 'AdminRecovered#Password1',
      accountType: 'ADMIN'
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.json.data.accessToken;

    // 1. Live dashboard reflects real MariaDB counts without fake domain metrics
    const dashBefore = await getJson(baseUrl, '/api/v1/admin/dashboard', {
      Authorization: `Bearer ${adminToken}`
    });
    assert.equal(dashBefore.status, 200);
    assert.ok(dashBefore.json.data.counts.activeBranches >= 2);
    assert.ok(dashBefore.json.data.counts.activeFarms >= 2);
    assert.equal(dashBefore.json.data.domainModuleStatus.orders, 'PENDING_API');

    // Farmer token blocked from /admin/dashboard and /admin/farmers/*
    const farmerTokRes = await postJson(baseUrl, '/api/v1/auth/login', {
      mobileNumber: farmerPhone,
      password: 'Farmer@Pass1',
      accountType: 'FARMER'
    });
    assert.equal(farmerTokRes.status, 200);
    const fBlockedDash = await getJson(baseUrl, '/api/v1/admin/dashboard', {
      Authorization: `Bearer ${farmerTokRes.json.data.accessToken}`
    });
    assert.equal(fBlockedDash.status, 403);

    // Farmer cannot self-change password via /auth/login changePassword=true
    const fSelfResetRes = await postJson(baseUrl, '/api/v1/auth/login', {
      accountType: 'FARMER',
      mobileNumber: farmerPhone,
      password: 'Farmer@Pass1',
      changePassword: true,
      newPassword: 'SelfResetHack#1',
      confirmPassword: 'SelfResetHack#1'
    });
    assert.equal(fSelfResetRes.status, 403);

    // Admin creates a manageable Farmer account, views detail, updates profile & moves branch/farm scope, resets password, toggles status
    const testPhone = `8${phoneSeed}44`;
    let managedFarmerId = null;
    try {
      const createRes = await postJson(
        baseUrl,
        '/api/v1/admin/farmers',
        {
          fullName: 'Audit Managed Farmer',
          mobileNumber: testPhone,
          password: 'InitFarmer@2026',
          email: 'farmer.audit@sstpoultry.test',
          branchId: branchAId,
          farmId: farmAId
        },
        { Authorization: `Bearer ${adminToken}` }
      );
      assert.equal(createRes.status, 201);
      managedFarmerId = createRes.json.data.user.id;

      // Dashboard counts incremented accurately
      const dashAfterCreate = await getJson(baseUrl, '/api/v1/admin/dashboard', {
        Authorization: `Bearer ${adminToken}`
      });
      assert.equal(
        dashAfterCreate.json.data.counts.activeFarmers,
        dashBefore.json.data.counts.activeFarmers + 1
      );

      // Farmer logs in and retains session before scope update
      const fSess1 = await postJson(baseUrl, '/api/v1/auth/login', {
        accountType: 'FARMER',
        mobileNumber: testPhone,
        password: 'InitFarmer@2026'
      });
      assert.equal(fSess1.status, 200);

      // GET /admin/farmers/:farmerId returns persisted detail & activeSessionCount >= 1
      const detailRes = await getJson(baseUrl, `/api/v1/admin/farmers/${managedFarmerId}`, {
        Authorization: `Bearer ${adminToken}`
      });
      assert.equal(detailRes.status, 200);
      assert.equal(detailRes.json.data.farmer.fullName, 'Audit Managed Farmer');
      assert.equal(detailRes.json.data.farmer.email, 'farmer.audit@sstpoultry.test');
      assert.equal(detailRes.json.data.farmer.primaryBranchName, 'Branch Alpha');
      assert.ok(detailRes.json.data.farmer.activeSessionCount >= 1);
      assert.equal(JSON.stringify(detailRes.json).includes('InitFarmer@2026'), false);

      // PATCH /admin/farmers/:farmerId updates details & switches assignment to Branch B / Farm B, revoking prior session
      const updateRes = await patchJson(
        baseUrl,
        `/api/v1/admin/farmers/${managedFarmerId}`,
        {
          fullName: 'Audit Updated Farmer',
          email: null,
          branchId: branchBId,
          farmIds: [farmBId]
        },
        { Authorization: `Bearer ${adminToken}` }
      );
      assert.equal(updateRes.status, 200);
      assert.equal(updateRes.json.data.farmer.fullName, 'Audit Updated Farmer');
      assert.equal(updateRes.json.data.farmer.email, null);
      assert.equal(updateRes.json.data.farmer.primaryBranchId, branchBId);
      assert.deepEqual(
        updateRes.json.data.farmer.assignedFarms.map((f) => f.id),
        [farmBId]
      );

      // Prior token was revoked cleanly by scope change
      const oldMe = await getJson(baseUrl, '/api/v1/me', {
        Authorization: `Bearer ${fSess1.json.data.accessToken}`
      });
      assert.equal(oldMe.status, 401);

      // Cross-branch mismatch on PATCH fails 422
      const badPatch = await patchJson(
        baseUrl,
        `/api/v1/admin/farmers/${managedFarmerId}`,
        { branchId: branchBId, farmIds: [farmAId] },
        { Authorization: `Bearer ${adminToken}` }
      );
      assert.equal(badPatch.status, 422);

      // POST /admin/farmers/:farmerId/reset-password resets password without exposing hash or setting must_change_password
      const resetRes = await postJson(
        baseUrl,
        `/api/v1/admin/farmers/${managedFarmerId}/reset-password`,
        { newPassword: 'AdminReset#2026', confirmPassword: 'AdminReset#2026' },
        { Authorization: `Bearer ${adminToken}` }
      );
      assert.equal(resetRes.status, 200);
      assert.equal(resetRes.json.data.reset, true);
      assert.equal(resetRes.json.data.farmer.mustChangePassword, false);

      const oldPassAttempt = await postJson(baseUrl, '/api/v1/auth/login', {
        accountType: 'FARMER',
        mobileNumber: testPhone,
        password: 'InitFarmer@2026'
      });
      assert.equal(oldPassAttempt.status, 401);

      const newPassLogin = await postJson(baseUrl, '/api/v1/auth/login', {
        accountType: 'FARMER',
        mobileNumber: testPhone,
        password: 'AdminReset#2026'
      });
      assert.equal(newPassLogin.status, 200);
      assert.deepEqual(newPassLogin.json.data.user.assignedFarmIds, [farmBId]);

      // Deactivating Farmer revokes active session immediately and blocks login
      const disableRes = await postJson(
        baseUrl,
        `/api/v1/admin/farmers/${managedFarmerId}/status`,
        { status: 'DISABLED' },
        { Authorization: `Bearer ${adminToken}` }
      );
      assert.equal(disableRes.status, 200);
      assert.equal(disableRes.json.data.farmer.status, 'DISABLED');

      const disabledMe = await getJson(baseUrl, '/api/v1/me', {
        Authorization: `Bearer ${newPassLogin.json.data.accessToken}`
      });
      assert.equal(disabledMe.status, 401);

      const disabledLogin = await postJson(baseUrl, '/api/v1/auth/login', {
        accountType: 'FARMER',
        mobileNumber: testPhone,
        password: 'AdminReset#2026'
      });
      assert.equal(disabledLogin.status, 401);

      // Re-activating Farmer restores login cleanly with preserved Branch B / Farm B scope
      const enableRes = await postJson(
        baseUrl,
        `/api/v1/admin/farmers/${managedFarmerId}/status`,
        { status: 'ACTIVE' },
        { Authorization: `Bearer ${adminToken}` }
      );
      assert.equal(enableRes.status, 200);
      assert.equal(enableRes.json.data.farmer.status, 'ACTIVE');

      const enabledLogin = await postJson(baseUrl, '/api/v1/auth/login', {
        accountType: 'FARMER',
        mobileNumber: testPhone,
        password: 'AdminReset#2026'
      });
      assert.equal(enabledLogin.status, 200);

      // Non-FARMER target (branchMgrId) cannot be altered via /admin/farmers/* endpoints
      const nonFarmerDetail = await getJson(baseUrl, `/api/v1/admin/farmers/${branchMgrId}`, {
        Authorization: `Bearer ${adminToken}`
      });
      assert.equal(nonFarmerDetail.status, 404);
    } finally {
      if (managedFarmerId) {
        await pool.execute('DELETE FROM security_audit_logs WHERE actor_user_id = ? OR target_user_id = ?;', [managedFarmerId, managedFarmerId]);
        await pool.execute('DELETE FROM auth_sessions WHERE user_id = ?;', [managedFarmerId]);
        await pool.execute('DELETE FROM user_farm_assignments WHERE user_id = ?;', [managedFarmerId]);
        await pool.execute('DELETE FROM user_branch_assignments WHERE user_id = ?;', [managedFarmerId]);
        await pool.execute('DELETE FROM users WHERE id = ?;', [managedFarmerId]);
      }
    }
  });

  it('Stage A regressions (#8, #9, #10): rejects expired visits, self-disablement & concurrent last-admin disablement', async () => {
    const a1Login = await postJson(baseUrl, '/api/v1/auth/login', {
      mobileNumber: admin1Phone,
      password: 'AdminRecovered#Password1',
      accountType: 'ADMIN'
    });
    const a2Login = await postJson(baseUrl, '/api/v1/auth/login', {
      mobileNumber: admin2Phone,
      password: 'AdminTwo@Pass2',
      accountType: 'ADMIN'
    });
    const a1Tok = a1Login.json.data.accessToken;
    const a2Tok = a2Login.json.data.accessToken;

    const v1 = await postJson(
      baseUrl,
      '/api/v1/auth/admin-visit/start',
      { pageKey: 'SECURITY_CONSOLE' },
      { Authorization: `Bearer ${a1Tok}` }
    );
    const v2 = await postJson(
      baseUrl,
      '/api/v1/auth/admin-visit/start',
      { pageKey: 'SECURITY_CONSOLE' },
      { Authorization: `Bearer ${a2Tok}` }
    );
    const v1Id = v1.json.data.id;
    const v2Id = v2.json.data.id;

    // Expired visit rejected (403)
    await pool.execute(
      'UPDATE admin_protected_visits SET expires_at_utc = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 MINUTE) WHERE id = ?;',
      [v1Id]
    );
    const expiredVisitCall = await postJson(
      baseUrl,
      `/api/v1/auth/users/${branchMgrId}/disable`,
      {},
      { Authorization: `Bearer ${a1Tok}`, 'X-Admin-Visit-Id': v1Id }
    );
    assert.equal(expiredVisitCall.status, 403);

    // Start fresh visit for admin1
    const v1Fresh = await postJson(
      baseUrl,
      '/api/v1/auth/admin-visit/start',
      { pageKey: 'SECURITY_CONSOLE' },
      { Authorization: `Bearer ${a1Tok}` }
    );
    const v1FreshId = v1Fresh.json.data.id;

    // Self-disablement rejected (403)
    const selfDisableRes = await postJson(
      baseUrl,
      `/api/v1/auth/users/${admin1Id}/disable`,
      {},
      { Authorization: `Bearer ${a1Tok}`, 'X-Admin-Visit-Id': v1FreshId }
    );
    assert.equal(selfDisableRes.status, 403);

    // Concurrent mutual disable attempts cannot leave zero active organization administrators
    const [mut1, mut2] = await Promise.all([
      postJson(
        baseUrl,
        `/api/v1/auth/users/${admin2Id}/disable`,
        {},
        { Authorization: `Bearer ${a1Tok}`, 'X-Admin-Visit-Id': v1FreshId }
      ),
      postJson(
        baseUrl,
        `/api/v1/auth/users/${admin1Id}/disable`,
        {},
        { Authorization: `Bearer ${a2Tok}`, 'X-Admin-Visit-Id': v2Id }
      )
    ]);

    const successCount = [mut1, mut2].filter((r) => r.status === 200).length;
    assert.equal(successCount, 1);

    const [activeAdminRows] = await pool.execute(
      `SELECT u.id
       FROM users u
       INNER JOIN roles r ON r.id = u.role_id
       WHERE u.status = 'ACTIVE' AND r.is_wildcard_admin = 1 AND r.scope_mode = 'ORGANIZATION';`
    );
    assert.ok(activeAdminRows.length >= 1);

    // If only 1 org admin remains active, attempt by a separate users.manage operator fails with 409
    if (activeAdminRows.length === 1) {
      const survivorAdminId = activeAdminRows[0].id;
      const opRoleId = crypto.randomUUID();
      const opUserId = crypto.randomUUID();
      const opUsername = `${testPrefix}_op`;
      const opPhone = `9${phoneSeed}10`;
      try {
        await pool.execute(
          `INSERT INTO roles (id, code, name, is_wildcard_admin, scope_mode, is_system, status)
           VALUES (?, ?, 'Sec Operator', 0, 'ORGANIZATION', 0, 'ACTIVE');`,
          [opRoleId, `${testPrefix}_SEC_OP`]
        );
        await pool.execute(
          `INSERT INTO role_permissions (role_id, permission_id)
           SELECT ?, id FROM permissions WHERE perm_key IN ('users.manage', 'auth.admin_visit.start');`,
          [opRoleId]
        );
        await pool.execute(
          `INSERT INTO users (id, username, full_name, phone, password_hash, role_id, status)
           VALUES (?, ?, 'Sec Operator', ?, ?, ?, 'ACTIVE');`,
          [opUserId, opUsername, opPhone, await hashPassword('SecOp@Pass1'), opRoleId]
        );

        const opTok = `sst_acc_${crypto.randomBytes(32).toString('hex')}`;
        await authModel.createAuthSession(pool, {
          sessionId: crypto.randomUUID(),
          userId: opUserId,
          tokenFamilyId: crypto.randomUUID(),
          accessTokenHash: sha256Hex(opTok),
          refreshTokenHash: sha256Hex(`op_ref_${crypto.randomBytes(16).toString('hex')}`),
          clientType: 'android',
          accountType: null,
          accessTtlMinutes: 10,
          refreshTtlDays: 7
        });
        const opVisit = await postJson(
          baseUrl,
          '/api/v1/auth/admin-visit/start',
          { pageKey: 'SECURITY_CONSOLE' },
          { Authorization: `Bearer ${opTok}` }
        );

        const lastAdminAttempt = await postJson(
          baseUrl,
          `/api/v1/auth/users/${survivorAdminId}/disable`,
          {},
          { Authorization: `Bearer ${opTok}`, 'X-Admin-Visit-Id': opVisit.json.data.id }
        );
        assert.equal(lastAdminAttempt.status, 409);
      } finally {
        await pool.execute('DELETE FROM security_audit_logs WHERE actor_user_id = ? OR target_user_id = ?;', [opUserId, opUserId]);
        await pool.execute('DELETE FROM admin_protected_visits WHERE admin_user_id = ?;', [opUserId]);
        await pool.execute('DELETE FROM auth_sessions WHERE user_id = ?;', [opUserId]);
        await pool.execute('DELETE FROM users WHERE id = ?;', [opUserId]);
        await pool.execute('DELETE FROM roles WHERE id = ?;', [opRoleId]);
      }
    }
  });
});
