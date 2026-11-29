import mysql from 'mysql2/promise';
import bcrypt from 'bcryptjs';

// Serverless（Vercel）环境下实例会频繁冷启动，连接池必须开小，否则很快打满 MySQL 的 max_connections
// 注意：非 Vercel 环境（线上 43.136.51.102 / 本地）沿用原来的连接池参数，行为完全不变
const isServerless = Boolean(process.env.VERCEL);

// 云数据库（TiDB Cloud / PlanetScale 等）通常强制 TLS：设置 DB_SSL=1 开启。
// 自建 MySQL（43.136.51.102）不设这个变量，行为与原来完全一致。
const dbSslRaw = String(process.env.DB_SSL || '').toLowerCase();
const useSSL = dbSslRaw === '1' || dbSslRaw === 'true';

const dbConfig = {
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '123456',
  database: process.env.DB_NAME || 'km_admin',
  waitForConnections: true,
  connectionLimit: Number(process.env.DB_POOL_LIMIT || (isServerless ? 2 : 10)),
  namedPlaceholders: true,
  charset: 'utf8mb4',
  ...(isServerless ? { maxIdle: 2, idleTimeout: 10000, connectTimeout: 15000 } : {}),
  ...(useSSL ? { ssl: { minVersion: 'TLSv1.2' } } : {})
};

let pool;

export function getPool() {
  if (!pool) {
    pool = mysql.createPool(dbConfig);
  }
  return pool;
}

export async function ensureDatabase() {
  const bootstrap = await mysql.createConnection({
    host: dbConfig.host,
    port: dbConfig.port,
    user: dbConfig.user,
    password: dbConfig.password,
    charset: 'utf8mb4',
    ...(useSSL ? { ssl: { minVersion: 'TLSv1.2' } } : {})
  });

  await bootstrap.query(
    `CREATE DATABASE IF NOT EXISTS \`${dbConfig.database}\` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
  );
  await bootstrap.end();

  const db = getPool();

  await db.query(`
    CREATE TABLE IF NOT EXISTS admin_users (
      id VARCHAR(32) PRIMARY KEY,
      username VARCHAR(64) NOT NULL UNIQUE,
      password_hash VARCHAR(255) NOT NULL,
      role VARCHAR(32) NOT NULL DEFAULT 'super_admin',
      status VARCHAR(16) NOT NULL DEFAULT 'enabled',
      created_at DATETIME NOT NULL,
      updated_at DATETIME NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS license_keys (
      id VARCHAR(32) PRIMARY KEY,
      key_code VARCHAR(64) NOT NULL UNIQUE,
      status VARCHAR(16) NOT NULL DEFAULT 'enabled',
      duration_type VARCHAR(32) NOT NULL,
      duration_seconds BIGINT NOT NULL,
      starts_at DATETIME NULL,
      expires_at DATETIME NULL,
      bound_device_id VARCHAR(255) NOT NULL DEFAULT '',
      bound_at DATETIME NULL,
      note VARCHAR(500) NOT NULL DEFAULT '',
      category VARCHAR(20) NOT NULL DEFAULT '',
      deleted_at DATETIME NULL,
      created_at DATETIME NOT NULL,
      updated_at DATETIME NOT NULL,
      INDEX idx_license_key_code (key_code),
      INDEX idx_license_status (status),
      INDEX idx_license_deleted_at (deleted_at),
      INDEX idx_license_bound_device_id (bound_device_id),
      INDEX idx_license_category (category)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await db.query('ALTER TABLE license_keys MODIFY starts_at DATETIME NULL, MODIFY expires_at DATETIME NULL');

  // 兼容老库：补 category 字段（PC 卡密管理按类型隔离数据用）
  const [categoryColumn] = await db.query(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'license_keys' AND COLUMN_NAME = 'category' LIMIT 1`,
    [dbConfig.database]
  );
  if (categoryColumn.length === 0) {
    await db.query("ALTER TABLE license_keys ADD COLUMN category VARCHAR(20) NOT NULL DEFAULT '' AFTER note");
    await db.query('ALTER TABLE license_keys ADD INDEX idx_license_category (category)');
  }

  await db.query(`
    CREATE TABLE IF NOT EXISTS license_logs (
      id VARCHAR(32) PRIMARY KEY,
      license_id VARCHAR(32) NOT NULL DEFAULT '',
      key_code VARCHAR(64) NOT NULL DEFAULT '',
      device_id VARCHAR(255) NOT NULL DEFAULT '',
      action VARCHAR(64) NOT NULL,
      ip VARCHAR(64) NOT NULL DEFAULT '',
      user_agent VARCHAR(500) NOT NULL DEFAULT '',
      message VARCHAR(500) NOT NULL DEFAULT '',
      created_at DATETIME NOT NULL,
      INDEX idx_log_key_code (key_code),
      INDEX idx_log_device_id (device_id),
      INDEX idx_log_created_at (created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS deploy_checks (
      id VARCHAR(32) PRIMARY KEY,
      title VARCHAR(100) NOT NULL DEFAULT '',
      created_at DATETIME NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await ensureDefaultAdmin();
}

async function ensureDefaultAdmin() {
  const db = getPool();
  const username = process.env.ADMIN_USERNAME || 'admin';
  const password = process.env.ADMIN_PASSWORD || 'admin123';
  const [rows] = await db.query('SELECT id FROM admin_users WHERE username = ? LIMIT 1', [username]);

  if (rows.length > 0) {
    return;
  }

  const now = toMysqlDate(new Date());
  const passwordHash = await bcrypt.hash(password, 10);

  await db.query(
    `INSERT INTO admin_users
      (id, username, password_hash, role, status, created_at, updated_at)
     VALUES (?, ?, ?, 'super_admin', 'enabled', ?, ?)`,
    ['admin_1', username, passwordHash, now, now]
  );
}

export function toMysqlDate(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  const pad = (num) => String(num).padStart(2, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate())
  ].join('-') + ' ' + [
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds())
  ].join(':');
}

export function fromMysqlDate(value) {
  if (!value) return '';
  return new Date(value).toISOString();
}

export function mapLicense(row) {
  return {
    id: row.id,
    keyCode: row.key_code,
    status: row.status,
    durationType: row.duration_type,
    durationSeconds: Number(row.duration_seconds),
    startsAt: fromMysqlDate(row.starts_at),
    expiresAt: fromMysqlDate(row.expires_at),
    boundDeviceId: row.bound_device_id || '',
    boundAt: fromMysqlDate(row.bound_at),
    note: row.note || '',
    category: row.category || '',
    deletedAt: fromMysqlDate(row.deleted_at),
    createdAt: fromMysqlDate(row.created_at),
    updatedAt: fromMysqlDate(row.updated_at)
  };
}

export function mapLog(row) {
  return {
    id: row.id,
    licenseId: row.license_id || '',
    keyCode: row.key_code || '',
    deviceId: row.device_id || '',
    category: row.category || '',
    action: row.action,
    ip: row.ip || '',
    userAgent: row.user_agent || '',
    message: row.message || '',
    createdAt: fromMysqlDate(row.created_at)
  };
}
