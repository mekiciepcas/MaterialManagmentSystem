-- Revizyon 10: device_part_usages ve part_revision_notes tablolarına yeni alanlar
-- Parça bazında Revize/Revizesiz takibi için is_revision, scan_mode
-- İşlem sebebi ayrı alan için operation_reason
-- Çalıştırma: psql -U postgres -d mms -f migrate_revision_fields.sql

SET search_path TO mms, public;

ALTER TABLE device_part_usages
  ADD COLUMN IF NOT EXISTS is_revision BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE device_part_usages
  ADD COLUMN IF NOT EXISTS scan_mode TEXT;

ALTER TABLE part_revision_notes
  ADD COLUMN IF NOT EXISTS operation_reason TEXT;
