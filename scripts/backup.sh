#!/usr/bin/env bash
# Backup Firestore + source code Warung Mak Enot ke folder lokal.
# Pakai: ./scripts/backup.sh
# Kredensial: /tmp/opencode/sa.json
# (cara membuatnya: docs/DOKUMENTASI.md §9)
set -euo pipefail

DEST="${BACKUP_DIR:-$HOME/Documents/Backup-Enot}"
KEY="${SA_KEY:-/tmp/opencode/sa.json}"
STAMP=$(date +%Y%m%d-%H%M%S)
OUT="$DEST/backup-$STAMP"
mkdir -p "$OUT"

echo "==> 1/3 Backup source code (tanpa node_modules/build)"
tar --exclude=node_modules --exclude=.next --exclude=out \
    --exclude=.git --exclude=.firebase --exclude='*.tsbuildinfo' \
    -czf "$OUT/source.tar.gz" \
    -C "$(dirname "$(cd "$(dirname "$0")/.." && pwd)")" \
    "$(basename "$(cd "$(dirname "$0")/.." && pwd)")"

echo "==> 2/3 Backup Firestore (semua koleksi, JSON)"
node "$(dirname "$0")/export-firestore.mjs" "$KEY" "$OUT/firestore.json"

echo "==> 3/3 Rapikan hak akses (secrets di dalam)"
chmod 700 "$DEST"
chmod 600 "$OUT"/*

echo ""
echo "✅ Backup selesai: $OUT"
ls -lh "$OUT"
