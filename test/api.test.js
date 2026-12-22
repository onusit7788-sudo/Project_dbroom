const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { EMAIL, BLACKOUT_BY, start, stop, call, query } = require('./helpers');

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
