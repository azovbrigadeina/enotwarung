// Tes mode tulis (`--apply` / `--restore`) scripts/seed-resep-firestore.mjs.
//
// Semua jaringan palsu: `fetchImpl` diinjeksi dan hanya melayani OAuth + satu
// Firestore in-memory. Tidak ada satu pun panggilan ke Firestore/OAuth
// sungguhan, jadi tes ini tidak bisa menulis ke produksi.
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { INGREDIENTS, buildPlan } from '../../scripts/recipe-plan.mjs';
import {
  buildPatches,
  buildRestorePatches,
  main,
  readState,
} from '../../scripts/seed-resep-firestore.mjs';
import type { SeedOptions } from '../../scripts/seed-resep-firestore.mjs';
import type { Plan } from '../../scripts/recipe-plan.mjs';

const index = new Map(INGREDIENTS.map((i) => [i.key, i.id]));
const AYAM_ID = INGREDIENTS[0].id;
const AYAM_SOP_ID = 'c1aab3ee-d3a0-4261-ac38-5c0ce2bfcc13';

// ---------------------------------------------------------------------------
// buildPatches — patch sempit, urutan tetap
// ---------------------------------------------------------------------------

describe('buildPatches', () => {
  it('hanya menulis field yang berubah (updateMask sempit)', () => {
    const plan = buildPlan({
      existingIngredients: INGREDIENTS.map((i) => ({
        id: i.id,
        name: i.name,
        unit: i.unit,
        isActive: true,
        sortOrder: i.sortOrder,
      })),
      menus: [{ id: 'm1', name: 'Pecel Ayam Nasi Putih', isActive: true, salePrice: 25000 }],
    });
    const [patch] = buildPatches(plan, index);
    expect(patch.path).toBe('menu_items/m1');
    expect(patch.updateMask).toEqual(['recipe']);
    expect(patch.fields).toHaveProperty('recipe');
  });

  it('patch rename bahan tidak menyentuh field lain', () => {
    const plan = {
      ingredients: {
        create: [],
        rename: [{ id: AYAM_SOP_ID, from: 'Ayan Sop', to: 'Ayam Sop' }],
        conflict: [],
        misordered: [],
      },
      menus: { setRecipe: [], clearRecipe: [], deactivate: [], reprice: [] },
      pendingFlavor: [],
    };
    const [patch] = buildPatches(plan, index);
    expect(patch.path).toBe(`ingredients/${AYAM_SOP_ID}`);
    expect(patch.updateMask).toEqual(['name']);
    expect(Object.keys(patch.fields)).toEqual(['name']);
    expect(patch.fields.name).toEqual({ stringValue: 'Ayam Sop' });
  });

  it('clearRecipe menulis array kosong', () => {
    const plan = {
      ingredients: { create: [], rename: [], conflict: [], misordered: [] },
      menus: {
        setRecipe: [],
        clearRecipe: [{ id: 'm1', name: 'Nasi Goreng Tanpa Telur' }],
        deactivate: [],
        reprice: [],
      },
      pendingFlavor: [],
    };
    const [patch] = buildPatches(plan, index);
    expect(patch.fields.recipe).toEqual({ arrayValue: {} });
  });

  it('urutan patch: create → rename → setRecipe → clearRecipe → deactivate → reprice', () => {
    const plan: Plan = {
      ingredients: {
        create: [{ id: 'ing-aqua-600ml', name: 'Aqua 600 ml', unit: 'pcs', sortOrder: 21 }],
        rename: [{ id: AYAM_SOP_ID, from: 'Ayan Sop', to: 'Ayam Sop' }],
        conflict: [],
        misordered: [],
      },
      menus: {
        setRecipe: [{ id: 'm1', name: 'Pecel Ayam', items: [{ ingredientId: AYAM_ID, qty: 1 }] }],
        clearRecipe: [{ id: 'm2', name: 'Nasi Goreng Tanpa Telur' }],
        deactivate: [{ id: 'm3', name: 'Indomi kari + telur' }],
        reprice: [{ id: 'm4', name: 'Indomi rendang + telur', from: 150000, to: 15000 }],
      },
      pendingFlavor: [],
    };
    const patches = buildPatches(plan, index);
    expect(patches.map((patch) => patch.path)).toEqual([
      'ingredients/ing-aqua-600ml',
      `ingredients/${AYAM_SOP_ID}`,
      'menu_items/m1',
      'menu_items/m2',
      'menu_items/m3',
      'menu_items/m4',
    ]);
    expect(patches.map((patch) => patch.updateMask)).toEqual([
      ['name', 'unit', 'isActive', 'sortOrder'],
      ['name'],
      ['recipe'],
      ['recipe'],
      ['isActive'],
      ['salePrice'],
    ]);
    expect(patches[0].fields.isActive).toEqual({ booleanValue: true });
    expect(patches[4].fields.isActive).toEqual({ booleanValue: false });
    expect(patches[5].fields.salePrice).toEqual({ integerValue: '15000' });
  });
});

// ---------------------------------------------------------------------------
// Firestore palsu (in-memory) — hanya untuk tes
// ---------------------------------------------------------------------------

const str = (value: string) => ({ stringValue: value });
const int = (value: number) => ({ integerValue: String(value) });
const bool = (value: boolean) => ({ booleanValue: value });

type Fields = Record<string, unknown>;
interface Doc {
  id: string;
  fields: Fields;
}
type Db = Record<string, Doc[]>;

interface Call {
  method: string;
  url: string;
  body?: string;
  /** `updateMask.fieldPaths` (PATCH). */
  mask: string[];
  /** `mask.fieldPaths` (GET). */
  readMask: string[];
}

interface FetchHooks {
  /** PATCH ke-n (mulai 1) dibalas HTTP 500. */
  failPatchAt?: number;
  /** Balas 200 tapi jangan ubah state — meniru tulisan yang tidak berefek. */
  noMutation?: boolean;
  onPatch?: (count: number, call: Call) => void;
}

function documentName(collection: string, id: string): string {
  return `projects/enot-warung/databases/(default)/documents/${collection}/${id}`;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** Keadaan produksi tiruan: 21 bahan lengkap + satu menu tanpa resep. */
function seedDb(): Db {
  return {
    ingredients: INGREDIENTS.map((ing) => ({
      id: ing.id,
      fields: {
        name: str(ing.name),
        unit: str(ing.unit),
        isActive: bool(true),
        sortOrder: int(ing.sortOrder),
        _ses: str('jangan-disentuh'),
      },
    })),
    menu_items: [
      {
        id: 'm1',
        fields: {
          name: str('Pecel Ayam Nasi Putih'),
          salePrice: int(25000),
          isActive: bool(true),
          categoryId: str('cat-1'),
          imageUrl: str('data:image/png;base64,AAAA'),
          sortOrder: int(1),
          _ses: str('jangan-disentuh'),
        },
      },
    ],
    transaction_items: [],
  };
}

/**
 * Keadaan produksi tiruan dengan keenam kategori perubahan terisi, jumlahnya
 * berbeda-beda supaya ringkasan per kategori bisa dibandingkan persis.
 * 2 bahan baru, 2 rename, 4 resep ditulis, 3 clear, 1 nonaktif, 1 harga.
 */
function mixedDb(): Db {
  const db = seedDb();
  // Dua bahan katalog belum ada di produksi → 2 bahan baru.
  db.ingredients = db.ingredients.filter(
    (doc) => doc.id !== 'ing-aqua-600ml' && doc.id !== 'ing-indomie-soto'
  );
  // Dua salah ketik legacy → 2 rename.
  const ayamSop = db.ingredients.find((doc) => doc.id === AYAM_SOP_ID) as Doc;
  ayamSop.fields.name = str('Ayan Sop');
  const telur = db.ingredients.find((doc) => doc.id === INGREDIENTS[2].id) as Doc;
  telur.fields.name = str('Telur');

  const resepAyam = {
    arrayValue: {
      values: [{ mapValue: { fields: { ingredientId: str(AYAM_ID), qty: int(1) } } }],
    },
  };

  db.menu_items.push(
    // Resep pernah diisi, seharusnya tanpa bahan → 3 clear.
    {
      id: 'm2',
      fields: { name: str('Es Teh Manis'), salePrice: int(3000), isActive: bool(true), recipe: resepAyam },
    },
    {
      id: 'm4',
      fields: { name: str('Telur Asin'), salePrice: int(5000), isActive: bool(true), recipe: resepAyam },
    },
    {
      id: 'm5',
      fields: { name: str('Es Kosong'), salePrice: int(2000), isActive: bool(true), recipe: resepAyam },
    },
    // Menu aktif tanpa resep → 4 resep ditulis (bersama m1 & m7 & menu typo).
    { id: 'm3', fields: { name: str('Pecel Ayam Bebek'), salePrice: int(25000), isActive: bool(true) } },
    // Menu salah ketik (ID sama dengan TYPO_MENU_ID di recipe-plan.mjs) → 1 nonaktif.
    {
      id: 'fdac3984-c819-44c5-9637-6ea9d8115097',
      fields: { name: str('Indomi kari + telur'), salePrice: int(15000), isActive: bool(true) },
    },
    // Harga salah tulis → 1 harga.
    {
      id: 'm7',
      fields: { name: str('Indomi rendang + telur'), salePrice: int(150000), isActive: bool(true) },
    }
  );
  return db;
}

/**
 * `fetch` palsu: melayani tukar token OAuth dan Firestore GET/PATCH terhadap
 * `db`. PATCH hanya mengubah field yang disebut `updateMask.fieldPaths`,
 * persis seperti Firestore — jadi tes bisa membuktikan mask-nya sempit.
 */
function makeFetch(db: Db, calls: Call[], hooks: FetchHooks = {}): typeof fetch {
  let patchCount = 0;
  return async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === 'oauth2.googleapis.com') {
      return jsonResponse({ access_token: 'token-uji' });
    }

    const method = String(init?.method ?? 'GET');
    const call: Call = {
      method,
      url: url.toString(),
      body: init?.body === undefined || init?.body === null ? undefined : String(init.body),
      mask: url.searchParams.getAll('updateMask.fieldPaths'),
      readMask: url.searchParams.getAll('mask.fieldPaths'),
    };
    calls.push(call);

    const parts = url.pathname.split('/');
    const documentsIndex = parts.indexOf('documents');
    const collection = parts[documentsIndex + 1];
    const id = parts[documentsIndex + 2];
    const docs = db[collection];
    if (!docs) return new Response('koleksi tidak dikenal', { status: 404 });

    if (method === 'GET') {
      return jsonResponse({
        documents: docs.map((doc) => ({
          name: documentName(collection, doc.id),
          fields: doc.fields,
        })),
      });
    }

    if (method === 'PATCH') {
      patchCount += 1;
      hooks.onPatch?.(patchCount, call);
      if (hooks.failPatchAt === patchCount) {
        return new Response('INTERNAL', { status: 500 });
      }
      const parsed = JSON.parse(call.body ?? '{}') as { fields?: Fields };
      let doc = docs.find((entry) => entry.id === id);
      // PATCH ke dokumen yang belum ada = membuat dokumen (perilaku Firestore).
      if (!doc) {
        doc = { id, fields: {} };
        docs.push(doc);
      }
      if (!hooks.noMutation) {
        for (const field of call.mask) {
          doc.fields[field] = parsed.fields?.[field];
        }
      }
      return jsonResponse({ name: documentName(collection, id) });
    }

    return new Response('metode tidak didukung', { status: 405 });
  };
}

// ---------------------------------------------------------------------------
// --apply lewat CLI
// ---------------------------------------------------------------------------

describe('main --apply', () => {
  let tmpDir: string;
  let adcPath: string;
  let backupDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'resep-apply-'));
    adcPath = join(tmpDir, 'adc.json');
    backupDir = join(tmpDir, 'backup');
    writeFileSync(
      adcPath,
      JSON.stringify({
        type: 'authorized_user',
        client_id: 'client-uji',
        client_secret: 'rahasia-uji',
        refresh_token: 'refresh-uji',
      }),
      'utf8'
    );
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  function options(fetchImpl: typeof fetch): SeedOptions {
    return { fetchImpl, adcPath, backupDir };
  }

  /** Tangkap stdout+stderr supaya keluaran CLI bisa diperiksa. */
  async function run(argv: string[], opts: SeedOptions): Promise<{
    code: number;
    stdout: string;
    stderr: string;
  }> {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const outSpy = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation((chunk: unknown) => (stdout.push(String(chunk)), true));
    const errSpy = vi
      .spyOn(process.stderr, 'write')
      .mockImplementation((chunk: unknown) => (stderr.push(String(chunk)), true));
    try {
      const code = await main(argv, opts);
      return { code, stdout: stdout.join(''), stderr: stderr.join('') };
    } finally {
      outSpy.mockRestore();
      errSpy.mockRestore();
    }
  }

  it('menulis backup state sebelum PATCH pertama', async () => {
    const db = seedDb();
    const calls: Call[] = [];
    let backupsAtFirstPatch: string[] = [];
    let backupMenus: unknown = null;
    let backupIngredients: unknown = null;

    const fetchImpl = makeFetch(db, calls, {
      onPatch: (count) => {
        if (count !== 1) return;
        backupsAtFirstPatch = existsSync(backupDir) ? readdirSync(backupDir) : [];
        if (backupsAtFirstPatch.length === 1) {
          const payload = JSON.parse(readFileSync(join(backupDir, backupsAtFirstPatch[0]), 'utf8'));
          backupMenus = payload.menus;
          backupIngredients = payload.existingIngredients;
        }
      },
    });

    const { code } = await run(['--apply'], options(fetchImpl));

    expect(code).toBe(0);
    // Backup sudah ada (dan lengkap) saat PATCH pertama dikirim.
    expect(backupsAtFirstPatch).toHaveLength(1);
    expect(backupsAtFirstPatch[0]).toMatch(/^resep-.*\.json$/);
    // Ditulis lewat `<file>.tmp` + rename, dan hanya bisa dibaca owner.
    expect(statSync(join(backupDir, backupsAtFirstPatch[0])).mode & 0o777).toBe(0o600);
    // Isi backup = state SEBELUM perubahan (menu m1 belum punya resep).
    expect(backupMenus).toEqual([
      {
        id: 'm1',
        name: 'Pecel Ayam Nasi Putih',
        isActive: true,
        salePrice: 25000,
        recipe: undefined,
      },
    ]);
    // isActive/sortOrder ikut tersimpan supaya `--restore` bisa memulihkannya.
    expect(backupIngredients).toContainEqual({
      id: AYAM_ID,
      name: 'Ayam',
      unit: 'potong',
      isActive: true,
      sortOrder: 1,
    });
  });

  it('hanya mengirim field di updateMask dan tidak menyentuh _ses/imageUrl', async () => {
    const db = seedDb();
    const calls: Call[] = [];
    const { code } = await run(['--apply'], options(makeFetch(db, calls)));

    expect(code).toBe(0);
    const patches = calls.filter((call) => call.method === 'PATCH');
    expect(patches).toHaveLength(1);
    expect(patches[0].url).toContain('/documents/menu_items/m1');
    expect(patches[0].url).toContain('updateMask.fieldPaths=recipe');
    expect(patches[0].mask).toEqual(['recipe']);
    expect(Object.keys(JSON.parse(patches[0].body ?? '{}').fields)).toEqual(['recipe']);

    // Field lain utuh.
    expect(db.menu_items[0].fields._ses).toEqual(str('jangan-disentuh'));
    expect(db.menu_items[0].fields.imageUrl).toEqual(str('data:image/png;base64,AAAA'));
    expect(db.menu_items[0].fields.salePrice).toEqual(int(25000));
  });

  it('berhenti pada PATCH gagal tanpa melanjutkan dan menyebut --restore', async () => {
    const db = seedDb();
    const calls: Call[] = [];
    const fetchImpl = makeFetch(db, calls, { failPatchAt: 1 });

    const { code, stderr } = await run(['--apply'], options(fetchImpl));

    expect(code).toBe(1);
    expect(stderr).toContain('HTTP 500');
    expect(stderr).toContain('--restore');
    // Tidak ada retry / patch berikutnya.
    expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(1);
    // Backup tetap ditulis supaya bisa dipulihkan.
    expect(readdirSync(backupDir)).toHaveLength(1);
  });

  it('melaporkan verifikasi gagal bila rencana ulang tidak kosong', async () => {
    const db = seedDb();
    const calls: Call[] = [];
    // PATCH dibalas 200 tetapi state tidak berubah → verifikasi harus gagal.
    const fetchImpl = makeFetch(db, calls, { noMutation: true });

    const { code, stderr } = await run(['--apply'], options(fetchImpl));

    expect(code).toBe(1);
    expect(stderr).toContain('Verifikasi GAGAL');
    expect(stderr).toContain('Pecel Ayam Nasi Putih');
  });

  it('pesan verifikasi gagal tidak menyarankan --apply', async () => {
    const db = seedDb();
    const calls: Call[] = [];
    const fetchImpl = makeFetch(db, calls, { noMutation: true });

    const { code, stderr } = await run(['--apply'], options(fetchImpl));

    expect(code).toBe(1);
    expect(stderr).toContain('Verifikasi GAGAL');
    // Kegagalan ini terjadi SETELAH --apply; baris penutup dry-run akan
    // menyesatkan operator ("jalankan dengan --apply").
    expect(stderr).not.toContain('Jalankan dengan --apply');
    expect(stderr).not.toContain('Dry-run: 0 tulisan');
  });

  it('mencetak ringkasan per kategori sebelum PATCH pertama', async () => {
    const db = mixedDb();
    const calls: Call[] = [];

    const { code, stdout } = await run(['--apply'], options(makeFetch(db, calls)));

    expect(code).toBe(0);
    const summary = '2 bahan baru, 2 rename, 4 resep ditulis, 3 clear, 1 nonaktif, 1 harga';
    // Satu baris utuh, label & urutan persis seperti yang dibandingkan operator.
    expect(stdout.split('\n')).toContain(summary);
    // Sudah tercetak sebelum PATCH pertama: run yang berhenti di tengah tetap
    // memperlihatkan apa yang sedang ditulis.
    expect(stdout.indexOf(summary)).toBeLessThan(stdout.indexOf('PATCH '));
    expect(calls.some((call) => call.method === 'PATCH')).toBe(true);
  });

  it('tidak menulis apa pun bila rencana sudah kosong (idempoten)', async () => {
    const db = seedDb();
    // Menu sudah beresep sesuai aturan → rencana kosong.
    db.menu_items[0].fields.recipe = {
      arrayValue: {
        values: [{ mapValue: { fields: { ingredientId: str(AYAM_ID), qty: int(1) } } }],
      },
    };
    const calls: Call[] = [];
    const { code, stdout } = await run(['--apply'], options(makeFetch(db, calls)));

    expect(code).toBe(0);
    expect(stdout).toContain('0 tulisan');
    expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(0);
    expect(existsSync(backupDir)).toBe(false);
  });

  it('menolak menulis bila ada bahan bernama sama dengan ID lain (tanpa backup/PATCH)', async () => {
    const db = seedDb();
    // Owner sudah menambah "Daging" lewat UI; ID-nya buatan aplikasi.
    db.ingredients = db.ingredients.filter((doc) => doc.id !== 'ing-daging');
    db.ingredients.push({
      id: 'owner-daging',
      fields: {
        name: str('Daging'),
        unit: str('potong'),
        isActive: bool(true),
        sortOrder: int(9),
      },
    });
    const calls: Call[] = [];
    const { code, stderr } = await run(['--apply'], options(makeFetch(db, calls)));

    expect(code).toBe(1);
    expect(stderr).toContain('owner-daging');
    expect(stderr).toContain('ing-daging');
    // Tidak ada yang perlu dipulihkan karena tidak ada yang ditulis.
    expect(existsSync(backupDir)).toBe(false);
    expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// --restore
// ---------------------------------------------------------------------------

describe('buildRestorePatches', () => {
  it('hanya memulihkan field yang berbeda dari backup', () => {
    const patches = buildRestorePatches(
      {
        createdAt: '2026-10-28T00:00:00.000Z',
        projectId: 'enot-warung',
        existingIngredients: [
          { id: AYAM_SOP_ID, name: 'Ayan Sop', unit: 'potong', isActive: true, sortOrder: 7 },
        ],
        menus: [{ id: 'm1', name: 'Pecel Ayam Nasi Putih', isActive: true, salePrice: 25000 }],
        salesCount: {},
      },
      {
        existingIngredients: [
          { id: AYAM_SOP_ID, name: 'Ayam Sop', unit: 'potong', isActive: true, sortOrder: 7 },
        ],
        menus: [
          {
            id: 'm1',
            name: 'Pecel Ayam Nasi Putih',
            isActive: false,
            salePrice: 25000,
            recipe: [{ ingredientId: AYAM_ID, qty: 1 }],
          },
        ],
        salesCount: {},
      }
    );

    expect(patches).toHaveLength(2);
    expect(patches[0]).toMatchObject({
      path: `ingredients/${AYAM_SOP_ID}`,
      updateMask: ['name'],
      fields: { name: str('Ayan Sop') },
    });
    // isActive & recipe berbeda; name/salePrice sama → tidak ditulis.
    expect(patches[1].path).toBe('menu_items/m1');
    expect(patches[1].updateMask).toEqual(['isActive', 'recipe']);
    expect(patches[1].fields).toEqual({ isActive: bool(true), recipe: { arrayValue: {} } });
  });

  it('menulis balik resep lama yang tidak kosong (arah rollback sungguhan)', () => {
    const oldRecipe = [{ ingredientId: AYAM_ID, qty: 1 }];
    const backup = {
      createdAt: '2026-10-28T00:00:00.000Z',
      projectId: 'enot-warung',
      existingIngredients: [
        { id: AYAM_ID, name: 'Ayam', unit: 'potong', isActive: true, sortOrder: 1 },
      ],
      menus: [
        {
          id: 'm1',
          name: 'Pecel Ayam Nasi Putih',
          isActive: true,
          salePrice: 25000,
          recipe: oldRecipe,
        },
      ],
      salesCount: {},
    };
    // Produksi sekarang: nama & resep sudah diubah owner setelah --apply.
    const current = {
      existingIngredients: [
        { id: AYAM_ID, name: 'Ayam', unit: 'potong', isActive: true, sortOrder: 1 },
      ],
      menus: [
        {
          id: 'm1',
          name: 'Pecel Ayam Spesial',
          isActive: true,
          salePrice: 25000,
          recipe: [{ ingredientId: 'ing-telur-rebus', qty: 2 }],
        },
      ],
      salesCount: {},
    };

    const patches = buildRestorePatches(backup, current);

    expect(patches).toHaveLength(1);
    expect(patches[0].path).toBe('menu_items/m1');
    expect(patches[0].updateMask).toEqual(['name', 'recipe']);
    // Resep lama ditulis balik apa adanya, bukan dikosongkan.
    expect(patches[0].fields.recipe).toEqual({
      arrayValue: {
        values: [{ mapValue: { fields: { ingredientId: str(AYAM_ID), qty: int(1) } } }],
      },
    });

    // Setelah patch diterapkan, state sama dengan backup → tidak ada sisa.
    const restored = {
      ...current,
      menus: [{ ...current.menus[0], name: 'Pecel Ayam Nasi Putih', recipe: oldRecipe }],
    };
    expect(buildRestorePatches(backup, restored)).toEqual([]);
  });
});

describe('buildRestorePatches — validasi berkas backup', () => {
  const backupFile = 'resep-2026-10-28T00-00-00-000Z.json';

  function backupWith(mutate: (menu: Record<string, unknown>) => void) {
    const menu: Record<string, unknown> = {
      id: 'm1',
      name: 'Pecel Ayam Nasi Putih',
      isActive: true,
      salePrice: 25000,
      recipe: [{ ingredientId: AYAM_ID, qty: 1 }],
    };
    mutate(menu);
    return {
      createdAt: '2026-10-28T00:00:00.000Z',
      projectId: 'enot-warung',
      existingIngredients: [
        { id: AYAM_ID, name: 'Ayam', unit: 'potong', isActive: true, sortOrder: 1 },
      ],
      menus: [menu],
      salesCount: {},
    };
  }

  const state = {
    existingIngredients: [
      { id: AYAM_ID, name: 'Ayam', unit: 'potong', isActive: true, sortOrder: 1 },
    ],
    menus: [
      {
        id: 'm1',
        name: 'Pecel Ayam Spesial',
        isActive: true,
        salePrice: 25000,
        recipe: [{ ingredientId: AYAM_ID, qty: 1 }],
      },
    ],
    salesCount: {},
  };

  const cases: Array<[string, (menu: Record<string, unknown>) => void, RegExp]> = [
    ['name bukan string', (menu) => (menu.name = 123), /"name"/],
    ['isActive bukan boolean', (menu) => (menu.isActive = 'true'), /"isActive"/],
    ['salePrice berupa string', (menu) => (menu.salePrice = '15000'), /"salePrice"/],
    ['salePrice pecahan', (menu) => (menu.salePrice = 15000.5), /"salePrice"/],
    ['recipe bukan array', (menu) => (menu.recipe = {}), /"recipe"/],
    [
      'recipe tanpa ingredientId string',
      (menu) => (menu.recipe = [{ qty: 1 }]),
      /"recipe"/,
    ],
    [
      'recipe qty bukan integer',
      (menu) => (menu.recipe = [{ ingredientId: AYAM_ID, qty: '1' }]),
      /"recipe"/,
    ],
  ];

  it.each(cases)('menolak backup dengan %s', (_label, mutate, field) => {
    const backup = backupWith(mutate) as never;
    let error: Error | undefined;
    try {
      buildRestorePatches(backup, state as never, backupFile);
    } catch (thrown) {
      error = thrown as Error;
    }
    expect(error).toBeInstanceOf(Error);
    // Pesan menyebut berkas & field supaya operator tahu apa yang harus diperbaiki.
    expect(error?.message).toContain(backupFile);
    expect(error?.message).toMatch(field);
    expect(error?.message).toContain('tidak valid');
  });

  it('menerima backup tanpa field recipe (menu yang memang tidak beresep)', () => {
    const backup = backupWith((menu) => delete menu.recipe);
    expect(() => buildRestorePatches(backup as never, state as never, backupFile)).not.toThrow();
  });
});

describe('main --restore', () => {
  let tmpDir: string;
  let adcPath: string;
  let backupFile: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'resep-restore-'));
    adcPath = join(tmpDir, 'adc.json');
    backupFile = join(tmpDir, 'resep-2026-10-28T00-00-00-000Z.json');
    writeFileSync(
      adcPath,
      JSON.stringify({
        type: 'authorized_user',
        client_id: 'client-uji',
        client_secret: 'rahasia-uji',
        refresh_token: 'refresh-uji',
      }),
      'utf8'
    );
    writeFileSync(
      backupFile,
      JSON.stringify({
        createdAt: '2026-10-28T00:00:00.000Z',
        projectId: 'enot-warung',
        existingIngredients: INGREDIENTS.map((ing) => ({
          id: ing.id,
          // Kondisi SEBELUM --apply: salah ketik legacy masih ada.
          name: ing.id === AYAM_SOP_ID ? 'Ayan Sop' : ing.name,
          unit: ing.unit,
        })),
        menus: [{ id: 'm1', name: 'Pecel Ayam Nasi Putih', isActive: true, salePrice: 25000 }],
        salesCount: {},
      }),
      'utf8'
    );
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  async function run(argv: string[], opts: SeedOptions) {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const outSpy = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation((chunk: unknown) => (stdout.push(String(chunk)), true));
    const errSpy = vi
      .spyOn(process.stderr, 'write')
      .mockImplementation((chunk: unknown) => (stderr.push(String(chunk)), true));
    try {
      const code = await main(argv, opts);
      return { code, stdout: stdout.join(''), stderr: stderr.join('') };
    } finally {
      outSpy.mockRestore();
      errSpy.mockRestore();
    }
  }

  /** Produksi setelah --apply: resep terisi, harga & status berubah. */
  function appliedDb(): Db {
    const db = seedDb();
    const ayamSop = db.ingredients.find((doc) => doc.id === AYAM_SOP_ID) as Doc;
    ayamSop.fields.name = str('Ayam Sop');
    const menu = db.menu_items[0];
    menu.fields.name = str('Pecel Ayam Spesial');
    menu.fields.salePrice = int(20000);
    menu.fields.isActive = bool(false);
    menu.fields.recipe = {
      arrayValue: {
        values: [{ mapValue: { fields: { ingredientId: str(AYAM_ID), qty: int(1) } } }],
      },
    };
    return db;
  }

  it('memulihkan name/isActive/salePrice/recipe lalu verifikasi kosong', async () => {
    const db = appliedDb();
    const calls: Call[] = [];
    const { code, stdout } = await run(['--restore', backupFile], {
      fetchImpl: makeFetch(db, calls),
      adcPath,
    });

    expect(code).toBe(0);
    expect(stdout).toContain('Verifikasi restore OK');

    expect(db.ingredients.find((doc) => doc.id === AYAM_SOP_ID)?.fields.name).toEqual(
      str('Ayan Sop')
    );
    const menu = db.menu_items[0];
    expect(menu.fields.name).toEqual(str('Pecel Ayam Nasi Putih'));
    expect(menu.fields.isActive).toEqual(bool(true));
    expect(menu.fields.salePrice).toEqual(int(25000));
    expect(menu.fields.recipe).toEqual({ arrayValue: {} });
    // Field yang tidak dipulihkan tetap utuh.
    expect(menu.fields.imageUrl).toEqual(str('data:image/png;base64,AAAA'));
    expect(menu.fields._ses).toEqual(str('jangan-disentuh'));
  });

  it('melaporkan verifikasi gagal bila state tidak berubah', async () => {
    const db = appliedDb();
    const calls: Call[] = [];
    const { code, stderr } = await run(['--restore', backupFile], {
      fetchImpl: makeFetch(db, calls, { noMutation: true }),
      adcPath,
    });

    expect(code).toBe(1);
    expect(stderr).toContain('Verifikasi restore GAGAL');
  });

  it('menolak --restore tanpa berkas', async () => {
    const { code, stderr } = await run(['--restore'], {
      fetchImpl: makeFetch(seedDb(), []),
      adcPath,
    });
    expect(code).toBe(1);
    expect(stderr).toContain('--restore butuh path berkas backup');
  });
});

// ---------------------------------------------------------------------------
// Biaya baca: mask.fieldPaths
// ---------------------------------------------------------------------------

describe('readState — mask.fieldPaths', () => {
  it('hanya membaca field yang dipakai (imageUrl tidak ikut)', async () => {
    const calls: Call[] = [];
    await readState('token-uji', { fetchImpl: makeFetch(seedDb(), calls) });

    expect(calls.every((call) => call.method === 'GET')).toBe(true);
    const maskOf = (collection: string) =>
      calls.find((call) => call.url.includes(`/documents/${collection}`))?.readMask ?? [];

    expect(maskOf('menu_items')).toEqual(['name', 'salePrice', 'isActive', 'recipe']);
    expect(maskOf('ingredients')).toEqual(['name', 'unit', 'isActive', 'sortOrder']);
    expect(maskOf('transaction_items')).toEqual(['menuItemId']);
    expect(calls.some((call) => call.url.includes('imageUrl'))).toBe(false);
    // Paginasi tetap 300 per halaman.
    expect(calls.every((call) => call.url.includes('pageSize=300'))).toBe(true);
  });
});
