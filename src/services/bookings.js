const { assertCanManage } = require('../auth');
const { withTransaction } = require('../db');
const { HttpError } = require('../errors');
const v = require('../validate');
const { notifyBooking } = require('./notifications');

const BOOKING_NO_LOCK = 7421; // กลุ่มของ advisory lock ที่ใช้ออกเลขการจอง

const ACTIONS = {
  approve: {
    from: ['PENDING'], to: 'CONFIRMED', log: 'APPROVED', label: 'อนุมัติ',
    sql: `UPDATE bookings SET status = $2, reviewed_by = $3, reviewed_at = now(), review_note = $4
          WHERE booking_id = $1 RETURNING *`,
    params: (by, note) => [by, note],
  },
  reject: {
    from: ['PENDING'], to: 'REJECTED', log: 'REJECTED', label: 'ปฏิเสธ',
    sql: `UPDATE bookings SET status = $2, reviewed_by = $3, reviewed_at = now(), review_note = $4
          WHERE booking_id = $1 RETURNING *`,
    params: (by, note) => [by, note],
  },
  cancel: {
    from: ['PENDING', 'CONFIRMED'], to: 'CANCELLED', log: 'CANCELLED', label: 'ยกเลิก',
    sql: `UPDATE bookings SET status = $2, cancelled_at = now(), cancel_reason = $3
          WHERE booking_id = $1 RETURNING *`,
    params: (by, note) => [note],
  },
  complete: {
    from: ['CONFIRMED'], to: 'COMPLETED', log: 'COMPLETED', label: 'ปิดการจอง',
    sql: 'UPDATE bookings SET status = $2 WHERE booking_id = $1 RETURNING *',
    params: () => [],
  },
};

// ล็อกห้องกันการเพิ่มช่วงปิดห้องแทรกระหว่างจอง คืน undefined ถ้าไม่มีห้อง
// (ปล่อยให้ foreign key ของฐานข้อมูลเป็นผู้ปฏิเสธ)
async function lockRoom(client, roomId) {
  const { rows } = await client.query(
    'SELECT requires_approval FROM rooms WHERE room_id = $1 FOR SHARE',
    [roomId],
  );
  return rows[0];
}

const initialStatus = (room) => (room?.requires_approval ? 'PENDING' : 'CONFIRMED');

// ให้ transaction ที่ออกเลขของเดือนเดียวกันรอกัน ปลดล็อกเองเมื่อจบ transaction
// เรียงเดือนก่อนล็อกเสมอเพื่อกัน deadlock
async function lockMonths(client, months) {
  for (const yymm of [...new Set(months)].sort()) {
    await client.query('SELECT pg_advisory_xact_lock($1::int, $2::int)', [BOOKING_NO_LOCK, yymm]);
  }
}

// ต้องเรียก lockMonths ของเดือนนั้นก่อน
async function nextBookingNo(client, yymm) {
  const { rows } = await client.query(
    `SELECT COALESCE(MAX(substring(booking_no FROM 8)::int), 0) + 1 AS next_no
     FROM bookings WHERE booking_no ~ ('^BK' || $1::text || '-[0-9]+$')`,
    [yymm],
  );
  return `BK${yymm}-${String(rows[0].next_no).padStart(4, '0')}`;
}

async function writeLog(client, { bookingId, action, from, to, by, userId, remark, changes }) {
  await client.query(
    `INSERT INTO booking_logs
       (booking_id, action, old_status, new_status, performed_by, remark, changes, performed_by_user_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [bookingId, action, from, to, by, remark, changes ? JSON.stringify(changes) : null, userId],
  );
}

// actor คือผู้เรียก API ถ้าเป็นผู้ใช้ จะบันทึกชื่อจากบัญชีในประวัติ
async function insertBooking(client, booking, yymm, actor, { remark, changes }) {
  const bookingNo = await nextBookingNo(client, yymm);
  const { rows } = await client.query(
    `INSERT INTO bookings
       (booking_no, room_id, organizer_name, organizer_email, organizer_phone, series_id,
        title, description, start_at, end_at, attendee_count, status, external_ref)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     RETURNING *`,
    [
      bookingNo, booking.room_id, booking.organizer_name, booking.organizer_email,
      booking.organizer_phone, booking.series_id ?? null, booking.title, booking.description,
      booking.start_at, booking.end_at, booking.attendee_count ?? 1, booking.status,
      booking.external_ref ?? null,
    ],
  );
  await writeLog(client, {
    bookingId: rows[0].booking_id, action: 'CREATED', from: null, to: rows[0].status,
    by: actor.display_name ?? booking.organizer_name, userId: actor.user_id ?? null, remark, changes,
  });
  return rows[0];
}

function createBooking(data, actor) {
  v.assertNotPast(data.start_at);
  return withTransaction(async (client) => {
    const status = initialStatus(await lockRoom(client, data.room_id));
    const { rows } = await client.query(
      `SELECT to_char($1::timestamptz AT TIME ZONE 'Asia/Bangkok', 'YYMM') AS yymm`,
      [data.start_at],
    );
    await lockMonths(client, [rows[0].yymm]);
    return insertBooking(client, { ...data, status }, rows[0].yymm, actor, {
      remark: status === 'PENDING' ? 'สร้างการจอง (ห้องต้องอนุมัติ)' : 'ยืนยันอัตโนมัติ',
    });
  });
}

async function lockBooking(client, id) {
  const { rows } = await client.query(
    'SELECT * FROM bookings WHERE booking_id = $1 FOR UPDATE',
    [id],
  );
  if (!rows[0]) throw new HttpError(404, 'ไม่พบการจอง');
  return rows[0];
}

function isSame(field, oldValue, newValue) {
  if (field === 'start_at' || field === 'end_at') {
    return Date.parse(v.timestamp(oldValue, field)) === Date.parse(newValue);
  }
  return oldValue === newValue;
}

// patch มีเฉพาะฟิลด์ที่ผู้ใช้ส่งมา และผ่านการตรวจชื่อฟิลด์จาก route แล้ว
function updateBooking(id, patch, performer) {
  return withTransaction(async (client) => {
    const current = await lockBooking(client, id);
    assertCanManage(performer.actor, current);
    if (!['PENDING', 'CONFIRMED'].includes(current.status)) {
      throw new HttpError(409, `แก้ไขการจองสถานะ ${current.status} ไม่ได้`, { status: current.status });
    }

    const changed = Object.keys(patch).filter((f) => !isSame(f, current[f], patch[f]));
    if (!changed.length) return current;
    if (changed.includes('start_at')) v.assertNotPast(patch.start_at);

    const next = { ...current, ...patch };
    const movesSlot = ['room_id', 'start_at', 'end_at'].some((f) => changed.includes(f));
    if (movesSlot) {
      const room = await lockRoom(client, next.room_id);
      if (current.status === 'CONFIRMED' && room?.requires_approval) {
        throw new HttpError(
          409,
          'ห้องนี้ต้องได้รับอนุมัติ จึงเปลี่ยนห้องหรือเวลาของการจองที่ยืนยันแล้วไม่ได้ กรุณายกเลิกแล้วจองใหม่',
        );
      }
    }

    let { rows } = await client.query(
      `UPDATE bookings
       SET organizer_name = $2, organizer_email = $3, organizer_phone = $4,
           title = $5, description = $6
       WHERE booking_id = $1 RETURNING *`,
      [
        id, next.organizer_name, next.organizer_email, next.organizer_phone,
        next.title, next.description,
      ],
    );
    // แยกคำสั่ง เพราะ trigger ตรวจกฎทำงานทันทีที่คอลัมน์เหล่านี้อยู่ใน SET แม้ค่าไม่เปลี่ยน
    // การแก้เฉพาะชื่อเรื่องจึงไม่ควรถูกตรวจเวลาหรือความจุใหม่
    if (movesSlot || changed.includes('attendee_count')) {
      ({ rows } = await client.query(
        `UPDATE bookings SET room_id = $2, start_at = $3, end_at = $4, attendee_count = $5
         WHERE booking_id = $1 RETURNING *`,
        [id, next.room_id, next.start_at, next.end_at, next.attendee_count],
      ));
    }
    const updated = rows[0];
    await writeLog(client, {
      bookingId: id, action: 'UPDATED', from: current.status, to: updated.status,
      by: performer.name, userId: performer.userId, remark: 'แก้ไขการจอง',
      changes: Object.fromEntries(changed.map((f) => [f, { old: current[f], new: updated[f] }])),
    });
    return updated;
  });
}

function changeStatus(id, actionName, performer, note) {
  const action = ACTIONS[actionName];
  return withTransaction(async (client) => {
    const current = await lockBooking(client, id);
    if (actionName === 'cancel') assertCanManage(performer.actor, current);
    if (!action.from.includes(current.status)) {
      throw new HttpError(409, `${action.label}การจองสถานะ ${current.status} ไม่ได้`, {
        status: current.status,
        allowed_from: action.from,
      });
    }
    const { rows } = await client.query(action.sql, [id, action.to, ...action.params(performer.name, note)]);
    await writeLog(client, {
      bookingId: id, action: action.log, from: current.status, to: action.to,
      by: performer.name, userId: performer.userId, remark: note ?? action.label,
    });
    if (actionName !== 'complete') {
      await notifyBooking(client, action.log.toLowerCase(), rows[0], performer.name);
    }
    return rows[0];
  });
}

// สลับห้องระหว่างการจองสองรายการ (แต่ละรายการคือการจองเดียวหรือชุดจองซ้ำ) เวลาของแต่ละฝ่ายไม่เปลี่ยน
// ทำใน transaction เดียว: สำเร็จทั้งคู่หรือไม่เปลี่ยนเลย จึงไม่มีช่วงที่ห้องว่างให้คนอื่นจองแทรก
// room_id ที่ส่งมาคือห้องที่ผู้เรียกเห็นอยู่ ไม่ตรงกับปัจจุบัน = มีคนเปลี่ยนไปแล้ว ไม่สลับ
function swapRooms(first, second, performer) {
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `SELECT *, start_at <= now() AS started FROM bookings
       WHERE (booking_id = ANY($1::bigint[]) OR series_id = ANY($2::int[]))
         AND status IN ('PENDING','CONFIRMED')
       ORDER BY booking_id FOR UPDATE`,
      [[first, second].map((s) => s.booking_id).filter(Boolean), [first, second].map((s) => s.series_id).filter(Boolean)],
    );
    const [mine, theirs] = [first, second].map((side) => {
      const list = rows.filter((row) => (
        side.series_id ? row.series_id === side.series_id : String(row.booking_id) === String(side.booking_id)));
      if (!list.length) throw new HttpError(404, 'ไม่พบการจองที่ยังใช้อยู่');
      if (list.some((row) => row.room_id !== side.room_id)) throw new HttpError(409, 'ห้องของการจองนี้เปลี่ยนไปแล้ว', { reason: 'room_changed' });
      if (list.some((row) => row.started)) throw new HttpError(409, 'การจองเริ่มไปแล้ว สลับห้องไม่ได้', { reason: 'started' });
      return list;
    });
    if (first.room_id === second.room_id) throw new HttpError(400, 'การจองทั้งสองใช้ห้องเดียวกันอยู่แล้ว');

    for (const id of [first.room_id, second.room_id].sort((a, b) => a - b)) await lockRoom(client, id);

    // พักสถานะฝ่ายแรกชั่วคราว เพราะฐานข้อมูลห้ามเวลาทับกันในห้องเดียวกันแม้เสี้ยววินาทีเดียว
    const move = 'UPDATE bookings SET room_id = $2, status = $3 WHERE booking_id = $1 RETURNING *';
    for (const row of mine) await client.query(move, [row.booking_id, row.room_id, 'CANCELLED']);

    const result = { a: [], b: [] };
    for (const [key, list, to] of [['b', theirs, first.room_id], ['a', mine, second.room_id]]) {
      for (const row of list) {
        const { rows: [updated] } = await client.query(move, [row.booking_id, to, row.status]);
        await writeLog(client, {
          bookingId: row.booking_id, action: 'UPDATED', from: row.status, to: row.status,
          by: performer.name, userId: performer.userId, remark: 'สลับห้องกับการจองอื่น',
          changes: { room_id: { old: row.room_id, new: to } },
        });
        result[key].push(updated);
      }
    }
    for (const [side, to] of [[first, second.room_id], [second, first.room_id]]) {
      if (side.series_id) await client.query('UPDATE recurrence_series SET room_id = $2 WHERE series_id = $1', [side.series_id, to]);
    }
    return result;
  });
}

module.exports = {
  lockRoom, initialStatus, lockMonths, insertBooking, createBooking, updateBooking, changeStatus, swapRooms,
};
