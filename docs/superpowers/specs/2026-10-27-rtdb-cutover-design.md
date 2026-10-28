# Desain: Cutover data layer Firestore → Realtime Database

> ## ⚠️ DIBATALKAN / SUPERSEDED
>
> Rencana cutover ke Realtime Database **dibatalkan** sebelum dieksekusi:
> RTDB tetap bergantung pada kuota Firebase (penyebab awal gangguan), sehingga
> tidak menyelesaikan akar masalah. Digantikan sepenuhnya oleh
> **`2026-10-27-selfhost-mysql-design.md`** (API PHP + MySQL di cPanel,
> frontend tetap Firebase Hosting).
>
> Dokumen di bawah ini dipertahankan sebagai catatan historis — JANGAN
> diimplementasikan.

Tanggal: 2026-10-27
Status: menunggu persetujuan

## Intent

Kuota Firestore Spark habis sehingga operasional warung terhenti. Mitigasi:
pindahkan seluruh data layer ke Firebase Realtime Database (RTDB) yang sudah
ada di project `enot-warung` (region asia-southeast1), tetap di Spark tanpa
billing. Sifat mitigasi sementara. Rencana lanjutan: self-host; seam-nya
adalah `src/lib/client-ledger.ts` karena `page.tsx` hanya mengimpor `ledger.*`.

## Goals

- Toko beroperasi kembali penuh: login PIN, buka/tutup shift, transaksi,
  kas, laporan, rekap, cetak struk.
- Semua data lama Firestore ikut pindah ke RTDB.
- Tidak menambah biaya; tetap Spark.
- `page.tsx` dan seluruh `src/domain/*` tidak diubah.
- API publik `client-ledger.ts` (nama fungsi, tipe record) tidak berubah.
- Konsumsi bandwidth RTDB ditekan agar aman di batas Spark (10 GB/bulan,
  100 koneksi).

## Non-goals

- Self-host sekarang. Hanya menjaga seam tetap bersih.
- Dual-write berkelanjutan Firestore+RTDB.
- Migrasi Firebase Authentication. Login PIN client-side dipertahankan.
- Perubahan UI/fitur baru.

## Anti-goals

- Dua sumber data aktif bersamaan.
- Menyimpan logika uang di dua tempat.
- Menghapus data Firestore sebelum cutover terbukti stabil.

## Constraints

- Static export, client-only, tanpa server.
- Tanpa billing, tanpa Cloud Run.
- `gcloud` tidak tersedia; migrasi pakai Firebase CLI (`firebase database:get/set`)
  dan Firestore REST dengan API key publik (rules baca `true`).
- Warung 24 jam: jendela cutover hanya beberapa menit.
- Nominal integer rupiah.
- Rules RTDB tidak punya `getAfter`/`exists()` lintas path seperti Firestore;
  validasi memakai `root.child(...)` dan `newData`.

## Pendekatan

- **A. Patch hemat reads Firestore dulu.** Cepat, tetapi tidak memenuhi
  permintaan RTDB dan kuota tetap bisa habis. Tidak dipilih.
- **B. Cutover penuh ke RTDB (dipilih).** Tulis ulang internal
  `client-ledger.ts`, migrasi data sekali, rules RTDB. `page.tsx` tetap.
- **C. Layer `LedgerStore` + dua implementasi.** Rollback paling aman, tetapi
  kerja paling banyak; `client-ledger.ts` sudah menjadi interface de facto.
  Tidak dipilih.

## Model data RTDB

Node root meniru koleksi Firestore, memakai ID dokumen lama sebagai key:

```
/users/{userId}
/sessions/{sessionId}
/categories/{id}
/menu_items/{id}
/ingredients/{id}
/daily_books/{id}
/transactions/{txId}            <- dailyBookId dipertahankan sebagai field
/cash_movements/{id}
/audit_logs/{id}
/store_settings/default
/system_meta/wib_today
/system_meta/invoice_{bookId}
/system_meta/active_book_lock
```

Perubahan bentuk data:

- `transaction_items` dihapus sebagai node terpisah. `items[]` dan
  `ingredientUsage[]` di-embed ke dokumen transaksi (menghapus N+1 query
  `hydrateTransactions`).
- Index RTDB lewat `.indexOn` pada `/transactions`: `dailyBookId`,
  `createdAtMs`, `transactionId`. Query per buku memakai
  `orderByChild('dailyBookId').equalTo(bookId)`; all-time memakai
  `orderByChild('createdAtMs').limitToLast(3000)`.
- `/cash_movements` diberi `.indexOn` `dailyBookId`, `createdAtMs`.
- `/audit_logs` `.indexOn` `createdAtMs`; daftar dibatasi `limitToLast(300)`.

Operasi atomik:

- `openDailyBook` dan `recordTransaction` (counter invoice) memakai
  `runTransaction` RTDB pada `/system_meta/active_book_lock` dan
  `/system_meta/invoice_{bookId}`.
- `recalculateBook` memakai satu `update()` multi-path (atomik) untuk
  agregat buku + audit log.

## Security rules (`database.rules.json`)

Paritas dengan `firestore.rules`:

- Baca publik untuk katalog, buku, transaksi, kas, settings, audit, users,
  sessions (sama seperti Firestore sekarang).
- Tulis wajib membawa `_ses`; rules membaca
  `root.child('sessions').child(newData.child('_ses').val())` dan memastikan
  `expiresAtMs > now`, `userId` cocok, `role` konsisten dengan
  `root.child('users')/role`, dan user aktif.
- Master data (`categories`, `menu_items`, `ingredients`, `users`,
  `store_settings`, `daily_books` open/confirm/reject) hanya sesi owner.
- `transactions` dan `cash_movements` hanya sesi pemegang shift
  (`cashierUserId` buku) atau owner.
- `audit_logs` append-only (`!data.exists()`), `sessions` boleh dibuat/
  diperbarui dengan TTL ≤ 20 menit, boleh dihapus.
- Validasi nominal: `newData.isNumber()`, `newData.val() >= 0`,
  `newData.val() % 1 === 0`.

Catatan keamanan: sama seperti sebelumnya, PIN tidak diverifikasi rules
(known limitation Spark). Tidak menurunkan proteksi yang ada.

## Migrasi data

1. Skrip sekali pakai `scripts/migrate-firestore-to-rtdb.mjs`:
   - Baca koleksi via Firestore REST (`projects/enot-warung/databases/(default)/documents/<koleksi>`,
     `key=<API_KEY>`) karena rules baca `true`.
   - Gabungkan `transaction_items` ke `transactions.items` berdasarkan
     `transactionId`.
   - Tulis JSON tree; unggah via `firebase database:set / <file> --force`.
2. Delta: jalankan ekspor ulang tepat sebelum deploy build RTDB untuk menangkap
   transaksi yang masuk selama pengerjaan; ID stabil sehingga overwrite aman.
3. Setelah cutover, ubah `firestore.rules` menjadi baca saja
   (`allow write: if false`) agar kuota Firestore tidak terpakai dan tidak ada
   penulisan nyasar. Data Firestore disimpan sebagai arsip, tidak dihapus.

## Optimasi gratisan

- Embed items → menghapus ratusan read per refresh.
- `listAllTransactions` di-cache di memori (TTL 30 dtk) + debounce refresh
  800 ms yang sudah ada; batas 3000 transaksi dipertahankan.
- `onValue` hanya untuk `/daily_books` (paritas `watchDailyBooks`).
- Aktifkan cache offline RTDB bawaan; `keepSynced` hanya untuk node kecil
  (`daily_books`, `system_meta`, `sessions`).
- `audit_logs` dibatasi 300 terbaru.
- Firestore write dimatikan setelah cutover.

## Dampak file

- `src/lib/firebase-client.ts`: tambah `getRtdb()` + koneksi emulator RTDB.
- `src/lib/client-ledger.ts`: tulis ulang internal; tipe & signature tetap.
- `database.rules.json`: baru.
- `firebase.json`: tambah `database.rules`, emulator database port 9000.
- `scripts/emulator-dev.sh`: seed/export RTDB.
- `scripts/migrate-firestore-to-rtdb.mjs`: baru.
- `firestore.rules`: read-only setelah cutover.
- `AGENTS.md`: perbarui arsitektur (Firestore → RTDB).

## Pengujian

- Emulator RTDB + seed: login owner/kasir, buka shift, transaksi cash & QRIS,
  kas masuk/keluar, ajukan tutup, konfirmasi/tolak, reopen, batal transaksi,
  laporan menu, rekap bahan, ringkasan all-time, struk.
- `npx tsc --noEmit`, `npm test`, `npx next build`.
- Uji rules negatif di emulator: tulis tanpa `_ses`, sesi kedaluwarsa, kasir
  bukan pemegang shift, owner-only.
- Uji migrasi: bandingkan jumlah & total nominal transaksi Firestore vs RTDB.

## Rollback

Build lama masih bisa di-deploy ulang ke hosting. Karena sumber data pindah,
data yang masuk setelah cutover perlu diekspor ulang RTDB → Firestore (butuh
kredensial admin) sebelum rollback. Ini prosedur manual darurat, bukan fitur.

## Prasyarat cutover (checklist)

- API key migrasi: web API key publik dari `src/lib/firebase-client.ts`
  (Firestore REST menolak key ter-restriksi; key ini unrestricted).
- Ekspor Firestore hanya bisa jalan saat kuota baca tersedia (reset harian
  ~14:00 WIB). Ekspor penuh pertama bisa dilakukan kapan pun kuota hidup;
  delta re-export dilakukan tepat sebelum deploy.
- RTDB instance `enot-warung-default-rtdb` (asia-southeast1) WAJIB kosong
  sebelum `database:set / --force`; verifikasi via `firebase database:get /`
  dan batalkan bila ada data. Rules RTDB saat ekspor dibuka sementara
  (`".write": true` di masa migrasi), dikunci sesuai bagian Security rules
  tepat setelah data masuk.
- CLI `firebase` dijalankan dari mesin ini; verifikasi `firebase projects:list`
  sebelum mulai.
- Toko memang sudah terhenti karena kuota, jadi tidak ada client lama yang
  aktif menulis; cutover sekaligus mengembalikan operasional.
- Volume data diukur saat ekspor (jumlah transaksi, rata-rata item). Bila
  bandwidth 10 GB/bulan berisiko, cache `listAllTransactions` diperketat
  (TTL lebih panjang / hanya 30 hari terakhir) tanpa mengubah API.

## Yang diserahkan ke builder

- Struktur fungsi internal RTDB dan nama helper.
- Detail shape `database.rules.json` per node.
- Cara chunking migrasi bila data besar.
- Penamaan variabel/komentar.
