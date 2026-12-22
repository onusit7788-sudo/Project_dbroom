const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const app = require('./app');

const port = Number(process.env.PORT) || 3000;
app.listen(port, (err) => {
  if (err) {
    console.error(`เปิดพอร์ต ${port} ไม่ได้:`, err.message);
    process.exit(1);
  }
  console.log(`API พร้อมใช้งานที่ http://localhost:${port}/api`);
});
