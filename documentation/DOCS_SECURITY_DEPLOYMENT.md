## Güvenlik, Dağıtım ve İşletim

Bu doküman, MMS’in güvenlik yaklaşımını, dağıtım senaryolarını ve işletim (operasyon) ile ilgili temel noktaları açıklar.

---

## 1. Güvenlik Tasarımı

### 1.1. Kimlik Doğrulama (Auth)

- İlk sürümde:
  - Basit kullanıcı yönetimi veya mevcut CRM auth mekanizması ile entegrasyon düşünülebilir.
- Orta vadede:
  - JWT tabanlı kimlik doğrulama:
    - Login endpoint: `/api/auth/login`
    - Kullanıcı adı + parola doğrulaması.
    - Başarılı girişte JWT üretilmesi ve frontende gönderilmesi.
  - Korumalı endpoint’lerde:
    - `Authorization: Bearer <token>` header’ı zorunlu.

### 1.2. Yetkilendirme (RBAC)

- Rol bazlı yetki modeli:
  - Örnek roller:
    - `ADMIN`
    - `ENGINEERING`
    - `PRODUCTION`
    - `SERVICE`
    - `MANAGEMENT`
  - Endpoint bazında rol kontrolü:
    - Örnek: `/api/boms` sadece `ENGINEERING` ve `ADMIN`.
    - `/api/scan/production` sadece `PRODUCTION` ve `SERVICE`.

### 1.3. Veri Güvenliği

- Veritabanı bağlantısı:
  - Uygulama sunucusu, sadece gerekli yetkilere sahip bir DB kullanıcısı ile bağlanır.
  - `mms` şeması için:
    - CRUD yetkileri MMS backend kullanıcısında.
  - `public` şeması için:
    - Çoğunlukla `SELECT` (özellikle view’lar için).

- Ağ güvenliği:
  - PostgreSQL portu mümkünse sadece uygulama sunucularına açık olmalı.
  - Dış dünyaya sadece HTTP(S) API portu açılmalı.

---

## 2. Dağıtım Mimarisi

### 2.1. Basit Dağıtım Senaryosu

- **Bileşenler**:
  - API sunucusu (Node.js, Express)
  - PostgreSQL (`10.0.0.3`)
  - Frontend (statik dosyalar: `index.html`, `styles.css`, `app.js`)

- **Çalıştırma**:
  - API:
    - Geliştirme: `npm run dev`
    - Üretim: `npm run start` (veya `pm2` gibi bir process manager ile)
  - Frontend:
    - Aynı sunucuda Nginx/IIS gibi bir web sunucusu üzerinden servis edilebilir.

### 2.2. Gelişmiş Dağıtım (Opsiyonel)

- Container tabanlı mimari:
  - `mms-backend` için Docker imajı.
  - Frontend için ayrı bir Nginx tabanlı Docker imajı.
  - Reverse proxy (Nginx/Traefik) üzerinden yönlendirme.

---

## 3. Ortam Yönetimi

- **Ortam Değişkenleri**:
  - `PORT`
  - `DB_HOST`
  - `DB_PORT`
  - `DB_NAME`
  - `DB_USER`
  - `DB_PASSWORD`
  - İleride:
    - `JWT_SECRET`
    - `LOG_LEVEL`

- **Ortamlar**:
  - `DEV`: Yerel geliştirme, test verileri.
  - `TEST`: Entegre testler, QA ortamı.
  - `PROD`: Canlı ortam.

---

## 4. İzleme ve Loglama

### 4.1. Backend Logları

- Her istek için loglanması önerilen bilgiler:
  - Zaman damgası
  - Kullanıcı kimliği (varsa)
  - HTTP method, URL, durum kodu
  - İşlem süresi

- Hata logları:
  - Stack trace (sadece sunucu tarafında)
  - Kullanıcıya sade hata mesajları

### 4.2. Veritabanı İzlenebilirliği

- `scan_events` tablosu:
  - Tüm tarama olaylarının zaman, kullanıcı, kod değeri, operasyon ve meta verileri ile izlenmesini sağlar.

- Kritik sorgular:
  - Belirli bir parçanın kullanıldığı tüm cihazlar.
  - Belirli bir cihazda kullanılan tüm lotlar/partiler.

---

## 5. Yedekleme ve Kurtarma

- **PostgreSQL yedekleme stratejisi**:
  - Günlük tam yedek (full backup).
  - İsteğe bağlı olarak WAL (write-ahead log) yedekleri ile daha sıkı RPO/RTO.

- **Kurtarma senaryoları**:
  - Tüm veritabanının geri yüklenmesi.
  - Sadece `mms` şemasının farklı ortama taşınması (geliştirme/test amaçlı).

---

## 6. Versiyonlama ve Migration

- Şema değişiklikleri için migration dosyaları:
  - Örn. `backend/sql/migrations/20260302_create_mms_schema.sql`
  - Her değişiklik için yeni bir migration, versiyonlanmış şekilde.

- Uygulama güncellemeleri:
  - Önce DEV ortamında test,
  - Ardından TEST,
  - Son olarak PROD’a rollout.

---

## 7. Tarayıcı ve Cihaz Güvenliği

- Tarayıcıda kamera erişimi:
  - Kullanıcıdan açık izin alınır (`getUserMedia`).
  - HTTPS kullanımı tavsiye edilir (özellikle mobil tarayıcılar).

- Kullanıcı hatalarına karşı koruma:
  - Form validasyonları (hem frontend hem backend).
  - Kritik aksiyonlarda (silme, büyük revizyon değişiklikleri) kullanıcı onayı.

---

## 8. Gelecek Geliştirmeler

- Kurumsal dizin (LDAP/Active Directory) entegrasyonu ile SSO.
- Daha kapsamlı audit log (tüm CRUD işlemleri için önce/sonra kayıtları).
- Kapasite arttıkça:
  - API sunucularının yatay ölçeklenmesi.
  - PostgreSQL için read-replica veya cluster çözümleri.

