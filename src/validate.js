const { HttpError } = require('./errors');

const INT_MAX = 2147483647;
const SMALLINT_MAX = 32767;

const isMissing = (value) => value === undefined || value === null || value === '';

function invalid(field, expected) {
  return new HttpError(400, `ค่า ${field} ไม่ถูกต้อง: ${expected}`, { field });
}

// ---- ตัวแปลงค่า: รับ (ค่า, ชื่อฟิลด์) คืนค่าที่ตรวจแล้ว หรือโยน 400 ----

function integer(value, field, max = INT_MAX) {
  const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isInteger(number) || number < 1 || number > max) {
    throw invalid(field, `ต้องเป็นจำนวนเต็มตั้งแต่ 1 ถึง ${max}`);
  }
  return number;
}

const smallint = (value, field) => integer(value, field, SMALLINT_MAX);
const bigint = (value, field) => integer(value, field, Number.MAX_SAFE_INTEGER);

function text(value, field) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) {
    throw invalid(field, 'ต้องเป็นข้อความที่ไม่ว่าง');
  }
  return value.trim();
}

function email(value, field) {
  const result = text(value, field);
  if (!/^[^\s@]+@[^\s@]+$/.test(result)) throw invalid(field, 'ต้องเป็นอีเมล');
  return result;
}

function oneOf(...allowed) {
  return (value, field) => {
    if (!allowed.includes(value)) throw invalid(field, `ต้องเป็น ${allowed.join(', ')}`);
    return value;
  };
}

const boolean = (value, field) => oneOf('true', 'false')(value, field) === 'true';

function date(value, field) {
  const ok = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
  const parsed = ok ? new Date(`${value}T00:00:00Z`) : null;
  // เทียบกลับเพื่อจับวันที่ไม่มีจริง เช่น 2027-02-30
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw invalid(field, 'ต้องเป็นวันที่รูปแบบ YYYY-MM-DD');
  }
  return value;
}

function time(value, field) {
  if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(value)) {
    throw invalid(field, 'ต้องเป็นเวลารูปแบบ HH:MM');
  }
  return value.length === 5 ? `${value}:00` : value;
}

const TIMESTAMP =
  /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(:\d{2}(?:\.\d{1,6})?)?(?:(Z)|([+-]\d{2}):?(\d{2})?)?$/;

// คืนข้อความ ISO ที่มี offset เสมอ ถ้าไม่ระบุ offset ถือเป็นเวลาไทย
function timestamp(value, field) {
  const match = typeof value === 'string' ? TIMESTAMP.exec(value) : null;
  if (match) {
    const [, day, hourMinute, seconds = ':00', zulu, offsetHour = '+07', offsetMinute = '00'] = match;
    const iso = `${date(day, field)}T${hourMinute}${seconds}${zulu || `${offsetHour}:${offsetMinute}`}`;
    if (!Number.isNaN(Date.parse(iso))) return iso;
  }
  throw invalid(field, 'ต้องเป็นวันเวลารูปแบบ YYYY-MM-DDTHH:MM (ระบุ +07:00 ต่อท้ายได้)');
}

// ---- ตัวช่วยอ่านทั้งชุด ----

// spec: { ชื่อฟิลด์: ตัวแปลง } ฟิลด์ใน required ต้องมีค่า ที่เหลือไม่ส่งได้ (คืน null)
function read(source, spec, required = []) {
  const input = source ?? {};
  const missing = required.filter((field) => isMissing(input[field]));
  if (missing.length) throw new HttpError(400, 'ข้อมูลไม่ครบ', { missing });

  const result = {};
  for (const [field, parse] of Object.entries(spec)) {
    result[field] = isMissing(input[field]) ? null : parse(input[field], field);
  }
  return result;
}

function assertTimeOrder(startAt, endAt) {
  if (Date.parse(endAt) <= Date.parse(startAt)) {
    throw new HttpError(400, 'เวลาสิ้นสุดต้องอยู่หลังเวลาเริ่ม');
  }
}

function assertDateRange({ from, to }) {
  if (from && to && from > to) throw new HttpError(400, 'from ต้องไม่อยู่หลัง to');
}

function assertNotPast(startAt) {
  if (Date.parse(startAt) < Date.now()) {
    throw new HttpError(400, 'จองเวลาที่ผ่านไปแล้วไม่ได้', { start_at: startAt });
  }
}

module.exports = {
  integer, smallint, bigint, text, email, oneOf, boolean, date, time, timestamp,
  read, assertTimeOrder, assertDateRange, assertNotPast,
};
