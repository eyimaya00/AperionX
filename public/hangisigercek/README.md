# Hangisi Gerçek? — AperionX bilim oyunu

Saf HTML5, CSS3 ve JavaScript. Derleme adımı, sunucu, veri tabanı ve dış bağımlılık yoktur.
`index.html` dosyasını açmak yeterlidir; yayında klasörü `/hangisi-gercek/` olarak yükleyin.

## Aşamalar
30 soru 5'er soruluk 6 aşamada oynanır. Sonraki aşamaya geçmek için en az 3 doğru gerekir (`passCorrect`); geçilemeyen aşama tekrar oynanır ve o denemenin puanı silinir.
Aşama boyu `stageSize` ile değişir.

| Geçilen aşama | Unvan |
|---|---|
| 0 | Meraklı Başlangıç |
| 1 | Bilim Meraklısı |
| 2 | Genç Araştırmacı |
| 3 | Bilim Dedektifi |
| 4–5 | Gerçek Avcısı |
| 6 | Bilim Ustası |
| 6, tekrarsız ve 30/30 | Gerçeğin Peşindeki Deha |

## Dosyalar
| Dosya | İçerik |
|---|---|
| `js/questions.js` | 30 soru (PDF'den aktarıldı). Metin düzeltmeleri burada yapılır. |
| `js/game.js` | Oyun mantığı, ekranlar, kayıt, klavye |
| `js/animations.js` | Eğilme, geçiş, sayaç, konfeti |
| `js/share.js` | Paylaşım ve 1080x1920 hikâye görseli |
| `js/sound.js` | Sentezlenen kısa sesler (ses dosyası gerekmez) |
| `js/logos.js` | Hikâye görseli için gömülü logo kopyaları |
| `css/game.css` | Oyun stilleri, `.hg-` sınıfları ile kapsamlı |
| `css/theme-standalone.css` | Yalnızca bağımsız kullanım için site renk değişkenleri |

## Mevcut siteye entegrasyon
1. `index.html` içindeki `OYUN BAŞLANGICI / SONU` arasındaki `div`i, `HG_CONFIG` bloğunu ve `js` dosyalarını (aynı sırayla) sayfanıza ekleyin.
2. `css/game.css` dosyasını ekleyin. `theme-standalone.css` dosyasını **eklemeyin**; sitenin kendi değişkenleri kullanılır.
3. `HG_CONFIG` ayarları:
   - `assetBase`: sayfaya göre `assets/` klasörünün yolu (CSS içindeki font yolları CSS dosyasına göredir).
   - `homeUrl`: "AperionX'e Dön" ve logo bağlantısı.
   - `shareUrl`: paylaşımda kullanılacak kesin adres (boşsa sayfa adresi).
   - `themeStorageKey`: sitenin tema tercihini sakladığı `localStorage` anahtarı.
   - `controlsTarget`: sitede header varsa kontrol düğmelerinin taşınacağı öğe (örn. `#header-actions`). Bu durumda oyun kendi header'ını oluşturmaz.
4. Tema `<html data-theme="dark">` üzerinden okunur. Siteniz temayı farklı yöntemle (ör. `body.dark`) belirtiyorsa uyarlama gerekir.
5. Sitenin yazı tipini kullanmak için: `.hg-app { --hg-font: "Site Fontu", sans-serif; }`

## Kayıtlar (yalnızca tarayıcıda)
`hg:save:v1` yarım kalan / son oyun, `hg:best` en yüksek skor, `hg:sound` ses tercihi.

Inter yazı tipi SIL Open Font License 1.1 ile dağıtılır.
