// ส่ง webhook และอีเมลจากตาราง notifications ถ้าไม่สำเร็จจะลองใหม่โดยเว้นช่วงนานขึ้น
const crypto = require('node:crypto');
const nodemailer = require('nodemailer');
const { query } = require('./db');

const POLL_MS = 5000;
const BATCH = 5;
const TIMEOUT_MS = 10000;
const RETRY_MINUTES = [1, 5, 15, 60, 180, 720, 1440]; // ลองครั้งแรก + 7 ครั้ง รวมประมาณ 1.8 วัน

function assertNotifierConfigured() {
  const { WEBHOOK_URL, WEBHOOK_SECRET, SMTP_HOST, MAIL_FROM } = process.env;
  if (WEBHOOK_URL && !/^https?:\/\//.test(WEBHOOK_URL)) {
    throw new Error('WEBHOOK_URL ใน .env ต้องขึ้นต้นด้วย http:// หรือ https://');
  }
  if (WEBHOOK_URL && !WEBHOOK_SECRET) {
    throw new Error('ตั้งค่า WEBHOOK_URL แล้วต้องตั้ง WEBHOOK_SECRET ใน .env ด้วย เพื่อให้ปลายทางตรวจผู้ส่งได้');
  }
  if (SMTP_HOST && !MAIL_FROM) {
    throw new Error('ตั้งค่า SMTP_HOST แล้วต้องตั้ง MAIL_FROM ใน .env ด้วย');
  }
  console.log(`การแจ้งเตือน: webhook ${WEBHOOK_URL ? 'เปิด' : 'ปิด'}, อีเมล ${SMTP_HOST ? 'เปิด' : 'ปิด'}`);
}

async function sendWebhook(item) {
  const { WEBHOOK_URL, WEBHOOK_SECRET } = process.env;
  if (!WEBHOOK_URL || !WEBHOOK_SECRET) throw new Error('ยังไม่ได้ตั้งค่า WEBHOOK_URL หรือ WEBHOOK_SECRET');
  const body = JSON.stringify({
    event_id: item.event_id, event: item.event, occurred_at: item.created_at, data: item.payload,
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = crypto.createHmac('sha256', WEBHOOK_SECRET).update(`${timestamp}.${body}`).digest('hex');
  const res = await fetch(WEBHOOK_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-webhook-id': item.event_id,
      'x-webhook-timestamp': timestamp,
      'x-webhook-signature': `sha256=${signature}`,
    },
    body,
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  await res.body?.cancel();
  if (!res.ok) throw new Error(`ปลายทางตอบ ${res.status}`);
}

async function sendEmail(item) {
  const { SMTP_HOST, SMTP_USER, SMTP_PASSWORD, MAIL_FROM } = process.env;
  if (!SMTP_HOST) throw new Error('ยังไม่ได้ตั้งค่า SMTP_HOST');
  const port = Number(process.env.SMTP_PORT) || 587;
  const transport = nodemailer.createTransport({
    host: SMTP_HOST,
    port,
    secure: port === 465,
    // ไม่ส่งรหัสผ่านถ้าเซิร์ฟเวอร์ไม่รองรับการเข้ารหัส
    requireTLS: Boolean(SMTP_USER) && port !== 465,
    auth: SMTP_USER ? { user: SMTP_USER, pass: SMTP_PASSWORD } : undefined,
    connectionTimeout: TIMEOUT_MS,
    greetingTimeout: TIMEOUT_MS,
    socketTimeout: TIMEOUT_MS,
  });
  const { to, subject, text } = item.payload;
  await transport.sendMail({
    from: MAIL_FROM, to: { name: '', address: to }, subject, text,
    messageId: `<${item.event_id}@room-booking>`,
  });
}

// จองรายการไว้ 5 นาทีก่อนส่ง ถ้าโปรแกรมดับกลางทาง รายการจะกลับมาถูกส่งใหม่เอง
async function claim() {
  const { rows } = await query(
    `UPDATE notifications
     SET attempts = attempts + 1, next_attempt_at = now() + interval '5 minutes'
     WHERE notification_id IN (
       SELECT notification_id FROM notifications
       WHERE status = 'PENDING' AND next_attempt_at <= now()
       ORDER BY notification_id LIMIT $1 FOR UPDATE SKIP LOCKED)
     RETURNING *`,
    [BATCH],
  );
  return rows.sort((a, b) => a.notification_id - b.notification_id);
}

async function deliver(item) {
  try {
    await (item.channel === 'WEBHOOK' ? sendWebhook(item) : sendEmail(item));
  } catch (err) {
    const reason = String(err.cause?.code ?? err.message).slice(0, 255);
    const wait = RETRY_MINUTES[item.attempts - 1];
    await query(
      `UPDATE notifications
       SET status = $2, last_error = $3, next_attempt_at = now() + make_interval(mins => $4)
       WHERE notification_id = $1`,
      [item.notification_id, wait ? 'PENDING' : 'FAILED', reason, wait ?? 0],
    );
    console.error(`ส่ง ${item.channel} #${item.notification_id} ไม่สำเร็จ (ครั้งที่ ${item.attempts}):`, reason);
    return;
  }
  await query(
    `UPDATE notifications SET status = 'SENT', sent_at = now(), last_error = NULL WHERE notification_id = $1`,
    [item.notification_id],
  );
}

async function processQueue() {
  for (let items = await claim(); items.length; items = await claim()) {
    for (const item of items) await deliver(item);
  }
}

function startNotifier() {
  const tick = async () => {
    try {
      await processQueue();
    } catch (err) {
      console.error('ตรวจคิวแจ้งเตือนไม่สำเร็จ:', err.message);
    }
    setTimeout(tick, POLL_MS);
  };
  tick();
}

module.exports = { assertNotifierConfigured, processQueue, startNotifier };
