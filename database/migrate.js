const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const mysql = require('mysql2/promise');
const dotenv = require('dotenv');
const { resolveDbConfig } = require('../src/config/database');

dotenv.config();

const computeSha256 = (content) =>
  crypto.createHash('sha256').update(content, 'utf8').digest('hex');

/**
 * Run sequential versioned SQL migrations against the target database.
 * Connects directly to pre-created databases first (no global CREATE DATABASE permission required),
 * and only auto-creates missing databases in non-production environments.
 * Records SHA-256 checksums inside schema_migrations; failed SQL never marks a migration applied.
 *
 * @param {Object} [options={}]
 * @returns {Promise<{ applied: string[], skipped: string[] }>}
 */
const runMigrations = async (options = {}) => {
  const dbConfig = resolveDbConfig({
    host: options.host,
    port: options.port,
    user: options.user,
    password: options.password,
    database: options.database,
    ssl: options.ssl
  });

  const dbName = dbConfig.database;
  const migrationsDir = options.migrationsDir || path.join(__dirname, 'migrations');
  const logger = options.silent ? () => {} : console.log;

  let connection;
  const applied = [];
  const skipped = [];

  try {
    try {
      connection = await mysql.createConnection({
        ...dbConfig,
        database: dbName,
        multipleStatements: true
      });
    } catch (connectErr) {
      if (connectErr.code !== 'ER_BAD_DB_ERROR' || process.env.NODE_ENV === 'production') {
        throw connectErr;
      }

      const { database: _omitDatabase, ...serverConfig } = dbConfig;
      connection = await mysql.createConnection({
        ...serverConfig,
        multipleStatements: true
      });
      await connection.query(
        `CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`
      );
      await connection.query(`USE \`${dbName}\`;`);
    }

    await connection.query("SET time_zone = '+00:00', collation_connection = 'utf8mb4_unicode_ci';");

    await connection.query(`
      CREATE TABLE IF NOT EXISTS \`schema_migrations\` (
        \`id\` INT AUTO_INCREMENT PRIMARY KEY,
        \`name\` VARCHAR(255) NOT NULL UNIQUE,
        \`checksum_sha256\` CHAR(64) NOT NULL,
        \`applied_at_utc\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    if (!fs.existsSync(migrationsDir)) {
      logger('[Migration] No migrations directory found.');
      return { applied, skipped };
    }

    const files = fs
      .readdirSync(migrationsDir)
      .filter((file) => file.endsWith('.sql'))
      .sort();

    for (const file of files) {
      const sqlContent = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      const checksum = computeSha256(sqlContent);

      const [rows] = await connection.execute(
        'SELECT `id`, `checksum_sha256` FROM `schema_migrations` WHERE `name` = ? LIMIT 1;',
        [file]
      );

      if (rows.length > 0) {
        if (rows[0].checksum_sha256 !== checksum) {
          throw new Error(
            `Migration checksum mismatch for already-applied file "${file}". Create a new sequential migration instead of modifying applied SQL.`
          );
        }
        skipped.push(file);
        continue;
      }

      logger(`[Migration] Applying ${file}...`);
      try {
        await connection.query(sqlContent);
      } catch (migErr) {
        const wrapped = new Error(`Migration failed in ${file}: ${migErr.message}`);
        wrapped.cause = migErr;
        wrapped.code = migErr.code;
        wrapped.failedFile = file;
        throw wrapped;
      }
      await connection.execute(
        'INSERT INTO `schema_migrations` (`name`, `checksum_sha256`, `applied_at_utc`) VALUES (?, ?, UTC_TIMESTAMP(3));',
        [file, checksum]
      );
      applied.push(file);
      logger(`[Migration] Applied ${file}.`);
    }

    return { applied, skipped };
  } finally {
    if (connection) {
      await connection.end();
    }
  }
};

if (require.main === module) {
  runMigrations()
    .then((res) => {
      console.log(`[Migration] Complete. Applied: ${res.applied.length}, Skipped: ${res.skipped.length}`);
      process.exit(0);
    })
    .catch((err) => {
      console.error('[Migration Error]:', err.message);
      process.exit(1);
    });
}

module.exports = {
  runMigrations,
  computeSha256
};
