-- Material Management System (MMS) temel şema ve tabloları

CREATE SCHEMA IF NOT EXISTS mms;

SET search_path TO mms, public;

-- QR kimlikleri için sequence'ler (kararlı ve çakışmasız ID üretimi)
CREATE SEQUENCE IF NOT EXISTS part_qr_seq;
CREATE SEQUENCE IF NOT EXISTS device_qr_seq;
CREATE SEQUENCE IF NOT EXISTS part_code_seq;

-- 1. Projeler
CREATE TABLE IF NOT EXISTS projects (
  id            BIGSERIAL PRIMARY KEY,
  code          TEXT,
  name          TEXT NOT NULL,
  crm_offer_id  BIGINT, -- public.offers.id
  customer_id   BIGINT, -- public.customers.id (opsiyonel)
  start_date    DATE,
  end_date      DATE,
  status        TEXT DEFAULT 'PLANNED',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. Cihaz modelleri
CREATE TABLE IF NOT EXISTS device_models (
  id          BIGSERIAL PRIMARY KEY,
  code        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  description TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 3. Cihaz örnekleri
CREATE TABLE IF NOT EXISTS device_instances (
  id               BIGSERIAL PRIMARY KEY,
  project_id       BIGINT NOT NULL REFERENCES projects(id),
  device_model_id  BIGINT NOT NULL REFERENCES device_models(id),
  serial_no        TEXT,
  qr_code_id       TEXT UNIQUE,
  bom_revision_id  BIGINT,
  completed_at     TIMESTAMPTZ,
  shipment_date    TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 4. Parçalar
CREATE TABLE IF NOT EXISTS parts (
  id           BIGSERIAL PRIMARY KEY,
  code         TEXT UNIQUE,
  stock_code   TEXT,
  name         TEXT NOT NULL,
  manufacturer TEXT,
  opening_quantity NUMERIC(18,6),
  unit         TEXT NOT NULL DEFAULT 'PCS',
  default_cost NUMERIC(18,6),
  qr_code_id   TEXT UNIQUE,
  manufacturer_qr TEXT UNIQUE,
  barcode_type TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 5. Parça lotları (opsiyonel)
CREATE TABLE IF NOT EXISTS part_lots (
  id          BIGSERIAL PRIMARY KEY,
  part_id     BIGINT NOT NULL REFERENCES parts(id),
  lot_no      TEXT NOT NULL,
  quantity    NUMERIC(18,6),
  unit_cost   NUMERIC(18,6),
  received_at TIMESTAMPTZ,
  expiry_date DATE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 5.1. Parça maliyet geçmişi (zamanla değişen maliyetler)
CREATE TABLE IF NOT EXISTS part_cost_history (
  id             BIGSERIAL PRIMARY KEY,
  part_id        BIGINT NOT NULL REFERENCES parts(id),
  unit_cost      NUMERIC(18,6) NOT NULL,
  currency       TEXT NOT NULL DEFAULT 'TRY',
  effective_from TIMESTAMPTZ NOT NULL DEFAULT now(),
  note           TEXT,
  changed_by     TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 6. BOM ve revizyonlar
CREATE TABLE IF NOT EXISTS boms (
  id              BIGSERIAL PRIMARY KEY,
  device_model_id BIGINT NOT NULL REFERENCES device_models(id),
  name            TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 6.1. Cihaza özel/önerilen parça eşlemeleri
CREATE TABLE IF NOT EXISTS device_model_parts (
  id               BIGSERIAL PRIMARY KEY,
  device_model_id  BIGINT NOT NULL REFERENCES device_models(id),
  part_id          BIGINT NOT NULL REFERENCES parts(id),
  is_required      BOOLEAN NOT NULL DEFAULT FALSE,
  is_recommended   BOOLEAN NOT NULL DEFAULT TRUE,
  note             TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (device_model_id, part_id)
);

CREATE TABLE IF NOT EXISTS bom_revisions (
  id            BIGSERIAL PRIMARY KEY,
  bom_id        BIGINT NOT NULL REFERENCES boms(id),
  revision_no   TEXT NOT NULL,
  effective_from DATE,
  effective_to   DATE,
  notes         TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS bom_revision_items (
  id               BIGSERIAL PRIMARY KEY,
  bom_revision_id  BIGINT NOT NULL REFERENCES bom_revisions(id),
  part_id          BIGINT NOT NULL REFERENCES parts(id),
  quantity         NUMERIC(18,6) NOT NULL,
  position_code    TEXT,
  is_optional      BOOLEAN NOT NULL DEFAULT FALSE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 7. Cihaz üzerinde parça kullanımı
CREATE TABLE IF NOT EXISTS device_part_usages (
  id                  BIGSERIAL PRIMARY KEY,
  device_instance_id  BIGINT NOT NULL REFERENCES device_instances(id),
  part_id             BIGINT NOT NULL REFERENCES parts(id),
  part_lot_id         BIGINT REFERENCES part_lots(id),
  bom_revision_item_id BIGINT REFERENCES bom_revision_items(id),
  quantity            NUMERIC(18,6) NOT NULL,
  operation_type      TEXT NOT NULL, -- MOUNT / UNMOUNT / REWORK
  used_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  used_by             TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 8. Tarama olayları (opsiyonel ama izlenebilirlik için faydalı)
CREATE TABLE IF NOT EXISTS scan_events (
  id           BIGSERIAL PRIMARY KEY,
  entity_type  TEXT NOT NULL, -- DEVICE / PART / LOT / PROJECT ...
  entity_id    BIGINT,
  code_value   TEXT NOT NULL,
  operation    TEXT,
  scanned_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  scanned_by   TEXT,
  metadata_json JSONB
);

-- 9. Proje maliyet view örneği (CRM Kar/Zarar entegrasyonu için)
CREATE OR REPLACE VIEW v_project_costs AS
SELECT
  p.id               AS project_id,
  p.crm_offer_id     AS crm_offer_id,
  COALESCE(SUM(dpu.quantity * COALESCE(pl.unit_cost, pr.default_cost)), 0) AS total_material_cost
FROM projects p
LEFT JOIN device_instances di
  ON di.project_id = p.id
LEFT JOIN device_part_usages dpu
  ON dpu.device_instance_id = di.id
LEFT JOIN parts pr
  ON pr.id = dpu.part_id
LEFT JOIN part_lots pl
  ON pl.id = dpu.part_lot_id
GROUP BY p.id, p.crm_offer_id;

-- -----------------------------------------------------------------------------
-- QR ID otomatik üretim ve veri bütünlüğü (mevcut kurulumlar için idempotent)
-- -----------------------------------------------------------------------------

-- Sequence başlangıçlarını mevcut veriye göre hizala
SELECT setval(
  'part_qr_seq',
  COALESCE(
    (SELECT MAX((regexp_replace(qr_code_id, '^P-', ''))::bigint)
     FROM parts
     WHERE qr_code_id ~ '^P-[0-9]+$'),
    0
  ),
  true
);

SELECT setval(
  'device_qr_seq',
  COALESCE(
    (SELECT MAX((regexp_replace(qr_code_id, '^D-', ''))::bigint)
     FROM device_instances
     WHERE qr_code_id ~ '^D-[0-9]+$'),
    0
  ),
  true
);

SELECT setval(
  'part_code_seq',
  COALESCE(
    (SELECT MAX((regexp_replace(code, '^PART-', ''))::bigint)
     FROM parts
     WHERE code ~ '^PART-[0-9]+$'),
    0
  ),
  true
);

-- Varsayılan ID formatı: P-00000001 / D-00000001
ALTER TABLE parts
  ALTER COLUMN qr_code_id SET DEFAULT ('P-' || lpad(nextval('part_qr_seq')::text, 8, '0'));

ALTER TABLE device_instances
  ALTER COLUMN qr_code_id SET DEFAULT ('D-' || lpad(nextval('device_qr_seq')::text, 8, '0'));

-- Eski null kayıtları geriye dönük doldur
UPDATE parts
SET qr_code_id = ('P-' || lpad(nextval('part_qr_seq')::text, 8, '0'))
WHERE qr_code_id IS NULL;

UPDATE device_instances
SET qr_code_id = ('D-' || lpad(nextval('device_qr_seq')::text, 8, '0'))
WHERE qr_code_id IS NULL;

-- Yeni kayıtlar için zorunlu hale getir
ALTER TABLE parts
  ALTER COLUMN qr_code_id SET NOT NULL;

ALTER TABLE device_instances
  ALTER COLUMN qr_code_id SET NOT NULL;

-- Mevcut kurulumlar için proje kodu ve performans indexleri
ALTER TABLE parts
  ADD COLUMN IF NOT EXISTS stock_code TEXT;

ALTER TABLE parts
  ADD COLUMN IF NOT EXISTS manufacturer TEXT;

ALTER TABLE parts
  ADD COLUMN IF NOT EXISTS opening_quantity NUMERIC(18,6);

ALTER TABLE parts
  ADD COLUMN IF NOT EXISTS manufacturer_qr TEXT;

ALTER TABLE parts
  ALTER COLUMN code DROP NOT NULL;

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS code TEXT;

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS sales_price NUMERIC(18,2);

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS risk_level TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_projects_risk_level'
      AND conrelid = 'mms.projects'::regclass
  ) THEN
    ALTER TABLE projects
      ADD CONSTRAINT chk_projects_risk_level
      CHECK (risk_level IS NULL OR risk_level IN ('LOW', 'MEDIUM', 'HIGH'));
  END IF;
END $$;

ALTER TABLE device_part_usages
  ADD COLUMN IF NOT EXISTS unit_cost_snapshot NUMERIC(18,6);

ALTER TABLE device_part_usages
  ADD COLUMN IF NOT EXISTS line_cost_snapshot NUMERIC(18,2);

ALTER TABLE device_part_usages
  ADD COLUMN IF NOT EXISTS currency_snapshot TEXT DEFAULT 'TRY';

ALTER TABLE device_part_usages
  ADD COLUMN IF NOT EXISTS is_revision BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE device_part_usages
  ADD COLUMN IF NOT EXISTS scan_mode TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_projects_code
  ON projects (code)
  WHERE code IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_device_instances_project_id
  ON device_instances (project_id);

CREATE INDEX IF NOT EXISTS idx_device_part_usages_device_instance_id
  ON device_part_usages (device_instance_id);

CREATE INDEX IF NOT EXISTS idx_device_part_usages_part_id
  ON device_part_usages (part_id);

CREATE INDEX IF NOT EXISTS idx_part_cost_history_part_id_effective_from
  ON part_cost_history (part_id, effective_from DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_parts_manufacturer_qr
  ON parts (manufacturer_qr)
  WHERE manufacturer_qr IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_parts_code_nullable
  ON parts (code)
  WHERE code IS NOT NULL;

-- -----------------------------------------------------------------------------
-- Auth / RBAC ve revizyon notları
-- -----------------------------------------------------------------------------

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id             BIGSERIAL PRIMARY KEY,
  username       TEXT NOT NULL UNIQUE,
  full_name      TEXT NOT NULL,
  role           TEXT NOT NULL,
  password_hash  TEXT NOT NULL,
  is_active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_users_role'
      AND conrelid = 'mms.users'::regclass
  ) THEN
    ALTER TABLE users
      ADD CONSTRAINT chk_users_role
      CHECK (role IN ('ADMIN', 'ARGE', 'DEPO', 'TEST'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS part_revision_notes (
  id                    BIGSERIAL PRIMARY KEY,
  device_part_usage_id  BIGINT NOT NULL REFERENCES device_part_usages(id) ON DELETE CASCADE,
  device_instance_id    BIGINT NOT NULL REFERENCES device_instances(id) ON DELETE CASCADE,
  part_id               BIGINT NOT NULL REFERENCES parts(id),
  note                  TEXT NOT NULL,
  operation_type        TEXT NOT NULL,
  created_by_user_id    BIGINT NOT NULL REFERENCES users(id),
  created_by_username   TEXT NOT NULL,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE part_revision_notes
  ADD COLUMN IF NOT EXISTS operation_reason TEXT;

CREATE INDEX IF NOT EXISTS idx_users_username
  ON users (username);

CREATE INDEX IF NOT EXISTS idx_part_revision_notes_device_instance_id
  ON part_revision_notes (device_instance_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_part_revision_notes_usage_id
  ON part_revision_notes (device_part_usage_id);

-- Varsayılan kullanıcılar (ilk kurulum için)
INSERT INTO users (username, full_name, role, password_hash)
SELECT 'admin', 'System Admin', 'ADMIN', crypt('Admin123!', gen_salt('bf'))
WHERE NOT EXISTS (SELECT 1 FROM users WHERE username = 'admin');

INSERT INTO users (username, full_name, role, password_hash)
SELECT 'arge', 'Arge Kullanici', 'ARGE', crypt('Arge123!', gen_salt('bf'))
WHERE NOT EXISTS (SELECT 1 FROM users WHERE username = 'arge');

INSERT INTO users (username, full_name, role, password_hash)
SELECT 'depo', 'Depo Kullanici', 'DEPO', crypt('Depo123!', gen_salt('bf'))
WHERE NOT EXISTS (SELECT 1 FROM users WHERE username = 'depo');

INSERT INTO users (username, full_name, role, password_hash)
SELECT 'test', 'Test Kullanici', 'TEST', crypt('Test123!', gen_salt('bf'))
WHERE NOT EXISTS (SELECT 1 FROM users WHERE username = 'test');
