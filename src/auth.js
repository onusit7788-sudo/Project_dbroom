const crypto = require('node:crypto');
const { HttpError } = require('./errors');
const { findSessionUser } = require('./services/users');
const v = require('./validate');

const MESSAGE = 'ไม่ได้รับอนุญาต ต้องส่ง API key ใน header x-api-key';
const SYSTEM = { type: 'SYSTEM' };
const PUBLIC_ROUTES = ['GET /health', 'POST /auth/login'];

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

// ระบุผู้เรียกใน req.actor: ระบบ (API key) หรือผู้ใช้ (Bearer token จาก /auth/login)
// ติดตั้งที่ /api ค่า req.path จึงไม่มี /api นำหน้า
async function authenticate(req, res, next) {
  if (PUBLIC_ROUTES.includes(`${req.method} ${req.path}`)) return next();

  const key = req.get('x-api-key');
  const token = /^Bearer (\S+)$/i.exec(req.get('authorization') ?? '')?.[1];
  if (!key && token) {
    const user = await findSessionUser(token);
    if (!user) {
      throw new HttpError(401, 'เซสชันไม่ถูกต้องหรือหมดอายุ กรุณาล็อกอินใหม่', { reason: 'invalid_token' });
    }
    req.actor = { type: 'USER', ...user };
    return next();
  }
  if (!isAuthOff()) {
    if (!key) throw new HttpError(401, MESSAGE, { reason: 'missing_api_key' });
    if (!isValidKey(key)) throw new HttpError(401, MESSAGE, { reason: 'invalid_api_key' });
  }
  req.actor = SYSTEM;
  next();
}

const forbidden = (message = 'บัญชีนี้ไม่มีสิทธิ์ทำรายการนี้') =>
  new HttpError(403, message, { reason: 'forbidden' });

// API key ทำได้ทุกอย่างเหมือนเดิม ส่วนผู้ใช้ต้องมีบทบาทตามที่ระบุ
const requireRole = (...roles) => (req, res, next) => {
  if (req.actor.type === 'USER' && !roles.includes(req.actor.role)) throw forbidden();
  next();
};

// สำหรับ endpoint ของบัญชีผู้ใช้ ซึ่ง API key ใช้ไม่ได้ คีย์ที่รั่วจึงสร้างบัญชีไม่ได้
const requireUser = (...roles) => (req, res, next) => {
  if (req.actor.type !== 'USER') throw forbidden('ต้องล็อกอินด้วยบัญชีผู้ใช้ ใช้ API key ไม่ได้');
  requireRole(...roles)(req, res, next);
};

const isRegularUser = (actor) => actor.type === 'USER' && actor.role === 'USER';
const isAdmin = (actor) => actor.type === 'SYSTEM' || actor.role === 'ADMIN';
const isOwner = (actor, record) => record.organizer_email.toLowerCase() === actor.email;

// record คือการจองหรือชุดจองซ้ำ ผู้อนุมัติดูได้ทุกรายการ แต่แก้ได้เฉพาะของตัวเอง
function assertCanView(actor, record) {
  if (isRegularUser(actor) && !isOwner(actor, record)) throw forbidden('ดูได้เฉพาะการจองของตัวเอง');
}
function assertCanManage(actor, record) {
  if (!isAdmin(actor) && !isOwner(actor, record)) throw forbidden('แก้ไขได้เฉพาะการจองของตัวเอง');
}

// ผู้ทำรายการ: ผู้ใช้ใช้ชื่อจากบัญชีเสมอ ส่วนระบบใช้ performed_by ที่ส่งมา
function performerOf(req, { required = true } = {}) {
  const { actor } = req;
  if (actor.type === 'USER') return { name: actor.display_name, userId: actor.user_id, actor };
  const { performed_by } = v.read(req.body, { performed_by: v.text }, required ? ['performed_by'] : []);
  return { name: performed_by, userId: null, actor };
}

// เติมผู้จองจากบัญชี ผู้ที่ไม่ใช่ผู้ดูแลจองแทนคนอื่นไม่ได้
function withOrganizer(req) {
  const { actor, body } = req;
  if (actor.type !== 'USER') return body;
  const input = { ...body };
  if (isAdmin(actor)) {
    input.organizer_email ||= actor.email;
    input.organizer_name ||= actor.display_name;
    return input;
  }
  if (input.organizer_email && String(input.organizer_email).trim().toLowerCase() !== actor.email) {
    throw forbidden('จองแทนคนอื่นไม่ได้ organizer_email ต้องเป็นอีเมลของบัญชีนี้');
  }
  return { ...input, organizer_email: actor.email, organizer_name: actor.display_name };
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

module.exports = {
  authenticate, requireRole, requireUser, isRegularUser, isAdmin, forbidden,
  assertCanView, assertCanManage, performerOf, withOrganizer, assertAuthConfigured,
};
