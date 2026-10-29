// src/lib/ledger-state.ts
// Pembantu state UI yang murni (tanpa Firestore) supaya bisa diuji unit.
// Dipakai agar aksi kasir tidak perlu memuat ulang seluruh riwayat transaksi.

/**
 * Sisipkan data baru di depan daftar (riwayat terbaru di atas) atau ganti
 * di tempat bila `id` sudah ada. Tidak mengubah daftar asli.
 */
export function upsertById<T extends { id: string }>(list: T[], item: T): T[] {
  const index = list.findIndex((row) => row.id === item.id);
  if (index === -1) return [item, ...list];
  const next = list.slice();
  next[index] = item;
  return next;
}

/**
 * Sidik jari status semua buku harian: `id:status` terurut.
 * Perubahan total belanja/beban TIDAK mengubah sidik jari ini — itu yang
 * membuat listener realtime tidak perlu memuat ulang data tiap checkout.
 */
export function bookStatusSignature(
  books: Array<{ id: string; status: string }>
): string {
  return books
    .map((book) => `${book.id}:${book.status}`)
    .sort()
    .join('|');
}

/** True bila status/daftar shift berubah sehingga layar perlu dimuat ulang. */
export function booksNeedRefetch(prev: string, next: string): boolean {
  return prev !== next;
}
