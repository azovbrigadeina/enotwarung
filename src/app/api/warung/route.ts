// src/app/api/warung/route.ts
import { SessionPayload, verifySessionToken } from '@/domain/auth/crypto';
import {
  AUTH_SECRET,
  buildFoodIllustrationDataUri,
  getWarungApp,
  WARUNG_ICON_PRESETS,
  todayInJakarta,
} from '@/server/warung-store';

function extractTokenFromRequest(req: Request): string | null {
  const authHeader = req.headers.get('authorization');
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookieHeader = req.headers.get('cookie');
  if (cookieHeader) {
    const parts = cookieHeader.split(';').map((p) => p.trim());
    for (const part of parts) {
      if (part.startsWith('warung_session=')) {
        return decodeURIComponent(part.slice('warung_session='.length));
      }
    }
  }
  return null;
}

async function resolveSessionUser(req: Request): Promise<SessionPayload | null> {
  const token = extractTokenFromRequest(req);
  if (!token) return null;
  try {
    return await verifySessionToken(token, AUTH_SECRET);
  } catch {
    return null;
  }
}

function resolveMenuImageUrl(rawImage: string, menuName: string): string {
  const trimmed = rawImage.trim();
  if (
    trimmed.startsWith('data:image/') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('/')
  ) {
    return trimmed;
  }
  return buildFoodIllustrationDataUri(trimmed || '🍲', menuName || 'Menu Warung');
}

/** Parse integer uang dari body; tolak NaN/desimal/negatif. */
function parseMoney(value: unknown, fallback = 0): number {
  if (value === undefined || value === null) return fallback;
  const num = Number(value);
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < 0) {
    throw new Error('Nominal uang tidak valid.');
  }
  return num;
}

function unauthorized() {
  return Response.json(
    {
      error:
        'Sesi dikunci otomatis demi keamanan. Masukkan PIN untuk melanjutkan.',
    },
    { status: 401 }
  );
}

export async function GET(req: Request): Promise<Response> {
  try {
    const app = await getWarungApp();
    const user = await resolveSessionUser(req);
    if (!user) return unauthorized();

    const url = new URL(req.url);
    const requestedBookId = url.searchParams.get('bookId');

    const books = await app.ledger.listAllBooks();
    const activeOpenBook = await app.ledger.getActiveOpenBook();
    const latestBook = books[books.length - 1] ?? null;

    // Cashier is strictly scoped to today's active/latest book; Owner can inspect any book
    const currentBook =
      user.role === 'owner'
        ? (requestedBookId
            ? await app.ledger.getBookById(requestedBookId)
            : undefined) ??
          activeOpenBook ??
          latestBook
        : activeOpenBook ?? latestBook;

    const allBookTransactions = currentBook
      ? (await app.ledger.listTransactions(currentBook.id)).reverse()
      : [];

    const cashMovements = currentBook
      ? (await app.ledger.listCashMovements(currentBook.id)).reverse()
      : [];

    const isOwner = user.role === 'owner';

    return Response.json({
      user,
      idleTimeoutMinutes: Number(process.env.IDLE_TIMEOUT_MINUTES ?? 3),
      storeSettings: await app.getStoreSettings(),
      iconPresets: WARUNG_ICON_PRESETS,
      categories: await app.catalog.listCategories(),
      activeMenu: await app.catalog.listActiveMenuForPos(),
      allMenu: isOwner ? await app.listAllMenuItems() : [],
      users: isOwner ? await app.listUsersForOwner(user) : [],
      books: isOwner ? books : currentBook ? [currentBook] : [],
      currentBook,
      // For Cashier: only today's running transactions; for Owner: full history & details
      transactions: allBookTransactions,
      cashMovements,
      menuSalesReport: currentBook
        ? await app.ledger.getMenuSalesReport(currentBook.id)
        : [],
      auditLogs: isOwner ? await app.listCombinedAuditLogs() : [],
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Terjadi kesalahan server.';
    return Response.json({ error: message }, { status: 500 });
  }
}

export async function POST(req: Request): Promise<Response> {
  try {
    const app = await getWarungApp();
    const body = await req.json();
    const action = String(body.action ?? '');

    if (action === 'loginPin') {
      const pin = String(body.pin ?? '');
      const clientKey =
        req.headers.get('x-forwarded-for') ?? 'warung-pos-terminal';
      const result = await app.auth.loginWithPin(pin, clientKey);
      return Response.json(result, {
        status: 200,
        headers: {
          'Set-Cookie': `warung_session=${encodeURIComponent(result.token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200`,
        },
      });
    }

    if (action === 'loginEmail') {
      const email = String(body.email ?? '');
      const password = String(body.password ?? '');
      const result = await app.auth.loginWithEmail(email, password);
      return Response.json(result, {
        status: 200,
        headers: {
          'Set-Cookie': `warung_session=${encodeURIComponent(result.token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200`,
        },
      });
    }

    if (action === 'logout') {
      return Response.json(
        { ok: true },
        {
          status: 200,
          headers: {
            'Set-Cookie':
              'warung_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0',
          },
        }
      );
    }

    const user = await resolveSessionUser(req);
    if (!user) return unauthorized();

    if (action === 'openBook') {
      const bookDate = String(body.bookDate ?? '') || todayInJakarta();
      const openingCashAmount = parseMoney(body.openingCashAmount, 0);
      const book = await app.ledger.openDailyBook(user, {
        bookDate,
        openingCashAmount,
      });
      return Response.json({ book });
    }

    if (action === 'checkout') {
      const transaction = await app.ledger.recordTransaction(user, {
        bookId: String(body.bookId ?? ''),
        paymentMethod: body.paymentMethod === 'qris' ? 'qris' : 'cash',
        paidAmount: parseMoney(body.paidAmount, 0),
        items: Array.isArray(body.items) ? body.items : [],
        notes: body.notes ? String(body.notes) : undefined,
      });
      return Response.json({ transaction });
    }

    if (action === 'cancelTransaction') {
      const transaction = await app.ledger.cancelTransaction(user, {
        transactionId: String(body.transactionId ?? ''),
        cancelReason: String(body.cancelReason ?? ''),
      });
      return Response.json({ transaction });
    }

    if (action === 'recordCashMovement') {
      const movement = await app.ledger.recordCashMovement(user, {
        bookId: String(body.bookId ?? ''),
        type: body.type === 'cash_in' ? 'cash_in' : 'cash_out',
        source: body.source === 'qris_bank' ? 'qris_bank' : 'cash_drawer',
        category: body.category ?? 'belanja_bahan',
        amount: parseMoney(body.amount, 0),
        notes: String(body.notes ?? ''),
      });
      return Response.json({ movement });
    }

    if (action === 'closeBook') {
      const book = await app.ledger.closeDailyBook(user, {
        bookId: String(body.bookId ?? ''),
        actualCashCounted: parseMoney(body.actualCashCounted, 0),
        actualQrisCounted: parseMoney(body.actualQrisCounted, 0),
        closingNotes: body.closingNotes ? String(body.closingNotes) : undefined,
      });
      return Response.json({ book });
    }

    if (action === 'reopenBook') {
      const book = await app.ledger.reopenDailyBook(user, {
        bookId: String(body.bookId ?? ''),
        reason: String(body.reason ?? ''),
      });
      return Response.json({ book });
    }

    if (action === 'createCategory') {
      const category = await app.catalog.createCategory(user, {
        name: String(body.name ?? ''),
        sortOrder: Number(body.sortOrder ?? 10),
      });
      return Response.json({ category });
    }

    if (action === 'updateCategory') {
      const category = await app.catalog.updateCategory(user, String(body.id ?? ''), {
        name: body.name !== undefined ? String(body.name) : undefined,
        sortOrder:
          body.sortOrder !== undefined ? Number(body.sortOrder) : undefined,
        isActive:
          body.isActive !== undefined ? Boolean(body.isActive) : undefined,
      });
      return Response.json({ category });
    }

    if (action === 'createMenuItem') {
      const name = String(body.name ?? '').trim();
      const rawImage = String(body.imageUrl ?? '').trim();
      const imageUrl = resolveMenuImageUrl(rawImage, name);
      const menuItem = await app.catalog.createMenuItem(user, {
        categoryId: String(body.categoryId ?? ''),
        name,
        imageUrl,
        salePrice: parseMoney(body.salePrice, 0),
        sortOrder: Number(body.sortOrder ?? 10),
      });
      return Response.json({ menuItem });
    }

    if (action === 'updateMenuItem') {
      const id = String(body.id ?? body.itemId ?? '');
      const existing = (await app.catalog.getMenuItemById(id)).item;
      const nextName =
        body.name !== undefined ? String(body.name).trim() : existing.name;
      const patch: Partial<{
        name: string;
        categoryId: string;
        imageUrl: string | null;
        salePrice: number;
        isActive: boolean;
      }> = {};
      if (body.name !== undefined) patch.name = nextName;
      if (body.categoryId !== undefined)
        patch.categoryId = String(body.categoryId);
      if (body.salePrice !== undefined)
        patch.salePrice = parseMoney(body.salePrice, existing.salePrice);
      if (body.isActive !== undefined) patch.isActive = Boolean(body.isActive);
      const rawImageInput = body.imageUrl ?? body.iconPreset;
      if (rawImageInput !== undefined) {
        const raw = String(rawImageInput ?? '').trim();
        patch.imageUrl = resolveMenuImageUrl(raw, nextName);
      }
      const menuItem = await app.catalog.updateMenuItem(user, id, patch);
      return Response.json({ menuItem, item: menuItem });
    }

    if (action === 'updateStoreSettings') {
      const storeSettings = await app.updateStoreSettings(user, {
        storeName:
          body.storeName !== undefined ? String(body.storeName) : undefined,
        qrisMerchantName:
          body.qrisMerchantName !== undefined
            ? String(body.qrisMerchantName)
            : undefined,
        qrisNmid:
          body.qrisNmid !== undefined ? String(body.qrisNmid) : undefined,
        qrisImageUrl:
          body.qrisImageUrl !== undefined
            ? body.qrisImageUrl
              ? String(body.qrisImageUrl)
              : null
            : undefined,
      });
      return Response.json({ storeSettings });
    }

    if (action === 'createUser') {
      const created = await app.auth.createUser(user, {
        name: String(body.name ?? ''),
        role: body.role === 'owner' ? 'owner' : 'cashier',
        pin: body.pin ? String(body.pin) : undefined,
        email: body.email ? String(body.email) : null,
        password: body.password ? String(body.password) : null,
      });
      await app.recordSystemAuditLog(
        user,
        'CREATE_USER',
        'User',
        created.id,
        null,
        created
      );
      return Response.json({ user: created });
    }

    if (action === 'updateUser') {
      const targetId = String(body.id ?? body.userId ?? '');
      const updated = await app.auth.updateUser(user, targetId, {
        name: body.name !== undefined ? String(body.name) : undefined,
        role:
          body.role !== undefined
            ? body.role === 'owner'
              ? 'owner'
              : 'cashier'
            : undefined,
        pin: body.pin !== undefined ? String(body.pin) : undefined,
        email:
          body.email !== undefined
            ? body.email
              ? String(body.email)
              : null
            : undefined,
        password:
          body.password !== undefined ? String(body.password) : undefined,
        isActive:
          body.isActive !== undefined ? Boolean(body.isActive) : undefined,
      });
      await app.recordSystemAuditLog(
        user,
        'UPDATE_USER',
        'User',
        updated.id,
        null,
        updated
      );
      return Response.json({ user: updated });
    }

    return Response.json(
      { error: `Aksi '${action}' tidak dikenali.` },
      { status: 400 }
    );
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Permintaan tidak dapat diproses.';
    return Response.json({ error: message }, { status: 400 });
  }
}
