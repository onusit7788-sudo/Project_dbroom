const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const {
  EMAIL, BLACKOUT_BY, CODE_PREFIX, AMENITY_PREFIX, USER_PREFIX, start, stop, call, query, origin,
} = require('./helpers');
const { processQueue } = require('../src/notifier');
const { createUser } = require('../src/services/users');

before(start);
after(stop);

// ใช้วันที่อีก 3 ปีข้างหน้า ไม่ชนข้อมูลจำลอง แต่ละกรณีใช้คนละวัน
const YEAR = new Date().getFullYear() + 3;
const BY = { performed_by: 'ผู้ทดสอบ' };
const day = (mmdd) => `${YEAR}-${mmdd}`;
const at = (mmdd, time) => `${day(mmdd)}T${time}`;

const booking = (mmdd, from, to, extra = {}) => ({
  room_id: 1, organizer_name: 'ผู้ทดสอบ', organizer_email: EMAIL, title: 'ทดสอบ API',
  start_at: at(mmdd, from), end_at: at(mmdd, to), attendee_count: 2, ...extra,
});
const series = (extra) => ({
  room_id: 2, organizer_name: 'ผู้ทดสอบ', organizer_email: EMAIL, title: 'ทดสอบชุดจองซ้ำ',
  frequency: 'WEEKLY', start_time: '09:00', end_time: '10:00', ...extra,
});

function expectStatus(res, status) {
  assert.equal(res.status, status, JSON.stringify(res));
  if (status >= 400) {
    assert.equal(typeof res.error, 'string');
    assert.ok('details' in res, 'error ต้องมี details');
  }
  return res;
}
const post = async (url, body, status) => expectStatus(await call('POST', url, body), status);
const get = async (url, status = 200) => expectStatus(await call('GET', url), status);
const patch = async (url, body, status) => expectStatus(await call('PATCH', url, body), status);
const book = async (...args) => (await post('/bookings', booking(...args), 201)).data;
const roomIds = (res) => res.data.map((room) => room.room_id);

// ---------- หน้าทดลองใช้ ----------

test('88 เปิด /api ในเบราว์เซอร์ไปหน้าทดลองใช้ แต่ข้อมูลยังต้องมีคีย์', async () => {
  const html = { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' };
  const page = await fetch(`${origin()}/api`, { headers: html });
  assert.equal(page.status, 200);
  assert.equal(new URL(page.url).pathname, '/');
  assert.match(await page.text(), /Room Booking API/);
  // โปรแกรมอื่นที่เรียก /api และเบราว์เซอร์ที่เรียกข้อมูล ยังได้ 401
  assert.equal((await fetch(`${origin()}/api`)).status, 401);
  assert.equal((await fetch(`${origin()}/api/rooms`, { headers: html })).status, 401);
});

// ---------- อ่านข้อมูล ----------

test('01 health', async () => {
  assert.equal((await get('/health')).data.database, 'ok');
});
test('02 รายการอาคาร', async () => {
  assert.ok((await get('/buildings')).data.length >= 3);
});
test('03 อาคารตาม id', async () => {
  assert.equal((await get('/buildings/1')).data.building_code, 'BLD-A');
});
test('04 อาคารไม่พบ 404 และ id ผิด 400', async () => {
  await get('/buildings/999999', 404);
  await get('/buildings/abc', 400);
});
test('05 รายการอุปกรณ์', async () => {
  assert.ok((await get('/amenities')).data.some((a) => a.amenity_code === 'PROJECTOR'));
});
test('06 กรองห้องครบทุกตัวกรอง', async () => {
  assert.ok((await get('/rooms')).data.length >= 8);
  assert.ok((await get('/rooms?building_id=2')).data.every((r) => r.building_id === 2));
  assert.ok((await get('/rooms?min_capacity=30')).data.every((r) => r.capacity >= 30));
  assert.ok((await get('/rooms?room_type=HUDDLE')).data.every((r) => r.room_type === 'HUDDLE'));
  assert.deepEqual(roomIds(await get('/rooms?amenity=PROJECTOR,SOUND_SYSTEM')), [4, 6]);
  assert.ok(roomIds(await get('/rooms?active=false')).includes(8));
  assert.ok(!roomIds(await get('/rooms?active=true')).includes(8));
  assert.deepEqual(
    roomIds(await get('/rooms?building_id=2&min_capacity=100&room_type=AUDITORIUM&amenity=ACCESSIBLE&active=true')),
    [6],
  );
});
test('07 room_type ผิด 400', () => get('/rooms?room_type=KITCHEN', 400));
test('08 ห้องพร้อมอุปกรณ์', async () => {
  const { data } = await get('/rooms/1');
  assert.deepEqual(data.amenities.map((a) => a.amenity_code), ['TV_SCREEN', 'VIDEO_CONF', 'WHITEBOARD']);
});
test('09 ห้อง id ผิด 400', async () => {
  for (const id of ['abc', '0', '-1', '99999999999']) await get(`/rooms/${id}`, 400);
});
test('10 ห้องไม่พบ 404', () => get('/rooms/999999', 404));
test('11 ห้องว่างไม่รวมห้องที่ใช้ไม่ได้', async () => {
  const url = (from, to, more = '') =>
    `/rooms/available?start_at=${at('02-01', from)}&end_at=${at('02-01', to)}${more}`;
  await book('02-01', '09:00', '10:00');
  await post('/blackouts', {
    room_id: 5, start_at: at('02-01', '08:00'), end_at: at('02-01', '12:00'),
    reason: 'ทดสอบ', created_by: BLACKOUT_BY,
  }, 201);

  const ids = roomIds(await get(url('09:30', '10:30')));
  assert.ok(!ids.includes(1), 'ห้องที่ถูกจอง');
  assert.ok(!ids.includes(5), 'ห้องที่ปิดช่วงเวลา');
  assert.ok(!ids.includes(8), 'ห้องปิดใช้งาน');
  assert.ok(ids.includes(2));
  assert.ok(roomIds(await get(url('10:00', '11:00'))).includes(1), 'จองต่อกันพอดีต้องว่าง');
  assert.deepEqual(roomIds(await get(url('09:30', '10:30', '&capacity=100'))), [6]);
  assert.deepEqual(roomIds(await get(url('20:00', '21:00'))), [6], 'เฉพาะห้องที่เปิดถึง 21:00');
});
test('12 ห้องว่าง ไม่ส่งเวลา 400', () => get('/rooms/available', 400));
test('13 ตารางห้องรายวัน', async () => {
  const created = await book('02-02', '09:00', '10:00');
  const { data } = await get(`/rooms/1/schedule?date=${day('02-02')}`);
  assert.deepEqual(data.bookings.map((b) => b.booking_id), [created.booking_id]);
  assert.equal(data.room.room_id, 1);
  assert.deepEqual(data.blackouts, []);
});
test('14 ตารางห้อง วันที่ผิด 400', async () => {
  await get('/rooms/1/schedule?date=2027-02-30', 400);
  await get('/rooms/1/schedule', 400);
});

// ---------- การจอง ----------

test('15 จองห้องทั่วไป 201 CONFIRMED มี log', async () => {
  const created = await book('03-01', '09:00', '10:00');
  assert.equal(created.status, 'CONFIRMED');
  assert.match(created.booking_no, new RegExp(`^BK${String(YEAR).slice(2)}03-\\d{4}$`));
  const { data } = await get(`/bookings/${created.booking_id}`);
  assert.deepEqual(data.logs.map((l) => [l.action, l.old_status, l.new_status]), [['CREATED', null, 'CONFIRMED']]);
});
test('16 จองห้องที่ต้องอนุมัติ 201 PENDING', async () => {
  assert.equal((await book('03-02', '09:00', '10:00', { room_id: 3 })).status, 'PENDING');
});
test('17 เวลาทับ 409', async () => {
  await book('03-03', '09:00', '10:00');
  await post('/bookings', booking('03-03', '09:30', '10:30'), 409);
});
test('18 เวลาต่อกันพอดี 201', async () => {
  await book('03-04', '09:00', '10:00');
  await book('03-04', '10:00', '11:00');
});
test('19 เกินความจุ 400', async () => {
  const res = await post('/bookings', booking('03-05', '09:00', '10:00', { attendee_count: 13 }), 400);
  assert.match(res.error, /ความจุ/);
});
test('20 นอกเวลาเปิด-ปิด 400', async () => {
  for (const [from, to] of [['07:00', '09:00'], ['17:30', '18:30']]) {
    assert.match((await post('/bookings', booking('03-06', from, to), 400)).error, /เวลาเปิด-ปิด/);
  }
});
test('20ก จองต่อเนื่องข้ามคืน', async () => {
  const { room_id } = await createRoom('N1');
  const days = (from, to) => booking('06-01', '10:00', '11:00', { room_id, start_at: from, end_at: to });
  const free = async (from, to, more = '') =>
    roomIds(await get(`/rooms/available?start_at=${from}&end_at=${to}${more}`)).includes(room_id);
  const [start, end] = [at('06-01', '10:00'), at('06-03', '10:00')];

  assert.ok(await free(start, end));
  const { data } = await post('/bookings', days(start, end), 201);
  assert.equal(data.status, 'CONFIRMED');
  assert.ok(!await free(at('06-02', '09:00'), at('06-02', '10:00')), 'วันกลางต้องไม่ว่าง');
  await post('/bookings', days(at('06-02', '13:00'), at('06-02', '14:00')), 409);
  await post('/bookings', days(at('06-03', '10:00'), at('06-03', '11:00')), 201);

  // ส่วนหนึ่งของการจองข้ามคืนไม่ตรวจเวลาเปิด-ปิด
  assert.ok(!await free(at('06-05', '20:00'), at('06-05', '23:00')));
  assert.ok(await free(at('06-05', '20:00'), at('06-05', '23:00'), '&overnight=true'));

  const off = await patch(`/rooms/${room_id}`, { allow_overnight: false }, 200);
  assert.deepEqual(off.data.affected_bookings.map((b) => b.booking_id), [data.booking_id]);
  assert.ok(!await free(at('06-07', '18:00'), at('06-08', '02:00')));
  assert.match((await post('/bookings', days(at('06-07', '18:00'), at('06-08', '02:00')), 400)).error, /ข้ามคืน/);
});
test('21 ห้องปิดใช้งาน 409', async () => {
  const res = await post('/bookings', booking('03-07', '09:00', '10:00', { room_id: 8 }), 409);
  assert.match(res.error, /ปิดใช้งาน/);
});
test('22 จองในช่วงปิดห้อง 409', async () => {
  await post('/blackouts', {
    room_id: 7, start_at: at('03-08', '08:00'), end_at: at('03-08', '12:00'),
    reason: 'ทดสอบ', created_by: BLACKOUT_BY,
  }, 201);
  const res = await post('/bookings', booking('03-08', '09:00', '10:00', { room_id: 7 }), 409);
  assert.match(res.error, /ห้องปิดในช่วงเวลา/);
});
test('23 ข้อมูลไม่ครบ 400', async () => {
  const res = await post('/bookings', { room_id: 1, title: 'x' }, 400);
  assert.deepEqual(res.details.missing, ['organizer_name', 'organizer_email', 'start_at', 'end_at']);
  await post('/bookings', undefined, 400);
});
test('24 ห้องไม่มีจริง 400', () =>
  post('/bookings', booking('03-09', '09:00', '10:00', { room_id: 999999 }), 400));
test('25 เวลาจบก่อนเริ่ม 400', () => post('/bookings', booking('03-10', '10:00', '09:00'), 400));
test('26 JSON ผิดรูปแบบ 400', () => post('/bookings', '{"room_id":', 400));
test('27 จองพร้อมกัน 10 คำขอ เลขไม่ซ้ำ', async () => {
  const created = await Promise.all(
    Array.from({ length: 10 }, (_, i) => book(`04-${String(i + 1).padStart(2, '0')}`, '09:00', '10:00')),
  );
  assert.equal(new Set(created.map((b) => b.booking_no)).size, 10);
});
test('28 จองช่วงเดียวกันพร้อมกัน สำเร็จรายเดียว', async () => {
  const results = await Promise.all(
    Array.from({ length: 5 }, () => call('POST', '/bookings', booking('04-15', '09:00', '10:00'))),
  );
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409, 409, 409, 409]);
});
test('29 กรองและแบ่งหน้ารายการจอง', async () => {
  for (const from of ['09:00', '10:00', '11:00']) await book('05-01', from, `${from.slice(0, 2)}:30`);
  await book('05-02', '09:00', '10:00');
  const base = `/bookings?room_id=1&status=CONFIRMED&organizer_email=${EMAIL}&from=${day('05-01')}&to=${day('05-01')}`;
  assert.equal((await get(base)).pagination.total, 3);
  const page2 = await get(`${base}&page=2&limit=2`);
  assert.deepEqual(page2.pagination, { page: 2, limit: 2, total: 3 });
  assert.equal(page2.data.length, 1);
  assert.equal((await get(`${base.replace('CONFIRMED', 'PENDING')}`)).data.length, 0);
  await get('/bookings?status=UNKNOWN', 400);
  await get('/bookings?limit=101', 400);
});
test('30 รายละเอียดการจองพร้อม logs', async () => {
  const { data } = await get('/bookings/1');
  assert.deepEqual(data.logs.map((l) => l.action), ['CREATED', 'APPROVED', 'COMPLETED']);
});
test('31 การจอง id ผิด 400 และไม่พบ 404', async () => {
  await get('/bookings/abc', 400);
  await get('/bookings/999999999', 404);
  await post('/bookings/999999999/approve', BY, 404);
});
test('32 เวลาที่คืนเป็นข้อความ +07', async () => {
  const utc = { start_at: `${day('05-03')}T02:00:00Z`, end_at: `${day('05-03')}T03:00:00Z` };
  const created = await book('05-03', '09:00', '10:00', utc);
  assert.equal(created.start_at, `${day('05-03')} 09:00:00+07`);
});

// ---------- แก้ไขและเปลี่ยนสถานะ ----------

test('33 PATCH สำเร็จ และ log มีค่าเก่า/ใหม่', async () => {
  const b = await book('06-01', '09:00', '10:00');
  const { data } = await patch(`/bookings/${b.booking_id}`, {
    ...BY, title: 'ชื่อใหม่', start_at: at('06-01', '09:30'), attendee_count: 2,
  }, 200);
  assert.equal(data.title, 'ชื่อใหม่');
  assert.equal(data.start_at, `${day('06-01')} 09:30:00+07`);
  const log = (await get(`/bookings/${b.booking_id}`)).data.logs.at(-1);
  assert.equal(log.action, 'UPDATED');
  assert.equal(log.performed_by, BY.performed_by);
  assert.deepEqual(log.changes, {
    title: { old: 'ทดสอบ API', new: 'ชื่อใหม่' },
    start_at: { old: b.start_at, new: data.start_at },
  });
});
test('34 PATCH ไปชน 409 และข้อมูลเดิมไม่เปลี่ยน', async () => {
  await book('06-02', '09:00', '10:00');
  const b = await book('06-02', '11:00', '12:00');
  await patch(`/bookings/${b.booking_id}`, { ...BY, title: 'ต้องไม่ถูกบันทึก', start_at: at('06-02', '09:30') }, 409);
  const { data } = await get(`/bookings/${b.booking_id}`);
  assert.equal(data.title, b.title);
  assert.equal(data.start_at, b.start_at);
  assert.equal(data.logs.length, 1);
});
test('35 PATCH ฟิลด์ต้องห้าม 400', async () => {
  const b = await book('06-03', '09:00', '10:00');
  await patch(`/bookings/${b.booking_id}`, { ...BY, status: 'COMPLETED' }, 400);
  await patch(`/bookings/${b.booking_id}`, BY, 400);
});
test('36 PATCH รายการที่ยกเลิกแล้ว 409', async () => {
  const b = await book('06-04', '09:00', '10:00');
  await post(`/bookings/${b.booking_id}/cancel`, BY, 200);
  await patch(`/bookings/${b.booking_id}`, { ...BY, title: 'x' }, 409);
});
test('37 อนุมัติ', async () => {
  const b = await book('06-05', '09:00', '10:00', { room_id: 3 });
  const { data } = await post(`/bookings/${b.booking_id}/approve`, { ...BY, review_note: 'ได้' }, 200);
  assert.equal(data.status, 'CONFIRMED');
  assert.equal(data.reviewed_by, BY.performed_by);
  assert.equal(data.review_note, 'ได้');
  assert.ok(data.reviewed_at);
  const log = (await get(`/bookings/${b.booking_id}`)).data.logs.at(-1);
  assert.deepEqual([log.action, log.old_status, log.new_status], ['APPROVED', 'PENDING', 'CONFIRMED']);
});
test('38 อนุมัติซ้ำ 409', async () => {
  const b = await book('06-06', '09:00', '10:00', { room_id: 3 });
  await post(`/bookings/${b.booking_id}/approve`, BY, 200);
  await post(`/bookings/${b.booking_id}/approve`, BY, 409);
  await post(`/bookings/${b.booking_id}/reject`, BY, 409);
});
test('39 ปฏิเสธ', async () => {
  const b = await book('06-07', '09:00', '10:00', { room_id: 3 });
  assert.equal((await post(`/bookings/${b.booking_id}/reject`, BY, 200)).data.status, 'REJECTED');
  assert.equal((await get(`/bookings/${b.booking_id}`)).data.logs.at(-1).action, 'REJECTED');
});
test('40 ยกเลิก', async () => {
  const b = await book('06-08', '09:00', '10:00');
  const { data } = await post(`/bookings/${b.booking_id}/cancel`, { ...BY, cancel_reason: 'เลื่อน' }, 200);
  assert.equal(data.status, 'CANCELLED');
  assert.equal(data.cancel_reason, 'เลื่อน');
  assert.ok(data.cancelled_at);
  assert.equal((await get(`/bookings/${b.booking_id}`)).data.logs.at(-1).action, 'CANCELLED');
});
test('41 ยกเลิกซ้ำ 409', async () => {
  const b = await book('06-09', '09:00', '10:00');
  await post(`/bookings/${b.booking_id}/cancel`, BY, 200);
  await post(`/bookings/${b.booking_id}/cancel`, BY, 409);
});
test('42 จองช่วงเดิมได้หลังยกเลิก', async () => {
  const b = await book('06-10', '09:00', '10:00');
  await post(`/bookings/${b.booking_id}/cancel`, BY, 200);
  await book('06-10', '09:00', '10:00');
});
test('43 complete สำเร็จ', async () => {
  const b = await book('06-11', '09:00', '10:00');
  assert.equal((await post(`/bookings/${b.booking_id}/complete`, undefined, 200)).data.status, 'COMPLETED');
  const log = (await get(`/bookings/${b.booking_id}`)).data.logs.at(-1);
  assert.deepEqual([log.action, log.performed_by], ['COMPLETED', null]);
});
test('44 complete จาก PENDING 409', async () => {
  const b = await book('06-12', '09:00', '10:00', { room_id: 3 });
  await post(`/bookings/${b.booking_id}/complete`, BY, 409);
});
test('45 ไม่ส่ง performed_by 400', async () => {
  const b = await book('06-13', '09:00', '10:00', { room_id: 3 });
  for (const action of ['approve', 'reject', 'cancel']) {
    await post(`/bookings/${b.booking_id}/${action}`, {}, 400);
  }
  await patch(`/bookings/${b.booking_id}`, { title: 'x' }, 400);
});

// ---------- จองซ้ำและช่วงปิดห้อง ----------

test('46 WEEKLY สำเร็จทั้งชุด', async () => {
  const { data } = await post('/recurrence-series', series({
    by_weekday: 'MO,WE', start_date: day('07-01'), end_date: day('07-31'),
  }), 201);
  const days = data.bookings.map((b) => b.start_at.slice(0, 10));
  const expected = Array.from({ length: 31 }, (_, i) => day(`07-${String(i + 1).padStart(2, '0')}`))
    .filter((d) => [1, 3].includes(new Date(`${d}T00:00:00Z`).getUTCDay()));
  assert.deepEqual(days, expected);
  assert.ok(data.bookings.every((b) => b.status === 'CONFIRMED' && b.series_id === data.series_id));
  const { data: first } = await get(`/bookings/${data.bookings[0].booking_id}`);
  assert.deepEqual(first.logs[0].changes, { series_id: data.series_id, occurrence: 1 });
});
test('47 DAILY และ MONTHLY ได้วันที่ถูกต้อง', async () => {
  const daily = await post('/recurrence-series', series({
    frequency: 'DAILY', interval_value: 2, start_date: day('08-01'), occurrence_count: 3,
  }), 201);
  assert.deepEqual(daily.data.bookings.map((b) => b.start_at.slice(5, 10)), ['08-01', '08-03', '08-05']);
  const monthly = await post('/recurrence-series', series({
    frequency: 'MONTHLY', start_date: day('08-31'), occurrence_count: 3, start_time: '11:00', end_time: '12:00',
  }), 201);
  assert.deepEqual(monthly.data.bookings.map((b) => b.start_at.slice(5, 10)), ['08-31', '10-31', '12-31']);
});
test('48 ชุดชน 409 บอกวันที่ และไม่มีข้อมูลค้าง', async () => {
  await book('09-02', '09:30', '10:30', { room_id: 2 });
  await book('09-04', '09:30', '10:30', { room_id: 2 });
  const count = async () => (await query(
    `SELECT (SELECT COUNT(*) FROM recurrence_series) AS series,
            (SELECT COUNT(*) FROM bookings) AS bookings,
            (SELECT COUNT(*) FROM booking_logs) AS logs`,
  )).rows[0];
  const beforeCount = await count();
  const res = await post('/recurrence-series', series({
    frequency: 'DAILY', start_date: day('09-01'), occurrence_count: 5,
  }), 409);
  assert.deepEqual(res.details.conflicts.map((c) => c.date), [day('09-02'), day('09-04')]);
  assert.deepEqual(await count(), beforeCount);
});
test('49 ชุดจองซ้ำข้อมูลผิด 400', async () => {
  await post('/recurrence-series', series({ start_date: day('09-10') }), 400); // ไม่มีจุดสิ้นสุด
  await post('/recurrence-series', series({ frequency: 'DAILY', start_date: day('09-10'), occurrence_count: 101 }), 400);
  await post('/recurrence-series', series({ start_date: day('09-10'), occurrence_count: 2, attendee_count: 7 }), 400);
});
test('50 ดูชุดจองซ้ำ และไม่พบ 404', async () => {
  const { data } = await get('/recurrence-series/1');
  assert.equal(data.frequency, 'WEEKLY');
  assert.equal(data.bookings.length, 4);
  await get('/recurrence-series/999999', 404);
});
test('51 ยกเลิกชุด และยกเลิกซ้ำ 409', async () => {
  const { data } = await post('/recurrence-series', series({
    frequency: 'DAILY', start_date: day('10-01'), occurrence_count: 3,
  }), 201);
  const url = `/recurrence-series/${data.series_id}`;
  const cancelled = await post(`${url}/cancel`, { ...BY, cancel_reason: 'จบโครงการ' }, 200);
  assert.equal(cancelled.data.status, 'CANCELLED');
  assert.equal(cancelled.data.cancelled_count, 3);
  const list = (await get(url)).data.bookings;
  assert.ok(list.every((b) => b.status === 'CANCELLED' && b.cancel_reason === 'จบโครงการ'));
  const log = (await get(`/bookings/${list[0].booking_id}`)).data.logs.at(-1);
  assert.deepEqual([log.action, log.old_status, log.performed_by], ['CANCELLED', 'CONFIRMED', BY.performed_by]);
  await post(`${url}/cancel`, BY, 409);
});
test('52 เพิ่มช่วงปิดห้อง คืนรายการที่ทับ', async () => {
  const b = await book('11-01', '09:00', '10:00', { room_id: 7 });
  const blackout = {
    room_id: 7, start_at: at('11-01', '08:00'), end_at: at('11-01', '12:00'),
    reason: 'ทดสอบ', created_by: BLACKOUT_BY,
  };
  const { data } = await post('/blackouts', blackout, 201);
  assert.deepEqual(data.affected_bookings.map((x) => x.booking_id), [b.booking_id]);
  // แก้เฉพาะชื่อเรื่องต้องทำได้ แม้ห้องถูกปิดภายหลัง
  await patch(`/bookings/${b.booking_id}`, { ...BY, title: 'แก้ชื่อ' }, 200);
  await post('/blackouts', { ...blackout, end_at: blackout.start_at }, 400);
  await post('/blackouts', { ...blackout, room_id: 999999 }, 400);
});
test('53 รายการช่วงปิดห้อง', async () => {
  const { data } = await get('/blackouts?room_id=6&from=2027-01-21&to=2027-01-21');
  assert.deepEqual(data.map((x) => x.blackout_id), [2]);
  await get('/blackouts?from=2027-02-01&to=2027-01-01', 400);
});
test('54 ลบช่วงปิดห้อง 204 และลบซ้ำ 404', async () => {
  const { data } = await post('/blackouts', {
    room_id: 7, start_at: at('11-02', '08:00'), end_at: at('11-02', '12:00'),
    reason: 'ทดสอบ', created_by: BLACKOUT_BY,
  }, 201);
  const url = `/blackouts/${data.blackout.blackout_id}`;
  expectStatus(await call('DELETE', url), 204);
  expectStatus(await call('DELETE', url), 404);
});
test('55 path ที่ไม่มี 404', () => get('/unknown', 404));

// ---------- ข้อตัดสินใจที่อนุมัติในแผน ----------

test('56 จองเวลาที่ผ่านไปแล้ว 400', async () => {
  const past = { start_at: '2020-01-06T09:00', end_at: '2020-01-06T10:00' };
  await post('/bookings', booking('01-01', '09:00', '10:00', past), 400);
  await post('/recurrence-series', series({ start_date: '2020-01-06', occurrence_count: 2 }), 400);
});
test('57 ย้ายการจองที่ยืนยันแล้วไปห้องที่ต้องอนุมัติ 409', async () => {
  const b = await book('12-01', '09:00', '10:00');
  await patch(`/bookings/${b.booking_id}`, { ...BY, room_id: 3 }, 409);
});

// ---------- API key ----------

const put = async (url, body, status) => expectStatus(await call('PUT', url, body), status);

test('58 ไม่ส่งคีย์ 401 missing_api_key', async () => {
  for (const [method, url] of [['GET', '/rooms'], ['POST', '/bookings'], ['GET', '/unknown']]) {
    const res = expectStatus(await call(method, url, undefined, { apiKey: null }), 401);
    assert.equal(res.error, 'ไม่ได้รับอนุญาต ต้องส่ง API key ใน header x-api-key');
    assert.deepEqual(res.details, { reason: 'missing_api_key' });
  }
});
test('59 คีย์ผิด 401 invalid_api_key และไม่อ่าน body', async () => {
  const res = expectStatus(await call('GET', '/rooms', undefined, { apiKey: 'wrong' }), 401);
  assert.deepEqual(res.details, { reason: 'invalid_api_key' });
  assert.ok(!JSON.stringify(res).includes('wrong'), 'ต้องไม่คืนค่าคีย์');
  // ถ้าอ่าน body ก่อนจะได้ 400 JSON ไม่ถูกต้อง
  expectStatus(await call('POST', '/bookings', '{"room_id":', { apiKey: 'wrong' }), 401);
});
test('60 health ไม่ต้องมีคีย์', async () => {
  expectStatus(await call('GET', '/health', undefined, { apiKey: null }), 200);
});
test('61 ตั้งหลายคีย์ใช้ได้ทุกคีย์ และไม่มีคีย์เลยต้องไม่เปิดให้ผ่าน', async () => {
  const original = process.env.API_KEYS;
  const status = async (apiKey) => (await call('GET', '/buildings', undefined, { apiKey })).status;
  try {
    process.env.API_KEYS = ' key-a , ,key-b';
    assert.deepEqual([await status('key-a'), await status('key-b'), await status(original)], [200, 200, 401]);
    process.env.API_KEYS = '';
    assert.equal(await status('key-a'), 401);
  } finally {
    process.env.API_KEYS = original;
  }
});

// ---------- external_ref ----------

test('62 จองพร้อม external_ref และค้นได้เฉพาะที่ตรง', async () => {
  const ref = `event-hub:pid:${YEAR}`;
  const b = await book('01-10', '09:00', '10:00', { external_ref: `  ${ref} ` });
  assert.equal(b.external_ref, ref);
  await book('01-10', '10:00', '11:00', { external_ref: `${ref}:r2` });
  assert.equal((await book('01-10', '11:00', '12:00')).external_ref, null);
  assert.equal((await get(`/bookings/${b.booking_id}`)).data.external_ref, ref);

  const found = await get(`/bookings?external_ref=${ref}&status=CONFIRMED&limit=100`);
  assert.deepEqual(found.data.map((x) => x.booking_id), [b.booking_id]);
  assert.equal(found.pagination.total, 1);
  assert.equal((await get(`/bookings?external_ref=${ref.toUpperCase()}`)).data.length, 0);
  assert.equal((await get(`/bookings?external_ref=${ref}&status=PENDING`)).data.length, 0);
});
test('63 ชุดจองซ้ำเก็บ external_ref ทั้งชุดและทุกครั้ง', async () => {
  const ref = 'event-hub:pid:series';
  const input = { frequency: 'DAILY', start_date: day('01-11'), end_date: day('01-13') };
  const { data } = await post('/recurrence-series', series({ ...input, external_ref: ref }), 201);
  assert.equal(data.external_ref, ref);
  assert.deepEqual(data.bookings.map((b) => b.external_ref), [ref, ref, ref]);
  const read = (await get(`/recurrence-series/${data.series_id}`)).data;
  assert.equal(read.external_ref, ref);
  assert.ok(read.bookings.every((b) => b.external_ref === ref));
  assert.equal((await get(`/bookings?external_ref=${ref}&limit=100`)).pagination.total, 3);
  assert.equal((await post(`/recurrence-series/${data.series_id}/cancel`, BY, 200)).data.external_ref, ref);
});
test('64 external_ref ยาวเกิน 100 ตอบ 400', async () => {
  const long = 'x'.repeat(101);
  const res = await post('/bookings', booking('01-14', '09:00', '10:00', { external_ref: long }), 400);
  assert.deepEqual(res.details, { field: 'external_ref' });
  await post('/recurrence-series', series({ start_date: day('01-14'), occurrence_count: 1, external_ref: long }), 400);
  await book('01-14', '09:00', '10:00', { external_ref: 'x'.repeat(100) });
});
test('65 PATCH external_ref 400', async () => {
  const b = await book('01-15', '09:00', '10:00', { external_ref: 'a' });
  const res = await patch(`/bookings/${b.booking_id}`, { ...BY, external_ref: 'b' }, 400);
  assert.equal(res.error, 'มีฟิลด์ที่แก้ไขไม่ได้');
  assert.deepEqual(res.details, { fields: ['external_ref'] });
});

// ---------- อาคาร ----------

const code = (name) => `${CODE_PREFIX}${name}`;
const createBuilding = async (name, extra = {}) => (await post('/buildings', {
  building_code: code(name), building_name: 'อาคารทดสอบ', ...extra,
}, 201)).data;
const createRoom = async (name, extra = {}) => (await post('/rooms', {
  building_id: 1, room_code: code(name), room_name: 'ห้องทดสอบ', floor: 1, capacity: 10, ...extra,
}, 201)).data;

test('66 สร้างและแก้อาคาร', async () => {
  const b = await createBuilding('B1', { address: 'มมส.', total_floors: 5 });
  assert.deepEqual([b.building_code, b.address, b.total_floors, b.is_active], [code('B1'), 'มมส.', 5, true]);
  const url = `/buildings/${b.building_id}`;
  const { data } = await patch(url, { building_name: 'ใหม่', address: null, total_floors: null, is_active: false }, 200);
  assert.deepEqual(
    [data.building_code, data.building_name, data.address, data.total_floors, data.is_active],
    [code('B1'), 'ใหม่', null, null, false],
  );
  assert.deepEqual((await get(url)).data, data);
});
test('67 อาคาร ข้อมูลผิด', async () => {
  const b = await createBuilding('B2');
  await createBuilding('B3');
  const url = `/buildings/${b.building_id}`;
  await post('/buildings', { building_code: code('B2'), building_name: 'x' }, 409);
  await patch(url, { building_code: code('B3') }, 409);
  await patch('/buildings/999999', { building_name: 'x' }, 404);
  assert.equal((await patch(url, { building_id: 9 }, 400)).error, 'มีฟิลด์ที่แก้ไขไม่ได้');
  await patch(url, {}, 400);
  await patch(url, undefined, 400);
  await patch(url, { building_name: null }, 400);
  await patch(url, { is_active: 'maybe' }, 400);
  await post('/buildings', { building_code: 'x'.repeat(21), building_name: 'x' }, 400);
  assert.deepEqual((await post('/buildings', {}, 400)).details.missing, ['building_code', 'building_name']);
});

// ---------- ห้อง ----------

test('68 ห้องตัวอย่างมีผู้รับผิดชอบ และห้อง 8 ไม่มีอีเมล', async () => {
  const rooms = (await get('/rooms')).data;
  assert.equal(rooms.find((r) => r.room_id === 1).contact_email, 'room-a-0301@example.test');
  const { data } = await get('/rooms/8');
  assert.deepEqual([data.contact_name, data.contact_email, data.contact_phone], [null, null, null]);
});
test('69 สร้างห้อง ค่าตั้งต้นและผู้รับผิดชอบ', async () => {
  const contact = { contact_name: 'ผู้ดูแล', contact_email: 'r@example.test', contact_phone: '043-111-222' };
  const room = await createRoom('R1', { ...contact, floor: -1 });
  assert.deepEqual(room, (await get(`/rooms/${room.room_id}`)).data);
  const { building_code, floor, room_type, requires_approval, open_time, close_time, is_active, amenities } = room;
  assert.deepEqual(
    { building_code, floor, room_type, requires_approval, open_time, close_time, is_active, amenities },
    {
      building_code: 'BLD-A', floor: -1, room_type: 'MEETING', requires_approval: false,
      open_time: '08:00:00', close_time: '18:00:00', is_active: true, amenities: [],
    },
  );
  assert.equal(room.contact_email, contact.contact_email);

  const cleared = await patch(`/rooms/${room.room_id}`, { contact_name: null, contact_email: null, contact_phone: null }, 200);
  assert.deepEqual(
    [cleared.data.room.contact_name, cleared.data.room.contact_email, cleared.data.room.contact_phone],
    [null, null, null],
  );
});
test('70 ห้อง ข้อมูลผิด', async () => {
  const base = { building_id: 1, room_code: code('R2'), room_name: 'x', floor: 1, capacity: 5 };
  assert.match((await post('/rooms', { ...base, open_time: '10:00', close_time: '10:00' }, 400)).error, /close_time/);
  assert.deepEqual((await post('/rooms', { ...base, building_id: 999999 }, 400)).details, { field: 'building_id' });
  await post('/rooms', { ...base, contact_email: 'ไม่ใช่อีเมล' }, 400);
  await post('/rooms', { ...base, contact_phone: '0'.repeat(21) }, 400);
  await post('/rooms', { ...base, capacity: 0 }, 400);
  await post('/rooms', { ...base, floor: 1.5 }, 400);
  await post('/rooms', { ...base, room_type: 'KITCHEN' }, 400);
  await post('/rooms', { room_code: 'x' }, 400);

  const url = `/rooms/${(await createRoom('R2')).room_id}`;
  await post('/rooms', base, 409);
  await patch(url, { open_time: '19:00' }, 400);
  await patch(url, { building_id: 999999 }, 400);
  await patch(url, { room_id: 5 }, 400);
  await patch(url, {}, 400);
  await patch('/rooms/999999', { room_name: 'x' }, 404);
  const { data } = await patch(url, { building_id: 2, room_name: 'ย้ายอาคาร' }, 200);
  assert.deepEqual([data.room.building_code, data.room.room_name], ['BLD-B', 'ย้ายอาคาร']);
});
test('71 affected_bookings ครบ 3 เงื่อนไข และไม่ยกเลิกการจองให้', async () => {
  const { room_id } = await createRoom('R3', { capacity: 20 });
  const slot = async (from, to, people) =>
    (await book('01-20', from, to, { room_id, attendee_count: people })).booking_id;
  const early = await slot('08:00', '09:00', 5);
  const big = await slot('10:00', '11:00', 15);
  const late = await slot('17:00', '18:00', 5);
  const cancelled = await slot('12:00', '13:00', 15);
  await post(`/bookings/${cancelled}/cancel`, BY, 200);
  // การจองที่ผ่านไปแล้วสร้างผ่าน API ไม่ได้ จึงใส่ตรงในฐานทดสอบ
  await query(
    `INSERT INTO bookings (booking_no, room_id, organizer_name, organizer_email, title,
                           start_at, end_at, attendee_count, status)
     VALUES ('TEST-PAST', $1, 'x', $2, 'x', '2020-01-06 08:00+07', '2020-01-06 18:00+07', 20, 'CONFIRMED')`,
    [room_id, EMAIL],
  );
  const affected = async (body) =>
    (await patch(`/rooms/${room_id}`, body, 200)).data.affected_bookings.map((b) => b.booking_id);

  assert.deepEqual(await affected({ room_name: 'ชื่อใหม่' }), []);
  assert.deepEqual(await affected({ capacity: 15 }), []);
  assert.deepEqual(await affected({ capacity: 10 }), [big]);
  assert.deepEqual(await affected({ capacity: 20, open_time: '09:00' }), [early]);
  assert.deepEqual(await affected({ open_time: '08:00', close_time: '17:30' }), [late]);
  assert.deepEqual(await affected({ close_time: '18:00', is_active: false }), [early, big, late]);
  assert.deepEqual(await affected({ room_name: 'ปิดอยู่แต่แก้แค่ชื่อ' }), []);
  assert.equal((await get(`/bookings/${early}`)).data.status, 'CONFIRMED');
});

// ---------- อุปกรณ์ ----------

test('72 สร้างและแก้อุปกรณ์ แต่แก้ amenity_code ไม่ได้', async () => {
  const amenity_code = `${AMENITY_PREFIX}LASER`;
  const { data } = await post('/amenities', { amenity_code, amenity_name: 'เลเซอร์' }, 201);
  assert.deepEqual([data.amenity_code, data.is_active], [amenity_code, true]);
  const url = `/amenities/${data.amenity_id}`;
  const updated = (await patch(url, { amenity_name: 'พอยน์เตอร์', is_active: false }, 200)).data;
  assert.deepEqual([updated.amenity_name, updated.is_active], ['พอยน์เตอร์', false]);
  await patch(url, { amenity_code: 'X' }, 400);
  await patch(url, {}, 400);
  await patch('/amenities/999999', { amenity_name: 'x' }, 404);
  await post('/amenities', { amenity_code, amenity_name: 'x' }, 409);
  await post('/amenities', { amenity_code: 'test-lower', amenity_name: 'x' }, 400);
});
test('73 PUT อุปกรณ์ของห้องแทนทั้งชุด', async () => {
  const { room_id } = await createRoom('R4');
  const url = `/rooms/${room_id}/amenities`;
  const first = await put(url, { amenities: [{ amenity_id: 4 }, { amenity_id: 1, quantity: 2, note: 'จอซ้าย-ขวา' }] }, 200);
  assert.deepEqual(first.data, [
    { amenity_id: 1, amenity_code: 'PROJECTOR', amenity_name: 'โปรเจกเตอร์', quantity: 2, note: 'จอซ้าย-ขวา' },
    { amenity_id: 4, amenity_code: 'WHITEBOARD', amenity_name: 'ไวท์บอร์ด', quantity: 1, note: null },
  ]);
  const ids = async () => (await get(`/rooms/${room_id}`)).data.amenities.map((a) => a.amenity_id);
  await put(url, { amenities: [{ amenity_id: 2 }] }, 200);
  assert.deepEqual(await ids(), [2]);

  await put(url, { amenities: [{ amenity_id: 1 }, { amenity_id: 1 }] }, 400);
  await put(url, { amenities: [{ amenity_id: 1 }, { amenity_id: 999999 }] }, 400);
  await put(url, { amenities: [{ quantity: 1 }] }, 400);
  await put(url, { amenities: 'x' }, 400);
  await put(url, {}, 400);
  assert.deepEqual(await ids(), [2], 'ล้มแล้วของเดิมต้องไม่เปลี่ยน');

  assert.deepEqual((await put(url, { amenities: [] }, 200)).data, []);
  assert.deepEqual(await ids(), []);
  await put('/rooms/999999/amenities', { amenities: [] }, 404);
});
test('74 GET /rooms?include=amenities', async () => {
  const { room_id } = await createRoom('R5');
  const plain = (await get('/rooms')).data;
  const full = (await get('/rooms?include=amenities')).data;
  assert.ok(plain.every((r) => !('amenities' in r)));
  assert.deepEqual(full.map(({ amenities, ...room }) => room), plain);
  assert.deepEqual(full.find((r) => r.room_id === room_id).amenities, []);
  for (const id of [1, 4]) {
    assert.deepEqual(full.find((r) => r.room_id === id), (await get(`/rooms/${id}`)).data);
  }
  assert.deepEqual(roomIds(await get('/rooms?include=amenities&amenity=PROJECTOR,SOUND_SYSTEM')), [4, 6]);
  await get('/rooms?include=bookings', 400);
});

// ---------- migration ----------

test('75 รัน migration ซ้ำได้ และไม่ทับค่าที่ใส่เอง', async () => {
  const { room_id } = await createRoom('R6');
  const snapshot = async () => (await query('SELECT * FROM rooms ORDER BY room_id')).rows;
  const beforeRun = await snapshot();
  const script = path.join(__dirname, '..', 'scripts', 'migrate-db.js');
  for (let round = 0; round < 2; round += 1) execFileSync(process.execPath, [script, '--test']);
  assert.deepEqual(await snapshot(), beforeRun);
  assert.equal((await get(`/rooms/${room_id}`)).data.contact_email, null);
});

// ---------- ผู้ใช้และสิทธิ์ ----------

const PASSWORD = 'correct horse';
const userEmail = (name) => `${USER_PREFIX}${name}@example.test`;
const as = async (token, method, url, body, status) => expectStatus(await call(method, url, body, { token }), status);
const login = async (name, password = PASSWORD) =>
  call('POST', '/auth/login', { email: userEmail(name), password }, { apiKey: null });

// สร้างบัญชีใหม่และล็อกอิน คืน { token, user_id, email }
async function account(name, role) {
  const user = await createUser({ email: userEmail(name), display_name: `คุณ ${name}`, role, password: PASSWORD });
  const { data } = expectStatus(await login(name), 200);
  return { ...user, token: data.token };
}

test('76 ล็อกอิน me และล็อกเอาต์', async () => {
  const user = await account('login', 'USER');
  const me = await as(user.token, 'GET', '/auth/me', undefined, 200);
  assert.deepEqual(me.data, { user_id: user.user_id, email: user.email, display_name: 'คุณ login', role: 'USER' });
  expectStatus(await call('POST', '/auth/login', { email: user.email.toUpperCase(), password: PASSWORD }, { apiKey: null }), 200);
  await as(user.token, 'POST', '/auth/logout', undefined, 204);
  assert.equal((await as(user.token, 'GET', '/rooms', undefined, 401)).details.reason, 'invalid_token');
  const { rows } = await query('SELECT password_hash FROM users WHERE user_id = $1', [user.user_id]);
  assert.ok(!rows[0].password_hash.includes(PASSWORD));
});
test('77 ล็อกอินผิด 401 เหมือนกันทุกกรณี และครบ 5 ครั้งถูกพัก 429', async () => {
  await account('lock', 'USER');
  const unknown = expectStatus(await login('nobody'), 401);
  for (let i = 0; i < 5; i += 1) {
    assert.deepEqual(expectStatus(await login('lock', 'wrong'), 401), unknown);
  }
  expectStatus(await login('lock'), 429);
});
test('78 เซสชันหมดอายุและบัญชีที่ถูกปิดใช้ไม่ได้', async () => {
  const user = await account('expired', 'USER');
  await query("UPDATE user_sessions SET expires_at = now() - interval '1 second' WHERE user_id = $1", [user.user_id]);
  await as(user.token, 'GET', '/rooms', undefined, 401);
  const { data } = expectStatus(await login('expired'), 200);
  await query('UPDATE users SET is_active = FALSE WHERE user_id = $1', [user.user_id]);
  await as(data.token, 'GET', '/rooms', undefined, 401);
  expectStatus(await login('expired'), 401);
});
test('79 ผู้ใช้ทั่วไปจองและจัดการได้เฉพาะของตัวเอง', async () => {
  const user = await account('owner', 'USER');
  const input = { room_id: 1, title: 'ของฉัน', start_at: at('01-21', '09:00'), end_at: at('01-21', '10:00') };
  const { data: mine } = await as(user.token, 'POST', '/bookings', input, 201);
  assert.deepEqual([mine.organizer_email, mine.organizer_name], [user.email, 'คุณ owner']);
  await as(user.token, 'POST', '/bookings', { ...input, organizer_email: EMAIL }, 403);

  const other = await book('01-21', '11:00', '12:00');
  const list = await as(user.token, 'GET', `/bookings?organizer_email=${EMAIL}`, undefined, 200);
  assert.deepEqual(list.data.map((b) => b.booking_id), [mine.booking_id]);
  await as(user.token, 'GET', `/bookings/${other.booking_id}`, undefined, 403);
  await as(user.token, 'PATCH', `/bookings/${other.booking_id}`, { title: 'x' }, 403);
  await as(user.token, 'POST', `/bookings/${other.booking_id}/cancel`, undefined, 403);
  await as(user.token, 'PATCH', `/bookings/${mine.booking_id}`, { organizer_email: EMAIL }, 403);

  await as(user.token, 'PATCH', `/bookings/${mine.booking_id}`, { title: 'แก้แล้ว', performed_by: 'ปลอมชื่อ' }, 200);
  await as(user.token, 'POST', `/bookings/${mine.booking_id}/cancel`, undefined, 200);
  const { logs } = (await get(`/bookings/${mine.booking_id}`)).data;
  assert.deepEqual(logs.map((l) => l.action), ['CREATED', 'UPDATED', 'CANCELLED']);
  assert.ok(logs.every((l) => l.performed_by === 'คุณ owner' && l.performed_by_user_id === user.user_id));
});
test('80 ชุดจองซ้ำตรวจเจ้าของเหมือนกัน', async () => {
  const user = await account('series', 'USER');
  const input = { frequency: 'DAILY', start_date: day('01-22'), occurrence_count: 2 };
  const { data: other } = await post('/recurrence-series', series(input), 201);
  await as(user.token, 'GET', `/recurrence-series/${other.series_id}`, undefined, 403);
  await as(user.token, 'POST', `/recurrence-series/${other.series_id}/cancel`, undefined, 403);
  const { organizer_name, organizer_email, ...own } = series({ ...input, start_time: '13:00', end_time: '14:00' });
  const { data: mine } = await as(user.token, 'POST', '/recurrence-series', own, 201);
  assert.equal(mine.bookings[0].organizer_email, user.email);
  const cancelled = await as(user.token, 'POST', `/recurrence-series/${mine.series_id}/cancel`, undefined, 200);
  assert.equal(cancelled.data.cancelled_count, 2);
});
test('81 สิทธิ์ตามบทบาท', async () => {
  const user = await account('role-user', 'USER');
  const approver = await account('role-approver', 'APPROVER');
  const admin = await account('role-admin', 'ADMIN');
  const pending = await book('01-24', '09:00', '10:00', { room_id: 3 });
  const approve = `/bookings/${pending.booking_id}/approve`;
  await as(user.token, 'POST', approve, undefined, 403);
  await as(approver.token, 'GET', `/bookings/${pending.booking_id}`, undefined, 200);
  assert.equal((await as(approver.token, 'POST', approve, undefined, 200)).data.reviewed_by, 'คุณ role-approver');
  await as(approver.token, 'POST', `/bookings/${pending.booking_id}/cancel`, undefined, 403);

  const adminOnly = [
    ['POST', '/buildings'], ['PATCH', '/buildings/1'], ['POST', '/amenities'], ['PATCH', '/amenities/1'],
    ['POST', '/rooms'], ['PATCH', '/rooms/1'], ['PUT', '/rooms/1/amenities'],
    ['POST', '/blackouts'], ['DELETE', '/blackouts/1'],
    ['GET', '/users'], ['POST', '/users'], ['PATCH', '/users/1'],
    ['GET', '/notifications'], ['POST', '/notifications/1/retry'],
  ];
  for (const { token } of [user, approver]) {
    for (const [method, url] of adminOnly) await as(token, method, url, method === 'GET' ? undefined : {}, 403);
  }
  await as(admin.token, 'POST', '/buildings', {}, 400); // ผ่านสิทธิ์แล้วจึงตรวจข้อมูล
  await as(admin.token, 'POST', `/bookings/${pending.booking_id}/cancel`, undefined, 200);
});
test('82 ผู้ดูแลจัดการบัญชี และ API key จัดการบัญชีไม่ได้', async () => {
  const admin = await account('admin', 'ADMIN');
  const input = { email: userEmail('new').toUpperCase(), display_name: 'ใหม่', password: PASSWORD };
  const { data } = await as(admin.token, 'POST', '/users', input, 201);
  assert.deepEqual([data.email, data.role, 'password_hash' in data], [userEmail('new'), 'USER', false]);
  await as(admin.token, 'POST', '/users', input, 409);
  await as(admin.token, 'POST', '/users', { ...input, email: userEmail('short'), password: '1234' }, 400);
  await as(admin.token, 'PATCH', `/users/${admin.user_id}`, { role: 'USER' }, 400);
  await as(admin.token, 'PATCH', '/users/999999', { display_name: 'x' }, 404);

  const { data: session } = expectStatus(await login('new'), 200);
  const url = `/users/${data.user_id}`;
  assert.equal((await as(admin.token, 'PATCH', url, { role: 'APPROVER' }, 200)).data.role, 'APPROVER');
  await as(session.token, 'GET', '/auth/me', undefined, 200);
  await as(admin.token, 'PATCH', url, { password: 'another password' }, 200);
  await as(session.token, 'GET', '/auth/me', undefined, 401);

  for (const path of ['/users', '/auth/me']) await get(path, 403);
});
test('83 เปลี่ยนรหัสผ่านแล้วเซสชันอื่นหลุด', async () => {
  const user = await account('password', 'USER');
  const other = expectStatus(await login('password'), 200).data;
  const url = '/auth/change-password';
  await as(user.token, 'POST', url, { current_password: 'wrong', new_password: 'new password' }, 400);
  await as(user.token, 'POST', url, { current_password: PASSWORD, new_password: 'new password' }, 204);
  await as(user.token, 'GET', '/auth/me', undefined, 200);
  await as(other.token, 'GET', '/auth/me', undefined, 401);
  expectStatus(await login('password', 'new password'), 200);
});

// ---------- webhook ----------

async function withEnv(values, work) {
  Object.assign(process.env, values);
  try {
    return await work();
  } finally {
    for (const name of Object.keys(values)) delete process.env[name];
  }
}
const listen = (server) => new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => resolve(server.address().port));
});
const notificationsOf = async (bookingId) =>
  (await query('SELECT * FROM notifications WHERE booking_id = $1 ORDER BY notification_id', [bookingId])).rows;

test('84 webhook ส่งพร้อมลายเซ็น และส่งซ้ำเมื่อปลายทางล้มเหลว', async () => {
  const received = [];
  let status = 500;
  const target = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => { received.push({ headers: req.headers, body }); res.writeHead(status).end(); });
  });
  const port = await listen(target);
  const env = { WEBHOOK_URL: `http://127.0.0.1:${port}/hook`, WEBHOOK_SECRET: 'secret' };
  try {
    await withEnv(env, async () => {
      const ref = 'event-hub:pid:84';
      const b = await book('01-25', '09:00', '10:00', { room_id: 3, external_ref: ref });
      await processQueue();
      assert.equal(received.length, 0, 'การสร้างไม่ส่ง webhook');

      await post(`/bookings/${b.booking_id}/reject`, { ...BY, review_note: 'ไม่ว่าง' }, 200);
      await processQueue();
      let [item] = await notificationsOf(b.booking_id);
      assert.deepEqual([item.status, item.attempts, item.last_error], ['PENDING', 1, 'ปลายทางตอบ 500']);
      await processQueue();
      assert.equal(received.length, 1, 'ยังไม่ถึงเวลาลองใหม่');

      status = 200;
      await query('UPDATE notifications SET next_attempt_at = now() WHERE notification_id = $1', [item.notification_id]);
      await processQueue();
      [item] = await notificationsOf(b.booking_id);
      assert.equal(item.status, 'SENT');

      const { headers, body } = received[1];
      const expected = crypto.createHmac('sha256', 'secret')
        .update(`${headers['x-webhook-timestamp']}.${body}`).digest('hex');
      assert.equal(headers['x-webhook-signature'], `sha256=${expected}`);
      const event = JSON.parse(body);
      assert.equal(event.event, 'booking.rejected');
      assert.equal(event.event_id, JSON.parse(received[0].body).event_id, 'ส่งซ้ำใช้ event_id เดิม');
      assert.deepEqual(
        [event.data.booking_id, event.data.external_ref, event.data.status, event.data.review_note],
        [b.booking_id, ref, 'REJECTED', 'ไม่ว่าง'],
      );

      const s = (await post('/recurrence-series', series({
        frequency: 'DAILY', start_date: day('01-26'), occurrence_count: 2, external_ref: ref,
      }), 201)).data;
      received.length = 0;
      await post(`/recurrence-series/${s.series_id}/cancel`, BY, 200);
      await processQueue();
      assert.deepEqual(received.map((r) => JSON.parse(r.body).event), ['booking.cancelled', 'booking.cancelled']);
    });
  } finally {
    target.closeAllConnections();
    target.close();
  }
});
test('85 ลองครบแล้วเป็น FAILED และผู้ดูแลสั่งส่งใหม่ได้', async () => {
  await withEnv({ WEBHOOK_URL: 'http://127.0.0.1:1/', WEBHOOK_SECRET: 'secret' }, async () => {
    const b = await book('01-28', '09:00', '10:00', { external_ref: 'event-hub:pid:85' });
    await post(`/bookings/${b.booking_id}/cancel`, BY, 200);
    await query('UPDATE notifications SET attempts = 7 WHERE booking_id = $1', [b.booking_id]);
    await processQueue();
    const [item] = await notificationsOf(b.booking_id);
    assert.deepEqual([item.status, item.attempts], ['FAILED', 8]);
    const failed = await get('/notifications?status=FAILED');
    assert.ok(failed.data.some((x) => x.notification_id === item.notification_id));
    const url = `/notifications/${item.notification_id}/retry`;
    assert.equal((await post(url, undefined, 200)).data.status, 'PENDING');
    await post(url, undefined, 404);
  });
});
test('86 การจองที่ไม่มี external_ref ไม่ส่ง webhook', async () => {
  await withEnv({ WEBHOOK_URL: 'http://127.0.0.1:1/', WEBHOOK_SECRET: 'secret' }, async () => {
    const b = await book('01-29', '09:00', '10:00');
    await post(`/bookings/${b.booking_id}/cancel`, BY, 200);
    assert.deepEqual(await notificationsOf(b.booking_id), []);
  });
});
test('87 ไม่ได้ตั้งค่า webhook จะไม่มีรายการค้างในคิว', async () => {
  const b = await book('01-30', '09:00', '10:00', { external_ref: 'event-hub:pid:87' });
  await post(`/bookings/${b.booking_id}/cancel`, BY, 200);
  assert.deepEqual(await notificationsOf(b.booking_id), []);
});

// ---------- สลับห้อง และการจองที่ทับช่วงเวลา ----------

test('90 สลับห้อง: จองเดียวกับชุดจองซ้ำที่เวลาทับกัน สำเร็จทั้งคู่ และไม่ส่ง webhook', async () => {
  const one = await book('10-12', '09:00', '12:00', { room_id: 1 });
  const { data: many } = await post('/recurrence-series', series({
    room_id: 2, frequency: 'DAILY', start_date: day('10-12'), occurrence_count: 2, start_time: '10:00', end_time: '11:00',
  }), 201);
  const body = { ...BY, a: { room_id: 1, booking_id: one.booking_id }, b: { room_id: 2, series_id: many.series_id } };

  const { data } = await post('/bookings/swap', body, 200);
  assert.deepEqual(data.a.map((b) => [b.room_id, b.status]), [[2, 'CONFIRMED']]);
  assert.deepEqual(data.b.map((b) => [b.room_id, b.status]), [[1, 'CONFIRMED'], [1, 'CONFIRMED']]);
  assert.equal((await get(`/recurrence-series/${many.series_id}`)).data.room_id, 1);
  const { data: after } = await get(`/bookings/${one.booking_id}`);
  assert.deepEqual(after.logs.at(-1).changes, { room_id: { old: 1, new: 2 } });
  assert.deepEqual(await notificationsOf(one.booking_id), []);

  // ห้องที่ส่งมาไม่ตรงกับปัจจุบันแล้ว
  assert.equal((await post('/bookings/swap', body, 409)).details.reason, 'room_changed');
});

test('91 สลับห้องที่อีกเวลาไม่ว่าง: ไม่มีอะไรเปลี่ยนเลย', async () => {
  const a = await book('10-15', '09:00', '10:00', { room_id: 1 });
  const b = await book('10-15', '13:00', '14:00', { room_id: 2 });
  await book('10-15', '13:00', '14:00', { room_id: 1 }); // ขวางฝ่าย b
  const body = { ...BY, a: { room_id: 1, booking_id: a.booking_id }, b: { room_id: 2, booking_id: b.booking_id } };
  await post('/bookings/swap', body, 409);
  for (const [x, room] of [[a, 1], [b, 2]]) {
    const { data } = await get(`/bookings/${x.booking_id}`);
    assert.deepEqual([data.room_id, data.status], [room, 'CONFIRMED']);
  }
  await post(`/bookings/${b.booking_id}/cancel`, BY, 200);
  await post('/bookings/swap', body, 404);
  await post('/bookings/swap', { ...body, a: { room_id: 1 } }, 400);
  await post('/bookings/swap', { a: body.a, b: body.b }, 400);
});

test('92 การจองที่ทับช่วงเวลา เห็นชื่อผู้จอง และไม่รวมที่ยกเลิก', async () => {
  const a = await book('10-18', '09:00', '10:00', { room_id: 1 });
  const gone = await book('10-18', '11:00', '12:00', { room_id: 1 });
  await post(`/bookings/${gone.booking_id}/cancel`, BY, 200);
  const url = (from, to) => `/bookings/busy?${new URLSearchParams({ start_at: at('10-18', from), end_at: at('10-18', to), room_id: 1 })}`;
  const { data } = await get(url('09:30', '12:00'));
  assert.deepEqual(data.map((b) => [b.booking_id, b.organizer_email]), [[a.booking_id, EMAIL]]);
  assert.deepEqual((await get(url('10:00', '11:00'))).data, []);
  await get(url('11:00', '10:00'), 400);
});
