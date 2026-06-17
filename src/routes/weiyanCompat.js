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

function rc4Buffer(input, key) {
  const data = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  const secret = Buffer.from(String(key || ''), 'utf8');

  if (!secret.length) {
    return Buffer.from(data);
  }

  const s = Array.from({ length: 256 }, (_, index) => index);
  let j = 0;

  for (let i = 0; i < 256; i += 1) {
    j = (j + s[i] + secret[i % secret.length]) & 0xff;
    [s[i], s[j]] = [s[j], s[i]];
  }

  const out = Buffer.alloc(data.length);
  let i = 0;
  j = 0;

  for (let n = 0; n < data.length; n += 1) {
    i = (i + 1) & 0xff;
    j = (j + s[i]) & 0xff;
    [s[i], s[j]] = [s[j], s[i]];
    out[n] = data[n] ^ s[(s[i] + s[j]) & 0xff];
  }

  return out;
}

function isHex(value) {
  const text = String(value || '');
  return text.length > 0 && text.length % 2 === 0 && /^[0-9a-f]+$/i.test(text);
}

function parsePayloadText(text) {
  const value = String(text || '').trim();
  if (!value) return {};

  try {
    const parsed = JSON.parse(value);
    if (parsed && typeof parsed === 'object') return parsed;
  } catch {
    // Some clients send encrypted query-string payloads instead of JSON.
  }

  const params = new URLSearchParams(value.startsWith('?') ? value.slice(1) : value);
  const output = {};
  for (const [key, paramValue] of params.entries()) {
    output[key] = paramValue;
  }
  return output;
}

function decodeEncryptedInput(input) {
  if (!isHex(input.data)) return {};

  const candidates = [
    input.value,
    input.key,
    input.app,
    input.sign,
    input.kami,
    '82636'
  ].filter((item) => item !== undefined && item !== null && String(item) !== '');

  for (const key of candidates) {
    try {
      const decoded = rc4Buffer(Buffer.from(String(input.data), 'hex'), key).toString('utf8');
      const parsed = parsePayloadText(decoded);
      if (Object.keys(parsed).length) {
        return parsed;
      }
    } catch {
      // Keep trying likely protocol keys.
    }
  }

  return {};
}

function getRawInput(req) {
  return req.method === 'GET' ? req.query : { ...req.query, ...(req.body || {}) };
}

function getInput(req) {
  const input = getRawInput(req);
  return { ...input, ...decodeEncryptedInput(input) };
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

function shouldEncryptResponse(req, input) {
  return Boolean(input.data || input.value || req.query.encrypt === '1');
}

function getResponseKey(input) {
  return String(input.value || input.key || input.app || input.sign || '82636');
}

function buildBody(payload) {
  return {
    ...payload,
    time: Math.floor(Date.now() / 1000),
    check: md5(`${payload.code}${JSON.stringify(payload.msg || '')}`)
  };
}

function sendWeiyan(req, res, input, payload, status = 200) {
  const body = buildBody(payload);

  if (shouldEncryptResponse(req, input)) {
    const encrypted = rc4Buffer(JSON.stringify(body), getResponseKey(input)).toString('hex');
    return res.status(200).type('text/plain; charset=utf-8').send(encrypted);
  }

  return res.status(status).json(body);
}

async function handleKmlogon(req, res) {
  const input = getInput(req);
  const keyCode = normalizeKeyCode(input.kami || input.key || input.card || input.code || input.license);
  const deviceId = getDeviceId(input, req);

  if (!keyCode || !deviceId) {
    return sendWeiyan(req, res, input, { code: 400, msg: 'missing key or device' }, 400);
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
    await appendLog({ ...baseLog, action: 'weiyan_login_fail', message: 'key not found' });
    return sendWeiyan(req, res, input, { code: 404, msg: 'key not found' }, 403);
  }

  const license = mapLicense(row);

  if (license.status === 'disabled') {
    await appendLog({ ...baseLog, licenseId: license.id, action: 'weiyan_login_fail', message: 'key disabled' });
    return sendWeiyan(req, res, input, { code: 403, msg: 'key disabled' }, 403);
  }

  if (license.expiresAt && dayjs().isAfter(dayjs(license.expiresAt))) {
    await appendLog({ ...baseLog, licenseId: license.id, action: 'weiyan_login_fail', message: 'key expired' });
    return sendWeiyan(req, res, input, { code: 410, msg: 'key expired' }, 403);
  }

  if (license.boundDeviceId && license.boundDeviceId !== deviceId) {
    await appendLog({ ...baseLog, licenseId: license.id, action: 'weiyan_login_fail', message: 'device mismatch' });
    return sendWeiyan(req, res, input, { code: 409, msg: 'device mismatch' }, 403);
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
  const expiresAtMs = output.expiresAt ? dayjs(output.expiresAt).valueOf() : 0;
  const vip = expiresAtMs ? String(Math.floor(expiresAtMs / 1000)) : '4102444800';
  const data = {
    kami: keyCode,
    key: keyCode,
    card: keyCode,
    vip,
    dqTime: expiresAtMs,
    expiresAt: output.expiresAt,
    expires_at: output.expiresAt,
    expireTime: Number(vip),
    expire_time: Number(vip),
    isPermanent: output.isPermanent,
    boundDeviceId: output.boundDeviceId
  };

  await appendLog({
    ...baseLog,
    licenseId: license.id,
    action: 'weiyan_login_success',
    message: `weiyan login success app=${input.app || ''}`.trim()
  });

  return sendWeiyan(req, res, input, {
    code: 200,
    status: 200,
    success: true,
    ok: true,
    msg: data,
    message: 'login success',
    data
  });
}

router.all('/', async (req, res, next) => {
  try {
    const input = getInput(req);
    const action = String(input.id || input.api || '').toLowerCase();

    if (action === 'kmlogon') return handleKmlogon(req, res);
    if (action === 'notice') return sendWeiyan(req, res, input, { code: 200, msg: '' });

    return sendWeiyan(req, res, input, { code: 404, msg: 'api not found' }, 404);
  } catch (error) {
    next(error);
  }
});

export default router;
