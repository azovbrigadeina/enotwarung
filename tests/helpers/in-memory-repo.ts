// tests/helpers/in-memory-repo.ts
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
import { StoreSettingsDoc, WarungRepository, FirestoreTx } from '@/server/repository-types';

type FsTx = FirestoreTx;

export class InMemoryRepository implements WarungRepository {
  users: AuthUserRecord[] = [];
  categories: CategoryRecord[] = [];
  menuItems: MenuItemRecord[] = [];
  dailyBooks: DailyBookRecord[] = [];
  transactions: TransactionRecord[] = [];
  transactionItems: TransactionItemRecord[] = [];
  cashMovements: CashMovementRecord[] = [];
  auditLogs: AuditLogEntry[] = [];
  storeSettings: StoreSettingsDoc | null = null;
  invoiceCounters = new Map<string, number>();
  seeded = false;

  async listUsers() {
    return [...this.users];
  }
  async saveUser(user: AuthUserRecord) {
    const idx = this.users.findIndex((u) => u.id === user.id);
    if (idx >= 0) this.users[idx] = user;
    else this.users.push(user);
  }
  async findUserByEmail(email: string) {
    return this.users.find((u) => u.email?.toLowerCase() === email.toLowerCase()) ?? null;
  }
  async findUserById(id: string) {
    return this.users.find((u) => u.id === id) ?? null;
  }

  async listCategories() {
    return [...this.categories].sort((a, b) => a.sortOrder - b.sortOrder);
  }
  async saveCategory(category: CategoryRecord) {
    const idx = this.categories.findIndex((c) => c.id === category.id);
    if (idx >= 0) this.categories[idx] = category;
    else this.categories.push(category);
  }

  async listMenuItems() {
    return [...this.menuItems].sort((a, b) => a.sortOrder - b.sortOrder);
  }
  async saveMenuItem(item: MenuItemRecord) {
    const idx = this.menuItems.findIndex((m) => m.id === item.id);
    if (idx >= 0) this.menuItems[idx] = item;
    else this.menuItems.push(item);
  }
  async findMenuItemById(id: string) {
    return this.menuItems.find((m) => m.id === id) ?? null;
  }

  async listDailyBooks() {
    return [...this.dailyBooks].sort((a, b) => a.bookDate.localeCompare(b.bookDate));
  }
  async findDailyBookById(id: string) {
    return this.dailyBooks.find((b) => b.id === id) ?? null;
  }
  async findOpenDailyBook() {
    return this.dailyBooks.find((b) => b.status === 'open') ?? null;
  }
  async findDailyBookByDate(bookDate: string) {
    return this.dailyBooks.find((b) => b.bookDate === bookDate) ?? null;
  }
  async saveDailyBook(book: DailyBookRecord, _ftx?: FsTx) {
    const idx = this.dailyBooks.findIndex((b) => b.id === book.id);
    if (idx >= 0) this.dailyBooks[idx] = book;
    else this.dailyBooks.push(book);
  }

  async listTransactionsByBook(bookId: string) {
    return this.transactions
      .filter((t) => t.dailyBookId === bookId)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }
  async findTransactionById(id: string) {
    return this.transactions.find((t) => t.id === id) ?? null;
  }
  async saveTransaction(trx: TransactionRecord, _ftx?: FsTx) {
    const idx = this.transactions.findIndex((t) => t.id === trx.id);
    if (idx >= 0) this.transactions[idx] = trx;
    else this.transactions.push(trx);
    for (const item of trx.items) {
      await this.saveTransactionItem(item);
    }
  }
  private async saveTransactionItem(item: TransactionItemRecord) {
    const idx = this.transactionItems.findIndex((i) => i.id === item.id);
    if (idx >= 0) this.transactionItems[idx] = item;
    else this.transactionItems.push(item);
  }
  async saveTransactionItems(items: TransactionItemRecord[], _ftx: FsTx) {
    for (const item of items) await this.saveTransactionItem(item);
  }
  async listTransactionItemsByTransaction(transactionId: string) {
    return this.transactionItems.filter((i) => i.transactionId === transactionId);
  }
  async attachItemsToTransactions(transactions: TransactionRecord[]) {
    return transactions.map((t) => ({
      ...t,
      items: this.transactionItems
        .filter((i) => i.transactionId === t.id)
        .sort((a, b) => a.itemNameSnapshot.localeCompare(b.itemNameSnapshot)),
    }));
  }
  async listTransactionItemsByTransactions(transactionIds: string[]) {
    return this.transactionItems.filter((i) => transactionIds.includes(i.transactionId));
  }

  async listCashMovementsByBook(bookId: string) {
    return this.cashMovements
      .filter((m) => m.dailyBookId === bookId)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }
  async saveCashMovement(movement: CashMovementRecord) {
    this.cashMovements.push(movement);
  }

  async saveAuditLog(entry: AuditLogEntry) {
    this.auditLogs.push(entry);
  }
  async listAuditLogs() {
    return [...this.auditLogs].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  async getStoreSettings() {
    return this.storeSettings;
  }
  async saveStoreSettings(settings: NonNullable<typeof this.storeSettings>) {
    this.storeSettings = settings;
  }

  async nextInvoiceSequence(_ftx: FsTx, bookId: string) {
    const current = this.invoiceCounters.get(bookId) ?? 0;
    const next = current + 1;
    this.invoiceCounters.set(bookId, next);
    return next;
  }

  async isSeeded() {
    return this.seeded;
  }
  async markSeeded() {
    this.seeded = true;
  }
}
