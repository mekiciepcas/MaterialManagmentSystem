## Veri Modeli ve Tablolar

Bu doküman, MMS sisteminin PostgreSQL tarafındaki temel tablo ve ilişkilerini özetler. Tüm tablolar `pricing` veritabanındaki `mms` şeması altında düşünülmüştür.

---

## 1. Proje ve Cihaz Tabloları

### 1.1. `mms.projects`

- **Amaç**: Üretim ve maliyet açısından takip edilen projeleri temsil eder.
- Örnek alanlar:
  - `id` (PK)
  - `name`
  - `crm_offer_id`  – CRM tarafındaki teklif kaydına referans (FK → `public.offers.id`)
  - `customer_id`   – CRM müşteri kaydına referans (FK → `public.customers.id`, opsiyonel)
  - `start_date`, `end_date`
  - `status` (örn. `PLANNED`, `IN_PROGRESS`, `COMPLETED`, `CANCELLED`)

### 1.2. `mms.device_models`

- **Amaç**: UPS/redresör/inverter gibi cihazların mühendislik seviyesinde model tanımı.
- Örnek alanlar:
  - `id` (PK)
  - `code` (benzersiz model kodu)
  - `name`
  - `description`

### 1.3. `mms.device_instances`

- **Amaç**: Belirli bir proje kapsamında üretilen her bir fiziksel cihazın kaydı.
- Örnek alanlar:
  - `id` (PK)
  - `project_id`       (FK → `mms.projects.id`)
  - `device_model_id`  (FK → `mms.device_models.id`)
  - `serial_no`
  - `qr_code_id`       (cihaz üzerine basılacak QR’nin içerdiği benzersiz ID)
  - `bom_revision_id`  (FK → `mms.bom_revisions.id`)
  - `completed_at`
  - `shipment_date`

---

## 2. Parça ve Lot Tabloları

### 2.1. `mms.parts`

- **Amaç**: Standart parça/komponent kartları.
- Örnek alanlar:
  - `id` (PK)
  - `code`         (parça kodu)
  - `name`
  - `unit`         (örn. `PCS`, `M`, `KG`)
  - `default_cost` (parça için varsayılan birim maliyet)
  - `qr_code_id`   (parça etiketindeki QR/barkodun temsil ettiği benzersiz ID)
  - `barcode_type` (örn. `QR`, `CODE128`, `EAN13` vb.)

### 2.2. `mms.part_lots` (opsiyonel ama önerilen)

- **Amaç**: Lot/seri bazlı izlenebilirlik için parti kayıtları.
- Örnek alanlar:
  - `id` (PK)
  - `part_id`    (FK → `mms.parts.id`)
  - `lot_no`
  - `quantity`
  - `unit_cost`
  - `received_at`
  - `expiry_date` (varsa)

---

## 3. BOM ve Revizyon Tabloları

### 3.1. `mms.boms`

- **Amaç**: Bir cihaz modeli için temel BOM (Bill of Materials) tanımı.
- Örnek alanlar:
  - `id` (PK)
  - `device_model_id` (FK → `mms.device_models.id`)
  - `name`

### 3.2. `mms.bom_revisions`

- **Amaç**: Zaman içinde değişen BOM revizyonlarını yönetir.
- Örnek alanlar:
  - `id` (PK)
  - `bom_id`        (FK → `mms.boms.id`)
  - `revision_no`   (örn. `A`, `B`, `C` veya `1`, `2`, `3`)
  - `effective_from`
  - `effective_to`  (aktif revizyon için `NULL`)
  - `notes`

### 3.3. `mms.bom_revision_items`

- **Amaç**: Belirli bir BOM revizyonundaki satırları temsil eder.
- Örnek alanlar:
  - `id` (PK)
  - `bom_revision_id` (FK → `mms.bom_revisions.id`)
  - `part_id`         (FK → `mms.parts.id`)
  - `quantity`
  - `position_code`   (montaj pozisyonu / referans kodu)
  - `is_optional`     (opsiyonel parça mı?)

---

## 4. Parça Kullanımı ve Tarama

### 4.1. `mms.device_part_usages`

- **Amaç**: Belirli bir cihaz üzerinde kullanılan (veya sökülen) parçaların kaydı.
- Örnek alanlar:
  - `id` (PK)
  - `device_instance_id`  (FK → `mms.device_instances.id`)
  - `part_id`             (FK → `mms.parts.id`)
  - `part_lot_id`         (FK → `mms.part_lots.id`, nullable)
  - `bom_revision_item_id` (FK → `mms.bom_revision_items.id`, nullable)
  - `quantity`
  - `operation_type`      (`MOUNT`, `UNMOUNT`, `REWORK` vb.)
  - `used_at`
  - `used_by`             (kullanıcı kimliği)

Bu tablo, maliyet hesaplamasının temelini oluşturur:

- Malzeme maliyeti ≈  
  `SUM(quantity * COALESCE(part_lots.unit_cost, parts.default_cost))`

### 4.2. `mms.scan_events`

- **Amaç**: Gerçekleşen tüm QR/barkod okuma olaylarını kayıt altına almak (debug ve izlenebilirlik için).
- Örnek alanlar:
  - `id` (PK)
  - `entity_type`  (`DEVICE`, `PART`, `LOT`, vb.)
  - `entity_id`
  - `code_value`
  - `operation`    (`PRODUCTION_SCAN`, `SERVICE_SCAN`, `INVENTORY`, vb.)
  - `scanned_at`
  - `scanned_by`
  - `metadata_json` (tarama sırasında eklenen ekstra veriler)

---

## 5. Raporlama İçin View’lar

### 5.1. `mms.v_project_costs`

- **Amaç**: Proje bazında toplam maliyeti özetler ve CRM ile entegrasyon için okunur.
- Örnek kolonlar:
  - `project_id`
  - `crm_offer_id`
  - `total_material_cost`
  - `total_cost` (ileride işçilik vb. eklenebilir)

> CRM Kar/Zarar ekranı, ilgili teklif için bu view üzerinden üretim maliyetini okuyacaktır.

### 5.2. Yıl Bazlı Analiz View’ları (Örnek)

- `mms.v_yearly_project_costs`
  - `year`, `project_id`, `crm_offer_id`, `total_cost`, `device_count`

- `mms.v_yearly_part_usage`
  - `year`, `part_id`, `total_quantity`, `total_material_cost`

Bu view’lar, yönetim raporları ve yıl bazlı analizler için temel veri kaynağı olacaktır.

