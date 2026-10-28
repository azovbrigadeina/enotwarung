# Rekon Bahan Baku per Shift — Design

Tanggal: 2026-10-26
Status: menunggu persetujuan

## Tujuan
Owner bisa memetakan menu → bahan baku, lalu setiap shift memiliki rekon
pemakaian bahan: stok awal (input manual saat buka shift) − pemakaian dari
penjualan = seharusnya sisa. Hitungan fisik saat tutup shift dibandingkan
dengan angka itu untuk mendeteksi fraud.

Contoh: ayam awal 30, terjual setara 20, deklarasi sisa 5 → selisih −5.

## Non-goals
- Bukan sistem inventori penuh: tidak ada pembelian menambah stok di tengah
  shift (keputusan owner: stok shift tertutup sampai tutup buku).
- Tidak menghitung bahan untuk menu tanpa resep.
- Tidak mengubah perhitungan uang/kas yang sudah ada.

## Keputusan yang sudah disepakati
1. Stok awal diisi **manual** setiap buka shift.
2. **Pembatalan nota otomatis mengembalikan stok** (nota `cancelled`
   dikecualikan dari pemakaian).
3. Rekap rekon **ditambahkan ke layar yang sudah ada** (tutup shift + laporan
   cetak), bukan tab baru.
4. Alat mapping: **per bahan** dengan saran otomatis dari nama menu.
5. Stok shift tertutup sampai tutup buku (pembelian tidak menambah stok).

## Model data (Firestore)
- `ingredients/{id}`: `name`, `unit` (`potong|gram|ml|pcs|bungkus`),
  `isActive`, `sortOrder`.
- `menu_items.recipe`: `[{ ingredientId, qty }]` — qty per porsi, integer
  dalam satuan bahan. Menu tanpa `recipe` = tidak diawasi.
- `daily_books.openingIngredients`: `[{ ingredientId, qty }]` diisi owner saat
  buka shift.
- `daily_books.actualClosingIngredients`: `[{ ingredientId, qty }]` diisi
  kasir saat ajukan tutup.
- `transactions.ingredientUsage`: `[{ ingredientId, qty }]` — **snapshot**
  pemakaian saat nota dibuat, agar perubahan resep tidak mengubah laporan
  shift lampau.

## Perhitungan
```
terpakai(ingredient) = Σ ingredientUsage pada transaksi status 'paid'
seharusnya = openingIngredients − terpakai
selisih    = actualClosingIngredients − seharusnya
```
- Pembatalan: transaksi `cancelled` tidak dihitung → stok kembali otomatis.
- Fungsi murni `calculateIngredientReconciliation` di
  `src/domain/ingredient-math.ts`, diuji unit test.
- Ringkasan shift menampilkan: stok awal, terpakai, seharusnya, fisik,
  selisih (merah bila ≠ 0).

## Alur UI
1. **Owner → Kelola Bahan Baku** (di tab menu existing): CRUD bahan.
2. **Owner → Mapping per bahan**: pilih bahan, sistem menyarankan menu yang
   namanya mengandung kata kunci bahan (mis. "ayam"), owner mencentang +
   mengisi qty per porsi. Indikator cakupan: "23/115 menu terpetakan".
3. **Buka shift**: form stok awal bahan (hanya bahan aktif) di samping modal
   uang. Kosong = 0.
4. **Tutup shift**: langkah tambahan "Hitung sisa bahan" untuk bahan yang
   punya stok awal/pemakaian, lalu tampil tabel selisih.
5. **Laporan cetak**: blok "Rekon Bahan Baku" ditambahkan ke laporan shift.

## Keamanan & konsistensi
- Rules: `ingredients` baca publik, tulis hanya sesi owner (pola sama dengan
  `categories`).
- `daily_books` tetap satu-satunya sumber rekap; penulisan tetap lewat
  `saveDailyBook` + audit log.
- Nominal/qty selalu integer.
- Semua mutasi UI memakai guard `isLoading` seperti fitur lain.

## Yang diserahkan ke implementer
- Nama field & bentuk komponen UI final.
- Kata kunci saran otomatis (sinonim: "ayam", "teh", "es", "cup", "beras").
- Apakah bahan nonaktif disembunyikan atau ditandai di form tutup shift.

## Rencana verifikasi
- Unit test: perhitungan rekon, pembatalan mengembalikan stok, resep berubah
  tidak mengubah shift lampau.
- Uji manual di emulator: buka shift dengan stok, jual menu, batalkan nota,
  tutup shift, cek selisih.
- `npx tsc --noEmit`, `npm test`, `npx next build`.
