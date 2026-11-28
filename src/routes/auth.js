import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { getPool } from '../db.js';
import { requireAdmin, signAdminToken } from '../middleware/auth.js';
import { wrapAsyncHandlers } from '../utils/asyncHandler.js';

const router = Router();

// Express 4 不捕获 async 异常：数据库抖动(ECONNRESET)会变成 unhandledRejection 直接杀进程
wrapAsyncHandlers(router);

router.post('/login', async (req, res) => {
  const { username, password } = req.body || {};

  if (!username || !password) {
    return res.status(400).json({ success: false, message: '请输入账号和密码' });
  }

  const db = getPool();
  const [rows] = await db.query('SELECT * FROM admin_users WHERE username = ? LIMIT 1', [username]);
  const admin = rows[0];

  if (!admin || admin.status !== 'enabled') {
    return res.status(401).json({ success: false, message: '账号或密码错误' });
  }

  const ok = await bcrypt.compare(password, admin.password_hash);
  if (!ok) {
    return res.status(401).json({ success: false, message: '账号或密码错误' });
  }

  const token = signAdminToken({
    id: admin.id,
    username: admin.username,
    role: admin.role
  });

  res.json({
    success: true,
    data: {
      token,
      admin: {
        id: admin.id,
        username: admin.username,
        role: admin.role
      }
    }
  });
});

router.get('/me', requireAdmin, async (req, res) => {
  res.json({ success: true, data: req.admin });
});

export default router;
