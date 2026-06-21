import dayjs from 'dayjs';
import { getPool, mapLicense, toMysqlDate } from '../db.js';
import { computeExpiresAt } from './license.js';

export async function activateLicenseForDevice(keyCode, deviceId) {
  const db = getPool();
  const conn = await db.getConnection();

  try {
    await conn.beginTransaction();

    const [rows] = await conn.query(
      'SELECT * FROM license_keys WHERE key_code = ? AND deleted_at IS NULL LIMIT 1 FOR UPDATE',
      [keyCode]
    );

    if (rows.length === 0) {
      await conn.rollback();
      return { error: 'NOT_FOUND' };
    }

    const license = mapLicense(rows[0]);

    if (license.status === 'disabled') {
      await conn.rollback();
      return { error: 'DISABLED', license };
    }

    if (license.boundAt && license.expiresAt && dayjs().isAfter(dayjs(license.expiresAt))) {
      await conn.rollback();
      return { error: 'EXPIRED', license };
    }

    if (license.boundDeviceId && license.boundDeviceId !== deviceId) {
      await conn.rollback();
      return { error: 'DEVICE_MISMATCH', license };
    }

    if (!license.boundDeviceId) {
      const now = new Date();
      const nowSql = toMysqlDate(now);
      const isFirstBinding = !license.boundAt;
      const startsAt = isFirstBinding ? now.toISOString() : license.startsAt;
      const expiresAt = isFirstBinding
        ? computeExpiresAt(now, license.durationSeconds)
        : license.expiresAt;

      if (isFirstBinding) {
        await conn.query(
          `UPDATE license_keys
           SET bound_device_id = ?, bound_at = ?, starts_at = ?, expires_at = ?, updated_at = ?
           WHERE id = ?`,
          [deviceId, nowSql, nowSql, toMysqlDate(expiresAt), nowSql, license.id]
        );
      } else {
        await conn.query(
          'UPDATE license_keys SET bound_device_id = ?, updated_at = ? WHERE id = ?',
          [deviceId, nowSql, license.id]
        );
      }

      license.boundDeviceId = deviceId;
      license.boundAt = isFirstBinding ? now.toISOString() : license.boundAt;
      license.startsAt = startsAt;
      license.expiresAt = expiresAt;
      license.updatedAt = now.toISOString();
    }

    await conn.commit();
    return { license };
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}
