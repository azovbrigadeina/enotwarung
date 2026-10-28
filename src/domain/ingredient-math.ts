export interface IngredientQty {
  ingredientId: string;
  qty: number;
}

export interface RecipeEntry {
  ingredientId: string;
  qty: number;
}

export interface IngredientReconRow {
  ingredientId: string;
  opening: number;
  used: number;
  expected: number;
  actual: number;
  difference: number;
  counted: boolean;
}

function assertPositiveInteger(value: number): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error('Jumlah bahan harus bilangan bulat lebih dari 0.');
  }
}

function sortByIngredientId<T extends { ingredientId: string }>(list: T[]): T[] {
  return [...list].sort((a, b) => a.ingredientId.localeCompare(b.ingredientId));
}

function sumQty(list: IngredientQty[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const entry of list) {
    totals.set(entry.ingredientId, (totals.get(entry.ingredientId) ?? 0) + entry.qty);
  }
  return totals;
}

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

export function computeIngredientUsage(
  lines: Array<{ recipe?: RecipeEntry[]; quantity: number }>
): IngredientQty[] {
  const raw: IngredientQty[] = [];
  for (const line of lines) {
    if (!Number.isInteger(line.quantity) || line.quantity <= 0) {
      throw new Error('Jumlah bahan harus bilangan bulat lebih dari 0.');
    }
    for (const entry of line.recipe ?? []) {
      assertPositiveInteger(entry.qty);
      raw.push({ ingredientId: entry.ingredientId, qty: entry.qty * line.quantity });
    }
  }
  return mergeIngredientQty(raw);
}

export function usageFromPaidTransactions(
  txs: Array<{ status: 'paid' | 'cancelled'; ingredientUsage?: IngredientQty[] }>
): IngredientQty[] {
  const raw: IngredientQty[] = [];
  for (const tx of txs) {
    if (tx.status === 'paid') {
      raw.push(...(tx.ingredientUsage ?? []));
    }
  }
  return mergeIngredientQty(raw);
}

export function calculateIngredientReconciliation(input: {
  opening: IngredientQty[];
  used: IngredientQty[];
  actual: IngredientQty[];
}): IngredientReconRow[] {
  const openingMap = sumQty(input.opening);
  const usedMap = sumQty(input.used);
  const actualMap = sumQty(input.actual);

  const ids = new Set<string>([
    ...openingMap.keys(),
    ...usedMap.keys(),
    ...actualMap.keys(),
  ]);

  const rows: IngredientReconRow[] = [];
  for (const ingredientId of ids) {
    const opening = openingMap.get(ingredientId) ?? 0;
    const used = usedMap.get(ingredientId) ?? 0;
    const actual = actualMap.get(ingredientId) ?? 0;
    const expected = opening - used;
    rows.push({
      ingredientId,
      opening,
      used,
      expected,
      actual,
      difference: actual - expected,
      counted: actualMap.has(ingredientId),
    });
  }
  return sortByIngredientId(rows);
}
