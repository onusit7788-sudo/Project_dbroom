const { Router } = require('express');
const { query, withTransaction } = require('../db');
const { HttpError } = require('../errors');
const v = require('../validate');

const router = Router();

const FIELDS = {
  room_id: v.integer,
  start_at: v.timestamp,
  end_at: v.timestamp,
  reason: v.text,
  created_by: v.text,
};

router.get('/', async (req, res) => {
  const filter = v.read(req.query, { room_id: v.integer, from: v.date, to: v.date });
  v.assertDateRange(filter);
  const { rows } = await query(
    `SELECT * FROM room_blackouts
     WHERE ($1::int IS NULL OR room_id = $1)
       AND ($2::date IS NULL OR end_at > $2::date)
       AND ($3::date IS NULL OR start_at < $3::date + 1)
     ORDER BY start_at, blackout_id`,
    [filter.room_id, filter.from, filter.to],
  );
  res.json({ data: rows });
});

router.post('/', async (req, res) => {
  const input = v.read(req.body, FIELDS, Object.keys(FIELDS));
  v.assertTimeOrder(input.start_at, input.end_at);

  const data = await withTransaction(async (client) => {
    // รอการจองห้องนี้ที่กำลังทำอยู่ให้จบก่อน รายการที่ทับจะได้ครบ
    await client.query('SELECT 1 FROM rooms WHERE room_id = $1 FOR UPDATE', [input.room_id]);
    const { rows: [blackout] } = await client.query(
      `INSERT INTO room_blackouts (room_id, start_at, end_at, reason, created_by)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [input.room_id, input.start_at, input.end_at, input.reason, input.created_by],
    );
    const { rows: affected } = await client.query(
      `SELECT * FROM bookings
       WHERE room_id = $1 AND status IN ('PENDING','CONFIRMED')
         AND tstzrange(start_at, end_at, '[)') && tstzrange($2::timestamptz, $3::timestamptz, '[)')
       ORDER BY start_at`,
      [input.room_id, input.start_at, input.end_at],
    );
    return { blackout, affected_bookings: affected };
  });
  res.status(201).json({ data });
});

router.delete('/:id', async (req, res) => {
  const id = v.integer(req.params.id, 'id');
  const { rowCount } = await query('DELETE FROM room_blackouts WHERE blackout_id = $1', [id]);
  if (!rowCount) throw new HttpError(404, 'ไม่พบช่วงปิดห้อง');
  res.status(204).end();
});

module.exports = router;
