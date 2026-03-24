const express = require('express');
const { pool } = require('../config/db');

const router = express.Router();

// GET /api/boms
router.get('/', async (req, res) => {
  const { deviceModelId } = req.query;
  const params = [];
  const conditions = [];

  if (deviceModelId) {
    params.push(Number(deviceModelId));
    conditions.push(`device_model_id = $${params.length}`);
  }

  const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  try {
    const result = await pool.query(
      `
        SELECT
          id,
          device_model_id AS "deviceModelId",
          name
        FROM mms.boms
        ${whereClause}
        ORDER BY id DESC
      `,
      params,
    );

    res.json({ items: result.rows });
  } catch (err) {
    res.status(500).json({
      error: { code: 'SERVER_ERROR', message: 'BOM listesi alınamadı.' },
    });
  }
});

// POST /api/boms
router.post('/', async (req, res) => {
  const { deviceModelId, name } = req.body || {};

  if (!deviceModelId || !name) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'deviceModelId ve name alanları zorunludur.' },
    });
  }

  try {
    const result = await pool.query(
      `
        INSERT INTO mms.boms (device_model_id, name)
        VALUES ($1, $2)
        RETURNING id, device_model_id AS "deviceModelId", name
      `,
      [deviceModelId, name],
    );

    res.status(201).json(result.rows[0]);
  } catch (err) {
    res.status(500).json({
      error: { code: 'SERVER_ERROR', message: 'BOM oluşturulamadı.' },
    });
  }
});

// GET /api/boms/:id/revisions
router.get('/:id/revisions', async (req, res) => {
  const { id } = req.params;

  try {
    const result = await pool.query(
      `
        SELECT
          br.id,
          br.bom_id AS "bomId",
          br.revision_no AS "revisionNo",
          br.effective_from AS "effectiveFrom",
          br.effective_to AS "effectiveTo",
          br.notes
        FROM mms.bom_revisions br
        WHERE br.bom_id = $1
        ORDER BY br.id DESC
      `,
      [id],
    );

    res.json({ items: result.rows });
  } catch (err) {
    res.status(500).json({
      error: { code: 'SERVER_ERROR', message: 'BOM revizyonları alınamadı.' },
    });
  }
});

// POST /api/boms/:id/revisions
router.post('/:id/revisions', async (req, res) => {
  const { id } = req.params;
  const { revisionNo, effectiveFrom, effectiveTo, notes, items } = req.body || {};

  if (!revisionNo) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'revisionNo alanı zorunludur.' },
    });
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const revResult = await client.query(
      `
        INSERT INTO mms.bom_revisions
          (bom_id, revision_no, effective_from, effective_to, notes)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING id, bom_id AS "bomId", revision_no AS "revisionNo",
                  effective_from AS "effectiveFrom", effective_to AS "effectiveTo", notes
      `,
      [id, revisionNo, effectiveFrom || null, effectiveTo || null, notes || null],
    );

    const revision = revResult.rows[0];

    if (Array.isArray(items) && items.length > 0) {
      const insertValues = [];
      const valueClauses = [];

      items.forEach((item, index) => {
        const baseIndex = index * 5;
        valueClauses.push(
          `($${baseIndex + 1}, $${baseIndex + 2}, $${baseIndex + 3}, $${baseIndex + 4}, $${baseIndex + 5})`,
        );
        insertValues.push(
          revision.id,
          item.partId,
          item.quantity,
          item.positionCode || null,
          Boolean(item.isOptional),
        );
      });

      await client.query(
        `
          INSERT INTO mms.bom_revision_items
            (bom_revision_id, part_id, quantity, position_code, is_optional)
          VALUES ${valueClauses.join(', ')}
        `,
        insertValues,
      );
    }

    await client.query('COMMIT');

    res.status(201).json(revision);
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({
      error: { code: 'SERVER_ERROR', message: 'BOM revizyonu oluşturulamadı.' },
    });
  } finally {
    client.release();
  }
});

module.exports = router;

