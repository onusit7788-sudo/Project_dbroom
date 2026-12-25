class HttpError extends Error {
  constructor(status, message, details = null) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

// trigger ใช้รหัส P0001 กับทุกกฎ จึงต้องแยกจากข้อความใน fn_validate_booking
const TRIGGER_RULES = [
  [/is inactive/, 409, 'ห้องนี้ปิดใช้งาน'],
  [/is blacked out/, 409, 'ห้องปิดในช่วงเวลาที่เลือก'],
  [/exceeds room capacity/, 400, 'จำนวนผู้เข้าร่วมเกินความจุของห้อง'],
  [/within room hours/, 400, 'ต้องจองในเวลาเปิด-ปิดห้อง'],
  [/does not allow overnight/, 400, 'ห้องนี้ไม่ให้จองข้ามคืน'],
  [/end_at must be later/, 400, 'เวลาสิ้นสุดต้องอยู่หลังเวลาเริ่ม'],
];

const PG_ERRORS = {
  '23P01': [409, 'ห้องถูกจองในช่วงเวลานี้แล้ว'],
  23503: [400, 'ไม่พบข้อมูลที่อ้างอิง เช่น ห้อง'],
  23505: [409, 'ข้อมูลซ้ำกับที่มีอยู่'],
  23514: [400, 'ค่าไม่เป็นไปตามเงื่อนไข'],
  23502: [400, 'ข้อมูลที่จำเป็นเป็นค่าว่าง'],
  22001: [400, 'ข้อความยาวเกินกำหนด'],
  22003: [400, 'ตัวเลขเกินช่วงที่รองรับ'],
  22007: [400, 'รูปแบบวันที่หรือเวลาไม่ถูกต้อง'],
  22008: [400, 'วันที่หรือเวลาเกินช่วงที่รองรับ'],
  '22P02': [400, 'รูปแบบข้อมูลไม่ถูกต้อง'],
  '40P01': [409, 'มีคำขอชนกัน กรุณาลองใหม่'],
  40001: [409, 'มีคำขอชนกัน กรุณาลองใหม่'],
};

function toHttpError(err) {
  if (err instanceof HttpError) return err;

  if (err.code === 'P0001') {
    const rule = TRIGGER_RULES.find(([pattern]) => pattern.test(err.message));
    const [, status, message] = rule || [null, 400, 'ข้อมูลไม่ผ่านกฎการจอง'];
    return new HttpError(status, message, { code: err.code, reason: err.message });
  }

  if (Object.hasOwn(PG_ERRORS, err.code ?? '')) {
    const [status, message] = PG_ERRORS[err.code];
    return new HttpError(status, message, {
      code: err.code,
      constraint: err.constraint,
      column: err.column,
    });
  }

  // ฐานข้อมูลหยุดทำงานหรือตัดการเชื่อมต่อระหว่างคำสั่ง
  if (/^(08|57P)/.test(err.code ?? '') || err.code === 'ECONNRESET') {
    return new HttpError(503, 'ฐานข้อมูลไม่พร้อมใช้งาน');
  }

  // error จาก Express เช่น JSON ผิดรูปแบบ หรือ body ใหญ่เกินไป
  if (err.type === 'entity.parse.failed') return new HttpError(400, 'JSON ไม่ถูกต้อง');
  if (err.status >= 400 && err.status < 500) return new HttpError(err.status, 'คำขอไม่ถูกต้อง');

  return new HttpError(500, 'เกิดข้อผิดพลาดภายในระบบ');
}

module.exports = { HttpError, toHttpError };
