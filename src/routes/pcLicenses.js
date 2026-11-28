import { Router } from 'express';
import { nanoid } from 'nanoid';
import { requireAdmin } from '../middleware/auth.js';
import { getPool, mapLicense, mapLog, toMysqlDate } from '../db.js';
import {
  computeExpiresAt,
  generateKeyCode,
  getDurationSeconds,
  normalizeKeyCode,
  publicLicense
} from '../utils/license.js';
import { appendLog } from '../utils/log.js';
import { wrapAsyncHandlers } from '../utils/asyncHandler.js';

const router = Router();

wrapAsyncHandlers(router);

// PC 卡密管理只允许这两类数据，与「卡密管理」的通用数据完全隔离
const PC_CATEGORIES = ['douyin', 'wechat'];

function normalizeCategory(value) {
  const category = String(value || '').trim();
  return PC_CATEGORIES.includes(category) ? category : '';
}

router.use(requireAdmin);

router.get('/', async (req, res) => {
  const {
    keyword = '',
    status = '',
    category = '',
    page = '1',
    pageSize = '10',
    includeDeleted = 'false'
  } = req.query;

  const db = getPool();
  const pageNumber = Math.max(Number(page) || 1, 1);
  const size = Math.min(Math.max(Number(pageSize) || 10, 1), 100);
  const offset = (pageNumber - 1) * size;
  const where = [];
  const params = {};

  where.push("category IN ('douyin', 'wechat')");

  const normalizedCategory = normalizeCategory(category);
  if (normalizedCategory) {
    where.push('category = :category');
    params.category = normalizedCategory;
  }

  if (includeDeleted !== 'true') {
    where.push('deleted_at IS NULL');
  }

  const normalizedKeyword = String(keyword).trim();
  if (normalizedKeyword) {
    where.push('(key_code LIKE :keyword OR bound_device_id LIKE :keyword OR note LIKE :keyword)');
    params.keyword = `%${normalizedKeyword}%`;
  }

  if (status) {
    if (status === 'expired') {
      where.push('deleted_at IS NULL AND status <> "disabled" AND bound_at IS NOT NULL AND expires_at < NOW()');
    } else if (status === 'bound') {
      where.push('deleted_at IS NULL AND status <> "disabled" AND expires_at >= NOW() AND bound_device_id <> ""');
    } else if (status === 'unused') {
      where.push(
        'deleted_at IS NULL AND status <> "disabled" AND (expires_at IS NULL OR expires_at >= NOW()) AND bound_device_id = ""'
      );
    } else if (status === 'disabled') {
      where.push('status = "disabled"');
    }
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [countRows] = await db.query(`SELECT COUNT(*) AS total FROM license_keys ${whereSql}`, params);
  const [rows] = await db.query(
    `SELECT * FROM license_keys ${whereSql} ORDER BY created_at DESC LIMIT :size OFFSET :offset`,
    { ...params, size, offset }
  );

  const [summaryRows] = await db.query(
    `SELECT category, COUNT(*) AS total FROM license_keys
     WHERE category IN ('douyin', 'wechat') AND deleted_at IS NULL
     GROUP BY category`
  );
  const categoryStats = { douyin: 0, wechat: 0 };
  for (const item of summaryRows) {
    categoryStats[item.category] = Number(item.total);
  }

  res.json({
    success: true,
    data: {
      list: rows.map(mapLicense).map(publicLicense),
      total: Number(countRows[0].total),
      page: pageNumber,
      pageSize: size,
      categoryStats
    }
  });
});

router.get('/logs', async (req, res) => {
  const { keyword = '', category = '', page = '1', pageSize = '20' } = req.query;
  const db = getPool();
  const pageNumber = Math.max(Number(page) || 1, 1);
  const size = Math.min(Math.max(Number(pageSize) || 20, 1), 100);
  const offset = (pageNumber - 1) * size;
  const where = [];
  const params = {};

  where.push(
    `license_id IN (SELECT id FROM license_keys WHERE category IN ('douyin', 'wechat'))`
  );

  const normalizedCategory = normalizeCategory(category);
  if (normalizedCategory) {
    where.push(`license_id IN (SELECT id FROM license_keys WHERE category = :category)`);
    params.category = normalizedCategory;
  }

  const normalizedKeyword = String(keyword).trim();
  if (normalizedKeyword) {
    where.push('(key_code LIKE :keyword OR device_id LIKE :keyword OR message LIKE :keyword)');
    params.keyword = `%${normalizedKeyword}%`;
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const fromSql = `
    FROM license_logs l
    LEFT JOIN license_keys k ON k.id = l.license_id
    LEFT JOIN license_keys kc ON kc.key_code = l.key_code`;
  const [countRows] = await db.query(`SELECT COUNT(*) AS total ${fromSql} ${whereSql}`, params);
  const [rows] = await db.query(
    `SELECT l.*, COALESCE(k.category, kc.category, '') AS category ${fromSql} ${whereSql}
     ORDER BY l.created_at DESC LIMIT :size OFFSET :offset`,
    { ...params, size, offset }
  );

  res.json({
    success: true,
    data: {
      list: rows.map(mapLog),
      total: Number(countRows[0].total),
      page: pageNumber,
      pageSize: size
    }
  });
});

router.post('/', async (req, res) => {
  const {
    keyCode,
    durationType = '1d',
    customSeconds,
    count = 1,
    status = 'enabled',
    note = '',
    category = 'douyin'
  } = req.body || {};

  const normalizedCategory = normalizeCategory(category);
  if (!normalizedCategory) {
    return res.status(400).json({ success: false, message: '请选择卡密类型（抖音 / 微信）' });
  }

  const db = getPool();
  const createCount = Math.min(Math.max(Number(count) || 1, 1), 200);
  const durationSeconds = getDurationSeconds(durationType, customSeconds);
  const now = new Date();
  const nowSql = toMysqlDate(now);
  const result = [];

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    for (let i = 0; i < createCount; i += 1) {
      let code = normalizeKeyCode(createCount === 1 && keyCode ? keyCode : generateKeyCode());
      if (!code) code = generateKeyCode();

      const [exists] = await conn.query('SELECT id FROM license_keys WHERE key_code = ? LIMIT 1', [code]);
      if (exists.length > 0) {
        throw new Error(`卡密已存在：${code}`);
      }

      const id = nanoid();
      await conn.query(
        `INSERT INTO license_keys
          (id, key_code, status, duration_type, duration_seconds, starts_at, expires_at, bound_device_id, bound_at, note, category, deleted_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, NULL, NULL, '', NULL, ?, ?, NULL, ?, ?)`,
        [
          id,
          code,
          status === 'disabled' ? 'disabled' : 'enabled',
          durationType,
          durationSeconds,
          String(note || ''),
          normalizedCategory,
          nowSql,
          nowSql
        ]
      );

      result.push(
        publicLicense({
          id,
          keyCode: code,
          status: status === 'disabled' ? 'disabled' : 'enabled',
          durationType,
          durationSeconds,
          startsAt: '',
          expiresAt: '',
          boundDeviceId: '',
          boundAt: '',
          note: String(note || ''),
          category: normalizedCategory,
          deletedAt: '',
          createdAt: now.toISOString(),
          updatedAt: now.toISOString()
        })
      );
    }

    await conn.commit();
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }

  for (const item of result) {
    await appendLog({
      licenseId: item.id,
      keyCode: item.keyCode,
      action: 'admin_create',
      message: `后台创建PC卡密（${item.category === 'douyin' ? '抖音' : '微信'}）`
    });
  }

  res.json({ success: true, data: result });
});

router.put('/:id', async (req, res) => {
  const { id } = req.params;
  const { durationType, customSeconds, status, note, expiresAt, category } = req.body || {};
  const license = await getPcLicenseById(id);
  const updates = [];
  const params = [];

  if (durationType) {
    const durationSeconds = getDurationSeconds(durationType, customSeconds);
    updates.push('duration_type = ?', 'duration_seconds = ?');
    params.push(durationType, durationSeconds);
    if (license.startsAt) {
      updates.push('expires_at = ?');
      params.push(toMysqlDate(computeExpiresAt(license.startsAt, durationSeconds)));
    }
  }

  if (expiresAt) {
    updates.push('expires_at = ?');
    params.push(toMysqlDate(expiresAt));
  }

  if (status) {
    updates.push('status = ?');
    params.push(status === 'disabled' ? 'disabled' : 'enabled');
  }

  if (typeof note === 'string') {
    updates.push('note = ?');
    params.push(note);
  }

  const normalizedCategory = normalizeCategory(category);
  if (normalizedCategory) {
    updates.push('category = ?');
    params.push(normalizedCategory);
  }

  updates.push('updated_at = ?');
  params.push(toMysqlDate(new Date()), id);

  const db = getPool();
  await db.query(
    `UPDATE license_keys SET ${updates.join(', ')} WHERE id = ? AND deleted_at IS NULL AND category IN ('douyin', 'wechat')`,
    params
  );
  const updated = await getPcLicenseById(id);
  await appendLog({ licenseId: id, keyCode: updated.keyCode, action: 'admin_update', message: '后台编辑PC卡密' });

  res.json({ success: true, data: publicLicense(updated) });
});

router.patch('/:id/enable', async (req, res) => {
  const data = await setStatus(req.params.id, 'enabled');
  res.json({ success: true, data });
});

router.patch('/:id/disable', async (req, res) => {
  const data = await setStatus(req.params.id, 'disabled');
  res.json({ success: true, data });
});

router.patch('/:id/unbind', async (req, res) => {
  const license = await getPcLicenseById(req.params.id);
  const db = getPool();
  await db.query(
    'UPDATE license_keys SET bound_device_id = "", updated_at = ? WHERE id = ? AND deleted_at IS NULL',
    [toMysqlDate(new Date()), req.params.id]
  );
  const updated = await getPcLicenseById(req.params.id);
  await appendLog({ licenseId: license.id, keyCode: license.keyCode, action: 'admin_unbind', message: '后台解绑PC卡密设备' });

  res.json({ success: true, data: publicLicense(updated) });
});

router.delete('/:id', async (req, res) => {
  const license = await getPcLicenseById(req.params.id);
  const db = getPool();
  const now = toMysqlDate(new Date());
  await db.query('UPDATE license_keys SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL', [
    now,
    now,
    req.params.id
  ]);
  await appendLog({ licenseId: license.id, keyCode: license.keyCode, action: 'admin_delete', message: '后台删除PC卡密' });

  res.json({
    success: true,
    data: publicLicense({ ...license, deletedAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
  });
});

async function getPcLicenseById(id) {
  const db = getPool();
  const [rows] = await db.query(
    "SELECT * FROM license_keys WHERE id = ? AND deleted_at IS NULL AND category IN ('douyin', 'wechat') LIMIT 1",
    [id]
  );
  if (rows.length === 0) {
    const err = new Error('PC 卡密不存在');
    err.status = 404;
    throw err;
  }
  return mapLicense(rows[0]);
}

async function setStatus(id, status) {
  const license = await getPcLicenseById(id);
  const db = getPool();
  await db.query(
    `UPDATE license_keys SET status = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL AND category IN ('douyin', 'wechat')`,
    [status, toMysqlDate(new Date()), id]
  );
  const updated = await getPcLicenseById(id);
  await appendLog({
    licenseId: license.id,
    keyCode: license.keyCode,
    action: status === 'enabled' ? 'admin_enable' : 'admin_disable',
    message: status === 'enabled' ? '后台启用PC卡密' : '后台禁用PC卡密'
  });
  return publicLicense(updated);
}

export default router;
