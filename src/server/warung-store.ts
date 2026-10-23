// src/server/warung-store.ts
import crypto from 'crypto';
import {
  AuthService,
  PublicUserSummary,
} from '@/domain/auth/auth-service';
import { hashPassword, hashPin, SessionPayload } from '@/domain/auth/crypto';
import { PinRateLimiter } from '@/domain/auth/rate-limit';
import {
  AuditLogEntry,
  CatalogService,
  MenuItemRecord,
} from '@/domain/catalog/catalog-service';
import {
  DailyBookRecord,
  WarungLedgerService,
} from '@/domain/warung-ledger-service';
import { FirestoreRepository } from './firestore-repository';
import { StoreSettingsDoc, WarungRepository } from './repository-types';
import { FIREBASE_PROJECT_ID } from './firebase';

export const AUTH_SECRET = (() => {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error(
      'AUTH_SECRET wajib diset di environment (minimal 32 karakter).'
    );
  }
  return secret;
})();

export interface CulinaryIconPreset {
  emoji: string;
  label: string;
  bgStart: string;
  bgEnd: string;
  accent: string;
}

export const WARUNG_ICON_PRESETS: CulinaryIconPreset[] = [
  { emoji: '🍲', label: 'Soto / Berkuah', bgStart: '#FEF3C7', bgEnd: '#FDE68A', accent: '#D97706' },
  { emoji: '🥣', label: 'Bakso / Sup Daging', bgStart: '#FFEDD5', bgEnd: '#FDBA74', accent: '#EA580C' },
  { emoji: '🍚', label: 'Nasi Putih / Uduk', bgStart: '#F1F5F9', bgEnd: '#E2E8F0', accent: '#475569' },
  { emoji: '🍜', label: 'Mie / Bihun', bgStart: '#FEF9C3', bgEnd: '#FDE047', accent: '#CA8A04' },
  { emoji: '🍗', label: 'Ayam Goreng / Bakar', bgStart: '#FFEDD5', bgEnd: '#FED7AA', accent: '#C2410C' },
  { emoji: '🍢', label: 'Sate Telur / Usus', bgStart: '#FCE7F3', bgEnd: '#FBCFE8', accent: '#BE185D' },
  { emoji: '🍘', label: 'Tempe / Mendoan / Gorengan', bgStart: '#ECFCCB', bgEnd: '#D9F99D', accent: '#4D7C0F' },
  { emoji: '🥠', label: 'Kerupuk / Peyek', bgStart: '#E0F2FE', bgEnd: '#BAE6FD', accent: '#0284C7' },
  { emoji: '🥚', label: 'Telur Asin / Rebus', bgStart: '#FEF3C7', bgEnd: '#FDE68A', accent: '#B45309' },
  { emoji: '🌶️', label: 'Sambal / Ekstra Pedas', bgStart: '#FEE2E2', bgEnd: '#FECACA', accent: '#DC2626' },
  { emoji: '🧊', label: 'Es Teh / Minuman Es', bgStart: '#FEF9C3', bgEnd: '#FDE047', accent: '#CA8A04' },
  { emoji: '🍊', label: 'Es Jeruk / Jus Buah', bgStart: '#FFEDD5', bgEnd: '#FED7AA', accent: '#EA580C' },
  { emoji: '☕', label: 'Kopi Panas / Susu', bgStart: '#E7E5E4', bgEnd: '#D6D3D1', accent: '#57534E' },
  { emoji: '🍵', label: 'Teh Hangat / Wedang', bgStart: '#DCFCE7', bgEnd: '#BBF7D0', accent: '#15803D' },
  { emoji: '🥤', label: 'Air Mineral / Botol', bgStart: '#E0F2FE', bgEnd: '#BAE6FD', accent: '#0369A1' },
  { emoji: '🥥', label: 'Es Kelapa / Campur', bgStart: '#ECFDF5', bgEnd: '#A7F3D0', accent: '#047857' },
];

export function buildFoodIllustrationDataUri(
  emoji: string,
  label: string,
  bgStart = '#FEF3C7',
  bgEnd = '#FDE68A',
  accent = '#D97706'
): string {
  const preset = WARUNG_ICON_PRESETS.find((p) => p.emoji === emoji);
  const start = preset?.bgStart ?? bgStart;
  const end = preset?.bgEnd ?? bgEnd;
  const acc = preset?.accent ?? accent;

  const safeLabel = label
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300" width="400" height="300">
    <defs>
      <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${start}" />
        <stop offset="100%" stop-color="${end}" />
      </linearGradient>
    </defs>
    <rect width="400" height="300" rx="16" fill="url(#g)" />
    <circle cx="330" cy="60" r="85" fill="${acc}" opacity="0.14" />
    <circle cx="70" cy="240" r="95" fill="${acc}" opacity="0.12" />
    <circle cx="200" cy="135" r="76" fill="#FFFFFF" opacity="0.88" />
    <text x="200" y="158" font-size="76" text-anchor="middle">${emoji}</text>
    <rect x="40" y="232" width="320" height="38" rx="19" fill="#0F172A" opacity="0.72" />
    <text x="200" y="256" font-family="Plus Jakarta Sans, Inter, sans-serif" font-size="16" font-weight="700" fill="#FFFFFF" text-anchor="middle">${safeLabel}</text>
  </svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export interface WarungApp {
  auth: AuthService;
  catalog: CatalogService;
  ledger: WarungLedgerService;
  getStoreSettings: () => Promise<StoreSettingsDoc>;
  updateStoreSettings: (
    actor: SessionPayload,
    patch: {
      storeName?: string;
      qrisMerchantName?: string;
      qrisNmid?: string;
      qrisImageUrl?: string | null;
    }
  ) => Promise<StoreSettingsDoc>;
  recordSystemAuditLog: (
    actor: SessionPayload,
    action: string,
    entityType: string,
    entityId: string,
    beforeData: unknown,
    afterData: unknown
  ) => Promise<void>;
  listAllMenuItems: () => Promise<Array<MenuItemRecord & { categoryName: string }>>;
  listCombinedAuditLogs: () => Promise<AuditLogEntry[]>;
  listUsersForOwner: (actor: SessionPayload) => Promise<PublicUserSummary[]>;
}

/** Tanggal hari ini dalam zona WIB (Asia/Jakarta), format YYYY-MM-DD. */
export function todayInJakarta(): string {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Jakarta',
  }).format(new Date());
}

async function seedIfEmpty(repo: FirestoreRepository): Promise<void> {
  if (await repo.isSeeded()) return;

  const ownerPinHash = await hashPin('9999');
  const cashierPinHash = await hashPin('1234');
  const ownerPassHash = await hashPassword('owner123');

  await repo.saveUser({
    id: 'u-owner-1',
    name: 'Mak Enot (Owner)',
    role: 'owner',
    email: 'owner@warungmakenot.id',
    passwordHash: ownerPassHash,
    pinHash: ownerPinHash,
    isActive: true,
  });
  await repo.saveUser({
    id: 'u-cashier-1',
    name: 'Kasir Warung Mak Enot',
    role: 'cashier',
    email: null,
    passwordHash: null,
    pinHash: cashierPinHash,
    isActive: true,
  });

  const ownerSession: SessionPayload = {
    userId: 'u-owner-1',
    name: 'Mak Enot (Owner)',
    role: 'owner',
  };

  const catalog = new CatalogService(repo);
  const catSoto = await catalog.createCategory(ownerSession, {
    name: 'Soto & Makanan',
    sortOrder: 1,
  });
  const catMinuman = await catalog.createCategory(ownerSession, {
    name: 'Minuman',
    sortOrder: 2,
  });
  const catLauk = await catalog.createCategory(ownerSession, {
    name: 'Lauk & Tambahan',
    sortOrder: 3,
  });

  const menuSeed: Array<{
    categoryId: string;
    name: string;
    emoji: string;
    label: string;
    salePrice: number;
    sortOrder: number;
  }> = [
    { categoryId: catSoto.id, name: 'Soto Ayam Kampung', emoji: '🍲', label: 'Soto Ayam Kampung', salePrice: 15000, sortOrder: 1 },
    { categoryId: catSoto.id, name: 'Soto Daging Sapi', emoji: '🥣', label: 'Soto Daging Sapi', salePrice: 20000, sortOrder: 2 },
    { categoryId: catSoto.id, name: 'Nasi Putih', emoji: '🍚', label: 'Nasi Putih Pulen', salePrice: 4000, sortOrder: 3 },
    { categoryId: catMinuman.id, name: 'Es Teh Manis', emoji: '🧊', label: 'Es Teh Manis Segar', salePrice: 4000, sortOrder: 4 },
    { categoryId: catMinuman.id, name: 'Es Jeruk Peras', emoji: '🍊', label: 'Es Jeruk Peras Asli', salePrice: 6000, sortOrder: 5 },
    { categoryId: catMinuman.id, name: 'Kopi Hitam Panas', emoji: '☕', label: 'Kopi Hitam Tubruk', salePrice: 5000, sortOrder: 6 },
    { categoryId: catLauk.id, name: 'Sate Telur Puyuh', emoji: '🍢', label: 'Sate Telur Puyuh Bacem', salePrice: 4000, sortOrder: 7 },
    { categoryId: catLauk.id, name: 'Tempe / Mendoan', emoji: '🍘', label: 'Tempe Mendoan Hangat', salePrice: 2000, sortOrder: 8 },
    { categoryId: catLauk.id, name: 'Kerupuk Kaleng', emoji: '🥠', label: 'Kerupuk Kaleng Renyah', salePrice: 2000, sortOrder: 9 },
  ];

  for (const m of menuSeed) {
    await catalog.createMenuItem(ownerSession, {
      categoryId: m.categoryId,
      name: m.name,
      imageUrl: buildFoodIllustrationDataUri(m.emoji, m.label),
      salePrice: m.salePrice,
      sortOrder: m.sortOrder,
    });
  }

  await repo.saveStoreSettings({
    storeName: 'Warung Mak Enot',
    qrisMerchantName: 'WARUNG MAK ENOT',
    qrisNmid: '',
    qrisImageUrl: null,
    updatedAt: null,
    updatedByUserId: null,
  });

  // Buka buku harian pertama (hari ini, WIB) agar POS langsung siap dipakai.
  const ledger = new WarungLedgerService(repo);
  await ledger.openDailyBook(ownerSession, {
    bookDate: todayInJakarta(),
    openingCashAmount: 100000,
  });

  await repo.markSeeded();
}

export async function createWarungApp(): Promise<WarungApp> {
  const repo = new FirestoreRepository();
  await seedIfEmpty(repo);

  const limiter = new PinRateLimiter(5, 60_000);
  const auth = new AuthService(repo, limiter, AUTH_SECRET);
  const catalog = new CatalogService(repo);
  const ledger = new WarungLedgerService(repo);

  const getStoreSettings = async (): Promise<StoreSettingsDoc> => {
    return (
      (await repo.getStoreSettings()) ?? {
        storeName: 'Warung Mak Enot',
        qrisMerchantName: '',
        qrisNmid: '',
        qrisImageUrl: null,
        updatedAt: null,
        updatedByUserId: null,
      }
    );
  };

  const updateStoreSettings = async (
    actor: SessionPayload,
    patch: {
      storeName?: string;
      qrisMerchantName?: string;
      qrisNmid?: string;
      qrisImageUrl?: string | null;
    }
  ): Promise<StoreSettingsDoc> => {
    if (actor.role !== 'owner') {
      throw new Error('Hanya Owner yang dapat mengatur QRIS standar toko.');
    }
    const before = await getStoreSettings();

    const next: StoreSettingsDoc = { ...before };
    if (patch.storeName !== undefined && patch.storeName.trim()) {
      next.storeName = patch.storeName.trim();
    }
    if (patch.qrisMerchantName !== undefined) {
      next.qrisMerchantName = patch.qrisMerchantName.trim();
    }
    if (patch.qrisNmid !== undefined) {
      next.qrisNmid = patch.qrisNmid.trim();
    }
    if (patch.qrisImageUrl !== undefined) {
      next.qrisImageUrl = patch.qrisImageUrl;
    }
    next.updatedAt = new Date().toISOString();
    next.updatedByUserId = actor.userId;

    await repo.saveStoreSettings(next);
    await repo.saveAuditLog({
      id: crypto.randomUUID(),
      actorUserId: actor.userId,
      action: 'UPDATE_STORE_QRIS',
      entityType: 'StoreSettings',
      entityId: 'default',
      beforeData: JSON.stringify({
        storeName: before.storeName,
        qrisMerchantName: before.qrisMerchantName,
        qrisNmid: before.qrisNmid,
        hasQrisImage: Boolean(before.qrisImageUrl),
      }),
      afterData: JSON.stringify({
        storeName: next.storeName,
        qrisMerchantName: next.qrisMerchantName,
        qrisNmid: next.qrisNmid,
        hasQrisImage: Boolean(next.qrisImageUrl),
      }),
      createdAt: new Date(),
    });
    return next;
  };

  const recordSystemAuditLog = async (
    actor: SessionPayload,
    action: string,
    entityType: string,
    entityId: string,
    beforeData: unknown,
    afterData: unknown
  ): Promise<void> => {
    await repo.saveAuditLog({
      id: crypto.randomUUID(),
      actorUserId: actor.userId,
      action,
      entityType,
      entityId,
      beforeData: beforeData ? JSON.stringify(beforeData) : null,
      afterData: afterData ? JSON.stringify(afterData) : null,
      createdAt: new Date(),
    });
  };

  const listAllMenuItems = () => catalog.listAllMenuItems();
  const listCombinedAuditLogs = () => repo.listAuditLogs();
  const listUsersForOwner = (actor: SessionPayload) => auth.listUsers(actor);

  return {
    auth,
    catalog,
    ledger,
    getStoreSettings,
    updateStoreSettings,
    recordSystemAuditLog,
    listAllMenuItems,
    listCombinedAuditLogs,
    listUsersForOwner,
  };
}

const globalForWarung = globalThis as unknown as {
  warungAppPromise?: Promise<WarungApp>;
  warungAppSchemaVersion?: number;
};

const CURRENT_STORE_SCHEMA_VERSION = 3;

export function getWarungApp(): Promise<WarungApp> {
  if (
    !globalForWarung.warungAppPromise ||
    globalForWarung.warungAppSchemaVersion !== CURRENT_STORE_SCHEMA_VERSION
  ) {
    globalForWarung.warungAppSchemaVersion = CURRENT_STORE_SCHEMA_VERSION;
    globalForWarung.warungAppPromise = createWarungApp();
  }
  return globalForWarung.warungAppPromise;
}

export function resetWarungAppSingleton(): void {
  globalForWarung.warungAppPromise = undefined;
}

export { FIREBASE_PROJECT_ID };
