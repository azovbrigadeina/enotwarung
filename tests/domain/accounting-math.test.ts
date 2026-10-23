import { describe, expect, it } from 'vitest';
import {
  calculateCartTotals,
  calculatePaymentChange,
  calculateDailyBookReconciliation,
  formatInvoiceNumber,
} from '@/domain/accounting-math';

describe('accounting-math', () => {
  it('calculates cart line totals and grand total in whole Rupiah', () => {
    const result = calculateCartTotals([
      { unitPrice: 15000, quantity: 2 }, // 2 Soto Ayam
      { unitPrice: 4000, quantity: 3 },  // 3 Es Teh
    ]);
    expect(result.lineTotals).toEqual([30000, 12000]);
    expect(result.totalAmount).toBe(42000);
  });

  it('rejects cart items with quantity <= 0 or negative price', () => {
    expect(() => calculateCartTotals([{ unitPrice: 15000, quantity: 0 }])).toThrow(
      'Jumlah item harus lebih dari 0.'
    );
  });

  it('calculates cash change and rejects insufficient cash', () => {
    expect(calculatePaymentChange(42000, 50000, 'cash')).toEqual({
      paidAmount: 50000,
      changeAmount: 8000,
    });
    expect(() => calculatePaymentChange(42000, 40000, 'cash')).toThrow(
      'Uang diterima kurang dari Total Bayar.'
    );
  });

  it('normalizes QRIS payment so paidAmount equals totalAmount and change is 0', () => {
    expect(calculatePaymentChange(42000, 0, 'qris')).toEqual({
      paidAmount: 42000,
      changeAmount: 0,
    });
  });

  it('calculates DailyBook End-of-Day reconciliation and net income accurately', () => {
    const recon = calculateDailyBookReconciliation({
      openingCashAmount: 100000,
      paidCashSalesTotal: 650000,
      paidQrisSalesTotal: 250000,
      cashDrawerInTotal: 50000,
      cashDrawerOutTotal: 200000,
      qrisInTotal: 0,
      qrisOutTotal: 20000,
      totalExpenseOut: 220000, // belanja_bahan + operasional + lainnya across drawer & qris
      actualCashCounted: 595000,
      actualQrisCounted: 230000,
    });

    // Expected Cash = 100,000 + 650,000 + 50,000 - 200,000 = 600,000
    expect(recon.expectedCashAmount).toBe(600000);
    // Cash Difference = 595,000 - 600,000 = -5,000 (Kurang 5.000)
    expect(recon.cashDifference).toBe(-5000);
    // Expected QRIS = 250,000 + 0 - 20,000 = 230,000
    expect(recon.expectedQrisAmount).toBe(230000);
    expect(recon.qrisDifference).toBe(0);
    // Total Sales = 650,000 + 250,000 = 900,000
    expect(recon.totalSalesAmount).toBe(900000);
    expect(recon.totalExpenseAmount).toBe(220000);
    // Net Income = 900,000 - 220,000 = 680,000
    expect(recon.netIncomeAmount).toBe(680000);
    expect(recon.hasDiscrepancy).toBe(true);
  });

  it('formats invoice number deterministically per date and sequence', () => {
    expect(formatInvoiceNumber('2026-10-23', 1)).toBe('INV-20261023-0001');
    expect(formatInvoiceNumber('2026-10-23', 42)).toBe('INV-20261023-0042');
  });
});
