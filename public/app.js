const COLUMNS = {
  '/api/rooms': {
    room_id: 'id', room_name: 'ห้อง', building_name: 'อาคาร', floor: 'ชั้น', capacity: 'ความจุ',
    open_time: 'เปิด', close_time: 'ปิด', requires_approval: 'ต้องอนุมัติ', allow_overnight: 'จองข้ามคืนได้', is_active: 'ใช้งานได้',
  },
  '/api/bookings': {
    booking_no: 'เลขที่', title: 'หัวข้อ', room_id: 'id ห้อง', organizer_name: 'ผู้จอง',
    start_at: 'เริ่ม', end_at: 'สิ้นสุด', status: 'สถานะ',
  },
  '/api/buildings': { building_id: 'id', building_code: 'รหัส', building_name: 'อาคาร' },
  '/api/amenities': { amenity_id: 'id', amenity_code: 'รหัส', amenity_name: 'อุปกรณ์' },
};
const $ = (id) => document.getElementById(id);

function display(value) {
  if (value === true) return 'ใช่';
  if (value === false) return 'ไม่';
  return value ?? '-';
}

function buildTable(columns, rows) {
  const table = document.createElement('table');
  const head = table.createTHead().insertRow();
  for (const label of Object.values(columns)) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = label;
    head.append(th);
  }
  const body = table.createTBody();
  for (const row of rows) {
    const tr = body.insertRow();
    // ใช้ textContent เพราะข้อมูลมาจากผู้ใช้ ห้ามแทรกเป็น HTML
    for (const name of Object.keys(columns)) tr.insertCell().textContent = display(row[name]);
  }
  return table;
}

async function load(path) {
  const key = $('key').value.trim();
  $('result').hidden = true;
  $('message').textContent = 'กำลังโหลด…';
  try {
    const res = await fetch(path, { headers: key ? { 'x-api-key': key } : {} });
    const body = await res.json();
    if (res.status === 401) {
      $('message').textContent = key
        ? 'คีย์ไม่ถูกต้อง ให้ตรวจว่าตรงกับ API_KEYS ใน .env ถ้าเพิ่งแก้ .env ต้องเปิด API ใหม่'
        : 'กรุณาใส่ API key ก่อน';
      $('key').focus();
      return;
    }
    if (!res.ok) throw new Error(body.error);
    const total = body.pagination?.total ?? body.data.length;
    $('message').textContent = total > body.data.length
      ? `แสดง ${body.data.length} จาก ${total} รายการ` : `ทั้งหมด ${total} รายการ`;
    $('result').replaceChildren(buildTable(COLUMNS[path], body.data));
    $('result').hidden = false;
  } catch (err) {
    $('message').textContent = err instanceof TypeError
      ? 'ติดต่อ API ไม่ได้ ให้ตรวจว่า npm start ยังเปิดอยู่ และคีย์ไม่มีตัวอักษรไทย' : `โหลดไม่สำเร็จ: ${err.message}`;
  }
}

$('form').addEventListener('submit', (event) => {
  event.preventDefault();
  load(event.submitter?.value || '/api/rooms');
});

fetch('/api/health').then((res) => {
  $('health').textContent = res.ok
    ? 'API และฐานข้อมูลพร้อมใช้งาน' : 'API เปิดอยู่ แต่ฐานข้อมูลไม่พร้อม ดูสาเหตุในหน้าต่างที่รัน npm start';
}, () => { $('health').textContent = 'ติดต่อ API ไม่ได้'; });
