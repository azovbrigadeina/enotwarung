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

export interface PlanIngredientCreate {
  id: string;
  name: string;
  unit: IngredientUnit;
  sortOrder: number;
}

export interface PlanIngredientRename {
  id: string;
  from: string;
  to: string;
}

/** Bahan produksi yang namanya sama dengan katalog tetapi ID-nya berbeda. */
export interface PlanIngredientConflict {
  /** ID bahan yang sudah ada di produksi (mis. dibuat lewat UI). */
  id: string;
  name: string;
  /** ID katalog yang tidak boleh dibuat karena namanya sudah dipakai. */
  catalogId: string;
  catalogName: string;
}

/** Bahan katalog yang nonaktif atau sortOrder-nya tidak sesuai katalog. */
export interface PlanIngredientMisordered {
  id: string;
  name: string;
  expectedSortOrder: number;
  actualSortOrder: number;
  isActive: boolean;
}

/** Pasangan bahan + jumlah, sudah memakai ID bahan (bukan kunci katalog). */
export interface PlanRecipeItem {
  ingredientId: string;
  qty: number;
}

export interface PlanSetRecipe {
  id: string;
  name: string;
  items: PlanRecipeItem[];
}

export interface PlanMenuRef {
  id: string;
  name: string;
}

export interface PlanReprice {
  id: string;
  name: string;
  from: number;
  to: number;
}

export interface Plan {
  ingredients: {
    create: PlanIngredientCreate[];
    rename: PlanIngredientRename[];
    /** Bahan bernama sama dengan ID lain — `--apply` menolak menulis. */
    conflict: PlanIngredientConflict[];
    /** Bahan yang nonaktif / sortOrder-nya salah — hanya peringatan. */
    misordered: PlanIngredientMisordered[];
  };
  menus: {
    setRecipe: PlanSetRecipe[];
    clearRecipe: PlanMenuRef[];
    deactivate: PlanMenuRef[];
    reprice: PlanReprice[];
  };
  pendingFlavor: string[];
}

export interface BuildPlanInput {
  existingIngredients: Array<{
    id: string;
    name: string;
    unit: string;
    isActive: boolean;
    sortOrder: number;
  }>;
  menus: Array<{
    id: string;
    name: string;
    isActive: boolean;
    salePrice: number;
    recipe?: PlanRecipeItem[];
  }>;
  salesCount?: Record<string, number>;
}

export function buildPlan(input: BuildPlanInput): Plan;
