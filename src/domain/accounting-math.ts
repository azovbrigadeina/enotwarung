export interface CartCalcItem {
  unitPrice: number;
  quantity: number;
}

export type CashMovementType = 'cash_in' | 'cash_out';
export type CashMovementSource = 'cash_drawer' | 'qris_bank';
export type CashMovementCategory =
  | 'belanja_bahan'
  | 'operasional'
  | 'modal_tambahan'
  | 'lainnya';

/** Kategori beban (pengeluaran riil yang mengurangi laba). */
export const EXPENSE_CATEGORIES: CashMovementCategory[] = [
  'belanja_bahan',
  'operasional',
  'lainnya',
];

/**
 * Beban (mengurangi laba) = kas keluar kategori belanja_bahan, operasional,
 * atau lainnya. Transfer antar kas / tarik modal WAJIB memakai kategori
 * `modal_tambahan` agar tidak terhitung sebagai beban.
 *
 * Validasi kategori kas sesuai arah mutasi.
 * - cash_in hanya untuk setoran modal (`modal_tambahan`). Kas tidak bisa
 *   "masuk" sebagai belanja/operasional — itu pasti salah input.
 * - cash_out boleh beban (`belanja_bahan`, `operasional`, `lainnya`) maupun
 *   `modal_tambahan` yang berarti tarik modal / setor ke bank (bukan beban).
 */
export function assertCashCategory(
  type: CashMovementType,
  category: CashMovementCategory
): void {
  if (type === 'cash_in' && category !== 'modal_tambahan') {
    throw new Error(
      'Kas Masuk hanya boleh kategori "Tambah Modal" (setoran modal ke kas).'
    );
  }
}

/** True bila mutasi kas keluar dihitung sebagai beban (mengurangi laba). */
export function isExpenseMovement(movement: {
  type: CashMovementType;
  category: CashMovementCategory;
}): boolean {
  return (
    movement.type === 'cash_out' && EXPENSE_CATEGORIES.includes(movement.category)
  );
}

export interface ReconciliationInput {
  openingCashAmount: number;
  paidCashSalesTotal: number;
  paidQrisSalesTotal: number;
  cashDrawerInTotal: number;
  cashDrawerOutTotal: number;
  qrisInTotal: number;
  qrisOutTotal: number;
  totalExpenseOut: number;
  actualCashCounted: number;
  actualQrisCounted: number;
}

export interface ReconciliationResult {
  expectedCashAmount: number;
  cashDifference: number;
  expectedQrisAmount: number;
  qrisDifference: number;
  totalSalesAmount: number;
  totalExpenseAmount: number;
  netIncomeAmount: number;
  hasDiscrepancy: boolean;
}

export function calculateCartTotals(items: CartCalcItem[]): {
  lineTotals: number[];
  totalAmount: number;
} {
  if (items.length === 0) {
    throw new Error('Belum ada item. Pilih menu untuk mulai transaksi.');
  }

  const lineTotals = items.map((item) => {
    if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
      throw new Error('Jumlah item harus lebih dari 0.');
    }
    if (!Number.isInteger(item.unitPrice) || item.unitPrice < 0) {
      throw new Error('Harga jual tidak valid.');
    }
    return item.unitPrice * item.quantity;
  });

  const totalAmount = lineTotals.reduce((acc, curr) => acc + curr, 0);
  return { lineTotals, totalAmount };
}

export function calculatePaymentChange(
  totalAmount: number,
  paidAmount: number,
  method: 'cash' | 'qris'
): { paidAmount: number; changeAmount: number } {
  if (method === 'qris') {
    return { paidAmount: totalAmount, changeAmount: 0 };
  }

  if (paidAmount < totalAmount) {
    throw new Error('Uang diterima kurang dari Total Bayar.');
  }

  return {
    paidAmount,
    changeAmount: paidAmount - totalAmount,
  };
}

export function calculateDailyBookReconciliation(
  input: ReconciliationInput
): ReconciliationResult {
  const expectedCashAmount =
    input.openingCashAmount +
    input.paidCashSalesTotal +
    input.cashDrawerInTotal -
    input.cashDrawerOutTotal;

  const cashDifference = input.actualCashCounted - expectedCashAmount;

  const expectedQrisAmount =
    input.paidQrisSalesTotal + input.qrisInTotal - input.qrisOutTotal;

  const qrisDifference = input.actualQrisCounted - expectedQrisAmount;

  const totalSalesAmount = input.paidCashSalesTotal + input.paidQrisSalesTotal;
  const totalExpenseAmount = input.totalExpenseOut;
  const netIncomeAmount = totalSalesAmount - input.totalExpenseOut;

  return {
    expectedCashAmount,
    cashDifference,
    expectedQrisAmount,
    qrisDifference,
    totalSalesAmount,
    totalExpenseAmount,
    netIncomeAmount,
    hasDiscrepancy: cashDifference !== 0 || qrisDifference !== 0,
  };
}

export function formatInvoiceNumber(bookDate: string, sequenceNumber: number): string {
  const compactDate = bookDate.replace(/-/g, '');
  const seq = String(sequenceNumber).padStart(4, '0');
  return `INV-${compactDate}-${seq}`;
}
