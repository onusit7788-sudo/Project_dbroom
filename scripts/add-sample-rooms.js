// เพิ่มห้องตัวอย่างจาก database/sample_rooms.sql รันซ้ำได้ ไม่แก้ห้องที่มีอยู่แล้ว
//   npm run db:sample-rooms   ใช้ชื่อฐานจาก PGDATABASE (เติม -- --test = ใช้ TEST_PGDATABASE)
const fs = require('node:fs');
const path = require('node:path');
const { targetDatabase, withClient } = require('./migrate-db');
const { explainConnectionError } = require('../src/db-check');

const SQL_FILE = path.join(__dirname, '..', 'database', 'sample_rooms.sql');

async function main() {
  await withClient(targetDatabase(), async (client) => {
    const count = async () => (await client.query('SELECT count(*)::int AS n FROM booking.rooms')).rows[0].n;
    const before = await count();
    await client.query(fs.readFileSync(SQL_FILE, 'utf8'));
    const after = await count();
    console.log(`เพิ่มห้องตัวอย่าง ${after - before} ห้อง (ทั้งหมด ${after} ห้อง)`);
  });
}

main().catch((err) => {
  console.error('เพิ่มห้องตัวอย่างไม่สำเร็จ:', explainConnectionError(err) ?? err.message);
  process.exitCode = 1;
});
