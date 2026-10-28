// Tes katalog bahan & aturan resep menu (scripts/recipe-plan.mjs).
import { describe, expect, it } from 'vitest';
import { INGREDIENTS, recipeFor } from '../../scripts/recipe-plan.mjs';

const keys = (name: string) => recipeFor(name).items.map((i) => `${i.key}x${i.qty}`);

describe('INGREDIENTS', () => {
  it('berisi 21 bahan dengan satuan yang diizinkan', () => {
    expect(INGREDIENTS).toHaveLength(21);
    for (const ing of INGREDIENTS) {
      expect(['potong', 'gram', 'ml', 'pcs', 'bungkus']).toContain(ing.unit);
      expect(ing.id.length).toBeGreaterThan(0);
    }
  });

  // Satu-satunya penjaga data yang benar-benar dikirim ke produksi
  // (`--apply` 2026-10-28): nama, satuan, urutan, dan 7 ID legacy.
  it('memaku katalog 21 bahan persis seperti yang dikirim ke produksi', () => {
    expect(INGREDIENTS.map((ing) => ing.name)).toEqual([
      'Ayam',
      'Bebek',
      'Telur Mentah',
      'Cup Kopi',
      'Lele',
      'Nila',
      'Ayam Sop',
      'Ayam Kampung',
      'Daging',
      'Cup Es',
      'Lontong',
      'Kopi + Gula',
      'Gula Putih',
      'Kopi Non Gula',
      'Telur Rebus',
      'Telur Bebek',
      'Indomie Goreng',
      'Indomie Rendang',
      'Indomie Soto',
      'Indomie Kari Ayam',
      'Aqua 600 ml',
    ]);
    expect(INGREDIENTS.map((ing) => ing.unit)).toEqual([
      'potong',
      'potong',
      'pcs',
      'pcs',
      'potong',
      'potong',
      'potong',
      'potong',
      'potong',
      'pcs',
      'pcs',
      'gram',
      'gram',
      'gram',
      'pcs',
      'pcs',
      'bungkus',
      'bungkus',
      'bungkus',
      'bungkus',
      'pcs',
    ]);
    expect(INGREDIENTS.map((ing) => ing.sortOrder)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21,
    ]);
    expect(INGREDIENTS.slice(0, 7).map((ing) => ing.id)).toEqual([
      '7431f438-ad85-4c13-83bd-184013495581',
      '5acea753-0e85-408f-8a7a-626a38f9dc96',
      '6cc09838-2f5c-4b94-83e4-01cdb2a00395',
      '91eda347-d9f7-4e1b-8966-58fb696df572',
      'a8b0848e-66a1-46b4-b375-789553a03fa9',
      'ad4f2648-62e8-48fb-8d25-e26d9a60b02e',
      'c1aab3ee-d3a0-4261-ac38-5c0ce2bfcc13',
    ]);
  });

  it('memakai ulang ID bahan lama, bukan membuat duplikat', () => {
    const byKey = Object.fromEntries(INGREDIENTS.map((i) => [i.key, i.id]));
    expect(byKey.ayam).toBe('7431f438-ad85-4c13-83bd-184013495581');
    expect(byKey.bebek).toBe('5acea753-0e85-408f-8a7a-626a38f9dc96');
    expect(byKey.telur).toBe('6cc09838-2f5c-4b94-83e4-01cdb2a00395');
    expect(byKey.cupKopi).toBe('91eda347-d9f7-4e1b-8966-58fb696df572');
    expect(byKey.lele).toBe('a8b0848e-66a1-46b4-b375-789553a03fa9');
    expect(byKey.nila).toBe('ad4f2648-62e8-48fb-8d25-e26d9a60b02e');
    expect(byKey.ayamSop).toBe('c1aab3ee-d3a0-4261-ac38-5c0ce2bfcc13');
    expect(byKey.ayamKampung).toBe('ing-ayam-kampung');
  });
});

describe('recipeFor — protein', () => {
  it('pecel memakai protein sesuai nama', () => {
    expect(keys('Pecel Ayam Nasi Putih')).toEqual(['ayamx1']);
    expect(keys('Pecel Ayam Kampung Nasi Uduk')).toEqual(['ayamKampungx1']);
    expect(keys('Pecel Bebek Tanpa Nasi')).toEqual(['bebekx1']);
    expect(keys('Pecel Lele Nasi Putih')).toEqual(['lelex1']);
    expect(keys('Pecel nila nasi uduk')).toEqual(['nilax1']);
  });

  it('soto ayam memakai Ayam Sop (keputusan owner)', () => {
    expect(keys('Soto ayam + nasi')).toEqual(['ayamSopx1']);
    expect(keys('Sop Ayam Tanpa Nasi')).toEqual(['ayamSopx1']);
    expect(keys('Sop Daging + Nasi Putih')).toEqual(['dagingx1']);
  });

  it('nasi goreng ayam memakai ayam biasa', () => {
    expect(keys('Nasi Goreng Ayam')).toEqual(['ayamx1']);
    expect(keys('Nasi Goreng Ayam + Telur')).toEqual(['ayamx1', 'telurx1']);
  });
});

describe('recipeFor — telur', () => {
  it('menghormati "tanpa telur" dan "dobel"', () => {
    expect(keys('Nasi Goreng Tanpa Telur')).toEqual([]);
    expect(keys('Nasi Goreng Telur')).toEqual(['telurx1']);
    expect(keys('Nasi Goreng Telur Dobel')).toEqual(['telurx2']);
    expect(keys('Nasi putih telur dadar doble')).toEqual(['telurx2']);
  });

  it('porsi mi dobel + telur = 2 bungkus, 1 telur', () => {
    expect(keys('Indomie kari doble + telur')).toEqual(['telurx1', 'indomieKarix2']);
  });

  it('dobel menggandakan bahan yang paling dekat, apa pun typo-nya', () => {
    expect(keys('Nasi Goreng Telur Dobel')).toEqual(['telurx2']);
    expect(keys('Nasi Gemuk Telur Dobel')).toEqual(['telurRebusx2']);
    expect(keys('Teh Telur Bebek Dobel')).toEqual(['telurBebekx2']);
    expect(keys('Indomie rendang telur double')).toEqual(['telurx2', 'indomieRendangx1']);
    expect(keys('Indomi soto doble + telur')).toEqual(['telurx1', 'indomieSotox2']);
    expect(keys('Nasi putih telur dadar doble')).toEqual(['telurx2']);
  });

  it('lontong & nasi gemuk memakai telur rebus, dadar memakai telur mentah', () => {
    expect(keys('Lontong Sayur + Telur')).toEqual(['lontongx1', 'telurRebusx1']);
    expect(keys('Lontong Sayur Telur Dobel')).toEqual(['lontongx1', 'telurRebusx2']);
    expect(keys('Lontong Sayur Tanpa Telur')).toEqual(['lontongx1']);
    expect(keys('Nasi Gemuk + Telur')).toEqual(['telurRebusx1']);
    expect(keys('Nasi Gemuk Telur Dadar Double')).toEqual(['telurx2']);
  });

  it('teh telur memakai telur bebek', () => {
    expect(keys('Teh Telur Bebek Dobel')).toEqual(['telurBebekx2']);
    expect(keys('Telur Bebek Mentah')).toEqual(['telurBebekx1']);
    expect(keys('Telur Rebus')).toEqual(['telurRebusx1']);
  });

  it('telur rebus tidak lagi salah jadi telur bebek hanya karena ada kata "teh"', () => {
    expect(keys('Teh Telur Rebus')).toEqual(['telurRebusx1']);
    expect(keys('Teh Manis + Telur Rebus')).toEqual(['telurRebusx1']);
  });

  it('Teh Telur Bebek (salah ketik produksi) tetap telur bebek', () => {
    expect(keys('Teh Telur Bebek')).toEqual(['telurBebekx1']);
    expect(keys('Teh Telur Bebek Dobel')).toEqual(['telurBebekx2']);
  });
});

describe('recipeFor — minuman & kemasan', () => {
  it('kopi hitam manis/pahit memakai gram', () => {
    expect(keys('Kopi Hitam Manis (Bungkus)')).toEqual(['kopiGulax10']);
    expect(keys('Kopi Hitam Pahit')).toEqual(['kopiNonGulax10']);
  });

  it('cup kopi untuk panas, cup es untuk es', () => {
    expect(keys('Kopi Saset Panas (Bungkus)')).toEqual(['cupKopix1']);
    expect(keys('Es Kopi Saset + Susu')).toEqual(['cupEsx1']);
  });

  it('teh manis memakai gula putih', () => {
    expect(keys('Teh Hangat')).toEqual(['gulaPutihx10']);
    expect(keys('Teh Manis Panas (Bungkus)')).toEqual(['gulaPutihx10']);
  });

  it('Teh Panas adalah teh manis → gula putih 10 g (keputusan owner)', () => {
    expect(recipeFor('Teh Panas')).toEqual({ items: [{ key: 'gulaPutih', qty: 10 }] });
  });

  it('melebarkan aturan teh tidak menyentuh menu non-teh', () => {
    expect(recipeFor('Kopi Saset Panas')).toEqual({ items: [{ key: 'cupKopi', qty: 1 }] });
  });

  it('es teh manis, es kopi hitam, es kosong tanpa bahan (keputusan owner)', () => {
    expect(keys('Es Teh Manis')).toEqual([]);
    expect(keys('Es Kopi Hitam + Gula')).toEqual([]);
    expect(keys('Es Kosong')).toEqual([]);
  });

  it('semua varian es kopi hitam tanpa bahan (keputusan owner)', () => {
    // Owner: `Es Kopi Hitam + Gula` pun tanpa bahan, jadi varian manis es
    // sengaja tidak dikecualikan — lebih baik kurang catat (stok tampak
    // lebih) daripada mengarang aturan yang tidak diminta owner.
    expect(keys('Es Kopi Hitam')).toEqual([]);
    expect(keys('Es Kopi Hitam Manis')).toEqual([]);
    expect(keys('Kopi Hitam Manis')).toEqual(['kopiGulax10']);
  });

  it('aqua', () => {
    expect(keys('AQUA 600 ml')).toEqual(['aquax1']);
  });
});

describe('recipeFor — menu yang belum jelas', () => {
  it('melewati menu rasa tak dikenal, bukan menebak', () => {
    expect(recipeFor('Indomie Rebus').pending).toBe('flavor');
    expect(recipeFor('Minas tanpa telur').pending).toBe('flavor');
    expect(recipeFor('Mi nas + telur').pending).toBe('flavor');
    expect(recipeFor('Indomie Rebus').items).toEqual([]);
  });

  it('menu saset & menu tanpa bahan tidak error', () => {
    expect(recipeFor('Kapal Api').items).toEqual([]);
    expect(recipeFor('Telur asin').items).toEqual([]);
    expect(recipeFor('Menu Yang Tidak Ada').items).toEqual([]);
  });
});
