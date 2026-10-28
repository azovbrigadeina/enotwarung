# Self-Host Data Layer (PHP + MySQL) — Rencana Implementasi

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Memindahkan seluruh data layer aplikasi dari Firestore ke API PHP + MySQL di cPanel, tanpa mengubah UI/PWA dan tanpa mengubah API publik `src/lib/client-ledger.ts`.

**Architecture:** Frontend tetap static export di Firebase Hosting `enot-warung.web.app`. `client-ledger.ts` diubah internalnya menjadi pemanggil `fetch` ke `https://api.enot-warung.my.id` (PHP front controller + MySQL). Otorisasi `firestore.rules` dipindah ke PHP; agregat uang dihitung server.

**Tech Stack:** Next.js 15 static export, React 19, TypeScript, Vitest, PHP 8.2 (PDO MySQL, tanpa framework), MariaDB 10.11, Docker Compose (dev/test), Firebase CLI (Hosting saja).

**Spec:** `docs/superpowers/specs/2026-10-27-selfhost-mysql-design.md`

## Global Constraints

- PHP 8.0+, hanya `pdo_mysql` + `json` + `mbstring`; tanpa Composer/framework di produksi.
- API base produksi: `https://api.enot-warung.my.id`; CORS hanya untuk `https://enot-warung.web.app` (+ `http://localhost:3000` dev).
- JSON API memakai **camelCase** identik dengan tipe di `client-ledger.ts`; DB memakai snake_case. Semua angka di-cast ke int, boolean ke bool, `null` dipertahankan.
- Nominal uang integer rupiah, tidak boleh float.
- `page.tsx` hanya boleh berubah di 3 titik `hasPin` (lihat Task 11); `src/domain/*` tidak diubah.
- API publik `client-ledger.ts` (nama export, parameter, tipe) tidak berubah selain `AppUserRecord.pinHash` → opsional + `hasPin`.
- Sesuai AGENTS.md: `npx tsc --noEmit`, `npm test`, `npx next build` wajib lulus.
- **Jangan commit kecuali user memintanya.** Bila belum diminta, lewati langkah commit dan laporkan file yang berubah.
- Rahasia DB tidak masuk git: kredensial produksi di `/home/<user>/enot-api-config.php`.

## Review Focus

1. Sesi kedaluwarsa di tengah aksi → 401 `SESSION_EXPIRED`, tidak ada tulisan parsial (counter invoice tidak naik, transaksi tidak setengah jadi).
2. Request POST terkirim dua kali (double tap / jaringan putus setelah commit) → tidak ada penjualan atau kas dobel.
3. PDO mengembalikan angka sebagai string → perhitungan rupiah di UI jadi `"15000" + 1`. Semua mapper wajib cast.
4. Preflight CORS dari `https://enot-warung.web.app` gagal → UI hanya menampilkan "failed to fetch". `OPTIONS` harus 204 dengan header lengkap.
5. Field JSON kosong/null (`openingIngredients`, `items`, `recipe`, `ingredientUsage`) → `.map()` di UI meledak. Semua array wajib dinormalkan jadi `[]`, semua field nullable jadi `null`.

---

### Task 1: Lingkungan lokal, skema MySQL, endpoint `status`

**Files:**
- Create: `docker-compose.yml`, `docker/php/Dockerfile`
- Create: `db/schema.sql`
- Create: `api/index.php`, `api/.htaccess`, `api/lib/.htaccess`
- Create: `api/lib/config.php`, `api/lib/db.php`, `api/lib/respond.php`, `api/lib/request.php`
- Create: `scripts/api-smoke.mjs`
- Create: `tests/php/run.php`

**Interfaces:**
- Produces: `db(): PDO` (singleton, `ERRMODE_EXCEPTION`, `ATTR_EMULATE_PREPARES=false`, `charset=utf8mb4`), `q(string $sql, array $p = []): PDOStatement`, `one(string $sql, array $p = []): ?array`, `all(string $sql, array $p = []): array`, `tx(callable $fn): mixed`, `now_ms(): int`.
- Produces: `ok(mixed $data = null): never`, `fail(string $code, string $message, int $status): never`, `class ApiError extends RuntimeException { public string $apiCode; public int $httpStatus; }`.
- Produces: `json_body(): array`, `route(): string`, `header_line(string $name): ?string`.
- Produces: `scripts/api-smoke.mjs` — `API_BASE` (default `http://localhost:8080`), `--only=<group>`, `--health`; cetak `PASS <name>` dan exit 1 bila gagal.

- [ ] **Step 1: Tulis tes gagal**

`tests/php/run.php` (harness minimal, tanpa PHPUnit):

```php
<?php
$failures = 0;
function assert_same($expected, $actual, string $label): void {
    global $failures;
    if ($expected === $actual) { echo "PASS $label\n"; return; }
    $failures++;
    echo "FAIL $label\n  expected: " . var_export($expected, true) . "\n  actual: " . var_export($actual, true) . "\n";
}
// Diisi Task 3 dst.
exit($failures === 0 ? 0 : 1);
```

`scripts/api-smoke.mjs` — kerangka: `run('health', async () => { const r = await get('status'); assert(r.ok === true); assert(typeof r.data.timeMs === 'number'); })` lalu `process.exit(failures ? 1 : 0)`.

- [ ] **Step 2: Jalankan dan pastikan gagal**

Run: `docker compose up -d --build && node scripts/api-smoke.mjs --health`
Expected: gagal `fetch failed` / `ECONNREFUSED` karena API belum ada.

- [ ] **Step 3: Buat `docker-compose.yml` + `docker/php/Dockerfile`**

`docker/php/Dockerfile`:

```dockerfile
FROM php:8.2-cli
RUN docker-php-ext-install pdo_mysql
WORKDIR /app
```

`docker-compose.yml`: service `db` (`mariadb:10.11`, env `MARIADB_ROOT_PASSWORD=root`, `MARIADB_DATABASE=enot`, `MARIADB_USER=enot`, `MARIADB_PASSWORD=enot`, port `3307:3306`, healthcheck `mysqladmin ping`), service `api` (build `docker/php`, volume `./api:/app/public`, `./tests:/app/tests`, env `DB_HOST=db DB_NAME=enot DB_USER=enot DB_PASS=enot DB_PORT=3306 ALLOWED_ORIGINS=http://localhost:3000,http://localhost:8080`, command `php -S 0.0.0.0:8080 /app/public/index.php`, port `8080:8080`, `depends_on: db: condition: service_healthy`).

- [ ] **Step 4: Tulis `db/schema.sql`**

DDL lengkap (semua `ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`):

```sql
CREATE TABLE users (
  id VARCHAR(64) PRIMARY KEY, name VARCHAR(120) NOT NULL,
  role ENUM('owner','cashier') NOT NULL, email VARCHAR(190) NULL,
  pin_hash VARCHAR(200) NULL, is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at_ms BIGINT NOT NULL
);
CREATE TABLE sessions (
  id VARCHAR(64) PRIMARY KEY, user_id VARCHAR(64) NOT NULL,
  role ENUM('owner','cashier') NOT NULL,
  created_at_ms BIGINT NOT NULL, expires_at_ms BIGINT NOT NULL,
  KEY idx_sessions_exp (expires_at_ms)
);
CREATE TABLE login_attempts (
  id BIGINT AUTO_INCREMENT PRIMARY KEY, ip VARCHAR(64) NOT NULL,
  attempted_at_ms BIGINT NOT NULL, KEY idx_attempt_ip (ip, attempted_at_ms)
);
CREATE TABLE categories (
  id VARCHAR(64) PRIMARY KEY, name VARCHAR(120) NOT NULL,
  sort_order INT NOT NULL DEFAULT 0, is_active TINYINT(1) NOT NULL DEFAULT 1
);
CREATE TABLE menu_items (
  id VARCHAR(64) PRIMARY KEY, category_id VARCHAR(64) NOT NULL,
  name VARCHAR(160) NOT NULL, image_url TEXT NULL,
  sale_price BIGINT NOT NULL, sort_order INT NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1, recipe JSON NULL,
  KEY idx_menu_cat (category_id)
);
CREATE TABLE ingredients (
  id VARCHAR(64) PRIMARY KEY, name VARCHAR(160) NOT NULL,
  unit ENUM('potong','gram','ml','pcs','bungkus') NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1, sort_order INT NOT NULL DEFAULT 0
);
CREATE TABLE daily_books (
  id VARCHAR(64) PRIMARY KEY, book_date CHAR(10) NOT NULL,
  shift_label VARCHAR(60) NOT NULL DEFAULT 'Shift 1',
  cashier_user_id VARCHAR(64) NULL, cashier_name VARCHAR(120) NOT NULL DEFAULT '',
  status ENUM('menunggu_owner','open','menunggu_konfirmasi','closed') NOT NULL,
  opened_by_user_id VARCHAR(64) NOT NULL, opened_at_ms BIGINT NOT NULL,
  opening_cash_amount BIGINT NOT NULL,
  closed_by_user_id VARCHAR(64) NULL, closed_at_ms BIGINT NULL,
  submitted_by_user_id VARCHAR(64) NULL, submitted_at_ms BIGINT NULL,
  rejection_reason TEXT NULL, expected_cash_amount BIGINT NOT NULL DEFAULT 0,
  actual_cash_counted BIGINT NULL, cash_difference BIGINT NULL,
  expected_qris_amount BIGINT NOT NULL DEFAULT 0,
  actual_qris_counted BIGINT NULL, qris_difference BIGINT NULL,
  total_sales_amount BIGINT NOT NULL DEFAULT 0,
  total_expense_amount BIGINT NOT NULL DEFAULT 0,
  net_income_amount BIGINT NOT NULL DEFAULT 0, closing_notes TEXT NULL,
  opening_ingredients JSON NULL, actual_closing_ingredients JSON NULL,
  KEY idx_books_date (book_date), KEY idx_books_status (status)
);
CREATE TABLE transactions (
  id VARCHAR(64) PRIMARY KEY, daily_book_id VARCHAR(64) NOT NULL,
  invoice_number VARCHAR(40) NOT NULL, created_by_user_id VARCHAR(64) NOT NULL,
  created_by_name VARCHAR(120) NOT NULL,
  status ENUM('paid','cancelled') NOT NULL DEFAULT 'paid',
  payment_method ENUM('cash','qris') NOT NULL,
  total_amount BIGINT NOT NULL, paid_amount BIGINT NOT NULL,
  change_amount BIGINT NOT NULL, notes TEXT NULL, created_at_ms BIGINT NOT NULL,
  cancelled_at_ms BIGINT NULL, cancelled_by_user_id VARCHAR(64) NULL,
  cancel_reason TEXT NULL, ingredient_usage JSON NULL,
  UNIQUE KEY uq_tx_invoice (daily_book_id, invoice_number),
  KEY idx_tx_book (daily_book_id), KEY idx_tx_created (created_at_ms)
);
CREATE TABLE transaction_items (
  id VARCHAR(80) PRIMARY KEY, transaction_id VARCHAR(64) NOT NULL,
  menu_item_id VARCHAR(64) NOT NULL, category_name_snapshot VARCHAR(120) NOT NULL,
  item_name_snapshot VARCHAR(160) NOT NULL, unit_price_snapshot BIGINT NOT NULL,
  quantity INT NOT NULL, line_total BIGINT NOT NULL,
  KEY idx_item_tx (transaction_id)
);
CREATE TABLE cash_movements (
  id VARCHAR(64) PRIMARY KEY, daily_book_id VARCHAR(64) NOT NULL,
  type ENUM('cash_in','cash_out') NOT NULL,
  source ENUM('cash_drawer','qris_bank') NOT NULL,
  category ENUM('belanja_bahan','operasional','lainnya','modal_tambahan') NOT NULL,
  amount BIGINT NOT NULL, notes TEXT NOT NULL,
  created_by_user_id VARCHAR(64) NOT NULL, created_by_name VARCHAR(120) NOT NULL,
  created_at_ms BIGINT NOT NULL,
  KEY idx_cash_book (daily_book_id), KEY idx_cash_created (created_at_ms)
);
CREATE TABLE audit_logs (
  id VARCHAR(96) PRIMARY KEY, actor_user_id VARCHAR(64) NOT NULL,
  actor_name VARCHAR(120) NOT NULL, action VARCHAR(60) NOT NULL,
  entity_type VARCHAR(60) NOT NULL, entity_id VARCHAR(96) NOT NULL,
  before_data MEDIUMTEXT NULL, after_data MEDIUMTEXT NULL,
  created_at_ms BIGINT NOT NULL, KEY idx_audit_created (created_at_ms)
);
CREATE TABLE store_settings (
  id VARCHAR(20) PRIMARY KEY, store_name VARCHAR(160) NOT NULL,
  store_address TEXT NOT NULL, qris_merchant_name VARCHAR(160) NOT NULL,
  qris_nmid VARCHAR(80) NOT NULL, qris_image_url LONGTEXT NULL,
  updated_at_ms BIGINT NULL, updated_by_user_id VARCHAR(64) NULL
);
CREATE TABLE counters (
  id VARCHAR(80) PRIMARY KEY, value BIGINT NOT NULL DEFAULT 0
);
INSERT INTO counters (id, value) VALUES ('active_book_lock', 0);
INSERT INTO store_settings (id, store_name, store_address, qris_merchant_name, qris_nmid)
VALUES ('default', 'Warung Mak Enot', '', 'WARUNG MAK ENOT', '');
```

- [ ] **Step 5: Implementasi `api/lib/config.php`, `db.php`, `respond.php`, `request.php`, `api/index.php` (`status` saja)**

- `config.php`: baca env `DB_HOST/DB_NAME/DB_USER/DB_PASS/DB_PORT`; bila tidak lengkap, `require` file `getenv('ENOT_CONFIG') ?: dirname(__DIR__, 3) . '/enot-api-config.php'` yang mengembalikan array `['db'=>[...], 'allowed_origins'=>[...]]`.
- `db.php`: helper sesuai Interfaces; `now_ms()` = `(int) floor(microtime(true) * 1000)`.
- `respond.php`: `ok()` set `Content-Type: application/json; charset=utf-8`, `Cache-Control: no-store`, echo `json_encode(['ok'=>true,'data'=>$data], JSON_UNESCAPED_UNICODE|JSON_UNESCAPED_SLASHES)`, exit.
- `request.php`: `json_body()` decode body, 400 `VALIDATION` "Format permintaan tidak valid." bila bukan object.
- `index.php`: set header keamanan (`X-Content-Type-Options: nosniff`), tangani CORS (echo origin bila ada di allowlist + `Vary: Origin`, `Access-Control-Allow-Methods: GET, POST, OPTIONS`, `Access-Control-Allow-Headers: Content-Type, X-Session-Id`, `Access-Control-Max-Age: 600`; `OPTIONS` → 204 exit), lalu `switch (route())` dengan `'status'` → `ok(['app'=>'enot-api','timeMs'=>now_ms(),'db'=>true])` setelah `q('SELECT 1')`. Route tak dikenal → 404 `NOT_FOUND`. Bungkus semua dalam `try/catch (Throwable $e)`: `ApiError` → `fail(...)`, lainnya → log `error_log`, 500 `SERVER` "Terjadi kesalahan pada server.".
- `api/.htaccess`: `Options -Indexes`; `<FilesMatch "\.(sql|log|md|json)$">Require all denied</FilesMatch>`. `api/lib/.htaccess`: `Require all denied`.

- [ ] **Step 6: Import skema + jalankan tes**

Run: `docker compose exec -T db mysql -uroot -proot enot < db/schema.sql && node scripts/api-smoke.mjs --health`
Expected: `PASS health`, exit 0. Cek preflight: `curl -i -X OPTIONS -H 'Origin: https://enot-warung.web.app' http://localhost:8080/?r=status` → `204` + `Access-Control-Allow-Origin: https://enot-warung.web.app`.

- [ ] **Step 7: Commit** (hanya bila user meminta)

```bash
git add docker-compose.yml docker/php/Dockerfile db/schema.sql api scripts/api-smoke.mjs tests/php/run.php
git commit -m "feat(api): bootstrap PHP API, schema MySQL, dev env"
```

---

### Task 2: Router lengkap, envelope error, dan validasi

**Files:**
- Modify: `api/index.php`, `api/lib/respond.php`
- Create: `api/lib/validate.php`
- Modify: `scripts/api-smoke.mjs` (grup `errors`)
- Modify: `tests/php/run.php`

**Interfaces:**
- Produces: `require_int($value, string $label): int` (integer, `>= 0`), `require_positive_int($value, string $label): int`, `require_id($value, string $label): string` (`/^[A-Za-z0-9_-]{1,64}$/`, menolak seluruhnya angka), `require_str($value, string $label, int $max = 500): string`, `optional_str($value, int $max = 2000): ?string`, `require_date($value): string` (`YYYY-MM-DD`), `today_wib(): string` (`YYYY-MM-DD` zona `Asia/Jakarta`).
- Produces: semua route mengembalikan `{ok:false, code, message}` dengan status: 400 `VALIDATION`, 401 `UNAUTHORIZED`/`SESSION_EXPIRED`, 403 `FORBIDDEN`, 404 `NOT_FOUND`, 405 `METHOD_NOT_ALLOWED`, 409 `CONFLICT`, 429 `RATE_LIMITED`, 500 `SERVER`.
- **Baca publik, tulis berbayar sesi.** Semua route GET (`books`, `categories`, `menu-items`, `ingredients`, `users`, `transactions`, `cash`, `reports`, `settings`, `audit-logs`) boleh diakses tanpa sesi — paritas `firestore.rules` (`allow read: if true`) dan dibutuhkan layar login/PWA yang memuat data sebelum login. Semua POST wajib sesi kecuali `login`; `logout`/`session.refresh` wajib sesi.

- [ ] **Step 1: Tulis tes gagal**

Tambah di `scripts/api-smoke.mjs`: `errors` group —
- `GET ?r=tidak-ada` → status 404, `body.code === 'NOT_FOUND'`.
- `POST ?r=status` → 405 `METHOD_NOT_ALLOWED`.
- `POST ?r=status` dengan body `{` → 400 `VALIDATION`.
- `GET ?r=status` dari origin `https://jahat.example` → tidak ada header `Access-Control-Allow-Origin`.
- `tests/php/run.php`: `require_id('123')` melempar `ApiError` code `VALIDATION`; `require_id('abc-123')` mengembalikan `'abc-123'`; `require_int('15000','x')` melempar; `require_int(15000,'x') === 15000`.

- [ ] **Step 2: Jalankan, pastikan gagal**

Run: `docker compose exec api php tests/php/run.php` → `FAIL`; `node scripts/api-smoke.mjs --only=errors` → gagal.

- [ ] **Step 3: Implementasi**

- `validate.php`: semua helper melempar `ApiError('VALIDATION', "<label> tidak valid.", 400)` dengan pesan Indonesia yang sama seperti `client-ledger.ts` (mis. `"Nominal kas tidak valid."`, `"Harga jual tidak valid."`). `require_id` pesan `"ID tidak valid."`.
- Router dukung tabel `route => [method, callable]`; method salah → 405 `METHOD_NOT_ALLOWED`.
- Pastikan `status` tetap GET-only.

- [ ] **Step 4: Jalankan tes**

Run: `docker compose exec api php tests/php/run.php && node scripts/api-smoke.mjs --only=errors`
Expected: semua `PASS`.

- [ ] **Step 5: Commit** (hanya bila diminta)

```bash
git add api tests/php/run.php scripts/api-smoke.mjs
git commit -m "feat(api): routing, error envelope, validation helpers"
```

---

### Task 3: Port matematika uang + uji paritas dengan `src/domain`

**Files:**
- Create: `api/lib/accounting.php`
- Create: `tests/php/fixtures/accounting-cases.json`
- Create: `tests/domain/accounting-parity.test.ts`
- Modify: `tests/php/run.php`

**Interfaces:**
- Produces: `const EXPENSE_CATEGORIES = ['belanja_bahan','operasional','lainnya']`, `is_expense_movement(array $m): bool`, `assert_cash_category(string $type, string $category): void` (melempar `ApiError VALIDATION`), `reconcile(array $in): array` mengembalikan key `expectedCashAmount, cashDifference, expectedQrisAmount, qrisDifference, totalSalesAmount, totalExpenseAmount, netIncomeAmount`, `invoice_number(string $bookDate, int $seq): string`, `merge_ingredient_qty(array $list): array`, `compute_ingredient_usage(array $lines): array`, `ingredient_reconciliation(array $opening, array $used, array $actual): array` (row: `ingredientId, opening, used, expected, actual, difference`, urut `ingredientId`).
- Produces: `book_aggregates(string $bookId): array` dengan key `paidCashSalesTotal, paidQrisSalesTotal, cashDrawerInTotal, cashDrawerOutTotal, qrisInTotal, qrisOutTotal, totalExpenseOut` (SQL SUM; lihat Step 4).

- [ ] **Step 1: Tulis fixture + tes gagal**

`tests/php/fixtures/accounting-cases.json`:

```json
{
  "reconcile": [
    {
      "name": "cash+qris dengan beban dan setoran modal",
      "input": {
        "openingCashAmount": 200000, "paidCashSalesTotal": 150000,
        "paidQrisSalesTotal": 75000, "cashDrawerInTotal": 50000,
        "cashDrawerOutTotal": 30000, "qrisInTotal": 0, "qrisOutTotal": 0,
        "totalExpenseOut": 30000, "actualCashCounted": 370000,
        "actualQrisCounted": 75000
      },
      "expected": {
        "expectedCashAmount": 370000, "cashDifference": 0,
        "expectedQrisAmount": 75000, "qrisDifference": 0,
        "totalSalesAmount": 225000, "totalExpenseAmount": 30000,
        "netIncomeAmount": 195000
      }
    }
  ],
  "invoice": [
    { "bookDate": "2026-10-27", "seq": 1, "expected": "INV-20261027-0001" },
    { "bookDate": "2026-10-27", "seq": 12, "expected": "INV-20261027-0012" }
  ],
  "ingredient": [
    {
      "name": "merge + recon",
      "opening": [{ "ingredientId": "b", "qty": 10 }, { "ingredientId": "a", "qty": 5 }],
      "lines": [{ "recipe": [{ "ingredientId": "a", "qty": 2 }], "quantity": 3 }],
      "actual": [{ "ingredientId": "a", "qty": 0 }, { "ingredientId": "b", "qty": 10 }],
      "expectedUsed": [{ "ingredientId": "a", "qty": 6 }],
      "expectedRows": [
        { "ingredientId": "a", "opening": 5, "used": 6, "expected": -1, "actual": 0, "difference": 1 },
        { "ingredientId": "b", "opening": 10, "used": 0, "expected": 10, "actual": 10, "difference": 0 }
      ]
    }
  ],
  "cashCategory": [
    { "type": "cash_in", "category": "modal_tambahan", "ok": true },
    { "type": "cash_in", "category": "belanja_bahan", "ok": false },
    { "type": "cash_out", "category": "modal_tambahan", "ok": true },
    { "type": "cash_out", "category": "operasional", "ok": true }
  ]
}
```

`tests/php/run.php`: baca fixture, bandingkan `reconcile()`, `invoice_number()`, `merge_ingredient_qty()`, `compute_ingredient_usage()`, `ingredient_reconciliation()`, dan `assert_cash_category()` (lempar/tidak).

`tests/domain/accounting-parity.test.ts`: baca fixture yang sama, jalankan `calculateDailyBookReconciliation`, `formatInvoiceNumber`, `mergeIngredientQty`, `computeIngredientUsage`, `calculateIngredientReconciliation`, `assertCashCategory` dan bandingkan dengan `expected` yang sama.

- [ ] **Step 2: Jalankan, pastikan gagal**

Run: `docker compose exec api php tests/php/run.php` → `FAIL` (fungsi belum ada). Run: `npx vitest run tests/domain/accounting-parity.test.ts` → FAIL (file fixture/tes baru; implementasi TS sudah ada, jadi ini mengunci nilai).

- [ ] **Step 3: Implementasi `api/lib/accounting.php`**

Port 1:1 dari `src/domain/accounting-math.ts` dan `src/domain/ingredient-math.ts`: pesan error identik, kategori beban dari `EXPENSE_CATEGORIES`, `invoice_number` memakai `str_pad($seq, 4, '0', STR_PAD_LEFT)` dan `str_replace('-', '', $bookDate)`.

- [ ] **Step 4: Implementasi `book_aggregates` (SQL)**

```php
$tx = one("SELECT
  COALESCE(SUM(CASE WHEN payment_method='cash' THEN total_amount END),0) paid_cash,
  COALESCE(SUM(CASE WHEN payment_method='qris' THEN total_amount END),0) paid_qris
  FROM transactions WHERE daily_book_id=? AND status='paid'", [$bookId]);
$mv = all("SELECT type, source, category, amount FROM cash_movements WHERE daily_book_id=?", [$bookId]);
```

Jumlahkan `cashDrawerIn/Out`, `qrisIn/Out`, dan `totalExpenseOut` (hanya `cash_out` + kategori beban) dengan loop PHP; cast semua ke `int`.

- [ ] **Step 5: Jalankan tes**

Run: `docker compose exec api php tests/php/run.php && npx vitest run tests/domain/accounting-parity.test.ts`
Expected: semua `PASS`.

- [ ] **Step 6: Commit** (hanya bila diminta)

```bash
git add api/lib/accounting.php tests/php tests/domain/accounting-parity.test.ts
git commit -m "feat(api): port accounting math with TS parity fixtures"
```

---

### Task 4: Login PIN, sesi, logout, rate limit, audit LOGIN

**Files:**
- Create: `api/lib/auth.php`, `api/lib/audit.php`, `api/lib/pin.php`, `api/lib/mappers.php` (hanya `map_user`), `api/routes/auth.php`
- Modify: `api/index.php`
- Modify: `scripts/api-smoke.mjs` (grup `auth`), `tests/php/run.php`
- Create: `scripts/seed-dev.mjs`

**Interfaces:**
- Produces: `current_session(): array` (baris sesi + `userId`, `name`, `role`), `require_session(): array` (401 `SESSION_EXPIRED` bila tidak ada/kedaluwarsa; perpanjang bila sisa < 5 menit), `require_owner(array $s): void` (403 `FORBIDDEN` "Aksi ini hanya dapat dilakukan Owner."), `assert_shift_holder(array $s, array $book): void`.
- Produces: `verify_pin(string $pin, string $userId, string $hash): array` → `['ok'=>bool,'upgraded'=>?string]`.
- Produces: `write_audit(array $session, string $action, string $entityType, string $entityId, $before, $after, ?string $id = null): void` — `$session` minimal berisi `userId` dan `name`; `$before`/`$after` di-`json_encode` (`null` tetap `NULL`); `$id` default `bin2hex(random_bytes(16))`.
- Produces: route `login` → `data: { sessionId, expiresAtMs, user: {userId,name,role}, record: {id,name,role,email,hasPin,isActive,createdAtMs} }`; `logout` → `data: null`; `session.refresh` → `data: { expiresAtMs }`.

- [ ] **Step 1: Tulis tes gagal**

`scripts/api-smoke.mjs` grup `auth`:
1. `POST login {pin:'1234'}` → 200, `data.sessionId` string ≥ 32 char, `data.user.role === 'owner'`, **tidak ada** `data.record.pinHash`.
2. `GET users` tanpa header → 200 (baca publik, paritas rules), tiap item punya `hasPin` boolean dan **tidak** punya `pinHash`; `POST users.save` tanpa header → 401 `SESSION_EXPIRED` dengan pesan `"Sesi berakhir. Masukkan PIN lagi."`.
3. `POST login {pin:'9999'}` → 401 `UNAUTHORIZED` pesan `"PIN tidak dikenali. Silakan coba lagi."`; ulangi 5× lalu percobaan ke-6 → 429 `RATE_LIMITED` pesan `"Terlalu banyak percobaan PIN. Tunggu 1 menit."`.
4. `POST logout` dengan sesi valid → 200; `GET users` dengan sesi itu → 401.

`tests/php/run.php`: `verify_pin` untuk hash `pbkdf2$...` (dibuat dengan `hash_pbkdf2('sha256','1234','u1',600000,32)`) cocok; hash legacy `hash('sha256','u1:1234')` cocok dan mengembalikan `upgraded` berawalan `pbkdf2$`; PIN salah → `ok=false`.

- [ ] **Step 2: Jalankan, pastikan gagal**

Run: `node scripts/api-smoke.mjs --only=auth`; `docker compose exec api php tests/php/run.php`.

- [ ] **Step 3: Implementasi `pin.php`, `auth.php`, `audit.php`, `routes/auth.php`**

- `verify_pin`: bila hash berawalan `pbkdf2$` bandingkan `hash_equals(hash_pbkdf2('sha256',$pin,$userId,600000,32), substr($hash,7))`; selain itu legacy `hash('sha256', "$userId:$pin")`, bila cocok hasilkan hash baru.
- Login: validasi `/^\d{4,6}$/` → pesan `"PIN harus berupa 4 sampai 6 angka."`; hitung `login_attempts` per `REMOTE_ADDR` dalam 60 detik → 429; ambil `SELECT * FROM users WHERE is_active=1 AND pin_hash IS NOT NULL ORDER BY created_at_ms ASC, id ASC`, coba satu per satu; sukses → `DELETE FROM login_attempts WHERE ip=?`, upgrade `pin_hash` bila legacy, `DELETE FROM sessions WHERE expires_at_ms <= now_ms()`, buat `sessionId = bin2hex(random_bytes(24))`, insert sesi 15 menit, `write_audit` id `"{$sessionId}_login"` action `LOGIN` entityType `Session` after `{"role":...}`.
- `require_session`: ambil header `X-Session-Id`; `SELECT s.*, u.name FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=?`; tolak bila tidak ada / `expires_at_ms <= now`; perpanjang bila `expires_at_ms - now < 5*60*1000`.
- Login sukses juga menghapus sesi kedaluwarsa (di atas) dan **tidak** menulis `system_meta`.
- `scripts/seed-dev.mjs`: hitung hash PBKDF2 (node `crypto.pbkdf2Sync`, 600k, 32 byte, salt = userId) untuk owner `u-owner` PIN `1234` dan kasir `u-kasir` PIN `5678`. Tanpa flag: jalankan `docker compose exec -T db mysql -uroot -proot enot` dengan `INSERT ... ON DUPLICATE KEY UPDATE`. Dengan `--sql`: cetak SQL ke stdout tanpa menyentuh Docker (untuk staging via phpMyAdmin).

- [ ] **Step 4: Jalankan tes**

Run: `node scripts/seed-dev.mjs && node scripts/api-smoke.mjs --only=auth && docker compose exec api php tests/php/run.php`
Expected: `PASS` semua.

- [ ] **Step 5: Commit** (hanya bila diminta)

```bash
git add api scripts/api-smoke.mjs scripts/seed-dev.mjs tests/php/run.php
git commit -m "feat(api): PIN login, sessions, rate limit, audit login"
```

---

### Task 5: Pengguna & katalog (categories, menu-items, ingredients, resep)

**Files:**
- Modify: `api/lib/mappers.php` (tambah mapper katalog), `api/index.php`
- Create: `api/routes/users.php`, `api/routes/catalog.php`
- Modify: `scripts/api-smoke.mjs`, `tests/php/run.php`

**Interfaces:**
- Produces: `map_user(array $r): array`, `map_category`, `map_menu_item`, `map_ingredient` (cast `sortOrder/isActive/salePrice` ke int/bool; `recipe` decode JSON → `[]`; `imageUrl` null-able; **tanpa** `pinHash`, dengan `hasPin`).
- Produces routes: `users` (GET), `users.save` (POST), `categories` / `categories.save`, `menu-items` / `menu-items.save`, `ingredients` / `ingredients.save`, `recipes.save`.

- [ ] **Step 1: Tulis tes gagal**

`tests/php/run.php`: `map_user(['id'=>'u1','name'=>'A','role'=>'owner','email'=>null,'pin_hash'=>'pbkdf2$x','is_active'=>1,'created_at_ms'=>'1700000000000'])` → `isActive === true`, `createdAtMs === 1700000000000`, `hasPin === true`, `!array_key_exists('pinHash',$m)`. `map_menu_item` dengan `sale_price'=>'15000'` → `salePrice === 15000`, `recipe === []`.

`scripts/api-smoke.mjs` grup `catalog` (pakai sesi owner):
- `categories.save` `{id:'cat-test',name:'Minuman',sortOrder:1,isActive:true}` → 200; `categories` berisi item itu dengan `sortOrder === 1` (number).
- `menu-items.save` harga 0 → 400 `VALIDATION`; harga 15000 → 200.
- `ingredients.save` nama kosong → 400.
- `recipes.save` dengan ingredientId tak dikenal → 400 `VALIDATION`.
- Kasir memanggil `categories.save` → 403 `FORBIDEN`.

- [ ] **Step 2: Jalankan, pastikan gagal**

- [ ] **Step 3: Implementasi**

- `users.save`: `require_owner`; validasi `id` (dari klien), `name` non-empty, `role` ∈ {owner,cashier}, `email` null/string, `pinHash` opsional `^pbkdf2\$[0-9a-f]{64}$`, `isActive` bool. Upsert: `INSERT ... ON DUPLICATE KEY UPDATE name=VALUES(name), role=..., email=..., is_active=..., pin_hash=COALESCE(VALUES(pin_hash), pin_hash)`. `created_at_ms` dipertahankan bila sudah ada (ambil dari payload hanya saat insert).
- `users` (GET): `SELECT id,name,role,email,pin_hash,is_active,created_at_ms FROM users ORDER BY created_at_ms, id`; mapper menyembunyikan hash.
- `menu-items.save`: `require_owner`; `salePrice` integer > 0 (pesan `"Harga jual harus lebih dari 0."`); `recipe` dari payload diabaikan (hanya lewat `recipes.save`).
- `ingredients.save`: `require_owner`; nama di-trim, tidak boleh kosong (`"Nama bahan wajib diisi."`).
- `recipes.save`: `require_owner`; `menuItemId` ada; tiap `qty` integer > 0 (`"Jumlah bahan harus bilangan bulat lebih dari 0."`); semua `ingredientId` ada (`"Bahan <id> tidak ditemukan."`); update `recipe` JSON; `write_audit('SAVE_MENU_RECIPE','MenuItem',id,before,after)`.
- Urutkan GET: `categories/menu_items/ingredients` by `sort_order ASC, id ASC`.

- [ ] **Step 4: Jalankan tes**

Run: `node scripts/api-smoke.mjs --only=catalog && docker compose exec api php tests/php/run.php`

- [ ] **Step 5: Commit** (hanya bila diminta)

---

### Task 6: Daftar buku & buka shift (satu shift aktif)

**Files:**
- Create: `api/routes/books.php`
- Modify: `api/index.php`, `api/lib/mappers.php`, `scripts/api-smoke.mjs`, `tests/php/run.php`

**Interfaces:**
- Produces: `map_book(array $r): array` — semua field `DailyBookRecord` camelCase; `shiftLabel`/`cashierName` string; `cashierUserId` bisa `''` untuk baris lama; `openingIngredients`/`actualClosingIngredients` → `[]` bila null; semua angka int, semua nullable jadi `null`.
- Produces routes: `books` (GET, urut `book_date ASC, opened_at_ms ASC`), `books.open` (POST payload `{id, bookDate, openingCashAmount, cashierUserId, cashierName, shiftLabel?, openingIngredients?}` → `DailyBookRecord`).

- [ ] **Step 1: Tulis tes gagal**

`tests/php/run.php`: `map_book` dengan `opening_cash_amount => '200000'`, `opening_ingredients => null` → `openingCashAmount === 200000`, `openingIngredients === []`, `closedAtMs === null`.

`scripts/api-smoke.mjs` grup `books`:
- `books.open` dengan `bookDate` kemarin → 400 pesan `"Shift hanya boleh dibuka untuk tanggal hari ini (WIB). Tanggal lampau sudah tertutup otomatis."`.
- `books.open` valid (tanggal WIB hari ini, `openingCashAmount: 200000`, `cashierUserId: 'u-kasir'`, `cashierName: 'Kasir'`) → 200, `status === 'open'`, `openingIngredients === []`.
- `books.open` kedua saat shift aktif → 409 pesan `"Masih ada shift yang berjalan. Tutup shift tersebut terlebih dahulu."`.
- Kasir memanggil `books.open` → 403.

- [ ] **Step 2–3: Implementasi**

- Tanggal WIB server: `new DateTimeImmutable('now', new DateTimeZone('Asia/Jakarta'))` → `format('Y-m-d')` (helper `today_wib()` di `accounting.php`/`validate.php`).
- `books.open` dalam `tx()`: `SELECT value FROM counters WHERE id='active_book_lock' FOR UPDATE`; cek `SELECT id,status FROM daily_books WHERE status <> 'closed' LIMIT 1` → pesan sesuai status (`menunggu_konfirmasi` → `"Shift sebelumnya belum dikonfirmasi tutup oleh Owner."`, `open` → `"Masih ada shift yang berjalan. Tutup shift tersebut terlebih dahulu."`); `require_owner`; validasi tanggal & kasir (`"Pilih kasir yang bertugas pada shift ini."`); insert baris dengan `openedAtMs = now_ms()`, `expectedCashAmount = openingCashAmount`, `openingIngredients` hasil `merge_ingredient_qty` (JSON), `closed*/submitted*/rejection*` null, `actualClosingIngredients` `[]`; `shiftLabel` default `"Shift 1"`.

- [ ] **Step 4: Jalankan tes** — `node scripts/api-smoke.mjs --only=books && docker compose exec api php tests/php/run.php`

- [ ] **Step 5: Commit** (hanya bila diminta)

---

### Task 7: Transaksi (record/list/cancel) + counter invoice + idempotensi

**Files:**
- Create: `api/routes/transactions.php`
- Modify: `api/index.php`, `api/lib/mappers.php`, `scripts/api-smoke.mjs`, `tests/php/run.php`

**Interfaces:**
- Produces: `map_transaction(array $r, array $items): array` — field `TransactionRecord` camelCase, `items` array of `map_tx_item`, `ingredientUsage` decode JSON → `[]`.
- Produces routes: `transactions` (GET `?bookId=`, urut `created_at_ms ASC`), `transactions.all` (GET, 3000 terbaru `created_at_ms DESC`), `transactions.record` (POST), `transactions.cancel` (POST `{transactionId, reason}`).
- Produces: `next_invoice(string $bookId, string $bookDate): string` (dipanggil **di dalam** `tx()`).

- [ ] **Step 1: Tulis tes gagal**

`scripts/api-smoke.mjs` grup `transactions` (buku dari grup `books`):
- `record` 2× item → `totalAmount` int benar, `changeAmount` benar (cash 50000 untuk total 32000 → 18000), `invoiceNumber` `INV-<tanggal>-0001`, `items.length === 2`, `ingredientUsage` array.
- `record` dengan payload `id` sama (kirim ulang) → 200, `invoiceNumber` sama, dan `transactions?bookId=` tetap 1 transaksi.
- `record` pada buku `menunggu_konfirmasi` → 409 dengan pesan shift terkunci.
- Kasir lain (bukan pemegang shift) `record` → 403 `"Shift ini dipegang oleh Kasir. Anda tidak dapat melakukan transaksi pada shift ini."`.
- `paidAmount` < total (cash) → 400 `"Uang diterima kurang dari Total Bayar."`.
- `cancel` oleh kasir → 403; oleh owner → 200, `status === 'cancelled'`, dan agregat buku turun.
- Sesi kedaluwarsa di tengah alur (Review Focus #1): `logout` lalu `transactions.record` → 401 `SESSION_EXPIRED`, jumlah transaksi buku tidak berubah, dan transaksi berikutnya setelah login ulang tetap mendapat nomor invoice urut (counter tidak terpakai).

`tests/php/run.php`: `next_invoice` dua kali berturut-turut dalam DB uji → `INV-...-0001` lalu `INV-...-0002`.

- [ ] **Step 2–3: Implementasi `transactions.record`**

Dalam satu `tx()`:
1. `SELECT * FROM daily_books WHERE id=? FOR UPDATE`; 404 `"Buku harian tidak ditemukan."`; cek `status==='open'` (pesan persis seperti `client-ledger.ts:797-803`); `assert_shift_holder`.
2. Bila `SELECT * FROM transactions WHERE id=?` sudah ada → kembalikan record yang ada (idempotent), tanpa menaikkan counter.
3. Ambil menu untuk tiap item (`SELECT id,name,category_id,sale_price,recipe,is_active FROM menu_items WHERE id IN (...)`) + kategori; tolak item tak ada (`"Item menu tidak ditemukan."`) / tidak aktif (`"Menu <name> sedang tidak aktif."`); `quantity` integer > 0 (`"Jumlah item harus lebih dari 0."`).
4. Hitung `line_total`, `total_amount`, `change_amount` (qris → `paid = total`, `change = 0`).
5. `ingredient_usage = compute_ingredient_usage(...)` dari `recipe` JSON × qty.
6. `next_invoice`: `INSERT INTO counters (id,value) VALUES (?,0) ON DUPLICATE KEY UPDATE value=value`; `SELECT value ... FOR UPDATE`; `value+1`; `UPDATE counters`.
7. Insert `transactions` + `transaction_items` (`created_at_ms = now_ms()`).
8. `recalculate_book($bookId)` lalu `write_audit('CREATE_TRANSACTION','Transaction',$id,null,['invoiceNumber'=>..,'totalAmount'=>..,'paymentMethod'=>..])`.
9. `ok(map_transaction(...))`.

- [ ] **Step 4: Implementasi cancel, list, recalculate_book**

- `recalculate_book` (di `accounting.php`): hitung `book_aggregates` + `reconcile` (pakai `actual_cash_counted ?? 0`, `actual_qris_counted ?? 0`) → `UPDATE daily_books SET expected_cash_amount=?, expected_qris_amount=?, total_sales_amount=?, total_expense_amount=?, net_income_amount=? WHERE id=?`.
- `cancel`: `require_owner`; alasan trim non-empty (`"Alasan pembatalan wajib diisi."`); transaksi ada (`"Transaksi tidak ditemukan."`), belum cancelled (`"Transaksi sudah dibatalkan sebelumnya."`); buku `open` (pesan seperti TS); update `status='cancelled'`, `cancelled_at_ms`, `cancelled_by_user_id`, `cancel_reason`; recalc; audit `CANCEL_TRANSACTION`.
- List: join items sekali query (`WHERE transaction_id IN (...)`) lalu kelompokkan di PHP (hindari N+1).

- [ ] **Step 5: Jalankan tes** — `node scripts/api-smoke.mjs --only=transactions && docker compose exec api php tests/php/run.php`

- [ ] **Step 6: Commit** (hanya bila diminta)

---

### Task 8: Kas masuk/keluar

**Files:**
- Create: `api/routes/cash.php`
- Modify: `api/index.php`, `api/lib/mappers.php`, `scripts/api-smoke.mjs`

**Interfaces:**
- Produces: `map_cash(array $r): array`; routes `cash` (GET `?bookId=`, urut `created_at_ms ASC`), `cash.all` (GET, 2000 terbaru `DESC`), `cash.record` (POST `{id, bookId, type, source, category, amount, notes}`).

- [ ] **Step 1: Tulis tes gagal**

Grup `cash`:
- `cash.record` valid (`cash_out`, `cash_drawer`, `belanja_bahan`, 30000) → 200, `amount === 30000` (number), agregat buku `totalExpenseAmount` naik 30000.
- `cash_in` kategori `belanja_bahan` → 400 (pesan dari `assert_cash_category`).
- `amount` 0 / negatif → 400 `"Nominal kas harus lebih dari 0."`.
- `notes` kosong → 400 `"Keterangan kas wajib diisi."`.
- Kirim ulang `id` sama → tetap 1 baris dan agregat tidak dobel.
- Kasir bukan pemegang shift → 403.

- [ ] **Step 2–3: Implementasi**

`cash.record` dalam `tx()`: kunci buku `FOR UPDATE`; cek `open` (pesan persis `client-ledger.ts:958-965`); `assert_shift_holder`; validasi; idempotent bila `id` sudah ada → kembalikan baris; insert (`created_at_ms = now_ms()`); `recalculate_book`; audit `CREATE_CASH_MOVEMENT`.

- [ ] **Step 4: Jalankan tes** — `node scripts/api-smoke.mjs --only=cash`

- [ ] **Step 5: Commit** (hanya bila diminta)

---

### Task 9: Alur tutup shift (submit/confirm/reject/reopen)

**Files:**
- Modify: `api/routes/books.php`, `api/index.php`
- Modify: `scripts/api-smoke.mjs`, `tests/php/run.php`

**Interfaces:**
- Produces routes: `books.submit-close` (POST `{bookId, actualCashCounted, actualQrisCounted, closingNotes?, actualClosingIngredients?}`), `books.confirm-close` (POST `{bookId, ownerNote?}`), `books.reject-close` (POST `{bookId, reason}`), `books.reopen` (POST `{bookId, reason}`); semuanya mengembalikan `DailyBookRecord`.

- [ ] **Step 1: Tulis tes gagal**

Grup `close`:
- `submit-close` dengan selisih kas dan tanpa `closingNotes` → 400 `"Wajib mengisi catatan penjelasan karena terdapat selisih uang."`.
- `submit-close` dengan notes → 200, `status === 'menunggu_konfirmasi'`, `cashDifference` int.
- `transactions.record` setelah submit → 409 (terkunci).
- `confirm-close` oleh kasir → 403; owner → 200, `status === 'closed'`, `closedAtMs` number.
- `reject-close` → `status === 'open'`, `actualCashCounted === null`, `actualClosingIngredients === []`.
- `reopen` saat ada shift lain aktif → 409; saat tidak ada → `status === 'open'`, `closedAtMs === null`.
- `submit-close` oleh kasir bukan pemegang → 403 `"Hanya kasir pemegang shift ini yang dapat mengajukan tutup."`.

- [ ] **Step 2–3: Implementasi**

- `submit-close`: validasi int; kunci buku `FOR UPDATE`; cek status `open` (pesan `"Shift ini sudah diajukan dan menunggu konfirmasi Owner."` / `"Shift ini sudah ditutup."`); cek pemegang; `book_aggregates` + `reconcile`; simpan semua field rekap + `status`, `submitted_*`, `rejection_reason = null`, `closing_notes`, `actual_closing_ingredients` (merge); audit `SUBMIT_CLOSE_BOOK`.
- `confirm-close`: owner; status harus `menunggu_konfirmasi` (`"Tidak ada pengajuan tutup buku yang menunggu konfirmasi."`); set `closed`, `closed_*`, `closing_notes` = existing ?? ownerNote; audit `CONFIRM_CLOSE_BOOK`.
- `reject-close`: owner; alasan wajib; status harus `menunggu_konfirmasi`; reset field rekap (`actual_*`, `*_difference`, `closing_notes` null, `actual_closing_ingredients` `[]`, `submitted_*` null), `status='open'`, `rejection_reason`; audit `REJECT_CLOSE_BOOK`.
- `reopen`: owner; alasan wajib; harus `closed` (`"Buku ini masih terbuka, tidak perlu dibuka kembali."`); tidak ada buku lain non-closed (`"Tutup shift lain terlebih dahulu sebelum membuka kembali buku ini."`); reset seperti TS; audit `REOPEN_BOOK`.

- [ ] **Step 4: Jalankan tes** — `node scripts/api-smoke.mjs --only=close && docker compose exec api php tests/php/run.php`

- [ ] **Step 5: Commit** (hanya bila diminta)

---

### Task 10: Laporan, pengaturan, audit log

**Files:**
- Create: `api/routes/reports.php`, `api/routes/settings.php`
- Modify: `api/index.php`, `api/lib/mappers.php`, `scripts/api-smoke.mjs`, `tests/php/run.php`

**Interfaces:**
- Produces: `reports.menu-sales` (GET `?bookId=` → array `{menuItemId,itemName,categoryName,quantitySold,totalRevenue}` urut `totalRevenue DESC`), `reports.ingredient-recon` (GET `?bookId=` → `{rows, opening, used, actual}`), `settings` (GET), `settings.save` (POST patch → `StoreSettingsRecord`), `audit-logs` (GET 300 terbaru).
- Produces: `map_settings(array $r): array` (default object bila baris tidak ada), `map_audit(array $r): array`.

- [ ] **Step 1: Tulis tes gagal**

Grup `reports`:
- `reports.menu-sales` setelah 2 transaksi → `quantitySold`/`totalRevenue` benar, urut menurun, angka number.
- `reports.ingredient-recon` → `opening`/`used`/`actual` array, `rows[].difference` number.
- `settings` GET tanpa baris (hapus baris uji) → default `{storeName:'Warung Mak Enot', qrisImageUrl:null}`.
- `settings.save` oleh kasir → 403; owner → 200 dan `updatedByUserId` terisi; audit `UPDATE_STORE_QRIS` muncul di `audit-logs` dengan gambar diredaksi `[image]`.

`tests/php/run.php`: `map_settings(['qris_image_url'=>null,...])` → `qrisImageUrl === null`, `updatedAtMs === null`.

- [ ] **Step 2–3: Implementasi**

- menu-sales: `SELECT ti.menu_item_id, ti.item_name_snapshot, ti.category_name_snapshot, SUM(ti.quantity) qty, SUM(ti.line_total) revenue FROM transaction_items ti JOIN transactions t ON t.id=ti.transaction_id WHERE t.daily_book_id=? AND t.status='paid' GROUP BY 1,2,3 ORDER BY revenue DESC`.
- ingredient-recon: ambil buku; `opening` decode; `used` = `merge_ingredient_qty` dari `ingredient_usage` semua transaksi `paid`; `actual` decode; `ingredient_reconciliation`.
- settings.save: `require_owner`; merge patch (hanya key yang dikenal), `updated_at_ms`, `updated_by_user_id`; upsert; audit dengan `qrisImageUrl` diganti `[image]`/`null` di before/after.
- audit-logs: `SELECT ... ORDER BY created_at_ms DESC LIMIT 300`, `beforeData`/`afterData` string/null.

- [ ] **Step 4: Jalankan tes** — `node scripts/api-smoke.mjs --only=reports && docker compose exec api php tests/php/run.php`

- [ ] **Step 5: Commit** (hanya bila diminta)

---

### Task 11: Rewrite data layer frontend + penyesuaian `hasPin`

**Files:**
- Create: `src/lib/api-client.ts`, `tests/api-client.test.ts`
- Modify: `src/lib/client-ledger.ts` (isi fungsi; tipe publik tetap)
- Modify: `src/app/page.tsx:859`, `src/app/page.tsx:2071-2075`, `src/app/page.tsx:2086-2094`
- Modify: `.env.example`
- Delete: `src/lib/firebase-client.ts`

**Interfaces:**
- Produces: `apiGet<T>(route: string, params?: Record<string, string|number>): Promise<T>`, `apiPost<T>(route: string, body?: unknown): Promise<T>`, `ApiError { code: string; status: number }`, `setApiSession({sessionId,role,expiresAtMs}|null)`, `getApiSession()`, `ApiErrorCode` union (`VALIDATION|UNAUTHORIZED|SESSION_EXPIRED|FORBIDDEN|NOT_FOUND|CONFLICT|RATE_LIMITED|SERVER|NETWORK`).
- `AppUserRecord`: `pinHash?: string | null`, `hasPin: boolean`.
- Retry: hanya GET, maks 2×, delay 300ms lalu 900ms, pada kegagalan jaringan / 502 / 503 / 504. POST tidak pernah diretry.

- [ ] **Step 1: Tulis tes gagal** `tests/api-client.test.ts` (vitest, mock `global.fetch`)
- `apiGet` mengirim header `X-Session-Id` bila sesi ada; tidak ada header bila null.
- Respons `{ok:false,code:'SESSION_EXPIRED',message:'Sesi berakhir. Masukkan PIN lagi.'}` → throw `ApiError` dengan `code==='SESSION_EXPIRED'`.
- `apiGet` retry 2× saat `fetch` melempar `TypeError` lalu sukses → 3 panggilan, hasil benar.
- `apiPost` **tidak** retry: `fetch` gagal sekali → 1 panggilan, throw `ApiError` code `NETWORK`.
- `humanizeError(new ApiError('SESSION_EXPIRED', ...))` → `'Sesi berakhir. Masukkan PIN lagi.'`.

- [ ] **Step 2: Jalankan, pastikan gagal** — `npx vitest run tests/api-client.test.ts`

- [ ] **Step 3: Implementasi `api-client.ts` + rewrite `client-ledger.ts`**

- `API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? 'http://localhost:8080'`.
- Setiap fungsi ledger memanggil route sesuai tabel di spec. Contoh pemetaan: `listCategories()` → `apiGet('categories')`; `saveCategory(actor,c)` → `apiPost('categories.save', c)`; `recordTransaction(actor,input)` → `apiPost('transactions.record', input)` (server menentukan `createdBy*` dari sesi — kirim `bookId` sebagai `bookId` sesuai payload Task 7).
- ID dibuat klien tetap dipertahankan: `recordTransaction` tidak lagi membuat `txId` sendiri? **Ya, tetap** — kirim `id: crypto.randomUUID()` di payload, karena server idempotent berdasarkan id (Review Focus #2).
- `loginWithPin`: panggil `login`, `setApiSession`, simpan juga `name`/`role`/`userId` di `SessionUser`; `record` dari server.
- `logoutClientSession`: `apiPost('logout')` (abaikan error) lalu `setApiSession(null)`.
- `watchDailyBooks`: `listDailyBooks()` langsung lalu `setTimeout` 5000; berhenti saat unsubscribe; `visibilitychange` → fetch segera bila `visible`; cegah tick tumpang tindih dengan flag.
- `humanizeError`: utamakan `ApiError.code` (`SESSION_EXPIRED`/`FORBIDDEN` → `"Sesi berakhir. Masukkan PIN lagi."`, `NETWORK` → pesan koneksi lama, `CONFLICT` → pesan bentrok lama), fallback regex lama.
- Hapus semua import `firebase/*` dan `getFs`.

- [ ] **Step 4: Sesuaikan `page.tsx` (hanya 3 titik)**

1. `hasPin: Boolean(u.pinHash)` → `hasPin: u.hasPin` (baris ~859).
2. Form edit user: bangun objek dengan spread kondisional agar `pinHash` **tidak dikirim** bila PIN tidak diubah:
   `...(userFormPin && /^\d{4,6}$/.test(userFormPin) ? { pinHash: await ledger.pinHashForUser(existing.id, userFormPin) } : {})`.
3. Form user baru: tambahkan `hasPin: true` pada objek `created` (server mengabaikannya; hanya untuk tipe).

- [ ] **Step 5: Jalankan verifikasi**

Run: `npx tsc --noEmit && npm test && npx next build`
Expected: semua lulus. `grep -r "firebase" src` → tidak ada hasil.

- [ ] **Step 6: Commit** (hanya bila diminta)

---

### Task 12: Migrasi data Firestore → MySQL

**Files:**
- Create: `scripts/migrate-firestore-to-mysql.mjs`
- Create: `scripts/verify-migration.mjs`
- Modify: `.env.example` (`FIREBASE_API_KEY`)

**Interfaces:**
- Produces: `node scripts/migrate-firestore-to-mysql.mjs --out migration/firestore.sql` → file SQL idempotent (`INSERT ... ON DUPLICATE KEY UPDATE`) untuk semua tabel + `counters` invoice, dan ringkasan ke stdout:
  `users=.. categories=.. menu_items=.. ingredients=.. daily_books=.. transactions=.. transaction_items=.. cash_movements=.. audit_logs=.. store_settings=.. counters=..`, `sum(total_amount)=..`, `sum(cash amount)=..`, `max(created_at_ms)=..`. Ringkasan juga ditulis ke `migration/summary.json`.
- Produces: flag `--from-json <file>` untuk membaca ekspor Firestore yang sudah ada (format `scripts/export-firestore.mjs`) tanpa memanggil REST — dipakai di uji lokal.
- Produces: `parseFirestoreValue(array $value): mixed` (diekspor untuk tes).
- Produces: `node scripts/verify-migration.mjs --api https://api.enot-warung.my.id` → membandingkan `migration/summary.json` dengan hasil API (`transactions.all` 3000, `audit-logs`, dll.) dan exit 1 bila berbeda. Untuk >3000 transaksi, verifikasi memakai SQL manual di phpMyAdmin (didokumentasikan di Task 13).

- [ ] **Step 1: Tulis tes gagal**

`tests/fixtures/firestore-values.json` berisi contoh dokumen REST (integerValue, booleanValue, nullValue, arrayValue, mapValue, timestampValue) + `tests/migrate-values.test.ts` memanggil `parseFirestoreValue()` (diekspor dari skrip) dan mengharapkan nilai JS yang benar. Tambahkan `sum` fixture.

- [ ] **Step 2: Implementasi ekspor**

- REST: `GET https://firestore.googleapis.com/v1/projects/enot-warung/databases/(default)/documents/{collection}?key=$FIREBASE_API_KEY&pageSize=300&pageToken=...`, ulangi sampai `nextPageToken` habis.
- Nama dokumen = segmen terakhir `doc.name`; `id` = nama itu.
- Mapping kolom: `users` (pin_hash ← `pinHash`), `categories`, `menu_items` (`recipe` JSON string), `ingredients`, `daily_books` (semua field, `opening_ingredients`/`actual_closing_ingredients` JSON), `transactions` (+ `ingredient_usage` JSON), `transaction_items`, `cash_movements`, `audit_logs`, `store_settings` (id `default`), `system_meta` → hanya dokumen `invoice_*` → `counters(id='invoice_<bookId>', value=seq)`.
- Boolean MySQL `1/0`; `null` → `NULL`; string di-escape (`'` → `''`, `\` → `\\`, newline → `\n`); JSON di-escape dengan aturan sama.
- Lewati `sessions`, `system_meta/wib_today`, `system_meta/active_book_lock`.
- Bila `counters invoice_*` tidak ada untuk buku yang punya transaksi, turunkan dari `MAX(CAST(SUBSTRING_INDEX(invoice_number,'-',-1) AS UNSIGNED))` per buku dan tulis ke file SQL (`INSERT ... SELECT`).
- Tulis header `SET NAMES utf8mb4;` dan bungkus dalam satu transaksi (`START TRANSACTION; ... COMMIT;`).

- [ ] **Step 3: Implementasi verifikasi**

`verify-migration.mjs`: login owner, ambil `transactions.all` + `audit-logs`, hitung jumlah & total; bandingkan dengan ringkasan JSON yang disimpan skrip migrasi ke `migration/summary.json`. Cetak `OK`/`MISMATCH`.

- [ ] **Step 4: Uji di lokal**

Buat `tests/fixtures/firestore-export-sample.json` berisi 1 user, 1 buku, 2 transaksi, 1 item, 1 kas, 1 audit; jalankan `node scripts/migrate-firestore-to-mysql.mjs --from-json tests/fixtures/firestore-export-sample.json --out /tmp/sample.sql`. Reset DB uji (`docker compose exec -T db mysql -uroot -proot -e 'DROP DATABASE IF EXISTS enot; CREATE DATABASE enot;'`, lalu import `db/schema.sql`), import `/tmp/sample.sql`:

```bash
docker compose exec -T db mysql -uroot -proot enot < /tmp/sample.sql
docker compose exec -T db mysql -uroot -proot -N -e "SELECT COUNT(*) FROM enot.transactions; SELECT SUM(total_amount) FROM enot.transactions;"
```

Lalu cek jumlah baris = jumlah di fixture dan `SUM(total_amount)` = ringkasan skrip.

- [ ] **Step 5: Commit** (hanya bila diminta)

---

### Task 13: Bersihkan RTDB, dokumentasi, konfigurasi deploy

**Files:**
- Delete: `database.rules.json`, `src/lib/rtdb-utils.ts`, `tests/rtdb-utils.test.ts`, `scripts/emulator-dev.sh`, `scripts/import-to-emulator.mjs`, `src/lib/firebase-client.ts` (bila belum)
- Modify: `firebase.json` (hapus blok `database` + `emulators`), `package.json` (hapus script `emulator*`, hapus dependency `firebase`), `package-lock.json`
- Modify: `AGENTS.md`, `docs/DOKUMENTASI.md`
- Create: `deploy/enot-api-config.sample.php`
- Modify: `docs/superpowers/specs/2026-10-27-rtdb-cutover-design.md` (tandai dibatalkan)

**Interfaces:**
- Produces: `deploy/enot-api-config.sample.php` mengembalikan `['db'=>['host'=>'localhost','name'=>'cpuser_enot','user'=>'cpuser_enot','pass'=>'...','port'=>3306], 'allowed_origins'=>['https://enot-warung.web.app']]`.

- [ ] **Step 1: Hapus kode RTDB & dependensi**

Run: `npm uninstall firebase` (lockfile ikut), lalu `npx tsc --noEmit && npm test` → tidak boleh ada referensi `firebase/database`.

- [ ] **Step 2: Tulis dokumentasi deploy**

`AGENTS.md` bagian Deploy & Arsitektur: frontend Firebase Hosting, API PHP di `https://api.enot-warung.my.id`, DB MySQL cPanel, perintah upload `api/`, import `db/schema.sql`, build `NEXT_PUBLIC_API_BASE`, cara membuat `enot-api-config.php`, dan catatan `firestore.rules` baca-saja.

- [ ] **Step 3: Verifikasi build**

Run: `npx tsc --noEmit && npm test && npx next build`
Expected: lulus; `out/` tidak memuat kode Firebase.

- [ ] **Step 4: Commit** (hanya bila diminta)

---

### Task 14: Uji staging menyeluruh + checklist cutover produksi

**Files:**
- Modify: `scripts/api-smoke.mjs` (grup `full`)
- Create: `docs/DEPLOY-SELFHOST.md`

**Interfaces:**
- Produces: `node scripts/api-smoke.mjs --full --base=https://api-staging.enot-warung.my.id` menjalankan semua grup berurutan dan mereset state uji di awal (buka shift baru, dsb.).

- [ ] **Step 1: Siapkan staging**

Buat subdomain `api-staging.enot-warung.my.id` (docroot `public_html/api-staging`), DB `enot_staging`, import `db/schema.sql`, upload `api/`, konfigurasi terpisah. Seed user uji: jalankan `node scripts/seed-dev.mjs --sql` (cetak SQL), lalu import hasilnya lewat phpMyAdmin ke `enot_staging` — staging tidak bisa diakses dari Docker lokal.

- [ ] **Step 2: Jalankan smoke penuh**

Run: `node scripts/api-smoke.mjs --full --base=https://api-staging.enot-warung.my.id`
Expected: semua `PASS`, exit 0.

- [ ] **Step 3: Uji browser di staging**

Build dengan `NEXT_PUBLIC_API_BASE=https://api-staging.enot-warung.my.id` ke project Firebase staging/preview (atau `npx serve out` + origin `http://localhost:3000`), lalu uji manual: login PIN, buka shift, transaksi cash/QRIS, cetak struk Bluetooth, kas, ajukan tutup, konfirmasi, laporan, rekap, ganti PIN user.

- [ ] **Step 4: Tulis `docs/DEPLOY-SELFHOST.md`**

Checklist berurutan: backup (`scripts/backup.sh` + export JSON), ekspor delta Firestore tepat sebelum cutover, import, verifikasi `verify-migration.mjs`, set `firestore.rules` baca-saja, build & deploy Hosting, uji produksi, pantau `error_log`. Cantumkan cara rollback (redeploy build lama + perbaiki API/MySQL).

- [ ] **Step 5: Cutover produksi** (dijalankan hanya setelah Step 2–4 lulus dan user setuju)

Run: `npx next build && firebase deploy --only hosting --project enot-warung`, lalu `node scripts/api-smoke.mjs --full --base=https://api.enot-warung.my.id`.
Expected: `PASS` semua; PWA di `enot-warung.web.app` login dan bertransaksi normal.

- [ ] **Step 6: Commit** (hanya bila diminta)

```bash
git add docs/DEPLOY-SELFHOST.md scripts/api-smoke.mjs
git commit -m "docs: self-host deploy and cutover runbook"
```

---

## Catatan eksekusi

- Urutan wajib: Task 1–10 (API) sebelum Task 11 (frontend), karena smoke test frontend butuh endpoint.
- Task 12 boleh paralel dengan Task 5–10 (skrip migrasi hanya membaca Firestore), tetapi verifikasi impor butuh skema Task 1.
- Task 13 setelah Task 11 dan 12.
- Task 14 terakhir; cutover produksi tidak dijalankan tanpa persetujuan eksplisit user.
