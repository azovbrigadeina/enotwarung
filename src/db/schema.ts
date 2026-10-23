import {
  pgTable,
  uuid,
  varchar,
  integer,
  boolean,
  timestamp,
  date,
  text,
  pgEnum,
} from 'drizzle-orm/pg-core';

export const userRoleEnum = pgEnum('user_role', ['owner', 'cashier']);
export const dailyBookStatusEnum = pgEnum('daily_book_status', ['open', 'closed']);
export const transactionStatusEnum = pgEnum('transaction_status', ['paid', 'cancelled']);
export const paymentMethodEnum = pgEnum('payment_method', ['cash', 'qris']);
export const cashMovementTypeEnum = pgEnum('cash_movement_type', ['cash_in', 'cash_out']);
export const cashSourceEnum = pgEnum('cash_source', ['cash_drawer', 'qris_bank']);
export const cashCategoryEnum = pgEnum('cash_category', [
  'belanja_bahan',
  'operasional',
  'modal_tambahan',
  'lainnya',
]);

export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: varchar('name', { length: 120 }).notNull(),
  role: userRoleEnum('role').notNull(),
  email: varchar('email', { length: 160 }).unique(),
  passwordHash: text('password_hash'),
  pinHash: text('pin_hash'),
  isActive: boolean('is_active').default(true).notNull(),
  lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const categories = pgTable('categories', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: varchar('name', { length: 100 }).notNull().unique(),
  sortOrder: integer('sort_order').default(0).notNull(),
  isActive: boolean('is_active').default(true).notNull(),
});

export const menuItems = pgTable('menu_items', {
  id: uuid('id').defaultRandom().primaryKey(),
  categoryId: uuid('category_id')
    .notNull()
    .references(() => categories.id),
  name: varchar('name', { length: 140 }).notNull().unique(),
  imageUrl: text('image_url'),
  salePrice: integer('sale_price').notNull(),
  sortOrder: integer('sort_order').default(0).notNull(),
  isActive: boolean('is_active').default(true).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const dailyBooks = pgTable('daily_books', {
  id: uuid('id').defaultRandom().primaryKey(),
  bookDate: date('book_date').notNull().unique(),
  status: dailyBookStatusEnum('status').default('open').notNull(),
  openedByUserId: uuid('opened_by_user_id')
    .notNull()
    .references(() => users.id),
  openedAt: timestamp('opened_at', { withTimezone: true }).defaultNow().notNull(),
  openingCashAmount: integer('opening_cash_amount').default(0).notNull(),
  closedByUserId: uuid('closed_by_user_id').references(() => users.id),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  expectedCashAmount: integer('expected_cash_amount').default(0).notNull(),
  actualCashCounted: integer('actual_cash_counted'),
  cashDifference: integer('cash_difference'),
  expectedQrisAmount: integer('expected_qris_amount').default(0).notNull(),
  actualQrisCounted: integer('actual_qris_counted'),
  qrisDifference: integer('qris_difference'),
  totalSalesAmount: integer('total_sales_amount').default(0).notNull(),
  totalExpenseAmount: integer('total_expense_amount').default(0).notNull(),
  netIncomeAmount: integer('net_income_amount').default(0).notNull(),
  closingNotes: text('closing_notes'),
});

export const transactions = pgTable('transactions', {
  id: uuid('id').defaultRandom().primaryKey(),
  dailyBookId: uuid('daily_book_id')
    .notNull()
    .references(() => dailyBooks.id),
  invoiceNumber: varchar('invoice_number', { length: 40 }).notNull().unique(),
  createdByUserId: uuid('created_by_user_id')
    .notNull()
    .references(() => users.id),
  status: transactionStatusEnum('status').default('paid').notNull(),
  paymentMethod: paymentMethodEnum('payment_method').notNull(),
  totalAmount: integer('total_amount').notNull(),
  paidAmount: integer('paid_amount').notNull(),
  changeAmount: integer('change_amount').default(0).notNull(),
  notes: text('notes'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  cancelledByUserId: uuid('cancelled_by_user_id').references(() => users.id),
  cancelReason: text('cancel_reason'),
});

export const transactionItems = pgTable('transaction_items', {
  id: uuid('id').defaultRandom().primaryKey(),
  transactionId: uuid('transaction_id')
    .notNull()
    .references(() => transactions.id),
  menuItemId: uuid('menu_item_id')
    .notNull()
    .references(() => menuItems.id),
  categoryNameSnapshot: varchar('category_name_snapshot', { length: 100 }).notNull(),
  itemNameSnapshot: varchar('item_name_snapshot', { length: 140 }).notNull(),
  unitPriceSnapshot: integer('unit_price_snapshot').notNull(),
  quantity: integer('quantity').notNull(),
  lineTotal: integer('line_total').notNull(),
});

export const cashMovements = pgTable('cash_movements', {
  id: uuid('id').defaultRandom().primaryKey(),
  dailyBookId: uuid('daily_book_id')
    .notNull()
    .references(() => dailyBooks.id),
  type: cashMovementTypeEnum('type').notNull(),
  source: cashSourceEnum('source').notNull(),
  category: cashCategoryEnum('category').notNull(),
  amount: integer('amount').notNull(),
  notes: text('notes').notNull(),
  createdByUserId: uuid('created_by_user_id')
    .notNull()
    .references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const auditLogs = pgTable('audit_logs', {
  id: uuid('id').defaultRandom().primaryKey(),
  actorUserId: uuid('actor_user_id')
    .notNull()
    .references(() => users.id),
  action: varchar('action', { length: 64 }).notNull(),
  entityType: varchar('entity_type', { length: 64 }).notNull(),
  entityId: varchar('entity_id', { length: 64 }).notNull(),
  beforeData: text('before_data'),
  afterData: text('after_data'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const storeSettings = pgTable('store_settings', {
  id: uuid('id').defaultRandom().primaryKey(),
  storeName: varchar('store_name', { length: 140 }).default('Warung Mak Enot').notNull(),
  qrisMerchantName: varchar('qris_merchant_name', { length: 140 }),
  qrisNmid: varchar('qris_nmid', { length: 64 }),
  qrisImageUrl: text('qris_image_url'),
  updatedByUserId: uuid('updated_by_user_id').references(() => users.id),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Category = typeof categories.$inferSelect;
export type NewCategory = typeof categories.$inferInsert;
export type MenuItem = typeof menuItems.$inferSelect;
export type NewMenuItem = typeof menuItems.$inferInsert;
export type DailyBook = typeof dailyBooks.$inferSelect;
export type NewDailyBook = typeof dailyBooks.$inferInsert;
export type Transaction = typeof transactions.$inferSelect;
export type NewTransaction = typeof transactions.$inferInsert;
export type TransactionItem = typeof transactionItems.$inferSelect;
export type NewTransactionItem = typeof transactionItems.$inferInsert;
export type CashMovement = typeof cashMovements.$inferSelect;
export type NewCashMovement = typeof cashMovements.$inferInsert;
export type AuditLog = typeof auditLogs.$inferSelect;
export type NewAuditLog = typeof auditLogs.$inferInsert;
