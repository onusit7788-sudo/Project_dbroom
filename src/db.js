const { Pool, types } = require('pg');
const { HttpError } = require('./errors');
const { explainConnectionError } = require('./db-check');

// คืน DATE / TIMESTAMP / TIMESTAMPTZ เป็นข้อความตามฐานข้อมูล ไม่แปลงเป็น Date (UTC)
for (const oid of [1082, 1114, 1184]) types.setTypeParser(oid, (value) => value);
// BIGINT (booking_id, log_id, COUNT) เป็นตัวเลข
types.setTypeParser(20, Number);

// ค่าเชื่อมต่ออ่านจาก PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE
// search_path จำเป็น เพราะ trigger ในฐานข้อมูลอ้างชื่อตารางโดยไม่ระบุ schema
const pool = new Pool({
  options: '-c search_path=booking,public -c timezone=Asia/Bangkok',
  connectionTimeoutMillis: 5000,
});
pool.on('error', (err) => console.error('การเชื่อมต่อฐานข้อมูลที่ว่างอยู่ขัดข้อง:', err.message));

async function connect() {
  try {
    return await pool.connect();
  } catch (err) {
    console.error('เชื่อมต่อฐานข้อมูลไม่ได้:', explainConnectionError(err) ?? (err.message || err.code));
    throw new HttpError(503, 'ฐานข้อมูลไม่พร้อมใช้งาน');
  }
}

async function query(text, params) {
  const client = await connect();
  try {
    return await client.query(text, params);
  } finally {
    client.release();
  }
}

async function withTransaction(work) {
  const client = await connect();
  let broken;
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    // ถ้า ROLLBACK ไม่ได้ ให้ทิ้ง connection นี้ ไม่คืนเข้า pool
    await client.query('ROLLBACK').catch((rollbackError) => { broken = rollbackError; });
    throw err;
  } finally {
    client.release(broken);
  }
}

module.exports = { pool, query, withTransaction };
