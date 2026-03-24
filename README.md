## Material Management System (Üretim & Maliyet Takibi)

Bu proje, UPS / redresör / inverter gibi cihazların **üretim, revizyon ve maliyet takibini** QR/barkod tabanlı olarak yapmayı hedefleyen web tabanlı bir malzeme yönetim sistemidir.

- **Frontend**: HTML, CSS, JavaScript (tarayıcı üzerinden kamera ile QR/barkod okuma)
- **Backend**: Node.js (Express/NestJS), REST API
- **Veritabanı**: PostgreSQL (`pricing` veritabanı, `mms` şeması)

Sistem, mevcut CRM/teklif uygulamanızdaki **Kar/Zarar** sekmesiyle PostgreSQL üzerinden entegre olacak şekilde tasarlanmıştır.

### Dokümantasyon

Projenin analiz ve tasarım dokümantasyonları aşağıdaki `.md` dosyalarında tutulmaktadır:

- `DOCS_OVERVIEW.md` – Genel proje tanımı, hedefler, roller, fazlar
- `DOCS_DATA_MODEL.md` – Veri modeli, tablolar, ilişkiler
- `DOCS_QR_WORKFLOWS.md` – Üretim ve saha revizyonu için QR/barkod algoritmaları
- `DOCS_INTEGRATION_CRM.md` – CRM Kar/Zarar sekmesi ve raporlama entegrasyonu

Geliştirme ilerledikçe, kurulum, çalıştırma ve teknik detaylar bu `README.md` içerisinde güncellenecektir.

