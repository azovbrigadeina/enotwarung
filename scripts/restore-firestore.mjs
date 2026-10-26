// scripts/restore-firestore.mjs
// Pulihkan Firestore dari file JSON hasil export-firestore.mjs.
// Pakai: node scripts/restore-firestore.mjs <sa.json> <backup.json> [--wipe]
// --wipe: hapus dulu isi koleksi sebelum memulihkan (hati-hati!).
import { readFileSync } from 'node:fs';
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const [, , keyPath, backupPath, flag] = process.argv;
if (!keyPath || !backupPath) {
  console.error(
    'Pakai: node scripts/restore-firestore.mjs <sa.json> <backup.json> [--wipe]'
  );
  process.exit(1);
}
const WIPE = flag === '--wipe';

const serviceAccount = JSON.parse(readFileSync(keyPath, 'utf8'));
initializeApp({
  credential: cert(serviceAccount),
  projectId: process.env.FIREBASE_PROJECT_ID ?? 'enot-warung',
});
const db = getFirestore();

const backup = JSON.parse(readFileSync(backupPath, 'utf8'));
console.log(`Backup dari ${backup.exportedAt} (project ${backup.projectId})`);
if (WIPE) {
  console.log('⚠️  Mode --wipe: koleksi akan DIKOSONGKAN dulu!');
} else {
  console.log('Mode merge: dokumen dengan ID sama akan DITIMPA, lainnya tetap.');
}
process.stdout.write('Lanjut? Ketik YA: ');
const answer = await new Promise((r) => process.stdin.once('data', (d) => r(String(d).trim())));
if (answer !== 'YA') {
  console.log('Dibatalkan.');
  process.exit(0);
}

for (const [name, docs] of Object.entries(backup.collections)) {
  if (name === 'sessions') continue; // data sementara, tidak dipulihkan
  if (WIPE) {
    while (true) {
      const snap = await db.collection(name).limit(400).get();
      if (snap.empty) break;
      const b = db.batch();
      snap.docs.forEach((d) => b.delete(d.ref));
      await b.commit();
    }
  }
  let written = 0;
  for (let i = 0; i < docs.length; i += 400) {
    const chunk = docs.slice(i, i + 400);
    const b = db.batch();
    for (const doc of chunk) {
      // Firestore tidak menerima undefined; set undefined fields menjadi null
      const clean = JSON.parse(JSON.stringify(doc.data));
      b.set(db.collection(name).doc(doc.id), clean);
    }
    await b.commit();
    written += chunk.length;
  }
  console.log(`✅ ${name}: ${written} dokumen dipulihkan`);
}
console.log('\nSelesai. Restart aplikasi / login ulang untuk melihat data.');
