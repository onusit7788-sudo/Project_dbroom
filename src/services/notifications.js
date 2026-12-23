// ใส่ webhook ลงคิวใน transaction เดียวกับการเปลี่ยนสถานะ ตัวส่งอยู่ที่ src/notifier.js
// ส่งเฉพาะการจองที่มี external_ref คือมาจากระบบอื่น เช่น Event Hub
// event: approved, rejected, cancelled
async function notifyBooking(client, event, booking, performedBy) {
  if (!booking.external_ref || !process.env.WEBHOOK_URL) return;
  const payload = {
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
  };
  await client.query(
    'INSERT INTO notifications (event, booking_id, payload) VALUES ($1, $2, $3)',
    [`booking.${event}`, booking.booking_id, JSON.stringify(payload)],
  );
}

module.exports = { notifyBooking };
