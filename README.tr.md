# HacdsDeFi

[简体中文](README.zh.md) | [English](README.md) | [Türkçe](README.tr.md)

hacds, Hacash ana agi uzerinde calisan bir DeFi protokoludur: bir HVM kontrati, zincir disi bir indeksleyici ve soguk/sicak ayrimli bir cuzdan konsolu.

## Tek ariza noktasi yok

> Bu protokolun merkezi sunucu bagimliligi ve Admin Key yoktur. hacds.com yalnizca kuresel olarak hizlandirilmis web arayuzlerinden biridir.
> Bu site coker, sansurlenir veya ele gecirilirse, hemen acik kaynakli PC masaustu istemcimizi indirin.
> Hacash ana agi blok uretmeye devam ettigi ve en az bir acik kaynakli PC cuzdani calistigi surece,
> kontrat keeper depolama anahtarlarini otomatik yeniler ve takas ile borclanma kesintisiz calisir.
> Size teslim ettigimiz sey bir web sitesi degil, herhangi bir sunucuda yeniden hayata dondurebileceginiz tam bir dugumdur.

**Bunun anlami:**

- Web sitesi yalnizca bir giris noktasidir — kapatin, protokol calismaya devam eder
- Sunucu tarafi kodun tamami (dugum / indeksleyici / derleme servisi / keeper) acik kaynaklidir; herkes kendi servisini calistirabilir
- Kontratta hicbir yonetici fonksiyonu yoktur — biz de onu degistiremeyiz veya kapatamayiz
- Keeper izin gerektirmez — herkes anahtarlari yenileyip protokolu ayakta tutabilir

Bakiniz **[Kaynaktan yeniden uretim](从源码重现项目.md)** (Cinizce).

> **Guncel surum: #4000, 2026-11-18'de ana aga dagitildi.**
> Eski #2000 (yazit tasarimi) ve ilk #3000 turu kullanimdan kaldirildi — asagidaki "Eski surumler" bolumune bakin.
> Eski kaynak `v2000-legacy` git etiketi altinda saklanmaktadir, yalnizca referans icindir.

## Indirme

| Platform | Dosya | Not |
|---|---|---|
| PC | `HacdsDeFi-Setup-<surum>-x64-fullnode.exe` | Kurulum paketi, tam dugumu icerir |
| PC | `HacdsDeFi-<surum>-x64-fullnode.exe` | Kurulumsuz surum |
| Android | `HacdsDeFi-<surum>-arm64.apk` | arm64; bilinmeyen kaynaklardan kuruluma izin vermelisiniz |

Guncel surum icin [Releases](../../releases/latest) sayfasina bakin. Kaynaktan da derleyebilirsiniz:

```bash
cd wallet-app && npm install && npm start
```

## Temel parametreler

| Oge | Deger |
|---|---|
| Varlik | hacds (serial **4000**, ondalik **0**) |
| Arz | 5.963.298.700.000.000 (sabit; basim fonksiyonu yoktur) |
| Kontrat adresi | `bw2sRCNPw3DsvAyS9o8CeMbJJhQ9NJ37h` (nonce=5, **dagitildi**) |
| Kasa temettu kontrati B | `duEkx1E3owCP2VhTq6LzvLUGeMJpjZXm4` (nonce=4, `TREASURY` burayi gosterir) |
| Pay varligi | HACDS-SHARE (serial **4001**, arz 10.000, ihracci dagitici adresidir) |
| Dagitici | `15fv6cNEapTNqYhigMPr38pC1XRKn3Wh5q` |
| Yonetici | **Yok** (kontrat degistirilemez, duraklatilamaz, kendini imha edemez) |
| Oracle | **Yok** (kontrat elmas genlerini zincirden okur ve kendisi puanlar) |

Tam parametreler icin beyaz kitabin [Ek A](Whitepaper/HacdsDeFi-Whitepaper.tr.md) bolumune bakin; her sayi kontrat kaynagindaki bir sabittir.

### Eski surumler

| Surum | serial | Kontrat adresi | Durum |
|---|---|---|---|
| #2000 (yazit tasarimi) | 2000 | `VKNwXFFMCEn9XfMrhyHhd5rHqBnEyM3m1` | Kullanimdan kaldirildi; tum kullanici varliklari geri alindi |
| #3000 (ilk ana ag turu) | 3000 / 3001 | `T1A8kaeWqK6wMUw5UMHCA6tMQ1iBdECyH` | Gecersiz; pay ihraci parametreleri yanlis girildi, paylar kilitlendi |
| **#4000 (guncel)** | **4000 / 4001** | `bw2sRCNPw3DsvAyS9o8CeMbJJhQ9NJ37h` | **Calisiyor** |

> ⚠️ #3000'in neden gecersiz sayildigi kayda deger: pay varligi ihrac edilirken
> `issuer` kasa kontrat adresine ayarlanmisti. Hacash'in `AssetCreate` fonksiyonu
> arzi **dogrudan ihraccinin bakiyesine yazar ve hicbir kontrat kancasi tetiklemez** —
> yani zincir uzerindeki bakiye 10.000 okurken kontratin `sh:` pay defteri 0'da kaldi
> ve `PermitAsset` hicbir zaman transfer izni vermedi. Paylar bir daha hareket edemedi.
> serial yeniden kullanilamaz, bu yuzden her sey yeni numaralarla yeniden dagitilmak zorunda kaldi.
> Tam kayit beyaz kitap §5.2'de.
> **Ders: `issuer` "varlik nerede dogdu" sorusunu yanitlar, "onu kim yonetiyor" sorusunu degil.**

## Dizin yapisi

| Yol | Icerik |
|---|---|
| `hacds_exchange/HacdsDeFi3000.fitsh` | Kontrat A kaynagi (fitsh, HVM uzerinde calisir).<br>Dosya adi #3000'den kalmistir; icerik #4000'dir |
| `hacds_exchange/vault.fitsh` | Kontrat B kaynagi (kasa temettu) |
| `hacds_exchange/_build_v30/` | Kontrat A derleme ciktilari (deploy.json / contractmap / manifest) |
| `hacds_exchange/_build_vault/` | Kontrat B derleme ciktilari |
| `hacds_exchange/score_sum.rs` | Puanlama cekirdegi kaynagi (RV64IM) |
| `hacds_exchange/score_sum_opt.hcf1` | Onceden derlenmis optimize cekirdek (2.026 B, **dagitilan budur**) |
| `hacds_exchange/HacdsDeFi3000-经济设计-定稿.md` | Ekonomik tasarim (kullaniciya yonelik) |
| `hacds_exchange/发行参数-正式.md` | Dagitim parametreleri |
| `hacds_exchange/indexer/` | Zincir disi indeksleyici + keeper + islem derleme servisi |
| `wallet-app/` | Cuzdan + DeFi konsolu (Electron) |
| `android-app/` | Cuzdan + DeFi konsolu (Android, yerel Kotlin/Compose) |
| `hacds.com/` | Web sitesi (statik site + Cloudflare Worker ters vekil) |
| `Whitepaper/` | Beyaz kitap, kullanici kilavuzu, RPC belgeleri (zh / en / tr, md + pdf) |
| `安全审计/` | Yayin oncesi guvenlik denetimi raporlari ve calisma belgeleri |
| `hacds_exchange/oracle/` | Eski oracle kaynagi (#2000 arsivi, **#4000 tarafindan kullanilmaz**) |

### Onceden derlenmis cekirdek neden varsayilan

Islem boyutu siniri `max_tx_size = 16.384` bayttir (derleme zamani sabiti).
`score_sum.rs` kaynaktan derlendiginde 3.700 B'lik bir cekirdek cikar ve dagitim
islemini 17.872 B'ye tasir — sinirin uzerinde. Onceden derlenmis `score_sum_opt.hcf1`
yalnizca 2.026 B'dir ve 16.200 B'lik bir cikti uretir. Ikisi **algoritmik olarak esdegerdir** —
585 test durumu (n=1 sinir, rastgele n=2..8, n=200 tam yuk) birebir ayni sonucu verir.

Cekirdegi kendiniz yeniden derlemek icin: `sh build-v3000.sh --rebuild-kernel` (siniri asabilir).

## Bilesenler

**Kontrat** (`HacdsDeFi3000.fitsh`)

Tek bir kontrat dort yetenegi tasir:

- **AMM**: hacds ↔ HAC sabit carpim, %0,5 ucret (%80 LP'lere / %20 rezerve)
- **HACD basimi**: elmas yatirarak hacds basimi; genler zincirden okunur ve 5 boyutta puanlanir, **%100 indirimsiz**
- **Borclanma**: hacds teminatiyla HAC borclanma, %50 LTV, %160 tasfiye cizgisi, kullanima gore degisen faiz %2–%46
- **Kasa**: ucret toplama; herkes supurmeyi tetikleyebilir

**Yonetici yok**: hic kimse kontrati duraklatamaz, parametre degistiremez veya kullanici varliklarini tasiyamaz.
Parametreler derleme zamani sabitleridir ve dagitimdan sonra degistirilemez.

**Kotu borc**: alti katmanli selale (rezerv → kasa → LP odulleri → LP anaparasinin %30'u → global hcut → defisit).
Asiri durumlarda tum yatirimcilar oransal paylasir; **hcut yalnizca dusebilir, yukselemez**.

**Indeksleyici** (`hacds_exchange/indexer/hacds_indexer.py`)

Kontrat adresleri numaralandiramaz, bu yuzden zincir disi bir defter bloklari tarayarak olusturulur.
Cuzdanlara `GET /watchlist` sunar; ayrica isletim ekibinin "kontrat ici puanlar vs gercek zincir bakiyesi"
izlemesi icin `/backing` sunar.

**Keeper** (`hacds_keeper.py`)

Defter depolama anahtarlarinin izinsiz yenilenmesi. Hacash kontrat depolamasinin bir kira suresi vardir;
suresi dolan anahtarlar fiziksel olarak silinir. Herkes `rent_keys` cagirarak yenileyebilir ve
odul alabilir (anahtar basina 0,07 HAC, `tre:hac`'ten odenir).

**Islem derleme servisi** (`hacds_build_server.py`)

Web sitesinin `/api/build` arka ucudur. **Imzalamaz, yayinlamaz, ozel anahtar tutmaz** —
yalnizca kontrat cagri parametrelerini cuzdanin imzalayacagi imzasiz islem govdesine kodlar.

**Cuzdan + DeFi konsolu** (`wallet-app/`, `android-app/`)

Soguk taraf cevrimdisi kurar ve imzalar; sicak taraf sorgular ve yayinlar. Ozel anahtar aga hic cikmaz.
Cince, Ingilizce ve Turkce olarak mevcuttur.

## Dagitim

### Sunucu tarafi

```bash
# Indeksleyici (varsayilan 127.0.0.1:8124, salt okunur)
python3 hacds_exchange/indexer/hacds_indexer.py serve --node http://<dugum>:8082

# Islem derleme servisi (varsayilan 127.0.0.1:8125)
# Kontrat adresi varsayilan olarak ana ag adresi bw2sRCNPw3DsvAyS9o8CeMbJJhQ9NJ37h'dir; genellikle belirtmeye gerek yok
python3 hacds_exchange/indexer/hacds_build_server.py \
    --node http://<dugum>:8082 \
    --txbuild /opt/hacash_fullnode/target/release/hacds_txbuild

# Keeper (kontrat A ve B'nin depolama anahtarlarini yeniler)
export HACDS_KEEPER_KEY_HEX=<64 haneli onaltilik ozel anahtar>
python3 hacds_exchange/indexer/hacds_keeper.py \
    --node http://<dugum>:8082 \
    --contract bw2sRCNPw3DsvAyS9o8CeMbJJhQ9NJ37h
```

Daha fazla bilgi:

- Indeksleyici: [`部署说明-索引器.md`](hacds_exchange/indexer/部署说明-索引器.md)
- Derleme servisi: [`部署说明-构建服务.md`](hacds_exchange/indexer/部署说明-构建服务.md)

### Cuzdanlar

```bash
cd wallet-app
npm install
npm start          # gelistirme modunda calistir
npm run dist       # paketle
```

```bash
cd android-app
./build-engine.sh both
./gradlew :app:assembleRelease
```

> Paketlemeden once `wallet-app/bin/hacds_txbuild.exe` ve
> `android-app/.../libhacds_txbuild.so` dosyalarinin **2026-10-26'dan sonra** derlendigini dogrulayin —
> eski motorlar #4000'in sertifikasiz HACD yolunu desteklemez.
> `sha256sum -c SHA256SUMS.txt` ile kontrol edin.

## Guvenlik

- **Ozel anahtar diske yazilmaz ve argv'ye girmez**: alt surece `HACDS_SIGN_KEY_HEX`
  ortam degiskeni uzerinden aktarilir; boylece `ps` veya surec listesinde gorunmez.
  ⚠ **Kalan risk, acikca belirtilmistir**: ortam degiskenleri **ayni kullanici olarak calisan
  diger surecler** tarafindan gorulebilir (Linux'ta `/proc/<pid>/environ`; Windows'ta ilgili
  izinler gecerli). Bu, gunluk sizintisina, surec listesi sizintisina ve cokme dokumlerine karsi
  koruma saglar — ayni makinede ayni kullanici altinda calisan diger programlara karsi **koruma saglamaz**.
  Soguk/sicak ayrimi tam da bu yuzden onemlidir: imzalama makinesinde baska hicbir sey calismaz.
- **Kontratta yonetici yok**: duraklatma anahtari yok, hic kimse parametre degistiremez veya varlik tasiyamaz
- **Kasa bir cuzdan degil, bir kontrattir**: protokol geliri `TREASURY` sabiti araciligiyla kasa
  temettu kontrati B'ye (`duEkx1E3…`) yonlendirilir ve zincir uzeri kod tarafindan stake edilmis
  paya gore dagitilir. Hic kimse tek tarafli cekemez. Dagitim kurallari derleme zamani sabitleridir
  ve zincir uzerinde gorulebilir.

Tam tehdit modeli ve duzeltilen maddeler [`安全审计/`](安全审计/) dizinindedir.

## Denetimler

Kronolojik sirayla:

| Tur | Tarih | Sonuc |
|---|---|---|
| Yayin oncesi denetim | 2026-10-25 | 4 engelleyici / 5 yuksek / 16 orta |
| Nihai inceleme | 2026-10-27 | Onceki tum engelleyiciler duzeltildi; 2 yeni engelleyici bulundu (duzeltildi); kodda engelleyici kalmadi |
| 4. tur | 2026-11-12 | Duzeltme dogrulamasi |
| **5. tur (No-Go)** | **2026-11-15** | **3 engelleyici / 12 yuksek / ~18 orta; yayina karsi onerildi** |
| Duzeltme kapanisi | 2026-11-15 | 15 sert kapi tek tek duzeltildi, bunlarin 14'u kontrat disinda |
| Yayin hazirligi | 2026-11-18 | Ana ag dagitim kontrol listesi ve nihai dogrulama |

Raporlar (kronolojik):

1. [Yayin oncesi denetim 2026-10-25](安全审计/上线前安全审计报告-2026-10-25.md)
2. [Nihai inceleme 2026-10-27](安全审计/上线前安全审计报告-2026-10-27-终审.md)
3. [4. tur, 2026-11-12](安全审计/上线前安全审计报告-2026-11-12.md)
4. [**5. tur, 2026-11-15 (No-Go)**](安全审计/上线前安全审计报告-2026-11-15.md)
5. [Duzeltme listesi, 2026-11-15](安全审计/修复清单-2026-11-15.md)
6. [Yeniden derleme dogrulamasi, 2026-11-15](安全审计/重编译验证-2026-11-15.md)
7. [Duzeltme ilerlemesi, 2026-11-15](安全审计/修复进度-2026-11-15.md)
8. [Ana ag dagitim kontrol listesi, 2026-11-18](安全审计/主网部署清单-2026-11-18.md)
9. [Yayin hazirligi, 2026-11-18](安全审计/发布前准备-2026-11-18.md)

[Calisma belgeleri](安全审计/工作底稿/)

> **5. tur neden No-Go idi**: temel sorun yeni bir enjeksiyon noktasi bulunmasi degil,
> "diskteki dagitim ciktilarinin mevcut kaynaktan geldiginin kanitlanamaması ve bunu kanitlamak icin
> kullanilan oz-denetim betiginin kilit bir dalda tum dogrulama sonuclarini atmasi" idi.
> Kontratta yonetici yok, yukseltilemez ve 16.384 B sinirina yakindir — kotu bir dagitim geri alinamaz.
> Bu turda yakalanan sey **kirilmis bir dogrulama zinciriydi** ve tum duzeltmeler kontrat disinda
> gerceklesti (yeniden derleme, oz-denetimi duzeltme, belgeleri birlestirme).
>
> **Test**: `hacds_exchange/测试报告-v2.md` (11-15 borclanma/tasfiye canli testi ve 11-17/18 kasa
> temettu kontrati B tam testini icerir). Gecmis surumler `_test/历史报告/` dizininde.

> **Derleme** (`fitshc` v1.3.0): kontrat A'nin `action` boyutu 16.200 B, kontrat B'ninki 2.333 B
> (sinirlar 16.384). Yetkili degerler `_build_*/manifest.json` dosyalarindadir; oz-denetim betigi
> `_test/verify_build.py`. Ikili parmak izleri [`SHA256SUMS.txt`](SHA256SUMS.txt) icinde.
>
> Dagitim onkosullari: dugum **≥ v1.3.0** ve blok yuksekligi **≥ 800.000**.
> Gen okumalari ACTVIEW `hacd_number_batch` / `hacd_visual_gene_batch` uzerinden yapilir
> (onceki belgelerde bahsedilen `hacd_info` yerlesigi artik kullanilmiyor; o aciklama gecmistir).

## Duzeltilen gecmis sorunlar

Bunlar kamuya acik denetimlerde listelenen eksiklerdi. Hepsi duzeltildi. Kayit, denetim raporlariyla
karsilastirilabilsin diye tutulmustur.

| Sorun | Durum | Nasil duzeltildi |
|---|---|---|
| Uctan uca duz metin HTTP | ✅ Duzeltildi | Tum servisler TLS'e tasindi; `http://` otomatik 301 ile HTTPS'e yonlendiriyor. Yalnizca sunucu ici `127.0.0.1` dongusu duz metin kaldi (ag kartindan cikmaz) |
| Web sitesinde CSP yoktu | ✅ Duzeltildi | Tam Content-Security-Policy eklendi: `default-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`, `upgrade-insecure-requests` |
| Android biyometrisi Keystore'a bagli degildi | ✅ Duzeltildi | Anahtar `setUserAuthenticationRequired(true)` + `CryptoObject(cipher)` baglantisi ve `setInvalidatedByBiometricEnrollment(true)` kullanir. Class 2 (zayif biyometri) cihazlar uyariyla kimlik dogrulamasiz anahtara duser — orada guclu anahtar zorlamak ozel anahtari donanimda kalici olarak kilitler |
| Indeksleyici tek is parcacikliydi | ✅ Duzeltildi | `ThreadingHTTPServer` + `BoundedSemaphore(16)` eszamanlilik sinirina gecildi. Once `watchlist` adres basina 3 seri sandboxcall yapiyordu (en kotu 4.050 saniye), tek bir yavas istek `/health`'i korlestirebiliyordu |

## Bilinen sinirlamalar

Bunlar **tasarim tercihleridir**, bekleyen is degil:

| Oge | Not |
|---|---|
| Kontrat yukseltilemez | Hatalar duzeltilemez. "Yonetici yok" yaklasiminin bedeli ve ayni zamanda guvenin kaynagi budur |
| Geri alma tek elmastadir | Yatirma 200'e kadar kabul eder; geri alma yalnizca 1 kabul eder. Elmas basina prim fiyatlamasi ve kismi hata geri alma, degistirilemez bir kontratta fazla risklidir |
| hacds'in basim yolu yok | Arz 5.963.298.700.000.000 olarak sabittir ve ihractan sonra asla artmaz |

## Lisans

MIT, bakiniz [LICENSE](LICENSE).

---

> Daha onceki "HACD yazit" tasarimi kullanildan kaldirildi (xeggex.com ve nonkyc.io'da listelenmisti, sonra islem askiya alindi).
> Guncel tasarim yeniden yazilmis kontrattir.
