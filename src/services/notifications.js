// ใส่ webhook และอีเมลลงคิวใน transaction เดียวกับการเปลี่ยนสถานะ ตัวส่งอยู่ที่ src/notifier.js
//   การจองที่มี external_ref  -> webhook ไปยังระบบต้นทาง (ระบบนั้นแจ้งผู้จองเอง)
//   การจองอื่น               -> อีเมลถึงผู้จอง
const EVENTS = {
  created: 'รับการจองแล้ว',
  approved: 'การจองได้รับอนุมัติ',
  rejected: 'การจองไม่ได้รับอนุมัติ',
  cancelled: 'การจองถูกยกเลิก',
};
const STATUS_TEXT = {
  PENDING: 'รออนุมัติ', CONFIRMED: 'ยืนยันแล้ว', REJECTED: 'ถูกปฏิเสธ', CANCELLED: 'ยกเลิกแล้ว',
};

const webhookEnabled = () => Boolean(process.env.WEBHOOK_URL);
const emailEnabled = () => Boolean(process.env.SMTP_HOST);

async function enqueue(client, { channel, event, bookingId = null, seriesId = null, payload }) {
  await client.query(
    `INSERT INTO notifications (channel, event, booking_id, series_id, payload)
     VALUES ($1, $2, $3, $4, $5)`,
    [channel, event, bookingId, seriesId, JSON.stringify(payload)],
  );
}

const slotText = (b) => `${b.start_at.slice(0, 16)} ถึง ${b.end_at.slice(11, 16)} น.`;

async function emailPayload(client, record, event, lines) {
  const { rows: [room] } = await client.query(
    `SELECT r.room_name, r.room_code, b.building_name
     FROM rooms r JOIN buildings b USING (building_id) WHERE r.room_id = $1`,
    [record.room_id],
  );
  return {
    to: record.organizer_email,
    subject: `[จองห้องประชุม] ${EVENTS[event]}: ${record.title}`.replace(/\s+/g, ' '),
    text: [
      `เรียน ${record.organizer_name}`, '', EVENTS[event], '',
      `เรื่อง: ${record.title}`,
      `ห้อง: ${room.room_name} (${room.room_code}) ${room.building_name}`,
      ...lines.filter(Boolean), '',
      'อีเมลนี้ส่งโดยอัตโนมัติ กรุณาอย่าตอบกลับ',
    ].join('\n'),
  };
}

// event: created, approved, rejected, cancelled (webhook ไม่ส่ง created เพราะผู้เรียกได้คำตอบแล้ว)
async function notifyBooking(client, event, booking, performedBy) {
  if (booking.external_ref) {
    if (!webhookEnabled() || event === 'created') return;
    await enqueue(client, {
      channel: 'WEBHOOK', event: `booking.${event}`, bookingId: booking.booking_id,
      payload: {
        booking_id: booking.booking_id,
        booking_no: booking.booking_no,
        external_ref: booking.external_ref,
        series_id: booking.series_id,
        room_id: booking.room_id,
        status: booking.status,
        start_at: booking.start_at,
        end_at: booking.end_at,
        review_note: booking.review_note,
        cancel_reason: booking.cancel_reason,
        performed_by: performedBy,
      },
    });
  } else if (emailEnabled()) {
    const note = event === 'cancelled' ? booking.cancel_reason : booking.review_note;
    await enqueue(client, {
      channel: 'EMAIL', event: `booking.${event}`, bookingId: booking.booking_id,
      payload: await emailPayload(client, booking, event, [
        `เลขที่: ${booking.booking_no}`,
        `เวลา: ${slotText(booking)}`,
        `สถานะ: ${STATUS_TEXT[booking.status]}`,
        note && `หมายเหตุ: ${note}`,
      ]),
    });
  }
}

// ชุดจองซ้ำ: webhook ส่งแยกทุกการจอง แต่อีเมลรวมเป็นฉบับเดียว
async function notifySeries(client, event, series, bookings, performedBy) {
  if (!bookings.length) return;
  if (series.external_ref) {
    for (const booking of bookings) await notifyBooking(client, event, booking, performedBy);
  } else if (emailEnabled()) {
    await enqueue(client, {
      channel: 'EMAIL', event: `series.${event}`, seriesId: series.series_id,
      payload: await emailPayload(client, series, event, [
        `สถานะ: ${STATUS_TEXT[bookings[0].status]}`,
        `จำนวน: ${bookings.length} ครั้ง`,
        ...bookings.map((b) => `- ${b.booking_no} ${slotText(b)}`),
        event === 'cancelled' && bookings[0].cancel_reason && `หมายเหตุ: ${bookings[0].cancel_reason}`,
      ]),
    });
  }
}

module.exports = { notifyBooking, notifySeries };
