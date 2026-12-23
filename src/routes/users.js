const { Router } = require('express');
const { requireUser } = require('../auth');
const { query, withTransaction } = require('../db');
const { HttpError } = require('../errors');
const users = require('../services/users');
const v = require('../validate');

const auth = Router();
const router = Router();

const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60 * 1000;
const failures = new Map(); // `${ip} ${email}` -> { count, until }

function password(value, field) {
  if (typeof value !== 'string' || value.length < 8 || value.length > 200) {
    throw new HttpError(400, `ค่า ${field} ไม่ถูกต้อง: ต้องยาว 8 ถึง 200 ตัวอักษร`, { field });
  }
  return value;
}
const lowerEmail = (value, field) => v.maxEmail(150)(value, field).toLowerCase();
const anyString = (value, field) => {
  if (typeof value !== 'string') throw new HttpError(400, `ค่า ${field} ไม่ถูกต้อง: ต้องเป็นข้อความ`, { field });
  return value.slice(0, 200);
};

function recordFailure(key) {
  const now = Date.now();
  if (failures.size > 10000) {
    for (const [k, entry] of failures) if (entry.until < now) failures.delete(k);
  }
  const entry = failures.get(key);
  const count = entry && entry.until > now ? entry.count + 1 : 1;
  failures.set(key, { count, until: now + LOCK_MS });
}

// ---------- ล็อกอิน ----------

auth.post('/login', async (req, res) => {
  const input = v.read(req.body, { email: lowerEmail, password: anyString }, ['email', 'password']);
  const key = `${req.ip} ${input.email}`;
  const entry = failures.get(key);
  if (entry && entry.count >= MAX_FAILURES && entry.until > Date.now()) {
    throw new HttpError(429, 'ล็อกอินผิดหลายครั้ง กรุณารอ 15 นาทีแล้วลองใหม่', { reason: 'too_many_attempts' });
  }
  recordFailure(key); // นับก่อนตรวจ เพื่อกันการยิงพร้อมกันหลายคำขอ
  const user = await users.checkCredentials(input.email, input.password);
  if (!user) {
    throw new HttpError(401, 'อีเมลหรือรหัสผ่านไม่ถูกต้อง', { reason: 'invalid_credentials' });
  }
  failures.delete(key);
  const session = await users.createSession(user.user_id);
  const { user_id, email, display_name, role } = user;
  res.json({ data: { ...session, user: { user_id, email, display_name, role } } });
});

auth.use(requireUser(...users.ROLES));

auth.get('/me', (req, res) => {
  const { user_id, email, display_name, role } = req.actor;
  res.json({ data: { user_id, email, display_name, role } });
});

auth.post('/logout', async (req, res) => {
  await query('DELETE FROM user_sessions WHERE token_hash = $1', [req.actor.token_hash]);
  res.status(204).end();
});

// เปลี่ยนแล้วเซสชันอื่นของบัญชีนี้จะหลุดทั้งหมด
auth.post('/change-password', async (req, res) => {
  const input = v.read(
    req.body,
    { current_password: anyString, new_password: password },
    ['current_password', 'new_password'],
  );
  if (!await users.checkCredentials(req.actor.email, input.current_password)) {
    throw new HttpError(400, 'รหัสผ่านปัจจุบันไม่ถูกต้อง', { field: 'current_password' });
  }
  const hash = await users.hashPassword(input.new_password);
  await withTransaction(async (client) => {
    await client.query('UPDATE users SET password_hash = $2 WHERE user_id = $1', [req.actor.user_id, hash]);
    await client.query(
      'DELETE FROM user_sessions WHERE user_id = $1 AND token_hash <> $2',
      [req.actor.user_id, req.actor.token_hash],
    );
  });
  res.status(204).end();
});

// ---------- จัดการบัญชี (ผู้ดูแลเท่านั้น) ----------

const PATCH_FIELDS = {
  display_name: v.maxText(150),
  role: v.oneOf(...users.ROLES),
  is_active: v.bool,
  password,
};

router.use(requireUser('ADMIN'));

router.get('/', async (req, res) => {
  const { rows } = await query(`SELECT ${users.PUBLIC_COLUMNS} FROM users ORDER BY user_id`);
  res.json({ data: rows });
});

router.post('/', async (req, res) => {
  const input = v.read(
    req.body,
    { email: lowerEmail, display_name: v.maxText(150), role: v.oneOf(...users.ROLES), password },
    ['email', 'display_name', 'password'],
  );
  res.status(201).json({ data: await users.createUser({ ...input, role: input.role ?? 'USER' }) });
});

// แก้อีเมลไม่ได้ เพราะใช้ระบุเจ้าของการจอง
router.patch('/:id', async (req, res) => {
  const id = v.integer(req.params.id, 'id');
  const patch = v.readPatch(req.body, PATCH_FIELDS);
  if (id === req.actor.user_id && ('role' in patch || 'is_active' in patch)) {
    throw new HttpError(400, 'แก้บทบาทหรือปิดบัญชีของตัวเองไม่ได้ ให้ผู้ดูแลคนอื่นทำ');
  }
  const hash = patch.password ? await users.hashPassword(patch.password) : null;
  const data = await withTransaction(async (client) => {
    const { rows } = await client.query(
      `UPDATE users
       SET display_name = COALESCE($2, display_name), role = COALESCE($3, role),
           is_active = COALESCE($4, is_active), password_hash = COALESCE($5, password_hash)
       WHERE user_id = $1 RETURNING ${users.PUBLIC_COLUMNS}`,
      [id, patch.display_name, patch.role, patch.is_active, hash],
    );
    if (!rows[0]) throw new HttpError(404, 'ไม่พบบัญชีผู้ใช้');
    if (hash || patch.is_active === false) {
      await client.query('DELETE FROM user_sessions WHERE user_id = $1', [id]);
    }
    return rows[0];
  });
  res.json({ data });
});

module.exports = { auth, users: router };
