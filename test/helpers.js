const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const testDatabase = process.env.TEST_PGDATABASE ?? '';
if (!testDatabase.endsWith('_test')) {
  throw new Error('หยุดการทดสอบ: TEST_PGDATABASE ใน .env ต้องเป็นฐานข้อมูลที่ชื่อลงท้ายด้วย _test');
}
// ต้องตั้งก่อนโหลด src/db.js เพื่อให้ API ในการทดสอบใช้ฐานทดสอบเท่านั้น
process.env.PGDATABASE = testDatabase;
// ใช้คีย์ของชุดทดสอบเสมอ ไม่ขึ้นกับค่าใน .env
const API_KEY = 'test-key';
process.env.API_KEYS = API_KEY;
// ไม่ให้ชุดทดสอบส่ง webhook หรืออีเมลจริงตามค่าใน .env
for (const name of [
  'API_AUTH', 'WEBHOOK_URL', 'WEBHOOK_SECRET',
  'SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASSWORD', 'MAIL_FROM',
]) delete process.env[name];

const app = require('../src/app');
const { pool, query } = require('../src/db');

const EMAIL = 'api-test@example.test';
const BLACKOUT_BY = 'API-TEST';
// รหัสอาคาร ห้อง อุปกรณ์ที่ชุดทดสอบสร้างต้องขึ้นต้นด้วยค่านี้ เพื่อให้ลบได้ปลอดภัย
const CODE_PREFIX = 'TEST-';
const AMENITY_PREFIX = 'TEST_';
const USER_PREFIX = 'test-user-';
let server;

async function cleanup() {
  // บัญชีทดสอบจองด้วยอีเมลของตัวเอง
  await query('DELETE FROM bookings WHERE starts_with(organizer_email, $1)', [USER_PREFIX]);
  await query('DELETE FROM recurrence_series WHERE starts_with(organizer_email, $1)', [USER_PREFIX]);
  // booking_logs ถูกลบตามด้วย ON DELETE CASCADE
  await query('DELETE FROM bookings WHERE organizer_email = $1', [EMAIL]);
  await query('DELETE FROM recurrence_series WHERE organizer_email = $1', [EMAIL]);
  await query('DELETE FROM room_blackouts WHERE created_by = $1', [BLACKOUT_BY]);
  await query('DELETE FROM rooms WHERE starts_with(room_code, $1)', [CODE_PREFIX]);
  await query('DELETE FROM buildings WHERE starts_with(building_code, $1)', [CODE_PREFIX]);
  await query('DELETE FROM amenities WHERE starts_with(amenity_code, $1)', [AMENITY_PREFIX]);
  // เซสชันถูกลบตามบัญชี ส่วน notifications ถูกลบตามการจองและชุดจองซ้ำ
  await query('DELETE FROM users WHERE starts_with(email, $1)', [USER_PREFIX]);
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

// apiKey: null คือไม่ส่ง header ส่วน token คือล็อกอินเป็นผู้ใช้ (ไม่ส่ง apiKey)
// body เป็น string จะส่งดิบ ใช้ทดสอบ JSON ผิดรูปแบบ
async function call(method, url, body, { token, apiKey = token ? null : API_KEY } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (apiKey !== null) headers['x-api-key'] = apiKey;
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api${url}`, {
    method,
    headers,
    body: typeof body === 'object' ? JSON.stringify(body) : body,
  });
  const raw = await res.text();
  return { status: res.status, ...(raw ? JSON.parse(raw) : {}) };
}

module.exports = {
  EMAIL, BLACKOUT_BY, CODE_PREFIX, AMENITY_PREFIX, USER_PREFIX, start, stop, call, query,
};
