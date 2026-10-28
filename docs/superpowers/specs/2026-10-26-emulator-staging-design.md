# Lingkungan Percobaan Lokal (Emulator Firestore) — 2026-10-26

## Tujuan
Menguji fitur baru dengan salinan data live sebelum deploy ke produksi,
tanpa menyentuh data asli `enot-warung`.

## Pendekatan (dipilih: emulator)
- Firestore Emulator berjalan lokal (Java, via Firebase CLI). Nol kuota, nol
  biaya, data live mustahil tersentuh saat pengujian.
- Alternatif yang ditolak: project Firebase staging terpisah (butuh URL
  eksternal/konfigurasi tambahan; tidak diminta).

## Cara pakai
```bash
npm run emulator        # terminal 1: emulator + UI di http://localhost:4000
npm run emulator:seed   # terminal 2: ekspor data live sekali + impor ke emulator
npm run dev             # terminal 3: app di http://localhost:3000 (otomatis ke emulator)
npm run emulator:reset  # reset data emulator ke salinan live terakhir
```

## Detail teknis
- `src/lib/firebase-client.ts`: saat hostname `localhost`/`127.0.0.1`,
  app pakai projectId `enot-warung-emulator` + `connectFirestoreEmulator(8081)`.
  Build produksi (firebaseapp.com) tidak berubah.
- Port 8081 (bukan 8080): 8080 dipakai Apache lokal di mesin ini.
- `scripts/emulator-dev.sh`: orkestrasi start/seed/reset.
- `scripts/import-to-emulator.mjs`: gagal aman bila `FIRESTORE_EMULATOR_HOST`
  tidak diset — mustahil menulis ke project live.
- Salinan seed: `.firebase/emulator-seed/firestore-live-copy.json` (di-gitignore
  via `.firebase/`). Ekspor membaca ~478 dokumen — murah (kuota 50k read/hari).
- Rules asli (`firestore.rules`) dimuat emulator, jadi validasi sesi/shift/role
  tervalidasi sama seperti live.

## Alur persetujuan fitur
1. Kembangkan fitur di branch, uji di localhost:3000 dengan data salinan.
2. Reset data kapan pun dengan `npm run emulator:reset`.
3. Setelah disetujui: `npx next build` + `firebase deploy --only hosting`.
