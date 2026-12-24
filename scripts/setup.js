// ตั้งค่าครั้งแรกในคำสั่งเดียว: npm run setup
//   สร้าง .env -> สร้าง API key -> ถามรหัสผ่าน PostgreSQL -> สร้างฐานข้อมูล
// รันซ้ำได้ ค่าที่มีอยู่แล้วใน .env และข้อมูลเดิมในฐานจะไม่ถูกลบ
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const ENV_FILE = path.join(ROOT, '.env');
const MAX_ATTEMPTS = 3;

let dotenv;
let Client;
let explainConnectionError;
try {
  dotenv = require('dotenv');
  ({ Client } = require('pg'));
  ({ explainConnectionError } = require('../src/db-check'));
} catch (err) {
  if (err.code !== 'MODULE_NOT_FOUND') throw err;
  console.error('ยังไม่ได้ติดตั้งไลบรารี ให้รัน npm install ก่อน แล้วรัน npm run setup ใหม่');
  process.exit(1);
}

const readEnv = () => dotenv.parse(fs.readFileSync(ENV_FILE));

// ครอบค่าด้วยเครื่องหมายที่ไม่มีอยู่ในค่า เพื่อให้ dotenv อ่านกลับได้ตรงเดิม
function quote(value) {
  const mark = ["'", '`', '"'].find((char) => !value.includes(char));
  if (!mark || (mark === '"' && value.includes('\\'))) {
    throw new Error('รหัสผ่านมีเครื่องหมายคำพูดหลายแบบปนกัน ให้ใส่ PGPASSWORD ใน .env เอง');
  }
  return mark + value + mark;
}

function saveEnv(name, value) {
  const text = fs.readFileSync(ENV_FILE, 'utf8');
  const line = `${name}=${value}`;
  const pattern = new RegExp(`^${name}=[^\\r\\n]*`, 'm');
  // ใช้ฟังก์ชันแทนข้อความ เพราะรหัสผ่านอาจมี $ ซึ่ง replace ตีความเป็นคำสั่ง
  fs.writeFileSync(ENV_FILE, pattern.test(text)
    ? text.replace(pattern, () => line)
    : `${text.replace(/\s*$/, '')}\n${line}\n`);
}

// อ่านรหัสผ่านโดยไม่แสดงบนหน้าจอ
function askPassword(prompt) {
  const { stdin, stdout } = process;
  return new Promise((resolve, reject) => {
    let value = '';
    stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.setEncoding('utf8');
    const finish = (settle, result) => {
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write('\n');
      settle(result);
    };
    function onData(chunk) {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') return finish(resolve, value);
        if (char === '\u0003') return finish(reject, new Error('ยกเลิกแล้ว'));
        if (char === '\b' || char === '\u007f') value = value.slice(0, -1);
        else if (char >= ' ') value += char;
      }
    }
    stdin.on('data', onData);
    stdin.resume();
  });
}

async function tryConnect(settings) {
  const client = new Client({
    host: settings.PGHOST,
    port: Number(settings.PGPORT) || undefined,
    user: settings.PGUSER,
    password: settings.PGPASSWORD,
    database: 'postgres',
    connectionTimeoutMillis: 5000,
  });
  try {
    await client.connect();
  } finally {
    await client.end().catch(() => {});
  }
}

const isPasswordError = (err) =>
  err.code === '28P01' || /password must be a (non-empty )?string/.test(err.message);

async function ensurePassword() {
  for (let attempt = 0; ; attempt += 1) {
    // ค่าที่ตั้งในเครื่อง (process.env) มาก่อนค่าในไฟล์ เหมือนตอนรัน npm start
    const settings = { ...readEnv(), ...process.env };
    try {
      await tryConnect(settings);
      return;
    } catch (err) {
      if (!isPasswordError(err)) throw new Error(explainConnectionError(err) ?? err.message);
      if (process.env.PGPASSWORD !== undefined) {
        throw new Error('PGPASSWORD ที่ตั้งไว้ใน environment ของเครื่องไม่ถูกต้อง');
      }
      if (attempt >= MAX_ATTEMPTS) throw new Error('รหัสผ่านไม่ถูกต้อง ให้ตรวจรหัสผ่านแล้วรัน npm run setup ใหม่');
      if (!process.stdin.isTTY) {
        throw new Error('PGPASSWORD ใน .env ว่างหรือไม่ถูกต้อง ให้แก้แล้วรัน npm run setup ใหม่');
      }
      if (attempt > 0 || settings.PGPASSWORD) console.log('รหัสผ่านไม่ถูกต้อง ลองใหม่อีกครั้ง');
      const password = await askPassword(
        `รหัสผ่าน PostgreSQL ของผู้ใช้ ${settings.PGUSER} (พิมพ์แล้วจะไม่แสดง กด Enter เมื่อเสร็จ): `,
      );
      saveEnv('PGPASSWORD', quote(password));
    }
  }
}

async function main() {
  if (fs.existsSync(ENV_FILE)) {
    console.log('[1/3] มีไฟล์ .env อยู่แล้ว ใช้ค่าเดิม');
  } else {
    fs.copyFileSync(path.join(ROOT, '.env.example'), ENV_FILE);
    console.log('[1/3] สร้างไฟล์ .env แล้ว');
  }
  if (!readEnv().API_KEYS?.trim()) {
    saveEnv('API_KEYS', crypto.randomBytes(32).toString('hex'));
    console.log('      สร้าง API key ใส่ .env แล้ว');
  }

  await ensurePassword();
  console.log('[2/3] เชื่อมต่อ PostgreSQL ได้แล้ว');

  console.log('[3/3] เตรียมฐานข้อมูล');
  const { status } = spawnSync(process.execPath, [path.join(__dirname, 'setup-db.js')], { stdio: 'inherit' });
  if (status !== 0) throw new Error('สร้างฐานข้อมูลไม่สำเร็จ ดูสาเหตุด้านบน');

  const port = process.env.PORT || readEnv().PORT || 3001;
  console.log(`
ตั้งค่าเสร็จแล้ว
  1. เปิด API ด้วย       npm start
  2. เปิดเบราว์เซอร์ที่    http://localhost:${port}
  3. ใส่คีย์             ค่าหลัง API_KEYS= ในไฟล์ .env`);
}

main().catch((err) => {
  console.error('ตั้งค่าไม่สำเร็จ:', err.message);
  process.exitCode = 1;
});
