# Arsip: percobaan pindah ke PHP/MySQL (selfhost-mysql)

**Tanggal arsip:** 2026-10-28
**Status:** dihentikan, tidak dipakai. Produksi tetap **Firestore**.

## Apa yang diarsipkan

Branch `selfhost-mysql` (30 commit di atas `master`) berisi:

- `api/` — front controller PHP `index.php?r=<route>` + `api/lib/*` (PDO,
  sesi `X-Session-Id`, PBKDF2 600k, rate-limit login, audit).
- `db/schema.sql` — skema MySQL/MariaDB.
- `scripts/migrate-firestore-to-mysql.mjs`, `scripts/export-firestore.mjs`,
  `scripts/verify-migration.mjs`, `scripts/seed-dev.mjs`,
  `scripts/api-smoke.mjs` — perkakas migrasi & uji.
- `src/lib/api-client.ts` — klien HTTP pengganti `client-ledger.ts`.
- Dokumen rencana & spec di `docs/superpowers/` (ikut terbawa ke `master`
  sebagai catatan sejarah).

## Kenapa dihentikan

- `https://api.enot-warung.my.id/index.php?r=ping` → **HTTP 404** saat arsip
  dibuat (bukan lagi "Index of /"). API PHP tidak melayani permintaan.
- Frontend di `out/` pada branch itu dibangun dengan
  `NEXT_PUBLIC_API_BASE=https://api.enot-warung.my.id`, sehingga **tidak bisa
  dipakai** tanpa API yang hidup.
- Situs yang benar-benar dipakai kasir adalah
  `https://enot-warung.web.app` (Firebase Hosting) dengan **Firestore** —
  HTTP 200, dan bundel JS-nya membaca `menu_items.recipe` dari Firestore.

## Cara memulihkan kalau nanti dibutuhkan

```bash
git tag -l 'arsip/*'                     # daftar arsip
git checkout arsip/selfhost-mysql-2026-10-28   # atau: git switch -c selfhost-mysql-baru <tag>
```

Isi branch tetap utuh; tag `arsip/selfhost-mysql-2026-10-28` menunjuk ke
commit `064b48b`.

## Yang tetap berlaku di produksi (Firestore)

Perkakas resep bahan baku sudah dipindahkan ke `master`:

- `scripts/recipe-plan.mjs` — katalog 21 bahan + aturan menu → bahan.
- `scripts/seed-resep-firestore.mjs` — seed idempoten (dry-run default,
  `--apply`, `--restore`).
- `tests/scripts/*` — 86 tes untuk aturan & seed.

Data hasil seed (91 tulisan) sudah aktif di Firestore; backup sebelum dan
sesudah apply ada di `backup/` (tidak di-commit, lihat `.gitignore`).
