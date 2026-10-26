// scripts/export-firestore.mjs
// Ekspor seluruh koleksi Firestore ke satu file JSON.
// Pakai: node scripts/export-firestore.mjs <serviceAccount.json> <output.json>
import { readFileSync, writeFileSync } from 'node:fs';
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const [, , keyPath, outPath] = process.argv;
if (!keyPath || !outPath) {
  console.error('Pakai: node scripts/export-firestore.mjs <sa.json> <out.json>');
  process.exit(1);
}

const serviceAccount = JSON.parse(readFileSync(keyPath, 'utf8'));
initializeApp({
  credential: cert(serviceAccount),
  projectId: process.env.FIREBASE_PROJECT_ID ?? 'enot-warung',
});
const db = getFirestore();

const COLLECTIONS = [
  'users',
  'categories',
  'menu_items',
  'daily_books',
  'transactions',
  'transaction_items',
  'cash_movements',
  'audit_logs',
  'store_settings',
  'system_meta',
  // 'sessions' sengaja TIDAK diekspor: data sementara, tidak perlu dipulihkan.
];

const payload = {
  exportedAt: new Date().toISOString(),
  projectId: process.env.FIREBASE_PROJECT_ID ?? 'enot-warung',
  collections: {},
};

for (const name of COLLECTIONS) {
  const snap = await db.collection(name).get();
  payload.collections[name] = snap.docs.map((d) => ({
    id: d.id,
    data: d.data(),
  }));
  console.log(`  ${name}: ${snap.size}`);
}

writeFileSync(outPath, JSON.stringify(payload, null, 1));
console.log(`Tersimpan: ${outPath}`);
