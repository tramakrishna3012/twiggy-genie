/**
 * Diet compatibility matrix (docs/DB_DESIGN.md §3.2, SYSTEM_DESIGN.md §3.4).
 *
 * | diet   | allowed dishes                          |
 * |--------|-----------------------------------------|
 * | veg    | veg_type = 'veg'                        |
 * | egg    | veg_type IN ('veg','egg')  (eggetarian) |
 * | jain   | veg_type = 'veg' AND jain_friendly = 1  |
 * | nonveg | all dishes                              |
 */

export const DIETS = ['veg', 'egg', 'jain', 'nonveg'] as const;
export type Diet = (typeof DIETS)[number];

export const VEG_TYPES = ['veg', 'egg', 'nonveg'] as const;
export type VegType = (typeof VEG_TYPES)[number];

export interface DietRule {
  readonly vegTypes: readonly VegType[];
  readonly requiresJain: boolean;
  readonly label: string;
}

export const DIET_MATRIX: Readonly<Record<Diet, DietRule>> = Object.freeze({
  veg: { vegTypes: ['veg'], requiresJain: false, label: 'vegetarian' },
  egg: { vegTypes: ['veg', 'egg'], requiresJain: false, label: 'eggetarian' },
  jain: { vegTypes: ['veg'], requiresJain: true, label: 'Jain' },
  nonveg: { vegTypes: ['veg', 'egg', 'nonveg'], requiresJain: false, label: 'non-vegetarian' },
});

const DIET_ALIASES: Readonly<Record<string, Diet>> = Object.freeze({
  veg: 'veg',
  vegetarian: 'veg',
  pure_veg: 'veg',
  egg: 'egg',
  eggetarian: 'egg',
  eggitarian: 'egg',
  ovo_vegetarian: 'egg',
  jain: 'jain',
  nonveg: 'nonveg',
  non_veg: 'nonveg',
  nonvegetarian: 'nonveg',
  non_vegetarian: 'nonveg',
  omnivore: 'nonveg',
});

/** "eggetarian" → "egg", "Non-Veg" → "nonveg". Returns null if unknown. */
export function normalizeDiet(input: string): Diet | null {
  const key = input.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return DIET_ALIASES[key] ?? null;
}

export interface DietDish {
  veg_type: VegType;
  jain_friendly: boolean | number;
}

export function isDietCompatible(diet: Diet, dish: DietDish): boolean {
  const rule = DIET_MATRIX[diet];
  if (!rule.vegTypes.includes(dish.veg_type)) return false;
  return !rule.requiresJain || Boolean(dish.jain_friendly);
}

/** Human-readable reason a dish violates the diet, or null if compatible. */
export function dietConflictReason(diet: Diet, dish: DietDish): string | null {
  if (isDietCompatible(diet, dish)) return null;
  const rule = DIET_MATRIX[diet];
  if (rule.requiresJain && dish.veg_type === 'veg') return 'This dish is not Jain-friendly.';
  const article = /^[aeiou]/i.test(rule.label) ? 'an' : 'a';
  const kind = dish.veg_type === 'nonveg' ? 'a non-vegetarian' : 'an egg';
  return `This is ${kind} dish, which does not fit ${article} ${rule.label} diet.`;
}

/** Veg types a diet may order. */
export function allowedVegTypes(diet: Diet): readonly VegType[] {
  return DIET_MATRIX[diet].vegTypes;
}
