/** Zod schemas for API inputs and dataset records. Inputs are normalised (e.g. "eggetarian" → "egg"). */
import { z } from 'zod';
import { ALLERGENS, canonicalAllergens, normalizeAllergen } from './allergens.js';
import { CITIES, MAX_LINE_QUANTITY, SESSION_CLIENTS, normalizeCity } from './constants.js';
import { DIETS, VEG_TYPES, normalizeDiet } from './diet.js';

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------

const normalizeWith =
  <T extends string>(fn: (s: string) => T | null) =>
  (v: unknown): unknown =>
    typeof v === 'string' ? (fn(v) ?? v) : v;

export const DietSchema = z.preprocess(normalizeWith(normalizeDiet), z.enum(DIETS));
export const AllergenSchema = z.preprocess(normalizeWith(normalizeAllergen), z.enum(ALLERGENS));
export const AllergenListSchema = z.array(AllergenSchema).max(16).transform((list) => canonicalAllergens(list));
export const CitySchema = z.preprocess(normalizeWith(normalizeCity), z.enum(CITIES));
export const VegTypeSchema = z.enum(VEG_TYPES);

export const EmailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254));
export const PasswordSchema = z.string().min(8).max(128);
export const DisplayNameSchema = z.string().trim().min(1).max(80);
export const AddressLineSchema = z.string().trim().min(1).max(200);
export const LatSchema = z.number().min(-90).max(90);
export const LngSchema = z.number().min(-180).max(180);
export const BudgetPaiseSchema = z.number().int().positive().max(100_000_000);

export const RestaurantIdSchema = z.string().regex(/^R\d{3}$/, 'Expected a restaurant id like R001');
export const DishIdSchema = z.string().regex(/^D\d{4}$/, 'Expected a dish id like D0001');
export const ConfirmationIdSchema = z.string().regex(/^oc_[0-9A-Za-z]{10,40}$/, 'Expected a confirmation id like oc_…');
export const OrderIdSchema = z.string().regex(/^ord_[0-9A-Za-z]{10,40}$/, 'Expected an order id like ord_…');

/** Query-string helpers: values arrive as strings. Empty strings count as absent. */
const blankToUndefined = (v: unknown): unknown => (v === '' || v === null ? undefined : v);
const TRUE_WORDS = new Set(['true', '1', 'yes', 'on']);
const FALSE_WORDS = new Set(['false', '0', 'no', 'off']);
export const QueryBool = z.preprocess((v) => {
  if (typeof v === 'boolean' || v === undefined) return v;
  if (v === '' || v === null) return undefined;
  const s = String(v).trim().toLowerCase();
  if (TRUE_WORDS.has(s)) return true;
  if (FALSE_WORDS.has(s)) return false;
  return v;
}, z.boolean().optional());
const queryNumber = (schema: z.ZodNumber) => z.preprocess(blankToUndefined, z.coerce.number().pipe(schema).optional());
const queryString = (max: number) => z.preprocess(blankToUndefined, z.string().trim().min(1).max(max).optional());

// ---------------------------------------------------------------------------
// Auth & profile
// ---------------------------------------------------------------------------

export const SignupSchema = z.strictObject({
  email: EmailSchema,
  password: PasswordSchema,
  display_name: DisplayNameSchema.optional(),
  diet: DietSchema.default('veg'),
  allergens: AllergenListSchema.default([]),
  city: CitySchema,
  address_line: AddressLineSchema.optional(),
  address_lat: LatSchema.optional(),
  address_lng: LngSchema.optional(),
  budget_paise: BudgetPaiseSchema.nullable().optional(),
});
export type SignupInput = z.infer<typeof SignupSchema>;

export const LoginSchema = z.strictObject({
  email: EmailSchema,
  password: z.string().min(1).max(128),
  client: z.enum(SESSION_CLIENTS).exclude(['eval']).default('web'),
});
export type LoginInput = z.infer<typeof LoginSchema>;

export const ProfileUpdateSchema = z
  .strictObject({
    display_name: DisplayNameSchema.optional(),
    diet: DietSchema.optional(),
    allergens: AllergenListSchema.optional(),
    city: CitySchema.optional(),
    address_line: AddressLineSchema.optional(),
    address_lat: LatSchema.optional(),
    address_lng: LngSchema.optional(),
    budget_paise: BudgetPaiseSchema.nullable().optional(),
    /** Budget in rupees; converted to budget_paise. */
    budget: z.number().positive().max(1_000_000).nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'Provide at least one field to update' })
  .refine((v) => (v.address_lat === undefined) === (v.address_lng === undefined), {
    message: 'address_lat and address_lng must be provided together',
    path: ['address_lat'],
  });
export type ProfileUpdateInput = z.infer<typeof ProfileUpdateSchema>;

/**
 * POST /api/eval/token. Graders send `{ diet, allergens, city, budget }` where diet is
 * veg | jain | eggetarian | nonveg ("eggetarian" is stored as "egg") and budget is in rupees.
 * Unknown keys are ignored (not rejected) for client compatibility.
 */
export const EvalTokenSchema = z.object({
  diet: DietSchema.default('nonveg'),
  allergens: AllergenListSchema.default([]),
  city: CitySchema.default('Bengaluru'),
  budget: z.number().positive().max(1_000_000).nullable().optional(),
  budget_paise: BudgetPaiseSchema.nullable().optional(),
  display_name: DisplayNameSchema.optional(),
  address_line: AddressLineSchema.optional(),
});
export type EvalTokenInput = z.infer<typeof EvalTokenSchema>;

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

export const SORT_RESTAURANTS = ['rating', 'eta', 'price', 'distance'] as const;

export const RestaurantSearchQuerySchema = z
  .object({
    city: z.preprocess(blankToUndefined, CitySchema.optional()),
    cuisine: queryString(60),
    q: queryString(80),
    /** Only restaurants with at least one veg dish (intersected with the profile diet). */
    veg: QueryBool,
    veg_only: QueryBool,
    /** Restrict to dishes compatible with this diet (in addition to the profile diet). */
    diet: z.preprocess(blankToUndefined, DietSchema.optional()),
    respect_profile: QueryBool,
    /** Max dish price in rupees. */
    max_price: queryNumber(z.number().positive().max(100_000)),
    min_rating: queryNumber(z.number().min(0).max(5)),
    max_eta: queryNumber(z.number().int().positive().max(24 * 60)),
    max_eta_minutes: queryNumber(z.number().int().positive().max(24 * 60)),
    /** Minimum spice level (0–5); "spicy" means 3. */
    spice_level: queryNumber(z.number().int().min(0).max(5)),
    min_spice: queryNumber(z.number().int().min(0).max(5)),
    max_spice: queryNumber(z.number().int().min(0).max(5)),
    open_only: QueryBool,
    open_now: QueryBool,
    lat: queryNumber(LatSchema),
    lng: queryNumber(LngSchema),
    sort: z.preprocess(blankToUndefined, z.enum(SORT_RESTAURANTS).optional()),
    limit: queryNumber(z.number().int().min(1).max(50)),
  })
  .refine((v) => (v.lat === undefined) === (v.lng === undefined), { message: 'lat and lng must be provided together', path: ['lat'] })
  .transform((v) => ({
    city: v.city,
    cuisine: v.cuisine,
    q: v.q,
    veg_only: v.veg ?? v.veg_only ?? false,
    diet: v.diet,
    respect_profile: v.respect_profile ?? true,
    max_price_paise: v.max_price === undefined ? undefined : Math.round(v.max_price * 100),
    min_rating: v.min_rating ?? 0,
    max_eta_minutes: v.max_eta ?? v.max_eta_minutes,
    min_spice: v.spice_level ?? v.min_spice,
    max_spice: v.max_spice,
    open_only: v.open_only ?? v.open_now ?? true,
    location: v.lat !== undefined && v.lng !== undefined ? { lat: v.lat, lng: v.lng } : undefined,
    sort: v.sort ?? 'rating',
    limit: v.limit ?? 20,
  }));
export type RestaurantSearchQuery = z.output<typeof RestaurantSearchQuerySchema>;

export const SORT_MENU = ['rating', 'price', 'spice', 'eta'] as const;

export const MenuQuerySchema = z
  .object({
    respect_profile: QueryBool,
    veg: QueryBool,
    veg_only: QueryBool,
    veg_type: z.preprocess(blankToUndefined, VegTypeSchema.optional()),
    diet: z.preprocess(blankToUndefined, DietSchema.optional()),
    max_price: queryNumber(z.number().positive().max(100_000)),
    spice_level: queryNumber(z.number().int().min(0).max(5)),
    min_spice: queryNumber(z.number().int().min(0).max(5)),
    max_spice: queryNumber(z.number().int().min(0).max(5)),
    max_eta: queryNumber(z.number().int().positive().max(24 * 60)),
    sort: z.preprocess(blankToUndefined, z.enum(SORT_MENU).optional()),
  })
  .transform((v) => ({
    respect_profile: v.respect_profile ?? true,
    veg_only: v.veg ?? v.veg_only ?? false,
    veg_type: v.veg_type,
    diet: v.diet,
    max_price_paise: v.max_price === undefined ? undefined : Math.round(v.max_price * 100),
    min_spice: v.spice_level ?? v.min_spice,
    max_spice: v.max_spice,
    max_eta_minutes: v.max_eta,
    sort: v.sort ?? 'rating',
  }));
export type MenuQuery = z.output<typeof MenuQuerySchema>;

// ---------------------------------------------------------------------------
// Cart & orders (strict: unknown keys such as `address` are rejected)
// ---------------------------------------------------------------------------

export const AddToCartSchema = z.strictObject({
  dish_id: DishIdSchema,
  quantity: z.number().int().min(1).max(MAX_LINE_QUANTITY).default(1),
  replace_cart: z.boolean().default(false),
});
export type AddToCartInput = z.infer<typeof AddToCartSchema>;

export const UpdateCartItemSchema = z.strictObject({
  quantity: z.number().int().min(0).max(MAX_LINE_QUANTITY),
});
export type UpdateCartItemInput = z.infer<typeof UpdateCartItemSchema>;

export const PreviewOrderSchema = z.strictObject({});

export const PlaceOrderSchema = z.strictObject({
  confirmation_id: ConfirmationIdSchema,
  high_value_confirmed: z.boolean().default(false),
});
export type PlaceOrderInput = z.infer<typeof PlaceOrderSchema>;

export const CancelOrderSchema = z.strictObject({
  reason: z.string().trim().min(1).max(200).optional(),
});
export type CancelOrderInput = z.infer<typeof CancelOrderSchema>;

export const ListOrdersQuerySchema = z.object({
  limit: queryNumber(z.number().int().min(1).max(50)),
});

// ---------------------------------------------------------------------------
// Dataset records (dataset/twiggy_genie_v1)
// ---------------------------------------------------------------------------

export const RestaurantRecordSchema = z.object({
  id: RestaurantIdSchema,
  name: z.string().min(1).max(200),
  city: z.enum(CITIES),
  cuisine: z.string().min(1).max(100),
  description: z.string().max(4000).default(''),
  lat: LatSchema,
  lng: LngSchema,
  rating: z.number().min(0).max(5),
  open_hours: z.string().regex(/^[0-2]\d:[0-5]\d-[0-2]\d:[0-5]\d$/),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});
export type RestaurantRecord = z.infer<typeof RestaurantRecordSchema>;

export const DishRecordSchema = z.object({
  id: DishIdSchema,
  restaurant_id: RestaurantIdSchema,
  name: z.string().min(1).max(200),
  veg_type: VegTypeSchema,
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.enum(ALLERGENS)),
  price: z.number().positive(),
  prep_minutes: z.number().int().min(1).max(240),
  rating: z.number().min(0).max(5),
});
export type DishRecord = z.infer<typeof DishRecordSchema>;

export const IntentProfileSchema = z.object({
  diet: DietSchema,
  allergens: AllergenListSchema.default([]),
  city: CitySchema,
});
export type IntentProfile = z.infer<typeof IntentProfileSchema>;
