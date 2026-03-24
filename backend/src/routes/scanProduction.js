const express = require('express');
const { pool } = require('../config/db');

const router = express.Router();

// POST /api/scan/production/start
router.post('/start', async (req, res) => {
  const { deviceQrCode } = req.body || {};

  if (!deviceQrCode) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'deviceQrCode alanı zorunludur.' },
    });
  }

  try {
    const result = await pool.query(
      `
        SELECT
          di.id,
          di.qr_code_id AS "qrCodeId",
          di.project_id AS "projectId",
          di.device_model_id AS "deviceModelId",
          di.bom_revision_id AS "bomRevisionId",
          br.id AS "bomRevisionIdResolved",
          br.revision_no AS "revisionNo"
        FROM mms.device_instances di
        LEFT JOIN mms.bom_revisions br
          ON br.id = di.bom_revision_id
        WHERE di.qr_code_id = $1
      `,
      [deviceQrCode],
    );

    if (!result.rows.length) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Cihaz QR kodu ile eşleşen kayıt bulunamadı.' },
      });
    }

    const row = result.rows[0];

    res.json({
      device: {
        id: row.id,
        qrCodeId: row.qrCodeId,
        projectId: row.projectId,
        deviceModelId: row.deviceModelId,
        bomRevisionId: row.bomRevisionIdResolved || row.bomRevisionId,
      },
      bomRevision: row.bomRevisionIdResolved
        ? {
            id: row.bomRevisionIdResolved,
            revisionNo: row.revisionNo,
          }
        : null,
    });
  } catch (err) {
    res.status(500).json({
      error: { code: 'SERVER_ERROR', message: 'Cihaz bilgisi alınırken hata oluştu.' },
    });
  }
});

// POST /api/scan/production/part
router.post('/part', async (req, res) => {
  const {
    projectId,
    deviceId,
    partQrCode,
    operationType = 'MOUNT',
    quantity = 1,
    revisionNote = null,
    depoScanMode = null,
  } = req.body || {};

  if (!deviceId || !partQrCode) {
    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'deviceId ve partQrCode alanları zorunludur.',
      },
    });
  }

  const validOps = new Set(['MOUNT', 'UNMOUNT', 'REWORK']);
  if (!validOps.has(operationType)) {
    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'operationType sadece MOUNT, UNMOUNT veya REWORK olabilir.',
      },
    });
  }

  if (!Number.isFinite(Number(quantity)) || Number(quantity) <= 0) {
    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'quantity 0’dan büyük bir sayı olmalıdır.',
      },
    });
  }

  try {
    const role = req.user?.role;
    const actorName = req.user?.fullName || req.user?.username || 'system';
    const depoModeNormalized = String(depoScanMode || '').trim().toUpperCase() || null;
    const isDepoRevizesiz = role === 'DEPO' && depoModeNormalized === 'REVIZESIZ';

    if (!role) {
      return res.status(403).json({
        error: { code: 'FORBIDDEN', message: 'Kullanıcı rolü doğrulanamadı.' },
      });
    }

    // ARGE rolü tarama üzerinden parça işlemi yapamaz, sadece gözlemleyebilir.
    if (role === 'ARGE') {
      return res.status(403).json({
        error: { code: 'FORBIDDEN', message: 'ARGE rolü tarama ekranından parça işlemi yapamaz.' },
      });
    }

    if (role === 'TEST' && !String(revisionNote || '').trim()) {
      return res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'Revizyon notu zorunludur.' },
      });
    }

    if (operationType === 'REWORK' && !String(revisionNote || '').trim() && !isDepoRevizesiz) {
      return res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'Revizyon notu zorunludur.' },
      });
    }

    // Cihazı ve BOM revizyonunu çek
    const deviceParams = [deviceId];
    let deviceQuery = `
      SELECT
        di.id,
        di.project_id AS "projectId",
        di.bom_revision_id AS "bomRevisionId"
      FROM mms.device_instances di
      WHERE di.id = $1
    `;
    if (projectId) {
      deviceParams.push(projectId);
      deviceQuery += ` AND di.project_id = $2`;
    }

    const deviceResult = await pool.query(deviceQuery, deviceParams);

    if (!deviceResult.rows.length) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Cihaz bulunamadı veya proje bağlamına ait değil.' },
      });
    }

    const device = deviceResult.rows[0];

    if (role === 'TEST') {
      const priorUsageResult = await pool.query(
        `
          SELECT COUNT(*)::int AS cnt
          FROM mms.device_part_usages
          WHERE device_instance_id = $1
        `,
        [deviceId],
      );
      if (Number(priorUsageResult.rows[0]?.cnt || 0) === 0) {
        return res.status(403).json({
          error: {
            code: 'FORBIDDEN',
            message: 'TEST rolü yalnızca mevcut montaj üzerinde revizyon işlemi yapabilir.',
          },
        });
      }
    }

    // Parçayı QR kodundan bul
    const partResult = await pool.query(
      `
        SELECT id, default_cost AS "defaultCost"
        FROM mms.parts
        WHERE qr_code_id = $1
           OR manufacturer_qr = $1
        ORDER BY CASE WHEN qr_code_id = $1 THEN 0 ELSE 1 END
        LIMIT 1
      `,
      [partQrCode],
    );

    if (!partResult.rows.length) {
      return res.status(404).json({
        error: { code: 'QR_NOT_FOUND', message: 'Parça QR kodu sistemde bulunamadı.' },
        action: {
          type: 'FIND_OR_CREATE_PART_QR',
          scannedCode: partQrCode,
          searchEndpoint: '/api/parts/search?q=',
        },
      });
    }

    const partId = partResult.rows[0].id;
    const unitCostSnapshot = Number(partResult.rows[0].defaultCost || 0);
    const lineCostSnapshot = Number(quantity) * unitCostSnapshot;

    // İlgili cihaz + parça için daha önce kayıt var mı?
    const existingUsageResult = await pool.query(
      `
        SELECT COUNT(*)::int AS cnt
        FROM mms.device_part_usages
        WHERE device_instance_id = $1
          AND part_id = $2
      `,
      [deviceId, partId],
    );
    const existingCount = Number(existingUsageResult.rows[0]?.cnt || 0);

    // BOM revizyon satırını bulmaya çalış (bulunamazsa null bırakılır)
    let bomRevisionItemId = null;
    if (device.bomRevisionId) {
      const briResult = await pool.query(
        `
          SELECT id
          FROM mms.bom_revision_items
          WHERE bom_revision_id = $1
            AND part_id = $2
          LIMIT 1
        `,
        [device.bomRevisionId, partId],
      );

      if (briResult.rows.length) {
        bomRevisionItemId = briResult.rows[0].id;
      }
    }

    const isFirstMount = operationType === 'MOUNT' && existingCount === 0;
    const isRevisionOp =
      operationType === 'UNMOUNT' || operationType === 'REWORK' || (operationType === 'MOUNT' && existingCount > 0);
    const isRevision = isRevisionOp && !isDepoRevizesiz;
    const scanMode = depoModeNormalized || null;

    if (isRevisionOp && !String(revisionNote || '').trim() && !isDepoRevizesiz) {
      return res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'Revizyon işlemleri için revizyon notu zorunludur.' },
      });
    }

    // İlk parça girişi (revizesiz montaj) yalnızca DEPO rolü tarafından yapılabilir.
    if (role !== 'DEPO' && isFirstMount) {
      return res.status(403).json({
        error: {
          code: 'FORBIDDEN',
          message: 'İlk parça girişi yalnızca DEPO rolü tarafından yapılabilir.',
        },
      });
    }

    // Parça kullanımını doğrudan kalıcı tabloya yaz
    const usageResult = await pool.query(
      `
        INSERT INTO mms.device_part_usages
          (
            device_instance_id,
            part_id,
            part_lot_id,
            bom_revision_item_id,
            quantity,
            operation_type,
            unit_cost_snapshot,
            line_cost_snapshot,
            currency_snapshot,
            used_by,
            is_revision,
            scan_mode
          )
        VALUES ($1, $2, NULL, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        RETURNING id
      `,
      [
        deviceId,
        partId,
        bomRevisionItemId,
        Number(quantity),
        operationType,
        unitCostSnapshot,
        lineCostSnapshot,
        'TRY',
        actorName,
        isRevision,
        scanMode,
      ],
    );

    const usageId = usageResult.rows[0].id;

    if (isRevision) {
      let noteForLog = '';
      let operationReason = null;
      const revNoteRaw = String(revisionNote || '').trim();
      if (revNoteRaw) {
        try {
          const parsed = JSON.parse(revNoteRaw);
          if (parsed && typeof parsed === 'object') {
            operationReason = parsed.reason ? String(parsed.reason).trim() || null : null;
            noteForLog = parsed.note ? String(parsed.note).trim() : '';
          }
        } catch (_) {
          /* not JSON, use as plain note */
        }
        if (!noteForLog && !operationReason) {
          noteForLog = revNoteRaw;
        }
      }
      if (!noteForLog) {
        noteForLog = `İşlem: ${operationType}`;
      }
      await pool.query(
        `
          INSERT INTO mms.part_revision_notes
            (
              device_part_usage_id,
              device_instance_id,
              part_id,
              note,
              operation_type,
              operation_reason,
              created_by_user_id,
              created_by_username
            )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        `,
        [usageId, deviceId, partId, noteForLog, operationType, operationReason, req.user.id, req.user.username],
      );
    }

    // Tarama olayını logla
    await pool.query(
      `
        INSERT INTO mms.scan_events
          (entity_type, entity_id, code_value, operation, scanned_by, metadata_json)
        VALUES ($1, $2, $3, $4, $5, $6)
      `,
      [
        'DEVICE',
        deviceId,
        partQrCode,
        'PRODUCTION_PART',
        actorName,
        {
          partId,
          quantity,
          operationType,
          deviceId,
          deviceProjectId: device.projectId,
          usageId,
        },
      ],
    );

    res.status(201).json({
      status: 'ok',
      usageId,
    });
  } catch (err) {
    res.status(500).json({
      error: { code: 'SERVER_ERROR', message: 'Parça kullanımı kaydedilemedi.' },
    });
  }
});

// POST /api/scan/production/commit
router.post('/commit', async (req, res) => {
  // Şu anki tasarımda /part çağrıları doğrudan kalıcı tabloya yazıldığı için
  // bu endpoint sadece ileride genişletme için bırakılmıştır.
  res.json({ status: 'ok' });
});

// GET /api/scan/production/revisions?deviceId=
router.get('/revisions', async (req, res) => {
  const { deviceId } = req.query;
  if (!deviceId) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'deviceId zorunludur.' },
    });
  }
  try {
    const result = await pool.query(
      `
        SELECT
          prn.id,
          prn.device_part_usage_id AS "devicePartUsageId",
          prn.device_instance_id AS "deviceId",
          prn.part_id AS "partId",
          p.code AS "partCode",
          p.name AS "partName",
          prn.operation_type AS "operationType",
          prn.operation_reason AS "operationReason",
          prn.note,
          prn.created_by_user_id AS "createdByUserId",
          prn.created_by_username AS "createdByUsername",
          prn.created_at AS "createdAt"
        FROM mms.part_revision_notes prn
        INNER JOIN mms.parts p
          ON p.id = prn.part_id
        INNER JOIN mms.device_part_usages dpu
          ON dpu.id = prn.device_part_usage_id
          AND dpu.is_revision = true
        WHERE prn.device_instance_id = $1
        ORDER BY prn.created_at DESC
      `,
      [deviceId],
    );
    return res.json({ items: result.rows });
  } catch (err) {
    return res.status(500).json({
      error: { code: 'SERVER_ERROR', message: 'Revizyon notları alınamadı.' },
    });
  }
});

module.exports = router;

