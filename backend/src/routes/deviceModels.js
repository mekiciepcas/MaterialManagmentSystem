const express = require('express');
const { pool } = require('../config/db');

const router = express.Router();

// GET /api/device-models
router.get('/', async (req, res) => {
  try {
    const result = await pool.query(
      `
        SELECT id, code, name, description
        FROM mms.device_models
        ORDER BY code ASC
      `,
    );
    res.json({ items: result.rows });
  } catch (err) {
    res.status(500).json({ error: { code: 'SERVER_ERROR', message: 'Cihaz modelleri alınamadı.' } });
  }
});

// POST /api/device-models
router.post('/', async (req, res) => {
  const { code, name, description } = req.body || {};

  if (!code || !name) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'code ve name alanları zorunludur.' },
    });
  }

  try {
    const result = await pool.query(
      `
        INSERT INTO mms.device_models (code, name, description)
        VALUES ($1, $2, $3)
        RETURNING id, code, name, description
      `,
      [code, name, description || null],
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: { code: 'SERVER_ERROR', message: 'Cihaz modeli oluşturulamadı.' } });
  }
});

// GET /api/device-models/:id/parts
router.get('/:id/parts', async (req, res) => {
  const { id } = req.params;

  try {
    const result = await pool.query(
      `
        SELECT
          dmp.id,
          dmp.device_model_id AS "deviceModelId",
          dmp.part_id AS "partId",
          dmp.is_required AS "isRequired",
          dmp.is_recommended AS "isRecommended",
          dmp.note,
          p.code AS "partCode",
          p.name AS "partName",
          p.qr_code_id AS "qrCodeId",
          p.default_cost AS "defaultCost"
        FROM mms.device_model_parts dmp
        INNER JOIN mms.parts p
          ON p.id = dmp.part_id
        WHERE dmp.device_model_id = $1
        ORDER BY p.code ASC
      `,
      [id],
    );

    res.json({ items: result.rows });
  } catch (err) {
    res.status(500).json({
      error: { code: 'SERVER_ERROR', message: 'Cihaz parça eşlemeleri alınamadı.' },
    });
  }
});

// POST /api/device-models/:id/parts
router.post('/:id/parts', async (req, res) => {
  const { id } = req.params;
  const { partId, isRequired = false, isRecommended = true, note } = req.body || {};

  if (!partId) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'partId alanı zorunludur.' },
    });
  }

  try {
    const result = await pool.query(
      `
        INSERT INTO mms.device_model_parts
          (device_model_id, part_id, is_required, is_recommended, note)
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (device_model_id, part_id)
        DO UPDATE SET
          is_required = EXCLUDED.is_required,
          is_recommended = EXCLUDED.is_recommended,
          note = EXCLUDED.note
        RETURNING
          id,
          device_model_id AS "deviceModelId",
          part_id AS "partId",
          is_required AS "isRequired",
          is_recommended AS "isRecommended",
          note
      `,
      [id, partId, isRequired, isRecommended, note || null],
    );

    res.status(201).json(result.rows[0]);
  } catch (err) {
    res.status(500).json({
      error: { code: 'SERVER_ERROR', message: 'Cihaz parça eşlemesi kaydedilemedi.' },
    });
  }
});

// DELETE /api/device-models/:id/parts/:partId
router.delete('/:id/parts/:partId', async (req, res) => {
  const { id, partId } = req.params;

  try {
    const result = await pool.query(
      `
        DELETE FROM mms.device_model_parts
        WHERE device_model_id = $1
          AND part_id = $2
        RETURNING id
      `,
      [id, partId],
    );

    if (!result.rows.length) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Eşleme bulunamadı.' },
      });
    }

    res.json({ status: 'ok' });
  } catch (err) {
    res.status(500).json({
      error: { code: 'SERVER_ERROR', message: 'Cihaz parça eşlemesi silinemedi.' },
    });
  }
});

module.exports = router;

