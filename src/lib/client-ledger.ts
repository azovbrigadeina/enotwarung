// src/lib/client-ledger.ts
// Client-side ledger: semua akses Firestore langsung dari browser.
// Pola sama dengan enot-mart-app-2026 (Spark plan, tanpa server).
// Semua validasi finansial diterapkan di sini + di firewall aturan Firestore.

import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  setDoc,
  updateDoc,
  where,
  limit as fsLimit,
} from 'firebase/firestore';
import { getFs } from './firebase-client';
import {
  readCatalogCache,
  writeCatalogCache,
  type AsyncKeyValueStore,
  type CatalogSnapshot,
} from './catalog-cache';
import {
  calculateCartTotals,
  calculateDailyBookReconciliation,
  calculatePaymentChange,
  formatInvoiceNumber,
  assertCashCategory,
  isExpenseMovement,
} from '@/domain/accounting-math';
import type {
  CashMovementCategory,
  CashMovementSource,
  CashMovementType,
} from '@/domain/accounting-math';
import type {
  IngredientQty,
  RecipeEntry,
} from '@/domain/ingredient-math';
import { computeIngredientUsage, mergeIngredientCounts, mergeIngredientQty } from '@/domain/ingredient-math';

export type { RecipeEntry } from '@/domain/ingredient-math';
export type { IngredientQty } from '@/domain/ingredient-math';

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
  recipe?: RecipeEntry[];
}

export interface IngredientRecord {
  id: string;
  name: string;
  unit: 'potong' | 'gram' | 'ml' | 'pcs' | 'bungkus';
  isActive: boolean;
  sortOrder: number;
}

export type DailyBookStatus =
  | 'menunggu_owner'
  | 'open'
  | 'menunggu_konfirmasi'
  | 'closed';

export interface DailyBookRecord {
  id: string;
  bookDate: string;
  shiftLabel: string;
  cashierUserId: string;
  cashierName: string;
  status: DailyBookStatus;
  openedByUserId: string;
  openedAtMs: number;
  openingCashAmount: number;
  closedByUserId: string | null;
  closedAtMs: number | null;
  submittedByUserId: string | null;
  submittedAtMs: number | null;
  rejectionReason: string | null;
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
  openingIngredients: IngredientQty[];
  actualClosingIngredients: IngredientQty[];
}

export interface TransactionRecord {
  id: string;
  dailyBookId: string;
  invoiceNumber: string;
  createdByUserId: string;
  createdByName: string;
  status: 'paid' | 'cancelled';
  paymentMethod: 'cash' | 'qris';
  totalAmount: number;
  paidAmount: number;
  changeAmount: number;
  notes: string | null;
  createdAtMs: number;
  cancelledAtMs: number | null;
  cancelledByUserId: string | null;
  cancelReason: string | null;
  items: TransactionItemRecord[];
  ingredientUsage: IngredientQty[];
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

export interface CashMovementRecord {
  id: string;
  dailyBookId: string;
  type: CashMovementType;
  source: CashMovementSource;
  category: CashMovementCategory;
  amount: number;
  notes: string;
  createdByUserId: string;
  createdByName: string;
  createdAtMs: number;
}

export interface AppUserRecord {
  id: string;
  name: string;
  role: 'owner' | 'cashier';
  email: string | null;
  pinHash: string | null;
  isActive: boolean;
  createdAtMs: number;
}

export interface AuditLogRecord {
  id: string;
  actorUserId: string;
  actorName: string;
  action: string;
  entityType: string;
  entityId: string;
  beforeData: string | null;
  afterData: string | null;
  createdAtMs: number;
}

export interface StoreSettingsRecord {
  storeName: string;
  storeAddress: string;
  qrisMerchantName: string;
  qrisNmid: string;
  qrisImageUrl: string | null;
  updatedAtMs: number | null;
  updatedByUserId: string | null;
}

export interface SessionUser {
  userId: string;
  name: string;
  role: 'owner' | 'cashier';
}

export class ClientLedgerError extends Error {}

/** Ubah error teknis Firestore menjadi pesan yang bisa dipahami kasir. */
export function humanizeError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/unavailable|offline|network|failed to fetch/i.test(msg)) {
    return 'Koneksi internet terputus. Periksa jaringan lalu coba lagi — transaksi BELUM tersimpan.';
  }
  if (/permission|insufficient/i.test(msg)) {
    return 'Akses ditolak. Sesi mungkin berakhir — masukkan PIN lagi.';
  }
  if (/already exists|ALREADY_EXISTS/i.test(msg)) {
    return 'Data bentrok (mungkin terkirim dua kali). Periksa daftar transaksi sebelum mengulang.';
  }
  return msg || 'Terjadi kesalahan. Coba lagi.';
}

const SESSION_TTL_MS = 15 * 60 * 1000;
const SESSION_STORAGE_KEY = 'warung_client_session_v1';
const SESSION_REFRESH_INTERVAL_MS = 5 * 60 * 1000;

interface ClientSession {
  sessionId: string;
  role: 'owner' | 'cashier';
  expiresAtMs: number;
  lastRefreshMs: number;
}

let activeSession: ClientSession | null = null;

/** Buat dokumen sesi di Firestore (dipakai security rules utk otorisasi). */
async function createSessionDoc(
  sessionId: string,
  user: SessionUser,
  expiresAtMs: number
): Promise<void> {
  await setDoc(doc(getFs(), 'sessions', sessionId), {
    userId: user.userId,
    name: user.name,
    role: user.role,
    createdAtMs: Date.now(),
    expiresAtMs,
  });
  // Simpan tanggal WIB berjalan untuk penegakan rules.
  // Wajib membawa _ses karena rules system_meta butuh sesi aktif; sesi baru
  // ini belum masuk ke `activeSession`, jadi pakai sessionId eksplisit.
  await setDoc(doc(getFs(), 'system_meta', 'wib_today'), {
    date: todayInJakarta(),
    updatedAtMs: Date.now(),
    _ses: sessionId,
  });
}

async function refreshSession(): Promise<void> {
  if (!activeSession) return;
  const now = Date.now();
  if (now - activeSession.lastRefreshMs < SESSION_REFRESH_INTERVAL_MS) return;
  const newExpiry = now + SESSION_TTL_MS;
  await setDoc(
    doc(getFs(), 'sessions', activeSession.sessionId),
    { expiresAtMs: newExpiry },
    { merge: true }
  ).catch(() => {});
  // Segarkan tanggal WIB agar penegakan shift lintas hari ikut berjalan
  // walau app dibiarkan terbuka melewati tengah malam.
  await setDoc(doc(getFs(), 'system_meta', 'wib_today'), {
    date: todayInJakarta(),
    updatedAtMs: Date.now(),
    _ses: activeSession.sessionId,
  }).catch(() => {});

  activeSession = { ...activeSession, expiresAtMs: newExpiry, lastRefreshMs: now };
  localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(activeSession));
}

/** Pulihkan sesi dari localStorage setelah reload halaman. */
function restoreSessionFromStorage(): void {
  if (activeSession) return;
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as ClientSession;
    if (
      typeof parsed?.sessionId === 'string' &&
      typeof parsed?.expiresAtMs === 'number' &&
      (parsed.role === 'owner' || parsed.role === 'cashier') &&
      parsed.expiresAtMs > Date.now()
    ) {
      activeSession = { ...parsed, lastRefreshMs: Date.now() };
    } else {
      localStorage.removeItem(SESSION_STORAGE_KEY);
    }
  } catch {
    localStorage.removeItem(SESSION_STORAGE_KEY);
  }
}

async function ensureSession(): Promise<void> {
  restoreSessionFromStorage();
  if (!activeSession) {
    throw new ClientLedgerError('Sesi berakhir. Masukkan PIN lagi.');
  }
  if (Date.now() > activeSession.expiresAtMs) {
    await logoutSession();
    throw new ClientLedgerError('Sesi berakhir. Masukkan PIN lagi.');
  }
  await refreshSession();
}

async function logoutSession(): Promise<void> {
  if (activeSession) {
    await deleteDoc(doc(getFs(), 'sessions', activeSession.sessionId)).catch(() => {});
  }
  activeSession = null;
  localStorage.removeItem(SESSION_STORAGE_KEY);
}

function newSessionId(): string {
  return crypto.randomUUID().replace(/-/g, '').slice(0, 24);
}

/** Tambahkan tanda sesi ke payload tulisan (divalidasi security rules). */
function withSes<T extends object>(data: T): T & { _ses: string } {
  restoreSessionFromStorage();
  if (!activeSession || Date.now() > activeSession.expiresAtMs) {
    throw new ClientLedgerError('Sesi berakhir. Masukkan PIN lagi.');
  }
  return { ...data, _ses: activeSession.sessionId };
}

function assertInt(value: number, label: string): void {
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < 0) {
    throw new ClientLedgerError(`${label} tidak valid.`);
  }
}

function assertOwner(actor: SessionUser): void {
  if (actor.role !== 'owner') {
    throw new ClientLedgerError('Aksi ini hanya dapat dilakukan Owner.');
  }
}

/** Tanggal hari ini zona WIB, format YYYY-MM-DD. */
export function todayInJakarta(): string {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Jakarta',
  }).format(new Date());
}

/**
 * True bila buku/shift berasal dari hari sebelumnya (WIB) dan belum ditutup.
 * Warung 24 jam: shift sah melewati tengah malam. Dipakai HANYA untuk
 * peringatan di UI, bukan blokir.
 */
export function isStaleShift(book: {
  bookDate: string;
  status: DailyBookStatus;
}): boolean {
  return book.status !== 'closed' && book.bookDate !== todayInJakarta();
}

/** Lempar error bila aktor bukan kasir pemegang shift ini (owner dikecualikan). */
function assertShiftHolder(
  actor: SessionUser,
  book: { cashierUserId: string; cashierName: string }
): void {
  if (actor.role === 'owner') return;
  if (book.cashierUserId && book.cashierUserId !== actor.userId) {
    throw new ClientLedgerError(
      `Shift ini dipegang oleh ${book.cashierName || 'kasir lain'}. Anda tidak dapat melakukan transaksi pada shift ini.`
    );
  }
}

// ---------- Users & login ----------

const PBKDF2_ITERATIONS = 600_000;

async function derivePinHash(pin: string, salt: string): Promise<string> {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(pin),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: new TextEncoder().encode(salt),
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return Array.from(new Uint8Array(bits))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Verifikasi PIN mendukung dua format hash:
 * - Format lama: plain SHA-256 (unsalted-per-attempt legacy "sha256").
 * - Format baru: PBKDF2-SHA256 100k iterasi ("pbkdf2$...").
 * Hash lama dimigrasi ke PBKDF2 secara transparan saat login sukses.
 */
async function verifyPinHash(
  pin: string,
  userId: string,
  storedHash: string
): Promise<{ ok: boolean; upgradedHash: string | null }> {
  if (storedHash.startsWith('pbkdf2$')) {
    const expected = storedHash.slice('pbkdf2$'.length);
    const computed = await derivePinHash(pin, userId);
    return { ok: computed === expected, upgradedHash: null };
  }
  // legacy sha256(salt:pin)
  const data = new TextEncoder().encode(`${userId}:${pin}`);
  const buf = await crypto.subtle.digest('SHA-256', data);
  const legacy = Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  if (legacy === storedHash) {
    return { ok: true, upgradedHash: `pbkdf2$${await derivePinHash(pin, userId)}` };
  }
  return { ok: false, upgradedHash: null };
}

/** Hash PIN untuk menyimpan/mengubah PIN user (dipakai Owner). */
export function pinHashForUser(userId: string, pin: string): Promise<string> {
  if (!/^\d{4,6}$/.test(pin)) {
    throw new ClientLedgerError('PIN harus berupa 4 sampai 6 angka.');
  }
  return derivePinHash(pin, userId).then((h) => `pbkdf2$${h}`);
}

export async function listAppUsers(): Promise<AppUserRecord[]> {
  const snap = await getDocs(collection(getFs(), 'users'));
  return snap.docs.map((d) => ({ ...(d.data() as AppUserRecord), id: d.id }));
}

export async function loginWithPin(
  pin: string
): Promise<{ user: SessionUser; record: AppUserRecord }> {
  if (!/^\d{4,6}$/.test(pin)) {
    throw new ClientLedgerError('PIN harus berupa 4 sampai 6 angka.');
  }
  // Rate limit sederhana di localStorage: maks 5 gagal per menit
  const rlKey = 'warung_pin_attempts';
  const now = Date.now();
  const attempts: number[] = JSON.parse(
    localStorage.getItem(rlKey) ?? '[]'
  ).filter((t: number) => now - t < 60_000);
  if (attempts.length >= 5) {
    throw new ClientLedgerError('Terlalu banyak percobaan PIN. Tunggu 1 menit.');
  }

  const users = (await listAppUsers()).filter((u) => u.isActive && u.pinHash);
  for (const candidate of users) {
    const { ok, upgradedHash } = await verifyPinHash(
      pin,
      candidate.id,
      candidate.pinHash as string
    );
    if (ok) {
      localStorage.setItem(rlKey, JSON.stringify([]));
      // Catatan: hash legacy tetap valid sampai Owner mengganti PIN user
      // (penulisan users butuh sesi Owner, jadi tidak dimigrasi saat login).
      void upgradedHash;
      const user: SessionUser = {
        userId: candidate.id,
        name: candidate.name,
        role: candidate.role,
      };
      // Buat sesi Firestore utk security rules
      const sessionId = newSessionId();
      const expiresAtMs = Date.now() + SESSION_TTL_MS;
      await createSessionDoc(sessionId, user, expiresAtMs);
      activeSession = {
        sessionId,
        role: candidate.role,
        expiresAtMs,
        lastRefreshMs: Date.now(),
      };
      localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(activeSession));
      // Jejak login (append-only): siapa, kapan, perangkat waktu.
      await setDoc(doc(getFs(), 'audit_logs', `${activeSession.sessionId}_login`), {
        id: `${activeSession.sessionId}_login`,
        actorUserId: candidate.id,
        actorName: candidate.name,
        action: 'LOGIN',
        entityType: 'Session',
        entityId: activeSession.sessionId,
        beforeData: null,
        afterData: JSON.stringify({ role: candidate.role }),
        createdAtMs: Date.now(),
      }).catch(() => {});
      return { user, record: candidate };
    }
  }
  attempts.push(now);
  localStorage.setItem(rlKey, JSON.stringify(attempts));
  throw new ClientLedgerError('PIN tidak dikenali. Silakan coba lagi.');
}

export async function logoutClientSession(): Promise<void> {
  await logoutSession();
}

export async function saveAppUser(
  actor: SessionUser,
  user: AppUserRecord
): Promise<void> {
  assertOwner(actor);
  await ensureSession();
  await setDoc(doc(getFs(), 'users', user.id), withSes(user));
}

// ---------- Cache katalog (hemat read & egress) ----------
//
// Katalog (137 menu + foto base64 ±3,9 MB) tidak boleh diunduh ulang setiap
// login/checkout. Versi katalog disimpan di `system_meta/catalog_version`;
// satu read kecil itu cukup untuk memutuskan apakah cache perangkat masih sah.

const IDB_NAME = 'warung_cache_v1';
const IDB_STORE = 'kv';

let catalogStore: AsyncKeyValueStore | null = null;
let catalogMemo: CatalogSnapshot | null = null;

function openIdb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) {
          req.result.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Penyimpanan cache perangkat. IndexedDB dipakai karena katalog (>3 MB foto)
 * melewati kuota localStorage. Bila tidak tersedia (SSR/prerender, mode
 * privat), pakai penyimpanan kosong: aplikasi tetap benar, hanya lebih boros.
 */
function getCatalogStore(): AsyncKeyValueStore {
  if (catalogStore) return catalogStore;
  if (typeof indexedDB === 'undefined') {
    catalogStore = {
      async get() {
        return undefined;
      },
      async set() {},
    };
    return catalogStore;
  }
  const dbPromise = openIdb();
  catalogStore = {
    async get(key) {
      const db = await dbPromise;
      if (!db) return undefined;
      return new Promise((resolve) => {
        try {
          const req = db.transaction(IDB_STORE, 'readonly').objectStore(IDB_STORE).get(key);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(undefined);
        } catch {
          resolve(undefined);
        }
      });
    },
    async set(key, value) {
      const db = await dbPromise;
      if (!db) return;
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, 'readwrite');
          tx.objectStore(IDB_STORE).put(value, key);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        } catch {
          resolve();
        }
      });
    },
  };
  return catalogStore;
}

/** Versi katalog di Firestore (1 read). 0 bila dokumen belum pernah dibuat. */
export async function getCatalogVersion(): Promise<number> {
  const snap = await getDoc(doc(getFs(), 'system_meta', 'catalog_version'));
  if (!snap.exists()) return 0;
  const value = snap.data().version;
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/**
 * Tandai katalog berubah supaya semua perangkat mengunduh ulang.
 * Dipanggil dari setiap penulisan katalog (menu, kategori, bahan, pengaturan).
 */
async function bumpCatalogVersion(): Promise<void> {
  clearCatalogMemo();
  try {
    await setDoc(
      doc(getFs(), 'system_meta', 'catalog_version'),
      withSes({ version: Date.now() })
    );
  } catch {
    // Gagal menandai bukan alasan menggagalkan penyimpanan data owner;
    // cache tetap akan kedaluwarsa lewat CATALOG_MAX_AGE_MS.
  }
}

export interface CatalogData {
  menuItems: MenuItemRecord[];
  categories: CategoryRecord[];
  ingredients: IngredientRecord[];
  storeSettings: StoreSettingsRecord | null;
}

/**
 * Katalog siap pakai: memori → cache perangkat → Firestore.
 * Biaya normal 1 read (dokumen versi) saat cache masih sah.
 */
export async function loadCatalog(): Promise<CatalogData> {
  const version = await getCatalogVersion();
  if (catalogMemo && catalogMemo.version === version) return catalogMemo;

  const store = getCatalogStore();
  const cached = await readCatalogCache(store, version, Date.now());
  if (cached) {
    catalogMemo = cached;
    return cached;
  }

  const [menuItems, categories, ingredients, storeSettings] = await Promise.all([
    listMenuItems(),
    listCategories(),
    listIngredients(),
    getStoreSettings(),
  ]);
  const snapshot: CatalogSnapshot = {
    version,
    savedAtMs: Date.now(),
    menuItems,
    categories,
    ingredients,
    storeSettings,
  };
  await writeCatalogCache(store, snapshot);
  catalogMemo = snapshot;
  return snapshot;
}

/** Buang memo katalog di perangkat ini (dipakai setelah owner mengedit). */
function clearCatalogMemo(): void {
  catalogMemo = null;
}

// ---------- Katalog ----------

export async function listCategories(): Promise<CategoryRecord[]> {
  const snap = await getDocs(collection(getFs(), 'categories'));
  return snap.docs
    .map((d) => ({ ...(d.data() as CategoryRecord), id: d.id }))
    .sort((a, b) => a.sortOrder - b.sortOrder);
}

export async function saveCategory(
  actor: SessionUser,
  category: CategoryRecord
): Promise<void> {
  assertOwner(actor);
  await ensureSession();
  await setDoc(doc(getFs(), 'categories', category.id), withSes(category));
  await bumpCatalogVersion();
}

export async function listMenuItems(): Promise<MenuItemRecord[]> {
  const snap = await getDocs(collection(getFs(), 'menu_items'));
  return snap.docs
    .map((d) => ({ ...(d.data() as MenuItemRecord), id: d.id }))
    .sort((a, b) => a.sortOrder - b.sortOrder);
}

export async function saveMenuItem(
  actor: SessionUser,
  item: MenuItemRecord
): Promise<void> {
  assertOwner(actor);
  assertInt(item.salePrice, 'Harga jual');
  if (item.salePrice <= 0) {
    throw new ClientLedgerError('Harga jual harus lebih dari 0.');
  }
  await ensureSession();
  await setDoc(doc(getFs(), 'menu_items', item.id), withSes(item));
  await bumpCatalogVersion();
}

export async function listIngredients(): Promise<IngredientRecord[]> {
  const snap = await getDocs(collection(getFs(), 'ingredients'));
  return snap.docs
    .map((d) => ({ ...(d.data() as IngredientRecord), id: d.id }))
    .sort((a, b) => a.sortOrder - b.sortOrder);
}

export async function saveIngredient(
  actor: SessionUser,
  ingredient: IngredientRecord
): Promise<void> {
  assertOwner(actor);
  if (!ingredient.name.trim()) {
    throw new ClientLedgerError('Nama bahan wajib diisi.');
  }
  await ensureSession();
  await setDoc(
    doc(getFs(), 'ingredients', ingredient.id),
    withSes({ ...ingredient, name: ingredient.name.trim() })
  );
  await bumpCatalogVersion();
}

export async function saveMenuRecipe(
  actor: SessionUser,
  menuItemId: string,
  recipe: RecipeEntry[]
): Promise<void> {
  assertOwner(actor);
  await ensureSession();
  const menuRef = doc(getFs(), 'menu_items', menuItemId);
  const menuSnap = await getDoc(menuRef);
  if (!menuSnap.exists()) {
    throw new ClientLedgerError('Menu tidak ditemukan.');
  }
  const menu = menuSnap.data() as MenuItemRecord;
  for (const entry of recipe) {
    if (!Number.isInteger(entry.qty) || entry.qty <= 0) {
      throw new ClientLedgerError('Jumlah bahan harus bilangan bulat lebih dari 0.');
    }
  }
  const ingredients = await listIngredients();
  const knownIds = new Set(ingredients.map((i) => i.id));
  for (const entry of recipe) {
    if (!knownIds.has(entry.ingredientId)) {
      throw new ClientLedgerError(`Bahan ${entry.ingredientId} tidak ditemukan.`);
    }
  }
  await updateDoc(menuRef, withSes({ recipe }));
  await bumpCatalogVersion();
  await writeAuditLog(
    actor,
    'SAVE_MENU_RECIPE',
    'MenuItem',
    menuItemId,
    menu.recipe ?? [],
    recipe
  );
}

// ---------- Buku harian ----------

export async function listDailyBooks(): Promise<DailyBookRecord[]> {
  const snap = await getDocs(
    query(collection(getFs(), 'daily_books'), orderBy('bookDate', 'asc'))
  );
  return snap.docs.map((d) => ({ ...(d.data() as DailyBookRecord), id: d.id }));
}

async function saveDailyBook(book: DailyBookRecord): Promise<void> {
  await ensureSession();
  await setDoc(doc(getFs(), 'daily_books', book.id), withSes(book));
}

export async function openDailyBook(
  actor: SessionUser,
  input: {
    bookDate: string;
    openingCashAmount: number;
    cashierUserId: string;
    cashierName: string;
    shiftLabel?: string;
    openingIngredients?: IngredientQty[];
  }
): Promise<DailyBookRecord> {
  assertOwner(actor);
  assertInt(input.openingCashAmount, 'Modal uang kembalian awal');
  for (const entry of input.openingIngredients ?? []) {
    assertInt(entry.qty, `Stok awal bahan ${entry.ingredientId}`);
  }
  await ensureSession();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.bookDate)) {
    throw new ClientLedgerError('Format tanggal buku tidak valid.');
  }
  if (input.bookDate > todayInJakarta()) {
    throw new ClientLedgerError('Buku tidak boleh dibuka untuk tanggal masa depan.');
  }
  if (input.bookDate !== todayInJakarta()) {
    throw new ClientLedgerError(
      'Shift hanya boleh dibuka untuk tanggal hari ini (WIB). Tanggal lampau sudah tertutup otomatis.'
    );
  }
  if (!input.cashierUserId) {
    throw new ClientLedgerError('Pilih kasir yang bertugas pada shift ini.');
  }

  const guardRef = doc(getFs(), 'system_meta', 'active_book_lock');
  return runTransaction(getFs(), async (tx) => {
    const guardDoc = await tx.get(guardRef);
    const existingLockId = guardDoc.exists()
      ? (guardDoc.data()!.dailyBookId as string | null)
      : null;
    if (existingLockId) {
      const lockTarget = await tx.get(
        doc(getFs(), 'daily_books', existingLockId)
      );
      if (lockTarget.exists()) {
        const st = lockTarget.data()!.status as DailyBookStatus;
        if (st !== 'closed') {
          throw new ClientLedgerError(
            st === 'menunggu_konfirmasi'
              ? 'Shift sebelumnya belum dikonfirmasi tutup oleh Owner.'
              : 'Masih ada shift yang berjalan. Tutup shift tersebut terlebih dahulu.'
          );
        }
      }
    }
    const newBookId = doc(collection(getFs(), 'daily_books')).id;
    tx.set(
      guardRef,
      withSes({ dailyBookId: newBookId, updatedAtMs: Date.now() })
    );
    const book: DailyBookRecord = {
      id: newBookId,
      bookDate: input.bookDate,
      shiftLabel: (input.shiftLabel ?? '').trim() || 'Shift 1',
      cashierUserId: input.cashierUserId,
      cashierName: input.cashierName,
      status: 'open',
      openedByUserId: actor.userId,
      openedAtMs: Date.now(),
      openingCashAmount: input.openingCashAmount,
      closedByUserId: null,
      closedAtMs: null,
      submittedByUserId: null,
      submittedAtMs: null,
      rejectionReason: null,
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
      openingIngredients: mergeIngredientQty(input.openingIngredients ?? []),
      actualClosingIngredients: [],
    };
    tx.set(doc(getFs(), 'daily_books', book.id), withSes(book));
    return book;
  });
}

// ---------- Agregat & rekonsiliasi ----------

async function computeBookAggregates(bookId: string) {
  const [txSnap, mvSnap] = await Promise.all([
    getDocs(query(collection(getFs(), 'transactions'), where('dailyBookId', '==', bookId))),
    getDocs(query(collection(getFs(), 'cash_movements'), where('dailyBookId', '==', bookId))),
  ]);
  const paidTx = txSnap.docs
    .map((d) => d.data() as TransactionRecord)
    .filter((t) => t.status === 'paid');
  const movements = mvSnap.docs.map((d) => d.data() as CashMovementRecord);

  const paidCashSalesTotal = paidTx
    .filter((t) => t.paymentMethod === 'cash')
    .reduce((acc, t) => acc + t.totalAmount, 0);
  const paidQrisSalesTotal = paidTx
    .filter((t) => t.paymentMethod === 'qris')
    .reduce((acc, t) => acc + t.totalAmount, 0);

  const sum = (pred: (m: CashMovementRecord) => boolean) =>
    movements.filter(pred).reduce((acc, m) => acc + m.amount, 0);

  return {
    paidCashSalesTotal,
    paidQrisSalesTotal,
    cashDrawerInTotal: sum((m) => m.type === 'cash_in' && m.source === 'cash_drawer'),
    cashDrawerOutTotal: sum((m) => m.type === 'cash_out' && m.source === 'cash_drawer'),
    qrisInTotal: sum((m) => m.type === 'cash_in' && m.source === 'qris_bank'),
    qrisOutTotal: sum((m) => m.type === 'cash_out' && m.source === 'qris_bank'),
    // Expense = pengeluaran riil saja; tarik modal & transfer antar kas bukan beban.
    totalExpenseOut: sum((m) => isExpenseMovement(m)),
  };
}

async function recalculateBook(book: DailyBookRecord): Promise<DailyBookRecord> {
  // Atomik: agregat & rekap ditulis dalam satu transaksi Firestore sehingga
  // pembatalan owner bersamaan dengan checkout kasir tidak saling menimpa.
  return runTransaction(getFs(), async (tx) => {
    const bookRef = doc(getFs(), 'daily_books', book.id);
    const bookDoc = await tx.get(bookRef);
    if (!bookDoc.exists()) {
      throw new ClientLedgerError('Buku harian tidak ditemukan.');
    }
    const fresh = { ...(bookDoc.data() as DailyBookRecord), id: book.id };
    const agg = await computeBookAggregates(book.id);
    const recon = calculateDailyBookReconciliation({
      openingCashAmount: fresh.openingCashAmount,
      ...agg,
      actualCashCounted: fresh.actualCashCounted ?? 0,
      actualQrisCounted: fresh.actualQrisCounted ?? 0,
    });
    const updated: DailyBookRecord = {
      ...fresh,
      expectedCashAmount: recon.expectedCashAmount,
      expectedQrisAmount: recon.expectedQrisAmount,
      totalSalesAmount: recon.totalSalesAmount,
      totalExpenseAmount: recon.totalExpenseAmount,
      netIncomeAmount: recon.netIncomeAmount,
    };
    tx.set(bookRef, withSes(updated));
    return updated;
  });
}

// ---------- Transaksi ----------

export async function recordTransaction(
  actor: SessionUser,
  input: {
    bookId: string;
    paymentMethod: 'cash' | 'qris';
    paidAmount: number;
    items: Array<{ menuItemId: string; quantity: number }>;
    notes?: string;
  }
): Promise<TransactionRecord> {
  assertInt(input.paidAmount, 'Uang diterima');
  await ensureSession();
  if (input.items.length === 0) {
    throw new ClientLedgerError('Belum ada item. Pilih menu untuk mulai transaksi.');
  }

  const [books, catalog] = await Promise.all([listDailyBooks(), loadCatalog()]);
  const menu = catalog.menuItems;
  const cats = catalog.categories;
  const book = books.find((b) => b.id === input.bookId);
  if (!book) throw new ClientLedgerError('Buku harian tidak ditemukan.');
  if (book.status !== 'open') {
    throw new ClientLedgerError(
      book.status === 'menunggu_konfirmasi'
        ? 'Shift sudah diajukan tutup dan menunggu konfirmasi Owner. Transaksi baru terkunci.'
        : 'Shift ini belum dibuka atau sudah ditutup. Hubungi Owner.'
    );
  }
  assertShiftHolder(actor, book);

  const snapshots = input.items.map((entry) => {
    const item = menu.find((m) => m.id === entry.menuItemId);
    if (!item) throw new ClientLedgerError('Item menu tidak ditemukan.');
    if (!item.isActive) {
      throw new ClientLedgerError(`Menu ${item.name} sedang tidak aktif.`);
    }
    return {
      menuItemId: item.id,
      itemNameSnapshot: item.name,
      categoryNameSnapshot:
        cats.find((c) => c.id === item.categoryId)?.name ?? 'Umum',
      unitPriceSnapshot: item.salePrice,
      quantity: entry.quantity,
    };
  });

  const { lineTotals, totalAmount } = calculateCartTotals(
    snapshots.map((s) => ({ unitPrice: s.unitPriceSnapshot, quantity: s.quantity }))
  );
  const payment = calculatePaymentChange(totalAmount, input.paidAmount, input.paymentMethod);

  const recipeByMenu = new Map(
    snapshots.map((s) => [s.menuItemId, menu.find((m) => m.id === s.menuItemId)?.recipe ?? []])
  );
  const ingredientUsage = computeIngredientUsage(
    snapshots.map((s) => ({ recipe: recipeByMenu.get(s.menuItemId), quantity: s.quantity }))
  );

  const txId = doc(collection(getFs(), 'transactions')).id;
  const now = Date.now();
  const items: TransactionItemRecord[] = snapshots.map((snap, idx) => ({
    id: `${txId}_${idx}`,
    transactionId: txId,
    menuItemId: snap.menuItemId,
    categoryNameSnapshot: snap.categoryNameSnapshot,
    itemNameSnapshot: snap.itemNameSnapshot,
    unitPriceSnapshot: snap.unitPriceSnapshot,
    quantity: snap.quantity,
    lineTotal: lineTotals[idx],
  }));

  const record: Omit<TransactionRecord, 'invoiceNumber'> = {
    id: txId,
    dailyBookId: book.id,
    createdByUserId: actor.userId,
    createdByName: actor.name,
    status: 'paid',
    paymentMethod: input.paymentMethod,
    totalAmount,
    paidAmount: payment.paidAmount,
    changeAmount: payment.changeAmount,
    notes: input.notes ?? null,
    createdAtMs: now,
    cancelledAtMs: null,
    cancelledByUserId: null,
    cancelReason: null,
    items,
    ingredientUsage,
  };

  const updatedBook = await runTransaction(getFs(), async (tx) => {
    const counterRef = doc(getFs(), 'system_meta', `invoice_${book.id}`);
    const counterDoc = await tx.get(counterRef);
    const seq = (counterDoc.exists() ? (counterDoc.data()!.seq as number) : 0) + 1;
    tx.set(counterRef, withSes({ seq }));
    const invoiceNumber = formatInvoiceNumber(book.bookDate, seq);
    tx.set(doc(getFs(), 'transactions', txId), withSes({ ...record, invoiceNumber }));
    for (const item of items) {
      tx.set(doc(getFs(), 'transaction_items', item.id), withSes(item));
    }
    return invoiceNumber;
  });

  await recalculateBook(book);
  await writeAuditLog(actor, 'CREATE_TRANSACTION', 'Transaction', txId, null, {
    invoiceNumber: updatedBook,
    totalAmount,
    paymentMethod: input.paymentMethod,
  });

  return { ...record, invoiceNumber: updatedBook, items };
}

export async function cancelTransaction(
  actor: SessionUser,
  transactionId: string,
  cancelReason: string
): Promise<void> {
  assertOwner(actor);
  await ensureSession();
  const reason = cancelReason.trim();
  if (!reason) throw new ClientLedgerError('Alasan pembatalan wajib diisi.');

  const trxRef = doc(getFs(), 'transactions', transactionId);
  const trxDoc = await getDoc(trxRef);
  if (!trxDoc.exists()) throw new ClientLedgerError('Transaksi tidak ditemukan.');
  const trx = trxDoc.data() as TransactionRecord;
  if (trx.status === 'cancelled') {
    throw new ClientLedgerError('Transaksi sudah dibatalkan sebelumnya.');
  }

  const books = await listDailyBooks();
  const book = books.find((b) => b.id === trx.dailyBookId);
  if (!book) throw new ClientLedgerError('Buku harian tidak ditemukan.');
  if (book.status !== 'open') {
    throw new ClientLedgerError(
      book.status === 'menunggu_konfirmasi'
        ? 'Shift sudah diajukan tutup dan menunggu konfirmasi Owner. Transaksi baru terkunci.'
        : 'Shift ini belum dibuka atau sudah ditutup. Hubungi Owner.'
    );
  }

  await setDoc(
    trxRef,
    withSes({
      ...trx,
      status: 'cancelled',
      cancelledAtMs: Date.now(),
      cancelledByUserId: actor.userId,
      cancelReason: reason,
    })
  );
  await recalculateBook(book);
  await writeAuditLog(
    actor,
    'CANCEL_TRANSACTION',
    'Transaction',
    transactionId,
    { status: 'paid', totalAmount: trx.totalAmount },
    { status: 'cancelled', cancelReason: reason }
  );
}

// ---------- Kas ----------

export async function recordCashMovement(
  actor: SessionUser,
  input: {
    bookId: string;
    type: 'cash_in' | 'cash_out';
    source: 'cash_drawer' | 'qris_bank';
    category: CashMovementRecord['category'];
    amount: number;
    notes: string;
  }
): Promise<CashMovementRecord> {
  await ensureSession();
  const books = await listDailyBooks();
  const book = books.find((b) => b.id === input.bookId);
  if (!book) throw new ClientLedgerError('Buku harian tidak ditemukan.');
  if (book.status !== 'open') {
    throw new ClientLedgerError(
      book.status === 'menunggu_konfirmasi'
        ? 'Shift sudah diajukan tutup. Catatan kas terkunci sampai Owner mengonfirmasi.'
        : 'Shift ini belum dibuka atau sudah ditutup.'
    );
  }
  assertShiftHolder(actor, book);
  assertInt(input.amount, 'Nominal kas');
  if (input.amount <= 0) {
    throw new ClientLedgerError('Nominal kas harus lebih dari 0.');
  }
  const notes = input.notes.trim();
  if (!notes) throw new ClientLedgerError('Keterangan kas wajib diisi.');
  try {
    assertCashCategory(input.type, input.category);
  } catch (err) {
    throw new ClientLedgerError(
      err instanceof Error ? err.message : 'Kategori kas tidak valid.'
    );
  }

  const movement: CashMovementRecord = {
    id: doc(collection(getFs(), 'cash_movements')).id,
    dailyBookId: book.id,
    type: input.type,
    source: input.source,
    category: input.category,
    amount: input.amount,
    notes,
    createdByUserId: actor.userId,
    createdByName: actor.name,
    createdAtMs: Date.now(),
  };
  await setDoc(doc(getFs(), 'cash_movements', movement.id), withSes(movement));
  await recalculateBook(book);
  await writeAuditLog(
    actor,
    'CREATE_CASH_MOVEMENT',
    'CashMovement',
    movement.id,
    null,
    movement
  );
  return movement;
}

export async function listCashMovements(bookId: string): Promise<CashMovementRecord[]> {
  const snap = await getDocs(
    query(
      collection(getFs(), 'cash_movements'),
      where('dailyBookId', '==', bookId)
    )
  );
  return snap.docs
    .map((d) => d.data() as CashMovementRecord)
    .sort((a, b) => a.createdAtMs - b.createdAtMs);
}

/** Semua mutasi kas lintas buku (untuk statistik all-time Owner). */
export async function listAllCashMovements(): Promise<CashMovementRecord[]> {
  const snap = await getDocs(
    query(
      collection(getFs(), 'cash_movements'),
      orderBy('createdAtMs', 'desc'),
      fsLimit(2000)
    )
  );
  return snap.docs.map((d) => d.data() as CashMovementRecord);
}

// ---------- Tutup / buka buku (alur shift) ----------

/** Kasir mengajukan tutup shift. Buku langsung terkunci dari transaksi baru. */
export async function submitCloseDailyBook(
  actor: SessionUser,
  input: {
    bookId: string;
    actualCashCounted: number;
    actualQrisCounted: number;
    closingNotes?: string;
    actualClosingIngredients?: IngredientQty[];
  }
): Promise<DailyBookRecord> {
  assertInt(input.actualCashCounted, 'Uang tunai dihitung');
  assertInt(input.actualQrisCounted, 'Uang QRIS dihitung');
  for (const entry of input.actualClosingIngredients ?? []) {
    assertInt(entry.qty, `Stok fisik bahan ${entry.ingredientId}`);
  }
  await ensureSession();
  const books = await listDailyBooks();
  const book = books.find((b) => b.id === input.bookId);
  if (!book) throw new ClientLedgerError('Buku harian tidak ditemukan.');
  if (book.status !== 'open') {
    throw new ClientLedgerError(
      book.status === 'menunggu_konfirmasi'
        ? 'Shift ini sudah diajukan dan menunggu konfirmasi Owner.'
        : 'Shift ini sudah ditutup.'
    );
  }
  if (book.cashierUserId !== actor.userId && actor.role !== 'owner') {
    throw new ClientLedgerError('Hanya kasir pemegang shift ini yang dapat mengajukan tutup.');
  }
  assertShiftHolder(actor, book);

  const agg = await computeBookAggregates(book.id);
  const recon = calculateDailyBookReconciliation({
    openingCashAmount: book.openingCashAmount,
    ...agg,
    actualCashCounted: input.actualCashCounted,
    actualQrisCounted: input.actualQrisCounted,
  });

  const notes = input.closingNotes?.trim() || null;
  if (recon.hasDiscrepancy && !notes) {
    throw new ClientLedgerError(
      'Wajib mengisi catatan penjelasan karena terdapat selisih uang.'
    );
  }

  const updated: DailyBookRecord = {
    ...book,
    status: 'menunggu_konfirmasi',
    submittedByUserId: actor.userId,
    submittedAtMs: Date.now(),
    rejectionReason: null,
    expectedCashAmount: recon.expectedCashAmount,
    actualCashCounted: input.actualCashCounted,
    cashDifference: recon.cashDifference,
    expectedQrisAmount: recon.expectedQrisAmount,
    actualQrisCounted: input.actualQrisCounted,
    qrisDifference: recon.qrisDifference,
    totalSalesAmount: recon.totalSalesAmount,
    totalExpenseAmount: recon.totalExpenseAmount,
    netIncomeAmount: recon.netIncomeAmount,
    closingNotes: notes,
    actualClosingIngredients: mergeIngredientCounts(
      input.actualClosingIngredients ?? []
    ),
  };
  await saveDailyBook(updated);
  await writeAuditLog(
    actor,
    'SUBMIT_CLOSE_BOOK',
    'DailyBook',
    book.id,
    { status: 'open' },
    {
      status: 'menunggu_konfirmasi',
      cashDifference: recon.cashDifference,
      qrisDifference: recon.qrisDifference,
      closingNotes: notes,
    }
  );
  return updated;
}

/** Owner mengonfirmasi tutup shift. Buku final & terkunci. */
export async function confirmCloseDailyBook(
  actor: SessionUser,
  input: { bookId: string; ownerNote?: string }
): Promise<DailyBookRecord> {
  assertOwner(actor);
  await ensureSession();
  const books = await listDailyBooks();
  const book = books.find((b) => b.id === input.bookId);
  if (!book) throw new ClientLedgerError('Buku harian tidak ditemukan.');
  if (book.status !== 'menunggu_konfirmasi') {
    throw new ClientLedgerError(
      'Tidak ada pengajuan tutup buku yang menunggu konfirmasi.'
    );
  }

  const updated: DailyBookRecord = {
    ...book,
    status: 'closed',
    closedByUserId: actor.userId,
    closedAtMs: Date.now(),
    closingNotes:
      book.closingNotes ??
      (input.ownerNote?.trim() ? input.ownerNote.trim() : null),
  };
  await saveDailyBook(updated);
  await writeAuditLog(
    actor,
    'CONFIRM_CLOSE_BOOK',
    'DailyBook',
    book.id,
    { status: 'menunggu_konfirmasi' },
    {
      status: 'closed',
      cashDifference: book.cashDifference,
      qrisDifference: book.qrisDifference,
    }
  );
  return updated;
}

/** Owner menolak pengajuan tutup: shift kembali aktif. */
export async function rejectCloseDailyBook(
  actor: SessionUser,
  input: { bookId: string; reason: string }
): Promise<DailyBookRecord> {
  assertOwner(actor);
  await ensureSession();
  const reason = input.reason.trim();
  if (!reason) throw new ClientLedgerError('Alasan penolakan wajib diisi.');
  const books = await listDailyBooks();
  const book = books.find((b) => b.id === input.bookId);
  if (!book) throw new ClientLedgerError('Buku harian tidak ditemukan.');
  if (book.status !== 'menunggu_konfirmasi') {
    throw new ClientLedgerError('Tidak ada pengajuan tutup buku yang dapat ditolak.');
  }

  const updated: DailyBookRecord = {
    ...book,
    status: 'open',
    submittedByUserId: null,
    submittedAtMs: null,
    rejectionReason: reason,
    actualCashCounted: null,
    cashDifference: null,
    actualQrisCounted: null,
    qrisDifference: null,
    closingNotes: null,
    actualClosingIngredients: [],
  };
  await saveDailyBook(updated);
  await writeAuditLog(
    actor,
    'REJECT_CLOSE_BOOK',
    'DailyBook',
    book.id,
    { status: 'menunggu_konfirmasi' },
    { status: 'open', reason }
  );
  return updated;
}

/** Owner membuka kembali buku yang sudah closed (koreksi). */
export async function reopenDailyBook(
  actor: SessionUser,
  bookId: string,
  reason: string
): Promise<DailyBookRecord> {
  assertOwner(actor);
  await ensureSession();
  const trimmed = reason.trim();
  if (!trimmed) throw new ClientLedgerError('Alasan pembukaan kembali buku wajib diisi.');
  const books = await listDailyBooks();
  const book = books.find((b) => b.id === bookId);
  if (!book) throw new ClientLedgerError('Buku harian tidak ditemukan.');
  if (book.status !== 'closed') {
    throw new ClientLedgerError('Buku ini masih terbuka, tidak perlu dibuka kembali.');
  }
  const otherActive = books.find(
    (b) => b.id !== book.id && b.status !== 'closed'
  );
  if (otherActive) {
    throw new ClientLedgerError(
      'Tutup shift lain terlebih dahulu sebelum membuka kembali buku ini.'
    );
  }
  const updated: DailyBookRecord = {
    ...book,
    status: 'open',
    closedByUserId: null,
    closedAtMs: null,
    actualCashCounted: null,
    cashDifference: null,
    actualQrisCounted: null,
    qrisDifference: null,
    closingNotes: null,
    actualClosingIngredients: [],
  };
  await saveDailyBook(updated);
  await writeAuditLog(actor, 'REOPEN_BOOK', 'DailyBook', bookId, { status: 'closed' }, {
    status: 'open',
    reason: trimmed,
  });
  return updated;
}

// ---------- Realtime ----------

/**
 * Pantau perubahan buku harian (buka/tutup shift oleh Owner dari perangkat
 * lain) sehingga layar kasir ikut terkunci/terbuka tanpa refresh manual.
 * Mengembalikan fungsi unsubscribe.
 */
export function watchDailyBooks(
  onChange: (books: DailyBookRecord[]) => void,
  onError?: (err: Error) => void
): () => void {
  return onSnapshot(
    collection(getFs(), 'daily_books'),
    (snap) => {
      onChange(
        snap.docs
          .map((d) => ({ ...(d.data() as DailyBookRecord), id: d.id }))
          .sort((a, b) => a.bookDate.localeCompare(b.bookDate))
      );
    },
    (err) => onError?.(err)
  );
}

// ---------- Laporan ----------

async function hydrateTransactions(
  txRecords: TransactionRecord[]
): Promise<Array<TransactionRecord & { items: TransactionItemRecord[] }>> {
  // transaction_items tidak menyimpan dailyBookId; ambil items per-transaksi
  // via where transactionId in [..] (chunk 10 sesuai limit 'in' Firestore).
  const itemsByTx = new Map<string, TransactionItemRecord[]>();
  const txIds = txRecords.map((t) => t.id);
  for (let i = 0; i < txIds.length; i += 10) {
    const chunk = txIds.slice(i, i + 10);
    const itemSnap = await getDocs(
      query(
        collection(getFs(), 'transaction_items'),
        where('transactionId', 'in', chunk)
      )
    );
    for (const d of itemSnap.docs) {
      const item = d.data() as TransactionItemRecord;
      const list = itemsByTx.get(item.transactionId) ?? [];
      list.push(item);
      itemsByTx.set(item.transactionId, list);
    }
  }
  return txRecords
    .map((t) => ({
      ...t,
      items: (itemsByTx.get(t.id) ?? []).sort(
        (a, b) => a.itemNameSnapshot.localeCompare(b.itemNameSnapshot)
      ),
    }))
    .sort((a, b) => a.createdAtMs - b.createdAtMs);
}

export async function listTransactions(bookId: string): Promise<TransactionRecord[]> {
  const txSnap = await getDocs(
    query(collection(getFs(), 'transactions'), where('dailyBookId', '==', bookId))
  );
  const txRecords = txSnap.docs.map((d) => d.data() as TransactionRecord);
  return hydrateTransactions(txRecords);
}

// CATATAN: rekap penjualan per menu & rekap bahan baku TIDAK lagi punya
// pembungkus `getMenuSalesReport(bookId)` / `getIngredientReconciliation(bookId)`
// di sini. Keduanya dulu memanggil `listTransactions(bookId)` sendiri-sendiri,
// sehingga satu layar mengunduh daftar nota yang sama 3x (dan daftar shift 2x).
// Sekarang pemanggil mengambil `listTransactions()` SEKALI lalu mengolahnya
// dengan fungsi murni di `src/lib/book-summary.ts`. Jangan tambahkan kembali
// pembungkus yang membaca Firestore sendiri.

export async function listAllTransactions(): Promise<TransactionRecord[]> {
  // Batasi 3000 transaksi terbaru: cukup untuk rekap & laporan operasional,
  // menjaga biaya baca Firestore tetap wajar (Spark: 50k read/hari).
  const txSnap = await getDocs(
    query(
      collection(getFs(), 'transactions'),
      orderBy('createdAtMs', 'desc'),
      fsLimit(3000)
    )
  );
  const txRecords = txSnap.docs.map((d) => d.data() as TransactionRecord);
  return hydrateTransactions(txRecords);
}

// ---------- Store settings & audit ----------

export async function getStoreSettings(): Promise<StoreSettingsRecord> {
  const d = await getDoc(doc(getFs(), 'store_settings', 'default'));
  if (d.exists()) return d.data() as StoreSettingsRecord;
  return {
    storeName: 'Warung Mak Enot',
    storeAddress: '',
    qrisMerchantName: 'WARUNG MAK ENOT',
    qrisNmid: '',
    qrisImageUrl: null,
    updatedAtMs: null,
    updatedByUserId: null,
  };
}

export async function saveStoreSettings(
  actor: SessionUser,
  patch: Partial<StoreSettingsRecord>
): Promise<StoreSettingsRecord> {
  assertOwner(actor);
  await ensureSession();
  const before = await getStoreSettings();
  const next: StoreSettingsRecord = {
    ...before,
    ...patch,
    updatedAtMs: Date.now(),
    updatedByUserId: actor.userId,
  };
  await setDoc(doc(getFs(), 'store_settings', 'default'), withSes(next));
  await bumpCatalogVersion();
  // Gambar QRIS (data URI besar) tidak ikut diaudit — cukup indikator berubah.
  await writeAuditLog(
    actor,
    'UPDATE_STORE_QRIS',
    'StoreSettings',
    'default',
    { ...before, qrisImageUrl: before.qrisImageUrl ? '[image]' : null },
    { ...next, qrisImageUrl: next.qrisImageUrl ? '[image]' : null }
  );
  return next;
}

async function writeAuditLog(
  actor: SessionUser,
  action: string,
  entityType: string,
  entityId: string,
  beforeData: unknown,
  afterData: unknown
): Promise<void> {
  await ensureSession();
  const entry: AuditLogRecord = {
    id: doc(collection(getFs(), 'audit_logs')).id,
    actorUserId: actor.userId,
    actorName: actor.name,
    action,
    entityType,
    entityId,
    beforeData: beforeData ? JSON.stringify(beforeData) : null,
    afterData: afterData ? JSON.stringify(afterData) : null,
    createdAtMs: Date.now(),
  };
  await setDoc(doc(getFs(), 'audit_logs', entry.id), withSes(entry));
}

export async function listAuditLogs(): Promise<AuditLogRecord[]> {
  const snap = await getDocs(
    query(collection(getFs(), 'audit_logs'), orderBy('createdAtMs', 'desc'), fsLimit(300))
  );
  return snap.docs.map((d) => d.data() as AuditLogRecord);
}
