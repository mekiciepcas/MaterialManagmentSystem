## QR/Barkod Kullanım Algoritmaları

Bu doküman, üretim ve saha revizyon süreçlerinde QR/barkodların nasıl kullanılacağını, sistemin hangi adımları izleyeceğini tarif eder.

---

## 1. Ortak Kavramlar

- **Cihaz QR Kodu**:
  - İçerik: `device_instances.qr_code_id`
  - Kullanım: Cihazı benzersiz olarak tanımlar; üretim ve saha işlemlerinin giriş noktasıdır.

- **Parça QR/Barkodu**:
  - İçerik: Temel olarak `parts.qr_code_id`
  - İsteğe bağlı: Lot/seri bazlı takip varsa, ek olarak `part_lots` üzerinden de ilişkilendirilebilir.

- **Tarama Olayı (Scan Event)**:
  - Her kamera/okuyucu işlemi, `scan_events` tablosunda kayıt altına alınır (isteğe bağlı ama önerilir).

---

## 2. Üretim Montaj Akışı

Bu akış, bir cihazın fabrika ortamında montajı sırasında kullanılan parçaların kaydı içindir.

### 2.1. Adım Adım Akış

1. **Operatör Girişi**
   - Operatör; üretim tarama ekranına giriş yapar, kendi kullanıcı bilgisi ile oturum açar.

2. **Cihaz QR’sini Tarama**
   - Operatör, üretimini yapacağı cihazın QR kodunu kameraya okutur.
   - Sistem:
     - `qr_code_id` üzerinden `device_instances` kaydını bulur.
     - İlgili `project`, `device_model` ve `bom_revision` bilgilerini çeker.
     - Cihazın mevcut durumunu kontrol eder (örn. `PLANNED` veya `IN_PROGRESS`).

3. **Operasyon Tipi Seçimi**
   - Operatör, ekrandan operasyon tipini seçer:
     - `Montaj (MOUNT)`
     - `Sökme (UNMOUNT)`
     - `Revizyon / Yeniden İşleme (REWORK)`

4. **Parça Taraması**
   - Operatör, kullanacağı (veya sökeceği) parçaların QR/barkodlarını birer birer okutur.
   - Her taramada sistem:
     - `parts.qr_code_id` üzerinden ilgili parça kaydını bulur.
     - İlgili BOM revizyonunda bu parça için bir satır (`bom_revision_items`) olup olmadığını kontrol eder.
       - **Var ise**:
         - Parçanın miktar ve pozisyon bilgilerinin BOM ile uyumlu olup olmadığına bakar.
       - **Yok ise**:
         - Uyarı verir; iş kuralına göre onay mekanizması (mühendis onayı vb.) tasarlanabilir.
     - Kullanılan parçayı geçici bir listeye ekler.

5. **Onay ve Kaydetme**
   - Operatör, tüm parçaları taradıktan sonra işlemi onaylar.
   - Sistem:
     - Her parça için `device_part_usages` tablosuna kayıt açar.
     - İsteğe bağlı olarak ilgili `part_lots` kayıtlarının stok miktarını günceller.
     - `scan_events` tablosuna; cihaz, parçalar ve operasyon tipini içeren bir özet kayıt yazar.

6. **Cihaz Durum Güncellemesi**
   - İş kuralına göre:
     - Belirli bir montaj adedi veya testlerin tamamlanmasıyla cihaz `IN_PROGRESS` → `COMPLETED` durumuna çekilebilir.

---

## 3. Saha Revizyon Akışı

Bu akış, sahada çalışan servis personelinin cihazlar üzerinde yaptığı parça değişikliklerini kayıt altına almak içindir.

### 3.1. Adım Adım Akış

1. **Cihaz QR’sini Tarama**
   - Servis personeli, sahadaki cihazın üzerindeki QR kodu okutur.
   - Sistem:
     - İlgili `device_instance` kaydını bulur.
     - Cihazın daha önceki parça kullanımı ve revizyon geçmişini çeker.

2. **Mevcut Durumu Görüntüleme**
   - Ekranda:
     - Cihaz bilgileri (proje, model, seri no),
     - Kullanılan parçalar listesi (BOM’a göre ve fiili kullanım),
     - Eski revizyonlar ve yapılan değişiklikler gösterilir.

3. **Revizyon İşlemi Seçimi**
   - Personel, yapmak istediği işleme göre:
     - Eski parçayı sökme (`UNMOUNT`),
     - Yeni parça takma (`MOUNT`),
     - Ya da komple revizyon seti seçer.

4. **Eski Parçayı Tarama (Varsa)**
   - Sökülen parça mevcutta taranabiliyorsa (etiket duruyorsa):
     - Eski parça QR/barkodu taranır.
     - Sistem, ilgili `device_part_usages` kaydını bulur ve bu kaydı `UNMOUNT` ile ilişkilendirir veya yeni bir kayıt açar.

5. **Yeni Parçayı Tarama**
   - Yeni takılan parça QR/barkodu taranır.
   - Sistem:
     - `parts` ve varsa `part_lots` üzerinden yeni parçayı bulur.
     - `device_part_usages` tablosuna `MOUNT` operasyonu ile yeni bir kayıt ekler.
     - Gerekirse stoktan düşer.

6. **Revizyon Kaydının Tamamlanması**
   - Sistemde, eski ve yeni parça ilişkisi raporlama amaçlı tutulabilir:
     - Örn. aynı cihaz ve aynı pozisyon için eski parça → yeni parça eşlemesi.
   - `scan_events` tablosunda bu revizyon olayı loglanır.

---

## 4. Tarayıcı Tarafında QR/Barkod Okuma

### 4.1. Teknoloji Seçimi

- Tarayıcı kamerasına erişim:
  - `navigator.mediaDevices.getUserMedia({ video: true })`
- Kod çözme için JavaScript kütüphaneleri:
  - Barkod için: **QuaggaJS** (açık kaynak)
  - QR için: **jsQR** veya **ZXing JS**
- Gerekirse ileride kurumsal SDK’lara (Scandit, Dynamsoft vb.) geçiş yapılabilecek şekilde soyutlama katmanı tasarlanmalıdır.

### 4.2. Genel Frontend Akışı

1. Kamera yetkisi istenir.
2. Video akışı `<video>` elementine bağlanır.
3. Belirli aralıklarla canlı görüntüden kare alınır (`<canvas>` üzerinden).
4. Alınan kare, seçilen okuma kütüphanesine verilir.
5. Başarılı okuma olduğunda:
   - Okunan kod değeri backend’e gönderilir (ör. `/api/scan/production` veya `/api/scan/service`).
6. Backend, okunan değeri yorumlar ve ilgili iş akışını tetikler.

---

## 5. Hata Yönetimi ve Kullanıcı Geri Bildirimi

- **Okuma Hataları**
  - Kod algılanamadığında kullanıcıya sade bir uyarı gösterilir (örn. “Kod okunamadı, lütfen daha yakından deneyin”).
  - Hata sayısı fazla ise (örn. ardışık 5 deneme) kullanıcıya:
    - Işık, mesafe veya etiket kalitesi hakkında yönlendirme verilebilir.

- **Geçersiz Kod**
  - Kod formatı sistemde kayıtlı değilse (ör. veritabanında karşılığı yoksa):
    - “Tanımsız kod” mesajı gösterilir.
    - Hata, `scan_events` tablosunda loglanır (debug için).

- **BOM Uyumsuzluğu**
  - Taranan parça, ilgili BOM revizyonunda öngörülmeyen bir parça ise:
    - Kullanıcıya uyarı gösterilir.
    - İş kuralına göre:
      - İzin verilmeyebilir,
      - Yalnızca loglanabilir,
      - Ya da mühendis onayı gerektiren bir süreç tetiklenebilir.

---

## 6. Güvenlik ve İzlenebilirlik

- Her tarama işlemi, kim tarafından ve ne zaman yapıldığı ile birlikte tutulmalıdır:
  - `scan_events.scanned_by`
  - `scan_events.scanned_at`
- Üretim ve revizyon işlemleri, geriye dönük denetim (audit) için sorgulanabilir olmalıdır:
  - “Bu cihazda hangi parçalar kullanıldı?”
  - “Bu parçanın kullanıldığı tüm cihazları listele.”
  - “Belirli bir tarih aralığında, hangi parçalar hangi projelerde tüketildi?”

