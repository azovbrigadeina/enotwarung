# Isi Stok Bahan & Resep Menu (Firestore) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mengisi 21 bahan baku dan resep 75 menu di Firestore produksi `enot-warung` lewat skrip idempoten yang default-nya dry-run.

**Architecture:** Aturan pemetaan menu→bahan ditulis sebagai fungsi murni di `scripts/recipe-plan.mjs` (tanpa I/O, diuji vitest), lalu `scripts/seed-resep-firestore.mjs` memakainya: baca produksi lewat Firestore REST v1 (token ADC), hitung rencana, cetak tabel (dry-run), dan hanya dengan `--apply` menulis — backup dulu, lalu baca ulang untuk verifikasi. Tidak ada kode aplikasi (`src/`) yang berubah.

**Tech Stack:** Node ESM (`.mjs`), Firestore REST v1, OAuth ADC, vitest, TypeScript declaration file untuk tes.

**Spec:** `docs/superpowers/specs/2026-10-28-resep-bahan-firestore-design.md`

## Global Constraints

- Produksi = Firestore project `enot-warung` (bukan MySQL; cutover masih pending).
- Nominal & qty integer; satuan bahan hanya `potong | gram | ml | pcs | bungkus`.
- Default perintah = **dry-run** (nol tulisan). Menulis hanya bila argumen `--apply` ada.
- ID bahan baru deterministik: `ing-ayam-kampung`, `ing-daging`, `ing-cup-es`, `ing-lontong`, `ing-kopi-gula`, `ing-gula-putih`, `ing-kopi-non-gula`, `ing-telur-rebus`, `ing-telur-bebek`, `ing-indomie-goreng`, `ing-indomie-rendang`, `ing-indomie-soto`, `ing-indomie-kari-ayam`, `ing-aqua-600ml`.
- ID bahan lama dipertahankan apa adanya (jangan buat ulang): `7431f438-ad85-4c13-83bd-184013495581` (Ayam), `5acea753-0e85-408f-8a7a-626a38f9dc96` (Bebek), `6cc09838-2f5c-4b94-83e4-01cdb2a00395` (Telur), `91eda347-d9f7-4e1b-8966-58fb696df572` (Cup Kopi), `a8b0848e-66a1-46b4-b375-789553a03fa9` (Lele), `ad4f2648-62e8-48fb-8d25-e26d9a60b02e` (Nila), `c1aab3ee-d3a0-4261-ac38-5c0ce2bfcc13` (Ayan Sop).
- Tidak menghapus dokumen apa pun. Menu kembar hanya `isActive=false`.
- Tidak menulis field `_ses` baru dan tidak mengubah `_ses` yang ada.
- Angka tetap: 1 gelas kopi = 10 g kopi, 1 gelas teh manis = 10 g gula, telur dobel = 2, porsi mi dobel = 2 bungkus.
- Menu yang belum jelas rasanya **tidak** dipetakan (daftar `pendingFlavor`), bukan ditebak.

## Review Focus

- Menu tanpa rasa jelas (`Indomie Rebus`, `Minas …`, `Mi nas + telur`) — kalau skrip menebak, stok Indomie rasa salah terkonsumsi diam-diam; perilaku benar: dilewati dan dilaporkan.
- `Nasi Goreng Tanpa Telur` / `Nasi Goreng Telur Dobel` — sudah berisi resep salah hari ini; perilaku benar: nilai lama ditimpa (1→0 dan 1→2), bukan dilewati karena "sudah ada resep".
- Menu kembar `Indomie kari +telur` ×3 — kalau semua dinonaktifkan, menu itu hilang dari katalog; perilaku benar: satu tetap aktif (`49eb69fb…`).
- Skrip dijalankan dua kali — perilaku benar: run kedua melaporkan 0 perubahan dan tidak menambah bahan duplikat.
- Menu yang dijual tapi tidak ada di katalog saat ini (21 ID yatim di riwayat transaksi) — perilaku benar: skrip tidak membuat ulang menu itu dan tidak gagal.

---

### Task 1: Katalog bahan & aturan resep (fungsi murni)

**Files:**
- Create: `scripts/recipe-plan.mjs`
- Create: `scripts/recipe-plan.d.mts`
- Test: `tests/scripts/recipe-plan.test.ts`

**Interfaces:**
- Consumes: tidak ada.
- Produces:
  - `export const INGREDIENTS: Array<{ key: string; name: string; unit: 'potong'|'gram'|'ml'|'pcs'|'bungkus'; id: string }>` — 21 entri.
  - `export function recipeFor(menuName: string): { items: Array<{ key: string; qty: number }>; pending?: 'flavor' }`
  - `export function normalizeMenuName(name: string): string`

- [ ] **Step 1: Tulis tes yang gagal**

```ts
import { describe, expect, it } from 'vitest';
import { INGREDIENTS, recipeFor } from '../../scripts/recipe-plan.mjs';

const keys = (name: string) => recipeFor(name).items.map((i) => `${i.key}x${i.qty}`);

describe('INGREDIENTS', () => {
  it('berisi 21 bahan dengan satuan yang diizinkan', () => {
    expect(INGREDIENTS).toHaveLength(21);
    for (const ing of INGREDIENTS) {
      expect(['potong', 'gram', 'ml', 'pcs', 'bungkus']).toContain(ing.unit);
      expect(ing.id.length).toBeGreaterThan(0);
    }
  });

  it('memakai ulang ID bahan lama, bukan membuat duplikat', () => {
    const byKey = Object.fromEntries(INGREDIENTS.map((i) => [i.key, i.id]));
    expect(byKey.ayam).toBe('7431f438-ad85-4c13-83bd-184013495581');
    expect(byKey.bebek).toBe('5acea753-0e85-408f-8a7a-626a38f9dc96');
    expect(byKey.telur).toBe('6cc09838-2f5c-4b94-83e4-01cdb2a00395');
    expect(byKey.cupKopi).toBe('91eda347-d9f7-4e1b-8966-58fb696df572');
    expect(byKey.lele).toBe('a8b0848e-66a1-46b4-b375-789553a03fa9');
    expect(byKey.nila).toBe('ad4f2648-62e8-48fb-8d25-e26d9a60b02e');
    expect(byKey.ayamSop).toBe('c1aab3ee-d3a0-4261-ac38-5c0ce2bfcc13');
    expect(byKey.ayamKampung).toBe('ing-ayam-kampung');
  });
});

describe('recipeFor — protein', () => {
  it('pecel memakai protein sesuai nama', () => {
    expect(keys('Pecel Ayam Nasi Putih')).toEqual(['ayamx1']);
    expect(keys('Pecel Ayam Kampung Nasi Uduk')).toEqual(['ayamKampungx1']);
    expect(keys('Pecel Bebek Tanpa Nasi')).toEqual(['bebekx1']);
    expect(keys('Pecel Lele Nasi Putih')).toEqual(['lelex1']);
    expect(keys('Pecel nila nasi uduk')).toEqual(['nilax1']);
  });

  it('soto ayam memakai Ayam Sop (keputusan owner)', () => {
    expect(keys('Soto ayam + nasi')).toEqual(['ayamSopx1']);
    expect(keys('Sop Ayam Tanpa Nasi')).toEqual(['ayamSopx1']);
    expect(keys('Sop Daging + Nasi Putih')).toEqual(['dagingx1']);
  });

  it('nasi goreng ayam memakai ayam biasa', () => {
    expect(keys('Nasi Goreng Ayam')).toEqual(['ayamx1']);
    expect(keys('Nasi Goreng Ayam + Telur')).toEqual(['ayamx1', 'telurx1']);
  });
});

describe('recipeFor — telur', () => {
  it('menghormati "tanpa telur" dan "dobel"', () => {
    expect(keys('Nasi Goreng Tanpa Telur')).toEqual([]);
    expect(keys('Nasi Goreng Telur')).toEqual(['telurx1']);
    expect(keys('Nasi Goreng Telur Dobel')).toEqual(['telurx2']);
    expect(keys('Nasi putih telur dadar doble')).toEqual(['telurx2']);
  });

  it('porsi mi dobel + telur = 2 bungkus, 1 telur', () => {
    expect(keys('Indomie kari doble + telur')).toEqual(['telurx1', 'indomieKarix2']);
  });

  it('dobel menggandakan bahan yang paling dekat, apa pun typo-nya', () => {
    expect(keys('Nasi Goreng Telur Dobel')).toEqual(['telurx2']);
    expect(keys('Nasi Gemuk Telur Dobel')).toEqual(['telurRebusx2']);
    expect(keys('Teh Telur Bebek Dobel')).toEqual(['telurBebekx2']);
    expect(keys('Indomie rendang telur double')).toEqual(['telurx2', 'indomieRendangx1']);
    expect(keys('Indomi soto doble + telur')).toEqual(['telurx1', 'indomieSotox2']);
    expect(keys('Nasi putih telur dadar doble')).toEqual(['telurx2']);
  });

  it('lontong & nasi gemuk memakai telur rebus, dadar memakai telur mentah', () => {
    expect(keys('Lontong Sayur + Telur')).toEqual(['lontongx1', 'telurRebusx1']);
    expect(keys('Lontong Sayur Telur Dobel')).toEqual(['lontongx1', 'telurRebusx2']);
    expect(keys('Lontong Sayur Tanpa Telur')).toEqual(['lontongx1']);
    expect(keys('Nasi Gemuk + Telur')).toEqual(['telurRebusx1']);
    expect(keys('Nasi Gemuk Telur Dadar Double')).toEqual(['telurx2']);
  });

  it('teh telur memakai telur bebek', () => {
    expect(keys('Teh Telur Bebek Dobel')).toEqual(['telurBebekx2']);
    expect(keys('Telur Bebek Mentah')).toEqual(['telurBebekx1']);
    expect(keys('Telur Rebus')).toEqual(['telurRebusx1']);
  });
});

describe('recipeFor — minuman & kemasan', () => {
  it('kopi hitam manis/pahit memakai gram', () => {
    expect(keys('Kopi Hitam Manis (Bungkus)')).toEqual(['kopiGulax10']);
    expect(keys('Kopi Hitam Pahit')).toEqual(['kopiNonGulax10']);
  });

  it('cup kopi untuk panas, cup es untuk es', () => {
    expect(keys('Kopi Saset Panas (Bungkus)')).toEqual(['cupKopix1']);
    expect(keys('Es Kopi Saset + Susu')).toEqual(['cupEsx1']);
  });

  it('teh manis memakai gula putih', () => {
    expect(keys('Teh Hangat')).toEqual(['gulaPutihx10']);
    expect(keys('Teh Manis Panas (Bungkus)')).toEqual(['gulaPutihx10']);
  });

  it('es teh manis, es kopi hitam, es kosong tanpa bahan (keputusan owner)', () => {
    expect(keys('Es Teh Manis')).toEqual([]);
    expect(keys('Es Kopi Hitam + Gula')).toEqual([]);
    expect(keys('Es Kosong')).toEqual([]);
  });

  it('aqua', () => {
    expect(keys('AQUA 600 ml')).toEqual(['aquax1']);
  });
});

describe('recipeFor — menu yang belum jelas', () => {
  it('melewati menu rasa tak dikenal, bukan menebak', () => {
    expect(recipeFor('Indomie Rebus').pending).toBe('flavor');
    expect(recipeFor('Minas tanpa telur').pending).toBe('flavor');
    expect(recipeFor('Mi nas + telur').pending).toBe('flavor');
    expect(recipeFor('Indomie Rebus').items).toEqual([]);
  });

  it('menu saset & menu tanpa bahan tidak error', () => {
    expect(recipeFor('Kapal Api').items).toEqual([]);
    expect(recipeFor('Telur asin').items).toEqual([]);
    expect(recipeFor('Menu Yang Tidak Ada').items).toEqual([]);
  });
});
```

- [ ] **Step 2: Jalankan tes, pastikan gagal**

Run: `npx vitest run tests/scripts/recipe-plan.test.ts`
Expected: FAIL — `Failed to resolve import "../../scripts/recipe-plan.mjs"`.

- [ ] **Step 3: Implementasikan `scripts/recipe-plan.mjs`**

Bentuk data: `INGREDIENTS` (21 entri, urutan `sortOrder` 1..21, key camelCase, `name` persis seperti tabel bahan di spec). Fungsi `recipeFor` menormalkan nama (`normalizeMenuName`: trim, lower, ganti semua karakter non-alfanumerik jadi satu spasi, rapikan spasi ganda) lalu mengembalikan `items` dengan urutan tetap: **protein (ayam/ayamKampung/ayamSop/bebek/lele/nila/daging) → lontong → telur → mi → aqua/minuman**. Urutan ini dipakai tes di atas, jadi ikuti persis. Aturan:

1. `pecel`: `kampung` → `ayamKampung`; `ayam` → `ayam`; `bebek` → `bebek`; `lele` → `lele`; `nila` → `nila`.
2. `nasi goreng ayam` atau `ayam besar` → `ayam`.
3. `sop ayam` / `soto ayam` → `ayamSop`; `sop daging` → `daging`.
4. `lontong` → `lontong`.
5. **Mekanisme dobel** (fungsi `doubles(nama)`): kata `dobel|doble|double` menggandakan bahan yang **paling dekat** dengannya. `telur dobel/double` → telur ×2; `kari doble + telur` → mi ×2 dan telur tetap 1 (konfirmasi owner 2026-10-28). Berlaku untuk typo apa pun.
6. Telur (`telur|telor`): `tanpa telur` → 0; dobel menempel pada telur → 2; selain itu 1. Penempatan: `telur bebek`/`teh telur` → `telurBebek`; `telur rebus` → `telurRebus`; `lontong` + telur → `telurRebus`; `nasi gemuk` + telur tanpa `dadar` → `telurRebus`; sisanya `telur`.
7. Mi (`indom|minas|mi nas|mi rendang`): rasa `rendang`→`indomieRendang`, `soto`→`indomieSoto`, `kari`→`indomieKari`, `goreng`→`indomieGoreng`; tidak ada rasa → `pending: 'flavor'` dan `items: []`. Jumlah bungkus = 2 bila dobel menempel pada bagian mi (`doble + telur`), else 1.
7. `aqua` → `aqua`.
8. `kopi hitam manis` → `kopiGula` 10; `kopi hitam pahit` → `kopiNonGula` 10; `kopi saset` → `cupEs` bila mengandung `es kopi`, else `cupKopi`.
9. `teh hangat` dan `teh manis panas (bungkus)` → `gulaPutih` 10.
10. `telur asin` → `items: []` (sengaja dilewati: tidak ada di daftar 21 bahan owner).
11. Selain itu `items: []` tanpa `pending`.

`scripts/recipe-plan.d.mts` mendeklarasikan `INGREDIENTS`, `recipeFor`, `normalizeMenuName` agar tes TypeScript tidak memakai `any` (pola sama dengan `scripts/migrate-firestore-to-mysql.d.mts`).

- [ ] **Step 4: Jalankan tes, pastikan lulus**

Run: `npx vitest run tests/scripts/recipe-plan.test.ts`
Expected: PASS, semua kasus hijau.

- [ ] **Step 5: Commit**

```bash
git add scripts/recipe-plan.mjs scripts/recipe-plan.d.mts tests/scripts/recipe-plan.test.ts
git commit -m "feat(recipe): katalog 21 bahan & aturan resep menu"
```

---

### Task 2: Perencanaan perubahan (diff) & idempotensi

**Files:**
- Modify: `scripts/recipe-plan.mjs`
- Modify: `scripts/recipe-plan.d.mts`
- Test: `tests/scripts/recipe-plan-diff.test.ts`

**Interfaces:**
- Consumes: `INGREDIENTS`, `recipeFor` dari Task 1.
- Produces:
  - `export function buildPlan(input: { existingIngredients: Array<{ id: string; name: string; unit: string }>; menus: Array<{ id: string; name: string; isActive: boolean; salePrice: number; recipe?: Array<{ ingredientId: string; qty: number }> }>; salesCount?: Record<string, number> }): Plan`
  - `Plan` = `{ ingredients: { create: Array<{id:string;name:string;unit:string;sortOrder:number}>; rename: Array<{id:string;from:string;to:string}> }; menus: { setRecipe: Array<{id:string;name:string;items:Array<{ingredientId:string;qty:number}>}>; clearRecipe: Array<{id:string;name:string}>; deactivate: Array<{id:string;name:string}>; reprice: Array<{id:string;name:string;from:number;to:number}> }; pendingFlavor: string[] }`

- [ ] **Step 1: Tulis tes yang gagal**

```ts
import { describe, expect, it } from 'vitest';
import { buildPlan, INGREDIENTS } from '../../scripts/recipe-plan.mjs';

const existing = INGREDIENTS.filter((i) => !i.id.startsWith('ing-')).map((i) => ({
  id: i.id,
  name: i.key === 'ayamSop' ? 'Ayan Sop' : i.key === 'telur' ? 'Telur' : i.name,
  unit: i.unit,
}));
const ayamId = '7431f438-ad85-4c13-83bd-184013495581';
const telurId = '6cc09838-2f5c-4b94-83e4-01cdb2a00395';

const base = (over: Partial<{ id: string; name: string; isActive: boolean; salePrice: number; recipe: any }>) => ({
  id: 'm1', name: 'Pecel Ayam Nasi Putih', isActive: true, salePrice: 25000, ...over,
});

describe('buildPlan', () => {
  it('membuat 14 bahan baru dan mengganti nama 2 bahan lama', () => {
    const plan = buildPlan({ existingIngredients: existing, menus: [] });
    expect(plan.ingredients.create).toHaveLength(14);
    expect(plan.ingredients.rename).toEqual(
      expect.arrayContaining([
        { id: 'c1aab3ee-d3a0-4261-ac38-5c0ce2bfcc13', from: 'Ayan Sop', to: 'Ayam Sop' },
        { id: telurId, from: 'Telur', to: 'Telur Mentah' },
      ])
    );
  });

  it('tidak membuat bahan yang sudah ada', () => {
    const plan = buildPlan({ existingIngredients: existing, menus: [] });
    expect(plan.ingredients.create.map((i) => i.id)).not.toContain(ayamId);
  });

  it('menulis resep yang belum ada', () => {
    const plan = buildPlan({ existingIngredients: existing, menus: [base({})] });
    expect(plan.menus.setRecipe).toEqual([
      { id: 'm1', name: 'Pecel Ayam Nasi Putih', items: [{ ingredientId: ayamId, qty: 1 }] },
    ]);
  });

  it('menimpa resep yang salah, bukan melewatinya', () => {
    const plan = buildPlan({
      existingIngredients: existing,
      menus: [base({ name: 'Nasi Goreng Tanpa Telur', recipe: [{ ingredientId: telurId, qty: 1 }] })],
    });
    expect(plan.menus.clearRecipe).toEqual([{ id: 'm1', name: 'Nasi Goreng Tanpa Telur' }]);
  });

  it('idempoten: rencana yang sudah diterapkan menghasilkan nol perubahan', () => {
    const applied = base({ recipe: [{ ingredientId: ayamId, qty: 1 }] });
    const plan = buildPlan({ existingIngredients: existing, menus: [applied] });
    expect(plan.menus.setRecipe).toEqual([]);
    expect(plan.menus.clearRecipe).toEqual([]);
  });

  it('mendeteksi harga salah dan menu kembar', () => {
    const plan = buildPlan({
      existingIngredients: existing,
      menus: [
        base({ id: 'a', name: 'Indomi rendang + telur', salePrice: 150000 }),
        base({ id: 'b', name: 'Indomie kari +telur' }),
        base({ id: 'c', name: 'Indomie kari +telur' }),
      ],
    });
    expect(plan.menus.reprice).toEqual([
      { id: 'a', name: 'Indomi rendang + telur', from: 150000, to: 15000 },
    ]);
    expect(plan.menus.deactivate.map((m) => m.id)).toEqual(['c']);
  });

  it('mempertahankan menu kembar yang punya penjualan', () => {
    const plan = buildPlan({
      existingIngredients: existing,
      menus: [
        base({ id: '730e9025-02b6-4a7f-8408-3b617528199b', name: 'Indomo rendang doble + telur' }),
        base({ id: 'e28343c9-7cc4-4f6c-b521-746a0a66a8bd', name: 'Indomo rendang doble + telur' }),
      ],
      salesCount: { 'e28343c9-7cc4-4f6c-b521-746a0a66a8bd': 1 },
    });
    expect(plan.menus.deactivate).toEqual([
      { id: '730e9025-02b6-4a7f-8408-3b617528199b', name: 'Indomo rendang doble + telur' },
    ]);
  });

  it('melaporkan menu yang belum jelas rasanya', () => {
    const plan = buildPlan({
      existingIngredients: existing,
      menus: [base({ name: 'Indomie Rebus' }), base({ id: 'm2', name: 'Minas tanpa telur' })],
    });
    expect(plan.pendingFlavor).toEqual(['Indomie Rebus', 'Minas tanpa telur']);
    expect(plan.menus.setRecipe).toEqual([]);
  });
});
```

- [ ] **Step 2: Jalankan tes, pastikan gagal**

Run: `npx vitest run tests/scripts/recipe-plan-diff.test.ts`
Expected: FAIL — `buildPlan is not a function`.

- [ ] **Step 3: Implementasikan `buildPlan`**

Aturan implementasi:
- `create`: `INGREDIENTS` yang `id`-nya tidak ada di `existingIngredients`; `sortOrder` = indeks+1 sesuai urutan `INGREDIENTS`.
- `rename`: cocokkan lewat `id`; bila `name` berbeda → entri rename. Jangan pernah membuat bahan baru untuk ID yang sudah ada.
- `setRecipe`: menu aktif yang `recipeFor` menghasilkan `items` tidak kosong **dan** resep saat ini (setelah dipetakan ke pasangan `(ingredientId, qty)` terurut) berbeda.
- `clearRecipe`: menu aktif yang `recipeFor` menghasilkan `items` kosong **dan** saat ini punya `recipe` tidak kosong **dan** namanya bukan menu tanpa bahan (yakni `recipeFor` tidak mengembalikan `pending`). Menu tanpa bahan yang memang belum beresep tidak masuk daftar apa pun.
- `deactivate`: dua sumber. (a) **Kembar**: kelompokkan menu **aktif** dengan nama ternormalisasi sama; pertahankan yang `salesCount`-nya tertinggi, tie-break id terkecil; sisanya `isActive=false`. (b) **Varian salah ketik** yang tidak ternormalisasi sama: `fdac3984-c819-44c5-9637-6ea9d8115097` (`Indomi kari + telur`) dinonaktifkan tanpa syarat. Total di produksi: 3 dokumen.
- `reprice`: `Indomi rendang + telur` dengan `salePrice === 150000` → 15000.
- `pendingFlavor`: nama menu unik yang `recipeFor(...).pending === 'flavor'`.

- [ ] **Step 4: Jalankan tes, pastikan lulus**

Run: `npx vitest run tests/scripts/recipe-plan-diff.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add scripts/recipe-plan.mjs scripts/recipe-plan.d.mts tests/scripts/recipe-plan-diff.test.ts
git commit -m "feat(recipe): hitung diff bahan & resep (idempoten)"
```

---

### Task 3: Klien Firestore REST + dry-run

**Files:**
- Create: `scripts/seed-resep-firestore.mjs`
- Create: `scripts/seed-resep-firestore.d.mts`
- Test: `tests/scripts/firestore-rest.test.ts`

**Interfaces:**
- Consumes: `buildPlan`, `INGREDIENTS` dari Task 1–2.
- Produces:
  - `export function toFirestoreValue(value: unknown): object` dan `export function fromFirestoreValue(value: object): unknown` — encoder/decoder typed value (array resep, integer, string, boolean).
  - `export async function readState(token: string): Promise<{ existingIngredients: Array<{id:string;name:string;unit:string}>; menus: Array<{id:string;name:string;isActive:boolean;salePrice:number;recipe?:Array<{ingredientId:string;qty:number}>}>; salesCount: Record<string, number> }>` — `salesCount` dihitung dari jumlah dokumen `transaction_items` per `menuItemId`.
  - CLI: `node scripts/seed-resep-firestore.mjs` (dry-run) — mencetak tabel dan berhenti.

- [ ] **Step 1: Tulis tes yang gagal**

```ts
import { describe, expect, it } from 'vitest';
import { fromFirestoreValue, toFirestoreValue } from '../../scripts/seed-resep-firestore.mjs';

describe('toFirestoreValue / fromFirestoreValue', () => {
  it('bolak-balik array resep', () => {
    const recipe = [{ ingredientId: 'ing-ayam-kampung', qty: 2 }];
    expect(fromFirestoreValue(toFirestoreValue(recipe))).toEqual(recipe);
  });

  it('menulis qty sebagai integerValue, bukan double', () => {
    const encoded = toFirestoreValue([{ ingredientId: 'x', qty: 2 }]) as any;
    const qty = encoded.arrayValue.values[0].mapValue.fields.qty;
    expect(qty).toEqual({ integerValue: '2' });
  });

  it('menangani string, boolean, dan array kosong', () => {
    expect(toFirestoreValue('Ayam Sop')).toEqual({ stringValue: 'Ayam Sop' });
    expect(toFirestoreValue(true)).toEqual({ booleanValue: true });
    expect(fromFirestoreValue({ arrayValue: {} })).toEqual([]);
  });
});
```

- [ ] **Step 2: Jalankan tes, pastikan gagal**

Run: `npx vitest run tests/scripts/firestore-rest.test.ts`
Expected: FAIL — modul tidak ditemukan.

- [ ] **Step 3: Implementasikan skrip (mode dry-run)**

Detail yang harus diikuti:
- Token: baca `~/.config/gcloud/application_default_credentials.json` (`type: authorized_user`), tukar `refresh_token` di `https://oauth2.googleapis.com/token`, simpan di memori (jangan tulis ke disk).
- `readState`: `GET https://firestore.googleapis.com/v1/projects/enot-warung/databases/(default)/documents/{collection}?pageSize=300`, ikuti `nextPageToken` sampai habis (koleksi `menu_items` butuh 2 halaman; `transaction_items` 2 halaman). Koleksi yang dibaca: `ingredients`, `menu_items`, `transaction_items`.
- Dry-run mencetak: jumlah bahan (ada/baru/rename), tabel `menu → bahan qty` untuk semua `setRecipe`, daftar `clearRecipe`/`deactivate`/`reprice`, dan daftar `pendingFlavor`. Akhiri dengan `Dry-run: 0 tulisan. Jalankan dengan --apply untuk menulis.`
- Argumen tak dikenal → keluar kode 1 dengan pesan pakai.

- [ ] **Step 4: Jalankan tes, pastikan lulus**

Run: `npx vitest run tests/scripts/firestore-rest.test.ts`
Expected: PASS.

- [ ] **Step 5: Jalankan dry-run ke produksi**

Run: `node scripts/seed-resep-firestore.mjs`
Expected: tabel tercetak; keluar kode 0; **tidak ada tulisan**.

- [ ] **Step 6: Commit**

```bash
git add scripts/seed-resep-firestore.mjs scripts/seed-resep-firestore.d.mts tests/scripts/firestore-rest.test.ts
git commit -m "feat(recipe): klien Firestore REST + dry-run seed resep"
```

---

### Task 4: `--apply` (backup, tulis, verifikasi) dan `--restore`

**Files:**
- Modify: `scripts/seed-resep-firestore.mjs`
- Test: `tests/scripts/recipe-apply.test.ts`

**Interfaces:**
- Consumes: `buildPlan` (Task 2), `readState`/`toFirestoreValue` (Task 3).
- Produces:
  - `export function buildPatches(plan: Plan, ingredientIndex: Map<string, string>): Array<{ path: string; updateMask: string[]; fields: object }>` — `ingredientIndex` memetakan `key` → `id`.
  - CLI: `--apply`, `--restore <file>`.

- [ ] **Step 1: Tulis tes yang gagal**

```ts
import { describe, expect, it } from 'vitest';
import { buildPatches } from '../../scripts/seed-resep-firestore.mjs';
import { buildPlan, INGREDIENTS } from '../../scripts/recipe-plan.mjs';

const index = new Map(INGREDIENTS.map((i) => [i.key, i.id]));

describe('buildPatches', () => {
  it('hanya menulis field yang berubah (updateMask sempit)', () => {
    const plan = buildPlan({
      existingIngredients: INGREDIENTS.map((i) => ({ id: i.id, name: i.name, unit: i.unit })),
      menus: [{ id: 'm1', name: 'Pecel Ayam Nasi Putih', isActive: true, salePrice: 25000 }],
    });
    const [patch] = buildPatches(plan, index);
    expect(patch.path).toBe('menu_items/m1');
    expect(patch.updateMask).toEqual(['recipe']);
    expect(patch.fields).toHaveProperty('recipe');
  });

  it('patch rename bahan tidak menyentuh field lain', () => {
    const plan = {
      ingredients: { create: [], rename: [{ id: 'c1aab3ee-d3a0-4261-ac38-5c0ce2bfcc13', from: 'Ayan Sop', to: 'Ayam Sop' }] },
      menus: { setRecipe: [], clearRecipe: [], deactivate: [], reprice: [] },
      pendingFlavor: [],
    };
    const [patch] = buildPatches(plan, index);
    expect(patch.path).toBe('ingredients/c1aab3ee-d3a0-4261-ac38-5c0ce2bfcc13');
    expect(patch.updateMask).toEqual(['name']);
  });

  it('clearRecipe menulis array kosong', () => {
    const plan = {
      ingredients: { create: [], rename: [] },
      menus: { setRecipe: [], clearRecipe: [{ id: 'm1', name: 'Nasi Goreng Tanpa Telur' }], deactivate: [], reprice: [] },
      pendingFlavor: [],
    };
    const [patch] = buildPatches(plan, index);
    expect(patch.fields.recipe).toEqual({ arrayValue: {} });
  });
});
```

- [ ] **Step 2: Jalankan tes, pastikan gagal**

Run: `npx vitest run tests/scripts/recipe-apply.test.ts`
Expected: FAIL — `buildPatches is not a function`.

- [ ] **Step 3: Implementasikan `--apply` dan `--restore`**

- `--apply`: `readState` → `buildPlan` → tulis `backup/resep-<ISO timestamp>.json` berisi `{ ingredients: [...], menus: [...] }` (state mentah sebelum perubahan) → kirim tiap patch dengan `PATCH https://firestore.googleapis.com/v1/projects/enot-warung/databases/(default)/documents/{path}?updateMask.fieldPaths=...` → `readState` ulang → jalankan `buildPlan` lagi dan pastikan hasilnya kosong (0 perubahan); bila tidak kosong, cetak selisih dan keluar kode 1.
- Bahan baru ditulis dengan `PATCH` ke `ingredients/<id deterministik>` + `updateMask` `name,unit,is_active,sort_order`, field `is_active: true`.
- `--restore <file>`: baca backup, tulis balik `recipe`, `name`, `is_active`, `sale_price` tiap dokumen yang tercatat berbeda dari state sekarang, lalu verifikasi baca ulang.
- Semua tulis memakai `Content-Type: application/json`; kegagalan HTTP mencetak status + body dan berhenti (tanpa retry otomatis, agar tidak menulis ganda).

- [ ] **Step 4: Jalankan tes, pastikan lulus**

Run: `npx vitest run tests/scripts/recipe-apply.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add scripts/seed-resep-firestore.mjs tests/scripts/recipe-apply.test.ts
git commit -m "feat(recipe): --apply dengan backup, verifikasi, dan --restore"
```

---

### Task 5: Jalankan ke produksi & catat hasil

**Files:**
- Modify: `docs/superpowers/specs/2026-10-28-resep-bahan-firestore-design.md` (bagian "Hasil eksekusi")

**Interfaces:**
- Consumes: seluruh Task 1–4.
- Produces: data produksi terisi; catatan hasil.

- [ ] **Step 1: Verifikasi suite penuh**

Run: `npx vitest run && npx tsc --noEmit`
Expected: semua tes lulus, tsc tanpa error.

- [ ] **Step 2: Minta owner membaca dry-run**

Run: `node scripts/seed-resep-firestore.mjs`
Expected: tabel 75 menu + daftar `pendingFlavor`; owner mengonfirmasi atau mengoreksi. **Berhenti di sini sampai dikonfirmasi.**

- [ ] **Step 3: Terapkan**

Run: `node scripts/seed-resep-firestore.mjs --apply`
Expected: backup tertulis, ringkasan `14 bahan baru, 2 rename, 69 resep ditulis (6 sudah benar), 1 clear, 3 nonaktif, 1 harga` (total 90 tulisan), lalu verifikasi "0 perubahan tersisa".

- [ ] **Step 4: Jalankan ulang untuk membuktikan idempoten**

Run: `node scripts/seed-resep-firestore.mjs`
Expected: semua bagian rencana kosong (0 perubahan).

- [ ] **Step 5: Catat hasil di spec, lalu commit**

Tambahkan ke spec: timestamp eksekusi, path file backup, dan angka akhir. Commit:

```bash
git add docs/superpowers/specs/2026-10-28-resep-bahan-firestore-design.md
git commit -m "docs: catat hasil seed bahan & resep produksi"
```
