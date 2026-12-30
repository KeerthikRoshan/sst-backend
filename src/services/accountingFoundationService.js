const crypto = require('crypto');
const { pool, runInTransaction } = require('../config/database');
const ApiError = require('../utils/ApiError');
const authModel = require('../models/authModel');
const accountingFoundationModel = require('../models/accountingFoundationModel');
const {
  STRUCTURAL_POLICY_KEYS,
  POLICY_DEFINITIONS,
  evaluatePoliciesReadiness
} = require('./policyGuardService');
const {
  parseDecimalToScaled,
  formatScaledToDecimal,
  MONEY_SCALE
} = require('../utils/decimal');
const { parseStrictIstDate } = require('../utils/istDate');
const { executeWithIdempotency, validateIdempotencyKey } = require('./apiIdempotencyService');

const runAtomicCommand = async (req, fn, { requireKey = true } = {}) => {
  const key = req.get('Idempotency-Key');
  if (requireKey) {
    validateIdempotencyKey(key);
  }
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

const parseStrictDateOrThrow = (val, label) => {
  try {
    return parseStrictIstDate(String(val)).normalized;
  } catch (err) {
    throw ApiError.unprocessable(`${label}: ${err.message}`);
  }
};

const parseMoneyNonNegative = (raw, label) => {
  if (typeof raw !== 'string') {
    throw ApiError.unprocessable(`${label} must be an exact decimal string (floating-point numbers prohibited).`);
  }
  try {
    const scaled = parseDecimalToScaled(raw, MONEY_SCALE);
    if (scaled < 0n) {
      throw ApiError.unprocessable(`${label} cannot be negative.`);
    }
    return { scaled, formatted: formatScaledToDecimal(scaled, MONEY_SCALE) };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw ApiError.unprocessable(`${label}: ${err.message}`);
  }
};

const INELIGIBLE_OPENING_BALANCE_ROLES = new Set([
  'INVENTORY_CONTROL',
  'UNBILLED_GRN_CLEARING',
  'PURCHASE_EXPENSE',
  'PURCHASE_RATE_VARIANCE',
  'PURCHASE_RETURN_RATE_VARIANCE',
  'FARM_FEED_EXPENSE',
  'FARM_MED_EXPENSE',
  'FARM_CONSUMABLE_EXPENSE',
  'STOCK_LOSS_DAMAGED',
  'STOCK_LOSS_EXPIRED',
  'STOCK_AUDIT_GAIN_LOSS',
  'INELIGIBLE_ITC_EXPENSE',
  'INPUT_CGST',
  'INPUT_SGST',
  'INPUT_IGST',
  'INPUT_CESS',
  'OUTPUT_CGST',
  'OUTPUT_SGST',
  'OUTPUT_IGST',
  'RCM_LIABILITY',
  'RCM_DEFERRED_INPUT_TAX',
  'CUSTOMS_BOE_DUTY_CLEARING',
  'INTER_BRANCH_CLEARING',
  'ROUND_OFF',
  'RETAINED_EARNINGS'
]);

const assertOrgOrBranchReadScope = (actor, requestedBranchId = null) => {
  const isOrgWide = Boolean(actor.role.isWildcardAdmin || actor.role.scopeMode === 'ORGANIZATION');
  if (isOrgWide) {
    return null;
  }

  if (actor.role.scopeMode !== 'BRANCH') {
    throw ApiError.forbidden('Branch or organization scope is required for accounting access.');
  }

  if (requestedBranchId && !actor.assignedBranchIds.includes(requestedBranchId)) {
    throw ApiError.forbidden('Access denied outside your assigned branch scope.');
  }

  return actor.assignedBranchIds;
};

const assertBranchWritableByActor = async (conn, actor, branchId) => {
  const isOrgWide = Boolean(actor.role.isWildcardAdmin || actor.role.scopeMode === 'ORGANIZATION');

  if (!isOrgWide && actor.role.scopeMode !== 'BRANCH') {
    throw ApiError.forbidden('Branch or organization scope is required for accounting access.');
  }

  if (branchId) {
    if (!isOrgWide && !actor.assignedBranchIds.includes(branchId)) {
      throw ApiError.forbidden('Access denied outside your assigned branch scope.');
    }

    const branch = await authModel.getBranchById(conn, branchId);
    if (!branch || branch.status !== 'ACTIVE') {
      throw ApiError.badRequest('Selected branch is invalid or inactive.');
    }
    return branch;
  }

  if (!isOrgWide) {
    throw ApiError.forbidden('Organization-wide records require ORGANIZATION scope.');
  }
  return null;
};

// ---------------------------------------------------------------------------
// 1. Company Settings & Branch Tax Profiles
// ---------------------------------------------------------------------------

const getCompanySettingsSummary = async () => {
  const readiness = await evaluatePoliciesReadiness(pool);
  return {
    settings: readiness.settings,
    policyReadiness: {
      readyForPosting: readiness.ready,
      blockers: readiness.blockers,
      activeApprovalCount: readiness.activeApprovalCount
    }
  };
};

const updateCompanyIdentitySettings = async (req) => {
  const actor = req.auth.user;
  return runAtomicCommand(req, async (conn) => {
    const current = await accountingFoundationModel.getCompanySettings(conn, true);
    if (!current) throw ApiError.notFound('Company settings not initialized.');

    const expectedVersion = Number(req.body.version);
    if (expectedVersion !== current.version) {
      throw ApiError.conflict('Company settings were modified concurrently; refresh and retry.');
    }

    const lutFrom = req.body.lutValidFromIst !== undefined
      ? (req.body.lutValidFromIst ? parseStrictDateOrThrow(req.body.lutValidFromIst, 'lutValidFromIst') : null)
      : current.lutValidFromIst;
    const lutTo = req.body.lutValidToIst !== undefined
      ? (req.body.lutValidToIst ? parseStrictDateOrThrow(req.body.lutValidToIst, 'lutValidToIst') : null)
      : current.lutValidToIst;
    if (lutFrom && lutTo && lutTo < lutFrom) {
      throw ApiError.unprocessable('lutValidToIst cannot precede lutValidFromIst.');
    }

    const booksDate = req.body.booksBeginningDateIst !== undefined
      ? (req.body.booksBeginningDateIst ? parseStrictDateOrThrow(req.body.booksBeginningDateIst, 'booksBeginningDateIst') : null)
      : current.booksBeginningDateIst;

    // Intentionally updates ONLY identity/registration metadata; accounting policies require
    // formal accounting_policy_approvals submission via POST /accounting/policy-approvals.
    const nextRegType = req.body.gstRegistrationType !== undefined
      ? req.body.gstRegistrationType
      : current.gstRegistrationType;

    if (current.gstRegistrationType !== 'UNCONFIGURED') {
      if (nextRegType === 'UNCONFIGURED') {
        throw ApiError.conflict(
          'Cannot revert configured gstRegistrationType back to UNCONFIGURED.',
          { code: 'COMPANY_GST_REG_REVERT_FORBIDDEN' }
        );
      }
      if (req.body.gstRegistrationType !== undefined && nextRegType !== current.gstRegistrationType) {
        throw ApiError.conflict(
          `Changing GST registration type from ${current.gstRegistrationType} to ${nextRegType} is blocked pending explicit GST transition rules.`,
          { code: 'COMPANY_GST_REG_TRANSITION_UNSUPPORTED' }
        );
      }
    }

    if (current.gstin && req.body.gstin !== undefined && (!req.body.gstin || String(req.body.gstin).trim() === '')) {
      throw ApiError.conflict(
        'Configured company GSTIN cannot be cleared once set.',
        { code: 'COMPANY_GSTIN_CLEAR_FORBIDDEN' }
      );
    }

    if (current.stateCode && req.body.stateCode !== undefined && (!req.body.stateCode || String(req.body.stateCode).trim() === '')) {
      throw ApiError.conflict(
        'Configured company GST stateCode cannot be cleared once set.',
        { code: 'COMPANY_STATE_CODE_CLEAR_FORBIDDEN' }
      );
    }

    const nextPan = req.body.pan !== undefined
      ? (req.body.pan ? String(req.body.pan).trim().toUpperCase() : null)
      : current.pan;
    const nextGstin = req.body.gstin !== undefined
      ? (req.body.gstin ? String(req.body.gstin).trim().toUpperCase() : null)
      : current.gstin;
    const nextStateCode = req.body.stateCode !== undefined
      ? (req.body.stateCode ? String(req.body.stateCode).trim() : null)
      : current.stateCode;

    if (nextRegType === 'UNREGISTERED' && nextGstin !== null) {
      throw ApiError.unprocessable(
        'UNREGISTERED company registration cannot hold a GSTIN.',
        { code: 'COMPANY_UNREGISTERED_CANNOT_HAVE_GSTIN' }
      );
    }

    if (nextGstin !== null) {
      const gstinState = nextGstin.slice(0, 2);
      if (nextStateCode === null) {
        throw ApiError.unprocessable(
          'stateCode is required alongside company GSTIN and must match GSTIN state prefix.',
          { code: 'COMPANY_STATE_CODE_REQUIRED_WITH_GSTIN' }
        );
      }
      if (nextStateCode !== gstinState) {
        throw ApiError.unprocessable(
          `Company stateCode (${nextStateCode}) does not match GSTIN state prefix (${gstinState}).`,
          { code: 'COMPANY_GSTIN_STATE_MISMATCH' }
        );
      }
      if (nextPan !== null && nextPan !== nextGstin.slice(2, 12)) {
        throw ApiError.unprocessable(
          'Company PAN does not match the PAN embedded in GSTIN.',
          { code: 'COMPANY_GSTIN_PAN_MISMATCH' }
        );
      }
    }

    const [updateRes] = await conn.execute(
      `UPDATE company_settings
       SET legal_name = ?,
           trade_name = ?,
           pan = ?,
           gstin = ?,
           state_code = ?,
           gst_registration_type = ?,
           books_beginning_date_ist = ?,
           lut_number = ?,
           lut_valid_from_ist = ?,
           lut_valid_to_ist = ?,
           version = version + 1,
           updated_at_utc = UTC_TIMESTAMP(3)
       WHERE id = ? AND version = ?;`,
      [
        req.body.legalName !== undefined ? (req.body.legalName ? String(req.body.legalName).trim() : null) : current.legalName,
        req.body.tradeName !== undefined ? (req.body.tradeName ? String(req.body.tradeName).trim() : null) : current.tradeName,
        nextPan,
        nextGstin,
        nextStateCode,
        nextRegType,
        booksDate,
        req.body.lutNumber !== undefined ? (req.body.lutNumber ? String(req.body.lutNumber).trim() : null) : current.lutNumber,
        lutFrom,
        lutTo,
        current.id,
        expectedVersion
      ]
    );
    if (updateRes.affectedRows !== 1) {
      throw ApiError.conflict('Company settings were modified concurrently; refresh and retry.');
    }

    const updated = await accountingFoundationModel.getCompanySettings(conn, false);
    await authModel.createAuditLog(conn, {
      actorUserId: actor.id,
      eventType: 'COMPANY_SETTINGS_IDENTITY_UPDATE',
      outcome: 'SUCCESS',
      metadata: {
        gstRegistrationType: updated.gstRegistrationType,
        stateCode: updated.stateCode,
        hasGstin: Boolean(updated.gstin)
      }
    });
    return { statusCode: 200, body: { settings: updated } };
  });
};

const listBranchTaxProfiles = async (actor, query) => {
  const filters = {
    branchId: query.branchId || null,
    page: query.page !== undefined ? Number(query.page) : 0,
    size: query.size !== undefined ? Number(query.size) : 100
  };
  const allowedBranchIds = assertOrgOrBranchReadScope(actor, filters.branchId);
  if (allowedBranchIds !== null) {
    filters.allowedBranchIds = allowedBranchIds;
  }
  return accountingFoundationModel.listBranchTaxProfilesPaginated(pool, filters);
};

const upsertBranchTaxProfile = async (req) => {
  const actor = req.auth.user;
  const branchId = req.params.branchId;
  return runAtomicCommand(req, async (conn) => {
    await assertBranchWritableByActor(conn, actor, branchId);
    const [existingRows] = await conn.execute(
      'SELECT * FROM branch_tax_profiles WHERE branch_id = ? LIMIT 1 FOR UPDATE;',
      [branchId]
    );
    const current = existingRows[0] || null;

    if (current && current.gstin && req.body.gstin !== undefined && (!req.body.gstin || String(req.body.gstin).trim() === '')) {
      throw ApiError.conflict('Existing branch GSTIN cannot be cleared.', { code: 'BRANCH_GSTIN_CLEAR_FORBIDDEN' });
    }
    if (current && current.state_code && req.body.stateCode !== undefined && (!req.body.stateCode || String(req.body.stateCode).trim() === '')) {
      throw ApiError.conflict('Existing branch state code cannot be cleared.', { code: 'BRANCH_STATE_CODE_CLEAR_FORBIDDEN' });
    }

    const currentRegType = current ? current.gst_registration_type : 'UNCONFIGURED';
    const gstRegType = req.body.gstRegistrationType || currentRegType || 'UNCONFIGURED';
    if (current && currentRegType !== 'UNCONFIGURED' && gstRegType === 'UNCONFIGURED') {
      throw ApiError.conflict('Configured branch GST registration type cannot be reverted to UNCONFIGURED.', {
        code: 'BRANCH_GST_REG_REVERT_FORBIDDEN'
      });
    }
    if (current && currentRegType !== 'UNCONFIGURED' && gstRegType !== currentRegType) {
      throw ApiError.conflict('Changing configured branch GST registration type is not supported.', {
        code: 'BRANCH_GST_REG_TRANSITION_UNSUPPORTED'
      });
    }

    const gstin = req.body.gstin !== undefined
      ? (req.body.gstin ? String(req.body.gstin).trim().toUpperCase() : null)
      : (current?.gstin || null);
    const stateCode = req.body.stateCode !== undefined
      ? (req.body.stateCode ? String(req.body.stateCode).trim() : null)
      : (current?.state_code || null);
    const legalName = req.body.legalName !== undefined
      ? (req.body.legalName ? String(req.body.legalName).trim() : null)
      : (current?.legal_name || null);
    const status = req.body.status === 'INACTIVE'
      ? 'INACTIVE'
      : (req.body.status === 'ACTIVE' ? 'ACTIVE' : (current?.status || 'ACTIVE'));

    if (gstRegType === 'UNREGISTERED' && gstin) {
      throw ApiError.unprocessable('UNREGISTERED branch tax profile cannot hold a GSTIN.', {
        code: 'BRANCH_UNREGISTERED_CANNOT_HAVE_GSTIN'
      });
    }
    if (gstRegType === 'UNCONFIGURED' && gstin) {
      throw ApiError.unprocessable('UNCONFIGURED branch tax profile cannot hold a GSTIN.', {
        code: 'BRANCH_UNCONFIGURED_CANNOT_HAVE_GSTIN'
      });
    }
    if (gstin && !stateCode) {
      throw ApiError.unprocessable('Branch stateCode is required when GSTIN is set.', {
        code: 'BRANCH_STATE_CODE_REQUIRED_WITH_GSTIN'
      });
    }
    if (gstin && stateCode && gstin.slice(0, 2) !== stateCode) {
      throw ApiError.unprocessable('Branch GSTIN state prefix must match branch stateCode.', {
        code: 'BRANCH_GSTIN_STATE_MISMATCH'
      });
    }

    if (!current) {
      try {
        await conn.execute(
          `INSERT INTO branch_tax_profiles (
            id, branch_id, gstin, state_code, gst_registration_type, legal_name, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?);`,
          [crypto.randomUUID(), branchId, gstin, stateCode, gstRegType, legalName, status]
        );
      } catch (err) {
        if (err && err.code === 'ER_DUP_ENTRY') {
          throw ApiError.conflict('Branch tax profile version conflict.', {
            code: 'BRANCH_TAX_PROFILE_CONCURRENT_CREATE'
          });
        }
        throw err;
      }
    } else {
      if (req.body.version === undefined || req.body.version === null || req.body.version === '') {
        throw ApiError.unprocessable('Positive integer version is required to update an existing branch tax profile.', {
          code: 'BRANCH_TAX_PROFILE_VERSION_REQUIRED'
        });
      }
      const expectedVersion = Number(req.body.version);
      if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
        throw ApiError.unprocessable('Positive integer version is required.', {
          code: 'BRANCH_TAX_PROFILE_VERSION_INVALID'
        });
      }
      if (expectedVersion !== current.version) {
        throw ApiError.conflict('Branch tax profile version conflict.', {
          code: 'BRANCH_TAX_PROFILE_VERSION_CONFLICT'
        });
      }
      const [updateRes] = await conn.execute(
        `UPDATE branch_tax_profiles
         SET gstin = ?, state_code = ?, gst_registration_type = ?, legal_name = ?, status = ?,
             version = version + 1, updated_at_utc = UTC_TIMESTAMP(3)
         WHERE id = ? AND version = ?;`,
        [gstin, stateCode, gstRegType, legalName, status, current.id, expectedVersion]
      );
      if (updateRes.affectedRows !== 1) {
        throw ApiError.conflict('Branch tax profile version conflict.', {
          code: 'BRANCH_TAX_PROFILE_VERSION_CONFLICT'
        });
      }
    }

    const profiles = await accountingFoundationModel.listBranchTaxProfiles(conn, { branchId });
    await authModel.createAuditLog(conn, {
      actorUserId: actor.id,
      branchId,
      eventType: 'BRANCH_TAX_PROFILE_UPSERT',
      outcome: 'SUCCESS',
      metadata: { branchId, gstRegistrationType: gstRegType, stateCode, status }
    });
    return { statusCode: 200, body: { branchTaxProfile: profiles[0] } };
  });
};

// ---------------------------------------------------------------------------
// 2. Policy Approval Governance
// ---------------------------------------------------------------------------

const listPolicyApprovals = async (query) => {
  return accountingFoundationModel.listPolicyApprovalsPaginated(pool, {
    policyKey: query.policyKey || null,
    page: query.page !== undefined ? Number(query.page) : 0,
    size: query.size !== undefined ? Number(query.size) : 100
  });
};

const approvePolicy = async (req) => {
  const actor = req.auth.user;
  return runAtomicCommand(
    req,
    async (conn) => {
      const policyKey = String(req.body.policyKey).trim().toUpperCase();
      const def = POLICY_DEFINITIONS[policyKey];
      if (!def) {
        throw ApiError.badRequest(`Unsupported policyKey "${policyKey}".`);
      }

      const approvedValue = String(req.body.approvedValue).trim();
      if (!def.allowedFinalValues.includes(approvedValue)) {
        throw ApiError.unprocessable(
          `approvedValue "${approvedValue}" is invalid for ${policyKey}. Allowed final values: ${def.allowedFinalValues.join(', ')}. Provisional/UNCONFIGURED values cannot be approved.`
        );
      }

      const settings = await accountingFoundationModel.getCompanySettings(conn, true);
      if (!settings) throw ApiError.notFound('Company settings not found.');

      const previousRaw = settings[def.propName];
      const previousValue = previousRaw === null || previousRaw === undefined
        ? null
        : typeof previousRaw === 'boolean'
          ? (previousRaw ? '1' : '0')
          : String(previousRaw);

      let effectiveFromFy = null;
      if (req.body.effectiveFromFyId) {
        effectiveFromFy = await accountingFoundationModel.getFinancialYearById(conn, req.body.effectiveFromFyId, true);
        if (!effectiveFromFy) {
          throw ApiError.badRequest('effectiveFromFyId does not reference a valid financial year.');
        }
        if (effectiveFromFy.status !== 'OPEN') {
          throw ApiError.conflict('Cannot apply accounting policy approval to a closed financial year.', {
            code: 'POLICY_EFFECTIVE_FY_CLOSED'
          });
        }
      }

      let secondaryApproverId = null;
      if (req.body.secondaryApprovedByUserId) {
        if (req.body.secondaryApprovedByUserId === actor.id) {
          throw ApiError.unprocessable('Secondary MD/client countersigner must be distinct from the primary approver.');
        }
        const secCtx = await authModel.loadUserAccessContext(conn, req.body.secondaryApprovedByUserId);
        if (!secCtx || secCtx.status !== 'ACTIVE') {
          throw ApiError.badRequest('Secondary approver user must be ACTIVE.');
        }
        secondaryApproverId = secCtx.id;
      }

      const activityStatus = await accountingFoundationModel.detectAccountingActivity(conn);
      const transactionsExisted = activityStatus.hasActivity;
      const targetFyActivity = effectiveFromFy
        ? await accountingFoundationModel.detectFinancialYearActivity(conn, effectiveFromFy.id, true)
        : null;

      const [priorRows] = await conn.execute(
        'SELECT * FROM accounting_policy_approvals WHERE policy_key = ? AND is_current_active = 1 LIMIT 1 FOR UPDATE;',
        [policyKey]
      );
      const priorActive = priorRows[0] || null;

      const isStructuralChange =
        STRUCTURAL_POLICY_KEYS.has(policyKey) &&
        (!priorActive || priorActive.approved_value !== approvedValue || previousValue !== approvedValue);

      if (transactionsExisted && isStructuralChange) {
        if (!effectiveFromFy) {
          throw ApiError.conflict(
            `Structural policy ${policyKey} requires an eligible future OPEN effectiveFromFyId once accounting activity exists (${activityStatus.reasons.join(', ')}).`,
            { code: 'STRUCTURAL_POLICY_EFFECTIVE_FY_REQUIRED' }
          );
        }

        if (priorActive && priorActive.effective_from_fy_id && priorActive.effective_from_fy_id === effectiveFromFy.id) {
          throw ApiError.conflict(
            `Structural policy ${policyKey} cannot be modified within the same financial year (${effectiveFromFy.code}) once accounting activity exists.`,
            { code: 'STRUCTURAL_POLICY_SAME_FY_INELIGIBLE' }
          );
        }

        if (targetFyActivity && targetFyActivity.hasActivity) {
          throw ApiError.conflict(
            `Selected effective financial year (${effectiveFromFy.code}) already has accounting activity (${targetFyActivity.reasons.join(', ')}) and cannot accept a structural policy change.`,
            { code: 'STRUCTURAL_POLICY_FY_ALREADY_ACTIVE' }
          );
        }

        const activeFys = await accountingFoundationModel.listFinancialYearsWithActivity(conn);
        const blockingActiveFy = activeFys.find(
          (fy) => fy.id !== effectiveFromFy.id && fy.endDateIst >= effectiveFromFy.startDateIst
        );
        if (blockingActiveFy) {
          throw ApiError.conflict(
            `Structural policy ${policyKey} cannot apply retroactively to ${effectiveFromFy.code} while later/overlapping financial year ${blockingActiveFy.code} already has accounting activity.`,
            { code: 'STRUCTURAL_POLICY_RETROACTIVE_FY_INELIGIBLE' }
          );
        }

        if (priorActive && priorActive.effective_from_fy_id) {
          const priorFy = await accountingFoundationModel.getFinancialYearById(conn, priorActive.effective_from_fy_id, false);
          if (priorFy && priorFy.endDateIst >= effectiveFromFy.startDateIst) {
            throw ApiError.conflict(
              `Structural policy ${policyKey} effectiveFromFyId (${effectiveFromFy.code}) must start after previously approved FY (${priorFy.code}).`,
              { code: 'STRUCTURAL_POLICY_RETROACTIVE_PRIOR_FY' }
            );
          }
        }
      }

      const newApprovalId = crypto.randomUUID();
      if (priorActive) {
        await conn.execute(
          `UPDATE accounting_policy_approvals
           SET is_current_active = 0,
               superseded_by_approval_id = ?,
               superseded_at_utc = UTC_TIMESTAMP(3)
           WHERE id = ? AND is_current_active = 1;`,
          [newApprovalId, priorActive.id]
        );

        await authModel.createAuditLog(conn, {
          actorUserId: actor.id,
          eventType: 'ACCOUNTING_POLICY_SUPERSEDED',
          outcome: 'SUCCESS',
          metadata: {
            policyKey,
            supersededApprovalId: priorActive.id,
            supersededByApprovalId: newApprovalId,
            previousApprovedValue: priorActive.approved_value,
            newApprovedValue: approvedValue
          }
        });
      }

      await conn.execute(
        `INSERT INTO accounting_policy_approvals (
          id, policy_key, previous_value, approved_value,
          approved_by_user_id, approver_role_code, approver_permission_key,
          approved_at_utc, approval_reference_no, ca_signoff_name, ca_membership_or_firm, approval_notes,
          secondary_approved_by_user_id, secondary_approved_at_utc,
          effective_from_fy_id, transactions_existed_at_change, is_current_active
        ) VALUES (?, ?, ?, ?, ?, ?, 'accounting.policies.approve', UTC_TIMESTAMP(3), ?, ?, ?, ?, ?, ?, ?, ?, 1);`,
        [
          newApprovalId,
          policyKey,
          previousValue,
          approvedValue,
          actor.id,
          actor.role.code,
          String(req.body.approvalReferenceNo).trim(),
          req.body.caSignoffName ? String(req.body.caSignoffName).trim() : null,
          req.body.caMembershipOrFirm ? String(req.body.caMembershipOrFirm).trim() : null,
          String(req.body.approvalNotes).trim(),
          secondaryApproverId,
          secondaryApproverId ? new Date().toISOString().slice(0, 23).replace('T', ' ') : null,
          effectiveFromFy ? effectiveFromFy.id : null,
          transactionsExisted ? 1 : 0
        ]
      );

      // Sync company_settings only for this explicitly approved policy key
      const sqlColValue =
        policyKey === 'ACCT-04' || policyKey === 'ACCT-08'
          ? Number(approvedValue)
          : approvedValue;
      await conn.execute(
        `UPDATE company_settings
         SET \`${def.settingColumn}\` = ?,
             version = version + 1,
             updated_at_utc = UTC_TIMESTAMP(3)
         WHERE id = ?;`,
        [sqlColValue, settings.id]
      );

      await authModel.createAuditLog(conn, {
        actorUserId: actor.id,
        eventType: 'ACCOUNTING_POLICY_APPROVED',
        outcome: 'SUCCESS',
        metadata: {
          approvalId: newApprovalId,
          policyKey,
          previousValue,
          approvedValue,
          approvalReferenceNo: String(req.body.approvalReferenceNo).trim(),
          transactionsExisted
        }
      });

      const allForKey = await accountingFoundationModel.listPolicyApprovals(conn, { policyKey });
      const createdRecord = allForKey.find((a) => a.id === newApprovalId);
      const updatedSettings = await accountingFoundationModel.getCompanySettings(conn, false);
      return {
        statusCode: 201,
        body: { approval: createdRecord, settings: updatedSettings }
      };
    },
    { requireKey: true }
  );
};

// ---------------------------------------------------------------------------
// 3. Financial Years & Accounting Periods
// ---------------------------------------------------------------------------

const listFinancialYears = async (query) => {
  return accountingFoundationModel.listFinancialYearsPaginated(pool, {
    status: query.status || undefined,
    page: query.page !== undefined ? Number(query.page) : 0,
    size: query.size !== undefined ? Number(query.size) : 100
  });
};

const createFinancialYear = async (req) => {
  const actor = req.auth.user;
  return runAtomicCommand(req, async (conn) => {
    const code = String(req.body.code).trim().toUpperCase();
    const startDate = parseStrictDateOrThrow(req.body.startDateIst, 'startDateIst');
    const endDate = parseStrictDateOrThrow(req.body.endDateIst, 'endDateIst');
    if (endDate < startDate) {
      throw ApiError.unprocessable('Financial year endDateIst cannot precede startDateIst.');
    }

    // Serialize concurrent FY creations via singleton company_settings lock (avoids empty-range gap-lock races)
    const settings = await accountingFoundationModel.getCompanySettings(conn, true);
    if (!settings) {
      throw ApiError.notFound('Company settings not initialized.');
    }

    const [dupCode] = await conn.execute('SELECT id FROM financial_years WHERE code = ? LIMIT 1 FOR UPDATE;', [code]);
    if (dupCode.length > 0) {
      throw ApiError.conflict(`Financial year code "${code}" already exists.`, {
        code: 'FY_CODE_DUPLICATE'
      });
    }

    const [overlap] = await conn.execute(
      'SELECT id, code FROM financial_years WHERE start_date_ist <= ? AND end_date_ist >= ? LIMIT 1 FOR UPDATE;',
      [endDate, startDate]
    );
    if (overlap.length > 0) {
      throw ApiError.conflict(`Financial year dates overlap existing FY "${overlap[0].code}".`, {
        code: 'FY_DATES_OVERLAP'
      });
    }

    const id = crypto.randomUUID();
    await conn.execute(
      'INSERT INTO financial_years (id, code, start_date_ist, end_date_ist, status) VALUES (?, ?, ?, ?, \'OPEN\');',
      [id, code, startDate, endDate]
    );
    const fy = await accountingFoundationModel.getFinancialYearById(conn, id);

    await authModel.createAuditLog(conn, {
      actorUserId: actor.id,
      eventType: 'FINANCIAL_YEAR_CREATE',
      outcome: 'SUCCESS',
      metadata: { fyId: id, code, startDate, endDate }
    });
    return { statusCode: 201, body: { financialYear: fy } };
  });
};

const updateFinancialYear = async (req) => {
  const actor = req.auth.user;
  const fyId = req.params.fyId;
  return runAtomicCommand(req, async (conn) => {
    const settings = await accountingFoundationModel.getCompanySettings(conn, true);
    const current = await accountingFoundationModel.getFinancialYearById(conn, fyId, true);
    if (!current) throw ApiError.notFound('Financial year not found.');
    if (current.status === 'CLOSED') {
      throw ApiError.conflict('Closed financial years cannot be modified.', {
        code: 'FY_CLOSED_IMMUTABLE'
      });
    }
    const expectedVersion = Number(req.body.version);
    if (expectedVersion !== current.version) {
      throw ApiError.conflict('Financial year version mismatch.', {
        code: 'FY_VERSION_CONFLICT'
      });
    }

    const code = req.body.code ? String(req.body.code).trim().toUpperCase() : current.code;
    const startDate = req.body.startDateIst ? parseStrictDateOrThrow(req.body.startDateIst, 'startDateIst') : current.startDateIst;
    const endDate = req.body.endDateIst ? parseStrictDateOrThrow(req.body.endDateIst, 'endDateIst') : current.endDateIst;
    if (endDate < startDate) {
      throw ApiError.unprocessable('Financial year endDateIst cannot precede startDateIst.', {
        code: 'FY_INVALID_DATE_RANGE'
      });
    }

    const datesChanged = startDate !== current.startDateIst || endDate !== current.endDateIst;
    if (datesChanged) {
      if (settings && settings.openingBalancesStatus === 'LOCKED_BALANCED') {
        throw ApiError.conflict('Financial year dates cannot be changed after opening balances are LOCKED_BALANCED.', {
          code: 'FY_DATES_LOCKED_OPENING_BALANCES'
        });
      }

      const [childPeriods] = await conn.execute(
        'SELECT id, period_code, start_date_ist, end_date_ist, status FROM accounting_periods WHERE financial_year_id = ? FOR UPDATE;',
        [fyId]
      );
      const lockedOrClosedPeriod = childPeriods.find((p) => p.status !== 'OPEN');
      if (lockedOrClosedPeriod) {
        throw ApiError.conflict(
          `Financial year dates cannot be changed because period "${lockedOrClosedPeriod.period_code}" is ${lockedOrClosedPeriod.status}.`,
          { code: 'FY_DATES_IMMUTABLE_PERIOD_LOCKED', periodCode: lockedOrClosedPeriod.period_code }
        );
      }

      const orphanedPeriod = childPeriods.find(
        (p) => p.start_date_ist < startDate || p.end_date_ist > endDate
      );
      if (orphanedPeriod) {
        throw ApiError.conflict(
          `Proposed FY dates (${startDate} to ${endDate}) exclude child accounting period "${orphanedPeriod.period_code}" (${orphanedPeriod.start_date_ist} to ${orphanedPeriod.end_date_ist}).`,
          { code: 'FY_DATES_CONFLICT_PERIODS', periodCode: orphanedPeriod.period_code }
        );
      }

      const [obRows] = await conn.execute(
        'SELECT id, as_of_date_ist FROM ledger_opening_balances WHERE financial_year_id = ? FOR UPDATE;',
        [fyId]
      );
      const outOfRangeOb = obRows.find(
        (ob) => ob.as_of_date_ist < startDate || ob.as_of_date_ist > endDate
      );
      if (outOfRangeOb) {
        throw ApiError.conflict(
          `Proposed FY dates (${startDate} to ${endDate}) exclude existing opening balance dated ${outOfRangeOb.as_of_date_ist}.`,
          { code: 'FY_DATES_CONFLICT_OPENING_BALANCES', asOfDateIst: outOfRangeOb.as_of_date_ist }
        );
      }

      // Check policy approvals / operational activity bound to this FY before mutating dates
      const [fyApprovals] = await conn.execute(
        'SELECT id FROM accounting_policy_approvals WHERE effective_from_fy_id = ? LIMIT 1 FOR UPDATE;',
        [fyId]
      );
      if (fyApprovals.length > 0) {
        throw ApiError.conflict(
          'Financial year dates cannot be changed once accounting policy approvals reference this financial year.',
          { code: 'FY_DATES_REFERENCED_BY_POLICY_APPROVAL' }
        );
      }
    }

    const [dupCode] = await conn.execute('SELECT id FROM financial_years WHERE code = ? AND id <> ? LIMIT 1;', [code, fyId]);
    if (dupCode.length > 0) {
      throw ApiError.conflict(`Financial year code "${code}" already exists.`, {
        code: 'FY_CODE_DUPLICATE'
      });
    }

    const [overlap] = await conn.execute(
      'SELECT id, code FROM financial_years WHERE id <> ? AND start_date_ist <= ? AND end_date_ist >= ? LIMIT 1 FOR UPDATE;',
      [fyId, endDate, startDate]
    );
    if (overlap.length > 0) {
      throw ApiError.conflict(`Financial year dates overlap existing FY "${overlap[0].code}".`, {
        code: 'FY_DATES_OVERLAP'
      });
    }

    const [updateResult] = await conn.execute(
      'UPDATE financial_years SET code = ?, start_date_ist = ?, end_date_ist = ?, version = version + 1, updated_at_utc = UTC_TIMESTAMP(3) WHERE id = ? AND version = ?;',
      [code, startDate, endDate, fyId, expectedVersion]
    );
    if (updateResult.affectedRows !== 1) {
      throw ApiError.conflict('Financial year version conflict.', {
        code: 'FY_VERSION_CONFLICT'
      });
    }
    const updated = await accountingFoundationModel.getFinancialYearById(conn, fyId);
    await authModel.createAuditLog(conn, {
      actorUserId: actor.id,
      eventType: 'FINANCIAL_YEAR_UPDATE',
      outcome: 'SUCCESS',
      metadata: { fyId, code, startDate, endDate }
    });
    return { statusCode: 200, body: { financialYear: updated } };
  });
};

const listAccountingPeriods = async (query) => {
  return accountingFoundationModel.listAccountingPeriodsPaginated(pool, {
    financialYearId: query.financialYearId || undefined,
    status: query.status || undefined,
    page: query.page !== undefined ? Number(query.page) : 0,
    size: query.size !== undefined ? Number(query.size) : 100
  });
};

const createAccountingPeriod = async (req) => {
  const actor = req.auth.user;
  return runAtomicCommand(req, async (conn) => {
    const fy = await accountingFoundationModel.getFinancialYearById(conn, req.body.financialYearId, true);
    if (!fy) throw ApiError.badRequest('Invalid financialYearId.');
    if (fy.status !== 'OPEN') throw ApiError.conflict('Cannot add periods to a closed financial year.');

    const periodCode = String(req.body.periodCode).trim().toUpperCase();
    const startDate = parseStrictDateOrThrow(req.body.startDateIst, 'startDateIst');
    const endDate = parseStrictDateOrThrow(req.body.endDateIst, 'endDateIst');
    if (endDate < startDate) throw ApiError.unprocessable('Period endDateIst cannot precede startDateIst.');
    if (startDate < fy.startDateIst || endDate > fy.endDateIst) {
      throw ApiError.unprocessable(`Period dates must fall inside parent financial year (${fy.startDateIst} to ${fy.endDateIst}).`);
    }

    const [dup] = await conn.execute(
      'SELECT id FROM accounting_periods WHERE financial_year_id = ? AND period_code = ? LIMIT 1 FOR UPDATE;',
      [fy.id, periodCode]
    );
    if (dup.length > 0) {
      throw ApiError.conflict(`Period code "${periodCode}" already exists in FY ${fy.code}.`, {
        code: 'PERIOD_CODE_DUPLICATE'
      });
    }

    const [overlap] = await conn.execute(
      'SELECT id, period_code FROM accounting_periods WHERE financial_year_id = ? AND start_date_ist <= ? AND end_date_ist >= ? LIMIT 1 FOR UPDATE;',
      [fy.id, endDate, startDate]
    );
    if (overlap.length > 0) {
      throw ApiError.conflict(`Period dates overlap existing period "${overlap[0].period_code}".`, {
        code: 'PERIOD_DATES_OVERLAP'
      });
    }

    const id = crypto.randomUUID();
    await conn.execute(
      'INSERT INTO accounting_periods (id, financial_year_id, period_code, start_date_ist, end_date_ist, status) VALUES (?, ?, ?, ?, ?, \'OPEN\');',
      [id, fy.id, periodCode, startDate, endDate]
    );
    const period = await accountingFoundationModel.getAccountingPeriodById(conn, id);
    await authModel.createAuditLog(conn, {
      actorUserId: actor.id,
      eventType: 'ACCOUNTING_PERIOD_CREATE',
      outcome: 'SUCCESS',
      metadata: { periodId: id, financialYearId: fy.id, periodCode }
    });
    return { statusCode: 201, body: { period } };
  });
};

const updateAccountingPeriod = async (req) => {
  const actor = req.auth.user;
  const periodId = req.params.periodId;
  return runAtomicCommand(req, async (conn) => {
    const initial = await accountingFoundationModel.getAccountingPeriodById(conn, periodId, false);
    if (!initial) throw ApiError.notFound('Accounting period not found.');

    // Canonical lock order matching updateFinancialYear & createAccountingPeriod:
    // financial_years -> accounting_periods (ORDER BY id ASC).
    const fy = await accountingFoundationModel.getFinancialYearById(conn, initial.financialYearId, true);
    if (!fy) throw ApiError.notFound('Financial year not found.');

    const [fyPeriodRows] = await conn.execute(
      'SELECT id, period_code, start_date_ist, end_date_ist FROM accounting_periods WHERE financial_year_id = ? ORDER BY id ASC FOR UPDATE;',
      [fy.id]
    );
    const current = await accountingFoundationModel.getAccountingPeriodById(conn, periodId, false);
    if (!current) throw ApiError.notFound('Accounting period not found.');

    const expectedVersion = Number(req.body.version);
    if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
      throw ApiError.unprocessable('Positive integer version is required.');
    }
    if (expectedVersion !== current.version) {
      throw ApiError.conflict('Accounting period version mismatch.');
    }

    if (
      req.body.startDateIst !== undefined
      || req.body.endDateIst !== undefined
      || req.body.periodCode !== undefined
      || req.body.financialYearId !== undefined
    ) {
      throw ApiError.unprocessable('Accounting period dates, code, and financial year cannot be modified after creation.', {
        code: 'PERIOD_IDENTITY_IMMUTABLE'
      });
    }

    if (current.startDateIst < fy.startDateIst || current.endDateIst > fy.endDateIst) {
      throw ApiError.conflict('Accounting period dates fall outside its financial year bounds.', {
        code: 'PERIOD_OUTSIDE_FY_BOUNDS'
      });
    }

    const overlappingSibling = fyPeriodRows.find((row) => {
      if (row.id === current.id) return false;
      const sibStart = String(row.start_date_ist).slice(0, 10);
      const sibEnd = String(row.end_date_ist).slice(0, 10);
      return sibStart <= current.endDateIst && sibEnd >= current.startDateIst;
    });
    if (overlappingSibling) {
      throw ApiError.conflict('Accounting period overlaps another period in the same financial year.', {
        code: 'PERIOD_OVERLAP_CONFLICT'
      });
    }

    if (fy.status === 'CLOSED') {
      throw ApiError.conflict('Cannot modify periods of a closed financial year.', {
        code: 'FY_CLOSED_IMMUTABLE'
      });
    }

    const nextStatus = req.body.status || current.status;
    if (current.status === 'CLOSED' && nextStatus !== 'CLOSED') {
      throw ApiError.conflict('Closed accounting periods cannot be reopened directly.', {
        code: 'PERIOD_CLOSED_IMMUTABLE'
      });
    }

    if (current.status === 'SOFT_LOCKED' && nextStatus === 'OPEN') {
      const vouchersSchema = await accountingFoundationModel.inspectOptionalTableColumns(conn, 'vouchers');
      if (vouchersSchema.exists) {
        const requiredCols = ['voucher_date_ist', 'status'];
        const missingColumns = requiredCols.filter((col) => !vouchersSchema.columns.has(col));
        if (missingColumns.length > 0) {
          throw ApiError.conflict(
            'Cannot reopen soft-locked accounting period: vouchers table exists without expected voucher_date_ist/status columns.',
            { code: 'VOUCHER_SCHEMA_INCOMPLETE', table: 'vouchers', missingColumns }
          );
        }
        const [postedRows] = await conn.execute(
          `SELECT id FROM vouchers
           WHERE voucher_date_ist >= ? AND voucher_date_ist <= ? AND status = 'POSTED'
           LIMIT 1 FOR UPDATE;`,
          [current.startDateIst, current.endDateIst]
        );
        if (postedRows.length > 0) {
          throw ApiError.conflict('Cannot reopen a soft-locked period that contains posted vouchers.', {
            code: 'PERIOD_REOPEN_BLOCKED_POSTED_ACTIVITY'
          });
        }
      }
    }

    const [updateRes] = await conn.execute(
      `UPDATE accounting_periods
       SET status = ?,
           locked_at_utc = CASE WHEN ? = 'OPEN' THEN NULL ELSE COALESCE(locked_at_utc, UTC_TIMESTAMP(3)) END,
           locked_by_user_id = CASE WHEN ? = 'OPEN' THEN NULL ELSE COALESCE(locked_by_user_id, ?) END,
           version = version + 1,
           updated_at_utc = UTC_TIMESTAMP(3)
       WHERE id = ? AND version = ?;`,
      [nextStatus, nextStatus, nextStatus, actor.id, periodId, expectedVersion]
    );
    if (updateRes.affectedRows !== 1) {
      throw ApiError.conflict('Accounting period version mismatch.');
    }

    const updated = await accountingFoundationModel.getAccountingPeriodById(conn, periodId);
    await authModel.createAuditLog(conn, {
      actorUserId: actor.id,
      eventType: 'ACCOUNTING_PERIOD_UPDATE',
      outcome: 'SUCCESS',
      metadata: { periodId, status: nextStatus }
    });
    return { statusCode: 200, body: { period: updated } };
  });
};

// ---------------------------------------------------------------------------
// 4. Tax Rates, Account Groups & Ledgers
// ---------------------------------------------------------------------------

const listTaxRates = async (query) => {
  return accountingFoundationModel.listTaxRatesPaginated(pool, {
    status: query.status || undefined,
    taxability: query.taxability || undefined,
    page: query.page !== undefined ? Number(query.page) : 0,
    size: query.size !== undefined ? Number(query.size) : 100
  });
};

const createTaxRate = async (req) => {
  const actor = req.auth.user;
  return runAtomicCommand(req, async (conn) => {
    const code = String(req.body.code).trim().toUpperCase();
    const [dup] = await conn.execute('SELECT id FROM tax_rates WHERE code = ? LIMIT 1;', [code]);
    if (dup.length > 0) throw ApiError.conflict(`Tax rate code "${code}" already exists.`);

    const gst = parseMoneyNonNegative(req.body.gstRatePct, 'gstRatePct');
    const cgst = parseMoneyNonNegative(req.body.cgstRatePct, 'cgstRatePct');
    const sgst = parseMoneyNonNegative(req.body.sgstRatePct, 'sgstRatePct');
    const igst = parseMoneyNonNegative(req.body.igstRatePct, 'igstRatePct');
    const cess = parseMoneyNonNegative(req.body.cessPct !== undefined ? req.body.cessPct : '0.0000', 'cessPct');

    if (req.body.taxability === 'TAXABLE') {
      if (cgst.scaled + sgst.scaled !== gst.scaled || igst.scaled !== gst.scaled) {
        throw ApiError.unprocessable('For TAXABLE rates, cgstRatePct + sgstRatePct and igstRatePct must equal gstRatePct.');
      }
    } else if (gst.scaled !== 0n || cgst.scaled !== 0n || sgst.scaled !== 0n || igst.scaled !== 0n) {
      throw ApiError.unprocessable('Non-taxable GST rates must have 0% tax percentages.');
    }

    const id = crypto.randomUUID();
    await conn.execute(
      `INSERT INTO tax_rates (
        id, code, name, hsn_sac_default, supply_type, taxability,
        gst_rate_pct, cgst_rate_pct, sgst_rate_pct, igst_rate_pct, cess_pct, is_system, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?);`,
      [
        id,
        code,
        String(req.body.name).trim(),
        req.body.hsnSacDefault ? String(req.body.hsnSacDefault).trim() : null,
        req.body.supplyType || 'GOODS',
        req.body.taxability,
        gst.formatted,
        cgst.formatted,
        sgst.formatted,
        igst.formatted,
        cess.formatted,
        req.body.status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE'
      ]
    );

    const taxRate = await accountingFoundationModel.getTaxRateById(conn, id);
    await authModel.createAuditLog(conn, {
      actorUserId: actor.id,
      eventType: 'TAX_RATE_CREATE',
      outcome: 'SUCCESS',
      metadata: { taxRateId: id, code, gstRatePct: gst.formatted }
    });
    return { statusCode: 201, body: { taxRate } };
  });
};

const updateTaxRate = async (req) => {
  const actor = req.auth.user;
  const taxRateId = req.params.taxRateId;
  return runAtomicCommand(req, async (conn) => {
    const immutableTaxFields = [
      'code', 'supplyType', 'taxability', 'gstRatePct', 'cgstRatePct',
      'sgstRatePct', 'igstRatePct', 'cessPct', 'cessRatePct', 'effectiveFrom', 'effectiveTo'
    ];
    if (immutableTaxFields.some((field) => req.body[field] !== undefined)) {
      throw ApiError.unprocessable('Tax rate percentages, supply type, and taxability cannot be edited on an existing tax rate; create a new tax rate instead.', {
        code: 'TAX_RATE_IMMUTABLE_FIELDS'
      });
    }

    const current = await accountingFoundationModel.getTaxRateById(conn, taxRateId, true);
    if (!current) throw ApiError.notFound('Tax rate not found.');
    const expectedVersion = Number(req.body.version);
    if (expectedVersion !== current.version) throw ApiError.conflict('Tax rate version mismatch.');
    if (current.isSystem) throw ApiError.forbidden('System tax rates cannot be modified.');

    const nextName = req.body.name ? String(req.body.name).trim() : current.name;
    const nextStatus = req.body.status === 'INACTIVE' ? 'INACTIVE' : (req.body.status === 'ACTIVE' ? 'ACTIVE' : current.status);
    const hsnSac = req.body.hsnSacDefault !== undefined
      ? (req.body.hsnSacDefault ? String(req.body.hsnSacDefault).trim() : null)
      : current.hsnSacDefault;

    if (current.status === 'ACTIVE' && nextStatus === 'INACTIVE') {
      const [activeItems] = await conn.execute(
        'SELECT id FROM items WHERE tax_rate_id = ? AND status = ? LIMIT 1 FOR UPDATE;',
        [taxRateId, 'ACTIVE']
      );
      if (activeItems.length > 0) {
        throw ApiError.conflict('Cannot deactivate a tax rate referenced by active items.', {
          code: 'TAX_RATE_IN_USE_ITEMS'
        });
      }
      const voucherLinesSchema = await accountingFoundationModel.inspectOptionalTableColumns(conn, 'voucher_lines');
      if (voucherLinesSchema.exists) {
        if (!voucherLinesSchema.columns.has('tax_rate_id')) {
          throw ApiError.conflict(
            'Cannot deactivate tax rate: voucher_lines table exists without required tax_rate_id column.',
            { code: 'TAX_RATE_REF_SCHEMA_INCOMPLETE', table: 'voucher_lines', missingColumns: ['tax_rate_id'] }
          );
        }
        const [txRefs] = await conn.execute(
          'SELECT id FROM voucher_lines WHERE tax_rate_id = ? LIMIT 1 FOR UPDATE;',
          [taxRateId]
        );
        if (txRefs.length > 0) {
          throw ApiError.conflict('Cannot deactivate a tax rate referenced by posted transactions.', {
            code: 'TAX_RATE_IN_USE_TRANSACTIONS'
          });
        }
      }
    }

    const [updateRes] = await conn.execute(
      `UPDATE tax_rates
       SET name = ?, hsn_sac_default = ?, status = ?, version = version + 1, updated_at_utc = UTC_TIMESTAMP(3)
       WHERE id = ? AND version = ?;`,
      [nextName, hsnSac, nextStatus, taxRateId, expectedVersion]
    );
    if (updateRes.affectedRows !== 1) {
      throw ApiError.conflict('Tax rate version mismatch.');
    }

    const updated = await accountingFoundationModel.getTaxRateById(conn, taxRateId);
    await authModel.createAuditLog(conn, {
      actorUserId: actor.id,
      eventType: 'TAX_RATE_UPDATE',
      outcome: 'SUCCESS',
      metadata: { taxRateId, status: nextStatus }
    });
    return { statusCode: 200, body: { taxRate: updated } };
  });
};

const listAccountGroups = async (query) => {
  return accountingFoundationModel.listAccountGroupsPaginated(pool, {
    status: query.status || undefined,
    primaryNature: query.primaryNature || undefined,
    page: query.page !== undefined ? Number(query.page) : 0,
    size: query.size !== undefined ? Number(query.size) : 100
  });
};

const createAccountGroup = async (req) => {
  const actor = req.auth.user;
  return runAtomicCommand(req, async (conn) => {
    const code = String(req.body.code).trim().toUpperCase();
    const [dup] = await conn.execute('SELECT id FROM account_groups WHERE code = ? LIMIT 1;', [code]);
    if (dup.length > 0) throw ApiError.conflict(`Account group code "${code}" already exists.`);

    let parent = null;
    if (req.body.parentId) {
      // Top-down lock order: parent account group FOR UPDATE before inserting child group.
      parent = await accountingFoundationModel.getAccountGroupById(conn, req.body.parentId, true);
      if (!parent || parent.status !== 'ACTIVE') throw ApiError.badRequest('Parent account group is invalid or inactive.');
      if (parent.primaryNature !== req.body.primaryNature) {
        throw ApiError.unprocessable(`Child group primaryNature must match parent primaryNature (${parent.primaryNature}).`);
      }
    }

    const id = crypto.randomUUID();
    await conn.execute(
      `INSERT INTO account_groups (
        id, code, name, parent_id, primary_nature, normal_balance, affects_gross_profit, is_system, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'ACTIVE');`,
      [
        id,
        code,
        String(req.body.name).trim(),
        parent ? parent.id : null,
        req.body.primaryNature,
        req.body.normalBalance,
        req.body.affectsGrossProfit ? 1 : 0
      ]
    );
    const group = await accountingFoundationModel.getAccountGroupById(conn, id);
    await authModel.createAuditLog(conn, {
      actorUserId: actor.id,
      eventType: 'ACCOUNT_GROUP_CREATE',
      outcome: 'SUCCESS',
      metadata: { groupId: id, code }
    });
    return { statusCode: 201, body: { accountGroup: group } };
  });
};

const updateAccountGroup = async (req) => {
  const actor = req.auth.user;
  const groupId = req.params.groupId;
  return runAtomicCommand(req, async (conn) => {
    const immutableGroupFields = ['code', 'parentId', 'primaryNature', 'normalBalance', 'affectsGrossProfit'];
    if (immutableGroupFields.some((field) => req.body[field] !== undefined)) {
      throw ApiError.unprocessable('Account group code, hierarchy parent, primary nature, and normal balance cannot be modified after creation.', {
        code: 'ACCOUNT_GROUP_IMMUTABLE_FIELDS'
      });
    }

    const initial = await accountingFoundationModel.getAccountGroupById(conn, groupId, false);
    if (!initial) throw ApiError.notFound('Account group not found.');

    // Strict top-down lock order (parent group -> target group -> active child groups -> ledgers -> opening balances)
    // eliminates deadlock when reactivating a child concurrently with parent deactivation.
    let parentGroup = null;
    if (initial.parentId && req.body.status === 'ACTIVE') {
      parentGroup = await accountingFoundationModel.getAccountGroupById(conn, initial.parentId, true);
    }

    const current = await accountingFoundationModel.getAccountGroupById(conn, groupId, true);
    if (!current) throw ApiError.notFound('Account group not found.');
    const expectedVersion = Number(req.body.version);
    if (expectedVersion !== current.version) throw ApiError.conflict('Account group version mismatch.');
    if (current.isSystem) throw ApiError.forbidden('System account groups cannot be modified.');

    const name = req.body.name ? String(req.body.name).trim() : current.name;
    const status = req.body.status === 'INACTIVE' ? 'INACTIVE' : (req.body.status === 'ACTIVE' ? 'ACTIVE' : current.status);

    if (current.status === 'INACTIVE' && status === 'ACTIVE' && current.parentId) {
      if (!parentGroup || parentGroup.status !== 'ACTIVE') {
        throw ApiError.conflict('Cannot activate an account group while its parent account group is inactive.', {
          code: 'ACCOUNT_GROUP_PARENT_INACTIVE'
        });
      }
    }

    if (current.status === 'ACTIVE' && status === 'INACTIVE') {
      const [childRefs] = await conn.execute(
        'SELECT id FROM account_groups WHERE parent_id = ? AND status = ? LIMIT 1 FOR UPDATE;',
        [groupId, 'ACTIVE']
      );
      if (childRefs.length > 0) {
        throw ApiError.conflict('Cannot deactivate an account group that has active child account groups.', {
          code: 'ACCOUNT_GROUP_IN_USE_CHILDREN'
        });
      }

      const [ledgerRefs] = await conn.execute(
        'SELECT id FROM ledgers WHERE group_id = ? AND status = ? LIMIT 1 FOR UPDATE;',
        [groupId, 'ACTIVE']
      );
      if (ledgerRefs.length > 0) {
        throw ApiError.conflict('Cannot deactivate an account group that has active ledgers.', {
          code: 'ACCOUNT_GROUP_IN_USE_LEDGERS'
        });
      }

      const [obRefs] = await conn.execute(
        `SELECT lob.id
         FROM ledger_opening_balances lob
         INNER JOIN ledgers l ON l.id = lob.ledger_id
         WHERE l.group_id = ?
         LIMIT 1 FOR UPDATE;`,
        [groupId]
      );
      if (obRefs.length > 0) {
        throw ApiError.conflict('Cannot deactivate an account group whose ledgers have opening balances.', {
          code: 'ACCOUNT_GROUP_IN_USE_OPENING_BALANCES'
        });
      }
    }

    const [updateRes] = await conn.execute(
      'UPDATE account_groups SET name = ?, status = ?, version = version + 1, updated_at_utc = UTC_TIMESTAMP(3) WHERE id = ? AND version = ?;',
      [name, status, groupId, expectedVersion]
    );
    if (updateRes.affectedRows !== 1) {
      throw ApiError.conflict('Account group version mismatch.');
    }

    const updated = await accountingFoundationModel.getAccountGroupById(conn, groupId);
    await authModel.createAuditLog(conn, {
      actorUserId: actor.id,
      eventType: 'ACCOUNT_GROUP_UPDATE',
      outcome: 'SUCCESS',
      metadata: { groupId, status }
    });
    return { statusCode: 200, body: { accountGroup: updated } };
  });
};

const listLedgers = async (actor, query) => {
  const filters = {
    status: query.status || undefined,
    groupId: query.groupId || undefined,
    branchId: query.branchId || undefined,
    ledgerRole: query.ledgerRole || undefined,
    search: query.search || undefined,
    page: query.page !== undefined ? Number(query.page) : 0,
    size: query.size !== undefined ? Number(query.size) : 100
  };
  const allowedBranchIds = assertOrgOrBranchReadScope(actor, filters.branchId);
  if (allowedBranchIds !== null) {
    filters.allowedBranchIds = allowedBranchIds;
  }
  return accountingFoundationModel.listLedgers(pool, filters);
};

const validateLedgerRoleGroupAndParty = async (conn, { group, ledgerRole, partyType, partyId, branchId }) => {
  if (partyType !== 'NONE' && !partyId) {
    throw ApiError.unprocessable('partyId is required when partyType is not NONE.', {
      code: 'LEDGER_PARTY_ID_REQUIRED'
    });
  }
  if (partyType === 'NONE' && partyId) {
    throw ApiError.unprocessable('partyId must be null when partyType is NONE.', {
      code: 'LEDGER_PARTY_ID_FORBIDDEN'
    });
  }

  if (ledgerRole === 'CASH' || ledgerRole === 'BANK') {
    if (group.primaryNature !== 'ASSET') {
      throw ApiError.unprocessable(`Ledger role "${ledgerRole}" must belong to an ASSET account group (got ${group.primaryNature}).`, {
        code: 'LEDGER_ROLE_NATURE_MISMATCH'
      });
    }
    if (partyType !== 'NONE') {
      throw ApiError.unprocessable(`Ledger role "${ledgerRole}" cannot carry a partyType (${partyType}).`, {
        code: 'LEDGER_ROLE_PARTY_MISMATCH'
      });
    }
  } else if (ledgerRole === 'PAYABLE_SUPPLIER') {
    if (group.primaryNature !== 'LIABILITY') {
      throw ApiError.unprocessable(`Ledger role "PAYABLE_SUPPLIER" must belong to a LIABILITY account group (got ${group.primaryNature}).`, {
        code: 'LEDGER_ROLE_NATURE_MISMATCH'
      });
    }
    if (partyType !== 'SUPPLIER') {
      throw ApiError.unprocessable('Ledger role "PAYABLE_SUPPLIER" requires partyType "SUPPLIER" and an active supplier partyId.', {
        code: 'LEDGER_ROLE_PARTY_MISMATCH'
      });
    }
  } else if (ledgerRole === 'RECEIVABLE_CUSTOMER') {
    if (group.primaryNature !== 'ASSET') {
      throw ApiError.unprocessable(`Ledger role "RECEIVABLE_CUSTOMER" must belong to an ASSET account group (got ${group.primaryNature}).`, {
        code: 'LEDGER_ROLE_NATURE_MISMATCH'
      });
    }
    if (partyType !== 'FARM' && partyType !== 'FARMER') {
      throw ApiError.unprocessable('Ledger role "RECEIVABLE_CUSTOMER" requires partyType "FARM" or "FARMER".', {
        code: 'LEDGER_ROLE_PARTY_MISMATCH'
      });
    }
  } else if (partyType !== 'NONE') {
    throw ApiError.unprocessable(`Party-linked ledgers (${partyType}) cannot use ledger role "${ledgerRole}".`, {
      code: 'LEDGER_ROLE_PARTY_MISMATCH'
    });
  }

  if (partyType === 'SUPPLIER') {
    const [supRows] = await conn.execute(
      'SELECT id, branch_id, status FROM suppliers WHERE id = ? LIMIT 1 FOR UPDATE;',
      [partyId]
    );
    const supplier = supRows[0];
    if (!supplier) {
      throw ApiError.unprocessable('Referenced supplier does not exist.', {
        code: 'LEDGER_PARTY_NOT_FOUND'
      });
    }
    if (supplier.status !== 'ACTIVE') {
      throw ApiError.unprocessable('Referenced supplier must be ACTIVE.', {
        code: 'LEDGER_PARTY_INACTIVE'
      });
    }
    if (supplier.branch_id && branchId && supplier.branch_id !== branchId) {
      throw ApiError.unprocessable('Supplier belongs to a different branch than the target ledger branchId.', {
        code: 'LEDGER_PARTY_BRANCH_MISMATCH'
      });
    }
  } else if (partyType === 'FARM') {
    const [farmRows] = await conn.execute(
      'SELECT id, branch_id, status FROM farms WHERE id = ? LIMIT 1 FOR UPDATE;',
      [partyId]
    );
    const farm = farmRows[0];
    if (!farm) {
      throw ApiError.unprocessable('Referenced farm does not exist.', {
        code: 'LEDGER_PARTY_NOT_FOUND'
      });
    }
    if (farm.status !== 'ACTIVE') {
      throw ApiError.unprocessable('Referenced farm must be ACTIVE.', {
        code: 'LEDGER_PARTY_INACTIVE'
      });
    }
    if (branchId && farm.branch_id !== branchId) {
      throw ApiError.unprocessable('Farm belongs to a different branch than the target ledger branchId.', {
        code: 'LEDGER_PARTY_BRANCH_MISMATCH'
      });
    }
  } else if (partyType === 'FARMER') {
    const [userRows] = await conn.execute(
      `SELECT u.id, u.status, u.primary_branch_id, r.code AS role_code
       FROM users u
       INNER JOIN roles r ON r.id = u.role_id
       WHERE u.id = ?
       LIMIT 1 FOR UPDATE;`,
      [partyId]
    );
    const farmerUser = userRows[0];
    if (!farmerUser || farmerUser.role_code !== 'FARMER') {
      throw ApiError.unprocessable('Referenced farmer account does not exist.', {
        code: 'LEDGER_PARTY_NOT_FOUND'
      });
    }
    if (farmerUser.status !== 'ACTIVE') {
      throw ApiError.unprocessable('Referenced farmer account must be ACTIVE.', {
        code: 'LEDGER_PARTY_INACTIVE'
      });
    }
  }
};

const createLedger = async (req) => {
  const actor = req.auth.user;
  return runAtomicCommand(req, async (conn) => {
    const branchId = req.body.branchId || null;
    await assertBranchWritableByActor(conn, actor, branchId);

    // Top-down lock order: lock target account_groups row FOR UPDATE before creating child ledger.
    const group = await accountingFoundationModel.getAccountGroupById(conn, req.body.groupId, true);
    if (!group || group.status !== 'ACTIVE') {
      throw ApiError.badRequest('Selected account group is invalid or inactive.');
    }

    const code = String(req.body.code).trim().toUpperCase();
    const [dup] = await conn.execute('SELECT id FROM ledgers WHERE code = ? LIMIT 1 FOR UPDATE;', [code]);
    if (dup.length > 0) throw ApiError.conflict(`Ledger code "${code}" already exists.`);

    const ledgerRole = req.body.ledgerRole || 'NORMAL';
    const partyType = req.body.partyType || 'NONE';
    const partyId = req.body.partyId || null;

    await validateLedgerRoleGroupAndParty(conn, {
      group,
      ledgerRole,
      partyType,
      partyId,
      branchId
    });

    const isPartySubLedger =
      partyType !== 'NONE' ||
      ledgerRole === 'PAYABLE_SUPPLIER' ||
      ledgerRole === 'RECEIVABLE_CUSTOMER';

    const allowManualPosting =
      req.body.allowManualPosting !== undefined
        ? (req.body.allowManualPosting ? 1 : 0)
        : (isPartySubLedger ? 0 : 1);

    const id = crypto.randomUUID();
    await conn.execute(
      `INSERT INTO ledgers (
        id, group_id, branch_id, code, name, ledger_role, party_type, party_id,
        gstin, state_code, allow_manual_posting, is_system, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?);`,
      [
        id,
        group.id,
        branchId,
        code,
        String(req.body.name).trim(),
        ledgerRole,
        partyType,
        partyId,
        req.body.gstin ? String(req.body.gstin).trim().toUpperCase() : null,
        req.body.stateCode ? String(req.body.stateCode).trim() : null,
        allowManualPosting,
        req.body.status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE'
      ]
    );

    const ledger = await accountingFoundationModel.getLedgerById(conn, id);
    await authModel.createAuditLog(conn, {
      actorUserId: actor.id,
      branchId,
      eventType: 'LEDGER_CREATE',
      outcome: 'SUCCESS',
      metadata: { ledgerId: id, code, ledgerRole: ledger.ledgerRole }
    });
    return { statusCode: 201, body: { ledger } };
  });
};

const assertLedgerCanDeactivate = async (conn, ledgerId) => {
  const [obRefs] = await conn.execute(
    'SELECT id FROM ledger_opening_balances WHERE ledger_id = ? LIMIT 1 FOR UPDATE;',
    [ledgerId]
  );
  if (obRefs.length > 0) {
    throw ApiError.conflict(
      'Ledger cannot be deactivated while referenced by ledger opening balances.',
      { code: 'LEDGER_IN_USE_OPENING_BALANCES' }
    );
  }

  const [supRefs] = await conn.execute(
    "SELECT id FROM suppliers WHERE payable_ledger_id = ? AND status = 'ACTIVE' LIMIT 1 FOR UPDATE;",
    [ledgerId]
  );
  if (supRefs.length > 0) {
    throw ApiError.conflict(
      'Ledger cannot be deactivated while linked as an active supplier payable ledger.',
      { code: 'LEDGER_IN_USE_SUPPLIER' }
    );
  }

  const [itemRefs] = await conn.execute(
    "SELECT id FROM items WHERE (inventory_ledger_id = ? OR expense_cogs_ledger_id = ?) AND status = 'ACTIVE' LIMIT 1 FOR UPDATE;",
    [ledgerId, ledgerId]
  );
  if (itemRefs.length > 0) {
    throw ApiError.conflict(
      'Ledger cannot be deactivated while referenced by active items.',
      { code: 'LEDGER_IN_USE_ITEM' }
    );
  }

  const [vlExists] = await conn.query("SHOW TABLES LIKE 'voucher_lines';");
  if (vlExists.length > 0) {
    const [vlRefs] = await conn.execute(
      'SELECT id FROM voucher_lines WHERE ledger_id = ? LIMIT 1 FOR UPDATE;',
      [ledgerId]
    );
    if (vlRefs.length > 0) {
      throw ApiError.conflict(
        'Ledger cannot be deactivated while referenced by posted or draft voucher lines.',
        { code: 'LEDGER_IN_USE_VOUCHERS' }
      );
    }
  }
};

const updateLedger = async (req) => {
  const actor = req.auth.user;
  const ledgerId = req.params.ledgerId;
  return runAtomicCommand(req, async (conn) => {
    // Enforce org/branch role authorization before looking up or probing target ledger metadata
    assertOrgOrBranchReadScope(actor, null);

    const current = await accountingFoundationModel.getLedgerById(conn, ledgerId, true);
    if (!current) throw ApiError.notFound('Ledger not found.');

    await assertBranchWritableByActor(conn, actor, current.branchId);

    const expectedVersion = Number(req.body.version);
    if (expectedVersion !== current.version) throw ApiError.conflict('Ledger version mismatch.');
    if (current.isSystem) throw ApiError.forbidden('System control ledgers cannot be modified.');

    const name = req.body.name ? String(req.body.name).trim() : current.name;
    const status = req.body.status === 'INACTIVE' ? 'INACTIVE' : (req.body.status === 'ACTIVE' ? 'ACTIVE' : current.status);
    if (current.status !== 'INACTIVE' && status === 'INACTIVE') {
      await assertLedgerCanDeactivate(conn, ledgerId);
    }

    const allowManual = req.body.allowManualPosting !== undefined
      ? (req.body.allowManualPosting ? 1 : 0)
      : (current.allowManualPosting ? 1 : 0);

    const [updateRes] = await conn.execute(
      `UPDATE ledgers
       SET name = ?, status = ?, allow_manual_posting = ?, version = version + 1, updated_at_utc = UTC_TIMESTAMP(3)
       WHERE id = ? AND version = ?;`,
      [name, status, allowManual, ledgerId, expectedVersion]
    );
    if (updateRes.affectedRows !== 1) {
      throw ApiError.conflict('Ledger version mismatch.');
    }
    const updated = await accountingFoundationModel.getLedgerById(conn, ledgerId);
    await authModel.createAuditLog(conn, {
      actorUserId: actor.id,
      branchId: current.branchId,
      eventType: 'LEDGER_UPDATE',
      outcome: 'SUCCESS',
      metadata: { ledgerId, status }
    });
    return { statusCode: 200, body: { ledger: updated } };
  });
};

// ---------------------------------------------------------------------------
// 5. Draft Opening Balance Management (Never unlocks live financial posting)
// ---------------------------------------------------------------------------

const listOpeningBalances = async (actor, query) => {
  const filters = {
    financialYearId: query.financialYearId || undefined,
    branchId: query.branchId || undefined,
    page: query.page !== undefined ? Number(query.page) : 0,
    size: query.size !== undefined ? Number(query.size) : 100
  };
  const allowedBranchIds = assertOrgOrBranchReadScope(actor, filters.branchId);
  if (allowedBranchIds !== null) {
    filters.allowedBranchIds = allowedBranchIds;
  }

  const pageResult = await accountingFoundationModel.listOpeningBalancesPaginated(pool, filters);
  const totalDebitScaled = parseDecimalToScaled(pageResult.totalDebit, MONEY_SCALE);
  const totalCreditScaled = parseDecimalToScaled(pageResult.totalCredit, MONEY_SCALE);
  const settings = await accountingFoundationModel.getCompanySettings(pool, false);
  return {
    openingBalances: pageResult.items,
    openingBalancesStatus: settings?.openingBalancesStatus || 'DRAFT',
    totals: {
      totalDebit: formatScaledToDecimal(totalDebitScaled, MONEY_SCALE),
      totalCredit: formatScaledToDecimal(totalCreditScaled, MONEY_SCALE),
      isBalanced: totalDebitScaled === totalCreditScaled
    },
    pagination: pageResult.pagination
  };
};

const assertLedgerEligibleForOpeningBalance = (ledger) => {
  if (!ledger || ledger.status !== 'ACTIVE') {
    throw ApiError.badRequest('Target ledgerId must refer to an ACTIVE ledger.', {
      code: 'OPENING_BALANCE_LEDGER_INVALID'
    });
  }
  if (ledger.isSystem) {
    throw ApiError.unprocessable(`System control ledger "${ledger.code}" is not eligible for ordinary opening-balance entry.`, {
      code: 'OPENING_BALANCE_INELIGIBLE_SYSTEM_LEDGER'
    });
  }
  if (INELIGIBLE_OPENING_BALANCE_ROLES.has(ledger.ledgerRole)) {
    throw ApiError.unprocessable(`Control ledger role "${ledger.ledgerRole}" is not eligible for ordinary opening-balance entry.`, {
      code: 'OPENING_BALANCE_INELIGIBLE_CONTROL_LEDGER'
    });
  }
  if (ledger.primaryNature === 'INCOME' || ledger.primaryNature === 'EXPENSE') {
    throw ApiError.unprocessable(`P&L ledger "${ledger.code}" (${ledger.primaryNature}) cannot receive ordinary opening balances.`, {
      code: 'OPENING_BALANCE_INELIGIBLE_PL_LEDGER'
    });
  }
  if (
    !ledger.allowManualPosting &&
    ledger.ledgerRole !== 'PAYABLE_SUPPLIER' &&
    ledger.ledgerRole !== 'RECEIVABLE_CUSTOMER'
  ) {
    throw ApiError.unprocessable(`Ledger "${ledger.code}" has manual posting disabled and is ineligible for opening-balance entry.`, {
      code: 'OPENING_BALANCE_MANUAL_POSTING_DISABLED'
    });
  }
};

const upsertOpeningBalanceDraft = async (req) => {
  const actor = req.auth.user;
  return runAtomicCommand(
    req,
    async (conn) => {
      const branchId = req.body.branchId || null;
      await assertBranchWritableByActor(conn, actor, branchId);

      const settings = await accountingFoundationModel.getCompanySettings(conn, true);
      if (settings && settings.openingBalancesStatus === 'LOCKED_BALANCED') {
        throw ApiError.conflict('Opening balances are LOCKED_BALANCED and cannot be edited.', {
          code: 'OPENING_BALANCES_LOCKED'
        });
      }

      const fy = await accountingFoundationModel.getFinancialYearById(conn, req.body.financialYearId, true);
      if (!fy || fy.status !== 'OPEN') {
        throw ApiError.badRequest('Target financialYearId must refer to an OPEN financial year.', {
          code: 'OPENING_BALANCE_FY_INVALID'
        });
      }

      const ledger = await accountingFoundationModel.getLedgerById(conn, req.body.ledgerId, true);
      const isOrgWide = Boolean(actor.role.isWildcardAdmin || actor.role.scopeMode === 'ORGANIZATION');
      if (!isOrgWide && ledger && ledger.branchId && !actor.assignedBranchIds.includes(ledger.branchId)) {
        throw ApiError.forbidden('Access denied outside your assigned branch scope.');
      }

      assertLedgerEligibleForOpeningBalance(ledger);

      if (ledger.branchId && branchId !== ledger.branchId) {
        throw ApiError.unprocessable('Opening balance branchId must match branch-scoped ledger branchId.', {
          code: 'OPENING_BALANCE_LEDGER_BRANCH_MISMATCH'
        });
      }

      const debit = parseMoneyNonNegative(req.body.openingDebit, 'openingDebit');
      const credit = parseMoneyNonNegative(req.body.openingCredit, 'openingCredit');
      if (debit.scaled > 0n && credit.scaled > 0n) {
        throw ApiError.unprocessable('Opening balance must be single-sided (either openingDebit > 0 or openingCredit > 0, never both).', {
          code: 'OPENING_BALANCE_BOTH_SIDES_NONZERO'
        });
      }

      const asOfDate = parseStrictDateOrThrow(req.body.asOfDateIst, 'asOfDateIst');
      if (asOfDate < fy.startDateIst || asOfDate > fy.endDateIst) {
        throw ApiError.unprocessable(
          `asOfDateIst (${asOfDate}) must fall within financial year ${fy.code} (${fy.startDateIst} to ${fy.endDateIst}).`,
          { code: 'OPENING_BALANCE_DATE_OUTSIDE_FY' }
        );
      }

      const scopeBranchKey = branchId || 'ORG';

      const [existing] = await conn.execute(
        'SELECT id, version FROM ledger_opening_balances WHERE financial_year_id = ? AND ledger_id = ? AND scope_branch_key = ? LIMIT 1 FOR UPDATE;',
        [fy.id, ledger.id, scopeBranchKey]
      );

      let targetId;
      if (existing.length === 0) {
        targetId = crypto.randomUUID();
        try {
          await conn.execute(
            `INSERT INTO ledger_opening_balances (
              id, financial_year_id, ledger_id, branch_id, opening_debit, opening_credit, as_of_date_ist, source, created_by_user_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'INITIAL_CUTOVER', ?);`,
            [targetId, fy.id, ledger.id, branchId, debit.formatted, credit.formatted, asOfDate, actor.id]
          );
        } catch (insertErr) {
          if (insertErr.code === 'ER_DUP_ENTRY') {
            throw ApiError.conflict('Opening balance was created concurrently; refresh and retry with version.', {
              code: 'OPENING_BALANCE_CONCURRENT_CREATE'
            });
          }
          throw insertErr;
        }
      } else {
        targetId = existing[0].id;
        if (req.body.version === undefined || req.body.version === null) {
          throw ApiError.unprocessable('version is required when updating an existing opening balance.', {
            code: 'OPENING_BALANCE_VERSION_REQUIRED'
          });
        }
        const expectedVersion = Number(req.body.version);
        if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
          throw ApiError.unprocessable('Positive integer version is required when updating an existing opening balance.', {
            code: 'OPENING_BALANCE_VERSION_INVALID'
          });
        }
        if (expectedVersion !== existing[0].version) {
          throw ApiError.conflict('Opening balance was modified concurrently; refresh latest version and retry.', {
            code: 'OPENING_BALANCE_VERSION_CONFLICT'
          });
        }

        const [updateRes] = await conn.execute(
          `UPDATE ledger_opening_balances
           SET opening_debit = ?, opening_credit = ?, as_of_date_ist = ?, version = version + 1, updated_at_utc = UTC_TIMESTAMP(3)
           WHERE id = ? AND version = ?;`,
          [debit.formatted, credit.formatted, asOfDate, targetId, expectedVersion]
        );
        if (updateRes.affectedRows !== 1) {
          throw ApiError.conflict('Opening balance was modified concurrently; refresh latest version and retry.', {
            code: 'OPENING_BALANCE_VERSION_CONFLICT'
          });
        }
      }

      const rows = await accountingFoundationModel.listOpeningBalances(conn, { financialYearId: fy.id, branchId });
      const saved = rows.find((r) => r.id === targetId);
      await authModel.createAuditLog(conn, {
        actorUserId: actor.id,
        branchId,
        eventType: 'OPENING_BALANCE_DRAFT_UPSERT',
        outcome: 'SUCCESS',
        metadata: { openingBalanceId: targetId, financialYearId: fy.id, ledgerId: ledger.id, scopeBranchKey }
      });
      return { statusCode: 200, body: { openingBalance: saved } };
    },
    { requireKey: true }
  );
};

module.exports = {
  getCompanySettingsSummary,
  updateCompanyIdentitySettings,
  listBranchTaxProfiles,
  upsertBranchTaxProfile,
  listPolicyApprovals,
  approvePolicy,
  listFinancialYears,
  createFinancialYear,
  updateFinancialYear,
  listAccountingPeriods,
  createAccountingPeriod,
  updateAccountingPeriod,
  listTaxRates,
  createTaxRate,
  updateTaxRate,
  listAccountGroups,
  createAccountGroup,
  updateAccountGroup,
  listLedgers,
  createLedger,
  updateLedger,
  listOpeningBalances,
  upsertOpeningBalanceDraft
};
