# Panduan Mapping Menu → Bahan Baku — Rencana Implementasi

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Owner dan kasir awam bisa memahami sendiri cara menu dipetakan ke bahan baku, dan bisa membedakan "salah mapping" dari "stok memang kurang" saat menutup shift.

**Architecture:** Satu `<section>` statis baru di dalam blok `activeTab === 'guide'` di `src/app/page.tsx` (murni tampilan, tanpa data), ditambah dua tambalan kecil: `IngredientReconRow.counted` supaya hitungan fisik 0 tidak lagi dianggap "tidak dihitung", dan dua tautan jangkar dari tabel Rekonsiliasi ke panduan. Salinan cetak di `docs/PANDUAN-MAPPING-MENU.md`.

**Tech Stack:** Next.js 15 static export, React 19, TypeScript, Tailwind (class inline), Vitest.

**Spec:** `docs/superpowers/specs/2026-10-28-panduan-mapping-menu-design.md`

## Global Constraints

- **Kuota Firestore: 0 pembacaan/penulisan tambahan.** Bagian panduan wajib murni tampilan — tanpa state baru, tanpa handler data, tanpa `ledger.*`, tanpa listener. Setiap baris yang ditambahkan ke `src/app/page.tsx` tidak boleh menyebut `ledger.`, `fetchWarungState`, atau `refreshAllTransactions`.
- Bahasa pengguna: **tanpa** istilah `recipe`, `ingredientId`, `qty`, `counted`. Yang dipakai: "bahan", "menu", "jumlah per porsi", "hitungan fisik".
- **Tanpa angka mati** di teks panduan: tidak menulis "21 bahan", "73/130", "8 menu". Panduan mengajarkan cara membaca angka hidup di layar.
- Semua nominal/kuantitas = **integer**, tanpa floating point.
- Nominal uang di UI selalu `type="text"` + `inputMode="numeric"` + `parseDigits` (sudah berlaku, jangan diubah).
- `mergeIngredientQty` **tidak boleh berubah perilaku** — ia juga menghitung pemakaian bahan per transaksi, di mana membuang 0 memang benar.
- Jangan mengubah hak akses (`assertOwner`), tampilan Kelola Bahan Baku, atau cara hitung pemakaian bahan.

## Review Focus

1. **Kasir mengetik angka lalu menghapusnya** (isian kosong) — tidak boleh tercatat sebagai hitungan fisik 0. Dijaga Task 3 Step 3 dan diverifikasi manual di Task 7.
2. **Kasir menulis 0 karena bahan habis** — tabel harus menampilkan `Fisik 0` dan `Kurang N`, bukan `—`. Dijaga Task 1 (tes `counted`).
3. **Shift lama yang sudah tersimpan** (tanpa entri 0) — harus tetap tampil `—`, tidak berubah menjadi 0. Dijaga Task 1 tes kedua.
4. **Bahan nonaktif / di luar daftar rekon** — tidak boleh ikut terkirim walau ada di state input. Dijaga Task 3 (filter keanggotaan rekon dipertahankan).
5. **Tautan "❓" ditekan dua kali berturut-turut** (pindah ke Panduan, kembali ke Tutup Buku, tekan lagi) — `activeTab` berubah lagi sehingga efek gulir harus jalan ulang. Dijaga Task 6 Step 1 dan diverifikasi manual di Task 7.

## Temuan kuota (bukan bagian perubahan ini — jangan dikerjakan)

Diperiksa 2026-10-28; dicatat supaya tidak dikira akibat perubahan ini:

- `watchDailyBooks` (`client-ledger.ts:1250`) memasang `onSnapshot` pada seluruh koleksi `daily_books`. Setiap perubahan (buka/tutup shift) memicu `fetchWarungState()` + `refreshAllTransactions()` setelah 800 ms — itu membaca ulang seluruh `menu_items` (±136 dokumen) + `ingredients` + `categories` + `settings` + semua transaksi shift beserta itemnya. Ini biaya kuota terbesar aplikasi, dan **tidak berubah** oleh rencana ini.
- `fetchWarungState` selalu membaca koleksi penuh (tanpa cache), dipanggil setelah hampir setiap mutasi.
- Pengecekan versi tiap 2 menit memakai HTTP, bukan Firestore.

Rencana ini **tidak menambah** satu pun pembacaan/penulisan. Kalau nanti owner ingin menekan kuota, itu pekerjaan terpisah (mis. filter `daily_books` ke buku aktif saja, atau cache katalog di memori).

---

### Task 1: Domain — bedakan "dihitung 0" dari "tidak dihitung"

**Files:**
- Modify: `src/domain/ingredient-math.ts:11-18` (`IngredientReconRow`), `:30-47` (merge), `:77-108` (`calculateIngredientReconciliation`)
- Test: `tests/domain/ingredient-math.test.ts`

**Interfaces:**
- Produces:
  - `interface IngredientReconRow { ingredientId: string; opening: number; used: number; expected: number; actual: number; difference: number; counted: boolean }` — `counted` true bila bahan itu punya entri di `actual`, termasuk bila qty-nya 0.
  - `mergeIngredientCounts(list: IngredientQty[]): IngredientQty[]` — seperti `mergeIngredientQty` tetapi **mempertahankan** qty 0.
  - `mergeIngredientQty(list: IngredientQty[]): IngredientQty[]` — tidak berubah perilaku (tetap membuang 0).

- [ ] **Step 1: Tulis tes yang gagal**

Tambahkan di `tests/domain/ingredient-math.test.ts` (impor `mergeIngredientCounts` di daftar impor atas):

```ts
describe('calculateIngredientReconciliation — hitungan fisik 0', () => {
  it('menandai bahan yang dihitung 0 sebagai counted dan selisihnya minus', () => {
    const rows = calculateIngredientReconciliation({
      opening: [{ ingredientId: 'ayam', qty: 10 }],
      used: [{ ingredientId: 'ayam', qty: 4 }],
      actual: [{ ingredientId: 'ayam', qty: 0 }],
    });
    expect(rows).toEqual([
      {
        ingredientId: 'ayam',
        opening: 10,
        used: 4,
        expected: 6,
        actual: 0,
        difference: -6,
        counted: true,
      },
    ]);
  });
});

describe('mergeIngredientCounts', () => {
  it('menggabung duplikat tetapi mempertahankan qty 0', () => {
    expect(
      mergeIngredientCounts([
        { ingredientId: 'ayam', qty: 2 },
        { ingredientId: 'ayam', qty: 3 },
        { ingredientId: 'cup', qty: 0 },
      ])
    ).toEqual([
      { ingredientId: 'ayam', qty: 5 },
      { ingredientId: 'cup', qty: 0 },
    ]);
  });
});
```

- [ ] **Step 2: Perbarui dua tes lama yang memakai `toEqual` penuh**

`tests/domain/ingredient-math.test.ts:66-68` — tambahkan `counted: true` pada objek yang diharapkan:

```ts
    expect(rows).toEqual([
      { ingredientId: 'ayam', opening: 30, used: 20, expected: 10, actual: 5, difference: -5, counted: true },
    ]);
```

`tests/domain/ingredient-math.test.ts:77-79` — tambahkan `counted: false`:

```ts
    expect(rows).toEqual([
      { ingredientId: 'cup', opening: 0, used: 4, expected: -4, actual: 0, difference: 4, counted: false },
    ]);
```

- [ ] **Step 3: Jalankan tes, pastikan gagal**

Run: `npx vitest run tests/domain/ingredient-math.test.ts`
Expected: FAIL — `counted` tidak ada di hasil / `mergeIngredientCounts is not a function`.

- [ ] **Step 4: Implementasi di `src/domain/ingredient-math.ts`**

Tambahkan `counted: boolean;` pada `IngredientReconRow`.

Pada `calculateIngredientReconciliation`, tambahkan satu baris di objek hasil:

```ts
      counted: actualMap.has(ingredientId),
```

Pecah `mergeIngredientQty` menjadi helper privat + dua ekspor (jangan menduplikasi logika):

```ts
function mergeQty(list: IngredientQty[], keepZero: boolean): IngredientQty[] {
  const totals = sumQty(list);
  const merged: IngredientQty[] = [];
  for (const [ingredientId, qty] of totals) {
    if (keepZero || qty !== 0) {
      merged.push({ ingredientId, qty });
    }
  }
  return sortByIngredientId(merged);
}

export function mergeIngredientQty(list: IngredientQty[]): IngredientQty[] {
  return mergeQty(list, false);
}

/** Gabungkan hitungan fisik; qty 0 dipertahankan (artinya "sudah dihitung, habis"). */
export function mergeIngredientCounts(list: IngredientQty[]): IngredientQty[] {
  return mergeQty(list, true);
}
```

- [ ] **Step 5: Jalankan seluruh tes**

Run: `npx tsc --noEmit && npm test`
Expected: PASS, 106 tes (104 lama + 2 baru), 0 gagal.

- [ ] **Step 6: Commit**

```bash
git add src/domain/ingredient-math.ts tests/domain/ingredient-math.test.ts
git commit -m "feat(domain): bedakan hitungan fisik 0 dari bahan yang tidak dihitung"
```

---

### Task 2: Ledger — simpan hitungan fisik apa adanya

**Files:**
- Modify: `src/lib/client-ledger.ts:39` (impor), `:1092-1094` (`actualClosingIngredients`)

**Interfaces:**
- Consumes: `mergeIngredientCounts` dari Task 1.
- Produces: `submitCloseDailyBook` menyimpan `actualClosingIngredients` yang **memuat entri qty 0**; `getIngredientReconciliation` otomatis meneruskannya ke `calculateIngredientReconciliation` sehingga `counted` benar.

- [ ] **Step 1: Ganti impor**

`src/lib/client-ledger.ts:39` — tambahkan `mergeIngredientCounts` ke daftar impor dari `@/domain/ingredient-math` (biarkan `mergeIngredientQty` tetap, masih dipakai di baris 700 untuk stok awal).

- [ ] **Step 2: Ganti pemakaian di `submitCloseDailyBook`**

`src/lib/client-ledger.ts:1092-1094` — dari:

```ts
    actualClosingIngredients: mergeIngredientQty(
      input.actualClosingIngredients ?? []
    ),
```

menjadi:

```ts
    actualClosingIngredients: mergeIngredientCounts(
      input.actualClosingIngredients ?? []
    ),
```

- [ ] **Step 3: Verifikasi tipe dan tes**

Run: `npx tsc --noEmit && npm test`
Expected: PASS. Tidak ada tes baru di task ini — `client-ledger.ts` tidak punya tes unit (butuh SDK Firestore); perilakunya diverifikasi di Task 7 lewat shift uji.

- [ ] **Step 4: Commit**

```bash
git add src/lib/client-ledger.ts
git commit -m "fix(ledger): simpan hitungan fisik 0 apa adanya saat ajukan tutup"
```

---

### Task 3: UI tutup buku — kirim 0, tampilkan `counted`

**Files:**
- Modify: `src/app/page.tsx:1614-1622` (payload ajukan tutup), `:4571-4578` (kolom Fisik & Selisih tabel rekon)

**Interfaces:**
- Consumes: `row.counted` dari Task 1.
- Produces: tidak ada (perubahan internal UI).

- [ ] **Step 1: Ganti filter payload**

`src/app/page.tsx:1614-1622` — ganti seluruh ekspresi `actualClosingIngredients:` menjadi:

```ts
        actualClosingIngredients: Object.entries(actualIngredientsInput)
          .filter(
            ([ingredientId, raw]) =>
              ingredientRecon.some((row) => row.ingredientId === ingredientId) &&
              parseDigits(raw) !== ''
          )
          .map(([ingredientId, raw]) => ({
            ingredientId,
            qty: Number(parseDigits(raw) || 0),
          })),
```

Dua aturan yang dikunci di sini: (a) isian **kosong tidak dikirim** (dulu `.filter((x) => x.qty > 0)` membuang 0 sekaligus kosong); (b) hanya bahan yang ada di daftar rekon yang dikirim.

- [ ] **Step 2: Ganti tampilan Fisik/Selisih**

`src/app/page.tsx:4571-4578` — ganti penentuan `physical` untuk buku yang sudah diajukan/ditutup:

```ts
                            // Buku yang sudah diajukan/ditutup memakai angka
                            // tersimpan; counted=false berarti bahan memang
                            // tidak dihitung (bukan berarti 0).
                            const physical =
                              currentBook.status !== 'open'
                                ? row.counted
                                  ? row.actual
                                  : null
                                : filled
                                  ? Number(parseDigits(raw) || 0)
                                  : null;
```

- [ ] **Step 3: Pastikan tidak ada baris `ledger.` yang ditambahkan**

Run: `git diff -U0 -- src/app/page.tsx | grep '^+' | grep -c 'ledger\.'`
Expected: `0`

- [ ] **Step 4: Verifikasi tipe**

Run: `npx tsc --noEmit`
Expected: bersih, tanpa error.

- [ ] **Step 5: Commit**

```bash
git add src/app/page.tsx
git commit -m "fix(tutup-buku): hitungan fisik 0 tercatat, bukan dianggap kosong"
```

---

### Task 4: Bagian panduan di tab 📖 Panduan

**Files:**
- Modify: `src/app/page.tsx` — sisipkan tepat **setelah** `<section>` Alur Shift (blok `activeTab === 'guide'` dimulai baris 3553; section Alur Shift berakhir di baris ±3653, sebelum `<div className="grid grid-cols-1 gap-6 lg:grid-cols-12">`)

**Interfaces:**
- Produces: elemen dengan `id="panduan-bahan"` yang dirujuk Task 6.

- [ ] **Step 1: Sisipkan section**

Kerangka wajib (judul, id, kelas) — isi tiap kartu diambil **kata per kata** dari spec §"Isi bagian baru di tab Panduan", kartu 1–6:

```tsx
              <section
                id="panduan-bahan"
                className="scroll-mt-4 rounded-2xl border-2 border-[#16A34A] bg-emerald-50/40 p-5 shadow-sm"
              >
                <h2 className="mb-1 text-lg font-extrabold text-[#16A34A]">
                  🧂 Bahan Baku &amp; Resep Menu (Owner &amp; Kasir)
                </h2>
                <p className="mb-4 text-xs font-semibold text-[#475569]">
                  {/* 2 kalimat: apa yang diatur Owner vs apa yang diisi Kasir */}
                </p>
                {/* Kartu 1 — Kenapa ini penting: <div className="rounded-xl border border-[#E2E8F0] bg-white p-4"> */}
                {/* Kartu 2 — Alur 4 langkah: pola persis Alur Shift di atas —
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    dengan array {no,title,who,desc,color} dan kartu
                    `rounded-xl border-2 p-3.5 ${color}` */}
                {/* Kartu 3 — Cara memetakan (Owner): <ol className="space-y-3 text-sm text-[#0F172A]"> */}
                {/* Kartu 4 — Membaca hasil (Kasir): dua penjelasan tampilan +
                    tabel pemecahan masalah 5 baris */}
                {/* Kartu 5 — Menu khusus: <ul className="list-disc space-y-2 pl-5 text-sm"> */}
                {/* Kartu 6 — Praktik baik & larangan: dua <ul> */}
              </section>
```

Aturan isi yang tidak boleh dilanggar (spec §"Empat koreksi isi"):

1. `X/Y menu terpetakan` **tidak akan pernah 100%** — es teh, es kopi, es kosong, telur asin memang tanpa bahan.
2. Angka itu berarti "sudah punya minimal satu bahan", **bukan** "resepnya benar".
3. **Jangan** menulis aturan "kata dobel menggandakan bahan". Tulis: menu dobel sudah berisi 2× — periksa angkanya, jangan digandakan lagi.
4. Selisih bahan **tidak punya kolom catatan** — panduan menyuruh lapor Owner.

Kotak peringatan di Kartu 2 langkah 3 memakai gaya yang sudah ada:

```tsx
                <div className="rounded-xl border border-[#DC2626] bg-red-50 p-3 text-xs font-bold text-[#DC2626]">
                  ⚠️ Hitung semua bahan SEBELUM menekan Buka Shift. Angka stok
                  awal tidak bisa diubah setelah shift dibuka.
                </div>
```

Tabel pemecahan masalah memakai `<table className="w-full text-left text-xs">` dengan header `border-b border-[#E2E8F0]` seperti tabel rekon yang sudah ada, dan **setiap baris "Yang harus dilakukan" berbunyi perbaikan setelah shift ditutup** — jangan pernah "sesuaikan sekarang".

- [ ] **Step 2: Pastikan bagian ini tidak menyentuh data**

Run: `git diff -U0 -- src/app/page.tsx | grep '^+' | grep -cE 'ledger\.|fetchWarungState|refreshAllTransactions|useState|useEffect'`
Expected: `0`

- [ ] **Step 3: Verifikasi tipe**

Run: `npx tsc --noEmit`
Expected: bersih.

- [ ] **Step 4: Commit**

```bash
git add src/app/page.tsx
git commit -m "feat(panduan): bagian bahan baku & resep menu untuk owner dan kasir"
```

---

### Task 5: Dokumen cetak `docs/PANDUAN-MAPPING-MENU.md`

**Files:**
- Create: `docs/PANDUAN-MAPPING-MENU.md`

- [ ] **Step 1: Tulis dokumen**

Isi = versi cetak dari Task 4: judul, "Untuk siapa" (Owner / Kasir), enam bagian bernomor sama dengan kartu 1–6, ditutup satu kotak "Kalau ragu, lapor Owner". Tanpa istilah teknis, tanpa angka mati. Cantumkan tanggal 2026-10-28 dan catatan: "versi di aplikasi: tab 📖 Panduan → Bahan Baku & Resep Menu".

- [ ] **Step 2: Commit**

```bash
git add docs/PANDUAN-MAPPING-MENU.md
git commit -m "docs: panduan mapping menu untuk owner dan kasir"
```

---

### Task 6: Tautan dari tabel Rekonsiliasi ke panduan

**Files:**
- Modify: `src/app/page.tsx:4392` (di atas Langkah 3), `:4535` (di atas tabel Rekonsiliasi), dan satu `useEffect` baru di dekat `:890-903`

**Interfaces:**
- Consumes: `id="panduan-bahan"` dari Task 4.

- [ ] **Step 1: Tambah efek gulir**

Di dekat efek lain (`:890-903`), tambahkan:

```tsx
  // Gulir ke bagian panduan bahan bila dibuka lewat tautan "Cara membaca
  // tabel ini". Murni DOM — tidak menyentuh data/Firestore.
  useEffect(() => {
    if (activeTab !== 'guide') return;
    if (window.location.hash !== '#panduan-bahan') return;
    document
      .getElementById('panduan-bahan')
      ?.scrollIntoView({ block: 'start' });
  }, [activeTab]);
```

- [ ] **Step 2: Tambah tautan (dua tempat)**

Di atas blok Langkah 3 (`:4392`) dan di atas tabel Rekonsiliasi (`:4535`), dengan gaya teks kecil yang sudah dipakai:

```tsx
                        <button
                          type="button"
                          onClick={() => {
                            window.location.hash = 'panduan-bahan';
                            setActiveTab('guide');
                          }}
                          className="text-[11px] font-extrabold text-[#2563EB] underline"
                        >
                          ❓ Cara membaca tabel ini
                        </button>
```

- [ ] **Step 3: Pastikan tidak ada pembacaan data tambahan**

Run: `git diff -U0 -- src/app/page.tsx | grep '^+' | grep -c 'ledger\.'`
Expected: `0`

- [ ] **Step 4: Verifikasi tipe dan tes**

Run: `npx tsc --noEmit && npm test`
Expected: bersih dan 106 tes PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/page.tsx
git commit -m "feat(tutup-buku): tautan dari tabel rekon ke panduan bahan"
```

---

### Task 7: Verifikasi akhir (termasuk kuota) dan build

**Files:** tidak ada perubahan kode.

- [ ] **Step 1: Verifikasi otomatis**

```bash
npx tsc --noEmit && npm test && npm run build
```

Expected: tsc bersih, 106 tes PASS, build sukses dengan `APP_VERSION` tercetak.

- [ ] **Step 2: Bukti kuota — tidak ada jalur data baru**

```bash
git diff master -U0 -- src/app/page.tsx | grep '^+' | grep -cE 'ledger\.|fetchWarungState|refreshAllTransactions|onSnapshot'
```

Expected: `0` — artinya perubahan UI tidak menambah satu pun pembacaan/penulisan Firestore. Tab panduan hanya merender JSX statis, dan pindah tab tidak memicu `fetch` (satu-satunya efek ber-`activeTab` hanya mengunci scroll).

- [ ] **Step 3: Uji manual — hitungan fisik 0**

Buka shift uji atas nama Owner, isi stok awal satu bahan (mis. Telur = 10). Catat 1 penjualan menu yang memakai bahan itu. Di tutup shift: isi bahan tersebut **0**, biarkan bahan lain kosong. Ajukan tutup.
Expected: baris bahan itu menampilkan `Fisik 0` dan `Kurang N`; bahan yang dikosongkan menampilkan `—`.

- [ ] **Step 4: Uji manual — isian diketik lalu dihapus**

Ulangi, tetapi kali ini ketik angka pada satu bahan lalu hapus sampai kosong. Ajukan tutup.
Expected: bahan itu tersimpan **tanpa** entri (tampil `—`), bukan 0.

- [ ] **Step 5: Uji manual — tautan**

Dari tab Tutup Buku, tekan "❓ Cara membaca tabel ini".
Expected: pindah ke tab Panduan dan menggulir ke bagian 🧂 Bahan Baku. Kembali ke Tutup Buku, gulir ke bawah, tekan tautan itu lagi.
Expected: tetap menggulir ke bagian bahan (bukan diam di posisi terakhir).

- [ ] **Step 6: Uji manual — dua peran**

Login sebagai Owner dan sebagai Kasir, buka tab 📖 Panduan.
Expected: bagian baru tampil di keduanya, terbaca di lebar HP (≤400 px) tanpa teks terpotong.

- [ ] **Step 7: Bersihkan data uji**

Hapus shift uji (bila perlu: `reopenDailyBook` lalu batalkan transaksi, atau hapus lewat konsol Firestore sesuai prosedur backup). Pastikan tidak ada shift uji tertinggal sebagai shift aktif.
