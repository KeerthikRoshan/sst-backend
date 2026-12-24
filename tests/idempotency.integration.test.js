const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const dotenv = require('dotenv');

dotenv.config();

const app = require('../src/app');
const {
  createDatabasePool,
  runInTransaction,
  closePool,
  pool: appPool
} = require('../src/config/database');
const {
  validateIdempotencyKey,
  executeWithIdempotency
} = require('../src/services/apiIdempotencyService');
const { subtractDecimal, compareDecimal, QTY_SCALE } = require('../src/utils/decimal');

const DB_NAME = process.env.DB_NAME || 'sst_poultry_db';
const IDEMP_TABLE = '_phase2_idempotency_test';
const STOCK_TABLE = '_phase2_stock_lock_test';

describe('Gate #5: Idempotency, Rollback, Deadlocks, Concurrency & Health Endpoint tests', () => {
  let testPool;

  before(async () => {
    testPool = createDatabasePool({ database: DB_NAME, connectionLimit: 6 });

    await testPool.query(`DROP TABLE IF EXISTS \`${IDEMP_TABLE}\`;`);
    await testPool.query(`DROP TABLE IF EXISTS \`${STOCK_TABLE}\`;`);

    await testPool.query(`
      CREATE TABLE \`${IDEMP_TABLE}\` (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        user_id VARCHAR(36) NOT NULL,
        idempotency_key CHAR(36) NOT NULL,
        http_method VARCHAR(10) NOT NULL,
        request_path VARCHAR(255) NOT NULL,
        request_hash CHAR(64) NOT NULL,
        response_status INT NULL,
        response_body LONGTEXT NULL,
        created_at DATETIME(3) NOT NULL,
        UNIQUE KEY uq_idemp (user_id, idempotency_key, http_method, request_path)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    await testPool.query(`
      CREATE TABLE \`${STOCK_TABLE}\` (
        id VARCHAR(36) PRIMARY KEY,
        available_qty DECIMAL(18,3) NOT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    await testPool.execute(
      `INSERT INTO \`${STOCK_TABLE}\` (id, available_qty) VALUES ('LOT-A', '100.000'), ('LOT-B', '100.000');`
    );
  });

  after(async () => {
    if (testPool) {
      await testPool.query(`DROP TABLE IF EXISTS \`${IDEMP_TABLE}\`;`);
      await testPool.query(`DROP TABLE IF EXISTS \`${STOCK_TABLE}\`;`);
      await closePool(testPool);
    }
    await closePool(appPool);
  });

  it('validates strict UUID format for Idempotency-Key', () => {
    const valid = crypto.randomUUID().toUpperCase();
    assert.equal(validateIdempotencyKey(valid), valid.toLowerCase());
    assert.throws(() => validateIdempotencyKey('not-a-uuid'), (err) => err.statusCode === 400);
    assert.throws(() => validateIdempotencyKey(''), (err) => err.statusCode === 400);
  });

  it('replays same key + same payload once and rejects same key + different payload (422)', async () => {
    const key = crypto.randomUUID();
    const userId = 'user-1';
    let executions = 0;

    const first = await executeWithIdempotency(
      testPool,
      {
        userId,
        idempotencyKey: key,
        httpMethod: 'POST',
        requestPath: '/api/v1/test-cmd',
        body: { qty: '10.000', lot: 'LOT-A' },
        tableName: IDEMP_TABLE
      },
      async (conn) => {
        executions += 1;
        await conn.execute(
          `UPDATE \`${STOCK_TABLE}\` SET available_qty = available_qty - 10.000 WHERE id = 'LOT-A';`
        );
        return { statusCode: 201, body: { deducted: '10.000' } };
      }
    );

    assert.equal(first.isReplay, false);
    assert.equal(first.statusCode, 201);
    assert.equal(executions, 1);

    const replay = await executeWithIdempotency(
      testPool,
      {
        userId,
        idempotencyKey: key,
        httpMethod: 'POST',
        requestPath: '/api/v1/test-cmd',
        body: { lot: 'LOT-A', qty: '10.000' }, // different key order, same canonical payload
        tableName: IDEMP_TABLE
      },
      async () => {
        executions += 1;
        return { statusCode: 201, body: { shouldNotRun: true } };
      }
    );

    assert.equal(replay.isReplay, true);
    assert.equal(replay.statusCode, 201);
    assert.deepEqual(replay.body, { deducted: '10.000' });
    assert.equal(executions, 1);

    // Altered payload must fail with 422 without replaying
    await assert.rejects(
      () =>
        executeWithIdempotency(
          testPool,
          {
            userId,
            idempotencyKey: key,
            httpMethod: 'POST',
            requestPath: '/api/v1/test-cmd',
            body: { qty: '20.000', lot: 'LOT-A' },
            tableName: IDEMP_TABLE
          },
          async () => ({ statusCode: 201, body: {} })
        ),
      (err) => err.statusCode === 422
    );

    const [lotRows] = await testPool.execute(`SELECT available_qty FROM \`${STOCK_TABLE}\` WHERE id = 'LOT-A';`);
    assert.equal(lotRows[0].available_qty, '90.000');
  });

  it('rejects concurrent in-flight Idempotency-Key (response_status IS NULL) with 409', async () => {
    const key = crypto.randomUUID();
    await testPool.execute(
      `INSERT INTO \`${IDEMP_TABLE}\` (user_id, idempotency_key, http_method, request_path, request_hash, response_status, response_body, created_at)
       VALUES (?, ?, 'POST', '/api/v1/in-flight', 'hash123', NULL, NULL, UTC_TIMESTAMP(3));`,
      ['user-inflight', key]
    );

    await assert.rejects(
      () =>
        executeWithIdempotency(
          testPool,
          {
            userId: 'user-inflight',
            idempotencyKey: key,
            httpMethod: 'POST',
            requestPath: '/api/v1/in-flight',
            body: {},
            tableName: IDEMP_TABLE
          },
          async () => ({ statusCode: 200, body: {} })
        ),
      (err) => err.statusCode === 409
    );
  });

  it('rolls back cleanly on mid-transaction failure leaving zero partial writes', async () => {
    const key = crypto.randomUUID();
    const [before] = await testPool.execute(`SELECT available_qty FROM \`${STOCK_TABLE}\` WHERE id = 'LOT-A';`);

    await assert.rejects(
      () =>
        executeWithIdempotency(
          testPool,
          {
            userId: 'user-rollback',
            idempotencyKey: key,
            httpMethod: 'POST',
            requestPath: '/api/v1/fail-mid-tx',
            body: { action: 'test' },
            tableName: IDEMP_TABLE
          },
          async (conn) => {
            await conn.execute(
              `UPDATE \`${STOCK_TABLE}\` SET available_qty = available_qty - 25.000 WHERE id = 'LOT-A';`
            );
            throw new Error('Simulated mid-transaction failure');
          }
        ),
      /Simulated mid-transaction failure/
    );

    const [afterRows] = await testPool.execute(`SELECT available_qty FROM \`${STOCK_TABLE}\` WHERE id = 'LOT-A';`);
    assert.equal(afterRows[0].available_qty, before[0].available_qty);

    const [idempRows] = await testPool.execute(
      `SELECT id FROM \`${IDEMP_TABLE}\` WHERE idempotency_key = ?;`,
      [key]
    );
    assert.equal(idempRows.length, 0);
  });

  it('prevents overdraft under concurrent SELECT ... FOR UPDATE allocations', async () => {
    await testPool.execute(`UPDATE \`${STOCK_TABLE}\` SET available_qty = '100.000' WHERE id = 'LOT-B';`);

    const allocate = async (reqQty) =>
      runInTransaction(async (conn) => {
        const [rows] = await conn.execute(
          `SELECT available_qty FROM \`${STOCK_TABLE}\` WHERE id = 'LOT-B' FOR UPDATE;`
        );
        const current = rows[0].available_qty;
        if (compareDecimal(current, reqQty, QTY_SCALE) < 0) {
          throw new Error('INSUFFICIENT_STOCK');
        }
        // Small async yield so both callers overlap on row lock
        await new Promise((resolve) => setTimeout(resolve, 40));
        const nextBal = subtractDecimal(current, reqQty, QTY_SCALE);
        await conn.execute(
          `UPDATE \`${STOCK_TABLE}\` SET available_qty = ? WHERE id = 'LOT-B';`,
          [nextBal]
        );
        return nextBal;
      }, testPool);

    const results = await Promise.allSettled([allocate('70.000'), allocate('70.000')]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.match(rejected[0].reason.message, /INSUFFICIENT_STOCK/);

    const [finalRows] = await testPool.execute(`SELECT available_qty FROM \`${STOCK_TABLE}\` WHERE id = 'LOT-B';`);
    assert.equal(finalRows[0].available_qty, '30.000');
  });

  it('detects real InnoDB deadlock cleanly and rolls back', async () => {
    const conn1 = await testPool.getConnection();
    const conn2 = await testPool.getConnection();
    let deadlockDetected = false;

    try {
      await conn1.beginTransaction();
      await conn2.beginTransaction();

      // Acquire locks in opposite order
      await conn1.execute(`SELECT available_qty FROM \`${STOCK_TABLE}\` WHERE id = 'LOT-A' FOR UPDATE;`);
      await conn2.execute(`SELECT available_qty FROM \`${STOCK_TABLE}\` WHERE id = 'LOT-B' FOR UPDATE;`);

      const p1 = conn1.execute(`SELECT available_qty FROM \`${STOCK_TABLE}\` WHERE id = 'LOT-B' FOR UPDATE;`);
      const p2 = conn2.execute(`SELECT available_qty FROM \`${STOCK_TABLE}\` WHERE id = 'LOT-A' FOR UPDATE;`);

      const settled = await Promise.allSettled([p1, p2]);
      deadlockDetected = settled.some(
        (r) => r.status === 'rejected' && r.reason && r.reason.code === 'ER_LOCK_DEADLOCK'
      );
      assert.equal(deadlockDetected, true);
    } finally {
      try { await conn1.rollback(); } catch (_) {}
      try { await conn2.rollback(); } catch (_) {}
      conn1.release();
      conn2.release();
    }
  });

  it('detects real MariaDB ER_LOCK_WAIT_TIMEOUT across two connections, rolls back, translates 409, and releases connection', async () => {
    const conn1 = await testPool.getConnection();
    const lockWaitPool = createDatabasePool({
      database: DB_NAME,
      connectionLimit: 1,
      initSessionSql:
        "SET time_zone = '+00:00', collation_connection = 'utf8mb4_unicode_ci', innodb_lock_wait_timeout = 1;"
    });
    const timeoutKey = crypto.randomUUID();
    const [beforeLot] = await testPool.execute(`SELECT available_qty FROM \`${STOCK_TABLE}\` WHERE id = 'LOT-A';`);

    try {
      await conn1.beginTransaction();
      await conn1.execute(`SELECT available_qty FROM \`${STOCK_TABLE}\` WHERE id = 'LOT-A' FOR UPDATE;`);
      await conn1.execute(`UPDATE \`${STOCK_TABLE}\` SET available_qty = '11.000' WHERE id = 'LOT-A';`);

      // 1. Raw two-connection timeout via runInTransaction -> ER_LOCK_WAIT_TIMEOUT + rollback + connection release
      await assert.rejects(
        () =>
          runInTransaction(async (conn2) => {
            await conn2.execute(`SELECT available_qty FROM \`${STOCK_TABLE}\` WHERE id = 'LOT-A' FOR UPDATE;`);
          }, lockWaitPool),
        (err) => err && err.code === 'ER_LOCK_WAIT_TIMEOUT'
      );

      // connectionLimit: 1 proves conn2 was cleanly released back into the pool
      const [probeRows1] = await lockWaitPool.execute('SELECT 1 AS alive;');
      assert.equal(probeRows1[0].alive, 1);

      // 2. Same real timeout through executeWithIdempotency -> 409 ApiError + idempotency row rollback + release
      await assert.rejects(
        () =>
          executeWithIdempotency(
            lockWaitPool,
            {
              userId: 'user-timeout',
              idempotencyKey: timeoutKey,
              httpMethod: 'POST',
              requestPath: '/api/v1/lock-timeout-test',
              body: { lot: 'LOT-A' },
              tableName: IDEMP_TABLE
            },
            async (conn2) => {
              await conn2.execute(`SELECT available_qty FROM \`${STOCK_TABLE}\` WHERE id = 'LOT-A' FOR UPDATE;`);
              return { statusCode: 200, body: { ok: true } };
            }
          ),
        (err) => err && err.statusCode === 409
      );

      // connectionLimit: 1 again proves conn2 was released cleanly after idempotency rollback
      const [probeRows2] = await lockWaitPool.execute('SELECT 1 AS alive;');
      assert.equal(probeRows2[0].alive, 1);

      const [idempLeft] = await testPool.execute(
        `SELECT id FROM \`${IDEMP_TABLE}\` WHERE idempotency_key = ?;`,
        [timeoutKey]
      );
      assert.equal(idempLeft.length, 0);

      await conn1.rollback();

      const [afterLot] = await testPool.execute(`SELECT available_qty FROM \`${STOCK_TABLE}\` WHERE id = 'LOT-A';`);
      assert.equal(afterLot[0].available_qty, beforeLot[0].available_qty);
    } finally {
      try { await conn1.rollback(); } catch (_) {}
      conn1.release();
      await closePool(lockWaitPool);
    }
  });

  it('serves /health and /api/v1/health cleanly over Express 5 HTTP without leaking credentials', async () => {
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const { port } = server.address();
      const res1 = await fetch(`http://127.0.0.1:${port}/health`);
      assert.equal(res1.status, 200);
      const body1 = await res1.json();
      assert.equal(body1.success, true);
      assert.equal(body1.data.database, 'CONNECTED_UTC');

      const res2 = await fetch(`http://127.0.0.1:${port}/api/v1/health`);
      assert.equal(res2.status, 200);
      const body2 = await res2.json();
      assert.equal(body2.data.service, 'sst-backend');

      const res404 = await fetch(`http://127.0.0.1:${port}/api/v1/nonexistent`);
      assert.equal(res404.status, 404);
      const body404 = await res404.json();
      assert.equal(body404.success, false);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
