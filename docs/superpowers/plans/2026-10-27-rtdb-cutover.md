# Cutover Data Layer Firestore → Realtime Database — Rencana Implementasi

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mengganti seluruh akses data `src/lib/client-ledger.ts` dari Firestore ke Firebase Realtime Database tanpa mengubah API publik, memigrasikan data lama, dan menjaga aplikasi tetap di Spark.

**Architecture:** `page.tsx` hanya memanggil `ledger.*`, jadi seluruh perubahan berada di `client-ledger.ts` dan `firebase-client.ts`. Transaksi menyimpan `items` dan `ingredientUsage` di dalam dokumennya (koleksi `transaction_items` hilang), query memakai `.indexOn` + `orderByChild/equalTo/limitToLast`, operasi atomik memakai `runTransaction` RTDB + `update()` multi-path, dan otorisasi dipindah ke `database.rules.json` dengan validasi sesi via `root.child('sessions')`.

**Tech Stack:** Next.js 15 static export, React 19, TypeScript, Firebase JS SDK v13 (`firebase/database`), Firebase CLI 15, emulator suite, Vitest.

**Spec:** `docs/superpowers/specs/2026-10-27-rtdb-cutover-design.md`

## Global Constraints

- Static export client-only; tanpa server, tanpa billing, tetap Spark.
- API publik `src/lib/client-ledger.ts` tidak berubah: nama export, parameter, dan tipe record sama persis. `page.tsx` tidak boleh diubah.
- `src/domain/*` tidak diubah.
- RTDB instance: `enot-warung-default-rtdb`, region `asia-southeast1`, sudah kosong (`firebase database:get /` → `null`).
- Emulator database: `127.0.0.1:9000`; project emulator `enot-warung-emulator`.
- RTDB tidak menyimpan `null` maupun array kosong; semua tulis lewat `cleanForRtdb()`, semua baca array lewat `toArray()`.
- RTDB rules tidak punya jam server. Batas umur sesi ditegakkan sebagai `expiresAtMs - createdAtMs <= 20 menit` pada create dan update, plus `createdAtMs`/`userId`/`role` immutable saat update.
- Nominal uang: integer rupiah, `>= 0`.
- Verifikasi per task: `npx tsc --noEmit` lalu `npm test`; task yang menyentuh data layer juga `npm run test:rtdb`; task terakhir `npx next build`.
- **Jangan commit kecuali user memintanya.** Bila belum diminta, lewati langkah commit dan laporkan file yang berubah.
- Migrasi data memakai REST Firestore dengan API key publik (rules baca `true`) karena tidak ada service account dan `gcloud` tidak tersedia.
- Ekspor Firestore hanya bisa saat kuota baca tersedia (429 sekarang, reset ~14:00 WIB).

## Review Focus

- Field `null` pada record (`notes`, `cancelReason`, `rejectionReason`, `closedAtMs`, `actualCashCounted`) hilang setelah ditulis ke RTDB; pembacaan harus tetap memberi `null`/`undefined` yang aman dan tidak mengubah perilaku UI.
- Array kosong (`openingIngredients: []`, `actualClosingIngredients: []`, `items: []`) kembali sebagai `undefined` atau objek sparse; `toArray()` wajib menormalkannya agar `.map()`/`.reduce()` tidak meledak.
- Kunci ID yang tampak angka (mis. `"123"`) bisa dibaca RTDB sebagai array; key baru harus selalu non-numerik dan pembacaan tetap lewat `toArray()`.
- Sesi kedaluwarsa di tengah aksi: harus gagal dengan pesan "Sesi berakhir. Masukkan PIN lagi." dan tidak meninggalkan tulisan parsial (counter invoice tidak boleh naik tanpa transaksi).
- Refresh `listAllTransactions` berulang (setelah tiap aksi) tidak boleh mengunduh ulang 3000 transaksi tiap kali: cache 30 detik + invalidasi saat ada transaksi/kas baru.

---

### Task 1: Infrastruktur RTDB + helper murni

**Files:**
- Modify: `src/lib/firebase-client.ts`
- Create: `src/lib/rtdb-utils.ts`
- Test: `tests/rtdb-utils.test.ts`

**Interfaces:**
- Consumes: `FIREBASE_CONFIG.databaseURL` (sudah ada).
- Produces:
  - `getRtdb(): Database` dari `firebase/database`, tersambung ke emulator bila `isEmulatorMode()` atau `process.env.RTDB_EMULATOR_HOST` diisi (format `host:port`).
  - `RTDB_EMULATOR_PORT = 9000`.
  - `cleanForRtdb<T>(value: T): T` — rekursif: buang properti objek bernilai `null`/`undefined`, buang elemen array `null`/`undefined`, ubah array kosong menjadi tidak ditulis (array kosong di level properti dihapus).
  - `toArray<T>(value: unknown): T[]` — `Array.isArray` → salin; objek dengan key numerik → nilai urut naik; selain itu `[]`.
  - `newRtdbId(): string` — 24 karakter hex dari `crypto.randomUUID()` tanpa strip, tidak pernah seluruhnya numerik.

- [ ] **Step 1: Tulis test yang gagal** di `tests/rtdb-utils.test.ts`

```ts
import { describe, expect, it } from 'vitest';
import { cleanForRtdb, toArray, newRtdbId } from '@/lib/rtdb-utils';

describe('cleanForRtdb', () => {
  it('membuang null di dalam objek dan mempertahankan nilai 0 / false / string kosong', () => {
    expect(cleanForRtdb({ a: null, b: 0, c: false, d: '', e: undefined })).toEqual({ b: 0, c: false, d: '' });
  });
  it('membuang array kosong pada properti', () => {
    expect(cleanForRtdb({ items: [], n: 1 })).toEqual({ n: 1 });
  });
  it('membuang elemen null di array dan membersihkan objek bersarang', () => {
    expect(cleanForRtdb({ items: [{ id: 'a', note: null }, null, { id: 'b', note: 'x' }] }))
      .toEqual({ items: [{ id: 'a' }, { id: 'b', note: 'x' }] });
  });
});

describe('toArray', () => {
  it('meneruskan array apa adanya', () => expect(toArray([1, 2])).toEqual([1, 2]));
  it('mengubah objek sparse hasil RTDB menjadi array urut kunci numerik', () => {
    expect(toArray({ 1: 'b', 0: 'a' })).toEqual(['a', 'b']);
  });
  it('null / undefined / objek kosong menjadi array kosong', () => {
    expect(toArray(null)).toEqual([]);
    expect(toArray(undefined)).toEqual([]);
    expect(toArray({})).toEqual([]);
  });
});

describe('newRtdbId', () => {
  it('24 karakter, unik, dan tidak seluruhnya numerik', () => {
    const a = newRtdbId(), b = newRtdbId();
    expect(a).toHaveLength(24);
    expect(a).not.toBe(b);
    expect(/^\d+$/.test(a)).toBe(false);
  });
});
```

- [ ] **Step 2: Jalankan test, pastikan gagal**

Run: `npx vitest run tests/rtdb-utils.test.ts`
Expected: FAIL — `Cannot find module '@/lib/rtdb-utils'`

- [ ] **Step 3: Implementasi**

`src/lib/rtdb-utils.ts`: tulis `cleanForRtdb` (rekursif; array → map bersih lalu bila hasil kosong kembalikan `undefined` agar properti induk terbuang), `toArray` (deteksi objek sparse dengan kunci numerik), `newRtdbId`.

`src/lib/firebase-client.ts`: tambah

```ts
import { getDatabase, connectDatabaseEmulator, type Database } from 'firebase/database';

export const RTDB_EMULATOR_PORT = 9000;

export function getRtdb(): Database {
  const db = getDatabase(getFirebaseClientApp());
  const host = process.env.RTDB_EMULATOR_HOST;
  if (host) {
    const [h, p] = host.split(':');
    connectDatabaseEmulator(db, h, Number(p ?? RTDB_EMULATOR_PORT));
  } else if (isEmulatorMode()) {
    connectDatabaseEmulator(db, EMULATOR_HOST, RTDB_EMULATOR_PORT);
  }
  return db;
}
```

Biarkan `getFs()` tetap ada sampai Task 9 (dihapus setelah tidak ada pemakai).

- [ ] **Step 4: Jalankan test, pastikan lulus**

Run: `npx vitest run tests/rtdb-utils.test.ts && npx tsc --noEmit`
Expected: PASS, 0 error.

- [ ] **Step 5: Commit** — `feat(rtdb): infrastruktur klien + helper null/array`

---

### Task 2: Rules RTDB + konfigurasi emulator

**Files:**
- Create: `database.rules.json`
- Create: `scripts/seed-rtdb.mjs`, `scripts/fixtures/rtdb-seed.json`
- Modify: `firebase.json`
- Modify: `scripts/emulator-dev.sh`
- Modify: `package.json` (script `test:rtdb`, `emulator:seed:rtdb`)

**Interfaces:**
- Consumes: path node dari Task 1 (`users`, `sessions`, `categories`, `menu_items`, `ingredients`, `daily_books`, `transactions`, `cash_movements`, `audit_logs`, `store_settings`, `system_meta`).
- Produces: rules aktif di emulator dan siap `firebase deploy --only database`.

- [ ] **Step 1: Tulis `database.rules.json`**

Bentuk yang dipakai (semua nilai baca `true` untuk paritas Firestore; tulis per node):

```json
{
  "rules": {
    ".read": true,
    "users": { "$uid": {
      ".write": "newData.child('_ses').isString() && root.child('sessions').child(newData.child('_ses').val()).child('role').val() == 'owner'"
    }},
    "sessions": { "$sid": {
      ".write": "newData.exists() && newData.child('userId').isString() && newData.child('role').isString() && root.child('users').child(newData.child('userId').val()).exists() && root.child('users').child(newData.child('userId').val()).child('role').val() == newData.child('role').val() && root.child('users').child(newData.child('userId').val()).child('isActive').val() == true && newData.child('createdAtMs').isNumber() && newData.child('expiresAtMs').isNumber() && newData.child('expiresAtMs').val() > newData.child('createdAtMs').val() && newData.child('expiresAtMs').val() - newData.child('createdAtMs').val() <= 1200000"
    }},
    "transactions": {
      ".indexOn": ["dailyBookId", "createdAtMs", "transactionId"],
      "$txId": {
        ".write": "newData.exists() && newData.child('_ses').isString() && root.child('sessions').child(newData.child('_ses').val()).exists() && (root.child('sessions').child(newData.child('_ses').val()).child('role').val() == 'owner' || root.child('daily_books').child(newData.child('dailyBookId').val()).child('cashierUserId').val() == root.child('sessions').child(newData.child('_ses').val()).child('userId').val())"
      }
    }
  }
}
```

Lengkapi dengan pola yang sama untuk:
- `categories`, `menu_items`, `ingredients`, `store_settings`, `system_meta`: tulis hanya bila sesi `role == 'owner'` (kecuali `system_meta` juga boleh kasir aktif, karena app menulis `wib_today` dari sesi kasir).
- `daily_books`: tulis bila sesi owner **atau** sesi pemegang shift buku tersebut; status `'open'` → transisi yang diizinkan sama seperti `firestore.rules` (create hanya owner).
- `cash_movements`: tulis bila sesi owner atau pemegang shift `dailyBookId`.
- `audit_logs`: `".write": "!data.exists() && newData.child('_ses').isString() && root.child('sessions').child(newData.child('_ses').val()).exists()"`.
- Validasi nominal di `transactions`/`cash_movements`: `newData.child('totalAmount').isNumber() && newData.child('totalAmount').val() >= 0 && newData.child('totalAmount').val() % 1 == 0` (dan `amount` untuk kas).

- [ ] **Step 2: Daftarkan di `firebase.json`**

Tambah `"database": { "rules": "database.rules.json" }` dan blok emulator:

```json
"database": { "host": "127.0.0.1", "port": 9000 }
```

- [ ] **Step 3: `package.json`** tambah `"test:rtdb": "firebase emulators:exec --only database --project enot-warung-emulator \"vitest run tests/rtdb\""` dan `"emulator:seed:rtdb": "bash scripts/emulator-dev.sh seed:rtdb"`.

- [ ] **Step 4: `scripts/seed-rtdb.mjs` + `scripts/fixtures/rtdb-seed.json`**

Skrip admin (bypass rules, hanya emulator): `initializeApp({ projectId: 'enot-warung-emulator', databaseURL: 'http://127.0.0.1:9000?ns=enot-warung-emulator' })` dari `firebase-admin/app` + `getDatabase` dari `firebase-admin/database`; `ref('/').set(tree)`. Tree dari `scripts/fixtures/rtdb-seed.json` bila ada (default: 1 owner `owner1` PIN `1234`, 1 kasir `kasir1` PIN `2345`, 2 kategori `c1`/`c2`, 3 menu `m1`/`m2`/`m3` dengan `categoryId` dan `salePrice`, 1 bahan `i1`). `pinHash` dihitung di skrip dengan `node:crypto` PBKDF2-SHA256 600000 iterasi, salt = userId, hex, prefix `pbkdf2$` — sama persis dengan `derivePinHash` di `client-ledger.ts`. Dukung `--dump` untuk mencetak isi RTDB emulator ke stdout (dipakai Task 8).

- [ ] **Step 5: `scripts/emulator-dev.sh`** ubah `start` menjadi `--only firestore,database`, dan tambah cabang `seed:rtdb` yang menjalankan `node scripts/seed-rtdb.mjs` di dalam `firebase emulators:exec --only database --project enot-warung-emulator`.

- [ ] **Step 6: Verifikasi rules (manual, wajib dicatat hasilnya)**

```bash
npx firebase emulators:start --only database --project enot-warung-emulator
node scripts/seed-rtdb.mjs   # terminal kedua: isi users/katalog via Admin SDK (bypass rules)
```

Di UI emulator (`http://127.0.0.1:4000` → Database) uji:
1. Tulis `categories/c1` tanpa `_ses` → **ditolak**.
2. Tulis `sessions/s1 = {userId:"owner1", role:"owner", createdAtMs:1, expiresAtMs:1200001}` → **diterima**.
3. Tulis `categories/c1` dengan `_ses:"s1"` → **diterima**.
4. Tulis `sessions/s2` dengan `expiresAtMs - createdAtMs = 1200001` → **ditolak**.
5. Tulis `audit_logs/a1` dengan `_ses:"s1"`, lalu ubah isinya → **ditolak** (append-only).

Expected: kelima hasil sesuai. Bila tidak, perbaiki rules sebelum lanjut.

- [ ] **Step 7: Verifikasi build config**

Run: `npx tsc --noEmit && npm test`
Expected: PASS.

- [ ] **Step 8: Commit** — `feat(rtdb): security rules + emulator database`

---

### Task 3: Sesi, login, dan katalog

**Files:**
- Modify: `src/lib/client-ledger.ts` (bagian sesi, users, katalog)
- Create: `tests/rtdb/setup.ts`, `tests/rtdb/client-ledger.test.ts`

**Interfaces:**
- Consumes: `getRtdb`, `cleanForRtdb`, `toArray`, `newRtdbId` (Task 1); `scripts/seed-rtdb.mjs` (Task 2).
- Produces: export lama tetap; internal `readNode<T>(path): Promise<T | null>`, `writeNode(path, data)`, `pushNode(path, data): Promise<string>`, `withSes<T>(data: T): T & { _ses: string }` yang menulis lewat `cleanForRtdb`.

- [ ] **Step 1: `tests/rtdb/setup.ts`**

Polyfill `localStorage` (Map sederhana, `getItem/setItem/removeItem`), set `process.env.RTDB_EMULATOR_HOST='127.0.0.1:9000'` sebelum import `client-ledger`, ekspor `seed()` yang memanggil `scripts/seed-rtdb.mjs` via `execFileSync(process.execPath, ...)`.

- [ ] **Step 2: Tulis test yang gagal** di `tests/rtdb/client-ledger.test.ts`

```ts
import { beforeEach, describe, expect, it } from 'vitest';
import { seed } from './setup';
import { loginWithPin, listAppUsers, listCategories, saveCategory, logoutClientSession, pinHashForUser, listMenuItems } from '@/lib/client-ledger';

// Reset data per test agar setiap test bisa membuka shift sendiri.
beforeEach(async () => { await seed(); });

describe('sesi & katalog di RTDB', () => {
  it('login PIN salah ditolak, PIN benar membuat sesi + audit login', async () => {
    await expect(loginWithPin('9999')).rejects.toThrow(/PIN tidak dikenali/);
    const { user } = await loginWithPin('1234');
    expect(user.role).toBe('owner');
  });
  it('listAppUsers mengembalikan user hasil seed', async () => {
    expect((await listAppUsers()).map(u => u.id)).toEqual(expect.arrayContaining(['owner1', 'kasir1']));
  });
  it('owner dapat menyimpan kategori; kasir ditolak di klien', async () => {
    await loginWithPin('1234');
    await saveCategory({ userId: 'owner1', name: 'Owner', role: 'owner' }, { id: 'c9', name: 'Baru', sortOrder: 9, isActive: true });
    expect((await listCategories()).some(c => c.id === 'c9')).toBe(true);
    const kasir = await loginWithPin('2345');
    await expect(saveCategory({ userId: 'kasir1', name: 'Kasir', role: 'cashier' }, { id: 'c10', name: 'X', sortOrder: 10, isActive: true }))
      .rejects.toThrow(/hanya dapat dilakukan Owner/);
    void kasir;
  });
  it('PIN tersimpan sebagai pbkdf2 dan hash konsisten', async () => {
    expect(await pinHashForUser('owner1', '1234')).toMatch(/^pbkdf2\$[0-9a-f]{64}$/);
  });
  it('logout menghapus sesi', async () => {
    await loginWithPin('1234');
    await logoutClientSession();
    await expect(listMenuItems()).resolves.toBeInstanceOf(Array);
  });
});
```

- [ ] **Step 3: Jalankan, pastikan gagal**

Run: `npm run test:rtdb`
Expected: FAIL — `getFs is not defined` / import `firebase/firestore` masih dipakai.

- [ ] **Step 4: Implementasi bagian sesi & katalog**

Ganti di `client-ledger.ts`: import `ref/get/set/update/remove/push/onValue/runTransaction/query/orderByChild/equalTo/limitToLast` dari `firebase/database` + `getRtdb`, buang import firestore. Tulis `readNode`/`writeNode`/`pushNode`/`withSes`. Port fungsi: `createSessionDoc` (`set(ref(db,'sessions/'+id))` lalu `set(ref(db,'system_meta/wib_today'), cleanForRtdb({date, updatedAtMs, _ses: sessionId}))`), `refreshSession` (`update(ref(db,'sessions/'+id), {expiresAtMs})`), `logoutSession` (`remove`), `loginWithPin`, `listAppUsers`, `saveAppUser`, `listCategories`, `saveCategory`, `listMenuItems`, `saveMenuItem`, `listIngredients`, `saveIngredient`, `saveMenuRecipe` (`update(ref(db,'menu_items/'+id), {recipe, _ses})`), `pinHashForUser`, `todayInJakarta`, `isStaleShift`, `humanizeError` (ganti regex: `PERMISSION_DENIED` → "Akses ditolak…"; `unavailable|network|failed to fetch` → pesan koneksi).

Baca array katalog lewat `toArray`. Tulis selalu lewat `cleanForRtdb(withSes(...))`.

- [ ] **Step 5: Jalankan, pastikan lulus**

Run: `npm run test:rtdb && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 6: Commit** — `feat(rtdb): sesi login & katalog di realtime database`

---

### Task 4: Buku harian & siklus shift

**Files:**
- Modify: `src/lib/client-ledger.ts` (buku harian)
- Modify: `tests/rtdb/client-ledger.test.ts`

**Interfaces:**
- Consumes: `readNode`, `writeNode`, `pushNode`, `withSes` (Task 3).
- Produces: `listDailyBooks`, `openDailyBook`, `submitCloseDailyBook`, `confirmCloseDailyBook`, `rejectCloseDailyBook`, `reopenDailyBook`, internal `saveDailyBook(book)`.

- [ ] **Step 1: Tambah test gagal**

```ts
it('hanya satu shift aktif; shift kedua ditolak', async () => {
  await loginWithPin('1234');
  const owner = { userId: 'owner1', name: 'Owner', role: 'owner' as const };
  const book = await openDailyBook(owner, { bookDate: todayInJakarta(), openingCashAmount: 100000, cashierUserId: 'kasir1', cashierName: 'Kasir', openingIngredients: [] });
  expect(book.status).toBe('open');
  await expect(openDailyBook(owner, { bookDate: todayInJakarta(), openingCashAmount: 50000, cashierUserId: 'kasir1', cashierName: 'Kasir' }))
    .rejects.toThrow(/Masih ada shift yang berjalan/);
});

it('alur ajukan tutup → tolak → ajukan → konfirmasi', async () => {
  const owner = await loginWithPin('1234');
  const openBook = await openDailyBook(owner.user, { bookDate: todayInJakarta(), openingCashAmount: 100000, cashierUserId: 'kasir1', cashierName: 'Kasir', openingIngredients: [] });
  await loginWithPin('2345');
  const kasir = { userId: 'kasir1', name: 'Kasir', role: 'cashier' as const };
  const submitted = await submitCloseDailyBook(kasir, { bookId: openBook.id, actualCashCounted: 100000, actualQrisCounted: 0 });
  expect(submitted.status).toBe('menunggu_konfirmasi');
  // Setiap aksi memakai sesi sesuai perannya: rules membaca _ses dari sesi aktif.
  const ownerSession = await loginWithPin('1234');
  const rejected = await rejectCloseDailyBook(ownerSession.user, { bookId: openBook.id, reason: 'hitung ulang' });
  expect(rejected.status).toBe('open');
  await loginWithPin('2345');
  await submitCloseDailyBook(kasir, { bookId: openBook.id, actualCashCounted: 100000, actualQrisCounted: 0 });
  const ownerAgain = await loginWithPin('1234');
  const closed = await confirmCloseDailyBook(ownerAgain.user, { bookId: openBook.id });
  expect(closed.status).toBe('closed');
});
```

- [ ] **Step 2: Jalankan, pastikan gagal** — `npm run test:rtdb` → FAIL.

- [ ] **Step 3: Implementasi**

- `listDailyBooks`: `readNode('daily_books')` → `toArray` → `{...b, id}` → sort `bookDate`.
- `saveDailyBook`: `writeNode('daily_books/'+book.id, withSes(book))`.
- `openDailyBook`: `runTransaction(ref(db,'system_meta/active_book_lock'), current => {...})`. Di dalam transaksi pakai `current` untuk cek lock; status buku target dibaca sebelum transaksi via `readNode('daily_books/'+lockId)`. Bila ada shift belum `closed` → lempar pesan yang sama. Lalu `pushNode('daily_books', book)` (pakai key hasil `push` sebagai `book.id`, bukan `newRtdbId`, agar tidak perlu tulis dua kali), lalu `set` lock lewat transaksi yang sama (`lock.dailyBookId = key`). Urutan: transaksi lock → `push` buku → `update` lock dengan key. Bila gagal di tengah, lock tanpa buku diabaikan karena `readNode` mengembalikan `null` → kode harus memperlakukan lock tanpa buku sebagai "tidak ada lock".
- `submitCloseDailyBook`, `confirmCloseDailyBook`, `rejectCloseDailyBook`, `reopenDailyBook`: port logika apa adanya, ganti `getDocs(collection)` → `readNode`, `setDoc` → `writeNode`.

- [ ] **Step 4: Jalankan, pastikan lulus** — `npm run test:rtdb && npx tsc --noEmit`.

- [ ] **Step 5: Commit** — `feat(rtdb): buku harian & siklus shift`

---

### Task 5: Transaksi (items embedded + counter invoice)

**Files:**
- Modify: `src/lib/client-ledger.ts` (transaksi)
- Modify: `tests/rtdb/client-ledger.test.ts`

**Interfaces:**
- Consumes: `pushNode`, `readNode`, `writeNode`, `withSes`, `newRtdbId`, `cleanForRtdb`, `toArray`.
- Produces: internal `nextInvoiceSeq(bookId): Promise<number>` (transaction pada `system_meta/invoice_{bookId}`), `recordTransaction`, `cancelTransaction`, internal `invalidateTransactionCache()` (dipakai Task 7).

- [ ] **Step 1: Tambah test gagal**

```ts
it('transaksi menyimpan items di dokumen transaksi dan menaikkan counter invoice', async () => {
  const owner = await loginWithPin('1234');
  const book = await openDailyBook(owner.user, { bookDate: todayInJakarta(), openingCashAmount: 100000, cashierUserId: 'kasir1', cashierName: 'Kasir', openingIngredients: [] });
  await loginWithPin('2345');
  const kasir = { userId: 'kasir1', name: 'Kasir', role: 'cashier' as const };
  const tx1 = await recordTransaction(kasir, { bookId: book.id, paymentMethod: 'cash', paidAmount: 50000, items: [{ menuItemId: 'm1', quantity: 2 }] });
  const tx2 = await recordTransaction(kasir, { bookId: book.id, paymentMethod: 'qris', paidAmount: 20000, items: [{ menuItemId: 'm2', quantity: 1 }] });
  expect(tx1.invoiceNumber.endsWith('0001')).toBe(true);
  expect(tx2.invoiceNumber.endsWith('0002')).toBe(true);
  expect(tx1.items).toHaveLength(1);
  const list = await listTransactions(book.id);
  expect(list.find(t => t.id === tx1.id)?.items[0].quantity).toBe(2);
});

it('owner dikecualikan dari cek pemegang shift', async () => {
  const owner = await loginWithPin('1234');
  const book = await openDailyBook(owner.user, { bookDate: todayInJakarta(), openingCashAmount: 100000, cashierUserId: 'kasir1', cashierName: 'Kasir', openingIngredients: [] });
  const tx = await recordTransaction(owner.user, { bookId: book.id, paymentMethod: 'cash', paidAmount: 1000, items: [{ menuItemId: 'm1', quantity: 1 }] });
  expect(tx.status).toBe('paid');
});

it('pembatalan owner mengubah status dan buku terhitung ulang', async () => {
  const owner = await loginWithPin('1234');
  const book = await openDailyBook(owner.user, { bookDate: todayInJakarta(), openingCashAmount: 100000, cashierUserId: 'kasir1', cashierName: 'Kasir', openingIngredients: [] });
  await loginWithPin('2345');
  const kasir = { userId: 'kasir1', name: 'Kasir', role: 'cashier' as const };
  const tx = await recordTransaction(kasir, { bookId: book.id, paymentMethod: 'cash', paidAmount: 5000, items: [{ menuItemId: 'm1', quantity: 1 }] });
  const before = (await listDailyBooks()).find(b => b.id === book.id)!.totalSalesAmount;
  const ownerAgain = await loginWithPin('1234');
  await cancelTransaction(ownerAgain.user, tx.id, 'salah input');
  const after = (await listDailyBooks()).find(b => b.id === book.id)!;
  expect(after.totalSalesAmount).toBe(before - tx.totalAmount);
});
```

- [ ] **Step 2: Jalankan, pastikan gagal** — `npm run test:rtdb` → FAIL.

- [ ] **Step 3: Implementasi**

- `nextInvoiceSeq`: `runTransaction(ref(db,'system_meta/invoice_'+bookId), cur => ((cur?.seq ?? 0) + 1))`; kembalikan nilai hasil `snapshot.val()`. Nilai ditulis sebagai objek `cleanForRtdb({seq, _ses})`? `runTransaction` mengembalikan nilai node langsung — tulis `{ seq, _ses }`.
- `recordTransaction`: pakai `pushNode('transactions', ...)` untuk mendapat key (ganti `doc(collection()).id`); `items` diberi `id: `${txId}_${idx}``; embed `items` + `ingredientUsage` di record. Set transaksi dengan `_ses`, lalu `recalculateBook(book)`, lalu audit (`CREATE_TRANSACTION`). Panggil `invalidateTransactionCache()`.
- `cancelTransaction`: `readNode('transactions/'+id)`, validasi, `writeNode` dengan status `cancelled`, `recalculateBook`, audit, `invalidateTransactionCache()`.
- Hapus seluruh akses `transaction_items` di file ini.

- [ ] **Step 4: Jalankan, pastikan lulus** — `npm run test:rtdb && npx tsc --noEmit`.

- [ ] **Step 5: Commit** — `feat(rtdb): transaksi dengan items embedded`

---

### Task 6: Kas & rekalkulasi agregat

**Files:**
- Modify: `src/lib/client-ledger.ts` (kas + `recalculateBook`)
- Modify: `tests/rtdb/client-ledger.test.ts`

**Interfaces:**
- Consumes: `readNode`, `writeNode`, `pushNode`, `withSes`, `runTransaction`, `update`.
- Produces: `recordCashMovement`, `listCashMovements(bookId)`, `listAllCashMovements()`, `computeBookAggregates(bookId)`, `recalculateBook(book)`.

- [ ] **Step 1: Tambah test gagal**

```ts
it('kas keluar mengurangi ekspektasi kas dan menambah totalExpenseAmount', async () => {
  const owner = await loginWithPin('1234');
  const book = await openDailyBook(owner.user, { bookDate: todayInJakarta(), openingCashAmount: 100000, cashierUserId: 'kasir1', cashierName: 'Kasir', openingIngredients: [] });
  await loginWithPin('2345');
  const kasir = { userId: 'kasir1', name: 'Kasir', role: 'cashier' as const };
  await recordTransaction(kasir, { bookId: book.id, paymentMethod: 'cash', paidAmount: 20000, items: [{ menuItemId: 'm1', quantity: 1 }] });
  const before = (await listDailyBooks()).find(b => b.id === book.id)!;
  const mv = await recordCashMovement(kasir, { bookId: book.id, type: 'cash_out', source: 'cash_drawer', category: 'belanja_bahan', amount: 10000, notes: 'beli es' });
  expect(mv.amount).toBe(10000);
  const after = (await listDailyBooks()).find(b => b.id === book.id)!;
  expect(after.expectedCashAmount).toBe(before.expectedCashAmount - 10000);
  expect(after.totalExpenseAmount).toBe(before.totalExpenseAmount + 10000);
  expect((await listCashMovements(book.id)).some(m => m.id === mv.id)).toBe(true);
});
```

- [ ] **Step 2: Jalankan, pastikan gagal** — `npm run test:rtdb` → FAIL.

- [ ] **Step 3: Implementasi**

- `computeBookAggregates`: `listTransactions(bookId)` + `listCashMovements(bookId)` (query `orderByChild('dailyBookId').equalTo(bookId)`), hitung sama seperti sekarang.
- `recalculateBook`: `runTransaction(ref(db,'daily_books/'+book.id), current => current ? cleanForRtdb(withSes({...current, id: book.id, ...reconFields})) : null)` — agregat dihitung dari `computeBookAggregates` di luar call; bila `current` null, kembalikan `null` dan lempar `ClientLedgerError('Buku harian tidak ditemukan.')` setelah transaksi.
- `recordCashMovement`: `pushNode('cash_movements', ...)`.
- `listCashMovements`: query equalTo, sort `createdAtMs` naik.
- `listAllCashMovements`: `query(ref(db,'cash_movements'), orderByChild('createdAtMs'), limitToLast(2000))` → `toArray`.
- `invalidateTransactionCache()` juga dipanggil di sini.

- [ ] **Step 4: Jalankan, pastikan lulus** — `npm run test:rtdb && npx tsc --noEmit`.

- [ ] **Step 5: Commit** — `feat(rtdb): mutasi kas & rekalkulasi buku`

---

### Task 7: Laporan, realtime, settings, audit, cache

**Files:**
- Modify: `src/lib/client-ledger.ts`
- Modify: `tests/rtdb/client-ledger.test.ts`

**Interfaces:**
- Consumes: semua helper sebelumnya.
- Produces: `listTransactions`, `listAllTransactions`, `getIngredientReconciliation`, `getMenuSalesReport`, `watchDailyBooks(onChange, onError)`, `getStoreSettings`, `saveStoreSettings`, `listAuditLogs`. Cache: `ALL_TX_CACHE_TTL_MS = 30_000`.

- [ ] **Step 1: Tambah test gagal**

```ts
it('listAllTransactions memakai cache 30 detik lalu invalid setelah transaksi baru', async () => {
  const owner = await loginWithPin('1234');
  const book = await openDailyBook(owner.user, { bookDate: todayInJakarta(), openingCashAmount: 100000, cashierUserId: 'kasir1', cashierName: 'Kasir', openingIngredients: [] });
  await loginWithPin('2345');
  const kasir = { userId: 'kasir1', name: 'Kasir', role: 'cashier' as const };
  const first = await listAllTransactions();
  const countBefore = first.length;
  const again = await listAllTransactions();
  expect(again.length).toBe(countBefore);
  await recordTransaction(kasir, { bookId: book.id, paymentMethod: 'cash', paidAmount: 5000, items: [{ menuItemId: 'm1', quantity: 1 }] });
  expect((await listAllTransactions()).length).toBe(countBefore + 1);
});

it('watchDailyBooks menerima snapshot awal dan berhenti saat unsubscribe', async () => {
  const owner = await loginWithPin('1234');
  await openDailyBook(owner.user, { bookDate: todayInJakarta(), openingCashAmount: 100000, cashierUserId: 'kasir1', cashierName: 'Kasir', openingIngredients: [] });
  await new Promise<void>((resolve, reject) => {
    let stop: (() => void) | undefined;
    stop = watchDailyBooks((books) => { expect(books.length).toBeGreaterThan(0); stop?.(); resolve(); }, reject);
  });
});

it('audit log append-only dan dibatasi 300 terbaru', async () => {
  await loginWithPin('1234');
  const logs = await listAuditLogs();
  expect(logs.length).toBeLessThanOrEqual(300);
  expect(logs.every(l => typeof l.action === 'string')).toBe(true);
});
```

- [ ] **Step 2: Jalankan, pastikan gagal** — `npm run test:rtdb` → FAIL.

- [ ] **Step 3: Implementasi**

- `listTransactions(bookId)`: query equalTo `dailyBookId` → `toArray` → sort `createdAtMs` → `items: toArray(t.items)` + sort nama.
- `listAllTransactions`: cache `{ at: number; data: TransactionRecord[] }` di modul; bila `Date.now() - at < 30_000` kembalikan salinan; query `orderByChild('createdAtMs').limitToLast(3000)`.
- `getIngredientReconciliation`, `getMenuSalesReport`: port apa adanya (pakai `listTransactions`).
- `watchDailyBooks`: `onValue(ref(db,'daily_books'), snap => onChange(toArray(snap.val()).map(b => ({...b, id: b.id})).sort(...)), err => onError?.(err))`; return `() => off(ref)`.
- `getStoreSettings`: `readNode('store_settings/default')` → fallback default sama; `saveStoreSettings`: `writeNode`.
- `writeAuditLog`: `pushNode('audit_logs', ...)`; `listAuditLogs`: `limitToLast(300)`.

- [ ] **Step 4: Jalankan, pastikan lulus** — `npm run test:rtdb && npm test && npx tsc --noEmit`.

- [ ] **Step 5: Commit** — `feat(rtdb): laporan, realtime, settings, audit`

---

### Task 8: Skrip migrasi Firestore → RTDB

**Files:**
- Create: `scripts/migrate-firestore-to-rtdb.mjs`
- Modify: `package.json` (`"migrate:rtdb": "node scripts/migrate-firestore-to-rtdb.mjs"`)

**Interfaces:**
- Produces: `node scripts/migrate-firestore-to-rtdb.mjs --out .firebase/rtdb-export.json` (ekspor), `--verify` (bandingkan jumlah & total), membaca `FIREBASE_API_KEY` (default dari `firebase-client.ts`).

- [ ] **Step 1: Implementasi ekspor**

- REST: `https://firestore.googleapis.com/v1/projects/enot-warung/databases/(default)/documents/<koleksi>?pageSize=300&key=<API_KEY>`, lanjut `nextPageToken`.
- `parseValue` untuk `stringValue|integerValue|doubleValue|booleanValue|nullValue|timestampValue|mapValue|arrayValue|referenceValue`.
- Koleksi: `users, categories, menu_items, ingredients, daily_books, transactions, cash_movements, audit_logs, store_settings, system_meta` + `transaction_items` (hanya untuk merge).
- Merge: `transactions[txId].items = transaction_items.filter(i => i.transactionId === txId)` (pertahankan `items` yang sudah ada bila tidak kosong; isi `transactionId` per item); hapus node `transaction_items`.
- Bersihkan `_ses` dan nilai `null`/array kosong dari tree (pakai logika `cleanForRtdb` yang sama, disalin ke skrip).
- Tulis `{ exportedAt, counts: {...}, data: {...} }` ke `--out`.

- [ ] **Step 2: Implementasi `--verify`**

Baca RTDB publik `https://enot-warung-default-rtdb.asia-southeast1.firebasedatabase.app/.json` dan file ekspor; bandingkan per koleksi: jumlah item, jumlah transaksi `paid`, total `totalAmount` transaksi paid, jumlah `cash_movements`, total `amount`, jumlah buku per status. Cetak tabel; exit code 1 bila ada selisih.

- [ ] **Step 3: Uji skrip pada data emulator**

```bash
npm run emulator            # terminal lain
npm run emulator:seed:rtdb  # isi emulator
node scripts/seed-rtdb.mjs --dump > .firebase/emu-dump.json
```

Expected: skrip `--verify` terhadap emulator (dengan `--rtdb=<url-emulator>`) melaporkan semua selisih 0. Bila kuota Firestore masih 429, uji `--verify` saja; ekspor penuh dijalankan di Task 9.

- [ ] **Step 4: Commit** — `feat(migrasi): skrip ekspor & verifikasi Firestore→RTDB`

---

### Task 9: Cutover, dokumentasi, bersih-bersih

**Files:**
- Modify: `firestore.rules` (read-only)
- Modify: `src/lib/firebase-client.ts` (hapus `getFs` + import `firebase/firestore`)
- Modify: `AGENTS.md`, `README` bila ada
- Create: `docs/RUNBOOK-RTDB-CUTOVER.md`

**Interfaces:**
- Consumes: semua task sebelumnya; CLI `firebase` login `rafiraharmoni@gmail.com`.
- Produces: RTDB produksi terisi, app memakai RTDB, Firestore arsip.

- [ ] **Step 1: Cek kuota baca Firestore hidup**

```bash
curl -s -o /dev/null -w "%{http_code}\n" "https://firestore.googleapis.com/v1/projects/enot-warung/databases/(default)/documents/users?pageSize=1&key=AIzaSyBKOrh4GSzWnQ0xNirdmUeeWQJzhXIMW94"
```
Expected: `200`. Bila `429`, tunggu reset (~14:00 WIB).

- [ ] **Step 2: Ekspor + verifikasi isi**

```bash
node scripts/migrate-firestore-to-rtdb.mjs --out .firebase/rtdb-export.json
node -e "const j=require('./.firebase/rtdb-export.json'); console.log(j.counts)"
```
Expected: jumlah masuk akal; `transactions.items` terisi.

- [ ] **Step 3: Pastikan RTDB produksi kosong**

```bash
firebase database:get / --project enot-warung --instance enot-warung-default-rtdb
```
Expected: `null`. Bila ada data, **stop** dan laporkan ke user.

- [ ] **Step 4: Deploy rules RTDB**

```bash
firebase deploy --only database --project enot-warung
```

- [ ] **Step 5: Unggah data**

```bash
node -e "const j=require('./.firebase/rtdb-export.json'); require('fs').writeFileSync('.firebase/rtdb-data.json', JSON.stringify(j.data))"
firebase database:set / .firebase/rtdb-data.json --force --project enot-warung --instance enot-warung-default-rtdb
```

- [ ] **Step 6: Verifikasi produksi**

```bash
node scripts/migrate-firestore-to-rtdb.mjs --verify .firebase/rtdb-export.json
```
Expected: semua selisih 0.

- [ ] **Step 7: Build & deploy hosting**

```bash
npx tsc --noEmit && npm test && npm run test:rtdb && npx next build
firebase deploy --only hosting --project enot-warung
```

- [ ] **Step 8: Matikan tulis Firestore**

Ubah `firestore.rules` menjadi hanya baca:

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /{document=**} { allow read: if true; allow write: if false; }
  }
}
```
Deploy: `firebase deploy --only firestore:rules --project enot-warung`. Simpan isi lama di `docs/RUNBOOK-RTDB-CUTOVER.md` (bagian rollback).

- [ ] **Step 9: Uji asap produksi (browser, https://enot-warung.web.app)**

Checklist: login owner PIN → buka shift (tanggal hari ini, modal 50.000, kasir `kasir1`) → login kasir di perangkat kedua (sesi terkunci/terbuka ikut realtime) → transaksi cash & QRIS → cetak struk → kas keluar 10.000 → ajukan tutup → owner konfirmasi → laporan menu & rekap bahan → ringkasan all-time. Catat hasil di runbook.

- [ ] **Step 10: Hapus `getFs`**

Hapus `getFs()` dan import `firebase/firestore` dari `src/lib/firebase-client.ts`; `npx tsc --noEmit` harus 0 error.

- [ ] **Step 11: Dokumentasi**

`AGENTS.md`: ganti bagian arsitektur "Firestore" → "Realtime Database", sebut `database.rules.json`, emulator port 9000, `npm run test:rtdb`, `migrate:rtdb`, dan catatan batasan rules (tanpa jam server). `docs/RUNBOOK-RTDB-CUTOVER.md`: prasyarat, urutan perintah, verifikasi, rollback (deploy build lama + ekspor RTDB→Firestore dengan admin key).

- [ ] **Step 12: Commit** — `chore: cutover produksi ke realtime database`

---

## Catatan eksekusi

- Task 3–7 mengubah satu file besar; kerjakan berurutan dan jangan lompat.
- Bila emulator database gagal start (Java/port), laporkan sebelum lanjut; jangan uji ke produksi.
- Bila kuota Firestore belum reset saat Task 9, kerjakan Task 9 Step 1–3 hanya setelah 200; sisanya menunggu.
- Semua perintah produksi (`firebase deploy`, `database:set`) memerlukan konfirmasi user sebelum dijalankan.
