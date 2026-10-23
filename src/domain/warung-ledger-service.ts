// src/domain/warung-ledger-service.ts
import crypto from 'crypto';
import {
  calculateCartTotals,
  calculateDailyBookReconciliation,
  calculatePaymentChange,
  formatInvoiceNumber,
} from './accounting-math';
import { SessionPayload } from './auth/crypto';
import { AuditLogEntry } from './catalog/catalog-service';
import { WarungRepository } from '@/server/repository-types';
import { getDb } from '@/server/firebase';

export interface DailyBookRecord {
  id: string;
  bookDate: string;
  status: 'open' | 'closed';
  openedByUserId: string;
  openedAt: Date;
  openingCashAmount: number;
  closedByUserId: string | null;
  closedAt: Date | null;
  expectedCashAmount: number;
  actualCashCounted: number | null;
  cashDifference: number | null;
  expectedQrisAmount: number;
  actualQrisCounted: number | null;
  qrisDifference: number | null;
  totalSalesAmount: number;
  totalExpenseAmount: number;
  netIncomeAmount: number;
  closingNotes: string | null;
}

export interface TransactionItemRecord {
  id: string;
  transactionId: string;
  menuItemId: string;
  categoryNameSnapshot: string;
  itemNameSnapshot: string;
  unitPriceSnapshot: number;
  quantity: number;
  lineTotal: number;
}

export interface TransactionRecord {
  id: string;
  dailyBookId: string;
  invoiceNumber: string;
  createdByUserId: string;
  status: 'paid' | 'cancelled';
  paymentMethod: 'cash' | 'qris';
  totalAmount: number;
  paidAmount: number;
  changeAmount: number;
  notes: string | null;
  createdAt: Date;
  cancelledAt: Date | null;
  cancelledByUserId: string | null;
  cancelReason: string | null;
  items: TransactionItemRecord[];
}

export interface CashMovementRecord {
  id: string;
  dailyBookId: string;
  type: 'cash_in' | 'cash_out';
  source: 'cash_drawer' | 'qris_bank';
  category: 'belanja_bahan' | 'operasional' | 'modal_tambahan' | 'lainnya';
  amount: number;
  notes: string;
  createdByUserId: string;
  createdAt: Date;
}

export interface MenuSalesSummaryRow {
  menuItemId: string;
  itemName: string;
  categoryName: string;
  quantitySold: number;
  totalRevenue: number;
}

function assertNonNegativeInteger(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${label} tidak valid.`);
  }
}

export class WarungLedgerService {
  constructor(private readonly repo: WarungRepository) {}

  async openDailyBook(
    actor: SessionPayload,
    input: { bookDate: string; openingCashAmount: number }
  ): Promise<DailyBookRecord> {
    assertNonNegativeInteger(input.openingCashAmount, 'Modal uang kembalian awal');
    if (input.openingCashAmount < 0) {
      throw new Error('Modal uang kembalian awal tidak boleh negatif.');
    }

    const existingOpen = await this.repo.findOpenDailyBook();
    if (existingOpen) {
      throw new Error('Masih ada buku harian yang berstatus aktif (open).');
    }
    const existingDate = await this.repo.findDailyBookByDate(input.bookDate);
    if (existingDate) {
      throw new Error(`Buku untuk tanggal ${input.bookDate} sudah dibuat.`);
    }

    const book: DailyBookRecord = {
      id: crypto.randomUUID(),
      bookDate: input.bookDate,
      status: 'open',
      openedByUserId: actor.userId,
      openedAt: new Date(),
      openingCashAmount: input.openingCashAmount,
      closedByUserId: null,
      closedAt: null,
      expectedCashAmount: input.openingCashAmount,
      actualCashCounted: null,
      cashDifference: null,
      expectedQrisAmount: 0,
      actualQrisCounted: null,
      qrisDifference: null,
      totalSalesAmount: 0,
      totalExpenseAmount: 0,
      netIncomeAmount: 0,
      closingNotes: null,
    };

    await this.repo.saveDailyBook(book);
    await this.repo.saveAuditLog({
      id: crypto.randomUUID(),
      actorUserId: actor.userId,
      action: 'OPEN_BOOK',
      entityType: 'DailyBook',
      entityId: book.id,
      beforeData: null,
      afterData: JSON.stringify({
        bookDate: book.bookDate,
        openingCashAmount: book.openingCashAmount,
      }),
      createdAt: new Date(),
    });
    return book;
  }

  private async getOpenBookOrThrow(bookId: string): Promise<DailyBookRecord> {
    const book = await this.repo.findDailyBookById(bookId);
    if (!book) {
      throw new Error('Buku harian tidak ditemukan.');
    }
    if (book.status === 'closed') {
      throw new Error(
        'Buku hari ini sudah ditutup. Hubungi Owner jika perlu membuka kembali buku.'
      );
    }
    return book;
  }

  async recordTransaction(
    actor: SessionPayload,
    input: {
      bookId: string;
      paymentMethod: 'cash' | 'qris';
      paidAmount: number;
      items: Array<{ menuItemId: string; quantity: number }>;
      notes?: string;
    }
  ): Promise<TransactionRecord> {
    assertNonNegativeInteger(input.paidAmount, 'Uang diterima');
    if (input.items.length === 0) {
      throw new Error('Belum ada item. Pilih menu untuk mulai transaksi.');
    }

    const resolvedSnapshots: Array<{
      menuItemId: string;
      itemNameSnapshot: string;
      categoryNameSnapshot: string;
      unitPriceSnapshot: number;
      quantity: number;
    }> = [];
    for (const entry of input.items) {
      const { item, categoryName } = await this.getMenuItemSnapshot(entry.menuItemId);
      if (!item.isActive) {
        throw new Error(`Menu ${item.name} sedang tidak aktif.`);
      }
      resolvedSnapshots.push({
        menuItemId: item.id,
        itemNameSnapshot: item.name,
        categoryNameSnapshot: categoryName,
        unitPriceSnapshot: item.salePrice,
        quantity: entry.quantity,
      });
    }

    const { lineTotals, totalAmount } = calculateCartTotals(
      resolvedSnapshots.map((s) => ({
        unitPrice: s.unitPriceSnapshot,
        quantity: s.quantity,
      }))
    );

    const payment = calculatePaymentChange(
      totalAmount,
      input.paidAmount,
      input.paymentMethod
    );

    const txId = crypto.randomUUID();
    const createdAt = new Date();

    // Atomic: invoice sequence + book re-check + transaction + items in one Firestore transaction
    const trx = await getDb().runTransaction(async (ftx) => {
      const book = await this.repo.findDailyBookById(input.bookId);
      if (!book) {
        throw new Error('Buku harian tidak ditemukan.');
      }
      if (book.status === 'closed') {
        throw new Error(
          'Buku hari ini sudah ditutup. Hubungi Owner jika perlu membuka kembali buku.'
        );
      }

      const seq = await this.repo.nextInvoiceSequence(ftx, book.id);
      const invoiceNumber = formatInvoiceNumber(book.bookDate, seq);

      const items: TransactionItemRecord[] = resolvedSnapshots.map((snap, idx) => ({
        id: crypto.randomUUID(),
        transactionId: txId,
        menuItemId: snap.menuItemId,
        categoryNameSnapshot: snap.categoryNameSnapshot,
        itemNameSnapshot: snap.itemNameSnapshot,
        unitPriceSnapshot: snap.unitPriceSnapshot,
        quantity: snap.quantity,
        lineTotal: lineTotals[idx],
      }));

      const record: TransactionRecord = {
        id: txId,
        dailyBookId: book.id,
        invoiceNumber,
        createdByUserId: actor.userId,
        status: 'paid',
        paymentMethod: input.paymentMethod,
        totalAmount,
        paidAmount: payment.paidAmount,
        changeAmount: payment.changeAmount,
        notes: input.notes ?? null,
        createdAt,
        cancelledAt: null,
        cancelledByUserId: null,
        cancelReason: null,
        items,
      };

      await this.repo.saveTransaction(record, ftx);
      await this.recalculateLiveTotalsInTx(ftx, book);
      return record;
    });

    await this.repo.saveAuditLog({
      id: crypto.randomUUID(),
      actorUserId: actor.userId,
      action: 'CREATE_TRANSACTION',
      entityType: 'Transaction',
      entityId: trx.id,
      beforeData: null,
      afterData: JSON.stringify({
        invoiceNumber: trx.invoiceNumber,
        totalAmount: trx.totalAmount,
        paymentMethod: trx.paymentMethod,
      }),
      createdAt: new Date(),
    });

    return trx;
  }

  private async getMenuItemSnapshot(menuItemId: string): Promise<{
    item: { id: string; name: string; salePrice: number; isActive: boolean };
    categoryName: string;
  }> {
    const item = await this.repo.findMenuItemById(menuItemId);
    if (!item) {
      throw new Error('Item menu tidak ditemukan.');
    }
    const categories = await this.repo.listCategories();
    const category = categories.find((c) => c.id === item.categoryId);
    return {
      item: {
        id: item.id,
        name: item.name,
        salePrice: item.salePrice,
        isActive: item.isActive,
      },
      categoryName: category?.name ?? 'Umum',
    };
  }

  async cancelTransaction(
    actor: SessionPayload,
    input: { transactionId: string; cancelReason: string }
  ): Promise<TransactionRecord> {
    if (actor.role !== 'owner') {
      throw new Error('Hanya Owner yang dapat membatalkan transaksi.');
    }
    const reason = input.cancelReason.trim();
    if (!reason) {
      throw new Error('Alasan pembatalan wajib diisi.');
    }

    const trx = await this.repo.findTransactionById(input.transactionId);
    if (!trx) {
      throw new Error('Transaksi tidak ditemukan.');
    }
    if (trx.status === 'cancelled') {
      throw new Error('Transaksi sudah dibatalkan sebelumnya.');
    }
    const book = await this.getOpenBookOrThrow(trx.dailyBookId);

    trx.status = 'cancelled';
    trx.cancelledAt = new Date();
    trx.cancelledByUserId = actor.userId;
    trx.cancelReason = reason;

    await this.repo.saveTransaction(trx);
    await this.recalculateLiveTotals(book);

    await this.repo.saveAuditLog({
      id: crypto.randomUUID(),
      actorUserId: actor.userId,
      action: 'CANCEL_TRANSACTION',
      entityType: 'Transaction',
      entityId: trx.id,
      beforeData: JSON.stringify({ status: 'paid', totalAmount: trx.totalAmount }),
      afterData: JSON.stringify({ status: 'cancelled', cancelReason: reason }),
      createdAt: new Date(),
    });
    return trx;
  }

  async recordCashMovement(
    actor: SessionPayload,
    input: {
      bookId: string;
      type: 'cash_in' | 'cash_out';
      source: 'cash_drawer' | 'qris_bank';
      category: 'belanja_bahan' | 'operasional' | 'modal_tambahan' | 'lainnya';
      amount: number;
      notes: string;
    }
  ): Promise<CashMovementRecord> {
    const book = await this.getOpenBookOrThrow(input.bookId);
    assertNonNegativeInteger(input.amount, 'Nominal kas');
    if (input.amount <= 0) {
      throw new Error('Nominal kas harus lebih dari 0.');
    }
    const notes = input.notes.trim();
    if (!notes) {
      throw new Error('Keterangan kas wajib diisi.');
    }

    const movement: CashMovementRecord = {
      id: crypto.randomUUID(),
      dailyBookId: book.id,
      type: input.type,
      source: input.source,
      category: input.category,
      amount: input.amount,
      notes,
      createdByUserId: actor.userId,
      createdAt: new Date(),
    };

    await this.repo.saveCashMovement(movement);
    await this.recalculateLiveTotals(book);
    await this.repo.saveAuditLog({
      id: crypto.randomUUID(),
      actorUserId: actor.userId,
      action: 'CREATE_CASH_MOVEMENT',
      entityType: 'CashMovement',
      entityId: movement.id,
      beforeData: null,
      afterData: JSON.stringify(movement),
      createdAt: new Date(),
    });
    return movement;
  }

  private async computeBookAggregates(book: DailyBookRecord) {
    const [transactions, movements] = await Promise.all([
      this.repo.listTransactionsByBook(book.id),
      this.repo.listCashMovementsByBook(book.id),
    ]);
    const paidTx = transactions.filter((t) => t.status === 'paid');

    const paidCashSalesTotal = paidTx
      .filter((t) => t.paymentMethod === 'cash')
      .reduce((acc, t) => acc + t.totalAmount, 0);

    const paidQrisSalesTotal = paidTx
      .filter((t) => t.paymentMethod === 'qris')
      .reduce((acc, t) => acc + t.totalAmount, 0);

    const cashDrawerInTotal = movements
      .filter((m) => m.type === 'cash_in' && m.source === 'cash_drawer')
      .reduce((acc, m) => acc + m.amount, 0);

    const cashDrawerOutTotal = movements
      .filter((m) => m.type === 'cash_out' && m.source === 'cash_drawer')
      .reduce((acc, m) => acc + m.amount, 0);

    const qrisInTotal = movements
      .filter((m) => m.type === 'cash_in' && m.source === 'qris_bank')
      .reduce((acc, m) => acc + m.amount, 0);

    const qrisOutTotal = movements
      .filter((m) => m.type === 'cash_out' && m.source === 'qris_bank')
      .reduce((acc, m) => acc + m.amount, 0);

    // Expense = pengeluaran riil saja (belanja bahan & operasional).
    // Transfer antar sumber kas (mis. cash_drawer -> qris_bank) dan
    // penarikan modal ('modal_tambahan'/'lainnya') bukan beban.
    const EXPENSE_CATEGORIES = ['belanja_bahan', 'operasional'] as const;
    const totalExpenseOut = movements
      .filter(
        (m) =>
          m.type === 'cash_out' &&
          (EXPENSE_CATEGORIES as readonly string[]).includes(m.category)
      )
      .reduce((acc, m) => acc + m.amount, 0);

    return {
      paidCashSalesTotal,
      paidQrisSalesTotal,
      cashDrawerInTotal,
      cashDrawerOutTotal,
      qrisInTotal,
      qrisOutTotal,
      totalExpenseOut,
    };
  }

  private async recalculateLiveTotals(book: DailyBookRecord): Promise<void> {
    const agg = await this.computeBookAggregates(book);
    const recon = calculateDailyBookReconciliation({
      openingCashAmount: book.openingCashAmount,
      ...agg,
      actualCashCounted: book.actualCashCounted ?? 0,
      actualQrisCounted: book.actualQrisCounted ?? 0,
    });
    book.expectedCashAmount = recon.expectedCashAmount;
    book.expectedQrisAmount = recon.expectedQrisAmount;
    book.totalSalesAmount = recon.totalSalesAmount;
    book.totalExpenseAmount = recon.totalExpenseAmount;
    book.netIncomeAmount = recon.netIncomeAmount;
    await this.repo.saveDailyBook(book);
  }

  private async recalculateLiveTotalsInTx(
    ftx: unknown,
    book: DailyBookRecord
  ): Promise<void> {
    // Dalam transaksi checkout, agregat dihitung dari data yang sudah
    // diketahui: buku + transaksi baru. Movement lain tidak berubah.
    const agg = await this.computeBookAggregates(book);
    const recon = calculateDailyBookReconciliation({
      openingCashAmount: book.openingCashAmount,
      ...agg,
      actualCashCounted: book.actualCashCounted ?? 0,
      actualQrisCounted: book.actualQrisCounted ?? 0,
    });
    book.expectedCashAmount = recon.expectedCashAmount;
    book.expectedQrisAmount = recon.expectedQrisAmount;
    book.totalSalesAmount = recon.totalSalesAmount;
    book.totalExpenseAmount = recon.totalExpenseAmount;
    book.netIncomeAmount = recon.netIncomeAmount;
    await this.repo.saveDailyBook(book, ftx);
  }

  async closeDailyBook(
    actor: SessionPayload,
    input: {
      bookId: string;
      actualCashCounted: number;
      actualQrisCounted: number;
      closingNotes?: string;
    }
  ): Promise<DailyBookRecord> {
    assertNonNegativeInteger(input.actualCashCounted, 'Uang tunai dihitung');
    assertNonNegativeInteger(input.actualQrisCounted, 'Uang QRIS dihitung');
    const book = await this.getOpenBookOrThrow(input.bookId);
    const agg = await this.computeBookAggregates(book);
    const recon = calculateDailyBookReconciliation({
      openingCashAmount: book.openingCashAmount,
      ...agg,
      actualCashCounted: input.actualCashCounted,
      actualQrisCounted: input.actualQrisCounted,
    });

    const notes = input.closingNotes?.trim() || null;
    if (recon.hasDiscrepancy && !notes) {
      throw new Error(
        'Wajib mengisi catatan penjelasan karena terdapat selisih uang.'
      );
    }

    book.status = 'closed';
    book.closedByUserId = actor.userId;
    book.closedAt = new Date();
    book.expectedCashAmount = recon.expectedCashAmount;
    book.actualCashCounted = input.actualCashCounted;
    book.cashDifference = recon.cashDifference;
    book.expectedQrisAmount = recon.expectedQrisAmount;
    book.actualQrisCounted = input.actualQrisCounted;
    book.qrisDifference = recon.qrisDifference;
    book.totalSalesAmount = recon.totalSalesAmount;
    book.totalExpenseAmount = recon.totalExpenseAmount;
    book.netIncomeAmount = recon.netIncomeAmount;
    book.closingNotes = notes;

    await this.repo.saveDailyBook(book);
    await this.repo.saveAuditLog({
      id: crypto.randomUUID(),
      actorUserId: actor.userId,
      action: 'CLOSE_BOOK',
      entityType: 'DailyBook',
      entityId: book.id,
      beforeData: JSON.stringify({ status: 'open' }),
      afterData: JSON.stringify({
        status: 'closed',
        expectedCashAmount: book.expectedCashAmount,
        actualCashCounted: book.actualCashCounted,
        cashDifference: book.cashDifference,
        expectedQrisAmount: book.expectedQrisAmount,
        actualQrisCounted: book.actualQrisCounted,
        qrisDifference: book.qrisDifference,
        netIncomeAmount: book.netIncomeAmount,
        closingNotes: book.closingNotes,
      }),
      createdAt: new Date(),
    });

    return book;
  }

  async reopenDailyBook(
    actor: SessionPayload,
    input: { bookId: string; reason: string }
  ): Promise<DailyBookRecord> {
    if (actor.role !== 'owner') {
      throw new Error('Hanya Owner yang dapat membuka kembali buku yang sudah ditutup.');
    }
    const reason = input.reason.trim();
    if (!reason) {
      throw new Error('Alasan pembukaan kembali buku wajib diisi.');
    }
    const book = await this.repo.findDailyBookById(input.bookId);
    if (!book) {
      throw new Error('Buku harian tidak ditemukan.');
    }
    book.status = 'open';
    await this.repo.saveDailyBook(book);
    await this.repo.saveAuditLog({
      id: crypto.randomUUID(),
      actorUserId: actor.userId,
      action: 'REOPEN_BOOK',
      entityType: 'DailyBook',
      entityId: book.id,
      beforeData: JSON.stringify({ status: 'closed' }),
      afterData: JSON.stringify({ status: 'open', reason }),
      createdAt: new Date(),
    });
    return book;
  }

  async getMenuSalesReport(bookId: string): Promise<MenuSalesSummaryRow[]> {
    const transactions = await this.repo.listTransactionsByBook(bookId);
    const paidTx = transactions.filter((t) => t.status === 'paid');
    const withItems = await this.repo.attachItemsToTransactions(paidTx);

    const map = new Map<string, MenuSalesSummaryRow>();
    for (const tx of withItems) {
      for (const item of tx.items) {
        const existing = map.get(item.menuItemId);
        if (!existing) {
          map.set(item.menuItemId, {
            menuItemId: item.menuItemId,
            itemName: item.itemNameSnapshot,
            categoryName: item.categoryNameSnapshot,
            quantitySold: item.quantity,
            totalRevenue: item.lineTotal,
          });
        } else {
          existing.quantitySold += item.quantity;
          existing.totalRevenue += item.lineTotal;
        }
      }
    }

    return Array.from(map.values()).sort((a, b) => b.totalRevenue - a.totalRevenue);
  }

  async getBookById(bookId: string): Promise<DailyBookRecord | undefined> {
    return (await this.repo.findDailyBookById(bookId)) ?? undefined;
  }

  async getActiveOpenBook(): Promise<DailyBookRecord | undefined> {
    return (await this.repo.findOpenDailyBook()) ?? undefined;
  }

  async listAllBooks(): Promise<DailyBookRecord[]> {
    return this.repo.listDailyBooks();
  }

  async listTransactions(bookId: string): Promise<TransactionRecord[]> {
    const txs = await this.repo.listTransactionsByBook(bookId);
    return this.repo.attachItemsToTransactions(
      txs.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    );
  }

  async listCashMovements(bookId: string): Promise<CashMovementRecord[]> {
    return this.repo.listCashMovementsByBook(bookId);
  }

  async getAuditLogs(): Promise<AuditLogEntry[]> {
    return this.repo.listAuditLogs();
  }
}
