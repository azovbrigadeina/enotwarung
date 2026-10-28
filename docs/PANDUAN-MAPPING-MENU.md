# Panduan Mapping Menu ke Bahan Baku

**Untuk Owner & Kasir Warung Mak Enot** · 28 Oktober 2026

> Versi di aplikasi: **tab 📖 Panduan → Bahan Baku & Resep Menu**.
> Dokumen ini adalah versi cetak dari bagian itu — isinya sama, urutannya sama.
> Cetak dan simpan di dekat kasir.

---

## Untuk Siapa Panduan Ini

| Siapa | Yang dikerjakan |
|---|---|
| **Owner** | Mendaftarkan bahan, memetakan menu ke bahan, dan mengisi stok awal saat membuka shift. |
| **Kasir** | Mengisi hitungan fisik saat tutup shift, lalu membaca hasilnya dan melaporkan kalau ada yang janggal. |

Hanya Owner yang bisa memetakan menu. Kasir tidak perlu — dan tidak bisa —
mengubah bagian itu. Tugas Kasir kalau menemukan hal janggal adalah **melapor
ke Owner**, bukan memperbaiki sendiri.

Dikerjakan berurutan: langkah 1–3 oleh Owner, langkah 4 oleh Kasir.

---

## 1. Kenapa Ini Penting

Stok bahan berkurang otomatis setiap penjualan, berdasarkan resep yang
dipetakan. Kalau resep belum diisi, penjualan menu itu tidak mengurangi stok apa
pun — jadi akhir shift terlihat "stok lebih banyak dari seharusnya". Ini bukan
kerugian uang, tapi hitungan jadi tidak bisa dipercaya.

---

## 2. Alur Lengkap 4 Langkah

### Langkah 1 — Owner Daftarkan Bahan

Tab **🍽️ Menu & Harga** → panel **🧂 Kelola Bahan Baku** → isi nama bahan +
satuannya → simpan.

> **Penting:** Kelola Bahan Baku **bukan tab tersendiri**. Ia panel di dalam tab
> 🍽️ Menu & Harga. Jangan mencari tab bernama Kelola Bahan Baku di deretan tab
> atas — tidak ada di sana.

### Langkah 2 — Owner Petakan ke Menu

Pilih satu bahan, centang menu yang memakainya, isi jumlah per porsi, lalu
simpan.

### Langkah 3 — Owner Isi Stok Awal

**Dikerjakan Owner saat buka shift.** Hitungan fisik bahan di dapur, diisi di
form buka shift **SEBELUM** menekan tombol buka shift ("🔓 Buka Shift Baru" /
"🔓 Buka Shift").

> ⚠️ **Hitung semua bahan SEBELUM menekan Buka Shift.** Angka stok awal
> **tidak bisa diubah sama sekali** setelah shift dibuka — tidak oleh Kasir,
> tidak oleh Owner, tidak dengan membuka ulang shift. Kalau ada bahan yang
> terlewat, angka itu meleset sampai shift selesai. Pastikan hitungannya lengkap
> dulu, baru tekan tombolnya.

### Langkah 4 — Kasir Isi Hitungan Fisik

**Dikerjakan Kasir saat tutup shift.** Kasir mengisi hitungan fisik. Aplikasi
menghitung **Terpakai** (dari penjualan) dan **Seharusnya** (Awal − Terpakai).

---

## 3. Cara Memetakan Menu ke Bahan (Owner)

Hanya Owner yang bisa memetakan. Kasir tidak perlu — dan tidak bisa — mengubah
bagian ini.

1. Buka tab **🍽️ Menu & Harga**, lalu panel **🧂 Kelola Bahan Baku**. Cari bahan
   yang ingin diatur, tekan tombol **"Pilih untuk mapping"** di sebelahnya.
2. Centang menu yang memakai bahan itu. Menu yang namanya mengandung nama bahan
   otomatis tercentang sebagai **saran** — saran itu hanya bantuan, **wajib
   diperiksa satu per satu** karena bisa salah centang.
3. Isi **jumlah per porsi** untuk tiap menu yang dicentang. Angka ini untuk
   **1 porsi**, bukan jumlah yang dipakai sepanjang hari itu.
4. Tekan **"💾 Simpan Mapping Bahan"**. Ulangi untuk bahan berikutnya.
5. Untuk **melepas** mapping: buka centangnya, lalu simpan lagi.

### Membaca angka "X/Y menu terpetakan"

Angka ini ada di panel **🔗 Mapping Resep per Bahan**. Bacalah langsung di layar,
jangan dihafal — angkanya berubah setiap ada menu baru.

- **X** = menu aktif yang sudah punya minimal satu bahan. **Y** = semua menu
  aktif.
- Angka ini **tidak akan pernah 100%**. Es teh, es kopi, es kosong, dan telur
  asin memang tanpa bahan, jadi selalu terhitung belum. Itu wajar, bukan
  kerusakan.
- Punya minimal satu bahan **bukan** berarti resepnya benar. Menu yang baru
  terisi sebagian bahannya tetap terhitung selesai. **Periksa centangnya, jangan
  hanya melihat angkanya.**

### Menemukan menu yang belum terpetakan

Pilih bahan yang paling sering dipakai (misalnya Telur Mentah), lalu periksa
daftar centangnya. Menu yang **tidak tercentang** padahal seharusnya memakai
bahan itu berarti belum terpetakan. Ulangi untuk bahan lain.

---

## 4. Membaca Hasil di Tutup Shift (Kasir)

Ada **dua tampilan berbeda** di tab **Tutup Buku**: satu untuk mengetik, satu
untuk membaca.

### ✍️ Langkah 3 · Hitung Sisa Bahan — tempat mengetik

- Isi hanya bahan yang benar-benar Bapak/Ibu hitung.
- Bahan yang **memang habis** → **tulis 0**. Angka 0 sekarang tercatat sebagai
  **0 sungguhan**, bukan "tidak dihitung". Ini penting: bahan yang habis justru
  kekurangan yang paling perlu terlihat.
- Bahan yang **tidak dihitung** → biarkan **kosong**. Jangan diisi 0 kalau
  sebenarnya tidak dihitung.

### 📋 Tabel Rekonsiliasi Bahan — tempat membaca

| Kolom | Artinya |
|---|---|
| **Awal** | Stok saat shift mulai. |
| **Terpakai** | Terjual menurut resep. |
| **Seharusnya** | Awal − Terpakai. |
| **Fisik** | Yang Bapak/Ibu hitung. |
| **Selisih** | `Pas` / `Kurang N` / `Lebih +N`. |

Tanda **—** berarti bahan itu **tidak dihitung**, bukan berarti nol.

### Kalau Ada yang Janggal

| Yang terlihat | Kemungkinan penyebab | Yang harus dilakukan |
|---|---|---|
| Terpakai 0 padahal menu itu terjual | Menu belum dipetakan | Lapor Owner untuk memetakan **setelah shift ditutup** |
| Selisih `Kurang` terus di bahan yang sama | Porsi lebih besar dari resep, atau bahan terbuang | Lapor Owner; Owner menyesuaikan jumlah per porsi **setelah shift ditutup** |
| Selisih `Lebih` terus | Jumlah per porsi kelebihan, atau stok awal salah hitung | Lapor Owner untuk dikoreksi **setelah shift ditutup** |
| Selisih hanya di satu shift | Salah hitung fisik | Hitung ulang bila shift masih terbuka; bila sudah diajukan, lapor Owner (perbaikan setelah shift ditutup) |
| Semua bahan bertanda — | Stok awal tidak diisi saat buka shift | Lapor Owner. Stok awal shift ini **tidak bisa diubah lagi** — pastikan hitungan terisi saat membuka shift berikutnya |

---

## 5. Menu Khusus

- **Menu tanpa bahan**: es teh, es kopi, es kosong, telur asin — memang tidak
  memotong stok, dan tidak akan pernah masuk hitungan X/Y menu terpetakan.
  **Bukan kerusakan aplikasi.**
- **Menu dobel**: jumlahnya sudah 2× di data. **Periksa angkanya, jangan
  digandakan lagi.** Kalau ragu apakah angkanya sudah benar, tanya Owner —
  jangan dikali dua sendiri.
- **Menu belum dipetakan**: menu baru atau yang rasanya belum diputuskan Owner
  (misalnya menu Indomie/Minas). Aplikasi tidak menebak.

---

## 6. Praktik Baik & Larangan

### ✅ Praktik Baik

- Hitung stok awal **sebelum** menekan Buka Shift — tidak bisa diubah
  setelahnya.
- Perbaiki jumlah per porsi **di antara shift**, supaya selisih shift itu tetap
  bisa dijelaskan.
- Kalau ragu: lapor Owner, jangan menebak.

### 🚫 Larangan

- Jangan mengubah jumlah per porsi **di tengah shift berjalan**.
- Jangan menghapus bahan yang sudah dipakai resep.
- Selisih bahan **tidak punya kolom catatan** — sampaikan langsung ke Owner,
  jangan ditulis di tempat lain.

---

## Kalau ragu, lapor Owner

Tidak ada yang perlu ditebak. Kalau angka terlihat aneh, bahan terasa tidak
cocok, atau ada menu yang belum jelas bahannya:

1. **Jangan** mengubah jumlah per porsi di tengah shift.
2. **Jangan** mengubah centang mapping sendiri kalau bukan Owner.
3. Sebutkan dengan jelas saat melapor: **nama bahan**, **nama menu**, dan
   **shift kapan** kejadiannya — supaya Owner bisa langsung memeriksa.
4. Perbaikan jumlah per porsi dan mapping dilakukan **setelah shift ditutup**,
   supaya selisih shift yang sedang berjalan tetap bisa dijelaskan.

> Stok awal adalah satu-satunya angka yang **tidak bisa diperbaiki** setelah
> shift dibuka. Karena itu, hitung dulu dengan tenang, baru tekan Buka Shift.

---

*Panduan ini juga tersedia di aplikasi: tab 📖 Panduan → Bahan Baku & Resep Menu.
Dokumen cetak — 2026-10-28.*
