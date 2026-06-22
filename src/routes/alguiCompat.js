import { Router, text } from 'express';
import crypto from 'crypto';
import dayjs from 'dayjs';
import { normalizeKeyCode, publicLicense } from '../utils/license.js';
import { activateLicenseForDevice } from '../utils/activateLicense.js';
import { appendLog } from '../utils/log.js';

const router = Router();
const appId = String(process.env.ALGUI_APP_ID || '82636');
const rc4Key = String(process.env.ALGUI_RC4_KEY || '1');

function md5(value) {
  return crypto.createHash('md5').update(String(value), 'utf8').digest('hex');
}

function rc4Buffer(input, key) {
  const data = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  const secret = Buffer.from(String(key), 'utf8');
  const state = Array.from({ length: 256 }, (_, index) => index);
  let j = 0;

  for (let i = 0; i < 256; i += 1) {
    j = (j + state[i] + secret[i % secret.length]) & 0xff;
    [state[i], state[j]] = [state[j], state[i]];
  }

  const output = Buffer.alloc(data.length);
  let i = 0;
  j = 0;
  for (let offset = 0; offset < data.length; offset += 1) {
    i = (i + 1) & 0xff;
    j = (j + state[i]) & 0xff;
    [state[i], state[j]] = [state[j], state[i]];
    output[offset] = data[offset] ^ state[(state[i] + state[j]) & 0xff];
  }
  return output;
}

function parseDeviceId(body) {
  if (body && typeof body === 'object') {
    return String(body.imei || body.androidId || body.android_id || '').trim();
  }
  const params = new URLSearchParams(String(body || ''));
  return String(params.get('imei') || params.get('androidId') || params.get('android_id') || '').trim();
}

function encryptedResponse(res, deviceId, payload) {
  const apiTime = String(Math.floor(Date.now() / 1000));
  const userTime = String(payload.user_time || apiTime);
  const body = {
    code: String(payload.code),
    msg: String(payload.msg || ''),
    check: md5(`${deviceId}${userTime}${apiTime}`),
    api_time: apiTime,
    user_time: userTime,
    card_type: String(payload.card_type || ''),
    vip: String(payload.vip || '0')
  };
  const encrypted = rc4Buffer(JSON.stringify(body), rc4Key).toString('hex').toUpperCase();
  return res.status(200).type('text/plain; charset=utf-8').send(encrypted);
}

router.post(
  '/login/:timestamp/:requestAppId/:card',
  text({ type: '*/*', limit: '16kb' }),
  async (req, res, next) => {
    const keyCode = normalizeKeyCode(req.params.card);
    const deviceId = parseDeviceId(req.body);
    const requestAppId = String(req.params.requestAppId || '');
    const baseLog = {
      keyCode,
      deviceId,
      ip: req.ip,
      userAgent: req.headers['user-agent'] || ''
    };

    try {
      if (requestAppId !== appId) {
        await appendLog({ ...baseLog, action: 'algui_login_fail', message: `app id mismatch: ${requestAppId}` });
        return encryptedResponse(res, deviceId, { code: '40001', msg: '应用编号错误' });
      }
      if (!keyCode || !deviceId) {
        await appendLog({ ...baseLog, action: 'algui_login_fail', message: 'missing key or device' });
        return encryptedResponse(res, deviceId, { code: '40002', msg: '请输入卡密并确认设备标识' });
      }

      const activation = await activateLicenseForDevice(keyCode, deviceId);
      if (activation.error) {
        const messages = {
          NOT_FOUND: '卡密不存在',
          DISABLED: '卡密已禁用',
          EXPIRED: '卡密已到期',
          DEVICE_MISMATCH: '卡密已绑定其他设备'
        };
        const message = messages[activation.error] || '卡密验证失败';
        await appendLog({
          ...baseLog,
          licenseId: activation.license?.id || '',
          action: 'algui_login_fail',
          message: activation.error
        });
        return encryptedResponse(res, deviceId, { code: '40003', msg: message });
      }

      const license = publicLicense(activation.license);
      const expiresAtMs = license.expiresAt ? dayjs(license.expiresAt).valueOf() : 0;
      const vip = expiresAtMs ? Math.floor(expiresAtMs / 1000) : 4102444800;
      await appendLog({
        ...baseLog,
        licenseId: license.id,
        action: 'algui_login_success',
        message: `algui login success app=${requestAppId}`
      });

      return encryptedResponse(res, deviceId, {
        code: '20000',
        msg: '登录成功',
        user_time: vip,
        card_type: license.durationType || (license.isPermanent ? 'permanent' : 'license'),
        vip
      });
    } catch (error) {
      console.error('Algui compatibility login failed', error);
      return encryptedResponse(res, deviceId, { code: '50000', msg: '服务器暂时不可用' });
    }
  }
);

export { md5, rc4Buffer };
export default router;
