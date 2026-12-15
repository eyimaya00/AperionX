# APERIONX Dijital Dergi

PDF sayılarını 3D sayfa çevirmeyle okutan dergi platformu. Node.js sunucusu, SQLite veritabanı,
PDF.js ve StPageFlip kullanır. Harici hesap veya servis gerekmez.

## Çalıştırma

Node.js 22.13 veya üstü gerekir.

    npm install
    npm start

Terminalde yazan **kurulum kodu** ile `http://localhost:3000/yonetim` adresinde ilk yönetici
hesabını açın, ardından "Yeni dergi ekle" ile PDF yükleyin. Sayfa sayısı ve kapak otomatik hazırlanır.

`.env` dosyası kendiliğinden okunmaz. Ayarlar için `.env.example` dosyasını `.env` adıyla kopyalayıp
`node --env-file=.env server/index.js` ile başlatın.

## Yayına alma

Sunucunun **kalıcı diski** olmalıdır (VPS, ya da kalıcı birim eklenmiş Railway, Render, Fly.io).
Yalnızca statik dosya sunan hizmetler (Netlify, Vercel, GitHub Pages) uygun değildir.

- HTTPS kullanın ve ters vekil arkasında `TRUST_PROXY=1` verin (oturum çerezi "Secure" olur).
- nginx kullanıyorsanız `client_max_body_size 160m;` ekleyin, yoksa büyük PDF yüklenemez.
- `DATA_DIR` klasörünü yedekleyin: veritabanı, PDF'ler ve kapaklar oradadır.
- Docker: `docker build -t aperionx-dergi . && docker run -p 3000:3000 -v aperionx:/data aperionx-dergi`
  (kurulum kodu için `docker logs`).

## Okuyucu kısayolları

| Tuş | İşlev |
| --- | --- |
| ← → , Page Up/Down | Sayfa çevir |
| Home / End | İlk / son sayfa |
| + - 0 | Yakınlaştır, uzaklaştır, sıfırla |
| F | Tam ekran |
| T | Sayfa önizlemeleri |

Fareyle köşeden sürükleyin, dokunmatik ekranda kaydırın, iki parmakla büyütün.

## Yapı

    server/        API, oturum, yükleme ve veritabanı
    public/css/    tema renkleri base.css başındadır
    public/js/     pages/ (ana sayfa, keşfet, yönetim), reader/ (okuyucu)
    test/          sunucu güvenlik ve yayın kuralları testleri (npm test)

Parolasını unutan bir yöneticinin hesabını başka bir yönetici kaldırıp yeniden ekleyebilir.
E-posta ile parola sıfırlama yoktur.
