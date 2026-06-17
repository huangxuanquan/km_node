import { Router } from 'express';
import crypto from 'crypto';
import dayjs from 'dayjs';
import { getPool, mapLicense, toMysqlDate } from '../db.js';
import { normalizeKeyCode, publicLicense } from '../utils/license.js';
import { appendLog } from '../utils/log.js';

const router = Router();

function md5(value) {
  return crypto.createHash('md5').update(String(value)).digest('hex');
}

function getInput(req) {
  return req.method === 'GET' ? req.query : { ...req.query, ...(req.body || {}) };
}

function getDeviceId(input, req) {
  return String(
    input.markcode ||
    input.deviceId ||
    input.device_id ||
    input.androidId ||
    input.android_id ||
    input.machine ||
    `${req.ip || ''}:${req.headers['user-agent'] || ''}`
  ).trim();
}

function sendWeiyan(res, payload, status = 200) {
  return res.status(status).json({
    ...payload,
    time: Math.floor(Date.now() / 1000),
    check: md5(`${payload.code}${JSON.stringify(payload.msg || '')}`)
  });
}

async function handleKmlogon(req, res) {
  const input = getInput(req);
  const keyCode = normalizeKeyCode(input.kami || input.key || input.card || input.code || input.license);
  const deviceId = getDeviceId(input, req);

  if (!keyCode || !deviceId) {
    return sendWeiyan(res, { code: 400, msg: '请输入卡密和设备码' }, 400);
  }

  const db = getPool();
  const [rows] = await db.query('SELECT * FROM license_keys WHERE key_code = ? AND deleted_at IS NULL LIMIT 1', [keyCode]);
  const row = rows[0];
  const baseLog = {
    keyCode,
    deviceId,
    ip: req.ip,
    userAgent: req.headers['user-agent'] || ''
  };

  if (!row) {
    await appendLog({ ...baseLog, action: 'weiyan_login_fail', message: '卡密不存在' });
    return sendWeiyan(res, { code: 404, msg: '卡密不存在' }, 403);
  }

  const license = mapLicense(row);

  if (license.status === 'disabled') {
    await appendLog({ ...baseLog, licenseId: license.id, action: 'weiyan_login_fail', message: '卡密已禁用' });
    return sendWeiyan(res, { code: 403, msg: '卡密已禁用' }, 403);
  }

  if (license.expiresAt && dayjs().isAfter(dayjs(license.expiresAt))) {
    await appendLog({ ...baseLog, licenseId: license.id, action: 'weiyan_login_fail', message: '卡密已过期' });
    return sendWeiyan(res, { code: 410, msg: '卡密已过期' }, 403);
  }

  if (license.boundDeviceId && license.boundDeviceId !== deviceId) {
    await appendLog({ ...baseLog, licenseId: license.id, action: 'weiyan_login_fail', message: '该卡密已绑定其他设备' });
    return sendWeiyan(res, { code: 409, msg: '该卡密已绑定其他设备' }, 403);
  }

  if (!license.boundDeviceId) {
    const now = toMysqlDate(new Date());
    await db.query('UPDATE license_keys SET bound_device_id = ?, bound_at = ?, updated_at = ? WHERE id = ?', [
      deviceId,
      now,
      now,
      license.id
    ]);
    license.boundDeviceId = deviceId;
    license.boundAt = new Date().toISOString();
    license.updatedAt = license.boundAt;
  }

  const output = publicLicense(license);
  const vip = output.expiresAt ? String(Math.floor(dayjs(output.expiresAt).valueOf() / 1000)) : '4102444800';

  await appendLog({
    ...baseLog,
    licenseId: license.id,
    action: 'weiyan_login_success',
    message: `微验兼容登录成功 app=${input.app || ''}`.trim()
  });

  return sendWeiyan(res, {
    code: 200,
    msg: {
      kami: keyCode,
      vip,
      dqTime: dayjs(output.expiresAt).valueOf(),
      expiresAt: output.expiresAt
    },
    success: true,
    ok: true,
    data: {
      kami: keyCode,
      vip,
      dqTime: dayjs(output.expiresAt).valueOf(),
      expiresAt: output.expiresAt
    }
  });
}

router.all('/', async (req, res, next) => {
  try {
    const input = getInput(req);
    const action = String(input.id || input.api || '').toLowerCase();

    if (action === 'kmlogon') return handleKmlogon(req, res);
    if (action === 'notice') return sendWeiyan(res, { code: 200, msg: '' });

    return sendWeiyan(res, { code: 404, msg: '接口不存在' }, 404);
  } catch (error) {
    next(error);
  }
});

export default router;
