const TABLES = [
  'buildings', 'rooms', 'amenities', 'room_amenities', 'room_blackouts',
  'recurrence_series', 'bookings', 'booking_logs',
];

// คอลัมน์ที่เพิ่มโดย database/migrations
const MIGRATED_COLUMNS = [
  'rooms.contact_name', 'rooms.contact_email', 'rooms.contact_phone',
  'bookings.external_ref', 'recurrence_series.external_ref',
  'users.password_hash', 'user_sessions.token_hash', 'notifications.status',
  'booking_logs.performed_by_user_id', 'rooms.allow_overnight',
];

// แปลสาเหตุที่ต่อฐานข้อมูลไม่ได้เป็นวิธีแก้ คืน null ถ้าไม่รู้จัก
function explainConnectionError(err) {
  const { PGHOST = 'localhost', PGPORT = '5432', PGUSER = '(ไม่ได้ตั้งค่า)' } = process.env;
  if (/password must be a (non-empty )?string/.test(err.message)) {
    return 'ยังไม่ได้ใส่รหัสผ่าน ให้รัน npm run setup หรือใส่ PGPASSWORD ใน .env';
  }
  if (err.code === '28P01' || err.code === '28000') {
    return `PostgreSQL ไม่ยอมรับผู้ใช้ ${PGUSER} ให้ตรวจ PGUSER และ PGPASSWORD ใน .env `
      + '(ถ้ารหัสผ่านมี # ให้ครอบด้วยเครื่องหมาย \')';
  }
  if (err.code === '3D000') {
    return `${err.message} ให้รัน npm run db:setup (ฐานทดสอบใช้ npm run db:setup:test)`;
  }
  if (err.code === 'ENOTFOUND') return `ไม่พบเครื่อง ${PGHOST} ให้ตรวจ PGHOST ใน .env`;
  if (err.code === 'ECONNREFUSED' || err.code === 'ETIMEDOUT' || /timeout/.test(err.message)) {
    return `ติดต่อ PostgreSQL ที่ ${PGHOST}:${PGPORT} ไม่ได้ `
      + 'ให้ตรวจว่าเปิด PostgreSQL แล้ว และ PGHOST, PGPORT ใน .env ถูกต้อง';
  }
  return null;
}

// db คือ pool หรือ client ของ pg
async function findMissingTables(db) {
  const { rows } = await db.query(
    `SELECT name FROM unnest($1::text[]) AS name
     WHERE to_regclass('booking.' || name) IS NULL`,
    [TABLES],
  );
  return rows.map((row) => row.name);
}

async function findMissingColumns(db) {
  const { rows } = await db.query(
    `SELECT name FROM unnest($1::text[]) AS name
     WHERE NOT EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'booking' AND table_name || '.' || column_name = name)`,
    [MIGRATED_COLUMNS],
  );
  return rows.map((row) => row.name);
}

module.exports = { TABLES, explainConnectionError, findMissingTables, findMissingColumns };
