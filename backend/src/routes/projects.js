const express = require('express');
const { pool } = require('../config/db');
const { requireRoles } = require('../middleware/authorize');

const router = express.Router();

const signedQuantityExpr = `
  CASE
    WHEN dpu.operation_type = 'MOUNT' THEN dpu.quantity
    WHEN dpu.operation_type = 'UNMOUNT' THEN -dpu.quantity
    ELSE 0
  END
`;

const signedLineCostExpr = `
  (${signedQuantityExpr}) * COALESCE(dpu.unit_cost_snapshot, part.default_cost, 0)
`;

// GET /api/projects
router.get('/', async (req, res) => {
  const { status, crmOfferId, code, q, riskLevel, minProfit, maxProfit, page = 1, pageSize = 20 } = req.query;
  const limit = Math.min(Number(pageSize) || 20, 100);
  const offset = ((Number(page) || 1) - 1) * limit;
  const conditions = [];
  const params = [];

  if (status) {
    params.push(status);
    conditions.push(`proj.status = $${params.length}`);
  }
  if (crmOfferId) {
    params.push(Number(crmOfferId));
    conditions.push(`proj.crm_offer_id = $${params.length}`);
  }
  if (code) {
    params.push(`%${code}%`);
    conditions.push(`proj.code ILIKE $${params.length}`);
  }
  if (q) {
    params.push(`%${q}%`);
    conditions.push(`(proj.code ILIKE $${params.length} OR proj.name ILIKE $${params.length})`);
  }
  if (riskLevel) {
    params.push(String(riskLevel).toUpperCase());
    conditions.push(`proj.risk_level = $${params.length}`);
  }
  if (minProfit !== undefined && minProfit !== '') {
    params.push(Number(minProfit));
    conditions.push(`(COALESCE(proj.sales_price, 0) - COALESCE(costs.total_cost, 0)) >= $${params.length}`);
  }
  if (maxProfit !== undefined && maxProfit !== '') {
    params.push(Number(maxProfit));
    conditions.push(`(COALESCE(proj.sales_price, 0) - COALESCE(costs.total_cost, 0)) <= $${params.length}`);
  }

  const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  try {
    const listQuery = `
      SELECT
        proj.id,
        proj.code,
        proj.name,
        proj.crm_offer_id AS "crmOfferId",
        proj.customer_id AS "customerId",
        proj.status,
        proj.start_date AS "startDate",
        proj.end_date AS "endDate",
        proj.sales_price AS "salesPrice",
        proj.risk_level AS "riskLevel",
        proj.is_documented_by_arge AS "isDocumentedByArge",
        COALESCE(costs.total_cost, 0)::numeric(18,2) AS "totalCost",
        (COALESCE(proj.sales_price, 0) - COALESCE(costs.total_cost, 0))::numeric(18,2) AS "profit",
        CASE
          WHEN COALESCE(proj.sales_price, 0) <= 0 THEN NULL
          ELSE (((COALESCE(proj.sales_price, 0) - COALESCE(costs.total_cost, 0)) / proj.sales_price) * 100)::numeric(8,2)
        END AS "profitMargin",
        COALESCE(missing_cost.has_missing, false) AS "hasMissingCost"
      FROM mms.projects proj
      LEFT JOIN (
        SELECT
          di.project_id,
          COALESCE(SUM(
            (${signedQuantityExpr}) * COALESCE(dpu.unit_cost_snapshot, part.default_cost, 0)
          ), 0) AS total_cost
        FROM mms.device_part_usages dpu
        INNER JOIN mms.device_instances di
          ON di.id = dpu.device_instance_id
        INNER JOIN mms.parts part
          ON part.id = dpu.part_id
        GROUP BY di.project_id
      ) costs
        ON costs.project_id = proj.id
      LEFT JOIN (
        SELECT di.project_id, true AS has_missing
        FROM mms.device_part_usages dpu
        INNER JOIN mms.device_instances di ON di.id = dpu.device_instance_id
        INNER JOIN mms.parts part ON part.id = dpu.part_id
        WHERE di.project_id IS NOT NULL
          AND (${signedQuantityExpr}) > 0
          AND COALESCE(dpu.unit_cost_snapshot, part.default_cost, 0) = 0
        GROUP BY di.project_id
      ) missing_cost ON missing_cost.project_id = proj.id
      ${whereClause}
      ORDER BY proj.code DESC NULLS LAST, proj.id DESC
      LIMIT ${limit} OFFSET ${offset}
    `;

    const countQuery = `
      SELECT COUNT(*)::int AS total
      FROM mms.projects proj
      ${whereClause}
    `;

    const [listResult, countResult] = await Promise.all([
      pool.query(listQuery, params),
      pool.query(countQuery, params),
    ]);

    res.json({
      items: listResult.rows,
      page: Number(page) || 1,
      pageSize: limit,
      total: countResult.rows[0]?.total || 0,
    });
  } catch (err) {
    res.status(500).json({ error: { code: 'SERVER_ERROR', message: 'Proje listesi alınamadı.' } });
  }
});

// GET /api/projects/summary/costs
router.get('/summary/costs', async (req, res) => {
  try {
    const result = await pool.query(
      `
        SELECT
          proj.id AS "projectId",
          proj.code AS "projectCode",
          proj.name AS "projectName",
          proj.sales_price AS "salesPrice",
          proj.risk_level AS "riskLevel",
          COALESCE(SUM(${signedLineCostExpr}), 0)::numeric(18,2) AS "projectTotalCost",
          (COALESCE(proj.sales_price, 0) - COALESCE(SUM(${signedLineCostExpr}), 0))::numeric(18,2) AS "profit",
          CASE
            WHEN COALESCE(proj.sales_price, 0) <= 0 THEN NULL
            ELSE (((COALESCE(proj.sales_price, 0) - COALESCE(SUM(${signedLineCostExpr}), 0)) / proj.sales_price) * 100)::numeric(8,2)
          END AS "profitMargin"
        FROM mms.projects proj
        LEFT JOIN mms.device_instances di
          ON di.project_id = proj.id
        LEFT JOIN mms.device_part_usages dpu
          ON dpu.device_instance_id = di.id
        LEFT JOIN mms.parts part
          ON part.id = dpu.part_id
        GROUP BY proj.id, proj.code, proj.name, proj.sales_price, proj.risk_level
        ORDER BY proj.code DESC NULLS LAST, proj.id DESC
      `,
    );

    res.json({ items: result.rows });
  } catch (err) {
    res.status(500).json({ error: { code: 'SERVER_ERROR', message: 'Proje maliyet özeti alınamadı.' } });
  }
});

// GET /api/projects/summary/yearly?year=2026
router.get('/summary/yearly', async (req, res) => {
  const year = Number(req.query.year);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'year geçerli bir yıl olmalıdır (örn: 2026).' },
    });
  }

  try {
    const result = await pool.query(
      `
        SELECT
          proj.id AS "projectId",
          proj.code AS "projectCode",
          proj.name AS "projectName",
          proj.sales_price AS "salesPrice",
          proj.risk_level AS "riskLevel",
          COALESCE(SUM(${signedLineCostExpr}), 0)::numeric(18,2) AS "totalCost",
          (COALESCE(proj.sales_price, 0) - COALESCE(SUM(${signedLineCostExpr}), 0))::numeric(18,2) AS "profit",
          CASE
            WHEN COALESCE(proj.sales_price, 0) <= 0 THEN NULL
            ELSE (((COALESCE(proj.sales_price, 0) - COALESCE(SUM(${signedLineCostExpr}), 0)) / proj.sales_price) * 100)::numeric(8,2)
          END AS "profitMargin",
          COUNT(DISTINCT di.id)::int AS "deviceCount"
        FROM mms.projects proj
        LEFT JOIN mms.device_instances di
          ON di.project_id = proj.id
        LEFT JOIN mms.device_part_usages dpu
          ON dpu.device_instance_id = di.id
          AND EXTRACT(YEAR FROM dpu.used_at) = $1
        LEFT JOIN mms.parts part
          ON part.id = dpu.part_id
        GROUP BY proj.id, proj.code, proj.name, proj.sales_price, proj.risk_level
        ORDER BY proj.code DESC NULLS LAST, proj.id DESC
      `,
      [year],
    );

    const riskSummary = result.rows.reduce((acc, row) => {
      const risk = row.riskLevel || 'UNSPECIFIED';
      acc[risk] = (acc[risk] || 0) + 1;
      return acc;
    }, {});

    res.json({
      year,
      items: result.rows,
      riskSummary,
    });
  } catch (err) {
    res.status(500).json({ error: { code: 'SERVER_ERROR', message: 'Yıllık proje özeti alınamadı.' } });
  }
});

// POST /api/projects
router.post('/', requireRoles('ARGE', 'ADMIN'), async (req, res) => {
  const { code, name, crmOfferId, customerId, startDate, salesPrice, riskLevel } = req.body || {};
  if (!name) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'name alanı zorunludur.' },
    });
  }
  if (salesPrice === undefined || salesPrice === null || Number.isNaN(Number(salesPrice))) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'salesPrice alanı zorunludur.' },
    });
  }

  const values = [];
  const cols = [];
  const placeholders = [];

  if (code) {
    cols.push('code');
    values.push(code);
    placeholders.push(`$${values.length}`);
  }
  cols.push('name');
  values.push(name);
  placeholders.push(`$${values.length}`);
  if (crmOfferId !== undefined) {
    cols.push('crm_offer_id');
    values.push(crmOfferId);
    placeholders.push(`$${values.length}`);
  }
  if (customerId !== undefined) {
    cols.push('customer_id');
    values.push(customerId);
    placeholders.push(`$${values.length}`);
  }
  if (startDate) {
    cols.push('start_date');
    values.push(startDate);
    placeholders.push(`$${values.length}`);
  }
  cols.push('sales_price');
  values.push(Number(salesPrice));
  placeholders.push(`$${values.length}`);
  if (riskLevel !== undefined) {
    cols.push('risk_level');
    values.push(riskLevel ? String(riskLevel).toUpperCase() : null);
    placeholders.push(`$${values.length}`);
  }

  try {
    const result = await pool.query(
      `
        INSERT INTO mms.projects (${cols.join(', ')})
        VALUES (${placeholders.join(', ')})
        RETURNING id, code, name, crm_offer_id AS "crmOfferId", customer_id AS "customerId",
                  status, start_date AS "startDate", end_date AS "endDate",
                  sales_price AS "salesPrice", risk_level AS "riskLevel"
      `,
      values,
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: { code: 'SERVER_ERROR', message: 'Proje oluşturulamadı.' } });
  }
});

// PATCH /api/projects/:id/financials
router.patch('/:id/financials', requireRoles('ARGE', 'ADMIN'), async (req, res) => {
  const { id } = req.params;
  const { salesPrice, riskLevel } = req.body || {};
  const fields = [];
  const values = [];

  if (salesPrice !== undefined) {
    if (salesPrice !== null && Number.isNaN(Number(salesPrice))) {
      return res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'salesPrice sayısal olmalıdır.' },
      });
    }
    fields.push(`sales_price = $${values.length + 1}`);
    values.push(salesPrice === null ? null : Number(salesPrice));
  }

  if (riskLevel !== undefined) {
    const normalizedRisk = riskLevel === null ? null : String(riskLevel).toUpperCase();
    if (normalizedRisk !== null && !['LOW', 'MEDIUM', 'HIGH'].includes(normalizedRisk)) {
      return res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'riskLevel LOW, MEDIUM veya HIGH olmalıdır.' },
      });
    }
    fields.push(`risk_level = $${values.length + 1}`);
    values.push(normalizedRisk);
  }

  if (!fields.length) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'En az bir finans alanı gönderilmelidir.' },
    });
  }

  values.push(id);
  try {
    const result = await pool.query(
      `
        UPDATE mms.projects
        SET ${fields.join(', ')}, updated_at = now()
        WHERE id = $${values.length}
        RETURNING id, code, name, sales_price AS "salesPrice", risk_level AS "riskLevel"
      `,
      values,
    );

    if (!result.rows.length) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Proje bulunamadı.' } });
    }

    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: { code: 'SERVER_ERROR', message: 'Proje finans bilgisi güncellenemedi.' } });
  }
});

// PATCH /api/projects/:id/document - ARGE rolü proje dokümante edildi işaretleyebilir
router.patch('/:id/document', requireRoles('ARGE', 'ADMIN'), async (req, res) => {
  const { id } = req.params;
  const { isDocumentedByArge } = req.body || {};
  if (typeof isDocumentedByArge !== 'boolean') {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'isDocumentedByArge boolean olmalıdır.' },
    });
  }
  try {
    const result = await pool.query(
      `
        UPDATE mms.projects
        SET is_documented_by_arge = $1, updated_at = now()
        WHERE id = $2
        RETURNING id, is_documented_by_arge AS "isDocumentedByArge"
      `,
      [isDocumentedByArge, id],
    );
    if (!result.rows.length) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Proje bulunamadı.' } });
    }
    return res.json(result.rows[0]);
  } catch (err) {
    return res.status(500).json({ error: { code: 'SERVER_ERROR', message: 'Proje dokümantasyon durumu güncellenemedi.' } });
  }
});

// PATCH /api/projects/:id
router.patch('/:id', requireRoles('ARGE', 'ADMIN'), async (req, res) => {
  const { id } = req.params;
  const { code, name, salesPrice, isDocumentedByArge } = req.body || {};
  const fields = [];
  const values = [];

  if (code !== undefined) {
    fields.push(`code = $${values.length + 1}`);
    values.push(code || null);
  }
  if (name !== undefined) {
    if (!String(name || '').trim()) {
      return res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'name boş olamaz.' },
      });
    }
    fields.push(`name = $${values.length + 1}`);
    values.push(String(name).trim());
  }
  if (salesPrice !== undefined) {
    if (salesPrice === null || Number.isNaN(Number(salesPrice))) {
      return res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'salesPrice sayısal olmalıdır.' },
      });
    }
    fields.push(`sales_price = $${values.length + 1}`);
    values.push(Number(salesPrice));
  }
  if (isDocumentedByArge !== undefined) {
    fields.push(`is_documented_by_arge = $${values.length + 1}`);
    values.push(Boolean(isDocumentedByArge));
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
        UPDATE mms.projects
        SET ${fields.join(', ')}, updated_at = now()
        WHERE id = $${values.length}
        RETURNING id, code, name, sales_price AS "salesPrice", risk_level AS "riskLevel", is_documented_by_arge AS "isDocumentedByArge"
      `,
      values,
    );
    if (!result.rows.length) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Proje bulunamadı.' } });
    }
    return res.json(result.rows[0]);
  } catch (err) {
    return res.status(500).json({ error: { code: 'SERVER_ERROR', message: 'Proje güncellenemedi.' } });
  }
});

// DELETE /api/projects/:id
router.delete('/:id', requireRoles('ARGE', 'ADMIN'), async (req, res) => {
  const { id } = req.params;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `
        DELETE FROM mms.part_revision_notes
        WHERE device_instance_id IN (
          SELECT id FROM mms.device_instances WHERE project_id = $1
        )
      `,
      [id],
    );
    await client.query(
      `
        DELETE FROM mms.device_part_usages
        WHERE device_instance_id IN (
          SELECT id FROM mms.device_instances WHERE project_id = $1
        )
      `,
      [id],
    );
    await client.query(
      `
        DELETE FROM mms.scan_events
        WHERE entity_type = 'DEVICE'
          AND entity_id IN (
            SELECT id FROM mms.device_instances WHERE project_id = $1
          )
      `,
      [id],
    );
    await client.query(`DELETE FROM mms.device_instances WHERE project_id = $1`, [id]);
    const deleted = await client.query(`DELETE FROM mms.projects WHERE id = $1 RETURNING id`, [id]);
    if (!deleted.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Proje bulunamadı.' } });
    }
    await client.query('COMMIT');
    return res.json({ status: 'ok', deletedId: Number(id) });
  } catch (err) {
    await client.query('ROLLBACK');
    return res.status(500).json({ error: { code: 'SERVER_ERROR', message: 'Proje silinemedi.' } });
  } finally {
    client.release();
  }
});

// GET /api/projects/:id
router.get('/:id', async (req, res) => {
  const { id } = req.params;
  try {
    const result = await pool.query(
      `
        SELECT
          proj.id,
          proj.name,
          proj.crm_offer_id AS "crmOfferId",
          proj.customer_id AS "customerId",
          proj.code,
          proj.status,
          proj.start_date AS "startDate",
          proj.end_date AS "endDate",
          proj.sales_price AS "salesPrice",
          proj.risk_level AS "riskLevel",
          COALESCE(SUM(${signedLineCostExpr}), 0)::numeric(18,2) AS "totalCost",
          (COALESCE(proj.sales_price, 0) - COALESCE(SUM(${signedLineCostExpr}), 0))::numeric(18,2) AS "profit",
          CASE
            WHEN COALESCE(proj.sales_price, 0) <= 0 THEN NULL
            ELSE (((COALESCE(proj.sales_price, 0) - COALESCE(SUM(${signedLineCostExpr}), 0)) / proj.sales_price) * 100)::numeric(8,2)
          END AS "profitMargin"
        FROM mms.projects proj
        LEFT JOIN mms.device_instances di
          ON di.project_id = proj.id
        LEFT JOIN mms.device_part_usages dpu
          ON dpu.device_instance_id = di.id
        LEFT JOIN mms.parts part
          ON part.id = dpu.part_id
        WHERE proj.id = $1
        GROUP BY proj.id
      `,
      [id],
    );

    if (!result.rows.length) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Proje bulunamadı.' } });
    }

    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: { code: 'SERVER_ERROR', message: 'Proje alınamadı.' } });
  }
});

// GET /api/projects/:id/devices
router.get('/:id/devices', async (req, res) => {
  const { id } = req.params;
  try {
    const result = await pool.query(
      `
        SELECT
          di.id,
          di.project_id AS "projectId",
          di.device_model_id AS "deviceModelId",
          dm.code AS "deviceModelCode",
          dm.name AS "deviceModelName",
          di.serial_no AS "serialNo",
          di.qr_code_id AS "qrCodeId",
          di.bom_revision_id AS "bomRevisionId",
          di.is_completed_by_test AS "isCompletedByTest"
        FROM mms.device_instances di
        INNER JOIN mms.device_models dm
          ON dm.id = di.device_model_id
        WHERE di.project_id = $1
        ORDER BY di.id DESC
      `,
      [id],
    );

    res.json({ items: result.rows });
  } catch (err) {
    res.status(500).json({ error: { code: 'SERVER_ERROR', message: 'Proje cihazları alınamadı.' } });
  }
});

// GET /api/projects/:id/parts
router.get('/:id/parts', async (req, res) => {
  const { id } = req.params;
  try {
    const result = await pool.query(
      `
        SELECT
          part.id AS "partId",
          part.code AS "partCode",
          part.name AS "partName",
          part.qr_code_id AS "qrCodeId",
          part.unit,
          part.default_cost AS "defaultCost",
          SUM(${signedQuantityExpr})::numeric(18,6) AS "totalQuantity",
          SUM(${signedLineCostExpr})::numeric(18,2) AS "totalCost"
        FROM mms.device_part_usages dpu
        INNER JOIN mms.device_instances di
          ON di.id = dpu.device_instance_id
        INNER JOIN mms.parts part
          ON part.id = dpu.part_id
        WHERE di.project_id = $1
        GROUP BY part.id, part.code, part.name, part.qr_code_id, part.unit, part.default_cost
        ORDER BY part.code ASC
      `,
      [id],
    );

    const projectTotalCost = (result.rows || []).reduce((acc, row) => acc + Number(row.totalCost || 0), 0);
    res.json({
      items: result.rows,
      projectTotalCost: Number(projectTotalCost.toFixed(2)),
    });
  } catch (err) {
    res.status(500).json({ error: { code: 'SERVER_ERROR', message: 'Proje parçaları alınamadı.' } });
  }
});

// GET /api/projects/:id/devices/:deviceId/parts
router.get('/:id/devices/:deviceId/parts', async (req, res) => {
  const { id, deviceId } = req.params;
  try {
    const result = await pool.query(
      `
        SELECT
          part.id AS "partId",
          part.code AS "partCode",
          part.stock_code AS "partStockCode",
          part.name AS "partName",
          part.qr_code_id AS "qrCodeId",
          part.manufacturer_qr AS "manufacturerQr",
          part.unit,
          part.default_cost AS "defaultCost",
          dpu.operation_type AS "operationType",
          dpu.quantity,
          dpu.used_at AS "usedAt",
          dpu.used_by AS "usedBy",
          dpu.unit_cost_snapshot AS "unitCostSnapshot",
          dpu.line_cost_snapshot AS "lineCostSnapshot",
          dpu.currency_snapshot AS "currencySnapshot",
          COALESCE(dpu.is_revision, false) AS "isRevision",
          (${signedLineCostExpr})::numeric(18,2) AS "lineCost"
        FROM mms.device_part_usages dpu
        INNER JOIN mms.device_instances di
          ON di.id = dpu.device_instance_id
        INNER JOIN mms.parts part
          ON part.id = dpu.part_id
        WHERE di.project_id = $1
          AND di.id = $2
        ORDER BY dpu.used_at DESC
      `,
      [id, deviceId],
    );

    const totalsResult = await pool.query(
      `
        SELECT COALESCE(SUM(${signedLineCostExpr}), 0)::numeric(18,2) AS "deviceTotalCost"
        FROM mms.device_part_usages dpu
        INNER JOIN mms.parts part
          ON part.id = dpu.part_id
        WHERE dpu.device_instance_id = $1
      `,
      [deviceId],
    );

    const projectTotalsResult = await pool.query(
      `
        SELECT COALESCE(SUM(${signedLineCostExpr}), 0)::numeric(18,2) AS "projectTotalCost"
        FROM mms.device_part_usages dpu
        INNER JOIN mms.device_instances di
          ON di.id = dpu.device_instance_id
        INNER JOIN mms.parts part
          ON part.id = dpu.part_id
        WHERE di.project_id = $1
      `,
      [id],
    );

    res.json({
      items: result.rows,
      deviceTotalCost: Number(totalsResult.rows[0]?.deviceTotalCost || 0),
      projectTotalCost: Number(projectTotalsResult.rows[0]?.projectTotalCost || 0),
    });
  } catch (err) {
    res.status(500).json({ error: { code: 'SERVER_ERROR', message: 'Cihaz parçaları alınamadı.' } });
  }
});

module.exports = router;

