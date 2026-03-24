## Veri Modeli (Güncel)

Bu doküman, proje-cihaz yönetimi ile QR yönetiminin ayrıştırılmış güncel veri modelini özetler.

---

## 1. Ana Tablolar

- `mms.parts`
  - Merkez parça kataloğu.
  - `qr_code_id`: tekil, kalıcı, otomatik (`P-00000001` formatı).
  - Aynı parça farklı projelerde aynı QR kimliği ile tanınır.

- `mms.device_models`
  - Cihaz tipleri (örn. redresör modeli).

- `mms.device_instances`
  - Proje altındaki tekil cihazlar.
  - `qr_code_id`: tekil, kalıcı, otomatik (`D-00000001` formatı).

- `mms.projects`
  - Proje kayıtları.
  - `code` alanı ile iş kodu (örn. `26-0025`) tutulur.
  - Finans/risk alanları:
    - `sales_price`: Proje satış fiyatı.
    - `risk_level`: `LOW`, `MEDIUM`, `HIGH`.

- `mms.boms`, `mms.bom_revisions`, `mms.bom_revision_items`
  - Revizyonlu teknik alt kalem yapısı.

- `mms.device_part_usages`
  - Tarama/montaj sırasında cihaz altına işlenen gerçek kullanım kayıtları.
  - Maliyet snapshot alanları:
    - `unit_cost_snapshot`
    - `line_cost_snapshot`
    - `currency_snapshot`
  - Bu alanlar, kullanım anındaki birim/satır maliyeti sabitler.

- `mms.scan_events`
  - Tarama denetim kayıtları.

- `mms.users`
  - Uygulama kullanıcıları.
  - Alanlar: `username`, `full_name`, `role`, `password_hash`, `is_active`.
  - Roller: `ADMIN`, `ARGE`, `DEPO`, `TEST`.

- `mms.part_revision_notes`
  - Revizyon notu kayıtları.
  - Alanlar: `device_part_usage_id`, `device_instance_id`, `part_id`, `note`, `operation_type`,
    `created_by_user_id`, `created_by_username`, `created_at`.

---

## 2. Yeni Eklenen Tablolar

### 2.1. `mms.device_model_parts`

Cihaza özel önerilen/izinli parça eşlemeleri:

- `device_model_id` (FK)
- `part_id` (FK)
- `is_required`
- `is_recommended`
- `note`
- `UNIQUE(device_model_id, part_id)`

Bu tablo, aynı merkez parça kataloğunu kullanarak cihaz bazlı filtreleme sağlar.

### 2.2. `mms.part_cost_history`

Parça maliyet geçmişi:

- `part_id` (FK)
- `unit_cost`
- `currency`
- `effective_from`
- `note`
- `changed_by`

Bu yapı ile maliyet güncellemeleri tarihsel olarak izlenir.

### 2.3. `mms.users`

Rol bazlı erişim kontrolü için kullanıcı tablosu:

- `username` (unique)
- `full_name`
- `role` (`ADMIN`, `ARGE`, `DEPO`, `TEST`)
- `password_hash` (bcrypt)
- `is_active`

### 2.4. `mms.part_revision_notes`

Revizyon akışında not/audit takibi:

- `device_part_usage_id` (FK)
- `device_instance_id` (FK)
- `part_id` (FK)
- `note`
- `operation_type`
- `created_by_user_id`
- `created_by_username`
- `created_at`

---

## 3. QR Kuralları

- QR kimlikleri kullanıcıdan alınmaz, backend/veritabanı tarafından üretilir.
- QR kimliği bir kez atanır, aynı parça için tekrar üretilmez.
- Taramada QR bulunamazsa uygulama `QR Bul/Oluştur` akışı başlatır:
  - mevcut parçayı bulup devam etme veya
  - yeni parça oluşturup QR atama.

---

## 4. İlişki Özeti

```mermaid
flowchart LR
  project[projects] --> deviceInstance[device_instances]
  deviceModel[device_models] --> deviceInstance
  deviceModel --> deviceModelParts[device_model_parts]
  parts[parts] --> deviceModelParts
  boms[boms] --> bomRevisions[bom_revisions]
  bomRevisions --> bomItems[bom_revision_items]
  parts --> bomItems
  deviceInstance --> partUsage[device_part_usages]
  parts --> partUsage
  parts --> costHistory[part_cost_history]
```

---

## 5. Proje Bazlı Okuma Mantığı

- Proje görünümünde parça listesi, katalogdaki tüm parçalardan değil, yalnızca bu proje içinde işlenmiş kayıtlardan üretilir.
- Sorgu kaynağı:
  - `projects -> device_instances -> device_part_usages -> parts`
- Böylece ekranda proje içi gerçek kullanım parçaları görünür.

---

## 6. Snapshot Maliyet Modeli

- `parts.default_cost` zaman içinde değişebilir.
- Tarama sırasında `device_part_usages` kaydına snapshot maliyet yazılır.
- Raporlama hesapları öncelikle snapshot alanlarını kullanır; böylece:
  - eski kayıtlar eski maliyetini korur,
  - yeni revizyonlar güncel maliyetle kaydedilir.

---

## 7. Rol Bazlı Kural Özeti

- `ARGE`: Proje oluşturma/güncelleme, satış fiyatı yönetimi.
- `DEPO`: Sadece revizyonsuz ilk `MOUNT` işlemleri.
- `TEST`: Revizyon işlemleri (`MOUNT`/`UNMOUNT`/`REWORK`) ve not zorunluluğu.
- `ADMIN`: Tüm işlemler.

