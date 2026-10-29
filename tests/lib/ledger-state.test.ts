// Tes pembantu state UI: sisip/perbarui transaksi & kas tanpa memuat ulang
// seluruh riwayat dari Firestore, plus gerbang refetch listener buku harian.
import { describe, expect, it } from 'vitest';
import {
  bookStatusSignature,
  booksNeedRefetch,
  upsertById,
} from '../../src/lib/ledger-state';

type Row = { id: string; status: string; amount: number };

describe('upsertById', () => {
  it('menaruh data baru di depan (riwayat terbaru di atas)', () => {
    const list: Row[] = [{ id: 'a', status: 'paid', amount: 1 }];

    const result = upsertById(list, { id: 'b', status: 'paid', amount: 2 });

    expect(result.map((r) => r.id)).toEqual(['b', 'a']);
  });

  it('mengganti di tempat saat id sudah ada (tanpa duplikat)', () => {
    const list: Row[] = [
      { id: 'b', status: 'paid', amount: 2 },
      { id: 'a', status: 'paid', amount: 1 },
    ];

    const result = upsertById(list, { id: 'a', status: 'cancelled', amount: 1 });

    expect(result.map((r) => r.id)).toEqual(['b', 'a']);
    expect(result[1].status).toBe('cancelled');
  });

  it('tidak mengubah daftar asli', () => {
    const list: Row[] = [{ id: 'a', status: 'paid', amount: 1 }];

    upsertById(list, { id: 'b', status: 'paid', amount: 2 });

    expect(list).toHaveLength(1);
  });
});

describe('booksNeedRefetch', () => {
  const open = { id: 'book-1', status: 'open' };
  const pending = { id: 'book-1', status: 'menunggu_konfirmasi' };

  it('tidak refetch saat hanya angka rekap yang berubah', () => {
    const prev = bookStatusSignature([open]);
    const next = bookStatusSignature([{ ...open }]);

    expect(booksNeedRefetch(prev, next)).toBe(false);
  });

  it('refetch saat status shift berubah (kasir harus ikut terkunci)', () => {
    const prev = bookStatusSignature([open]);
    const next = bookStatusSignature([pending]);

    expect(booksNeedRefetch(prev, next)).toBe(true);
  });

  it('refetch saat shift baru muncul', () => {
    const prev = bookStatusSignature([open]);
    const next = bookStatusSignature([open, { id: 'book-2', status: 'open' }]);

    expect(booksNeedRefetch(prev, next)).toBe(true);
  });

  it('signature tidak bergantung pada urutan dokumen', () => {
    const a = { id: 'book-1', status: 'open' };
    const b = { id: 'book-2', status: 'closed' };

    expect(bookStatusSignature([a, b])).toBe(bookStatusSignature([b, a]));
  });
});
