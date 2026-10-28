// Tipe untuk scripts/recipe-plan.mjs. tsconfig memakai allowJs: false, jadi
// file .mjs tidak ikut di-type-check; deklarasi ini menjaga tes TypeScript
// tetap jujur (tanpa `any`).

export type IngredientUnit = 'potong' | 'gram' | 'ml' | 'pcs' | 'bungkus';

export interface IngredientPlan {
  key: string;
  name: string;
  unit: IngredientUnit;
  id: string;
  sortOrder: number;
}

export interface RecipeItem {
  key: string;
  qty: number;
}

export interface RecipePlan {
  items: RecipeItem[];
  pending?: 'flavor';
}

export const INGREDIENTS: IngredientPlan[];
export function normalizeMenuName(name: string): string;
export function recipeFor(menuName: string): RecipePlan;
