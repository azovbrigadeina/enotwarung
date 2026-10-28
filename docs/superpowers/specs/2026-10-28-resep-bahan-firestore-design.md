# Desain: Isi Stok Bahan & Resep Menu di Firestore (produksi)

Tanggal: 2026-10-28
Status: menunggu persetujuan
Terkait: `2026-10-26-rekon-bahan-baku-design.md` (fitur rekon sudah ada)

## Intent

Owner memberi daftar 21 bahan baku beserta menu yang memakainya. Data itu harus
masuk ke produksi supaya rekon bahan per shift bisa dipakai. Produksi saat ini
**masih Firestore** (frontend `enot-warung.web.app` = build Firestore); cutover
PHP+MySQL masih *pending* menunggu deploy API. Karena skrip migrasi yang sudah
ada (`scripts/migrate-firestore-to-mysql.mjs`) ikut mengekspor koleksi
`ingredients` dan kolom `menu_items.recipe`, data yang masuk Firestore sekarang
otomatis terbawa saat cutover nanti.

## Kondisi produksi saat ini (hasil audit 2026-10-28)

- `ingredients`: **7 baris sudah ada** (dibuat 2026-10-27 19:08) — Ayam, Bebek,
  Telur, Cup Kopi, Lele, Nila, **"Ayan Sop"** (salah ketik).
- `menu_items`: **136 dokumen** (133 aktif). 9 di antaranya sudah punya resep,
  **3 di antaranya salah**:
  - `Nasi Goreng Tanpa Telur` → telur 1 (seharusnya tanpa telur)
  - `Nasi Goreng Telur Dobel` → telur 1 (seharusnya 2)
  - `Nasi Gemuk + Telur` → telur mentah 1 (owner: pakai telur **rebus**)
- Menu kembar: `Indomie kari +telur` ×2 + `Indomi kari + telur` (3 dokumen, 0
  penjualan), `Indomo rendang doble + telur` ×2 (satu 0 penjualan), dan
  `Indomi rendang + telur` harga **150.000** (typo, harusnya 15.000).
- Kuota Firestore: penulisan ~150 dokumen (≈150 write) masih jauh di bawah
  batas Spark 20.000/hari; pembacaan audit ini ±50 read.

## Goals

- 21 bahan baku ada di `ingredients` (tanpa duplikat; 7 yang sudah ada dipakai
  ulang).
- Semua menu yang memakai bahan tersebut punya `recipe` yang benar.
- 3 resep yang salah diperbaiki; nama "Ayan Sop" diperbaiki.
- Aman diulang: skrip idempoten (ID deterministik, tidak menambah duplikat).

## Non-goals

- Tidak menyentuh transaksi, buku shift, kas, atau pengaturan.
- Tidak memetakan bahan yang tidak disebut owner (beras, susu, teh, jeruk,
  kerupuk, pete, es batu, dan 20+ menu saset) — menu itu dibiarkan tanpa resep
  alias tidak diawasi.
- Tidak menghapus dokumen apa pun (menu kembar hanya dinonaktifkan).
- Tidak mengubah kode aplikasi.

## Pendekatan (dipilih: skrip REST + dry-run)

Alternatif yang dipertimbangkan:
- **Klik manual di UI** — paling aman tapi 21 bahan × puluhan menu, rawan salah
  dan tidak bisa diulang.
- **SQL ke MySQL** — belum bisa: API produksi `api.enot-warung.my.id` masih
  kosong (Index of /), MySQL belum ada.
- **Skrip REST Firestore dengan service account (dipilih)** — divalidasi
  skrip, bisa dry-run, idempoten, ada backup sebelum menulis, dan jalan
  langsung ke produksi.

Skrip: `scripts/seed-resep-firestore.mjs`

- Auth: Application Default Credentials (`~/.config/gcloud/...`) → token OAuth
  `cloud-platform`, lalu Firestore REST v1. Tanpa dependency baru.
- Default **dry-run**: mencetak tabel "menu → bahan/qty" + daftar perubahan,
  tidak menulis apa pun. Menulis hanya dengan `--apply`.
- `--apply` lebih dulu menyimpan backup `backup/resep-<timestamp>.json`
  (ingredients + recipe seluruh menu), lalu menulis, lalu membaca ulang dan
  memverifikasi.
- Tulis memakai `PATCH` + `updateMask` sehingga hanya field yang dituju yang
  berubah (`name`, `unit`, `is_active` untuk bahan; `recipe` untuk menu).
- ID bahan baru deterministik (`ing-ayam-kampung`, …) agar aman diulang.
- Bahan lama dipertahankan ID-nya; `_ses` dokumen lama tidak diubah.

## Bahan (21)

| # | Bahan | Satuan | ID | Status |
|---|-------|--------|----|--------|
| 1 | Ayam | potong | `7431f438-…` | ada |
| 2 | Bebek | potong | `5acea753-…` | ada |
| 3 | Telur Mentah | pcs | `6cc09838-…` | ada, **rename** dari "Telur" |
| 4 | Cup Kopi | pcs | `91eda347-…` | ada |
| 5 | Lele | potong | `a8b0848e-…` | ada |
| 6 | Nila | potong | `ad4f2648-…` | ada |
| 7 | Ayam Sop | potong | `c1aab3ee-…` | ada, **rename** dari "Ayan Sop" |
| 8 | Ayam Kampung | potong | `ing-ayam-kampung` | baru |
| 9 | Daging | potong | `ing-daging` | baru |
| 10 | Cup Es | pcs | `ing-cup-es` | baru |
| 11 | Lontong | pcs | `ing-lontong` | baru |
| 12 | Kopi + Gula | gram | `ing-kopi-gula` | baru |
| 13 | Gula Putih | gram | `ing-gula-putih` | baru |
| 14 | Kopi Non Gula | gram | `ing-kopi-non-gula` | baru |
| 15 | Telur Rebus | pcs | `ing-telur-rebus` | baru |
| 16 | Telur Bebek | pcs | `ing-telur-bebek` | baru |
| 17 | Indomie Goreng | bungkus | `ing-indomie-goreng` | baru |
| 18 | Indomie Rendang | bungkus | `ing-indomie-rendang` | baru |
| 19 | Indomie Soto | bungkus | `ing-indomie-soto` | baru |
| 20 | Indomie Kari Ayam | bungkus | `ing-indomie-kari-ayam` | baru |
| 21 | Aqua 600 ml | pcs | `ing-aqua-600ml` | baru |

## Pemetaan menu → bahan (75 menu)

Dari 136 menu, **75** mendapat resep dan **8** dilewati karena rasanya belum
ditentukan (lihat baris "rasa belum ditentukan" di tabel). Menu yang dilewati
tidak diberi resep sebagian — dilewati utuh dan dilaporkan, supaya tidak ada
resep setengah jadi yang diam-diam dianggap lengkap.

Aturan yang dipakai:
- **Mekanisme dobel (berlaku umum, apa pun typo-nya: `dobel`/`doble`/`double`):**
  kata itu **menggandakan bahan yang paling dekat dengannya**, bukan selalu
  telur. Jadi:
  - `Nasi Goreng Telur Dobel`, `Nasi Gemuk Telur Dobel`, `Teh Telur Bebek Dobel`
    → **telur ×2**.
  - `Indomie kari doble + telur`, `Nasi goreng doble + telur` → **mie ×2**,
    telur tetap 1 (konfirmasi owner 2026-10-28).
  - Ditulis sebagai satu fungsi `doubles(name, anchor)` di skrip, supaya menu
    baru dengan typo serupa otomatis ikut aturan yang sama.
- Protein pecel/sop/soto sesuai nama; **soto ayam = Ayam Sop** (keputusan owner).
- Telur: `tanpa telur` = 0; `telur dobel/double` = 2; `doble + telur`
  (porsi mi dobel) = 1 telur + 2 bungkus mi; selain itu 1.
- Lontong & Nasi Gemuk memakai **Telur Rebus**; menu dadar/goreng memakai
  **Telur Mentah**.
- Kopi hitam manis (panas & bungkus) = Kopi + Gula 10 g; kopi hitam pahit
  (panas & bungkus) = Kopi Non Gula 10 g.
- Teh manis = Gula Putih 10 g.
- Cup: kopi saset panas/bungkus = Cup Kopi; es kopi saset = Cup Es.
- Es teh manis, es kopi hitam, es kosong = **tanpa bahan** (keputusan owner).

| Kelompok menu | Bahan per porsi |
|---|---|
| Pecel Ayam (nasi putih/uduk/tanpa nasi) | Ayam 1 |
| Pecel Ayam Kampung (3) | Ayam Kampung 1 |
| Pecel Bebek (3) | Bebek 1 |
| Pecel Lele (3) | Lele 1 |
| Pecel nila (3) | Nila 1 |
| Sop Ayam (2), Soto ayam (2) | Ayam Sop 1 |
| Sop Daging (2) | Daging 1 |
| Lontong Sayur Tanpa Telur | Lontong 1 |
| Lontong Sayur + Telur / Telur Dobel | Lontong 1 + Telur Rebus 1 / 2 |
| Nasi Gemuk + Telur / Telur Dobel | Telur Rebus 1 / 2 |
| Nasi Gemuk Telur Dadar / Double | Telur Mentah 1 / 2 |
| Nasi Gemuk Tanpa Telur | — |
| Nasi Goreng Ayam | Ayam 1 |
| Nasi Goreng Ayam + Telur | Ayam 1 + Telur Mentah 1 |
| Nasi Goreng Telur / Telur Dobel | Telur Mentah 1 / 2 |
| Nasi Goreng Tanpa Telur | **resep dikosongkan** (perbaikan) |
| Nasi goreng doble + telur | Telur Mentah 1 (perlu konfirmasi) |
| Nasi putih telur dadar / doble | Telur Mentah 1 / 2 |
| Indomie kari/soto/rendang/goreng + telur (5 menu) | 1 bungkus rasa terkait + Telur 1 |
| Indomie kari/soto/rendang/goreng telur dobel (4) | 1 bungkus + Telur 2 |
| Indomie kari/soto/rendang/goreng tanpa telur (4) | 1 bungkus |
| Indomie kari/soto/goreng/rendang doble + telur (4) | 2 bungkus + Telur 1 |
| Indomi Goreng Nasi Putih + telur | Indomie Goreng 1 + Telur 1 |
| Indomie Goreng + Telor | Indomie Goreng 1 + Telur 1 |
| Indomie kari | Indomie Kari Ayam 1 |
| Indomi Rebus Nasi Putih + Telur, Indomie Rebus, Minas*, Mi nas + telur (8 menu) | **rasa belum ditentukan** |
| Minas ayam besar / Minas telur + ayam besar | **rasa belum ditentukan** |
| Kopi Hitam Manis (+ Bungkus) | Kopi + Gula 10 g |
| Kopi Hitam Pahit (+ Bungkus) | Kopi Non Gula 10 g |
| Kopi Saset Panas (+ Bungkus), Kopi saset + susu (+ Bungkus) | Cup Kopi 1 |
| Es Kopi Saset, Es Kopi Saset + Susu | Cup Es 1 |
| Teh Hangat, Teh Manis Panas (Bungkus) | Gula Putih 10 g |
| Teh Telur Bebek / Dobel | Telur Bebek 1 / 2 |
| Telur Bebek Mentah | Telur Bebek 1 |
| Telur Rebus (menu ekstra) | Telur Rebus 1 |
| AQUA 600 ml | Aqua 600 ml 1 |
| Telur asin | tidak dipetakan (tidak ada di daftar owner) |

## Perbaikan data lain (bagian dari skrip yang sama)

1. `Ayan Sop` → `Ayam Sop`; `Telur` → `Telur Mentah` (hindari rancu dengan
   Telur Rebus).
2. Harga `Indomi rendang + telur` (`0173dc2d…`) 150.000 → **15.000**.
3. Menu kembar **dinonaktifkan** (`isActive=false`), tidak dihapus. Aturan:
   kelompokkan menu aktif dengan nama ternormalisasi sama, pertahankan yang
   paling banyak terjual (tie-break ID terkecil); varian salah ketik
   `Indomi kari + telur` (`fdac3984…`) dinonaktifkan tanpa syarat. Hasil di
   produksi: `4ab030c9…`, `fdac3984…`, dan `730e9025…` nonaktif; yang tetap
   aktif `49eb69fb…` dan `e28343c9…`.

## Keputusan yang saya ambil (bisa dikoreksi)

- 1 gelas kopi = **10 g** kopi, 1 gelas teh manis = **10 g** gula.
- `Teh Hangat` dianggap teh manis → Gula Putih 10 g.
- `Kopi saset + susu` (panas) dianggap pakai Cup Kopi.
- Menu saset lain (Kapal Api, Good Day, Tora Bika, Kopi Ginseng, dll.) belum
  dipetakan.

## Pertanyaan yang masih terbuka

1. 8 menu tanpa rasa jelas (`Indomie Rebus`, `Indomi Rebus Nasi Putih +Telur`,
   `Minas …` ×5, `Mi nas + telur`) memakai Indomie rasa apa? — **Owner
   2026-10-28: dibiarkan dulu**, tidak dipetakan sampai rasanya ditentukan.
2. `Nasi goreng dobel + telur` = 1 atau 2 telur? — **Owner 2026-10-28: 1
   telur** (dobel merujuk nasinya; nasi tidak punya bahan).
3. `Teh Panas` (Rp 5.000) — teh tawar atau teh manis? — **Owner 2026-10-28:
   teh manis**, jadi dipetakan ke Gula Putih 10 g.
4. Angka gram di atas sudah benar? — belum dikonfirmasi ulang; nilai berlaku
   10 g per gelas kopi/teh manis.

## Verifikasi

- `--dry-run` dibaca owner: tabel menu → bahan cocok dengan daftar owner.
- Setelah `--apply`: skrip membaca ulang dan mencetak ringkasan
  (21 bahan, 73 menu aktif berisi resep, 3 resep diperbaiki, 3 menu nonaktif).
- Cek manual di UI: Owner → Kelola Bahan Baku (21 bahan) dan indikator cakupan
  resep naik; buka shift dengan stok ayam, jual Pecel Ayam, cek rekon.
- `npx tsc --noEmit` & `npm test` tidak terpengaruh (tidak ada kode app yang
  berubah).

## Hasil eksekusi (2026-10-28)

Dry-run produksi disetujui owner, lalu `--apply` dijalankan.

- Backup: `backup/resep-2026-10-28T05:59:15.631Z.json` (23.573 byte, berisi
  `existingIngredients` + `menus` + `salesCount` sebelum perubahan; folder
  `backup/` di-`.gitignore`, tidak ikut repo).
- `--apply` menulis **91 perubahan** lalu verifikasi otomatis lolos:
  `Verifikasi OK: 91 perubahan tertulis, rencana ulang kosong (0 perubahan).`
  - 14 bahan baru (Ayam Kampung, Daging, Cup Es, Lontong, Kopi + Gula,
    Gula Putih, Kopi Non Gula, Telur Rebus, Telur Bebek, Indomie Goreng,
    Indomie Rendang, Indomie Soto, Indomie Kari Ayam, Aqua 600 ml)
  - 2 rename (`Telur` → `Telur Mentah`, `Ayan Sop` → `Ayam Sop`)
  - 70 resep menu ditulis
  - 1 resep dikosongkan (`Nasi Goreng Tanpa Telur`)
  - 3 menu dinonaktifkan (`Indomie kari +telur`, `Indomo rendang doble +telur`,
    `Indomi kari + telur`) — tidak ada dokumen yang dihapus
  - 1 harga diperbaiki (`Indomi rendang + telur`: Rp 150.000 → Rp 15.000)
- Idempotensi dibuktikan dengan dry-run ulang setelah apply:
  `21 ada, 0 baru, 0 rename` / `0 resep diset, 0 dikosongkan, 0 nonaktif,
  0 harga` — sisa hanya 8 menu `pendingFlavor`.
- Verifikasi independen (baca dokumen mentah via REST): 21 bahan dengan
  nama/satuan/`sortOrder` 1–21 benar; `Nasi Goreng Tanpa Telur` → `recipe: []`;
  `Teh Panas` → `ing-gula-putih` 10 g; `Lontong Sayur Telur Dobel` → lontong 1
  + telur rebus 2; `Nasi Gemuk + Telur` → telur rebus 1 (resep salah ditimpa);
  `Kopi Hitam Manis` → `ing-kopi-gula` 10 g; `Es Kopi Saset` → `ing-cup-es` 1;
  `Kopi Hitam Pahit` → `ing-kopi-non-gula` 10 g; 3 menu kembar `isActive=false`.
- Sisa pekerjaan (bukan blocker): 8 menu `Minas`/`Indomie Rebus` masih tanpa
  resep sampai owner menentukan rasanya.

## Rollback

Backup `backup/resep-<timestamp>.json` dipakai `--restore <file>` untuk
mengembalikan `recipe`, `name`, `is_active`, dan `sale_price` ke kondisi
sebelum skrip.

Batas `--restore`:

- **Tidak bisa menghapus** 14 dokumen bahan yang dibuat `--apply`
  (`ing-*`). Skrip ini tidak punya jalur `DELETE`; dokumen itu dilaporkan
  sebagai "bahan baru, tidak dihapus (tidak ada di backup)" saat restore
  berjalan. Menghapusnya harus manual di UI/Firestore.
- Resep yang di backup masih kosong dipulihkan sebagai `recipe: []`
  (array kosong), **bukan** dengan menghapus field `recipe` dari dokumen.
  Aplikasi memperlakukan keduanya sama (tidak ada bahan).
- Backup divalidasi tipenya per field sebelum satu pun PATCH dikirim
  (`name` string, `isActive` boolean, `salePrice` integer, `recipe` array
  `{ ingredientId, qty }`); berkas yang terpotong/diedit tangan ditolak
  dengan pesan yang menyebut berkas & field-nya.
- `--restore` memakai `PATCH` + `updateMask` sempit, jadi field lain
  (`imageUrl`, `_ses`, `sortOrder` menu) tidak tersentuh.
