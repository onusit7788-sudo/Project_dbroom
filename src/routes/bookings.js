const { Router } = require('express');
const { query } = require('../db');
const { HttpError } = require('../errors');
const service = require('../services/bookings');
const v = require('../validate');

const router = Router();
const STATUSES = ['PENDING', 'CONFIRMED', 'REJECTED', 'CANCELLED', 'COMPLETED'];

const FIELDS = {
  room_id: v.integer,
  organizer_name: v.text,
  organizer_email: v.email,
  organizer_phone: v.text,
  title: v.text,
  description: v.text,
  start_at: v.timestamp,
  end_at: v.timestamp,
  attendee_count: v.smallint,
};
// external_ref กำหนดได้ตอนสร้างเท่านั้น จึงไม่อยู่ใน FIELDS ที่ใช้ตรวจ PATCH
const CREATE_FIELDS = { ...FIELDS, external_ref: v.maxText(100) };
const REQUIRED = ['room_id', 'organizer_name', 'organizer_email', 'title', 'start_at', 'end_at'];
const NULLABLE = ['organizer_phone', 'description'];

router.get('/', async (req, res) => {
  const filter = v.read(req.query, {
    room_id: v.integer,
    status: v.oneOf(...STATUSES),
    organizer_email: v.text,
    external_ref: v.maxText(100),
    from: v.date,
    to: v.date,
    page: v.integer,
    limit: (value, field) => v.integer(value, field, 100),
  });
  v.assertDateRange(filter);
  const page = filter.page ?? 1;
  const limit = filter.limit ?? 20;

  // from/to คือวันที่ประชุมตามเวลาไทย และนับรวมวัน to ด้วย
  const where = `
    WHERE ($1::int IS NULL OR room_id = $1)
      AND ($2::text IS NULL OR status = $2)
      AND ($3::text IS NULL OR lower(organizer_email) = lower($3))
      AND ($4::date IS NULL OR start_at >= $4::date)
      AND ($5::date IS NULL OR start_at < $5::date + 1)
      AND ($6::text IS NULL OR external_ref = $6)`;
  const params = [
    filter.room_id, filter.status, filter.organizer_email, filter.from, filter.to, filter.external_ref,
  ];

  const total = await query(`SELECT COUNT(*) AS total FROM bookings ${where}`, params);
  const { rows } = await query(
    `SELECT * FROM bookings ${where} ORDER BY start_at, booking_id LIMIT $7 OFFSET $8::bigint`,
    [...params, limit, (page - 1) * limit],
  );
  res.json({ data: rows, pagination: { page, limit, total: total.rows[0].total } });
});

router.get('/:id', async (req, res) => {
  const id = v.bigint(req.params.id, 'id');
  const { rows } = await query('SELECT * FROM bookings WHERE booking_id = $1', [id]);
  if (!rows[0]) throw new HttpError(404, 'ไม่พบการจอง');
  const logs = await query(
    'SELECT * FROM booking_logs WHERE booking_id = $1 ORDER BY created_at, log_id',
    [id],
  );
  res.json({ data: { ...rows[0], logs: logs.rows } });
});

router.post('/', async (req, res) => {
  const booking = await service.createBooking(v.read(req.body, CREATE_FIELDS, REQUIRED));
  res.status(201).json({ data: booking });
});

router.patch('/:id', async (req, res) => {
  const id = v.bigint(req.params.id, 'id');
  const { performed_by } = v.read(req.body, { performed_by: v.text }, ['performed_by']);

  const patch = v.readPatch(req.body, FIELDS, NULLABLE, ['performed_by']);
  res.json({ data: await service.updateBooking(id, patch, performed_by) });
});

// ชื่อฟิลด์หมายเหตุของแต่ละการกระทำ และต้องระบุผู้ทำหรือไม่
function statusRoute(action, noteField, required) {
  router.post(`/:id/${action}`, async (req, res) => {
    const id = v.bigint(req.params.id, 'id');
    const spec = { performed_by: v.text };
    if (noteField) spec[noteField] = v.text;
    const body = v.read(req.body, spec, required);
    const note = noteField ? body[noteField] : null;
    res.json({ data: await service.changeStatus(id, action, body.performed_by, note) });
  });
}
statusRoute('approve', 'review_note', ['performed_by']);
statusRoute('reject', 'review_note', ['performed_by']);
statusRoute('cancel', 'cancel_reason', ['performed_by']);
statusRoute('complete', null, []); // ไม่ระบุผู้ทำ = ระบบทำอัตโนมัติ

module.exports = router;
