# Desain: Panduan Mapping Menu → Bahan Baku (untuk Owner & Kasir awam)

Tanggal: 2026-10-28
Status: menunggu persetujuan
Ukuran: sedang (1 bagian UI + 2 tambalan kecil + 1 dokumen)

## Intent

Owner dan kasir **awam** (tidak paham istilah teknis) harus bisa memahami
sendiri bagaimana menu dipetakan ke bahan baku, tanpa bertanya dan tanpa
membaca kode. Tujuan akhirnya bukan "panduan ada", tetapi: **kalau tabel
Rekonsiliasi Bahan menunjukkan selisih, pembacanya tahu apakah itu salah
mapping atau memang stoknya kurang.**

## Kondisi hari ini (hasil pemeriksaan kode 2026-10-28)

- Tab **📖 Panduan** ada di navigasi **Owner maupun Kasir**. Isinya: alur
  shift, panduan tutup buku, rumus hitungan, praktik baik. **Belum ada** bagian
  bahan baku.
- Tab **🧂 Kelola Bahan Baku** (khusus Owner) punya: form tambah bahan, daftar
  bahan aktif, panel mapping per bahan (centang menu + isi jumlah per porsi,
  saran otomatis dari nama menu, indikator `X/Y menu terpetakan`).
- **Kasir tidak bisa memetakan** — `saveMenuRecipe` dan `saveIngredient`
  dijaga `assertOwner`.
- Kasir mengisi dua hal: **stok awal** (diisi Owner pada form buka shift) dan
  **hitungan fisik** di tab Tutup Buku, yang punya **dua tampilan**:
  1. Langkah **3 · Hitung Sisa Bahan** (`page.tsx:4392`) — daftar kartu tempat
     kasir *mengetik* angka fisik.
  2. Tabel **Rekonsiliasi Bahan** (`page.tsx:4535`) — tabel Awal / Terpakai /
     Seharusnya / Fisik / Selisih tempat kasir *membaca* hasil.
- Data produksi: 21 bahan, 130 menu aktif, 73 beresep, 8 menu menunggu rasa.

## Tiga lubang di aplikasi yang ditemukan saat memeriksa kode

Ini bukan soal kalimat panduan; tanpa ditangani, panduan harus mengajari
kasir melakukan hal yang salah.

### Lubang 1 — bahan habis (0) tercatat sebagai "tidak dihitung" (DIPERBAIKI)

Rantai penyebabnya tiga tempat:

| Tempat | Kode sekarang | Akibat |
|---|---|---|
| `page.tsx:1614` | `.filter((x) => x.qty > 0)` | angka 0 dibuang saat dikirim; kosong dan 0 diperlakukan sama |
| `client-ledger.ts:1092` | `mergeIngredientQty(...)` | `mergeIngredientQty` membuang qty 0 (`ingredient-math.ts:42`) |
| `page.tsx:4571-4578` | `row.actual > 0 ? row.actual : null` | "tidak dihitung" ditebak dari nilai > 0 |

Akibatnya: kasir menulis 0 karena ayam habis → tabel menampilkan `—` (artinya
"tidak dihitung") → kekurangan stok yang paling penting justru hilang dari
laporan.

**Perbaikan (dipilih Owner 2026-10-28):** 0 harus bisa dibedakan dari kosong.

- `src/domain/ingredient-math.ts`: tambah field `counted: boolean` pada
  `IngredientReconRow`, diisi `actualMap.has(ingredientId)`. Fungsi
  `mergeIngredientQty` **tidak diubah** — ia juga dipakai menghitung pemakaian
  bahan per transaksi, dan membuang 0 di sana memang benar.
- `src/lib/client-ledger.ts` `submitCloseDailyBook`: simpan
  `actualClosingIngredients` apa adanya (input berasal dari record berkunci
  `ingredientId`, jadi tidak ada duplikat), bukan lewat `mergeIngredientQty`.
- `src/app/page.tsx:1614`: filter berdasarkan **terisi** (`raw.trim() !== ''`),
  bukan `qty > 0`.
- `src/app/page.tsx:4571-4578`: `physical` = `row.counted ? row.actual : null`.
- `tests/domain/ingredient-math.test.ts`: tes baru — bahan yang dihitung 0
  menghasilkan `counted: true`, `difference: -expected`; bahan yang tidak
  dihitung menghasilkan `counted: false`.

### Lubang 2 — stok awal tidak bisa dikoreksi (DITUNDA, panduan memberi peringatan)

Stok awal hanya bisa diisi pada form buka shift (`page.tsx:4150` dan
`page.tsx:4808`). Setelah shift dibuka tidak ada layar untuk mengubahnya;
`reopenDailyBook` (`client-ledger.ts:1196`) mempertahankan
`openingIngredients` lama. Jadi salah hitung = meleset sepanjang shift.

**Keputusan Owner: koreksi stok awal dikerjakan menyusul.** Untuk sekarang
panduan memberi peringatan tebal: hitung semua bahan **sebelum** menekan Buka
Shift, karena angkanya tidak bisa diubah lagi.

### Lubang 3 — tabel Rekonsiliasi dan panduan ada di tab berbeda (DIPERBAIKI)

Tabel ada di tab **Tutup Buku**, panduan di tab **Panduan**. Alasan utama
memilih opsi A ("panduan di layar yang sama") belum tercapai.

**Keputusan Owner: tambahkan tautan.** Di atas tabel Rekonsiliasi dan di atas
Langkah 3, satu tautan kecil **"❓ Cara membaca tabel ini"**:

```tsx
<a
  href="#panduan-bahan"
  onClick={() => setActiveTab('guide')}
>❓ Cara membaca tabel ini</a>
```

Bagian panduan diberi `id="panduan-bahan"`, plus satu `useEffect` kecil yang
menggulir ke sana saat `activeTab === 'guide'` dan hash-nya cocok. Tanpa state
baru.

## Keputusan yang sudah diambil

1. Panduan masuk ke tab **📖 Panduan**, disalin ke
   `docs/PANDUAN-MAPPING-MENU.md` untuk dicetak.
2. Dipisah dua bagian: **"Yang diatur Owner"** dan **"Yang diisi Kasir"**.
3. **Tanpa angka mati** (tidak menulis "21 bahan" / "73/130" sebagai teks).
   Angka hidup sudah ada di layar; panduan mengajarkan cara membacanya.
4. **Bahasa warung**: tidak ada `recipe`, `ingredientId`, `qty` di teks
   pengguna. Istilahnya: "bahan", "menu", "jumlah per porsi", "hitungan fisik".
5. Tombol filter "hanya menu yang belum beresep" **tidak** dikerjakan sekarang
   (keputusan Owner 2026-10-28) — panduan memuat prosedur manual.

## Empat koreksi isi yang wajib dipatuhi panduan

Ini hasil pemeriksaan silang dengan kode; kalau dilanggar, panduan mengajari
hal yang salah.

1. **Angka `X/Y menu terpetakan` tidak akan pernah 100%.** Penyebutnya semua
   menu aktif, pembilangnya menu yang punya ≥1 bahan
   (`page.tsx:1382-1386`). Es teh, es kopi, es kosong, dan telur asin memang
   tanpa bahan (`recipe-plan.mjs:165-173`), jadi selamanya terhitung "belum".
   Panduan menjelaskan ini, tidak menjanjikan angka penuh.
2. **Angka itu berarti "sudah punya minimal satu bahan", bukan "resepnya
   benar".** Menu dengan 1 dari 3 bahan tetap terhitung selesai. Panduan
   menulis apa adanya.
3. **Aturan "kata dobel menggandakan bahan" DIHAPUS.** Aplikasi tidak membaca
   kata "dobel"; jumlahnya sudah berlipat di data (`kari doble + telur` = mie 2,
   telur 1). Kalau panduan mengajarkan aturan itu, Owner berisiko menggandakan
   yang sudah dobel. Diganti dengan: "menu dobel sudah berisi 2× — periksa
   angkanya, jangan digandakan lagi."
4. **Kasir tidak punya kolom catatan untuk selisih bahan.** `closingNotes`
   hanya muncul bila uang/QRIS selisih (`page.tsx:1591-1593`, `4483`). Panduan
   menyuruh **lapor Owner**, bukan "tulis catatan".

Ditambah: "jangan ubah jumlah per porsi di tengah shift berjalan" tetap
berlaku, dan perbaikan jumlah per porsi selalu dilakukan **setelah shift
ditutup** — tidak pernah "sesuaikan sekarang". Hitungan fisik yang salah
diperbaiki dengan meminta Owner **menolak** pengajuan, bukan dengan mengubah
angka setelah shift ditutup. Ini menghapus pertentangan antara kartu 4 dan
kartu 6 pada draf sebelumnya.

## Isi bagian baru di tab Panduan

Judul: **🧂 Bahan Baku & Resep Menu (Owner & Kasir)** — `id="panduan-bahan"`

### Kartu 1 — Kenapa ini penting (3 kalimat)

Stok bahan berkurang otomatis setiap penjualan, berdasarkan resep yang
dipetakan. Kalau resep belum diisi, penjualan menu itu tidak mengurangi stok
apa pun — aplikasi menganggap stok masih penuh, sehingga **Seharusnya jadi
terlalu tinggi** padahal dapur sudah memakainya. Akibatnya tabel menampilkan
**Kurang** walaupun sebenarnya tidak ada yang hilang. Ini bukan kerugian uang,
tapi hitungan jadi tidak bisa dipercaya.

### Kartu 2 — Alur lengkap 4 langkah (kartu bernomor seperti Alur Shift)

1. **Owner daftarkan bahan** — tab 🍽️ **Menu & Harga** → panel 🧂 **Kelola Bahan Baku**,
   isi nama + satuan. (Kelola Bahan Baku bukan tab tersendiri; ia panel di dalam
   tab Menu & Harga. Panduan wajib menyebut keduanya supaya Owner tidak mencari
   tab yang tidak ada.)
2. **Owner petakan ke menu** — pilih satu bahan, centang menu yang memakainya,
   isi jumlah per porsi, simpan.
3. **Owner isi stok awal saat buka shift** — hitungan fisik bahan di dapur,
   **sebelum** menekan Buka Shift. Ada kotak peringatan merah: angka ini tidak
   bisa diubah setelah shift dibuka. Di form ini kolom kosong dihitung **0** —
   isi semua bahan, tulis 0 bila memang habis.
4. **Kasir isi hitungan fisik saat tutup shift** — aplikasi menghitung Terpakai
   (dari penjualan) dan Seharusnya (Awal − Terpakai).

### Kartu 3 — Cara memetakan, langkah demi langkah (khusus Owner)

Bernomor, memakai nama tombol persis seperti di layar (`Pilih untuk mapping`,
`Simpan Mapping Bahan`), memuat:

- Peringatan: **saran centang otomatis** (menu yang namanya mengandung nama
  bahan) hanya bantuan — wajib diperiksa, bisa salah centang.
- Jumlah = **untuk 1 porsi**, bukan sejumlah hari itu, dan angkanya dalam
  **satuan bahan itu** (mis. `gram` untuk Kopi + Gula: 10 gram per gelas →
  tulis 10, bukan 1).
- Cara **melepas** mapping: buka centangnya, simpan.
- Cara membaca `X/Y menu terpetakan` **beserta dua batasannya** (koreksi isi
  poin 1 dan 2 di atas).
- **Prosedur manual menemukan menu yang belum terpetakan** (karena tombol
  filter ditunda): pilih bahan yang paling sering dipakai (mis. Telur Mentah),
  periksa daftar centang, menu yang tidak tercentang tapi seharusnya memakai
  bahan itu berarti belum terpetakan. Ulangi untuk bahan lain.

### Kartu 4 — Membaca hasil di tutup shift (khusus Kasir)

Menjelaskan **dua tampilan** yang berbeda:

- **Langkah 3 · Hitung Sisa Bahan** = tempat *mengetik* angka fisik. Isi hanya
  bahan yang benar-benar dihitung; bahan yang memang habis **tulis 0** (sekarang
  tercatat sebagai 0, bukan "tidak dihitung").
- **Rekonsiliasi Bahan** = tempat *membaca*. Arti tiap kolom dalam bahasa
  sehari-hari: Awal (stok saat shift mulai), Terpakai (terjual menurut resep),
  Seharusnya (Awal − Terpakai), Fisik (yang Bapak/Ibu hitung), Selisih
  (`Pas` / `Kurang N` / `Lebih +N`), dan `—` yang berarti **tidak dihitung**
  (bukan berarti nol).

Lalu **tabel pemecahan masalah**:

| Yang terlihat | Kemungkinan penyebab | Yang harus dilakukan |
|---|---|---|
| Terpakai 0 padahal menu itu terjual | Menu belum dipetakan | Lapor Owner untuk memetakan. Berlaku untuk penjualan berikutnya — penjualan yang sudah tercatat tidak berubah. |
| Selisih `Kurang` terus di bahan yang sama | Porsi lebih besar dari resep, atau bahan terbuang | Lapor Owner; Owner sesuaikan jumlah per porsi **setelah** shift ditutup |
| Selisih `Lebih` terus | Jumlah per porsi kelebihan, atau stok awal salah hitung | Bila jumlah per porsi kelebihan, Owner memperbaikinya **setelah** shift ditutup. Bila stok awal salah hitung, angka itu **tidak bisa diubah** — pastikan benar pada shift berikutnya. |
| Selisih hanya di satu shift | Salah hitung fisik | Hitung ulang bila shift masih terbuka. Bila sudah diajukan, minta Owner **menolak** pengajuan supaya bisa dihitung ulang. |
| Semua bahan `—` | Stok awal tidak diisi saat buka shift, **atau** kasir mengajukan tanpa mengisi hitungan fisik | Periksa kolom **Awal**. Bila Awal terisi, minta Owner **menolak** pengajuan supaya hitungan bisa diisi. Bila Awal kosong juga, stok awal memang tidak diisi dan tidak bisa diubah untuk shift ini. |

### Kartu 5 — Menu khusus

- **Menu tanpa bahan**: es teh, es kopi, es kosong, telur asin — memang tidak
  memotong stok, dan **tidak akan pernah** masuk hitungan `X/Y`. Bukan
  kerusakan aplikasi.
- **Menu dobel**: jumlahnya sudah 2× di data. Periksa angkanya, jangan
  digandakan lagi.
- **Menu belum dipetakan**: menu baru atau yang rasanya belum diputuskan Owner
  (misalnya menu Indomie/Minas). Aplikasi tidak menebak.

### Kartu 6 — Praktik baik & larangan

- Hitung stok awal **sebelum** menekan Buka Shift — tidak bisa diubah setelahnya.
- Jangan mengubah jumlah per porsi **di tengah shift berjalan**; perbaiki di
  antara shift, supaya selisih shift itu tetap bisa dijelaskan.
- Jangan melepas centang bahan yang masih dipakai.
- Selisih bahan **tidak punya kolom catatan** — sampaikan langsung ke Owner.
- Kalau ragu: lapor Owner, jangan menebak.

## File yang disentuh

| File | Perubahan |
|---|---|
| `src/app/page.tsx` | (a) satu `<section id="panduan-bahan">` di dalam blok `activeTab === 'guide'`; (b) filter input fisik jadi "terisi", bukan "> 0"; (c) tampilan Fisik/Selisih memakai `row.counted`; (d) dua tautan "❓ Cara membaca tabel ini"; (e) satu `useEffect` gulir-ke-anchor. Tidak ada panggilan data baru. |
| `src/domain/ingredient-math.ts` | `IngredientReconRow` dapat field `counted`; `calculateIngredientReconciliation` mengisinya. `mergeIngredientQty` **tidak** diubah. |
| `src/lib/client-ledger.ts` | `submitCloseDailyBook` menyimpan hitungan fisik apa adanya (0 tetap 0). |
| `tests/domain/ingredient-math.test.ts` | Tes baru untuk `counted` (0 vs tidak dihitung). |
| `docs/PANDUAN-MAPPING-MENU.md` | Dokumen baru: versi cetak dari isi yang sama. |

## Non-goals

- Tidak menambah tab baru, tidak mengubah hak akses.
- Tidak mengubah tampilan Kelola Bahan Baku (tombol filter tetap ditunda).
- Tidak menambah layar koreksi stok awal (ditunda atas keputusan Owner).
- Tidak mengisi resep untuk 8 menu yang menunggu keputusan rasa.
- Tidak mengubah cara menghitung pemakaian bahan per transaksi.

## Verifikasi

- `npx tsc --noEmit` bersih.
- `npm test` hijau, termasuk tes baru `counted`.
- `npm run build` sukses.
- Manual: buka tab Panduan sebagai Owner **dan** Kasir → bagian baru tampil,
  terbaca di layar HP.
- Manual: shift uji dengan satu bahan diisi **0** → tabel menampilkan
  `Fisik 0` dan `Kurang N`, bukan `—`; bahan yang dikosongkan tetap `—`.
- Manual: dari tabel Rekonsiliasi, tautan "❓ Cara membaca tabel ini" pindah ke
  tab Panduan dan menggulir ke bagian bahan.
