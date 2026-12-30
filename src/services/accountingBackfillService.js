const crypto = require('crypto');
const { pool, runInTransaction } = require('../config/database');
const authModel = require('../models/authModel');

/**
 * Inspect existing Stage 2 suppliers & items for safe idempotent backfill after Migration 007.
 * Never fabricates GSTIN/PAN/HSN/tax_rate/inventory_ledger/COGS mappings and never overwrites
 * existing non-null mappings. Records skipped/ambiguous records transparently.
 *
 * @param {Object} [options={}]
 * @param {boolean} [options.apply=false]
 * @param {boolean} [options.createMissingActiveSupplierLedgers=false]
 * @param {string|null} [options.actorUserId=null]
 */
const runMasterAccountingBackfill = async ({
  apply = false,
  createMissingActiveSupplierLedgers = false,
  actorUserId = null,
  targetPool = pool
} = {}) => {
  return runInTransaction(async (conn) => {
    const summary = {
      applied: Boolean(apply),
      suppliersInspected: 0,
      suppliersAlreadyConfigured: [],
      suppliersBackfilled: [],
      suppliersSkipped: [],
      itemsInspected: 0,
      itemsAlreadyConfigured: [],
      itemsBackfilled: [],
      itemsSkipped: []
    };

    const lockSuffix = apply ? ' FOR UPDATE' : '';

    // Canonical lock order when applying: account_groups -> suppliers -> ledgers -> items
    const [[creditorGroup]] = await conn.execute(
      `SELECT id FROM account_groups WHERE code = 'SUNDRY_CREDITORS' LIMIT 1${lockSuffix};`
    );

    const [suppliers] = await conn.execute(
      `SELECT id, branch_id, code, name, gstin, state_code, payable_ledger_id, status FROM suppliers ORDER BY id ASC${lockSuffix};`
    );
    suppliers.sort((a, b) => String(a.code).localeCompare(String(b.code)));
    summary.suppliersInspected = suppliers.length;

    for (const s of suppliers) {
      if (s.payable_ledger_id) {
        summary.suppliersAlreadyConfigured.push({ supplierId: s.id, code: s.code, payableLedgerId: s.payable_ledger_id });
        continue;
      }

      if (s.status !== 'ACTIVE') {
        summary.suppliersSkipped.push({
          supplierId: s.id,
          code: s.code,
          reason: `INACTIVE_SUPPLIER_NOT_AUTO_BACKFILLED (status=${s.status})`
        });
        continue;
      }

      const [existingPartyLedgers] = await conn.execute(
        `SELECT id, code FROM ledgers WHERE party_type = 'SUPPLIER' AND party_id = ? AND status = 'ACTIVE' ORDER BY id ASC${lockSuffix};`,
        [s.id]
      );

      if (existingPartyLedgers.length === 1) {
        if (apply) {
          const [supLinkRes] = await conn.execute(
            'UPDATE suppliers SET payable_ledger_id = ?, version = version + 1, updated_at_utc = UTC_TIMESTAMP(3) WHERE id = ? AND payable_ledger_id IS NULL;',
            [existingPartyLedgers[0].id, s.id]
          );
          if (supLinkRes.affectedRows !== 1) {
            summary.suppliersSkipped.push({
              supplierId: s.id,
              code: s.code,
              reason: 'CONCURRENTLY_LINKED_SKIPPED'
            });
            continue;
          }
        }
        summary.suppliersBackfilled.push({
          supplierId: s.id,
          code: s.code,
          ledgerId: existingPartyLedgers[0].id,
          ledgerCode: existingPartyLedgers[0].code,
          mode: 'LINKED_EXISTING_PARTY_LEDGER'
        });
        continue;
      }

      if (existingPartyLedgers.length > 1) {
        summary.suppliersSkipped.push({
          supplierId: s.id,
          code: s.code,
          reason: 'AMBIGUOUS_MULTIPLE_ACTIVE_PARTY_LEDGERS'
        });
        continue;
      }

      if (!createMissingActiveSupplierLedgers || !creditorGroup) {
        summary.suppliersSkipped.push({
          supplierId: s.id,
          code: s.code,
          reason: 'LEFT_UNCONFIGURED_PENDING_EXPLICIT_AP_BACKFILL_OR_CLIENT_COA'
        });
        continue;
      }

      const candidateCode = `SUP_${String(s.code).trim().toUpperCase()}`.slice(0, 64);
      const [codeCollision] = await conn.execute(
        `SELECT id FROM ledgers WHERE code = ? LIMIT 1${lockSuffix};`,
        [candidateCode]
      );
      if (codeCollision.length > 0) {
        summary.suppliersSkipped.push({
          supplierId: s.id,
          code: s.code,
          reason: `LEDGER_CODE_COLLISION (${candidateCode})`
        });
        continue;
      }

      if (apply) {
        const ledgerId = crypto.randomUUID();
        await conn.execute(
          `INSERT INTO ledgers (
            id, group_id, branch_id, code, name, ledger_role, party_type, party_id,
            gstin, state_code, allow_manual_posting, is_system, status
          ) VALUES (?, ?, ?, ?, ?, 'PAYABLE_SUPPLIER', 'SUPPLIER', ?, ?, ?, 0, 0, 'ACTIVE');`,
          [
            ledgerId,
            creditorGroup.id,
            s.branch_id || null,
            candidateCode,
            `${s.name} (Supplier AP)`.slice(0, 160),
            s.id,
            s.gstin || null,
            s.state_code || null
          ]
        );
        const [supUpdRes] = await conn.execute(
          'UPDATE suppliers SET payable_ledger_id = ?, version = version + 1, updated_at_utc = UTC_TIMESTAMP(3) WHERE id = ? AND payable_ledger_id IS NULL;',
          [ledgerId, s.id]
        );
        if (supUpdRes.affectedRows !== 1) {
          throw new Error(`Concurrent modification prevented linking supplier "${s.code}".`);
        }
        summary.suppliersBackfilled.push({
          supplierId: s.id,
          code: s.code,
          ledgerId,
          ledgerCode: candidateCode,
          mode: 'CREATED_DETERMINISTIC_SUPPLIER_AP_LEDGER'
        });
      } else {
        summary.suppliersSkipped.push({
          supplierId: s.id,
          code: s.code,
          reason: 'DRY_RUN_NO_CHANGES_APPLIED'
        });
      }
    }

    const [items] = await conn.execute(
      `SELECT id, sku, name, item_type, tax_rate_id, gst_supply_type, taxability, inventory_ledger_id, expense_cogs_ledger_id, status FROM items ORDER BY id ASC${lockSuffix};`
    );
    items.sort((a, b) => String(a.sku).localeCompare(String(b.sku)));
    summary.itemsInspected = items.length;

    for (const item of items) {
      if (item.tax_rate_id && item.inventory_ledger_id && item.expense_cogs_ledger_id) {
        summary.itemsAlreadyConfigured.push({ itemId: item.id, sku: item.sku });
        continue;
      }
      // Never invent GST tax rate, HSN, or item inventory/COGS ledger mappings automatically
      summary.itemsSkipped.push({
        itemId: item.id,
        sku: item.sku,
        itemType: item.item_type,
        reason: 'LEFT_UNCONFIGURED_REQUIRES_CA_TAX_AND_COA_CLASSIFICATION'
      });
    }

    if (apply && (summary.suppliersBackfilled.length > 0 || actorUserId)) {
      await authModel.createAuditLog(conn, {
        actorUserId,
        eventType: 'MIGRATION_007_MASTER_BACKFILL',
        outcome: 'SUCCESS',
        metadata: {
          suppliersBackfilledCount: summary.suppliersBackfilled.length,
          suppliersSkippedCount: summary.suppliersSkipped.length,
          itemsSkippedCount: summary.itemsSkipped.length
        }
      });
    }

    return summary;
  }, targetPool);
};

module.exports = {
  runMasterAccountingBackfill
};
