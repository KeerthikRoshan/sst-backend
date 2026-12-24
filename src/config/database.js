const mysql = require('mysql2/promise');
const dotenv = require('dotenv');

dotenv.config();

const DEFAULT_SESSION_SQL =
  "SET time_zone = '+00:00', collation_connection = 'utf8mb4_unicode_ci';";

/**
 * Create a mysql2/promise connection pool that guarantees UTC (+00:00) session initialization
 * on every physical socket across pool.getConnection(), pool.query(), pool.execute(), and reconnects.
 *
 * @param {Object} [overrides={}]
 */
const createDatabasePool = (overrides = {}) => {
  const {
    initSessionSql = DEFAULT_SESSION_SQL,
    ...poolOverrides
  } = overrides;

  const targetPool = mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1',
    port: parseInt(process.env.DB_PORT, 10) || 3306,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD ?? '',
    database: process.env.DB_NAME || 'sst_poultry_db',
    waitForConnections: true,
    connectionLimit: parseInt(process.env.DB_CONNECTION_LIMIT, 10) || 10,
    queueLimit: 0,
    charset: 'utf8mb4_unicode_ci',
    dateStrings: true,
    ...poolOverrides
  });

  const corePool = targetPool.pool;
  const origCoreGetConnection = corePool.getConnection.bind(corePool);

  corePool.getConnection = function wrappedGetConnection(cb) {
    origCoreGetConnection((err, conn) => {
      if (err) {
        return cb(err);
      }

      // Re-verify if connection was never initialized or underlying socket changed/destroyed
      const currentStream = conn.stream;
      const isSameStream =
        conn._utcInitialized === true &&
        conn._utcStreamRef === currentStream &&
        currentStream &&
        !currentStream.destroyed;

      if (isSameStream) {
        return cb(null, conn);
      }

      conn.query(initSessionSql, (initErr) => {
        if (initErr) {
          conn._utcInitialized = false;
          conn._utcStreamRef = null;
          try {
            conn.destroy();
          } catch (_) {
            // Ignore stream destroy errors when disposing an uninitialized socket
          }
          return cb(initErr);
        }

        conn._utcInitialized = true;
        conn._utcStreamRef = conn.stream;
        return cb(null, conn);
      });
    });
  };

  return targetPool;
};

const pool = createDatabasePool();

/**
 * Execute an async callback inside an explicit MySQL/MariaDB transaction lifecycle:
 * getConnection -> beginTransaction -> commit -> rollback on error -> release.
 *
 * @template T
 * @param {function(import('mysql2/promise').PoolConnection): Promise<T>} workFn
 * @param {import('mysql2/promise').Pool} [customPool=pool]
 * @returns {Promise<T>}
 */
const runInTransaction = async (workFn, customPool = pool) => {
  const conn = await customPool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await workFn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    try {
      await conn.rollback();
    } catch (_) {
      // Preserve the original failure when rollback also errors after a disconnect
    }
    throw err;
  } finally {
    conn.release();
  }
};

/**
 * Test database connectivity and verify UTC (+00:00) session timezone initialization.
 * Never logs credentials or connection strings.
 *
 * @param {import('mysql2/promise').Pool} [customPool=pool]
 * @returns {Promise<boolean>}
 */
const testConnection = async (customPool = pool) => {
  let connection;
  try {
    connection = await customPool.getConnection();
    await connection.ping();
    const [tzRows] = await connection.query('SELECT @@session.time_zone AS tz;');
    return tzRows[0]?.tz === '+00:00';
  } catch (error) {
    console.error('[Database] Connection verification failed:', error.code || error.message);
    return false;
  } finally {
    if (connection) {
      connection.release();
    }
  }
};

/**
 * Gracefully close connection pool on process shutdown.
 *
 * @param {import('mysql2/promise').Pool} [customPool=pool]
 * @returns {Promise<void>}
 */
const closePool = async (customPool = pool) => {
  try {
    await customPool.end();
  } catch (error) {
    console.error('[Database] Error closing connection pool:', error.code || error.message);
  }
};

module.exports = {
  DEFAULT_SESSION_SQL,
  pool,
  createDatabasePool,
  runInTransaction,
  testConnection,
  closePool
};
