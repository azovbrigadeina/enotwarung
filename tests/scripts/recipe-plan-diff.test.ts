// Tes perencanaan perubahan (diff) bahan & resep — buildPlan harus murni dan
// idempoten: rencana yang sudah diterapkan menghasilkan nol perubahan.
import { describe, expect, it } from 'vitest';
import { buildPlan, INGREDIENTS } from '../../scripts/recipe-plan.mjs';

const existing = INGREDIENTS.filter((i) => !i.id.startsWith('ing-')).map((i) => ({
  id: i.id,
  name: i.key === 'ayamSop' ? 'Ayan Sop' : i.key === 'telur' ? 'Telur' : i.name,
  unit: i.unit,
  isActive: true,
  sortOrder: i.sortOrder,
}));

/** Katalog lengkap & benar: 21 bahan aktif dengan sortOrder 1..21. */
const fullCatalog = () =>
  INGREDIENTS.map((i) => ({
    id: i.id,
    name: i.name,
    unit: i.unit,
    isActive: true,
    sortOrder: i.sortOrder,
  }));
const ayamId = '7431f438-ad85-4c13-83bd-184013495581';
const telurId = '6cc09838-2f5c-4b94-83e4-01cdb2a00395';
const bebekId = '5acea753-0e85-408f-8a7a-626a38f9dc96';
const typoMenuId = 'fdac3984-c819-44c5-9637-6ea9d8115097';

type MenuInput = {
  id: string;
  name: string;
  isActive: boolean;
  salePrice: number;
  recipe?: Array<{ ingredientId: string; qty: number }>;
};

const base = (over: Partial<MenuInput>): MenuInput => ({
  id: 'm1',
  name: 'Pecel Ayam Nasi Putih',
  isActive: true,
  salePrice: 25000,
  ...over,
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

describe('buildPlan — perbandingan resep', () => {
  it('menganggap urutan bahan tidak penting', () => {
    const plan = buildPlan({
      existingIngredients: existing,
      menus: [
        base({
          name: 'Nasi Goreng Ayam + Telur',
          recipe: [
            { ingredientId: telurId, qty: 1 },
            { ingredientId: ayamId, qty: 1 },
          ],
        }),
      ],
    });
    expect(plan.menus.setRecipe).toEqual([]);
  });

  it('menulis ulang resep yang bahannya salah', () => {
    const plan = buildPlan({
      existingIngredients: existing,
      menus: [base({ recipe: [{ ingredientId: bebekId, qty: 1 }] })],
    });
    expect(plan.menus.setRecipe).toEqual([
      { id: 'm1', name: 'Pecel Ayam Nasi Putih', items: [{ ingredientId: ayamId, qty: 1 }] },
    ]);
  });

  it('tidak menyentuh menu tanpa bahan yang belum pernah beresep', () => {
    const plan = buildPlan({ existingIngredients: existing, menus: [base({ name: 'Es Teh Manis' })] });
    expect(plan.menus.setRecipe).toEqual([]);
    expect(plan.menus.clearRecipe).toEqual([]);
    expect(plan.pendingFlavor).toEqual([]);
  });

  it('mengabaikan menu nonaktif', () => {
    const plan = buildPlan({
      existingIngredients: existing,
      menus: [base({ isActive: false, recipe: [{ ingredientId: telurId, qty: 1 }] })],
    });
    expect(plan.menus.setRecipe).toEqual([]);
    expect(plan.menus.clearRecipe).toEqual([]);
    expect(plan.menus.deactivate).toEqual([]);
  });
});

describe('buildPlan — deactivate', () => {
  it('menonaktifkan varian salah ketik Indomi kari + telur', () => {
    const plan = buildPlan({
      existingIngredients: existing,
      menus: [base({ id: typoMenuId, name: 'Indomi kari + telur' })],
    });
    expect(plan.menus.deactivate).toEqual([{ id: typoMenuId, name: 'Indomi kari + telur' }]);
  });

  it('tidak menduplikasi varian salah ketik yang sudah masuk aturan kembar', () => {
    const plan = buildPlan({
      existingIngredients: existing,
      menus: [
        base({ id: 'aaa', name: 'Indomi kari + telur' }),
        base({ id: typoMenuId, name: 'Indomi kari + telur' }),
      ],
    });
    expect(plan.menus.deactivate).toEqual([{ id: typoMenuId, name: 'Indomi kari + telur' }]);
  });

  it('tidak menyentuh varian salah ketik yang sudah nonaktif', () => {
    const plan = buildPlan({
      existingIngredients: existing,
      menus: [base({ id: typoMenuId, name: 'Indomi kari + telur', isActive: false })],
    });
    expect(plan.menus.deactivate).toEqual([]);
  });
});

describe('buildPlan — reprice', () => {
  it('tidak mengubah harga yang sudah benar', () => {
    const plan = buildPlan({
      existingIngredients: existing,
      menus: [base({ name: 'Indomi rendang + telur', salePrice: 15000 })],
    });
    expect(plan.menus.reprice).toEqual([]);
  });
});

describe('buildPlan — bahan bentrok & perlu dirapikan', () => {
  it('bahan bernama sama dengan ID lain masuk conflict, bukan create', () => {
    // Owner menambah "Daging" lewat UI (ID buatan aplikasi) sebelum `--apply`.
    const ownerDaging = {
      id: 'owner-daging',
      name: 'Daging',
      unit: 'potong',
      isActive: true,
      sortOrder: 9,
    };
    const plan = buildPlan({
      existingIngredients: [...existing, ownerDaging],
      menus: [],
    });

    expect(plan.ingredients.conflict).toEqual([
      { id: 'owner-daging', name: 'Daging', catalogId: 'ing-daging', catalogName: 'Daging' },
    ]);
    // Jangan buat baris kedua "Daging" (itu yang bikin rekon terbelah).
    expect(plan.ingredients.create.map((i) => i.id)).not.toContain('ing-daging');
  });

  it('nama yang hanya beda kapitalisasi/spasi juga dianggap bentrok', () => {
    const plan = buildPlan({
      existingIngredients: [
        ...existing,
        { id: 'owner-kopi', name: 'KOPI  +  GULA', unit: 'gram', isActive: true, sortOrder: 99 },
      ],
      menus: [],
    });
    expect(plan.ingredients.conflict.map((c) => c.id)).toEqual(['owner-kopi']);
  });

  it('katalog lengkap & benar → conflict dan misordered kosong', () => {
    const plan = buildPlan({ existingIngredients: fullCatalog(), menus: [] });
    expect(plan.ingredients.conflict).toEqual([]);
    expect(plan.ingredients.misordered).toEqual([]);
  });

  it('melaporkan bahan katalog yang nonaktif atau sortOrder-nya salah', () => {
    const state = fullCatalog();
    // Daging (sortOrder 9) dinonaktifkan & dipindah ke urutan 99.
    state[8] = { ...state[8], isActive: false, sortOrder: 99 };
    // Lontong hanya salah urutan.
    state[10] = { ...state[10], sortOrder: 1 };

    const plan = buildPlan({ existingIngredients: state, menus: [] });

    expect(plan.ingredients.misordered).toEqual([
      {
        id: 'ing-daging',
        name: 'Daging',
        expectedSortOrder: 9,
        actualSortOrder: 99,
        isActive: false,
      },
      {
        id: 'ing-lontong',
        name: 'Lontong',
        expectedSortOrder: 11,
        actualSortOrder: 1,
        isActive: true,
      },
    ]);
  });
});

describe('buildPlan — idempotensi penuh', () => {
  it('menerapkan seluruh rencana lalu menghitung ulang menghasilkan nol perubahan', () => {
    const menus: MenuInput[] = [
      base({ id: 'nasi-goreng-ayam', name: 'Nasi Goreng Ayam + Telur' }),
      base({
        id: 'nasi-goreng-tanpa-telur',
        name: 'Nasi Goreng Tanpa Telur',
        recipe: [{ ingredientId: telurId, qty: 1 }],
      }),
      base({ id: 'harga-salah', name: 'Indomi rendang + telur', salePrice: 150000 }),
      base({ id: 'aaa', name: 'Indomie kari +telur' }),
      base({ id: 'zzz', name: 'Indomie kari +telur' }),
      base({ id: typoMenuId, name: 'Indomi kari + telur' }),
      base({ id: 'pending', name: 'Indomie Rebus' }),
      base({ id: 'tanpa-bahan', name: 'Es Teh Manis' }),
    ];

    const first = buildPlan({ existingIngredients: existing, menus });

    // Terapkan rencana ke keadaan tiruan "sudah diterapkan".
    const ingredients = [
      ...existing.map((ing) => {
        const renamed = first.ingredients.rename.find((r) => r.id === ing.id);
        return renamed ? { ...ing, name: renamed.to } : ing;
      }),
      ...first.ingredients.create.map((c) => ({
        id: c.id,
        name: c.name,
        unit: c.unit,
        isActive: true,
        sortOrder: c.sortOrder,
      })),
    ];
    const applied = menus.map((menu) => {
      let next = { ...menu };
      const set = first.menus.setRecipe.find((m) => m.id === menu.id);
      if (set) next = { ...next, recipe: set.items };
      if (first.menus.clearRecipe.some((m) => m.id === menu.id)) next = { ...next, recipe: [] };
      if (first.menus.deactivate.some((m) => m.id === menu.id)) next = { ...next, isActive: false };
      const repriced = first.menus.reprice.find((m) => m.id === menu.id);
      if (repriced) next = { ...next, salePrice: repriced.to };
      return next;
    });

    // Sanity: rencana pertama memang berisi perubahan.
    expect(first.ingredients.create.length).toBe(14);
    expect(first.ingredients.rename.length).toBe(2);
    expect(first.menus.setRecipe.length).toBeGreaterThan(0);
    expect(first.menus.clearRecipe.map((m) => m.id)).toEqual(['nasi-goreng-tanpa-telur']);
    expect(first.menus.reprice.map((m) => m.id)).toEqual(['harga-salah']);
    expect(first.menus.deactivate.map((m) => m.id).sort()).toEqual([typoMenuId, 'zzz'].sort());

    const second = buildPlan({ existingIngredients: ingredients, menus: applied });
    expect(second.ingredients.create).toEqual([]);
    expect(second.ingredients.rename).toEqual([]);
    expect(second.ingredients.conflict).toEqual([]);
    expect(second.ingredients.misordered).toEqual([]);
    expect(second.menus.setRecipe).toEqual([]);
    expect(second.menus.clearRecipe).toEqual([]);
    expect(second.menus.deactivate).toEqual([]);
    expect(second.menus.reprice).toEqual([]);
    expect(second.pendingFlavor).toEqual(['Indomie Rebus']);
  });
});
