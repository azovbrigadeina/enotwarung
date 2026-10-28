# Rekon Bahan Baku Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Owner dapat memetakan menu → bahan baku, lalu setiap shift menghasilkan rekon stok bahan (awal manual − terpakai dari penjualan = seharusnya) yang dibandingkan dengan hitungan fisik saat tutup shift.

**Architecture:** Data baru (`ingredients`, `menu_items.recipe`, `daily_books.openingIngredients`, `daily_books.actualClosingIngredients`, `transactions.ingredientUsage`) ditulis lewat `client-ledger.ts` yang sudah ada. Semua perhitungan rekon adalah fungsi murni di `src/domain/ingredient-math.ts` dan diuji Vitest. UI menumpang tab yang sudah ada (Kelola Menu, Buka Shift, Tutup Shift, laporan cetak).

**Tech Stack:** Next.js static export, React 19, TypeScript, Firestore client SDK, Vitest, Firebase Emulator (port 8081).

**Spec:** `docs/superpowers/specs/2026-10-26-rekon-bahan-baku-design.md`

## Global Constraints

- Semua qty & nominal integer (tanpa floating point).
- `recalculateBook` tetap satu-satunya penulis agregat buku; jangan tambah jalur penulisan paralel.
- Semua penulisan dokumen wajib membawa `_ses` (lewat `withSes`).
- Semua mutasi UI di `page.tsx` memakai guard `isLoading`.
- Input angka di UI: `type="text"` + `inputMode="numeric"` + `formatThousands`/`parseDigits` (termasuk qty bahan, agar konsisten dengan input uang).
- Jangan menyentuh data live. Uji di emulator (`npm run emulator` + `npm run dev`).
- Pembelian bahan di tengah shift **tidak** menambah stok (keputusan owner).
- Nota `cancelled` tidak dihitung sebagai pemakaian (stok otomatis kembali).

## Review Focus

- Menu yang resepnya kosong / tidak ada: tidak boleh menyumbang pemakaian dan tidak boleh error.
- Bahan yang stok awalnya tidak diisi: dianggap 0, tetap muncul di rekon bila terpakai.
- Nota dibatalkan setelah shift tutup (owner reopen → cancel): pemakaian harus turun, bukan dobel.
- Resep diubah setelah shift lampau: laporan shift lampau memakai `transactions.ingredientUsage`, bukan resep terkini.
- Qty 0 atau negatif saat input stok/fisik/resep: ditolak dengan pesan jelas, bukan tersimpan diam-diam.

---

### Task 1: Fungsi murni perhitungan bahan

**Files:**
- Create: `src/domain/ingredient-math.ts`
- Test: `tests/domain/ingredient-math.test.ts`

**Interfaces:**
- Consumes: tidak ada.
- Produces:
  - `interface IngredientQty { ingredientId: string; qty: number }`
  - `interface RecipeEntry { ingredientId: string; qty: number }`
  - `computeIngredientUsage(lines: Array<{ recipe?: RecipeEntry[]; quantity: number }>): IngredientQty[]` — hasil terurut `ingredientId`, hanya qty > 0.
  - `interface IngredientReconRow { ingredientId: string; opening: number; used: number; expected: number; actual: number; difference: number }`
  - `calculateIngredientReconciliation(input: { opening: IngredientQty[]; used: IngredientQty[]; actual: IngredientQty[] }): IngredientReconRow[]` — union semua ingredientId, terurut `ingredientId`; `expected = opening - used`; `difference = actual - expected`; id yang tidak muncul di suatu daftar bernilai 0.
  - `mergeIngredientQty(list: IngredientQty[]): IngredientQty[]` — gabung duplikat, abaikan qty 0.
  - `usageFromPaidTransactions(txs: Array<{ status: 'paid' | 'cancelled'; ingredientUsage?: IngredientQty[] }>): IngredientQty[]` — hanya `status === 'paid'`; memakai `ingredientUsage` tersimpan apa adanya (tidak menghitung ulang dari resep).

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from 'vitest';
import {
  computeIngredientUsage,
  calculateIngredientReconciliation,
  mergeIngredientQty,
  usageFromPaidTransactions,
} from '../../src/domain/ingredient-math';

describe('computeIngredientUsage', () => {
  it('mengalikan qty resep dengan qty terjual dan menjumlah antar menu', () => {
    const usage = computeIngredientUsage([
      { recipe: [{ ingredientId: 'ayam', qty: 1 }], quantity: 3 },
      { recipe: [{ ingredientId: 'ayam', qty: 1 }], quantity: 2 },
    ]);
    expect(usage).toEqual([{ ingredientId: 'ayam', qty: 5 }]);
  });

  it('mengabaikan menu tanpa resep', () => {
    expect(computeIngredientUsage([{ quantity: 4 }])).toEqual([]);
  });

  it('menghitung satuan gram dan pcs sekaligus', () => {
    const usage = computeIngredientUsage([
      { recipe: [{ ingredientId: 'beras', qty: 100 }, { ingredientId: 'cup', qty: 1 }], quantity: 2 },
    ]);
    expect(usage).toEqual([
      { ingredientId: 'beras', qty: 200 },
      { ingredientId: 'cup', qty: 2 },
    ]);
  });
});

describe('mergeIngredientQty', () => {
  it('menggabung duplikat dan membuang qty 0', () => {
    expect(
      mergeIngredientQty([
        { ingredientId: 'ayam', qty: 2 },
        { ingredientId: 'ayam', qty: 3 },
        { ingredientId: 'cup', qty: 0 },
      ])
    ).toEqual([{ ingredientId: 'ayam', qty: 5 }]);
  });
});

describe('usageFromPaidTransactions', () => {
  it('mengecualikan nota yang dibatalkan sehingga stok kembali', () => {
    const usage = usageFromPaidTransactions([
      { status: 'paid', ingredientUsage: [{ ingredientId: 'ayam', qty: 3 }] },
      { status: 'cancelled', ingredientUsage: [{ ingredientId: 'ayam', qty: 1 }] },
    ]);
    expect(usage).toEqual([{ ingredientId: 'ayam', qty: 3 }]);
  });

  it('membaca nota lama tanpa ingredientUsage sebagai kosong', () => {
    expect(usageFromPaidTransactions([{ status: 'paid' }])).toEqual([]);
  });
});

describe('calculateIngredientReconciliation', () => {
  it('menghitung seharusnya dan selisih fisik', () => {
    const rows = calculateIngredientReconciliation({
      opening: [{ ingredientId: 'ayam', qty: 30 }],
      used: [{ ingredientId: 'ayam', qty: 20 }],
      actual: [{ ingredientId: 'ayam', qty: 5 }],
    });
    expect(rows).toEqual([
      { ingredientId: 'ayam', opening: 30, used: 20, expected: 10, actual: 5, difference: -5 },
    ]);
  });

  it('memperlakukan bahan yang tidak diisi sebagai 0', () => {
    const rows = calculateIngredientReconciliation({
      opening: [],
      used: [{ ingredientId: 'cup', qty: 4 }],
      actual: [],
    });
    expect(rows).toEqual([
      { ingredientId: 'cup', opening: 0, used: 4, expected: -4, actual: 0, difference: 4 },
    ]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/domain/ingredient-math.test.ts`
Expected: FAIL — module `src/domain/ingredient-math` tidak ditemukan.

- [ ] **Step 3: Implement `src/domain/ingredient-math.ts`**

Tulis fungsi sesuai Interfaces. Validasi input: `qty` resep dan `quantity` harus integer > 0; jika tidak, lempar `Error('Jumlah bahan harus bilangan bulat lebih dari 0.')`. Urutkan hasil dengan `localeCompare` pada `ingredientId`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/domain/ingredient-math.test.ts`
Expected: PASS (8 test).

- [ ] **Step 5: Commit**

```bash
git add src/domain/ingredient-math.ts tests/domain/ingredient-math.test.ts
git commit -m "feat(domain): perhitungan pemakaian & rekon bahan baku"
```

---

### Task 2: Tipe data & repositori bahan/resep

**Files:**
- Modify: `src/lib/client-ledger.ts` (interface `MenuItemRecord` di sekitar baris 42; tambah fungsi setelah `saveMenuItem` sekitar baris 518)
- Modify: `firestore.rules` (setelah blok `categories`, sekitar baris 45)

**Interfaces:**
- Consumes: `computeIngredientUsage`, `mergeIngredientQty`, `IngredientQty`, `RecipeEntry` dari Task 1.
- Produces:
  - `interface IngredientRecord { id: string; name: string; unit: 'potong' | 'gram' | 'ml' | 'pcs' | 'bungkus'; isActive: boolean; sortOrder: number }`
  - `interface MenuItemRecord` ditambah `recipe?: RecipeEntry[]`
  - `listIngredients(): Promise<IngredientRecord[]>`
  - `saveIngredient(actor: SessionUser, ingredient: IngredientRecord): Promise<void>` (owner only, `assertInt` qty tidak berlaku; nama wajib non-kosong)
  - `saveMenuRecipe(actor: SessionUser, menuItemId: string, recipe: RecipeEntry[]): Promise<void>` — owner only, memuat menu dulu lalu `setDoc` dengan resep baru, `qty` integer > 0, dan setiap `ingredientId` harus ada di `ingredients`.

- [ ] **Step 1: Tambah tipe di `client-ledger.ts`**

Tambahkan `IngredientRecord`, `RecipeEntry` (re-export dari domain), dan field `recipe?: RecipeEntry[]` pada `MenuItemRecord`. Import fungsi domain di bagian atas file.

- [ ] **Step 2: Implement `listIngredients` & `saveIngredient`**

Pola sama dengan `listCategories`/`saveCategory`: `getDocs(collection(getFs(), 'ingredients'))` + sort `sortOrder`; `saveIngredient` memanggil `assertOwner`, `ensureSession`, lalu `setDoc(doc(getFs(), 'ingredients', ingredient.id), withSes(ingredient))`. Nama kosong → `ClientLedgerError('Nama bahan wajib diisi.')`.

- [ ] **Step 3: Implement `saveMenuRecipe`**

```ts
export async function saveMenuRecipe(
  actor: SessionUser,
  menuItemId: string,
  recipe: RecipeEntry[]
): Promise<void>
```
Owner only. Ambil menu via `getDoc`; jika tidak ada → `ClientLedgerError('Menu tidak ditemukan.')`. Ambil `listIngredients()` dan tolak `ingredientId` yang tidak dikenal (`ClientLedgerError('Bahan ... tidak ditemukan.')`). Tolak `qty` bukan integer > 0. Simpan `setDoc(..., withSes({ ...menu, recipe }))`. Tulis audit `SAVE_MENU_RECIPE` dengan `beforeData: menu.recipe ?? []`, `afterData: recipe`.

- [ ] **Step 4: Tambah rules untuk `ingredients`**

```hcl
match /ingredients/{ingredientId} {
  allow read: if true;
  allow create, update: if isOwnerSession();
  allow delete: if false;
}
```

- [ ] **Step 5: Verifikasi**

Run: `npx tsc --noEmit`
Expected: tanpa error.

- [ ] **Step 6: Commit**

```bash
git add src/lib/client-ledger.ts firestore.rules
git commit -m "feat(ledger): koleksi bahan baku & resep menu"
```

---

### Task 3: Stok awal saat buka shift & snapshot pemakaian saat transaksi

**Files:**
- Modify: `src/lib/client-ledger.ts` (`DailyBookRecord` sekitar baris 58; `openDailyBook` sekitar baris 537; `recordTransaction` sekitar baris 690; `TransactionRecord` sekitar baris 85)

**Interfaces:**
- Consumes: `IngredientQty`, `computeIngredientUsage`, `mergeIngredientQty`.
- Produces:
  - `DailyBookRecord.openingIngredients: IngredientQty[]`
  - `DailyBookRecord.actualClosingIngredients: IngredientQty[]`
  - `TransactionRecord.ingredientUsage: IngredientQty[]`
  - `openDailyBook` menerima `openingIngredients?: IngredientQty[]` (default `[]`), menolak qty negatif/non-integer.

- [ ] **Step 1: Perluas tipe & `openDailyBook`**

Tambahkan field baru ke `DailyBookRecord` dan `TransactionRecord`. Di `openDailyBook`, normalisasi dengan `mergeIngredientQty(input.openingIngredients ?? [])` dan simpan ke `book.openingIngredients`; set `actualClosingIngredients: []`.

- [ ] **Step 2: Hitung snapshot di `recordTransaction`**

Setelah `snapshots` dibentuk dan sebelum transaksi Firestore, hitung:

```ts
const recipeByMenu = new Map(
  snapshots.map((s) => [s.menuItemId, menu.find((m) => m.id === s.menuItemId)?.recipe ?? []])
);
const ingredientUsage = computeIngredientUsage(
  snapshots.map((s) => ({ recipe: recipeByMenu.get(s.menuItemId), quantity: s.quantity }))
);
```

Simpan `ingredientUsage` pada `record`. Dokumen `transactions` lama tanpa field ini tetap valid (dibaca sebagai `?? []`).

- [ ] **Step 3: Verifikasi kompilasi**

Run: `npx tsc --noEmit`
Expected: tanpa error. Jika ada pemanggil `openDailyBook`/konstruksi `TransactionRecord` lain yang gagal, tambahkan field default (`[]`) di tempat tersebut.

- [ ] **Step 4: Commit**

```bash
git add src/lib/client-ledger.ts
git commit -m "feat(ledger): stok awal shift & snapshot pemakaian bahan"
```

---

### Task 4: Fisik bahan saat tutup shift & rekap rekon

**Files:**
- Modify: `src/lib/client-ledger.ts` (`submitCloseDailyBook` sekitar baris 937; `rejectCloseDailyBook`/`reopenDailyBook` sekitar baris 1054–1130; tambah `getIngredientReconciliation`)
- Test: `tests/domain/ingredient-math.test.ts` (tambahan kasus rekon sudah ada di Task 1; tidak ada test baru di sini)

**Interfaces:**
- Consumes: `calculateIngredientReconciliation`, `usageFromPaidTransactions`, `mergeIngredientQty`, `listTransactions`, `IngredientQty`.
- Produces:
  - `submitCloseDailyBook` menerima `actualClosingIngredients?: IngredientQty[]`.
  - `getIngredientReconciliation(bookId: string): Promise<{ rows: IngredientReconRow[]; opening: IngredientQty[]; used: IngredientQty[]; actual: IngredientQty[] }>`
  - `rejectCloseDailyBook` dan `reopenDailyBook` mengosongkan `actualClosingIngredients`.

- [ ] **Step 1: Implement `getIngredientReconciliation`**

```ts
export async function getIngredientReconciliation(bookId: string) {
  const books = await listDailyBooks();
  const book = books.find((b) => b.id === bookId);
  if (!book) throw new ClientLedgerError('Buku harian tidak ditemukan.');
  const txs = await listTransactions(bookId);
  const used = usageFromPaidTransactions(txs);
  const rows = calculateIngredientReconciliation({
    opening: book.openingIngredients ?? [],
    used,
    actual: book.actualClosingIngredients ?? [],
  });
  return { rows, opening: book.openingIngredients ?? [], used, actual: book.actualClosingIngredients ?? [] };
}
```

Catatan: `listTransactions` sudah memfilter per `dailyBookId`; nota `cancelled` otomatis dikecualikan sehingga pembatalan mengembalikan stok.

- [ ] **Step 2: Simpan fisik bahan di `submitCloseDailyBook`**

Validasi tiap qty integer ≥ 0 (`assertInt`), normalisasi `mergeIngredientQty`, simpan `actualClosingIngredients` pada `updated`.

- [ ] **Step 3: Kosongkan fisik bahan saat tolak/reopen**

Di `rejectCloseDailyBook` dan `reopenDailyBook`, set `actualClosingIngredients: []` bersama field uang yang sudah dikosongkan.

- [ ] **Step 4: Verifikasi**

Run: `npx tsc --noEmit && npm test`
Expected: tanpa error; semua test lulus.

- [ ] **Step 5: Commit**

```bash
git add src/lib/client-ledger.ts
git commit -m "feat(ledger): rekap rekon bahan & reset saat tolak/reopen"
```

---

### Task 5: UI owner — kelola bahan & mapping per bahan

**Files:**
- Modify: `src/app/page.tsx` (tab `menu_mgmt` sekitar baris 4917; state baru di sekitar baris 460–500)

**Interfaces:**
- Consumes: `listIngredients`, `saveIngredient`, `saveMenuRecipe`, `menuItems`, `menuItems` state yang sudah ada.
- Produces: state `ingredients`, `ingredientForm`, `mappingIngredientId`, `mappingDraft: Record<string, string>`, handler `handleSaveIngredient`, `handleSaveMapping`.

- [ ] **Step 1: Muat `ingredients` di `fetchWarungState`**

Tambahkan `ledger.listIngredients()` ke `Promise.all` yang sudah memuat menu/kategori, lalu `setIngredients(...)`. Pastikan tidak menambah round-trip baru (gabung dalam promise yang sama).

- [ ] **Step 2: Panel "Kelola Bahan Baku" di tab `menu_mgmt`**

Form: nama bahan, satuan (`select` 5 opsi), tombol simpan. Daftar bahan aktif dengan tombol "Pilih untuk mapping". Semua input teks, tombol `touch-target`, gaya kartu konsisten dengan form menu.

- [ ] **Step 3: Panel mapping per bahan**

Saat bahan dipilih, tampilkan daftar semua menu aktif dengan checkbox. Saran otomatis: centang awal untuk menu yang `name.toLowerCase()` mengandung kata kunci bahan (mis. `ayam`, `teh`, `es`, `cup`, `beras`, `telur`) — hanya saran, owner tetap bisa mengubah. Input qty per porsi di samping tiap menu (default `1`). Tombol simpan memanggil `saveMenuRecipe` untuk setiap menu yang berubah (loop, guard `isLoading`), lalu tampilkan indikator cakupan `X/Y menu terpetakan`.

- [ ] **Step 4: Verifikasi manual di emulator**

Run: `npm run emulator` (terminal 1), `npm run dev` (terminal 2), buka `http://localhost:3000`.
Expected: owner bisa membuat bahan "ayam" satuan `potong`, memilihnya, mencentang 3 menu ayam dengan qty 1, dan setelah simpan indikator cakupan naik. Data terlihat di UI emulator `http://localhost:4000/firestore` pada koleksi `ingredients` dan `menu_items`.

- [ ] **Step 5: Commit**

```bash
git add src/app/page.tsx
git commit -m "feat(ui): kelola bahan baku & mapping menu per bahan"
```

---

### Task 6: UI buka shift — input stok awal bahan

**Files:**
- Modify: `src/app/page.tsx` (state sekitar baris 470; form buka shift sekitar baris 3807; handler `handleOpenNewBook` sekitar baris 1618)

**Interfaces:**
- Consumes: `ingredients` state dari Task 5, `openDailyBook` dengan `openingIngredients` dari Task 3.
- Produces: state `openingIngredientsInput: Record<string, string>`.

- [ ] **Step 1: Tambah state & reset**

`useState<Record<string, string>>({})`; kosongkan setelah shift berhasil dibuka bersama `setOpeningCashInput('')`.

- [ ] **Step 2: Tampilkan daftar bahan aktif di form buka shift**

Di bawah input "Modal Awal Laci", render daftar bahan aktif (nama + satuan) dengan input qty. Kosong = 0. Bila tidak ada bahan aktif, sembunyikan bagian ini (jangan tampilkan form kosong).

- [ ] **Step 3: Kirim ke `openDailyBook`**

```ts
openingIngredients: Object.entries(openingIngredientsInput)
  .map(([ingredientId, raw]) => ({ ingredientId, qty: Number(raw || 0) }))
  .filter((x) => x.qty > 0),
```

- [ ] **Step 4: Verifikasi manual**

Buka shift baru dengan ayam 30. Cek di UI emulator: `daily_books/<id>.openingIngredients` berisi `[{ ingredientId: '...', qty: 30 }]`.

- [ ] **Step 5: Commit**

```bash
git add src/app/page.tsx
git commit -m "feat(ui): stok awal bahan baku saat buka shift"
```

---

### Task 7: UI tutup shift — hitung fisik bahan & tabel rekon

**Files:**
- Modify: `src/app/page.tsx` (state sekitar baris 490; tab closing sekitar baris 3934; handler `handleConfirmCloseBook` sekitar baris 1520)

**Interfaces:**
- Consumes: `getIngredientReconciliation` dari Task 4, `submitCloseDailyBook` dengan `actualClosingIngredients`.
- Produces: state `actualIngredientsInput: Record<string, string>`, `ingredientRecon: IngredientReconRow[]`.

- [ ] **Step 1: Muat rekon saat buku aktif**

Di `fetchWarungState` (blok `if (currentBookRec)`), panggil `ledger.getIngredientReconciliation(book.id)` bersama transaksi/kas/laporan dan simpan `rows` ke `setIngredientRecon`.

- [ ] **Step 2: Kartu "Hitung Sisa Bahan" (langkah 3)**

Tampilkan hanya bila `ingredientRecon.length > 0`. Tiap baris: nama bahan, satuan, `seharusnya` (dari rekon), input fisik. Setelah input terisi, tampilkan badge selisih (hijau bila 0, merah bila ≠ 0) — pola sama dengan kartu tunai/QRIS.

- [ ] **Step 3: Kirim fisik bahan**

Tambahkan ke `submitCloseDailyBook`:

```ts
actualClosingIngredients: Object.entries(actualIngredientsInput)
  .map(([ingredientId, raw]) => ({ ingredientId, qty: Number(raw || 0) }))
  .filter((x) => x.qty > 0),
```

Reset input setelah sukses.

- [ ] **Step 4: Tabel ringkasan rekon**

Tampilkan tabel: Bahan | Awal | Terpakai | Seharusnya | Fisik | Selisih. Tampil juga untuk shift `closed` (data dari `actualClosingIngredients`).

- [ ] **Step 5: Verifikasi manual end-to-end di emulator**

1. Buka shift: ayam 30.
2. Jual 3 menu ayam (masing-masing qty 1).
3. Cek `transactions/<id>.ingredientUsage` berisi ayam 3.
4. Batalkan 1 nota → rekon terpakai kembali 2, seharusnya 28.
5. Ajukan tutup dengan fisik 27 → selisih −1 (merah).
6. Owner tolak → input fisik bahan ter-reset.

Expected: semua angka sesuai.

- [ ] **Step 6: Commit**

```bash
git add src/app/page.tsx
git commit -m "feat(ui): hitung fisik bahan & tabel rekon saat tutup shift"
```

---

### Task 8: Rekon bahan pada laporan cetak

**Files:**
- Modify: `src/app/page.tsx` (blok `report-print-area` sekitar baris 5971)

**Interfaces:**
- Consumes: `ingredientRecon` dari Task 7, `ingredients` untuk nama/satuan.
- Produces: tabel cetak "REKON BAHAN BAKU".

- [ ] **Step 1: Tambah tabel di laporan cetak**

Setelah ringkasan uang, render tabel dengan kolom Bahan | Awal | Terpakai | Seharusnya | Fisik | Selisih, hanya bila `ingredientRecon.length > 0`. Gaya border hitam 1px seperti tabel transaksi. Nama bahan diambil dari `ingredients.find(...)`; satuan ditampilkan di samping angka.

- [ ] **Step 2: Verifikasi cetak**

Buka laporan, klik "Cetak via Browser", cek preview memuat blok rekon dengan angka benar. Tidak ada perubahan pada struk thermal 58mm.

- [ ] **Step 3: Commit**

```bash
git add src/app/page.tsx
git commit -m "feat(report): rekon bahan baku di laporan cetak"
```

---

### Task 9: Verifikasi akhir & deploy gate

**Files:**
- Modify: `docs/DOKUMENTASI.md` (bagian model data & alur shift)

**Interfaces:**
- Consumes: semua task sebelumnya.
- Produces: dokumentasi fitur.

- [ ] **Step 1: Perbarui dokumentasi**

Tambahkan bagian singkat: koleksi `ingredients`, field resep, alur stok awal → pemakaian → fisik, dan catatan bahwa pembatalan nota mengembalikan stok.

- [ ] **Step 2: Jalankan verifikasi penuh**

Run:
```bash
npx tsc --noEmit
npm test
npx next build
```
Expected: semua sukses tanpa error.

- [ ] **Step 3: Uji emulator sekali lagi dengan data bersih**

Run: `npm run emulator:reset`, lalu ulangi skenario Task 7 Step 5.
Expected: hasil sama.

- [ ] **Step 4: Commit**

```bash
git add docs/DOKUMENTASI.md
git commit -m "docs: alur rekon bahan baku per shift"
```

Deploy ke produksi hanya setelah owner menyetujui hasil uji di emulator.
