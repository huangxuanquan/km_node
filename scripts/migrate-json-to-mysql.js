import 'dotenv/config';
import fs from 'fs/promises';
import path from 'path';
import { ensureDatabase, getPool, toMysqlDate } from '../src/db.js';

const storePath = path.resolve('data/store.json');

function nullableDate(value) {
  return value ? toMysqlDate(value) : null;
}

await ensureDatabase();

let raw;
try {
  raw = await fs.readFile(storePath, 'utf8');
} catch {
  console.log('没有找到 data/store.json，无需迁移。');
  process.exit(0);
}

const store = JSON.parse(raw);
const db = getPool();

for (const admin of store.admins || []) {
  await db.query(
    `INSERT INTO admin_users (id, username, password_hash, role, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       password_hash = VALUES(password_hash),
       role = VALUES(role),
       status = VALUES(status),
       updated_at = VALUES(updated_at)`,
    [
      admin.id,
      admin.username,
      admin.passwordHash,
      admin.role || 'super_admin',
      admin.status || 'enabled',
      toMysqlDate(admin.createdAt || new Date()),
      toMysqlDate(admin.updatedAt || new Date())
    ]
  );
}

for (const item of store.licenses || []) {
  await db.query(
    `INSERT INTO license_keys
      (id, key_code, status, duration_type, duration_seconds, starts_at, expires_at, bound_device_id, bound_at, note, deleted_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       status = VALUES(status),
       duration_type = VALUES(duration_type),
       duration_seconds = VALUES(duration_seconds),
       starts_at = VALUES(starts_at),
       expires_at = VALUES(expires_at),
       bound_device_id = VALUES(bound_device_id),
       bound_at = VALUES(bound_at),
       note = VALUES(note),
       deleted_at = VALUES(deleted_at),
       updated_at = VALUES(updated_at)`,
    [
      item.id,
      item.keyCode,
      item.status || 'enabled',
      item.durationType || '1d',
      Number(item.durationSeconds || 86400),
      toMysqlDate(item.startsAt || item.createdAt || new Date()),
      toMysqlDate(item.expiresAt || new Date()),
      item.boundDeviceId || '',
      nullableDate(item.boundAt),
      item.note || '',
      nullableDate(item.deletedAt),
      toMysqlDate(item.createdAt || new Date()),
      toMysqlDate(item.updatedAt || new Date())
    ]
  );
}

for (const log of store.logs || []) {
  await db.query(
    `INSERT INTO license_logs
      (id, license_id, key_code, device_id, action, ip, user_agent, message, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE message = VALUES(message)`,
    [
      log.id,
      log.licenseId || '',
      log.keyCode || '',
      log.deviceId || '',
      log.action || 'legacy',
      log.ip || '',
      log.userAgent || '',
      log.message || '',
      toMysqlDate(log.createdAt || new Date())
    ]
  );
}

await db.end();
console.log('JSON 数据迁移到 MySQL 完成。');
