// scripts/seed-resep-firestore.mjs
//
// Isi stok bahan baku (21) + resep menu ke Firestore produksi lewat REST v1.
// Katalog & aturan resep ada di scripts/recipe-plan.mjs; skrip ini hanya
// membaca keadaan produksi, menghitung diff, lalu mencetaknya (dry-run) atau
// menuliskannya lewat PATCH + updateMask sempit (`--apply`).
//
// PENTING — ini seed SATU KALI (one-shot), bukan sinkronisasi.
// `--apply` memperlakukan katalog & aturan resep sebagai kebenaran mutlak:
// menjalankannya lagi akan MENIMPA resep yang sudah diedit owner di UI,
// menyetel ulang `Indomi rendang + telur` ke Rp 15.000, dan menonaktifkan
// ulang menu salah ketik `fdac3984-…` (lihat TYPO_MENU_ID / WRONG_PRICE di
// recipe-plan.mjs — koreksi satu kali untuk 2026-10-28, bukan kebijakan).
// Dry-run selalu aman: seluruh panggilan Firestore-nya GET.
//
// Pemakaian:
//   node scripts/seed-resep-firestore.mjs                 # dry-run (default)
//   node scripts/seed-resep-firestore.mjs --apply         # backup, tulis, verifikasi
//   node scripts/seed-resep-firestore.mjs --restore <f>   # kembalikan dari backup
//
// Mode dry-run TIDAK PERNAH menulis ke Firestore: semua panggilan ke
// firestore.googleapis.com di berkas ini adalah GET (lihat fetchCollection).
// Menulis hanya lewat `--apply` / `--restore`: semuanya PATCH + updateMask
// sempit (hanya field yang berubah). Tidak ada POST/DELETE ke Firestore dan
// tidak ada jalur kode yang menghapus dokumen.
//
// Autentikasi: Application Default Credentials
// (~/.config/gcloud/application_default_credentials.json, type
// `authorized_user`) → tukar refresh_token jadi access token. Token hanya
// hidup di memori proses ini; tidak pernah ditulis ke disk atau dicetak.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { INGREDIENTS, buildPlan } from './recipe-plan.mjs';

const DEFAULT_PROJECT_ID = 'enot-warung';
const FIRESTORE_PAGE_SIZE = 300;
const FIRESTORE_ROOT = 'https://firestore.googleapis.com/v1';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const ADC_PATH = join(homedir(), '.config', 'gcloud', 'application_default_credentials.json');

/** Koleksi yang dibaca (read-only) untuk menghitung rencana. */
const COLLECTIONS = ['ingredients', 'menu_items', 'transaction_items'];

/**
 * Field yang dibaca per koleksi (`mask.fieldPaths`). Tanpa mask, Firestore
 * mengirim seluruh dokumen — `menu_items.imageUrl` berisi data URI base64
 * (~10 MB per run). Hanya field yang dipakai buildPlan yang diminta.
 */
const READ_MASKS = {
  ingredients: ['name', 'unit', 'isActive', 'sortOrder'],
  menu_items: ['name', 'salePrice', 'isActive', 'recipe'],
  transaction_items: ['menuItemId'],
};

/** Folder backup default: <repo>/backup (di-.gitignore, isinya data produksi). */
const DEFAULT_BACKUP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'backup');

// ---------------------------------------------------------------------------
// Encoder / decoder typed value Firestore REST
// ---------------------------------------------------------------------------

/**
 * Nilai JS biasa → typed value Firestore REST.
 * Bilangan bulat ditulis `integerValue` (string) supaya nominal rupiah dan
 * qty resep tidak pernah menjadi double.
 */
export function toFirestoreValue(value) {
  if (value === null || value === undefined) return { nullValue: null };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`Angka tidak finite tidak bisa dikirim: ${String(value)}`);
    }
    if (Number.isInteger(value)) return { integerValue: String(value) };
    return { doubleValue: value };
  }
  if (Array.isArray(value)) {
    // Bentuk kanonik array kosong adalah `{ arrayValue: {} }`.
    if (value.length === 0) return { arrayValue: {} };
    return { arrayValue: { values: value.map(toFirestoreValue) } };
  }
  if (typeof value === 'object') {
    // Hanya object biasa; Date/Map/class lain akan diam-diam jadi map kosong.
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      throw new Error(`Tipe nilai tidak didukung: ${Object.prototype.toString.call(value)}`);
    }
    const fields = {};
    for (const [name, nested] of Object.entries(value)) {
      fields[name] = toFirestoreValue(nested);
    }
    if (Object.keys(fields).length === 0) return { mapValue: {} };
    return { mapValue: { fields } };
  }
  throw new Error(`Tipe nilai tidak didukung: ${typeof value}`);
}

/** Typed value Firestore REST → nilai JS biasa. Kebalikan toFirestoreValue. */
export function fromFirestoreValue(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Nilai Firestore tidak valid: ${JSON.stringify(value)}`);
  }
  const keys = Object.keys(value);
  if (keys.length !== 1) {
    throw new Error(
      `Nilai Firestore harus punya tepat satu typed key, dapat: ${keys.join(', ') || '(kosong)'}`
    );
  }
  const key = keys[0];
  const raw = value[key];
  switch (key) {
    case 'nullValue':
      return null;
    case 'stringValue':
      if (typeof raw !== 'string') throw new Error('stringValue bukan string');
      return raw;
    case 'booleanValue':
      if (typeof raw !== 'boolean') throw new Error('booleanValue bukan boolean');
      return raw;
    case 'integerValue': {
      const num = typeof raw === 'number' ? raw : Number(raw);
      if (!Number.isSafeInteger(num)) {
        throw new Error(`integerValue di luar safe integer: ${String(raw)}`);
      }
      return num;
    }
    case 'doubleValue': {
      const num = typeof raw === 'number' ? raw : Number(raw);
      if (!Number.isFinite(num)) throw new Error(`doubleValue tidak finite: ${String(raw)}`);
      return num;
    }
    case 'arrayValue': {
      const values = raw?.values ?? [];
      if (!Array.isArray(values)) throw new Error('arrayValue.values bukan array');
      return values.map(fromFirestoreValue);
    }
    case 'mapValue': {
      const fields = raw?.fields ?? {};
      if (fields === null || typeof fields !== 'object') {
        throw new Error('mapValue.fields bukan object');
      }
      return Object.fromEntries(
        Object.entries(fields).map(([name, nested]) => [name, fromFirestoreValue(nested)])
      );
    }
    default:
      throw new Error(`Tipe Firestore tidak dikenal: ${key}`);
  }
}

// ---------------------------------------------------------------------------
// Baca keadaan produksi (GET saja)
// ---------------------------------------------------------------------------

function documentIdFromName(name) {
  const parts = String(name ?? '').split('/');
  return parts[parts.length - 1];
}

function restDocumentToPlain(document) {
  const fields = document?.fields ?? {};
  const data = Object.fromEntries(
    Object.entries(fields).map(([name, value]) => [name, fromFirestoreValue(value)])
  );
  const id = documentIdFromName(document?.name);
  if (!id) throw new Error('Dokumen Firestore tanpa name');
  return { id, data };
}

/**
 * Ambil satu koleksi halaman demi halaman (pageSize 300) sampai
 * `nextPageToken` habis. Metode selalu GET — tidak ada parameter method.
 * `fieldMask` menjadi `mask.fieldPaths` agar hanya field yang dipakai terbaca.
 */
async function fetchCollection({ token, collection, projectId, fetchImpl, fieldMask = [] }) {
  const documents = [];
  let pageToken;
  do {
    const url = new URL(
      `${FIRESTORE_ROOT}/projects/${encodeURIComponent(projectId)}` +
        `/databases/(default)/documents/${encodeURIComponent(collection)}`
    );
    url.searchParams.set('pageSize', String(FIRESTORE_PAGE_SIZE));
    for (const field of fieldMask) url.searchParams.append('mask.fieldPaths', field);
    if (pageToken) url.searchParams.set('pageToken', pageToken);

    const response = await fetchImpl(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(
        `Firestore ${collection}: HTTP ${response.status} ${text.slice(0, 200).trim()}`
      );
    }
    const body = await response.json();
    for (const document of body.documents ?? []) {
      documents.push(restDocumentToPlain(document));
    }
    pageToken = body.nextPageToken;
  } while (pageToken);
  return documents;
}

function asString(value, fallback = '') {
  return typeof value === 'string' ? value : fallback;
}

function asInt(value, fallback = 0) {
  return Number.isSafeInteger(value) ? value : fallback;
}

/** Resep dokumen menu → [{ingredientId, qty}] yang valid, atau undefined. */
function asRecipe(value) {
  if (!Array.isArray(value)) return undefined;
  const items = [];
  for (const entry of value) {
    if (entry === null || typeof entry !== 'object') continue;
    const ingredientId = asString(entry.ingredientId);
    const qty = asInt(entry.qty, 0);
    if (!ingredientId || qty <= 0) continue;
    items.push({ ingredientId, qty });
  }
  return items.length > 0 ? items : undefined;
}

/**
 * Baca `ingredients`, `menu_items`, `transaction_items` dari Firestore
 * produksi (read-only) dan ubah ke bentuk masukan `buildPlan`.
 *
 * `salesCount` = jumlah dokumen `transaction_items` per `menuItemId` (satu
 * dokumen = satu baris terjual). Menu tanpa baris penjualan tidak muncul.
 */
export async function readState(token, options = {}) {
  if (typeof token !== 'string' || token.length === 0) {
    throw new Error('Token akses Firestore kosong');
  }
  const {
    projectId = DEFAULT_PROJECT_ID,
    fetchImpl = globalThis.fetch,
  } = options;

  const docs = {};
  for (const collection of COLLECTIONS) {
    docs[collection] = await fetchCollection({
      token,
      collection,
      projectId,
      fetchImpl,
      fieldMask: READ_MASKS[collection] ?? [],
    });
  }

  const existingIngredients = docs.ingredients.map(({ id, data }) => ({
    id,
    name: asString(data.name),
    unit: asString(data.unit),
    // Field tidak ada = bahan lama tanpa isActive → anggap aktif (perilaku app).
    isActive: data.isActive !== false,
    sortOrder: asInt(data.sortOrder, 0),
  }));

  const menus = docs.menu_items.map(({ id, data }) => ({
    id,
    name: asString(data.name),
    // Field tidak ada = menu lama tanpa isActive → anggap aktif (perilaku app).
    isActive: data.isActive !== false,
    salePrice: asInt(data.salePrice, 0),
    recipe: asRecipe(data.recipe),
  }));

  const salesCount = {};
  for (const { data } of docs.transaction_items) {
    const menuItemId = asString(data.menuItemId);
    if (!menuItemId) continue;
    salesCount[menuItemId] = (salesCount[menuItemId] ?? 0) + 1;
  }

  return { existingIngredients, menus, salesCount };
}

// ---------------------------------------------------------------------------
// Autentikasi (ADC authorized_user)
// ---------------------------------------------------------------------------

/**
 * Tukar refresh_token ADC menjadi access token. Token hanya di memori.
 * Ini satu-satunya permintaan non-GET di berkas ini, dan tujuannya endpoint
 * identitas Google — bukan Firestore.
 */
export async function getAccessToken(options = {}) {
  const { adcPath = ADC_PATH, fetchImpl = globalThis.fetch } = options;

  let raw;
  try {
    raw = readFileSync(adcPath, 'utf8');
  } catch {
    throw new Error(
      `Kredensial Google tidak ditemukan di ${adcPath}. ` +
        'Jalankan: gcloud auth application-default login'
    );
  }

  let credentials;
  try {
    credentials = JSON.parse(raw);
  } catch {
    throw new Error(`${adcPath} bukan JSON valid. Jalankan ulang: gcloud auth application-default login`);
  }
  if (credentials?.type !== 'authorized_user') {
    throw new Error(
      `${adcPath} bukan kredensial authorized_user (type: ${String(credentials?.type)}). ` +
        'Jalankan: gcloud auth application-default login'
    );
  }
  const { client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken } =
    credentials;
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error(
      `${adcPath} tidak lengkap (client_id/client_secret/refresh_token). ` +
        'Jalankan ulang: gcloud auth application-default login'
    );
  }

  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
  });
  let response;
  try {
    response = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
  } catch (error) {
    throw new Error(
      `Tidak bisa menghubungi ${TOKEN_URL}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(
      `Pertukaran refresh_token gagal: HTTP ${response.status} ${text.slice(0, 200).trim()}. ` +
        'Jalankan ulang: gcloud auth application-default login'
    );
  }
  const payload = await response.json();
  const accessToken = payload?.access_token;
  if (typeof accessToken !== 'string' || accessToken.length === 0) {
    throw new Error('Respons token Google tidak berisi access_token');
  }
  return accessToken;
}

// ---------------------------------------------------------------------------
// Printer dry-run
// ---------------------------------------------------------------------------

function rupiah(amount) {
  return `Rp ${Number(amount).toLocaleString('id-ID')}`;
}

/** ID bahan → nama & satuan, dipakai agar tabel resep terbaca owner. */
function ingredientLabels(existingIngredients) {
  const labels = new Map();
  for (const ing of existingIngredients) labels.set(ing.id, { name: ing.name, unit: ing.unit });
  // Katalog menang: nama tujuan (hasil rename) yang ditampilkan.
  for (const ing of INGREDIENTS) labels.set(ing.id, { name: ing.name, unit: ing.unit });
  return labels;
}

function section(lines, title, entries) {
  lines.push('');
  lines.push(title);
  if (entries.length === 0) {
    lines.push('  (tidak ada)');
    return;
  }
  for (const entry of entries) lines.push(`  ${entry}`);
}

/**
 * Susun teks dry-run untuk owner. Fungsi murni (tanpa I/O) supaya bisa diuji
 * dan supaya jelas tidak ada efek samping.
 *
 * `closingLine: false` menghilangkan baris penutup "Dry-run: 0 tulisan.
 * Jalankan dengan --apply untuk menulis." (beserta peringatan "jalankan sekali
 * saja" di atasnya) — dipakai saat mencetak sisa rencana setelah verifikasi
 * `--apply` gagal, karena di sana saran itu menyesatkan.
 */
export function formatDryRun({
  plan,
  existingIngredients = [],
  menus = [],
  closingLine = true,
}) {
  const labels = ingredientLabels(existingIngredients);
  const activeMenus = menus.filter((menu) => menu?.isActive).length;
  const lines = [];

  lines.push('=== Seed resep Warung Mak Enot — DRY-RUN (tidak menulis apa pun) ===');
  lines.push(
    `Bahan: ${existingIngredients.length} ada, ${plan.ingredients.create.length} baru, ` +
      `${plan.ingredients.rename.length} rename`
  );
  lines.push(`Menu: ${menus.length} dibaca, ${activeMenus} aktif`);
  lines.push(
    `Rencana: ${plan.menus.setRecipe.length} resep diset, ` +
      `${plan.menus.clearRecipe.length} resep dikosongkan, ` +
      `${plan.menus.deactivate.length} menu dinonaktifkan, ` +
      `${plan.menus.reprice.length} harga diperbaiki, ` +
      `${plan.pendingFlavor.length} menu menunggu rasa`
  );

  section(
    lines,
    `Bahan baru (${plan.ingredients.create.length}):`,
    plan.ingredients.create.map((ing) => `+ ${ing.name} (${ing.unit}) [${ing.id}]`)
  );

  section(
    lines,
    `Rename bahan (${plan.ingredients.rename.length}):`,
    plan.ingredients.rename.map((ing) => `~ ${ing.from} → ${ing.to}`)
  );

  // Dua bagian di bawah adalah PERINGATAN, bukan tulisan: `--apply` tidak
  // membuat baris duplikat dan tidak menulis isActive/sortOrder. Bagian hanya
  // dicetak bila ada isinya, supaya dry-run bersih tetap terbaca bersih.
  if (plan.ingredients.conflict.length > 0) {
    section(
      lines,
      `Bentrok nama bahan (${plan.ingredients.conflict.length}):`,
      plan.ingredients.conflict.map(
        (entry) =>
          `! ${entry.name} [${entry.id}] sudah ada dengan nama sama; ` +
          `katalog ingin ${entry.catalogName} [${entry.catalogId}]`
      )
    );
  }

  if (plan.ingredients.misordered.length > 0) {
    section(
      lines,
      `Bahan perlu dirapikan (${plan.ingredients.misordered.length}):`,
      plan.ingredients.misordered.map((entry) => {
        const problems = [];
        if (!entry.isActive) problems.push('nonaktif');
        if (entry.actualSortOrder !== entry.expectedSortOrder) {
          problems.push(`sortOrder ${entry.actualSortOrder} → ${entry.expectedSortOrder}`);
        }
        return `! ${entry.name} [${entry.id}] ${problems.join(', ')}`;
      })
    );
  }

  section(
    lines,
    `Resep menu (${plan.menus.setRecipe.length}):`,
    plan.menus.setRecipe.map((menu) => {
      const items = menu.items.map((item) => {
        const label = labels.get(item.ingredientId) ?? { name: item.ingredientId, unit: '' };
        return `${label.name} ${item.qty} ${label.unit}`.trim();
      });
      return `${menu.name}: ${items.join(', ')}`;
    })
  );

  section(
    lines,
    `Resep dikosongkan (${plan.menus.clearRecipe.length}):`,
    plan.menus.clearRecipe.map((menu) => `- ${menu.name}`)
  );

  section(
    lines,
    `Menu dinonaktifkan (${plan.menus.deactivate.length}):`,
    plan.menus.deactivate.map((menu) => `- ${menu.name} [${menu.id}]`)
  );

  section(
    lines,
    `Harga diperbaiki (${plan.menus.reprice.length}):`,
    plan.menus.reprice.map((menu) => `- ${menu.name}: ${rupiah(menu.from)} → ${rupiah(menu.to)}`)
  );

  section(
    lines,
    `Menunggu keputusan rasa — belum diberi resep (${plan.pendingFlavor.length}):`,
    plan.pendingFlavor.map((name) => `? ${name}`)
  );

  if (closingLine) {
    lines.push('');
    lines.push('Perhatian: --apply menimpa resep yang sudah diedit owner; jalankan sekali saja.');
    lines.push('Dry-run: 0 tulisan. Jalankan dengan --apply untuk menulis.');
  }
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// Patch & penulisan (PATCH + updateMask sempit)
// ---------------------------------------------------------------------------

/**
 * ID bahan untuk satu item resep. Plan sudah memakai ID (bukan kunci
 * katalog); `ingredientIndex` (key → id) hanya jaring pengaman bila item masih
 * berbentuk `{ key }`.
 */
function recipeItemId(item, ingredientIndex) {
  if (typeof item?.ingredientId === 'string' && item.ingredientId.length > 0) {
    return item.ingredientId;
  }
  const key = typeof item?.key === 'string' ? item.key : '';
  const id = key ? ingredientIndex.get(key) : undefined;
  if (!id) {
    throw new Error(`Item resep tanpa ingredientId yang dikenal: ${JSON.stringify(item)}`);
  }
  return id;
}

/**
 * Ubah rencana menjadi daftar patch dokumen. Urutannya tetap supaya keluaran
 * mudah dibaca: create → rename → setRecipe → clearRecipe → deactivate →
 * reprice.
 *
 * `updateMask` sengaja sempit: field di luar mask (mis. `_ses`, `id`,
 * `categoryId`, `imageUrl`, `sortOrder` menu, dan nominal selain `salePrice`)
 * tidak pernah ikut tertulis.
 */
export function buildPatches(plan, ingredientIndex) {
  const patches = [];

  // 1) Bahan baru: dokumennya belum ada, jadi field awalnya ditulis lengkap.
  for (const ing of plan.ingredients.create) {
    patches.push({
      path: `ingredients/${ing.id}`,
      updateMask: ['name', 'unit', 'isActive', 'sortOrder'],
      fields: {
        name: toFirestoreValue(ing.name),
        unit: toFirestoreValue(ing.unit),
        isActive: toFirestoreValue(true),
        sortOrder: toFirestoreValue(ing.sortOrder),
      },
    });
  }

  // 2) Rename bahan lama: hanya `name`.
  for (const ing of plan.ingredients.rename) {
    patches.push({
      path: `ingredients/${ing.id}`,
      updateMask: ['name'],
      fields: { name: toFirestoreValue(ing.to) },
    });
  }

  // 3) Resep menu.
  for (const menu of plan.menus.setRecipe) {
    const items = menu.items.map((item) => ({
      ingredientId: recipeItemId(item, ingredientIndex),
      qty: item.qty,
    }));
    patches.push({
      path: `menu_items/${menu.id}`,
      updateMask: ['recipe'],
      fields: { recipe: toFirestoreValue(items) },
    });
  }

  // 4) Resep dikosongkan (menu yang seharusnya tanpa bahan).
  for (const menu of plan.menus.clearRecipe) {
    patches.push({
      path: `menu_items/${menu.id}`,
      updateMask: ['recipe'],
      fields: { recipe: toFirestoreValue([]) },
    });
  }

  // 5) Menu kembar / salah ketik dinonaktifkan — tidak pernah dihapus.
  for (const menu of plan.menus.deactivate) {
    patches.push({
      path: `menu_items/${menu.id}`,
      updateMask: ['isActive'],
      fields: { isActive: toFirestoreValue(false) },
    });
  }

  // 6) Harga salah diperbaiki: hanya `salePrice`.
  for (const menu of plan.menus.reprice) {
    patches.push({
      path: `menu_items/${menu.id}`,
      updateMask: ['salePrice'],
      fields: { salePrice: toFirestoreValue(menu.to) },
    });
  }

  return patches;
}

function documentUrl(projectId, path) {
  const encodedPath = String(path).split('/').map(encodeURIComponent).join('/');
  return new URL(
    `${FIRESTORE_ROOT}/projects/${encodeURIComponent(projectId)}` +
      `/databases/(default)/documents/${encodedPath}`
  );
}

function patchUrl(projectId, patch) {
  const url = documentUrl(projectId, patch.path);
  for (const field of patch.updateMask) url.searchParams.append('updateMask.fieldPaths', field);
  return url;
}

/**
 * Kirim satu PATCH. Tanpa retry: kegagalan langsung dilempar supaya tidak ada
 * tulisan ganda; pemulihan lewat `--restore <berkas backup>`.
 */
async function sendPatch({ token, projectId, patch, fetchImpl }) {
  const response = await fetchImpl(patchUrl(projectId, patch), {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fields: patch.fields }),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(
      `GAGAL menulis ${patch.path}: HTTP ${response.status} ${text.slice(0, 300).trim()}\n` +
        'Tidak ada retry otomatis (supaya tidak menulis ganda). Sebagian perubahan ' +
        'mungkin sudah tertulis — pulihkan dengan: ' +
        'node scripts/seed-resep-firestore.mjs --restore <berkas backup>.'
    );
  }
  return response;
}

/** Jumlah perubahan pada sebuah rencana (0 = produksi sudah sesuai). */
function planChangeCount(plan) {
  return (
    plan.ingredients.create.length +
    plan.ingredients.rename.length +
    plan.menus.setRecipe.length +
    plan.menus.clearRecipe.length +
    plan.menus.deactivate.length +
    plan.menus.reprice.length
  );
}

/**
 * Ringkasan per kategori yang dicetak SEBELUM PATCH pertama, supaya operator
 * bisa membandingkannya dengan angka yang diharapkan dan tetap melihat apa
 * yang sedang ditulis bila run berhenti di tengah.
 */
function formatApplySummary(plan) {
  return (
    `${plan.ingredients.create.length} bahan baru, ` +
    `${plan.ingredients.rename.length} rename, ` +
    `${plan.menus.setRecipe.length} resep ditulis, ` +
    `${plan.menus.clearRecipe.length} clear, ` +
    `${plan.menus.deactivate.length} nonaktif, ` +
    `${plan.menus.reprice.length} harga`
  );
}

function planFor(state) {
  return buildPlan({
    existingIngredients: state.existingIngredients,
    menus: state.menus,
    salesCount: state.salesCount,
  });
}

/** Kunci katalog → ID bahan, dipakai buildPatches. */
function catalogIndex() {
  return new Map(INGREDIENTS.map((ing) => [ing.key, ing.id]));
}

/**
 * Simpan state mentah SEBELUM perubahan ke `backup/resep-<ISO timestamp>.json`.
 * Berkas ini berisi data produksi — `backup/` di-.gitignore, jangan di-commit.
 *
 * Ditulis ke `<file>.tmp` lalu `rename` (atomik): `--apply` tidak boleh
 * meninggalkan backup setengah jadi yang terlihat sah. Mode 0600 karena isinya
 * data produksi.
 */
function writeBackup({ state, projectId, backupDir }) {
  const dir = backupDir ?? DEFAULT_BACKUP_DIR;
  mkdirSync(dir, { recursive: true });
  const createdAt = new Date().toISOString();
  const file = join(dir, `resep-${createdAt}.json`);
  const tmpFile = `${file}.tmp`;
  writeFileSync(
    tmpFile,
    `${JSON.stringify(
      {
        createdAt,
        projectId,
        existingIngredients: state.existingIngredients,
        menus: state.menus,
        salesCount: state.salesCount,
      },
      null,
      2
    )}\n`,
    { encoding: 'utf8', mode: 0o600 }
  );
  renameSync(tmpFile, file);
  return file;
}

/**
 * `--apply`: backup → PATCH satu per satu → baca ulang → rencana harus kosong.
 * Gagal di tengah = berhenti tanpa retry; state yang sudah sebagian ditulis
 * bisa dipulihkan dengan `--restore <berkas backup>`.
 */
export async function runApply(options = {}) {
  const projectId = options.projectId ?? DEFAULT_PROJECT_ID;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const token = await getAccessToken(options);
  const state = await readState(token, options);
  const plan = planFor(state);

  // Nama bahan yang sudah ada dengan ID lain = duplikat buatan UI. Menulis
  // sekarang akan membuat baris kedua bernama sama (rekon terbelah), jadi
  // berhenti SEBELUM backup & PATCH: tidak ada yang perlu dipulihkan.
  if (plan.ingredients.conflict.length > 0) {
    process.stderr.write(
      `DITOLAK: ${plan.ingredients.conflict.length} bahan sudah ada dengan nama sama ` +
        'tetapi ID berbeda.\n'
    );
    for (const entry of plan.ingredients.conflict) {
      process.stderr.write(
        `  - ${entry.name} [${entry.id}] bentrok dengan katalog ` +
          `${entry.catalogName} [${entry.catalogId}]\n`
      );
    }
    process.stderr.write(
      'Nonaktifkan atau ganti nama bahan duplikat itu di aplikasi (Kelola Bahan Baku), ' +
        'lalu jalankan ulang. Tidak ada backup dan tidak ada tulisan.\n'
    );
    return 1;
  }

  const patches = buildPatches(plan, catalogIndex());

  if (patches.length === 0) {
    process.stdout.write(
      'Tidak ada perubahan: produksi sudah sesuai katalog & aturan resep (0 tulisan).\n'
    );
    return 0;
  }

  // Backup WAJIB selesai sebelum PATCH pertama: bila ada yang gagal di tengah,
  // `--restore` masih punya keadaan awal.
  const backupFile = writeBackup({ state, projectId, backupDir: options.backupDir });
  process.stdout.write(`Backup state sebelum perubahan: ${backupFile}\n`);
  process.stdout.write(`${formatApplySummary(plan)}\n`);
  process.stdout.write(`Menulis ${patches.length} perubahan (PATCH + updateMask sempit)...\n`);

  for (const patch of patches) {
    process.stdout.write(`  PATCH ${patch.path} [${patch.updateMask.join(', ')}]\n`);
    try {
      await sendPatch({ token, projectId, patch, fetchImpl });
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    }
  }

  const after = await readState(token, options);
  const remaining = planFor(after);
  const remainingCount = planChangeCount(remaining);
  if (remainingCount > 0) {
    process.stderr.write(
      `Verifikasi GAGAL: ${remainingCount} perubahan masih tersisa setelah menulis.\n` +
        'Kemungkinan field yang ditulis tidak dibaca aplikasi, atau produksi berubah ' +
        'saat skrip berjalan.\n'
    );
    process.stderr.write('Sisa rencana (seharusnya sudah tertulis):\n');
    process.stderr.write(
      formatDryRun({
        plan: remaining,
        existingIngredients: after.existingIngredients,
        menus: after.menus,
        // Ini pesan kegagalan setelah --apply: baris "jalankan dengan --apply" menyesatkan.
        closingLine: false,
      })
    );
    process.stderr.write(`Backup: ${backupFile}\n`);
    return 1;
  }

  process.stdout.write(
    `Verifikasi OK: ${patches.length} perubahan tertulis, rencana ulang kosong (0 perubahan).\n`
  );
  return 0;
}

/** Resep terurut & tersaring, pembanding yang tidak peduli urutan. */
function normalizeRecipe(items) {
  return (Array.isArray(items) ? items : [])
    .map((item) => ({ ingredientId: asString(item?.ingredientId), qty: asInt(item?.qty, 0) }))
    .filter((item) => item.ingredientId.length > 0 && item.qty > 0)
    .sort((a, b) => {
      if (a.ingredientId !== b.ingredientId) return a.ingredientId < b.ingredientId ? -1 : 1;
      return a.qty - b.qty;
    });
}

function sameRecipe(a, b) {
  const left = normalizeRecipe(a);
  const right = normalizeRecipe(b);
  return (
    left.length === right.length &&
    left.every(
      (item, index) => item.ingredientId === right[index].ingredientId && item.qty === right[index].qty
    )
  );
}

function backupFieldError(source, where, field, expected) {
  return new Error(
    `Berkas backup ${source} tidak valid: field "${field}" pada ${where} harus ${expected}. ` +
      'Berkas mungkin terpotong atau diedit tangan; perbaiki dulu sebelum --restore.'
  );
}

/** Satu bahan di berkas backup: hanya `name` yang dipulihkan, tetapi tipenya wajib benar. */
function assertBackupIngredient(recorded, source) {
  const where = `bahan ${asString(recorded?.id, '(tanpa id)')}`;
  if (typeof recorded?.name !== 'string') {
    throw backupFieldError(source, where, 'name', 'string');
  }
}

/**
 * Satu menu di berkas backup. Tanpa guard ini, backup yang diedit tangan bisa
 * menulis `salePrice: "15000"` sebagai stringValue — aplikasi membacanya
 * sebagai string dan hitungannya rusak.
 */
function assertBackupMenu(recorded, source) {
  const where = `menu ${asString(recorded?.id, '(tanpa id)')}`;
  if (typeof recorded?.name !== 'string') {
    throw backupFieldError(source, where, 'name', 'string');
  }
  if (typeof recorded.isActive !== 'boolean') {
    throw backupFieldError(source, where, 'isActive', 'boolean');
  }
  if (!Number.isSafeInteger(recorded.salePrice)) {
    throw backupFieldError(source, where, 'salePrice', 'integer rupiah');
  }
  if (recorded.recipe === undefined) return;
  if (!Array.isArray(recorded.recipe)) {
    throw backupFieldError(source, where, 'recipe', 'array');
  }
  for (const item of recorded.recipe) {
    if (
      item === null ||
      typeof item !== 'object' ||
      typeof item.ingredientId !== 'string' ||
      item.ingredientId.length === 0 ||
      !Number.isSafeInteger(item.qty) ||
      item.qty <= 0
    ) {
      throw backupFieldError(
        source,
        where,
        'recipe',
        'array berisi { ingredientId: string, qty: integer > 0 }'
      );
    }
  }
}

/**
 * Patch untuk `--restore`: kembalikan `recipe`, `name`, `isActive`, dan
 * `salePrice` tiap dokumen yang tercatat di backup dan berbeda dari state
 * sekarang. Dokumen yang sudah tidak ada dilewati — skrip ini tidak pernah
 * menghapus dokumen.
 *
 * `source` hanya dipakai di pesan galat (nama berkas backup) supaya operator
 * tahu berkas mana yang harus diperbaiki.
 */
export function buildRestorePatches(backup, state, source = '<berkas backup>') {
  const patches = [];

  const currentIngredients = new Map((state.existingIngredients ?? []).map((ing) => [ing.id, ing]));
  for (const recorded of backup.existingIngredients ?? []) {
    assertBackupIngredient(recorded, source);
    const current = currentIngredients.get(recorded.id);
    if (!current || current.name === recorded.name) continue;
    patches.push({
      path: `ingredients/${recorded.id}`,
      updateMask: ['name'],
      fields: { name: toFirestoreValue(recorded.name) },
    });
  }

  const currentMenus = new Map((state.menus ?? []).map((menu) => [menu.id, menu]));
  for (const recorded of backup.menus ?? []) {
    assertBackupMenu(recorded, source);
    const current = currentMenus.get(recorded.id);
    if (!current) continue;
    const updateMask = [];
    const fields = {};
    if (current.name !== recorded.name) {
      updateMask.push('name');
      fields.name = toFirestoreValue(recorded.name);
    }
    if (current.isActive !== recorded.isActive) {
      updateMask.push('isActive');
      fields.isActive = toFirestoreValue(recorded.isActive);
    }
    if (current.salePrice !== recorded.salePrice) {
      updateMask.push('salePrice');
      fields.salePrice = toFirestoreValue(recorded.salePrice);
    }
    if (!sameRecipe(current.recipe, recorded.recipe)) {
      updateMask.push('recipe');
      fields.recipe = toFirestoreValue(recorded.recipe ?? []);
    }
    if (updateMask.length > 0) {
      patches.push({ path: `menu_items/${recorded.id}`, updateMask, fields });
    }
  }

  return patches;
}

/**
 * Dokumen yang tidak bisa dipulihkan otomatis: skrip ini tidak pernah
 * menghapus dokumen, jadi bahan/menu yang baru dibuat `--apply` tetap ada.
 */
function unrestorableDocs(backup, state) {
  const recordedIngredients = new Set((backup.existingIngredients ?? []).map((ing) => ing.id));
  const recordedMenus = new Set((backup.menus ?? []).map((menu) => menu.id));
  const currentIngredientIds = new Set((state.existingIngredients ?? []).map((ing) => ing.id));
  const currentMenuIds = new Set((state.menus ?? []).map((menu) => menu.id));
  const lines = [];

  for (const ing of backup.existingIngredients ?? []) {
    if (!currentIngredientIds.has(ing.id)) {
      lines.push(`bahan hilang dari produksi, tidak bisa dipulihkan: ${ing.name} [${ing.id}]`);
    }
  }
  for (const menu of backup.menus ?? []) {
    if (!currentMenuIds.has(menu.id)) {
      lines.push(`menu hilang dari produksi, tidak bisa dipulihkan: ${menu.name} [${menu.id}]`);
    }
  }
  for (const ing of state.existingIngredients ?? []) {
    if (!recordedIngredients.has(ing.id)) {
      lines.push(`bahan baru, tidak dihapus (tidak ada di backup): ${ing.name} [${ing.id}]`);
    }
  }
  for (const menu of state.menus ?? []) {
    if (!recordedMenus.has(menu.id)) {
      lines.push(`menu baru, tidak dihapus (tidak ada di backup): ${menu.name} [${menu.id}]`);
    }
  }
  return lines;
}

/** `--restore <file>`: tulis balik field dari backup, lalu verifikasi baca ulang. */
export async function runRestore(file, options = {}) {
  let backup;
  try {
    backup = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    process.stderr.write(
      `Tidak bisa membaca berkas backup ${file}: ` +
        `${error instanceof Error ? error.message : String(error)}\n`
    );
    return 1;
  }
  if (!Array.isArray(backup?.existingIngredients) || !Array.isArray(backup?.menus)) {
    process.stderr.write(
      `${file} bukan berkas backup hasil --apply (existingIngredients/menus tidak ada).\n`
    );
    return 1;
  }

  const projectId = options.projectId ?? DEFAULT_PROJECT_ID;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const token = await getAccessToken(options);
  const state = await readState(token, options);

  for (const line of unrestorableDocs(backup, state)) {
    process.stderr.write(`PERINGATAN: ${line}\n`);
  }

  let patches;
  try {
    patches = buildRestorePatches(backup, state, file);
  } catch (error) {
    // Backup rusak: berhenti sebelum satu pun PATCH dikirim.
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  if (patches.length === 0) {
    process.stdout.write('Tidak ada yang perlu dipulihkan: state sudah sama dengan backup (0 tulisan).\n');
    return 0;
  }

  process.stdout.write(`Memulihkan ${patches.length} dokumen dari ${file}...\n`);
  for (const patch of patches) {
    process.stdout.write(`  PATCH ${patch.path} [${patch.updateMask.join(', ')}]\n`);
    try {
      await sendPatch({ token, projectId, patch, fetchImpl });
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    }
  }

  const after = await readState(token, options);
  const remaining = buildRestorePatches(backup, after, file);
  if (remaining.length > 0) {
    process.stderr.write(
      `Verifikasi restore GAGAL: ${remaining.length} dokumen masih berbeda dari backup:\n` +
        `${remaining.map((patch) => `  ${patch.path} [${patch.updateMask.join(', ')}]`).join('\n')}\n`
    );
    return 1;
  }

  process.stdout.write(
    `Verifikasi restore OK: ${patches.length} dokumen kembali seperti kondisi backup.\n`
  );
  return 0;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const USAGE = `Pakai: node scripts/seed-resep-firestore.mjs [opsi]

  (tanpa opsi)      dry-run: cetak rencana, tidak menulis apa pun
  --apply           backup state, tulis rencana (PATCH), lalu verifikasi
  --restore <file>  pulihkan recipe/name/isActive/salePrice dari berkas backup
  -h, --help        tampilkan bantuan

Semua tulisan memakai PATCH + updateMask sempit: hanya field yang berubah.
Skrip ini tidak pernah menghapus dokumen dan tidak melakukan retry otomatis.
`;

/** Kesalahan pemakaian CLI: pesan + usage, keluar kode 1. */
class UsageError extends Error {}

function parseArgs(argv) {
  const options = { apply: false, restore: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case '--apply':
        options.apply = true;
        break;
      case '--restore': {
        const file = argv[i + 1];
        if (!file || file.startsWith('--')) {
          throw new UsageError('--restore butuh path berkas backup');
        }
        options.restore = file;
        i += 1;
        break;
      }
      case '--help':
      case '-h':
        options.help = true;
        break;
      default:
        throw new UsageError(`Argumen tidak dikenal: ${arg}`);
    }
  }
  if (options.apply && options.restore) {
    throw new UsageError('--apply dan --restore tidak bisa dipakai bersamaan');
  }
  return options;
}

export async function main(argv = process.argv.slice(2), options = {}) {
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`${error.message}\n\n${USAGE}`);
      return 1;
    }
    throw error;
  }

  if (parsed.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (parsed.restore) return runRestore(parsed.restore, options);
  if (parsed.apply) return runApply(options);

  const token = await getAccessToken(options);
  const state = await readState(token, options);
  const plan = buildPlan({
    existingIngredients: state.existingIngredients,
    menus: state.menus,
    salesCount: state.salesCount,
  });

  process.stdout.write(
    formatDryRun({
      plan,
      existingIngredients: state.existingIngredients,
      menus: state.menus,
    })
  );
  return 0;
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      process.stderr.write(`GAGAL: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    }
  );
}
