// src/lib/catalog-cache.ts
// Cache katalog (menu, kategori, bahan, pengaturan toko) di perangkat.
//
// Alasan: katalog berisi 137 menu + foto base64 (±3,9 MB). Membacanya ulang
// setiap login/checkout menghabiskan kuota Firestore (Spark: 50k read/hari)
// dan egress. Cache divalidasi oleh satu dokumen kecil
// `system_meta/catalog_version` (1 read), sehingga katalog hanya diunduh ulang
// saat Owner benar-benar mengubahnya.
import type {
  CategoryRecord,
  IngredientRecord,
  MenuItemRecord,
  StoreSettingsRecord,
} from './client-ledger';

export interface CatalogSnapshot {
  version: number;
  savedAtMs: number;
  menuItems: MenuItemRecord[];
  categories: CategoryRecord[];
  ingredients: IngredientRecord[];
  storeSettings: StoreSettingsRecord | null;
}

/**
 * Penyimpanan async minimal (IndexedDB di browser, palsu di tes).
 * Dipilih IndexedDB, bukan localStorage, karena katalog (>3 MB foto base64)
 * melewati kuota localStorage ±5 MB.
 */
export interface AsyncKeyValueStore {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
}

export const CATALOG_CACHE_KEY = 'warung_catalog_cache_v1';

/**
 * Batas umur cache sebagai jaring pengaman bila versi tidak ter-bump
 * (mis. seeder resep menulis `menu_items` langsung lewat REST).
 */
export const CATALOG_MAX_AGE_MS = 6 * 60 * 60 * 1000;

function isValidSnapshot(
  value: unknown,
  version: number,
  nowMs: number,
  maxAgeMs: number
): value is CatalogSnapshot {
  if (typeof value !== 'object' || value === null) return false;
  const snap = value as Partial<CatalogSnapshot>;
  if (snap.version !== version) return false;
  if (typeof snap.savedAtMs !== 'number' || !Number.isFinite(snap.savedAtMs)) {
    return false;
  }
  // Jam perangkat mundur: jangan percaya cache.
  if (snap.savedAtMs > nowMs) return false;
  if (nowMs - snap.savedAtMs > maxAgeMs) return false;
  if (
    !Array.isArray(snap.menuItems) ||
    !Array.isArray(snap.categories) ||
    !Array.isArray(snap.ingredients)
  ) {
    return false;
  }
  return true;
}

/** Ambil cache bila versinya cocok dan belum kedaluwarsa. */
export async function readCatalogCache(
  store: AsyncKeyValueStore,
  version: number,
  nowMs: number,
  maxAgeMs: number = CATALOG_MAX_AGE_MS
): Promise<CatalogSnapshot | null> {
  try {
    const raw = await store.get(CATALOG_CACHE_KEY);
    if (!isValidSnapshot(raw, version, nowMs, maxAgeMs)) return null;
    return { ...raw, storeSettings: raw.storeSettings ?? null };
  } catch {
    // Penyimpanan tidak bisa dibaca (mode privat / diblokir): anggap kosong.
    return null;
  }
}

/** Simpan cache. Kegagalan (kuota penuh) tidak boleh menggagalkan aplikasi. */
export async function writeCatalogCache(
  store: AsyncKeyValueStore,
  snapshot: CatalogSnapshot
): Promise<void> {
  try {
    await store.set(CATALOG_CACHE_KEY, snapshot);
  } catch {
    // Cache hanya optimasi; abaikan bila perangkat menolak menulis.
  }
}
