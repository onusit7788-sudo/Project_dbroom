const { Router } = require('express');
const { assertCanView, assertCanManage, performerOf, withOrganizer } = require('../auth');
const { query, withTransaction } = require('../db');
const { HttpError, toHttpError } = require('../errors');
const bookings = require('../services/bookings');
const { notifySeries } = require('../services/notifications');
const { WEEKDAYS, weekdayOf, listOccurrences } = require('../services/occurrences');
const v = require('../validate');

const router = Router();

const FIELDS = {
  room_id: v.integer,
  organizer_name: v.text,
  organizer_email: v.email,
  organizer_phone: v.text,
  title: v.text,
  description: v.text,
  attendee_count: v.smallint,
  frequency: v.oneOf('DAILY', 'WEEKLY', 'MONTHLY'),
  interval_value: v.smallint,
  by_weekday: parseWeekdays,
  start_date: v.date,
  end_date: v.date,
  occurrence_count: v.smallint,
  start_time: v.time,
  end_time: v.time,
  external_ref: v.maxText(100),
};
const REQUIRED = [
  'room_id', 'organizer_name', 'organizer_email', 'title',
  'frequency', 'start_date', 'start_time', 'end_time',
];

// 'fr, mo' -> ['MO', 'FR'] เรียงตามสัปดาห์
function parseWeekdays(value, field) {
  const codes = v.text(value, field).toUpperCase().split(',').map((code) => code.trim());
  if (codes.some((code) => !WEEKDAYS.includes(code))) {
    throw new HttpError(400, `ค่า ${field} ไม่ถูกต้อง: ใช้ ${WEEKDAYS.join(',')} คั่นด้วย ,`, { field });
  }
  return WEEKDAYS.filter((code) => codes.includes(code));
}

// ปัญหาที่ขึ้นกับวันที่ จึงควรตรวจวันอื่นต่อเพื่อรายงานให้ครบ
const isDateConflict = (err) =>
  err.code === '23P01' || (err.code === 'P0001' && /is blacked out/.test(err.message));

router.post('/', async (req, res) => {
  const input = v.read(withOrganizer(req), FIELDS, REQUIRED);
  if (!input.end_date && !input.occurrence_count) {
    throw new HttpError(400, 'ต้องระบุ end_date หรือ occurrence_count อย่างน้อยหนึ่งค่า');
  }
  if (input.by_weekday && input.frequency !== 'WEEKLY') {
    throw new HttpError(400, 'by_weekday ใช้ได้กับ frequency WEEKLY เท่านั้น');
  }
  const interval = input.interval_value ?? 1;
  const weekdays =
    input.frequency === 'WEEKLY' ? input.by_weekday ?? [weekdayOf(input.start_date)] : null;

  const dates = listOccurrences({
    frequency: input.frequency, interval, weekdays,
    startDate: input.start_date, endDate: input.end_date, count: input.occurrence_count,
  });
  const at = (date, time) => `${date}T${time}+07:00`;
  v.assertNotPast(at(dates[0], input.start_time));

  const data = await withTransaction(async (client) => {
    const status = bookings.initialStatus(await bookings.lockRoom(client, input.room_id));
    const { rows: [series] } = await client.query(
      `INSERT INTO recurrence_series
         (room_id, organizer_name, organizer_email, title, frequency, interval_value, by_weekday,
          start_date, end_date, occurrence_count, start_time, end_time, external_ref)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       RETURNING *`,
      [
        input.room_id, input.organizer_name, input.organizer_email, input.title, input.frequency,
        interval, weekdays?.join(',') ?? null, input.start_date, input.end_date,
        input.occurrence_count, input.start_time, input.end_time, input.external_ref,
      ],
    );

    const yymmOf = (date) => date.slice(2, 4) + date.slice(5, 7);
    await bookings.lockMonths(client, dates.map(yymmOf));

    const created = [];
    const conflicts = [];
    for (const [index, date] of dates.entries()) {
      await client.query('SAVEPOINT occurrence');
      try {
        created.push(await bookings.insertBooking(
          client,
          {
            ...input, series_id: series.series_id, status,
            start_at: at(date, input.start_time), end_at: at(date, input.end_time),
          },
          yymmOf(date),
          req.actor,
          {
            remark: 'สร้างจากชุดการจองซ้ำ',
            changes: { series_id: series.series_id, occurrence: index + 1 },
          },
        ));
      } catch (err) {
        if (!isDateConflict(err)) throw err;
        await client.query('ROLLBACK TO SAVEPOINT occurrence');
        conflicts.push({ date, reason: toHttpError(err).message });
      }
      await client.query('RELEASE SAVEPOINT occurrence');
    }
    if (conflicts.length) {
      // โยน error ให้ withTransaction ROLLBACK ทั้งชุด
      throw new HttpError(
        409,
        `สร้างชุดการจองไม่สำเร็จ มีวันที่จองไม่ได้ ${conflicts.length} วัน`,
        { conflicts },
      );
    }
    await notifySeries(client, 'created', series, created, series.organizer_name);
    return { ...series, bookings: created };
  });
  res.status(201).json({ data });
});

router.get('/:id', async (req, res) => {
  const id = v.integer(req.params.id, 'id');
  const { rows } = await query('SELECT * FROM recurrence_series WHERE series_id = $1', [id]);
  if (!rows[0]) throw new HttpError(404, 'ไม่พบชุดการจองซ้ำ');
  assertCanView(req.actor, rows[0]);
  const list = await query('SELECT * FROM bookings WHERE series_id = $1 ORDER BY start_at', [id]);
  res.json({ data: { ...rows[0], bookings: list.rows } });
});

router.post('/:id/cancel', async (req, res) => {
  const id = v.integer(req.params.id, 'id');
  const performer = performerOf(req);
  const { cancel_reason } = v.read(req.body, { cancel_reason: v.text });

  const data = await withTransaction(async (client) => {
    const { rows: [series] } = await client.query(
      'SELECT status, organizer_email FROM recurrence_series WHERE series_id = $1 FOR UPDATE',
      [id],
    );
    if (!series) throw new HttpError(404, 'ไม่พบชุดการจองซ้ำ');
    assertCanManage(performer.actor, series);
    if (series.status !== 'ACTIVE') {
      throw new HttpError(409, `ยกเลิกชุดการจองสถานะ ${series.status} ไม่ได้`, { status: series.status });
    }

    const { rows: [updated] } = await client.query(
      `UPDATE recurrence_series SET status = 'CANCELLED' WHERE series_id = $1 RETURNING *`,
      [id],
    );
    // ยกเลิกเฉพาะครั้งที่ยังไม่เริ่ม และเขียน log ของทุกรายการในคำสั่งเดียว
    const { rows: logged } = await client.query(
      `WITH target AS (
         SELECT booking_id, status FROM bookings
         WHERE series_id = $1 AND status IN ('PENDING','CONFIRMED') AND start_at > now()
         ORDER BY booking_id FOR UPDATE
       ), cancelled AS (
         UPDATE bookings b
         SET status = 'CANCELLED', cancelled_at = now(), cancel_reason = $3
         FROM target t WHERE b.booking_id = t.booking_id
         RETURNING b.booking_id, t.status AS old_status
       )
       INSERT INTO booking_logs
         (booking_id, action, old_status, new_status, performed_by, remark, changes, performed_by_user_id)
       SELECT booking_id, 'CANCELLED', old_status, 'CANCELLED', $2::varchar,
              COALESCE($3::varchar, 'ยกเลิกทั้งชุดการจองซ้ำ'), jsonb_build_object('series_id', $1::int), $4::int
       FROM cancelled RETURNING booking_id`,
      [id, performer.name, cancel_reason, performer.userId],
    );
    const { rows: cancelled } = await client.query(
      'SELECT * FROM bookings WHERE booking_id = ANY($1::bigint[]) ORDER BY start_at',
      [logged.map((log) => log.booking_id)],
    );
    await notifySeries(client, 'cancelled', updated, cancelled, performer.name);
    return { ...updated, cancelled_count: cancelled.length };
  });
  res.json({ data });
});

module.exports = router;
