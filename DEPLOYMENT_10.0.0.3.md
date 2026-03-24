# MMS Sunucuya Taşıma Rehberi (10.0.0.3)

Bu rehber, MMS uygulamasını **10.0.0.3** sunucusuna taşıyıp ortak kullanıma açmak için gereken adımları özetler.

---

## Özet – Erişim Adresleri

| Bileşen | Adres | Açıklama |
|---------|-------|----------|
| **Web arayüzü** | `http://10.0.0.3:8080` | Kullanıcılar bu adresi tarayıcıda açar |
| **API (Backend)** | `http://10.0.0.3:4000` | Frontend otomatik olarak bu adresi kullanır |

> **Not:** Frontend, `hostname` üzerinden API adresini otomatik belirler. Kullanıcı `http://10.0.0.3:8080` adresine girdiğinde API istekleri `http://10.0.0.3:4000/api` adresine gider.

---

## 1. Sunucuya Dosyaları Kopyalama

Proje klasörünü 10.0.0.3 sunucusuna kopyalayın. Örnek hedef: `C:\MMS` veya `/opt/mms` (Linux).

**Gerekli klasörler:**
- `backend/` – API sunucusu
- `frontend/` – Web arayüzü (index.html, app.js, styles.css vb.)

---

## 2. Veritabanı Hazırlığı

PostgreSQL 10.0.0.3:5432 üzerinde çalışıyorsa:

1. `pricing` veritabanının var olduğundan emin olun
2. `backend/sql/schema_mms.sql` dosyasını çalıştırın
3. Varsa migration dosyalarını sırayla uygulayın

---

## 3. Backend (API) Kurulumu

```bash
cd backend
npm install
```

**Ortam değişkenleri** – `.env` dosyası oluşturun veya sistem ortam değişkenlerini ayarlayın:

```
PORT=4000
DB_HOST=10.0.0.3
DB_PORT=5432
DB_NAME=pricing
DB_USER=admin
DB_PASSWORD=***şifreniz***
JWT_SECRET=güvenli-bir-anahtar
```

**Başlatma:**
- Geliştirme: `npm run dev`
- Üretim: `npm run start` veya **pm2** ile sürekli çalıştırma

**pm2 ile sürekli çalıştırma (önerilir):**
```bash
npm install -g pm2
pm2 start src/index.js --name mms-api
pm2 save
pm2 startup   # Sunucu açılışında otomatik başlatma
```

---

## 4. Frontend (Web Arayüzü) Yayınlama

Frontend statik dosyalardır. Aşağıdaki yöntemlerden birini kullanın.

### Seçenek A: Caddy ile Tek Adres (Önerilen)

Caddy hem frontend hem API’yi tek adreste birleştirir. `Caddyfile` örneği:

```
:8080 {
    # API isteklerini backend'e yönlendir
    handle /api/* {
        reverse_proxy 127.0.0.1:4000
    }
    # Diğer tüm istekleri frontend'e
    handle {
        root * ./frontend
        file_server
    }
}
```

Bu yapıda kullanıcılar sadece `http://10.0.0.3:8080` adresini kullanır; `/api` istekleri otomatik backend’e gider.

### Seçenek B: Basit HTTP Sunucu (Node.js)

```bash
cd frontend
npx serve -l 8080
```

veya **pm2** ile:
```bash
npx serve frontend -l 8080
pm2 start "npx serve frontend -l 8080" --name mms-frontend
```

### Seçenek C: Nginx

```nginx
server {
    listen 8080;
    server_name 10.0.0.3;
    root /path/to/frontend;
    index index.html;
    location /api/ {
        proxy_pass http://127.0.0.1:4000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }
    location / {
        try_files $uri $uri/ /index.html;
    }
}
```

### Seçenek D: IIS (Windows Server)

1. Yeni bir site oluşturun, fiziksel yol `frontend` klasörü
2. Port 8080’de dinleyin
3. URL Rewrite ile `/api/*` isteklerini `http://127.0.0.1:4000` adresine yönlendirin

---

## 5. Firewall ve Ağ Kontrolü

10.0.0.3 sunucusunda şu portların açık olduğundan emin olun:

| Port | Amaç |
|------|------|
| 4000 | Backend API (sadece localhost’tan erişilebilir olabilir; Caddy/Nginx proxy kullanıyorsanız) |
| 8080 | Web arayüzü – **ağdaki diğer bilgisayarlardan erişilebilir olmalı** |

Windows Firewall örneği:
```powershell
netsh advfirewall firewall add rule name="MMS Web" dir=in action=allow protocol=TCP localport=8080
```

---

## 6. Test

1. Sunucuda backend’in çalıştığını kontrol edin: `http://10.0.0.3:4000/api/health`
2. Aynı ağdaki başka bir bilgisayardan tarayıcıda açın: `http://10.0.0.3:8080`
3. Giriş yapın (varsayılan: admin / Admin123!)
4. Sol alt köşedeki sunucu adresinin `http://10.0.0.3:4000/api` olduğunu doğrulayın

---

## 7. Ortak Kullanım İçin Özet

| Adım | Yapılacak |
|------|-----------|
| 1 | Projeyi 10.0.0.3’e kopyalayın |
| 2 | Veritabanını kurun (schema_mms.sql) |
| 3 | Backend’i başlatın (port 4000), pm2 ile sürekli çalıştırın |
| 4 | Frontend’i yayınlayın (port 8080) – Caddy/Nginx/serve |
| 5 | Firewall’da 8080 portunu açın |
| 6 | Kullanıcılara adresi verin: **http://10.0.0.3:8080** |

---

## 8. Alan Adı ile Erişim (Opsiyonel)

`epc.mms.local` kullanmak isterseniz:

1. Caddy’yi `epc.mms.local` için yapılandırın
2. Kullanıcı bilgisayarlarının `hosts` dosyasına ekleyin: `10.0.0.3 epc.mms.local`
3. Erişim adresi: `http://epc.mms.local:8080` (veya Caddy’de 80 portu kullanıyorsanız `http://epc.mms.local`)

---

## Sorun Giderme

| Sorun | Olası Çözüm |
|-------|-------------|
| "Bağlantı reddedildi" | Backend çalışıyor mu? `pm2 list` veya `netstat -an \| findstr 4000` |
| API’ye ulaşamıyor | Frontend’in API adresi doğru mu? Sol alt köşe ayarlarından kontrol edin |
| CORS hatası | Backend’de `cors()` middleware kullanıldığından emin olun |
| Kamera çalışmıyor | HTTPS gerekebilir; `http://` ile çoğu tarayıcıda çalışır |
