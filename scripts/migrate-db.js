// ปรับฐานข้อมูลที่มีอยู่ให้เป็นรุ่นล่าสุด โดยไม่ลบข้อมูลเดิม
//   npm run db:migrate        ใช้ชื่อฐานจาก PGDATABASE
//   npm run db:migrate:test   ใช้ชื่อฐานจาก TEST_PGDATABASE
// รันทุกไฟล์ใน database/migrations ตามชื่อ ทุกไฟล์ต้องเขียนให้รันซ้ำได้ และมี BEGIN/COMMIT ของตัวเอง
const fs = require('node:fs');
const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const { Client } = require('pg');
const { explainConnectionError, findMissingTables } = require('../src/db-check');

const MIGRATIONS_DIR = path.join(__dirname, '..', 'database', 'migrations');

function targetDatabase() {
  const variable = process.argv.includes('--test') ? 'TEST_PGDATABASE' : 'PGDATABASE';
  const database = process.env[variable];
  if (!database) throw new Error(`ยังไม่ได้ตั้งค่า ${variable} ให้คัดลอก .env.example เป็น .env ก่อน`);
  if (variable === 'TEST_PGDATABASE' && !database.endsWith('_test')) {
    throw new Error('ชื่อฐานใน TEST_PGDATABASE ต้องลงท้ายด้วย _test');
  }
  return database;
}

async function withClient(database, work) {
  const client = new Client({ database, connectionTimeoutMillis: 5000 });
  try {
    await client.connect();
    return await work(client);
  } finally {
    await client.end().catch(() => {});
  }
}

async function runMigrations(client) {
  const files = fs.readdirSync(MIGRATIONS_DIR).filter((name) => name.endsWith('.sql')).sort();
  for (const file of files) {
    try {
      await client.query(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
    } catch (err) {
      throw new Error(`${file}: ${err.message}`, { cause: err });
    }
    console.log(`รัน migration ${file} แล้ว`);
  }
}

async function main() {
  const database = targetDatabase();
  await withClient(database, async (client) => {
    if ((await findMissingTables(client)).length) {
      throw new Error(`ฐาน ${database} ยังไม่มีตารางครบ ให้รัน npm run db:setup (ฐานทดสอบใช้ npm run db:setup:test) ก่อน`);
    }
    await runMigrations(client);
  });
}

if (require.main === module) {
  main().catch((err) => {
    console.error('ปรับฐานข้อมูลไม่สำเร็จ:', explainConnectionError(err) ?? err.message);
    process.exitCode = 1;
  });
}

module.exports = { targetDatabase, withClient, runMigrations };
