// tests/server/warung-store.test.ts
import { describe, expect, it, beforeEach, vi } from 'vitest';
import { InMemoryRepository } from '../helpers/in-memory-repo';

// Mock FirestoreRepository dengan in-memory implementation supaya test
// integrasi jalan tanpa kredensial/emulator Firebase.
vi.mock('@/server/firestore-repository', async () => {
  const { InMemoryRepository } = await import('../helpers/in-memory-repo');
  return {
    FirestoreRepository: InMemoryRepository,
  };
});

// Sediakan AUTH_SECRET untuk test
process.env.AUTH_SECRET = 'test-secret-key-minimum-32-chars!!';

import {
  getWarungApp,
  resetWarungAppSingleton,
} from '@/server/warung-store';
import { GET, POST } from '@/app/api/warung/route';

describe('createWarungApp (seeded)', () => {
  it('initializes default menu items, Cashier PIN 1234, Owner PIN 9999 & Email', async () => {
    const app = await getWarungApp();
    const cashierSession = await app.auth.loginWithPin('1234', 'test-device');
    expect(cashierSession.user.role).toBe('cashier');
    expect(cashierSession.user.name).toBe('Kasir Warung Mak Enot');

    const ownerPinSession = await app.auth.loginWithPin('9999', 'test-device-2');
    expect(ownerPinSession.user.role).toBe('owner');
    expect(ownerPinSession.user.name).toBe('Mak Enot (Owner)');

    const ownerEmailSession = await app.auth.loginWithEmail(
      'owner@warungmakenot.id',
      'owner123'
    );
    expect(ownerEmailSession.user.role).toBe('owner');

    const activeMenu = await app.catalog.listActiveMenuForPos();
    expect(activeMenu.length).toBe(9);
    expect(activeMenu.some((m) => m.name === 'Soto Ayam Kampung' && m.salePrice === 15000)).toBe(true);
    expect(activeMenu.some((m) => m.name === 'Soto Daging Sapi' && m.salePrice === 20000)).toBe(true);
    expect(activeMenu.some((m) => m.name === 'Nasi Putih' && m.salePrice === 4000)).toBe(true);
    expect(activeMenu.some((m) => m.name === 'Es Teh Manis' && m.salePrice === 4000)).toBe(true);
    expect(activeMenu.some((m) => m.name === 'Es Jeruk Peras' && m.salePrice === 6000)).toBe(true);
    expect(activeMenu.some((m) => m.name === 'Kopi Hitam Panas' && m.salePrice === 5000)).toBe(true);
    expect(activeMenu.some((m) => m.name === 'Sate Telur Puyuh' && m.salePrice === 4000)).toBe(true);
    expect(activeMenu.some((m) => m.name === 'Tempe / Mendoan' && m.salePrice === 2000)).toBe(true);
    expect(activeMenu.some((m) => m.name === 'Kerupuk Kaleng' && m.salePrice === 2000)).toBe(true);
  });
});

describe('/api/warung API route', () => {
  beforeEach(async () => {
    resetWarungAppSingleton();
    await getWarungApp();
  });

  it('handles PIN login, POS checkout, cash movement, menuSalesReport, and closeBook via API', async () => {
    // 1. Login with Cashier PIN 1234
    const loginReq = new Request('http://localhost:3000/api/warung', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'loginPin', pin: '1234' }),
    });
    const loginRes = await POST(loginReq);
    expect(loginRes.status).toBe(200);
    const loginData = await loginRes.json();
    expect(loginData.user.role).toBe('cashier');
    expect(loginData.token).toBeTruthy();

    const token = loginData.token as string;
    const authHeaders = {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    };

    // 2. GET initial state
    const getReq1 = new Request('http://localhost:3000/api/warung', {
      method: 'GET',
      headers: authHeaders,
    });
    const getRes1 = await GET(getReq1);
    expect(getRes1.status).toBe(200);
    const state1 = await getRes1.json();
    expect(state1.user.role).toBe('cashier');
    expect(state1.activeMenu.length).toBe(9);
    const bookId = state1.currentBook.id as string;
    const sotoAyam = state1.activeMenu.find((m: { name: string }) => m.name === 'Soto Ayam Kampung');
    const esTeh = state1.activeMenu.find((m: { name: string }) => m.name === 'Es Teh Manis');

    // 3. Checkout a Cash transaction: 2 Soto Ayam (30.000) + 2 Es Teh (8.000) = 38.000, paid 50.000 -> change 12.000
    const checkoutReq = new Request('http://localhost:3000/api/warung', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        action: 'checkout',
        bookId,
        paymentMethod: 'cash',
        paidAmount: 50000,
        items: [
          { menuItemId: sotoAyam.id, quantity: 2 },
          { menuItemId: esTeh.id, quantity: 2 },
        ],
      }),
    });
    const checkoutRes = await POST(checkoutReq);
    expect(checkoutRes.status).toBe(200);
    const checkoutData = await checkoutRes.json();
    expect(checkoutData.transaction.totalAmount).toBe(38000);
    expect(checkoutData.transaction.changeAmount).toBe(12000);
    // Invoice number sequential from Firestore-style counter
    expect(checkoutData.transaction.invoiceNumber).toBe(
      `INV-${state1.currentBook.bookDate.replace(/-/g, '')}-0001`
    );

    // 4. Record cash movement (Belanja bahan Rp15.000 from cash_drawer)
    const cashMoveReq = new Request('http://localhost:3000/api/warung', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        action: 'recordCashMovement',
        bookId,
        type: 'cash_out',
        source: 'cash_drawer',
        category: 'belanja_bahan',
        amount: 15000,
        notes: 'Beli daun bawang dan jeruk nipis',
      }),
    });
    const cashMoveRes = await POST(cashMoveReq);
    expect(cashMoveRes.status).toBe(200);

    // 5. Verify menuSalesReport and live reconciliation via GET
    const getReq2 = new Request('http://localhost:3000/api/warung', {
      method: 'GET',
      headers: authHeaders,
    });
    const state2 = await (await GET(getReq2)).json();
    expect(state2.currentBook.expectedCashAmount).toBe(100000 + 38000 - 15000); // 123000
    expect(state2.currentBook.netIncomeAmount).toBe(38000 - 15000); // 23000
    expect(state2.menuSalesReport).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ itemName: 'Soto Ayam Kampung', quantitySold: 2, totalRevenue: 30000 }),
        expect.objectContaining({ itemName: 'Es Teh Manis', quantitySold: 2, totalRevenue: 8000 }),
      ])
    );

    // 6. Close book with discrepancy without notes -> should fail with 400
    const closeBadReq = new Request('http://localhost:3000/api/warung', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        action: 'closeBook',
        bookId,
        actualCashCounted: 120000,
        actualQrisCounted: 0,
        closingNotes: '',
      }),
    });
    const closeBadRes = await POST(closeBadReq);
    expect(closeBadRes.status).toBe(400);
    const closeBadErr = await closeBadRes.json();
    expect(closeBadErr.error).toContain('Wajib mengisi catatan penjelasan');

    // 7. Close book with exact count
    const closeOkReq = new Request('http://localhost:3000/api/warung', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        action: 'closeBook',
        bookId,
        actualCashCounted: 123000,
        actualQrisCounted: 0,
      }),
    });
    const closeOkRes = await POST(closeOkReq);
    expect(closeOkRes.status).toBe(200);
    const closeOkData = await closeOkRes.json();
    expect(closeOkData.book.status).toBe('closed');
    expect(closeOkData.book.cashDifference).toBe(0);
  });

  it('rejects NaN paidAmount at the API boundary', async () => {
    const loginRes = await POST(
      new Request('http://localhost:3000/api/warung', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'loginPin', pin: '1234' }),
      })
    );
    const { token } = await loginRes.json();
    const authHeaders = {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    };
    const state = await (
      await GET(new Request('http://localhost:3000/api/warung', { method: 'GET', headers: authHeaders }))
    ).json();

    const badRes = await POST(
      new Request('http://localhost:3000/api/warung', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          action: 'checkout',
          bookId: state.currentBook.id,
          paymentMethod: 'cash',
          paidAmount: 'abc',
          items: [],
        }),
      })
    );
    expect(badRes.status).toBe(400);
    const badErr = await badRes.json();
    expect(badErr.error).toContain('tidak valid');
  });

  it('blocks unauthenticated GET from reading financial data', async () => {
    const res = await GET(
      new Request('http://localhost:3000/api/warung', { method: 'GET' })
    );
    expect(res.status).toBe(401);
    const data = await res.json();
    expect(data.error).toBeTruthy();
    expect(data.transactions).toBeUndefined();
  });

  it('enforces role separation (cashier vs owner), editable menu & icon presets, store QRIS upload, and user management', async () => {
    // 1. Login as Cashier
    const cashierLoginRes = await POST(
      new Request('http://localhost:3000/api/warung', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'loginPin', pin: '1234' }),
      })
    );
    const { token: cashierToken } = await cashierLoginRes.json();
    const cashierHeaders = {
      'content-type': 'application/json',
      authorization: `Bearer ${cashierToken}`,
    };

    // Cashier GET should NOT expose owner-only users, auditLogs, or allMenu
    const cashierState = await (
      await GET(new Request('http://localhost:3000/api/warung', { method: 'GET', headers: cashierHeaders }))
    ).json();
    expect(cashierState.user.role).toBe('cashier');
    expect(cashierState.users).toEqual([]);
    expect(cashierState.auditLogs).toEqual([]);
    expect(cashierState.allMenu).toEqual([]);
    expect(cashierState.iconPresets.length).toBeGreaterThanOrEqual(16);

    // Cashier cannot update store QRIS or create user
    const cashierQrisAttempt = await POST(
      new Request('http://localhost:3000/api/warung', {
        method: 'POST',
        headers: cashierHeaders,
        body: JSON.stringify({
          action: 'updateStoreSettings',
          qrisImageUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ',
        }),
      })
    );
    expect(cashierQrisAttempt.status).toBe(400);

    // 2. Login as Owner
    const ownerLoginRes = await POST(
      new Request('http://localhost:3000/api/warung', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'loginPin', pin: '9999' }),
      })
    );
    const { token: ownerToken } = await ownerLoginRes.json();
    const ownerHeaders = {
      'content-type': 'application/json',
      authorization: `Bearer ${ownerToken}`,
    };

    const ownerState1 = await (
      await GET(new Request('http://localhost:3000/api/warung', { method: 'GET', headers: ownerHeaders }))
    ).json();
    expect(ownerState1.user.role).toBe('owner');
    expect(ownerState1.users.length).toBe(2);
    expect(ownerState1.allMenu.length).toBe(9);

    // 3. Owner edits menu item (name, category, price, and icon preset)
    const targetItem = ownerState1.allMenu.find((m: { name: string }) => m.name === 'Soto Ayam Kampung');
    const editMenuRes = await POST(
      new Request('http://localhost:3000/api/warung', {
        method: 'POST',
        headers: ownerHeaders,
        body: JSON.stringify({
          action: 'updateMenuItem',
          itemId: targetItem.id,
          name: 'Soto Ayam Kampung Spesial',
          salePrice: 17000,
          iconPreset: '🍗',
          isActive: true,
        }),
      })
    );
    expect(editMenuRes.status).toBe(200);
    const { item: editedItem } = await editMenuRes.json();
    expect(editedItem.name).toBe('Soto Ayam Kampung Spesial');
    expect(editedItem.salePrice).toBe(17000);
    expect(editedItem.imageUrl).toContain('data:image/svg+xml;utf8,');

    // 4. Owner uploads custom Store QRIS image & merchant info
    const customQrisDataUri = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const qrisUpdateRes = await POST(
      new Request('http://localhost:3000/api/warung', {
        method: 'POST',
        headers: ownerHeaders,
        body: JSON.stringify({
          action: 'updateStoreSettings',
          storeName: 'Warung Mak Enot Pusat',
          qrisMerchantName: 'WARUNG MAK ENOT QRIS',
          qrisNmid: 'ID1020030040050',
          qrisImageUrl: customQrisDataUri,
        }),
      })
    );
    expect(qrisUpdateRes.status).toBe(200);
    const { storeSettings } = await qrisUpdateRes.json();
    expect(storeSettings.qrisMerchantName).toBe('WARUNG MAK ENOT QRIS');
    expect(storeSettings.qrisNmid).toBe('ID1020030040050');
    expect(storeSettings.qrisImageUrl).toBe(customQrisDataUri);

    // 5. Owner creates a new cashier user and logs in with the new PIN
    const createUserRes = await POST(
      new Request('http://localhost:3000/api/warung', {
        method: 'POST',
        headers: ownerHeaders,
        body: JSON.stringify({
          action: 'createUser',
          name: 'Kasir Shift Sore (Rina)',
          role: 'cashier',
          pin: '5678',
        }),
      })
    );
    expect(createUserRes.status).toBe(200);
    const { user: createdUser } = await createUserRes.json();
    expect(createdUser.name).toBe('Kasir Shift Sore (Rina)');
    expect(createdUser.role).toBe('cashier');

    const newCashierLogin = await POST(
      new Request('http://localhost:3000/api/warung', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'loginPin', pin: '5678' }),
      })
    );
    expect(newCashierLogin.status).toBe(200);

    // 6. Owner updates user (changes PIN & deactivates)
    const updateUserRes = await POST(
      new Request('http://localhost:3000/api/warung', {
        method: 'POST',
        headers: ownerHeaders,
        body: JSON.stringify({
          action: 'updateUser',
          userId: createdUser.id,
          name: 'Kasir Shift Sore (Nonaktif)',
          isActive: false,
        }),
      })
    );
    expect(updateUserRes.status).toBe(200);
    const { user: updatedUser } = await updateUserRes.json();
    expect(updatedUser.isActive).toBe(false);
  });
});
