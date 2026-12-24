const path = require('node:path');
const express = require('express');
const { authenticate } = require('./auth');
const { HttpError, toHttpError } = require('./errors');

const app = express();
app.disable('x-powered-by');
// หน้าทดลองใช้ ไม่มีข้อมูลในระบบ ผู้ใช้ต้องใส่คีย์เองจึงจะดึงข้อมูลได้
app.use(express.static(path.join(__dirname, '..', 'public')));
// คนที่เปิด /api ในเบราว์เซอร์ให้ไปหน้าทดลองใช้ ส่วนโปรแกรมอื่นยังได้คำตอบแบบเดิม
app.get('/api', (req, res, next) => {
  if (req.accepts(['json', 'html']) === 'html') return res.redirect('/');
  next();
});
// ต้องอยู่ก่อน express.json() คำขอที่ไม่ได้รับอนุญาตจะไม่ถูกอ่าน body
app.use('/api', authenticate);
app.use(express.json());

const { auth, users } = require('./routes/users');
app.use('/api/auth', auth);
app.use('/api/users', users);
app.use('/api/notifications', require('./routes/notifications'));
app.use('/api', require('./routes/catalog'));
app.use('/api/rooms', require('./routes/rooms'));
app.use('/api/bookings', require('./routes/bookings'));
app.use('/api/recurrence-series', require('./routes/recurrence'));
app.use('/api/blackouts', require('./routes/blackouts'));

app.use((req) => {
  throw new HttpError(404, 'ไม่พบ endpoint ที่เรียก', { method: req.method, path: req.path });
});

// Express รู้จัก error handler จากการมีพารามิเตอร์ครบ 4 ตัว
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const httpError = toHttpError(err);
  if (httpError.status >= 500) console.error(err);
  res.status(httpError.status).json({ error: httpError.message, details: httpError.details });
});

module.exports = app;
