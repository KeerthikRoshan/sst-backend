const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2/promise');
const dotenv = require('dotenv');

dotenv.config();

const {
  createDatabasePool,
  runInTransaction,
  testConnection,
  closePool
} = require('../src/config/database');
const { istDateToUtcRange } = require('../src/utils/istDate');

const DB_NAME = process.env.DB_NAME || 'sst_poultry_db';

describe('MariaDB 10.4.32 pool, UTC hooks, IST DB queries & Gate #3 DDL verification', () => {
  let adminConn;
  let testPool;

  before(async () => {
    adminConn = await mysql.createConnection({
      host: process.env.DB_HOST || '127.0.0.1',
      port: parseInt(process.env.DB_PORT, 10) || 3306,
      user: process.env.DB_USER || 'root',
      password: process.env.DB_PASSWORD ?? ''
    });

    await adminConn.query(
      `CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`
    );
    await adminConn.end();
    adminConn = null;

    testPool = createDatabasePool({ database: DB_NAME, connectionLimit: 4 });
  });

  after(async () => {
    if (testPool) {
      await closePool(testPool);
    }
    if (adminConn) {
      await adminConn.end();
    }
  });

  it('Gate #1a: verifies pool.query, pool.execute, pool.getConnection & dateStrings UTC initialization', async () => {
    const ok = await testConnection(testPool);
    assert.equal(ok, true);

    const [qRows] = await testPool.query(
      'SELECT @@session.time_zone AS tz, CAST(123.4500 AS DECIMAL(18,4)) AS amt, UTC_TIMESTAMP() AS utc_now;'
    );
    assert.equal(qRows[0].tz, '+00:00');
    assert.equal(typeof qRows[0].amt, 'string');
    assert.equal(qRows[0].amt, '123.4500');
    assert.equal(typeof qRows[0].utc_now, 'string');

    const [eRows] = await testPool.execute('SELECT @@session.time_zone AS tz, ? AS echo_val;', ['sst']);
    assert.equal(eRows[0].tz, '+00:00');
    assert.equal(eRows[0].echo_val, 'sst');

    const conn = await testPool.getConnection();
    try {
      const [cRows] = await conn.query('SELECT @@session.time_zone AS tz;');
      assert.equal(cRows[0].tz, '+00:00');
    } finally {
      conn.release();
    }
  });

  it('Gate #1b: recovers with UTC re-initialized after physical connection drop', async () => {
    const conn1 = await testPool.getConnection();
    const [t1] = await conn1.query('SELECT CONNECTION_ID() AS id, @@session.time_zone AS tz;');
    assert.equal(t1[0].tz, '+00:00');
    // Forcefully destroy socket so pool must open a replacement connection
    conn1.destroy();

    const conn2 = await testPool.getConnection();
    try {
      const [t2] = await conn2.query('SELECT CONNECTION_ID() AS id, @@session.time_zone AS tz;');
      assert.equal(t2[0].tz, '+00:00');
      assert.notEqual(t2[0].id, t1[0].id);
    } finally {
      conn2.release();
    }
  });

  it('Gate #1c: fails cleanly when UTC session initialization fails and never leaks socket', async () => {
    const badInitPool = createDatabasePool({
      database: DB_NAME,
      connectionLimit: 2,
      initSessionSql: 'SET SESSION invalid_nonexistent_sysvar = 1;'
    });
    try {
      await assert.rejects(() => badInitPool.getConnection());
      await assert.rejects(() => badInitPool.query('SELECT 1;'));
      await assert.rejects(() => badInitPool.execute('SELECT 1;'));
    } finally {
      await closePool(badInitPool);
    }
  });

  it('Gate #2 (SQL): verifies IST half-open interval boundary filtering against UTC DATETIME rows', async () => {
    const tmpTable = '_phase2_ist_boundary_test';
    await testPool.query(`DROP TABLE IF EXISTS \`${tmpTable}\`;`);
    await testPool.query(`
      CREATE TABLE \`${tmpTable}\` (
        id INT AUTO_INCREMENT PRIMARY KEY,
        label VARCHAR(40) NOT NULL,
        occurred_at_utc DATETIME NOT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    try {
      await testPool.execute(
        `INSERT INTO \`${tmpTable}\` (label, occurred_at_utc) VALUES (?, ?), (?, ?), (?, ?), (?, ?);`,
        [
          'before_ist_day', '2026-12-23 18:29:59',
          'ist_start_exact', '2026-12-23 18:30:00',
          'ist_end_before', '2026-12-24 18:29:59',
          'next_ist_midnight', '2026-12-24 18:30:00'
        ]
      );

      const range = istDateToUtcRange('2026-12-24');
      const [rows] = await testPool.execute(
        `SELECT label FROM \`${tmpTable}\`
         WHERE occurred_at_utc >= ? AND occurred_at_utc < ?
         ORDER BY id ASC;`,
        [range.startUtcSql, range.endUtcExclusiveSql]
      );

      assert.deepEqual(
        rows.map((r) => r.label),
        ['ist_start_exact', 'ist_end_before']
      );
    } finally {
      await testPool.query(`DROP TABLE IF EXISTS \`${tmpTable}\`;`);
    }
  });

  it('Gate #3: executes nullable VIRTUAL generated-column uniqueness on live MariaDB 10.4.32', async () => {
    const tmpRevTable = '_phase2_gate3_virtual_unique_test';
    await testPool.query(`DROP TABLE IF EXISTS \`${tmpRevTable}\`;`);
    await testPool.query(`
      CREATE TABLE \`${tmpRevTable}\` (
        id CHAR(36) PRIMARY KEY,
        group_id CHAR(36) NOT NULL,
        revision_no INT NOT NULL,
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        active_group_lock VARCHAR(36) GENERATED ALWAYS AS (
          CASE WHEN is_active = 1 THEN group_id ELSE NULL END
        ) VIRTUAL,
        UNIQUE KEY uq_active_group_lock (active_group_lock)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    try {
      const grp = '11111111-1111-4111-8111-111111111111';

      // Multiple inactive rows with NULL active_group_lock must succeed
      await testPool.execute(
        `INSERT INTO \`${tmpRevTable}\` (id, group_id, revision_no, is_active) VALUES (?, ?, ?, ?), (?, ?, ?, ?);`,
        [
          'aaaa1111-1111-4111-8111-111111111111', grp, 1, 0,
          'aaaa2222-1111-4111-8111-111111111112', grp, 2, 0
        ]
      );

      // First active row succeeds
      await testPool.execute(
        `INSERT INTO \`${tmpRevTable}\` (id, group_id, revision_no, is_active) VALUES (?, ?, ?, ?);`,
        ['aaaa3333-1111-4111-8111-111111111113', grp, 3, 1]
      );

      // Second active row for the same group_id MUST fail with ER_DUP_ENTRY
      await assert.rejects(
        () =>
          testPool.execute(
            `INSERT INTO \`${tmpRevTable}\` (id, group_id, revision_no, is_active) VALUES (?, ?, ?, ?);`,
            ['aaaa4444-1111-4111-8111-111111111114', grp, 4, 1]
          ),
        (err) => err.code === 'ER_DUP_ENTRY'
      );

      // Reopen flow inside transaction: deactivate old active row, then insert new active revision
      await runInTransaction(async (conn) => {
        await conn.execute(
          `SELECT id FROM \`${tmpRevTable}\` WHERE group_id = ? FOR UPDATE;`,
          [grp]
        );
        await conn.execute(
          `UPDATE \`${tmpRevTable}\` SET is_active = 0 WHERE id = ?;`,
          ['aaaa3333-1111-4111-8111-111111111113']
        );
        await conn.execute(
          `INSERT INTO \`${tmpRevTable}\` (id, group_id, revision_no, is_active) VALUES (?, ?, ?, ?);`,
          ['aaaa4444-1111-4111-8111-111111111114', grp, 4, 1]
        );
      }, testPool);

      const [activeRows] = await testPool.execute(
        `SELECT revision_no FROM \`${tmpRevTable}\` WHERE group_id = ? AND is_active = 1;`,
        [grp]
      );
      assert.deepEqual(activeRows.map((r) => r.revision_no), [4]);
    } finally {
      await testPool.query(`DROP TABLE IF EXISTS \`${tmpRevTable}\`;`);
    }
  });
});
