// สร้างฐานข้อมูล ตาราง และข้อมูลตัวอย่าง โดยไม่ต้องใช้ createdb/psql
//   npm run db:setup        ใช้ชื่อฐานจาก PGDATABASE
//   npm run db:setup:test   ใช้ชื่อฐานจาก TEST_PGDATABASE
// รันซ้ำได้ ถ้ามีตารางอยู่แล้วจะไม่แก้หรือลบข้อมูลเดิม
const fs = require('node:fs');
const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const { Client, escapeIdentifier } = require('pg');
const { explainConnectionError, findMissingTables, TABLES } = require('../src/db-check');

const SQL_FILE = path.join(__dirname, '..', 'database', 'room_booking.sql');

async function withClient(database, work) {
  const client = new Client({ database, connectionTimeoutMillis: 5000 });
  try {
    await client.connect();
    return await work(client);
  } finally {
    await client.end().catch(() => {});
  }
}

async function main() {
  const variable = process.argv.includes('--test') ? 'TEST_PGDATABASE' : 'PGDATABASE';
  const database = process.env[variable];
  if (!database) throw new Error(`ยังไม่ได้ตั้งค่า ${variable} ให้คัดลอก .env.example เป็น .env ก่อน`);
  if (variable === 'TEST_PGDATABASE' && !database.endsWith('_test')) {
    throw new Error('ชื่อฐานใน TEST_PGDATABASE ต้องลงท้ายด้วย _test');
  }

  // ต่อฐาน postgres ซึ่งมีอยู่เสมอ เพื่อสร้างฐานใหม่
  await withClient('postgres', async (client) => {
    const { rowCount } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [database]);
    if (rowCount) {
      console.log(`มีฐานข้อมูล ${database} อยู่แล้ว`);
      return;
    }
    await client.query(`CREATE DATABASE ${escapeIdentifier(database)} ENCODING 'UTF8' TEMPLATE template0`);
    console.log(`สร้างฐานข้อมูล ${database} แล้ว`);
  });

  await withClient(database, async (client) => {
    const missing = await findMissingTables(client);
    if (!missing.length) {
      console.log('มีตารางครบแล้ว ไม่ได้เปลี่ยนแปลงข้อมูลเดิม');
      return;
    }
    if (missing.length < TABLES.length) {
      throw new Error(
        `ฐาน ${database} มีตารางไม่ครบ (ขาด ${missing.join(', ')}) จึงไม่แก้ให้อัตโนมัติ `
        + 'ให้สำรองข้อมูลแล้วสร้างฐานใหม่ หรือเปลี่ยนชื่อฐานใน .env',
      );
    }
    // ส่งทั้งไฟล์ในคำสั่งเดียว ถ้าผิดพลาดกลางทางจะไม่มีตารางค้างครึ่งๆ กลางๆ
    await client.query(fs.readFileSync(SQL_FILE, 'utf8'));
    console.log('สร้างตารางและข้อมูลตัวอย่างแล้ว');
  });
}

main().catch((err) => {
  console.error('ตั้งค่าฐานข้อมูลไม่สำเร็จ:', explainConnectionError(err) ?? err.message);
  process.exitCode = 1;
});
