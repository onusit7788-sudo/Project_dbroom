# วิธีนำ Project_dbroom ไปใช้

ระบบหลังบ้านสำหรับจองห้องประชุม ทำตามหัวข้อ 1–3 ตามลำดับ คำสั่งทั้งหมดใช้ใน PowerShell รันทีละบรรทัด

## 1. โปรแกรมที่ต้องมี

- [Git](https://git-scm.com/downloads)
- [Node.js](https://nodejs.org) 18 ขึ้นไป
- [PostgreSQL](https://www.postgresql.org/download/) 14 ขึ้นไป **จำรหัสผ่านที่ตั้งตอนติดตั้งไว้**

## 2. ติดตั้ง (ทำครั้งเดียว)

```powershell
git clone https://github.com/onusit7788-sudo/Project_dbroom.git
cd Project_dbroom
npm install
npm run setup
```

ตอน `setup` ถามรหัสผ่าน ให้ใส่รหัส PostgreSQL ของเครื่องตัวเอง (พิมพ์แล้วจะไม่แสดงบนจอ) แล้วกด Enter ระบบจะสร้างไฟล์ `.env`, API key และฐานข้อมูลพร้อมข้อมูลตัวอย่างให้

## 3. เปิดใช้งาน

```powershell
npm start
```

เปิดหน้าต่างนี้ค้างไว้ แล้วเข้า <http://localhost:3001> ใส่ API key และกด **ดูห้องประชุม** ถ้าเห็นรายการห้องแปลว่าใช้งานได้ กด `Ctrl+C` เมื่อต้องการหยุด

**API key อยู่ที่ไหน:** ค่าหลัง `API_KEYS=` ในไฟล์ `.env` ของเครื่องตัวเอง ไม่ต้องขอจากคนอื่น

ครั้งต่อไปเข้าโฟลเดอร์ `Project_dbroom` แล้วใช้แค่ `npm start`

## 4. ทดลองจองห้อง

เปิด PowerShell อีกหน้าต่าง เข้าโฟลเดอร์ `Project_dbroom` แล้วอ่านคีย์จาก `.env` ก่อน

```powershell
$key = ((Get-Content .env | Select-String '^API_KEYS=').Line -replace '^API_KEYS=','').Split(',')[0].Trim()
$headers = @{ 'x-api-key' = $key }
```

จองห้อง 1 (เปลี่ยนวันเวลาได้ แต่ต้องเป็นอนาคตและอยู่ในเวลาเปิดห้อง)

```powershell
$json = '{"room_id":1,"organizer_name":"สมชาย ใจดี","organizer_email":"somchai@example.com","title":"ประชุมทีม","start_at":"2027-03-01T09:00","end_at":"2027-03-01T10:00","attendee_count":5}'
$booking = (Invoke-RestMethod http://localhost:3001/api/bookings -Method Post -Headers $headers -ContentType 'application/json' -Body ([Text.Encoding]::UTF8.GetBytes($json))).data
$booking
```

ถ้าได้ `status : CONFIRMED` แปลว่าจองสำเร็จ รันซ้ำจะได้ error 409 เพราะห้องไม่ว่างแล้ว

ยกเลิกการจองเมื่อกี้

```powershell
$json = '{"performed_by":"สมชาย ใจดี"}'
(Invoke-RestMethod "http://localhost:3001/api/bookings/$($booking.booking_id)/cancel" -Method Post -Headers $headers -ContentType 'application/json' -Body ([Text.Encoding]::UTF8.GetBytes($json))).data
```

คำสั่งอื่นทั้งหมดอยู่ใน [README.md](README.md) หัวข้อ 5 หรือใช้ Postman ตามหัวข้อ 3

## 5. อัปเดตเป็นโค้ดล่าสุด

กด `Ctrl+C` หยุด API ก่อน แล้วรัน

```powershell
git pull
npm install
npm run db:migrate
npm start
```

## 6. ถ้าติดปัญหา

| อาการ | วิธีแก้ |
|---|---|
| `Could not read package.json` | อยู่ผิดโฟลเดอร์ ให้ `cd` เข้า `Project_dbroom` ก่อน |
| `Missing script: "dev"` | โปรเจกต์นี้ใช้ `npm start` |
| `PostgreSQL ไม่ยอมรับผู้ใช้` | รหัสผ่านผิด รัน `npm run setup` แล้วใส่ใหม่ |
| `ติดต่อ PostgreSQL ... ไม่ได้` | เปิดบริการ PostgreSQL ใน Windows Services ก่อน |
| `ไม่มีตาราง ...` | ถ้าเพิ่งติดตั้งให้รัน `npm run setup` แต่ถ้าเคยมีข้อมูลอยู่ ให้ดูใน pgAdmin ก่อนว่าตารางอยู่ใน schema `booking` ไม่ใช่ `public` |
| `คีย์ไม่ถูกต้อง` | ก๊อปเฉพาะค่าหลัง `API_KEYS=` ถ้าเพิ่งแก้ `.env` ต้องเปิด API ใหม่ |
| `เปิดพอร์ต 3001 ไม่ได้` | มี API เปิดค้างอยู่อีกหน้าต่าง ให้ปิดตัวเดิมก่อน |

ห้ามส่งไฟล์ `.env` ให้คนอื่นหรือนำขึ้น git เพราะมีรหัสผ่านและคีย์อยู่
