'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  IdleTimeoutProvider,
  useIdleTimeout,
} from '@/components/IdleTimeoutProvider';
import * as ledger from '@/lib/client-ledger';
import { bookStatusSignature, booksNeedRefetch, upsertById } from '@/lib/ledger-state';
import {
  ingredientReconciliationFromBook,
  menuSalesReportFromTransactions,
} from '@/lib/book-summary';
import { APP_VERSION } from '@/app/version';
import { isExpenseMovement } from '@/domain/accounting-math';
import type { SessionUser } from '@/lib/client-ledger';
import type { IngredientReconRow } from '@/domain/ingredient-math';
import { closingCountsFromInput } from '@/domain/ingredient-math';
import {
  buildFoodIllustrationDataUri,
  WARUNG_ICON_PRESETS,
} from '@/lib/icon-presets';
import {
  buildEscPos,
  isBluetoothPrintingSupported,
  printEscPosViaBluetooth,
  wrapAddress,
} from '@/lib/escpos';

type PublicUserSummary = {
  id: string;
  name: string;
  role: 'owner' | 'cashier';
  email: string | null;
  hasPin: boolean;
  isActive: boolean;
};

type StoreSettings = {
  storeName: string;
  storeAddress: string;
  qrisMerchantName: string;
  qrisNmid: string;
  qrisImageUrl: string | null;
  updatedAt: string | null;
};

interface CategoryItem {
  id: string;
  name: string;
  sortOrder: number;
  isActive: boolean;
}

interface MenuItem {
  id: string;
  categoryId: string;
  categoryName?: string;
  name: string;
  imageUrl: string | null;
  salePrice: number;
  sortOrder: number;
  isActive: boolean;
  recipe?: ledger.RecipeEntry[];
}

type DailyBook = {
  id: string;
  bookDate: string;
  shiftLabel: string;
  cashierUserId: string;
  cashierName: string;
  status: 'menunggu_owner' | 'open' | 'menunggu_konfirmasi' | 'closed';
  openedByUserId: string;
  openedAtMs: number;
  openingCashAmount: number;
  closedByUserId: string | null;
  closedAtMs: number | null;
  submittedByUserId: string | null;
  submittedAtMs: number | null;
  rejectionReason: string | null;
  expectedCashAmount: number;
  actualCashCounted: number | null;
  cashDifference: number | null;
  expectedQrisAmount: number;
  actualQrisCounted: number | null;
  qrisDifference: number | null;
  totalSalesAmount: number;
  totalExpenseAmount: number;
  netIncomeAmount: number;
  closingNotes: string | null;
};

type TransactionItem = {
  id: string;
  menuItemId: string;
  categoryNameSnapshot: string;
  itemNameSnapshot: string;
  unitPriceSnapshot: number;
  quantity: number;
  lineTotal: number;
};

type TransactionRecord = {
  id: string;
  dailyBookId: string;
  invoiceNumber: string;
  createdByUserId: string;
  createdByName: string;
  status: 'paid' | 'cancelled';
  paymentMethod: 'cash' | 'qris';
  totalAmount: number;
  paidAmount: number;
  changeAmount: number;
  notes: string | null;
  createdAt: string;
  cancelledAt: string | null;
  cancelledByUserId: string | null;
  cancelReason: string | null;
  items: TransactionItem[];
};

type CashMovementRecord = {
  id: string;
  dailyBookId: string;
  type: 'cash_in' | 'cash_out';
  source: 'cash_drawer' | 'qris_bank';
  category: 'belanja_bahan' | 'operasional' | 'modal_tambahan' | 'lainnya';
  amount: number;
  notes: string;
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
};

interface MenuSalesRow {
  menuItemId: string;
  itemName: string;
  categoryName: string;
  quantitySold: number;
  totalRevenue: number;
}

type AuditLogEntry = {
  id: string;
  actorUserId: string;
  actorName: string;
  action: string;
  entityType: string;
  entityId: string;
  beforeData: string | null;
  afterData: string | null;
  createdAt: string;
};

interface CartEntry {
  menuItemId: string;
  name: string;
  categoryName: string;
  unitPrice: number;
  imageUrl: string | null;
  quantity: number;
}

type ActiveTabKey =
  | 'owner'
  | 'menu_mgmt'
  | 'settings_users'
  | 'pos'
  | 'today_tx'
  | 'cash'
  | 'closing'
  | 'guide';

const DRAFT_CART_STORAGE_KEY = 'warung_mak_enot_draft_cart_v1';

const STORE_ADDRESS = 'Jl. Lintas Jambi - Palembang, Desa Pondok Meja';

/** Label kategori singkat utk chip POS: buang prefix umum & singkat. */
function shortCategory(name: string): string {
  return name
    .replace(/^Minuman Saset \/ Instan$/i, 'Saset/Instan')
    .replace(/^Minuman Suplemen \/ Energi$/i, 'Suplemen')
    .replace(/^Menu Sarapan \/ Nasi & Lontong$/i, 'Sarapan/Lontong')
    .replace(/^Pecel & Olahan Ayam\/Bebek\/Lele$/i, 'Pecel/Ayam/Bebek/Lele')
    .replace(/^Minuman /i, '')
    .replace(/^Ekstra /i, '');
}

function formatRupiah(amount: number): string {
  const sign = amount < 0 ? '- ' : '';
  return `${sign}Rp ${Math.abs(amount).toLocaleString('id-ID')}`;
}

/** Tampilan input dengan pemisah ribuan: 5000 -> "5.000" */
function formatThousands(value: string): string {
  const digits = value.replace(/\D/g, '');
  if (!digits) return '';
  return Number(digits).toLocaleString('id-ID');
}

/** Ambil hanya digit dari input terformat (mis. "5.000" -> "5000"). */
function parseDigits(value: string): string {
  return value.replace(/\D/g, '');
}

function formatTimer(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatTimeShort(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString('id-ID', {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

async function compressImageFileToDataUri(
  file: File,
  maxWidth = 640,
  maxHeight = 640
): Promise<string> {
  // Batasi ukuran mentah: Firestore dokumen max ~1MB, base64 menambah ~33%.
  const MAX_RAW_BYTES = 5 * 1024 * 1024; // 5MB
  if (file.size > MAX_RAW_BYTES) {
    throw new Error('Ukuran gambar maksimal 5 MB. Pilih gambar yang lebih kecil.');
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Gagal membaca file gambar.'));
    reader.onload = () => {
      const resultStr = String(reader.result ?? '');
      if (typeof Image === 'undefined') {
        resolve(resultStr);
        return;
      }
      const img = new Image();
      img.onerror = () => resolve(resultStr);
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let { width, height } = img;
        if (width > maxWidth || height > maxHeight) {
          const ratio = Math.min(maxWidth / width, maxHeight / height);
          width = Math.round(width * ratio);
          height = Math.round(height * ratio);
        }
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(resultStr);
          return;
        }
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      };
      img.src = resultStr;
    };
    reader.readAsDataURL(file);
  });
}

function setupDialogLightDismissFallback(dialog: HTMLDialogElement | null) {
  if (!dialog) return;
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const handler = (event: MouseEvent) => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const isDialogContent =
        rect.top <= event.clientY &&
        event.clientY <= rect.top + rect.height &&
        rect.left <= event.clientX &&
        event.clientX <= rect.left + rect.width;
      if (isDialogContent) return;
      dialog.close();
    };
    dialog.addEventListener('click', handler);
    return () => dialog.removeEventListener('click', handler);
  }
}

function resolveMenuImage(rawImage: string, menuName: string): string {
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

function HeaderSessionBar({
  user,
  storeName,
  currentBook,
  onLogoutClick,
}: {
  user: SessionUser;
  storeName: string;
  currentBook: DailyBook | null;
  onLogoutClick: () => void;
}) {
  const { remainingSeconds, lockNow } = useIdleTimeout();

  return (
    <header className="sticky top-0 z-30 border-b border-[#E2E8F0] bg-[#FFFFFF]/95 backdrop-blur">
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-2 px-3 py-1.5 sm:px-4">
        {/* Left: Compact Brand + Status in a single compact block */}
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#EA580C] text-base text-white shadow-sm">
            🍲
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h1 className="truncate text-sm font-extrabold tracking-tight text-[#0F172A] sm:text-base">
                {storeName}
              </h1>
              {currentBook && (
                <span
                  className={`inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none ${
                    currentBook.status === 'open'
                      ? 'bg-emerald-50 text-[#16A34A]'
                      : 'bg-slate-100 text-[#475569]'
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      currentBook.status === 'open'
                        ? 'bg-[#16A34A]'
                        : 'bg-[#475569]'
                    }`}
                  />
                  {currentBook.status === 'open' ? 'Aktif' : 'Tutup'}
                </span>
              )}
            </div>
            <p className="truncate text-[10px] font-medium leading-tight text-[#475569]">
              <span
                className={`font-bold ${
                  user.role === 'owner' ? 'text-[#EA580C]' : 'text-[#2563EB]'
                }`}
              >
                {user.role === 'owner' ? 'Owner' : 'Kasir'}
              </span>{' '}
              • {user.name}
              {currentBook ? ` • ${currentBook.bookDate}` : ''}
            </p>
          </div>
        </div>

        {/* Right: Compact Timer + Lock + Logout */}
        <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
          <div
            className="tabular-nums flex h-8 items-center gap-1 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2 text-[11px] font-semibold text-[#475569]"
            title="Waktu tersisa sebelum layar dikunci otomatis (Auto-Logout)"
          >
            <span className="text-[10px]">🔒</span>
            <span
              className={`font-extrabold ${
                remainingSeconds <= 30 ? 'text-[#DC2626]' : 'text-[#0F172A]'
              }`}
            >
              {formatTimer(remainingSeconds)}
            </span>
          </div>

          <button
            type="button"
            onClick={() =>
              lockNow(
                'Sesi dikunci otomatis demi keamanan. Masukkan PIN untuk melanjutkan.'
              )
            }
            className="flex h-8 items-center justify-center rounded-lg border border-[#E2E8F0] bg-white px-2.5 text-[11px] font-bold text-[#0F172A] active:scale-95 hover:bg-slate-100"
          >
            Kunci
          </button>

          <button
            type="button"
            onClick={onLogoutClick}
            className="flex h-8 items-center justify-center rounded-lg bg-[#DC2626] px-2.5 text-[11px] font-bold text-white active:scale-95 hover:bg-red-700"
          >
            Keluar
          </button>
        </div>
      </div>
    </header>
  );
}

export default function WarungMakEnotPage() {
  const [user, setUser] = useState<SessionUser | null>(null);

  // Login screen state (NO hardcoded credentials or demo hints)
  const [pinInput, setPinInput] = useState<string>('');
  const [authBanner, setAuthBanner] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);

  // App data state
  const [activeTab, setActiveTab] = useState<ActiveTabKey>('pos');
  const [storeSettings, setStoreSettings] = useState<StoreSettings>({
    storeName: 'Warung Mak Enot',
    storeAddress: STORE_ADDRESS,
    qrisMerchantName: 'WARUNG MAK ENOT',
    qrisNmid: '',
    qrisImageUrl: null,
    updatedAt: null,
  });
  const iconPresets = WARUNG_ICON_PRESETS;
  const [categories, setCategories] = useState<CategoryItem[]>([]);
  const [activeMenu, setActiveMenu] = useState<MenuItem[]>([]);
  const [allMenu, setAllMenu] = useState<MenuItem[]>([]);
  const [usersList, setUsersList] = useState<PublicUserSummary[]>([]);
  const [currentBook, setCurrentBook] = useState<DailyBook | null>(null);
  const [transactions, setTransactions] = useState<TransactionRecord[]>([]);
  const [allTransactions, setAllTransactions] = useState<TransactionRecord[]>([]);
  const [allCashMovements, setAllCashMovements] = useState<CashMovementRecord[]>([]);
  const [txFilter, setTxFilter] = useState<{
    day: string;
    month: string;
    year: string;
  }>(() => {
    const now = new Date();
    return {
      day: String(now.getDate()),
      month: String(now.getMonth() + 1),
      year: String(now.getFullYear()),
    };
  });
  const [txFilterLoading, setTxFilterLoading] = useState<boolean>(false);
  // Status tombol "Segarkan" (anti tekan ganda) + waktu data terakhir dimuat.
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  // Filter rekap penjualan per menu (default: semua waktu)
  const [salesReportFilter, setSalesReportFilter] = useState<{
    day: string;
    month: string;
    year: string;
  }>(() => {
    const now = new Date();
    return {
      day: String(now.getDate()),
      month: String(now.getMonth() + 1),
      year: String(now.getFullYear()),
    };
  });
  const [cashMovements, setCashMovements] = useState<CashMovementRecord[]>([]);
  const [menuSalesReport, setMenuSalesReport] = useState<MenuSalesRow[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);

  // POS state
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('ALL');
  const [cart, setCart] = useState<CartEntry[]>([]);
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'qris'>('cash');
  const [paidAmountInput, setPaidAmountInput] = useState<string>('');
  const [posNotice, setPosNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [lastReceipt, setLastReceipt] = useState<TransactionRecord | null>(
    null
  );

  // Open Book state
  const [newBookDate, setNewBookDate] = useState<string>(() =>
    ledger.todayInJakarta()
  );
  const [openingCashInput, setOpeningCashInput] = useState<string>('');
  const [openingIngredientsInput, setOpeningIngredientsInput] = useState<
    Record<string, string>
  >({});
  const [newBookCashierId, setNewBookCashierId] = useState<string>('');
  const [newBookShiftLabel, setNewBookShiftLabel] = useState<string>('');

  // Cash Movement state
  const [movementType, setMovementType] = useState<'cash_out' | 'cash_in'>(
    'cash_out'
  );
  const [movementSource, setMovementSource] = useState<
    'cash_drawer' | 'qris_bank'
  >('cash_drawer');
  const [movementCategory, setMovementCategory] = useState<
    'belanja_bahan' | 'operasional' | 'modal_tambahan' | 'lainnya'
  >('belanja_bahan');
  const [movementAmount, setMovementAmount] = useState<string>('');
  const [movementNotes, setMovementNotes] = useState<string>('');
  const [cashFeedback, setCashFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Closing Book state
  const [actualCashInput, setActualCashInput] = useState<string>('');
  const [actualQrisInput, setActualQrisInput] = useState<string>('');
  const [closingNotesInput, setClosingNotesInput] = useState<string>('');
  // Hitungan fisik bahan saat tutup shift: ingredientId -> qty string mentah
  const [actualIngredientsInput, setActualIngredientsInput] = useState<
    Record<string, string>
  >({});
  const [ingredientRecon, setIngredientRecon] = useState<IngredientReconRow[]>(
    []
  );
  const [reopenReasonInput, setReopenReasonInput] = useState<string>('');
  const [rejectCloseReasonInput, setRejectCloseReasonInput] = useState<string>('');
  // Shift yang diajukan kasir & menunggu konfirmasi owner (untuk badge/notif)
  const [pendingCloseShifts, setPendingCloseShifts] = useState<DailyBook[]>([]);
  const [newVersionAvailable, setNewVersionAvailable] = useState(false);
  const [closingFeedback, setClosingFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Owner Editable Menu & Category Management state
  const [editingMenuId, setEditingMenuId] = useState<string | null>(null);
  const [menuFormName, setMenuFormName] = useState<string>('');
  const [menuFormCategoryId, setMenuFormCategoryId] = useState<string>('');
  const [menuFormPrice, setMenuFormPrice] = useState<string>('');
  const [menuFormImageMode, setMenuFormImageMode] = useState<'preset' | 'upload'>('preset');
  const [menuFormPresetEmoji, setMenuFormPresetEmoji] = useState<string>('🍲');
  const [menuFormUploadedDataUri, setMenuFormUploadedDataUri] = useState<string | null>(null);
  const [newCategoryName, setNewCategoryName] = useState<string>('');
  // Pencarian katalog di tab Menu & Harga (owner)
  const [menuCatalogSearch, setMenuCatalogSearch] = useState<string>('');
  const [menuCatalogCategory, setMenuCatalogCategory] = useState<string>('ALL');
  const [menuCatalogStatus, setMenuCatalogStatus] = useState<
    'ALL' | 'active' | 'inactive'
  >('ALL');
  const [menuFeedback, setMenuFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Owner Kelola Bahan Baku & Mapping Resep state
  const [ingredients, setIngredients] = useState<ledger.IngredientRecord[]>([]);
  const [ingredientForm, setIngredientForm] = useState<{
    name: string;
    unit: ledger.IngredientRecord['unit'];
  }>({ name: '', unit: 'pcs' });
  const [mappingIngredientId, setMappingIngredientId] = useState<string | null>(
    null
  );
  const [mappingDraft, setMappingDraft] = useState<Record<string, string>>({});
  const [mappingChecked, setMappingChecked] = useState<Record<string, boolean>>(
    {}
  );
  // Snapshot id menu aktif saat bahan dipilih: mapping hanya menyentuh menu
  // ini, menu yang muncul belakangan tidak pernah kehilangan entry resepnya.
  const [mappingSnapshotMenuIds, setMappingSnapshotMenuIds] = useState<
    string[]
  >([]);
  const [ingredientFeedback, setIngredientFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Owner Store QRIS Upload & Role User Management state
  const [qrisMerchantInput, setQrisMerchantInput] = useState<string>('WARUNG MAK ENOT');
  const [storeAddressInput, setStoreAddressInput] =
    useState<string>(STORE_ADDRESS);
  const [qrisNmidInput, setQrisNmidInput] = useState<string>('');
  const [qrisPreviewDataUri, setQrisPreviewDataUri] = useState<string | null>(null);
  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [userFormName, setUserFormName] = useState<string>('');
  const [userFormRole, setUserFormRole] = useState<'cashier' | 'owner'>('cashier');
  const [userFormPin, setUserFormPin] = useState<string>('');
  const [userFormEmail, setUserFormEmail] = useState<string>('');
  const [settingsFeedback, setSettingsFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Owner Dashboard feedback & Cancel Transaction state
  const [ownerFeedback, setOwnerFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [cancelTargetTx, setCancelTargetTx] =
    useState<TransactionRecord | null>(null);
  const [cancelReasonInput, setCancelReasonInput] = useState<string>('');

  // Native <dialog> refs & session lifecycle refs
  const closeBookDialogRef = useRef<HTMLDialogElement | null>(null);
  const cancelTxDialogRef = useRef<HTMLDialogElement | null>(null);
  const qrisCustomerDialogRef = useRef<HTMLDialogElement | null>(null);
  const receiptDialogRef = useRef<HTMLDialogElement | null>(null);
  const [receiptTx, setReceiptTx] = useState<TransactionRecord | null>(null);
  const checkoutPanelRef = useRef<HTMLElement | null>(null);
  const isLoggingOutRef = useRef<boolean>(false);

  useEffect(() => {
    const cleanupClose = setupDialogLightDismissFallback(
      closeBookDialogRef.current
    );
    const cleanupCancel = setupDialogLightDismissFallback(
      cancelTxDialogRef.current
    );
    const cleanupQris = setupDialogLightDismissFallback(
      qrisCustomerDialogRef.current
    );
    const cleanupReceipt = setupDialogLightDismissFallback(
      receiptDialogRef.current
    );
    return () => {
      cleanupClose?.();
      cleanupCancel?.();
      cleanupQris?.();
      cleanupReceipt?.();
    };
  }, [user]);

  const openReceipt = (tx: TransactionRecord) => {
    setReceiptTx(tx);
    receiptDialogRef.current?.showModal();
  };

  useEffect(() => {
    const syncAria = (target: EventTarget | null) => {
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement
      ) {
        if (!target.checkValidity()) {
          target.setAttribute('aria-invalid', 'true');
          target.classList.add('user-invalid-fallback');
        } else {
          target.removeAttribute('aria-invalid');
          target.classList.remove('user-invalid-fallback');
        }
      }
    };
    const onBlur = (e: Event) => syncAria(e.target);
    const onInput = (e: Event) => {
      if (
        e.target instanceof HTMLElement &&
        e.target.hasAttribute('aria-invalid')
      ) {
        syncAria(e.target);
      }
    };
    document.addEventListener('blur', onBlur, true);
    document.addEventListener('input', onInput, true);
    return () => {
      document.removeEventListener('blur', onBlur, true);
      document.removeEventListener('input', onInput, true);
    };
  }, []);

  const userRef = useRef<SessionUser | null>(null);
  // Sidik jari status buku harian terakhir yang sudah dimuat: dipakai listener
  // realtime agar checkout (yang hanya mengubah angka rekap) tidak memicu
  // muat ulang penuh di semua perangkat.
  const bookStatusRef = useRef<string>('');
  // True bila ada nota/kas baru dari perangkat lain yang belum tercermin di
  // riwayat lintas buku. Disetel oleh listener (murah), dipakai saat tab
  // dashboard/Transaksi dibuka (mahal) — bukan langsung saat checkout.
  const historyDirtyRef = useRef<boolean>(false);
  useEffect(() => {
    userRef.current = user;
  }, [user]);

  const mapTransaction = useCallback(
    (t: ledger.TransactionRecord): TransactionRecord => ({
      id: t.id,
      dailyBookId: t.dailyBookId,
      invoiceNumber: t.invoiceNumber,
      createdByUserId: t.createdByUserId,
      createdByName: t.createdByName,
      status: t.status,
      paymentMethod: t.paymentMethod,
      totalAmount: t.totalAmount,
      paidAmount: t.paidAmount,
      changeAmount: t.changeAmount,
      notes: t.notes,
      createdAt: new Date(t.createdAtMs).toISOString(),
      cancelledAt: t.cancelledAtMs
        ? new Date(t.cancelledAtMs).toISOString()
        : null,
      cancelledByUserId: t.cancelledByUserId,
      cancelReason: t.cancelReason,
      items: t.items,
    }),
    []
  );

  const mapCashMovement = useCallback(
    (m: ledger.CashMovementRecord): CashMovementRecord => ({
      id: m.id,
      dailyBookId: m.dailyBookId,
      type: m.type,
      source: m.source,
      category: m.category,
      amount: m.amount,
      notes: m.notes,
      createdByUserId: m.createdByUserId,
      createdByName: m.createdByName,
      createdAt: new Date(m.createdAtMs).toISOString(),
    }),
    []
  );

  /**
   * Muat ulang seluruh riwayat lintas buku (semua shift) untuk filter
   * Hari/Bulan/Tahun dan dashboard Owner. Ini pembacaan MAHAL (±400 dokumen),
   * jadi hanya dipanggil saat login dan saat layar riwayat benar-benar dibuka.
   * Aksi kasir tidak memanggilnya lagi — cukup menyisipkan hasil aksinya ke
   * daftar di layar lewat `applyTransactionToHistory`.
   */
  const refreshAllTransactions = useCallback(async () => {
    setTxFilterLoading(true);
    try {
      const [all, moves] = await Promise.all([
        ledger.listAllTransactions(),
        ledger.listAllCashMovements(),
      ]);
      setAllTransactions(all.map(mapTransaction).reverse());
      setAllCashMovements(moves.map(mapCashMovement));
    } catch (err) {
      console.error('Gagal memuat riwayat transaksi:', err);
    } finally {
      setTxFilterLoading(false);
    }
  }, [mapCashMovement, mapTransaction]);

  /**
   * Sisipkan transaksi ke riwayat di layar tanpa membaca ulang server.
   * Id yang sama diganti di tempat (mis. pembatalan), id baru masuk paling atas.
   */
  const applyTransactionToHistory = useCallback(
    (tx: ledger.TransactionRecord) => {
      setAllTransactions((prev) => upsertById(prev, mapTransaction(tx)));
    },
    [mapTransaction]
  );

  /** Sisipkan catatan kas baru ke daftar kas tanpa membaca ulang server. */
  const applyCashMovementToHistory = useCallback(
    (movement: ledger.CashMovementRecord) => {
      setAllCashMovements((prev) => upsertById(prev, mapCashMovement(movement)));
    },
    [mapCashMovement]
  );

  const toDailyBook = useCallback(
    (b: ledger.DailyBookRecord): DailyBook => ({
      id: b.id,
      bookDate: b.bookDate,
      shiftLabel: b.shiftLabel ?? 'Shift 1',
      cashierUserId: b.cashierUserId ?? '',
      cashierName: b.cashierName ?? '',
      status: b.status,
      openedByUserId: b.openedByUserId,
      openedAtMs: b.openedAtMs,
      openingCashAmount: b.openingCashAmount,
      closedByUserId: b.closedByUserId,
      closedAtMs: b.closedAtMs,
      submittedByUserId: b.submittedByUserId,
      submittedAtMs: b.submittedAtMs,
      rejectionReason: b.rejectionReason,
      expectedCashAmount: b.expectedCashAmount,
      actualCashCounted: b.actualCashCounted,
      cashDifference: b.cashDifference,
      expectedQrisAmount: b.expectedQrisAmount,
      actualQrisCounted: b.actualQrisCounted,
      qrisDifference: b.qrisDifference,
      totalSalesAmount: b.totalSalesAmount,
      totalExpenseAmount: b.totalExpenseAmount,
      netIncomeAmount: b.netIncomeAmount,
      closingNotes: b.closingNotes,
    }),
    []
  );

  const fetchWarungState = useCallback(
    async (
      userOverride?: SessionUser | null,
      applyDefaultTabForRole = false
    ) => {
      const currentUser = userOverride !== undefined ? userOverride : userRef.current;
      try {
        // Katalog diambil lewat cache (1 read dokumen versi saat cache sah),
        // bukan 137 dokumen menu + foto base64 setiap kali.
        const [catalog, books] = await Promise.all([
          ledger.loadCatalog(),
          ledger.listDailyBooks(),
        ]);
        const settings = catalog.storeSettings;
        const cats = catalog.categories;
        const menu = catalog.menuItems;
        const ings = catalog.ingredients;

        if (isLoggingOutRef.current) {
          return;
        }

        if (settings) {
          setStoreSettings({
            storeName: settings.storeName,
            storeAddress: settings.storeAddress || STORE_ADDRESS,
            qrisMerchantName: settings.qrisMerchantName,
            qrisNmid: settings.qrisNmid,
            qrisImageUrl: settings.qrisImageUrl,
            updatedAt: settings.updatedAtMs
              ? new Date(settings.updatedAtMs).toISOString()
              : null,
          });
          setStoreAddressInput(settings.storeAddress || STORE_ADDRESS);
          setQrisMerchantInput(settings.qrisMerchantName ?? 'WARUNG MAK ENOT');
          setQrisNmidInput(settings.qrisNmid ?? '');
          setQrisPreviewDataUri(settings.qrisImageUrl ?? null);
        }
        setCategories(cats);
        setActiveMenu(menu.filter((m) => m.isActive));
        setAllMenu(menu);
        setIngredients(ings);
        setUsersList([]); // diisi terpisah utk owner
        setCurrentBook(null);
        setTransactions([]);
        setCashMovements([]);
        setMenuSalesReport([]);
        setIngredientRecon([]);
        // Audit log TIDAK dihapus di sini: dimuat terpisah saat tab Transaksi
        // dibuka, supaya tidak ikut terunduh di setiap aksi kasir.
        bookStatusRef.current = bookStatusSignature(books);

        const activeOpen = books.find(
          (b) => b.status === 'open' || b.status === 'menunggu_konfirmasi'
        );
        const latest = books[books.length - 1] ?? null;
        setPendingCloseShifts(
          books
            .filter((b) => b.status === 'menunggu_konfirmasi')
            .map(toDailyBook)
        );
        const currentBookRec =
          currentUser?.role === 'owner' ? activeOpen ?? latest : activeOpen ?? latest;
        if (currentBookRec) {
          const book = toDailyBook(currentBookRec);
          setCurrentBook(book);
          // Jangan prefill dengan angka sistem: kasir wajib menghitung fisik
          // sendiri agar selisih benar-benar terdeteksi. Angka tersimpan hanya
          // ditampilkan untuk buku yang sudah ditutup.
          setActualCashInput(
            book.status === 'closed' && book.actualCashCounted != null
              ? String(book.actualCashCounted)
              : ''
          );
          setActualQrisInput(
            book.status === 'closed' && book.actualQrisCounted != null
              ? String(book.actualQrisCounted)
              : ''
          );
          // Hitungan fisik bahan juga ikut kosong saat pengajuan ditolak
          // (kembali ke open), konsisten dengan perilaku input kas di atas.
          if (book.status !== 'closed') {
            setActualIngredientsInput({});
          }

          // Ambil daftar nota SEKALI, lalu hitung rekap menu & rekap bahan di
          // klien. Dulu ketiganya memanggil Firestore sendiri-sendiri: daftar
          // nota terunduh 3x dan daftar shift 2x (±60% read terbuang).
          const [txs, movements] = await Promise.all([
            ledger.listTransactions(book.id),
            ledger.listCashMovements(book.id),
          ]);
          setTransactions(txs.map(mapTransaction).reverse());
          setCashMovements(movements.map(mapCashMovement).reverse());
          setMenuSalesReport(menuSalesReportFromTransactions(txs));
          // `currentBookRec` sudah ada di tangan — tidak perlu listDailyBooks() lagi.
          setIngredientRecon(
            ingredientReconciliationFromBook(currentBookRec, txs).rows
          );
        }

        if (currentUser?.role === 'owner') {
          const users = await ledger.listAppUsers();
          setUsersList(
            users.map((u) => ({
              id: u.id,
              name: u.name,
              role: u.role,
              email: u.email,
              hasPin: Boolean(u.pinHash),
              isActive: u.isActive,
            }))
          );
        }

        if (cats.length) {
          setMenuFormCategoryId((prev) => prev || cats[0].id);
        }
        if (applyDefaultTabForRole && currentUser) {
          setActiveTab(currentUser.role === 'owner' ? 'owner' : 'pos');
        }
        setLastSyncedAt(Date.now());
      } catch (err) {
        console.error('Gagal memuat data warung:', err);
      }
    },
    [mapCashMovement, mapTransaction]
  );

  useEffect(() => {
    void fetchWarungState(undefined, true);
  }, [fetchWarungState]);

  // Kunci scroll halaman saat POS aktif agar di landscape katalog & ringkasan
  // punya area scroll terpisah (tombol bayar selalu terjangkau).
  useEffect(() => {
    const shouldLock = Boolean(user) && activeTab === 'pos';
    document.body.classList.toggle('pos-locked', shouldLock);
    return () => {
      document.body.classList.remove('pos-locked');
    };
  }, [user, activeTab]);

  // Gulir ke bagian panduan bahan bila dibuka lewat tautan "Cara membaca
  // tabel ini" dari tab Tutup Buku. Pindah tab di aplikasi ini hanya mengubah
  // state React, jadi browser tidak melompat ke anchor dengan sendirinya;
  // tautan menyetel window.location.hash lebih dulu, lalu efek ini menggulir
  // setelah bagian panduan selesai ter-mount.
  // Kuncinya activeTab, bukan window.location.hash: hash yang sama tidak
  // memicu efek lagi, sedangkan menekan tautan kedua kali selalu mengubah
  // activeTab (Tutup Buku → Panduan) sehingga efek ikut jalan lagi.
  // Hash dibersihkan setelah menggulir supaya tombol 📖 Panduan berikutnya
  // tidak terus melompat ke bagian bahan.
  // Murni DOM — tidak menyentuh data/Firestore.
  //
  // Sengaja useEffect, bukan useLayoutEffect: halaman ini di-prerender untuk
  // static export, dan useLayoutEffect di jalur render server memunculkan
  // peringatan hidrasi React. Satu frame di offset lama lebih ringan daripada
  // risiko itu.
  useEffect(() => {
    if (activeTab !== 'guide') return;
    if (window.location.hash !== '#panduan-bahan') return;
    document
      .getElementById('panduan-bahan')
      ?.scrollIntoView({ block: 'start' });
    window.history.replaceState(
      null,
      '',
      window.location.pathname + window.location.search
    );
  }, [activeTab]);

  // Pembaruan otomatis: bandingkan buildId halaman dengan server tiap 2 menit.
  // Bila beda (ada deploy baru), tandai; kasir/owner disarankan menekan Keluar
  // (yang memuat ulang dari jaringan) atau manual refresh.
  useEffect(() => {
    if (!user) return;
    const check = async () => {
      try {
        // Bandingkan hash chunk app (page-*.js) yang berjalan vs yang ada di
        // index.html terbaru dari server. Bila beda → ada deploy baru.
        const localSrc = Array.from(
          document.querySelectorAll<HTMLScriptElement>('script[src*="/chunks/app/"]')
        )
          .map((el) => el.getAttribute('src') ?? '')
          .find((src) => src.includes('/page-'));
        if (!localSrc) return;
        const res = await fetch('/', { cache: 'no-store' });
        const html = await res.text();
        const remoteMatch = html.match(/\/chunks\/app\/page-[a-z0-9]+\.js/);
        const remoteSrc = remoteMatch?.[0] ?? '';
        if (remoteSrc && !localSrc.includes(remoteSrc)) {
          setNewVersionAvailable(true);
        }
      } catch {
        // offline: abaikan
      }
    };
    void check();
    const t = setInterval(check, 2 * 60 * 1000);
    return () => clearInterval(t);
  }, [user]);

  // Judul tab browser/PWA berkedip saat ada shift menunggu konfirmasi owner:
  // owner yang sedang di app lain tetap teringat.
  useEffect(() => {
    const pending = pendingCloseShifts.length;
    if (user?.role !== 'owner' || pending === 0) {
      document.title = 'Warung Mak Enot — Kasir & Pembukuan Harian';
      return;
    }
    let flip = false;
    const t = setInterval(() => {
      flip = !flip;
      document.title = flip
        ? `⏳ ${pending} shift menunggu konfirmasi!`
        : 'Warung Mak Enot — Kasir & Pembukuan Harian';
    }, 1500);
    return () => {
      clearInterval(t);
      document.title = 'Warung Mak Enot — Kasir & Pembukuan Harian';
    };
  }, [user?.role, pendingCloseShifts.length]);

  // Realtime: saat Owner buka/kunci shift dari perangkat lain (mis. dari
  // rumah), layar kasir ikut berubah tanpa refresh manual.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = ledger.watchDailyBooks((books) => {
      // Notifikasi pending shift diperbarui SEGERA (tanpa debounce) supaya
      // owner tahu cepat; data lain di-debounce agar tidak menimpa input kasir.
      setPendingCloseShifts(
        books
          .filter((b) => b.status === 'menunggu_konfirmasi')
          .map(toDailyBook)
      );
      // Setiap perubahan dokumen buku harian berarti ada nota/kas baru atau
      // shift berganti. Tandai riwayat lintas buku perlu disegarkan (murah),
      // tapi JANGAN muat ulang di sini: itu ±400 read di setiap perangkat
      // setiap ada penjualan — penyebab utama kuota habis.
      historyDirtyRef.current = true;
      // Muat ulang layar hanya bila status shift berubah (buka/tutup/tolak),
      // sebab checkout hanya mengubah angka rekap, bukan status.
      const nextSignature = bookStatusSignature(books);
      if (!booksNeedRefetch(bookStatusRef.current, nextSignature)) return;
      bookStatusRef.current = nextSignature;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void fetchWarungState();
      }, 800);
    }, (err) => {
      // Koneksi realtime terputus (mis. jaringan). Data tetap bisa dimuat
      // manual saat aksi berikutnya; catat untuk diagnosis.
      console.error('Listener buku harian terputus:', err);
    });
    return () => {
      if (timer) clearTimeout(timer);
      unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toDailyBook]);

  // Muat riwayat transaksi lintas buku hanya setelah login, dan hanya saat
  // data itu benar-benar ditampilkan (tab Transaksi / dashboard Owner).
  // Sebelumnya effect ini berjalan juga di layar PIN: ±390 read sia-sia
  // setiap halaman dibuka.
  useEffect(() => {
    if (!user) {
      setAllTransactions([]);
      setAllCashMovements([]);
      historyDirtyRef.current = false;
      return;
    }
    void refreshAllTransactions();
  }, [user, refreshAllTransactions]);

  // Riwayat lintas buku hanya disegarkan saat layar yang menampilkannya
  // dibuka DAN ada perubahan dari perangkat lain. Dengan begini, checkout di
  // tablet kasir tidak lagi memicu ±400 read di setiap perangkat yang terbuka.
  useEffect(() => {
    if (!user) return;
    if (activeTab !== 'owner' && activeTab !== 'today_tx') return;
    if (!historyDirtyRef.current) return;
    historyDirtyRef.current = false;
    void refreshAllTransactions();
  }, [user, activeTab, refreshAllTransactions]);

  // Audit jejak hanya dibutuhkan di tab Transaksi (Owner). Dimuat saat tab
  // itu dibuka, bukan di setiap login/aksi kasir.
  const loadAuditLogs = useCallback(async () => {
    try {
      const logs = await ledger.listAuditLogs();
      setAuditLogs(
        logs.map((l) => ({
          id: l.id,
          actorUserId: l.actorUserId,
          actorName: l.actorName,
          action: l.action,
          entityType: l.entityType,
          entityId: l.entityId,
          beforeData: l.beforeData,
          afterData: l.afterData,
          createdAt: new Date(l.createdAtMs).toISOString(),
        }))
      );
    } catch (err) {
      console.error('Gagal memuat audit log:', err);
    }
  }, []);

  /**
   * Segarkan data atas permintaan pengguna (tombol "Segarkan").
   * Dashboard & riwayat sengaja tidak lagi realtime agar kuota Firestore tidak
   * habis oleh pembacaan berulang; tombol ini yang menggantikannya — biaya
   * baca hanya keluar saat benar-benar ditekan.
   */
  const handleManualRefresh = useCallback(async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    try {
      await Promise.all([fetchWarungState(), refreshAllTransactions()]);
      // Semua yang ditampilkan sudah terbaru: tidak ada sisa yang perlu dimuat.
      historyDirtyRef.current = false;
      setLastSyncedAt(Date.now());
      if (activeTab === 'today_tx' && user?.role === 'owner') {
        void loadAuditLogs();
      }
    } catch (err) {
      console.error('Gagal menyegarkan data:', err);
    } finally {
      setIsRefreshing(false);
    }
  }, [
    isRefreshing,
    fetchWarungState,
    refreshAllTransactions,
    activeTab,
    user?.role,
    loadAuditLogs,
  ]);

  useEffect(() => {
    if (!user || user.role !== 'owner' || activeTab !== 'today_tx') return;
    void loadAuditLogs();
  }, [user, activeTab, loadAuditLogs]);

  // "Terakhir dimuat 14.32 WIB" — pengingat bahwa layar tidak lagi realtime.
  const lastSyncedLabel = useMemo(() => {
    if (!lastSyncedAt) return null;
    return new Date(lastSyncedAt).toLocaleTimeString('id-ID', {
      timeZone: 'Asia/Jakarta',
      hour: '2-digit',
      minute: '2-digit',
    });
  }, [lastSyncedAt]);

  // Angka hari berjalan (WIB) GABUNGAN semua shift — untuk kartu dashboard owner.
  const todayCombined = useMemo(() => {
    const today = ledger.todayInJakarta();
    const inDay = (iso: string) =>
      new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Asia/Jakarta' }) ===
      today;
    const paid = allTransactions.filter((t) => t.status === 'paid' && inDay(t.createdAt));
    const revenue = paid.reduce((acc, t) => acc + t.totalAmount, 0);
    const cash = paid
      .filter((t) => t.paymentMethod === 'cash')
      .reduce((acc, t) => acc + t.totalAmount, 0);
    const qris = paid
      .filter((t) => t.paymentMethod === 'qris')
      .reduce((acc, t) => acc + t.totalAmount, 0);
    const portion = paid.reduce(
      (acc, t) => acc + t.items.reduce((a, it) => a + it.quantity, 0),
      0
    );
    const shiftIds = new Set(paid.map((t) => t.dailyBookId));
    return { revenue, cash, qris, portion, shiftCount: shiftIds.size };
  }, [allTransactions]);

  // Statistik all-time untuk kartu Owner di tab Transaksi.
  const allTimeStats = useMemo(() => {
    const paid = allTransactions.filter((t) => t.status === 'paid');
    const cancelled = allTransactions.filter((t) => t.status === 'cancelled');
    const totalRevenue = paid.reduce((acc, t) => acc + t.totalAmount, 0);
    const totalCash = paid
      .filter((t) => t.paymentMethod === 'cash')
      .reduce((acc, t) => acc + t.totalAmount, 0);
    const totalQris = paid
      .filter((t) => t.paymentMethod === 'qris')
      .reduce((acc, t) => acc + t.totalAmount, 0);
    const portion = paid.reduce(
      (acc, t) =>
        acc + t.items.reduce((a, it) => a + it.quantity, 0),
      0
    );
    // Beban = kas keluar kategori belanja_bahan & operasional (konsisten dgn rekap)
    const totalExpense = allCashMovements
      .filter(
        (m) =>
          m.type === 'cash_out' &&
          isExpenseMovement(m)
      )
      .reduce((acc, m) => acc + m.amount, 0);
    const netProfit = totalRevenue - totalExpense;
    const shiftCount = new Set(paid.map((t) => t.dailyBookId)).size;
    const dayCount = new Set(
      paid.map((t) => new Date(t.createdAt).toISOString().slice(0, 10))
    ).size;
    // Menu terlaris all-time
    const menuMap = new Map<string, { name: string; qty: number; revenue: number }>();
    for (const t of paid) {
      for (const it of t.items) {
        const e = menuMap.get(it.menuItemId) ?? {
          name: it.itemNameSnapshot,
          qty: 0,
          revenue: 0,
        };
        e.qty += it.quantity;
        e.revenue += it.lineTotal;
        menuMap.set(it.menuItemId, e);
      }
    }
    const topMenus = Array.from(menuMap.values())
      .sort((a, b) => b.qty - a.qty)
      .slice(0, 3);
    return {
      totalRevenue,
      totalCash,
      totalQris,
      portion,
      totalExpense,
      netProfit,
      paidCount: paid.length,
      cancelledCount: cancelled.length,
      shiftCount,
      dayCount,
      topMenus,
    };
  }, [allTransactions, allCashMovements]);

  const filteredTransactions = useMemo(() => {
    const day = Number(txFilter.day);
    const month = Number(txFilter.month);
    const year = Number(txFilter.year);
    if (!day || !month || !year) return [];
    return allTransactions.filter((tx) => {
      const d = new Date(tx.createdAt);
      return (
        d.getDate() === day &&
        d.getMonth() + 1 === month &&
        d.getFullYear() === year
      );
    });
  }, [allTransactions, txFilter]);

  const monthOptions = [
    'Januari',
    'Februari',
    'Maret',
    'April',
    'Mei',
    'Juni',
    'Juli',
    'Agustus',
    'September',
    'Oktober',
    'November',
    'Desember',
  ];

  // Tahun berjalan + 3 tahun ke belakang, bukan daftar hardcoded.
  const yearOptions = useMemo(() => {
    const current = new Date().getFullYear();
    return [current + 1, current, current - 1, current - 2];
  }, []);

  // Rekap penjualan per menu mengikuti filter hari/bulan/tahun.
  // Sumber: seluruh transaksi lunas (lintas buku), dipetakan dari item.
  const filteredSalesReport = useMemo(() => {
    const fd = salesReportFilter.day;
    const fm = salesReportFilter.month;
    const fy = salesReportFilter.year;
    const inPeriod = (iso: string) => {
      const d = new Date(iso);
      if (fd !== 'all' && d.getDate() !== Number(fd)) return false;
      if (fm !== 'all' && d.getMonth() + 1 !== Number(fm)) return false;
      if (fy !== 'all' && d.getFullYear() !== Number(fy)) return false;
      return true;
    };
    const map = new Map<
      string,
      {
        menuItemId: string;
        itemName: string;
        categoryName: string;
        quantitySold: number;
        totalRevenue: number;
        cashiers: Map<string, number>;
      }
    >();
    for (const tx of allTransactions) {
      if (tx.status !== 'paid') continue;
      if (!inPeriod(tx.createdAt)) continue;
      for (const it of tx.items) {
        const existing = map.get(it.menuItemId);
        if (existing) {
          existing.quantitySold += it.quantity;
          existing.totalRevenue += it.lineTotal;
        } else {
          map.set(it.menuItemId, {
            menuItemId: it.menuItemId,
            itemName: it.itemNameSnapshot,
            categoryName: it.categoryNameSnapshot,
            quantitySold: it.quantity,
            totalRevenue: it.lineTotal,
            cashiers: new Map(),
          });
        }
        const entry = map.get(it.menuItemId)!;
        const cashier = tx.createdByName || '—';
        entry.cashiers.set(
          cashier,
          (entry.cashiers.get(cashier) ?? 0) + it.quantity
        );
      }
    }
    return Array.from(map.values())
      .map((r) => ({
        ...r,
        cashierList: Array.from(r.cashiers.entries())
          .sort((a, b) => b[1] - a[1])
          .map(([name, qty]) => ({ name, qty })),
      }))
      .sort((a, b) => b.totalRevenue - a.totalRevenue);
  }, [allTransactions, salesReportFilter]);

  const preserveDraftCartToSessionStorage = useCallback(() => {
    try {
      if (cart.length > 0 && user) {
        window.sessionStorage.setItem(
          DRAFT_CART_STORAGE_KEY,
          JSON.stringify({ userId: user.userId, items: cart })
        );
      }
    } catch {
      // ignore storage errors
    }
  }, [cart, user]);

  const restoreDraftCartFromSessionStorage = useCallback(
    (forUser: SessionUser) => {
      try {
        const saved = window.sessionStorage.getItem(DRAFT_CART_STORAGE_KEY);
        if (!saved) return;
        const parsed = JSON.parse(saved) as {
          userId?: string;
          items?: CartEntry[];
        };
        // Keranjang hanya dipulihkan oleh kasir yang sama; kasir lain mulai kosong.
        if (parsed?.userId === forUser.userId && Array.isArray(parsed.items)) {
          setCart(parsed.items);
        }
        window.sessionStorage.removeItem(DRAFT_CART_STORAGE_KEY);
      } catch {
        // ignore storage errors
      }
    },
    []
  );

  const handleIdleLock = useCallback(async (reason: string) => {
    isLoggingOutRef.current = true;
    userRef.current = null;
    setUser(null);
    setPinInput('');
    setLastReceipt(null);
    setReceiptTx(null);
    // Audit log hanya untuk Owner; jangan biarkan tersisa di memori setelah
    // layar terkunci (dimuat ulang saat tab Transaksi dibuka lagi).
    setAuditLogs([]);
    setAuthBanner(reason);
    setAuthError(null);
    await ledger.logoutClientSession();
  }, []);

  /**
   * Keluar penuh: hapus sesi, bersihkan cache/penyimpanan app, lalu muat ulang
   * halaman dari jaringan sehingga versi terbaru (setelah deploy) langsung
   * terpakai. Ini yang dipakai tombol "Keluar" — berbeda dari auto-lock idle
   * yang hanya mengunci layar tanpa reload.
   */
  const handleFullLogout = useCallback(async () => {
    await handleIdleLock('Anda telah keluar. Silakan masuk kembali.');
    try {
      // Bersihkan data lokal app (draft keranjang, sesi, hitungan favorit).
      window.sessionStorage.clear();
      const keep: Record<string, string> = {};
      // Pertahankan preferensi non-sensitif bila ada (saat ini tidak ada).
      Object.assign(keep, {});
      window.localStorage.clear();
      Object.entries(keep).forEach(([k, v]) => window.localStorage.setItem(k, v));
    } catch {
      // abaikan
    }
    // Hard reload dengan query unik: index.html ber-header no-cache sehingga
    // browser mengambil dokumen + chunk JS terbaru dari server.
    const url = new URL(window.location.href);
    url.searchParams.set('v', String(Date.now()));
    window.location.replace(url.toString());
  }, [handleIdleLock]);

  const runAction = async <T,>(fn: () => Promise<T>): Promise<T> => {
    setIsLoading(true);
    try {
      return await fn();
    } finally {
      setIsLoading(false);
    }
  };

  const handlePinLogin = async (pinToSubmit?: string) => {
    const candidatePin = pinToSubmit ?? pinInput;
    if (candidatePin.length < 4) {
      setAuthError('PIN harus berupa 4 sampai 6 angka.');
      return;
    }
    setIsLoading(true);
    setAuthError(null);
    try {
      const { user: sessionUser } = await runAction(() =>
        ledger.loginWithPin(candidatePin)
      );
      isLoggingOutRef.current = false;
      userRef.current = sessionUser; // sync ref SEBELUM fetch agar owner-load jalan
      setUser(sessionUser);
      setActiveTab(sessionUser.role === 'owner' ? 'owner' : 'pos');
      setPinInput('');
      setAuthBanner(null);
      restoreDraftCartFromSessionStorage(sessionUser);
      await fetchWarungState(sessionUser, false);
    } catch (err) {
      setPinInput('');
      setAuthError(
        err instanceof Error
          ? err.message
          : 'PIN tidak dikenali. Silakan coba lagi.'
      );
    } finally {
      setIsLoading(false);
    }
  };

  // POS Computed Values
  const [menuSearchInput, setMenuSearchInput] = useState<string>('');

  const filteredMenu = useMemo(() => {
    const q = menuSearchInput.trim().toLowerCase();
    if (q) {
      return activeMenu.filter((m) =>
        m.name.toLowerCase().includes(q)
      );
    }
    if (selectedCategoryId === 'ALL') return activeMenu;
    return activeMenu.filter((m) => m.categoryId === selectedCategoryId);
  }, [activeMenu, selectedCategoryId, menuSearchInput]);

  // Quick access: pelajari pola pembelian. Skor = frekuensi order sepanjang
  // waktu (localStorage, key per menuItemId) + bobot penjualan buku hari ini.
  const FREQUENT_KEY = 'warung_item_order_counts_v1';
  const [frequentScores, setFrequentScores] = useState<Record<string, number>>({});

  useEffect(() => {
    try {
      setFrequentScores(
        JSON.parse(localStorage.getItem(FREQUENT_KEY) ?? '{}')
      );
    } catch {
      setFrequentScores({});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const bumpFrequentScore = useCallback((menuItemId: string) => {
    setFrequentScores((prev) => {
      const next = { ...prev, [menuItemId]: (prev[menuItemId] ?? 0) + 1 };
      try {
        localStorage.setItem(FREQUENT_KEY, JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  // Dipanggil sekali per checkout: naikkan skor setiap item di keranjang
  useEffect(() => {
    if (lastReceipt) {
      for (const it of lastReceipt.items) {
        bumpFrequentScore(it.menuItemId);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastReceipt]);

  const frequentMenuIds = useMemo(() => {
    const todaySales = new Map<string, number>();
    for (const row of menuSalesReport) {
      todaySales.set(row.menuItemId, row.quantitySold);
    }
    const scored = activeMenu.map((m) => ({
      id: m.id,
      score: (frequentScores[m.id] ?? 0) * 3 + (todaySales.get(m.id) ?? 0) * 2,
    }));
    return scored
      .filter((s) => s.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 4)
      .map((s) => s.id);
  }, [activeMenu, frequentScores, menuSalesReport]);

  const frequentMenu = useMemo(
    () =>
      frequentMenuIds
        .map((id) => activeMenu.find((m) => m.id === id))
        .filter((m): m is MenuItem => Boolean(m)),
    [frequentMenuIds, activeMenu]
  );

  // Filter katalog menu untuk tab Menu & Harga.
  const filteredCatalog = useMemo(() => {
    const q = menuCatalogSearch.trim().toLowerCase();
    return allMenu.filter((m) => {
      if (q && !m.name.toLowerCase().includes(q)) return false;
      if (
        menuCatalogCategory !== 'ALL' &&
        m.categoryId !== menuCatalogCategory
      ) {
        return false;
      }
      if (menuCatalogStatus === 'active' && !m.isActive) return false;
      if (menuCatalogStatus === 'inactive' && m.isActive) return false;
      return true;
    });
  }, [allMenu, menuCatalogSearch, menuCatalogCategory, menuCatalogStatus]);

  // Daftar bahan aktif (tab Kelola Bahan Baku).
  const activeIngredients = useMemo(
    () => ingredients.filter((i) => i.isActive),
    [ingredients]
  );

  // Indikator cakupan resep: menu aktif yang sudah punya minimal satu bahan.
  const mappedMenuCount = useMemo(
    () => activeMenu.filter((m) => (m.recipe?.length ?? 0) > 0).length,
    [activeMenu]
  );

  // Bahan yang sedang dipilih untuk mapping.
  const mappingIngredient = useMemo(
    () => ingredients.find((i) => i.id === mappingIngredientId) ?? null,
    [ingredients, mappingIngredientId]
  );

  // Apakah shift aktif dipegang oleh user yang login (owner selalu boleh).
  const isShiftHolder = useMemo(() => {
    if (!user || !currentBook) return false;
    if (user.role === 'owner') return true;
    return !currentBook.cashierUserId || currentBook.cashierUserId === user.userId;
  }, [user, currentBook]);

  const cartTotal = useMemo(
    () => cart.reduce((acc, item) => acc + item.unitPrice * item.quantity, 0),
    [cart]
  );

  const cartItemCount = useMemo(
    () => cart.reduce((acc, item) => acc + item.quantity, 0),
    [cart]
  );

  const effectivePaidAmount = useMemo(() => {
    if (paymentMethod === 'qris') return cartTotal;
    const parsed = Number(parseDigits(paidAmountInput));
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }, [paymentMethod, paidAmountInput, cartTotal]);

  const computedChange = useMemo(() => {
    if (paymentMethod === 'qris') return 0;
    return effectivePaidAmount - cartTotal;
  }, [paymentMethod, effectivePaidAmount, cartTotal]);

  const addMenuToCart = (item: MenuItem) => {
    setPosNotice(null);
    setCart((prev) => {
      const existing = prev.find((c) => c.menuItemId === item.id);
      let next: CartEntry[];
      if (existing) {
        next = prev.map((c) =>
          c.menuItemId === item.id ? { ...c, quantity: c.quantity + 1 } : c
        );
      } else {
        next = [
          ...prev,
          {
            menuItemId: item.id,
            name: item.name,
            categoryName: item.categoryName ?? 'Umum',
            unitPrice: item.salePrice,
            imageUrl: item.imageUrl,
            quantity: 1,
          },
        ];
      }
      // Tidak mengisi otomatis nominal bayar: kasir wajib memilih pecahan /
      // mengisi uang diterima secara sadar (mencegah salah tekan bayar).
      return next;
    });
  };

  const adjustCartQuantity = (menuItemId: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((c) =>
          c.menuItemId === menuItemId
            ? { ...c, quantity: c.quantity + delta }
            : c
        )
        .filter((c) => c.quantity > 0)
    );
  };

  const handleCheckout = async () => {
    if (!currentBook) return;
    // Cegah double-submit (tap ganda / tombol di dua tempat).
    if (isLoading) return;
    if (cart.length === 0) {
      setPosNotice({
        type: 'error',
        text: 'Ketuk gambar menu di samping untuk mulai menghitung pesanan.',
      });
      return;
    }
    if (paymentMethod === 'cash') {
      if (!paidAmountInput.trim()) {
        setPosNotice({
          type: 'error',
          text: 'Pilih uang pas / pecahan, atau isi nominal uang diterima dahulu.',
        });
        return;
      }
      if (effectivePaidAmount < cartTotal) {
        setPosNotice({
          type: 'error',
          text: 'Uang diterima kurang dari Total Bayar.',
        });
        return;
      }
    }

    setIsLoading(true);
    setPosNotice(null);
    try {
      if (!user) throw new Error('Sesi berakhir. Masukkan PIN lagi.');
      const transaction = await ledger.recordTransaction(user, {
        bookId: currentBook.id,
        paymentMethod,
        paidAmount:
          paymentMethod === 'qris' ? cartTotal : effectivePaidAmount,
        items: cart.map((c) => ({
          menuItemId: c.menuItemId,
          quantity: c.quantity,
        })),
      });
      const receiptRecord: TransactionRecord = {
        id: transaction.id,
        dailyBookId: transaction.dailyBookId,
        invoiceNumber: transaction.invoiceNumber,
        createdByUserId: transaction.createdByUserId,
        createdByName: transaction.createdByName,
        status: transaction.status,
        paymentMethod: transaction.paymentMethod,
        totalAmount: transaction.totalAmount,
        paidAmount: transaction.paidAmount,
        changeAmount: transaction.changeAmount,
        notes: transaction.notes,
        createdAt: new Date(transaction.createdAtMs).toISOString(),
        cancelledAt: null,
        cancelledByUserId: null,
        cancelReason: null,
        items: transaction.items,
      };
      setLastReceipt(receiptRecord);
      setCart([]);
      setPaidAmountInput('');
      qrisCustomerDialogRef.current?.close();
      window.sessionStorage.removeItem(DRAFT_CART_STORAGE_KEY);
      setPosNotice({
        type: 'success',
        text: `Transaksi ${transaction.invoiceNumber} berhasil disimpan! Kembalian: ${formatRupiah(transaction.changeAmount)}`,
      });
      // Sisipkan langsung ke riwayat di layar: tidak perlu membaca ulang
      // ribuan nota dari server setiap kali ada penjualan.
      applyTransactionToHistory(transaction);
      await fetchWarungState();
      // Popup sukses: tampilkan struk berisi item yang dipesan + metode bayar
      openReceipt(receiptRecord);
    } catch (err) {
      setPosNotice({
        type: 'error',
        text: ledger.humanizeError(err),
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleRecordCashMovement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentBook || isLoading) return;
    setIsLoading(true);
    setCashFeedback(null);
    try {
      if (!user) throw new Error('Sesi berakhir. Masukkan PIN lagi.');
      const movement = await ledger.recordCashMovement(user, {
        bookId: currentBook.id,
        type: movementType,
        source: movementSource,
        category: movementCategory,
        amount: Number(parseDigits(movementAmount)),
        notes: movementNotes,
      });
      setMovementAmount('');
      setMovementNotes('');
      setCashFeedback({
        type: 'success',
        text: 'Catatan kas berhasil disimpan dan memperbarui saldo laci.',
      });
      applyCashMovementToHistory(movement);
      await fetchWarungState();
    } catch (err) {
      setCashFeedback({
        type: 'error',
        text: ledger.humanizeError(err),
      });
    } finally {
      setIsLoading(false);
    }
  };

  // Closing Book Live Audit Calculations
  const hasActualCashInput = actualCashInput.trim() !== '';
  const hasActualQrisInput = actualQrisInput.trim() !== '';
  const parsedActualCash = Number(parseDigits(actualCashInput) || 0);
  const parsedActualQris = Number(parseDigits(actualQrisInput) || 0);
  // Selisih hanya bermakna setelah kasir mengisi hitungan fisik. Sebelum itu
  // jangan tampilkan "kurang" palsu karena input masih kosong.
  const liveCashDiff =
    currentBook && hasActualCashInput
      ? parsedActualCash - currentBook.expectedCashAmount
      : 0;
  const liveQrisDiff =
    currentBook && hasActualQrisInput
      ? parsedActualQris - currentBook.expectedQrisAmount
      : 0;
  const hasLiveDiscrepancy =
    (hasActualCashInput && liveCashDiff !== 0) ||
    (hasActualQrisInput && liveQrisDiff !== 0);

  const handleConfirmCloseBook = async () => {
    if (!currentBook || isLoading) return;
    setIsLoading(true);
    setClosingFeedback(null);
    if (!actualCashInput.trim() || !actualQrisInput.trim()) {
      closeBookDialogRef.current?.close();
      setClosingFeedback({
        type: 'error',
        text: 'Uang fisik tunai dan mutasi QRIS wajib dihitung dan diisi sebelum menutup buku.',
      });
      return;
    }
    try {
      if (!user) throw new Error('Sesi berakhir. Masukkan PIN lagi.');
      await ledger.submitCloseDailyBook(user, {
        bookId: currentBook.id,
        actualCashCounted: parsedActualCash,
        actualQrisCounted: parsedActualQris,
        closingNotes: closingNotesInput,
        actualClosingIngredients: closingCountsFromInput(
          Object.entries(actualIngredientsInput),
          ingredientRecon.map((row) => row.ingredientId)
        ),
      });
      closeBookDialogRef.current?.close();
      setClosingFeedback({
        type: 'success',
        text: `Pengajuan tutup shift ${currentBook.bookDate} terkirim. Shift terkunci — menunggu konfirmasi Owner.`,
      });
      setActualIngredientsInput({});
      await fetchWarungState();
    } catch (err) {
      closeBookDialogRef.current?.close();
      setClosingFeedback({
        type: 'error',
        text: ledger.humanizeError(err),
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleConfirmApproveClose = async () => {
    if (!currentBook || isLoading) return;
    setIsLoading(true);
    setClosingFeedback(null);
    try {
      if (!user) throw new Error('Sesi berakhir. Masukkan PIN lagi.');
      await ledger.confirmCloseDailyBook(user, { bookId: currentBook.id });
      setClosingFeedback({
        type: 'success',
        text: `Shift ${currentBook.shiftLabel} (${currentBook.bookDate}) resmi ditutup oleh Owner. Siap membuka shift berikutnya.`,
      });
      await fetchWarungState();
    } catch (err) {
      setClosingFeedback({
        type: 'error',
        text: ledger.humanizeError(err),
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleRejectClose = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentBook || isLoading) return;
    setIsLoading(true);
    setClosingFeedback(null);
    try {
      if (!user) throw new Error('Sesi berakhir. Masukkan PIN lagi.');
      await ledger.rejectCloseDailyBook(user, {
        bookId: currentBook.id,
        reason: rejectCloseReasonInput,
      });
      setRejectCloseReasonInput('');
      setClosingFeedback({
        type: 'success',
        text: 'Pengajuan ditolak. Shift kembali aktif untuk kasir.',
      });
      await fetchWarungState();
    } catch (err) {
      setClosingFeedback({
        type: 'error',
        text: ledger.humanizeError(err),
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleOpenNewBook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLoading) return;
    setIsLoading(true);
    setClosingFeedback(null);
    try {
      if (!user) throw new Error('Sesi berakhir. Masukkan PIN lagi.');
      const cashier = usersList.find(
        (u) => u.id === newBookCashierId && u.isActive
      );
      if (!cashier) {
        throw new Error('Pilih kasir yang bertugas pada shift ini.');
      }
      await ledger.openDailyBook(user, {
        bookDate: newBookDate,
        openingCashAmount: Number(parseDigits(openingCashInput) || 0),
        cashierUserId: cashier.id,
        cashierName: cashier.name,
        shiftLabel: newBookShiftLabel,
        openingIngredients: Object.entries(openingIngredientsInput)
          .map(([ingredientId, raw]) => ({
            ingredientId,
            qty: Number(parseDigits(raw) || 0),
          }))
          .filter((x) => x.qty > 0),
      });
      setOpeningCashInput('');
      setOpeningIngredientsInput({});
      setNewBookShiftLabel('');
      setClosingFeedback({
        type: 'success',
        text: `Buku harian tanggal ${newBookDate} berhasil dibuka.`,
      });
      await fetchWarungState();
    } catch (err) {
      setClosingFeedback({
        type: 'error',
        text: ledger.humanizeError(err),
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleReopenBook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentBook) return;
    setClosingFeedback(null);
    try {
      if (!user) throw new Error('Sesi berakhir. Masukkan PIN lagi.');
      await ledger.reopenDailyBook(user, currentBook.id, reopenReasonInput);
      setReopenReasonInput('');
      setClosingFeedback({
        type: 'success',
        text: 'Kunci buku harian berhasil dibuka kembali oleh Owner.',
      });
      await fetchWarungState();
    } catch (err) {
      setClosingFeedback({
        type: 'error',
        text:
          ledger.humanizeError(err),
      });
    }
  };

  // Menu Management Handlers (Create & Full Edit)
  const startEditMenuItem = (item: MenuItem) => {
    setEditingMenuId(item.id);
    setMenuFormName(item.name);
    setMenuFormCategoryId(item.categoryId);
    setMenuFormPrice(String(item.salePrice));
    if (
      item.imageUrl &&
      item.imageUrl.startsWith('data:image/') &&
      !item.imageUrl.startsWith('data:image/svg+xml')
    ) {
      setMenuFormImageMode('upload');
      setMenuFormUploadedDataUri(item.imageUrl);
    } else {
      setMenuFormImageMode('preset');
      setMenuFormUploadedDataUri(null);
    }
    setMenuFeedback(null);
  };

  const resetMenuForm = () => {
    setEditingMenuId(null);
    setMenuFormName('');
    setMenuFormPrice('');
    setMenuFormImageMode('preset');
    setMenuFormPresetEmoji('🍲');
    setMenuFormUploadedDataUri(null);
  };

  const handleSaveMenuForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setMenuFeedback(null);
    try {
      if (!user) throw new Error('Sesi berakhir. Masukkan PIN lagi.');
      const imagePayload =
        menuFormImageMode === 'upload' && menuFormUploadedDataUri
          ? menuFormUploadedDataUri
          : menuFormPresetEmoji;
      const resolvedImage = resolveMenuImage(imagePayload, menuFormName);

      if (editingMenuId) {
        // Pakai katalog dari cache (1 read), bukan mengunduh ulang 137 menu
        // berikut foto base64-nya hanya untuk satu perubahan.
        const all = (await ledger.loadCatalog()).menuItems;
        const existing = all.find((m) => m.id === editingMenuId);
        if (!existing) throw new Error('Item menu tidak ditemukan.');
        await ledger.saveMenuItem(user, {
          ...existing,
          name: menuFormName.trim() || existing.name,
          categoryId: menuFormCategoryId || existing.categoryId,
          salePrice: Number(parseDigits(menuFormPrice)) || existing.salePrice,
          imageUrl: resolvedImage,
        });
        setMenuFeedback({
          type: 'success',
          text: `Menu "${menuFormName}" berhasil diperbarui (perubahan harga otomatis tercatat di AuditLog).`,
        });
      } else {
        const newId = crypto.randomUUID();
        await ledger.saveMenuItem(user, {
          id: newId,
          categoryId: menuFormCategoryId,
          name: menuFormName.trim(),
          salePrice: Number(parseDigits(menuFormPrice)),
          imageUrl: resolvedImage,
          sortOrder: allMenu.length + 1,
          isActive: true,
        });
        setMenuFeedback({
          type: 'success',
          text: `Menu baru "${menuFormName}" berhasil ditambahkan ke katalog Warung Mak Enot.`,
        });
      }
      resetMenuForm();
      await fetchWarungState();
    } catch (err) {
      setMenuFeedback({
        type: 'error',
        text: ledger.humanizeError(err),
      });
    }
  };

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    setMenuFeedback(null);
    try {
      if (!user) throw new Error('Sesi berakhir. Masukkan PIN lagi.');
      const name = newCategoryName.trim();
      if (!name) throw new Error('Nama kategori wajib diisi.');
      const newId = crypto.randomUUID();
      await ledger.saveCategory(user, {
        id: newId,
        name,
        sortOrder: categories.length + 1,
        isActive: true,
      });
      setNewCategoryName('');
      setMenuFormCategoryId(newId);
      setMenuFeedback({
        type: 'success',
        text: `Kategori "${name}" berhasil ditambahkan.`,
      });
      await fetchWarungState();
    } catch (err) {
      setMenuFeedback({
        type: 'error',
        text: ledger.humanizeError(err),
      });
    }
  };

  const handleToggleMenuActive = async (item: MenuItem) => {
    setMenuFeedback(null);
    try {
      if (!user) throw new Error('Sesi berakhir. Masukkan PIN lagi.');
      const all = (await ledger.loadCatalog()).menuItems;
      const existing = all.find((m) => m.id === item.id);
      if (!existing) throw new Error('Item menu tidak ditemukan.');
      await ledger.saveMenuItem(user, {
        ...existing,
        isActive: !item.isActive,
      });
      await fetchWarungState();
    } catch (err) {
      setMenuFeedback({
        type: 'error',
        text: ledger.humanizeError(err),
      });
    }
  };

  // Kelola Bahan Baku & Mapping Handlers (owner)
  const selectIngredientForMapping = (ing: ledger.IngredientRecord) => {
    setMappingIngredientId(ing.id);
    setIngredientFeedback(null);
    const key = ing.name.trim().toLowerCase();
    const nextChecked: Record<string, boolean> = {};
    const nextDraft: Record<string, string> = {};
    const nextSnapshot: string[] = [];
    for (const m of allMenu) {
      if (!m.isActive) continue;
      const entry = m.recipe?.find((r) => r.ingredientId === ing.id);
      // Saran otomatis: menu yang sudah dipetakan atau namanya mengandung
      // nama bahan dicentang awal — owner tetap bisa mengubah.
      nextChecked[m.id] = Boolean(entry) || (key.length > 0 && m.name.toLowerCase().includes(key));
      nextDraft[m.id] = entry ? String(entry.qty) : '1';
      nextSnapshot.push(m.id);
    }
    setMappingChecked(nextChecked);
    setMappingDraft(nextDraft);
    setMappingSnapshotMenuIds(nextSnapshot);
  };

  const handleSaveIngredient = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLoading) return;
    setIsLoading(true);
    setIngredientFeedback(null);
    try {
      if (!user) throw new Error('Sesi berakhir. Masukkan PIN lagi.');
      const name = ingredientForm.name.trim();
      await ledger.saveIngredient(user, {
        id: crypto.randomUUID(),
        name,
        unit: ingredientForm.unit,
        isActive: true,
        sortOrder: ingredients.length + 1,
      });
      setIngredientForm((prev) => ({ ...prev, name: '' }));
      setIngredientFeedback({
        type: 'success',
        text: `Bahan "${name}" berhasil disimpan. Pilih tombol "Pilih untuk mapping" untuk memetakan ke menu.`,
      });
      await fetchWarungState();
    } catch (err) {
      setIngredientFeedback({
        type: 'error',
        text: ledger.humanizeError(err),
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleSaveMapping = async () => {
    if (isLoading || !mappingIngredientId) return;
    setIsLoading(true);
    setIngredientFeedback(null);
    try {
      if (!user) throw new Error('Sesi berakhir. Masukkan PIN lagi.');
      const ing = ingredients.find((i) => i.id === mappingIngredientId);
      if (!ing) throw new Error('Bahan tidak ditemukan. Muat ulang halaman.');

      // Validasi semua qty lebih dulu agar tidak ada penyimpanan parsial.
      const snapshotIds = new Set(mappingSnapshotMenuIds);
      const changes: Array<{ menuId: string; recipe: ledger.RecipeEntry[] }> = [];
      for (const m of activeMenu) {
        // Menu yang muncul setelah bahan dipilih (baru / direaktivasi) tidak
        // ada di snapshot seleksi — skip agar entry resepnya tidak terhapus.
        if (!snapshotIds.has(m.id)) continue;
        const currentRecipe = m.recipe ?? [];
        const existing = currentRecipe.find((r) => r.ingredientId === ing.id);
        const isChecked = Boolean(mappingChecked[m.id]);
        if (isChecked) {
          const qty = Number(parseDigits(mappingDraft[m.id] ?? '1'));
          if (!Number.isInteger(qty) || qty <= 0) {
            throw new Error(
              `Jumlah bahan untuk menu "${m.name}" harus bilangan bulat lebih dari 0.`
            );
          }
          if (existing && existing.qty === qty) continue;
          changes.push({
            menuId: m.id,
            recipe: [
              ...currentRecipe.filter((r) => r.ingredientId !== ing.id),
              { ingredientId: ing.id, qty },
            ],
          });
        } else {
          if (!existing) continue;
          changes.push({
            menuId: m.id,
            recipe: currentRecipe.filter((r) => r.ingredientId !== ing.id),
          });
        }
      }

      for (const change of changes) {
        await ledger.saveMenuRecipe(user, change.menuId, change.recipe);
      }

      setIngredientFeedback(
        changes.length === 0
          ? {
              type: 'success',
              text: `Tidak ada perubahan mapping untuk bahan "${ing.name}".`,
            }
          : {
              type: 'success',
              text: `Mapping bahan "${ing.name}" berhasil disimpan untuk ${changes.length} menu.`,
            }
      );
      await fetchWarungState();
    } catch (err) {
      setIngredientFeedback({
        type: 'error',
        text: ledger.humanizeError(err),
      });
      // Bisa jadi sebagian menu sudah tersimpan sebelum gagal — refresh agar
      // UI tidak menampilkan state resep yang usang.
      await fetchWarungState();
    } finally {
      setIsLoading(false);
    }
  };

  // Store QRIS Upload & Save Handler
  const handleSaveStoreQris = async (e: React.FormEvent) => {
    e.preventDefault();
    setSettingsFeedback(null);
    try {
      if (!user) throw new Error('Sesi berakhir. Masukkan PIN lagi.');
      await ledger.saveStoreSettings(user, {
        storeAddress: storeAddressInput.trim(),
        qrisMerchantName: qrisMerchantInput,
        qrisNmid: qrisNmidInput,
        qrisImageUrl: qrisPreviewDataUri,
      });
      setSettingsFeedback({
        type: 'success',
        text: 'QRIS standar Warung Mak Enot berhasil disimpan dan siap ditampilkan di layar Kasir.',
      });
      await fetchWarungState();
    } catch (err) {
      setSettingsFeedback({
        type: 'error',
        text: ledger.humanizeError(err),
      });
    }
  };

  // User Management Handlers
  const startEditUser = (u: PublicUserSummary) => {
    setEditingUserId(u.id);
    setUserFormName(u.name);
    setUserFormRole(u.role);
    setUserFormEmail(u.email ?? '');
    setUserFormPin('');
    setSettingsFeedback(null);
  };

  const resetUserForm = () => {
    setEditingUserId(null);
    setUserFormName('');
    setUserFormRole('cashier');
    setUserFormPin('');
    setUserFormEmail('');
  };

  const handleSaveUserForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setSettingsFeedback(null);
    try {
      if (!user) throw new Error('Sesi berakhir. Masukkan PIN lagi.');
      if (user.role !== 'owner') {
        throw new Error('Hanya Owner yang dapat mengelola pengguna.');
      }
      if (editingUserId) {
        const users = await ledger.listAppUsers();
        const existing = users.find((u) => u.id === editingUserId);
        if (!existing) throw new Error('Pengguna tidak ditemukan.');
        const updated: ledger.AppUserRecord = {
          ...existing,
          name: userFormName.trim() || existing.name,
          role: userFormRole,
          email: userFormEmail.trim() || null,
          pinHash:
            userFormPin && /^\d{4,6}$/.test(userFormPin)
              ? await ledger.pinHashForUser(existing.id, userFormPin)
              : existing.pinHash,
          isActive: existing.isActive,
        };
        await ledger.saveAppUser(user, updated);
        setSettingsFeedback({
          type: 'success',
          text: `Data pengguna "${userFormName}" berhasil diperbarui.`,
        });
      } else {
        if (!userFormPin || !/^\d{4,6}$/.test(userFormPin)) {
          throw new Error('Setiap pengguna wajib memiliki PIN 4 sampai 6 angka untuk login.');
        }
        const newId = crypto.randomUUID();
        const created: ledger.AppUserRecord = {
          id: newId,
          name: userFormName.trim(),
          role: userFormRole,
          email: userFormEmail.trim() || null,
          pinHash: await ledger.pinHashForUser(newId, userFormPin),
          isActive: true,
          createdAtMs: Date.now(),
        };
        await ledger.saveAppUser(user, created);
        setSettingsFeedback({
          type: 'success',
          text: `Pengguna baru "${userFormName}" (${userFormRole}) berhasil ditambahkan.`,
        });
      }
      resetUserForm();
      await fetchWarungState();
    } catch (err) {
      setSettingsFeedback({
        type: 'error',
        text: ledger.humanizeError(err),
      });
    }
  };

  const handleToggleUserActive = async (u: PublicUserSummary) => {
    setSettingsFeedback(null);
    try {
      if (!user) throw new Error('Sesi berakhir. Masukkan PIN lagi.');
      const users = await ledger.listAppUsers();
      const existing = users.find((x) => x.id === u.id);
      if (!existing) throw new Error('Pengguna tidak ditemukan.');
      await ledger.saveAppUser(user, { ...existing, isActive: !u.isActive });
      await fetchWarungState();
    } catch (err) {
      setSettingsFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Gagal mengubah status aktif pengguna.',
      });
    }
  };

  const handleConfirmCancelTransaction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelTargetTx) return;
    setOwnerFeedback(null);
    try {
      if (!user) throw new Error('Sesi berakhir. Masukkan PIN lagi.');
      const reason = cancelReasonInput.trim();
      await ledger.cancelTransaction(user, cancelTargetTx.id, reason);
      cancelTxDialogRef.current?.close();
      // Perbarui riwayat di layar dari nota yang sudah dibuka Owner, bukan
      // membaca ulang seluruh riwayat dari server.
      setAllTransactions((prev) =>
        upsertById(prev, {
          ...cancelTargetTx,
          status: 'cancelled',
          cancelledAt: new Date().toISOString(),
          cancelledByUserId: user.userId,
          cancelReason: reason,
        })
      );
      setCancelTargetTx(null);
      setCancelReasonInput('');
      setOwnerFeedback({
        type: 'success',
        text: `Transaksi ${cancelTargetTx.invoiceNumber} telah dibatalkan dan dicatat ke AuditLog.`,
      });
      await fetchWarungState();
    } catch (err) {
      setOwnerFeedback({
        type: 'error',
        text:
          ledger.humanizeError(err),
      });
    }
  };

  // Cetak struk: clone isi struk ke elemen terpisah di body, print, bersihkan.
  const handlePrintReceipt = () => {
    const source = document.getElementById('receipt-print-root');
    if (!source) return;
    let printArea = document.getElementById('print-area');
    if (!printArea) {
      printArea = document.createElement('div');
      printArea.id = 'print-area';
      printArea.style.display = 'none';
      document.body.appendChild(printArea);
    }
    // Clone elemen UTUH (termasuk class thermal-receipt), bukan hanya isinya.
    // Sebelumnya class wrapper hilang sehingga lebar, padding, dan font-size
    // struk cetak berbeda dari preview.
    printArea.innerHTML = source.outerHTML;
    // Hindari ID duplikat di DOM selama proses cetak
    const cloned = printArea.firstElementChild as HTMLElement | null;
    if (cloned) cloned.removeAttribute('id');
    document.body.classList.add('printing-receipt');
    // Pastikan terlihat saat print (inline style akan kalah dari @media print !important)
    printArea.style.display = 'block';
    window.print();
    setTimeout(() => {
      document.body.classList.remove('printing-receipt');
      printArea?.remove();
    }, 500);
  };

  // Cetak laporan transaksi lengkap sesuai periode filter (khusus Owner).
  const handlePrintTransactionReport = () => {
    if (!reportAreaRef.current) return;
    let area = document.getElementById('report-print-area');
    if (!area) {
      area = document.createElement('div');
      area.id = 'report-print-area';
      area.style.display = 'none';
      document.body.appendChild(area);
    }
    area.innerHTML = reportAreaRef.current.innerHTML;
    document.body.classList.add('printing-report');
    area.style.display = 'block';
    window.print();
    setTimeout(() => {
      document.body.classList.remove('printing-report');
      area?.remove();
    }, 500);
  };

  // Cetak langsung ke printer thermal Bluetooth (ESC/POS) — Android/PC Chrome.
  const [btPrinting, setBtPrinting] = useState(false);
  const reportAreaRef = useRef<HTMLDivElement | null>(null);
  const reportGeneratedAt = new Date().toLocaleString('id-ID', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const periodLabel = `${txFilter.day} ${monthOptions[Number(txFilter.month) - 1]} ${txFilter.year}`;
  const paidReportTx = filteredTransactions.filter((t) => t.status === 'paid');
  const cancelledReportTx = filteredTransactions.filter(
    (t) => t.status === 'cancelled'
  );
  const reportTotalPaid = paidReportTx.reduce(
    (acc, t) => acc + t.totalAmount,
    0
  );
  const reportTotalCash = paidReportTx
    .filter((t) => t.paymentMethod === 'cash')
    .reduce((acc, t) => acc + t.totalAmount, 0);
  const reportTotalQris = paidReportTx
    .filter((t) => t.paymentMethod === 'qris')
    .reduce((acc, t) => acc + t.totalAmount, 0);
  const [btNotice, setBtNotice] = useState<string | null>(null);
  const handleBluetoothPrint = async () => {
    if (!receiptTx) return;
    setBtPrinting(true);
    setBtNotice(null);
    try {
      const data = buildEscPos(
        {
          storeName: storeSettings.storeName,
          storeAddress: storeSettings.storeAddress || STORE_ADDRESS,
          qrisNmid: storeSettings.qrisNmid,
          invoiceNumber: receiptTx.invoiceNumber,
          createdAtMs: new Date(receiptTx.createdAt).getTime(),
          cashierName: receiptTx.createdByName || '-',
          items: receiptTx.items.map((it) => ({
            name: it.itemNameSnapshot,
            qty: it.quantity,
            unitPrice: it.unitPriceSnapshot,
            lineTotal: it.lineTotal,
          })),
          totalAmount: receiptTx.totalAmount,
          paidAmount: receiptTx.paidAmount,
          paymentMethod: receiptTx.paymentMethod,
          changeAmount: receiptTx.changeAmount,
          cancelled: receiptTx.status === 'cancelled',
          cancelReason: receiptTx.cancelReason,
        },
        58
      );
      await printEscPosViaBluetooth(data, 'RPP');
      setBtNotice('✅ Struk terkirim ke printer.');
    } catch (err) {
      setBtNotice(
        err instanceof Error
          ? `❌ ${err.message}`
          : '❌ Gagal mencetak ke printer Bluetooth.'
      );
    } finally {
      setBtPrinting(false);
    }
  };

  // ============================================================================
  // VIEW 1: LAYAR KUNCI PIN KASIR & LOGIN OWNER (TANPA KETERANGAN DEMO / HARDCODE)
  // ============================================================================
  if (!user) {
    return (
      <main className="flex min-h-[100dvh] flex-col items-center justify-center bg-[#F8FAFC] p-4">
        <div className="w-full max-w-md rounded-2xl border border-[#E2E8F0] bg-[#FFFFFF] p-6 shadow-lg">
          <div className="mb-5 text-center">
            <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#EA580C] text-3xl text-white shadow">
              🍲
            </div>
            <h1 className="text-2xl font-extrabold text-[#0F172A]">
              {storeSettings.storeName}
            </h1>
            <p className="text-sm text-[#475569]">
              {STORE_ADDRESS}
            </p>
            <p className="mt-1 text-[10px] font-bold tabular-nums text-slate-400">
              Versi {APP_VERSION}
            </p>
          </div>

          {authBanner && (
            <div
              role="alert"
              className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs font-semibold text-[#D97706]"
            >
              🔒 {authBanner}
            </div>
          )}

          {authError && (
            <div
              role="alert"
              className="mb-4 rounded-xl border border-red-300 bg-red-50 p-3 text-xs font-bold text-[#DC2626]"
            >
              ⚠️ {authError}
            </div>
          )}

          <div>
            <div className="mb-4 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] py-3 text-center">
              <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-[#475569]">
                Masukkan PIN Anda (4–6 Angka)
              </p>
              <div className="tabular-nums h-9 text-3xl font-extrabold tracking-[0.35em] text-[#0F172A]">
                {pinInput ? '•'.repeat(pinInput.length) : '— — — —'}
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
                <button
                  key={digit}
                  type="button"
                  onClick={() => {
                    if (pinInput.length < 6) {
                      setPinInput((prev) => prev + digit);
                      setAuthError(null);
                    }
                  }}
                  className="touch-target tabular-nums h-14 rounded-xl border border-[#E2E8F0] bg-white text-xl font-extrabold text-[#0F172A] shadow-sm hover:bg-slate-50"
                >
                  {digit}
                </button>
              ))}
              <button
                type="button"
                onClick={() => {
                  setPinInput('');
                  setAuthError(null);
                }}
                className="touch-target h-14 rounded-xl border border-red-200 bg-red-50 text-xs font-bold text-[#DC2626] hover:bg-red-100"
              >
                Hapus
              </button>
              <button
                type="button"
                onClick={() => {
                  if (pinInput.length < 6) {
                    setPinInput((prev) => prev + '0');
                    setAuthError(null);
                  }
                }}
                className="touch-target tabular-nums h-14 rounded-xl border border-[#E2E8F0] bg-white text-xl font-extrabold text-[#0F172A] shadow-sm hover:bg-slate-50"
              >
                0
              </button>
              <button
                type="button"
                disabled={isLoading || pinInput.length < 4}
                onClick={() => handlePinLogin()}
                className="touch-target h-14 rounded-xl bg-[#16A34A] text-sm font-extrabold text-white shadow hover:bg-green-700 disabled:opacity-50"
              >
                Masuk →
              </button>
            </div>
          </div>
        </div>
      </main>
    );
  }

  // Daftar input stok awal bahan baku untuk form buka shift (Owner).
  // Null bila tidak ada bahan aktif — blok disembunyikan sepenuhnya.
  const renderOpeningIngredientsBlock = (idPrefix: string) => {
    if (activeIngredients.length === 0) return null;
    return (
      <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
        <p className="text-xs font-bold text-[#475569]">
          Stok Awal Bahan Baku
        </p>
        <p className="mt-1 text-[11px] font-normal text-[#64748B]">
          Stok fisik bahan saat shift dimulai; dipakai untuk rekap bahan.
          Kosongkan bila tidak dihitung (dianggap 0).
        </p>
        <div className="mt-2 space-y-2">
          {activeIngredients.map((ing) => (
            <div key={ing.id} className="flex items-center gap-2">
              <label
                htmlFor={`${idPrefix}-ing-${ing.id}`}
                className="flex-1 text-xs font-bold text-[#0F172A]"
              >
                {ing.name}
                <span className="ml-1 font-normal text-[#64748B]">
                  ({ing.unit})
                </span>
              </label>
              <input
                id={`${idPrefix}-ing-${ing.id}`}
                type="text"
                inputMode="numeric"
                enterKeyHint="next"
                value={formatThousands(openingIngredientsInput[ing.id] ?? '')}
                onChange={(e) =>
                  setOpeningIngredientsInput((prev) => ({
                    ...prev,
                    [ing.id]: parseDigits(e.target.value),
                  }))
                }
                placeholder="0"
                className="touch-target tabular-nums w-24 rounded-xl border border-[#E2E8F0] px-2 py-2 text-right text-xs font-bold"
              />
            </div>
          ))}
        </div>
      </div>
    );
  };

  // ============================================================================
  // AUTHENTICATED SHELL WITH STRICT ROLE-SEPARATED NAVIGATION
  // ============================================================================
  return (
    <IdleTimeoutProvider
      timeoutMs={3 * 60 * 1000}
      isAuthenticated={Boolean(user)}
      onBeforeLock={preserveDraftCartToSessionStorage}
      onIdleLock={handleIdleLock}
    >
      <div className="min-h-[100dvh] bg-[#F8FAFC] pb-20">
        <HeaderSessionBar
          user={user}
          storeName={storeSettings.storeName}
          currentBook={currentBook}
          onLogoutClick={() => void handleFullLogout()}
        />

        {/* Banner versi baru tersedia */}
        {newVersionAvailable && (
          <div className="mx-auto max-w-7xl px-2.5 pt-2 sm:px-4">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border-2 border-[#2563EB] bg-blue-50 p-3 shadow-sm">
              <p className="text-xs font-extrabold text-[#2563EB]">
                🔄 Aplikasi baru tersedia. Tekan Keluar lalu masuk lagi untuk
                memuat versi terbaru.
              </p>
              <button
                type="button"
                onClick={() => void handleFullLogout()}
                className="touch-target rounded-lg bg-[#2563EB] px-3 py-2 text-xs font-extrabold text-white"
              >
                Perbarui Sekarang
              </button>
            </div>
          </div>
        )}

        {/* Notifikasi: shift menunggu konfirmasi Owner */}
        {user.role === 'owner' && pendingCloseShifts.length > 0 && (
          <div className="mx-auto max-w-7xl px-2.5 pt-2 sm:px-4">
            <div className="rounded-xl border-2 border-[#D97706] bg-amber-50 p-3 shadow-sm">
              <p className="text-sm font-extrabold text-[#D97706]">
                ⏳ {pendingCloseShifts.length} shift menunggu konfirmasi Anda
              </p>
              {pendingCloseShifts.map((b) => (
                <p
                  key={b.id}
                  className="tabular-nums mt-1 text-xs font-bold text-[#92400E]"
                >
                  • {b.shiftLabel} ({b.bookDate}) — kasir {b.cashierName || '—'},
                  selisih tunai {formatRupiah(b.cashDifference ?? 0)}, QRIS{' '}
                  {formatRupiah(b.qrisDifference ?? 0)}
                </p>
              ))}
              <button
                type="button"
                onClick={() => setActiveTab('closing')}
                className="touch-target mt-2 w-full rounded-lg bg-[#D97706] py-2 text-xs font-extrabold text-white"
              >
                Konfirmasi Sekarang
              </button>
            </div>
          </div>
        )}

        {/* Peringatan merah: shift hari sebelumnya belum ditutup */}
        {currentBook && ledger.isStaleShift(currentBook) && (
          <div
            role="status"
            className="mx-auto max-w-7xl px-2.5 pt-2 sm:px-4"
          >
            <div className="rounded-xl border-2 border-[#D97706] bg-amber-50 p-3 shadow-sm">
              <p className="text-sm font-extrabold text-[#D97706]">
                ⏰ Shift sejak {currentBook.bookDate} masih{' '}
                {currentBook.status === 'menunggu_konfirmasi'
                  ? 'menunggu konfirmasi Owner'
                  : 'berjalan'}
              </p>
              <p className="mt-1 text-xs font-bold text-[#92400E]">
                Warung buka 24 jam — shift boleh melewati tengah malam, jadi
                transaksi tetap dilayani. Tutup shift ini saat pergantian kasir
                agar kas tiap orang terpisah rapi.
              </p>
              <button
                type="button"
                onClick={() => setActiveTab('closing')}
                className="touch-target mt-2 w-full rounded-lg bg-[#D97706] py-2 text-xs font-extrabold text-white"
              >
                Ke Halaman Tutup Shift
              </button>
            </div>
          </div>
        )}

        {/* Navigation Tabs: Compact Minimalist Segmented Control */}
        <nav
          aria-label="Menu Utama Aplikasi"
          className="border-b border-[#E2E8F0] bg-white px-2.5 py-1.5 sm:px-4"
        >
          <div className="mx-auto max-w-7xl">
            {user.role === 'owner' ? (
              <div className="grid grid-cols-3 gap-1 rounded-xl bg-[#F8FAFC] p-1 sm:grid-cols-7">
                <button
                  type="button"
                  onClick={() => setActiveTab('owner')}
                  className={`flex h-8 items-center justify-center gap-1 rounded-lg px-2 text-[11px] font-extrabold transition sm:text-xs ${
                    activeTab === 'owner'
                      ? 'bg-[#2563EB] text-white shadow-sm'
                      : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  <span>📊</span>
                  <span className="truncate">Dashboard</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('menu_mgmt')}
                  className={`flex h-8 items-center justify-center gap-1 rounded-lg px-2 text-[11px] font-extrabold transition sm:text-xs ${
                    activeTab === 'menu_mgmt'
                      ? 'bg-[#2563EB] text-white shadow-sm'
                      : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  <span>🍽️</span>
                  <span className="truncate">Menu & Harga</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('settings_users')}
                  className={`flex h-8 items-center justify-center gap-1 rounded-lg px-2 text-[11px] font-extrabold transition sm:text-xs ${
                    activeTab === 'settings_users'
                      ? 'bg-[#2563EB] text-white shadow-sm'
                      : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  <span>⚙️</span>
                  <span className="truncate">QRIS & User</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('today_tx')}
                  className={`flex h-8 items-center justify-center gap-1 rounded-lg px-2 text-[11px] font-extrabold transition sm:text-xs ${
                    activeTab === 'today_tx'
                      ? 'bg-[#2563EB] text-white shadow-sm'
                      : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  <span>🧾</span>
                  <span className="truncate">Transaksi</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('closing')}
                  className={`flex h-8 items-center justify-center gap-1 rounded-lg px-2 text-[11px] font-extrabold transition sm:text-xs ${
                    activeTab === 'closing'
                      ? 'bg-[#2563EB] text-white shadow-sm'
                      : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  <span className="relative">
                    📘
                    {pendingCloseShifts.length > 0 && (
                      <span className="absolute -right-1.5 -top-1.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-[#DC2626] text-[8px] font-extrabold text-white">
                        {pendingCloseShifts.length}
                      </span>
                    )}
                  </span>
                  <span className="truncate">Tutup Buku</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('cash')}
                  className={`flex h-8 items-center justify-center gap-1 rounded-lg px-2 text-[11px] font-extrabold transition sm:text-xs ${
                    activeTab === 'cash'
                      ? 'bg-[#2563EB] text-white shadow-sm'
                      : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  <span>💸</span>
                  <span className="truncate">Kas Harian</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('pos')}
                  className={`flex h-8 items-center justify-center gap-1 rounded-lg px-2 text-[11px] font-extrabold transition sm:text-xs ${
                    activeTab === 'pos'
                      ? 'bg-[#2563EB] text-white shadow-sm'
                      : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  <span>🍛</span>
                  <span className="truncate">Kasir POS</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('guide')}
                  className={`flex h-8 items-center justify-center gap-1 rounded-lg px-2 text-[11px] font-extrabold transition sm:text-xs ${
                    activeTab === 'guide'
                      ? 'bg-[#2563EB] text-white shadow-sm'
                      : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  <span>📖</span>
                  <span className="truncate">Panduan</span>
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-5 gap-1 rounded-xl bg-[#F8FAFC] p-1">
                <button
                  type="button"
                  onClick={() => setActiveTab('pos')}
                  className={`flex h-8 items-center justify-center gap-1 rounded-lg px-1.5 text-[11px] font-extrabold transition sm:text-xs ${
                    activeTab === 'pos'
                      ? 'bg-[#2563EB] text-white shadow-sm'
                      : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  <span>🍛</span>
                  <span className="truncate">Kasir</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('today_tx')}
                  className={`tabular-nums flex h-8 items-center justify-center gap-1 rounded-lg px-1.5 text-[11px] font-extrabold transition sm:text-xs ${
                    activeTab === 'today_tx'
                      ? 'bg-[#2563EB] text-white shadow-sm'
                      : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  <span>🧾</span>
                  <span className="truncate">
                    Transaksi ({transactions.filter((t) => t.status === 'paid').length})
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('cash')}
                  className={`flex h-8 items-center justify-center gap-1 rounded-lg px-1.5 text-[11px] font-extrabold transition sm:text-xs ${
                    activeTab === 'cash'
                      ? 'bg-[#2563EB] text-white shadow-sm'
                      : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  <span>💸</span>
                  <span className="truncate">Kas</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('closing')}
                  className={`flex h-8 items-center justify-center gap-1 rounded-lg px-1.5 text-[11px] font-extrabold transition sm:text-xs ${
                    activeTab === 'closing'
                      ? 'bg-[#2563EB] text-white shadow-sm'
                      : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  <span className="relative">
                    📘
                    {pendingCloseShifts.length > 0 && (
                      <span className="absolute -right-1.5 -top-1.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-[#D97706] text-[8px] font-extrabold text-white">
                        !
                      </span>
                    )}
                  </span>
                  <span className="truncate">Tutup Buku</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('guide')}
                  className={`flex h-8 items-center justify-center gap-1 rounded-lg px-1.5 text-[11px] font-extrabold transition sm:text-xs ${
                    activeTab === 'guide'
                      ? 'bg-[#2563EB] text-white shadow-sm'
                      : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  <span>📖</span>
                  <span className="truncate">Panduan</span>
                </button>
              </div>
            )}
          </div>
        </nav>

        <main className="mx-auto max-w-7xl px-3 py-2.5 sm:px-4 sm:py-4">
          {/* ==================================================================
              VIEW KASIR POS VISUAL (OPTIMAL ANDROID >= 6 INCI)
          ================================================================== */}
          {activeTab === 'pos' && (
            <div className="pos-split grid grid-cols-1 gap-4 pb-20 md:grid-cols-12 md:gap-6 md:pb-4">
              <section className="pos-catalog-container md:col-span-6">
                {currentBook?.status !== 'open' ? (
                  <div
                    role="alert"
                    className="mb-2.5 rounded-xl border border-red-300 bg-red-50 p-2.5 text-xs font-bold text-[#DC2626]"
                  >
                    {currentBook?.status === 'menunggu_konfirmasi'
                      ? '⏳ Shift telah diajukan tutup. Transaksi terkunci sampai Owner mengonfirmasi.'
                      : '🔒 Belum ada shift aktif. Owner harus membuka buku shift terlebih dahulu.'}
                  </div>
                ) : !isShiftHolder ? (
                  <div
                    role="alert"
                    className="mb-2.5 rounded-xl border-2 border-[#DC2626] bg-red-50 p-3 text-xs font-bold text-[#DC2626]"
                  >
                    🚫 Shift aktif ini dipegang oleh{' '}
                    <strong>{currentBook?.cashierName || 'kasir lain'}</strong>,
                    bukan Anda. Anda tidak dapat membuat transaksi atau mencatat
                    kas. Minta Owner menutup shift tersebut lebih dulu.
                  </div>
                ) : null}

                {/* Quick Search Menu */}
                <div className="mb-2.5">
                  <div className="relative">
                    <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-[#475569]">
                      🔍
                    </span>
                    <input
                      id="menu-quick-search"
                      type="text"
                      value={menuSearchInput}
                      onChange={(e) => setMenuSearchInput(e.target.value)}
                      placeholder="Cari menu… (mis. kopi, soto, es teh)"
                      aria-label="Cari menu cepat"
                      className="touch-target w-full rounded-xl border border-[#E2E8F0] bg-white py-2.5 pl-9 pr-9 text-sm font-semibold text-[#0F172A] placeholder:font-medium placeholder:text-[#94A3B8]"
                    />
                    {menuSearchInput && (
                      <button
                        type="button"
                        onClick={() => setMenuSearchInput('')}
                        aria-label="Bersihkan pencarian"
                        className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full bg-[#F1F5F9] text-xs font-bold text-[#475569]"
                      >
                        ✕
                      </button>
                    )}
                  </div>
                  {menuSearchInput && (
                    <p className="mt-1 text-[11px] font-semibold text-[#475569]">
                      {filteredMenu.length} menu cocok untuk "
                      {menuSearchInput.trim()}"
                    </p>
                  )}
                </div>

                {/* Quick Access: Sering Dibeli (pola pembelian) */}
                {frequentMenu.length > 0 && !menuSearchInput && (
                  <div className="mb-3">
                    <p className="mb-1.5 flex items-center gap-1 text-[11px] font-extrabold uppercase tracking-wider text-[#EA580C]">
                      ⚡ Sering Dibeli
                    </p>
                    <div className="no-scrollbar flex gap-2 overflow-x-auto pb-1">
                      {frequentMenu.map((item) => {
                        const inCartFav = cart.find(
                          (c) => c.menuItemId === item.id
                        );
                        return (
                          <button
                            key={`fav-${item.id}`}
                            type="button"
                            disabled={currentBook?.status !== 'open'}
                            onClick={() => addMenuToCart(item)}
                            className={`touch-target flex w-28 shrink-0 flex-col rounded-xl border p-2 text-left transition active:scale-95 ${
                              inCartFav
                                ? 'border-2 border-[#2563EB] bg-blue-50/50'
                                : 'border-[#FDBA74] bg-amber-50/70'
                            }`}
                          >
                            <span className="flex items-center gap-1">
                              {item.imageUrl?.startsWith('data:image/svg') ? (
                                <img
                                  src={item.imageUrl}
                                  alt=""
                                  className="h-6 w-6 rounded-md"
                                />
                              ) : (
                                <span className="text-base">🍲</span>
                              )}
                              <span className="line-clamp-2 flex-1 text-[11px] font-extrabold leading-tight text-[#0F172A]">
                                {item.name}
                              </span>
                            </span>
                            <span className="tabular-nums mt-1 text-[11px] font-extrabold text-[#16A34A]">
                              {formatRupiah(item.salePrice)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="no-scrollbar sticky top-[45px] z-20 -mx-3 mb-2.5 flex items-center gap-1.5 overflow-x-auto bg-[#F8FAFC]/95 px-3 py-1.5 backdrop-blur md:static md:mx-0 md:flex-wrap md:bg-transparent md:px-0 md:py-0">
                  <button
                    type="button"
                    onClick={() => setSelectedCategoryId('ALL')}
                    className={`flex h-8 shrink-0 items-center rounded-full px-3 text-xs font-bold whitespace-nowrap transition active:scale-95 ${
                      selectedCategoryId === 'ALL'
                        ? 'bg-[#2563EB] text-white shadow-sm'
                        : 'border border-[#E2E8F0] bg-white text-[#475569]'
                    }`}
                  >
                    Semua ({activeMenu.length})
                  </button>
                  {categories.map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => setSelectedCategoryId(cat.id)}
                      className={`flex h-7 shrink-0 items-center rounded-full px-2.5 text-[10px] font-bold whitespace-nowrap transition active:scale-95 sm:text-[11px] ${
                        selectedCategoryId === cat.id
                          ? 'bg-[#EA580C] text-white shadow-sm'
                          : 'border border-[#E2E8F0] bg-white text-[#475569]'
                      }`}
                    >
                      {shortCategory(cat.name)}
                    </button>
                  ))}
                </div>

                <div className="pos-menu-grid">
                  {filteredMenu.map((item) => {
                    const inCart = cart.find((c) => c.menuItemId === item.id);
                    return (
                      <div
                        key={item.id}
                        className={`group relative flex flex-col overflow-hidden rounded-2xl border text-left shadow-sm transition ${
                          inCart
                            ? 'border-2 border-[#2563EB] bg-blue-50/30'
                            : 'border-[#E2E8F0] bg-[#FFFFFF]'
                        }`}
                      >
                        <button
                          type="button"
                          disabled={currentBook?.status !== 'open'}
                          onClick={() => addMenuToCart(item)}
                          className="touch-target flex flex-1 flex-col text-left"
                        >
                          <div className="menu-card-media relative bg-amber-50">
                            {item.imageUrl ? (
                              <img
                                src={item.imageUrl}
                                alt={item.name}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <div className="flex h-full w-full items-center justify-center text-5xl">
                                🍲
                              </div>
                            )}
                            {inCart && (
                              <span className="tabular-nums absolute right-2 top-2 flex h-8 min-w-8 items-center justify-center rounded-full bg-[#2563EB] px-2 text-xs font-extrabold text-white shadow">
                                {inCart.quantity}x
                              </span>
                            )}
                          </div>
                          <div className="flex flex-1 flex-col justify-between p-1.5 sm:p-2">
                            <h3 className="line-clamp-2 min-h-[2.1em] text-[11px] font-extrabold leading-[1.15] text-[#0F172A] sm:text-xs">
                              {item.name}
                            </h3>
                            <div className="mt-1 flex items-center justify-between">
                              <span className="tabular-nums text-xs font-extrabold text-[#16A34A] sm:text-sm">
                                {formatRupiah(item.salePrice)}
                              </span>
                            </div>
                          </div>
                        </button>

                        {inCart && (
                          <div className="flex items-center justify-between border-t border-blue-200 bg-blue-50/80 px-2 py-1">
                            <button
                              type="button"
                              aria-label={`Kurangi 1 ${item.name}`}
                              onClick={() => adjustCartQuantity(item.id, -1)}
                              className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#E2E8F0] bg-white text-sm font-extrabold text-[#DC2626] shadow-sm active:scale-95"
                            >
                              −
                            </button>
                            <span className="tabular-nums text-[11px] font-extrabold text-[#2563EB]">
                              {inCart.quantity} porsi
                            </span>
                            <button
                              type="button"
                              aria-label={`Tambah 1 ${item.name}`}
                              onClick={() => addMenuToCart(item)}
                              className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#2563EB] text-sm font-extrabold text-white shadow-sm active:scale-95"
                            >
                              +
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>

              <aside ref={checkoutPanelRef} className="md:col-span-6">
                <div className="pos-checkout-panel sticky top-20 rounded-2xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 shadow-md sm:p-5">
                  <div className="mb-4 flex items-center justify-between border-b border-[#E2E8F0] pb-3">
                    <div>
                      <h2 className="text-base font-extrabold text-[#0F172A]">
                        Ringkasan Transaksi
                      </h2>
                      <p className="text-xs text-[#475569]">
                        Hitung pesanan pelanggan & kembalian otomatis
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={cart.length === 0}
                      onClick={() => {
                        setCart([]);
                        setPaidAmountInput('');
                        setPosNotice(null);
                        window.sessionStorage.removeItem(
                          DRAFT_CART_STORAGE_KEY
                        );
                      }}
                      className="touch-target rounded-xl bg-[#DC2626] px-3 py-2 text-xs font-extrabold text-white hover:bg-red-700 disabled:opacity-40"
                    >
                      Reset Pesanan
                    </button>
                  </div>

                  {posNotice && (
                    <div
                      role="status"
                      className={`mb-4 rounded-xl border p-3 text-xs font-bold ${
                        posNotice.type === 'success'
                          ? 'border-emerald-300 bg-emerald-50 text-[#16A34A]'
                          : 'border-red-300 bg-red-50 text-[#DC2626]'
                      }`}
                    >
                      {posNotice.text}
                    </div>
                  )}

                  {cart.length === 0 ? (
                    <div className="my-5 rounded-xl border border-dashed border-[#E2E8F0] bg-[#F8FAFC] p-5 text-center text-sm font-medium text-[#475569]">
                      Ketuk gambar menu di samping untuk mulai menghitung
                      pesanan.
                    </div>
                  ) : (
                    <div className="pos-cart-list mb-4 flex-1 space-y-2 overflow-y-auto pr-1">
                      {cart.map((entry) => (
                        <div
                          key={entry.menuItemId}
                          className="flex items-center justify-between rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-2.5"
                        >
                          <div className="min-w-0 flex-1 pr-2">
                            <p className="truncate text-sm font-bold text-[#0F172A]">
                              {entry.name}
                            </p>
                            <p className="tabular-nums text-xs text-[#475569]">
                              {formatRupiah(entry.unitPrice)} × {entry.quantity}{' '}
                              ={' '}
                              <strong className="text-[#0F172A]">
                                {formatRupiah(entry.unitPrice * entry.quantity)}
                              </strong>
                            </p>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              aria-label={`Kurangi ${entry.name}`}
                              onClick={() =>
                                adjustCartQuantity(entry.menuItemId, -1)
                              }
                              className="touch-target flex h-11 w-11 items-center justify-center rounded-xl border border-[#E2E8F0] bg-white text-lg font-extrabold text-[#0F172A]"
                            >
                              −
                            </button>
                            <span className="tabular-nums w-7 text-center text-sm font-extrabold text-[#0F172A]">
                              {entry.quantity}
                            </span>
                            <button
                              type="button"
                              aria-label={`Tambah ${entry.name}`}
                              onClick={() =>
                                adjustCartQuantity(entry.menuItemId, 1)
                              }
                              className="touch-target flex h-11 w-11 items-center justify-center rounded-xl bg-[#2563EB] text-lg font-extrabold text-white"
                            >
                              +
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Payment Method Selector */}
                  <div className="mb-4">
                    <p className="mb-1.5 text-xs font-bold uppercase tracking-wider text-[#475569]">
                      Metode Pembayaran
                    </p>
                    <div className="grid grid-cols-2 gap-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          setPaymentMethod('cash');
                          setPaidAmountInput('');
                        }}
                        className={`touch-target rounded-xl border py-3 text-sm font-extrabold ${
                          paymentMethod === 'cash'
                            ? 'border-[#2563EB] bg-blue-50 text-[#2563EB]'
                            : 'border-[#E2E8F0] bg-white text-[#475569]'
                        }`}
                      >
                        💵 Cash (Tunai)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPaymentMethod('qris');
                          setPaidAmountInput(String(cartTotal));
                        }}
                        className={`touch-target rounded-xl border py-3 text-sm font-extrabold ${
                          paymentMethod === 'qris'
                            ? 'border-[#D97706] bg-amber-50 text-[#D97706]'
                            : 'border-[#E2E8F0] bg-white text-[#475569]'
                        }`}
                      >
                        📱 QRIS Toko
                      </button>
                    </div>
                  </div>

                  {/* Cash Input vs Uploaded Store QRIS Display */}
                  {paymentMethod === 'cash' ? (
                    <div className="mb-4 space-y-2.5">
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                        <button
                          type="button"
                          onClick={() => setPaidAmountInput(String(cartTotal))}
                          className={`touch-target rounded-xl border px-2 py-2 text-xs font-extrabold ${
                            effectivePaidAmount === cartTotal && cartTotal > 0
                              ? 'border-[#16A34A] bg-emerald-50 text-[#16A34A] ring-2 ring-[#16A34A]/30'
                              : 'border-dashed border-[#16A34A] bg-emerald-50/40 text-[#16A34A] hover:bg-emerald-50'
                          }`}
                        >
                          Uang Pas
                        </button>
                        {[20000, 50000, 100000].map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => setPaidAmountInput(String(preset))}
                            className={`touch-target tabular-nums rounded-xl border px-2 py-2 text-xs font-extrabold ${
                              effectivePaidAmount === preset
                                ? 'border-[#2563EB] bg-blue-50 text-[#2563EB]'
                                : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#0F172A] hover:bg-blue-50'
                            }`}
                          >
                            {formatRupiah(preset)}
                          </button>
                        ))}
                      </div>
                      {!paidAmountInput.trim() && (
                        <p className="animate-pulse rounded-xl border-2 border-[#D97706] bg-amber-50 p-2.5 text-center text-xs font-extrabold text-[#D97706]">
                          👆 Pilih uang pas / pecahan di atas, atau ketik
                          nominal uang yang diterima
                        </p>
                      )}
                      <div>
                        <label
                          htmlFor="pos-paid-amount"
                          className="mb-1 block text-xs font-bold text-[#475569]"
                        >
                          Nominal Uang Diterima (Rp)
                        </label>
                        <input
                          id="pos-paid-amount"
                          type="text"
                          inputMode="numeric"
                          enterKeyHint="done"
                          value={formatThousands(paidAmountInput)}
                          onChange={(e) =>
                            setPaidAmountInput(parseDigits(e.target.value))
                          }
                          placeholder="Ketik nominal uang diterima"
                          aria-errormessage="pos-paid-error"
                          className="touch-target tabular-nums w-full rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 text-base font-extrabold text-[#0F172A]"
                        />
                        <div id="pos-paid-error" className="field-error-msg">
                          <span aria-hidden="true">⚠️</span> Uang diterima
                          kurang dari Total Bayar.
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="mb-4 rounded-2xl border border-amber-200 bg-amber-50/60 p-3 text-center">
                      <p className="text-xs font-extrabold text-[#0F172A]">
                        {storeSettings.qrisMerchantName || storeSettings.storeName}
                      </p>
                      {storeSettings.qrisNmid && (
                        <p className="tabular-nums text-[11px] text-[#475569]">
                          NMID: {storeSettings.qrisNmid}
                        </p>
                      )}
                      {storeSettings.qrisImageUrl ? (
                        <div className="mt-2 flex flex-col items-center">
                          <img
                            src={storeSettings.qrisImageUrl}
                            alt="Kode QRIS Standar Toko"
                            className="max-h-48 w-auto rounded-xl border border-[#E2E8F0] bg-white p-2 shadow-sm"
                          />
                          <button
                            type="button"
                            onClick={() => qrisCustomerDialogRef.current?.showModal()}
                            className="touch-target mt-2 w-full rounded-xl border border-[#D97706] bg-white py-2 text-xs font-extrabold text-[#D97706]"
                          >
                            🔍 Tampilkan QRIS Layar Penuh untuk Pelanggan
                          </button>
                        </div>
                      ) : (
                        <p className="mt-2 rounded-xl bg-white p-3 text-xs font-semibold text-[#D97706]">
                          Gambar kode QRIS standar toko belum di-upload oleh Owner
                          (Unggah di menu ⚙️ QRIS Toko & Manajemen User).
                        </p>
                      )}
                    </div>
                  )}

                  {/* Totals & Change Summary */}
                  <div className="mb-4 space-y-2 rounded-xl bg-[#F8FAFC] p-3.5">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-bold text-[#475569]">
                        Total Bayar
                      </span>
                      <span className="tabular-nums text-xl font-extrabold text-[#0F172A]">
                        {formatRupiah(cartTotal)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between border-t border-[#E2E8F0] pt-2">
                      <span className="text-sm font-bold text-[#475569]">
                        Kembalian
                      </span>
                      <span
                        className={`tabular-nums text-lg font-extrabold ${
                          computedChange < 0
                            ? 'text-[#DC2626]'
                            : 'text-[#16A34A]'
                        }`}
                      >
                        {cartTotal === 0
                          ? 'Rp 0'
                          : computedChange < 0
                            ? `Kurang ${formatRupiah(Math.abs(computedChange))}`
                            : formatRupiah(computedChange)}
                      </span>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={
                      isLoading ||
                      cart.length === 0 ||
                      currentBook?.status !== 'open' ||
                      !isShiftHolder ||
                      (paymentMethod === 'cash' && !paidAmountInput.trim())
                    }
                    onClick={handleCheckout}
                    className="touch-target w-full rounded-xl bg-[#16A34A] py-4 text-base font-extrabold text-white shadow-md hover:bg-green-700 disabled:opacity-50"
                  >
                    ✅ Bayar Sekarang / Selesai
                  </button>

                  {lastReceipt && (
                    <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 text-xs">
                      <div className="flex items-center justify-between font-bold text-[#0F172A]">
                        <span>Nota Terakhir: {lastReceipt.invoiceNumber}</span>
                        <span className="uppercase">
                          {lastReceipt.paymentMethod}
                        </span>
                      </div>
                      <div className="tabular-nums mt-1 flex justify-between text-[#475569]">
                        <span>
                          Total: {formatRupiah(lastReceipt.totalAmount)}
                        </span>
                        <span>
                          Kembali: {formatRupiah(lastReceipt.changeAmount)}
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              </aside>

              {/* Fixed Bottom Thumb-Zone Checkout Bar for Android >= 6" Portrait (Compact & Minimalist) */}
              {cart.length > 0 && (
                <div className="pos-mobile-bar fixed inset-x-0 bottom-0 z-40 border-t border-[#E2E8F0] bg-white/95 px-3 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] shadow-[0_-4px_16px_rgba(15,23,42,0.08)] backdrop-blur md:hidden">
                  <div className="mx-auto flex max-w-lg items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="tabular-nums flex h-8 min-w-8 shrink-0 items-center justify-center rounded-lg bg-[#2563EB] px-2 text-xs font-extrabold text-white">
                        {cartItemCount}x
                      </span>
                      <div className="min-w-0">
                        <span className="block text-[10px] font-semibold leading-none text-[#475569]">
                          Total Tagihan
                        </span>
                        <p className="tabular-nums truncate text-sm font-extrabold leading-tight text-[#0F172A] whitespace-nowrap sm:text-base">
                          {formatRupiah(cartTotal)}
                        </p>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          checkoutPanelRef.current?.scrollIntoView({
                            behavior: 'smooth',
                            block: 'start',
                          })
                        }
                        className="flex h-9 items-center justify-center rounded-lg border border-[#2563EB] bg-blue-50/80 px-2.5 text-[11px] font-extrabold text-[#2563EB] whitespace-nowrap active:scale-95"
                      >
                        Uang / QRIS
                      </button>
                      <button
                        type="button"
                        disabled={
                          isLoading ||
                          currentBook?.status !== 'open' ||
                          (paymentMethod === 'cash' &&
                            effectivePaidAmount < cartTotal)
                        }
                        onClick={handleCheckout}
                        className="flex h-9 items-center justify-center rounded-lg bg-[#16A34A] px-3.5 text-xs font-extrabold text-white shadow-sm whitespace-nowrap active:scale-95 disabled:opacity-50"
                      >
                        ✅ Bayar
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ==================================================================
              VIEW KHUSUS KASIR: DAFTAR TRANSAKSI HARI INI SAJA (RINGKAS)
          ================================================================== */}
          {activeTab === 'today_tx' && user.role === 'owner' && (
            <div className="mb-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-lg font-extrabold text-[#0F172A]">
                    📈 Ringkasan Usaha (All Time)
                  </h2>
                  <p className="text-xs text-[#475569]">
                    Akumulasi seluruh transaksi sejak awal, lintas hari & shift
                  </p>
                </div>
                <span className="tabular-nums rounded-xl bg-[#0F172A] px-3 py-1.5 text-xs font-extrabold text-white">
                  {allTimeStats.dayCount} hari • {allTimeStats.shiftCount} shift
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <div className="rounded-2xl border-2 border-[#16A34A] bg-emerald-50 p-4">
                  <p className="text-[11px] font-extrabold uppercase tracking-wide text-[#16A34A]">
                    Total Penjualan
                  </p>
                  <p className="tabular-nums mt-1 text-2xl font-extrabold leading-tight text-[#0F172A]">
                    {formatRupiah(allTimeStats.totalRevenue)}
                  </p>
                  <p className="tabular-nums mt-1 text-[11px] font-bold text-[#475569]">
                    {allTimeStats.paidCount} nota lunas
                  </p>
                </div>

                <div className="rounded-2xl border-2 border-[#2563EB] bg-blue-50 p-4">
                  <p className="text-[11px] font-extrabold uppercase tracking-wide text-[#2563EB]">
                    Laba Kotor (Penjualan − Beban)
                  </p>
                  <p
                    className={`tabular-nums mt-1 text-2xl font-extrabold leading-tight ${
                      allTimeStats.netProfit >= 0
                        ? 'text-[#0F172A]'
                        : 'text-[#DC2626]'
                    }`}
                  >
                    {formatRupiah(allTimeStats.netProfit)}
                  </p>
                  <p className="tabular-nums mt-1 text-[11px] font-bold text-[#DC2626]">
                    Beban: {formatRupiah(allTimeStats.totalExpense)}
                  </p>
                </div>

                <div className="rounded-2xl border-2 border-[#EA580C] bg-amber-50 p-4">
                  <p className="text-[11px] font-extrabold uppercase tracking-wide text-[#EA580C]">
                    Total Porsi Terjual
                  </p>
                  <p className="tabular-nums mt-1 text-2xl font-extrabold leading-tight text-[#0F172A]">
                    {allTimeStats.portion}
                  </p>
                  <p className="tabular-nums mt-1 text-[11px] font-bold text-[#475569]">
                    Tunai {formatRupiah(allTimeStats.totalCash)} • QRIS{' '}
                    {formatRupiah(allTimeStats.totalQris)}
                  </p>
                </div>

                <div className="rounded-2xl border-2 border-[#DC2626] bg-red-50 p-4">
                  <p className="text-[11px] font-extrabold uppercase tracking-wide text-[#DC2626]">
                    Nota Dibatalkan
                  </p>
                  <p className="tabular-nums mt-1 text-2xl font-extrabold leading-tight text-[#0F172A]">
                    {allTimeStats.cancelledCount}
                  </p>
                  <p className="tabular-nums mt-1 text-[11px] font-bold text-[#475569]">
                    {allTimeStats.paidCount + allTimeStats.cancelledCount > 0
                      ? `${((allTimeStats.cancelledCount / (allTimeStats.paidCount + allTimeStats.cancelledCount)) * 100).toFixed(1)}% dari total nota`
                      : 'Belum ada nota'}
                  </p>
                </div>
              </div>

              {allTimeStats.topMenus.length > 0 && (
                <div className="rounded-2xl border border-[#E2E8F0] bg-white p-4">
                  <p className="mb-2 text-xs font-extrabold uppercase tracking-wide text-[#475569]">
                    🏆 Menu Terlaris Sepanjang Waktu
                  </p>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {allTimeStats.topMenus.map((m, i) => (
                      <div
                        key={m.name}
                        className="flex items-center gap-2 rounded-xl bg-[#F8FAFC] p-2.5"
                      >
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#EA580C] text-xs font-extrabold text-white">
                          {i + 1}
                        </span>
                        <div className="min-w-0">
                          <p className="truncate text-xs font-extrabold text-[#0F172A]">
                            {m.name}
                          </p>
                          <p className="tabular-nums text-[11px] font-bold text-[#475569]">
                            {m.qty} porsi • {formatRupiah(m.revenue)}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === 'today_tx' && (
            <section className="rounded-2xl border border-[#E2E8F0] bg-white p-5 shadow-sm">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E8F0] pb-3">
                <div>
                  <h2 className="text-lg font-extrabold text-[#0F172A]">
                    Daftar Transaksi Berjalan
                  </h2>
                  <p className="text-xs text-[#475569]">
                    Catatan nota pesanan pelanggan berdasarkan filter hari, bulan, dan tahun
                  </p>
                  <p className="text-[11px] font-bold text-[#475569]">
                    {isRefreshing
                      ? 'Sedang memuat data terbaru…'
                      : lastSyncedLabel
                        ? `Terakhir dimuat ${lastSyncedLabel} WIB — tekan Segarkan untuk data terbaru.`
                        : 'Tekan Segarkan untuk memuat data terbaru.'}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <span className="tabular-nums rounded-xl bg-blue-50 px-3 py-1.5 text-xs font-extrabold text-[#2563EB]">
                    {filteredTransactions.filter((t) => t.status === 'paid').length} Transaksi Lunas
                  </span>
                  <button
                    type="button"
                    onClick={handleManualRefresh}
                    disabled={isRefreshing}
                    className="touch-target rounded-xl border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-extrabold text-[#0F172A] disabled:opacity-50"
                    title="Muat ulang data terbaru dari server"
                  >
                    {isRefreshing ? '⏳ Memuat…' : '🔄 Segarkan'}
                  </button>
                  {user.role === 'owner' && (
                    <button
                      type="button"
                      onClick={handlePrintTransactionReport}
                      className="touch-target rounded-xl bg-[#0F172A] px-3 py-1.5 text-xs font-extrabold text-white"
                      title="Cetak laporan transaksi lengkap periode ini"
                    >
                      🖨️ Cetak Laporan
                    </button>
                  )}
                </div>
              </div>

              <div className="mb-4 flex flex-wrap items-end gap-2">
                <div>
                  <label
                    htmlFor="tx-filter-day"
                    className="mb-1 block text-xs font-bold text-[#0F172A]"
                  >
                    Hari (Tanggal)
                  </label>
                  <select
                    id="tx-filter-day"
                    value={txFilter.day}
                    onChange={(e) =>
                      setTxFilter((prev) => ({ ...prev, day: e.target.value }))
                    }
                    className="tabular-nums rounded-xl border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-bold text-[#0F172A]"
                  >
                    {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
                      <option key={d} value={String(d)}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="tx-filter-month"
                    className="mb-1 block text-xs font-bold text-[#0F172A]"
                  >
                    Bulan
                  </label>
                  <select
                    id="tx-filter-month"
                    value={txFilter.month}
                    onChange={(e) =>
                      setTxFilter((prev) => ({ ...prev, month: e.target.value }))
                    }
                    className="rounded-xl border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-bold text-[#0F172A]"
                  >
                    {monthOptions.map((name, idx) => (
                      <option key={name} value={String(idx + 1)}>
                        {name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="tx-filter-year"
                    className="mb-1 block text-xs font-bold text-[#0F172A]"
                  >
                    Tahun
                  </label>
                  <select
                    id="tx-filter-year"
                    value={txFilter.year}
                    onChange={(e) =>
                      setTxFilter((prev) => ({ ...prev, year: e.target.value }))
                    }
                    className="tabular-nums rounded-xl border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-bold text-[#0F172A]"
                  >
                    {yearOptions.map((y) => (
                      <option key={y} value={String(y)}>
                        {y}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const now = new Date();
                    setTxFilter({
                      day: String(now.getDate()),
                      month: String(now.getMonth() + 1),
                      year: String(now.getFullYear()),
                    });
                  }}
                  className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs font-extrabold text-[#2563EB] transition hover:bg-blue-50"
                >
                  Hari Ini
                </button>
              </div>

              {txFilterLoading ? (
                <p className="rounded-xl border border-dashed border-[#E2E8F0] p-8 text-center text-sm text-[#475569]">
                  Memuat riwayat transaksi...
                </p>
              ) : filteredTransactions.length === 0 ? (
                <p className="rounded-xl border border-dashed border-[#E2E8F0] p-8 text-center text-sm text-[#475569]">
                  Tidak ada transaksi pada {txFilter.day} {monthOptions[Number(txFilter.month) - 1]} {txFilter.year}.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {filteredTransactions.map((tx) => (
                    <button
                      key={tx.id}
                      type="button"
                      onClick={() => openReceipt(tx)}
                      className="flex w-full flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 text-left transition hover:border-[#2563EB] hover:bg-blue-50/60"
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="tabular-nums text-sm font-extrabold text-[#0F172A]">
                            {tx.invoiceNumber}
                          </span>
                          <span className="tabular-nums text-xs font-semibold text-[#475569]">
                            • {formatTimeShort(tx.createdAt)}
                          </span>
                          <span
                            className={`rounded-md px-2 py-0.5 text-[11px] font-extrabold uppercase ${
                              tx.paymentMethod === 'qris'
                                ? 'bg-amber-100 text-[#D97706]'
                                : 'bg-blue-100 text-[#2563EB]'
                            }`}
                          >
                            {tx.paymentMethod}
                          </span>
                          {tx.status === 'cancelled' && (
                            <span className="rounded-md bg-red-100 px-2 py-0.5 text-[11px] font-extrabold text-[#DC2626]">
                              DIBATALKAN
                            </span>
                          )}
                        </div>
                        <p className="tabular-nums mt-1 text-xs font-medium text-[#475569]">
                          {tx.items
                            .map((it) => `${it.itemNameSnapshot} ×${it.quantity}`)
                            .join(', ')}
                        </p>
                      </div>
                      <div className="tabular-nums flex items-center gap-3 text-right">
                        <div>
                          <p className="text-base font-extrabold text-[#0F172A]">
                            {formatRupiah(tx.totalAmount)}
                          </p>
                          {tx.paymentMethod === 'cash' && tx.changeAmount > 0 && (
                            <p className="text-[11px] text-[#475569]">
                              Bayar {formatRupiah(tx.paidAmount)} • Kembali{' '}
                              {formatRupiah(tx.changeAmount)}
                            </p>
                          )}
                        </div>
                        <span
                          className="rounded-lg border border-[#E2E8F0] bg-white px-2 py-1.5 text-[11px] font-extrabold text-[#2563EB]"
                          title="Lihat struk / detail pesanan"
                        >
                          🧾 Struk
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* ==================================================================
              VIEW PANDUAN PRAKTIK BAIK PEMBUKUAN (OWNER & KASIR)
          ================================================================== */}
          {activeTab === 'guide' && (
            <div className="space-y-6">
              {/* Alur Shift: Owner Buka -> Kasir Jualan -> Kasir Ajukan -> Owner Konfirmasi */}
              <section className="rounded-2xl border-2 border-[#2563EB] bg-blue-50/40 p-5 shadow-sm">
                <h2 className="mb-1 text-lg font-extrabold text-[#2563EB]">
                  🔄 Alur Shift (Wajib Dipahami Owner & Kasir)
                </h2>
                <p className="mb-4 text-xs font-semibold text-[#475569]">
                  Satu kasir = satu shift = satu buku. Shift harus dibuka Owner
                  dan ditutup dengan konfirmasi Owner. Tanpa itu, kasir tidak
                  bisa bertransaksi.
                </p>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {[
                    {
                      no: '1',
                      title: 'Owner Buka Shift',
                      who: 'Owner (bisa dari mana saja)',
                      desc: 'Tab Tutup Buku → isi tanggal, nama shift, pilih kasir yang bertugas, dan modal awal laci → Buka Shift Baru.',
                      color: 'border-[#2563EB] bg-white',
                    },
                    {
                      no: '2',
                      title: 'Kasir Berjualan',
                      who: 'Kasir yang ditugaskan',
                      desc: 'Kasir mencatat penjualan, kas masuk/keluar. Status shift hijau = AKTIF. Kasir lain tidak bisa memakai shift ini.',
                      color: 'border-emerald-300 bg-white',
                    },
                    {
                      no: '3',
                      title: 'Kasir Ajukan Tutup',
                      who: 'Kasir',
                      desc: 'Hitung uang fisik laci & mutasi QRIS, isi catatan bila ada selisih, lalu tekan "Ajukan Tutup Shift". Transaksi langsung TERKUNCI.',
                      color: 'border-amber-300 bg-white',
                    },
                    {
                      no: '4',
                      title: 'Owner Konfirmasi',
                      who: 'Owner (bisa dari mana saja)',
                      desc: 'Owner cek selisih & catatan kasir, lalu Konfirmasi & Kunci (atau Tolak dengan alasan agar kasir memperbaiki). Baru setelah itu shift kasir berikutnya bisa dibuka.',
                      color: 'border-[#16A34A] bg-white',
                    },
                  ].map((s) => (
                    <div
                      key={s.no}
                      className={`rounded-xl border-2 p-3.5 ${s.color}`}
                    >
                      <div className="mb-1 flex items-center gap-2">
                        <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#0F172A] text-[11px] font-extrabold text-white">
                          {s.no}
                        </span>
                        <strong className="text-sm font-extrabold text-[#0F172A]">
                          {s.title}
                        </strong>
                      </div>
                      <p className="mb-1 text-[10px] font-extrabold uppercase tracking-wide text-[#2563EB]">
                        {s.who}
                      </p>
                      <p className="text-[11px] leading-relaxed text-[#475569]">
                        {s.desc}
                      </p>
                    </div>
                  ))}
                </div>

                <div className="mt-4 grid grid-cols-1 gap-2 text-[11px] font-semibold sm:grid-cols-3">
                  <div className="rounded-lg border border-emerald-300 bg-white p-2.5">
                    <strong className="text-[#16A34A]">OPEN (Aktif)</strong> —
                    kasir boleh transaksi &amp; catat kas.
                  </div>
                  <div className="rounded-lg border border-amber-300 bg-white p-2.5">
                    <strong className="text-[#D97706]">
                      MENUNGGU KONFIRMASI
                    </strong>{' '}
                    — kasir sudah ajukan tutup; semua input terkunci sampai
                    Owner bertindak.
                  </div>
                  <div className="rounded-lg border border-slate-300 bg-white p-2.5">
                    <strong className="text-[#475569]">CLOSED (Tutup)</strong> —
                    shift final. Shift berikutnya dibuka Owner untuk kasir
                    selanjutnya.
                  </div>
                </div>

                <div className="mt-3 rounded-xl border border-red-200 bg-red-50 p-3 text-[11px] font-semibold leading-relaxed text-[#DC2626]">
                  ⚠️ Penting: Owner wajib online saat buka shift dan saat
                  konfirmasi tutup. Kalau Owner belum konfirmasi, kasir tidak
                  bisa melayani transaksi baru. Karena aplikasi online, Owner
                  tidak harus berada di warung — cukup buka dari HP.
                </div>

                <div className="mt-2 rounded-xl border border-blue-200 bg-blue-50 p-3 text-[11px] font-semibold leading-relaxed text-[#2563EB]">
                  🌙 Warung buka 24 jam: shift <strong>boleh melewati tengah
                  malam</strong>. Tidak ada penutupan atau blokir otomatis saat
                  tanggal berganti. Tutup shift saat pergantian kasir supaya kas
                  tiap orang terpisah dan bisa diaudit. Bila shift berjalan lebih
                  dari sehari, aplikasi menampilkan pengingat kuning — bukan
                  larangan transaksi.
                </div>
              </section>

              {/* Bahan Baku & Resep Menu: Owner memetakan, Kasir menghitung fisik */}
              <section
                id="panduan-bahan"
                className="scroll-mt-16 rounded-2xl border-2 border-[#16A34A] bg-emerald-50/40 p-5 shadow-sm"
              >
                <h2 className="mb-1 text-lg font-extrabold text-[#16A34A]">
                  🧂 Bahan Baku &amp; Resep Menu (Owner &amp; Kasir)
                </h2>
                <p className="mb-4 text-xs font-semibold text-[#475569]">
                  Owner yang mendaftarkan bahan dan memetakan menu; Kasir yang
                  mengisi hitungan fisik saat tutup shift. Bagian ini menjelaskan
                  urutannya dan cara membaca hasilnya dengan bahasa sehari-hari.
                </p>

                <div className="space-y-4">
                  {/* Kartu 1 — Kenapa ini penting */}
                  <div className="rounded-xl border border-[#E2E8F0] bg-white p-4">
                    <h3 className="mb-2 text-sm font-extrabold text-[#0F172A]">
                      1️⃣ Kenapa Ini Penting
                    </h3>
                    <p className="text-xs leading-relaxed text-[#475569]">
                      Stok bahan berkurang otomatis setiap penjualan, berdasarkan
                      resep yang dipetakan. Kalau resep belum diisi, penjualan
                      menu itu tidak mengurangi stok apa pun — aplikasi
                      menganggap stok masih penuh, sehingga{' '}
                      <strong>Seharusnya jadi terlalu tinggi</strong> padahal
                      dapur sudah memakainya. Akibatnya tabel menampilkan{' '}
                      <strong>Kurang</strong> walaupun sebenarnya tidak ada yang
                      hilang. Ini bukan kerugian uang, tapi hitungan jadi tidak
                      bisa dipercaya.
                    </p>
                  </div>

                  {/* Kartu 2 — Alur lengkap 4 langkah (pola sama dengan Alur Shift) */}
                  <div className="rounded-xl border border-[#E2E8F0] bg-white p-4">
                    <h3 className="mb-1 text-sm font-extrabold text-[#0F172A]">
                      2️⃣ Alur Lengkap 4 Langkah
                    </h3>
                    <p className="mb-3 text-[11px] font-semibold text-[#475569]">
                      Dikerjakan berurutan: langkah 1–3 oleh Owner, langkah 4
                      oleh Kasir.
                    </p>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                      {[
                        {
                          no: '1',
                          title: 'Owner Daftarkan Bahan',
                          who: 'Owner',
                          desc: 'Tab 🍽️ Menu & Harga → panel 🧂 Kelola Bahan Baku → isi nama bahan + satuannya → simpan.',
                          warning: null,
                          color: 'border-[#2563EB] bg-white',
                        },
                        {
                          no: '2',
                          title: 'Owner Petakan ke Menu',
                          who: 'Owner',
                          desc: 'Pilih satu bahan, centang menu yang memakainya, isi jumlah per porsi, lalu simpan.',
                          warning: null,
                          color: 'border-emerald-300 bg-white',
                        },
                        {
                          no: '3',
                          title: 'Owner Isi Stok Awal',
                          who: 'Owner, saat buka shift',
                          desc: 'Hitungan fisik bahan di dapur, diisi di form buka shift SEBELUM menekan tombol buka shift ("🔓 Buka Shift Baru" / "🔓 Buka Shift"). Di form ini kolom kosong dihitung 0 — isi semua bahan, tulis 0 bila memang habis.',
                          warning:
                            'Hitung semua bahan SEBELUM menekan Buka Shift. Angka stok awal tidak bisa diubah setelah shift dibuka.',
                          color: 'border-amber-300 bg-white',
                        },
                        {
                          no: '4',
                          title: 'Kasir Isi Hitungan Fisik',
                          who: 'Kasir, saat tutup shift',
                          desc: 'Kasir mengisi hitungan fisik. Aplikasi menghitung Terpakai (dari penjualan) dan Seharusnya (Awal − Terpakai).',
                          warning: null,
                          color: 'border-[#16A34A] bg-white',
                        },
                      ].map((s) => (
                        <div
                          key={s.no}
                          className={`rounded-xl border-2 p-3.5 ${s.color}`}
                        >
                          <div className="mb-1 flex items-center gap-2">
                            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#0F172A] text-[11px] font-extrabold text-white">
                              {s.no}
                            </span>
                            <strong className="text-sm font-extrabold text-[#0F172A]">
                              {s.title}
                            </strong>
                          </div>
                          <p className="mb-1 text-[10px] font-extrabold uppercase tracking-wide text-[#16A34A]">
                            {s.who}
                          </p>
                          <p className="text-[11px] leading-relaxed text-[#475569]">
                            {s.desc}
                          </p>
                          {s.warning && (
                            <div className="mt-2 rounded-xl border border-[#DC2626] bg-red-50 p-3 text-xs font-bold text-[#DC2626]">
                              ⚠️ {s.warning}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Kartu 3 — Cara memetakan (Owner) */}
                  <div className="rounded-xl border border-[#E2E8F0] bg-white p-4">
                    <h3 className="mb-1 text-sm font-extrabold text-[#0F172A]">
                      3️⃣ Cara Memetakan Menu ke Bahan (Owner)
                    </h3>
                    <p className="mb-3 text-[11px] font-semibold text-[#475569]">
                      Hanya Owner yang bisa memetakan. Kasir tidak perlu — dan
                      tidak bisa — mengubah bagian ini.
                    </p>
                    <ol className="space-y-3 text-sm text-[#0F172A]">
                      {[
                        'Buka tab 🍽️ Menu & Harga, lalu panel 🧂 Kelola Bahan Baku. Cari bahan yang ingin diatur, tekan tombol "Pilih untuk mapping" di sebelahnya.',
                        'Centang menu yang memakai bahan itu. Menu yang namanya mengandung nama bahan otomatis tercentang sebagai saran — saran itu hanya bantuan, wajib diperiksa satu per satu karena bisa salah centang.',
                        'Isi jumlah per porsi untuk tiap menu yang dicentang — dalam satuan bahan itu (lihat "satuan: gram" / pcs di atas daftar centang). Contoh: Kopi + Gula dipakai 10 gram per gelas → tulis 10, bukan 1. Angka ini untuk 1 porsi, bukan jumlah yang dipakai sepanjang hari itu.',
                        'Tekan "💾 Simpan Mapping Bahan". Ulangi untuk bahan berikutnya.',
                        'Untuk melepas mapping: buka centangnya, lalu simpan lagi.',
                      ].map((step, i) => (
                        <li key={i} className="flex gap-3">
                          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#16A34A] text-xs font-extrabold text-white">
                            {i + 1}
                          </span>
                          <span className="leading-relaxed">{step}</span>
                        </li>
                      ))}
                    </ol>

                    <div className="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs font-semibold leading-relaxed text-[#D97706]">
                      <p>
                        📊 Angka <strong>X/Y menu terpetakan</strong> (di panel
                        🔗 Mapping Resep per Bahan) menghitung menu aktif yang
                        sudah punya minimal satu bahan. Angka ini{' '}
                        <strong>tidak akan pernah 100%</strong> — es teh, es
                        kopi, es kosong, dan telur asin memang tanpa bahan, jadi
                        selalu terhitung belum.
                      </p>
                      <p className="mt-2">
                        Punya minimal satu bahan <strong>bukan</strong> berarti
                        resepnya benar: menu yang baru terisi 1 dari 3 bahan tetap
                        terhitung selesai. Periksa centangnya, jangan hanya
                        melihat angkanya.
                      </p>
                    </div>

                    <div className="mt-2 rounded-xl border border-blue-200 bg-blue-50 p-3 text-xs font-semibold leading-relaxed text-[#2563EB]">
                      🔎 <strong>Menemukan menu yang belum terpetakan:</strong>{' '}
                      pilih bahan yang paling sering dipakai (misalnya Telur
                      Mentah), lalu periksa daftar centangnya. Menu yang tidak
                      tercentang padahal seharusnya memakai bahan itu berarti
                      belum terpetakan. Ulangi untuk bahan lain.
                    </div>
                  </div>

                  {/* Kartu 4 — Membaca hasil di tutup shift (Kasir) */}
                  <div className="rounded-xl border border-[#E2E8F0] bg-white p-4">
                    <h3 className="mb-1 text-sm font-extrabold text-[#0F172A]">
                      4️⃣ Membaca Hasil di Tutup Shift (Kasir)
                    </h3>
                    <p className="mb-3 text-[11px] font-semibold text-[#475569]">
                      Ada dua tampilan berbeda di tab Tutup Buku: satu untuk
                      mengetik, satu untuk membaca.
                    </p>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                        <p className="mb-1 text-xs font-extrabold text-[#0F172A]">
                          ✍️ Langkah 3 · Hitung Sisa Bahan — tempat mengetik
                        </p>
                        <p className="text-[11px] leading-relaxed text-[#475569]">
                          Isi hanya bahan yang benar-benar Bapak/Ibu hitung.
                          Bahan yang memang habis <strong>tulis 0</strong> —
                          angka 0 sekarang tercatat sebagai 0 sungguhan, bukan
                          &quot;tidak dihitung&quot;. Bahan yang tidak dihitung
                          biarkan kosong.
                        </p>
                      </div>
                      <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                        <p className="mb-1 text-xs font-extrabold text-[#0F172A]">
                          📋 Rekonsiliasi Bahan — tempat membaca
                        </p>
                        <ul className="space-y-1 text-[11px] leading-relaxed text-[#475569]">
                          <li>
                            <strong>Awal</strong> — stok saat shift mulai.
                          </li>
                          <li>
                            <strong>Terpakai</strong> — terjual menurut resep.
                          </li>
                          <li>
                            <strong>Seharusnya</strong> — Awal − Terpakai.
                          </li>
                          <li>
                            <strong>Fisik</strong> — yang Bapak/Ibu hitung.
                          </li>
                          <li>
                            <strong>Selisih</strong> — Pas / Kurang N / Lebih +N.
                          </li>
                          <li>
                            Tanda <strong>—</strong> berarti bahan itu tidak
                            dihitung, bukan berarti nol.
                          </li>
                        </ul>
                      </div>
                    </div>

                    <p className="mb-2 mt-4 text-xs font-extrabold text-[#0F172A]">
                      🛠️ Kalau Ada yang Janggal
                    </p>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead>
                          <tr className="border-b border-[#E2E8F0] text-[11px] font-extrabold text-[#475569]">
                            <th className="py-1.5 pr-2">Yang terlihat</th>
                            <th className="py-1.5 pr-2">
                              Kemungkinan penyebab
                            </th>
                            <th className="py-1.5">Yang harus dilakukan</th>
                          </tr>
                        </thead>
                        <tbody>
                          {[
                            [
                              'Terpakai 0 padahal menu itu terjual',
                              'Menu belum dipetakan',
                              'Lapor Owner untuk memetakan. Berlaku untuk penjualan berikutnya — penjualan yang sudah tercatat tidak berubah.',
                            ],
                            [
                              'Selisih Kurang terus di bahan yang sama',
                              'Porsi lebih besar dari resep, atau bahan terbuang',
                              'Lapor Owner; Owner sesuaikan jumlah per porsi setelah shift ditutup',
                            ],
                            [
                              'Selisih Lebih terus',
                              'Jumlah per porsi kelebihan, atau stok awal salah hitung',
                              'Bila jumlah per porsi kelebihan, Owner memperbaikinya setelah shift ditutup. Bila stok awal salah hitung, angka itu tidak bisa diubah — pastikan benar pada shift berikutnya.',
                            ],
                            [
                              'Selisih hanya di satu shift',
                              'Salah hitung fisik',
                              'Hitung ulang bila shift masih terbuka. Bila sudah diajukan, minta Owner menolak pengajuan supaya bisa dihitung ulang.',
                            ],
                            [
                              'Semua bahan bertanda —',
                              'Stok awal tidak diisi saat buka shift, atau kasir mengajukan tanpa mengisi hitungan fisik',
                              'Periksa kolom Awal. Bila Awal terisi, minta Owner menolak pengajuan supaya hitungan bisa diisi. Bila Awal kosong juga, stok awal memang tidak diisi dan tidak bisa diubah untuk shift ini — pastikan terisi saat membuka shift berikutnya.',
                            ],
                          ].map(([look, cause, action]) => (
                            <tr
                              key={look}
                              className="border-b border-[#F1F5F9] text-[#0F172A]"
                            >
                              <td className="py-1.5 pr-2 align-top font-bold">
                                {look}
                              </td>
                              <td className="py-1.5 pr-2 align-top text-[#475569]">
                                {cause}
                              </td>
                              <td className="py-1.5 align-top">{action}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Kartu 5 — Menu khusus */}
                  <div className="rounded-xl border border-[#E2E8F0] bg-white p-4">
                    <h3 className="mb-2 text-sm font-extrabold text-[#0F172A]">
                      5️⃣ Menu Khusus
                    </h3>
                    <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-[#0F172A]">
                      <li>
                        <strong>Menu tanpa bahan</strong>: es teh, es kopi, es
                        kosong, telur asin — memang tidak memotong stok, dan
                        tidak akan pernah masuk hitungan X/Y menu terpetakan.
                        Bukan kerusakan aplikasi.
                      </li>
                      <li>
                        <strong>Menu dobel</strong>: jumlahnya sudah 2× di data.
                        Periksa angkanya, jangan digandakan lagi.
                      </li>
                      <li>
                        <strong>Menu belum dipetakan</strong>: menu baru atau yang
                        rasanya belum diputuskan Owner (misalnya menu
                        Indomie/Minas). Aplikasi tidak menebak.
                      </li>
                    </ul>
                  </div>

                  {/* Kartu 6 — Praktik baik & larangan */}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-4">
                      <h3 className="mb-2 text-sm font-extrabold text-[#16A34A]">
                        ✅ Praktik Baik
                      </h3>
                      <ul className="list-disc space-y-2 pl-5 text-xs leading-relaxed text-[#0F172A]">
                        <li>
                          Hitung stok awal <strong>sebelum</strong> menekan Buka
                          Shift — tidak bisa diubah setelahnya.
                        </li>
                        <li>
                          Perbaiki jumlah per porsi di antara shift, supaya
                          selisih shift itu tetap bisa dijelaskan.
                        </li>
                        <li>Kalau ragu: lapor Owner, jangan menebak.</li>
                      </ul>
                    </div>
                    <div className="rounded-xl border border-red-200 bg-red-50 p-4">
                      <h3 className="mb-2 text-sm font-extrabold text-[#DC2626]">
                        🚫 Larangan
                      </h3>
                      <ul className="list-disc space-y-2 pl-5 text-xs leading-relaxed text-[#0F172A]">
                        <li>
                          Jangan mengubah jumlah per porsi{' '}
                          <strong>di tengah shift berjalan</strong>.
                        </li>
                        <li>
                          Jangan melepas centang bahan yang masih dipakai.
                        </li>
                        <li>
                          Selisih bahan tidak punya kolom catatan — sampaikan
                          langsung ke Owner, jangan ditulis di tempat lain.
                        </li>
                      </ul>
                    </div>
                  </div>
                </div>
              </section>

              <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                <section className="rounded-2xl border border-[#E2E8F0] bg-white p-5 shadow-sm lg:col-span-6">
                  <h2 className="mb-1 text-lg font-extrabold text-[#0F172A]">
                    📋 Panduan Tutup Buku yang Benar
                  </h2>
                  <p className="mb-4 text-xs text-[#475569]">
                    Praktik baik pembukuan per shift Warung Mak Enot. Ikuti
                    urutan ini setiap shift agar angka selalu klop dan laporan
                    akurat.
                  </p>

                  <ol className="space-y-3 text-sm text-[#0F172A]">
                    {[
                      'Owner membuka shift: hitung uang kembalian awal di laci dan masukkan sebagai Modal Awal Laci. Angka ini dasar seluruh perhitungan shift — jangan menebak. Pilih kasir yang benar-benar bertugas.',
                      'Setiap belanja (bahan, gas, es, plastik) langsung catat di Kas Harian sebagai Kas Keluar, pilih kategori yang benar, tulis keterangan jelas. Jangan menumpuk nota tanpa dicatat.',
                      'Setiap penjualan dicatat lewat Kasir POS — jangan ada penjualan yang hanya dicatat di kertas terpisah. Jika ada kesalahan input, jangan dihapus: minta Owner membatalkan nota dengan alasan (semua tercatat di AuditLog).',
                      'Uang QRIS masuk ke rekening: jika ada transfer dari rekening QRIS ke tunai/dipakai belanja, catat sebagai Kas Keluar dengan sumber "Rekening QRIS / Bank" agar saldo QRIS tidak selisih.',
                      'Sebelum mengajukan tutup shift, pastikan semua transaksi dan kas sudah tercatat dan tidak ada yang tertinggal di HP/walet.',
                      'Hitung uang fisik di laci lembar per lembar, isi "Uang Fisik Akhir". Cek aplikasi QRIS/bank, isi "Mutasi QRIS Masuk" sesuai mutasi pada periode shift tersebut (bukan total saldo rekening).',
                      'Bandingkan dengan Expected Cash & Expected QRIS. Jika selisih, WAJIB isi Catatan Penjelasan Selisih — tulis penyebab sebenarnya (kembalian kurang, uang pribadi terpakai, dsb).',
                      'Kasir menekan "Ajukan Tutup Shift". Transaksi langsung terkunci. Owner memeriksa lalu menekan "Konfirmasi & Kunci". Kalau Owner menolak, shift kembali aktif dengan alasan yang tercatat.',
                    ].map((step, i) => (
                      <li key={i} className="flex gap-3">
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#2563EB] text-xs font-extrabold text-white">
                          {i + 1}
                        </span>
                        <span className="leading-relaxed">{step}</span>
                      </li>
                    ))}
                  </ol>
                </section>

                <section className="space-y-6 lg:col-span-6">
                  <div className="rounded-2xl border border-[#E2E8F0] bg-white p-5 shadow-sm">
                    <h3 className="mb-3 text-base font-extrabold text-[#0F172A]">
                      🧮 Cara Sistem Menghitung (Rumus Baku)
                    </h3>
                    <ul className="space-y-3 text-xs leading-relaxed text-[#0F172A]">
                      <li>
                        <strong>Uang Seharusnya di Laci (Expected Cash)</strong> =
                        Modal Awal + Penjualan Tunai + Kas Masuk − Kas Keluar (laci)
                      </li>
                      <li>
                        <strong>Saldo QRIS Seharusnya</strong> = Penjualan QRIS +
                        Mutasi QRIS Masuk − Mutasi QRIS Keluar
                      </li>
                      <li>
                        <strong>Selisih</strong> = Uang Fisik Dihitung − Angka Seharusnya.
                        Positif = lebih, negatif = kurang, nol = klop.
                      </li>
                      <li>
                        <strong>Total Penjualan</strong> = penjualan lunas tunai + QRIS
                        (nota dibatalkan tidak ikut dihitung).
                      </li>
                      <li>
                        <strong>Total Beban</strong> = Kas Keluar kategori Belanja Bahan
                        dan Operasional. <em>Tarik modal</em> dan <em>transfer antar kas</em>{' '}
                        <strong>bukan beban</strong> dan tidak mengurangi laba.
                      </li>
                      <li>
                        <strong>Laba Bersih</strong> = Total Penjualan − Total Beban.
                      </li>
                    </ul>
                  </div>

                  <div className="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-5 shadow-sm">
                    <h3 className="mb-3 text-base font-extrabold text-[#16A34A]">
                      ✅ Praktik Baik untuk Kasir
                    </h3>
                    <ul className="list-disc space-y-2 pl-5 text-xs leading-relaxed text-[#0F172A]">
                      <li>Catat semua penjualan lewat aplikasi, tidak ada penjualan luar catatan.</li>
                      <li>Kembalian dihitung dari angka aplikasi, bukan perkiraan.</li>
                      <li>Belanja harian dicatat saat itu juga, lengkap dengan keterangan.</li>
                      <li>Uang pribadi jangan dicampur dengan uang warung.</li>
                      <li>Sebelum ajukan tutup shift, siapkan uang laci rapi per pecahan agar hitungan cepat dan tepat.</li>
                      <li>Hanya kasir pemegang shift yang boleh mengajukan tutup shift ini.</li>
                      <li>Lupa PIN atau salah input? Laporkan ke Owner — jangan coba akali sendiri.</li>
                    </ul>
                  </div>

                  <div className="rounded-2xl border border-indigo-200 bg-indigo-50/60 p-5 shadow-sm">
                    <h3 className="mb-3 text-base font-extrabold text-[#4F46E5]">
                      📈 Ringkasan Usaha & Cetak Laporan (Owner)
                    </h3>
                    <ul className="list-disc space-y-2 pl-5 text-xs leading-relaxed text-[#0F172A]">
                      <li>
                        Tab <strong>Transaksi</strong> menampilkan kartu ringkasan
                        <em> all time</em>: total penjualan, laba kotor (penjualan −
                        beban), total porsi, nota dibatalkan, serta 3 menu terlaris.
                      </li>
                      <li>
                        Filter hari/bulan/tahun di bawah kartu memfilter daftar
                        nota &amp; laporan cetak — kartu ringkasan tetap all time
                        sebagai gambaran kesehatan usaha.
                      </li>
                      <li>
                        Tombol <strong>🖨️ Cetak Laporan</strong> menghasilkan
                        laporan A4: tabel semua nota periode terpilih (item,
                        metode bayar, status + alasan batal) dan rekap total
                        tunai/QRIS/penjualan.
                      </li>
                      <li>
                        Laba kotor dihitung dari penjualan lunas dikurangi kas
                        keluar kategori belanja bahan &amp; operasional. Tarik
                        modal dan transfer antar kas tidak dihitung beban.
                      </li>
                      <li>
                        Satu shift hanya untuk satu kasir. Kasir lain yang login
                        tidak dapat bertransaksi pada shift tersebut — ini yang
                        menjaga agar setiap rupiah dapat diaudit ke kasir yang
                        bertanggung jawab.
                      </li>
                    </ul>
                  </div>

                  <div className="rounded-2xl border border-blue-200 bg-blue-50/60 p-5 shadow-sm">
                    <h3 className="mb-3 text-base font-extrabold text-[#2563EB]">
                      👔 Praktik Baik untuk Owner
                    </h3>
                    <ul className="list-disc space-y-2 pl-5 text-xs leading-relaxed text-[#0F172A]">
                      <li>Buka satu shift untuk satu kasir; jangan menggabung dua kasir dalam satu buku.</li>
                      <li>Konfirmasi tutup shift segera setelah kasir mengajukan agar warung tidak berhenti melayani.</li>
                      <li>Verifikasi hitungan kasir secara acak: hitung ulang laci, cek mutasi rekening QRIS.</li>
                      <li>Selisih yang berulang adalah sinyal: selidiki penyebabnya, jangan biarkan catatan selisih kosong.</li>
                      <li>Batalkan nota hanya dengan alasan yang jelas; sistem menyimpan siapa yang membatalkan dan kapan.</li>
                      <li>Buka kembali buku yang sudah ditutup hanya untuk koreksi nyata, dengan alasan tercatat.</li>
                      <li>Gunakan rekap per menu (porsi terjual &amp; pendapatan) untuk menilai menu mana yang menguntungkan.</li>
                      <li>Laba bersih di buku adalah kas + QRIS shift itu dikurangi beban — cocokkan dengan uang yang benar-benar ada sebelum dipakai mengambil keuntungan.</li>
                      <li>Keamanan PIN: jangan bagikan PIN owner ke kasir. PIN yang bocor = kontrol shift tidak berarti. Ganti PIN melalui menu QRIS &amp; User bila dicurigai bocor.</li>
                      <li>Sesi login berlaku 15 menit tanpa aktivitas; setiap login tercatat di AuditLog (aksi LOGIN) sehingga dapat diperiksa siapa masuk dan kapan.</li>
                    </ul>
                  </div>
                </section>
              </div>
            </div>
          )}

          {/* ==================================================================
              VIEW KAS MASUK / KELUAR (BELANJA HARIAN)
          ================================================================== */}
          {activeTab === 'cash' && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              <section className="rounded-2xl border border-[#E2E8F0] bg-white p-5 shadow-sm lg:col-span-5">
                <h2 className="mb-1 text-lg font-extrabold text-[#0F172A]">
                  Catat Kas Masuk / Keluar Harian
                </h2>
                <p className="mb-4 text-xs text-[#475569]">
                  Belanja bahan harian (ayam, sayur, gas, es batu, plastik)
                  atau tambah modal receh laci.
                </p>

                {cashFeedback && (
                  <div
                    role="status"
                    className={`mb-4 rounded-xl border p-3 text-xs font-bold ${
                      cashFeedback.type === 'success'
                        ? 'border-emerald-300 bg-emerald-50 text-[#16A34A]'
                        : 'border-red-300 bg-red-50 text-[#DC2626]'
                    }`}
                  >
                    {cashFeedback.text}
                  </div>
                )}

                <form onSubmit={handleRecordCashMovement} className="space-y-4">
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setMovementType('cash_out');
                        setMovementCategory('belanja_bahan');
                      }}
                      className={`touch-target rounded-xl border py-2.5 text-xs font-extrabold ${
                        movementType === 'cash_out'
                          ? 'border-[#DC2626] bg-red-50 text-[#DC2626]'
                          : 'border-[#E2E8F0] bg-white text-[#475569]'
                      }`}
                    >
                      📤 Kas Keluar (Belanja/Biaya)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMovementType('cash_in');
                        setMovementCategory('modal_tambahan');
                      }}
                      className={`touch-target rounded-xl border py-2.5 text-xs font-extrabold ${
                        movementType === 'cash_in'
                          ? 'border-[#16A34A] bg-emerald-50 text-[#16A34A]'
                          : 'border-[#E2E8F0] bg-white text-[#475569]'
                      }`}
                    >
                      📥 Kas Masuk (Tambah Modal)
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label
                        htmlFor="cash-source"
                        className="mb-1 block text-xs font-bold text-[#0F172A]"
                      >
                        Sumber Dana
                      </label>
                      <select
                        id="cash-source"
                        value={movementSource}
                        onChange={(e) =>
                          setMovementSource(
                            e.target.value as 'cash_drawer' | 'qris_bank'
                          )
                        }
                        className="touch-target w-full rounded-xl border border-[#E2E8F0] bg-white px-3 py-2.5 text-xs font-bold text-[#0F172A]"
                      >
                        <option value="cash_drawer">Laci Tunai</option>
                        <option value="qris_bank">Rekening QRIS / Bank</option>
                      </select>
                    </div>

                    <div>
                      <label
                        htmlFor="cash-category"
                        className="mb-1 block text-xs font-bold text-[#0F172A]"
                      >
                        Kategori Kas
                      </label>
                      <select
                        id="cash-category"
                        value={movementCategory}
                        onChange={(e) =>
                          setMovementCategory(
                            e.target.value as
                              | 'belanja_bahan'
                              | 'operasional'
                              | 'modal_tambahan'
                              | 'lainnya'
                          )
                        }
                        className="touch-target w-full rounded-xl border border-[#E2E8F0] bg-white px-3 py-2.5 text-xs font-bold text-[#0F172A]"
                      >
                        {movementType === 'cash_in' ? (
                          <option value="modal_tambahan">Tambah Modal</option>
                        ) : (
                          <>
                            <option value="belanja_bahan">Belanja Bahan</option>
                            <option value="operasional">Operasional Warung</option>
                            <option value="lainnya">Lainnya (beban)</option>
                            <option value="modal_tambahan">
                              Tarik Modal / Pindah Kas (bukan beban)
                            </option>
                          </>
                        )}
                      </select>
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="cash-amount"
                      className="mb-1 block text-xs font-bold text-[#0F172A]"
                    >
                      Nominal Rupiah *
                    </label>
                    <input
                      id="cash-amount"
                      type="text"
                      inputMode="numeric"
                      enterKeyHint="done"
                      required
                      value={formatThousands(movementAmount)}
                      onChange={(e) =>
                        setMovementAmount(parseDigits(e.target.value))
                      }
                      placeholder="Masukkan nominal Rupiah"
                      aria-errormessage="cash-amount-err"
                      className="touch-target tabular-nums w-full rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 text-sm font-bold text-[#0F172A]"
                    />
                    <div id="cash-amount-err" className="field-error-msg">
                      <span aria-hidden="true">⚠️</span> Nominal kas wajib lebih
                      dari Rp 0.
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="cash-notes"
                      className="mb-1 block text-xs font-bold text-[#0F172A]"
                    >
                      Keterangan Singkat *
                    </label>
                    <input
                      id="cash-notes"
                      type="text"
                      required
                      value={movementNotes}
                      onChange={(e) => setMovementNotes(e.target.value)}
                      placeholder="Contoh: Beli gas LPG & es batu"
                      aria-errormessage="cash-notes-err"
                      className="touch-target w-full rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 text-sm font-medium text-[#0F172A]"
                    />
                    <div id="cash-notes-err" className="field-error-msg">
                      <span aria-hidden="true">⚠️</span> Keterangan catatan kas
                      wajib diisi.
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={
                      currentBook?.status !== 'open' || !isShiftHolder
                    }
                    className="touch-target w-full rounded-xl bg-[#2563EB] py-3 text-sm font-extrabold text-white shadow hover:bg-blue-700 disabled:opacity-50"
                  >
                    Simpan Catatan Kas
                  </button>
                </form>
              </section>

              <section className="rounded-2xl border border-[#E2E8F0] bg-white p-5 shadow-sm lg:col-span-7">
                <div className="mb-4 flex items-center justify-between">
                  <h3 className="text-base font-extrabold text-[#0F172A]">
                    Daftar Mutasi Kas Hari Ini ({cashMovements.length})
                  </h3>
                  {currentBook && (
                    <span className="tabular-nums text-xs font-bold text-[#DC2626]">
                      Total Beban:{' '}
                      {formatRupiah(currentBook.totalExpenseAmount)}
                    </span>
                  )}
                </div>

                {cashMovements.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-[#E2E8F0] p-6 text-center text-sm text-[#475569]">
                    Belum ada catatan kas keluar/masuk pada buku hari ini.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-left text-sm">
                      <thead>
                        <tr className="border-b border-[#E2E8F0] text-xs uppercase text-[#475569]">
                          <th className="py-2.5 pr-3">Jenis</th>
                          <th className="py-2.5 px-3">Kategori & Sumber</th>
                          <th className="py-2.5 px-3">Keterangan</th>
                          <th className="py-2.5 pl-3 text-right">Nominal</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E2E8F0]">
                        {cashMovements.map((m) => (
                          <tr key={m.id}>
                            <td className="py-3 pr-3">
                              <span
                                className={`rounded-lg px-2 py-1 text-xs font-bold ${
                                  m.type === 'cash_out'
                                    ? 'bg-red-50 text-[#DC2626]'
                                    : 'bg-emerald-50 text-[#16A34A]'
                                }`}
                              >
                                {m.type === 'cash_out'
                                  ? 'Kas Keluar'
                                  : 'Kas Masuk'}
                              </span>
                            </td>
                            <td className="py-3 px-3 text-xs font-semibold text-[#475569]">
                              <div>
                                {
                                  {
                                    belanja_bahan: 'Belanja Bahan',
                                    operasional: 'Operasional',
                                    modal_tambahan: 'Tambah / Tarik Modal',
                                    lainnya: 'Lainnya',
                                  }[m.category]
                                }
                              </div>
                              <div className="text-[11px] text-slate-400">
                                {m.source === 'cash_drawer'
                                  ? 'Laci Tunai'
                                  : 'QRIS / Bank'}
                              </div>
                            </td>
                            <td className="py-3 px-3 font-medium text-[#0F172A]">
                              {m.notes}
                            </td>
                            <td
                              className={`tabular-nums py-3 pl-3 text-right font-extrabold ${
                                m.type === 'cash_out'
                                  ? 'text-[#DC2626]'
                                  : 'text-[#16A34A]'
                              }`}
                            >
                              {m.type === 'cash_out' ? '- ' : '+ '}
                              {formatRupiah(m.amount)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </div>
          )}

          {/* Belum ada shift sama sekali (awal pemakaian / setelah reset):
              tampilkan form buka shift langsung, tidak tergantung currentBook. */}
          {user.role === 'owner' && !currentBook && (activeTab === 'closing' || activeTab === 'owner') && (
            <section className="mx-auto max-w-md space-y-4 rounded-2xl border-2 border-[#2563EB] bg-white p-5 shadow-sm">
              <div>
                <h2 className="text-lg font-extrabold text-[#0F172A]">
                  🔓 Buka Shift Pertama
                </h2>
                <p className="mt-1 text-xs text-[#475569]">
                  Belum ada shift yang dibuka. Sebagai Owner, pilih kasir yang
                  bertugas dan isi modal laci untuk memulai.
                </p>
              </div>
              <form onSubmit={handleOpenNewBook} className="space-y-3">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label
                      htmlFor="new-book-date"
                      className="mb-1 block text-xs font-bold text-[#475569]"
                    >
                      Tanggal
                    </label>
                    <input
                      id="new-book-date"
                      type="date"
                      required
                      value={newBookDate}
                      onChange={(e) => setNewBookDate(e.target.value)}
                      className="touch-target w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-xs font-bold"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="new-book-shift"
                      className="mb-1 block text-xs font-bold text-[#475569]"
                    >
                      Nama Shift
                    </label>
                    <input
                      id="new-book-shift"
                      type="text"
                      value={newBookShiftLabel}
                      onChange={(e) => setNewBookShiftLabel(e.target.value)}
                      placeholder="mis. Shift Pagi"
                      className="touch-target w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-xs font-bold"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="new-book-cashier"
                      className="mb-1 block text-xs font-bold text-[#475569]"
                    >
                      Kasir Bertugas *
                    </label>
                    <select
                      id="new-book-cashier"
                      required
                      value={newBookCashierId}
                      onChange={(e) => setNewBookCashierId(e.target.value)}
                      className="touch-target w-full rounded-xl border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-bold"
                    >
                      <option value="">— Pilih kasir —</option>
                      {usersList
                        .filter((u) => u.isActive)
                        .map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.name} ({u.role})
                          </option>
                        ))}
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor="new-book-cash"
                      className="mb-1 block text-xs font-bold text-[#475569]"
                    >
                      Modal Awal Laci (Rp)
                    </label>
                    <input
                      id="new-book-cash"
                      type="text"
                      inputMode="numeric"
                      enterKeyHint="done"
                      required
                      value={formatThousands(openingCashInput)}
                      onChange={(e) =>
                        setOpeningCashInput(parseDigits(e.target.value))
                       }
                      placeholder="0"
                      className="touch-target tabular-nums w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-xs font-bold"
                    />
                  </div>
                </div>
                {renderOpeningIngredientsBlock('new-book')}
                <button
                  type="submit"
                  className="touch-target w-full rounded-xl bg-[#2563EB] py-3 text-sm font-extrabold text-white"
                 >
                   🔓 Buka Shift
                </button>
                {closingFeedback && (
                  <div
                    role="status"
                    className={`rounded-xl border p-3 text-xs font-bold ${
                      closingFeedback.type === 'success'
                        ? 'border-emerald-300 bg-emerald-50 text-[#16A34A]'
                        : 'border-red-300 bg-red-50 text-[#DC2626]'
                    }`}
                  >
                    {closingFeedback.text}
                  </div>
                )}
              </form>
            </section>
          )}

          {user.role !== 'owner' && !currentBook && (activeTab === 'closing' || activeTab === 'pos') && (
            <section className="mx-auto max-w-md rounded-2xl border border-amber-300 bg-amber-50 p-5 text-center">
              <p className="text-sm font-extrabold text-[#D97706]">
                🔒 Belum ada shift aktif.
              </p>
              <p className="mt-1 text-xs font-bold text-[#991B1B]">
                Hubungi Owner untuk membuka shift terlebih dahulu.
              </p>
            </section>
          )}

          {/* ==================================================================
              VIEW TUTUP BUKU HARIAN & AUDIT UANG
          ================================================================== */}
          {activeTab === 'closing' && currentBook && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              <section className="space-y-4 rounded-2xl border border-[#E2E8F0] bg-white p-5 shadow-sm lg:col-span-7">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E8F0] pb-3">
                  <div>
                    <h2 className="text-lg font-extrabold text-[#0F172A]">
                      Tutup Shift ({currentBook.bookDate} · {currentBook.shiftLabel})
                    </h2>
                    <p className="text-xs text-[#475569]">
                      Kasir: {currentBook.cashierName || '—'} — 4 langkah: hitung
                      tunai → cek QRIS → hitung bahan → ajukan.
                    </p>
                  </div>
                  <span
                    className={`rounded-full px-3 py-1 text-xs font-extrabold ${
                      currentBook.status === 'open'
                        ? 'bg-emerald-100 text-[#16A34A]'
                        : currentBook.status === 'menunggu_konfirmasi'
                          ? 'bg-amber-100 text-[#D97706]'
                          : 'bg-slate-200 text-[#0F172A]'
                    }`}
                  >
                    {currentBook.status === 'menunggu_konfirmasi'
                      ? '⏳ MENUNGGU OWNER'
                      : currentBook.status === 'open'
                        ? '🟢 AKTIF'
                        : '🔒 TERTUTUP'}
                  </span>
                </div>

                {currentBook.rejectionReason && (
                  <div className="rounded-xl border border-red-300 bg-red-50 p-3 text-xs font-bold text-[#DC2626]">
                    Pengajuan sebelumnya ditolak Owner: {currentBook.rejectionReason}
                  </div>
                )}

                {currentBook.status === 'menunggu_konfirmasi' && (
                  <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs font-bold text-[#D97706]">
                    ⏳ Menunggu Owner mengonfirmasi. Transaksi terkunci.
                  </div>
                )}

                {closingFeedback && (
                  <div
                    role="status"
                    className={`rounded-xl border p-3 text-xs font-bold ${
                      closingFeedback.type === 'success'
                        ? 'border-emerald-300 bg-emerald-50 text-[#16A34A]'
                        : 'border-red-300 bg-red-50 text-[#DC2626]'
                    }`}
                  >
                    {closingFeedback.text}
                  </div>
                )}

                {/* LANGKAH 1-3 dalam kartu ringkas */}
                {currentBook.status !== 'closed' ? (
                  <div className="space-y-3">
                    {/* Langkah 1: Tunai */}
                    <div
                      className={`rounded-2xl border-2 p-4 ${
                        !hasActualCashInput
                          ? 'border-[#E2E8F0] bg-white'
                          : liveCashDiff === 0
                            ? 'border-[#16A34A] bg-emerald-50/50'
                            : 'border-[#D97706] bg-amber-50/50'
                      }`}
                    >
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <p className="flex items-center gap-2 text-sm font-extrabold text-[#0F172A]">
                          <span
                            className={`flex h-6 w-6 items-center justify-center rounded-full text-xs font-extrabold text-white ${
                              hasActualCashInput ? 'bg-[#16A34A]' : 'bg-[#475569]'
                            }`}
                          >
                            {hasActualCashInput ? '✓' : '1'}
                          </span>
                          Hitung Uang Fisik di Laci
                        </p>
                        {hasActualCashInput && (
                          <span
                            className={`tabular-nums rounded-lg px-2.5 py-1 text-xs font-extrabold ${
                              liveCashDiff === 0
                                ? 'bg-emerald-100 text-[#16A34A]'
                                : liveCashDiff < 0
                                  ? 'bg-red-100 text-[#DC2626]'
                                  : 'bg-amber-100 text-[#D97706]'
                            }`}
                          >
                            {liveCashDiff === 0
                              ? '✓ Pas'
                              : liveCashDiff < 0
                                ? `Kurang ${formatRupiah(liveCashDiff)}`
                                : `Lebih +${formatRupiah(liveCashDiff)}`}
                          </span>
                        )}
                      </div>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <div className="rounded-xl bg-[#F8FAFC] p-2.5">
                          <p className="text-[11px] font-bold text-[#475569]">
                            Seharusnya di laci
                          </p>
                          <p className="tabular-nums text-base font-extrabold text-[#0F172A]">
                            {formatRupiah(currentBook.expectedCashAmount)}
                          </p>
                        </div>
                        <div>
                          <label
                            htmlFor="actual-cash-input"
                            className="mb-1 block text-[11px] font-bold text-[#0F172A]"
                          >
                            Uang fisik dihitung *
                          </label>
                          <input
                            id="actual-cash-input"
                            type="text"
                            inputMode="numeric"
                            enterKeyHint="done"
                            required
                            disabled={currentBook.status !== 'open'}
                            value={formatThousands(actualCashInput)}
                            onChange={(e) =>
                              setActualCashInput(parseDigits(e.target.value))
                            }
                            placeholder="Hitung lembar per lembar"
                            className="touch-target tabular-nums w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-base font-extrabold text-[#0F172A]"
                          />
                        </div>
                      </div>
                    </div>

                    {/* Langkah 2: QRIS */}
                    <div
                      className={`rounded-2xl border-2 p-4 ${
                        !hasActualQrisInput
                          ? 'border-[#E2E8F0] bg-white'
                          : liveQrisDiff === 0
                            ? 'border-[#16A34A] bg-emerald-50/50'
                            : 'border-[#D97706] bg-amber-50/50'
                      }`}
                    >
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <p className="flex items-center gap-2 text-sm font-extrabold text-[#0F172A]">
                          <span
                            className={`flex h-6 w-6 items-center justify-center rounded-full text-xs font-extrabold text-white ${
                              hasActualQrisInput ? 'bg-[#16A34A]' : 'bg-[#475569]'
                            }`}
                          >
                            {hasActualQrisInput ? '✓' : '2'}
                          </span>
                          Cek Mutasi QRIS (Masuk − Keluar)
                        </p>
                        {hasActualQrisInput && (
                          <span
                            className={`tabular-nums rounded-lg px-2.5 py-1 text-xs font-extrabold ${
                              liveQrisDiff === 0
                                ? 'bg-emerald-100 text-[#16A34A]'
                                : liveQrisDiff < 0
                                  ? 'bg-red-100 text-[#DC2626]'
                                  : 'bg-amber-100 text-[#D97706]'
                            }`}
                          >
                            {liveQrisDiff === 0
                              ? '✓ Pas'
                              : liveQrisDiff < 0
                                ? `Kurang ${formatRupiah(liveQrisDiff)}`
                                : `Lebih +${formatRupiah(liveQrisDiff)}`}
                          </span>
                        )}
                      </div>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <div className="rounded-xl bg-[#F8FAFC] p-2.5">
                          <p className="text-[11px] font-bold text-[#475569]">
                            Seharusnya masuk QRIS
                          </p>
                          <p className="tabular-nums text-base font-extrabold text-[#0F172A]">
                            {formatRupiah(currentBook.expectedQrisAmount)}
                          </p>
                        </div>
                        <div>
                          <label
                            htmlFor="actual-qris-input"
                            className="mb-1 block text-[11px] font-bold text-[#0F172A]"
                          >
                            Mutasi QRIS bersih *
                          </label>
                          <input
                            id="actual-qris-input"
                            type="text"
                            inputMode="numeric"
                            enterKeyHint="done"
                            required
                            disabled={currentBook.status !== 'open'}
                            value={formatThousands(actualQrisInput)}
                            onChange={(e) =>
                              setActualQrisInput(parseDigits(e.target.value))
                            }
                            placeholder="Dari aplikasi bank/QRIS"
                            className="touch-target tabular-nums w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-base font-extrabold text-[#0F172A]"
                          />
                        </div>
                      </div>
                    </div>

                    {ingredientRecon.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          window.location.hash = 'panduan-bahan';
                          setActiveTab('guide');
                        }}
                        className="touch-target inline-flex items-center px-1 text-[11px] font-extrabold text-[#2563EB] underline"
                      >
                        <span aria-hidden="true">❓</span> Cara membaca tabel
                        ini
                      </button>
                    )}

                    {/* Langkah 3: Hitung fisik bahan (opsional) */}
                    {ingredientRecon.length > 0 && (
                      <div className="rounded-2xl border-2 border-[#E2E8F0] bg-white p-4">
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <p className="flex items-center gap-2 text-sm font-extrabold text-[#0F172A]">
                            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#475569] text-xs font-extrabold text-white">
                              3
                            </span>
                            Hitung Sisa Bahan
                          </p>
                          <span className="text-[11px] font-bold text-[#475569]">
                            Isi fisik bila dihitung
                          </span>
                        </div>
                        <div className="space-y-2">
                          {ingredientRecon.map((row) => {
                            const raw =
                              actualIngredientsInput[row.ingredientId] ?? '';
                            const filled = raw.trim() !== '';
                            const physical = Number(parseDigits(raw) || 0);
                            const diff = physical - row.expected;
                            const ing = ingredients.find(
                              (i) => i.id === row.ingredientId
                            );
                            return (
                              <div
                                key={row.ingredientId}
                                className={`rounded-xl border p-2.5 ${
                                  !filled
                                    ? 'border-[#E2E8F0] bg-white'
                                    : diff === 0
                                      ? 'border-[#16A34A] bg-emerald-50/50'
                                      : 'border-[#D97706] bg-amber-50/50'
                                }`}
                              >
                                <div className="mb-1 flex items-center justify-between gap-2">
                                  <p className="text-xs font-extrabold text-[#0F172A]">
                                    {ing?.name ?? row.ingredientId}
                                    <span className="ml-1 font-bold text-[#475569]">
                                      ({ing?.unit ?? '—'})
                                    </span>
                                  </p>
                                  <span className="tabular-nums text-[11px] font-bold text-[#475569]">
                                    Seharusnya {row.expected}
                                  </span>
                                </div>
                                <div className="flex items-center gap-2">
                                  <input
                                    id={`actual-ingredient-${row.ingredientId}`}
                                    type="text"
                                    inputMode="numeric"
                                    enterKeyHint="done"
                                    disabled={currentBook.status !== 'open'}
                                    value={formatThousands(raw)}
                                    onChange={(e) =>
                                      setActualIngredientsInput((prev) => ({
                                        ...prev,
                                        [row.ingredientId]: parseDigits(
                                          e.target.value
                                        ),
                                      }))
                                    }
                                    placeholder="Fisik"
                                    aria-label={`Fisik ${ing?.name ?? row.ingredientId}`}
                                    className="touch-target tabular-nums w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm font-extrabold text-[#0F172A]"
                                  />
                                  {filled && (
                                    <span
                                      className={`tabular-nums shrink-0 rounded-lg px-2.5 py-1 text-xs font-extrabold ${
                                        diff === 0
                                          ? 'bg-emerald-100 text-[#16A34A]'
                                          : diff < 0
                                            ? 'bg-red-100 text-[#DC2626]'
                                            : 'bg-amber-100 text-[#D97706]'
                                      }`}
                                    >
                                      {diff === 0
                                        ? '✓ Pas'
                                        : diff < 0
                                          ? `Kurang ${Math.abs(diff)}`
                                          : `Lebih +${diff}`}
                                    </span>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Langkah 4: Catatan + ajukan */}
                    {hasLiveDiscrepancy && (
                      <div className="rounded-2xl border-2 border-[#DC2626] bg-red-50/50 p-4">
                        <label
                          htmlFor="closing-notes-input"
                          className="mb-1 block text-sm font-extrabold text-[#DC2626]"
                        >
                          4 · Jelaskan Selisih (WAJIB) *
                        </label>
                        <textarea
                          id="closing-notes-input"
                          rows={2}
                          required={hasLiveDiscrepancy}
                          disabled={currentBook.status !== 'open'}
                          value={closingNotesInput}
                          onChange={(e) => setClosingNotesInput(e.target.value)}
                          placeholder="Contoh: kembalian kurang Rp2.000, uang pribadi terpakai…"
                          aria-errormessage="closing-notes-err"
                          className="w-full rounded-xl border border-[#E2E8F0] p-3 text-sm font-medium text-[#0F172A]"
                        />
                        <div id="closing-notes-err" className="field-error-msg">
                          <span aria-hidden="true">⚠️</span> Wajib mengisi
                          catatan penjelasan karena terdapat selisih uang.
                        </div>
                      </div>
                    )}

                    <button
                      type="button"
                      disabled={
                        !hasActualCashInput ||
                        !hasActualQrisInput ||
                        (hasLiveDiscrepancy && !closingNotesInput.trim())
                      }
                      onClick={() => closeBookDialogRef.current?.showModal()}
                      className="touch-target w-full rounded-xl bg-[#16A34A] py-4 text-base font-extrabold text-white shadow hover:bg-green-700 disabled:opacity-50"
                    >
                      📤 Ajukan Tutup Shift ke Owner
                    </button>
                    <p className="text-center text-[11px] font-semibold text-[#475569]">
                      Setelah diajukan, transaksi terkunci sampai Owner
                      mengonfirmasi.
                    </p>
                  </div>
                ) : (
                  <div className="rounded-2xl border border-slate-300 bg-slate-50 p-4 text-center text-xs font-extrabold text-[#475569]">
                    🔒 Shift ini sudah ditutup dan terkunci. Hasil rekonsiliasi
                    tersimpan di tabel di bawah.
                  </div>
                )}

                {ingredientRecon.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      window.location.hash = 'panduan-bahan';
                      setActiveTab('guide');
                    }}
                    className="touch-target inline-flex items-center px-1 text-[11px] font-extrabold text-[#2563EB] underline"
                  >
                    <span aria-hidden="true">❓</span> Cara membaca tabel ini
                  </button>
                )}

                {/* Tabel rekonsiliasi bahan: live saat shift berjalan, final
                    saat shift sudah ditutup (nilai dari actualClosingIngredients). */}
                {ingredientRecon.length > 0 && (
                  <div className="space-y-2 rounded-2xl border border-[#E2E8F0] bg-white p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-extrabold text-[#0F172A]">
                        Rekonsiliasi Bahan
                      </h3>
                      <span className="text-[11px] font-bold text-[#475569]">
                        {currentBook.status === 'closed'
                          ? 'Nilai final tersimpan'
                          : 'Live dari transaksi & hitungan fisik'}
                      </span>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="tabular-nums w-full text-left text-xs">
                        <thead>
                          <tr className="border-b border-[#E2E8F0] text-[11px] font-extrabold text-[#475569]">
                            <th className="py-1.5 pr-2">Bahan</th>
                            <th className="py-1.5 pr-2 text-right">Awal</th>
                            <th className="py-1.5 pr-2 text-right">Terpakai</th>
                            <th className="py-1.5 pr-2 text-right">
                              Seharusnya
                            </th>
                            <th className="py-1.5 pr-2 text-right">Fisik</th>
                            <th className="py-1.5 text-right">Selisih</th>
                          </tr>
                        </thead>
                        <tbody>
                          {ingredientRecon.map((row) => {
                            const raw =
                              actualIngredientsInput[row.ingredientId] ?? '';
                            const filled = raw.trim() !== '';
                            const ing = ingredients.find(
                              (i) => i.id === row.ingredientId
                            );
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
                            const diff =
                              physical == null ? null : physical - row.expected;
                            return (
                              <tr
                                key={row.ingredientId}
                                className="border-b border-[#F1F5F9] font-bold text-[#0F172A]"
                              >
                                <td className="py-1.5 pr-2">
                                  {ing?.name ?? row.ingredientId}{' '}
                                  <span className="text-[#475569]">
                                    ({ing?.unit ?? '—'})
                                  </span>
                                </td>
                                <td className="py-1.5 pr-2 text-right">
                                  {row.opening}
                                </td>
                                <td className="py-1.5 pr-2 text-right">
                                  {row.used}
                                </td>
                                <td className="py-1.5 pr-2 text-right">
                                  {row.expected}
                                </td>
                                <td className="py-1.5 pr-2 text-right">
                                  {physical == null ? '—' : physical}
                                </td>
                                <td
                                  className={`py-1.5 text-right ${
                                    diff == null
                                      ? 'text-[#475569]'
                                      : diff === 0
                                        ? 'text-[#16A34A]'
                                        : diff < 0
                                          ? 'text-[#DC2626]'
                                          : 'text-[#D97706]'
                                  }`}
                                >
                                  {diff == null
                                    ? '—'
                                    : diff === 0
                                      ? 'Pas'
                                      : diff < 0
                                        ? `Kurang ${Math.abs(diff)}`
                                        : `Lebih +${diff}`}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </section>

              <section className="space-y-5 lg:col-span-5">
                {/* Owner: konfirmasi / tolak pengajuan tutup */}
                {currentBook.status === 'menunggu_konfirmasi' &&
                  user.role === 'owner' && (
                    <div className="space-y-3 rounded-2xl border-2 border-amber-300 bg-amber-50/70 p-5 shadow-sm">
                      <h3 className="text-base font-extrabold text-[#D97706]">
                        ⏳ Konfirmasi Tutup Shift
                      </h3>
                      <div className="tabular-nums space-y-1 rounded-xl bg-white p-3 text-xs">
                        <div className="flex justify-between">
                          <span>Kasir Shift:</span>
                          <strong>{currentBook.cashierName}</strong>
                        </div>
                        <div className="flex justify-between">
                          <span>Expected Tunai:</span>
                          <strong>
                            {formatRupiah(currentBook.expectedCashAmount)}
                          </strong>
                        </div>
                        <div className="flex justify-between">
                          <span>Uang Dihitung Kasir:</span>
                          <strong>
                            {formatRupiah(currentBook.actualCashCounted ?? 0)}
                          </strong>
                        </div>
                        <div className="flex justify-between">
                          <span>Selisih Tunai:</span>
                          <strong
                            className={
                              (currentBook.cashDifference ?? 0) === 0
                                ? 'text-[#16A34A]'
                                : 'text-[#DC2626]'
                            }
                          >
                            {formatRupiah(currentBook.cashDifference ?? 0)}
                          </strong>
                        </div>
                        <div className="flex justify-between">
                          <span>Selisih QRIS:</span>
                          <strong
                            className={
                              (currentBook.qrisDifference ?? 0) === 0
                                ? 'text-[#16A34A]'
                                : 'text-[#DC2626]'
                            }
                          >
                            {formatRupiah(currentBook.qrisDifference ?? 0)}
                          </strong>
                        </div>
                        {currentBook.closingNotes && (
                          <div className="pt-1">
                            Catatan Kasir: {currentBook.closingNotes}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={handleConfirmApproveClose}
                        className="touch-target w-full rounded-xl bg-[#16A34A] py-3 text-xs font-extrabold text-white"
                      >
                        ✅ Konfirmasi & Kunci Shift Ini
                      </button>
                      <form onSubmit={handleRejectClose} className="space-y-2">
                        <input
                          id="reject-close-reason"
                          type="text"
                          required
                          value={rejectCloseReasonInput}
                          onChange={(e) =>
                            setRejectCloseReasonInput(e.target.value)
                          }
                          placeholder="Alasan penolakan (kembalikan shift ke kasir)…"
                          className="touch-target w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-xs"
                        />
                        <button
                          type="submit"
                          className="touch-target w-full rounded-xl border border-[#DC2626] bg-red-50 py-2 text-xs font-extrabold text-[#DC2626]"
                        >
                          ↩️ Tolak & Kembalikan ke Kasir
                        </button>
                      </form>
                    </div>
                  )}

                {/* Owner: buka shift baru — tampil saat tidak ada shift aktif */}
                {user.role === 'owner' && currentBook.status !== 'open' && (
                  <div className="space-y-4 rounded-2xl border border-[#E2E8F0] bg-white p-5 shadow-sm">
                    <h3 className="text-base font-extrabold text-[#0F172A]">
                      Buka Shift Baru (Owner)
                    </h3>
                    <p className="text-xs text-[#475569]">
                      Shift hanya bisa dibuka oleh Owner. Pilih kasir yang
                      bertugas, isi modal laci, lalu kasir dapat langsung
                      bertransaksi.
                    </p>
                    <form onSubmit={handleOpenNewBook} className="space-y-3">
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label
                            htmlFor="new-book-date"
                            className="mb-1 block text-xs font-bold text-[#475569]"
                          >
                            Tanggal
                          </label>
                          <input
                            id="new-book-date"
                            type="date"
                            required
                            value={newBookDate}
                            onChange={(e) => setNewBookDate(e.target.value)}
                            className="touch-target w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-xs font-bold"
                          />
                        </div>
                        <div>
                          <label
                            htmlFor="new-book-shift"
                            className="mb-1 block text-xs font-bold text-[#475569]"
                          >
                            Nama Shift
                          </label>
                          <input
                            id="new-book-shift"
                            type="text"
                            value={newBookShiftLabel}
                            onChange={(e) => setNewBookShiftLabel(e.target.value)}
                            placeholder="mis. Shift Pagi"
                            className="touch-target w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-xs font-bold"
                          />
                        </div>
                        <div>
                          <label
                            htmlFor="new-book-cashier"
                            className="mb-1 block text-xs font-bold text-[#475569]"
                          >
                            Kasir Bertugas *
                          </label>
                          <select
                            id="new-book-cashier"
                            required
                            value={newBookCashierId}
                            onChange={(e) => setNewBookCashierId(e.target.value)}
                            className="touch-target w-full rounded-xl border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-bold"
                          >
                            <option value="">— Pilih kasir —</option>
                            {usersList
                              .filter((u) => u.isActive)
                              .map((u) => (
                                <option key={u.id} value={u.id}>
                                  {u.name} ({u.role})
                                </option>
                              ))}
                          </select>
                        </div>
                        <div>
                          <label
                            htmlFor="new-book-cash"
                            className="mb-1 block text-xs font-bold text-[#475569]"
                          >
                            Modal Awal Laci (Rp)
                          </label>
                          <input
                            id="new-book-cash"
                            type="text"
                            inputMode="numeric"
                            enterKeyHint="done"
                            required
                            value={formatThousands(openingCashInput)}
                            onChange={(e) =>
                              setOpeningCashInput(parseDigits(e.target.value))
                             }
                            placeholder="0"
                            className="touch-target tabular-nums w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-xs font-bold"
                          />
                        </div>
                      </div>
                      {renderOpeningIngredientsBlock('reopen-book')}
                      <button
                        type="submit"
                        className="touch-target w-full rounded-xl bg-[#2563EB] py-2.5 text-xs font-extrabold text-white"
                       >
                         🔓 Buka Shift Baru
                      </button>
                    </form>

                    {currentBook.status === 'closed' && (
                      <form
                        onSubmit={handleReopenBook}
                        className="space-y-2 border-t border-[#E2E8F0] pt-3"
                      >
                        <label
                          htmlFor="reopen-reason"
                          className="block text-xs font-bold text-[#D97706]"
                        >
                          Buka Kembali Buku Ini (Koreksi)
                        </label>
                        <input
                          id="reopen-reason"
                          type="text"
                          required
                          value={reopenReasonInput}
                          onChange={(e) => setReopenReasonInput(e.target.value)}
                          placeholder="Alasan buka kunci buku..."
                          className="touch-target w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-xs"
                        />
                        <button
                          type="submit"
                          className="touch-target w-full rounded-xl border border-[#D97706] bg-amber-50 py-2.5 text-xs font-extrabold text-[#D97706]"
                        >
                          🔓 Buka Kembali Kunci Buku
                        </button>
                      </form>
                    )}
                  </div>
                )}
              </section>
            </div>
          )}

          {/* ==================================================================
              VIEW KHUSUS OWNER 1 (MENU UTAMA): DASHBOARD OWNER & DETAIL LAPORAN
          ================================================================== */}
          {user.role === 'owner' && activeTab === 'owner' && currentBook && (
            <div className="space-y-6">
              {currentBook.bookDate !== ledger.todayInJakarta() && (
                <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs font-bold text-[#D97706]">
                  ℹ️ Buku yang ditampilkan bertanggal{' '}
                  {currentBook.bookDate}, bukan hari ini (
                  {ledger.todayInJakarta()}). Angka di bawah adalah data shift
                  yang masih berjalan — warung 24 jam boleh melanjutkan shift
                  ini atau menutupnya saat pergantian kasir.
                </div>
              )}

              {ownerFeedback && (
                <div
                  role="status"
                  className={`rounded-xl border p-3.5 text-xs font-bold ${
                    ownerFeedback.type === 'success'
                      ? 'border-emerald-300 bg-emerald-50 text-[#16A34A]'
                      : 'border-red-300 bg-red-50 text-[#DC2626]'
                  }`}
                >
                  {ownerFeedback.text}
                </div>
              )}

              {/* Dashboard tidak realtime (hemat kuota Firestore): angka
                  diperbarui saat halaman dimuat, saat shift berganti, atau
                  saat tombol ini ditekan. */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E2E8F0] bg-white px-3 py-2">
                <p className="text-[11px] font-bold text-[#475569]">
                  {isRefreshing
                    ? 'Sedang memuat data terbaru…'
                    : lastSyncedLabel
                      ? `Terakhir dimuat ${lastSyncedLabel} WIB`
                      : 'Data dimuat saat halaman dibuka'}
                </p>
                <button
                  type="button"
                  onClick={handleManualRefresh}
                  disabled={isRefreshing}
                  className="touch-target rounded-xl bg-[#0F172A] px-3 py-1.5 text-xs font-extrabold text-white disabled:opacity-50"
                  title="Muat ulang angka dashboard terbaru dari server"
                >
                  {isRefreshing ? '⏳ Memuat…' : '🔄 Segarkan Angka'}
                </button>
              </div>

              {/* ===== Kartu A: HARI INI (semua shift) ===== */}
              <section className="rounded-2xl border-2 border-[#2563EB] bg-blue-50/40 p-4">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-extrabold uppercase tracking-wide text-[#2563EB]">
                      📅 Hari Ini — Semua Shift
                    </h3>
                    <p className="text-[11px] font-semibold text-[#475569]">
                      {ledger.todayInJakarta()} (WIB) • {todayCombined.shiftCount}{' '}
                      shift mencatat penjualan
                    </p>
                  </div>
                  <span className="tabular-nums rounded-lg bg-white px-2.5 py-1 text-[11px] font-extrabold text-[#2563EB]">
                    {todayCombined.portion} porsi terjual
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                  <div className="rounded-xl bg-white p-3">
                    <p className="text-[10px] font-extrabold uppercase text-[#475569]">
                      Penjualan Hari Ini
                    </p>
                    <p className="tabular-nums mt-0.5 text-xl font-extrabold text-[#0F172A]">
                      {formatRupiah(todayCombined.revenue)}
                    </p>
                    <p className="tabular-nums text-[10px] font-bold text-[#475569]">
                      Tunai {formatRupiah(todayCombined.cash)} • QRIS{' '}
                      {formatRupiah(todayCombined.qris)}
                    </p>
                  </div>
                  <div className="rounded-xl bg-white p-3">
                    <p className="text-[10px] font-extrabold uppercase text-[#DC2626]">
                      Beban Hari Ini
                    </p>
                    <p className="tabular-nums mt-0.5 text-xl font-extrabold text-[#DC2626]">
                      {formatRupiah(
                        allCashMovements
                          .filter(
                            (m) =>
                              isExpenseMovement(m) &&
                              new Date(m.createdAt).toLocaleDateString('sv-SE', {
                                timeZone: 'Asia/Jakarta',
                              }) === ledger.todayInJakarta()
                          )
                          .reduce((acc, m) => acc + m.amount, 0)
                      )}
                    </p>
                    <p className="text-[10px] font-bold text-[#475569]">
                      Belanja bahan & operasional
                    </p>
                  </div>
                  <div className="rounded-xl bg-white p-3">
                    <p className="text-[10px] font-extrabold uppercase text-[#16A34A]">
                      Laba Hari Ini
                    </p>
                    <p className="tabular-nums mt-0.5 text-xl font-extrabold text-[#16A34A]">
                      {formatRupiah(
                        todayCombined.revenue -
                          allCashMovements
                            .filter(
                              (m) =>
                                isExpenseMovement(m) &&
                                new Date(m.createdAt).toLocaleDateString('sv-SE', {
                                  timeZone: 'Asia/Jakarta',
                                }) === ledger.todayInJakarta()
                            )
                            .reduce((acc, m) => acc + m.amount, 0)
                      )}
                    </p>
                    <p className="text-[10px] font-bold text-[#475569]">
                      Penjualan − beban
                    </p>
                  </div>
                  <div className="rounded-xl bg-white p-3">
                    <p className="text-[10px] font-extrabold uppercase text-[#D97706]">
                      Nota Hari Ini
                    </p>
                    <p className="tabular-nums mt-0.5 text-xl font-extrabold text-[#0F172A]">
                      {
                        allTransactions.filter(
                          (t) =>
                            t.status === 'paid' &&
                            new Date(t.createdAt).toLocaleDateString('sv-SE', {
                              timeZone: 'Asia/Jakarta',
                            }) === ledger.todayInJakarta()
                        ).length
                      }
                    </p>
                    <p className="text-[10px] font-bold text-[#475569]">
                      Transaksi lunas
                    </p>
                  </div>
                </div>
              </section>

              {/* ===== Kartu B: SHIFT AKTIF ===== */}
              <section className="rounded-2xl border-2 border-[#0F172A] bg-white p-4">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-extrabold uppercase tracking-wide text-[#0F172A]">
                      🧾 Shift Aktif — {currentBook.shiftLabel}
                    </h3>
                    <p className="text-[11px] font-semibold text-[#475569]">
                      Kasir {currentBook.cashierName || '—'} •{' '}
                      {currentBook.bookDate} • status{' '}
                      {currentBook.status === 'open'
                        ? 'berjalan'
                        : currentBook.status === 'menunggu_konfirmasi'
                          ? 'menunggu konfirmasi'
                          : 'ditutup'}
                    </p>
                  </div>
                  <span className="rounded-lg bg-[#F1F5F9] px-2.5 py-1 text-[10px] font-extrabold uppercase text-[#475569]">
                    Hanya shift ini
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                  <div className="rounded-xl bg-[#F8FAFC] p-3">
                    <p className="text-[10px] font-extrabold uppercase text-[#475569]">
                      Penjualan Shift
                    </p>
                    <p className="tabular-nums mt-0.5 text-xl font-extrabold text-[#0F172A]">
                      {formatRupiah(currentBook.totalSalesAmount)}
                    </p>
                  </div>
                  <div className="rounded-xl bg-[#F8FAFC] p-3">
                    <p className="text-[10px] font-extrabold uppercase text-[#2563EB]">
                      Uang di Laci
                    </p>
                    <p className="tabular-nums mt-0.5 text-xl font-extrabold text-[#0F172A]">
                      {formatRupiah(currentBook.expectedCashAmount)}
                    </p>
                    <p className="tabular-nums text-[10px] font-bold text-[#D97706]">
                      QRIS {formatRupiah(currentBook.expectedQrisAmount)}
                    </p>
                  </div>
                  <div className="rounded-xl bg-[#F8FAFC] p-3">
                    <p className="text-[10px] font-extrabold uppercase text-[#DC2626]">
                      Beban Shift
                    </p>
                    <p className="tabular-nums mt-0.5 text-xl font-extrabold text-[#DC2626]">
                      {formatRupiah(currentBook.totalExpenseAmount)}
                    </p>
                  </div>
                  <div className="rounded-xl bg-emerald-50 p-3">
                    <p className="text-[10px] font-extrabold uppercase text-[#16A34A]">
                      Laba Shift
                    </p>
                    <p className="tabular-nums mt-0.5 text-xl font-extrabold text-[#16A34A]">
                      {formatRupiah(currentBook.netIncomeAmount)}
                    </p>
                  </div>
                </div>
                <p className="mt-2 text-[10px] font-semibold text-[#475569]">
                  Angka ini <strong>hanya untuk shift yang sedang berjalan</strong>.
                  Untuk total seluruh shift hari ini, lihat kartu biru di atas.
                </p>
              </section>

              {/* Prominent Table: Rekap Penjualan per Menu & Kategori */}
              <section className="rounded-2xl border border-[#E2E8F0] bg-white p-5 shadow-sm">
                <div className="mb-4">
                  <h2 className="text-lg font-extrabold text-[#0F172A]">
                    Rekap Penjualan per Menu & Kategori
                  </h2>
                  <p className="text-xs text-[#475569]">
                    Mencakup <strong>semua shift</strong> pada periode terpilih
                    (bukan hanya shift aktif). Default: hari ini.
                  </p>
                </div>

                {/* Filter periode rekap */}
                <div className="mb-4 flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Filter rekap hari"
                    value={salesReportFilter.day}
                    onChange={(e) =>
                      setSalesReportFilter((prev) => ({
                        ...prev,
                        day: e.target.value,
                      }))
                    }
                    className="tabular-nums rounded-lg border border-[#E2E8F0] bg-white px-2 py-1.5 text-xs font-bold"
                  >
                    <option value="all">Semua Hari</option>
                    {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
                      <option key={d} value={String(d)}>
                        {d}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Filter rekap bulan"
                    value={salesReportFilter.month}
                    onChange={(e) =>
                      setSalesReportFilter((prev) => ({
                        ...prev,
                        month: e.target.value,
                      }))
                    }
                    className="rounded-lg border border-[#E2E8F0] bg-white px-2 py-1.5 text-xs font-bold"
                  >
                    <option value="all">Semua Bulan</option>
                    {monthOptions.map((name, idx) => (
                      <option key={name} value={String(idx + 1)}>
                        {name}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Filter rekap tahun"
                    value={salesReportFilter.year}
                    onChange={(e) =>
                      setSalesReportFilter((prev) => ({
                        ...prev,
                        year: e.target.value,
                      }))
                    }
                    className="tabular-nums rounded-lg border border-[#E2E8F0] bg-white px-2 py-1.5 text-xs font-bold"
                  >
                    <option value="all">Semua Tahun</option>
                    {yearOptions.map((y) => (
                      <option key={y} value={String(y)}>
                        {y}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Total terjual: besar & di-highlight */}
                <div className="mb-4 flex flex-wrap items-center gap-3">
                  <div className="tabular-nums flex items-baseline gap-2 rounded-2xl border-2 border-[#2563EB] bg-blue-50 px-5 py-3 shadow-sm">
                    <span className="text-sm font-extrabold uppercase tracking-wide text-[#2563EB]">
                      Total Terjual
                    </span>
                    <span className="text-4xl font-extrabold leading-none text-[#2563EB]">
                      {filteredSalesReport.reduce(
                        (acc, r) => acc + r.quantitySold,
                        0
                      )}
                    </span>
                    <span className="text-sm font-extrabold text-[#2563EB]">
                      Porsi
                    </span>
                  </div>
                  <div className="tabular-nums flex items-baseline gap-2 rounded-2xl border-2 border-[#16A34A] bg-emerald-50 px-5 py-3 shadow-sm">
                    <span className="text-sm font-extrabold uppercase tracking-wide text-[#16A34A]">
                      Pendapatan
                    </span>
                    <span className="text-3xl font-extrabold leading-none text-[#16A34A]">
                      {formatRupiah(
                        filteredSalesReport.reduce(
                          (acc, r) => acc + r.totalRevenue,
                          0
                        )
                      )}
                    </span>
                  </div>
                </div>

                {filteredSalesReport.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-[#E2E8F0] p-6 text-center text-sm text-[#475569]">
                    Tidak ada penjualan lunas pada periode filter yang dipilih.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-left text-sm">
                      <thead>
                        <tr className="border-b border-[#E2E8F0] text-xs uppercase text-[#475569]">
                          <th className="py-2.5 pr-3">Nama Menu</th>
                          <th className="py-2.5 px-3">Kategori</th>
                          <th className="py-2.5 px-3 text-right">
                            Jumlah Terjual (Porsi)
                          </th>
                          <th className="py-2.5 px-3">
                            Kasir yang Mencatat
                          </th>
                          <th className="py-2.5 pl-3 text-right">
                            Total Pendapatan (Rupiah)
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E2E8F0]">
                        {filteredSalesReport.map((row) => (
                          <tr key={row.menuItemId}>
                            <td className="py-3 pr-3 font-extrabold text-[#0F172A]">
                              {row.itemName}
                            </td>
                            <td className="py-3 px-3">
                              <span className="rounded-lg bg-amber-50 px-2.5 py-1 text-xs font-bold text-[#EA580C]">
                                {row.categoryName}
                              </span>
                            </td>
                            <td className="tabular-nums py-3 px-3 text-right font-extrabold text-[#2563EB]">
                              {row.quantitySold} porsi
                            </td>
                            <td className="py-3 px-3">
                              <div className="flex flex-wrap gap-1">
                                {row.cashierList.map((c) => (
                                  <span
                                    key={c.name}
                                    className="tabular-nums rounded-lg bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-[#0F172A]"
                                  >
                                    {c.name} · {c.qty}
                                  </span>
                                ))}
                              </div>
                            </td>
                            <td className="tabular-nums py-3 pl-3 text-right font-extrabold text-[#16A34A]">
                              {formatRupiah(row.totalRevenue)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {/* Detail Riwayat Transaksi & Pembatalan Nota + AuditLog */}
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                <section className="rounded-2xl border border-[#E2E8F0] bg-white p-5 shadow-sm lg:col-span-7">
                  <h3 className="mb-3 text-base font-extrabold text-[#0F172A]">
                    Detail Nota Transaksi & Pembatalan ({filteredTransactions.length})
                  </h3>
                  <div className="mb-3 flex flex-wrap items-center gap-2">
                    <select
                      aria-label="Filter hari"
                      value={txFilter.day}
                      onChange={(e) =>
                        setTxFilter((prev) => ({ ...prev, day: e.target.value }))
                      }
                      className="tabular-nums rounded-lg border border-[#E2E8F0] bg-white px-2 py-1.5 text-xs font-bold"
                    >
                      {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
                        <option key={d} value={String(d)}>
                          {d}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="Filter bulan"
                      value={txFilter.month}
                      onChange={(e) =>
                        setTxFilter((prev) => ({ ...prev, month: e.target.value }))
                      }
                      className="rounded-lg border border-[#E2E8F0] bg-white px-2 py-1.5 text-xs font-bold"
                    >
                      {monthOptions.map((name, idx) => (
                        <option key={name} value={String(idx + 1)}>
                          {name}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="Filter tahun"
                      value={txFilter.year}
                      onChange={(e) =>
                        setTxFilter((prev) => ({ ...prev, year: e.target.value }))
                      }
                      className="tabular-nums rounded-lg border border-[#E2E8F0] bg-white px-2 py-1.5 text-xs font-bold"
                    >
                      {yearOptions.map((y) => (
                        <option key={y} value={String(y)}>
                          {y}
                        </option>
                      ))}
                    </select>
                  </div>
                  {filteredTransactions.length === 0 ? (
                    <p className="text-xs text-[#475569]">
                      Tidak ada transaksi pada filter hari/bulan/tahun yang dipilih.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse text-left text-xs">
                        <thead>
                          <tr className="border-b border-[#E2E8F0] uppercase text-[#475569]">
                            <th className="py-2 pr-2">No. Nota</th>
                            <th className="py-2 px-2">Rincian Item Snapshot</th>
                            <th className="py-2 px-2">Metode & Status</th>
                            <th className="py-2 px-2 text-right">Total</th>
                            <th className="py-2 pl-2 text-right">Aksi Owner</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#E2E8F0]">
                          {filteredTransactions.map((tx) => (
                            <tr key={tx.id}>
                              <td className="tabular-nums py-2.5 pr-2 font-bold text-[#0F172A]">
                                {tx.invoiceNumber}
                              </td>
                              <td className="py-2.5 px-2 text-[#475569]">
                                {tx.items.map((it) => (
                                  <div key={it.id} className="tabular-nums">
                                    {it.itemNameSnapshot} × {it.quantity} (
                                    {formatRupiah(it.unitPriceSnapshot)})
                                  </div>
                                ))}
                                {tx.cancelReason && (
                                  <div className="mt-1 font-bold text-[#DC2626]">
                                    Alasan Batal: {tx.cancelReason}
                                  </div>
                                )}
                              </td>
                              <td className="py-2.5 px-2">
                                <span className="mr-1 rounded bg-slate-100 px-1.5 py-0.5 font-bold uppercase">
                                  {tx.paymentMethod}
                                </span>
                                <span
                                  className={`rounded px-1.5 py-0.5 font-bold ${
                                    tx.status === 'paid'
                                      ? 'bg-emerald-100 text-[#16A34A]'
                                      : 'bg-red-100 text-[#DC2626]'
                                  }`}
                                >
                                  {tx.status}
                                </span>
                              </td>
                              <td className="tabular-nums py-2.5 px-2 text-right font-extrabold text-[#0F172A]">
                                {formatRupiah(tx.totalAmount)}
                              </td>
                              <td className="py-2.5 pl-2 text-right">
                                {tx.status === 'paid' &&
                                  currentBook.status === 'open' && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setCancelTargetTx(tx);
                                        setCancelReasonInput('');
                                        cancelTxDialogRef.current?.showModal();
                                      }}
                                      className="touch-target rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs font-bold text-[#DC2626] hover:bg-red-100"
                                    >
                                      Batalkan Nota
                                    </button>
                                  )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>

                <section className="rounded-2xl border border-[#E2E8F0] bg-white p-5 shadow-sm lg:col-span-5">
                  <h3 className="mb-3 text-base font-extrabold text-[#0F172A]">
                    Audit Jejak (`AuditLog` — {auditLogs.length})
                  </h3>
                  <div className="max-h-96 overflow-y-auto">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-b border-[#E2E8F0] uppercase text-[#475569]">
                          <th className="py-2 pr-2">Aksi</th>
                          <th className="py-2 px-2">Entitas</th>
                          <th className="py-2 pl-2">Detail Perubahan</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E2E8F0]">
                        {auditLogs.map((log) => (
                          <tr key={log.id}>
                            <td className="py-2 pr-2 font-extrabold text-[#2563EB]">
                              {log.action}
                            </td>
                            <td className="py-2 px-2 font-semibold text-[#0F172A]">
                              {log.entityType}
                            </td>
                            <td className="tabular-nums py-2 pl-2 font-mono text-[11px] text-[#475569]">
                              {log.afterData ?? '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              </div>
            </div>
          )}

          {/* ==================================================================
              VIEW KHUSUS OWNER 2: KELOLA MENU & HARGA (FULL EDITABLE + FOTO/IKON)
          ================================================================== */}
          {user.role === 'owner' && activeTab === 'menu_mgmt' && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              <section className="space-y-5 rounded-2xl border border-[#E2E8F0] bg-white p-5 shadow-sm lg:col-span-5">
                <div>
                  <h2 className="text-lg font-extrabold text-[#0F172A]">
                    {editingMenuId ? '✏️ Edit Menu & Harga' : '➕ Tambah Menu Baru'}
                  </h2>
                  <p className="text-xs text-[#475569]">
                    Ubah nama, kategori, harga jual bebas, serta pilih ikon
                    kuliner atau upload foto makanan langsung dari HP/galeri.
                  </p>
                </div>

                {menuFeedback && (
                  <div
                    role="status"
                    className={`rounded-xl border p-3 text-xs font-bold ${
                      menuFeedback.type === 'success'
                        ? 'border-emerald-300 bg-emerald-50 text-[#16A34A]'
                        : 'border-red-300 bg-red-50 text-[#DC2626]'
                    }`}
                  >
                    {menuFeedback.text}
                  </div>
                )}

                <form onSubmit={handleSaveMenuForm} className="space-y-4">
                  <div>
                    <label
                      htmlFor="menu-form-name"
                      className="mb-1 block text-xs font-bold text-[#0F172A]"
                    >
                      Nama Menu Makanan / Minuman *
                    </label>
                    <input
                      id="menu-form-name"
                      type="text"
                      required
                      value={menuFormName}
                      onChange={(e) => setMenuFormName(e.target.value)}
                      placeholder="Contoh: Soto Ayam Spesial"
                      className="touch-target w-full rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 text-sm font-bold text-[#0F172A]"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label
                        htmlFor="menu-form-category"
                        className="mb-1 block text-xs font-bold text-[#0F172A]"
                      >
                        Kategori *
                      </label>
                      <select
                        id="menu-form-category"
                        value={menuFormCategoryId}
                        onChange={(e) => setMenuFormCategoryId(e.target.value)}
                        className="touch-target w-full rounded-xl border border-[#E2E8F0] bg-white px-3 py-2.5 text-xs font-bold text-[#0F172A]"
                      >
                        {categories.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label
                        htmlFor="menu-form-price"
                        className="mb-1 block text-xs font-bold text-[#0F172A]"
                      >
                        Harga Jual (Rupiah Bulat) *
                      </label>
                      <input
                        id="menu-form-price"
                        type="text"
                        inputMode="numeric"
                        enterKeyHint="done"
                        required
                        value={formatThousands(menuFormPrice)}
                        onChange={(e) =>
                          setMenuFormPrice(parseDigits(e.target.value))
                        }
                        placeholder="Contoh: 15.000"
                        className="touch-target tabular-nums w-full rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 text-sm font-extrabold text-[#16A34A]"
                      />
                    </div>
                  </div>

                  {/* Sumber Gambar / Ikon Menu */}
                  <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
                    <p className="mb-2 text-xs font-extrabold text-[#0F172A]">
                      Sumber Gambar / Ikon Menu:
                    </p>
                    <div className="mb-3 grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setMenuFormImageMode('preset')}
                        className={`touch-target rounded-lg py-2 text-xs font-extrabold ${
                          menuFormImageMode === 'preset'
                            ? 'bg-[#2563EB] text-white'
                            : 'border border-[#E2E8F0] bg-white text-[#475569]'
                        }`}
                      >
                        🎨 Pilih Ikon Kuliner Bawaan
                      </button>
                      <button
                        type="button"
                        onClick={() => setMenuFormImageMode('upload')}
                        className={`touch-target rounded-lg py-2 text-xs font-extrabold ${
                          menuFormImageMode === 'upload'
                            ? 'bg-[#2563EB] text-white'
                            : 'border border-[#E2E8F0] bg-white text-[#475569]'
                        }`}
                      >
                        📷 Upload Foto dari HP/Galeri
                      </button>
                    </div>

                    {menuFormImageMode === 'preset' ? (
                      <div>
                        <p className="mb-2 text-[11px] text-[#475569]">
                          Ketuk salah satu ikon di bawah (otomatis dibuatkan
                          kartu ilustrasi menu):
                        </p>
                        <div className="grid grid-cols-4 gap-2 sm:grid-cols-4">
                          {iconPresets.map((preset) => (
                            <button
                              key={preset.emoji}
                              type="button"
                              onClick={() =>
                                setMenuFormPresetEmoji(preset.emoji)
                              }
                              className={`touch-target flex flex-col items-center justify-center rounded-xl border p-2 text-center transition ${
                                menuFormPresetEmoji === preset.emoji
                                  ? 'border-2 border-[#2563EB] bg-blue-50 shadow-sm'
                                  : 'border-[#E2E8F0] bg-white hover:bg-slate-50'
                              }`}
                            >
                              <span className="text-2xl">{preset.emoji}</span>
                              <span className="mt-1 line-clamp-1 text-[10px] font-bold text-[#475569]">
                                {preset.label}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <input
                          type="file"
                          accept="image/*"
                          onChange={async (e) => {
                            const file = e.target.files?.[0];
                            if (!file) return;
                            try {
                              const dataUri = await compressImageFileToDataUri(
                                file,
                                480,
                                360
                              );
                              setMenuFormUploadedDataUri(dataUri);
                            } catch (err) {
                              setMenuFeedback({
                                type: 'error',
                                text: ledger.humanizeError(err),
                              });
                            }
                          }}
                          className="block w-full text-xs text-[#475569] file:mr-3 file:rounded-lg file:border-0 file:bg-[#2563EB] file:px-3 file:py-2 file:text-xs file:font-bold file:text-white"
                        />
                        {menuFormUploadedDataUri && (
                          <img
                            src={menuFormUploadedDataUri}
                            alt="Preview Foto Menu"
                            className="h-32 w-44 rounded-xl border border-[#E2E8F0] object-cover"
                          />
                        )}
                      </div>
                    )}
                  </div>

                  <div className="flex gap-2">
                    {editingMenuId && (
                      <button
                        type="button"
                        onClick={resetMenuForm}
                        className="touch-target rounded-xl border border-[#E2E8F0] bg-white px-4 py-3 text-xs font-extrabold text-[#475569]"
                      >
                        Batal Edit
                      </button>
                    )}
                    <button
                      type="submit"
                      className="touch-target flex-1 rounded-xl bg-[#16A34A] py-3 text-sm font-extrabold text-white shadow hover:bg-green-700"
                    >
                      {editingMenuId
                        ? '💾 Simpan Perubahan Menu'
                        : '➕ Tambahkan Menu'}
                    </button>
                  </div>
                </form>

                {/* Tambah Kategori Baru */}
                <form
                  onSubmit={handleCreateCategory}
                  className="border-t border-[#E2E8F0] pt-4"
                >
                  <label
                    htmlFor="new-cat-name"
                    className="mb-1.5 block text-xs font-bold text-[#0F172A]"
                  >
                    Tambah Kategori Menu Baru
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="new-cat-name"
                      type="text"
                      required
                      value={newCategoryName}
                      onChange={(e) => setNewCategoryName(e.target.value)}
                      placeholder="Contoh: Paket Hemat / Camilan"
                      className="touch-target flex-1 rounded-xl border border-[#E2E8F0] px-3 py-2 text-xs font-bold"
                    />
                    <button
                      type="submit"
                      className="touch-target rounded-xl bg-[#2563EB] px-4 py-2 text-xs font-extrabold text-white"
                    >
                      + Kategori
                    </button>
                  </div>
                </form>
              </section>

              {/* Daftar Semua Menu (Klik Edit untuk Ubah Nama/Harga/Gambar) */}
              <section className="rounded-2xl border border-[#E2E8F0] bg-white p-5 shadow-sm lg:col-span-7">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-base font-extrabold text-[#0F172A]">
                    Daftar Katalog Menu
                  </h3>
                  <span className="tabular-nums rounded-lg bg-blue-50 px-2.5 py-1 text-[11px] font-extrabold text-[#2563EB]">
                    {filteredCatalog.length} / {allMenu.length} item
                  </span>
                </div>

                {/* Pencarian & filter katalog */}
                <div className="mb-3 space-y-2">
                  <div className="relative">
                    <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-[#475569]">
                      🔍
                    </span>
                    <input
                      id="catalog-search"
                      type="text"
                      value={menuCatalogSearch}
                      onChange={(e) => setMenuCatalogSearch(e.target.value)}
                      placeholder="Cari nama menu… (mis. pecel, kopi, indomi)"
                      aria-label="Cari menu di katalog"
                      className="touch-target w-full rounded-xl border border-[#E2E8F0] bg-white py-2.5 pl-9 pr-9 text-sm font-semibold text-[#0F172A] placeholder:font-medium placeholder:text-[#94A3B8]"
                    />
                    {menuCatalogSearch && (
                      <button
                        type="button"
                        onClick={() => setMenuCatalogSearch('')}
                        aria-label="Bersihkan pencarian katalog"
                        className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full bg-[#F1F5F9] text-xs font-bold text-[#475569]"
                      >
                        ✕
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <select
                      aria-label="Filter kategori katalog"
                      value={menuCatalogCategory}
                      onChange={(e) => setMenuCatalogCategory(e.target.value)}
                      className="touch-target rounded-lg border border-[#E2E8F0] bg-white px-2 py-1.5 text-[11px] font-bold text-[#0F172A]"
                    >
                      <option value="ALL">Semua Kategori</option>
                      {categories.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                    <div className="flex gap-1 rounded-lg bg-[#F1F5F9] p-0.5">
                      {(
                        [
                          ['ALL', 'Semua'],
                          ['active', 'Aktif'],
                          ['inactive', 'Nonaktif'],
                        ] as const
                      ).map(([value, label]) => (
                        <button
                          key={value}
                          type="button"
                          onClick={() => setMenuCatalogStatus(value)}
                          className={`touch-target rounded-md px-2.5 py-1 text-[11px] font-extrabold ${
                            menuCatalogStatus === value
                              ? 'bg-[#2563EB] text-white'
                              : 'text-[#475569]'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {filteredCatalog.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-[#E2E8F0] p-6 text-center text-xs font-semibold text-[#475569]">
                    Tidak ada menu yang cocok dengan pencarian/filter.
                  </p>
                ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {filteredCatalog.map((item) => (
                    <div
                      key={item.id}
                      className={`flex items-center gap-3 rounded-2xl border p-3 ${
                        editingMenuId === item.id
                          ? 'border-2 border-[#2563EB] bg-blue-50/40'
                          : 'border-[#E2E8F0] bg-[#F8FAFC]'
                      }`}
                    >
                      <div className="h-16 w-20 shrink-0 overflow-hidden rounded-xl border border-[#E2E8F0] bg-amber-50">
                        {item.imageUrl ? (
                          <img
                            src={item.imageUrl}
                            alt={item.name}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-2xl">
                            🍲
                          </div>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-extrabold text-[#0F172A]">
                          {item.name}
                        </p>
                        <p className="text-[11px] font-semibold text-[#475569]">
                          {item.categoryName}
                        </p>
                        <p className="tabular-nums mt-0.5 text-sm font-extrabold text-[#16A34A]">
                          {formatRupiah(item.salePrice)}
                        </p>
                      </div>
                      <div className="flex flex-col gap-1.5">
                        <button
                          type="button"
                          onClick={() => startEditMenuItem(item)}
                          className="touch-target rounded-xl bg-[#2563EB] px-3 py-1.5 text-xs font-extrabold text-white shadow-sm"
                        >
                          ✏️ Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => handleToggleMenuActive(item)}
                          className={`touch-target rounded-xl px-3 py-1.5 text-xs font-bold ${
                            item.isActive
                              ? 'bg-emerald-100 text-[#16A34A]'
                              : 'bg-slate-200 text-[#475569]'
                          }`}
                        >
                          {item.isActive ? 'Aktif' : 'Nonaktif'}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
                )}
              </section>

              {/* ==============================================================
                  KELOLA BAHAN BAKU & MAPPING RESEP PER BAHAN
              ============================================================== */}
              <section className="space-y-5 rounded-2xl border border-[#E2E8F0] bg-white p-5 shadow-sm lg:col-span-5">
                <div>
                  <h2 className="text-lg font-extrabold text-[#0F172A]">
                    🧂 Kelola Bahan Baku
                  </h2>
                  <p className="text-xs text-[#475569]">
                    Daftarkan bahan mentah (mis. ayam, beras, teh) beserta
                    satuannya, lalu pilih bahan untuk dipetakan ke menu.
                  </p>
                </div>

                {ingredientFeedback && (
                  <div
                    role="status"
                    className={`rounded-xl border p-3 text-xs font-bold ${
                      ingredientFeedback.type === 'success'
                        ? 'border-emerald-300 bg-emerald-50 text-[#16A34A]'
                        : 'border-red-300 bg-red-50 text-[#DC2626]'
                    }`}
                  >
                    {ingredientFeedback.text}
                  </div>
                )}

                <form onSubmit={handleSaveIngredient} className="space-y-4">
                  <div>
                    <label
                      htmlFor="ingredient-form-name"
                      className="mb-1 block text-xs font-bold text-[#0F172A]"
                    >
                      Nama Bahan Baku *
                    </label>
                    <input
                      id="ingredient-form-name"
                      type="text"
                      required
                      value={ingredientForm.name}
                      onChange={(e) =>
                        setIngredientForm((prev) => ({
                          ...prev,
                          name: e.target.value,
                        }))
                      }
                      placeholder="Contoh: Ayam Potong"
                      className="touch-target w-full rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 text-sm font-bold text-[#0F172A]"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="ingredient-form-unit"
                      className="mb-1 block text-xs font-bold text-[#0F172A]"
                    >
                      Satuan *
                    </label>
                    <select
                      id="ingredient-form-unit"
                      value={ingredientForm.unit}
                      onChange={(e) =>
                        setIngredientForm((prev) => ({
                          ...prev,
                          unit: e.target.value as ledger.IngredientRecord['unit'],
                        }))
                      }
                      className="touch-target w-full rounded-xl border border-[#E2E8F0] bg-white px-3 py-2.5 text-xs font-bold text-[#0F172A]"
                    >
                      {(
                        ['potong', 'gram', 'ml', 'pcs', 'bungkus'] as const
                      ).map((u) => (
                        <option key={u} value={u}>
                          {u}
                        </option>
                      ))}
                    </select>
                  </div>

                  <button
                    type="submit"
                    disabled={isLoading}
                    className="touch-target w-full rounded-xl bg-[#16A34A] py-3 text-sm font-extrabold text-white shadow hover:bg-green-700 disabled:opacity-60"
                  >
                    ➕ Simpan Bahan
                  </button>
                </form>

                <div className="border-t border-[#E2E8F0] pt-4">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <p className="text-xs font-extrabold text-[#0F172A]">
                      Daftar Bahan Aktif
                    </p>
                    <span className="tabular-nums rounded-lg bg-blue-50 px-2 py-0.5 text-[11px] font-extrabold text-[#2563EB]">
                      {activeIngredients.length} bahan
                    </span>
                  </div>
                  {activeIngredients.length === 0 ? (
                    <p className="rounded-xl border border-dashed border-[#E2E8F0] p-4 text-center text-xs font-semibold text-[#475569]">
                      Belum ada bahan baku. Tambahkan bahan pertama lewat form
                      di atas.
                    </p>
                  ) : (
                    <ul className="space-y-2">
                      {activeIngredients.map((ing) => (
                        <li
                          key={ing.id}
                          className={`flex items-center gap-2 rounded-xl border p-2.5 ${
                            mappingIngredientId === ing.id
                              ? 'border-2 border-[#2563EB] bg-blue-50/40'
                              : 'border-[#E2E8F0] bg-[#F8FAFC]'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-extrabold text-[#0F172A]">
                              {ing.name}
                            </p>
                            <p className="text-[11px] font-semibold text-[#475569]">
                              Satuan: {ing.unit}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => selectIngredientForMapping(ing)}
                            className={`touch-target shrink-0 rounded-xl px-3 py-1.5 text-xs font-extrabold shadow-sm ${
                              mappingIngredientId === ing.id
                                ? 'border border-[#2563EB] bg-white text-[#2563EB]'
                                : 'bg-[#2563EB] text-white'
                            }`}
                          >
                            {mappingIngredientId === ing.id
                              ? '✔ Dipilih'
                              : 'Pilih untuk mapping'}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </section>

              <section className="space-y-4 rounded-2xl border border-[#E2E8F0] bg-white p-5 shadow-sm lg:col-span-7">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h3 className="text-base font-extrabold text-[#0F172A]">
                      🔗 Mapping Resep per Bahan
                    </h3>
                    <p className="text-xs text-[#475569]">
                      Centang menu yang memakai bahan ini lalu isi jumlah per
                      porsi (bilangan bulat). Menu yang namanya mengandung nama
                      bahan otomatis dicentang sebagai saran.
                    </p>
                  </div>
                  <span className="tabular-nums rounded-lg bg-emerald-50 px-2.5 py-1 text-[11px] font-extrabold text-[#16A34A]">
                    {mappedMenuCount}/{activeMenu.length} menu terpetakan
                  </span>
                </div>

                {mappingIngredient ? (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                      <p className="text-xs font-extrabold text-[#0F172A]">
                        Bahan terpilih:{' '}
                        <span className="text-[#2563EB]">
                          {mappingIngredient.name}
                        </span>{' '}
                        (satuan: {mappingIngredient.unit})
                      </p>
                      <button
                        type="button"
                        onClick={() => setMappingIngredientId(null)}
                        className="touch-target rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] font-bold text-[#475569]"
                      >
                        ✕ Tutup
                      </button>
                    </div>

                    {activeMenu.length === 0 ? (
                      <p className="rounded-xl border border-dashed border-[#E2E8F0] p-6 text-center text-xs font-semibold text-[#475569]">
                        Belum ada menu aktif. Tambahkan menu terlebih dahulu di
                        panel atas.
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {activeMenu.map((m) => {
                          const checked = Boolean(mappingChecked[m.id]);
                          return (
                            <div
                              key={m.id}
                              className={`flex items-center gap-3 rounded-xl border p-2.5 ${
                                checked
                                  ? 'border-[#93C5FD] bg-blue-50/40'
                                  : 'border-[#E2E8F0] bg-[#F8FAFC]'
                              }`}
                            >
                              <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={(e) =>
                                    setMappingChecked((prev) => ({
                                      ...prev,
                                      [m.id]: e.target.checked,
                                    }))
                                  }
                                  className="h-5 w-5 shrink-0 accent-[#2563EB]"
                                />
                                <span className="min-w-0 truncate text-sm font-bold text-[#0F172A]">
                                  {m.name}
                                </span>
                              </label>
                              <div className="flex shrink-0 items-center gap-1.5">
                                <label
                                  htmlFor={`map-qty-${m.id}`}
                                  className="text-[11px] font-bold text-[#475569]"
                                >
                                  Jumlah
                                </label>
                                <input
                                  id={`map-qty-${m.id}`}
                                  type="text"
                                  inputMode="numeric"
                                  enterKeyHint="done"
                                  disabled={!checked}
                                  value={formatThousands(mappingDraft[m.id] ?? '1')}
                                  onChange={(e) =>
                                    setMappingDraft((prev) => ({
                                      ...prev,
                                      [m.id]: parseDigits(e.target.value),
                                    }))
                                  }
                                  className="touch-target tabular-nums w-16 rounded-xl border border-[#E2E8F0] px-2 py-1.5 text-center text-sm font-extrabold text-[#0F172A] disabled:bg-[#F1F5F9] disabled:text-[#94A3B8]"
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={handleSaveMapping}
                      disabled={isLoading || activeMenu.length === 0}
                      className="touch-target w-full rounded-xl bg-[#16A34A] py-3 text-sm font-extrabold text-white shadow hover:bg-green-700 disabled:opacity-60"
                    >
                      💾 Simpan Mapping Bahan
                    </button>
                  </>
                ) : (
                  <p className="rounded-xl border border-dashed border-[#E2E8F0] p-6 text-center text-xs font-semibold text-[#475569]">
                    Pilih salah satu bahan di panel "Kelola Bahan Baku" untuk
                    mulai memetakan resep ke menu.
                  </p>
                )}
              </section>
            </div>
          )}

          {/* ==================================================================
              VIEW KHUSUS OWNER 3: UPLOAD QRIS STANDAR TOKO & ROLE USER MANAGEMENT
          ================================================================== */}
          {user.role === 'owner' && activeTab === 'settings_users' && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              {settingsFeedback && (
                <div
                  role="status"
                  className={`rounded-xl border p-3.5 text-xs font-bold lg:col-span-12 ${
                    settingsFeedback.type === 'success'
                      ? 'border-emerald-300 bg-emerald-50 text-[#16A34A]'
                      : 'border-red-300 bg-red-50 text-[#DC2626]'
                  }`}
                >
                  {settingsFeedback.text}
                </div>
              )}

              {/* Left Column: Menetapkan QRIS Standar Toko (Upload Sendiri) */}
              <section className="space-y-4 rounded-2xl border border-[#E2E8F0] bg-white p-5 shadow-sm lg:col-span-5">
                <div>
                  <h2 className="text-lg font-extrabold text-[#0F172A]">
                    📱 Tetapkan QRIS Standar Toko
                  </h2>
                  <p className="text-xs text-[#475569]">
                    Upload gambar kode QRIS resmi Warung Mak Enot agar otomatis
                    muncul di layar kasir saat pelanggan memilih bayar via QRIS.
                  </p>
                </div>

                <form onSubmit={handleSaveStoreQris} className="space-y-4">
                  <div>
                    <label
                      htmlFor="store-address"
                      className="mb-1 block text-xs font-bold text-[#0F172A]"
                    >
                      Alamat Toko (tampil di struk)
                    </label>
                    <input
                      id="store-address"
                      type="text"
                      value={storeAddressInput}
                      onChange={(e) => setStoreAddressInput(e.target.value)}
                      placeholder="Contoh: Jl. Lintas Jambi - Palembang, Desa Pondok Meja"
                      className="touch-target w-full rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 text-sm font-medium text-[#0F172A]"
                    />
                    <p className="mt-1 text-[11px] text-[#475569]">
                      Dicetak di bagian atas struk thermal, di bawah nama toko.
                    </p>
                  </div>

                  <div>
                    <label
                      htmlFor="qris-merchant-name"
                      className="mb-1 block text-xs font-bold text-[#0F172A]"
                    >
                      Nama Merchant QRIS *
                    </label>
                    <input
                      id="qris-merchant-name"
                      type="text"
                      required
                      value={qrisMerchantInput}
                      onChange={(e) => setQrisMerchantInput(e.target.value)}
                      placeholder="Contoh: WARUNG MAK ENOT"
                      className="touch-target w-full rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 text-sm font-bold text-[#0F172A]"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="qris-nmid"
                      className="mb-1 block text-xs font-bold text-[#0F172A]"
                    >
                      NMID QRIS (Opsional)
                    </label>
                    <input
                      id="qris-nmid"
                      type="text"
                      value={qrisNmidInput}
                      onChange={(e) => setQrisNmidInput(e.target.value)}
                      placeholder="Contoh: ID102003004005"
                      className="touch-target tabular-nums w-full rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 text-sm font-medium text-[#0F172A]"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="qris-file-upload"
                      className="mb-1 block text-xs font-bold text-[#0F172A]"
                    >
                      Upload Gambar Kode QRIS Toko (JPG / PNG / WebP) *
                    </label>
                    <input
                      id="qris-file-upload"
                      type="file"
                      accept="image/*"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        try {
                          const dataUri = await compressImageFileToDataUri(
                            file,
                            800,
                            800
                          );
                          setQrisPreviewDataUri(dataUri);
                        } catch (err) {
                          setSettingsFeedback({
                            type: 'error',
                            text: ledger.humanizeError(err),
                          });
                        }
                      }}
                      className="block w-full text-xs text-[#475569] file:mr-3 file:rounded-xl file:border-0 file:bg-[#2563EB] file:px-4 file:py-2.5 file:text-xs file:font-extrabold file:text-white"
                    />
                  </div>

                  {qrisPreviewDataUri ? (
                    <div className="rounded-2xl border border-amber-200 bg-amber-50/50 p-4 text-center">
                      <p className="mb-2 text-xs font-extrabold text-[#D97706]">
                        Preview QRIS Standar Toko:
                      </p>
                      <img
                        src={qrisPreviewDataUri}
                        alt="Preview QRIS Warung Mak Enot"
                        className="mx-auto max-h-60 rounded-xl border border-[#E2E8F0] bg-white p-2 shadow"
                      />
                    </div>
                  ) : (
                    <div className="rounded-xl border border-dashed border-[#E2E8F0] bg-[#F8FAFC] p-4 text-center text-xs text-[#475569]">
                      Belum ada gambar QRIS yang di-upload. Pilih file gambar
                      QRIS milik toko di atas.
                    </div>
                  )}

                  <button
                    type="submit"
                    className="touch-target w-full rounded-xl bg-[#16A34A] py-3 text-sm font-extrabold text-white shadow hover:bg-green-700"
                  >
                    💾 Simpan QRIS Standar Toko
                  </button>
                </form>
              </section>

              {/* Right Column: Role & User Management (Kelola Kasir & Owner) */}
              <section className="space-y-5 rounded-2xl border border-[#E2E8F0] bg-white p-5 shadow-sm lg:col-span-7">
                <div>
                  <h2 className="text-lg font-extrabold text-[#0F172A]">
                    👥 Manajemen Pengguna & Role (Kasir / Owner)
                  </h2>
                  <p className="text-xs text-[#475569]">
                    Tambah petugas kasir baru, atur PIN 4–6 angka untuk akses
                    layar kasir, atau nonaktifkan akun petugas.
                  </p>
                </div>

                <form
                  onSubmit={handleSaveUserForm}
                  className="space-y-3 rounded-2xl border border-[#E2E8F0] bg-[#F8FAFC] p-4"
                >
                  <p className="text-xs font-extrabold text-[#0F172A]">
                    {editingUserId
                      ? '✏️ Edit Pengguna / Ganti PIN'
                      : '➕ Tambah Pengguna Baru'}
                  </p>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label
                        htmlFor="user-form-name"
                        className="mb-1 block text-xs font-bold text-[#0F172A]"
                      >
                        Nama Lengkap *
                      </label>
                      <input
                        id="user-form-name"
                        type="text"
                        required
                        value={userFormName}
                        onChange={(e) => setUserFormName(e.target.value)}
                        placeholder="Contoh: Mbak Rina (Kasir Pagi)"
                        className="touch-target w-full rounded-xl border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-bold"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="user-form-role"
                        className="mb-1 block text-xs font-bold text-[#0F172A]"
                      >
                        Role Akses *
                      </label>
                      <select
                        id="user-form-role"
                        value={userFormRole}
                        onChange={(e) =>
                          setUserFormRole(
                            e.target.value as 'cashier' | 'owner'
                          )
                        }
                        className="touch-target w-full rounded-xl border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-bold"
                      >
                        <option value="cashier">
                          Kasir (Hanya POS, Transaksi Hari Ini, Kas, & Tutup Buku)
                        </option>
                        <option value="owner">
                          Owner (Akses Penuh Dashboard, Menu, & Audit)
                        </option>
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div>
                      <label
                        htmlFor="user-form-pin"
                        className="mb-1 block text-xs font-bold text-[#0F172A]"
                      >
                        PIN Numpad (4–6 Angka){' '}
                        {editingUserId ? '(Isi jika ganti)' : '*'}
                      </label>
                      <input
                        id="user-form-pin"
                        type="password"
                        inputMode="numeric"
                        enterKeyHint="done"
                        maxLength={6}
                        required={!editingUserId}
                        value={userFormPin}
                        onChange={(e) =>
                          setUserFormPin(e.target.value.replace(/\D/g, ''))
                        }
                        placeholder="4-6 angka"
                        className="touch-target tabular-nums w-full rounded-xl border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-extrabold"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="user-form-email"
                        className="mb-1 block text-xs font-bold text-[#0F172A]"
                      >
                        Email (Opsional)
                      </label>
                      <input
                        id="user-form-email"
                        type="email"
                        value={userFormEmail}
                        onChange={(e) => setUserFormEmail(e.target.value)}
                        placeholder="Opsional untuk kasir"
                        className="touch-target w-full rounded-xl border border-[#E2E8F0] bg-white px-3 py-2 text-xs"
                      />
                    </div>
                  </div>

                  <div className="flex gap-2">
                    {editingUserId && (
                      <button
                        type="button"
                        onClick={resetUserForm}
                        className="touch-target rounded-xl border border-[#E2E8F0] bg-white px-4 py-2 text-xs font-bold text-[#475569]"
                      >
                        Batal
                      </button>
                    )}
                    <button
                      type="submit"
                      className="touch-target flex-1 rounded-xl bg-[#2563EB] py-2.5 text-xs font-extrabold text-white shadow"
                    >
                      {editingUserId
                        ? '💾 Simpan Perubahan Pengguna'
                        : '➕ Tambah Pengguna'}
                    </button>
                  </div>
                </form>

                {/* Daftar User Terdaftar */}
                <div className="space-y-2.5">
                  {usersList.map((u) => (
                    <div
                      key={u.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E2E8F0] p-3"
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-extrabold text-[#0F172A]">
                            {u.name}
                          </span>
                          <span
                            className={`rounded-md px-2 py-0.5 text-[11px] font-extrabold uppercase ${
                              u.role === 'owner'
                                ? 'bg-amber-100 text-[#EA580C]'
                                : 'bg-blue-100 text-[#2563EB]'
                            }`}
                          >
                            {u.role}
                          </span>
                          <span
                            className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${
                              u.hasPin
                                ? 'bg-emerald-50 text-[#16A34A]'
                                : 'bg-slate-100 text-[#475569]'
                            }`}
                          >
                            {u.hasPin ? 'PIN Aktif' : 'Tanpa PIN'}
                          </span>
                        </div>
                        {u.email && (
                          <p className="text-xs text-[#475569]">{u.email}</p>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => startEditUser(u)}
                          className="touch-target rounded-xl border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-bold text-[#2563EB]"
                        >
                          ✏️ Edit / Ganti PIN
                        </button>
                        {u.id !== user.userId && (
                          <button
                            type="button"
                            onClick={() => handleToggleUserActive(u)}
                            className={`touch-target rounded-xl px-3 py-1.5 text-xs font-bold ${
                              u.isActive
                                ? 'bg-emerald-100 text-[#16A34A]'
                                : 'bg-red-100 text-[#DC2626]'
                            }`}
                          >
                            {u.isActive ? 'Aktif' : 'Nonaktif'}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            </div>
          )}
        </main>

        {/* ====================================================================
            NATIVE <dialog> MODAL 1: KONFIRMASI TUTUP BUKU
        ==================================================================== */}
        <dialog
          ref={closeBookDialogRef}
          {...({ closedby: 'any' } as React.DialogHTMLAttributes<HTMLDialogElement>)}
          aria-labelledby="dialog-close-book-title"
          className="w-full max-w-md rounded-2xl border border-[#E2E8F0] bg-white p-6 text-[#0F172A] shadow-2xl"
        >
          <h3
            id="dialog-close-book-title"
            className="text-lg font-extrabold text-[#0F172A]"
          >
            Ajukan Tutup Shift
          </h3>
          <p className="mt-1 text-xs text-[#475569]">
            Transaksi langsung terkunci. Buku final setelah Owner mengonfirmasi
            pengajuan ini (bisa dari perangkat Owner).
          </p>

          {currentBook && (
            <div className="tabular-nums my-4 space-y-1.5 rounded-xl bg-[#F8FAFC] p-3.5 text-xs">
              <div className="flex justify-between">
                <span>Uang Fisik Tunai di Laci:</span>
                <strong>
                  {hasActualCashInput
                    ? formatRupiah(parsedActualCash)
                    : 'BELUM DIISI'}
                </strong>
              </div>
              <div className="flex justify-between">
                <span>Selisih Tunai:</span>
                <strong
                  className={
                    liveCashDiff === 0
                      ? 'text-[#16A34A]'
                      : liveCashDiff < 0
                        ? 'text-[#DC2626]'
                        : 'text-[#D97706]'
                  }
                >
                  {formatRupiah(liveCashDiff)}
                </strong>
              </div>
              <div className="flex justify-between">
                <span>Mutasi QRIS Bersih Hari Ini:</span>
                <strong>
                  {hasActualQrisInput
                    ? formatRupiah(parsedActualQris)
                    : 'BELUM DIISI'}
                </strong>
              </div>
              <div className="flex justify-between">
                <span>Selisih QRIS:</span>
                <strong
                  className={
                    liveQrisDiff === 0
                      ? 'text-[#16A34A]'
                      : liveQrisDiff < 0
                        ? 'text-[#DC2626]'
                        : 'text-[#D97706]'
                  }
                >
                  {formatRupiah(liveQrisDiff)}
                </strong>
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => closeBookDialogRef.current?.close()}
              className="touch-target rounded-xl border border-[#E2E8F0] px-4 py-2 text-xs font-bold text-[#475569]"
            >
              Batal
            </button>
            <button
              type="button"
              onClick={handleConfirmCloseBook}
              className="touch-target rounded-xl bg-[#16A34A] px-4 py-2 text-xs font-extrabold text-white"
            >
              📤 Ajukan Tutup ke Owner
            </button>
          </div>
        </dialog>

        {/* ====================================================================
            NATIVE <dialog> MODAL 2: PEMBATALAN TRANSAKSI (OWNER ONLY)
        ==================================================================== */}
        <dialog
          ref={cancelTxDialogRef}
          {...({ closedby: 'any' } as React.DialogHTMLAttributes<HTMLDialogElement>)}
          aria-labelledby="dialog-cancel-tx-title"
          className="w-full max-w-md rounded-2xl border border-[#E2E8F0] bg-white p-6 text-[#0F172A] shadow-2xl"
        >
          <form onSubmit={handleConfirmCancelTransaction} className="space-y-4">
            <h3
              id="dialog-cancel-tx-title"
              className="text-lg font-extrabold text-[#DC2626]"
            >
              Pembatalan Transaksi ({cancelTargetTx?.invoiceNumber})
            </h3>
            <p className="text-xs text-[#475569]">
              Transaksi yang dibatalkan tidak dihitung ke pendapatan bersih dan
              wajib mencantumkan alasan di AuditLog.
            </p>
            <div>
              <label
                htmlFor="cancel-tx-reason"
                className="mb-1 block text-xs font-bold text-[#0F172A]"
              >
                Alasan Pembatalan *
              </label>
              <input
                id="cancel-tx-reason"
                type="text"
                required
                value={cancelReasonInput}
                onChange={(e) => setCancelReasonInput(e.target.value)}
                placeholder="Contoh: Salah input item pesanan pelanggan"
                aria-errormessage="cancel-tx-reason-err"
                className="touch-target w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
              />
              <div id="cancel-tx-reason-err" className="field-error-msg">
                <span aria-hidden="true">⚠️</span> Alasan pembatalan wajib
                diisi.
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => cancelTxDialogRef.current?.close()}
                className="touch-target rounded-xl border border-[#E2E8F0] px-4 py-2 text-xs font-bold text-[#475569]"
              >
                Tutup
              </button>
              <button
                type="submit"
                className="touch-target rounded-xl bg-[#DC2626] px-4 py-2 text-xs font-extrabold text-white"
              >
                Konfirmasi Batalkan Transaksi
              </button>
            </div>
          </form>
        </dialog>

        {/* ====================================================================
            NATIVE <dialog> MODAL 3: TAMPILAN QRIS LAYAR PENUH UNTUK PELANGGAN
        ==================================================================== */}
        <dialog
          ref={qrisCustomerDialogRef}
          {...({ closedby: 'any' } as React.DialogHTMLAttributes<HTMLDialogElement>)}
          aria-labelledby="dialog-qris-title"
          className="w-full max-w-sm rounded-2xl border border-[#E2E8F0] bg-white p-5 text-center text-[#0F172A] shadow-2xl"
        >
          <h3 id="dialog-qris-title" className="text-lg font-extrabold text-[#0F172A]">
            {storeSettings.qrisMerchantName || storeSettings.storeName}
          </h3>
          {storeSettings.qrisNmid && (
            <p className="tabular-nums text-xs text-[#475569]">
              NMID: {storeSettings.qrisNmid}
            </p>
          )}
          <div className="my-3 rounded-xl bg-amber-50 p-3">
            <p className="text-xs font-bold text-[#475569]">Total Pembayaran QRIS</p>
            <p className="tabular-nums text-2xl font-extrabold text-[#16A34A]">
              {formatRupiah(cartTotal)}
            </p>
          </div>
          {storeSettings.qrisImageUrl && (
            <img
              src={storeSettings.qrisImageUrl}
              alt="QRIS Standar Warung Mak Enot"
              className="mx-auto max-h-72 w-auto rounded-xl border border-[#E2E8F0] bg-white p-2"
            />
          )}
          <div className="mt-4 grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => qrisCustomerDialogRef.current?.close()}
              className="touch-target rounded-xl border border-[#E2E8F0] py-2.5 text-xs font-bold text-[#475569]"
            >
              Tutup
            </button>
            <button
              type="button"
              disabled={cart.length === 0 || isLoading}
              onClick={handleCheckout}
              className="touch-target rounded-xl bg-[#16A34A] py-2.5 text-xs font-extrabold text-white"
            >
              ✅ Sudah Dibayar (Selesai)
            </button>
          </div>
        </dialog>

        {/* ====================================================================
            NATIVE <dialog> MODAL 4: STRUK / DETAIL TRANSAKSI
        ==================================================================== */}
        <dialog
          id="receipt-dialog"
          ref={receiptDialogRef}
          {...({ closedby: 'any' } as React.DialogHTMLAttributes<HTMLDialogElement>)}
          aria-labelledby="dialog-receipt-title"
          className="w-full max-w-sm rounded-2xl border border-[#E2E8F0] bg-white p-5 text-[#0F172A] shadow-2xl"
        >
          {receiptTx && (
            <div>
              <div id="receipt-print-root" className="thermal-receipt">
                <div className="tr-center">
                  <div className="tr-store">{storeSettings.storeName}</div>
                  <div className="tr-address">
                    {wrapAddress(storeSettings.storeAddress || STORE_ADDRESS, 32).map(
                      (line) => (
                        <div key={line}>{line}</div>
                      )
                    )}
                  </div>
                  {storeSettings.qrisNmid && (
                    <div className="tr-muted">NMID: {storeSettings.qrisNmid}</div>
                  )}
                  <div className="tr-dash" />
                  <div className="tr-line">
                    <span>{receiptTx.invoiceNumber}</span>
                  </div>
                  <div className="tr-muted">
                    {new Date(receiptTx.createdAt).toLocaleString('id-ID', {
                      dateStyle: 'short',
                      timeStyle: 'short',
                    })}
                  </div>
                  <div className="tr-muted">
                    Kasir: {receiptTx.createdByName || '-'}
                  </div>
                  <div className="tr-dash" />
                </div>

                {receiptTx.items.map((it) => (
                  <div key={it.id} className="tr-item">
                    <div className="tr-item-name">{it.itemNameSnapshot}</div>
                    <div className="tr-item-row">
                      <span>
                        {it.quantity} x {formatRupiah(it.unitPriceSnapshot)}
                      </span>
                      <span>{formatRupiah(it.lineTotal)}</span>
                    </div>
                  </div>
                ))}

                <div className="tr-dash" />

                <div className="tr-line tr-total">
                  <span>TOTAL</span>
                  <span>{formatRupiah(receiptTx.totalAmount)}</span>
                </div>
                <div className="tr-line">
                  <span>Bayar ({receiptTx.paymentMethod.toUpperCase()})</span>
                  <span>{formatRupiah(receiptTx.paidAmount)}</span>
                </div>
                <div className="tr-line">
                  <span>Kembalian</span>
                  <span>{formatRupiah(receiptTx.changeAmount)}</span>
                </div>

                <div className="tr-dash" />

                {receiptTx.status === 'cancelled' && (
                  <div className="tr-center tr-cancel">
                    <div>*** TRANSAKSI DIBATALKAN ***</div>
                    {receiptTx.cancelReason && (
                      <div className="tr-muted">{receiptTx.cancelReason}</div>
                    )}
                    <div className="tr-dash" />
                  </div>
                )}

                <div className="tr-center tr-muted">
                  <div>Terima kasih atas kunjungan Anda</div>
                  <div>== Selamat menikmati ==</div>
                </div>
              </div>

              <div className="no-print mt-4 space-y-2">
                {btNotice && (
                  <div
                    role="status"
                    className={`rounded-xl border p-2 text-center text-[11px] font-bold ${
                      btNotice.startsWith('✅')
                        ? 'border-emerald-300 bg-emerald-50 text-[#16A34A]'
                        : 'border-red-300 bg-red-50 text-[#DC2626]'
                    }`}
                  >
                    {btNotice}
                  </div>
                )}
                {isBluetoothPrintingSupported() ? (
                  <button
                    type="button"
                    onClick={handleBluetoothPrint}
                    disabled={btPrinting}
                    className="touch-target w-full rounded-xl bg-[#16A34A] py-3 text-xs font-extrabold text-white disabled:opacity-50"
                  >
                    {btPrinting
                      ? '⏳ Mengirim ke printer…'
                      : '🖨️ Cetak ke Printer Bluetooth (RPP02N)'}
                  </button>
                ) : (
                  <p className="rounded-xl border border-amber-300 bg-amber-50 p-2 text-center text-[11px] font-semibold text-[#D97706]">
                    Printer Bluetooth butuh Chrome/Edge. Gunakan tombol Cetak
                    Browser di bawah.
                  </p>
                )}
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => receiptDialogRef.current?.close()}
                    className="touch-target rounded-xl border border-[#E2E8F0] py-2.5 text-xs font-bold text-[#475569]"
                  >
                    Tutup
                  </button>
                  <button
                    type="button"
                    onClick={handlePrintReceipt}
                    className="touch-target rounded-xl bg-[#2563EB] py-2.5 text-xs font-extrabold text-white"
                  >
                    🌐 Cetak via Browser
                  </button>
                </div>
              </div>
            </div>
          )}
        </dialog>

        {/* Laporan transaksi lengkap untuk dicetak (tersembunyi di layar) */}
        <div ref={reportAreaRef} style={{ display: 'none' }} aria-hidden="true">
          <h1 style={{ textAlign: 'center', fontSize: 18, fontWeight: 800, margin: 0 }}>
            {storeSettings.storeName}
          </h1>
          <p style={{ textAlign: 'center', fontSize: 11, color: '#475569', margin: '2px 0 0' }}>
            {storeSettings.storeAddress || STORE_ADDRESS}
          </p>
          <h2 style={{ textAlign: 'center', fontSize: 14, margin: '10px 0 2px' }}>
            LAPORAN TRANSAKSI LENGKAP
          </h2>
          <p style={{ textAlign: 'center', fontSize: 11, margin: 0 }}>
            Periode: {periodLabel} • Dicetak: {reportGeneratedAt} • Oleh: {user.name}
          </p>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 10, marginTop: 10 }}>
            <thead>
              <tr>
                <th style={{ border: '1px solid #000', padding: 4, textAlign: 'left' }}>No. Nota</th>
                <th style={{ border: '1px solid #000', padding: 4, textAlign: 'left' }}>Waktu</th>
                <th style={{ border: '1px solid #000', padding: 4, textAlign: 'left' }}>Kasir</th>
                <th style={{ border: '1px solid #000', padding: 4, textAlign: 'left' }}>Item</th>
                <th style={{ border: '1px solid #000', padding: 4, textAlign: 'left' }}>Bayar</th>
                <th style={{ border: '1px solid #000', padding: 4, textAlign: 'right' }}>Total</th>
                <th style={{ border: '1px solid #000', padding: 4, textAlign: 'left' }}>Status</th>
              </tr>
            </thead>
            <tbody>
              {filteredTransactions.map((tx) => (
                <tr key={tx.id}>
                  <td style={{ border: '1px solid #000', padding: 4 }}>{tx.invoiceNumber}</td>
                  <td style={{ border: '1px solid #000', padding: 4 }}>{formatTimeShort(tx.createdAt)}</td>
                  <td style={{ border: '1px solid #000', padding: 4 }}>{tx.createdByName || '-'}</td>
                  <td style={{ border: '1px solid #000', padding: 4 }}>
                    {tx.items.map((it) => `${it.itemNameSnapshot} x${it.quantity}`).join(', ')}
                  </td>
                  <td style={{ border: '1px solid #000', padding: 4 }}>{tx.paymentMethod.toUpperCase()}</td>
                  <td style={{ border: '1px solid #000', padding: 4, textAlign: 'right' }}>
                    {formatRupiah(tx.totalAmount)}
                  </td>
                  <td style={{ border: '1px solid #000', padding: 4 }}>
                    {tx.status === 'cancelled' ? `DIBATALKAN (${tx.cancelReason || '-'})` : 'LUNAS'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ marginTop: 12, fontSize: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', maxWidth: 320, marginLeft: 'auto' }}>
              <strong>Lunas (Tunai):</strong>
              <span>{formatRupiah(reportTotalCash)}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', maxWidth: 320, marginLeft: 'auto' }}>
              <strong>Lunas (QRIS):</strong>
              <span>{formatRupiah(reportTotalQris)}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', maxWidth: 320, marginLeft: 'auto', borderTop: '2px solid #000', paddingTop: 4 }}>
              <strong>TOTAL PENJUALAN:</strong>
              <span>{formatRupiah(reportTotalPaid)}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', maxWidth: 320, marginLeft: 'auto', color: '#DC2626' }}>
              <strong>Nota Dibatalkan:</strong>
              <span>{cancelledReportTx.length} nota</span>
            </div>
          </div>
          <p style={{ textAlign: 'center', fontSize: 10, marginTop: 20, color: '#475569' }}>
            Dokumen ini dihasilkan otomatis oleh sistem Warung Mak Enot.
          </p>
        </div>
      </div>
    </IdleTimeoutProvider>
  );
}
