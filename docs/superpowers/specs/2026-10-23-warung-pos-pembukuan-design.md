# Desain Teknis & Spesifikasi: Aplikasi Kasir Visual & Pembukuan "Warung Mak Enot" (V1)

**Tanggal:** 2026-10-23  
**Nama Toko:** Warung Mak Enot  
**Referensi PRD:** [Aplikasi Manajemen Warung_Restoran.md](../../../Aplikasi%20Manajemen%20Warung_Restoran.md)  
**Status:** Disetujui User

---

## 1. Konteks & Tujuan Desain
Aplikasi ini dirancang khusus untuk operasional **warung makan/minuman sederhana (*made-to-order*)** pada 1 lokasi usaha. Berbeda dari sistem POS restoran besar yang membebani kasir dengan manajemen meja, stok bahan baku mentah, dan pajak berlapis, sistem ini mengutamakan:
1. **Kecepatan Kasir:** Akses cepat menggunakan **PIN 4–6 digit** dengan **Auto-Logout (Inactivity Lock)** saat layar menganggur, serta pencatatan pesanan 1 layar berbasis **kartu gambar menu**.
2. **Transparansi Penjualan per Menu:** Rekap langsung berapa porsi tiap makanan/minuman yang terjual hari ini (misal: Soto, Es Teh, Gorengan/Lauk) beserta nilai Rupiahnya.
3. **Pembukuan & Audit Tutup Buku Harian (`DailyBook`):** Pencatatan modal kembalian awal di laci, penjualan `Cash` vs `QRIS`, pengeluaran/belanja harian (`CashMovement`), serta rekonsiliasi uang fisik di laci dan saldo QRIS saat **Tutup Buku** yang mengunci data hari tersebut.

---

## 2. Arsitektur Sistem & Tech Stack

### 2.1 Stack Utama
- **Frontend & Backend Framework:** Next.js (App Router, TypeScript)
- **Database:** PostgreSQL
- **ORM & Migration:** Drizzle ORM (atau Prisma) dengan transaksi ACID
- **Validasi:** Zod (skema bersama untuk form client dan mutasi server)
- **Styling & UI:** Tailwind CSS — dioptimalkan khusus untuk **gawai Android layar minimal 6 inci** (baik mode *Portrait* `360px–430px` dengan *Sticky Thumb-Zone Bottom Bar* + *Bottom Sheet Checkout* & kontrol kuantitas langsung di kartu menu, maupun mode *Landscape* `>= 768px` dengan *Split-View* 2 kolom, `100dvh`, `overscroll-behavior-y: contain`, serta `inputMode="numeric"` untuk numpad Android).
- **Autentikasi:** Custom Session berbasis HTTP-only signed cookie (`jose` / `iron-session`) + hashing password/PIN (`bcryptjs` / `argon2`)

### 2.2 Struktur Modul (Clean Boundaries)
Aplikasi dibagi menjadi 5 modul domain yang terisolasi dengan jelas:
1. **`auth`**: Login Email+Password (Owner), Login PIN Numpad (Kasir), Session Middleware, dan komponen `IdleTimeoutProvider` (Auto-Logout setelah 3 menit tanpa interaksi).
2. **`catalog`**: CRUD Kategori & Menu Item beserta unggah/kelola `imageUrl` dan harga bulat (`salePrice`).
3. **`daily-book`**: Siklus hidup Buku Harian (`open` $\rightarrow$ catat transaksi/kas $\rightarrow$ `closed` dengan perhitungan rekonsiliasi uang fisik laci & mutasi QRIS).
4. **`pos` (Kasir & Kas Harian)**: Layar kasir bergambar, kalkulasi kembalian `Cash` / pencatatan `QRIS`, pembuatan `Transaction` + `TransactionItem` (snapshot), pembatalan transaksi oleh Owner, dan pencatatan `CashMovement` (`cash_in` / `cash_out`).
5. **`reports` & `audit`**: Query agregasi penjualan per item/kategori, laporan keuntungan bersih (`Total Sales - Total Expense`), histori Tutup Buku, dan penelusuran `AuditLog`.

---

## 3. Skema Database & Aturan Integritas

### 3.1 Entitas dan Relasi
```
User (1) ──────< (N) DailyBook (openedBy / closedBy)
User (1) ──────< (N) Transaction (createdBy / cancelledBy)
User (1) ──────< (N) CashMovement (createdBy)
User (1) ──────< (N) AuditLog (actor)

Category (1) ──< (N) MenuItem
DailyBook (1) ─< (N) Transaction (1) ──< (N) TransactionItem >── (1) MenuItem
DailyBook (1) ─< (N) CashMovement
```

### 3.2 Rumus Baku Rekonsiliasi & Keuntungan pada `DailyBook`
Semua angka menggunakan tipe integer (Rupiah bulat, 0 desimal):
1. **`expectedCashAmount` (Uang Tunai Seharusnya di Laci):**
   $$\text{expectedCashAmount} = \text{openingCashAmount} + \sum \text{Transaction}_{\text{paid, cash}} + \sum \text{CashMovement}_{\text{cash\_in, cash\_drawer}} - \sum \text{CashMovement}_{\text{cash\_out, cash\_drawer}}$$
2. **`cashDifference` (Selisih Uang Laci):**
   $$\text{cashDifference} = \text{actualCashCounted} - \text{expectedCashAmount}$$
   - Nilai `0` = Klop (Pas)
   - Nilai `< 0` = Selisih Kurang (Uang fisik di laci kurang dari catatan)
   - Nilai `> 0` = Selisih Lebih (Uang fisik di laci lebih dari catatan)
3. **`expectedQrisAmount` (Saldo QRIS Seharusnya Hari Ini):**
   $$\text{expectedQrisAmount} = \sum \text{Transaction}_{\text{paid, qris}} + \sum \text{CashMovement}_{\text{cash\_in, qris\_bank}} - \sum \text{CashMovement}_{\text{cash\_out, qris\_bank}}$$
4. **`qrisDifference` (Selisih QRIS):**
   $$\text{qrisDifference} = \text{actualQrisCounted} - \text{expectedQrisAmount}$$
5. **`netIncomeAmount` (Keuntungan Bersih Hari Ini):**
   $$\text{totalSalesAmount} = \sum \text{Transaction}_{\text{paid, (cash + qris)}}$$
   $$\text{totalExpenseAmount} = \sum \text{CashMovement}_{\text{cash\_out (belanja\_bahan, operasional, lainnya)}}$$
   $$\text{netIncomeAmount} = \text{totalSalesAmount} - \text{totalExpenseAmount}$$

### 3.3 Aturan Penguncian Buku (`Book Locking Rules`)
- Hanya boleh ada maksimal **1 `DailyBook` berstatus `open`** pada satu waktu.
- Saat `DailyBook.status == 'closed'`:
  - Kasir **diblokir** dari menambah `Transaction` atau `CashMovement` ke buku tersebut.
  - Pembatalan transaksi (`CANCEL_TRANSACTION`) pada buku yang sudah `closed` ditolak kecuali Owner melakukan aksi `REOPEN_BOOK` terlebih dahulu (yang wajib menyertakan alasan dan tercatat di `AuditLog`).

---

## 4. Desain Alur Kunci & Penanganan Error

### 4.1 Mekanisme Auto-Logout (Inactivity Timeout)
- Komponen `IdleTimeoutProvider` di sisi client memantau event `pointerdown`, `keydown`, `touchstart`, dan `scroll`.
- Jika waktu diam melewati `IDLE_TIMEOUT_MINUTES` (default 3 menit):
  - State keranjang yang belum dibayar tetap disimpan sementara di `sessionStorage` lokal perangkat (agar jika kasir sedang di tengah memilih item lalu terdistraksi sebentar, pesanannya tidak hilang).
  - Endpoint `/api/auth/lock` dipanggil untuk mencabut sesi aktif dan mengarahkan layar ke halaman **Numpad PIN Kasir**.

### 4.2 Penanganan Edge Cases & Error
- **PIN Brute-Force Protection:** Maksimal 5 kali percobaan PIN salah berturut-turut dalam 1 menit akan mengunci percobaan selama 60 detik.
- **Double Submit Transaksi:** Tombol `Bayar & Selesai` langsung berstatus *disabled/loading* saat ditekan dan menyertakan *idempotency key* per keranjang untuk mencegah nota ganda jika kasir mengetuk layar dua kali.
- **Menu Dihapus/Harga Berubah:** `MenuItem` yang sudah pernah dipakai di transaksi tidak pernah dihapus secara fisik (`hard delete`), melainkan diubah menjadi `isActive = false` (`soft archive`). Histori tetap utuh berkat kolom `itemNameSnapshot`, `categoryNameSnapshot`, dan `unitPriceSnapshot`.

---

## 5. Strategi Pengujian (Verification & Testing)
1. **Unit Tests (Vitest):**
   - Menguji fungsi kalkulasi keranjang, kembalian tunai, serta rumus rekonsiliasi `DailyBook` (`expectedCashAmount`, `cashDifference`, `expectedQrisAmount`, `netIncomeAmount`).
2. **Integration Tests (Server Actions / API Routes):**
   - Menguji siklus penuh: Buka Buku $\rightarrow$ Input 3 Transaksi (Cash & QRIS) $\rightarrow$ Input 1 Kas Keluar (Belanja Bahan) $\rightarrow$ Batalkan 1 Transaksi $\rightarrow$ Tutup Buku $\rightarrow$ Pastikan angka laba, rekap porsi per menu, selisih kas, dan `AuditLog` akurat 100%.
   - Menguji penolakan transaksi ketika `DailyBook` sudah berstatus `closed`.
3. **UI & Flow Check:**
   - Menguji login PIN Kasir, *auto-logout* saat *idle*, pemilihan gambar menu di layar kasir, serta tampilan Dashboard Owner.
