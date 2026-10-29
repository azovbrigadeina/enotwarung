// Tes rekap satu buku harian dari data yang SUDAH dimuat.
//
// Alasan: layar kasir/owner butuh daftar nota, rekap menu, dan rekap bahan
// sekaligus. Sebelumnya ketiganya memanggil Firestore sendiri-sendiri
// (daftar nota diambil 3x, daftar shift 2x) sehingga ±60% pembacaan terbuang.
// Fungsi di sini murni: menerima nota yang sudah ada, tanpa jaringan.
import { describe, expect, it } from 'vitest';
import {
  ingredientReconciliationFromBook,
  menuSalesReportFromTransactions,
} from '../../src/lib/book-summary';
import type {
  DailyBookRecord,
  TransactionItemRecord,
  TransactionRecord,
} from '../../src/lib/client-ledger';

function item(overrides: Partial<TransactionItemRecord> = {}): TransactionItemRecord {
  return {
    id: 'item-1',
    transactionId: 'tx-1',
    menuItemId: 'menu-soto',
    categoryNameSnapshot: 'Makanan',
    itemNameSnapshot: 'Soto Ayam',
    unitPriceSnapshot: 15000,
    quantity: 2,
    lineTotal: 30000,
    ...overrides,
  };
}

function tx(overrides: Partial<TransactionRecord> = {}): TransactionRecord {
  return {
    id: 'tx-1',
    dailyBookId: 'book-1',
    invoiceNumber: 'INV-20261029-0001',
    createdByUserId: 'u-kasir',
    createdByName: 'Sari',
    status: 'paid',
    paymentMethod: 'cash',
    totalAmount: 30000,
    paidAmount: 30000,
    changeAmount: 0,
    notes: null,
    createdAtMs: 1_800_000_000_000,
    cancelledAtMs: null,
    cancelledByUserId: null,
    cancelReason: null,
    items: [],
    ingredientUsage: [],
    ...overrides,
  };
}

function book(overrides: Partial<DailyBookRecord> = {}): DailyBookRecord {
  return {
    id: 'book-1',
    bookDate: '2026-10-29',
    shiftLabel: 'Shift 1',
    cashierUserId: 'u-kasir',
    cashierName: 'Sari',
    status: 'open',
    openedByUserId: 'u-owner',
    openedAtMs: 1_800_000_000_000,
    openingCashAmount: 200000,
    closedByUserId: null,
    closedAtMs: null,
    submittedByUserId: null,
    submittedAtMs: null,
    rejectionReason: null,
    expectedCashAmount: 0,
    actualCashCounted: null,
    cashDifference: null,
    expectedQrisAmount: 0,
    actualQrisCounted: null,
    qrisDifference: null,
    totalSalesAmount: 0,
    totalExpenseAmount: 0,
    netIncomeAmount: 0,
    closingNotes: null,
    openingIngredients: [],
    actualClosingIngredients: [],
    ...overrides,
  };
}

describe('menuSalesReportFromTransactions', () => {
  it('menjumlahkan porsi & omzet menu yang sama dari beberapa nota', () => {
    const report = menuSalesReportFromTransactions([
      tx({ id: 'tx-1', items: [item({ quantity: 2, lineTotal: 30000 })] }),
      tx({
        id: 'tx-2',
        items: [item({ id: 'item-2', transactionId: 'tx-2', quantity: 3, lineTotal: 45000 })],
      }),
    ]);

    expect(report).toHaveLength(1);
    expect(report[0].menuItemId).toBe('menu-soto');
    expect(report[0].quantitySold).toBe(5);
    expect(report[0].totalRevenue).toBe(75000);
  });

  it('mengabaikan nota yang dibatalkan', () => {
    const report = menuSalesReportFromTransactions([
      tx({ id: 'tx-1', items: [item()] }),
      tx({
        id: 'tx-2',
        status: 'cancelled',
        items: [item({ id: 'item-2', transactionId: 'tx-2', quantity: 99, lineTotal: 999000 })],
      }),
    ]);

    expect(report).toHaveLength(1);
    expect(report[0].quantitySold).toBe(2);
    expect(report[0].totalRevenue).toBe(30000);
  });

  it('mengurutkan dari omzet terbesar', () => {
    const report = menuSalesReportFromTransactions([
      tx({
        id: 'tx-1',
        items: [
          item({ id: 'a', menuItemId: 'menu-murah', itemNameSnapshot: 'Es Teh', quantity: 1, lineTotal: 5000 }),
          item({ id: 'b', menuItemId: 'menu-mahal', itemNameSnapshot: 'Ayam Bakar', quantity: 1, lineTotal: 25000 }),
        ],
      }),
    ]);

    expect(report.map((row) => row.menuItemId)).toEqual(['menu-mahal', 'menu-murah']);
  });

  it('mengembalikan daftar kosong saat belum ada nota', () => {
    expect(menuSalesReportFromTransactions([])).toEqual([]);
  });
});

describe('ingredientReconciliationFromBook', () => {
  it('memakai stok awal dari buku dan pemakaian dari nota lunas', () => {
    const result = ingredientReconciliationFromBook(
      book({
        openingIngredients: [{ ingredientId: 'ayam', qty: 10 }],
        actualClosingIngredients: [{ ingredientId: 'ayam', qty: 6 }],
      }),
      [tx({ ingredientUsage: [{ ingredientId: 'ayam', qty: 3 }] })]
    );

    const ayam = result.rows.find((row) => row.ingredientId === 'ayam');
    expect(ayam).toBeDefined();
    expect(ayam?.opening).toBe(10);
    expect(ayam?.used).toBe(3);
    expect(ayam?.expected).toBe(7);
    expect(ayam?.actual).toBe(6);
    expect(ayam?.difference).toBe(-1);
    expect(ayam?.counted).toBe(true);
  });

  it('mengabaikan pemakaian dari nota yang dibatalkan', () => {
    const result = ingredientReconciliationFromBook(
      book({ openingIngredients: [{ ingredientId: 'ayam', qty: 10 }] }),
      [
        tx({ id: 'tx-1', ingredientUsage: [{ ingredientId: 'ayam', qty: 3 }] }),
        tx({
          id: 'tx-2',
          status: 'cancelled',
          ingredientUsage: [{ ingredientId: 'ayam', qty: 5 }],
        }),
      ]
    );

    expect(result.used).toEqual([{ ingredientId: 'ayam', qty: 3 }]);
    expect(result.rows[0].expected).toBe(7);
  });

  it('menangani buku tanpa stok awal dan tanpa hitungan fisik', () => {
    const result = ingredientReconciliationFromBook(
      book({ openingIngredients: [], actualClosingIngredients: [] }),
      [tx({ ingredientUsage: [{ ingredientId: 'telur', qty: 4 }] })]
    );

    const telur = result.rows.find((row) => row.ingredientId === 'telur');
    expect(telur?.opening).toBe(0);
    expect(telur?.used).toBe(4);
    expect(telur?.expected).toBe(-4);
    expect(telur?.actual).toBe(0);
    expect(telur?.counted).toBe(false);
  });

  it('meneruskan stok awal & hitungan fisik apa adanya untuk ditampilkan', () => {
    const opening = [{ ingredientId: 'ayam', qty: 10 }];
    const actual = [{ ingredientId: 'ayam', qty: 6 }];

    const result = ingredientReconciliationFromBook(
      book({ openingIngredients: opening, actualClosingIngredients: actual }),
      []
    );

    expect(result.opening).toEqual(opening);
    expect(result.actual).toEqual(actual);
  });
});
