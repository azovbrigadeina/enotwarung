# Aplikasi Manajemen Warung Mak Enot - Product Requirements Document (V1)

## 1) Summary
Aplikasi ini adalah sistem pencatatan kasir visual dan pembukuan harian untuk **Warung Mak Enot** (warung makan/minuman sederhana *made-to-order*, seperti soto, minuman, dan lauk pendamping). Ketika pelanggan selesai memilih/menyantap menu dan hendak membayar, kasir melihat pesanan pelanggan, mengetuk gambar menu beserta kuantitasnya di layar tablet/HP, lalu mencatat pembayaran secara **Cash (Tunai)** atau **QRIS milik toko**.

Fokus utama produk ini adalah:
1. **Kecepatan & Kemudahan Kasir:** Login cukup dengan **PIN 4–6 digit** (dilengkapi **Auto-Logout / Lock Screen** otomatis saat tidak ada aktivitas agar aman), antarmuka kasir berbasis **kartu gambar menu** dengan harga bulat, dan selesai dalam satu layar.
2. **Rekap Penjualan per Menu & Keuntungan:** Owner dapat memantau dari mana saja berapa porsi tiap menu yang terjual hari ini (misal: berapa porsi Soto, berapa gelas Minuman, berapa Lauk), berapa uang masuk via Cash vs QRIS, berapa pengeluaran/belanja harian, dan berapa keuntungan bersihnya.
3. **Tutup Buku Harian (*End-of-Day Closing*) & Audit Uang:** Di akhir hari operasional, dilakukan rekonsiliasi antara catatan sistem dengan **uang tunai fisik di laci** serta **mutasi QRIS**. Sistem mencatat selisih (Pas / Kurang / Lebih) dan mengunci buku harian tersebut agar tidak bisa diubah lagi.

**Assumptions:**
- **Single-Warung (1 Usaha):** Sistem difokuskan untuk 1 warung tanpa kerumitan multi-cabang/multi-outlet.
- **Made-to-Order (Tanpa Stok Bahan Fisik):** Makanan dan minuman dibuat saat dipesan; sistem tidak melacak stok bahan mentah, melainkan fokus pada jumlah porsi terjual per item menu.
- **Harga Bulat & Bersih:** Harga yang tertera pada menu adalah harga final dalam Rupiah (0 desimal) tanpa perhitungan pajak (PPN) atau *service charge*.
- **QRIS Manual:** Pembayaran QRIS dicatat sebagai metode pembayaran untuk memisahkan laci tunai dan saldo non-tunai toko (bukan integrasi otomatis ke payment gateway).
- **Keamanan Akses Kasir:** Kasir login menggunakan PIN angka dan sesi otomatis terkunci (*auto-logout*) jika layar tidak disentuh selama batas waktu inaktivitas (default 3 menit).
- **Jejak Audit & Penguncian Buku:** Transaksi yang sudah dibayar tidak dapat dihapus (hanya bisa dibatalkan oleh Owner dengan alasan wajib), dan transaksi pada buku harian yang sudah berstatus `closed` (Tutup Buku) terkunci permanen.

---

## 2) Tech Stack
- **Framework** → **Next.js (App Router, TypeScript)** → mendukung aplikasi kasir responsif (tablet/HP) dan dashboard Owner dalam satu basis kode.
- **Database & ORM** → **PostgreSQL + Drizzle ORM (atau Prisma)** → menjaga integritas relasi transaksi, buku harian (`DailyBook`), arus kas, dan `AuditLog` secara ACID.
- **Auth & Session** → **Token/Cookie Session (HTTP-only)** → mendukung login Email + Password untuk `owner` dan login **PIN 4–6 digit** cepat untuk `cashier`, ditambah *client-side idle watcher* untuk **Auto-Logout**.
- **Styling** → **Tailwind CSS** → cepat membangun grid gambar menu yang ramah sentuhan (*touch-friendly*) dan laporan tabel yang bersih.
- **Key Libraries** → **Zod** untuk validasi input server/client, **date-fns** untuk format tanggal/waktu zona lokal (WIB), dan **TanStack Table** untuk tabel rekapitulasi dan laporan audit.
- **Storage Gambar Menu** → Penyimpanan file statis/lokal terkelola atau object storage ringan dengan dukungan URL gambar (`imageUrl`).

---

## 3) User Roles
| Role | Metode Login | Hak Akses |
|---|---|---|
| **Owner** | Email + Password (atau PIN di perangkat kasir) | Akses penuh: melihat Dashboard & laporan keuntungan dari mana saja, melihat rekap penjualan per item/kategori, mengelola daftar menu & foto menu, mengelola akun/PIN kasir, mencatat kas masuk/keluar, melakukan/membuka kunci Tutup Buku, membatalkan transaksi salah input, dan memeriksa `AuditLog`. |
| **Kasir** | PIN 4–6 Digit (dengan Auto-Logout saat idle) | Membuka buku harian (input modal kembalian awal di laci), menginput transaksi penjualan melalui layar gambar menu, mencatat pengeluaran/belanja harian dari laci kas, melihat riwayat transaksi pada hari aktif, dan melakukan **Tutup Buku Harian** (input uang fisik laci & cek QRIS). Tidak dapat menghapus/membatalkan transaksi yang sudah lunas atau mengubah harga menu. |

---

## 4) Data Model

### 1. `User`
- `id`: string (UUID), primary key
- `name`: string
- `role`: enum `owner`, `cashier`
- `email`: string, unique, nullable *(wajib untuk `owner`, opsional untuk `cashier`)*
- `passwordHash`: string, nullable *(wajib untuk `owner`)*
- `pinHash`: string, nullable *(wajib untuk `cashier` sebagai akses cepat 4–6 digit, opsional untuk `owner`)*
- `isActive`: boolean, default `true`
- `lastLoginAt`: timestamp, nullable
- `createdAt`: timestamp

### 2. `Category`
- `id`: string (UUID), primary key
- `name`: string, unique *(contoh: "Makanan / Soto", "Minuman", "Lauk & Tambahan")*
- `sortOrder`: number, default `0`
- `isActive`: boolean, default `true`

### 3. `MenuItem`
- `id`: string (UUID), primary key
- `categoryId`: string, foreign key ke `Category.id`
- `name`: string, unique *(contoh: "Soto Ayam", "Es Teh Manis", "Sate Telur Puyuh")*
- `imageUrl`: string, nullable *(foto/ikon menu yang ditampilkan di kartu layar kasir)*
- `salePrice`: integer *(harga jual bulat dalam Rupiah, misal `15000`)*
- `sortOrder`: number, default `0`
- `isActive`: boolean, default `true`
- `createdAt`: timestamp
- `updatedAt`: timestamp

### 4. `DailyBook` (Buku Harian & Tutup Buku)
- `id`: string (UUID), primary key
- `bookDate`: date (`YYYY-MM-DD`), unique *(1 buku per hari operasional)*
- `status`: enum `open`, `closed`
- `openedByUserId`: string, foreign key ke `User.id`
- `openedAt`: timestamp
- `openingCashAmount`: integer, default `0` *(modal uang receh/kembalian awal di laci)*
- `closedByUserId`: string, nullable, foreign key ke `User.id`
- `closedAt`: timestamp, nullable
- **Rekonsiliasi Uang Tunai (Laci Kasir):**
  - `expectedCashAmount`: integer, default `0` *(rumus: `openingCashAmount` + Total Penjualan `cash` - Total Kas Keluar `cash_drawer` + Total Kas Masuk `cash_drawer`)*
  - `actualCashCounted`: integer, nullable *(jumlah uang tunai fisik yang dihitung di laci saat Tutup Buku)*
  - `cashDifference`: integer, nullable *(`actualCashCounted - expectedCashAmount`; 0 = Pas, negatif = Kurang, positif = Lebih)*
- **Rekonsiliasi Saldo QRIS:**
  - `expectedQrisAmount`: integer, default `0` *(rumus: Total Penjualan `qris` - Total Kas Keluar `qris`)*
  - `actualQrisCounted`: integer, nullable *(jumlah mutasi masuk QRIS hari itu yang dicek saat Tutup Buku)*
  - `qrisDifference`: integer, nullable *(`actualQrisCounted - expectedQrisAmount`)*
- **Ringkasan Laba Harian:**
  - `totalSalesAmount`: integer, default `0` *(Total Penjualan `cash` + `qris` yang berstatus `paid`)*
  - `totalExpenseAmount`: integer, default `0` *(Total Pengeluaran/Belanja dari `CashMovement` tipe `cash_out`)*
  - `netIncomeAmount`: integer, default `0` *(`totalSalesAmount - totalExpenseAmount`)*
- `closingNotes`: string, nullable *(wajib diisi jika terdapat selisih kas atau QRIS)*

### 5. `Transaction`
- `id`: string (UUID), primary key
- `dailyBookId`: string, foreign key ke `DailyBook.id`
- `invoiceNumber`: string, unique *(format otomatis: `INV-YYYYMMDD-XXXX`)*
- `createdByUserId`: string, foreign key ke `User.id`
- `status`: enum `paid`, `cancelled`
- `paymentMethod`: enum `cash`, `qris`
- `totalAmount`: integer *(jumlah total harga seluruh item)*
- `paidAmount`: integer *(nominal uang yang diterima dari pembeli; untuk QRIS sama dengan `totalAmount`)*
- `changeAmount`: integer, default `0` *(`paidAmount - totalAmount`)*
- `notes`: string, nullable *(catatan opsional transaksi)*
- `createdAt`: timestamp
- `cancelledAt`: timestamp, nullable
- `cancelledByUserId`: string, nullable, foreign key ke `User.id`
- `cancelReason`: string, nullable *(wajib diisi saat transaksi dibatalkan)*

### 6. `TransactionItem`
- `id`: string (UUID), primary key
- `transactionId`: string, foreign key ke `Transaction.id`
- `menuItemId`: string, foreign key ke `MenuItem.id`
- `categoryNameSnapshot`: string *(menyimpan nama kategori saat transaksi terjadi)*
- `itemNameSnapshot`: string *(menyimpan nama menu saat transaksi terjadi)*
- `unitPriceSnapshot`: integer *(menyimpan harga satuan saat transaksi terjadi agar perubahan harga menu tidak merusak histori)*
- `quantity`: integer *(jumlah porsi/gelas terjual, minimal `1`)*
- `lineTotal`: integer *(`unitPriceSnapshot * quantity`)*

### 7. `CashMovement` (Kas Masuk & Pengeluaran/Belanja Harian)
- `id`: string (UUID), primary key
- `dailyBookId`: string, foreign key ke `DailyBook.id`
- `type`: enum `cash_in`, `cash_out`
- `source`: enum `cash_drawer`, `qris_bank` *(menentukan apakah uang diambil dari laci tunai atau non-tunai)*
- `category`: enum `belanja_bahan`, `operasional`, `modal_tambahan`, `lainnya`
- `amount`: integer *(nominal dalam Rupiah, harus > 0)*
- `notes`: string *(keterangan wajib, misal: "Beli ayam 5kg & daun bawang", "Beli es batu & gas")*
- `createdByUserId`: string, foreign key ke `User.id`
- `createdAt`: timestamp

### 8. `AuditLog`
- `id`: string (UUID), primary key
- `actorUserId`: string, foreign key ke `User.id`
- `action`: string *(contoh: `OPEN_BOOK`, `CLOSE_BOOK`, `REOPEN_BOOK`, `CANCEL_TRANSACTION`, `CREATE_CASH_MOVEMENT`, `UPDATE_MENU_PRICE`)*
- `entityType`: string *(contoh: `DailyBook`, `Transaction`, `MenuItem`, `CashMovement`)*
- `entityId`: string
- `beforeData`: jsonb / text, nullable
- `afterData`: jsonb / text, nullable
- `createdAt`: timestamp

---

## 5) External API Surface
Tidak ada ketergantungan ke API pihak ketiga untuk V1. Pembayaran QRIS menggunakan QRIS statis toko dan dicatat secara langsung di aplikasi, kemudian direkonsiliasi saat Tutup Buku Harian.

---

## 6) Core Features

### A. Login PIN Kasir & Auto-Logout Keamanan
**User Flow:**
1. Saat tablet/HP kasir dibuka, tampil layar **Masuk Kasir** dengan tombol angka (*numpad*) besar.
2. Kasir memasukkan **PIN 4–6 digit**.
3. Sistem memvalidasi PIN dan langsung membuka layar utama Kasir.
4. Selama aplikasi terbuka, *idle timer* memantau aktivitas sentuhan/klik/ketikan.
5. Jika tidak ada aktivitas selama **3 menit** (`IDLE_TIMEOUT_MINUTES`), sesi otomatis terkunci/logout kembali ke layar PIN agar aman saat meja kasir ditinggal melayani pembeli.
6. Untuk **Owner**, tersedia halaman login menggunakan Email & Password agar dapat memantau warung dari perangkat pribadi di mana saja.

**Error & Empty States:**
- PIN salah: `PIN tidak dikenali. Silakan coba lagi.` (reset input PIN).
- Sesi habis karena tidak aktif: `Sesi dikunci otomatis demi keamanan. Masukkan PIN untuk melanjutkan.`

**Acceptance Checks:**
- Kasir dapat masuk hanya dengan mengetik PIN tanpa perlu mengetik email.
- Setelah 3 menit tanpa aktivitas, layar otomatis kembali ke halaman kunci PIN dan blokir akses ke halaman kasir sebelum PIN dimasukkan kembali.

---

### B. Pencatatan Transaksi Kasir Visual (Pilih Gambar Menu & Bayar)
**User Flow:**
1. Jika buku hari ini (`DailyBook`) belum dibuka, sistem meminta input **Uang Modal Kembalian Awal** di laci (bisa diisi Rp0 atau nominal uang receh di laci) lalu klik `Buka Buku Hari Ini`.
2. Pelanggan selesai makan/memilih menu dan datang untuk membayar.
3. Kasir melihat apa saja yang dipesan pelanggan, lalu mengetuk **Kartu Gambar Menu** di layar (dapat difilter per tab kategori: *Semua*, *Makanan/Soto*, *Minuman*, *Lauk*).
4. Setiap ketukan pada kartu menu menambahkan kuantitas `+1` ke ringkasan pesanan; kasir dapat menekan tombol `+` atau `-` untuk menyesuaikan jumlah porsi.
5. Sistem menampilkan daftar item yang dipilih beserta **Total Bayar** secara *real-time*.
6. Kasir memilih metode pembayaran: **`Cash`** atau **`QRIS`**.
   - Jika **`Cash`**: kasir dapat memilih tombol nominal cepat (*Uang Pas*, *Rp20.000*, *Rp50.000*, *Rp100.000*) atau mengetik nominal uang diterima; sistem langsung menghitung **Uang Kembalian**.
   - Jika **`QRIS`**: nominal diterima otomatis sama dengan Total Bayar.
7. Kasir menekan tombol **`Bayar & Selesai`**.
8. Sistem menyimpan transaksi sebagai `paid`, menampilkan ringkasan kembalian singkat, dan mereset keranjang untuk pembeli berikutnya.

**UI Copy & Colors:**
- Tombol utama: `Bayar & Selesai` (`#16A34A` - Hijau)
- Tombol bersihkan pilihan: `Reset Pesanan` (`#EF4444` - Merah)
- Label metode bayar: `Cash (Tunai)` dan `QRIS`
- Teks total: `Total Bayar` dan `Kembalian`

**Error & Empty States:**
- Keranjang kosong: `Ketuk gambar menu di samping untuk mulai menghitung pesanan.`
- Uang tunai kurang: `Uang diterima kurang dari Total Bayar.`
- Buku hari ini sudah ditutup: `Buku hari ini sudah ditutup. Hubungi Owner jika perlu membuka kembali buku.`

**Acceptance Checks:**
- Mengetuk kartu gambar menu langsung menambah item dan menghitung `Total Bayar` dengan benar.
- Transaksi tersimpan dengan `invoiceNumber` unik dan terikat ke `DailyBook` aktif hari itu.
- Snapshot nama menu, kategori, dan harga satuan tersimpan permanen di `TransactionItem`.

---

### C. Pencatatan Belanja / Kas Keluar & Masuk Harian
**User Flow:**
1. Kasir atau Owner membuka tab **Kas Masuk / Keluar**.
2. Pengguna memilih jenis catatan: **`Kas Keluar (Belanja/Biaya)`** atau **`Kas Masuk (Tambah Modal Laci)`**.
3. Pengguna memilih kategori (misal: *Belanja Bahan*, *Operasional Warung (Gas/Es/Plastik)*, *Lainnya*), sumber dana (*Laci Tunai* atau *Non-Tunai/QRIS*), mengisi nominal Rupiah, dan menulis keterangan singkat.
4. Klik **`Simpan Catatan Kas`**.
5. Sistem langsung memperbarui perhitungan uang laci seharusnya (`expectedCashAmount`) dan total pengeluaran hari itu.

**Acceptance Checks:**
- Pengeluaran dari `cash_drawer` otomatis mengurangi `expectedCashAmount` pada saat Tutup Buku.
- Pengeluaran dengan kategori belanja bahan/operasional otomatis mengurangi perhitungan `netIncomeAmount` (Keuntungan Bersih).

---

### D. Tutup Buku Harian (*End-of-Day Closing*) & Audit Uang
**User Flow:**
1. Saat warung selesai beroperasi hari itu, Kasir atau Owner membuka halaman **Tutup Buku Hari Ini**.
2. Sistem menampilkan ringkasan perhitungan sistem:
   - **Modal Kembalian Awal Laci:** `openingCashAmount`
   - **Total Penjualan Tunai (Cash):** jumlah transaksi `paid` berjenis `cash`
   - **Total Kas Keluar/Masuk Tunai:** mutasi kas dari laci
   - **Uang Tunai Seharusnya di Laci (`Expected Cash`)**
   - **Total Penjualan QRIS (`Expected QRIS`)**
   - **Rekap Porsi Terjual Hari Ini:** daftar ringkas item terjual (misal: Soto 45 porsi, Es Teh 60 gelas, dst.)
3. Kasir/Owner menghitung uang fisik yang ada di laci kasir dan mengecek aplikasi penerima QRIS, lalu mengisi:
   - **`Uang Fisik Tunai di Laci`** (`actualCashCounted`)
   - **`Total Mutasi QRIS Masuk`** (`actualQrisCounted`)
4. Sistem secara *real-time* menampilkan **Status Audit Uang**:
   - **Klop / Pas (`Rp 0`)** dengan indikator hijau.
   - **Selisih Kurang (`- Rp ...`)** atau **Selisih Lebih (`+ Rp ...`)** dengan indikator peringatan/merah.
5. Jika terdapat selisih (tidak Rp0), pengguna **wajib** mengisi kolom `Catatan Penjelasan Selisih`.
6. Pengguna menekan tombol **`Kunci & Tutup Buku Hari Ini`**.
7. Sistem mengubah status `DailyBook` menjadi `closed`, menyimpan seluruh angka audit, mencatat ke `AuditLog`, dan mengunci seluruh transaksi pada buku tersebut.

**UI Copy & Colors:**
- Tombol utama: `Kunci & Tutup Buku Hari Ini` (`#0F766E` / `#16A34A`)
- Status klop: `Uang Sesuai (Pas)` (`#16A34A`)
- Status selisih kurang: `Selisih Kurang` (`#DC2626`)
- Status selisih lebih: `Selisih Lebih` (`#D97706`)

**Acceptance Checks:**
- Buku harian yang sudah `closed` menolak penambahan transaksi baru, perubahan kas keluar/masuk, maupun pembatalan transaksi (kecuali Owner membuka kembali kunci buku yang tercatat di `AuditLog`).
- Selisih antara uang fisik dan perhitungan sistem tersimpan akurat dan tampil di laporan Owner.

---

### E. Dashboard Owner, Rekap Penjualan per Menu, & Manajemen Menu
**User Flow:**
1. Owner login dan membuka **Dashboard Owner**.
2. Owner memilih periode (Hari Ini, Kemarin, 7 Hari Terakhir, Bulan Ini, atau Rentang Tanggal) dan langsung melihat:
   - **Kartu Ringkasan Utama:** `Total Penjualan`, `Uang Cash vs QRIS`, `Total Belanja/Pengeluaran`, **`Keuntungan Bersih`**, dan `Status Audit Tutup Buku`.
   - **Tabel & Grafik Penjualan per Menu & Kategori:** menampilkan secara jelas berapa porsi masing-masing menu terjual (contoh: *Soto Ayam: 48 porsi — Rp720.000*, *Es Teh: 62 gelas — Rp248.000*, *Kerupuk: 35 pcs — Rp70.000*).
3. Pada menu **Kelola Menu & Harga**, Owner dapat menambah/mengubah item menu, mengunggah **foto menu**, mengatur harga jual, atau menonaktifkan menu yang sedang tidak dijual.
4. Pada menu **Riwayat & Audit**, Owner dapat melihat daftar setiap nota transaksi, melakukan **Pembatalan Transaksi (`Cancel`)** disertai alasan wajib jika kasir salah input, serta memeriksa **Jejak Audit (`AuditLog`)** untuk memantau setiap perubahan harga, pembatalan nota, dan hasil tutup buku.

**Acceptance Checks:**
- Rekap penjualan per menu menjumlahkan kuantitas porsi dan total nilai Rupiah secara akurat hanya dari transaksi berstatus `paid`.
- Transaksi berstatus `cancelled` tidak masuk ke perhitungan penjualan maupun keuntungan, tetapi tetap terlihat di daftar transaksi batal dan `AuditLog`.
- Perubahan harga atau nama menu di halaman Kelola Menu tidak mengubah angka pada transaksi yang sudah terjadi sebelumnya.

---

## 7) UI/UX Guidelines — Identitas Visual "Warung Mak Enot"
- **Identitas & Branding Toko:**
  - Nama Toko Resmi di Header, Struk Layar, & Laporan: **Warung Mak Enot**
  - Tagline Operasional: *Kasir & Pembukuan Harian Warung Mak Enot*
- **Palet Warna Profesional (High-Contrast POS & Financial):**
  - Primary Brand / Navigasi Aktif: `#2563EB` (Royal Blue) dengan aksen hangat kuliner `#EA580C` (Warm Terracotta/Amber untuk badge kategori makanan)
  - Tombol Bayar / Status Klop / Laba Positif: `#16A34A` (Emerald Green)
  - Peringatan / Selisih Lebih / QRIS Badge: `#D97706` (Amber Gold)
  - Bahaya / Pembatalan / Selisih Kurang: `#DC2626` (Crimson Red)
  - Background Aplikasi: `#F8FAFC` (Slate 50)
  - Permukaan Kartu & Panel: `#FFFFFF` dengan border halus `#E2E8F0` dan *subtle elevation shadow*
  - Teks Utama: `#0F172A` (Slate 900), Teks Sekunder: `#475569` (Slate 600)
- **Tipografi, Angka Akuntansi & Ukuran Sentuh (Modern Web Standards):**
  - Font: `Plus Jakarta Sans` / `Inter`, ukuran dasar `16px`.
  - **Tabular Numbers (`font-variant-numeric: tabular-nums`):** Wajib diterapkan pada seluruh harga menu, kuantitas, total bayar, kembalian, dan tabel laporan agar digit angka sejajar rapi dan mudah diaudit mata.
  - Seluruh elemen interaktif di kasir (kartu gambar menu, tombol `-`/`+`, tombol nominal uang cepat, dan numpad PIN) memiliki target sentuh minimal `48x48px` dengan umpan balik tekan (*active scale micro-interaction*) dan `touch-action: manipulation` (mencegah *double-tap zoom* di tablet/HP).
- **Standar Komponen Modern (`modern-web-guidance`):**
  - Gunakan elemen semantik `<dialog>` dengan *light-dismiss* (`closedby="any"` / backdrop click) untuk modal konfirmasi **Tutup Buku** dan **Pembatalan Transaksi**.
  - Gunakan `:user-invalid` untuk validasi form input (seperti nominal uang kurang atau alasan selisih kosong) agar pesan error tidak muncul prematur sebelum kasir selesai mengetik.
  - Gunakan *CSS Container Queries* dan `aspect-ratio: 4 / 3` pada foto kartu menu agar tata letak grid kartu menu selalu proporsional tanpa *layout shift* (CLS = 0) baik di HP maupun tablet.
- **Tata Letak Responsif — Dioptimalkan Khusus Gawai Android Minimal 6 Inci:**
  - **Target Perangkat Utama Kasir:** Smartphone/Phablet Android layar $\ge 6\text{ inci}$ (resolusi viewport logis `360px–430px` pada mode *Portrait*, dan `740px–915px` pada mode *Landscape*) serta Tablet Android.
  - **Mode Portrait Android ($\ge 6\text{ inci}$, `< 768px`):**
    - Header ringkas & navigasi utama *thumb-friendly* agar ruang vertikal layar fokus menampilkan **Grid 2 Kolom Kartu Gambar Menu**.
    - Kartu menu yang sudah dipilih menampilkan tombol kontrol cepat **`-` dan `+` langsung di atas kartu** sehingga kasir bisa menambah/mengurangi porsi dengan satu jempol tanpa perlu pindah layar.
    - **Sticky Bottom Checkout Bar (Zona Jempol Bawah):** Melayang di bagian bawah layar menampilkan jumlah porsi & `Total Bayar`, dilengkapi tombol **`Bayar Sekarang`** yang membuka *Bottom Sheet Drawer* pembayaran (`Cash` / `QRIS` + nominal cepat) tanpa perlu *scroll* jauh ke bawah.
  - **Mode Landscape Android ($\ge 6\text{ inci}$, $\ge 768\text{px}$) & Tablet/Desktop:**
    - Otomatis beralih ke **Split-View 2 Kolom** (Kiri 58%: Filter Kategori Sticky & Grid Gambar Menu; Kanan 42%: Panel Ringkasan Transaksi & Pembayaran selalu tampil berdampingan).
  - **Ergonomi Browser Android (Chrome Android):**
    - Menggunakan `min-height: 100dvh` dan `overscroll-behavior-y: contain` untuk mencegah *pull-to-refresh* tidak sengaja saat kasir menggeser daftar menu.
    - Seluruh kolom input angka Rupiah menggunakan `inputmode="numeric"` dan `enterkeyhint="done"` agar papan ketik Android otomatis memunculkan *numpad* angka besar, bukan papan ketik huruf QWERTY.

---

## 8) Infrastructure & Security Notes
**Environment Variables:**
- `DATABASE_URL` → Koneksi PostgreSQL.
- `AUTH_SECRET` → Kunci penandatangan session token.
- `IDLE_TIMEOUT_MINUTES` → Durasi tanpa aktivitas sebelum layar kasir otomatis terkunci (default: `3`).
- `APP_TIMEZONE` → Default `Asia/Jakarta` untuk konsistensi pergantian tanggal buku harian.

**Aturan Server-side Validation & Audit:**
- Seluruh operasi penulisan data (buka/tutup buku, simpan transaksi, pembatalan transaksi, kas masuk/keluar, ubah menu) **wajib** melalui server route/action di dalam *database transaction* (`BEGIN ... COMMIT`).
- Setiap aksi sensitif otomatis menulis baris baru ke tabel `AuditLog` dalam transaksi database yang sama.

---

## 9) Out of Scope (V1)
1. **Pelacakan Stok Bahan Baku & Resep Produksi (BOM)** — Makanan dan minuman dibuat berdasar pesanan (*made-to-order*); fokus V1 adalah rekap porsi terjual dan pembukuan uang, bukan inventori bahan mentah.
2. **Manajemen Meja (`TableSeat`), Reservasi, & Antrean Dapur** — Pelanggan memilih/makan terlebih dahulu lalu dihitung langsung oleh kasir saat membayar di satu layar.
3. **Pajak (PPN), Service Charge, & Split Bill** — Harga di warung menggunakan harga bulat yang sudah bersih.
4. **Integrasi Payment Gateway QRIS Otomatis** — QRIS dicatat sebagai metode pembayaran di kasir dan direkonsiliasi dengan mutasi aplikasi QRIS toko saat Tutup Buku.
5. **Multi-Cabang / Multi-Outlet** — V1 dirancang khusus dan optimal untuk operasional 1 warung.
6. **CRM Pelanggan, Poin Loyalti, & Integrasi Printer Bluetooth ESC/POS** — Dapat ditambahkan pada fase pengembangan berikutnya bila dibutuhkan.

---

## 10) Success Criteria
- ✓ Kasir dapat login cepat menggunakan **PIN 4–6 digit**, dan layar otomatis terkunci (**Auto-Logout**) ketika tidak ada aktivitas selama waktu yang ditentukan.
- ✓ Kasir dapat memilih menu melalui **kartu bergambar**, mengatur kuantitas porsi, memilih pembayaran **Cash** (dengan hitung kembalian otomatis) atau **QRIS**, dan menyelesaikan transaksi dalam hitungan detik.
- ✓ Setiap hari operasional dikelola dalam **`DailyBook`** yang mencatat modal awal laci, penjualan Cash, penjualan QRIS, serta pengeluaran/belanja harian (`CashMovement`).
- ✓ Fitur **Tutup Buku Harian** membandingkan uang sistem vs **uang fisik di laci** dan **mutasi QRIS**, menampilkan selisihnya dengan jelas, mewajibkan catatan bila ada selisih, dan mengunci transaksi hari tersebut.
- ✓ **Dashboard Owner** menampilkan dengan simpel berapa porsi dan nilai Rupiah yang terjual untuk setiap menu (Soto, Minuman, Lauk, dll.), total pengeluaran, serta keuntungan bersih harian/bulanan.
- ✓ Perubahan harga menu tidak mengubah laporan transaksi masa lalu karena menggunakan *snapshot* pada `TransactionItem`.
- ✓ Transaksi batal tercatat di **`AuditLog`** beserta alasan pembatalannya dan tidak dihitung sebagai pemasukan.
