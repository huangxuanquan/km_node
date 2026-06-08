import { nanoid } from 'nanoid';
import { getPool, toMysqlDate } from '../db.js';

export async function appendLog(payload) {
  const db = getPool();

  await db.query(
    `INSERT INTO license_logs
      (id, license_id, key_code, device_id, action, ip, user_agent, message, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      nanoid(),
      payload.licenseId || '',
      payload.keyCode || '',
      payload.deviceId || '',
      payload.action,
      payload.ip || '',
      payload.userAgent || '',
      payload.message || '',
      toMysqlDate(new Date())
    ]
  );
}
