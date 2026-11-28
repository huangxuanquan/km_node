import 'dotenv/config';
import mysql from 'mysql2/promise';

const conn = await mysql.createConnection({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  charset: 'utf8mb4'
});

const [cols] = await conn.query(
  `SELECT COLUMN_NAME FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'license_keys' AND COLUMN_NAME = 'category' LIMIT 1`,
  [process.env.DB_NAME]
);

if (cols.length === 0) {
  await conn.query("ALTER TABLE license_keys ADD COLUMN category VARCHAR(20) NOT NULL DEFAULT '' AFTER note");
  console.log('ADDED: license_keys.category');
} else {
  console.log('SKIP: license_keys.category already exists');
}

const [idx] = await conn.query(
  `SELECT INDEX_NAME FROM information_schema.STATISTICS
   WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'license_keys' AND INDEX_NAME = 'idx_license_category' LIMIT 1`,
  [process.env.DB_NAME]
);
if (idx.length === 0) {
  await conn.query('ALTER TABLE license_keys ADD INDEX idx_license_category (category)');
  console.log('ADDED: idx_license_category');
} else {
  console.log('SKIP: idx_license_category already exists');
}

const [rows] = await conn.query(
  `SELECT category, deleted_at IS NULL AS alive, COUNT(*) AS total
   FROM license_keys GROUP BY category, alive`
);
console.table(rows);

await conn.end();
