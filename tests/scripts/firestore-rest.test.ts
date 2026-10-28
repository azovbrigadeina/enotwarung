// Tes klien Firestore REST + printer dry-run (scripts/seed-resep-firestore.mjs).
// Semua tes di sini murni: tidak ada satu pun panggilan jaringan sungguhan
// (fetch selalu diinjeksi palsu), jadi tes tidak menyentuh produksi.
import { describe, expect, it, vi } from 'vitest';
import {
  formatDryRun,
  fromFirestoreValue,
  main,
  readState,
  toFirestoreValue,
} from '../../scripts/seed-resep-firestore.mjs';
import type { Plan } from '../../scripts/recipe-plan.mjs';

const AYAM_ID = '7431f438-ad85-4c13-83bd-184013495581';

describe('toFirestoreValue / fromFirestoreValue', () => {
  it('bolak-balik array resep', () => {
    const recipe = [{ ingredientId: 'ing-ayam-kampung', qty: 2 }];
    expect(fromFirestoreValue(toFirestoreValue(recipe))).toEqual(recipe);
  });

  it('menulis qty sebagai integerValue, bukan double', () => {
    const encoded = toFirestoreValue([{ ingredientId: 'x', qty: 2 }]) as any;
    const qty = encoded.arrayValue.values[0].mapValue.fields.qty;
    expect(qty).toEqual({ integerValue: '2' });
  });

  it('menangani string, boolean, dan array kosong', () => {
    expect(toFirestoreValue('Ayam Sop')).toEqual({ stringValue: 'Ayam Sop' });
    expect(toFirestoreValue(true)).toEqual({ booleanValue: true });
    expect(fromFirestoreValue({ arrayValue: {} })).toEqual([]);
  });

  it('membaca semua tipe yang dipakai produksi', () => {
    expect(fromFirestoreValue({ nullValue: null })).toBeNull();
    expect(fromFirestoreValue({ integerValue: '15000' })).toBe(15000);
    expect(fromFirestoreValue({ doubleValue: 1.5 })).toBe(1.5);
    expect(fromFirestoreValue({ booleanValue: false })).toBe(false);
    expect(fromFirestoreValue({ mapValue: { fields: { a: { stringValue: 'x' } } } })).toEqual({
      a: 'x',
    });
  });

  it('menulis non-integer sebagai double dan null sebagai nullValue', () => {
    expect(toFirestoreValue(1.5)).toEqual({ doubleValue: 1.5 });
    expect(toFirestoreValue(null)).toEqual({ nullValue: null });
    expect(toFirestoreValue([])).toEqual({ arrayValue: {} });
  });

  it('menolak tipe yang tidak dikenal', () => {
    expect(() => toFirestoreValue(new Date())).toThrow(/tidak didukung/);
    expect(() => fromFirestoreValue({ timestampValue: '2026-10-28T00:00:00Z' })).toThrow(
      /tidak dikenal/
    );
  });
});

// ---------- readState ----------

interface Call {
  url: string;
  method: string;
  authorization: string;
}

type Page = { documents: unknown[]; nextPageToken?: string };

/** `init.headers` bisa Headers / array pasangan / object biasa. */
function readAuthorization(headers: RequestInit['headers']): string {
  if (!headers) return '';
  if (headers instanceof Headers) return headers.get('authorization') ?? '';
  if (Array.isArray(headers)) {
    const pair = headers.find(([name]) => name.toLowerCase() === 'authorization');
    return pair ? pair[1] : '';
  }
  const entry = Object.entries(headers).find(([name]) => name.toLowerCase() === 'authorization');
  return entry ? String(entry[1]) : '';
}

/**
 * fetch palsu: satu koleksi boleh punya beberapa halaman (pageToken = indeks).
 * `init` WAJIB dibaca — method & header dicatat apa adanya, bukan ditebak —
 * supaya tes benar-benar bisa gagal bila produksi mengirim PATCH atau
 * melepas bearer token.
 */
function fakeFetch(collectionPages: Record<string, Page[]>, calls: Call[]): typeof fetch {
  return async (input, init) => {
    const url = new URL(String(input));
    calls.push({
      url: url.toString(),
      method: String(init?.method ?? 'GET'),
      authorization: readAuthorization(init?.headers),
    });
    const collection = url.pathname.split('/').pop() as string;
    const token = url.searchParams.get('pageToken');
    const index = token === null ? 0 : Number(token);
    const page = collectionPages[collection]?.[index];
    if (!page) return new Response('tidak ada', { status: 404 });
    return new Response(
      JSON.stringify({ documents: page.documents, nextPageToken: page.nextPageToken }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };
}

function restDoc(collection: string, id: string, fields: Record<string, unknown>): unknown {
  return {
    name: `projects/enot-warung/databases/(default)/documents/${collection}/${id}`,
    fields,
  };
}

describe('readState', () => {
  it('mengikuti nextPageToken sampai habis dan menghitung penjualan per menu', async () => {
    const calls: Call[] = [];
    const fetchImpl = fakeFetch(
      {
        ingredients: [
          {
            documents: [
              restDoc('ingredients', AYAM_ID, {
                name: { stringValue: 'Ayam' },
                unit: { stringValue: 'potong' },
                isActive: { booleanValue: false },
                sortOrder: { integerValue: '1' },
              }),
            ],
          },
        ],
        menu_items: [
          {
            documents: [
              restDoc('menu_items', 'm1', {
                name: { stringValue: 'Nasi Goreng Ayam' },
                isActive: { booleanValue: true },
                salePrice: { integerValue: '15000' },
                recipe: {
                  arrayValue: {
                    values: [
                      {
                        mapValue: {
                          fields: { ingredientId: { stringValue: AYAM_ID }, qty: { integerValue: '1' } },
                        },
                      },
                    ],
                  },
                },
              }),
            ],
            nextPageToken: '1',
          },
          {
            documents: [
              restDoc('menu_items', 'm2', {
                name: { stringValue: 'Es Teh Manis' },
                isActive: { booleanValue: false },
                salePrice: { integerValue: '3000' },
              }),
            ],
          },
        ],
        transaction_items: [
          {
            documents: [
              restDoc('transaction_items', 't1', { menuItemId: { stringValue: 'm1' } }),
              restDoc('transaction_items', 't2', { menuItemId: { stringValue: 'm1' } }),
            ],
            nextPageToken: '1',
          },
          {
            documents: [restDoc('transaction_items', 't3', { menuItemId: { stringValue: 'm9' } })],
          },
        ],
      },
      calls
    );

    const state = await readState('token-uji', { fetchImpl });

    expect(state.existingIngredients).toEqual([
      // isActive/sortOrder ikut dibaca: buildPlan butuh keduanya, dan backup
      // harus bisa memulihkannya. isActive=false sengaja dipakai supaya
      // terbukti tidak diganti default `true`.
      { id: AYAM_ID, name: 'Ayam', unit: 'potong', isActive: false, sortOrder: 1 },
    ]);
    expect(state.menus).toEqual([
      {
        id: 'm1',
        name: 'Nasi Goreng Ayam',
        isActive: true,
        salePrice: 15000,
        recipe: [{ ingredientId: AYAM_ID, qty: 1 }],
      },
      { id: 'm2', name: 'Es Teh Manis', isActive: false, salePrice: 3000, recipe: undefined },
    ]);
    // Satu baris transaction_items = satu baris terjual (bukan jumlah qty).
    expect(state.salesCount).toEqual({ m1: 2, m9: 1 });
    // Paginasi: 1 halaman ingredients + 2 menu_items + 2 transaction_items.
    expect(calls).toHaveLength(5);
    // Penjaga "nol tulisan": method dibaca dari `init`, bukan ditebak.
    expect(calls.map((call) => call.method)).toEqual(['GET', 'GET', 'GET', 'GET', 'GET']);
    expect(calls.every((call) => call.url.includes('pageSize=300'))).toBe(true);
    // Token sesi benar-benar dilampirkan ke setiap permintaan Firestore.
    expect(calls.map((call) => call.authorization)).toEqual([
      'Bearer token-uji',
      'Bearer token-uji',
      'Bearer token-uji',
      'Bearer token-uji',
      'Bearer token-uji',
    ]);
  });

  it('gagal dengan pesan jelas bila Firestore menolak', async () => {
    const fetchImpl = (async () =>
      new Response('PERMISSION_DENIED', { status: 403 })) as unknown as typeof fetch;
    await expect(readState('token-uji', { fetchImpl })).rejects.toThrow(/HTTP 403/);
  });
});

// ---------- printer dry-run ----------

describe('formatDryRun', () => {
  const plan: Plan = {
    ingredients: {
      create: [{ id: 'ing-ayam-kampung', name: 'Ayam Kampung', unit: 'potong', sortOrder: 8 }],
      rename: [{ id: 'x', from: 'Telur', to: 'Telur Mentah' }],
      conflict: [],
      misordered: [],
    },
    menus: {
      setRecipe: [
        {
          id: 'm1',
          name: 'Nasi Goreng Ayam',
          items: [
            { ingredientId: AYAM_ID, qty: 1 },
            { ingredientId: 'ing-ayam-kampung', qty: 2 },
          ],
        },
      ],
      clearRecipe: [{ id: 'm2', name: 'Es Teh Manis' }],
      deactivate: [{ id: 'm3', name: 'Indomi kari + telur' }],
      reprice: [{ id: 'm4', name: 'Indomi rendang + telur', from: 150000, to: 15000 }],
    },
    pendingFlavor: ['Indomie Rebus'],
  };

  const text = formatDryRun({
    plan,
    existingIngredients: [
      { id: AYAM_ID, name: 'Ayam', unit: 'potong', isActive: true, sortOrder: 1 },
      { id: 'y', name: 'Ayan Sop', unit: 'potong', isActive: true, sortOrder: 7 },
    ],
    menus: [
      { id: 'm1', name: 'Nasi Goreng Ayam', isActive: true, salePrice: 15000 },
      { id: 'm2', name: 'Es Teh Manis', isActive: true, salePrice: 3000 },
      { id: 'm3', name: 'Indomi kari + telur', isActive: true, salePrice: 15000 },
    ],
  });

  it('memakai nama bahan, bukan ID, di tabel resep', () => {
    const line = text.split('\n').find((row) => row.includes('Nasi Goreng Ayam')) as string;
    expect(line).toContain('Ayam 1 potong');
    expect(line).toContain('Ayam Kampung 2 potong');
    expect(line).not.toContain(AYAM_ID);
  });

  it('mencetak ringkasan, rename, dan semua daftar perubahan', () => {
    expect(text).toContain('2 ada');
    expect(text).toContain('1 baru');
    expect(text).toContain('1 rename');
    expect(text).toContain('Telur → Telur Mentah');
    expect(text).toContain('Es Teh Manis');
    expect(text).toContain('Indomi kari + telur');
    expect(text).toContain('Rp 150.000 → Rp 15.000');
    expect(text).toContain('Indomie Rebus');
  });

  it('diakhiri baris dry-run tanpa tulisan', () => {
    expect(text.trimEnd().split('\n').pop()).toBe(
      'Dry-run: 0 tulisan. Jalankan dengan --apply untuk menulis.'
    );
  });

  it('mencetak "(tidak ada)" untuk daftar kosong', () => {
    const kosong = formatDryRun({
      plan: {
        ingredients: { create: [], rename: [], conflict: [], misordered: [] },
        menus: { setRecipe: [], clearRecipe: [], deactivate: [], reprice: [] },
        pendingFlavor: [],
      },
      existingIngredients: [
        { id: AYAM_ID, name: 'Ayam', unit: 'potong', isActive: true, sortOrder: 1 },
      ],
      menus: [],
    });
    expect(kosong).toContain('(tidak ada)');
    expect(kosong.trimEnd().endsWith('Dry-run: 0 tulisan. Jalankan dengan --apply untuk menulis.')).toBe(
      true
    );
    // Bahan yang beres tidak boleh memunculkan bagian peringatan.
    expect(kosong).not.toContain('Bentrok nama bahan');
    expect(kosong).not.toContain('Bahan perlu dirapikan');
  });

  it('mengingatkan bahwa --apply sekali jalan, tepat sebelum baris penutup', () => {
    const lines = text.trimEnd().split('\n');
    expect(lines[lines.length - 1]).toBe(
      'Dry-run: 0 tulisan. Jalankan dengan --apply untuk menulis.'
    );
    expect(lines[lines.length - 2]).toContain('jalankan sekali saja');
  });

  it('mencetak bagian peringatan untuk bahan bentrok & perlu dirapikan', () => {
    const warning = formatDryRun({
      plan: {
        ...plan,
        ingredients: {
          ...plan.ingredients,
          conflict: [
            {
              id: 'owner-daging',
              name: 'Daging',
              catalogId: 'ing-daging',
              catalogName: 'Daging',
            },
          ],
          misordered: [
            {
              id: 'ing-lontong',
              name: 'Lontong',
              expectedSortOrder: 11,
              actualSortOrder: 1,
              isActive: true,
            },
          ],
        },
      },
      existingIngredients: [],
      menus: [],
    });
    expect(warning).toContain('Bentrok nama bahan (1):');
    expect(warning).toContain('Daging');
    expect(warning).toContain('owner-daging');
    expect(warning).toContain('Bahan perlu dirapikan (1):');
    expect(warning).toContain('Lontong');
    expect(warning).toContain('11');
  });

  it('bisa mencetak rencana tanpa baris penutup dry-run', () => {
    const tanpaPenutup = formatDryRun({
      plan,
      existingIngredients: [],
      menus: [],
      closingLine: false,
    });
    // Dipakai saat verifikasi `--apply` gagal: menyarankan --apply menyesatkan.
    expect(tanpaPenutup).not.toContain('Jalankan dengan --apply');
    // Peringatan "sekali saja" hanya untuk jalur dry-run.
    expect(tanpaPenutup).not.toContain('sekali saja');
    // Isi rencana tetap lengkap.
    expect(tanpaPenutup).toContain('Nasi Goreng Ayam');
    expect(tanpaPenutup).toContain('Indomie Rebus');
  });
});

// ---------- CLI ----------

describe('main — argumen', () => {
  /** Tangkap stderr supaya pesan CLI bisa diperiksa tanpa mengotori output tes. */
  async function captureStderr(run: () => Promise<number>): Promise<{ code: number; text: string }> {
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const code = await run();
      return { code, text: spy.mock.calls.map((call) => String(call[0])).join('') };
    } finally {
      spy.mockRestore();
    }
  }

  it('menolak argumen tak dikenal dengan pesan pakai', async () => {
    const { code, text } = await captureStderr(() => main(['--tulis']));
    expect(code).toBe(1);
    expect(text).toContain('Argumen tidak dikenal: --tulis');
    expect(text).toContain('Pakai: node scripts/seed-resep-firestore.mjs');
  });
});
