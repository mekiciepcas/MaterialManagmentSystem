## API Tasarımı (REST)

Bu doküman, MMS backend API’sindeki temel endpoint’leri, istek/yanıt formatlarını ve iş kurallarını özetler.

---

## 1. Genel İlkeler

- **Taban URL**: `/api`
- **Veri formatı**: JSON
- **Versiyonlama (ileride)**: `/api/v1/...`
- **Kimlik doğrulama** (ileriki faz): HTTP header’da `Authorization: Bearer <token>`
- **Frontend bağlantı stratejisi**:
  - API base URL frontend’de konfigüre edilebilir (`localStorage`).
  - Uygulama açılışında `GET /api/health` ile bağlantı kontrolü yapılır.
  - Ağ/host hatalarında kullanıcıya net bağlantı mesajı gösterilir.
- **Hata formatı** (önerilen):

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Açıklayıcı hata mesajı",
    "details": { "field": "..." }
  }
}
```

---

## 2. Sağlık Kontrolü

### 2.1. GET `/api/health`

- **Amaç**: API ve veritabanı bağlantısının çalıştığını doğrulamak.
- **Yanıt (200)**:

```json
{
  "status": "ok",
  "db": "connected"
}
```

---

## 3. Kimlik Doğrulama

### 3.1. POST `/api/auth/login`

- **Amaç**: Kullanıcı girişi ve JWT üretimi.
- **Gövde**:

```json
{
  "username": "arge",
  "password": "Arge123!"
}
```

- **Yanıt**: `token` ve kullanıcı bilgisi (`role` dahil).

### 3.2. GET `/api/auth/me`

- **Amaç**: Geçerli token ile oturum bilgisi alma.
- **Header**: `Authorization: Bearer <token>`

---

## 4. Projeler

### 3.1. GET `/api/projects`

- **Amaç**: Proje listesini getirir.
- **Query Parametreleri** (opsiyonel):
  - `status`
  - `crmOfferId`
  - `code`
  - `q` (proje no/açıklama arama)
  - `riskLevel`
  - `minProfit`
  - `maxProfit`
  - `page`, `pageSize`
- **Yanıt (200)**:

```json
{
  "items": [
    {
      "id": 1,
      "code": "26-0025",
      "name": "UPS 100kVA - Proje A",
      "crmOfferId": 123,
      "customerId": 45,
      "status": "IN_PROGRESS",
      "startDate": "2026-01-15",
      "endDate": null
    }
  ],
  "page": 1,
  "pageSize": 20,
  "total": 5
}
```

### 3.2. POST `/api/projects`

- **Amaç**: Yeni proje oluşturur.
- **Yetki**: `ARGE`, `ADMIN`
- **Gövde**:

```json
{
  "code": "26-0025",
  "name": "Proje Adı",
  "salesPrice": 1850000,
  "crmOfferId": 123,
  "customerId": 45,
  "startDate": "2026-03-02"
}
```

- **Yanıt (201)**: Oluşturulan proje JSON’u.
- Frontend’de `Projeler` ekranından doğrudan proje oluşturma formu ile kullanılır.

### 3.3. GET `/api/projects/:id`

- **Amaç**: Tek bir projenin detayını getirir.
- **Yanıt (200)**:
  - Proje alanları
  - İleride: cihaz sayısı, toplam maliyet özetleri.

### 3.4. GET `/api/projects/:id/devices`

- Seçilen projedeki ürün/cihaz kayıtlarını getirir.

### 3.5. GET `/api/projects/:id/parts`

- Sadece ilgili projede gerçek kullanımda bulunan parçaları listeler (`device_part_usages` üzerinden).

### 3.6. GET `/api/projects/:id/devices/:deviceId/parts`

- Seçilen proje içindeki belirli cihaza işlenmiş parçaları listeler.
- Yanıtta snapshot maliyet alanları (`unitCostSnapshot`, `lineCostSnapshot`, `currencySnapshot`) yer alır.

### 3.7. PATCH `/api/projects/:id/financials`

- Proje finans/risk alanlarını günceller.
- **Yetki**: `ARGE`, `ADMIN`
- Gövde örneği:

```json
{
  "salesPrice": 1850000,
  "riskLevel": "MEDIUM"
}
```

### 3.8. GET `/api/projects/summary/costs`

- Dashboard için proje bazlı finans özeti döner:
  - `projectTotalCost`
  - `salesPrice`
  - `profit`
  - `profitMargin`
  - `riskLevel`

### 3.9. GET `/api/projects/summary/yearly?year=2026`

- Yıl filtresi ile proje bazlı yıllık finans özetini döner.
- Yanıtta ayrıca `riskSummary` alanı bulunur.

---

## 5. Cihaz Modelleri ve Cihazlar

### 4.1. GET `/api/device-models`

- Cihaz modellerini listeler.

### 4.2. POST `/api/device-models`

- Yeni cihaz modeli oluşturur.

### 4.3. GET `/api/device-models/:id/parts`

- Seçilen cihaz modeline bağlı alt kalem parçaları listeler.

### 4.4. POST `/api/device-models/:id/parts`

- Cihaza parça eşler (varsa günceller).
- Gövde örneği:

```json
{
  "partId": 12,
  "isRequired": false,
  "isRecommended": true,
  "note": "Opsiyonel fan alternatifi"
}
```

### 4.5. DELETE `/api/device-models/:id/parts/:partId`

- Cihaz-parça eşlemesini kaldırır.

### 4.6. GET `/api/devices`

- Cihaz instancelarını listeler.
- Filtreler:
  - `projectId`
  - `deviceModelId`
  - `status`

### 4.7. POST `/api/devices`

- Yeni cihaz instance’ı oluşturur.
- **Yetki**: `ARGE`, `ADMIN`
- `qrCodeId` alanı sistem tarafından otomatik üretilir (örn. `D-00000001`).
- **Gövde**:

```json
{
  "projectId": 1,
  "deviceModelId": 2,
  "serialNo": "SN-001",
  "bomRevisionId": 5
}
```

- Frontend’de `Projeler` ekranında seçili projeye bağlı ürün/cihaz ekleme formu ile kullanılır.

---

## 6. Parçalar ve BOM

### 5.1. GET `/api/parts`

- Parça kartlarını listeler.

### 5.2. POST `/api/parts`

- Yeni parça kartı oluşturur.
- `qrCodeId` alanı backend tarafından otomatik üretilir ve kalıcı olarak saklanır (örn. `P-00000001`).
- Kullanıcıdan manuel `qrCodeId` girişi beklenmez.

### 5.3. GET `/api/parts/search?q=&deviceModelId=`

- Parça arama endpointi (kod/ad bazlı).
- `deviceModelId` verilirse cihaz bazlı önerilen/required bağlamıyla listeler.

### 5.4. POST `/api/parts/:id/qr/ensure`

- Parça için QR kimliği varsa döner, yoksa üretip döner.
- Yanıt örneği:

```json
{
  "id": 12,
  "code": "PR-001",
  "name": "Elektronik Kart",
  "qrCodeId": "P-00000012"
}
```

### 5.5. POST `/api/parts/:id/cost`

- Parça maliyetini günceller ve `part_cost_history` tablosuna tarihsel kayıt ekler.
- Gövde örneği:

```json
{
  "unitCost": 1525.75,
  "currency": "TRY",
  "note": "Tedarikçi fiyat güncellemesi",
  "changedBy": "tech.office"
}
```

### 5.6. GET `/api/parts/:id/cost/history`

- Seçili parçanın tarihsel maliyet kayıtlarını getirir.
- Yanıt örneği:

```json
{
  "part": {
    "id": 12,
    "code": "PR-001",
    "name": "Elektronik Kart",
    "defaultCost": 1525.75
  },
  "items": [
    {
      "partId": 12,
      "unitCost": 1300.0,
      "currency": "TRY",
      "effectiveFrom": "2026-01-10T08:00:00.000Z"
    }
  ]
}
```

### 5.7. GET `/api/boms`

- BOM’ları listeler (model bazlı filtre ile).

### 5.8. POST `/api/boms`

- Yeni BOM tanımı (bir cihaz modeli için).

### 5.9. GET `/api/boms/:id/revisions`

- Bir BOM’a ait revizyonları listeler.

### 5.10. POST `/api/boms/:id/revisions`

- Yeni BOM revizyonu ekler.
- **Gövde**:

```json
{
  "revisionNo": "A",
  "effectiveFrom": "2026-01-01",
  "items": [
    { "partId": 10, "quantity": 4, "positionCode": "KLEMENS1" },
    { "partId": 11, "quantity": 2, "positionCode": "SIGORTA2" }
  ]
}
```

---

## 7. Tarama API’leri

### 6.1. POST `/api/scan/production/start`

- **Amaç**: Üretim taramasına cihaz bazında başlamak.
- **Gövde**:

```json
{
  "deviceQrCode": "D-2026-0001"
}
```

- **Yanıt (200)**:

```json
{
  "device": {
    "id": 10,
    "qrCodeId": "D-2026-0001",
    "projectId": 1,
    "deviceModelId": 2,
    "bomRevisionId": 5
  },
  "bomRevision": {
    "id": 5,
    "revisionNo": "A"
  }
}
```

### 6.2. POST `/api/scan/production/part`

- **Amaç**: Üretim sırasında parça taramak ve kalıcı parça kullanım kaydı oluşturmak.
- **Gövde**:

```json
{
  "projectId": 1,
  "deviceId": 10,
  "partQrCode": "P-000123",
  "operationType": "MOUNT",
  "quantity": 1,
  "revisionNote": "Test sırasında fan değişimi"
}
```

- **İş kuralları (özet)**:
  - JWT kullanıcı bilgisi ile işlem yapan kişi (`used_by`) kaydedilir.
  - `DEPO` rolü sadece revizyonsuz ilk `MOUNT` işlemi yapabilir.
  - `TEST` rolünde `revisionNote` zorunludur.
  - Revizyon notu varsa `part_revision_notes` tablosuna yazılır.
  - `projectId` + `deviceId` bağlamı doğrulanır (cihazın seçili projeye ait olması beklenir).
  - `operationType` sadece `MOUNT`, `UNMOUNT`, `REWORK` olabilir.
  - `quantity` değeri `0`dan büyük olmalıdır.
  - `deviceId` ile cihazın varlığı kontrol edilir.
  - `partQrCode` ile parça bulunur.
  - Cihazın atanmış BOM revizyonu varsa ilgili revizyon satırı eşleştirilmeye çalışılır.
  - Her çağrıda `device_part_usages` tablosuna kayıt yazılır.
  - Kayıt sırasında maliyet snapshot alanları (`unit_cost_snapshot`, `line_cost_snapshot`, `currency_snapshot`) doldurulur.
  - Tarama olayı `scan_events` tablosuna loglanır.
  - Parça QR kodu bulunamazsa `QR_NOT_FOUND` kodu ve `FIND_OR_CREATE_PART_QR` aksiyonu ile frontend'e yönlendirme döner.

- **Yanıt (201)**:

```json
{
  "status": "ok",
  "usageId": 123
}
```

### 6.3. POST `/api/scan/production/commit`

- **Amaç**: Gelecekteki toplu tarama senaryoları için rezerv endpoint.
- **Gövde**:

```json
{}
```

### 6.4. GET `/api/scan/production/revisions?deviceId=`

- **Amaç**: Seçili cihazın revizyon notu geçmişini getirir.
- **Yanıt**: not, kullanıcı, tarih, parça ve operasyon bilgileri.

### 6.5 Tarama Ekranı Davranışı

- Tarama öncesi kullanıcı proje ve ürün/cihaz seçer (zorunlu bağlam).
- Kamera decode destekleniyorsa (`BarcodeDetector`) otomatik okuma yapılır.
- Manuel parça QR giriş alanı kaldırılmıştır; revizyon işlemleri kalıcı listeden `Kaldır/Değiştir` aksiyonlarıyla yürütülür.
- Her başarılı okumada:
  - Anlık tarama listesi güncellenir.
  - Kalıcı ürün parça listesi (`/projects/:id/devices/:deviceId/parts`) yenilenir.
- `Projeler` ve `Tarama` ekranları proje/cihaz bağlamını çift yönlü senkronize eder.

---

## 8. Rapor ve Analiz API’leri

### 7.1. GET `/api/reports/projects/yearly`

- **Amaç**: Yıl bazında proje maliyet özetlerini döner.
- **Parametreler**:
  - `year` (zorunlu)

- **Yanıt**:

```json
{
  "year": 2026,
  "items": [
    {
      "projectId": 1,
      "crmOfferId": 123,
      "totalCost": 50000.0,
      "deviceCount": 12
    }
  ]
}
```

### 7.2. GET `/api/reports/parts/yearly`

- **Amaç**: Bir yıl için parça bazlı tüketim ve maliyet.

---

## 9. Hata Kodları

- **400 – BAD_REQUEST**
  - Validation hataları, eksik alanlar.
- **401 – UNAUTHORIZED**
  - Geçersiz veya eksik token (ileriki faz).
- **403 – FORBIDDEN**
  - Rol/yetki yetersizliği.
- **404 – NOT_FOUND**
  - Proje/cihaz/parça bulunamadı.
- **404 – QR_NOT_FOUND**
  - Taranan QR kodu parça kartlarıyla eşleşmedi (frontend `QR Bul/Oluştur` diyalogunu açar).
- **409 – CONFLICT**
  - Benzersiz alan ihlali, çakışan revizyon.
- **500 – INTERNAL_SERVER_ERROR**
  - Beklenmeyen sunucu hatası.

