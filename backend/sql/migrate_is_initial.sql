-- Revizyon 07: device_part_usages tablosuna is_initial kolonu
-- İlk depo yüklemeleri = Revizesiz (yeşil), sonraki işlemler = Revize (kırmızı)
-- Çalıştırma: psql -U postgres -d mms -f migrate_is_initial.sql

SET search_path TO mms, public;

ALTER TABLE device_part_usages
  ADD COLUMN IF NOT EXISTS is_initial BOOLEAN NOT NULL DEFAULT FALSE;
