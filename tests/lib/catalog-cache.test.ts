// Tes cache katalog (menu, kategori, bahan, pengaturan toko).
// Murni: store diinjeksi palsu, tidak menyentuh localStorage/IndexedDB
// maupun jaringan.
import { describe, expect, it } from 'vitest';
import {
  CATALOG_CACHE_KEY,
  readCatalogCache,
  writeCatalogCache,
} from '../../src/lib/catalog-cache';
import type {
  AsyncKeyValueStore,
  CatalogSnapshot,
} from '../../src/lib/catalog-cache';

const NOW = 1_800_000_000_000;
const HOUR = 60 * 60 * 1000;

function fakeStore(initial: Record<string, unknown> = {}) {
  const data: Record<string, unknown> = { ...initial };
  const store: AsyncKeyValueStore = {
    async get(key) {
      return data[key];
    },
    async set(key, value) {
      data[key] = value;
    },
  };
  return { store, data };
}

function snapshot(overrides: Partial<CatalogSnapshot> = {}): CatalogSnapshot {
  return {
    version: 42,
    savedAtMs: NOW,
    menuItems: [
      {
        id: 'm1',
        categoryId: 'c1',
        name: 'Soto Ayam',
        imageUrl: null,
        salePrice: 15000,
        sortOrder: 1,
        isActive: true,
      },
    ],
    categories: [{ id: 'c1', name: 'Makanan', sortOrder: 1, isActive: true }],
    ingredients: [
      { id: 'i1', name: 'Ayam', unit: 'potong', isActive: true, sortOrder: 1 },
    ],
    storeSettings: null,
    ...overrides,
  };
}

describe('readCatalogCache', () => {
  it('mengembalikan snapshot saat versi cocok dan masih segar', async () => {
    const { store } = fakeStore({ [CATALOG_CACHE_KEY]: snapshot() });

    const result = await readCatalogCache(store, 42, NOW + HOUR);

    expect(result?.menuItems).toHaveLength(1);
    expect(result?.menuItems[0].name).toBe('Soto Ayam');
  });

  it('mengembalikan null saat versi Firestore berbeda (katalog diedit)', async () => {
    const { store } = fakeStore({ [CATALOG_CACHE_KEY]: snapshot() });

    const result = await readCatalogCache(store, 43, NOW);

    expect(result).toBeNull();
  });

  it('mengembalikan null saat cache melewati batas umur', async () => {
    const { store } = fakeStore({ [CATALOG_CACHE_KEY]: snapshot() });

    const result = await readCatalogCache(store, 42, NOW + 7 * HOUR);

    expect(result).toBeNull();
  });

  it('mengembalikan null saat cache belum ada', async () => {
    const { store } = fakeStore();

    const result = await readCatalogCache(store, 42, NOW);

    expect(result).toBeNull();
  });

  it('mengembalikan null saat isi cache rusak', async () => {
    const { store } = fakeStore({
      [CATALOG_CACHE_KEY]: { version: 42, savedAtMs: NOW, menuItems: 'bukan array' },
    });

    const result = await readCatalogCache(store, 42, NOW);

    expect(result).toBeNull();
  });

  it('mengembalikan null saat jam perangkat mundur (savedAtMs di masa depan)', async () => {
    const { store } = fakeStore({ [CATALOG_CACHE_KEY]: snapshot() });

    const result = await readCatalogCache(store, 42, NOW - HOUR);

    expect(result).toBeNull();
  });
});

describe('writeCatalogCache', () => {
  it('menyimpan snapshot sehingga bisa dibaca kembali', async () => {
    const { store } = fakeStore();

    await writeCatalogCache(store, snapshot());

    const result = await readCatalogCache(store, 42, NOW + HOUR);
    expect(result?.version).toBe(42);
  });

  it('tidak melempar error saat penyimpanan gagal (kuota penuh / mode privat)', async () => {
    const store: AsyncKeyValueStore = {
      async get() {
        return undefined;
      },
      async set() {
        throw new Error('QuotaExceededError');
      },
    };

    await expect(writeCatalogCache(store, snapshot())).resolves.toBeUndefined();
  });
});
