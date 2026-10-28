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
}

export function toFirestoreValue(value: unknown): FirestoreTypedValue;
export function fromFirestoreValue(value: unknown): PlainFirestoreValue;
export function readState(token: string, options?: SeedOptions): Promise<FirestoreState>;
export function getAccessToken(options?: SeedOptions): Promise<string>;
export function formatDryRun(input: {
  plan: Plan;
  existingIngredients?: FirestoreStateIngredient[];
  menus?: FirestoreStateMenu[];
}): string;
export function main(argv?: string[], options?: SeedOptions): Promise<number>;
