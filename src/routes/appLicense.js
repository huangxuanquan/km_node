import { Router } from 'express';
import dayjs from 'dayjs';
import { getPool, mapLicense, toMysqlDate } from '../db.js';
import { normalizeKeyCode, publicLicense } from '../utils/license.js';
import { appendLog } from '../utils/log.js';

const router = Router();

function pickInput(req) {
  return req.method === 'GET' ? req.query : (req.body || {});
}

function getClientDeviceId(req, input) {
  return String(
    input.deviceId ||
    input.device_id ||
    input.imei ||
    input.machine ||
    input.androidId ||
    input.android_id ||
    `${req.ip || ''}:${req.headers['user-agent'] || ''}`
  ).trim();
}

function buildError(code, status, message) {
  return {
    success: false,
    ok: false,
    code,
    status,
    msg: message,
    message
  };
}

function buildSuccessPayload(output) {
  const expiresAtMs = output.expiresAt ? dayjs(output.expiresAt).valueOf() : 0;
  const expiresAtSeconds = expiresAtMs ? Math.floor(expiresAtMs / 1000) : 0;

  return {
    success: true,
    ok: true,
    code: 0,
    status: 200,
    msg: '登录成功',
    message: '登录成功',
    key: output.keyCode,
    card: output.keyCode,
    kami: output.keyCode,
    expiresAt: output.expiresAt,
    expires_at: output.expiresAt,
    expireTime: expiresAtSeconds,
    expire_time: expiresAtSeconds,
    dqTime: expiresAtMs,
    isPermanent: output.isPermanent,
    boundDeviceId: output.boundDeviceId,
    data: {
      key: output.keyCode,
      card: output.keyCode,
      kami: output.keyCode,
      expiresAt: output.expiresAt,
      expires_at: output.expiresAt,
      expireTime: expiresAtSeconds,
      expire_time: expiresAtSeconds,
      dqTime: expiresAtMs,
      isPermanent: output.isPermanent,
      boundDeviceId: output.boundDeviceId
    }
  };
}

async function verifyLicense(req, res) {
  const input = pickInput(req);
  const rawKey = input.key || input.card || input.kami || input.code || input.license;
  const keyCode = normalizeKeyCode(rawKey);
  const normalizedDeviceId = getClientDeviceId(req, input);
  const appVersion = input.appVersion || input.app_version || '';
  const platform = input.platform || '';

  if (!keyCode || !normalizedDeviceId) {
    return res.status(400).json(buildError('BAD_REQUEST', 400, '请输入卡密和设备ID'));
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
    return res.status(403).json(buildError('NOT_FOUND', 403, '卡密不存在'));
  }

  const license = mapLicense(row);

  if (license.status === 'disabled') {
    await appendLog({ ...baseLog, licenseId: license.id, action: 'app_verify_fail', message: '卡密已禁用' });
    return res.status(403).json(buildError('DISABLED', 403, '卡密已禁用'));
  }

  if (license.expiresAt && dayjs().isAfter(dayjs(license.expiresAt))) {
    await appendLog({ ...baseLog, licenseId: license.id, action: 'app_verify_fail', message: '卡密已过期' });
    return res.status(403).json(buildError('EXPIRED', 403, '卡密已过期'));
  }

  if (license.boundDeviceId && license.boundDeviceId !== normalizedDeviceId) {
    await appendLog({
      ...baseLog,
      licenseId: license.id,
      action: 'app_verify_fail',
      message: '该卡密已绑定其他设备'
    });
    return res.status(403).json(buildError('DEVICE_MISMATCH', 403, '该卡密已绑定其他设备'));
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

  res.json(buildSuccessPayload(publicLicense(license)));
}

router.get('/verify', verifyLicense);
router.post('/verify', verifyLicense);

export default router;
