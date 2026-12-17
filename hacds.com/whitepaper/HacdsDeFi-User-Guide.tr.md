# HacdsDeFi Kullanım Kılavuzu

PC cüzdanı / Android uygulaması / web sürümü için (guncel surum icin indirme sayfasina bakin)

> Bu belge #4000 kontratına karşılık gelir (adres
> `bw2sRCNPw3DsvAyS9o8CeMbJJhQ9NJ37h`, hacds varlık serial 4000,
> pay varlığı serial 4001).
>
> **Bu sürüm oracle'ı, puanlama sertifikalarını ve yöneticiyi kaldırdı.** Artık
> hiçbir servisin sertifika düzenlemesini beklemiyorsunuz ve "yönetici kontratı
> durdurdu" diye bir şey hiç yaşanamaz — o fonksiyon kontratta yok.

---

## Bu kılavuz kimin için

Bu cüzdanı almış, ilk kez açmış ve nereye tıklayacağını bilmeyen biri için.

Kontrat ya da HVM hakkında hiçbir şey bilmediğinizi varsayıyoruz, bilmeniz de
gerekmiyor. Okuduktan sonra hepsini kendiniz yapabilmelisiniz: kurmak, cüzdan
oluşturmak, elmasları hacds'e çevirmek, havuzda takas yapmak, teminatla borç
almak ve başkasına coin göndermek.

Tutarın geçtiği her yerde birim belirtilmiştir. **Hata yapılması en kolay yer burasıdır — lütfen §11'i mutlaka okuyun.**

---

## 1. Hazırlanacak üç şey

**Bir bilgisayar** (Windows 64-bit) **veya bir Android telefon**.

| Platform | Dosya | Not |
|---|---|---|
| PC | `HacdsDeFi-Setup-<surum>-x64-fullnode.exe` | Kurulum paketi, çift tıklayıp kurun |
| PC | `HacdsDeFi-<surum>-x64-fullnode.exe` | Taşınabilir, çift tıklayıp çalıştırın |
| Android | `HacdsDeFi-<surum>-arm64.apk` | "Bilinmeyen kaynaklardan kurulum"a izin vermelisiniz |
| Web | Indirme yok | Tarayicidan `hacds.com/app/` adresini acin; imzalama MoneyNex eklentisiyle yapilir |

PC için ikisinden birini seçin. Telefonlar arm64 olmalı (son yılların tüm yaygın
modelleri).
Web sürümü istemci gerektirmez; ancak **imzalama için MoneyNex tarayici eklentisi**
(Chrome) gerekir. Eklenti olmadan da genel verileri goruntuleyebilirsiniz.

**Sunuculara bağlantı kurabilmek.** Cüzdan zincir verisi saklamaz; iki servise
bağlanır:

| Servis | Adres | Ne yapar |
|---|---|---|
| Düğüm | `node.hacds.com` | Bakiye sorgular, işlem yayınlar, kontrat durumunu okur |
| İndeksleyici | `indexer.hacds.com` | Kredi tasfiyeleri için defter (isteğe bağlı) |

Her iki adres de önceden doldurulmuştur. Ağ çalışıyorsa değiştirilecek bir şey
yok. Değiştirmek isterseniz üstteki alandan düzenleyin.

> **Artık yalnızca iki servis var, oracle yok.** Eski sürümde elmaslar için
> puanlama sertifikası düzenleyen bir servis daha vardı. O tamamen silindi —
> artık kontrat elmas genlerini kendisi okuyup puanlıyor, zincir dışı hiçbir
> adım gerekmiyor.

---

## 2. İlk açılış

### 2.1 PC cüzdanı

Pencere iki bolumden olusur: solda **yan cubuk gezinme**, sagda **ust cubuk + gecerli sayfa**.

```
Yan cubuk                   Ust cubuk: sayfa basligi   [Yenile] [Kilitle] [Ayarlar]
  Cuzdan: Ana sayfa / Varliklar / Protokol / Transferler / Gecmis
  DeFi:   Islem / HACD / Kredi / Fonlar
  Sistem: Araclar / Ayarlar
  Alt: ● baglanti durumu · blok yuksekligi · surum
```

**Ag ayarlari artik ust cubukta degil.** Dugum / indeksleyici / kontrat
Ayarlar → "Dugum ve kontrat" altinda.

Ilk acilista iki sey yapin:

1. Ayarlar → "Dugum ve kontrat" altinda "Test"e tiklayin. Alttaki gunlukte
   `Dugum OK, yukseklik 79xxxx` gorunmelidir. Dugume ulasilamiyorsa once aginizi
   kontrol edin. **Indeksleyiciye ulasilamamasi kullanimi engellemez** — yalnizca
   tasfiye sayfasi biraz yavaslar (bloklari yerel olarak taramaya doner).
2. Kilit acilmadan once de Ana sayfa **genel protokol metriklerini** gosterir
   (havuz fiyati, dolasim, havuz HAC, havuz hacds, ...). Kendi varliklariniz icin
   Ana sayfadaki "Cuzdan olustur / Cuzdan ice aktar / Cuzdan dosyasi ac..."e tiklayin.

### 2.2 Web surumu (hacds.com/app)

"Uygulamayi ac"a tiklayinca **dogrudan konsola girersiniz — once cuzdan baglama sorulmaz**:

- **Cuzdan bagli degilken genel gorunum modu**: protokol sayfasi, havuz verileri,
  dolasim ve kapsama yuklenir; ustte bunu belirten bir not cikar, kisisel alanlarda
  "gormek icin cuzdan baglayin" yazar.
- **Cuzdan yalnizca imzalama gerekince istenir**: takas, borclanma, yatirma, geri
  alma, transfer, fon gibi yazma islemlerine tiklayinca MoneyNex eklentisinden
  yetki istenir; imzalama ve yayin eklentide yapilir.
- Tarayici ozel anahtarinizi saklamaz. **Buyuk tutarlar icin PC cuzdani veya
  Android uygulamasini tercih edin.**

Ust cubukta "Yenile" ve "Cuzdani Bagla" vardir; yerlesim PC cuzdaniyla aynidir
(ayni uc yan cubuk grubu).

---

## 3. Cüzdan oluşturma (veya mevcut birini içe aktarma)

### 3.1 Yeni kullanıcılar: cüzdan oluşturma

"Cüzdan oluştur"a tıklayın ve bir parola belirleyin.

**En az 8 karakter; kaybederseniz kurtarılamaz.** Cüzdan dosyası şifrelenip bu
makinede saklanır; "kurtarma" özelliği yok, müşteri hizmetleri yok, arka kapı
yok. Bir kâğıda yazın — yalnızca bilgisayarda tutmayın.

Oluşturma bitince adresinizi (`1` ile başlar, yaklaşık 34 karakter) gösterir.

**Hemen yedekleyin.** Cüzdanı geri yüklemenin **yalnızca iki** yolu vardır:
keystore dosyasını dışa aktarmak (önerilir — şifrelidir, parolanız gerekir) veya
özel anahtarı dışa aktarmak (düz metin, daha yüksek risk). Anımsatıcı yoktur ve
sunucu tarafında yedek yoktur — yerel cüzdan dosyası kaybolduysa, uygulama
kaldırıldıysa ve daha önce dışa aktarmadıysanız bu para geri alınamaz.

### 3.2 Mevcut cüzdanlar: iki içe aktarma yöntemi

| Yöntem | Ne zaman kullanılır |
|---|---|
| Keystore dosyası | **Önerilir.** PC ve Android uyumludur; biçim aynıdır (`hacds-keystore v1`) |
| Özel anahtar | Elinizde eski bir özel anahtar varsa veya hızlı içe aktarma istiyorsanız (düz metin — güvenli tutun) |

> ⚠ Bu cüzdan **anımsatıcıyı desteklemez** (12 kelimelik kurtarma yoktur).
> Varlıklarınızı anımsatıcıyla yönetiyorsanız cüzdanı başka bir yerde oluşturup
> **özel anahtarını** içe aktarın.

### 3.3 Birden fazla cüzdan yönetimi

"Cüzdan yönetimi"ne tıklayarak bu makinedeki tüm cüzdanları görürsünüz. Geçiş
yapma, yeniden adlandırma ve silme hep buradadır.

---

## 4. Kilit açıldıktan sonra ne görürsünüz

Sol yan cubukta uc grup vardir (web surumuyle ayni):

```
Cuzdan   Ana sayfa · Varliklar · Protokol · Transferler · Gecmis
DeFi     Islem (Takas / Likidite) · HACD · Kredi · Fonlar
Sistem   Araclar · Ayarlar
```

| Sayfa | Icerik |
|---|---|
| Ana sayfa | Kilit acildiktan sonra: dort kisisel KPI (HAC / alinacak hacds / eldeki hacds / kontrat ici HAC puani) + hizli eylemler + son islemler |
| Varliklar | Varlik karti + "adreslerim" tablosu (bakiyeler yalnizca "Bakiyeleri Yenile"de sorgulanir) + HACD ozeti |
| Protokol | Genel veri: dolasim ve yakim / AMM havuzu / ucretler ve kasa / kredi ozeti |
| Kredi | Ustte 6 maddelik kredi durumu cubugu + borclan / geri ode / teminat ekle |
| Gecmis | Tum islemleriniz; Tumu / Havuz islemleri / HACD ile filtrelenir |
| Ayarlar | Dugum ve kontrat, dil, yakinlastirma, cuzdan yonetimi, anahtar disa aktarma, gunlugu gor |

Ust cubukta **Varliklari Yenile / Kilitle / Ayarlar** vardir. Kasa sayfasi yalnizca
4001 tutuyorsaniz veya yatirim yaptiysaniz gorunur (bkz. bolum 9).

---

## 5. Bu veriler nasıl okunur

### 5.1 Ana sayfa KPI'lari ve Varliklar sayfasi

| Öğe | Anlamı |
|---|---|
| HAC | Cüzdanınızda doğrudan harcayabileceğiniz HAC |
| HACD | Elinizde tuttuğunuz elmas adedi |
| hacds (kota) | **Kontrat içindeki** kayıtlarda duran, henüz zincire alınmamış hacds |
| hacds (zincirde) | Kendi adresinizde zaten duran standart varlık |

**Gerçekten sahip olduğunuz her şey, iki hacds rakamının toplamıdır.**

### 5.2 Protokol sayfasi (genel veri)

| Öğe | Anlamı |
|---|---|
| Havuz HAC / havuz hacds | AMM havuzunun iki tarafındaki rezervler |
| Referans fiyat | Kontratın tasfiye değerlemesinde kullandığı düzleştirilmiş fiyat |
| Kullanım oranı | Verilen borç / verilebilir borç; %50'nin üzerinde yeni borç alınamaz |

### 5.3 Kredi sayfasi durum cubugu

**En önemli sütun sağlık değeridir:**

| Gösterim | Durum | Ne olur |
|---|---|---|
| > 10000 | Güvenli | Hiçbir şey olmaz |
| = 10000 | Tehlikeli | Tam tasfiye çizgisinde |
| < 10000 | Tasfiye edilebilir | Herkes sizi her an tasfiye edebilir |
| < 10500 | Derin su | Tasfiyeci devralabilir (`DEEP_TRIGGER_BPS = 10500`) |
| < 9000 | Derin tehlike | **Tüm borç** tek seferde kapatılabilir (`DEEP_WATER_BPS = 9000`) |

**Bu iki eşik aynı şey değildir, karıştırmayın:**

- **10500 (%105)** bir "teminat değeri / borç" karşılaştırmasıdır; tetiklendiğinde
  tasfiyeci %3 indirimle devralır
- **9000 (%90)** bir "sağlık" değeridir; altına düşünce tasfiye "borcun yalnızca
  bir kısmı" kısıtına tabi olmaz ve tüm pozisyon tek işlemde kapatılabilir

Kontrattaki sabitler `DEEP_TRIGGER_BPS = 10500` ve `DEEP_WATER_BPS = 9000`'dir;
ikisi de mevcuttur.

**Ödemesiz süre yoktur.** %160 teminat oranının altına düşünce, önceden
bildirim yapılmadan her an tasfiye edilebilirsiniz.

---

## 6. Her işlem aynı adımları izler

Ne yaparsanız yapın akış aynıdır:

```
Parametreleri doldur → "İşlem oluştur"a tıkla → önizlemeye bak → "Yayınla"ya tıkla → zincire girmesini bekle
```

**Önizleme alanı şunları gösterir**: eylem, bayt boyutu, ücret, imza özeti.

**Yayından sonra üç olası sonuç**:

| Sonuç | Anlamı |
|---|---|
| `ret:0` | Bellek havuzuna ulaştı, **henüz zincirde değil** |
| Zincire girdi | Bakiyeler değişir |
| Hata | Günlüğe bakın; sorun sade dille açıklanır |

**Bloklar yaklaşık 300 saniye sürer.** Başarılı yayın anında etki demek değildir;
cüzdan otomatik olarak birkaç kez yeniden yoklar (15/45/90/180/320 saniye).

---

## 7. Yaygın işlemler nasıl yapılır

### 7.1 Elmasları hacds'e çevirme (en sık kullanılan)

1. "HACD" sayfasina tiklayin
2. "Elmaslarımı yükle"ye tıklayın
3. **Yatırmak istediğiniz elmasları işaretleyin** — aynı anda çok sayıda
   işaretleyebilirsiniz, en fazla 200
4. "Toplu yatır ve çevir"e tıklayın

**Tek işlem, tek imza, en fazla 200 elmas.** Bu sürümün en büyük değişikliği:
eski sürüm işlem başına yalnızca 1 tane yatırabiliyordu.

Arayüz basılacak hacds miktarını gösterir: **1 puan = 100 milyon hacds**.

> **Not**: yatırdıktan sonra aldığınız şey **kontrat içinde bir kota (due)**,
> henüz zincir üstü varlık değil. Zincir üstü cüzdanınıza almak için 7.2'ye bakın.

### 7.2 hacds'inizi elinize alma

"Fon" sayfasina tiklayin → "hacds al" → tutarı girin → oluştur → yayınla.

**hacds'i gerçekten adresinize taşıyan adım budur.** Aldıktan sonra standart bir
zincir üstü varlık olur; Hacash varlıklarını destekleyen herhangi bir cüzdana
veya borsaya gönderebilirsiniz.

### 7.3 Kontrata HAC yatırma / çekme

"Fon" sayfasinda:

| İşlem | Ne yapar |
|---|---|
| HAC yatır | Cüzdandaki HAC → kontrat içi HAC kredisi (likidite eklemek, borç ödemek için) |
| HAC çek | Kontrat içi kredi → cüzdan |
| hacds yatır | Zincirdeki hacds → kontrat içi kota (likidite eklemek, teminat için) |
| hacds al | Kontrat içi kota → zincire |

**Ayrımı koruyun**: kontrat içindeki "kredi", zincirdeki "varlık"tır. İkisi aynı
şey değildir. AMM ve kredi işlemlerinin ikisi de **kontrat içindeki** kısım
üzerinde çalışır.

### 7.4 Havuzda takas (AMM)

"Takas" sayfasi, iki yon:

| İşlem | Ne girilir |
|---|---|
| HAC → hacds | Giren HAC (birim: HAC) |
| hacds → HAC | Giren hacds (birim: adet) |

Girdikten sonra alt kısım **ne kadar alacağınızı** ve **güncel havuz fiyatını**
gerçek zamanlı gösterir.

**Kayma koruması**: `min_out` almayı kabul ettiğiniz en az miktardır; `0` =
sınırsız. Piyasa dalgalıyken bir sayı girmeniz, birinin önünüze geçmesini
önlemek için iyi olur.

### 7.5 Likidite ekleyip ücret kazanma

"Likidite" sayfasi.

HAC tarafındaki miktarı girin; **hacds tarafı havuz içi orandan otomatik hesaplanır**. Bu, oranı yanlış kurup paranızı boşa vermenizi önlemek içindir.

| Öğe | Açıklama |
|---|---|
| Ücret paylaşımı | İşlem ücretlerinin **%80'i LP'lere**, %20'si kasaya |
| Geri alma ücreti paylaşımı | Geri alma ücretlerinin **%80'i de LP'lere** |
| Geçici kayıp | Var. Her AMM'in doğasında vardır |
| Kredi riski | Havuzdaki HAC'in %30'u borç olarak verilir; en kötü durumda bu %30'u kaybedersiniz |

**Havuzdan çıkmak iki adımdır**: önce "LP ödüllerini al", sonra "likiditeyi çek".
Cüzdan bunu sizin için iki işleme böler; siz bir kez tıklarsınız.

> Neden bölünüyor? Tek işlem ana ağdaki `resource` kova üst sınırına çarpıyor
> (6.102 > 6.100). Bu, gerçek testte karşılaştığımız bir tuzak; kontrat
> değiştirilemediği için yalnızca cüzdan tarafında bölünebiliyor.

### 7.6 Teminatla borç alma

"Kredi" sayfasi.

1. Önce "Teminat ekle" — teminat olarak verilen şey **kontrat içindeki hacds kotasıdır**
2. Sonra "Borç al", en fazla teminat değerinin yarısı kadar

**Giriş alanlarının altında gerçek zamanlı gösterilir**: mevcut borç üst
limitiniz, bu işlemin gerektirdiği teminat ve güncel teminat değeri. Deneme
yanılma yok.

**Faiz değişkendir**: kullanım %0 → %2, %35 → %6, %50 → %46.

**Ödeyemezseniz tasfiye edilirsiniz.** Ödemesiz süre yok. Öneriler:
- Tamamına kadar borç almayın (%30–%40 borç almak, sınıra dayanmaktan çok daha
  rahattır)
- Sağlık %150 civarına gelince teminat ekleyin
- Kredi sayfasindaki durum cubugundaki sagligi izleyin; zincir ustu tasfiyeyle **ayni
  fiyatı** kullanır

### 7.7 Başkasına coin gönderme

"Transfer" sayfasi, dort tur:

| Tür | Açıklama |
|---|---|
| HAC gönder | Zincirdeki HAC |
| hacds gönder | Zincirdeki hacds varlığı |
| HACD gönder | Elmaslar, aynı anda birden fazla olabilir |
| Diğer varlık | serial + miktar girin |

> hacds'in serial'ı **4000**, payın (HACDS-SHARE) serial'ı **4001**'dir.
> Eski sürümdeki 2000 / 3000'i yazmayın — o iki varlık seti geçersizdir; karşı
> taraf bunlarda bir değer tanımaz, yani göndermek boşa gider.

### 7.8 HACD sayfasi: elmasları görme, toplu işlemler

"HACD" sayfasinin ust ve alt olmak uzere iki bolumu vardir:

**Üst yarı: yatırma**
- Elmaslarımı yükle → işaretle → toplu yatır
- İşlem başına en fazla 200

**Alt yarı: geri alma**
- Havuz elmaslarını yükle → birini seç → geri al
- **Geri alma seferde yalnızca bir elmas**

> Neden geri alma toplu yapılamıyor? Geri alma, her elmas için "seçme primi"ni
> ayrı ayrı hesaplamak zorundadır (yüksek puanlı elmaslar daha pahalıdır) ve
> toplu işlem yarıda başarısız olursa geri alma mantığı yükseltilemeyen bir
> kontratta fazla risklidir. Cüzdan seçiminizi sizin için birkaç işleme böler;
> siz bir kez tıklarsınız.

---

## 8. Gelişmiş özellikler (kullanmasanız da olur)

### 8.1 Salt okunur sorgu

"Araclar" sayfasi → "Salt okunur sorgu". Kontratın herhangi bir salt okunur
fonksiyonunu doğrudan çağırıp dönüş değerine bakabilirsiniz. Sorun giderirken
çok işe yarar.

### 8.2 Atomik işlemler

Birden fazla eylem tek işlemde birleştirilir: ya hepsi başarılı olur ya da hepsi
başarısız. Protokol üst sınırı 200 eylemdir.

### 8.3 Çevrimdışı imzalama (soğuk/sıcak ayrımı)

"Araclar" sayfasi → "Çevrimdışı imzalama":

1. Soğuk taraf (ağa bağlanmayan makine): parametreleri girin, oluşturun, imzalayın
2. QR kod veya dosya olarak çıkarın
3. Sıcak taraf (ağa bağlı makine): kodu okutun veya dosyayı yükleyin, yayınlayın

**Özel anahtar hiçbir aşamada ağa dokunmaz.** Hacash işlemlerinde nonce yoktur ve
zaman damgası süresi yoktur; çevrimdışı imzalanmış bir işlem ne kadar beklerse
beklesin yayınlandığında geçerli kalır.

### 8.4 Tasfiye / kapatma

"Araclar" sayfasi → "Tasfiye". Tasfiye edilebilir tüm adresleri ve sağlıklarını
listeler.

Tasfiyede para var: başkasının borcunu ödersiniz ve "ödenen tutar + %5" değerinde
teminat alırsınız. Normal tasfiye tek seferde karşı tarafın borcunun en fazla
yarısını işler.

### 8.5 Depolama anahtarlarını yenileme (operasyon)

"Araclar" sayfasi → "Yenile".

Hacash kontrat durumu kira ödemek zorundadır ve anahtarların süresi dolar.
**Herkes anahtar yenileyebilir ve ödül alabilir (anahtar başına 0,07 HAC)**.
Keeper tam olarak böyle çalışır.

Sıradan kullanıcılar bunu dert etmeyebilir — projenin keeper'ı otomatik yeniler.

---

## 9. Kasa temettüleri (pay sahiplerinin mutlaka okuması gereken bölüm)

**serial 4001 (HACDS-SHARE)** tutuyorsanız, cüzdan otomatik olarak altın renkle
vurgulanmis bir **"Kasa temettuleri"** sayfasi ekler.

### 9.1 En önemli şey: tutmak ≠ temettü almak

**4001'i cüzdanınızda taşımak size otomatik temettü kazandırmaz. Faiz işlemeye başlaması için onu mutlaka kontrat B'ye yatırmanız gerekir.**

Neden böyle tasarlandı? Kullanıcı A, 4001'i kullanıcı B'ye devrettiğinde bu işlem
zincirde kontratın hiç yanından geçmez — kontrat bunu göremez. "Satışın olduğu
anda" hesaplama yapamaz; bu yüzden tek yol sizden **aktif olarak yatırma
yapmanızı** istemektir. Böylece paylar kontrat defterine (`sh:<adresiniz>`) girer
ve ancak o zaman kontrat sizi tanır.

Sayfa bunu net bicimde ayirir:

| Alan | Anlamı |
|---|---|
| Cüzdanda tutulan | Cüzdanınızda hâlâ kaç pay var |
| Yatırılmış (faiz işliyor) | Temettüye gerçekten katılan pay adedi |
| Yatırılmamış (faiz işlemiyor) | Hâlâ cüzdanınızda duran, **temettü almayan** paylar |

**"Yatirilmamis > 0" oldugu surece** sayfanin altinda, bu kısmın temettüye
katılmadığını söyleyen belirgin bir uyarı ve bir "Hemen yatır" düğmesi çıkar.

### 9.2 Üç adımlı işlem

**① Yatırma**

"Hemen yatır"a tıklayın → pay adedini girin → onaylayın.

⚠ Onay penceresi size açıkça şunu söyler: **bu işlem N payı kasa kontratına
aktaracak; aktarıldıktan sonra cüzdan bakiyenizde görünmeyecek, ama yine de
size ait olacak ve dilediğiniz zaman geri alınabilecek.**

Bu bir transferdir, "mevduat" değildir. Paylar cüzdan bakiyenizden çıkıp kontrat
defterine girer. Sahiplik değişmez.

**② Temettünün birikmesini bekleyin**

Protokol geliri (AMM ücret payı, kredi faizi payı vb.) kasa kontratı B'de
(`duEkx1E3owCP2VhTq6LzvLUGeMJpjZXm4` — bakiyesini ve dağıtım geçmişini
herhangi bir Hacash tarayıcısında görebilirsiniz)
toplanır:

```
100 HAC geldi
  ├─ 20 HAC → kira rezervi (yalnızca keeper'ın depolama kirasını ödemek için)
  └─ 80 HAC → tüm yatırımcılara pay oranında dağıtılır
```

Temettü, payınızın "toplam yatırılmış" içindeki oranına göre hesaplanır. Ne kadar
çok yatırırsanız ve ne kadar erken yatırırsanız, o kadar çok alırsınız.

**③ Al ve çek**

"Al ve çek"e tıklayın, tek adımda biter:

```
claim()                  → artışı due defterinize işler (para hâlâ kontratta)
TransferHacFromTo(B→siz) → para gerçekten cüzdanınıza gelir
```

İki adımın da yapılması gerekir. **Yalnızca claim'e tıklarsanız para kontratta
kalır ve cüzdan bakiyeniz değişmez.**

⚠ **Sayfadaki "toplam cekilebilir" degeri claimden sonra degismez** — çünkü
artış "hesaplanmamış"tan "hesaplanmış, çekilmeye hazır"a geçer; toplam aynı
kalır. Bu bir hata değildir.

### 9.3 Yatırımı geri alma

Paylarınızı geri almak istiyorsanız "Yatırımı geri al"a tıklayın. Kontrat şunu
yapar:

1. Önce o ana kadarki temettünüzü hesaplar
2. Sonra payları defterden düşer
3. 4001 cüzdan bakiyenize döner

Sıra tersine çevrilemez — önce hesapla, sonra payı düş; böylece çıkmadan önceki
temettünüzden tek kuruş eksilmez.

### 9.4 Yaygın yanlış anlamalar

| Belki şöyle sanıyorsunuz | Gerçek |
|---|---|
| 4001 tutmak temettü getirir | ❌ Yatırmanız gerekir |
| Yatırınca paylar elden gider | ❌ Yalnızca kontrat defterine taşınır, dilediğiniz an geri alabilirsiniz |
| claim'e tıklayınca para hesaba geçer | ❌ Çekme adımı da gerekir |
| claim'den sonra sayının değişmemesi hatadır | ❌ "Hesaplanmamış" "çekilmeye hazır"a dönmüştür |
| Almazsam süresi dolar | ❌ Temettü kontratta kayıtlı kalır, geri alınmaz |

### 9.5 Almaya gelmeyi unutursam kaybolur mu?

Hayır. Temettü `due:` defterinizde kayıtlı kalır.

Ama bir koşul var: **defter anahtarını birinin yenilemesi gerekir.** Kontratın
depolama anahtarları kiralıktır ve süresi dolunca silinir. Projenin keeper'ı
sizin için otomatik yeniler (347 günde bir), yani normal koşullarda bunu
dert etmenize gerek yok.

Daha güvende olmak isterseniz, **arada bir gelip "Al ve çek"e tıklayın** — bu
işlem aynı zamanda anahtarınızı da yeniler.

---

## 10. Pay devri (OTC atomik işlem)

4001'i başkasına satmak istiyorsanız, "Kasa temettuleri" sayfasinin en altindaki
**"Pay devri"** alanını kullanın.

### 10.1 Neden iki kişinin imzası gerekiyor

Tek bir işlem hem "sizin pay vermenizi" hem "onun para vermesini" içerir; iki
tarafın da kabul etmesi gerekir. Hacash'in kuralı **imza sayısının imzalayan
sayısına eşit olması**dır, dolayısıyla:

```
Siz (satıcı) işlemi oluşturur + imzalarsınız
        ↓
    İşlem gövdesini ona gönderirsiniz (WeChat / e-posta / QR kod hepsi olur)
        ↓
O, kendi cüzdanıyla bu işlemi "tercüme eder" ve içeriğini görür
        ↓
    Doğru olduğunu onaylar + kendi imzasını ekler
        ↓
      Yayınlanır; iki tarafın varlıkları aynı anda değişir
```

**İşlem ya tamamen gerçekleşir ya da tamamen geri alınır.** "Payı verdim ama
parayı almadım" durumu olamaz.

### 10.2 Satıcı ne yapar

1. "Pay devri" alanında "Pay satıyorum"u seçin
2. Pay adedini ve karşı tarafın adresini girin
3. Karşılığını seçin (en fazla 3 tür: HAC / zincirdeki varlık / HACD elması)
4. "İmza bekleyen işlem oluştur"a tıklayın
5. "Özel anahtarımla imzala"ya tıklayın → "imzalar tamamlanmadı" uyarısı gelir;
   işlem gövdesini kopyalayıp ona gönderin

### 10.3 Alıcı ne yapar (önemli)

**Önce iyice bakın, sonra imzalayın.** Bu bölüm, tüm özelliğin en kritik
kısmıdır.

1. "Pay devri" alanındaki "Başkasının işlem gövdesini doğrula"yı açın
2. Karşı tarafın gönderdiği işlem gövdesini yapıştırın
3. "Bu işlemi tercüme et"e tıklayın
4. **Her satırı kontrol edin**:
   - "Ödeyeceğiniz" tutar doğru mu
   - "Alacağınız" pay adedi doğru mu
   - **Alıcı adresi siz misiniz** (bu satır vurgulanır; siz değilseniz kırmızı
     uyarı çıkar)
5. Doğruladıktan sonra "Karşı tarafın işlem gövdesine imzamı ekle"ye tıklayın
6. İmzalar tamamlanınca otomatik olarak yayınlanır

⚠ **Tercüme etmeden imzalamanıza izin verilmez** — bu, kör imzalamayı önlemek
için konulmuş katı bir sınırdır.

### 10.4 ⚠ İşlem gövdesinin geçerlilik süresi yoktur

En çok dikkat edilmesi gereken nokta bu:

**İmzalayıp işlem gövdesini karşı tarafa verdikten sonra bu işlem her an
yayınlanabilir ve geri alınamaz.**

Zincirde "son kullanma zamanı" diye bir alan yoktur. Bu yüzden:

- Yalnızca tamamen güvendiğiniz kişilerle OTC yapın
- Görüşmeler bozulursa karşı tarafa işlem gövdesini hemen yok ettirin
- "Bir bakayım" diye imzalamayın

---

## 11. ⚠ Sayılar nasıl okunur (hata yapılması en kolay bölüm)

### 11.1 hacds yalnızca bir adettir

**Bu sürümde hacds ondalık 0'dır — 1 bir tane demektir, kesir yoktur.**

Bakiyeler, havuz, teminat ve giriş alanları hep aynı sayıyı gösterir.

```
70 hacds göndermek istiyorsanız → giriş alanına 70 yazın
```

> **Eski sürümden farklı!** Eski sürüm (#2000) ondalık 8'di; giriş alanına atom
> yazılıyordu ve 70 için `7000000000` girmek gerekiyordu. **Bu sürümde 1e8 ile
> çarpmayın.**

### 11.2 HAC de bir adettir

Etikette "(HAC)" yazan her yerde, 10 HAC yatırmak için `10` girin.

**İstisna**: zincir üstü transfer sayfasında HAC tutarları `1:248` biçiminde
yazılır (`1:248` = 1 HAC). Bu Hacash'in tutar yazım biçimidir; giriş alanındaki
varsayılan değerin biçimine uyup değiştirmeniz yeterli.

> `a:b` = a × 10^(b−248). Yani `5:249` = 50 HAC, 5,0038 değil.

### 11.3 Karşılaştırma tablosu

| Yaptığınız işlem | Girilecek birim | Örnek |
|---|---|---|
| Likidite ekleme — HAC tarafı | HAC | `1` |
| Likidite ekleme — hacds tarafı | adet | havuz içi orandan **otomatik hesaplanır** (sabit değer değil) |
| Takas — giren HAC | HAC | `1` |
| Takas — giren hacds | adet | `100000000` |
| Teminat ekleme | adet | `100000000` |
| Borç alma / ödeme | HAC | `0.5` |
| hacds gönderme | adet | `100000000` |
| HAC gönderme (zincirde) | `değer:mantis` | `1:248` |

**Bir cümle unutmayın**: hacds adet alır, HAC HAC adedi alır (zincir üstü
transferler hariç).

### 11.4 Neden karıştırmak kolay

HAC ile hacds'in ölçekleri farklıdır:

- **HAC** zincirde zhu'dur, 1 HAC = 1e8 zhu; arayüzde HAC kullanılır
- **hacds** zincirde doğrudan adettir, 1 = 1 tane

Yani `add_liquidity(hac_amt, ds_amt)` fonksiyonunun iki parametresi farklı
birimlerdedir: biri zhu, diğeri hacds adedi. 1e8 katı hata yapmanın en kolay
olduğu yer burasıdır — ilk yatırımda biz de bir kez yaptık.

---

## 12. Bir sorun çıkarsa ne yapmalı

### 12.1 Önce günlük alanına bakın

Tüm işlemlerin sonucu ve başarısızlık nedeni alttaki günlük alanına yazılır.
**Hatalar sade dille yazılır**: önce sorunun ne olduğu, sonra öneri gelir.

### 12.2 Yaygın hatalar

| Gördüğünüz | Ne anlama gelir | Ne yapmalı |
|---|---|---|
| Yetersiz bakiye | Kontrat içi kredi yetersiz | Once "Fon" sayfasindan yukleme yapin |
| `resource gas limit exceeded` | Tek kovanın gas sınırı aşıldı | Birkaç işleme bölün; **gas_max'ı artırmak işe yaramaz** |
| `compute gas limit exceeded` | Aynı şey | Birkaç işleme bölün |
| `CallNotExist(51)` | Kontratta bu fonksiyon yok | Yönetici fonksiyonlarının tamamı silindi, tıklamayı bırakın |
| `NotFindContract` | O adreste kontrat yok | Adres yanlış yazılmış (bu turun kontratı `bw2sRC…`) |
| `StorageNotActive` | Depolama anahtarının süresi dolmuş | "Araclar" sayfasinden yenileyin |
| `state changed` | Bu sırada zincirdeki durum değişti | Yeniden deneyin |
| `sandbox_per_ip_concurrency_exceeded` | Eşzamanlılık sınırı aşıldı | Birkaç saniye bekleyip yeniden deneyin (düğüm IP başına 2 eşzamanlıya izin verir) |
| Ağ hatası | Servise ulaşılamıyor | Düğüm adresini ve ağınızı kontrol edin |

### 12.3 Yayın başarılı ama bakiye değişmedi

Bu normaldir. Bloklar yaklaşık 300 saniye sürer. Biraz bekleyip "Varlıkları
yenile"ye tıklayın.

### 12.4 Arayüz yazısı çok küçük / çok büyük

Ayarlar → "Arayuz" → "Yakinlastirma": `−` / `+` ile ayarlayin, `⟲` sifirlar.
Dil degistirme de buradadir.

### 12.5 Gunluk nerede

Ayarlar → "Cuzdan" → "Gunlugu gor". PC cuzdaninda gunluk normalde kapali bir
cekimedir; gerektiginde acin.

---

## 13. Güvenlik notları

1. **Dışa aktardığınız keystore dosyasını veya özel anahtarı çevrimdışı saklayın, parolayı da unutmayın.**
   Kurtarma özelliği yok, müşteri hizmetleri yok. Bu cüzdanda anımsatıcı yoktur;
   parolayı kaybedip daha önce dışa aktarmadıysanız para gider.
2. **Tüm birikiminizi içine koymayın.** Kontrat yükseltilemez; bir hata
   bulunursa düzeltilemez.
3. **Tek nokta, payların kimde olduğudur.** Kontratta çekim fonksiyonu yok,
   dolayısıyla kimse varlıklarınızı alamaz; kasa geliri yatırılmış paylara göre
   otomatik dağıtılır (§9'a bakın) ve dağıtım kod tarafından garanti edilir,
   kimse müdahale edemez. Ancak **10.000 adet 4001'in tamamı şu anda projenin
   elinde, onlar tarafından dağıtılıyor** — onlara güvenmeniz gereken tek yer
   burasıdır: ne kadar pay tutuyorlarsa, o kadar temettü hakkına sahipler.
4. **Yönetici yok.** Hiç kimse kontratı durduramaz, parametreleri değiştiremez
   veya hesabınızı donduramaz. Bu, fonksiyon listesinden doğrudan
   doğrulanabilir.
5. **Resmi ekip size asla önce yazmaz.** Sizden "cüzdanınızı doğrulamanızı" veya
   "anımsatıcınızı göndermenizi" isteyen herkes dolandırıcıdır.
6. **Çevrimdışı imzalamada özel anahtar hiçbir aşamada ağa dokunmaz.** Soğuk
   makinenin kalıcı olarak bağlantısız tutulması en iyisidir.

---

## 14. Bazı terimlerin sade açıklaması

| Terim | Sade anlatım |
|---|---|
| **hacds** | Elmasları kontrata yatırdıktan sonra aldığınız token; 1 puan elmas = 100 milyon |
| **HAC** | Hacash ana parası, yani harcanabilen para |
| **HACD** | Elmaslar; kontrata yatırınca hacds alırsınız |
| **due / kota** | Kontrat kayıtlarında sizin adınıza yazılı hacds, henüz zincire alınmamış |
| **AMM** | Otomatik piyasa yapıcılığı: tek havuz, herkes gelip takas yapar, fiyat kendi kendine ayarlanır |
| **LP** | Likidite sağlayıcı — havuza para koyup ücret kazanan kişi |
| **Kayma** | İşleminizin fiyatı ne kadar ittiği; büyük işlemlerde kayma daha büyük |
| **Teminat oranı** | Teminat değeri ÷ borç; %200 borç çizgisi, %160 tasfiye çizgisi |
| **Sağlık** | Teminat oranının başka bir yazımı; 10000 = tam tasfiye çizgisinde |
| **Tasfiye** | Borcunuzu ödeyemiyorsunuz, başkası sizin yerinize öder ve teminatınızın bir kısmını alır |
| **Derin su** | Teminat değeri borcun %105'inin altına düşmüş (`DEEP_TRIGGER_BPS`); tasfiyeci devralabilir |
| **Derin tehlike** | Sağlık 9000'in altına düşmüş; borç tek seferde kapatılabilir (`DEEP_WATER_BPS`) |
| **hcut** | Aşırı batık borç durumunda küresel küçülme katsayısı; yalnızca düşer, yükselmez |
| **keeper** | Kontratın kirasını otomatik yenileyen ve ödül alan kişi; herkes çalıştırabilir |
| **Referans fiyat** | Kontratın değerlemede kullandığı düzleştirilmiş fiyat; spot fiyattan farklıdır, manipülasyona dayanıklıdır |
| **Atomik işlem** | Birden fazla işlemin tek işlemde paketlenmesi; ya hepsi olur ya hiçbiri |

---

## 15. Bir dakikalık hızlı başvuru (yanınızda bulundurun)

```
Elmas yatırma:  HACD sayfasi → elmaslarımı yükle → işaretle (en fazla 200) → toplu yatır
hacds alma:     Fon sayfasi → hacds al → miktar gir → yayınla
Takas:          Takas sayfasi → yön seç → miktar gir → oluştur → yayınla
Likidite ekle:  Likidite sayfasi → HAC tarafını gir → hacds otomatik dengelenir → oluştur → yayınla
Borc alma:      Kredi sayfasi → teminat ekle → borç al → oluştur → yayınla
Transfer:       Transfer sayfasi → tür seç → adres ve miktar gir → oluştur → yayınla

Birimler:  hacds adet alır (1 = 1 tane)
           HAC HAC adedi alır (zincir üstü transferlerde 1:248)
           1e8 ile çarpmayın!

Tasfiye çizgisi: %160 teminat oranı, ödemesiz süre yok
Sağlık:          10000 = tehlikeli, > 10000 güvenli
Bloklar:         yaklaşık 300 saniye
```

---

*Bu belge, `HacdsDeFi3000.fitsh` kontratının kesinleşmiş sürümüne, ana ağın ikinci dağıtımına (2026-11-18) karşılık gelir.*
