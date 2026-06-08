import { Router } from 'express';
import dayjs from 'dayjs';
import { getPool, mapLicense, toMysqlDate } from '../db.js';
import { normalizeKeyCode, publicLicense } from '../utils/license.js';
import { appendLog } from '../utils/log.js';

const router = Router();

router.post('/verify', async (req, res) => {
  const { key, deviceId, appVersion = '', platform = '' } = req.body || {};
  const keyCode = normalizeKeyCode(key);
  const normalizedDeviceId = String(deviceId || '').trim();

  if (!keyCode || !normalizedDeviceId) {
    return res.status(400).json({
      success: false,
      code: 'BAD_REQUEST',
      message: '请输入卡密和设备ID'
    });
  }

  const db = getPool();
  const [rows] = await db.query('SELECT * FROM license_keys WHERE key_code = ? AND deleted_at IS NULL LIMIT 1', [keyCode]);
  const row = rows[0];
  const baseLog = {
    keyCode,
    deviceId: normalizedDeviceId,
    ip: req.ip,
    userAgent: req.headers['user-agent'] || ''
  };

  if (!row) {
    await appendLog({ ...baseLog, action: 'app_verify_fail', message: '卡密不存在' });
    return res.status(403).json({ success: false, code: 'NOT_FOUND', message: '卡密不存在' });
  }

  const license = mapLicense(row);

  if (license.status === 'disabled') {
    await appendLog({ ...baseLog, licenseId: license.id, action: 'app_verify_fail', message: '卡密已禁用' });
    return res.status(403).json({ success: false, code: 'DISABLED', message: '卡密已禁用' });
  }

  if (license.expiresAt && dayjs().isAfter(dayjs(license.expiresAt))) {
    await appendLog({ ...baseLog, licenseId: license.id, action: 'app_verify_fail', message: '卡密已过期' });
    return res.status(403).json({ success: false, code: 'EXPIRED', message: '卡密已过期' });
  }

  if (license.boundDeviceId && license.boundDeviceId !== normalizedDeviceId) {
    await appendLog({
      ...baseLog,
      licenseId: license.id,
      action: 'app_verify_fail',
      message: '该卡密已绑定其他设备'
    });
    return res.status(403).json({ success: false, code: 'DEVICE_MISMATCH', message: '该卡密已绑定其他设备' });
  }

  if (!license.boundDeviceId) {
    const now = toMysqlDate(new Date());
    await db.query('UPDATE license_keys SET bound_device_id = ?, bound_at = ?, updated_at = ? WHERE id = ?', [
      normalizedDeviceId,
      now,
      now,
      license.id
    ]);
    license.boundDeviceId = normalizedDeviceId;
    license.boundAt = new Date().toISOString();
    license.updatedAt = license.boundAt;
  }

  await appendLog({
    ...baseLog,
    licenseId: license.id,
    action: 'app_verify_success',
    message: `App校验成功 ${platform} ${appVersion}`.trim()
  });

  const output = publicLicense(license);
  res.json({
    success: true,
    data: {
      key: output.keyCode,
      expiresAt: output.expiresAt,
      isPermanent: output.isPermanent,
      boundDeviceId: output.boundDeviceId
    }
  });
});

export default router;
