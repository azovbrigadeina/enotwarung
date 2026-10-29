# Dokumen Hasil Audit Firestore & Rencana Efisiensi Kuota
**Proyek:** Warung Mak Enot POS & Pembukuan  
**Target:** Efisiensi Total Kuota Firestore (Spark Plan Protection & Zero Downtime)  
**Tanggal:** 29 Oktober 2026  
**Status Dokumen:** Rencana Strategis & Teknis (Non-Breaking)

---

## 1. Latar Belakang & Urgensi

Aplikasi **Warung Mak Enot** beroperasi dengan arsitektur **frontend statis di Firebase Hosting + Cloud Firestore langsung dari browser** tanpa backend server Node/API. Proyek ini berjalan pada **Firebase Spark Plan** (gratis, tanpa penagihan / tanpa kartu kredit).

### Batasan Keras Spark Plan (Firestore Quota Limit)
* **Document Reads:** Maksimal **50.000 baca / hari** (reset tiap tengah malam Pacific Time / ~14:00–15:00 WIB).
* **Document Writes:** Maksimal **20.000 tulis / hari**.
* **Storage:** Maksimal **1 GiB**.
* **Network Egress:** Maksimal **10 GiB / bulan**.

> [!CAUTION]
> **Risiko Fatal Bisnis:**
> Jika kuota 50.000 reads habis, Firestore akan melempar error `RESOURCE_EXHAUSTED`. Aplikasi POS di kasir akan lumpuh: kasir tidak bisa checkout, tidak bisa catat kas, dan tidak bisa cetak struk hingga kuota di-reset keesokan harinya.
>
> Audit menyeluruh menemukan bahwa dalam kondisi kode saat ini, **1 transaksi checkout memicu antara 2.000 hingga 8.000 document reads**. Artinya, warung hanya butuh **15 sampai 25 transaksi per hari** sebelum kuota gratis habis dan sistem mati total!

---

## 2. Hasil Audit: 10 Titik Kebocoran Kuota (Root Cause Analysis)

### Kebocoran #1: Pemanggilan Masif `refreshAllTransactions()` di Setiap Aksi
* **Lokasi Kode:** `src/app/page.tsx` (baris 683–710, 1561, 1595, 1655, 1678, dll.)
* **Perilaku:** Setiap kali kasir membuat transaksi, membatalkan transaksi, mencatat kas, atau membuka shift, fungsi `refreshAllTransactions()` dipanggil.
* **Masalah:** Fungsi ini menarik hingga **3.000 transaksi** (`fsLimit(3000)`) dan **2.000 kas** sekaligus.
* **Dampak:** 1 checkout = 3.000–5.000 reads terbuang sia-sia hanya untuk mengupdate daftar riwayat.

### Kebocoran #2: Duplikasi Koleksi `transaction_items` & Query Berantai `hydrateTransactions`
* **Lokasi Kode:** `src/lib/client-ledger.ts` (baris 874, 1265–1295)
* **Perilaku:** Dokumen di `transactions/{txId}` sebenarnya **sudah menyimpan array `items` secara utuh**. Namun sistem tetap melakukan loop dan menulis dokumen per-item ke koleksi terpisah `transaction_items/{itemId}`.
* **Masalah:** Saat transaksi dibaca (`listTransactions` / `listAllTransactions`), sistem menjalankan `hydrateTransactions` yang memecah ratusan ID transaksi dan melakukan batch query `where('transactionId', 'in', chunk)` ke `transaction_items`.
* **Dampak:**
  * Menghabiskan 3–5 kali lipat kuota tulis (writes) pada setiap pesanan.
  * Menggandakan jumlah reads saat memuat riwayat transaksi.
  * Memboroskan kapasitas penyimpanan (storage) Firestore.

### Kebocoran #3: Infinite Bounce Loop Listener Realtime `watchDailyBooks`
* **Lokasi Kode:** `src/app/page.tsx` (baris 989–1014)
* **Perilaku:** Listener `watchDailyBooks` memantau koleksi `daily_books`. Saat transaksi disimpan, `recalculateBook` memperbarui dokumen buku harian.
* **Masalah:** Listener mendeteksi perubahan buku harian lokal, lalu menjadwalkan timer 800ms yang memanggil ulang `fetchWarungState()` dan `refreshAllTransactions()`.
* **Dampak:** Setiap checkout memicu pemuatan data **dua kali berturut-turut** (sekali oleh handler kasir, sekali lagi oleh listener realtime).

### Kebocoran #4: Triple-Fetch Transaksi dalam Satu Siklus `fetchWarungState`
* **Lokasi Kode:** `src/app/page.tsx` (baris 822–827), `src/lib/client-ledger.ts` (baris 1314, 1341)
* **Perilaku:** Dalam `fetchWarungState()`, sistem menjalankan:
  1. `ledger.listTransactions(book.id)`
  2. `ledger.getMenuSalesReport(book.id)` (di dalamnya memanggil `listTransactions` lagi)
  3. `ledger.getIngredientReconciliation(book.id)` (di dalamnya memanggil `listTransactions` lagi)
* **Masalah:** Transaksi shift yang sama di-fetch dari Firestore sebanyak 3 kali berturut-turut.
* **Dampak:** Pemborosan reads sebesar 200% pada data shift aktif.

### Kebocoran #5: Pembacaan Kumulatif Kuadratik di `computeBookAggregates`
* **Lokasi Kode:** `src/lib/client-ledger.ts` (baris 710–740)
* **Perilaku:** Pada setiap checkout, `recalculateBook` membaca **seluruh transaksi** dan **seluruh mutasi kas** pada shift tersebut.
* **Masalah:**
  * Transaksi ke-1 membaca 1 data.
  * Transaksi ke-50 membaca 50 data.
  * Transaksi ke-100 membaca 100 data.
  * Total pembacaan kumulatif dalam 1 shift = $\sum_{k=1}^{100} k = 5.050$ reads!

### Kebocoran #6: Tidak Ada Offline Local Cache (IndexedDB) untuk Data Statis
* **Lokasi Kode:** `src/lib/firebase-client.ts` (baris 22–24)
* **Perilaku:** Firestore diinisialisasi hanya dengan `getFirestore()`.
* **Masalah:** Tidak menggunakan cache persisten browser (IndexedDB). Setiap kali halaman di-refresh atau `fetchWarungState` berjalan, seluruh katalog (`menu_items`, `categories`, `ingredients`, `store_settings`) diunduh ulang dari internet.
* **Dampak:** Membakar ~110 reads setiap kali aplikasi dibuka atau direfresh.

### Kebocoran #7: Audit Log untuk Transaksi Penjualan Biasa
* **Lokasi Kode:** `src/lib/client-ledger.ts` (baris 880)
* **Perilaku:** Setiap checkout normal menulis dokumen baru ke `audit_logs` (`CREATE_TRANSACTION`).
* **Masalah:** Koleksi `transactions` sendiri sudah bersifat *append-only* (tidak bisa dihapus menurut `firestore.rules`). Menulis log untuk transaksi normal adalah duplikasi 100%.
* **Dampak:** Memboroskan 1 kuota tulis (write) pada setiap penjualan.

### Kebocoran #8: Ghost Write `system_meta/wib_today`
* **Lokasi Kode:** `src/lib/client-ledger.ts` (baris 234, 253)
* **Perilaku:** Setiap login dan setiap penyegaran sesi (tiap 5 menit), app menulis dokumen `system_meta/wib_today`.
* **Masalah:** Dokumen ini **tidak pernah dibaca** oleh Security Rules maupun UI frontend.
* **Dampak:** Menghasilkan 12–24 tulisan tak terpakai per jam untuk setiap tablet/HP yang aktif.

### Kebocoran #9: Query Tanpa Batas Waktu pada `listDailyBooks`
* **Lokasi Kode:** `src/lib/client-ledger.ts` (baris 605–610)
* **Perilaku:** `query(collection(getFs(), 'daily_books'), orderBy('bookDate', 'asc'))` tanpa limit.
* **Masalah:** Seiring berjalannya waktu (misal 1 tahun = 365–700 buku), setiap pengecekan buku akan membaca ratusan dokumen lampau yang sudah tutup.

### Kebocoran #10: Beban Rekap Owner Dimuat oleh Kasir
* **Lokasi Kode:** `src/app/page.tsx` (baris 1016–1019)
* **Perilaku:** Kasir yang hanya bertugas melayani pesanan kasir tetap menarik 3.000 riwayat transaksi All-Time dan mutasi kas lintas buku.

---

## 3. Matriks Pembahasan & Solusi Efisiensi

| No | Modul / Titik Masalah | Solusi Optimasi | Dampak Penghematan | Tingkat Risiko |
| :--- | :--- | :--- | :--- | :--- |
| **1** | **`refreshAllTransactions`** | Jangan re-fetch data dari server saat ada transaksi baru. Cukup sisipkan data baru ke state React (`setAllTransactions(prev => [newTx, ...prev])`). Hanya tarik dari server saat Owner membuka tab *Riwayat*. | **Menghemat 3.000–5.000 reads** per transaksi | **Aman (0% Risiko)** |
| **2** | **Koleksi `transaction_items`** | Hentikan penulisan sub-dokumen item. Baca `items` langsung dari field dokumen `transactions`. Buat fallback fleksibel jika ada data lama. | **Menghemat 75% kuota tulis** & ratusan reads per riwayat | **Aman (Backward compatible)** |
| **3** | **Bounce Loop `watchDailyBooks`** | Batasi efek listener realtime: hanya perbarui daftar shift menunggu konfirmasi (`pendingCloseShifts`), jangan memanggil ulang re-fetch riwayat transaksi penuh. | **Menghemat 50% beban reads** ganda | **Aman (Realtime tetap jalan)** |
| **4** | **Triple-Fetch `fetchWarungState`** | Ambil `listTransactions` 1 kali. Operkan hasilnya ke modul hitung laporan menu dan rekonsiliasi bahan secara in-memory di browser. | **Menghemat 66% reads** pada shift aktif | **Aman (Hitungan matematika identik)** |
| **5** | **`computeBookAggregates` Kumulatif** | Hitung agregat shift secara inkremental pada dokumen buku harian, atau batasi query rekonsiliasi penuh hanya saat pengajuan tutup shift. | **Menghemat 2.000–5.000 reads** per shift | **Aman (Angka buku tetap akurat)** |
| **6** | **Cache Data Statis** | Aktifkan `persistentLocalCache` (IndexedDB) di Firebase Client SDK dan simpan katalog di memori UI selama shift berjalan. | **Menghemat 80–120 reads** per navigasi / buka app | **Aman (Otomatis sync jika diedit)** |
| **7** | **Audit Log Transaksi Normal** | Hapus penulisan audit log untuk `CREATE_TRANSACTION`. Simpan audit log hanya untuk aksi kritis (Batal Transaksi, Shift, QRIS, PIN). | **Menghemat 1 write per pesanan** (~50% kuota tulis harian) | **Aman (Transaksi sudah tercatat permanen)** |
| **8** | **Ghost Write `wib_today`** | Hapus fungsi penulisan dokumen `system_meta/wib_today` pada `createSessionDoc` dan `refreshSession`. | **Menghemat 12–24 writes per jam** | **Aman (Tidak ada komponen yang membaca)** |
| **9** | **Limitasi `listDailyBooks`** | Tambahkan filter: kasir hanya memuat buku berstatus `open`/`menunggu_konfirmasi`. Owner hanya memuat 30–60 buku terakhir. | Menjaga kuota tetap konstan selamanya | **Aman (Shift aktif tetap terbaca)** |
| **10** | **Lazy-Loading Data Kasir vs Owner** | Kasir hanya memuat data shift yang sedang aktif. Tab All-Time hanya memuat data saat diakses Owner. | Menghemat ribuan reads saat kasir login | **Aman (Kasir hanya butuh shift aktif)** |

---

## 4. Jaminan Integritas Alur Sistem (Zero Breakdown Analysis)

Berikut analisis pembuktian bahwa perubahan ini **tidak akan merusak alur sistem**:

```mermaid
flowchart TD
    subgraph Alur_Transaksi_Kasir ["Alur Transaksi Kasir"]
        A["Kasir Pilih Menu di POS"] --> B["Hitung Total & Kembalian (accounting-math.ts)"]
        B --> C["Simpan Transaksi (1 Dokumen di 'transactions')"]
        C --> D["Cetak Struk Thermal 58mm via Web Bluetooth"]
        D --> E["Update Tampilan UI secara In-Memory (0 Delay)"]
    end

    subgraph Alur_Shift_Owner ["Alur Shift & Audit Owner"]
        F["Owner Buka Shift"] --> G["Lock Shift Aktif (system_meta/active_book_lock)"]
        G --> H["Kasir Ajukan Tutup Shift"]
        H --> I["Hitung Fisik Uang & Rekonsiliasi Bahan"]
        I --> J["Owner Konfirmasi Tutup Shift (Closed)"]
    end

    C -.->|"Tetap Identik"| I
    E -.->|"Data Struk dari Memori"| D
```

1. **Alur Struk Thermal 58mm (RPP02N):**  
   Fungsi cetak struk ESC/POS (`src/lib/escpos.ts`) mengambil data dari objek transaksi yang baru dibuat di browser. Data struk sama sekali tidak terpengaruh oleh cara penyimpanan ke Firestore.
2. **Alur Shift 24 Jam & Guard Lock:**  
   Logika satu shift aktif (`active_book_lock`), validasi kasir pemegang shift (`isShiftHolder`), dan toleransi pergantian hari melewati tengah malam (`isStaleShift`) tetap aktif 100%.
3. **Rekonsiliasi Bahan Baku (21 Bahan):**  
   Fungsi `computeIngredientUsage` dan rekonsiliasi bahan baku tetap menggunakan aturan di `scripts/recipe-plan.mjs`. Angka pemakaian bahan dihitung murni dari transaksi yang dibayar.
4. **Keamanan & Validasi Security Rules:**  
   Semua dokumen tetap diverifikasi oleh `_ses` dengan TTL 15 menit dan verifikasi role Owner/Kasir di `firestore.rules`.

---

## 5. Simulasi Penghematan & Analisis Biaya

### Skenario Operasional
* Warung melayani **100 transaksi per hari** (rata-rata 3 item per transaksi).
* Terdapat **2 shift** (pagi dan malam).
* Terdapat **10 mutasi kas** per hari.
* Terdapat 2 perangkat (1 tablet kasir standby + 1 HP owner memantau).

### Tabel Perbandingan Kuota Harian
| Parameter Kuota | Sebelum Optimasi | Sesudah Optimasi | Tingkat Efisiensi |
| :--- | :--- | :--- | :--- |
| **Document Reads / Hari** | **> 150.000 – 280.000 reads** | **~1.800 – 3.200 reads** | **Hemat 98.8%** |
| **Document Writes / Hari** | **~900 – 1.100 writes** | **~210 – 240 writes** | **Hemat 78.5%** |
| **Dokumen Tersimpan / Bulan** | ~18.000 dokumen | ~3.600 dokumen | **Hemat 80% Storage** |
| **Batas Spark (50k Reads)** | **Jebol / Crash setiap hari** | **Sangat Aman (hanya terpakai ~6%)** | **100% Uptime** |

### Estimasi Finansial (Jika Menggunakan Blaze Plan / Pay-as-you-go)
*(Tarif resmi Firestore: Reads \$0.06/100k, Writes \$0.18/100k, Storage \$0.18/GB, Kurs \$1 = Rp 16.000)*

| Komponen | Biaya Saat Ini (Tanpa Optimasi) | Biaya Setelah Optimasi | Biaya yang Dihemat |
| :--- | :--- | :--- | :--- |
| **Document Reads** | Rp 57.600 – Rp 107.500 / bulan | Rp 0 *(Gratis di bawah kuota)* | Rp 690.000 – Rp 1.290.000 / tahun |
| **Document Writes** | Masuk kuota gratis | Masuk kuota gratis | Rp 0 |
| **Storage & Bandwidth** | Cepat membengkak | Sangat ramping (<100MB/thn) | ~Rp 35.000 / tahun |
| **Total Penghematan** | — | — | **~Rp 700.000 – Rp 1.300.000 / tahun** |

> [!TIP]
> **Nilai Terbesar:** Penghematan terbesar bukanlah sekadar rupiahnya, melainkan **menjamin warung dapat menikmati sistem POS gratis selamanya di Spark Plan tanpa risiko toko tutup mendadak karena sistem macet.**

---

## 6. Rencana Kerja Implementasi Bertahap (Action Plan)

### Tahap 1: Quick Wins di UI (Prioritas Utama - Paling Berdampak)
1. Modifikasi `recordTransaction`, `recordCashMovement`, dan aksi lainnya di `src/app/page.tsx` agar tidak memanggil `refreshAllTransactions()`.
2. Update state `allTransactions` secara langsung di browser saat transaksi berhasil dibuat.
3. Ubah listener `watchDailyBooks` agar hanya memperbarui badge dan state shift, tidak mengunduh ulang seluruh transaksi.
4. *Lazy-load:* Hanya panggil `listAllTransactions()` saat pengguna mengklik tab **Riwayat Transaksi** atau **Laporan All-Time**.

### Tahap 2: Optimasi Data Layer & Penghapusan Redundansi
1. Di `src/lib/client-ledger.ts`:
   * Hapus baris penulisan dokumen individual ke koleksi `transaction_items` pada `recordTransaction`.
   * Perbarui `hydrateTransactions` agar membaca langsung `tx.items` yang sudah ada di dokumen transaksi.
   * Hapus pemanggilan `writeAuditLog` untuk aksi `CREATE_TRANSACTION`.
   * Hapus penulisan ghost write `system_meta/wib_today`.
2. Di `src/app/page.tsx`:
   * Pada `fetchWarungState`, gunakan hasil satu kali `listTransactions` untuk menghitung `menuSalesReport` dan `ingredientReconciliation` di memori browser.

### Tahap 3: Cache & Query Guarding
1. Di `src/lib/firebase-client.ts`: aktifkan Firestore IndexedDB persistent cache (`persistentLocalCache`).
2. Di `src/lib/client-ledger.ts`: beri limit default 30 hari pada `listDailyBooks()`.

### Tahap 4: Verifikasi & Uji Integritas
1. Jalankan `npx tsc --noEmit` untuk memastikan semua tipe TypeScript valid.
2. Jalankan `npm test` untuk memverifikasi 109 pengujian domain (`accounting-math`, `ingredient-math`, dll.) tetap 100% lolos (hijau).
3. Jalankan `npm run build` untuk memvalidasi build statis Next.js berhasil tanpa error.
4. Uji alur transaksi kasir, cetak struk, dan rekonsiliasi tutup shift di lingkungan uji.

---
*Dokumen ini disusun sebagai panduan resmi optimasi Firestore Warung Mak Enot. Setiap perubahan menjaga kompatibilitas penuh dengan sistem produksi.*
