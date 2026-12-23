const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { query } = require('../db');

const scrypt = promisify(crypto.scrypt);
const COST = { N: 16384, r: 8, p: 5 };
const KEY_LENGTH = 32;
const SESSION_HOURS = 12;
const ROLES = ['ADMIN', 'APPROVER', 'USER'];
const PUBLIC_COLUMNS = 'user_id, email, display_name, role, is_active, created_at, updated_at';

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

// รูปแบบ scrypt$N$r$p$salt$hash เก็บค่า cost ไว้ด้วย เพื่อให้เพิ่มความแรงภายหลังได้
async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, KEY_LENGTH, COST);
  return ['scrypt', COST.N, COST.r, COST.p, salt.toString('hex'), hash.toString('hex')].join('$');
}

async function verifyPassword(password, stored) {
  const [, N, r, p, salt, hash] = stored.split('$');
  const actual = await scrypt(password, Buffer.from(salt, 'hex'), KEY_LENGTH, {
    N: Number(N), r: Number(r), p: Number(p),
  });
  return crypto.timingSafeEqual(actual, Buffer.from(hash, 'hex'));
}

// ใช้เมื่อไม่พบอีเมล เพื่อให้ใช้เวลาเท่ากัน จะได้เดาไม่ได้ว่ามีบัญชีหรือไม่
const dummyHash = hashPassword(crypto.randomBytes(16).toString('hex'));

// คืน undefined ถ้าอีเมลหรือรหัสผ่านไม่ถูกต้อง หรือบัญชีถูกปิด
async function checkCredentials(email, password) {
  const { rows: [user] } = await query('SELECT * FROM users WHERE email = $1', [email]);
  const valid = await verifyPassword(password, user?.password_hash ?? await dummyHash);
  return valid && user?.is_active ? user : undefined;
}

async function createUser({ email, display_name, role, password }) {
  const { rows } = await query(
    `INSERT INTO users (email, display_name, role, password_hash)
     VALUES ($1, $2, $3, $4) RETURNING ${PUBLIC_COLUMNS}`,
    [email, display_name, role, await hashPassword(password)],
  );
  return rows[0];
}

async function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  await query('DELETE FROM user_sessions WHERE expires_at < now()');
  const { rows } = await query(
    `INSERT INTO user_sessions (token_hash, user_id, expires_at)
     VALUES ($1, $2, now() + make_interval(hours => $3)) RETURNING expires_at`,
    [sha256(token), userId, SESSION_HOURS],
  );
  return { token, expires_at: rows[0].expires_at };
}

async function findSessionUser(token) {
  const { rows } = await query(
    `SELECT u.user_id, u.email, u.display_name, u.role, s.token_hash
     FROM user_sessions s JOIN users u USING (user_id)
     WHERE s.token_hash = $1 AND s.expires_at > now() AND u.is_active`,
    [sha256(token)],
  );
  return rows[0];
}

module.exports = {
  ROLES, PUBLIC_COLUMNS, hashPassword, verifyPassword, checkCredentials,
  createUser, createSession, findSessionUser,
};
