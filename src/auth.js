const crypto = require('node:crypto');
const { HttpError } = require('./errors');

const MESSAGE = 'ไม่ได้รับอนุญาต ต้องส่ง API key ใน header x-api-key';

const sha256 = (value) => crypto.createHash('sha256').update(value).digest();
const configuredKeys = () =>
  (process.env.API_KEYS ?? '').split(',').map((key) => key.trim()).filter(Boolean);
const isAuthOff = () => process.env.API_AUTH === 'off';

// เทียบ hash กับทุกคีย์โดยไม่หยุดเมื่อเจอ เพื่อไม่ให้เดาคีย์จากเวลาตอบได้
function isValidKey(provided) {
  const hash = sha256(provided);
  let valid = false;
  for (const key of configuredKeys()) {
    if (crypto.timingSafeEqual(hash, sha256(key))) valid = true;
  }
  return valid;
}

// ติดตั้งที่ /api ค่า req.path จึงไม่มี /api นำหน้า
function requireApiKey(req, res, next) {
  if (isAuthOff() || (req.method === 'GET' && req.path === '/health')) return next();
  const provided = req.get('x-api-key');
  if (!provided) throw new HttpError(401, MESSAGE, { reason: 'missing_api_key' });
  if (!isValidKey(provided)) throw new HttpError(401, MESSAGE, { reason: 'invalid_api_key' });
  next();
}

// เรียกตอนเปิดเซิร์ฟเวอร์ ไม่ยอมเปิด API แบบไม่มีคีย์โดยไม่ตั้งใจ
function assertAuthConfigured() {
  if (isAuthOff()) {
    console.warn('คำเตือน: ปิดการตรวจ API key อยู่ (API_AUTH=off) ใช้เฉพาะตอนพัฒนาเท่านั้น');
  } else if (!configuredKeys().length) {
    throw new Error(
      'ยังไม่ได้ตั้งค่า API_KEYS ใน .env สร้างคีย์ด้วยคำสั่ง '
      + `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))" `
      + 'แล้วใส่เป็น API_KEYS=<คีย์>',
    );
  }
}

module.exports = { requireApiKey, assertAuthConfigured };
