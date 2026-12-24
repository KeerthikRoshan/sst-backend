const crypto = require('crypto');
const ApiError = require('../utils/ApiError');

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IDENTIFIER_REGEX = /^[a-zA-Z0-9_]+$/;

/**
 * Validate UUID format for Idempotency-Key header.
 *
 * @param {string} key
 * @returns {string} normalized lowercase UUID
 */
const validateIdempotencyKey = (key) => {
  if (typeof key !== 'string' || !UUID_REGEX.test(key.trim())) {
    throw ApiError.badRequest('Header Idempotency-Key must be a valid UUID.');
  }
  return key.trim().toLowerCase();
};

const canonicalizeJson = (value) => {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalizeJson).join(',')}]`;
  }
  const sortedKeys = Object.keys(value).sort();
  const pairs = sortedKeys.map((k) => `${JSON.stringify(k)}:${canonicalizeJson(value[k])}`);
  return `{${pairs.join(',')}}`;
};

const computeRequestHash = (query = {}, body = {}) => {
  const normQuery = Object.keys(query || {})
    .sort()
    .reduce((acc, k) => {
      acc[k] = query[k];
      return acc;
    }, {});
  const canonicalString = `${canonicalizeJson(normQuery)}|${canonicalizeJson(body || {})}`;
  return crypto.createHash('sha256').update(canonicalString).digest('hex');
};

/**
 * Execute an idempotent command inside a single InnoDB transaction:
 * - Same key + same payload -> replays cached statusCode & response body (isReplay: true)
 * - Same key + different payload -> throws 422 Unprocessable Entity (never replays)
 * - Same key concurrently in-flight -> throws 409 Conflict
 * - Business error or deadlock -> rolls back cleanly and releases connection
 *
 * @param {import('mysql2/promise').Pool} pool
 * @param {Object} options
 * @param {string} options.userId
 * @param {string} options.idempotencyKey
 * @param {string} options.httpMethod
 * @param {string} options.requestPath
 * @param {Object} [options.query={}]
 * @param {Object} [options.body={}]
 * @param {string} [options.tableName='api_idempotency_records']
 * @param {function(import('mysql2/promise').PoolConnection): Promise<{ statusCode?: number, body: Object }>} businessFn
 * @returns {Promise<{ isReplay: boolean, statusCode: number, body: Object }>}
 */
const executeWithIdempotency = async (
  pool,
  {
    userId,
    idempotencyKey,
    httpMethod,
    requestPath,
    query = {},
    body = {},
    tableName = 'api_idempotency_records'
  },
  businessFn
) => {
  if (!IDENTIFIER_REGEX.test(tableName)) {
    throw new Error('Invalid idempotency table identifier.');
  }

  const normalizedKey = validateIdempotencyKey(idempotencyKey);
  const method = String(httpMethod || 'POST').toUpperCase();
  const requestHash = computeRequestHash(query, body);
  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();

    try {
      await conn.execute(
        `INSERT INTO \`${tableName}\` (
          user_id, idempotency_key, http_method, request_path, request_hash,
          response_status, response_body, created_at
        ) VALUES (?, ?, ?, ?, ?, NULL, NULL, UTC_TIMESTAMP(3));`,
        [userId, normalizedKey, method, requestPath, requestHash]
      );
    } catch (insertErr) {
      try {
        await conn.rollback();
      } catch (_) {}

      if (insertErr.code === 'ER_DUP_ENTRY') {
        const [existing] = await pool.execute(
          `SELECT request_hash, response_status, response_body
           FROM \`${tableName}\`
           WHERE user_id = ? AND idempotency_key = ? AND http_method = ? AND request_path = ?
           LIMIT 1;`,
          [userId, normalizedKey, method, requestPath]
        );

        if (existing.length > 0 && existing[0].response_status !== null) {
          if (existing[0].request_hash !== requestHash) {
            throw ApiError.unprocessable(
              'Idempotency-Key reused with a different request payload.'
            );
          }

          let parsedBody = existing[0].response_body;
          if (typeof parsedBody === 'string') {
            try {
              parsedBody = JSON.parse(parsedBody);
            } catch (_) {}
          }

          return {
            isReplay: true,
            statusCode: Number(existing[0].response_status),
            body: parsedBody
          };
        }

        throw ApiError.conflict(
          'A concurrent request with this Idempotency-Key is currently in progress. Please verify outcome before retrying.'
        );
      }

      if (insertErr.code === 'ER_LOCK_WAIT_TIMEOUT' || insertErr.code === 'ER_LOCK_DEADLOCK') {
        throw ApiError.conflict('Concurrent transaction lock conflict. Please retry.');
      }

      throw insertErr;
    }

    const { statusCode = 200, body: responseBody } = await businessFn(conn);

    await conn.execute(
      `UPDATE \`${tableName}\`
       SET response_status = ?, response_body = ?
       WHERE user_id = ? AND idempotency_key = ? AND http_method = ? AND request_path = ?;`,
      [statusCode, JSON.stringify(responseBody), userId, normalizedKey, method, requestPath]
    );

    await conn.commit();

    return {
      isReplay: false,
      statusCode,
      body: responseBody
    };
  } catch (err) {
    try {
      await conn.rollback();
    } catch (_) {}
    if (err.code === 'ER_LOCK_WAIT_TIMEOUT' || err.code === 'ER_LOCK_DEADLOCK') {
      throw ApiError.conflict('Concurrent transaction lock conflict. Please retry.');
    }
    throw err;
  } finally {
    conn.release();
  }
};

module.exports = {
  UUID_REGEX,
  validateIdempotencyKey,
  canonicalizeJson,
  computeRequestHash,
  executeWithIdempotency
};
