const { Router } = require('express');
const { requireRole } = require('../auth');
const { query, withTransaction } = require('../db');
const { HttpError } = require('../errors');
const v = require('../validate');

const router = Router();

const BUILDING_FIELDS = {
  building_code: v.maxText(20),
  building_name: v.maxText(150),
  address: v.text,
  total_floors: v.smallint,
  is_active: v.bool,
};
const BUILDING_NULLABLE = ['address', 'total_floors'];

const AMENITY_PATCH_FIELDS = {
  amenity_name: v.maxText(100),
  description: v.text,
  is_active: v.bool,
};
const AMENITY_FIELDS = { amenity_code: v.code(30), ...AMENITY_PATCH_FIELDS };

router.get('/health', async (req, res) => {
  await query('SELECT 1');
  res.json({ data: { status: 'ok', database: 'ok' } });
});

// ---------- อาคาร ----------

router.get('/buildings', async (req, res) => {
  const { rows } = await query('SELECT * FROM buildings ORDER BY building_code');
  res.json({ data: rows });
});

router.get('/buildings/:id', async (req, res) => {
  const id = v.integer(req.params.id, 'id');
  const { rows } = await query('SELECT * FROM buildings WHERE building_id = $1', [id]);
  if (!rows[0]) throw new HttpError(404, 'ไม่พบอาคาร');
  res.json({ data: rows[0] });
});

router.post('/buildings', requireRole('ADMIN'), async (req, res) => {
  const input = v.read(req.body, BUILDING_FIELDS, ['building_code', 'building_name']);
  const { rows } = await query(
    `INSERT INTO buildings (building_code, building_name, address, total_floors, is_active)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [input.building_code, input.building_name, input.address, input.total_floors, input.is_active ?? true],
  );
  res.status(201).json({ data: rows[0] });
});

router.patch('/buildings/:id', requireRole('ADMIN'), async (req, res) => {
  const id = v.integer(req.params.id, 'id');
  const patch = v.readPatch(req.body, BUILDING_FIELDS, BUILDING_NULLABLE);
  const data = await withTransaction(async (client) => {
    const { rows: [current] } = await client.query(
      'SELECT * FROM buildings WHERE building_id = $1 FOR UPDATE',
      [id],
    );
    if (!current) throw new HttpError(404, 'ไม่พบอาคาร');
    const next = { ...current, ...patch };
    const { rows } = await client.query(
      `UPDATE buildings
       SET building_code = $2, building_name = $3, address = $4, total_floors = $5, is_active = $6
       WHERE building_id = $1 RETURNING *`,
      [id, next.building_code, next.building_name, next.address, next.total_floors, next.is_active],
    );
    return rows[0];
  });
  res.json({ data });
});

// ---------- อุปกรณ์ ----------

router.get('/amenities', async (req, res) => {
  const { rows } = await query('SELECT * FROM amenities ORDER BY amenity_id');
  res.json({ data: rows });
});

router.post('/amenities', requireRole('ADMIN'), async (req, res) => {
  const input = v.read(req.body, AMENITY_FIELDS, ['amenity_code', 'amenity_name']);
  const { rows } = await query(
    `INSERT INTO amenities (amenity_code, amenity_name, description, is_active)
     VALUES ($1, $2, $3, $4) RETURNING *`,
    [input.amenity_code, input.amenity_name, input.description, input.is_active ?? true],
  );
  res.status(201).json({ data: rows[0] });
});

// amenity_code แก้ไม่ได้ เพราะระบบอื่นใช้เป็นรหัสอ้างอิง
router.patch('/amenities/:id', requireRole('ADMIN'), async (req, res) => {
  const id = v.integer(req.params.id, 'id');
  const patch = v.readPatch(req.body, AMENITY_PATCH_FIELDS, ['description']);
  const data = await withTransaction(async (client) => {
    const { rows: [current] } = await client.query(
      'SELECT * FROM amenities WHERE amenity_id = $1 FOR UPDATE',
      [id],
    );
    if (!current) throw new HttpError(404, 'ไม่พบอุปกรณ์');
    const next = { ...current, ...patch };
    const { rows } = await client.query(
      `UPDATE amenities SET amenity_name = $2, description = $3, is_active = $4
       WHERE amenity_id = $1 RETURNING *`,
      [id, next.amenity_name, next.description, next.is_active],
    );
    return rows[0];
  });
  res.json({ data });
});

module.exports = router;
