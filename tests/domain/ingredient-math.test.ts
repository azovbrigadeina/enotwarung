import { describe, expect, it } from 'vitest';
import {
  closingCountsFromInput,
  computeIngredientUsage,
  calculateIngredientReconciliation,
  mergeIngredientCounts,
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

describe('mergeIngredientCounts', () => {
  it('menggabung duplikat tetapi mempertahankan qty 0', () => {
    expect(
      mergeIngredientCounts([
        { ingredientId: 'ayam', qty: 2 },
        { ingredientId: 'ayam', qty: 3 },
        { ingredientId: 'cup', qty: 0 },
      ])
    ).toEqual([
      { ingredientId: 'ayam', qty: 5 },
      { ingredientId: 'cup', qty: 0 },
    ]);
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
      { ingredientId: 'ayam', opening: 30, used: 20, expected: 10, actual: 5, difference: -5, counted: true },
    ]);
  });

  it('memperlakukan bahan yang tidak diisi sebagai 0', () => {
    const rows = calculateIngredientReconciliation({
      opening: [],
      used: [{ ingredientId: 'cup', qty: 4 }],
      actual: [],
    });
    expect(rows).toEqual([
      { ingredientId: 'cup', opening: 0, used: 4, expected: -4, actual: 0, difference: 4, counted: false },
    ]);
  });
});

describe('closingCountsFromInput', () => {
  it('mempertahankan isian "0" sebagai qty 0 (sudah dihitung, memang habis)', () => {
    expect(closingCountsFromInput([['ayam', '0']], ['ayam'])).toEqual([
      { ingredientId: 'ayam', qty: 0 },
    ]);
  });

  it('membuang isian kosong (tidak dihitung)', () => {
    expect(
      closingCountsFromInput(
        [
          ['ayam', ''],
          ['cup', '4'],
        ],
        ['ayam', 'cup']
      )
    ).toEqual([{ ingredientId: 'cup', qty: 4 }]);
  });

  it('membuang bahan di luar daftar rekonsiliasi walaupun terisi', () => {
    expect(
      closingCountsFromInput(
        [
          ['ayam', '3'],
          ['bahan-lain', '7'],
        ],
        ['ayam']
      )
    ).toEqual([{ ingredientId: 'ayam', qty: 3 }]);
  });
});

describe('calculateIngredientReconciliation — hitungan fisik 0', () => {
  it('menandai bahan yang dihitung 0 sebagai counted dan selisihnya minus', () => {
    const rows = calculateIngredientReconciliation({
      opening: [{ ingredientId: 'ayam', qty: 10 }],
      used: [{ ingredientId: 'ayam', qty: 4 }],
      actual: [{ ingredientId: 'ayam', qty: 0 }],
    });
    expect(rows).toEqual([
      {
        ingredientId: 'ayam',
        opening: 10,
        used: 4,
        expected: 6,
        actual: 0,
        difference: -6,
        counted: true,
      },
    ]);
  });
});
