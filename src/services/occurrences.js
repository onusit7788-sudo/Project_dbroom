const { HttpError } = require('../errors');

const MAX_OCCURRENCES = 100;
const WEEKDAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

// คำนวณด้วย Date แบบ UTC ล้วน เป็นวันที่ตามปฏิทิน ไม่เกี่ยวกับเขตเวลา
const toDate = (day) => new Date(`${day}T00:00:00Z`);
const toDay = (date) => date.toISOString().slice(0, 10);
const addDays = (date, days) => new Date(date.getTime() + days * 86400000);
const weekdayIndex = (date) => (date.getUTCDay() + 6) % 7; // จันทร์ = 0

const weekdayOf = (day) => WEEKDAYS[weekdayIndex(toDate(day))];

function* daily(start, interval) {
  for (let n = 0; ; n += interval) yield addDays(start, n);
}

function* weekly(start, interval, weekdays) {
  const monday = addDays(start, -weekdayIndex(start));
  for (let week = 0; ; week += interval) {
    for (const code of weekdays) {
      const date = addDays(monday, week * 7 + WEEKDAYS.indexOf(code));
      if (date >= start) yield date;
    }
  }
}

function* monthly(start, interval) {
  const day = start.getUTCDate();
  for (let n = 0; ; n += interval) {
    const date = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + n, day));
    // เดือนที่ไม่มีวันนั้น (เช่น 31 ก.พ.) Date จะเลื่อนไปเดือนถัดไป จึงข้าม
    if (date.getUTCDate() === day) yield date;
  }
}

// weekdays ต้องเรียงจากจันทร์ไปอาทิตย์
function listOccurrences({ frequency, interval, weekdays, startDate, endDate, count }) {
  const start = toDate(startDate);
  const last = toDate(endDate ?? '9999-12-31');
  const dates = {
    DAILY: () => daily(start, interval),
    WEEKLY: () => weekly(start, interval, weekdays),
    MONTHLY: () => monthly(start, interval),
  }[frequency]();

  const result = [];
  for (const date of dates) {
    if (date > last || result.length === count) break;
    if (result.length === MAX_OCCURRENCES) {
      throw new HttpError(400, `ชุดการจองซ้ำมีได้ไม่เกิน ${MAX_OCCURRENCES} ครั้ง`);
    }
    result.push(toDay(date));
  }
  if (!result.length) throw new HttpError(400, 'รูปแบบการจองซ้ำนี้ไม่มีวันที่ตรงเงื่อนไข');
  return result;
}

module.exports = { WEEKDAYS, weekdayOf, listOccurrences };
