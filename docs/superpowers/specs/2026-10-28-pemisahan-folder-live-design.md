# Pisahkan kode live ke folder baru — desain

Tanggal: 2026-10-28
Status: menunggu persetujuan

## Kenapa

Satu folder (`/home/falcon/Documents/Proyek Enot`) menampung aplikasi yang
live, arsip percobaan PHP/MySQL, catatan proses kerja, dan data backup.
Aplikasi yang dipakai sehari-hari jadi bercampur dengan bahan yang sudah mati.
Tujuannya: satu folder yang **hanya berisi aplikasi**, dan satu folder arsip
yang tidak dipakai lagi untuk kerja sehari-hari.

Fakta yang membentuk desain ini:

- Hanya ada satu cabang, `master`, dan itulah yang live (`v2026.10.28.0811`).
- **Repo tidak punya remote.** Satu-satunya salinan ada di komputer ini.
- `AGENTS.md` dan `.env.local` **di-`.gitignore`**, jadi `git clone` tidak
  membawanya. Harus disalin terpisah.
- Disk `/home` tersisa 4,5 GB; `node_modules` 642 MB. Menyalin atau memasang
  ulang akan memakan ~642 MB lagi. Karena folder lama jadi arsip, modul itu
  **dipindahkan**, bukan disalin.
- `.env.local` hanya berisi komentar, tanpa kredensial.

## Tujuan

- Folder baru `/home/falcon/Documents/enot-warung-live` berisi aplikasi dan
  hanya aplikasi.
- Riwayat git lengkap ikut, sehingga versi lama masih bisa dilihat/dikembalikan.
- Folder lama di-*rename* menjadi `/home/falcon/Documents/Proyek Enot (arsip)`
  dan berhenti dipakai untuk kerja sehari-hari.
- Aplikasi di folder baru terbukti masih jalan: `tsc` bersih, 109 tes lulus,
  build sukses.

## Bukan tujuan

- Tidak mengubah satu baris kode aplikasi. Isi `src/` identik.
- Tidak deploy ulang. Versi live sudah sama (`v2026.10.28.0811`).
- Tidak menghapus riwayat, backup, atau catatan proses. Semua tetap ada di
  folder arsip.
- Tidak memasang remote/GitHub. Di luar lingkup.

## Anti-tujuan (gagal walau teknisnya jalan)

- Dua folder yang isinya berbeda diam-diam, sehingga suatu saat deploy dari
  folder yang salah.
- Folder baru yang tidak bisa dipakai kerja karena kehilangan berkas yang
  di-`.gitignore`.

## Isi folder baru

**Masuk:**

| Berkas/folder | Alasan |
|---|---|
| `src/`, `public/`, `tests/`, `scripts/` | aplikasi |
| `package.json`, `package-lock.json` | dependensi |
| `next.config.mjs`, `postcss.config.mjs`, `tailwind.config.ts`, `tsconfig.json`, `vitest.config.ts` | konfigurasi build |
| `firebase.json`, `firestore.rules` | deploy + aturan data |
| `.gitignore`, `.env.example`, `.env.local` | konfigurasi lokal |
| `AGENTS.md` | aturan kerja & perintah deploy (tidak ada di git) |
| `next-env.d.ts` | dibutuhkan `tsc` sebelum build (tidak ada di git) |
| `docs/DOKUMENTASI.md`, `docs/PANDUAN-MAPPING-MENU.md` | dokumentasi aplikasi |
| `Aplikasi Manajemen Warung_Restoran.md` | PRD aplikasi |

**Dibuang dari folder kerja (tetap ada di riwayat git):**

- `docs/arsip/` — catatan PHP/MySQL yang sudah mati
- `docs/superpowers/` — spec & rencana proses kerja

**Tidak ikut sama sekali (tidak pernah di git):**

- `.superpowers/`, `backup/`, `.firebase/`, `.next/`, `out/`,
  `tsconfig.tsbuildinfo`, `node_modules/`

## Keputusan yang saya ambil (bukan permintaan Bapak/Ibu)

1. **Nama folder baru `enot-warung-live`** — mencerminkan bahwa ini yang live.
2. **Clone `--no-hardlinks`**, bukan clone biasa. Clone lokal biasanya berbagi
   berkas objek lewat hardlink; kalau salah satu repo nanti dihapus, yang lain
   bisa rusak. Biayanya hanya ~12 MB.
3. **`node_modules` dipindahkan** dari folder arsip ke folder baru, tidak
   dipasang ulang. Hemat 642 MB dan tidak butuh internet.
4. **PRD ikut ke folder baru.** Ia menjelaskan aplikasi, bukan catatan proses.
   Kalau Bapak/Ibu menganggapnya arsip, tinggal saya pindahkan.
5. **`docs/superpowers` dibuang dari folder kerja**, karena isinya catatan
   proses (spec/rencana), bukan dokumentasi pemakaian. Riwayatnya tetap utuh.
6. **Folder arsip tidak diberi berkas penanda tambahan**, cukup namanya
   `(arsip)` — supaya `git status` di sana tetap bersih.
7. **Sesi kerja dipindah** ke folder baru setelah pemisahan selesai.

## Cara memastikan berhasil

1. `git status` di folder baru bersih, satu commit pembersihan tercatat.
2. `git log` di folder baru memuat seluruh riwayat (7 commit panduan + sebelumnya).
3. `npx tsc --noEmit` bersih; `npm test` 109 lulus.
4. `npm run build` sukses dan mencetak `APP_VERSION`.
5. Bundle hasil build memuat `panduan-bahan` dan `Cara membaca tabel ini`,
   dan **tidak** memuat rujukan API PHP lama.
6. Folder arsip masih memuat `backup/`, `.superpowers/`, `docs/arsip/`, dan
   `.git` dengan riwayat yang sama.
7. `git log -1` di kedua folder menunjuk aplikasi versi yang sama.

## Yang diserahkan ke pelaksana

Urutan perintah, penanganan `node_modules`, dan pemindahan sesi kerja.
