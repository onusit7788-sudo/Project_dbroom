const { Router } = require('express');
const { query } = require('../db');
const { HttpError } = require('../errors');
const v = require('../validate');

const router = Router();
const ROOM_TYPES = ['MEETING', 'BOARDROOM', 'TRAINING', 'HUDDLE', 'AUDITORIUM'];

async function findRoom(id) {
  const { rows } = await query(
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
  });
  const amenities = filter.amenity?.split(',').map((code) => code.trim()).filter(Boolean) ?? null;

  const { rows } = await query(
    `SELECT r.*, b.building_code, b.building_name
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
  const { start_at, end_at, capacity } = v.read(
    req.query,
    { start_at: v.timestamp, end_at: v.timestamp, capacity: v.integer },
    ['start_at', 'end_at'],
  );
  v.assertTimeOrder(start_at, end_at);

  const { rows } = await query(
    `SELECT r.*
     FROM rooms r
     WHERE r.is_active
       AND r.capacity >= $3::int
       AND ($1::timestamptz AT TIME ZONE 'Asia/Bangkok')::date
         = ($2::timestamptz AT TIME ZONE 'Asia/Bangkok')::date
       AND ($1::timestamptz AT TIME ZONE 'Asia/Bangkok')::time >= r.open_time
       AND ($2::timestamptz AT TIME ZONE 'Asia/Bangkok')::time <= r.close_time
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
    [start_at, end_at, capacity ?? 1],
  );
  res.json({ data: rows });
});

router.get('/:id', async (req, res) => {
  const room = await findRoom(v.integer(req.params.id, 'id'));
  const { rows: amenities } = await query(
    `SELECT a.amenity_id, a.amenity_code, a.amenity_name, ra.quantity, ra.note
     FROM room_amenities ra JOIN amenities a USING (amenity_id)
     WHERE ra.room_id = $1 ORDER BY a.amenity_id`,
    [room.room_id],
  );
  res.json({ data: { ...room, amenities } });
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

module.exports = router;
