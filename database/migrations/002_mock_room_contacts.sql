SET search_path = booking, public;
BEGIN;

-- ผู้รับผิดชอบจำลองของห้องตัวอย่าง ใช้โดเมน .test เพื่อไม่ส่งไปหาคนจริง
-- เทียบทั้ง room_id และ room_code เพื่อไม่ให้โดนห้องจริง และใส่เฉพาะแถวที่ยังไม่มีอีเมล
-- ห้อง 8 (ปิดใช้งาน) เว้นว่างไว้ทดสอบกรณีไม่มีอีเมล
UPDATE rooms r
SET contact_name  = COALESCE(r.contact_name, m.contact_name),
    contact_email = m.contact_email,
    contact_phone = COALESCE(r.contact_phone, m.contact_phone)
FROM (VALUES
  (1, 'A-0301', 'ผู้ดูแลห้อง A-0301', 'room-a-0301@example.test', '043-000-301'),
  (2, 'A-0302', 'ผู้ดูแลห้อง A-0302', 'room-a-0302@example.test', '043-000-302'),
  (3, 'A-0801', 'ผู้ดูแลห้อง A-0801', 'room-a-0801@example.test', '043-000-801'),
  (4, 'B-0101', 'ผู้ดูแลห้อง B-0101', 'room-b-0101@example.test', '043-000-101'),
  (5, 'B-0201', 'ผู้ดูแลห้อง B-0201', 'room-b-0201@example.test', '043-000-201'),
  (6, 'B-0401', 'ผู้ดูแลห้อง B-0401', 'room-b-0401@example.test', '043-000-401'),
  (7, 'C-0201', 'ผู้ดูแลห้อง C-0201', 'room-c-0201@example.test', '043-000-221')
) AS m(room_id, room_code, contact_name, contact_email, contact_phone)
WHERE r.room_id = m.room_id AND r.room_code = m.room_code AND r.contact_email IS NULL;

COMMIT;
