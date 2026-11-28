import { Router } from 'express';
import dayjs from 'dayjs';
import { normalizeKeyCode, publicLicense } from '../utils/license.js';
import { activateLicenseForDevice } from '../utils/activateLicense.js';
import { appendLog } from '../utils/log.js';
import { wrapAsyncHandlers } from '../utils/asyncHandler.js';

const router = Router();

wrapAsyncHandlers(router);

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
    category: output.category || '',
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
      category: output.category || '',
      boundDeviceId: output.boundDeviceId
    }
  };
}

async function verifyLicense(req, res, forcedCategory = '') {
  const input = pickInput(req);
  const rawKey = input.key || input.card || input.kami || input.code || input.license;
  const keyCode = normalizeKeyCode(rawKey);
  const normalizedDeviceId = getClientDeviceId(req, input);
  const appVersion = input.appVersion || input.app_version || '';
  const platform = input.platform || '';
  // 客户端可声明只接受某类型卡密（抖音辅助固定传 douyin）
  const expectedCategory = String(forcedCategory || input.category || '').trim().toLowerCase();

  if (!keyCode || !normalizedDeviceId) {
    return res.status(400).json(buildError('BAD_REQUEST', 400, '请输入卡密和设备ID'));
  }

  const baseLog = {
    keyCode,
    deviceId: normalizedDeviceId,
    ip: req.ip,
    userAgent: req.headers['user-agent'] || ''
  };

  const activation = await activateLicenseForDevice(
    keyCode,
    normalizedDeviceId,
    expectedCategory ? { category: expectedCategory } : {}
  );

  if (activation.error === 'NOT_FOUND') {
    await appendLog({ ...baseLog, action: 'app_verify_fail', message: '卡密不存在' });
    return res.status(403).json(buildError('NOT_FOUND', 403, '卡密不存在'));
  }

  const license = activation.license;

  if (activation.error === 'CATEGORY_MISMATCH') {
    const actualCategory = String(license.category || '');
    const categoryNames = { '': '通用', douyin: '抖音', wechat: '微信' };
    await appendLog({
      ...baseLog,
      licenseId: license.id,
      action: 'app_verify_fail',
      message: `卡密类型不匹配：需要 ${expectedCategory}，实际 ${actualCategory || 'common'}`
    });
    return res.status(403).json(
      buildError(
        'CATEGORY_MISMATCH',
        403,
        `该卡密是${categoryNames[actualCategory] || actualCategory}类型，不能用于本客户端`
      )
    );
  }

  if (activation.error === 'DISABLED') {
    await appendLog({ ...baseLog, licenseId: license.id, action: 'app_verify_fail', message: '卡密已禁用' });
    return res.status(403).json(buildError('DISABLED', 403, '卡密已禁用'));
  }

  if (activation.error === 'EXPIRED') {
    await appendLog({ ...baseLog, licenseId: license.id, action: 'app_verify_fail', message: '卡密已过期' });
    return res.status(403).json(buildError('EXPIRED', 403, '卡密已过期'));
  }

  if (activation.error === 'DEVICE_MISMATCH') {
    await appendLog({
      ...baseLog,
      licenseId: license.id,
      action: 'app_verify_fail',
      message: '该卡密已绑定其他设备'
    });
    return res.status(403).json(buildError('DEVICE_MISMATCH', 403, '该卡密已绑定其他设备'));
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

// 专供 PC 端抖音辅助：服务端强制只接受 category='douyin' 的卡密，
// 客户端就算不传 category 也不可能绕过。
router.get('/douyin/verify', (req, res) => verifyLicense(req, res, 'douyin'));
router.post('/douyin/verify', (req, res) => verifyLicense(req, res, 'douyin'));

export default router;
