// scripts/seed-resep-firestore.mjs
//
// Isi stok bahan baku (21) + resep menu ke Firestore produksi lewat REST v1.
// Katalog & aturan resep ada di scripts/recipe-plan.mjs; skrip ini hanya
// membaca keadaan produksi, menghitung diff, lalu (mode dry-run) mencetaknya.
//
// Pemakaian:
//   node scripts/seed-resep-firestore.mjs            # dry-run (default)
//
// Mode dry-run TIDAK PERNAH menulis ke Firestore: semua panggilan ke
// firestore.googleapis.com di berkas ini adalah GET (lihat fetchCollection).
// Penulisan (PATCH) baru ada di Task 4 (`--apply`).
//
// Autentikasi: Application Default Credentials
// (~/.config/gcloud/application_default_credentials.json, type
// `authorized_user`) → tukar refresh_token jadi access token. Token hanya
// hidup di memori proses ini; tidak pernah ditulis ke disk atau dicetak.

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { INGREDIENTS, buildPlan } from './recipe-plan.mjs';

const DEFAULT_PROJECT_ID = 'enot-warung';
const FIRESTORE_PAGE_SIZE = 300;
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const ADC_PATH = join(homedir(), '.config', 'gcloud', 'application_default_credentials.json');

/** Koleksi yang dibaca (read-only) untuk menghitung rencana. */
const COLLECTIONS = ['ingredients', 'menu_items', 'transaction_items'];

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
 */
async function fetchCollection({ token, collection, projectId, fetchImpl }) {
  const documents = [];
  let pageToken;
  do {
    const url = new URL(
      `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}` +
        `/databases/(default)/documents/${encodeURIComponent(collection)}`
    );
    url.searchParams.set('pageSize', String(FIRESTORE_PAGE_SIZE));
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
    docs[collection] = await fetchCollection({ token, collection, projectId, fetchImpl });
  }

  const existingIngredients = docs.ingredients.map(({ id, data }) => ({
    id,
    name: asString(data.name),
    unit: asString(data.unit),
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
 */
export function formatDryRun({ plan, existingIngredients = [], menus = [] }) {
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

  lines.push('');
  lines.push('Dry-run: 0 tulisan. Jalankan dengan --apply untuk menulis.');
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const USAGE = `Pakai: node scripts/seed-resep-firestore.mjs [opsi]

  (tanpa opsi)   dry-run: cetak rencana, tidak menulis apa pun
  -h, --help     tampilkan bantuan

Mode --apply belum ada di tahap ini (menulis = Task 4).
`;

/** Kesalahan pemakaian CLI: pesan + usage, keluar kode 1. */
class UsageError extends Error {}

function parseArgs(argv) {
  const options = { apply: false, help: false };
  for (const arg of argv) {
    switch (arg) {
      case '--apply':
        options.apply = true;
        break;
      case '--help':
      case '-h':
        options.help = true;
        break;
      default:
        throw new UsageError(`Argumen tidak dikenal: ${arg}`);
    }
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
  if (parsed.apply) {
    process.stderr.write(
      'Mode --apply belum diimplementasikan di tahap ini. ' +
        'Jalankan tanpa argumen untuk dry-run.\n'
    );
    return 1;
  }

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
