// src/server/repository-types.ts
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

export type FirestoreTx = unknown;

export interface StoreSettingsDoc {
  storeName: string;
  qrisMerchantName: string;
  qrisNmid: string;
  qrisImageUrl: string | null;
  updatedAt: string | null;
  updatedByUserId: string | null;
}

export interface WarungRepository {
  listUsers(): Promise<AuthUserRecord[]>;
  saveUser(user: AuthUserRecord): Promise<void>;
  findUserByEmail(email: string): Promise<AuthUserRecord | null>;
  findUserById(id: string): Promise<AuthUserRecord | null>;

  listCategories(): Promise<CategoryRecord[]>;
  saveCategory(category: CategoryRecord): Promise<void>;

  listMenuItems(): Promise<MenuItemRecord[]>;
  saveMenuItem(item: MenuItemRecord): Promise<void>;
  findMenuItemById(id: string): Promise<MenuItemRecord | null>;

  listDailyBooks(): Promise<DailyBookRecord[]>;
  findDailyBookById(id: string): Promise<DailyBookRecord | null>;
  findOpenDailyBook(): Promise<DailyBookRecord | null>;
  findDailyBookByDate(bookDate: string): Promise<DailyBookRecord | null>;
  saveDailyBook(book: DailyBookRecord, ftx?: FirestoreTx): Promise<void>;

  listTransactionsByBook(bookId: string): Promise<TransactionRecord[]>;
  findTransactionById(id: string): Promise<TransactionRecord | null>;
  saveTransaction(trx: TransactionRecord, ftx?: FirestoreTx): Promise<void>;
  saveTransactionItems(items: TransactionItemRecord[], ftx: FirestoreTx): Promise<void>;
  attachItemsToTransactions(transactions: TransactionRecord[]): Promise<TransactionRecord[]>;

  listCashMovementsByBook(bookId: string): Promise<CashMovementRecord[]>;
  saveCashMovement(movement: CashMovementRecord): Promise<void>;

  saveAuditLog(entry: AuditLogEntry): Promise<void>;
  listAuditLogs(): Promise<AuditLogEntry[]>;

  getStoreSettings(): Promise<StoreSettingsDoc | null>;
  saveStoreSettings(settings: StoreSettingsDoc): Promise<void>;

  nextInvoiceSequence(ftx: FirestoreTx, bookId: string): Promise<number>;
  isSeeded(): Promise<boolean>;
  markSeeded(): Promise<void>;
}
