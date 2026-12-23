const { Router } = require('express');
const {
  requireRole, isRegularUser, isAdmin, forbidden, assertCanView, performerOf, withOrganizer,
} = require('../auth');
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
  if (isRegularUser(req.actor)) filter.organizer_email = req.actor.email;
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
  assertCanView(req.actor, rows[0]);
  const logs = await query(
    'SELECT * FROM booking_logs WHERE booking_id = $1 ORDER BY created_at, log_id',
    [id],
  );
  res.json({ data: { ...rows[0], logs: logs.rows } });
});

router.post('/', async (req, res) => {
  const booking = await service.createBooking(
    v.read(withOrganizer(req), CREATE_FIELDS, REQUIRED),
    req.actor,
  );
  res.status(201).json({ data: booking });
});

router.patch('/:id', async (req, res) => {
  const id = v.bigint(req.params.id, 'id');
  const performer = performerOf(req);

  const patch = v.readPatch(req.body, FIELDS, NULLABLE, ['performed_by']);
  if (!isAdmin(req.actor) && ('organizer_email' in patch || 'organizer_name' in patch)) {
    throw forbidden('เปลี่ยนชื่อหรืออีเมลผู้จองไม่ได้');
  }
  res.json({ data: await service.updateBooking(id, patch, performer) });
});

// ชื่อฟิลด์หมายเหตุของแต่ละการกระทำ บทบาทที่ทำได้ และต้องระบุผู้ทำหรือไม่
// การยกเลิกตรวจความเป็นเจ้าของต่อใน service
function statusRoute(action, noteField, roles, required = true) {
  router.post(`/:id/${action}`, requireRole(...roles), async (req, res) => {
    const id = v.bigint(req.params.id, 'id');
    const performer = performerOf(req, { required });
    const note = noteField ? v.read(req.body, { [noteField]: v.text })[noteField] : null;
    res.json({ data: await service.changeStatus(id, action, performer, note) });
  });
}
const REVIEWERS = ['ADMIN', 'APPROVER'];
statusRoute('approve', 'review_note', REVIEWERS);
statusRoute('reject', 'review_note', REVIEWERS);
statusRoute('cancel', 'cancel_reason', ['ADMIN', 'APPROVER', 'USER']);
statusRoute('complete', null, REVIEWERS, false); // ไม่ระบุผู้ทำ = ระบบทำอัตโนมัติ

module.exports = router;
