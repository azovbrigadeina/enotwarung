# Desain: Data layer self-host (PHP + MySQL di cPanel), frontend tetap di Firebase Hosting

Tanggal: 2026-10-27
Status: menunggu persetujuan
Menggantikan: `2026-10-27-rtdb-cutover-design.md` (dibatalkan)

## Intent

Kuota Firestore Spark habis dan operasional warung terhenti. Mitigasi sementara
(RTDB) dibatalkan karena tetap bergantung pada kuota Firebase. Keputusan:
pindahkan **seluruh data** ke hosting cPanel Biznet NEO Lite milik sendiri
(PHP + MySQL), sementara **frontend statis tetap di Firebase Hosting**
`enot-warung.web.app` agar URL dan PWA yang sudah terpasang tidak berubah.
Pengguna tidak melihat perubahan apa pun.

Seam-nya tetap `src/lib/client-ledger.ts`: `page.tsx` hanya memanggil
`ledger.*`, dan hanya ada satu listener realtime (`watchDailyBooks`,
`page.tsx:961`) yang diganti polling.

## Goals

- Warung beroperasi penuh tanpa Firestore: login PIN, buka/tutup shift,
  transaksi, kas, laporan, rekap bahan, cetak struk.
- URL `enot-warung.web.app` tetap; PWA terpasang tetap bekerja; UI, alur, dan
  struk tidak berubah.
- API publik `client-ledger.ts` (nama fungsi, parameter, tipe record) tidak
  berubah, supaya `page.tsx` dan `src/domain/*` tidak disentuh.
- Semua data lama Firestore ikut pindah ke MySQL dan terverifikasi.
- Otorisasi setara `firestore.rules`, tetapi dijalankan **di server** (lebih
  kuat: klien tidak bisa memalsukan rekap atau menulis atas nama user lain).

## Non-goals

- Dual-write / sinkronisasi dua arah Firestore ↔ MySQL.
- Fitur offline baru (aplikasi sekarang memang tidak punya service worker
  maupun persistensi offline; paritas dipertahankan).
- Firebase Authentication, Cloud Functions, Cloud Run, billing.
- Perubahan UI atau fitur baru.

## Anti-goals

- Dua sumber data aktif bersamaan untuk data uang.
- Menyimpan logika nominal di dua tempat tanpa uji paritas.
- Menghapus/menimpa data Firestore sebelum MySQL terbukti stabil.

## Constraints

- Frontend static export (`output: 'export'`), tanpa server Node.
- API hanya PHP + MySQL dari cPanel; tanpa framework, tanpa Composer bila
  memungkinkan (upload manual via File Manager/FTP).
- HTTPS wajib di domain API (mixed content diblokir karena frontend HTTPS).
- Nominal integer rupiah, tanpa floating point.
- Warung 24 jam: jendela cutover pendek.
- `page.tsx` tidak boleh diubah kecuali penyesuaian tipe `AppUserRecord`
  (`pinHash` → `hasPin`) yang tidak terlihat pengguna.

## Pendekatan

- **A. Cutover penuh ke PHP + MySQL, frontend tetap di Firebase Hosting
  (dipilih).** URL tetap, kuota Firebase tidak pernah tersentuh lagi setelah
  cutover. Kerja: API PHP, skema MySQL, tulis ulang isi `client-ledger.ts`,
  migrasi data.
- **B. Semua pindah ke cPanel (termasuk frontend).** Sama-sama bebas Firebase,
  tetapi URL berubah dan PWA harus dipasang ulang. Tidak memenuhi
  "seamless". Tidak dipilih.
- **C. Failover dua arah Firestore ↔ MySQL.** "Live mirror" dari Firestore
  memakan kuota baca dan mati tepat saat kuota habis; sinkronisasi balik
  berisiko invoice dan rekap kas dobel. Tidak dipilih.

## Arsitektur

```
Browser (PWA di enot-warung.web.app, static export)
  │  fetch JSON + header X-Session-Id
  ▼
https://api.enot-warung.my.id/index.php   (PHP 8, front controller)
  │  PDO prepared statements
  ▼
MySQL (database cPanel, utf8mb4)
```

- Frontend di-deploy seperti sekarang: `npx next build` → `firebase deploy
  --only hosting --project enot-warung`.
- Build membaca `NEXT_PUBLIC_API_BASE` dari `.env.local`
  (`https://api.enot-warung.my.id`).
- Firebase SDK dihapus dari bundel aplikasi; dependensi `firebase` hanya
  dipakai `firebase-tools` untuk deploy Hosting (via `npx`).

## API

Satu front controller `index.php?r=<route>` di docroot subdomain
`api.enot-warung.my.id` (folder `public_html/api`), POST untuk mutasi dan GET
untuk baca, semua respons JSON `{ ok: true, data }` atau
`{ ok: false, code, message }`. `code` dipetakan ke pesan Indonesia lewat
`humanizeError`.

| Route | Metode | Fungsi ledger |
|---|---|---|
| `login` | POST | `loginWithPin` (payload hanya `{ pin }`, lihat Sesi) |
| `logout` | POST | `logoutClientSession` |
| `session.refresh` | POST | otomatis di setiap request |
| `users` / `users.save` | GET / POST | `listAppUsers` / `saveAppUser` |
| `categories` / `categories.save` | GET / POST | `listCategories` / `saveCategory` |
| `menu-items` / `menu-items.save` | GET / POST | `listMenuItems` / `saveMenuItem` |
| `ingredients` / `ingredients.save` | GET / POST | `listIngredients` / `saveIngredient` |
| `recipes.save` | POST | `saveMenuRecipe` |
| `books` | GET | `listDailyBooks` + target `watchDailyBooks` |
| `books.open` / `books.submit-close` / `books.confirm-close` / `books.reject-close` / `books.reopen` | POST | fungsi shift terkait |
| `transactions` (`?bookId=`) / `transactions.all` | GET | `listTransactions` / `listAllTransactions` |
| `transactions.record` / `transactions.cancel` | POST | `recordTransaction` / `cancelTransaction` |
| `cash` (`?bookId=`) / `cash.all` / `cash.record` | GET / GET / POST | fungsi kas terkait |
| `reports.menu-sales` / `reports.ingredient-recon` | GET | `getMenuSalesReport` / `getIngredientReconciliation` |
| `settings` / `settings.save` | GET / POST | `getStoreSettings` / `saveStoreSettings` |
| `audit-logs` | GET | `listAuditLogs` (300 terbaru) |

Aturan umum: setiap route mutasi memvalidasi sesi, role, status buku, dan
kepemilikan shift **sebelum** menulis; semua nilai uang divalidasi integer
`>= 0`.

**ID.** Layar login dan form master data di `page.tsx` sudah membuat ID sendiri
(`crypto.randomUUID()`) dan memakainya untuk state lanjutan; ID itu juga yang
menjadi salt hash PIN user. Jadi server **menerima ID dari klien** untuk
record domain (`users`, `categories`, `menu_items`, `ingredients`,
`daily_books`, `transactions`, `transaction_items`, `cash_movements`) dengan
validasi `^[A-Za-z0-9_-]{1,64}$` dan menolak ID yang seluruhnya angka. Server
hanya membuat ID untuk `sessions`, `audit_logs`, dan `login_attempts`.

**Idempotensi.** `api-client` hanya me-retry request GET. POST tidak diretry
otomatis (UI sudah punya guard `isLoading`). Semua mutasi memakai ID dari
klien + `INSERT ... ON DUPLICATE KEY UPDATE`/cek baris, sehingga request yang
terkirim ulang tidak menggandakan transaksi, item, kas, atau menaikkan counter
invoice dua kali. `transactions.record` mengembalikan record yang sudah ada
bila ID-nya sama.

**Login PIN-only.** `handlePinLogin` di `page.tsx` hanya mengirim PIN (tanpa
pilih user), jadi server mencari sendiri user yang cocok: ambil user aktif
yang punya `pin_hash` (`ORDER BY created_at_ms ASC, id ASC` agar deterministik
bila ada PIN kembar), verifikasi dengan `hash_equals`, dan berhenti di
percobaan pertama yang cocok. Biaya PBKDF2 600k per kandidat dibatasi rate
limit 5 percobaan gagal/menit per IP sehingga CPU shared hosting tetap aman.

## Sesi & otorisasi (port `firestore.rules`)

- Login: klien mengirim `{ pin }`; server mencoba user aktif satu per satu
  dengan `hash_equals` pada PBKDF2-SHA256 600k (salt = userId). PIN mentah
  hanya lewat HTTPS, tidak disimpan.
- Format hash yang harus didukung server: `pbkdf2$<64 hex>` (600k iterasi,
  format sekarang; komentar lama di `client-ledger.ts` yang menyebut 100k
  sudah usang) dan legacy `sha256(userId:pin)` tanpa prefix. Hash legacy
  yang cocok di-upgrade ke `pbkdf2$...` saat login sukses.
- `users.save` menerima `pinHash: "pbkdf2$..."` opsional dari klien (dihitung
  `pinHashForUser`). Field tidak dikirim = PIN lama dipertahankan; server
  memvalidasi format dan tidak pernah mengembalikan hash ke klien
  (`listAppUsers` → `hasPin: boolean`).
- Rate limit: maks 5 gagal per menit per IP di tabel `login_attempts`;
  pesan error tetap sama seperti sekarang. (Current user tidak dikirim, jadi
  pembatasan per `userId` tidak bisa dipakai sebelum user diketahui.)
- Sesi: baris `sessions(id, user_id, role, created_at_ms, expires_at_ms)`;
  TTL 15 menit, diperpanjang 5 menit terakhir pada request berikutnya.
  Server menolak sesi kedaluwarsa dengan `code = SESSION_EXPIRED` → UI
  menampilkan "Sesi berakhir. Masukkan PIN lagi.".
- Paritas aturan:
  - master data (`categories`, `menu_items`, `ingredients`, `users`,
    `store_settings`, buka/konfirmasi/tolak/reopen buku) → role `owner`;
  - transaksi & kas → sesi `cashier` yang `userId == daily_books.cashier_user_id`
    atau `owner`; hanya pada buku `status = 'open'`;
  - `transactions` hanya bisa dibuat/dibatalkan (tidak ada edit/hapus);
    pembatalan hanya owner, hanya field pembatalan yang berubah;
  - `cash_movements` dan `audit_logs` append-only (tidak ada endpoint
    update/delete);
  - buku: `book_date`, `opening_cash_amount`, `opened_by_user_id`,
    `cashier_user_id` immutable; transisi status hanya
    `open → menunggu_konfirmasi` (kasir/owner) dan `menunggu_konfirmasi →
    closed` / `open` (owner);
  - satu shift aktif: `openDailyBook` gagal bila ada buku berstatus
    `open`/`menunggu_konfirmasi`.
- Tanggal WIB dihitung server (`Asia/Jakarta`); dokumen
  `system_meta/wib_today` tidak diperlukan lagi.
- Setiap mutasi menulis `audit_logs` di server dengan `actorUserId` dari
  sesi, bukan dari payload.

## Skema MySQL (ringkas)

Semua tabel InnoDB, `utf8mb4`, tanpa `AUTO_INCREMENT` untuk ID domain
(ID dipertahankan dari Firestore agar migrasi & tautan stabil).

- `users(id, name, role, email, pin_hash, is_active, created_at_ms)`
- `sessions(id, user_id, role, created_at_ms, expires_at_ms)` + index
  `expires_at_ms`; pembersihan baris kedaluwarsa saat login/refresh.
- `login_attempts(id, user_id, ip, attempted_at_ms)` + index waktu.
- `categories(id, name, sort_order, is_active)`
- `menu_items(id, category_id, name, image_url, sale_price, sort_order,
  is_active, recipe JSON)`
- `ingredients(id, name, unit, is_active, sort_order)`
- `daily_books(... semua field `DailyBookRecord` ...,
  `opening_ingredients JSON`, `actual_closing_ingredients JSON`,
  `status ENUM('menunggu_owner','open','menunggu_konfirmasi','closed')`,
  `book_date CHAR(10)`, `cashier_user_id` nullable untuk buku lama) +
  index `book_date`, `status`.
- `transactions(id, daily_book_id, invoice_number, created_by_user_id,
  created_by_name, status, payment_method, total_amount, paid_amount,
  change_amount, notes, created_at_ms, cancelled_at_ms, cancelled_by_user_id,
  cancel_reason, ingredient_usage JSON)` + `UNIQUE(daily_book_id,
  invoice_number)` (**bukan** unik global: dua shift pada tanggal yang sama
  sama-sama mulai dari `INV-YYYYMMDD-0001`) + index `daily_book_id`,
  `created_at_ms`.
- `transaction_items(id, transaction_id, menu_item_id, category_name_snapshot,
  item_name_snapshot, unit_price_snapshot, quantity, line_total)` +
  index `transaction_id`.
- `cash_movements(id, daily_book_id, type, source, category, amount, notes,
  created_by_user_id, created_by_name, created_at_ms)` + index
  `daily_book_id`, `created_at_ms`.
- `audit_logs(id, actor_user_id, actor_name, action, entity_type, entity_id,
  before_data, after_data, created_at_ms)` + index `created_at_ms`.
- `store_settings(id = 'default', store_name, store_address,
  qris_merchant_name, qris_nmid, qris_image_url, updated_at_ms,
  updated_by_user_id)`
- `counters(id, value)` — `invoice_<bookId>` (nomor invoice) dan
  `active_book_lock`.

## Operasi atomik (server)

- `transactions.record` dalam satu transaksi SQL:
  1. `SELECT ... FOR UPDATE` buku; pastikan `open` + pemegang shift;
  2. baca harga & resep menu dari DB (bukan dari klien), hitung
     `line_total`, `total_amount`, `change_amount`, `ingredient_usage`;
  3. `SELECT ... FOR UPDATE` counter `invoice_<bookId>`, naikkan, format
     `INV-YYYYMMDD-NNNN`;
  4. insert `transactions` + `transaction_items`;
  5. hitung ulang agregat buku dari DB dan update `daily_books`;
  6. insert `audit_logs`; COMMIT.
- `books.open`: `FOR UPDATE` pada baris lock, cek tidak ada shift aktif,
  insert buku + update lock.
- `transactions.cancel`, `cash.record`, `books.submit-close`,
  `books.confirm-close`, `books.reject-close`, `books.reopen`,
  `recipes.save`, `settings.save`: transaksi SQL + recalculate agregat buku +
  audit.
- Agregat buku dihitung **hanya** di server dari tabel transaksi/kas.
  Aturan kategori beban (`belanja_bahan`, `operasional`, `lainnya`) disalin ke
  `api/lib/accounting.php` dan dijaga uji paritas terhadap
  `src/domain/accounting-math.ts` (lihat Pengujian).

## Sinkronisasi ke UI

`watchDailyBooks` tetap mengembalikan fungsi unsubscribe, tetapi internalnya:
`setInterval` 5 detik ke `books` + refresh saat `visibilitychange`/`focus`,
berhenti saat unsubscribe. Error jaringan tidak menghentikan polling; UI
memakai data terakhir. Semua aksi mutasi tetap memakai respons server
(kembalian record terbaru), jadi tampilan langsung berubah tanpa menunggu
polling.

## Migrasi data

1. `scripts/migrate-firestore-to-mysql.mjs` — baca semua koleksi lewat Firestore REST
   (`key=<API_KEY>` publik, rules baca `true`), paginasi, tulis SQL dump
   `migration/firestore.sql` (`INSERT ... ON DUPLICATE KEY UPDATE`), termasuk
   `transaction_items` dan counter invoice
   (`system_meta/invoice_<bookId>` → tabel `counters`). Bila counter tidak
   ada, turunkan `seq` dari nomor invoice tertinggi buku itu. Tidak butuh
   kredensial DB di laptop.
2. Import via phpMyAdmin cPanel (atau `mysql < firestore.sql`).
3. Verifikasi: jumlah baris dan total `total_amount` per buku, total
   `cash_movements.amount`, jumlah `users`, `menu_items`, `daily_books`
   dibanding hasil ekspor (skrip mencetak ringkasan).
4. Delta: jalankan ekspor ulang tepat sebelum cutover (ID stabil, aman
   ditimpa), import, ulangi verifikasi.
5. Setelah cutover: `firestore.rules` dijadikan baca-saja (`allow write:
   if false`) agar tidak ada penulisan nyasar dan kuota tidak terpakai. Data
   Firestore disimpan sebagai arsip, tidak dihapus.

## Keamanan

- `enot-api-config.php` (kredensial DB) disimpan **di luar** docroot, di
  `/home/<user>/`; tidak pernah masuk git. Path di-resolve
  `dirname(__DIR__, 3)` dari `api/lib/config.php`, bisa dioverride env
  `ENOT_CONFIG`.
- PDO prepared statement untuk semua query; tidak ada string SQL dari input.
- CORS: hanya `https://enot-warung.web.app` (plus `http://localhost:3000`
  untuk dev); header `Content-Type`, `X-Session-Id`; `OPTIONS` → 204; tanpa
  cookie. API sendiri disajikan dari `https://api.enot-warung.my.id`.
- `X-Content-Type-Options: nosniff`, `Cache-Control: no-store` untuk respons
  API, `display_errors=0` di produksi.
- `.htaccess` menolak akses langsung ke `api/lib/`, file `*.sql`, dan
  mematikan directory listing.
- Batas ukuran request (mis. 1 MB) dan validasi panjang string.

## Dampak file

- `src/lib/client-ledger.ts`: ganti internal Firestore → `fetch`; tipe &
  signature publik tetap. `AppUserRecord.pinHash` → `hasPin: boolean`
  (hash tidak pernah dikirim ke klien lagi).
- `src/lib/api-client.ts` (baru): base URL, sesi (localStorage), retry
  jaringan, pemetaan error.
- `src/lib/firebase-client.ts`: dihapus beserta pemakaian `firebase` di app.
- `src/app/page.tsx`: hanya penyesuaian `hasPin` (3 tempat) dan tipe.
- `api/index.php`, `api/lib/*.php`, `api/.htaccess` (baru).
- `db/schema.sql` (baru), `db/seed-dev.sql` (opsional).
- `scripts/migrate-firestore-to-mysql.mjs` (baru).
- `.env.example`: tambah `NEXT_PUBLIC_API_BASE`.
- `docs/DOKUMENTASI.md` dan `AGENTS.md`: perbarui arsitektur & cara deploy.
- RTDB: `database.rules.json`, `getRtdb()`, skrip emulator RTDB dibatalkan
  dan dihapus.

## Pengujian

- `npx tsc --noEmit`, `npm test`, `npx next build` (wajib lulus).
- Lingkungan uji lokal: Docker Compose `php:8.2-cli` (pdo_mysql) + MariaDB 10.11,
  database uji terpisah; `docker compose up -d` lalu jalankan smoke test.
- Unit test PHP (PHPUnit di container) untuk fungsi murni di `api/lib/`.
- Unit test baru untuk `api-client` (mock fetch): pemetaan error, retry,
  refresh sesi.
- `scripts/api-smoke.mjs` terhadap API staging: login owner/kasir, buka shift,
  transaksi cash & QRIS, kas masuk/keluar, ajukan tutup, konfirmasi, reopen,
  batal transaksi, laporan, rekap, settings.
- Uji negatif: tanpa sesi, sesi kedaluwarsa, kasir bukan pemegang shift,
  kasir menulis master data, transaksi pada buku non-`open`, nominal negatif,
  edit/hapus kas/audit.
- Uji paritas angka: fixture transaksi+kas yang sama dihitung
  `accounting-math.ts` (vitest) dan lewat API (smoke) — hasil
  `total_sales`, `total_expense`, `net_income`, `expected_cash` harus identik.
- Uji migrasi: bandingkan ringkasan ekspor vs isi MySQL, termasuk counter
  invoice buku yang masih `open` (transaksi berikutnya tidak boleh memakai
  nomor yang sudah terpakai) dan baris lama berstatus `menunggu_owner` /
  tanpa `cashier_user_id`.
- Uji manual di PWA: URL lama, login, struk Bluetooth, cetak laporan A4.

## Rollback

- Build lama tetap bisa di-deploy ulang (`firebase deploy --only hosting`),
  tetapi data setelah cutover hanya ada di MySQL. Rollback yang didukung:
  perbaiki API/MySQL. Rollback ke Firestore = prosedur darurat manual
  (ekspor MySQL → import Firestore), bukan fitur.
- Sebelum cutover, MySQL harus sudah berisi data lengkap dan lolos
  verifikasi; build baru hanya di-deploy setelah itu.

## Prasyarat

- cPanel punya MySQL, phpMyAdmin, PHP 8.0+ (dengan `pdo_mysql`, `json`,
  `mbstring`), dan **domain/subdomain dengan HTTPS valid** (AutoSSL).
  Bila tidak ada HTTPS, opsi A gagal (mixed content) dan harus jatuh ke B.
- Domain `enot-warung.my.id` sudah dibeli. Yang masih harus dikerjakan:
  A record `api` → IP cPanel, tambah domain di cPanel, lalu AutoSSL sampai
  `https://api.enot-warung.my.id` bergembok valid.
- Kredensial DB dan user MySQL dibuat di cPanel.
- Kuota Firestore tersedia saat ekspor (reset harian) atau data diambil dari
  arsip/emulator.
- Akses File Manager/FTP untuk upload `api/` dan `out/`.

## Yang diserahkan ke builder

- Struktur internal `api/lib/*` dan nama helper.
- Detail bentuk `db/schema.sql` (tipe kolom, collation, index tambahan).
- Cara chunking ekspor bila data besar.
- Penamaan variabel/komentar dan gaya kode PHP.
