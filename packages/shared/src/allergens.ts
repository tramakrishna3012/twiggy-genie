/**
 * Allergen bitmask helpers (docs/DB_DESIGN.md §3.1).
 * A dish is safe for a user when (dish.allergen_mask & user.allergen_mask) === 0.
 */

export const ALLERGENS = ['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut'] as const;
export type Allergen = (typeof ALLERGENS)[number];

export const ALLERGEN_BITS: Readonly<Record<Allergen, number>> = Object.freeze({
  dairy: 1 << 0,
  egg: 1 << 1,
  gluten: 1 << 2,
  peanut: 1 << 3,
  shellfish: 1 << 4,
  soy: 1 << 5,
  tree_nut: 1 << 6,
});

export const ALL_ALLERGENS_MASK = 0b111_1111;

const ALLERGEN_SYNONYMS: Readonly<Record<string, Allergen>> = Object.freeze({
  dairy: 'dairy',
  milk: 'dairy',
  lactose: 'dairy',
  egg: 'egg',
  eggs: 'egg',
  gluten: 'gluten',
  wheat: 'gluten',
  peanut: 'peanut',
  peanuts: 'peanut',
  groundnut: 'peanut',
  groundnuts: 'peanut',
  shellfish: 'shellfish',
  prawn: 'shellfish',
  prawns: 'shellfish',
  shrimp: 'shellfish',
  crab: 'shellfish',
  lobster: 'shellfish',
  soy: 'soy',
  soya: 'soy',
  soybean: 'soy',
  soybeans: 'soy',
  tree_nut: 'tree_nut',
  tree_nuts: 'tree_nut',
  treenut: 'tree_nut',
  treenuts: 'tree_nut',
});

export function isAllergen(value: string): value is Allergen {
  return (ALLERGENS as readonly string[]).includes(value);
}

/** Lenient normalisation for user input ("Peanuts", "tree nut", "soya"). Returns null if unknown. */
export function normalizeAllergen(input: string): Allergen | null {
  const key = input.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return ALLERGEN_SYNONYMS[key] ?? null;
}

/** OR of the bits for every allergen in the list. Throws on unknown names (dataset values are strict). */
export function allergenMask(list: readonly string[]): number {
  let mask = 0;
  for (const name of list) {
    if (!isAllergen(name)) throw new TypeError(`Unknown allergen: ${name}`);
    mask |= ALLERGEN_BITS[name];
  }
  return mask;
}

/** Inverse of allergenMask, in canonical (bit) order. */
export function allergensFromMask(mask: number): Allergen[] {
  return ALLERGENS.filter((a) => (mask & ALLERGEN_BITS[a]) !== 0);
}

/** Allergens present in the dish that the user must avoid. Empty means safe. */
export function allergenConflicts(dishMask: number, userMask: number): Allergen[] {
  return allergensFromMask(dishMask & userMask);
}

export function isAllergenSafe(dishMask: number, userMask: number): boolean {
  return (dishMask & userMask) === 0;
}

/** De-duplicate and sort allergens into canonical bit order. */
export function canonicalAllergens(list: readonly Allergen[]): Allergen[] {
  return allergensFromMask(allergenMask(list));
}
