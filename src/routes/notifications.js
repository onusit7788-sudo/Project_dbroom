const { Router } = require('express');
const { requireRole } = require('../auth');
const { query } = require('../db');
const { HttpError } = require('../errors');
const v = require('../validate');

const router = Router();
router.use(requireRole('ADMIN'));

router.get('/', async (req, res) => {
  const filter = v.read(req.query, {
    status: v.oneOf('PENDING', 'SENT', 'FAILED'),
    channel: v.oneOf('WEBHOOK', 'EMAIL'),
    limit: (value, field) => v.integer(value, field, 100),
  });
  const { rows } = await query(
    `SELECT * FROM notifications
     WHERE ($1::text IS NULL OR status = $1) AND ($2::text IS NULL OR channel = $2)
     ORDER BY notification_id DESC LIMIT $3`,
    [filter.status, filter.channel, filter.limit ?? 20],
  );
  res.json({ data: rows });
});

// ส่งใหม่ได้เฉพาะรายการที่เลิกลองแล้ว
router.post('/:id/retry', async (req, res) => {
  const id = v.bigint(req.params.id, 'id');
  const { rows } = await query(
    `UPDATE notifications SET status = 'PENDING', attempts = 0, next_attempt_at = now()
     WHERE notification_id = $1 AND status = 'FAILED' RETURNING *`,
    [id],
  );
  if (!rows[0]) throw new HttpError(404, 'ไม่พบรายการแจ้งเตือนที่ส่งไม่สำเร็จ');
  res.json({ data: rows[0] });
});

module.exports = router;
