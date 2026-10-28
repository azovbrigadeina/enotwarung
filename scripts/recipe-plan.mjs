// scripts/recipe-plan.mjs
//
// Katalog bahan baku (21) + aturan resep menu — fungsi murni, tanpa I/O.
// Dipakai `scripts/seed-resep-firestore.mjs` sebagai satu sumber kebenaran
// pemetaan menu → bahan. Keputusan owner 2026-10-28, lihat
// docs/superpowers/specs/2026-10-28-resep-bahan-firestore-design.md
//
// Urutan array INGREDIENTS = sortOrder 1..21. Tujuh entri pertama adalah bahan
// yang sudah ada di produksi: ID dipertahankan, nama "Telur" → "Telur Mentah"
// dan "Ayan Sop" → "Ayam Sop" (perbaikan salah ketik).

export const INGREDIENTS = [
  { key: 'ayam', name: 'Ayam', unit: 'potong', id: '7431f438-ad85-4c13-83bd-184013495581', sortOrder: 1 },
  { key: 'bebek', name: 'Bebek', unit: 'potong', id: '5acea753-0e85-408f-8a7a-626a38f9dc96', sortOrder: 2 },
  { key: 'telur', name: 'Telur Mentah', unit: 'pcs', id: '6cc09838-2f5c-4b94-83e4-01cdb2a00395', sortOrder: 3 },
  { key: 'cupKopi', name: 'Cup Kopi', unit: 'pcs', id: '91eda347-d9f7-4e1b-8966-58fb696df572', sortOrder: 4 },
  { key: 'lele', name: 'Lele', unit: 'potong', id: 'a8b0848e-66a1-46b4-b375-789553a03fa9', sortOrder: 5 },
  { key: 'nila', name: 'Nila', unit: 'potong', id: 'ad4f2648-62e8-48fb-8d25-e26d9a60b02e', sortOrder: 6 },
  { key: 'ayamSop', name: 'Ayam Sop', unit: 'potong', id: 'c1aab3ee-d3a0-4261-ac38-5c0ce2bfcc13', sortOrder: 7 },
  { key: 'ayamKampung', name: 'Ayam Kampung', unit: 'potong', id: 'ing-ayam-kampung', sortOrder: 8 },
  { key: 'daging', name: 'Daging', unit: 'potong', id: 'ing-daging', sortOrder: 9 },
  { key: 'cupEs', name: 'Cup Es', unit: 'pcs', id: 'ing-cup-es', sortOrder: 10 },
  { key: 'lontong', name: 'Lontong', unit: 'pcs', id: 'ing-lontong', sortOrder: 11 },
  { key: 'kopiGula', name: 'Kopi + Gula', unit: 'gram', id: 'ing-kopi-gula', sortOrder: 12 },
  { key: 'gulaPutih', name: 'Gula Putih', unit: 'gram', id: 'ing-gula-putih', sortOrder: 13 },
  { key: 'kopiNonGula', name: 'Kopi Non Gula', unit: 'gram', id: 'ing-kopi-non-gula', sortOrder: 14 },
  { key: 'telurRebus', name: 'Telur Rebus', unit: 'pcs', id: 'ing-telur-rebus', sortOrder: 15 },
  { key: 'telurBebek', name: 'Telur Bebek', unit: 'pcs', id: 'ing-telur-bebek', sortOrder: 16 },
  { key: 'indomieGoreng', name: 'Indomie Goreng', unit: 'bungkus', id: 'ing-indomie-goreng', sortOrder: 17 },
  { key: 'indomieRendang', name: 'Indomie Rendang', unit: 'bungkus', id: 'ing-indomie-rendang', sortOrder: 18 },
  { key: 'indomieSoto', name: 'Indomie Soto', unit: 'bungkus', id: 'ing-indomie-soto', sortOrder: 19 },
  { key: 'indomieKari', name: 'Indomie Kari Ayam', unit: 'bungkus', id: 'ing-indomie-kari-ayam', sortOrder: 20 },
  { key: 'aqua', name: 'Aqua 600 ml', unit: 'pcs', id: 'ing-aqua-600ml', sortOrder: 21 },
];

/** Satu gelas kopi / teh manis = 10 g (keputusan owner 2026-10-28). */
const GRAM_PER_GELAS = 10;

const EGG_WORDS = ['telur', 'telor'];
const DOUBLE_WORDS = ['dobel', 'doble', 'double'];
/** Kata rasa mi; sekaligus penanda bahan mi yang paling dekat dengan "dobel". */
const MI_FLAVORS = [
  { word: 'rendang', key: 'indomieRendang' },
  { word: 'soto', key: 'indomieSoto' },
  { word: 'kari', key: 'indomieKari' },
  { word: 'goreng', key: 'indomieGoreng' },
];

/** Lowercase, semua karakter non-alfanumerik → satu spasi, trim. */
export function normalizeMenuName(name) {
  return String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function tokensOf(name) {
  return name ? name.split(' ') : [];
}

function isMiDish(name, tokens) {
  return (
    tokens.some((t) => t.startsWith('indom')) ||
    tokens.includes('minas') ||
    name.includes('mi nas') ||
    name.includes('mi rendang')
  );
}

/**
 * Bahan yang digandakan oleh kata dobel/doble/double: bahan yang paling dekat.
 * Cari ke belakang dulu (dobel menempel bahan sebelumnya), baru ke depan
 * ("dobel + telur" → mi ×2, telur tetap 1 — konfirmasi owner 2026-10-28).
 */
function doubledTargets(tokens) {
  const targets = { egg: false, mi: false };
  const isAnchor = (token) =>
    EGG_WORDS.includes(token) ||
    token.startsWith('indom') ||
    token === 'minas' ||
    token === 'mi' ||
    MI_FLAVORS.some((f) => f.word === token);

  tokens.forEach((token, index) => {
    if (!DOUBLE_WORDS.includes(token)) return;
    let target = null;
    for (let i = index - 1; i >= 0 && !target; i -= 1) {
      if (isAnchor(tokens[i])) target = tokens[i];
    }
    for (let i = index + 1; i < tokens.length && !target; i += 1) {
      if (isAnchor(tokens[i])) target = tokens[i];
    }
    if (EGG_WORDS.includes(target)) targets.egg = true;
    else if (target) targets.mi = true;
  });
  return targets;
}

function proteinKeyFor(tokens) {
  const has = (word) => tokens.includes(word);
  if (has('pecel')) {
    if (has('kampung')) return 'ayamKampung';
    if (has('ayam')) return 'ayam';
    if (has('bebek')) return 'bebek';
    if (has('lele')) return 'lele';
    if (has('nila')) return 'nila';
    return null;
  }
  // Soto ayam = Ayam Sop (keputusan owner), bukan Ayam biasa.
  if (has('soto') || has('sop')) {
    if (has('ayam')) return 'ayamSop';
    if (has('daging')) return 'daging';
    return null;
  }
  if (has('nasi') && has('goreng') && has('ayam')) return 'ayam';
  if (has('ayam') && has('besar')) return 'ayam';
  return null;
}

function eggKeyFor(name, tokens) {
  const has = (word) => tokens.includes(word);
  if (name.includes('telur rebus') || name.includes('telor rebus')) return 'telurRebus';
  if (has('lontong')) return 'telurRebus';
  // Nasi gemuk pakai telur rebus, kecuali dadar (telur mentah).
  if (name.includes('nasi gemuk') && !has('dadar')) return 'telurRebus';
  // Baru setelah telur rebus/lontong/nasi gemuk: menu produksi yang salah
  // ketik "Teh Telur Bebek" (dan varian "telor bebek") memakai telur bebek.
  // `name.includes('teh telur')` sengaja sempit — dulu `has('teh')` membuat
  // SEMUA menu bertema teh (mis. "Teh Telur Rebus") jadi telur bebek.
  if (name.includes('telur bebek') || name.includes('telor bebek') || name.includes('teh telur')) {
    return 'telurBebek';
  }
  return 'telur';
}

function drinkItemFor(name, tokens) {
  const has = (word) => tokens.includes(word);
  if (name.includes('kopi hitam manis')) return { key: 'kopiGula', qty: GRAM_PER_GELAS };
  if (name.includes('kopi hitam pahit')) return { key: 'kopiNonGula', qty: GRAM_PER_GELAS };
  if (has('kopi') && has('saset')) {
    return name.includes('es kopi') ? { key: 'cupEs', qty: 1 } : { key: 'cupKopi', qty: 1 };
  }
  // `teh panas` = teh manis (keputusan owner 2026-10-28); dicocokkan persis
  // supaya tidak ada menu lain yang ikut tertarik.
  if (
    has('teh') &&
    (name.includes('teh hangat') || name.includes('teh manis panas') || name === 'teh panas')
  ) {
    return { key: 'gulaPutih', qty: GRAM_PER_GELAS };
  }
  return null;
}

/**
 * Resep satu porsi untuk sebuah menu.
 * Urutan item tetap: protein → lontong → telur → mi → aqua/minuman.
 * Menu mi tanpa rasa jelas → `{ items: [], pending: 'flavor' }` (dilewati
 * utuh, tidak diberi resep setengah jadi).
 */
export function recipeFor(menuName) {
  const name = normalizeMenuName(menuName);
  const tokens = tokensOf(name);
  const has = (word) => tokens.includes(word);

  // Keputusan owner 2026-10-28: es teh manis, es kopi hitam, es kosong tanpa bahan.
  // Berlaku untuk SEMUA varian es kopi hitam (termasuk yang manis): owner sudah
  // memutuskan `Es Kopi Hitam + Gula` pun tanpa bahan. Bila nanti owner ingin
  // varian manis dihitung, ubah di sini — jangan diam-diam menebak.
  if (has('es') && (has('kosong') || name.includes('es teh') || name.includes('kopi hitam'))) {
    return { items: [] };
  }
  // Telur asin sengaja dilewati: tidak ada di daftar 21 bahan owner.
  if (name.includes('telur asin')) return { items: [] };

  const miDish = isMiDish(name, tokens);
  const miKey = miDish ? MI_FLAVORS.find((f) => has(f.word))?.key ?? null : null;
  if (miDish && !miKey) return { items: [], pending: 'flavor' };

  const doubled = doubledTargets(tokens);
  const noEgg = name.includes('tanpa telur') || name.includes('tanpa telor');
  const hasEgg = EGG_WORDS.some((word) => has(word)) && !noEgg;

  const items = [];
  const proteinKey = proteinKeyFor(tokens);
  if (proteinKey) items.push({ key: proteinKey, qty: 1 });
  if (has('lontong')) items.push({ key: 'lontong', qty: 1 });
  if (hasEgg) items.push({ key: eggKeyFor(name, tokens), qty: doubled.egg ? 2 : 1 });
  if (miKey) items.push({ key: miKey, qty: doubled.mi ? 2 : 1 });
  if (has('aqua')) items.push({ key: 'aqua', qty: 1 });
  const drink = drinkItemFor(name, tokens);
  if (drink) items.push(drink);

  return { items };
}

// ---------------------------------------------------------------------------
// Perencanaan perubahan (diff) — dipakai skrip seed untuk tahu apa yang harus
// ditulis. Semua fungsi di bawah murni: tidak menyentuh Firestore/berkas.
// ---------------------------------------------------------------------------

/** Kunci katalog → ID bahan, supaya item `recipeFor` bisa dipetakan ke ID. */
const INGREDIENT_ID_BY_KEY = new Map(INGREDIENTS.map((ing) => [ing.key, ing.id]));

/**
 * Menu `Indomi kari + telur` (salah ketik) yang dinonaktifkan tanpa syarat.
 * Koreksi SATU KALI untuk keadaan produksi 2026-10-28 — bukan kebijakan
 * permanen. Menjalankan `--apply` lagi akan menonaktifkannya kembali.
 */
const TYPO_MENU_ID = 'fdac3984-c819-44c5-9637-6ea9d8115097';

/**
 * Harga salah yang harus diperbaiki: `Indomi rendang + telur` (nama
 * ternormalisasi). Koreksi SATU KALI untuk 2026-10-28 — bukan kebijakan
 * permanen; `--apply` berikutnya akan menyetel ulang ke Rp 15.000.
 */
const WRONG_PRICE = { name: 'indomi rendang telur', from: 150000, to: 15000 };

/** Pasangan (ingredientId, qty) terurut — pembanding yang tidak peduli urutan. */
function sortedPairs(items) {
  return items
    .map((item) => ({ ingredientId: item.ingredientId, qty: item.qty }))
    .sort((a, b) => {
      if (a.ingredientId !== b.ingredientId) return a.ingredientId < b.ingredientId ? -1 : 1;
      return a.qty - b.qty;
    });
}

function samePairs(a, b) {
  if (a.length !== b.length) return false;
  return a.every((pair, index) => pair.ingredientId === b[index].ingredientId && pair.qty === b[index].qty);
}

function desiredItems(items) {
  return items.map((item) => {
    const ingredientId = INGREDIENT_ID_BY_KEY.get(item.key);
    if (!ingredientId) throw new Error(`Bahan tidak dikenal di katalog: ${item.key}`);
    return { ingredientId, qty: item.qty };
  });
}

/** Kelompokkan menu aktif dengan nama ternormalisasi sama; sisakan yang terlaris. */
function duplicateMenus(menus, salesCount) {
  const groups = new Map();
  for (const menu of menus) {
    if (!menu?.isActive) continue;
    const key = normalizeMenuName(menu.name);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(menu);
  }

  const deactivate = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const keeper = group.reduce((best, menu) => {
      const bestSales = salesCount[best.id] ?? 0;
      const sales = salesCount[menu.id] ?? 0;
      if (sales !== bestSales) return sales > bestSales ? menu : best;
      return menu.id < best.id ? menu : best;
    });
    for (const menu of group) {
      if (menu.id !== keeper.id) deactivate.push({ id: menu.id, name: menu.name });
    }
  }
  return deactivate;
}

/**
 * Hitung seluruh perubahan yang diperlukan dari keadaan produksi saat ini ke
 * katalog + aturan resep di atas. Menjalankan ulang rencana yang sudah
 * diterapkan menghasilkan daftar kosong (idempoten).
 */
export function buildPlan(input) {
  const existingIngredients = input?.existingIngredients ?? [];
  const menus = input?.menus ?? [];
  const salesCount = input?.salesCount ?? {};

  const existingById = new Map(existingIngredients.map((ing) => [ing.id, ing]));
  // Nama ternormalisasi → bahan yang sudah ada. Dipakai untuk mendeteksi
  // duplikat buatan UI (nama sama, ID berbeda).
  const existingByName = new Map();
  for (const ing of existingIngredients) {
    const key = normalizeMenuName(ing.name);
    if (!key) continue;
    if (!existingByName.has(key)) existingByName.set(key, []);
    existingByName.get(key).push(ing);
  }

  const create = [];
  const rename = [];
  const conflict = [];
  const misordered = [];
  for (const ing of INGREDIENTS) {
    const current = existingById.get(ing.id);
    if (!current) {
      // Jangan buat baris kedua untuk nama yang sudah ada dengan ID lain:
      // owner bisa menambah bahan lewat UI (ID buatan aplikasi), dan dua baris
      // dengan nama sama akan memecah rekon. Laporkan, jangan tulis.
      const duplicates = (existingByName.get(normalizeMenuName(ing.name)) ?? []).filter(
        (existing) => existing.id !== ing.id
      );
      if (duplicates.length > 0) {
        for (const duplicate of duplicates) {
          conflict.push({
            id: duplicate.id,
            name: duplicate.name,
            catalogId: ing.id,
            catalogName: ing.name,
          });
        }
        continue;
      }
      create.push({ id: ing.id, name: ing.name, unit: ing.unit, sortOrder: ing.sortOrder });
      continue;
    }

    if (current.name !== ing.name) {
      rename.push({ id: ing.id, from: current.name, to: ing.name });
    }

    // Bahan nonaktif hilang dari rekon (konsumsinya jadi tak terlihat) dan
    // sortOrder yang salah menyulitkan owner. Hanya dilaporkan — `--apply`
    // tidak menulis isActive/sortOrder untuk bahan yang sudah ada.
    if (!current.isActive || current.sortOrder !== ing.sortOrder) {
      misordered.push({
        id: ing.id,
        name: current.name,
        expectedSortOrder: ing.sortOrder,
        actualSortOrder: current.sortOrder,
        isActive: current.isActive,
      });
    }
  }

  const setRecipe = [];
  const clearRecipe = [];
  const pendingFlavor = [];
  for (const menu of menus) {
    if (!menu?.isActive) continue;
    const recipe = recipeFor(menu.name);

    // Rasa mi belum ditentukan → lapor saja, jangan diberi resep setengah jadi.
    if (recipe.pending === 'flavor') {
      if (!pendingFlavor.includes(menu.name)) pendingFlavor.push(menu.name);
      continue;
    }

    const current = menu.recipe ?? [];
    if (recipe.items.length === 0) {
      // Menu tanpa bahan (es teh, telur asin) hanya dibersihkan bila pernah beresep.
      if (current.length > 0) clearRecipe.push({ id: menu.id, name: menu.name });
      continue;
    }

    const wanted = desiredItems(recipe.items);
    if (!samePairs(sortedPairs(wanted), sortedPairs(current))) {
      setRecipe.push({ id: menu.id, name: menu.name, items: wanted });
    }
  }

  const deactivate = duplicateMenus(menus, salesCount);
  for (const menu of menus) {
    if (!menu?.isActive || menu.id !== TYPO_MENU_ID) continue;
    if (deactivate.some((entry) => entry.id === menu.id)) continue;
    deactivate.push({ id: menu.id, name: menu.name });
  }

  const reprice = [];
  for (const menu of menus) {
    if (menu?.salePrice !== WRONG_PRICE.from) continue;
    if (normalizeMenuName(menu.name) !== WRONG_PRICE.name) continue;
    reprice.push({ id: menu.id, name: menu.name, from: WRONG_PRICE.from, to: WRONG_PRICE.to });
  }

  return {
    ingredients: { create, rename, conflict, misordered },
    menus: { setRecipe, clearRecipe, deactivate, reprice },
    pendingFlavor,
  };
}
