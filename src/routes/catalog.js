const { Router } = require('express');
const { query } = require('../db');
const { HttpError } = require('../errors');
const v = require('../validate');

const router = Router();

router.get('/health', async (req, res) => {
  await query('SELECT 1');
  res.json({ data: { status: 'ok', database: 'ok' } });
});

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

router.get('/amenities', async (req, res) => {
  const { rows } = await query('SELECT * FROM amenities ORDER BY amenity_id');
  res.json({ data: rows });
});

module.exports = router;
