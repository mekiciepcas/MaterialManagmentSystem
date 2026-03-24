## Sistem Mimarisi

Bu doküman, Material Management System (MMS) projesinin teknik mimarisini ve bileşenler arası veri akışını açıklar.

---

## 1. Yüksek Seviye Mimari

MMS, üç ana katmandan oluşan web tabanlı bir çözümdür:

- **Frontend (Web UI)**
  - HTML, CSS, JavaScript
  - Tarayıcı üzerinden kamera erişimi (QR/barkod tarama)
  - Login/JWT oturum yönetimi
  - REST API ile backend’e bağlanır

- **Backend API (Uygulama Sunucusu)**
  - Node.js + Express
  - `pricing` veritabanındaki `mms` şeması ile konuşur
  - JWT kimlik doğrulama + rol bazlı yetki kontrolü
  - CRUD işlemleri, iş kuralları, raporlar

- **Veritabanı**
  - PostgreSQL (`10.0.0.3`, `pricing` DB)
  - `public` şeması: Mevcut CRM/teklif uygulaması
  - `mms` şeması: Üretim, malzeme, BOM, revizyon, maliyet verileri
  - View’lar (örn. `mms.v_project_costs`) ile CRM Kar/Zarar entegrasyonu

---

## 2. Bileşen Diyagramı

Aşağıdaki diyagram, temel bileşenleri ve ilişkilerini gösterir.

```mermaid
flowchart LR
  user[User] --> browser[WebClient_Browser]

  browser --> frontend[Frontend_HTML_CSS_JS]
  frontend --> api[Backend_API_Express]
  api --> db[PostgreSQL_pricing]
  db --> publicSchema[public_CRM]
  db --> mmsSchema[mms_MMS]

  publicSchema <-- views --> mmsSchema
```

---

## 3. Katmanlar ve Sorumluluklar

### 3.1. Frontend

- **Sorumluluklar**
  - Kullanıcı arayüzü (dashboard, projeler, cihazlar, tarama ekranı, raporlar).
  - Tarayıcı kamerası üzerinden QR/barkod tarama.
  - Backend API ile JSON tabanlı veri alışverişi.

- **Temel Modüller**
  - `DashboardView`: Özet istatistikler ve hızlı erişim.
  - KPI kartları: toplam maliyet, satış, kar, kar marjı.
  - Risk dağılımı ve yıl bazlı finans özeti.
  - `ProjectsView`: Proje -> Ürün/Cihaz -> Parça hiyerarşisi.
  - Tablo + accordion yapısı ile proje satırı altında ürün listesi.
  - Ürün parça detayları ayrı panelde gösterilir.
  - `PartCatalogView`: Tüm parçalar ve QR etiket yönetimi.
  - Parça maliyet analizi ve tarihsel maliyet grafiği.
  - `ScanView`: Kamera erişimi, canlı önizleme, taranan kodların listesi.
  - `ReportsView` (ileriki faz): Yıl/proje/cihaz bazlı raporların görselleştirilmesi.

### 3.2. Backend API (Node.js / Express)

- **Sorumluluklar**
  - İş kuralları, doğrulamalar, hata yönetimi.
  - Veri erişim katmanı (PostgreSQL).
  - Güvenlik: Kimlik doğrulama (JWT), rol/yetki kontrolleri.
  - Raporlama view’larının API üzerinden sunulması (isteğe bağlı).

- **Katmanlı yapı**
  - **Routes** (`/routes`):
    - HTTP endpoint tanımları (örn. `/api/projects`, `/api/scan/production`).
  - **Controllers** (`/controllers`):
    - Request–response akışı, parametre doğrulama, HTTP kodları.
  - **Services** (`/services`):
    - İş kuralları, hesaplamalar (maliyet, BOM uyumluluğu vb.).
  - **Repositories / Data Access** (`/repositories`):
    - SQL sorguları, `pg` ile veritabanı erişimi, transaction yönetimi.
  - **Config** (`/config`):
    - DB bağlantısı, ortam değişkenleri, log ayarları.

### 3.3. PostgreSQL Veritabanı

- **Şema Organizasyonu**
  - `public`:
    - CRM/teklif verileri (müşteriler, teklifler, vb.).
  - `mms`:
    - Üretim projeleri (`projects`),
    - Cihaz modelleri ve instancelar (`device_models`, `device_instances`),
    - Parçalar ve lotlar (`parts`, `part_lots`),
    - BOM ve revizyonlar (`boms`, `bom_revisions`, `bom_revision_items`),
    - Cihaz bazlı parça kullanımı (`device_part_usages`),
      - snapshot maliyet alanları (`unit_cost_snapshot`, `line_cost_snapshot`, `currency_snapshot`)
    - Tarama olayları (`scan_events`),
    - Kullanıcılar (`users`),
    - Revizyon notları (`part_revision_notes`),
    - Parça maliyet geçmişi (`part_cost_history`),
    - Raporlama view’ları (`v_project_costs`, ileride yıllık view’lar).

- **İlişki tipleri (özet)**
  - Bir proje → birden çok cihaz.
  - Bir cihaz modeli → birden çok BOM, her BOM → birden çok revizyon.
  - Bir revizyon → birden çok parça satırı (BOM item).
  - Bir cihaz → birden çok parça kullanımı kaydı (`device_part_usages`).

- **QR kimlik stratejisi**
  - `parts.qr_code_id` ve `device_instances.qr_code_id` alanları veritabanında otomatik üretilir.
  - Format: sıralı ve okunabilir kimlik (örn. `P-00000001`, `D-00000001`).
  - Aynı ürün kaydı için aynı `qr_code_id` korunur; etiket basımında sadece adet kadar kopya üretilir.

---

## 4. Örnek İstek Akışları

### 4.1. Üretim Parça Taraması

```mermaid
sequenceDiagram
  participant Op as Operator
  participant FE as Frontend
  participant BE as Backend_API
  participant DB as PostgreSQL

  Op->>FE: Tarama ekranını aç
  FE->>Op: Kamera başlatma talebi
  Op->>FE: Cihaz QR’sini okut
  FE->>BE: POST /api/scan/production (deviceQrCode)
  BE->>DB: device_instances + projects + bom_revisions sorgula
  DB-->>BE: Cihaz ve BOM bilgileri
  BE-->>FE: Cihaz bilgisi (başarılı)

  loop Her parça için
    Op->>FE: Parça QR’sini okut
    FE->>BE: POST /api/scan/production (partQrCode, deviceId, opType)
    BE->>DB: parts + bom_revision_items kontrolü
    DB-->>BE: Uygun/uygunsuz bilgisi
    BE-->>FE: Onay / uyarı
  end

  Op->>FE: Kaydet
  FE->>BE: POST /api/scan/production/commit
  BE->>DB: device_part_usages insert, scan_events insert
  DB-->>BE: OK
  BE-->>FE: İşlem tamam
```

- Tarama ekranı proje/ürün bağlamı ile çalışır; bağlam seçilmeden tarama başlatılamaz.
- Sonuçlar iki katmanda gösterilir:
  - Anlık tarama listesi (live),
  - Kalıcı ürün parça listesi (API üzerinden yenilenen).

### 4.2. CRM Kar/Zarar Ekranı (Veri Akışı)

- CRM uygulaması, kendi içindeki Kar/Zarar sekmesinde:
  - `public.offers.id` üzerinden `mms.v_project_costs` view’unu sorgular.
  - Satış fiyatı CRM’den, üretim maliyeti MMS’ten gelir.

### 4.3. QR Bul/Oluştur Akışı

```mermaid
flowchart LR
  scanInput[ScanInput_QR] --> scanApi[ScanProductionAPI]
  scanApi -->|"QR bulundu"| usageWrite[DevicePartUsage_Write]
  scanApi -->|"QR bulunamadi"| qrModal[QrFindCreate_Modal]
  qrModal --> partSearch[PartSearchAPI]
  qrModal --> partCreate[PartCreateAPI]
  partSearch --> ensureQr[PartQrEnsureAPI]
  partCreate --> ensureQr
  ensureQr --> usageWrite
```

- Tarama sırasında QR bulunamazsa frontend diyalog açar.
- Kullanıcı mevcut parçayı bulur veya yeni parça oluşturur.
- Sistem ilgili parça için QR kimliği garanti eder (`/parts/:id/qr/ensure`) ve taramayı tamamlar.

### 4.7. Finans ve Risk Akışı

```mermaid
flowchart LR
  dashboard[Dashboard] --> summaryCosts[GET projects/summary/costs]
  dashboard --> summaryYearly[GET projects/summary/yearly]
  projectsTable[Projects Table] --> patchFinancials[PATCH projects/:id/financials]
  scanApi[ScanProductionAPI] --> usage[(device_part_usages)]
  usage --> snapshot[unit/line/currency snapshot]
```

- Tarama kayıtlarında maliyet snapshot yazılır.
- Dashboard hesapları snapshot maliyeti temel alır.
- Risk seviyesi proje kartı/tablosunda renkli badge ile gösterilir.

### 4.8. Auth ve RBAC Akışı

```mermaid
flowchart LR
  loginUi[LoginUI] --> authLogin[POST_auth_login]
  authLogin --> jwtToken[JWTToken]
  jwtToken --> apiCalls[Protected_APIs]
  apiCalls --> roleCheck[Role_Middleware]
  roleCheck --> projectsOps[Projects_And_Financials]
  roleCheck --> scanOps[Scan_And_Revision]
```

- Tüm iş API'leri `Authorization: Bearer` token ile korunur.
- Rol kuralları backend tarafında zorunlu uygulanır:
  - `ARGE`: proje/finans yönetimi
  - `DEPO`: yalnız ilk montaj
  - `TEST`: revizyon + not

### 4.5. Kamera Decode Fallback

- Destekleyen tarayıcılarda `BarcodeDetector` ile canlı decode.
- Desteklenmeyen tarayıcılarda manuel QR/barkod alanı ile aynı API akışı sürdürülür.

### 4.4. Proje Hiyerarşi Akışı

```mermaid
flowchart LR
  projectList[ProjectList] --> deviceList[ProjectDevices]
  projectList --> projectUsedParts[ProjectUsedParts]
  deviceList --> deviceUsedParts[SelectedDeviceParts]
```

- `Projeler` sekmesi sadece proje ve projeye bağlı kullanım parçalarını gösterir.
- Parça oluşturma/QR etiket yazdırma ayrı katalog görünümündedir.
- `Projeler` ekranında proje ve ürün/cihaz oluşturma formları bulunur ve tarama bağlamını besler.

### 4.6. Bağlam Senkronizasyonu ve Revizyon

- Proje/ürün seçimi `Projeler` ve `Tarama` ekranları arasında çift yönlü senkron çalışır.
- Revizyon akışı manuel giriş yerine seçili ürünün kalıcı parça listesinden ilerler:
  - `Kaldır` => `UNMOUNT`
  - `Değiştir` => yeni parça `MOUNT` + eski parça `UNMOUNT`

---

## 5. Konfigürasyon ve Ortamlar

- **Ortam Değişkenleri (Backend)**
  - `PORT`
  - `DB_HOST`
  - `DB_PORT`
  - `DB_NAME`
  - `DB_USER`
  - `DB_PASSWORD`
  - İleride:
    - `JWT_SECRET`
    - `LOG_LEVEL`

- **Ortamlar**
  - `DEV`: Yerel geliştirme (localhost API + 10.0.0.3 DB).
  - `TEST`: Test veritabanı / test API.
  - `PROD`: Canlı ortam.

---

## 6. Ölçeklenebilirlik ve Performans

- **Veritabanı**
  - Önemli alanlara index:
    - `projects (crm_offer_id)`
    - `device_instances (project_id, device_model_id, qr_code_id)`
    - `device_part_usages (device_instance_id, part_id)`
  - Raporlama için gerekirse materialized view ve periyodik refresh.

- **Backend**
  - Stateless tasarım (JWT), yatay ölçeklenmeye uygun.

- **Frontend**
  - Gerekli yerlerde basit cache ve minimal API çağrısı.

---

## 7. Hata Yönetimi ve Loglama

- Backend tarafında global error handler ile tutarlı JSON hata dönüşü.
- Önemli işlemler için uygulama logları (üretim, revizyon, maliyet hesapları).
- Veritabanı tarafında `scan_events` ile tarama bazlı audit izleri.
- Revizyon notları `part_revision_notes` ile kullanıcı/tarih bazlı izlenir.

