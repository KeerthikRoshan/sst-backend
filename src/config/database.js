const fs = require('fs');
const mysql = require('mysql2/promise');
const dotenv = require('dotenv');

dotenv.config();

const DEFAULT_SESSION_SQL =
  "SET time_zone = '+00:00', collation_connection = 'utf8mb4_unicode_ci';";

const nonEmpty = (value) =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;

const parsePort = (value, label) => {
  if (value === undefined || value === null || String(value).trim() === '') {
    return undefined;
  }
  const parsed = Number(String(value).trim());
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`Invalid database port for ${label}.`);
  }
  return parsed;
};

const safeDecodeUrlPart = (value, label) => {
  try {
    return decodeURIComponent(value);
  } catch (_) {
    throw new Error(`Invalid percent-encoding in DATABASE_URL ${label}.`);
  }
};

const parseDatabaseUrl = (rawUrl) => {
  const trimmed = nonEmpty(rawUrl);
  if (!trimmed) {
    return {};
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch (_) {
    throw new Error('Invalid DATABASE_URL format.');
  }

  if (parsed.protocol !== 'mysql:') {
    throw new Error('Invalid DATABASE_URL protocol; expected mysql://.');
  }

  const host = nonEmpty(parsed.hostname);
  if (!host) {
    throw new Error('Invalid DATABASE_URL: hostname is required.');
  }

  const port = parsePort(parsed.port, 'DATABASE_URL');
  const user = parsed.username ? safeDecodeUrlPart(parsed.username, 'username') : undefined;
  const password = parsed.password !== '' ? safeDecodeUrlPart(parsed.password, 'password') : undefined;

  const rawPath = parsed.pathname ? parsed.pathname.replace(/^\/+/, '') : '';
  if (rawPath.includes('/')) {
    throw new Error('Invalid DATABASE_URL database path.');
  }
  const database = rawPath ? nonEmpty(safeDecodeUrlPart(rawPath, 'database')) : undefined;

  return { host, port, user, password, database };
};

const resolveSslOption = (overrideSsl) => {
  if (overrideSsl !== undefined) {
    return overrideSsl;
  }

  const rawSsl = nonEmpty(process.env.DB_SSL);
  if (!rawSsl) {
    return undefined;
  }

  const mode = rawSsl.toLowerCase();
  if (mode === 'false' || mode === '0' || mode === 'off' || mode === 'disable') {
    return undefined;
  }

  const caPath = nonEmpty(process.env.DB_SSL_CA_PATH);
  const caOption = caPath ? { ca: fs.readFileSync(caPath, 'utf8') } : {};

  if (mode === 'true' || mode === '1' || mode === 'require') {
    return { rejectUnauthorized: false, ...caOption };
  }
  if (mode === 'strict' || mode === 'verify-ca' || mode === 'verify-full') {
    return { rejectUnauthorized: true, ...caOption };
  }

  throw new Error('Invalid DB_SSL mode. Supported values: false, require, strict.');
};

/**
 * Resolve database connection settings cleanly from explicit overrides, individual DB_*
 * variables, and optional Hostinger DATABASE_URL (with DB_* taking precedence).
 * In production, fails fast on incomplete settings or local XAMPP development defaults.
 *
 * @param {Object} [overrides={}]
 */
const resolveDbConfig = (overrides = {}) => {
  const isProd = process.env.NODE_ENV === 'production';
  const hasExplicitOverrides =
    nonEmpty(overrides.host) !== undefined ||
    nonEmpty(overrides.user) !== undefined ||
    nonEmpty(overrides.database) !== undefined;

  const urlCfg = parseDatabaseUrl(process.env.DATABASE_URL);

  const host =
    nonEmpty(overrides.host) ??
    nonEmpty(process.env.DB_HOST) ??
    urlCfg.host ??
    (isProd && !hasExplicitOverrides ? undefined : '127.0.0.1');

  const port =
    parsePort(overrides.port, 'overrides.port') ??
    parsePort(process.env.DB_PORT, 'DB_PORT') ??
    urlCfg.port ??
    3306;

  const user =
    nonEmpty(overrides.user) ??
    nonEmpty(process.env.DB_USER) ??
    urlCfg.user ??
    (isProd && !hasExplicitOverrides ? undefined : 'root');

  const envPassword =
    typeof process.env.DB_PASSWORD === 'string' ? process.env.DB_PASSWORD : undefined;
  const password =
    overrides.password !== undefined
      ? overrides.password
      : envPassword !== undefined && (envPassword !== '' || urlCfg.password === undefined)
        ? envPassword
        : urlCfg.password ?? (isProd && !hasExplicitOverrides ? undefined : '');

  const database =
    nonEmpty(overrides.database) ??
    nonEmpty(process.env.DB_NAME) ??
    urlCfg.database ??
    (isProd && !hasExplicitOverrides ? undefined : 'sst_poultry_db');

  if (isProd) {
    if (!host || !user || !database || password === undefined || password === '') {
      throw new Error(
        'Production database configuration is incomplete. Configure DB_HOST, DB_PORT, DB_NAME, DB_USER, and DB_PASSWORD (or DATABASE_URL).'
      );
    }
    if (host.toLowerCase() === 'localhost') {
      throw new Error(
        'Production DB_HOST must not be "localhost"; use "127.0.0.1" or the Hostinger database hostname.'
      );
    }
    if (database === 'sst_poultry_db') {
      throw new Error(
        'Production database configuration refused local development default "sst_poultry_db".'
      );
    }
    if (host === '127.0.0.1' && user.toLowerCase() === 'root') {
      throw new Error(
        'Production database configuration refused local XAMPP default root@127.0.0.1.'
      );
    }
  }

  const ssl = resolveSslOption(overrides.ssl);

  return {
    host,
    port,
    user,
    password,
    database,
    ...(ssl !== undefined ? { ssl } : {})
  };
};

/**
 * Create a mysql2/promise connection pool that guarantees UTC (+00:00) session initialization
 * on every physical socket across pool.getConnection(), pool.query(), pool.execute(), and reconnects.
 *
 * @param {Object} [overrides={}]
 */
const createDatabasePool = (overrides = {}) => {
  const {
    initSessionSql = DEFAULT_SESSION_SQL,
    host: _overrideHost,
    port: _overridePort,
    user: _overrideUser,
    password: _overridePassword,
    database: _overrideDatabase,
    ssl: _overrideSsl,
    ...poolExtras
  } = overrides;

  const dbConfig = resolveDbConfig(overrides);

  const targetPool = mysql.createPool({
    ...dbConfig,
    waitForConnections: true,
    connectionLimit: parseInt(process.env.DB_CONNECTION_LIMIT, 10) || 10,
    queueLimit: 0,
    charset: 'utf8mb4_unicode_ci',
    dateStrings: true,
    ...poolExtras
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
  resolveDbConfig,
  createDatabasePool,
  runInTransaction,
  testConnection,
  closePool
};
