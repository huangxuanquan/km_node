import express from 'express';
import cors from 'cors';
import authRoutes from './routes/auth.js';
import licenseRoutes from './routes/licenses.js';
import pcLicenseRoutes from './routes/pcLicenses.js';
import appLicenseRoutes from './routes/appLicense.js';
import weiyanCompatRoutes from './routes/weiyanCompat.js';
import alguiCompatRoutes from './routes/alguiCompat.js';

const app = express();

app.use(cors());
app.use(express.json({ limit: '1mb' }));

app.get('/api/health', (req, res) => {
  res.json({ success: true, data: { status: 'ok' } });
});

app.use('/api/admin', authRoutes);
app.use('/api/admin/licenses', licenseRoutes);
app.use('/api/admin/pc-licenses', pcLicenseRoutes);
app.use('/api/app/license', appLicenseRoutes);
app.use('/api', alguiCompatRoutes);
app.use('/', alguiCompatRoutes);
app.use('/api', weiyanCompatRoutes);

app.use((req, res) => {
  res.status(404).json({ success: false, message: '接口不存在' });
});

app.use((err, req, res, next) => {
  console.error(err);
  res.status(err.status || 500).json({
    success: false,
    message: err.message || '服务器错误'
  });
});

export default app;
