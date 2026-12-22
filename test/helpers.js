const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const testDatabase = process.env.TEST_PGDATABASE ?? '';
if (!testDatabase.endsWith('_test')) {
  throw new Error('หยุดการทดสอบ: TEST_PGDATABASE ใน .env ต้องเป็นฐานข้อมูลที่ชื่อลงท้ายด้วย _test');
}
// ต้องตั้งก่อนโหลด src/db.js เพื่อให้ API ในการทดสอบใช้ฐานทดสอบเท่านั้น
process.env.PGDATABASE = testDatabase;

const app = require('../src/app');
const { pool, query } = require('../src/db');

const EMAIL = 'api-test@example.test';
const BLACKOUT_BY = 'API-TEST';
let server;

async function cleanup() {
  // booking_logs ถูกลบตามด้วย ON DELETE CASCADE
  await query('DELETE FROM bookings WHERE organizer_email = $1', [EMAIL]);
  await query('DELETE FROM recurrence_series WHERE organizer_email = $1', [EMAIL]);
  await query('DELETE FROM room_blackouts WHERE created_by = $1', [BLACKOUT_BY]);
}

async function start() {
  const { rows } = await query('SELECT current_database() AS name');
  if (!rows[0].name.endsWith('_test')) {
    throw new Error(`หยุดการทดสอบ: กำลังต่อกับ ${rows[0].name} ซึ่งไม่ใช่ฐานทดสอบ`);
  }
  await cleanup();
  await new Promise((resolve, reject) => {
    server = app.listen(0, '127.0.0.1', (err) => (err ? reject(err) : resolve()));
  });
}

async function stop() {
  if (server) {
    await cleanup();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
  await pool.end();
}

// body เป็น string จะส่งดิบ ใช้ทดสอบ JSON ผิดรูปแบบ
async function call(method, url, body) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api${url}`, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: typeof body === 'object' ? JSON.stringify(body) : body,
  });
  const raw = await res.text();
  return { status: res.status, ...(raw ? JSON.parse(raw) : {}) };
}

module.exports = { EMAIL, BLACKOUT_BY, start, stop, call, query };
