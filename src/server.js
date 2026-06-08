import 'dotenv/config';
import app from './app.js';
import { ensureDatabase } from './db.js';

const port = Number(process.env.PORT || 3001);

await ensureDatabase();

app.listen(port, () => {
  console.log(`KM API running at http://localhost:${port}`);
});
