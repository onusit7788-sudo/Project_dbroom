const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const app = require('./app');
const { pool } = require('./db');
const { assertAuthConfigured } = require('./auth');
const { explainConnectionError, findMissingTables, findMissingColumns } = require('./db-check');

const { assertNotifierConfigured, startNotifier } = require('./notifier');

const port = Number(process.env.PORT) || 3001;

// ตรวจฐานข้อมูลก่อนเปิดพอร์ต จะได้รู้ปัญหาการตั้งค่าทันที ไม่ใช่ตอนเรียก API
async function assertDatabaseReady() {
  let missing;
  let missingColumns;
  try {
    missing = await findMissingTables(pool);
    missingColumns = await findMissingColumns(pool);
  } catch (err) {
    throw new Error(explainConnectionError(err) ?? (err.message || err.code));
  }
  if (missing.length) {
    throw new Error(`ฐาน ${process.env.PGDATABASE} ไม่มีตาราง ${missing.join(', ')} ให้รัน npm run db:setup`);
  }
  if (missingColumns.length) {
    throw new Error(`ฐาน ${process.env.PGDATABASE} ยังเป็นรุ่นเก่า (ไม่มี ${missingColumns.join(', ')}) ให้รัน npm run db:migrate`);
  }
}

try {
  assertAuthConfigured();
  assertNotifierConfigured();
} catch (err) {
  console.error('เปิด API ไม่ได้:', err.message);
  process.exit(1);
}

assertDatabaseReady().then(() => {
  app.listen(port, (err) => {
    if (err) {
      console.error(`เปิดพอร์ต ${port} ไม่ได้:`, err.message);
      process.exit(1);
    }
    console.log(`API พร้อมใช้งานที่ http://localhost:${port}/api`);
    console.log(`เปิดดูในเบราว์เซอร์ที่ http://localhost:${port}`);
    startNotifier();
  });
}, (err) => {
  console.error('เปิด API ไม่ได้ เพราะฐานข้อมูลไม่พร้อม:', err.message);
  process.exit(1);
});
