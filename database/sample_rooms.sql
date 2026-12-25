-- ห้องตัวอย่างเพิ่ม 12 ห้อง (15-500 คน) สำหรับทดลองจอง ชื่อและความจุเป็นข้อมูลสมมติ
-- รันด้วย npm run db:sample-rooms · รันซ้ำได้ ห้องที่มี room_code นี้อยู่แล้วจะไม่ถูกแก้
SET search_path = booking, public;
BEGIN;

WITH sample (building_code, room_code, room_name, floor, capacity, room_type, description, requires_approval, amenities) AS (
  VALUES
    ('BLD-A', 'A-0101', 'ห้องจัดเลี้ยงและสัมมนา', 1, 200, 'AUDITORIUM', 'ใช้ได้ทั้งงานสัมมนาและจัดเลี้ยง', FALSE, '{PROJECTOR,MIC_SYSTEM,SOUND_SYSTEM,ACCESSIBLE}'::text[]),
    ('BLD-A', 'A-0201', 'ห้องประชุมใหญ่ อาคาร A', 2, 120, 'TRAINING', 'ห้องประชุมใหญ่ จัดที่นั่งแบบห้องเรียน', FALSE, '{PROJECTOR,WHITEBOARD,MIC_SYSTEM}'),
    ('BLD-A', 'A-0202', 'ห้องประชุมใหญ่ 2 อาคาร A', 2, 130, 'TRAINING', 'ห้องประชุมใหญ่ จัดที่นั่งแบบโรงละคร', FALSE, '{PROJECTOR,WHITEBOARD,MIC_SYSTEM,SOUND_SYSTEM}'),
    ('BLD-A', 'A-0401', 'ห้องประชุมท่าจีน', 4, 25, 'MEETING', 'ห้องประชุมขนาดกลาง มีชุดประชุมทางไกล', FALSE, '{PROJECTOR,VIDEO_CONF,WHITEBOARD}'),
    ('BLD-B', 'B-0102', 'โถงกิจกรรม', 1, 300, 'AUDITORIUM', 'โถงกว้างชั้นล่าง เหมาะกับนิทรรศการและกิจกรรมใหญ่', FALSE, '{PROJECTOR,MIC_SYSTEM,SOUND_SYSTEM,ACCESSIBLE}'),
    ('BLD-B', 'B-0202', 'ห้องอบรม 3', 2, 50, 'TRAINING', 'ห้องอบรม จัดที่นั่งแบบห้องเรียน', FALSE, '{PROJECTOR,WHITEBOARD,MIC_SYSTEM}'),
    ('BLD-B', 'B-0301', 'ห้องสัมมนา 1', 3, 80, 'TRAINING', 'ห้องสัมมนา จัดที่นั่งแบบห้องเรียน', FALSE, '{PROJECTOR,WHITEBOARD,MIC_SYSTEM,SOUND_SYSTEM}'),
    ('BLD-B', 'B-0302', 'ห้องสัมมนา 2', 3, 100, 'TRAINING', 'ห้องสัมมนา จัดที่นั่งแบบห้องเรียน', FALSE, '{PROJECTOR,WHITEBOARD,MIC_SYSTEM,SOUND_SYSTEM}'),
    ('BLD-C', 'C-0101', 'ห้องอเนกประสงค์', 1, 110, 'TRAINING', 'พื้นโล่ง ปรับการจัดที่นั่งได้', FALSE, '{PROJECTOR,MIC_SYSTEM,SOUND_SYSTEM,ACCESSIBLE}'),
    ('BLD-C', 'C-0102', 'หอประชุม Innovation', 1, 500, 'AUDITORIUM', 'หอประชุมขนาดใหญ่ มีเวทีและระบบเสียง', TRUE, '{PROJECTOR,MIC_SYSTEM,SOUND_SYSTEM,ACCESSIBLE}'),
    ('BLD-C', 'C-0301', 'ห้องประชุมกลุ่มย่อย', 3, 15, 'MEETING', 'ห้องประชุมกลุ่มเล็ก จัดโต๊ะรูปตัวยู', FALSE, '{TV_SCREEN,WHITEBOARD}'),
    ('BLD-C', 'C-0401', 'ห้องเวิร์กชอป', 4, 60, 'TRAINING', 'โต๊ะเคลื่อนย้ายได้ เหมาะกับกิจกรรมกลุ่ม', FALSE, '{PROJECTOR,TV_SCREEN,WHITEBOARD,MIC_SYSTEM}')
), added AS (
  INSERT INTO rooms (building_id, room_code, room_name, floor, capacity, room_type, description, requires_approval, open_time, close_time)
  SELECT b.building_id, s.room_code, s.room_name, s.floor, s.capacity, s.room_type, s.description, s.requires_approval, '08:00', '21:00'
  FROM sample s JOIN buildings b USING (building_code)
  ON CONFLICT (room_code) DO NOTHING
  RETURNING room_id, room_code
)
INSERT INTO room_amenities (room_id, amenity_id, quantity)
SELECT added.room_id, a.amenity_id, 1
FROM added JOIN sample s USING (room_code) JOIN amenities a ON a.amenity_code = ANY (s.amenities);

COMMIT;
