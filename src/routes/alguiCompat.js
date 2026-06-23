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

function resolveDeviceId(req) {
  return (
    parseDeviceId(req.body) ||
    String(req.query?.imei || req.query?.androidId || req.query?.android_id || '').trim()
  );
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

async function handleAlguiLogin(req, res) {
  const keyCode = normalizeKeyCode(req.params.card);
  const deviceId = resolveDeviceId(req);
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
      return encryptedResponse(res, deviceId, { code: '40001', msg: '搴旂敤缂栧彿閿欒' });
    }

    if (!keyCode || !deviceId) {
      await appendLog({ ...baseLog, action: 'algui_login_fail', message: 'missing key or device' });
      return encryptedResponse(res, deviceId, { code: '40002', msg: '璇疯緭鍏ュ崱瀵嗗苟纭璁惧鏍囪瘑' });
    }

    const activation = await activateLicenseForDevice(keyCode, deviceId);
    if (activation.error) {
      const messages = {
        NOT_FOUND: '鍗″瘑涓嶅瓨鍦?',
        DISABLED: '鍗″瘑宸茬鐢?',
        EXPIRED: '鍗″瘑宸插埌鏈?',
        DEVICE_MISMATCH: '鍗″瘑宸茬粦瀹氬叾浠栬澶?'
      };
      const message = messages[activation.error] || '鍗″瘑楠岃瘉澶辫触';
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
      msg: '鐧诲綍鎴愬姛',
      user_time: vip,
      card_type: license.durationType || (license.isPermanent ? 'permanent' : 'license'),
      vip
    });
  } catch (error) {
    console.error('Algui compatibility login failed', error);
    return encryptedResponse(res, deviceId, { code: '50000', msg: '鏈嶅姟鍣ㄦ殏鏃朵笉鍙敤' });
  }
}

const bodyParser = text({ type: '*/*', limit: '16kb' });
const compatPaths = [
  '/login/:timestamp/:requestAppId/:card',
  '/apilogin/:timestamp/:requestAppId/:card'
];

for (const path of compatPaths) {
  router.get(path, handleAlguiLogin);
  router.post(path, bodyParser, handleAlguiLogin);
}

export { md5, rc4Buffer };
export default router;
