# Dokumentasi Teknis — Warung Mak Enot POS

Aplikasi kasir & pembukuan untuk warung/rumah makan. Berjalan **sepenuhnya di
browser** (PWA, static export) dengan **Firestore** sebagai basis data, di
Firebase **Spark plan** (tanpa biaya, tanpa billing).

- **Produksi:** https://enot-warung.web.app
- **Firebase project:** `enot-warung` (project number `97437032832`)
- **Region Firestore:** `asia-southeast2` (Jakarta)

---

## 1. Arsitektur

| Lapisan | Teknologi | Catatan |
|---|---|---|
| UI | Next.js 15 (App Router) + React 19 + Tailwind | `output: 'export'` → folder `out/` |
| Hosting | Firebase Hosting | deploy: `firebase deploy --only hosting` |
| Data | Cloud Firestore (client SDK) | semua baca/tulis dari browser |
| Logika | `src/lib/client-ledger.ts` | satu-satunya jalur mutasi data |
| Hitungan | `src/domain/accounting-math.ts` | murni, teruji unit |
| Cetak | `src/lib/escpos.ts` + Web Bluetooth | ESC/POS 58mm |

**Tidak ada server.** Konsekuensinya: semua validasi bisnis ada di klien,
dan `firestore.rules` menjadi benteng terakhir. Lihat §8 (batasan).

### Struktur folder

```
src/
  app/page.tsx              # seluruh UI (POS, owner, tutup buku, panduan)
  app/layout.tsx            # metadata + manifest PWA
  app/globals.css           # tema, print CSS, layout landscape
  domain/accounting-math.ts # kalkulasi uang (dipakai UI & test)
  domain/idle-timer.ts      # auto-lock sesi
  lib/client-ledger.ts      # repositori + semua mutasi Firestore
  lib/escpos.ts             # encoder struk thermal
  lib/firebase-client.ts    # konfigurasi Firebase web
  lib/icon-presets.ts       # ikon menu (SVG data URI)
firestore.rules             # aturan keamanan Firestore
scripts/seed-resep-firestore.mjs # seed bahan + resep menu (dry-run default)
scripts/backup.sh         # backup source code + Firestore
public/manifest.json        # PWA (orientation: any)
```

---

## 2. Model data (Firestore)

| Koleksi | Isi | Aturan tulis |
|---|---|---|
| `users` | id, name, role (`owner`/`cashier`), email, pinHash, isActive | owner-only |
| `categories` | id, name, sortOrder, isActive | owner-only |
| `menu_items` | id, name, categoryId, salePrice, imageUrl, isActive | owner-only |
| `daily_books` | satu dokumen = **satu shift** | owner buka; kasir ajukan tutup |
| `transactions` | nota (immutable kecuali pembatalan) | kasir pemegang shift |
| `transaction_items` | snapshot item per nota | ikut transaksi |
| `cash_movements` | kas masuk/keluar (append-only) | kasir pemegang shift |
| `audit_logs` | jejak aksi (append-only) | aktor = pemilik sesi |
| `store_settings/default` | nama toko, alamat, QRIS | owner-only |
| `sessions/{id}` | sesi login, TTL 15 menit | dibuat app setelah PIN benar |
| `system_meta/wib_today` | tanggal WIB berjalan | app saat login/refresh |
| `system_meta/invoice_{bookId}` | counter nomor invoice | atomik |

### Status buku (`daily_books.status`)

```
open ──(kasir ajukan tutup)──> menunggu_konfirmasi ──(owner konfirmasi)──> closed
  ^                                     │
  └──────────(owner tolak)──────────────┘
```

- `open`: transaksi & kas diizinkan (hanya oleh kasir pemegang shift).
- `menunggu_konfirmasi`: **semua transaksi & kas terkunci**.
- `closed`: final. Shift berikutnya baru bisa dibuka.

---

## 3. Alur operasional

### Owner
1. Login (PIN atau email/password).
2. Tab **Tutup Buku** → **Buka Shift**: tanggal (hari ini WIB), nama shift,
   pilih kasir, modal laci.
3. Saat kasir mengajukan tutup: muncul **banner oranye**, **badge merah** di
   tab, dan **judul tab berkedip**.
4. Periksa selisih tunai/QRIS + catatan kasir → **Konfirmasi** atau **Tolak**.
5. Tab **Transaksi**: kartu Ringkasan All-Time (penjualan, laba kotor, porsi,
   nota batal, menu terlaris) + filter periode + **Cetak Laporan (A4)**.

### Kasir
1. Login PIN → hanya bisa bertransaksi pada shift yang dipegangnya.
2. POS: cari menu, tap kartu → keranjang.
3. Pilih metode bayar. Untuk tunai: **wajib** memilih uang pas/pecahan atau
   mengetik nominal (tidak ada auto-fill).
4. Bayar → popup struk (item, metode, kembalian) → cetak.
5. Selesai shift → **Ajukan Tutup**: isi uang fisik & mutasi QRIS, catatan bila
   selisih → shift terkunci menunggu owner.

---

## 4. Perhitungan (satu sumber kebenaran)

`src/domain/accounting-math.ts` — semua nominal **integer rupiah**.

```
Expected Cash  = modal awal + penjualan tunai + kas masuk laci − kas keluar laci
Expected QRIS  = penjualan QRIS + mutasi masuk − mutasi keluar
Selisih        = uang fisik dihitung − expected
Total Penjualan= penjualan tunai lunas + penjualan QRIS lunas
Beban          = kas keluar kategori belanja_bahan + operasional + lainnya
Laba Kotor     = Total Penjualan − Beban
```

**Aturan penting:**
- Kategori `modal_tambahan` **bukan beban** (tarik modal / setor bank).
- Transfer antar kas (laci ↔ rekening) harus dicatat sebagai `modal_tambahan`
  agar tidak mengurangi laba.
- Kas masuk hanya boleh kategori `modal_tambahan`.
- `recalculateBook()` selalu memakai `runTransaction` (atomik).

---

## 5. Struk thermal (RPP02N, 58mm)

Encoder: `src/lib/escpos.ts` → byte ESC/POS → Web Bluetooth.

| Parameter | Nilai |
|---|---|
| Lebar kertas | 58 mm |
| Kolom | **32 karakter (font A)** |
| Service UUID | `FF00`, `18F0`, `e7810a71-…` |
| Write char | `FF02` → fallback `FF01` |
| Chunk kirim | 180 byte, jeda 20 ms |
| Potong kertas | `GS V 66 0` (auto-cut) |
| Baris kosong akhir | **1 LF** (hemat kertas) |
| Format uang | `Rp 15.000` (sama dengan preview) |

### PENTING: printer mengabaikan font B

RPP02N (dan banyak printer thermal murah) **tidak menghormati** perintah font B
(`ESC ! 1`). Karena itu:
- **Jangan** memakai lebar 42 kolom untuk centering — padding akan melebihi 32
  kolom dan teks terpotong ke baris berikutnya (gejala: `…Palemba` / `ng,`).
- Semua `center()` memakai **32 kolom**.

### Pemenggalan alamat (`wrapAddress`)

1. Bila muat ≤ 32 karakter → satu baris.
2. Bila tidak → potong **setelah koma** (batas alamat logis).
3. Bila satu segmen masih panjang → pecah **dua baris seimbang**
   (meminimalkan selisih panjang), bukan greedy.
4. Fallback greedy hanya untuk alamat > 2 baris.

Hasil untuk `Jl. Lintas Jambi - Palembang, Desa Pondok Meja`:

```
     Warung Mak Enot
  Jl. Lintas Jambi - Palembang,
       Desa Pondok Meja
```

Preview dialog struk memakai fungsi yang **sama** → tampilan = hasil cetak.

### Cetak via browser (fallback)

- `@page { size: 58mm auto; margin: 0 }`
- Isi struk diklon ke `#print-area`, elemen lain disembunyikan saat print.
- Saat print: `line-height 1.2`, jarak garis 1px, padding 0, border dihilangkan.
- Laporan transaksi A4 memakai `#report-print-area`.

---

## 6. Keamanan

### Login & sesi
- PIN 4–6 digit, hash **PBKDF2-SHA256 600.000 iterasi**, salt = userId.
- Rate-limit 5 percobaan/menit (perangkat).
- Sesi = dokumen `sessions/{id}` dengan `expiresAtMs` ≤ 20 menit.
- Setiap penulisan dokumen membawa `_ses` (sessionId); rules memvalidasi
  keberadaan, masa berlaku, dan role.
- Idle lock 15 menit; logout menghapus dokumen sesi.
- Setiap login menulis audit `LOGIN`.

### Rules (ringkas)
- `categories`, `menu_items`, `users`, `store_settings` → owner-only.
- `transactions` create → sesi aktif + shift `open` + tanggal WIB hari ini +
  pemegang shift. Update hanya pembatalan oleh owner. Delete dilarang.
- `cash_movements`, `audit_logs` → append-only.
- `transaction_items` → create saja.

### Batasan Spark (disepakati)
- Rules **tidak bisa** memverifikasi PIN atau menjumlahkan item nota.
- Orang dengan akses console + pemahaman teknis dapat memanipulasi data.
- Mitigasi: audit append-only, rekonsiliasi kas fisik tiap tutup shift,
  PIN owner tidak dibagikan.
- Untuk menutup celah ini sepenuhnya diperlukan Firebase Auth + Cloud
  Functions (Blaze plan).

---

## 7. Konvensi UI

- Input uang: `type="text"` + `inputMode="numeric"`, tampil `formatThousands`,
  simpan digit mentah via `parseDigits`. **Jangan** `type="number"`.
- Tombol "Uang Pas" berwarna hijau (selalu beda dari pecahan biru).
- Tombol bayar nonaktif sampai nominal tunai dipilih.
- Semua mutasi punya guard `isLoading` (anti double-submit).
- Error ditampilkan lewat `humanizeError()` (pesan ramah, bukan error mentah).
- Tab navigasi Owner: Dashboard → Menu & Harga → QRIS & User → Transaksi →
  Tutup Buku → Kasir POS → **Panduan (terakhir)**.

### Layout POS
- Portrait: katalog di atas, panel ringkasan di bawah, bottom bar bayar.
- Landscape (tinggi ≤ 560px): **dua kolom paksa** (katalog | ringkasan),
  masing-masing scroll independen, halaman dikunci (`body.pos-locked`).
  Panel ringkasan ikut scroll agar metode bayar & tombol bayar terjangkau.

---

## 8. Deployment

```bash
npx tsc --noEmit        # cek tipe
npm test                # unit test (vitest)
rm -rf .next out        # WAJIB bila CSS/kode tidak berubah di produksi
npx next build          # static export ke out/
firebase deploy --only hosting --project enot-warung
firebase deploy --only firestore:rules --project enot-warung
```

### Jebakan yang pernah terjadi
1. **Build cache basi** — tanpa `rm -rf .next out`, deploy bisa mengirim CSS/JS
   lama. Selalu bersihkan sebelum build produksi.
2. **PWA menyimpan versi lama** — tutup app dari daftar aplikasi terbaru lalu
   buka lagi. Menekan home lalu membuka kembali tidak cukup.
3. **CSS print duplikat** — jangan menambah blok `@media print` baru; edit blok
   yang ada (duplikat menyebabkan aturan saling menimpa).
4. **Alamat terpotong** — lihat §5 (font B diabaikan → 32 kolom).

---

## 9. Utilitas admin (scripts)

Tidak ada lagi skrip Python. Semua yang tersisa berbentuk `.mjs` di
`scripts/`, plus satu skrip shell untuk backup.

**Autentikasi.** Dua cara, tergantung skripnya:

- `seed-resep-firestore.mjs` memakai *Application Default Credentials*:
  ```bash
  gcloud auth application-default login
  ```
- `export-firestore.mjs`, `restore-firestore.mjs`, dan `backup.sh` memakai
  kunci service account (JSON). `backup.sh` membaca `$SA_KEY` (bawaan
  `/tmp/opencode/sa.json`); dua skrip lain menerima path kunci sebagai
  argumen pertama.

Membuat kunci itu (sekali saja, lalu simpan salinannya di luar repo):

```bash
# lihat service account yang tersedia di project
gcloud iam service-accounts list --project=enot-warung

gcloud iam service-accounts keys create /tmp/opencode/sa.json \
  --iam-account=<AKUN>@enot-warung.iam.gserviceaccount.com \
  --project=enot-warung
```

`<AKUN>` = service account yang punya akses Firestore di project itu.
`/tmp` bisa dibersihkan sistem — simpan salinan kuncinya di tempat aman,
dan jangan pernah commit (berkas `serviceAccountKey.json` dan
`*-firebase-adminsdk*.json` sudah di-`.gitignore`).

| Script | Fungsi | Pemakaian |
|---|---|---|
| `seed-resep-firestore.mjs` | isi 21 bahan + resep menu | `node scripts/seed-resep-firestore.mjs` (dry-run), `--apply`, `--restore <file>` |
| `export-firestore.mjs` | ekspor semua koleksi ke JSON | `node scripts/export-firestore.mjs <sa.json> <out.json>` |
| `restore-firestore.mjs` | pulihkan dari JSON | `node scripts/restore-firestore.mjs <sa.json> <backup.json> [--wipe]` |
| `backup.sh` | backup source + Firestore | `./scripts/backup.sh` → `~/Documents/Backup-Enot` (`BACKUP_DIR` untuk mengubah) |
| `generate-version.mjs` | tulis `APP_VERSION` | otomatis lewat hook `prebuild` |

**`seed-resep-firestore.mjs --apply` adalah seed SATU KALI.** Menjalankannya
lagi akan menimpa resep yang sudah diedit owner di UI. Dry-run (tanpa
`--apply`) hanya membaca, tidak menulis apa pun.

**`restore-firestore.mjs --wipe` mengosongkan koleksi lebih dulu.** Tanpa
flag itu, data yang ada digabung dengan isi backup.

Selalu buat **backup JSON** sebelum menghapus data.

---

## 10. Checklist sebelum dipakai operasional

- [ ] Ganti PIN owner & kasir default (`9999` / `1234`).
- [ ] Isi nama toko, alamat, dan QRIS di tab QRIS & User.
- [ ] Pastikan `store_settings.storeAddress` ≤ 32 karakter per segmen atau
      gunakan koma agar wrap rapi.
- [ ] Uji cetak: Bluetooth (RPP02N) dan browser print.
- [ ] Uji alur shift penuh: buka → transaksi → ajukan → konfirmasi.
- [ ] Pastikan hanya Chrome/Edge (Web Bluetooth).

---

## 11. Backup & Restore Firestore

Firestore **tidak punya tombol "download database"** di console. Ada 3 cara:

### A. Script bawaan repo (dipakai sehari-hari, gratis, Spark-friendly)

```bash
# 1) Pastikan kredensial service account ada
#    (cara membuatnya: lihat §9)
ls -l /tmp/opencode/sa.json

# 2) Jalankan backup (source code + seluruh Firestore)
./scripts/backup.sh

# hasil: ~/Documents/Backup-Enot/backup-<timestamp>/
#   ├── firestore.json   (semua koleksi, kecuali sessions)
#   └── source.tar.gz    (kode aplikasi)
```

Restore (hati-hati, minta konfirmasi "YA"):

```bash
# merge: timpa dokumen dengan ID sama, sisanya tetap
node scripts/restore-firestore.mjs /tmp/opencode/sa.json <backup.json>

# wipe: kosongkan koleksi dulu, lalu pulihkan (untuk rollback penuh)
node scripts/restore-firestore.mjs /tmp/opencode/sa.json <backup.json> --wipe
```

Koleksi yang diekspor: `users, categories, menu_items, daily_books,
transactions, transaction_items, cash_movements, audit_logs, store_settings,
system_meta`. `sessions` sengaja dilewati (data sementara).

### B. Firebase CLI (manual, cepat)

```bash
firebase firestore:export gs://...     # butuh Cloud Storage + Blaze
firebase firestore:import gs://...     # restore dari bucket
```
Tidak tersedia di Spark plan karena butuh Cloud Storage/billing.

### C. Google Cloud Console (tanpa script)

Firestore → **Import/Export** → Export. Sama-sama butuh Cloud Storage dan
billing. Untuk Spark, gunakan cara A.

### Rekomendasi jadwal

| Frekuensi | Isi |
|---|---|
| Harian (setelah tutup shift terakhir) | `./scripts/backup.sh` |
| Mingguan | salin folder `Backup-Enot` ke flashdisk / cloud pribadi |
| Sebelum perubahan besar / deploy berisiko | backup manual + catat commit hash |

### Catatan keamanan

- `source.tar.gz` berisi `.env.local` dan `AGENTS.md` → keduanya cuma catatan,
  bukan kredensial, tapi tetap jangan dibagikan tanpa alasan.
- `firestore.json` berisi hash PIN dan data keuangan → perlakukan sebagai rahasia.
- Script men-set permission folder `700` dan file `600` otomatis.
