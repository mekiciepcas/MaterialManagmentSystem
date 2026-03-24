## CRM Kar/Zarar Sekmesi Entegrasyon Tasarımı

Bu doküman, mevcut CRM/teklif uygulamasındaki **Kar/Zarar** sekmesinin, MMS sisteminden gelecek **gerçek üretim maliyeti** verisi ile nasıl besleneceğini açıklar.

---

## 1. Genel Yaklaşım

- PostgreSQL sunucu: `10.0.0.3`
- Veritabanı: `pricing`
- Şemalar:
  - CRM/teklif tarafı: `public`
  - MMS (üretim/malzeme sistemi): `mms`

**Temel prensip**:

- CRM, Kar/Zarar ekranında:
  - Satış fiyatı ve teklif bilgilerini kendi tablolarından (`public` şeması) okur.
  - Üretim maliyetlerini ise, `mms` şemasındaki bir **view** üzerinden okur.
- Böylece:
  - Teklif / müşteri kaynağı CRM’de kalır,
  - Üretim ve maliyet bilgileri MMS tarafından sağlanır,
  - Tüm veriler aynı veritabanında olduğundan performanslı ve basit bir entegrasyon sağlanır.

---

## 2. Ortak Anahtarlar

- CRM tarafındaki **teklif tablosu** (ör. `public.offers`) için:
  - Anahtar: `offers.id`
- MMS tarafında:
  - `mms.projects.crm_offer_id` alanı ile CRM teklif kaydına referans verilir.

Bu sayede:

- Bir proje kaydı, doğrudan hangi CRM teklifine ait olduğu ile eşleştirilebilir.
- Kar/Zarar ekranında, o teklif için **ilgili üretim maliyetleri** sorgulanabilir.

---

## 3. `mms.v_project_costs` View Taslağı

### 3.1. Amacı

- Proje bazında toplam maliyeti özetleyerek CRM tarafından okunabilir hale getirmek.
- En azından şu bilgileri döndürmesi hedeflenir:
  - `project_id`
  - `crm_offer_id`
  - `total_material_cost`
  - `total_cost` (ileride işçilik/genel giderler eklendiğinde)

### 3.2. Hesaplama Mantığı (Özet)

- `device_instances` → `device_part_usages` → `parts` / `part_lots` join’leri üzerinden:
  - Cihaz bazlı malzeme maliyeti hesaplanır.
  - Proje bazında, ilgili cihazların maliyetleri toplanır.

Kabaca:

- Cihaz maliyeti ≈  
  `SUM(device_part_usages.quantity * COALESCE(part_lots.unit_cost, parts.default_cost))`

- Proje maliyeti ≈  
  `SUM(cihaz maliyetleri)`

View, bu mantığı SQL seviyesinde özetler.

---

## 4. CRM Kar/Zarar Ekranında Kullanım

### 4.1. Mevcut Durum (Özet)

- Kar/Zarar sekmesinde:
  - Teklifin satış fiyatı manuel veya CRM’deki diğer tablolardan okunuyor.
  - Maliyet çoğunlukla manuel giriliyor (amaç: bunu otomatikleştirmek).

### 4.2. Hedef Durum

- Kar/Zarar sekmesinde, **ilgili teklif için**:
  - `current_offer_id` zaten biliniyor.
  - CRM, PostgreSQL’e aşağıdaki gibi bir sorgu atar (mantıksal örnek):

```sql
SELECT
  p.project_id,
  p.crm_offer_id,
  p.total_material_cost,
  p.total_cost
FROM mms.v_project_costs AS p
WHERE p.crm_offer_id = :current_offer_id;
```

- Dönen `total_cost` değeri:
  - Ekranda “Üretim Maliyeti” olarak gösterilir.
  - Satış fiyatı (`sale_price`) ile birlikte kullanılarak:
    - `kar = sale_price - total_cost`
    - `kar_oran = (sale_price - total_cost) / sale_price`
    hesaplanır.

Bu sayede:

- Üretim maliyeti, sahadaki gerçek parça kullanımına göre dinamik olarak oluşur.
- Kar/Zarar ekranı, manuel maliyet girişinden bağımsız hale gelir (isteğe bağlı olarak manuel alan tutulabilir).

---

## 5. Yıl Bazlı ve Diğer Raporlar İçin View’lar

CRM tarafındaki raporlama ekranları, MMS tarafındaki ek view’ları da kullanabilir:

- `mms.v_yearly_project_costs`
  - Kolonlar örneğin:
    - `year`
    - `project_id`
    - `crm_offer_id`
    - `total_cost`
    - `device_count`

- `mms.v_yearly_part_usage`
  - Kolonlar örneğin:
    - `year`
    - `part_id`
    - `total_quantity`
    - `total_material_cost`

Bu view’lar, yönetim tarafında:

- Yıla göre toplam üretim maliyetini,
- En çok kullanılan parçaları,
- Parça bazında yıllık maliyetleri

görmek için kullanılabilir.

---

## 6. Güvenlik ve Yetkilendirme

- PostgreSQL tarafında:
  - `mms` şemasına erişimi olan kullanıcı rolleri tanımlanmalıdır.
  - CRM uygulamasının kullandığı veritabanı kullanıcısına, en azından:
    - `SELECT` yetkisi (view’lar ve ihtiyaç olan tablolar için),
    verilmelidir.

- Uygulama seviyesinde:
  - Kar/Zarar sekmesini görebilen kullanıcı profili, aynı zamanda MMS verilerini de görebilecek şekilde yetkilendirilmelidir (iş kurallarınıza göre).

---

## 7. Entegrasyon Stratejisi Özeti

- **Kısa Vadede**:
  - Doğrudan veritabanı seviyesinde entegrasyon (CRM → `mms.v_project_costs` view’u).

- **Orta/Uzun Vadede**:
  - İstenirse, MMS backend’i üzerinden bir REST API de eklenebilir:
    - Örn. `/api/reports/project-costs?crmOfferId=...`
  - Ancak mevcut plan, doğrudan PostgreSQL view’ları üzerinden entegrasyonu hedefler.

