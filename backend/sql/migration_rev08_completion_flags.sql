-- revizyon08: Tamamlama bayrakları (Test: cihaz tamamlandı, Arge: proje dokümante edildi)

ALTER TABLE mms.device_instances
  ADD COLUMN IF NOT EXISTS is_completed_by_test BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE mms.projects
  ADD COLUMN IF NOT EXISTS is_documented_by_arge BOOLEAN NOT NULL DEFAULT FALSE;
