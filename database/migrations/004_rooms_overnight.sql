-- จองห้องต่อเนื่องข้ามคืนได้ เช่น 25 ม.ค. 10:00 ถึง 27 ม.ค. 10:00
SET search_path = booking, public;
BEGIN;

-- FALSE = ห้องนี้จองได้เฉพาะในวันเดียวกัน
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS allow_overnight BOOLEAN NOT NULL DEFAULT TRUE;

-- จบในวันเดียวกัน: ต้องอยู่ในเวลาเปิด-ปิดห้อง
-- ข้ามคืน: ใช้ห้องต่อเนื่องตลอดช่วง จึงไม่ตรวจเวลาเปิด-ปิด แต่ห้องต้องให้จองข้ามคืน
CREATE OR REPLACE FUNCTION fn_validate_booking() RETURNS trigger AS $$
DECLARE
    v_room      rooms%ROWTYPE;
    v_start     TIMESTAMP := NEW.start_at AT TIME ZONE 'Asia/Bangkok';
    v_end       TIMESTAMP := NEW.end_at   AT TIME ZONE 'Asia/Bangkok';
BEGIN
    IF NEW.end_at <= NEW.start_at THEN
        RAISE EXCEPTION 'end_at must be later than start_at';
    END IF;

    IF NEW.status NOT IN ('PENDING','CONFIRMED') THEN
        RETURN NEW;
    END IF;

    SELECT * INTO v_room FROM rooms WHERE room_id = NEW.room_id;

    IF NOT v_room.is_active THEN
        RAISE EXCEPTION 'Room % is inactive', NEW.room_id;
    END IF;

    IF NEW.attendee_count > v_room.capacity THEN
        RAISE EXCEPTION 'Attendee count (%) exceeds room capacity (%)', NEW.attendee_count, v_room.capacity;
    END IF;

    IF v_start::date <> v_end::date THEN
        IF NOT v_room.allow_overnight THEN
            RAISE EXCEPTION 'Room % does not allow overnight bookings', NEW.room_id;
        END IF;
    ELSIF v_start::time < v_room.open_time OR v_end::time > v_room.close_time THEN
        RAISE EXCEPTION 'Booking must be within room hours % - %', v_room.open_time, v_room.close_time;
    END IF;

    IF EXISTS (
        SELECT 1 FROM room_blackouts b
        WHERE b.room_id = NEW.room_id
          AND tstzrange(b.start_at, b.end_at, '[)') && tstzrange(NEW.start_at, NEW.end_at, '[)')
    ) THEN
        RAISE EXCEPTION 'Room % is blacked out during the requested time', NEW.room_id;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

COMMIT;
