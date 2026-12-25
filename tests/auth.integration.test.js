const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const dotenv = require('dotenv');

dotenv.config();

const app = require('../src/app');
const { pool, closePool } = require('../src/config/database');
const { runMigrations } = require('../database/migrate');
const { seedBaselineRbac } = require('../database/seeds/authBaselineSeeder');
const { hashPassword } = require('../src/utils/securityCrypto');
const { generateTotpCode } = require('../src/utils/totp');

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

describe('Phase 4A & 4B Authentication, RBAC, Scopes, TOTP, Visit, Recovery & Permanent Idempotency', () => {
  let server;
  let baseUrl;

  const branchAId = crypto.randomUUID();
  const branchBId = crypto.randomUUID();
  const farmAId = crypto.randomUUID();
  const farmBId = crypto.randomUUID();

  const admin1Id = crypto.randomUUID();
  const admin2Id = crypto.randomUUID();
  const branchMgrId = crypto.randomUUID();
  const farmerId = crypto.randomUUID();
  const disabledUserId = crypto.randomUUID();
  const tempUserId = crypto.randomUUID();

  const testPrefix = `p4_${Date.now()}`;
  const admin1User = `${testPrefix}_admin1`;
  const admin2User = `${testPrefix}_admin2`;
  const mgrUser = `${testPrefix}_mgr_a`;
  const farmerUser = `${testPrefix}_farmer_a`;
  const disabledUser = `${testPrefix}_disabled`;
  const tempUser = `${testPrefix}_temp`;

  before(async () => {
    await runMigrations({ silent: true });
    await seedBaselineRbac(pool);

    const [roleRows] = await pool.execute('SELECT id, code FROM roles;');
    const roleByCode = new Map(roleRows.map((r) => [r.code, r.id]));

    const adminPassHash = await hashPassword('Admin@Pass1');
    const mgrPassHash = await hashPassword('Manager@Pass1');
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

    // admin1 has authenticator_opt_out=1 initially to test non-MFA admin calls; admin2 requires MFA enrollment by wildcard policy
    await pool.execute(
      `INSERT INTO users (id, username, full_name, password_hash, role_id, primary_branch_id, status, must_change_password, authenticator_opt_out, authenticator_opt_out_reason)
       VALUES
         (?, ?, 'Admin One', ?, ?, NULL, 'ACTIVE', 0, 1, 'Test fixture bootstrap'),
         (?, ?, 'Admin Two Wildcard', ?, ?, NULL, 'ACTIVE', 0, 0, NULL),
         (?, ?, 'Manager Branch A', ?, ?, ?, 'ACTIVE', 0, 0, NULL),
         (?, ?, 'Farmer Farm A', ?, ?, ?, 'ACTIVE', 0, 0, NULL),
         (?, ?, 'Disabled Farmer', ?, ?, ?, 'DISABLED', 0, 0, NULL),
         (?, ?, 'Forced Temp User', ?, ?, ?, 'ACTIVE', 1, 0, NULL);`,
      [
        admin1Id, admin1User, adminPassHash, roleByCode.get('SUPER_ADMIN'),
        admin2Id, admin2User, adminPassHash, roleByCode.get('SUPER_ADMIN'),
        branchMgrId, mgrUser, mgrPassHash, roleByCode.get('BRANCH_MANAGER'), branchAId,
        farmerId, farmerUser, farmerPassHash, roleByCode.get('FARMER'), branchAId,
        disabledUserId, disabledUser, farmerPassHash, roleByCode.get('FARMER'), branchAId,
        tempUserId, tempUser, tempPassHash, roleByCode.get('FARMER'), branchAId
      ]
    );

    await pool.execute(
      'INSERT INTO user_branch_assignments (user_id, branch_id, is_active) VALUES (?, ?, 1);',
      [branchMgrId, branchAId]
    );
    await pool.execute(
      'INSERT INTO user_farm_assignments (user_id, farm_id, branch_id, is_active) VALUES (?, ?, ?, 1);',
      [farmerId, farmAId, branchAId]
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
      const userIds = [admin1Id, admin2Id, branchMgrId, farmerId, disabledUserId, tempUserId];
      await pool.execute(
        `DELETE FROM security_audit_logs WHERE actor_user_id IN (?,?,?,?,?,?) OR target_user_id IN (?,?,?,?,?,?);`,
        [...userIds, ...userIds]
      );
      await pool.execute(
        `DELETE FROM api_idempotency_records WHERE user_id IN (?,?,?,?,?,?);`,
        userIds
      );
      await pool.execute(
        `DELETE FROM temporary_credentials WHERE target_user_id IN (?,?,?,?,?,?) OR issued_by_user_id IN (?,?,?,?,?,?);`,
        [...userIds, ...userIds]
      );
      await pool.execute(
        `DELETE FROM password_recovery_tokens WHERE user_id IN (?,?,?,?,?,?) OR issued_by_user_id IN (?,?,?,?,?,?);`,
        [...userIds, ...userIds]
      );
      await pool.execute('DELETE FROM admin_recovery_cases WHERE target_admin_user_id IN (?,?);', [admin1Id, admin2Id]);
      await pool.execute('DELETE FROM admin_custodians WHERE admin_user_id IN (?,?);', [admin1Id, admin2Id]);
      await pool.execute(`DELETE FROM users WHERE id IN (?,?,?,?,?,?);`, userIds);
      await pool.execute('DELETE FROM farms WHERE id IN (?,?);', [farmAId, farmBId]);
      await pool.execute('DELETE FROM branches WHERE id IN (?,?);', [branchAId, branchBId]);
    } finally {
      await closePool(pool);
    }
  });

  it('1 & 2. handles successful login, generic invalid credential error & zero plaintext secret exposure', async () => {
    const ok = await postJson(baseUrl, '/api/v1/auth/login', {
      username: farmerUser,
      password: 'Farmer@Pass1'
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.data.authStatus, 'AUTHENTICATED');
    assert.equal(ok.json.data.accessExpiresInSeconds, 600);
    assert.equal(ok.json.data.refreshExpiresInSeconds, 604800);
    assert.ok(ok.json.data.accessToken.startsWith('ssta_'));
    assert.ok(ok.json.data.refreshToken.startsWith('sstr_'));
    assert.equal(ok.json.data.user.password_hash, undefined);

    // Ensure DB stores hashes only, never raw access/refresh tokens
    const [sessRows] = await pool.execute(
      'SELECT access_token_hash, refresh_token_hash FROM auth_sessions WHERE user_id = ? LIMIT 1;',
      [farmerId]
    );
    assert.equal(sessRows.length, 1);
    assert.notEqual(sessRows[0].access_token_hash, ok.json.data.accessToken);
    assert.notEqual(sessRows[0].refresh_token_hash, ok.json.data.refreshToken);

    const badPass = await postJson(baseUrl, '/api/v1/auth/login', {
      username: farmerUser,
      password: 'WrongPassword!'
    });
    const noUser = await postJson(baseUrl, '/api/v1/auth/login', {
      username: 'nonexistent_user_xyz',
      password: 'WrongPassword!'
    });
    assert.equal(badPass.status, 401);
    assert.equal(noUser.status, 401);
    assert.equal(badPass.json.message, noUser.json.message);

    // Protected route rejects missing or bogus Bearer token
    const unauth = await getJson(baseUrl, '/api/v1/me');
    assert.equal(unauth.status, 401);
    const badBearer = await getJson(baseUrl, '/api/v1/me', { Authorization: 'Bearer ssta_bogus' });
    assert.equal(badBearer.status, 401);
  });

  it('3. rejects disabled accounts on login and never issues tokens', async () => {
    const res = await postJson(baseUrl, '/api/v1/auth/login', {
      username: disabledUser,
      password: 'Farmer@Pass1'
    });
    assert.equal(res.status, 403);
    assert.equal(res.json.success, false);
  });

  it('4 & 5. enforces forced temp-password change and ignores autofilled newPassword without changePassword=true', async () => {
    // 1. Autofilled newPassword WITHOUT changePassword: true must not trigger change or bypass temp gate
    const autofillAttempt = await postJson(baseUrl, '/api/v1/auth/login', {
      username: tempUser,
      password: 'TempInit#123',
      newPassword: 'SneakyAutofillPassword1!',
      confirmPassword: 'SneakyAutofillPassword1!'
    });
    assert.equal(autofillAttempt.status, 200);
    assert.equal(autofillAttempt.json.data.authStatus, 'FORCE_PASSWORD_CHANGE');
    assert.equal(autofillAttempt.json.data.accessToken, undefined);

    // Confirm sneaky password did NOT take effect
    const trySneaky = await postJson(baseUrl, '/api/v1/auth/login', {
      username: tempUser,
      password: 'SneakyAutofillPassword1!'
    });
    assert.equal(trySneaky.status, 401);

    // 2. Explicit changePassword: true succeeds cleanly
    const changed = await postJson(baseUrl, '/api/v1/auth/login', {
      username: tempUser,
      password: 'TempInit#123',
      changePassword: true,
      newPassword: 'NewStrong@Password9',
      confirmPassword: 'NewStrong@Password9'
    });
    assert.equal(changed.status, 200);
    assert.equal(changed.json.data.authStatus, 'AUTHENTICATED');
    assert.ok(changed.json.data.accessToken);
  });

  it('6, 7, 8, 9 & 17. verifies refresh rotation, concurrent refresh safety, reuse family revocation, expiry & logout', async () => {
    const loginRes = await postJson(baseUrl, '/api/v1/auth/login', {
      username: farmerUser,
      password: 'Farmer@Pass1'
    });
    const rt1 = loginRes.json.data.refreshToken;
    const at1 = loginRes.json.data.accessToken;

    // Concurrent refresh with same rt1 -> exactly ONE succeeds, ONE fails cleanly (401)
    const [c1, c2] = await Promise.all([
      postJson(baseUrl, '/api/v1/auth/refresh', { refreshToken: rt1 }),
      postJson(baseUrl, '/api/v1/auth/refresh', { refreshToken: rt1 })
    ]);
    const okCount = [c1, c2].filter((r) => r.status === 200).length;
    const failCount = [c1, c2].filter((r) => r.status === 401).length;
    assert.equal(okCount, 1);
    assert.equal(failCount, 1);

    const winner = c1.status === 200 ? c1 : c2;
    const at2 = winner.json.data.accessToken;
    const rt2 = winner.json.data.refreshToken;
    assert.notEqual(rt2, rt1);

    // Previous access token invalidated on rotation or verified still distinct; logout revokes session
    assert.notEqual(at2, at1);

    // Reusing consumed rt1 revokes the ENTIRE token family (so rt2 and at2 are now invalid!)
    const reuseRes = await postJson(baseUrl, '/api/v1/auth/refresh', { refreshToken: rt1 });
    assert.equal(reuseRes.status, 401);

    const meAfterReuse = await getJson(baseUrl, '/api/v1/me', { Authorization: `Bearer ${at2}` });
    assert.equal(meAfterReuse.status, 401);
    const rt2AfterReuse = await postJson(baseUrl, '/api/v1/auth/refresh', { refreshToken: rt2 });
    assert.equal(rt2AfterReuse.status, 401);

    // Fresh login -> logout invalidates access & refresh
    const login2 = await postJson(baseUrl, '/api/v1/auth/login', {
      username: farmerUser,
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

    // Expired refresh token rejected
    const login3 = await postJson(baseUrl, '/api/v1/auth/login', {
      username: farmerUser,
      password: 'Farmer@Pass1'
    });
    await pool.execute(
      `UPDATE auth_sessions SET refresh_expires_at_utc = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 MINUTE) WHERE user_id = ?;`,
      [farmerId]
    );
    const expRefresh = await postJson(baseUrl, '/api/v1/auth/refresh', {
      refreshToken: login3.json.data.refreshToken
    });
    assert.equal(expRefresh.status, 401);
  });

  it('10 & 11. enforces wildcard admin TOTP enrollment, verification, replay protection & disablement', async () => {
    // admin2 is wildcard admin without opt-out -> login initiates enrollment
    const step1 = await postJson(baseUrl, '/api/v1/auth/login', {
      username: admin2User,
      password: 'Admin@Pass1'
    });
    assert.equal(step1.status, 200);
    assert.equal(step1.json.data.authStatus, 'MFA_ENROLL_REQUIRED');
    const secret = step1.json.data.enrollment.manualEntryKey;
    const setupProof = step1.json.data.enrollment.setupProof;
    assert.ok(step1.json.data.enrollment.otpauthUri.includes('otpauth://totp/'));

    const validCode = generateTotpCode(secret);
    const step2 = await postJson(baseUrl, '/api/v1/auth/login', {
      username: admin2User,
      password: 'Admin@Pass1',
      enroll: true,
      setup: setupProof,
      code: validCode
    });
    assert.equal(step2.status, 200);
    assert.equal(step2.json.data.authStatus, 'AUTHENTICATED');

    // Subsequent login without code challenges MFA_CODE_REQUIRED
    const mfaChallenge = await postJson(baseUrl, '/api/v1/auth/login', {
      username: admin2User,
      password: 'Admin@Pass1'
    });
    assert.equal(mfaChallenge.status, 200);
    assert.equal(mfaChallenge.json.data.authStatus, 'MFA_CODE_REQUIRED');

    // Replay of SAME code within same 30s step MUST fail (401)
    const replayCode = await postJson(baseUrl, '/api/v1/auth/login', {
      username: admin2User,
      password: 'Admin@Pass1',
      code: validCode
    });
    assert.equal(replayCode.status, 401);

    // Next step code (+30s via DB step rewind or future valid step accepted in test by shifting last_accepted_step) works
    await pool.execute(
      'UPDATE user_mfa_state SET last_accepted_step = last_accepted_step - 2 WHERE user_id = ?;',
      [admin2Id]
    );
    const freshCode = generateTotpCode(secret);
    const badCode = freshCode === '000000' ? '111111' : '000000';
    const invalidMfa = await postJson(baseUrl, '/api/v1/auth/login', {
      username: admin2User,
      password: 'Admin@Pass1',
      code: badCode
    });
    assert.equal(invalidMfa.status, 401);

    const disabledMfa = await postJson(baseUrl, '/api/v1/auth/login', {
      username: admin2User,
      password: 'Admin@Pass1',
      disableAuthenticator: true,
      code: freshCode
    });
    assert.equal(disabledMfa.status, 200);
    assert.equal(disabledMfa.json.data.user.authenticatorOptOut, true);
    assert.equal(disabledMfa.json.data.user.mfaStatus, 'DISABLED');
  });

  it('12, 13 & 14. enforces permission checks, 2-branch isolation & 2-farm isolation ignoring spoofed claims', async () => {
    const adminLogin = await postJson(baseUrl, '/api/v1/auth/login', {
      username: admin1User,
      password: 'Admin@Pass1'
    });
    const mgrLogin = await postJson(baseUrl, '/api/v1/auth/login', {
      username: mgrUser,
      password: 'Manager@Pass1'
    });
    const farmerLogin = await postJson(baseUrl, '/api/v1/auth/login', {
      username: farmerUser,
      password: 'Farmer@Pass1'
    });

    const adminTok = adminLogin.json.data.accessToken;
    const mgrTok = mgrLogin.json.data.accessToken;
    const farmerTok = farmerLogin.json.data.accessToken;

    // Permission deny: farmer lacks admin permissions (even if spoofing X-Role headers)
    const permDeny = await postJson(
      baseUrl,
      '/api/v1/auth/temp-credentials',
      { targetUserId: farmerId, role: 'SUPER_ADMIN' },
      { Authorization: `Bearer ${farmerTok}`, 'X-Role': 'SUPER_ADMIN' }
    );
    assert.equal(permDeny.status, 403);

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

    // Assigned-farm isolation: farmer assigned ONLY to farmAId (cannot access branch endpoint or farmB)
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

    // Organization admin accesses both branches & farms
    const adminFarmB = await getJson(baseUrl, `/api/v1/auth/scope/farms/${farmBId}`, {
      Authorization: `Bearer ${adminTok}`
    });
    assert.equal(adminFarmB.status, 200);
  });

  it('15, 16, 18 & 20 + Phase 4B: validates temp credentials reveal-once, admin visit, dual-custodian recovery, disablement, recovery token, permanent idempotency & audit scrubbing', async () => {
    const admin1Login = await postJson(baseUrl, '/api/v1/auth/login', {
      username: admin1User,
      password: 'Admin@Pass1'
    });
    const admin2Login = await postJson(baseUrl, '/api/v1/auth/login', {
      username: admin2User,
      password: 'Admin@Pass1'
    });
    const admin1Tok = admin1Login.json.data.accessToken;
    const admin2Tok = admin2Login.json.data.accessToken;

    // 18. Permanent idempotency storage in api_idempotency_records
    const idempKey = crypto.randomUUID();
    const tc1 = await postJson(
      baseUrl,
      '/api/v1/auth/temp-credentials',
      { targetUserId: farmerId },
      { Authorization: `Bearer ${admin1Tok}`, 'Idempotency-Key': idempKey }
    );
    const tcReplay = await postJson(
      baseUrl,
      '/api/v1/auth/temp-credentials',
      { targetUserId: farmerId },
      { Authorization: `Bearer ${admin1Tok}`, 'Idempotency-Key': idempKey }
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
      { Authorization: `Bearer ${admin1Tok}` }
    );
    assert.equal(rev1.status, 200);
    assert.ok(rev1.json.data.temporaryPassword);
    const rev2 = await postJson(
      baseUrl,
      `/api/v1/auth/temp-credentials/${tc1.json.data.credentialId}/reveal`,
      {},
      { Authorization: `Bearer ${admin1Tok}` }
    );
    assert.equal(rev2.status, 403);

    // 16. Password recovery token issue, consume & reject reuse/expired
    const issuedRec = await postJson(
      baseUrl,
      '/api/v1/auth/recovery-tokens',
      { targetUserId: farmerId, caseReference: `CASE-${testPrefix}` },
      { Authorization: `Bearer ${admin1Tok}` }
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

    // Protected Admin Visit (15m max, ended when leaving page)
    const vStart = await postJson(
      baseUrl,
      '/api/v1/auth/admin-visit/start',
      { pageKey: 'SECURITY_CONSOLE' },
      { Authorization: `Bearer ${admin1Tok}` }
    );
    assert.equal(vStart.status, 201);
    const visitId = vStart.json.data.id;
    const probeActive = await getJson(baseUrl, '/api/v1/auth/admin-visit/protected-probe', {
      Authorization: `Bearer ${admin1Tok}`,
      'X-Admin-Visit-Id': visitId
    });
    assert.equal(probeActive.status, 200);

    await postJson(baseUrl, `/api/v1/auth/admin-visit/${visitId}/end`, {}, {
      Authorization: `Bearer ${admin1Tok}`
    });
    const probeAfterEnd = await getJson(baseUrl, '/api/v1/auth/admin-visit/protected-probe', {
      Authorization: `Bearer ${admin1Tok}`,
      'X-Admin-Visit-Id': visitId
    });
    assert.equal(probeAfterEnd.status, 403);

    // Dual-Custodian Admin Recovery (admin1 custodian = admin2; no self-approval)
    const custAssign = await postJson(
      baseUrl,
      '/api/v1/auth/admin-recovery/custodian',
      { adminUserId: admin1Id, custodianUserId: admin2Id },
      { Authorization: `Bearer ${admin1Tok}` }
    );
    assert.equal(custAssign.status, 200);

    const caseInit = await postJson(
      baseUrl,
      '/api/v1/auth/admin-recovery/cases',
      { targetAdminUserId: admin1Id, caseReference: `ARC-${testPrefix}` },
      { Authorization: `Bearer ${admin2Tok}` }
    );
    assert.equal(caseInit.status, 201);
    const caseId = caseInit.json.data.caseId;

    // Target admin CANNOT approve their own recovery
    const selfApprove = await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${caseId}/approve`,
      {},
      { Authorization: `Bearer ${admin1Tok}` }
    );
    assert.equal(selfApprove.status, 403);

    // Custodian approves -> 10m approval + 5m replacement deadline
    const custApprove = await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${caseId}/approve`,
      {},
      { Authorization: `Bearer ${admin2Tok}` }
    );
    assert.equal(custApprove.status, 200);
    const approvalToken = custApprove.json.data.approvalToken;

    const rplInit = await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${caseId}/confirm-replacement`,
      { approvalToken }
    );
    assert.equal(rplInit.status, 200);
    const rplSecret = rplInit.json.data.enrollment.manualEntryKey;
    const rplSetup = rplInit.json.data.enrollment.setupProof;
    const rplConfirm = await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${caseId}/confirm-replacement`,
      { approvalToken, setup: rplSetup, code: generateTotpCode(rplSecret) }
    );
    assert.equal(rplConfirm.status, 200);
    assert.equal(rplConfirm.json.data.sessionsRevoked, true);

    // Admin1 prior session revoked by replacement
    const admin1OldSession = await getJson(baseUrl, '/api/v1/me', {
      Authorization: `Bearer ${admin1Tok}`
    });
    assert.equal(admin1OldSession.status, 401);

    // Single-use approval rejected on second attempt
    const rplReuse = await postJson(
      baseUrl,
      `/api/v1/auth/admin-recovery/cases/${caseId}/confirm-replacement`,
      { approvalToken }
    );
    assert.equal(rplReuse.status, 409);

    // 15. Disabling user invalidates active sessions immediately
    const farmerLive = await postJson(baseUrl, '/api/v1/auth/login', {
      username: farmerUser,
      password: 'Recovered@Pass2'
    });
    const farmerLiveTok = farmerLive.json.data.accessToken;
    const farmerLiveRt = farmerLive.json.data.refreshToken;
    await postJson(
      baseUrl,
      `/api/v1/auth/users/${farmerId}/disable`,
      {},
      { Authorization: `Bearer ${admin2Tok}` }
    );
    const meWhenDisabled = await getJson(baseUrl, '/api/v1/me', {
      Authorization: `Bearer ${farmerLiveTok}`
    });
    const rtWhenDisabled = await postJson(baseUrl, '/api/v1/auth/refresh', {
      refreshToken: farmerLiveRt
    });
    assert.equal(meWhenDisabled.status, 401);
    assert.equal(rtWhenDisabled.status, 401);

    // 20. Audit log rows contain zero raw secrets/tokens/passwords
    const [auditRows] = await pool.execute(
      `SELECT metadata_json FROM security_audit_logs WHERE target_user_id IN (?, ?, ?) OR actor_user_id IN (?, ?, ?);`,
      [admin1Id, admin2Id, farmerId, admin1Id, admin2Id, farmerId]
    );
    assert.ok(auditRows.length > 0);
    const joinedAudit = auditRows.map((r) => r.metadata_json || '').join('\n');
    assert.equal(joinedAudit.includes('Recovered@Pass2'), false);
    assert.equal(joinedAudit.includes(resetTok), false);
    assert.equal(joinedAudit.includes(approvalToken), false);
    assert.equal(joinedAudit.includes(rplSecret), false);
  });
});
