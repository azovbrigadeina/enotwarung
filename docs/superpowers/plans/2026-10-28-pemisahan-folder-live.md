# Pemisahan Kode Live ke Folder Baru — Rencana Implementasi

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Memisahkan aplikasi yang live ke `/home/falcon/Documents/enot-warung-live`, dan menjadikan `/home/falcon/Documents/Proyek Enot (arsip)` sebagai arsip yang tidak dipakai lagi untuk kerja sehari-hari.

**Architecture:** Folder baru adalah `git clone --no-hardlinks` dari folder lama, sehingga seluruh riwayat ikut dan kedua folder tidak berbagi berkas objek. Di folder baru, `docs/arsip/` dan `docs/superpowers/` dihapus dari tampilan kerja lewat satu commit. Berkas yang di-`.gitignore` tetapi dibutuhkan (`AGENTS.md`, `.env.local`, `next-env.d.ts`, `node_modules`) disalin/dipindahkan manual.

**Tech Stack:** git, npm (Next.js 15 static export, vitest, Firebase CLI).

**Spec:** `docs/superpowers/specs/2026-10-28-pemisahan-folder-live-design.md`

## Global Constraints

- **Tidak mengubah satu baris kode aplikasi.** Isi `src/` harus identik dengan folder lama.
- **Tidak deploy ulang.** Versi live sudah `v2026.10.28.0811`; pemisahan ini tidak menyentuh hosting.
- **Tidak ada remote yang tertinggal.** `git clone` otomatis memasang `origin` ke folder lama; itu harus dihapus, kalau tidak folder arsip bisa jadi tujuan push/pull.
- **Riwayat tidak boleh hilang.** Jumlah commit di folder baru = folder lama, sebelum commit pembersihan.
- **`node_modules` dipindahkan, bukan disalin atau dipasang ulang** (sisa disk 4,5 GB).
- **Tidak menghapus** `backup/`, `.superpowers/`, atau `docs/arsip/` — semuanya tinggal di folder arsip.
- Semua perintah dijalankan dengan `workdir` eksplisit, karena folder kerja sesi ini akan di-*rename* di Task 6.

## Review Focus

1. **Folder baru tidak bisa build karena berkas yang di-`.gitignore` tidak ikut clone** — `AGENTS.md`, `.env.local`, `next-env.d.ts`. Dijaga Task 4 dan dibuktikan Task 5.
2. **Riwayat terpotong** — clone dangkal atau salah basis. Dijaga Task 2 Step 3.
3. **Dua repo saling bergantung lewat hardlink** — menghapus satu merusak yang lain. Dijaga Task 2 (`--no-hardlinks`).
4. **`origin` menunjuk ke folder arsip**, sehingga `git status`/`git push` berperilaku membingungkan. Dijaga Task 3 Step 4.
5. **Deploy dari folder yang salah** setelah pemisahan. Dijaga Task 6 Step 3 (nama folder arsip) dan Task 6 Step 5 (sesi kerja dipindah).

---

### Task 1: Catat desain & rencana ke riwayat

**Files:**
- Commit: `docs/superpowers/specs/2026-10-28-pemisahan-folder-live-design.md`
- Commit: `docs/superpowers/plans/2026-10-28-pemisahan-folder-live.md`

**Interfaces:**
- Produces: satu commit baru di `master` yang akan ikut ke dalam clone Task 2.

- [ ] **Step 1: Pastikan hanya dua berkas itu yang belum tercatat**

Run:
```bash
git -C "/home/falcon/Documents/Proyek Enot" status --short
```
Expected: hanya dua baris `??` untuk kedua berkas docs di atas; tidak ada perubahan lain.

- [ ] **Step 2: Commit**

```bash
git -C "/home/falcon/Documents/Proyek Enot" add docs/superpowers/specs/2026-10-28-pemisahan-folder-live-design.md docs/superpowers/plans/2026-10-28-pemisahan-folder-live.md
git -C "/home/falcon/Documents/Proyek Enot" commit -m "docs: desain & rencana pemisahan folder live"
```

- [ ] **Step 3: Verifikasi**

Run: `git -C "/home/falcon/Documents/Proyek Enot" log --oneline -1 && git -C "/home/falcon/Documents/Proyek Enot" status --short`
Expected: commit `docs: desain & rencana pemisahan folder live`; status kosong.

---

### Task 2: Clone folder lama ke folder baru

**Files:**
- Create: `/home/falcon/Documents/enot-warung-live/` (seluruh isi repo)

**Interfaces:**
- Consumes: commit Task 1.
- Produces: repo baru dengan riwayat penuh, tanpa `node_modules`/`.next`/`backup`/`.superpowers`.

- [ ] **Step 1: Clone tanpa hardlink**

```bash
git clone --no-hardlinks "/home/falcon/Documents/Proyek Enot" /home/falcon/Documents/enot-warung-live
```
Expected: `Cloning into '/home/falcon/Documents/enot-warung-live'... done.`

- [ ] **Step 2: Pastikan berkas yang di-.gitignore memang tidak ikut**

Run: `ls -A /home/falcon/Documents/enot-warung-live`
Expected: ada `src`, `public`, `tests`, `scripts`, `docs`, `package.json`, `firebase.json`, `firestore.rules`, `.gitignore`, dan `next-env.d.ts` (berkas ini ternyata **dilacak** git meski ada di `.gitignore`). **Tidak ada** `node_modules`, `.next`, `.superpowers`, `backup`, `.firebase`, `out`, `AGENTS.md`, `.env.local`.

- [ ] **Step 3: Pastikan riwayat utuh**

Run: `git -C /home/falcon/Documents/enot-warung-live log --oneline | wc -l && git -C "/home/falcon/Documents/Proyek Enot" log --oneline | wc -l`
Expected: dua angka **sama**.

- [ ] **Step 4: Pastikan kedua repo tidak berbagi objek**

Run: `find /home/falcon/Documents/enot-warung-live/.git/objects -type f -links +1 | head -5`
Expected: tanpa keluaran — tidak ada berkas objek yang punya lebih dari satu tautan.

---

### Task 3: Bersihkan tampilan kerja folder baru

**Files:**
- Delete from working tree: `docs/arsip/`, `docs/superpowers/`
- Modify: riwayat `master` (satu commit baru)

**Interfaces:**
- Consumes: clone Task 2.
- Produces: folder kerja yang hanya berisi aplikasi + dokumentasi pemakaian; repo tanpa `origin`.

- [ ] **Step 1: Hapus dari tampilan kerja (riwayat tetap)**

```bash
git -C /home/falcon/Documents/enot-warung-live rm -r -q docs/arsip docs/superpowers
```
Expected: tanpa keluaran.

- [ ] **Step 2: Pastikan dokumentasi pemakaian tetap ada**

Run: `ls /home/falcon/Documents/enot-warung-live/docs`
Expected: `DOKUMENTASI.md` dan `PANDUAN-MAPPING-MENU.md` saja.

- [ ] **Step 3: Commit pembersihan**

```bash
git -C /home/falcon/Documents/enot-warung-live commit -m "chore: buang arsip PHP/MySQL dan catatan proses dari folder kerja"
```

- [ ] **Step 4: Hapus origin dan upstream yang menunjuk ke folder arsip**

```bash
git -C /home/falcon/Documents/enot-warung-live remote remove origin
git -C /home/falcon/Documents/enot-warung-live branch --unset-upstream
```
Expected: tanpa keluaran galat.

- [ ] **Step 5: Verifikasi**

Run:
```bash
git -C /home/falcon/Documents/enot-warung-live remote -v
git -C /home/falcon/Documents/enot-warung-live status -sb
```
Expected: `remote -v` kosong; status `## master` tanpa `origin/master`, working tree bersih.

---

### Task 4: Bawa berkas yang di-.gitignore dan pindahkan node_modules

**Files:**
- Copy: `AGENTS.md`, `.env.local` dari folder lama
- Move: `node_modules/` dari folder lama

**Interfaces:**
- Consumes: folder baru dari Task 3.
- Produces: folder baru yang bisa `tsc`, `test`, dan `build`.

- [ ] **Step 1: Salin berkas yang tidak ada di git**

```bash
cp "/home/falcon/Documents/Proyek Enot/AGENTS.md" "/home/falcon/Documents/Proyek Enot/.env.local" /home/falcon/Documents/enot-warung-live/
```
Catatan: `next-env.d.ts` **tidak** perlu disalin — ia ikut lewat clone karena dilacak git.

- [ ] **Step 2: Pindahkan node_modules (bukan salin)**

```bash
mv "/home/falcon/Documents/Proyek Enot/node_modules" /home/falcon/Documents/enot-warung-live/node_modules
```
Expected: cepat (pindah dalam satu filesystem), tanpa menyalin 642 MB.

- [ ] **Step 3: Verifikasi perpindahan**

Run:
```bash
test -d /home/falcon/Documents/enot-warung-live/node_modules && echo "BARU: ada"
test -d "/home/falcon/Documents/Proyek Enot/node_modules" || echo "LAMA: sudah tidak ada"
ls -A /home/falcon/Documents/enot-warung-live | grep -E '^(AGENTS.md|\.env\.local)$'
```
Expected: `BARU: ada`, `LAMA: sudah tidak ada`, dan kedua nama berkas muncul.

- [ ] **Step 4: Pastikan status git folder baru tetap bersih**

Run: `git -C /home/falcon/Documents/enot-warung-live status --short`
Expected: kosong (kedua berkas itu di-`.gitignore`).

---

### Task 5: Buktikan aplikasi di folder baru masih jalan

**Files:** tidak ada perubahan kode.

**Interfaces:**
- Consumes: Task 4.

- [ ] **Step 1: Tipe**

Run: `cd /home/falcon/Documents/enot-warung-live && npx tsc --noEmit`
Expected: tanpa keluaran, exit 0.

- [ ] **Step 2: Tes**

Run: `cd /home/falcon/Documents/enot-warung-live && npm test`
Expected: `Tests  109 passed (109)`.

- [ ] **Step 3: Build**

Run: `cd /home/falcon/Documents/enot-warung-live && npm run build`
Expected: sukses; `APP_VERSION` tercetak dan `src/app/version.ts` terisi versi baru.

- [ ] **Step 4: Periksa isi hasil build**

Run:
```bash
grep -rl "panduan-bahan" out/ | head -2
grep -c "Cara membaca tabel ini" out/_next/static/chunks/app/page-*.js
grep -rl "api\.enot-warung\.my\.id" out/ | head -3
```
Expected: dua perintah pertama menghasilkan berkas/`1`; perintah ketiga **kosong**.

- [ ] **Step 5: Hapus hasil build agar deploy berikutnya wajib build ulang**

```bash
rm -rf /home/falcon/Documents/enot-warung-live/out
```

- [ ] **Step 6: Pastikan tidak ada perubahan kode**

Run: `git -C /home/falcon/Documents/enot-warung-live diff --stat HEAD -- src/ tests/ scripts/ public/`
Expected: kosong — artinya isi aplikasi tidak tersentuh sama sekali.

---

### Task 6: Jadikan folder lama arsip dan pindahkan sesi kerja

**Files:**
- Rename: `/home/falcon/Documents/Proyek Enot` → `/home/falcon/Documents/Proyek Enot (arsip)`

**Interfaces:**
- Consumes: Task 5 (folder baru terbukti jalan).
- Produces: satu folder kerja aktif, satu folder arsip.

- [ ] **Step 1: Pastikan folder lama bersih sebelum di-rename**

Run: `git -C "/home/falcon/Documents/Proyek Enot" status --short`
Expected: kosong.

- [ ] **Step 2: Rename**

```bash
cd /home/falcon/Documents && mv "Proyek Enot" "Proyek Enot (arsip)"
```
Expected: tanpa keluaran.

- [ ] **Step 3: Verifikasi arsip masih utuh**

Run:
```bash
ls -A "/home/falcon/Documents/Proyek Enot (arsip)" | grep -E '^(backup|docs|.git|.superpowers)$'
ls "/home/falcon/Documents/Proyek Enot (arsip)/docs" 
git -C "/home/falcon/Documents/Proyek Enot (arsip)" log --oneline -1
git -C "/home/falcon/Documents/Proyek Enot (arsip)" status --short
```
Expected: `backup`, `docs`, `.git`, `.superpowers` muncul; `docs` memuat `arsip`, `superpowers`, `DOKUMENTASI.md`, `PANDUAN-MAPPING-MENU.md`; log menunjuk commit Task 1; status kosong.

- [ ] **Step 4: Pindahkan sesi kerja ke folder baru**

Panggil tool `session_move` dengan direktori `/home/falcon/Documents/enot-warung-live`.

- [ ] **Step 5: Verifikasi akhir dari folder baru**

Run:
```bash
pwd
git log --oneline -3
git status -sb
```
Expected: `pwd` = folder baru; tiga commit teratas = `chore: buang arsip...`, `docs: desain & rencana...`, `chore: berhenti melacak cache deploy...`; status `## master` bersih.
