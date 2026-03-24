const express = require('express');
const { pool } = require('../config/db');
const { requireRoles } = require('../middleware/authorize');

const router = express.Router();

// GET /api/parts/search?q=&deviceModelId=
router.get('/search', async (req, res) => {
  const { q = '', deviceModelId } = req.query;
  const queryText = q.trim();
  const params = [];
  const joins = [];
  const conditions = [];

  if (deviceModelId) {
    params.push(Number(deviceModelId));
    joins.push(
      `LEFT JOIN mms.device_model_parts dmp
         ON dmp.part_id = p.id
        AND dmp.device_model_id = $${params.length}`,
    );
  }

  if (queryText) {
    params.push(`%${queryText}%`);
    conditions.push(`(
      p.code ILIKE $${params.length}
      OR p.name ILIKE $${params.length}
      OR COALESCE(p.stock_code, '') ILIKE $${params.length}
      OR COALESCE(p.manufacturer, '') ILIKE $${params.length}
      OR COALESCE(p.manufacturer_qr, '') ILIKE $${params.length}
      OR COALESCE(p.qr_code_id, '') ILIKE $${params.length}
    )`);
  }

  const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  try {
    const result = await pool.query(
      `
        SELECT
          p.id,
          p.code,
          p.stock_code AS "stockCode",
          p.name,
          p.manufacturer,
          p.opening_quantity AS "openingQuantity",
          p.unit,
          p.default_cost AS "defaultCost",
          p.qr_code_id AS "qrCodeId",
          p.manufacturer_qr AS "manufacturerQr",
          p.barcode_type AS "barcodeType",
          ${deviceModelId ? 'COALESCE(dmp.is_required, FALSE) AS "isRequired",' : ''}
          ${deviceModelId ? 'COALESCE(dmp.is_recommended, FALSE) AS "isRecommended"' : 'FALSE AS "isRecommended"'}
        FROM mms.parts p
        ${joins.join('\n')}
        ${whereClause}
        ORDER BY COALESCE(p.code, p.name) ASC
        LIMIT 100
      `,
      params,
    );

    res.json({ items: result.rows });
  } catch (err) {
    res.status(500).json({
      error: { code: 'SERVER_ERROR', message: 'Parça araması yapılamadı.' },
    });
  }
});

// GET /api/parts
router.get('/', async (req, res) => {
  try {
    const result = await pool.query(
      `
        SELECT
          id,
          code,
          stock_code AS "stockCode",
          name,
          manufacturer,
          opening_quantity AS "openingQuantity",
          unit,
          default_cost AS "defaultCost",
          qr_code_id AS "qrCodeId",
          manufacturer_qr AS "manufacturerQr",
          barcode_type AS "barcodeType"
        FROM mms.parts
        ORDER BY COALESCE(code, name) ASC
      `,
    );

    res.json({ items: result.rows });
  } catch (err) {
    res.status(500).json({
      error: { code: 'SERVER_ERROR', message: 'Parça listesi alınamadı.' },
    });
  }
});

// POST /api/parts/:id/qr/ensure
router.post('/:id/qr/ensure', requireRoles('ADMIN', 'DEPO', 'TEST'), async (req, res) => {
  const { id } = req.params;

  try {
    const fillIfMissing = await pool.query(
      `
        UPDATE mms.parts
        SET qr_code_id = ('P-' || lpad(nextval('mms.part_qr_seq')::text, 8, '0'))
        WHERE id = $1
          AND qr_code_id IS NULL
        RETURNING id, code, name, qr_code_id AS "qrCodeId"
      `,
      [id],
    );

    if (fillIfMissing.rows.length) {
      return res.json(fillIfMissing.rows[0]);
    }

    const result = await pool.query(
      `
        SELECT id, code, name, qr_code_id AS "qrCodeId"
        FROM mms.parts
        WHERE id = $1
      `,
      [id],
    );

    if (!result.rows.length) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Parça bulunamadı.' },
      });
    }

    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({
      error: { code: 'SERVER_ERROR', message: 'Parça QR kimliği hazırlanamadı.' },
    });
  }
});

// POST /api/parts/:id/cost
router.post('/:id/cost', requireRoles('ADMIN', 'ARGE', 'DEPO'), async (req, res) => {
  const { id } = req.params;
  const { unitCost, currency = 'TRY', effectiveFrom, note, changedBy } = req.body || {};

  if (unitCost === undefined || unitCost === null || Number.isNaN(Number(unitCost))) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'unitCost alanı zorunludur.' },
    });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const updatedPart = await client.query(
      `
        UPDATE mms.parts
        SET default_cost = $2,
            updated_at = now()
        WHERE id = $1
        RETURNING id, code, name, default_cost AS "defaultCost"
      `,
      [id, unitCost],
    );

    if (!updatedPart.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Parça bulunamadı.' },
      });
    }

    const historyResult = await client.query(
      `
        INSERT INTO mms.part_cost_history
          (part_id, unit_cost, currency, effective_from, note, changed_by)
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id, part_id AS "partId", unit_cost AS "unitCost", currency,
                  effective_from AS "effectiveFrom", note, changed_by AS "changedBy"
      `,
      [id, unitCost, currency, effectiveFrom || new Date().toISOString(), note || null, changedBy || null],
    );

    await client.query('COMMIT');

    res.status(201).json({
      part: updatedPart.rows[0],
      costHistory: historyResult.rows[0],
    });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({
      error: { code: 'SERVER_ERROR', message: 'Parça maliyeti güncellenemedi.' },
    });
  } finally {
    client.release();
  }
});

// GET /api/parts/:id/cost/history
router.get('/:id/cost/history', async (req, res) => {
  const { id } = req.params;
  try {
    const partResult = await pool.query(
      `
        SELECT id, code, name, default_cost AS "defaultCost"
        FROM mms.parts
        WHERE id = $1
      `,
      [id],
    );

    if (!partResult.rows.length) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Parça bulunamadı.' },
      });
    }

    const historyResult = await pool.query(
      `
        SELECT
          id,
          part_id AS "partId",
          unit_cost AS "unitCost",
          currency,
          effective_from AS "effectiveFrom",
          note,
          changed_by AS "changedBy",
          created_at AS "createdAt"
        FROM mms.part_cost_history
        WHERE part_id = $1
        ORDER BY effective_from ASC, id ASC
      `,
      [id],
    );

    res.json({
      part: partResult.rows[0],
      items: historyResult.rows,
    });
  } catch (err) {
    res.status(500).json({
      error: { code: 'SERVER_ERROR', message: 'Parça maliyet geçmişi alınamadı.' },
    });
  }
});

// POST /api/parts
router.post('/', requireRoles('ADMIN', 'DEPO', 'TEST'), async (req, res) => {
  const {
    code,
    stockCode,
    name,
    manufacturer,
    openingQuantity,
    manufacturerQr,
    unit,
    defaultCost,
    barcodeType,
  } = req.body || {};

  if (!name || !String(name).trim()) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Materyal adı zorunludur.' },
    });
  }

  const safeOpeningQty =
    openingQuantity === undefined || openingQuantity === null || String(openingQuantity).trim() === ''
      ? null
      : Number(openingQuantity);
  const safeDefaultCost =
    defaultCost === undefined || defaultCost === null || String(defaultCost).trim() === ''
      ? null
      : Number(defaultCost);
  const safeManufacturerQr = String(manufacturerQr || '').trim() || null;

  if (safeOpeningQty !== null && Number.isNaN(safeOpeningQty)) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Adet sayısal olmalıdır.' },
    });
  }
  if (safeDefaultCost !== null && Number.isNaN(safeDefaultCost)) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Fiyat sayısal olmalıdır.' },
    });
  }

  const values = [
    String(code || '').trim() || null,
    String(stockCode || '').trim() || null,
    String(name || '').trim(),
    String(manufacturer || '').trim() || null,
    safeOpeningQty,
    unit || 'PCS',
    safeDefaultCost,
    safeManufacturerQr,
    barcodeType || null,
  ];

  try {
    const result = await pool.query(
      `
        INSERT INTO mms.parts
          (code, stock_code, name, manufacturer, opening_quantity, unit, default_cost, manufacturer_qr, barcode_type)
        VALUES (
          COALESCE($1, 'PART-' || lpad(nextval('mms.part_code_seq')::text, 8, '0')),
          $2, $3, $4, $5, $6, $7, $8, $9
        )
        RETURNING
          id,
          code,
          stock_code AS "stockCode",
          name,
          manufacturer,
          opening_quantity AS "openingQuantity",
          unit,
          default_cost AS "defaultCost",
          qr_code_id AS "qrCodeId",
          manufacturer_qr AS "manufacturerQr",
          barcode_type AS "barcodeType"
      `,
      values,
    );

    res.status(201).json(result.rows[0]);
  } catch (err) {
    if (err?.code === '23505') {
      if (String(err.constraint || '').includes('manufacturer_qr')) {
        let details = null;
        if (safeManufacturerQr) {
          try {
            const duplicateResult = await pool.query(
              `
                SELECT
                  id AS "partId",
                  code,
                  name,
                  manufacturer_qr AS "manufacturerQr"
                FROM mms.parts
                WHERE manufacturer_qr = $1
                LIMIT 1
              `,
              [safeManufacturerQr],
            );
            details = duplicateResult.rows[0] || null;
          } catch (lookupErr) {
            details = null;
          }
        }
        const duplicateText = details ? `${details.code || 'Kod yok'} - ${details.name}` : 'başka bir parça';
        return res.status(409).json({
          error: {
            code: 'DUPLICATE_MANUFACTURER_QR',
            message: `Bu üretici QR kodu şu parçayla çakışıyor: ${duplicateText}.`,
            details,
          },
        });
      }
      if (String(err.constraint || '').includes('code')) {
        return res.status(409).json({
          error: { code: 'DUPLICATE_CODE', message: 'Bu parça kodu zaten kullanılıyor.' },
        });
      }
    }
    res.status(500).json({
      error: { code: 'SERVER_ERROR', message: 'Parça oluşturulamadı.' },
    });
  }
});

// DELETE /api/parts/:id
// Sadece device_part_usages (cihazda montajlı parça) engeller.
// part_cost_history, part_lots, device_model_parts, bom_revision_items parça silinirken cascade silinir.
router.delete('/:id', requireRoles('ADMIN', 'DEPO', 'TEST'), async (req, res) => {
  const { id } = req.params;
  const partId = Number(id);
  if (!Number.isInteger(partId) || partId <= 0) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Geçersiz parça kimliği.' },
    });
  }

  const client = await pool.connect();
  try {
    const existsResult = await client.query('SELECT id FROM mms.parts WHERE id = $1', [partId]);
    if (!existsResult.rows.length) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Parça bulunamadı.' },
      });
    }

    const usageCheck = await client.query(
      'SELECT COUNT(*)::int AS cnt FROM mms.device_part_usages WHERE part_id = $1',
      [partId],
    );
    if (Number(usageCheck.rows[0]?.cnt || 0) > 0) {
      return res.status(409).json({
        error: { code: 'PART_IN_USE', message: 'Bu parça bir cihazda montajlı olduğu için silinemez. Önce parçayı cihazdan kaldırın.' },
      });
    }

    await client.query('BEGIN');

    await client.query('DELETE FROM mms.part_revision_notes WHERE part_id = $1', [partId]);
    await client.query('DELETE FROM mms.part_cost_history WHERE part_id = $1', [partId]);
    await client.query('DELETE FROM mms.part_lots WHERE part_id = $1', [partId]);
    await client.query('DELETE FROM mms.device_model_parts WHERE part_id = $1', [partId]);
    await client.query('DELETE FROM mms.bom_revision_items WHERE part_id = $1', [partId]);

    const result = await client.query('DELETE FROM mms.parts WHERE id = $1 RETURNING id', [partId]);

    if (!result.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Parça bulunamadı.' },
      });
    }

    await client.query('COMMIT');
    res.status(204).send();
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({
      error: { code: 'SERVER_ERROR', message: 'Parça silinemedi.' },
    });
  } finally {
    client.release();
  }
});

module.exports = router;

