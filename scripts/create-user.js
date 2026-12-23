// สร้างบัญชีผู้ใช้ ใช้สร้างผู้ดูแลคนแรก
//   npm run user:create admin@example.com "ชื่อผู้ดูแล" ADMIN
// ระบบสุ่มรหัสผ่านให้และแสดงครั้งเดียว ให้เปลี่ยนหลังล็อกอินครั้งแรก
const crypto = require('node:crypto');
const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const { pool } = require('../src/db');
const { ROLES, createUser } = require('../src/services/users');
const v = require('../src/validate');

async function main() {
  const [email, name, role = 'USER'] = process.argv.slice(2);
  if (!email || !name) {
    throw new Error('วิธีใช้: npm run user:create <อีเมล> "<ชื่อ>" <ADMIN|APPROVER|USER>');
  }
  const password = crypto.randomBytes(12).toString('base64url');
  const user = await createUser({
    email: v.maxEmail(150)(email, 'email').toLowerCase(),
    display_name: v.maxText(150)(name, 'ชื่อ'),
    role: v.oneOf(...ROLES)(role, 'role'),
    password,
  });
  console.log(`สร้างบัญชี ${user.email} (${user.role}) แล้ว`);
  console.log(`รหัสผ่านชั่วคราว: ${password}`);
}

main().catch((err) => {
  const messages = { 23505: 'มีบัญชีอีเมลนี้อยู่แล้ว', '42P01': 'ฐานยังเป็นรุ่นเก่า ให้รัน npm run db:migrate' };
  console.error('สร้างบัญชีไม่สำเร็จ:', messages[err.code] ?? err.message);
  process.exitCode = 1;
}).finally(() => pool.end());
