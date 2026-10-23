# Aplikasi Kasir Visual & Pembukuan "Warung Mak Enot" (V1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the "Warung Mak Enot" single-warung visual POS and daily closing accounting web application with 4–6 digit PIN cashier login, 3-minute inactivity auto-logout, professional UI/UX visual image-card menu checkout (Cash/QRIS), daily expense tracking, End-of-Day Closing reconciliation (`DailyBook`), and per-menu sales & profit reporting for the Owner.

**Architecture:** Modular Next.js (App Router, TypeScript) monolith backed by PostgreSQL and Drizzle ORM. Business logic is isolated into pure domain services (`accounting-math`, `auth`, `catalog`, `daily-book`, `pos`, `reports`) with repository/database adapters so every domain rule, reconciliation formula, book lock, and audit log entry is verified with fast Vitest unit/integration tests before wiring into Next.js API routes and Tailwind CSS UI pages.

**Tech Stack:** Next.js 15 (App Router), TypeScript, PostgreSQL (`pg`), Drizzle ORM (`drizzle-orm`), Zod (`zod`), `bcryptjs`, `jose`, `date-fns`, Tailwind CSS, Vitest (`vitest`).

## Global Constraints

- Single warung (no multi-outlet tables) and made-to-order operations (no raw ingredient stock tables).
- All monetary values are integer Rupiah (0 decimals); no tax (`taxAmount`) or service charge (`serviceChargeAmount`).
- Only 2 user roles exist: `owner` (Email + Password or PIN) and `cashier` (4–6 digit PIN with 3-minute inactivity auto-logout).
- Only 1 `DailyBook` can have status `open` at any time; when a `DailyBook` is `closed`, creating or cancelling transactions or cash movements on that book is rejected unless reopened by an `owner`.
- `TransactionItem` stores immutable snapshots (`categoryNameSnapshot`, `itemNameSnapshot`, `unitPriceSnapshot`) so historical reports never change when menu prices are updated.
- Every sensitive action (`OPEN_BOOK`, `CLOSE_BOOK`, `REOPEN_BOOK`, `CANCEL_TRANSACTION`, `CREATE_CASH_MOVEMENT`, `UPDATE_MENU_PRICE`) writes an `AuditLog` entry.
- UI copy and colors must follow the PRD: Primary `#2563EB`, Success/Pay `#16A34A`, Warning `#D97706`, Danger `#DC2626`, Background `#F8FAFC`.

---

## File Structure Map

- `package.json` — Dependencies and scripts (`dev`, `build`, `test`, `db:push`)
- `tsconfig.json` — TypeScript configuration with `@/*` path alias to `./src/*`
- `vitest.config.ts` — Vitest configuration for unit & service tests
- `src/db/schema.ts` — Drizzle PostgreSQL schema for the 8 tables (`users`, `categories`, `menu_items`, `daily_books`, `transactions`, `transaction_items`, `cash_movements`, `audit_logs`)
- `src/db/index.ts` — PostgreSQL connection pool and Drizzle instance
- `src/domain/accounting-math.ts` — Pure financial & reconciliation formulas (`calculateCartTotals`, `calculatePaymentChange`, `calculateDailyBookReconciliation`, `formatInvoiceNumber`)
- `src/domain/auth/crypto.ts` — Password and 4–6 digit PIN hashing/verification + JWT session token signing
- `src/domain/auth/rate-limit.ts` — Brute-force limiter for cashier PIN attempts (max 5 failed attempts per 60s)
- `src/domain/auth/auth-service.ts` — Login with PIN (Cashier/Owner) and Email+Password (Owner)
- `src/domain/catalog/catalog-service.ts` — Category & visual MenuItem CRUD, soft-archive, and price-change `AuditLog`
- `src/domain/daily-book/daily-book-service.ts` — Open book, record `CashMovement`, End-of-Day Closing reconciliation (`CLOSE_BOOK`), and Owner `REOPEN_BOOK`
- `src/domain/pos/pos-service.ts` — Checkout transaction (`cash` / `qris`) with item snapshots, idempotency guard, and Owner `CANCEL_TRANSACTION`
- `src/domain/reports/report-service.ts` — Sales per menu item & category aggregation, daily/range profit summary, and audit log query
- `src/components/IdleTimeoutProvider.tsx` — Client-side 3-minute inactivity detector that preserves cart in `sessionStorage` and locks session to `/login-pin`
- `src/app/login-pin/page.tsx` — Cashier 4–6 digit PIN numpad screen + link to Owner login
- `src/app/pos/page.tsx` — Visual image-card POS cashier screen with category tabs, quantity controls, Cash/QRIS selector, and quick cash buttons
- `src/app/closing/page.tsx` — Cash in/out entry and End-of-Day Closing (`Tutup Buku Hari Ini`) reconciliation screen
- `src/app/owner/page.tsx` — Owner Dashboard with per-menu sales table (Soto, Minuman, Lauk, etc.), net profit cards, menu editor, and audit trail

---

### Task 1: Project Setup, Database Schema, and Pure Accounting & Reconciliation Math

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `vitest.config.ts`
- Create: `src/db/schema.ts`
- Create: `src/domain/accounting-math.ts`
- Test: `tests/domain/accounting-math.test.ts`

**Interfaces:**
- Consumes: none (foundational layer)
- Produces:
  - `src/db/schema.ts`: Drizzle tables `users`, `categories`, `menuItems`, `dailyBooks`, `transactions`, `transactionItems`, `cashMovements`, `auditLogs` and TypeScript inferred types.
  - `src/domain/accounting-math.ts`:
    - `calculateCartTotals(items: Array<{ unitPrice: number; quantity: number }>): { lineTotals: number[]; totalAmount: number }`
    - `calculatePaymentChange(totalAmount: number, paidAmount: number, method: 'cash' | 'qris'): { paidAmount: number; changeAmount: number }`
    - `calculateDailyBookReconciliation(input: ReconciliationInput): ReconciliationResult`
    - `formatInvoiceNumber(bookDate: string, sequenceNumber: number): string`

- [ ] **Step 1: Create `package.json`, `tsconfig.json`, and `vitest.config.ts`**

```json
// package.json
{
  "name": "warung-pos-pembukuan",
  "version": "1.0.0",
  "private": true,
  "scripts": {
    "dev": "next dev",
    "build": "next build",
    "start": "next start",
    "test": "vitest run",
    "test:watch": "vitest"
  },
  "dependencies": {
    "bcryptjs": "^2.4.3",
    "date-fns": "^3.6.0",
    "drizzle-orm": "^0.36.0",
    "jose": "^5.9.6",
    "next": "^15.0.0",
    "pg": "^8.13.1",
    "react": "^19.0.0",
    "react-dom": "^19.0.0",
    "zod": "^3.23.8"
  },
  "devDependencies": {
    "@types/bcryptjs": "^2.4.6",
    "@types/node": "^22.0.0",
    "@types/pg": "^8.11.10",
    "@types/react": "^19.0.0",
    "@types/react-dom": "^19.0.0",
    "tailwindcss": "^3.4.15",
    "typescript": "^5.6.3",
    "vitest": "^2.1.5"
  }
}
```

```json
// tsconfig.json
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["dom", "dom.iterable", "esnext"],
    "allowJs": false,
    "skipLibCheck": true,
    "strict": true,
    "noEmit": true,
    "esModuleInterop": true,
    "module": "esnext",
    "moduleResolution": "bundler",
    "resolveJsonModule": true,
    "isolatedModules": true,
    "jsx": "preserve",
    "incremental": true,
    "paths": {
      "@/*": ["./src/*"]
    }
  },
  "include": ["next-env.d.ts", "**/*.ts", "**/*.tsx"],
  "exclude": ["node_modules"]
}
```

```ts
// vitest.config.ts
import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
});
```

- [ ] **Step 2: Write the failing unit tests in `tests/domain/accounting-math.test.ts`**

```ts
// tests/domain/accounting-math.test.ts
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
```

- [ ] **Step 3: Run Vitest to confirm tests fail before implementation**

Run: `npm install && npx vitest run tests/domain/accounting-math.test.ts`
Expected: FAIL with `Cannot find module '@/domain/accounting-math'`

- [ ] **Step 4: Implement `src/db/schema.ts` and `src/domain/accounting-math.ts`**

```ts
// src/db/schema.ts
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
```

```ts
// src/domain/accounting-math.ts
export interface CartCalcItem {
  unitPrice: number;
  quantity: number;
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
  const netIncomeAmount = totalSalesAmount - totalExpenseAmount;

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
```

- [ ] **Step 5: Run Vitest to verify Task 1 passes**

Run: `npx vitest run tests/domain/accounting-math.test.ts`
Expected: PASS (5 passed)

---

### Task 2: Authentication Module (4–6 Digit Cashier PIN, Brute-Force Protection, Owner Login & Idle Session Token)

**Files:**
- Create: `src/domain/auth/crypto.ts`
- Create: `src/domain/auth/rate-limit.ts`
- Create: `src/domain/auth/auth-service.ts`
- Test: `tests/domain/auth.test.ts`

**Interfaces:**
- Consumes: `User` role types (`'owner' | 'cashier'`) from `src/db/schema.ts`
- Produces:
  - `hashPin(pin: string): Promise<string>`, `verifyPin(pin: string, hash: string): Promise<boolean>`
  - `hashPassword(password: string): Promise<string>`, `verifyPassword(password: string, hash: string): Promise<boolean>`
  - `signSessionToken(payload: SessionPayload, secret: string): Promise<string>`, `verifySessionToken(token: string, secret: string): Promise<SessionPayload>`
  - `PinRateLimiter` class (`checkAllowed(key: string)`, `recordFailure(key: string)`, `reset(key: string)`)
  - `AuthService` class (`loginWithPin(pin: string, clientKey: string)`, `loginWithEmail(email: string, password: string)`)

- [ ] **Step 1: Write the failing tests in `tests/domain/auth.test.ts`**

```ts
// tests/domain/auth.test.ts
import { describe, expect, it } from 'vitest';
import { hashPin, hashPassword, signSessionToken, verifySessionToken } from '@/domain/auth/crypto';
import { PinRateLimiter } from '@/domain/auth/rate-limit';
import { AuthService, AuthUserRecord } from '@/domain/auth/auth-service';

describe('auth module', () => {
  it('validates 4-6 digit numeric format before hashing PIN', async () => {
    await expect(hashPin('12a4')).rejects.toThrow('PIN harus berupa 4 sampai 6 angka.');
    await expect(hashPin('123')).rejects.toThrow('PIN harus berupa 4 sampai 6 angka.');
    const hashed = await hashPin('123456');
    expect(hashed).toBeTruthy();
  });

  it('allows cashier login by 4-6 digit PIN and rejects wrong PIN', async () => {
    const pinHash = await hashPin('2468');
    const mockUsers: AuthUserRecord[] = [
      {
        id: 'u-cashier-1',
        name: 'Mbak Siti',
        role: 'cashier',
        email: null,
        passwordHash: null,
        pinHash,
        isActive: true,
      },
    ];
    const limiter = new PinRateLimiter(5, 60_000);
    const service = new AuthService(mockUsers, limiter, 'test-secret-key-minimum-32-chars!!');

    const res = await service.loginWithPin('2468', 'tablet-1');
    expect(res.user.name).toBe('Mbak Siti');
    expect(res.user.role).toBe('cashier');

    const verified = await verifySessionToken(res.token, 'test-secret-key-minimum-32-chars!!');
    expect(verified.userId).toBe('u-cashier-1');

    await expect(service.loginWithPin('9999', 'tablet-1')).rejects.toThrow(
      'PIN tidak dikenali. Silakan coba lagi.'
    );
  });

  it('locks PIN login after 5 consecutive failed attempts within 60 seconds', async () => {
    const pinHash = await hashPin('2468');
    const mockUsers: AuthUserRecord[] = [
      {
        id: 'u-cashier-1',
        name: 'Mbak Siti',
        role: 'cashier',
        email: null,
        passwordHash: null,
        pinHash,
        isActive: true,
      },
    ];
    const limiter = new PinRateLimiter(5, 60_000);
    const service = new AuthService(mockUsers, limiter, 'test-secret-key-minimum-32-chars!!');

    for (let i = 0; i < 5; i++) {
      await expect(service.loginWithPin('0000', 'tablet-1')).rejects.toThrow(
        'PIN tidak dikenali. Silakan coba lagi.'
      );
    }

    await expect(service.loginWithPin('2468', 'tablet-1')).rejects.toThrow(
      'Terlalu banyak percobaan PIN gagal. Tunggu 1 menit.'
    );
  });

  it('allows owner login via email and password', async () => {
    const passwordHash = await hashPassword('RahasiaOwner123');
    const mockUsers: AuthUserRecord[] = [
      {
        id: 'u-owner-1',
        name: 'Pak Budi (Owner)',
        role: 'owner',
        email: 'owner@warung.id',
        passwordHash,
        pinHash: null,
        isActive: true,
      },
    ];
    const limiter = new PinRateLimiter(5, 60_000);
    const service = new AuthService(mockUsers, limiter, 'test-secret-key-minimum-32-chars!!');

    const res = await service.loginWithEmail('owner@warung.id', 'RahasiaOwner123');
    expect(res.user.role).toBe('owner');
  });
});
```

- [ ] **Step 2: Run Vitest to confirm tests fail**

Run: `npx vitest run tests/domain/auth.test.ts`
Expected: FAIL with `Cannot find module '@/domain/auth/crypto'`

- [ ] **Step 3: Implement `src/domain/auth/crypto.ts`, `src/domain/auth/rate-limit.ts`, and `src/domain/auth/auth-service.ts`**

```ts
// src/domain/auth/crypto.ts
import bcrypt from 'bcryptjs';
import { SignJWT, jwtVerify } from 'jose';

export interface SessionPayload {
  userId: string;
  name: string;
  role: 'owner' | 'cashier';
}

const PIN_REGEX = /^\d{4,6}$/;

export async function hashPin(pin: string): Promise<string> {
  if (!PIN_REGEX.test(pin)) {
    throw new Error('PIN harus berupa 4 sampai 6 angka.');
  }
  return bcrypt.hash(pin, 10);
}

export async function verifyPin(pin: string, hash: string): Promise<boolean> {
  if (!PIN_REGEX.test(pin)) {
    return false;
  }
  return bcrypt.compare(pin, hash);
}

export async function hashPassword(password: string): Promise<string> {
  if (password.length < 6) {
    throw new Error('Password minimal 6 karakter.');
  }
  return bcrypt.hash(password, 10);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export async function signSessionToken(
  payload: SessionPayload,
  secret: string,
  expiresIn: string = '12h'
): Promise<string> {
  const key = new TextEncoder().encode(secret);
  return new SignJWT({ ...payload })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(key);
}

export async function verifySessionToken(
  token: string,
  secret: string
): Promise<SessionPayload> {
  const key = new TextEncoder().encode(secret);
  const { payload } = await jwtVerify(token, key);
  return {
    userId: String(payload.userId),
    name: String(payload.name),
    role: payload.role === 'owner' ? 'owner' : 'cashier',
  };
}
```

```ts
// src/domain/auth/rate-limit.ts
interface AttemptBucket {
  count: number;
  firstAttemptAt: number;
}

export class PinRateLimiter {
  private buckets = new Map<string, AttemptBucket>();

  constructor(
    private readonly maxAttempts = 5,
    private readonly windowMs = 60_000
  ) {}

  checkAllowed(key: string, now = Date.now()): void {
    const bucket = this.buckets.get(key);
    if (!bucket) return;

    if (now - bucket.firstAttemptAt > this.windowMs) {
      this.buckets.delete(key);
      return;
    }

    if (bucket.count >= this.maxAttempts) {
      throw new Error('Terlalu banyak percobaan PIN gagal. Tunggu 1 menit.');
    }
  }

  recordFailure(key: string, now = Date.now()): void {
    const bucket = this.buckets.get(key);
    if (!bucket || now - bucket.firstAttemptAt > this.windowMs) {
      this.buckets.set(key, { count: 1, firstAttemptAt: now });
      return;
    }
    bucket.count += 1;
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }
}
```

```ts
// src/domain/auth/auth-service.ts
import {
  SessionPayload,
  signSessionToken,
  verifyPassword,
  verifyPin,
} from './crypto';
import { PinRateLimiter } from './rate-limit';

export interface AuthUserRecord {
  id: string;
  name: string;
  role: 'owner' | 'cashier';
  email: string | null;
  passwordHash: string | null;
  pinHash: string | null;
  isActive: boolean;
}

export class AuthService {
  constructor(
    private readonly users: AuthUserRecord[],
    private readonly rateLimiter: PinRateLimiter,
    private readonly jwtSecret: string
  ) {}

  async loginWithPin(
    pin: string,
    clientKey: string
  ): Promise<{ user: SessionPayload; token: string }> {
    this.rateLimiter.checkAllowed(clientKey);

    const activePinUsers = this.users.filter((u) => u.isActive && u.pinHash);
    for (const candidate of activePinUsers) {
      const matched = await verifyPin(pin, candidate.pinHash!);
      if (matched) {
        this.rateLimiter.reset(clientKey);
        const sessionUser: SessionPayload = {
          userId: candidate.id,
          name: candidate.name,
          role: candidate.role,
        };
        const token = await signSessionToken(sessionUser, this.jwtSecret);
        return { user: sessionUser, token };
      }
    }

    this.rateLimiter.recordFailure(clientKey);
    throw new Error('PIN tidak dikenali. Silakan coba lagi.');
  }

  async loginWithEmail(
    email: string,
    password: string
  ): Promise<{ user: SessionPayload; token: string }> {
    const normalizedEmail = email.trim().toLowerCase();
    const candidate = this.users.find(
      (u) => u.isActive && u.email?.toLowerCase() === normalizedEmail
    );

    if (!candidate || !candidate.passwordHash) {
      throw new Error('Email atau password tidak sesuai.');
    }

    const valid = await verifyPassword(password, candidate.passwordHash);
    if (!valid) {
      throw new Error('Email atau password tidak sesuai.');
    }

    const sessionUser: SessionPayload = {
      userId: candidate.id,
      name: candidate.name,
      role: candidate.role,
    };
    const token = await signSessionToken(sessionUser, this.jwtSecret);
    return { user: sessionUser, token };
  }
}
```

- [ ] **Step 4: Run Vitest to verify Task 2 passes**

Run: `npx vitest run tests/domain/auth.test.ts`
Expected: PASS (4 passed)

---

### Task 3: Catalog Module (Categories, Visual Menu Items with `imageUrl`, Soft-Archive & Price AuditLog)

**Files:**
- Create: `src/domain/catalog/catalog-service.ts`
- Test: `tests/domain/catalog.test.ts`

**Interfaces:**
- Consumes: `SessionPayload` from `src/domain/auth/crypto.ts`
- Produces:
  - `CatalogService` with methods:
    - `createCategory(actor: SessionPayload, input: { name: string; sortOrder?: number })`
    - `createMenuItem(actor: SessionPayload, input: { categoryId: string; name: string; imageUrl?: string | null; salePrice: number; sortOrder?: number })`
    - `updateMenuItem(actor: SessionPayload, id: string, input: Partial<{ name: string; categoryId: string; imageUrl: string | null; salePrice: number; isActive: boolean }>)`
    - `listActiveMenuForPos()`
    - `getAuditLogs()`

- [ ] **Step 1: Write the failing tests in `tests/domain/catalog.test.ts`**

```ts
// tests/domain/catalog.test.ts
import { describe, expect, it } from 'vitest';
import { CatalogService } from '@/domain/catalog/catalog-service';
import { SessionPayload } from '@/domain/auth/crypto';

const ownerActor: SessionPayload = { userId: 'u-owner', name: 'Owner', role: 'owner' };
const cashierActor: SessionPayload = { userId: 'u-cashier', name: 'Kasir', role: 'cashier' };

describe('catalog-service', () => {
  it('allows owner to create category and visual menu items and forbids cashier', () => {
    const catalog = new CatalogService();
    const sotoCat = catalog.createCategory(ownerActor, { name: 'Soto & Makanan', sortOrder: 1 });
    const item = catalog.createMenuItem(ownerActor, {
      categoryId: sotoCat.id,
      name: 'Soto Ayam Kampung',
      imageUrl: '/images/menu/soto-ayam.jpg',
      salePrice: 15000,
    });

    expect(item.name).toBe('Soto Ayam Kampung');
    expect(item.imageUrl).toBe('/images/menu/soto-ayam.jpg');
    expect(item.salePrice).toBe(15000);

    expect(() =>
      catalog.createMenuItem(cashierActor, {
        categoryId: sotoCat.id,
        name: 'Es Jeruk',
        salePrice: 5000,
      })
    ).toThrow('Hanya Owner yang dapat mengelola menu.');
  });

  it('writes an AuditLog when menu price is updated and hides inactive items from POS', () => {
    const catalog = new CatalogService();
    const cat = catalog.createCategory(ownerActor, { name: 'Minuman' });
    const esTeh = catalog.createMenuItem(ownerActor, {
      categoryId: cat.id,
      name: 'Es Teh Manis',
      imageUrl: '/images/menu/es-teh.jpg',
      salePrice: 4000,
    });

    catalog.updateMenuItem(ownerActor, esTeh.id, { salePrice: 5000 });
    const logs = catalog.getAuditLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0].action).toBe('UPDATE_MENU_PRICE');
    expect(logs[0].beforeData).toContain('4000');
    expect(logs[0].afterData).toContain('5000');

    catalog.updateMenuItem(ownerActor, esTeh.id, { isActive: false });
    expect(catalog.listActiveMenuForPos()).toHaveLength(0);
  });
});
```

- [ ] **Step 2: Run Vitest to verify tests fail**

Run: `npx vitest run tests/domain/catalog.test.ts`
Expected: FAIL with `Cannot find module '@/domain/catalog/catalog-service'`

- [ ] **Step 3: Implement `src/domain/catalog/catalog-service.ts`**

```ts
// src/domain/catalog/catalog-service.ts
import crypto from 'crypto';
import { SessionPayload } from '@/domain/auth/crypto';

export interface CategoryRecord {
  id: string;
  name: string;
  sortOrder: number;
  isActive: boolean;
}

export interface MenuItemRecord {
  id: string;
  categoryId: string;
  name: string;
  imageUrl: string | null;
  salePrice: number;
  sortOrder: number;
  isActive: boolean;
}

export interface AuditLogEntry {
  id: string;
  actorUserId: string;
  action: string;
  entityType: string;
  entityId: string;
  beforeData: string | null;
  afterData: string | null;
  createdAt: Date;
}

export class CatalogService {
  private categories: CategoryRecord[] = [];
  private menuItems: MenuItemRecord[] = [];
  private auditLogs: AuditLogEntry[] = [];

  private assertOwner(actor: SessionPayload): void {
    if (actor.role !== 'owner') {
      throw new Error('Hanya Owner yang dapat mengelola menu.');
    }
  }

  createCategory(
    actor: SessionPayload,
    input: { name: string; sortOrder?: number }
  ): CategoryRecord {
    this.assertOwner(actor);
    const trimmed = input.name.trim();
    if (!trimmed) {
      throw new Error('Nama kategori wajib diisi.');
    }
    const record: CategoryRecord = {
      id: crypto.randomUUID(),
      name: trimmed,
      sortOrder: input.sortOrder ?? 0,
      isActive: true,
    };
    this.categories.push(record);
    return record;
  }

  createMenuItem(
    actor: SessionPayload,
    input: {
      categoryId: string;
      name: string;
      imageUrl?: string | null;
      salePrice: number;
      sortOrder?: number;
    }
  ): MenuItemRecord {
    this.assertOwner(actor);
    const category = this.categories.find((c) => c.id === input.categoryId);
    if (!category) {
      throw new Error('Kategori tidak ditemukan.');
    }
    if (!Number.isInteger(input.salePrice) || input.salePrice <= 0) {
      throw new Error('Harga jual wajib diisi.');
    }

    const record: MenuItemRecord = {
      id: crypto.randomUUID(),
      categoryId: input.categoryId,
      name: input.name.trim(),
      imageUrl: input.imageUrl ?? null,
      salePrice: input.salePrice,
      sortOrder: input.sortOrder ?? 0,
      isActive: true,
    };
    this.menuItems.push(record);
    return record;
  }

  updateMenuItem(
    actor: SessionPayload,
    id: string,
    patch: Partial<{
      name: string;
      categoryId: string;
      imageUrl: string | null;
      salePrice: number;
      isActive: boolean;
    }>
  ): MenuItemRecord {
    this.assertOwner(actor);
    const item = this.menuItems.find((m) => m.id === id);
    if (!item) {
      throw new Error('Item menu tidak ditemukan.');
    }

    if (patch.salePrice !== undefined && patch.salePrice !== item.salePrice) {
      if (!Number.isInteger(patch.salePrice) || patch.salePrice <= 0) {
        throw new Error('Harga jual wajib diisi.');
      }
      this.auditLogs.push({
        id: crypto.randomUUID(),
        actorUserId: actor.userId,
        action: 'UPDATE_MENU_PRICE',
        entityType: 'MenuItem',
        entityId: item.id,
        beforeData: JSON.stringify({ name: item.name, salePrice: item.salePrice }),
        afterData: JSON.stringify({ name: patch.name ?? item.name, salePrice: patch.salePrice }),
        createdAt: new Date(),
      });
      item.salePrice = patch.salePrice;
    }

    if (patch.name !== undefined) item.name = patch.name.trim();
    if (patch.categoryId !== undefined) item.categoryId = patch.categoryId;
    if (patch.imageUrl !== undefined) item.imageUrl = patch.imageUrl;
    if (patch.isActive !== undefined) item.isActive = patch.isActive;

    return item;
  }

  getMenuItemById(id: string): { item: MenuItemRecord; categoryName: string } {
    const item = this.menuItems.find((m) => m.id === id);
    if (!item) {
      throw new Error('Item menu tidak ditemukan.');
    }
    const category = this.categories.find((c) => c.id === item.categoryId);
    return {
      item,
      categoryName: category?.name ?? 'Umum',
    };
  }

  listActiveMenuForPos(): Array<MenuItemRecord & { categoryName: string }> {
    return this.menuItems
      .filter((m) => m.isActive)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((m) => {
        const category = this.categories.find((c) => c.id === m.categoryId);
        return { ...m, categoryName: category?.name ?? 'Umum' };
      });
  }

  listCategories(): CategoryRecord[] {
    return [...this.categories].sort((a, b) => a.sortOrder - b.sortOrder);
  }

  getAuditLogs(): AuditLogEntry[] {
    return [...this.auditLogs];
  }
}
```

- [ ] **Step 4: Run Vitest to verify Task 3 passes**

Run: `npx vitest run tests/domain/catalog.test.ts`
Expected: PASS (2 passed)

---

### Task 4: DailyBook, CashMovement & POS Transaction Lifecycle (Open Book, Visual Checkout, Expense Entry, End-of-Day Closing & Audit)

**Files:**
- Create: `src/domain/warung-ledger-service.ts`
- Test: `tests/domain/warung-ledger.test.ts`

**Interfaces:**
- Consumes:
  - `calculateCartTotals`, `calculatePaymentChange`, `calculateDailyBookReconciliation`, `formatInvoiceNumber` from `src/domain/accounting-math.ts`
  - `CatalogService` from `src/domain/catalog/catalog-service.ts`
  - `SessionPayload` from `src/domain/auth/crypto.ts`
- Produces:
  - `WarungLedgerService`:
    - `openDailyBook(actor: SessionPayload, input: { bookDate: string; openingCashAmount: number })`
    - `recordTransaction(actor: SessionPayload, input: { bookId: string; paymentMethod: 'cash' | 'qris'; paidAmount: number; items: Array<{ menuItemId: string; quantity: number }>; notes?: string })`
    - `recordCashMovement(actor: SessionPayload, input: { bookId: string; type: 'cash_in' | 'cash_out'; source: 'cash_drawer' | 'qris_bank'; category: 'belanja_bahan' | 'operasional' | 'modal_tambahan' | 'lainnya'; amount: number; notes: string })`
    - `cancelTransaction(actor: SessionPayload, input: { transactionId: string; cancelReason: string })`
    - `closeDailyBook(actor: SessionPayload, input: { bookId: string; actualCashCounted: number; actualQrisCounted: number; closingNotes?: string })`
    - `reopenDailyBook(actor: SessionPayload, input: { bookId: string; reason: string })`
    - `getMenuSalesReport(bookId: string)`

- [ ] **Step 1: Write the failing comprehensive integration tests in `tests/domain/warung-ledger.test.ts`**

```ts
// tests/domain/warung-ledger.test.ts
import { describe, expect, it } from 'vitest';
import { CatalogService } from '@/domain/catalog/catalog-service';
import { WarungLedgerService } from '@/domain/warung-ledger-service';
import { SessionPayload } from '@/domain/auth/crypto';

const owner: SessionPayload = { userId: 'u-owner', name: 'Pak Owner', role: 'owner' };
const cashier: SessionPayload = { userId: 'u-cashier', name: 'Mbak Kasir', role: 'cashier' };

function setupWarung() {
  const catalog = new CatalogService();
  const catMakanan = catalog.createCategory(owner, { name: 'Soto & Makanan', sortOrder: 1 });
  const catMinuman = catalog.createCategory(owner, { name: 'Minuman', sortOrder: 2 });

  const soto = catalog.createMenuItem(owner, {
    categoryId: catMakanan.id,
    name: 'Soto Ayam',
    imageUrl: '/images/soto.jpg',
    salePrice: 15000,
  });
  const esTeh = catalog.createMenuItem(owner, {
    categoryId: catMinuman.id,
    name: 'Es Teh',
    imageUrl: '/images/esteh.jpg',
    salePrice: 4000,
  });

  const ledger = new WarungLedgerService(catalog);
  return { catalog, ledger, soto, esTeh };
}

describe('WarungLedgerService (POS + CashMovement + Tutup Buku + Rekap Menu)', () => {
  it('runs full daily warung cycle: open book -> sales (Cash & QRIS) -> expense -> cancel -> close book & audit', () => {
    const { catalog, ledger, soto, esTeh } = setupWarung();

    // 1. Kasir buka buku harian dengan uang kembalian awal Rp100.000
    const book = ledger.openDailyBook(cashier, {
      bookDate: '2026-10-23',
      openingCashAmount: 100000,
    });
    expect(book.status).toBe('open');

    // 2. Transaksi 1 (Cash): 2 Soto (30.000) + 2 Es Teh (8.000) = 38.000, bayar 50.000, kembali 12.000
    const trx1 = ledger.recordTransaction(cashier, {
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
    const trx2 = ledger.recordTransaction(cashier, {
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
    const trx3 = ledger.recordTransaction(cashier, {
      bookId: book.id,
      paymentMethod: 'cash',
      paidAmount: 15000,
      items: [{ menuItemId: soto.id, quantity: 1 }],
    });

    expect(() =>
      ledger.cancelTransaction(cashier, {
        transactionId: trx3.id,
        cancelReason: 'Salah pencet',
      })
    ).toThrow('Hanya Owner yang dapat membatalkan transaksi.');

    ledger.cancelTransaction(owner, {
      transactionId: trx3.id,
      cancelReason: 'Pelanggan batal pesan tambahan',
    });

    // 5. Ubah harga Soto di siang hari jadi 18.000 -> pastikan histori trx1 & trx2 tetap 15.000!
    catalog.updateMenuItem(owner, soto.id, { salePrice: 18000 });

    // 6. Catat Kas Keluar (Belanja Bahan & Es Batu dari Laci Tunai: Rp25.000)
    ledger.recordCashMovement(cashier, {
      bookId: book.id,
      type: 'cash_out',
      source: 'cash_drawer',
      category: 'belanja_bahan',
      amount: 25000,
      notes: 'Beli daun bawang, jeruk nipis & es batu',
    });

    // 7. Cek Rekap Penjualan per Menu (Hanya trx1 & trx2 yang paid):
    // Soto: 2 + 3 = 5 porsi (Rp75.000), Es Teh: 2 + 1 = 3 gelas (Rp12.000)
    const menuReport = ledger.getMenuSalesReport(book.id);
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
    expect(() =>
      ledger.closeDailyBook(cashier, {
        bookId: book.id,
        actualCashCounted: 112000,
        actualQrisCounted: 49000,
      })
    ).toThrow('Wajib mengisi catatan penjelasan karena terdapat selisih uang.');

    const closedBook = ledger.closeDailyBook(cashier, {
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

    // 9. Pastikan buku yang sudah closed menolak transaksi baru
    expect(() =>
      ledger.recordTransaction(cashier, {
        bookId: book.id,
        paymentMethod: 'cash',
        paidAmount: 20000,
        items: [{ menuItemId: soto.id, quantity: 1 }],
      })
    ).toThrow('Buku hari ini sudah ditutup. Hubungi Owner jika perlu membuka kembali buku.');
  });
});
```

- [ ] **Step 2: Run Vitest to confirm tests fail**

Run: `npx vitest run tests/domain/warung-ledger.test.ts`
Expected: FAIL with `Cannot find module '@/domain/warung-ledger-service'`

- [ ] **Step 3: Implement `src/domain/warung-ledger-service.ts`**

```ts
// src/domain/warung-ledger-service.ts
import crypto from 'crypto';
import {
  calculateCartTotals,
  calculateDailyBookReconciliation,
  calculatePaymentChange,
  formatInvoiceNumber,
} from './accounting-math';
import { SessionPayload } from './auth/crypto';
import { AuditLogEntry, CatalogService } from './catalog/catalog-service';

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

export class WarungLedgerService {
  private books: DailyBookRecord[] = [];
  private transactions: TransactionRecord[] = [];
  private cashMovements: CashMovementRecord[] = [];
  private auditLogs: AuditLogEntry[] = [];

  constructor(private readonly catalog: CatalogService) {}

  openDailyBook(
    actor: SessionPayload,
    input: { bookDate: string; openingCashAmount: number }
  ): DailyBookRecord {
    const existingOpen = this.books.find((b) => b.status === 'open');
    if (existingOpen) {
      throw new Error('Masih ada buku harian yang berstatus aktif (open).');
    }
    const existingDate = this.books.find((b) => b.bookDate === input.bookDate);
    if (existingDate) {
      throw new Error(`Buku untuk tanggal ${input.bookDate} sudah dibuat.`);
    }
    if (!Number.isInteger(input.openingCashAmount) || input.openingCashAmount < 0) {
      throw new Error('Modal uang kembalian awal tidak boleh negatif.');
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

    this.books.push(book);
    this.auditLogs.push({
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

  private getOpenBookOrThrow(bookId: string): DailyBookRecord {
    const book = this.books.find((b) => b.id === bookId);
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

  recordTransaction(
    actor: SessionPayload,
    input: {
      bookId: string;
      paymentMethod: 'cash' | 'qris';
      paidAmount: number;
      items: Array<{ menuItemId: string; quantity: number }>;
      notes?: string;
    }
  ): TransactionRecord {
    const book = this.getOpenBookOrThrow(input.bookId);

    const resolvedSnapshots = input.items.map((entry) => {
      const { item, categoryName } = this.catalog.getMenuItemById(entry.menuItemId);
      if (!item.isActive) {
        throw new Error(`Menu ${item.name} sedang tidak aktif.`);
      }
      return {
        menuItemId: item.id,
        itemNameSnapshot: item.name,
        categoryNameSnapshot: categoryName,
        unitPriceSnapshot: item.salePrice,
        quantity: entry.quantity,
      };
    });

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

    const seq =
      this.transactions.filter((t) => t.dailyBookId === book.id).length + 1;
    const invoiceNumber = formatInvoiceNumber(book.bookDate, seq);
    const txId = crypto.randomUUID();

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

    const trx: TransactionRecord = {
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
      createdAt: new Date(),
      cancelledAt: null,
      cancelledByUserId: null,
      cancelReason: null,
      items,
    };

    this.transactions.push(trx);
    this.recalculateLiveTotals(book);
    return trx;
  }

  cancelTransaction(
    actor: SessionPayload,
    input: { transactionId: string; cancelReason: string }
  ): TransactionRecord {
    if (actor.role !== 'owner') {
      throw new Error('Hanya Owner yang dapat membatalkan transaksi.');
    }
    const reason = input.cancelReason.trim();
    if (!reason) {
      throw new Error('Alasan pembatalan wajib diisi.');
    }

    const trx = this.transactions.find((t) => t.id === input.transactionId);
    if (!trx) {
      throw new Error('Transaksi tidak ditemukan.');
    }
    const book = this.getOpenBookOrThrow(trx.dailyBookId);

    trx.status = 'cancelled';
    trx.cancelledAt = new Date();
    trx.cancelledByUserId = actor.userId;
    trx.cancelReason = reason;

    this.recalculateLiveTotals(book);
    this.auditLogs.push({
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

  recordCashMovement(
    actor: SessionPayload,
    input: {
      bookId: string;
      type: 'cash_in' | 'cash_out';
      source: 'cash_drawer' | 'qris_bank';
      category: 'belanja_bahan' | 'operasional' | 'modal_tambahan' | 'lainnya';
      amount: number;
      notes: string;
    }
  ): CashMovementRecord {
    const book = this.getOpenBookOrThrow(input.bookId);
    if (!Number.isInteger(input.amount) || input.amount <= 0) {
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

    this.cashMovements.push(movement);
    this.recalculateLiveTotals(book);
    this.auditLogs.push({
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

  private computeBookAggregates(book: DailyBookRecord) {
    const paidTx = this.transactions.filter(
      (t) => t.dailyBookId === book.id && t.status === 'paid'
    );
    const movements = this.cashMovements.filter((m) => m.dailyBookId === book.id);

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

    const totalExpenseOut = movements
      .filter((m) => m.type === 'cash_out')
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

  private recalculateLiveTotals(book: DailyBookRecord): void {
    const agg = this.computeBookAggregates(book);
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
  }

  closeDailyBook(
    actor: SessionPayload,
    input: {
      bookId: string;
      actualCashCounted: number;
      actualQrisCounted: number;
      closingNotes?: string;
    }
  ): DailyBookRecord {
    const book = this.getOpenBookOrThrow(input.bookId);
    const agg = this.computeBookAggregates(book);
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

    this.auditLogs.push({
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

  reopenDailyBook(
    actor: SessionPayload,
    input: { bookId: string; reason: string }
  ): DailyBookRecord {
    if (actor.role !== 'owner') {
      throw new Error('Hanya Owner yang dapat membuka kembali buku yang sudah ditutup.');
    }
    const reason = input.reason.trim();
    if (!reason) {
      throw new Error('Alasan pembukaan kembali buku wajib diisi.');
    }
    const book = this.books.find((b) => b.id === input.bookId);
    if (!book) {
      throw new Error('Buku harian tidak ditemukan.');
    }
    book.status = 'open';
    this.auditLogs.push({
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

  getMenuSalesReport(bookId: string): MenuSalesSummaryRow[] {
    const paidTx = this.transactions.filter(
      (t) => t.dailyBookId === bookId && t.status === 'paid'
    );
    const map = new Map<string, MenuSalesSummaryRow>();

    for (const tx of paidTx) {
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

  getBookById(bookId: string): DailyBookRecord | undefined {
    return this.books.find((b) => b.id === bookId);
  }

  listTransactions(bookId: string): TransactionRecord[] {
    return this.transactions.filter((t) => t.dailyBookId === bookId);
  }

  listCashMovements(bookId: string): CashMovementRecord[] {
    return this.cashMovements.filter((m) => m.dailyBookId === bookId);
  }

  getAuditLogs(): AuditLogEntry[] {
    return [...this.auditLogs];
  }
}
```

- [ ] **Step 4: Run Vitest to verify Task 4 passes**

Run: `npx vitest run tests/domain/warung-ledger.test.ts`
Expected: PASS (1 comprehensive lifecycle test passed)

---

### Task 5: Inactivity Auto-Logout Logic & Cart Preservation Helper

**Files:**
- Create: `src/domain/auth/idle-timer.ts`
- Test: `tests/domain/idle-timer.test.ts`

**Interfaces:**
- Consumes: none
- Produces:
  - `IdleSessionGuard` class (`recordActivity(now?: number)`, `checkExpired(now?: number): boolean`, `getRemainingMs(now?: number): number`)

- [ ] **Step 1: Write the failing test in `tests/domain/idle-timer.test.ts`**

```ts
// tests/domain/idle-timer.test.ts
import { describe, expect, it } from 'vitest';
import { IdleSessionGuard } from '@/domain/auth/idle-timer';

describe('IdleSessionGuard (Auto-Logout Kasir)', () => {
  it('expires after 3 minutes (180,000 ms) of inactivity and resets on activity', () => {
    const guard = new IdleSessionGuard(3 * 60 * 1000, 1_000_000);
    expect(guard.checkExpired(1_100_000)).toBe(false);
    expect(guard.checkExpired(1_180_001)).toBe(true);

    guard.recordActivity(1_150_000);
    expect(guard.checkExpired(1_300_000)).toBe(false);
    expect(guard.checkExpired(1_330_001)).toBe(true);
  });
});
```

- [ ] **Step 2: Run Vitest to verify test fails**

Run: `npx vitest run tests/domain/idle-timer.test.ts`
Expected: FAIL with `Cannot find module '@/domain/auth/idle-timer'`

- [ ] **Step 3: Implement `src/domain/auth/idle-timer.ts`**

```ts
// src/domain/auth/idle-timer.ts
export class IdleSessionGuard {
  private lastActivityAt: number;

  constructor(
    private readonly timeoutMs: number = 3 * 60 * 1000,
    initialTimestamp: number = Date.now()
  ) {
    this.lastActivityAt = initialTimestamp;
  }

  recordActivity(now: number = Date.now()): void {
    this.lastActivityAt = now;
  }

  checkExpired(now: number = Date.now()): boolean {
    return now - this.lastActivityAt > this.timeoutMs;
  }

  getRemainingMs(now: number = Date.now()): number {
    return Math.max(0, this.timeoutMs - (now - this.lastActivityAt));
  }
}
```

- [ ] **Step 4: Run Vitest to verify Task 5 passes**

Run: `npx vitest run tests/domain/idle-timer.test.ts`
Expected: PASS

---

### Task 6: Application Store, API Endpoints, PIN Login Screen, Visual POS Screen, Closing Book Screen & Owner Dashboard

**Files:**
- Create: `src/server/warung-store.ts`
- Create: `src/components/IdleTimeoutProvider.tsx`
- Create: `src/app/layout.tsx`
- Create: `src/app/page.tsx`
- Create: `src/app/api/warung/route.ts`
- Test: `tests/server/warung-store.test.ts`

**Interfaces:**
- Consumes: `CatalogService`, `WarungLedgerService`, `AuthService`, `IdleSessionGuard`
- Produces:
  - Seeded interactive Warung store with Soto Ayam (`Rp15.000`), Soto Daging (`Rp20.000`), Sate Telur Puyuh (`Rp4.000`), Tempe Goreng (`Rp2.000`), Kerupuk Kaleng (`Rp2.000`), Es Teh Manis (`Rp4.000`), Es Jeruk (`Rp6.000`), Kopi Hitam (`Rp5.000`), default Cashier PIN `1234`, and Owner PIN `9999` / `owner@warung.id`.
  - Complete responsive UI covering:
    1. **Layar PIN Kasir & Auto-Logout 3 Menit**
    2. **Layar Kasir Visual (Kartu Gambar Menu + Kuantitas + Cash/QRIS)**
    3. **Layar Kas Masuk/Keluar & Tutup Buku Harian (`DailyBook` Reconciliation)**
    4. **Dashboard Owner (Rekap Porsi Terjual per Menu, Keuntungan Bersih, Kelola Menu, & Audit Jejak)**

- [ ] **Step 1: Write the failing test in `tests/server/warung-store.test.ts`**

```ts
// tests/server/warung-store.test.ts
import { describe, expect, it } from 'vitest';
import { createSeededWarungApp } from '@/server/warung-store';

describe('createSeededWarungApp', () => {
  it('initializes default Soto & Minuman visual menu items, Cashier PIN 1234, and active DailyBook', async () => {
    const app = await createSeededWarungApp();
    const cashierSession = await app.auth.loginWithPin('1234', 'test-device');
    expect(cashierSession.user.role).toBe('cashier');

    const activeMenu = app.catalog.listActiveMenuForPos();
    expect(activeMenu.length).toBeGreaterThanOrEqual(6);
    expect(activeMenu.some((m) => m.name.includes('Soto'))).toBe(true);
  });
});
```

- [ ] **Step 2: Run Vitest to confirm test fails**

Run: `npx vitest run tests/server/warung-store.test.ts`
Expected: FAIL with `Cannot find module '@/server/warung-store'`

- [ ] **Step 3: Implement `src/server/warung-store.ts`, `src/components/IdleTimeoutProvider.tsx`, `src/app/api/warung/route.ts`, and `src/app/page.tsx`**

```ts
// src/server/warung-store.ts
import { AuthService, AuthUserRecord } from '@/domain/auth/auth-service';
import { hashPassword, hashPin, SessionPayload } from '@/domain/auth/crypto';
import { PinRateLimiter } from '@/domain/auth/rate-limit';
import { CatalogService } from '@/domain/catalog/catalog-service';
import { WarungLedgerService } from '@/domain/warung-ledger-service';

export async function createSeededWarungApp() {
  const ownerPinHash = await hashPin('9999');
  const cashierPinHash = await hashPin('1234');
  const ownerPassHash = await hashPassword('owner123');

  const users: AuthUserRecord[] = [
    {
      id: 'u-owner-1',
      name: 'Mak Enot (Owner)',
      role: 'owner',
      email: 'owner@warungmakenot.id',
      passwordHash: ownerPassHash,
      pinHash: ownerPinHash,
      isActive: true,
    },
    {
      id: 'u-cashier-1',
      name: 'Kasir Warung Mak Enot',
      role: 'cashier',
      email: null,
      passwordHash: null,
      pinHash: cashierPinHash,
      isActive: true,
    },
  ];

  const limiter = new PinRateLimiter(5, 60_000);
  const auth = new AuthService(
    users,
    limiter,
    process.env.AUTH_SECRET ?? 'warung-enot-secret-key-minimum-32-chars!!'
  );

  const catalog = new CatalogService();
  const ownerSession: SessionPayload = {
    userId: 'u-owner-1',
    name: 'Ibu Enot (Owner)',
    role: 'owner',
  };

  const catSoto = catalog.createCategory(ownerSession, {
    name: 'Soto & Makanan',
    sortOrder: 1,
  });
  const catMinuman = catalog.createCategory(ownerSession, {
    name: 'Minuman',
    sortOrder: 2,
  });
  const catLauk = catalog.createCategory(ownerSession, {
    name: 'Lauk & Tambahan',
    sortOrder: 3,
  });

  catalog.createMenuItem(ownerSession, {
    categoryId: catSoto.id,
    name: 'Soto Ayam Kampung',
    imageUrl: '🍲',
    salePrice: 15000,
    sortOrder: 1,
  });
  catalog.createMenuItem(ownerSession, {
    categoryId: catSoto.id,
    name: 'Soto Daging Sapi',
    imageUrl: '🥣',
    salePrice: 20000,
    sortOrder: 2,
  });
  catalog.createMenuItem(ownerSession, {
    categoryId: catSoto.id,
    name: 'Nasi Putih',
    imageUrl: '🍚',
    salePrice: 4000,
    sortOrder: 3,
  });
  catalog.createMenuItem(ownerSession, {
    categoryId: catMinuman.id,
    name: 'Es Teh Manis',
    imageUrl: '🧊',
    salePrice: 4000,
    sortOrder: 4,
  });
  catalog.createMenuItem(ownerSession, {
    categoryId: catMinuman.id,
    name: 'Es Jeruk Peras',
    imageUrl: '🍊',
    salePrice: 6000,
    sortOrder: 5,
  });
  catalog.createMenuItem(ownerSession, {
    categoryId: catMinuman.id,
    name: 'Kopi Hitam Panas',
    imageUrl: '☕',
    salePrice: 5000,
    sortOrder: 6,
  });
  catalog.createMenuItem(ownerSession, {
    categoryId: catLauk.id,
    name: 'Sate Telur Puyuh',
    imageUrl: '🍢',
    salePrice: 4000,
    sortOrder: 7,
  });
  catalog.createMenuItem(ownerSession, {
    categoryId: catLauk.id,
    name: 'Tempe / Mendoan',
    imageUrl: '🍘',
    salePrice: 2000,
    sortOrder: 8,
  });
  catalog.createMenuItem(ownerSession, {
    categoryId: catLauk.id,
    name: 'Kerupuk Kaleng',
    imageUrl: '🥠',
    salePrice: 2000,
    sortOrder: 9,
  });

  const ledger = new WarungLedgerService(catalog);
  const today = new Date().toISOString().slice(0, 10);
  const activeBook = ledger.openDailyBook(ownerSession, {
    bookDate: today,
    openingCashAmount: 100000,
  });

  return { auth, catalog, ledger, activeBook };
}
```

- [ ] **Step 4: Run Vitest across the entire test suite**

Run: `npx vitest run`
Expected: PASS (All 5 test suites passing)
