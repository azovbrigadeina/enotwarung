// src/server/firestore-repository.ts
import {
  CollectionReference,
  DocumentData,
  Firestore,
  Transaction as FsTransaction,
} from 'firebase-admin/firestore';
import {
  COLLECTIONS,
  getDb,
} from './firebase';
import {
  AuditLogEntry,
  CategoryRecord,
  MenuItemRecord,
} from '@/domain/catalog/catalog-service';
import {
  CashMovementRecord,
  DailyBookRecord,
  TransactionItemRecord,
  TransactionRecord,
} from '@/domain/warung-ledger-service';
import { AuthUserRecord } from '@/domain/auth/auth-service';

type StoreSettingsDoc = {
  id: string;
  storeName: string;
  qrisMerchantName: string;
  qrisNmid: string;
  qrisImageUrl: string | null;
  updatedAt: string | null;
  updatedByUserId: string | null;
};

export class FirestoreRepository {
  private db: Firestore;

  constructor(db?: Firestore) {
    this.db = db ?? getDb();
  }

  private col<T = DocumentData>(name: keyof typeof COLLECTIONS): CollectionReference<T> {
    return this.db.collection(COLLECTIONS[name]) as CollectionReference<T>;
  }

  private toMillis(value: unknown): number {
    if (value instanceof Date) return value.getTime();
    if (value && typeof value === 'object' && 'toMillis' in (value as object)) {
      return (value as { toMillis: () => number }).toMillis();
    }
    if (typeof value === 'number') return value;
    return Date.now();
  }

  // ---------- Users ----------

  async listUsers(): Promise<AuthUserRecord[]> {
    const snap = await this.col('users').get();
    return snap.docs.map((d) => this.docToUser(d.id, d.data()));
  }

  async saveUser(user: AuthUserRecord): Promise<void> {
    await this.col('users').doc(user.id).set(user);
  }

  async findUserByEmail(email: string): Promise<AuthUserRecord | null> {
    const snap = await this.col('users')
      .where('email', '==', email.toLowerCase())
      .limit(1)
      .get();
    if (snap.empty) return null;
    const d = snap.docs[0];
    return this.docToUser(d.id, d.data());
  }

  async findUserById(id: string): Promise<AuthUserRecord | null> {
    const d = await this.col('users').doc(id).get();
    if (!d.exists) return null;
    return this.docToUser(d.id, d.data()!);
  }

  private docToUser(id: string, data: DocumentData): AuthUserRecord {
    return {
      id,
      name: data.name,
      role: data.role,
      email: data.email ?? null,
      passwordHash: data.passwordHash ?? null,
      pinHash: data.pinHash ?? null,
      isActive: data.isActive,
    };
  }

  // ---------- Categories ----------

  async listCategories(): Promise<CategoryRecord[]> {
    const snap = await this.col('categories').get();
    return snap.docs
      .map((d) => ({ ...(d.data() as CategoryRecord), id: d.id }))
      .sort((a, b) => a.sortOrder - b.sortOrder);
  }

  async saveCategory(category: CategoryRecord): Promise<void> {
    await this.col('categories').doc(category.id).set(category);
  }

  // ---------- Menu items ----------

  async listMenuItems(): Promise<MenuItemRecord[]> {
    const snap = await this.col('menuItems').get();
    return snap.docs
      .map((d) => ({ ...(d.data() as MenuItemRecord), id: d.id }))
      .sort((a, b) => a.sortOrder - b.sortOrder);
  }

  async saveMenuItem(item: MenuItemRecord): Promise<void> {
    await this.col('menuItems').doc(item.id).set(item);
  }

  async findMenuItemById(id: string): Promise<MenuItemRecord | null> {
    const d = await this.col('menuItems').doc(id).get();
    if (!d.exists) return null;
    return { ...(d.data() as MenuItemRecord), id: d.id };
  }

  // ---------- Daily books ----------

  async listDailyBooks(): Promise<DailyBookRecord[]> {
    const snap = await this.col('dailyBooks').orderBy('bookDate', 'asc').get();
    return snap.docs.map((d) => this.docToDailyBook(d.id, d.data()));
  }

  async findDailyBookById(id: string): Promise<DailyBookRecord | null> {
    const d = await this.col('dailyBooks').doc(id).get();
    if (!d.exists) return null;
    return this.docToDailyBook(d.id, d.data()!);
  }

  async findOpenDailyBook(): Promise<DailyBookRecord | null> {
    const snap = await this.col('dailyBooks')
      .where('status', '==', 'open')
      .limit(1)
      .get();
    if (snap.empty) return null;
    const d = snap.docs[0];
    return this.docToDailyBook(d.id, d.data());
  }

  async findDailyBookByDate(bookDate: string): Promise<DailyBookRecord | null> {
    const snap = await this.col('dailyBooks')
      .where('bookDate', '==', bookDate)
      .limit(1)
      .get();
    if (snap.empty) return null;
    const d = snap.docs[0];
    return this.docToDailyBook(d.id, d.data());
  }

  async saveDailyBook(book: DailyBookRecord, ftx?: FsTransaction): Promise<void> {
    const ref = this.col('dailyBooks').doc(book.id);
    if (ftx) ftx.set(ref, book);
    else await ref.set(book);
  }

  private docToDailyBook(id: string, data: DocumentData): DailyBookRecord {
    return {
      id,
      bookDate: data.bookDate,
      status: data.status,
      openedByUserId: data.openedByUserId,
      openedAt: new Date(this.toMillis(data.openedAt)),
      openingCashAmount: data.openingCashAmount,
      closedByUserId: data.closedByUserId ?? null,
      closedAt: data.closedAt ? new Date(this.toMillis(data.closedAt)) : null,
      expectedCashAmount: data.expectedCashAmount,
      actualCashCounted: data.actualCashCounted ?? null,
      cashDifference: data.cashDifference ?? null,
      expectedQrisAmount: data.expectedQrisAmount,
      actualQrisCounted: data.actualQrisCounted ?? null,
      qrisDifference: data.qrisDifference ?? null,
      totalSalesAmount: data.totalSalesAmount,
      totalExpenseAmount: data.totalExpenseAmount,
      netIncomeAmount: data.netIncomeAmount,
      closingNotes: data.closingNotes ?? null,
    };
  }

  // ---------- Transactions ----------

  async listTransactionsByBook(bookId: string): Promise<TransactionRecord[]> {
    const snap = await this.col('transactions')
      .where('dailyBookId', '==', bookId)
      .get();
    const txs = snap.docs.map((d) => this.docToTransaction(d.id, d.data()));
    return txs.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }

  async findTransactionById(id: string): Promise<TransactionRecord | null> {
    const d = await this.col('transactions').doc(id).get();
    if (!d.exists) return null;
    return this.docToTransaction(d.id, d.data()!);
  }

  async saveTransaction(
    trx: TransactionRecord,
    ftx?: FsTransaction
  ): Promise<void> {
    const ref = this.col('transactions').doc(trx.id);
    const itemsCol = this.col('transactionItems');
    const payload = {
      dailyBookId: trx.dailyBookId,
      invoiceNumber: trx.invoiceNumber,
      createdByUserId: trx.createdByUserId,
      status: trx.status,
      paymentMethod: trx.paymentMethod,
      totalAmount: trx.totalAmount,
      paidAmount: trx.paidAmount,
      changeAmount: trx.changeAmount,
      notes: trx.notes,
      createdAt: trx.createdAt,
      cancelledAt: trx.cancelledAt,
      cancelledByUserId: trx.cancelledByUserId,
      cancelReason: trx.cancelReason,
    };
    if (ftx) {
      ftx.set(ref, payload);
      for (const item of trx.items) {
        ftx.set(itemsCol.doc(item.id), item);
      }
    } else {
      await this.db.runTransaction(async (inner) => {
        inner.set(ref, payload);
        for (const item of trx.items) {
          inner.set(itemsCol.doc(item.id), item);
        }
      });
    }
  }

  async saveTransactionItems(
    items: TransactionItemRecord[],
    ftx: FsTransaction
  ): Promise<void> {
    const itemsCol = this.col('transactionItems');
    for (const item of items) {
      ftx.set(itemsCol.doc(item.id), item);
    }
  }

  private docToTransaction(id: string, data: DocumentData): TransactionRecord {
    return {
      id,
      dailyBookId: data.dailyBookId,
      invoiceNumber: data.invoiceNumber,
      createdByUserId: data.createdByUserId,
      status: data.status,
      paymentMethod: data.paymentMethod,
      totalAmount: data.totalAmount,
      paidAmount: data.paidAmount,
      changeAmount: data.changeAmount,
      notes: data.notes ?? null,
      createdAt: new Date(this.toMillis(data.createdAt)),
      cancelledAt: data.cancelledAt
        ? new Date(this.toMillis(data.cancelledAt))
        : null,
      cancelledByUserId: data.cancelledByUserId ?? null,
      cancelReason: data.cancelReason ?? null,
      items: [],
    };
  }

  async listTransactionItemsByTransaction(
    transactionId: string
  ): Promise<TransactionItemRecord[]> {
    const snap = await this.col('transactionItems')
      .where('transactionId', '==', transactionId)
      .get();
    return snap.docs.map((d) => d.data() as TransactionItemRecord);
  }

  async attachItemsToTransactions(
    transactions: TransactionRecord[]
  ): Promise<TransactionRecord[]> {
    if (transactions.length === 0) return transactions;
    const items = await this.listTransactionItemsByTransactions(
      transactions.map((t) => t.id)
    );
    const byTx = new Map<string, TransactionItemRecord[]>();
    for (const item of items) {
      const list = byTx.get(item.transactionId) ?? [];
      list.push(item);
      byTx.set(item.transactionId, list);
    }
    return transactions.map((t) => ({
      ...t,
      items: (byTx.get(t.id) ?? []).sort(
        (a, b) => a.itemNameSnapshot.localeCompare(b.itemNameSnapshot)
      ),
    }));
  }

  async listTransactionItemsByTransactions(
    transactionIds: string[]
  ): Promise<TransactionItemRecord[]> {
    const all: TransactionItemRecord[] = [];
    const chunkSize = 10; // Firestore 'in' limit
    for (let i = 0; i < transactionIds.length; i += chunkSize) {
      const chunk = transactionIds.slice(i, i + chunkSize);
      const snap = await this.col('transactionItems')
        .where('transactionId', 'in', chunk)
        .get();
      all.push(...snap.docs.map((d) => d.data() as TransactionItemRecord));
    }
    return all;
  }

  // ---------- Cash movements ----------

  async listCashMovementsByBook(bookId: string): Promise<CashMovementRecord[]> {
    const snap = await this.col('cashMovements')
      .where('dailyBookId', '==', bookId)
      .get();
    return snap.docs
      .map((d) => this.docToCashMovement(d.id, d.data()))
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }

  async saveCashMovement(movement: CashMovementRecord): Promise<void> {
    await this.col('cashMovements').doc(movement.id).set(movement);
  }

  private docToCashMovement(id: string, data: DocumentData): CashMovementRecord {
    return {
      id,
      dailyBookId: data.dailyBookId,
      type: data.type,
      source: data.source,
      category: data.category,
      amount: data.amount,
      notes: data.notes,
      createdByUserId: data.createdByUserId,
      createdAt: new Date(this.toMillis(data.createdAt)),
    };
  }

  // ---------- Audit logs ----------

  async saveAuditLog(entry: AuditLogEntry): Promise<void> {
    await this.col('auditLogs').doc(entry.id).set(entry);
  }

  async listAuditLogs(): Promise<AuditLogEntry[]> {
    const snap = await this.col('auditLogs')
      .orderBy('createdAt', 'desc')
      .limit(500)
      .get();
    return snap.docs.map((d) => ({
      ...(d.data() as AuditLogEntry),
      id: d.id,
      createdAt: new Date(this.toMillis((d.data() as AuditLogEntry).createdAt)),
    }));
  }

  // ---------- Store settings ----------

  async getStoreSettings(): Promise<StoreSettingsDoc | null> {
    const d = await this.col('storeSettings').doc('default').get();
    if (!d.exists) return null;
    const data = d.data()!;
    return {
      id: d.id,
      storeName: data.storeName ?? 'Warung Mak Enot',
      qrisMerchantName: data.qrisMerchantName ?? '',
      qrisNmid: data.qrisNmid ?? '',
      qrisImageUrl: data.qrisImageUrl ?? null,
      updatedAt: data.updatedAt ?? null,
      updatedByUserId: data.updatedByUserId ?? null,
    };
  }

  async saveStoreSettings(settings: Omit<StoreSettingsDoc, 'id'>): Promise<void> {
    await this.col('storeSettings').doc('default').set(settings);
  }

  // ---------- Invoice counter (atomic, per book) ----------

  async nextInvoiceSequence(
    ftx: FsTransaction,
    bookId: string
  ): Promise<number> {
    const ref = this.col('invoiceCounters').doc(bookId);
    const doc = await ftx.get(ref);
    const current = doc.exists ? (doc.data()!.seq as number) : 0;
    const next = current + 1;
    ftx.set(ref, { seq: next });
    return next;
  }

  // ---------- Seeding guard ----------

  async isSeeded(): Promise<boolean> {
    const d = await this.col('systemMeta').doc('seed').get();
    return d.exists && d.data()!.done === true;
  }

  async markSeeded(): Promise<void> {
    await this.col('systemMeta').doc('seed').set({ done: true, at: new Date() });
  }
}
