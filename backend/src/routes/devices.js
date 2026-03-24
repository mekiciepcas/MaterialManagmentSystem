const express = require('express');
const { pool } = require('../config/db');
const { requireRoles } = require('../middleware/authorize');

const router = express.Router();

// GET /api/devices
router.get('/', async (req, res) => {
  const { projectId, deviceModelId } = req.query;

  const conditions = [];
  const params = [];

  if (projectId) {
    params.push(Number(projectId));
    conditions.push(`project_id = $${params.length}`);
  }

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
          project_id AS "projectId",
          device_model_id AS "deviceModelId",
          serial_no AS "serialNo",
          qr_code_id AS "qrCodeId",
          bom_revision_id AS "bomRevisionId",
          completed_at AS "completedAt",
          shipment_date AS "shipmentDate",
          is_completed_by_test AS "isCompletedByTest"
        FROM mms.device_instances
        ${whereClause}
        ORDER BY id DESC
      `,
      params,
    );

    res.json({ items: result.rows });
  } catch (err) {
    res.status(500).json({ error: { code: 'SERVER_ERROR', message: 'Cihaz listesi alınamadı.' } });
  }
});

// POST /api/devices
router.post('/', requireRoles('ARGE', 'ADMIN'), async (req, res) => {
  const { projectId, deviceModelId, serialNo, bomRevisionId } = req.body || {};

  if (!projectId || !deviceModelId) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'projectId ve deviceModelId alanları zorunludur.' },
    });
  }

  try {
    const result = await pool.query(
      `
        INSERT INTO mms.device_instances
          (project_id, device_model_id, serial_no, bom_revision_id)
        VALUES ($1, $2, $3, $4)
        RETURNING
          id,
          project_id AS "projectId",
          device_model_id AS "deviceModelId",
          serial_no AS "serialNo",
          qr_code_id AS "qrCodeId",
          bom_revision_id AS "bomRevisionId",
          completed_at AS "completedAt",
          shipment_date AS "shipmentDate"
      `,
      [projectId, deviceModelId, serialNo || null, bomRevisionId || null],
    );

    res.status(201).json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: { code: 'SERVER_ERROR', message: 'Cihaz oluşturulamadı.' } });
  }
});

// PATCH /api/devices/:id/complete - TEST rolü cihaz tamamlandı işaretleyebilir
router.patch('/:id/complete', requireRoles('TEST', 'ADMIN'), async (req, res) => {
  const { id } = req.params;
  const { isCompletedByTest } = req.body || {};
  if (typeof isCompletedByTest !== 'boolean') {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'isCompletedByTest boolean olmalıdır.' },
    });
  }
  try {
    const result = await pool.query(
      `
        UPDATE mms.device_instances
        SET is_completed_by_test = $1, updated_at = now()
        WHERE id = $2
        RETURNING id, is_completed_by_test AS "isCompletedByTest"
      `,
      [isCompletedByTest, id],
    );
    if (!result.rows.length) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Ürün/Cihaz bulunamadı.' } });
    }
    return res.json(result.rows[0]);
  } catch (err) {
    return res.status(500).json({ error: { code: 'SERVER_ERROR', message: 'Cihaz tamamlama durumu güncellenemedi.' } });
  }
});

// PATCH /api/devices/:id
router.patch('/:id', requireRoles('ARGE', 'ADMIN'), async (req, res) => {
  const { id } = req.params;
  const { deviceModelId, serialNo, bomRevisionId } = req.body || {};
  const fields = [];
  const values = [];

  if (deviceModelId !== undefined) {
    if (!deviceModelId || Number.isNaN(Number(deviceModelId))) {
      return res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'deviceModelId geçerli bir sayı olmalıdır.' },
      });
    }
    fields.push(`device_model_id = $${values.length + 1}`);
    values.push(Number(deviceModelId));
  }
  if (serialNo !== undefined) {
    fields.push(`serial_no = $${values.length + 1}`);
    values.push(serialNo ? String(serialNo).trim() : null);
  }
  if (bomRevisionId !== undefined) {
    fields.push(`bom_revision_id = $${values.length + 1}`);
    values.push(bomRevisionId ? Number(bomRevisionId) : null);
  }
  if (req.body?.isCompletedByTest !== undefined) {
    fields.push(`is_completed_by_test = $${values.length + 1}`);
    values.push(Boolean(req.body.isCompletedByTest));
  }

  if (!fields.length) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Güncellenecek en az bir alan gönderin.' },
    });
  }

  values.push(id);
  try {
    const result = await pool.query(
      `
        UPDATE mms.device_instances
        SET ${fields.join(', ')}
        WHERE id = $${values.length}
        RETURNING
          id,
          project_id AS "projectId",
          device_model_id AS "deviceModelId",
          serial_no AS "serialNo",
          qr_code_id AS "qrCodeId",
          bom_revision_id AS "bomRevisionId",
          completed_at AS "completedAt",
          shipment_date AS "shipmentDate",
          is_completed_by_test AS "isCompletedByTest"
      `,
      values,
    );
    if (!result.rows.length) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Ürün/Cihaz bulunamadı.' } });
    }
    return res.json(result.rows[0]);
  } catch (err) {
    return res.status(500).json({ error: { code: 'SERVER_ERROR', message: 'Ürün/Cihaz güncellenemedi.' } });
  }
});

// DELETE /api/devices/:id
router.delete('/:id', requireRoles('ARGE', 'ADMIN'), async (req, res) => {
  const { id } = req.params;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`DELETE FROM mms.part_revision_notes WHERE device_instance_id = $1`, [id]);
    await client.query(`DELETE FROM mms.device_part_usages WHERE device_instance_id = $1`, [id]);
    await client.query(`DELETE FROM mms.scan_events WHERE entity_type = 'DEVICE' AND entity_id = $1`, [id]);
    const deleted = await client.query(`DELETE FROM mms.device_instances WHERE id = $1 RETURNING id`, [id]);
    if (!deleted.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Ürün/Cihaz bulunamadı.' } });
    }
    await client.query('COMMIT');
    return res.json({ status: 'ok', deletedId: Number(id) });
  } catch (err) {
    await client.query('ROLLBACK');
    return res.status(500).json({ error: { code: 'SERVER_ERROR', message: 'Ürün/Cihaz silinemedi.' } });
  } finally {
    client.release();
  }
});

module.exports = router;

