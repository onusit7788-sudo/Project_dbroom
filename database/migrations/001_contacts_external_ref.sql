SET search_path = booking, public;
BEGIN;

-- ผู้รับผิดชอบห้อง: Event Hub ส่งหนังสือแจ้งใช้ห้องไปที่ contact_email
ALTER TABLE rooms
  ADD COLUMN IF NOT EXISTS contact_name  VARCHAR(150),
  ADD COLUMN IF NOT EXISTS contact_email VARCHAR(150),
  ADD COLUMN IF NOT EXISTS contact_phone VARCHAR(20);

-- อ้างอิงกลับไปยังโครงการของ Event Hub เช่น 'event-hub:pid:1234'
ALTER TABLE bookings          ADD COLUMN IF NOT EXISTS external_ref VARCHAR(100);
ALTER TABLE recurrence_series ADD COLUMN IF NOT EXISTS external_ref VARCHAR(100);

CREATE INDEX IF NOT EXISTS idx_bookings_external_ref
  ON bookings(external_ref) WHERE external_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_series_external_ref
  ON recurrence_series(external_ref) WHERE external_ref IS NOT NULL;

COMMIT;
