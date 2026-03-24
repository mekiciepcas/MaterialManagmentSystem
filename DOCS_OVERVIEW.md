## 1. Proje Tanımı ve Hedefler

Bu doküman, Material Management System (MMS) için genel iş hedeflerini ve kapsamı tanımlar.

**Amaç**:

- UPS / redresör / inverter gibi cihazların:
  - Üretim hazırlık,
  - Üretim (montaj),
  - Saha revizyonu
  süreçlerinde kullanılan tüm parçaları **QR/barkod ile izlemek**.
- Her proje ve cihaz için:
  - Kullanılan parçaları ve revizyon geçmişini kaydetmek,
  - Otomatik maliyet hesabı yapmak,
  - Yıl/proje/cihaz bazında analizler ve raporlar üretmek.
- Mevcut CRM/teklif uygulamasındaki **Kar/Zarar** ekranını, bu sistemden gelen **gerçek üretim maliyeti** ile beslemek.

**Teknolojiler (hedef)**:

- Frontend: HTML, CSS, JavaScript (tarayıcı kamera erişimi ile QR/barkod okuma)
- Backend: Node.js (Express veya NestJS), REST/JSON API
- Veritabanı: PostgreSQL  (sunucu: `10.0.0.3`, veritabanı: `pricing`, şema: `mms`)

---

## 2. Kapsam (Fonksiyonel Özellikler)

- **Proje Yönetimi**
  - Proje oluşturma, listeleme, filtreleme
  - Proje → CRM teklifi bağlantısı (`crm_offer_id`)

- **Cihaz Yönetimi**
  - Proje altında cihaz örnekleri (device instances) oluşturma
  - Her cihaz için benzersiz QR kod üretimi

- **Parça Yönetimi**
  - Parça kartları (parça kodu, açıklama, birim, maliyet, QR/barkod ID)
  - İsteğe bağlı lot/seri takibi

- **BOM ve Revizyon Yönetimi**
  - Cihaz modeli için BOM tanımı
  - Zaman içinde değişen BOM revizyonlarının takibi

- **Üretim Sürecinde QR/Barkod Tabanlı Parça Tüketimi**
  - Cihaz QR’si + parça QR/barkodları ile montaj takibi
  - BOM uyumluluğu kontrolü

- **Saha Revizyonu**
  - Cihaz QR’si üzerinden kullanılan parçaların ve revizyon geçmişinin görülmesi
  - Eski parça / yeni parça ilişkisi ile revizyon kaydı

- **Maliyet Hesabı**
  - Parça / lot bazlı birim maliyet
  - Cihaz bazında toplam maliyet
  - Proje bazında toplam maliyet

- **Raporlama ve Analiz**
  - Yıl/proje/cihaz/komponent bazlı raporlar
  - CRM Kar/Zarar ekranına veri sağlama (view’lar üzerinden)

---

## 3. Kullanıcı Rolleri ve Yetkiler

- **Admin**
  - Tüm modüllere erişim
  - Kullanıcı ve rol yönetimi

- **Mühendislik / Teknik Ofis**
  - Cihaz modeli, BOM ve BOM revizyon yönetimi
  - Mühendislik raporları

- **Üretim**
  - Üretim tarama ekranı
  - Cihaz tamamlama

- **Depo**
  - Parça ve lot kartları görüntüleme
  - Stok hareketleri (ileriki faz)

- **Servis**
  - Saha revizyon ekranları
  - Cihaz geçmişi inceleme

- **Yönetim**
  - Özet dashboard
  - Proje/cihaz/yıl bazlı maliyet ve kârlılık raporları

---

## 4. Mimari Genel Bakış

- **Katmanlar**
  - UI (web arayüzü – HTML/CSS/JS)
  - API (Node.js – REST/JSON)
  - Veritabanı (PostgreSQL)

- **Veritabanı Organizasyonu**
  - Mevcut CRM/teklif tabloları: `public` şeması
  - Bu proje için yeni şema: `mms`
  - Ortak varlıklar (müşteri, teklif) CRM tarafında tutulur; MMS tarafı bunlara `crm_offer_id`, `customer_id` ile bağlanır.

---

## 5. Fazlar ve Yol Haritası (High-Level)

- **Faz 1 – MVP**
  - `mms` şeması ve temel tablolar
  - Proje / cihaz / parça CRUD
  - BOM + tek revizyon desteği
  - Üretim tarama ekranı (cihaz + parça)
  - Proje ve cihaz bazlı maliyet hesaplama
  - CRM Kar/Zarar için `mms.v_project_costs` view’u

- **Faz 2 – Gelişmiş Revizyon & Raporlama**
  - Gelişmiş BOM revizyon yönetimi, revizyon karşılaştırmaları
  - Yıl bazlı detaylı raporlar
  - Dashboard ve grafikler

- **Faz 3 – Entegrasyon ve Otomasyon Geliştirmeleri**
  - Daha sıkı ERP/CRM entegrasyonu
  - Otomatik veri akışları, tetikleyiciler
  - İşçilik ve genel giderleri kapsayan daha karmaşık maliyet modeli

