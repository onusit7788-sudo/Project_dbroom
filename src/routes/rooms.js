const { Router } = require('express');
const { requireRole } = require('../auth');
const { query, withTransaction } = require('../db');
const { HttpError } = require('../errors');
const v = require('../validate');

const router = Router();
const ROOM_TYPES = ['MEETING', 'BOARDROOM', 'TRAINING', 'HUDDLE', 'AUDITORIUM'];

const FIELDS = {
  building_id: v.integer,
  room_code: v.maxText(20),
  room_name: v.maxText(150),
  floor: v.floor,
  capacity: v.smallint,
  room_type: v.oneOf(...ROOM_TYPES),
  description: v.text,
  requires_approval: v.bool,
  open_time: v.time,
  close_time: v.time,
  is_active: v.bool,
  contact_name: v.maxText(150),
  contact_email: v.maxEmail(150),
  contact_phone: v.maxText(20),
  allow_overnight: v.bool,
};
const REQUIRED = ['building_id', 'room_code', 'room_name', 'floor', 'capacity'];
const NULLABLE = ['description', 'contact_name', 'contact_email', 'contact_phone'];
const DEFAULTS = {
  room_type: 'MEETING', requires_approval: false,
  open_time: '08:00:00', close_time: '18:00:00', is_active: true, allow_overnight: true,
};
// แก้ฟิลด์เหล่านี้แล้วการจองเดิมอาจไม่ผ่านกฎของห้อง
const RULE_FIELDS = ['capacity', 'open_time', 'close_time', 'is_active', 'allow_overnight'];

// รูปแบบเดียวกับ findAmenities แต่รวมเป็นอาร์เรย์ในแถวของห้อง
const AMENITIES_COLUMN = `, COALESCE((
       SELECT json_agg(json_build_object(
                'amenity_id', a.amenity_id, 'amenity_code', a.amenity_code,
                'amenity_name', a.amenity_name, 'quantity', ra.quantity, 'note', ra.note)
              ORDER BY a.amenity_id)
       FROM room_amenities ra JOIN amenities a USING (amenity_id)
       WHERE ra.room_id = r.room_id), '[]') AS amenities`;

// db คือ client ของ transaction ถ้าไม่ส่งจะใช้ pool
async function findAmenities(roomId, db = { query }) {
  const { rows } = await db.query(
    `SELECT a.amenity_id, a.amenity_code, a.amenity_name, ra.quantity, ra.note
     FROM room_amenities ra JOIN amenities a USING (amenity_id)
     WHERE ra.room_id = $1 ORDER BY a.amenity_id`,
    [roomId],
  );
  return rows;
}

async function lockRoom(client, id) {
  const { rows } = await client.query('SELECT * FROM rooms WHERE room_id = $1 FOR UPDATE', [id]);
  if (!rows[0]) throw new HttpError(404, 'ไม่พบห้อง');
  return rows[0];
}

// เวลาเป็นข้อความ HH:MM:SS จึงเทียบกันตรงๆ ได้
function assertRoomHours({ open_time, close_time }) {
  if (close_time <= open_time) {
    throw new HttpError(400, 'เวลาปิดห้อง (close_time) ต้องอยู่หลังเวลาเปิดห้อง (open_time)', {
      open_time, close_time,
    });
  }
}

// ให้ foreign key เป็นผู้ตรวจ แล้วเปลี่ยนเป็นข้อความที่บอกฟิลด์ชัดเจน
const missingReference = (message, field) => (err) => {
  throw err.code === '23503' ? new HttpError(400, message, { field }) : err;
};
const buildingNotFound = missingReference('ไม่พบอาคารที่ระบุ', 'building_id');
const amenityNotFound = missingReference('ไม่พบอุปกรณ์ที่ระบุบางรายการ', 'amenity_id');

async function findRoom(id, db = { query }) {
  const { rows } = await db.query(
    `SELECT r.*, b.building_code, b.building_name
     FROM rooms r JOIN buildings b USING (building_id)
     WHERE r.room_id = $1`,
    [id],
  );
  if (!rows[0]) throw new HttpError(404, 'ไม่พบห้อง');
  return rows[0];
}

router.get('/', async (req, res) => {
  const filter = v.read(req.query, {
    building_id: v.integer,
    min_capacity: v.integer,
    room_type: v.oneOf(...ROOM_TYPES),
    amenity: v.text,
    active: v.boolean,
    include: v.oneOf('amenities'),
  });
  const amenities = filter.amenity?.split(',').map((code) => code.trim()).filter(Boolean) ?? null;

  const { rows } = await query(
    `SELECT r.*, b.building_code, b.building_name${filter.include ? AMENITIES_COLUMN : ''}
     FROM rooms r JOIN buildings b USING (building_id)
     WHERE ($1::int IS NULL OR r.building_id = $1)
       AND ($2::int IS NULL OR r.capacity >= $2)
       AND ($3::text IS NULL OR r.room_type = $3)
       AND ($4::boolean IS NULL OR r.is_active = $4)
       AND NOT EXISTS (          -- ไม่มีอุปกรณ์ที่ขอตัวใดที่ห้องนี้ขาด
         SELECT 1 FROM unnest($5::text[]) AS wanted(code)
         WHERE NOT EXISTS (
           SELECT 1 FROM room_amenities ra JOIN amenities a USING (amenity_id)
           WHERE ra.room_id = r.room_id AND a.amenity_code = wanted.code))
     ORDER BY r.room_code`,
    [filter.building_id, filter.min_capacity, filter.room_type, filter.active, amenities],
  );
  res.json({ data: rows });
});

// ต้องประกาศก่อน /:id
router.get('/available', async (req, res) => {
  // overnight = true: ช่วงนี้เป็นส่วนหนึ่งของการจองข้ามคืน แม้ตัวมันเองจะจบในวันเดียวกัน
  const { start_at, end_at, capacity, overnight } = v.read(
    req.query,
    { start_at: v.timestamp, end_at: v.timestamp, capacity: v.integer, overnight: v.boolean },
    ['start_at', 'end_at'],
  );
  v.assertTimeOrder(start_at, end_at);

  const { rows } = await query(
    `SELECT r.*
     FROM rooms r
     WHERE r.is_active
       AND r.capacity >= $3::int
       AND CASE
         WHEN $4::boolean OR ($1::timestamptz AT TIME ZONE 'Asia/Bangkok')::date
           <> ($2::timestamptz AT TIME ZONE 'Asia/Bangkok')::date THEN r.allow_overnight
         ELSE ($1::timestamptz AT TIME ZONE 'Asia/Bangkok')::time >= r.open_time
          AND ($2::timestamptz AT TIME ZONE 'Asia/Bangkok')::time <= r.close_time
       END
       AND NOT EXISTS (
         SELECT 1 FROM bookings b
         WHERE b.room_id = r.room_id AND b.status IN ('PENDING','CONFIRMED')
           AND tstzrange(b.start_at, b.end_at, '[)')
            && tstzrange($1::timestamptz, $2::timestamptz, '[)'))
       AND NOT EXISTS (
         SELECT 1 FROM room_blackouts x
         WHERE x.room_id = r.room_id
           AND tstzrange(x.start_at, x.end_at, '[)')
            && tstzrange($1::timestamptz, $2::timestamptz, '[)'))
     ORDER BY r.capacity, r.room_code`,
    [start_at, end_at, capacity ?? 1, overnight ?? false],
  );
  res.json({ data: rows });
});

router.get('/:id', async (req, res) => {
  const room = await findRoom(v.integer(req.params.id, 'id'));
  res.json({ data: { ...room, amenities: await findAmenities(room.room_id) } });
});

router.get('/:id/schedule', async (req, res) => {
  const id = v.integer(req.params.id, 'id');
  const { date } = v.read(req.query, { date: v.date }, ['date']);
  const room = await findRoom(id);

  const bookings = await query(
    `SELECT booking_id, booking_no, title, organizer_name, start_at, end_at, attendee_count, status
     FROM bookings
     WHERE room_id = $1 AND status IN ('PENDING','CONFIRMED','COMPLETED')
       AND start_at < $2::date + 1 AND end_at > $2::date
     ORDER BY start_at`,
    [id, date],
  );
  const blackouts = await query(
    `SELECT * FROM room_blackouts
     WHERE room_id = $1 AND start_at < $2::date + 1 AND end_at > $2::date
     ORDER BY start_at`,
    [id, date],
  );
  res.json({ data: { room, date, bookings: bookings.rows, blackouts: blackouts.rows } });
});

// ---------- จัดการห้อง ----------

router.post('/', requireRole('ADMIN'), async (req, res) => {
  const input = v.read(req.body, FIELDS, REQUIRED);
  for (const [field, value] of Object.entries(DEFAULTS)) input[field] ??= value;
  assertRoomHours(input);

  const { rows } = await query(
    `INSERT INTO rooms
       (building_id, room_code, room_name, floor, capacity, room_type, description,
        requires_approval, open_time, close_time, is_active,
        contact_name, contact_email, contact_phone, allow_overnight)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
     RETURNING room_id`,
    Object.keys(FIELDS).map((field) => input[field]),
  ).catch(buildingNotFound);
  res.status(201).json({ data: { ...await findRoom(rows[0].room_id), amenities: [] } });
});

// การจองที่ยังมีผลและยังไม่เริ่ม ซึ่งไม่ผ่านกฎตามค่าใหม่ของห้อง
async function findAffectedBookings(client, room) {
  const { rows } = await client.query(
    `SELECT * FROM bookings
     WHERE room_id = $1 AND status IN ('PENDING','CONFIRMED') AND start_at > now()
       AND (NOT $2::boolean
         OR attendee_count > $3::int
         OR CASE
           WHEN (start_at AT TIME ZONE 'Asia/Bangkok')::date
             <> (end_at AT TIME ZONE 'Asia/Bangkok')::date THEN NOT $6::boolean
           ELSE (start_at AT TIME ZONE 'Asia/Bangkok')::time < $4::time
             OR (end_at AT TIME ZONE 'Asia/Bangkok')::time > $5::time
         END)
     ORDER BY start_at, booking_id`,
    [room.room_id, room.is_active, room.capacity, room.open_time, room.close_time, room.allow_overnight],
  );
  return rows;
}

// ไม่ยกเลิกการจองเดิมให้ แต่คืนรายการที่ได้รับผลกระทบใน affected_bookings
router.patch('/:id', requireRole('ADMIN'), async (req, res) => {
  const id = v.integer(req.params.id, 'id');
  const patch = v.readPatch(req.body, FIELDS, NULLABLE);

  const data = await withTransaction(async (client) => {
    // รอการจองห้องนี้ที่กำลังทำอยู่ให้จบก่อน รายการที่ได้รับผลกระทบจะได้ครบ
    const next = { ...await lockRoom(client, id), ...patch };
    assertRoomHours(next);
    await client.query(
      `UPDATE rooms
       SET building_id = $1, room_code = $2, room_name = $3, floor = $4, capacity = $5,
           room_type = $6, description = $7, requires_approval = $8, open_time = $9,
           close_time = $10, is_active = $11, contact_name = $12, contact_email = $13,
           contact_phone = $14, allow_overnight = $15
       WHERE room_id = $16`,
      [...Object.keys(FIELDS).map((field) => next[field]), id],
    ).catch(buildingNotFound);

    const changesRules = RULE_FIELDS.some((field) => Object.hasOwn(patch, field));
    return {
      room: { ...await findRoom(id, client), amenities: await findAmenities(id, client) },
      affected_bookings: changesRules ? await findAffectedBookings(client, next) : [],
    };
  });
  res.json({ data });
});

const ROOM_AMENITY_FIELDS = {
  amenity_id: v.integer,
  quantity: v.smallint,
  note: v.maxText(255),
};

function readRoomAmenities(body) {
  const list = body?.amenities;
  if (list === undefined) throw new HttpError(400, 'ข้อมูลไม่ครบ', { missing: ['amenities'] });
  if (!Array.isArray(list)) {
    throw new HttpError(400, 'ค่า amenities ไม่ถูกต้อง: ต้องเป็นอาร์เรย์', { field: 'amenities' });
  }
  const items = list.map((item) => v.read(item, ROOM_AMENITY_FIELDS, ['amenity_id']));
  const ids = items.map((item) => item.amenity_id);
  const duplicates = [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
  if (duplicates.length) {
    throw new HttpError(400, 'มี amenity_id ซ้ำในคำขอ', { field: 'amenity_id', duplicates });
  }
  return items;
}

// แทนที่อุปกรณ์ของห้องทั้งชุด
router.put('/:id/amenities', requireRole('ADMIN'), async (req, res) => {
  const id = v.integer(req.params.id, 'id');
  const items = readRoomAmenities(req.body);

  const data = await withTransaction(async (client) => {
    await lockRoom(client, id);
    await client.query('DELETE FROM room_amenities WHERE room_id = $1', [id]);
    await client.query(
      `INSERT INTO room_amenities (room_id, amenity_id, quantity, note)
       SELECT $1, * FROM unnest($2::int[], $3::smallint[], $4::text[])`,
      [
        id,
        items.map((item) => item.amenity_id),
        items.map((item) => item.quantity ?? 1),
        items.map((item) => item.note),
      ],
    ).catch(amenityNotFound);
    return findAmenities(id, client);
  });
  res.json({ data });
});

module.exports = router;
