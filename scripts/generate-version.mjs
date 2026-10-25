// Tulis timestamp build ke src/app/version.ts (dipakai untuk indikator di UI)
import { writeFileSync } from 'node:fs';
const stamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 12);
const v = `v${stamp.slice(0, 4)}.${stamp.slice(4, 6)}.${stamp.slice(6, 8)}.${stamp.slice(8, 12)}`;
writeFileSync(
  'src/app/version.ts',
  `// AUTO-GENERATED saat build. Jangan edit manual.\nexport const APP_VERSION = '${v}';\n`
);
console.log('APP_VERSION =', v);
