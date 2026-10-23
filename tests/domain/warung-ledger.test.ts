// tests/domain/warung-ledger.test.ts
import { describe, expect, it } from 'vitest';
import { CatalogService } from '@/domain/catalog/catalog-service';
import { WarungLedgerService } from '@/domain/warung-ledger-service';
import { SessionPayload } from '@/domain/auth/crypto';
import { InMemoryRepository } from '../helpers/in-memory-repo';

const owner: SessionPayload = { userId: 'u-owner', name: 'Pak Owner', role: 'owner' };
const cashier: SessionPayload = { userId: 'u-cashier', name: 'Mbak Kasir', role: 'cashier' };

async function setupWarung() {
  const repo = new InMemoryRepository();
  const catalog = new CatalogService(repo);
  const catMakanan = await catalog.createCategory(owner, { name: 'Soto & Makanan', sortOrder: 1 });
  const catMinuman = await catalog.createCategory(owner, { name: 'Minuman', sortOrder: 2 });

  const soto = await catalog.createMenuItem(owner, {
    categoryId: catMakanan.id,
    name: 'Soto Ayam',
    imageUrl: '/images/soto.jpg',
    salePrice: 15000,
  });
  const esTeh = await catalog.createMenuItem(owner, {
    categoryId: catMinuman.id,
    name: 'Es Teh',
    imageUrl: '/images/esteh.jpg',
    salePrice: 4000,
  });

  const ledger = new WarungLedgerService(repo);
  return { repo, catalog, ledger, soto, esTeh };
}

describe('WarungLedgerService (POS + CashMovement + Tutup Buku + Rekap Menu)', () => {
  it('runs full daily warung cycle: open book -> sales (Cash & QRIS) -> expense -> cancel -> close book & audit', async () => {
    const { repo, catalog, ledger, soto, esTeh } = await setupWarung();

    // 1. Kasir buka buku harian dengan uang kembalian awal Rp100.000
    const book = await ledger.openDailyBook(cashier, {
      bookDate: '2026-10-23',
      openingCashAmount: 100000,
    });
    expect(book.status).toBe('open');
    expect((await ledger.getActiveOpenBook())?.id).toBe(book.id);

    // 2. Transaksi 1 (Cash): 2 Soto (30.000) + 2 Es Teh (8.000) = 38.000, bayar 50.000, kembali 12.000
    const trx1 = await ledger.recordTransaction(cashier, {
      bookId: book.id,
      paymentMethod: 'cash',
      paidAmount: 50000,
      items: [
        { menuItemId: soto.id, quantity: 2 },
        { menuItemId: esTeh.id, quantity: 2 },
      ],
    });
    expect(trx1.totalAmount).toBe(38000);
    expect(trx1.changeAmount).toBe(12000);
    expect(trx1.invoiceNumber).toBe('INV-20261023-0001');

    // 3. Transaksi 2 (QRIS): 3 Soto (45.000) + 1 Es Teh (4.000) = 49.000
    const trx2 = await ledger.recordTransaction(cashier, {
      bookId: book.id,
      paymentMethod: 'qris',
      paidAmount: 49000,
      items: [
        { menuItemId: soto.id, quantity: 3 },
        { menuItemId: esTeh.id, quantity: 1 },
      ],
    });
    expect(trx2.totalAmount).toBe(49000);

    // 4. Transaksi 3 (Salah input -> dibatalkan oleh Owner): 1 Soto (15.000)
    const trx3 = await ledger.recordTransaction(cashier, {
      bookId: book.id,
      paymentMethod: 'cash',
      paidAmount: 15000,
      items: [{ menuItemId: soto.id, quantity: 1 }],
    });

    await expect(
      ledger.cancelTransaction(cashier, {
        transactionId: trx3.id,
        cancelReason: 'Salah pencet',
      })
    ).rejects.toThrow('Hanya Owner yang dapat membatalkan transaksi.');

    await ledger.cancelTransaction(owner, {
      transactionId: trx3.id,
      cancelReason: 'Pelanggan batal pesan tambahan',
    });

    // 5. Ubah harga Soto di siang hari jadi 18.000 -> pastikan histori trx1 & trx2 tetap 15.000!
    await catalog.updateMenuItem(owner, soto.id, { salePrice: 18000 });

    // 6. Catat Kas Keluar (Belanja Bahan & Es Batu dari Laci Tunai: Rp25.000)
    await ledger.recordCashMovement(cashier, {
      bookId: book.id,
      type: 'cash_out',
      source: 'cash_drawer',
      category: 'belanja_bahan',
      amount: 25000,
      notes: 'Beli daun bawang, jeruk nipis & es batu',
    });

    // 7. Cek Rekap Penjualan per Menu (Hanya trx1 & trx2 yang paid):
    // Soto: 2 + 3 = 5 porsi (Rp75.000), Es Teh: 2 + 1 = 3 gelas (Rp12.000)
    const menuReport = await ledger.getMenuSalesReport(book.id);
    expect(menuReport).toEqual([
      {
        menuItemId: soto.id,
        itemName: 'Soto Ayam',
        categoryName: 'Soto & Makanan',
        quantitySold: 5,
        totalRevenue: 75000,
      },
      {
        menuItemId: esTeh.id,
        itemName: 'Es Teh',
        categoryName: 'Minuman',
        quantitySold: 3,
        totalRevenue: 12000,
      },
    ]);

    // 8. Tutup Buku Harian:
    // Expected Cash = 100.000 (modal) + 38.000 (trx1) - 25.000 (belanja) = 113.000
    // Expected QRIS = 49.000 (trx2)
    // Jika ada selisih (misal uang fisik di laci cuma 112.000, kurang 1.000), wajib isi closingNotes!
    await expect(
      ledger.closeDailyBook(cashier, {
        bookId: book.id,
        actualCashCounted: 112000,
        actualQrisCounted: 49000,
      })
    ).rejects.toThrow('Wajib mengisi catatan penjelasan karena terdapat selisih uang.');

    const closedBook = await ledger.closeDailyBook(cashier, {
      bookId: book.id,
      actualCashCounted: 112000,
      actualQrisCounted: 49000,
      closingNotes: 'Kurang Rp1.000 kembalian receh',
    });

    expect(closedBook.status).toBe('closed');
    expect(closedBook.expectedCashAmount).toBe(113000);
    expect(closedBook.cashDifference).toBe(-1000);
    expect(closedBook.expectedQrisAmount).toBe(49000);
    expect(closedBook.qrisDifference).toBe(0);
    expect(closedBook.totalSalesAmount).toBe(87000);
    expect(closedBook.totalExpenseAmount).toBe(25000);
    expect(closedBook.netIncomeAmount).toBe(62000);
    expect(await ledger.getActiveOpenBook()).toBeUndefined();
    expect(await ledger.listAllBooks()).toHaveLength(1);

    // 9. Pastikan buku yang sudah closed menolak transaksi baru
    await expect(
      ledger.recordTransaction(cashier, {
        bookId: book.id,
        paymentMethod: 'cash',
        paidAmount: 20000,
        items: [{ menuItemId: soto.id, quantity: 1 }],
      })
    ).rejects.toThrow('Buku hari ini sudah ditutup. Hubungi Owner jika perlu membuka kembali buku.');

    // 10. Semua aksi tercatat di audit log
    const actions = (await ledger.getAuditLogs()).map((l) => l.action);
    expect(actions).toContain('OPEN_BOOK');
    expect(actions).toContain('CREATE_TRANSACTION');
    expect(actions).toContain('CANCEL_TRANSACTION');
    expect(actions).toContain('CREATE_CASH_MOVEMENT');
    expect(actions).toContain('CLOSE_BOOK');
    expect(repo.invoiceCounters.get(book.id)).toBe(3);
  });

  it('excludes inter-source cash transfers from expense so net income stays correct', async () => {
    const { ledger, soto } = await setupWarung();
    const book = await ledger.openDailyBook(cashier, {
      bookDate: '2026-10-23',
      openingCashAmount: 0,
    });

    // Penjualan tunai 100.000
    await ledger.recordTransaction(cashier, {
      bookId: book.id,
      paymentMethod: 'cash',
      paidAmount: 100000,
      items: [{ menuItemId: soto.id, quantity: 4 }], // 4 x 25.000? no: 4 x 15.000 = 60.000
    });
    // Fix: 4 soto = 60.000
    // Setor tunai ke rekening: cash_out drawer 40.000 + cash_in qris_bank 40.000 (transfer, bukan beban)
    // Use 20.000 to keep totals simple: cash after sale = 60.000
    await ledger.recordCashMovement(cashier, {
      bookId: book.id,
      type: 'cash_out',
      source: 'cash_drawer',
      category: 'lainnya',
      amount: 20000,
      notes: 'Transfer ke rekening',
    });
    await ledger.recordCashMovement(cashier, {
      bookId: book.id,
      type: 'cash_in',
      source: 'qris_bank',
      category: 'lainnya',
      amount: 20000,
      notes: 'Diterima di rekening',
    });

    const updated = await ledger.getBookById(book.id);
    // Transfer 20.000 keluar + 20.000 masuk bukan expense -> laba tetap 60.000
    expect(updated!.totalExpenseAmount).toBe(0);
    expect(updated!.netIncomeAmount).toBe(60000);
    expect(updated!.expectedCashAmount).toBe(60000 - 20000);
    expect(updated!.expectedQrisAmount).toBe(20000);
  });

  it('rejects non-integer or NaN paidAmount (finance guard)', async () => {
    const { ledger, soto } = await setupWarung();
    const book = await ledger.openDailyBook(cashier, {
      bookDate: '2026-10-25',
      openingCashAmount: 0,
    });

    await expect(
      ledger.recordTransaction(cashier, {
        bookId: book.id,
        paymentMethod: 'cash',
        paidAmount: Number('abc'),
        items: [{ menuItemId: soto.id, quantity: 1 }],
      })
    ).rejects.toThrow('Uang diterima tidak valid.');

    await expect(
      ledger.recordTransaction(cashier, {
        bookId: book.id,
        paymentMethod: 'cash',
        paidAmount: 15.5,
        items: [{ menuItemId: soto.id, quantity: 1 }],
      })
    ).rejects.toThrow('Uang diterima tidak valid.');
  });

  it('supports reopening a closed book only by owner and records audit trail', async () => {
    const { ledger } = await setupWarung();
    const book = await ledger.openDailyBook(cashier, {
      bookDate: '2026-10-24',
      openingCashAmount: 50000,
    });
    await ledger.closeDailyBook(cashier, {
      bookId: book.id,
      actualCashCounted: 50000,
      actualQrisCounted: 0,
    });

    await expect(
      ledger.reopenDailyBook(cashier, { bookId: book.id, reason: 'Kelupaan catat' })
    ).rejects.toThrow('Hanya Owner yang dapat membuka kembali buku yang sudah ditutup.');

    const reopened = await ledger.reopenDailyBook(owner, {
      bookId: book.id,
      reason: 'Koreksi nota sore',
    });
    expect(reopened.status).toBe('open');
    expect((await ledger.getActiveOpenBook())?.id).toBe(book.id);
    expect((await ledger.getAuditLogs()).map((l) => l.action)).toContain('REOPEN_BOOK');
  });
});
