// Tipe untuk scripts/seed-resep-firestore.mjs. tsconfig memakai allowJs: false,
// jadi file .mjs tidak ikut di-type-check; deklarasi ini menjaga tes TypeScript
// tetap jujur (tanpa `any`).

import type { Plan, PlanRecipeItem } from './recipe-plan.mjs';

export type PlainFirestoreValue =
  | null
  | boolean
  | number
  | string
  | PlainFirestoreValue[]
  | { [key: string]: PlainFirestoreValue };

/** Satu typed value Firestore REST, mis. `{ stringValue: 'Ayam' }`. */
export interface FirestoreTypedValue {
  [typedKey: string]: unknown;
}

export interface FirestoreStateIngredient {
  id: string;
  name: string;
  unit: string;
  /** Field tidak ada di dokumen = aktif (perilaku app). */
  isActive: boolean;
  sortOrder: number;
}

export interface FirestoreStateMenu {
  id: string;
  name: string;
  isActive: boolean;
  salePrice: number;
  recipe?: PlanRecipeItem[];
}

export interface FirestoreState {
  existingIngredients: FirestoreStateIngredient[];
  menus: FirestoreStateMenu[];
  /** menu id → jumlah dokumen transaction_items (satu dokumen = satu baris terjual). */
  salesCount: Record<string, number>;
}

export interface SeedOptions {
  projectId?: string;
  adcPath?: string;
  fetchImpl?: typeof fetch;
  /** Folder backup `--apply` (default `<repo>/backup`); tes memakai folder sementara. */
  backupDir?: string;
}

/** Satu patch dokumen: `path` relatif ke root documents Firestore. */
export interface FirestorePatch {
  path: string;
  updateMask: string[];
  fields: Record<string, FirestoreTypedValue>;
}

/** Isi `backup/resep-<ISO timestamp>.json`: state mentah sebelum `--apply`. */
export interface BackupFile {
  createdAt: string;
  projectId: string;
  existingIngredients: FirestoreStateIngredient[];
  menus: FirestoreStateMenu[];
  salesCount: Record<string, number>;
}

export function toFirestoreValue(value: unknown): FirestoreTypedValue;
export function fromFirestoreValue(value: unknown): PlainFirestoreValue;
export function readState(token: string, options?: SeedOptions): Promise<FirestoreState>;
export function getAccessToken(options?: SeedOptions): Promise<string>;
export function buildPatches(plan: Plan, ingredientIndex: Map<string, string>): FirestorePatch[];
export function buildRestorePatches(
  backup: BackupFile,
  state: FirestoreState,
  /** Nama berkas backup untuk pesan galat validasi. */
  source?: string
): FirestorePatch[];
export function runApply(options?: SeedOptions): Promise<number>;
export function runRestore(file: string, options?: SeedOptions): Promise<number>;
export function formatDryRun(input: {
  plan: Plan;
  existingIngredients?: FirestoreStateIngredient[];
  menus?: FirestoreStateMenu[];
  /** `false` = tanpa baris penutup "Dry-run: 0 tulisan. Jalankan dengan --apply…". */
  closingLine?: boolean;
}): string;
export function main(argv?: string[], options?: SeedOptions): Promise<number>;
