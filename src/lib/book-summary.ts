// src/lib/book-summary.ts
// Rekap satu buku harian yang dihitung dari data yang SUDAH dimuat.
//
// Alasan keberadaan modul ini: layar kasir/owner butuh tiga hal sekaligus —
// daftar nota, rekap penjualan per menu, dan rekap pemakaian bahan. Ketiganya
// bersumber dari nota yang sama, jadi cukup diambil SEKALI dari Firestore lalu
// diolah di sini. Sebelumnya tiap rekap memanggil Firestore sendiri sehingga
// daftar nota terunduh 3x dan daftar shift 2x (≈60% pembacaan terbuang).
//
// Modul ini murni: tanpa Firestore, tanpa jaringan, mudah diuji unit.
import {
  calculateIngredientReconciliation,
  usageFromPaidTransactions,
} from '@/domain/ingredient-math';
import type { IngredientQty, IngredientReconRow } from '@/domain/ingredient-math';
import type { DailyBookRecord, TransactionRecord } from './client-ledger';

export interface MenuSalesRow {
  menuItemId: string;
  itemName: string;
  categoryName: string;
  quantitySold: number;
  totalRevenue: number;
}

export interface BookIngredientReconciliation {
  rows: IngredientReconRow[];
  opening: IngredientQty[];
  used: IngredientQty[];
  actual: IngredientQty[];
}

/**
 * Rekap penjualan per menu untuk satu buku harian.
 * Hanya nota `paid` yang dihitung; nota batal tidak boleh menambah omzet.
 * Diurutkan dari omzet terbesar (menu terlaris di atas).
 */
export function menuSalesReportFromTransactions(
  transactions: TransactionRecord[]
): MenuSalesRow[] {
  const map = new Map<string, MenuSalesRow>();
  for (const tx of transactions) {
    if (tx.status !== 'paid') continue;
    for (const item of tx.items) {
      const existing = map.get(item.menuItemId);
      if (existing) {
        existing.quantitySold += item.quantity;
        existing.totalRevenue += item.lineTotal;
      } else {
        map.set(item.menuItemId, {
          menuItemId: item.menuItemId,
          itemName: item.itemNameSnapshot,
          categoryName: item.categoryNameSnapshot,
          quantitySold: item.quantity,
          totalRevenue: item.lineTotal,
        });
      }
    }
  }
  return Array.from(map.values()).sort((a, b) => b.totalRevenue - a.totalRevenue);
}

/**
 * Rekap bahan baku satu buku harian: stok awal dari buku, pemakaian dari nota
 * lunas, lalu dibandingkan dengan hitungan fisik kasir (bila sudah diisi).
 */
export function ingredientReconciliationFromBook(
  book: DailyBookRecord,
  transactions: TransactionRecord[]
): BookIngredientReconciliation {
  const opening = book.openingIngredients ?? [];
  const actual = book.actualClosingIngredients ?? [];
  const used = usageFromPaidTransactions(transactions);
  const rows = calculateIngredientReconciliation({ opening, used, actual });
  return { rows, opening, used, actual };
}
