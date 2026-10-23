// scripts/seed-firestore.mjs
// Seed user + katalog Warung Mak Enot ke Firestore project enot-warung.
// Jalankan: node scripts/seed-firestore.mjs
import { readFileSync } from 'node:fs';
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const keyPath = process.env.GOOGLE_APPLICATION_CREDENTIALS ?? '/tmp/opencode/render-sa-key.json';
const serviceAccount = JSON.parse(readFileSync(keyPath, 'utf8'));
initializeApp({ credential: cert(serviceAccount), projectId: 'enot-warung' });
const db = getFirestore();

const pinHash = async (pin, userId) => {
  const { createHash } = await import('node:crypto');
  return createHash('sha256').update(`${userId}:${pin}`).digest('hex');
};

const CATEGORIES = [
  { id: 'cat-soto', name: 'Soto & Makanan', sortOrder: 1, isActive: true },
  { id: 'cat-minuman', name: 'Minuman', sortOrder: 2, isActive: true },
  { id: 'cat-lauk', name: 'Lauk & Tambahan', sortOrder: 3, isActive: true },
];

const ICONS = {
  'Soto Ayam Kampung': ['🍲', 'Soto Ayam Kampung'],
  'Soto Daging Sapi': ['🥣', 'Soto Daging Sapi'],
  'Nasi Putih': ['🍚', 'Nasi Putih Pulen'],
  'Es Teh Manis': ['🧊', 'Es Teh Manis Segar'],
  'Es Jeruk Peras': ['🍊', 'Es Jeruk Peras Asli'],
  'Kopi Hitam Panas': ['☕', 'Kopi Hitam Tubruk'],
  'Sate Telur Puyuh': ['🍢', 'Sate Telur Puyuh Bacem'],
  'Tempe / Mendoan': ['🍘', 'Tempe Mendoan Hangat'],
  'Kerupuk Kaleng': ['🥠', 'Kerupuk Kaleng Renyah'],
};

const svgUri = (emoji, label) => {
  const preset = {
    '🍲': ['#FEF3C7', '#FDE68A', '#D97706'],
    '🥣': ['#FFEDD5', '#FDBA74', '#EA580C'],
    '🍚': ['#F1F5F9', '#E2E8F0', '#475569'],
    '🧊': ['#FEF9C3', '#FDE047', '#CA8A04'],
    '🍊': ['#FFEDD5', '#FED7AA', '#EA580C'],
    '☕': ['#E7E5E4', '#D6D3D1', '#57534E'],
    '🍢': ['#FCE7F3', '#FBCFE8', '#BE185D'],
    '🍘': ['#ECFCCB', '#D9F99D', '#4D7C0F'],
    '🥠': ['#E0F2FE', '#BAE6FD', '#0284C7'],
  }[emoji];
  const [start, end, acc] = preset ?? ['#FEF3C7', '#FDE68A', '#D97706'];
  const safe = label.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300" width="400" height="300"><defs><linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="${start}"/><stop offset="100%" stop-color="${end}"/></linearGradient></defs><rect width="400" height="300" rx="16" fill="url(#g)"/><circle cx="330" cy="60" r="85" fill="${acc}" opacity="0.14"/><circle cx="70" cy="240" r="95" fill="${acc}" opacity="0.12"/><circle cx="200" cy="135" r="76" fill="#FFFFFF" opacity="0.88"/><text x="200" y="158" font-size="76" text-anchor="middle">${emoji}</text><rect x="40" y="232" width="320" height="38" rx="19" fill="#0F172A" opacity="0.72"/><text x="200" y="256" font-family="Plus Jakarta Sans, Inter, sans-serif" font-size="16" font-weight="700" fill="#FFFFFF" text-anchor="middle">${safe}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
};

const MENU = [
  { id: 'menu-soto-ayam', categoryId: 'cat-soto', name: 'Soto Ayam Kampung', salePrice: 15000, sortOrder: 1 },
  { id: 'menu-soto-sapi', categoryId: 'cat-soto', name: 'Soto Daging Sapi', salePrice: 20000, sortOrder: 2 },
  { id: 'menu-nasi', categoryId: 'cat-soto', name: 'Nasi Putih', salePrice: 4000, sortOrder: 3 },
  { id: 'menu-es-teh', categoryId: 'cat-minuman', name: 'Es Teh Manis', salePrice: 4000, sortOrder: 4 },
  { id: 'menu-es-jeruk', categoryId: 'cat-minuman', name: 'Es Jeruk Peras', salePrice: 6000, sortOrder: 5 },
  { id: 'menu-kopi', categoryId: 'cat-minuman', name: 'Kopi Hitam Panas', salePrice: 5000, sortOrder: 6 },
  { id: 'menu-sate', categoryId: 'cat-lauk', name: 'Sate Telur Puyuh', salePrice: 4000, sortOrder: 7 },
  { id: 'menu-tempe', categoryId: 'cat-lauk', name: 'Tempe / Mendoan', salePrice: 2000, sortOrder: 8 },
  { id: 'menu-kerupuk', categoryId: 'cat-lauk', name: 'Kerupuk Kaleng', salePrice: 2000, sortOrder: 9 },
];

const SETTINGS = {
  storeName: 'Warung Mak Enot',
  qrisMerchantName: 'WARUNG MAK ENOT',
  qrisNmid: '',
  qrisImageUrl: null,
  updatedAtMs: null,
  updatedByUserId: null,
};

async function main() {
  const usersCol = db.collection('users');
  const existing = await usersCol.get();
  if (!existing.empty) {
    console.log('users sudah ada, skip seed user.');
  } else {
    await usersCol.doc('u-owner-1').set({
      id: 'u-owner-1',
      name: 'Mak Enot (Owner)',
      role: 'owner',
      email: 'owner@warungmakenot.id',
      pinHash: await pinHash('9999', 'u-owner-1'),
      isActive: true,
      createdAtMs: Date.now(),
    });
    await usersCol.doc('u-cashier-1').set({
      id: 'u-cashier-1',
      name: 'Kasir Warung Mak Enot',
      role: 'cashier',
      email: null,
      pinHash: await pinHash('1234', 'u-cashier-1'),
      isActive: true,
      createdAtMs: Date.now(),
    });
    console.log('✅ 2 user di-seed (Owner PIN 9999, Kasir PIN 1234)');
  }

  for (const cat of CATEGORIES) {
    await db.collection('categories').doc(cat.id).set(cat);
  }
  console.log(`✅ ${CATEGORIES.length} kategori di-seed`);

  for (const m of MENU) {
    const [emoji, label] = ICONS[m.name];
    await db.collection('menu_items').doc(m.id).set({
      ...m,
      imageUrl: svgUri(emoji, label),
      isActive: true,
    });
  }
  console.log(`✅ ${MENU.length} menu di-seed`);

  await db.collection('store_settings').doc('default').set(SETTINGS);
  console.log('✅ store_settings di-seed');
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
