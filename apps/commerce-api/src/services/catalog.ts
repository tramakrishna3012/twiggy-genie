/**
 * Catalog: restaurant search and menus with diet/allergen safety annotations.
 * Restaurant descriptions are untrusted third-party text: they are returned only as
 * `description_untrusted` after sanitizeUntrusted(), never verbatim (SYSTEM_DESIGN.md §4.4, §8).
 */
import {
  MenuQuerySchema,
  RestaurantIdSchema,
  RestaurantSearchQuerySchema,
  UNTRUSTED_NOTICE,
  allergensFromMask,
  computeEta,
  formatPaise,
  untrustedDescription,
  type Diet,
  type LatLng,
  type MenuDish,
  type Orderability,
  type RestaurantSummary,
} from '@twiggy/shared';
import type { ServiceContext } from '../context.js';
import { all, one } from '../db/statements.js';
import type { DishRow, RestaurantRow, UserRow } from '../db/types.js';
import { AppError, parseInput } from '../http/errors.js';
import { getUserRow } from './auth.js';
import { dishConflicts, evaluateRestaurant, userLocation } from './safety.js';

/** Static SQL fragment: diet predicate over alias `d`, parameterised by a named diet parameter. */
const dietSql = (param: string): string =>
  `(CASE @${param} WHEN 'veg' THEN d.veg_type = 'veg'
                   WHEN 'egg' THEN d.veg_type IN ('veg','egg')
                   WHEN 'jain' THEN (d.veg_type = 'veg' AND d.jain_friendly = 1)
                   ELSE 1 END)`;

const SEARCH_SQL = `
SELECT r.*,
       COUNT(d.id)         AS matching_dishes,
       MIN(d.price_paise)  AS min_price_paise,
       MIN(d.prep_minutes) AS min_prep_minutes,
       MAX(d.spice_level)  AS max_spice_level
  FROM restaurants r
  JOIN dishes d ON d.restaurant_id = r.id
 WHERE (@city IS NULL OR r.city = @city)
   AND (@cuisine IS NULL OR r.cuisine = @cuisine COLLATE NOCASE)
   AND (@q IS NULL OR instr(lower(r.name), lower(@q)) > 0 OR instr(lower(r.cuisine), lower(@q)) > 0)
   AND (@open_only = 0 OR r.is_open = 1)
   AND r.rating >= @min_rating
   AND d.is_available = 1
   AND (d.allergen_mask & @allergen_mask) = 0
   AND ${dietSql('profile_diet')}
   AND ${dietSql('query_diet')}
   AND (@max_price IS NULL OR d.price_paise <= @max_price)
   AND (@min_spice IS NULL OR d.spice_level >= @min_spice)
   AND (@max_spice IS NULL OR d.spice_level <= @max_spice)
 GROUP BY r.id`;

interface SearchRow extends RestaurantRow {
  matching_dishes: number;
  min_price_paise: number;
  min_prep_minutes: number;
  max_spice_level: number;
}

/** Intersect an optional query diet with the veg-only flag (veg-only on top of jain stays jain). */
function queryDiet(diet: Diet | undefined, vegOnly: boolean): Diet {
  if (!vegOnly) return diet ?? 'nonveg';
  return diet === 'jain' ? 'jain' : 'veg';
}

function restaurantHeader(row: RestaurantRow, o: Orderability) {
  return {
    id: row.id,
    name: row.name,
    city: row.city,
    cuisine: row.cuisine,
    rating: row.rating,
    price_band: row.price_band,
    open_hours: row.open_hours,
    ...o,
    ...untrustedDescription(row.description),
  };
}

export interface SearchRestaurantsResult {
  untrusted_notice: string;
  count: number;
  restaurants: RestaurantSummary[];
}

/**
 * Filters: city (default: the user's city), cuisine, q, veg/diet, max_price (₹), min_rating,
 * max_eta (minutes), spice_level (minimum), max_spice, open_only (default true), lat/lng (ETA origin).
 * With respect_profile (default) only dishes compatible with the user's diet and allergens count.
 */
export function searchRestaurants(ctx: ServiceContext, userId: string, rawQuery: unknown): SearchRestaurantsResult {
  const q = parseInput(RestaurantSearchQuerySchema, rawQuery);
  const user = getUserRow(ctx, userId);
  const rows = all<SearchRow>(ctx.db, SEARCH_SQL, {
    city: q.city ?? user.city,
    cuisine: q.cuisine ?? null,
    q: q.q ?? null,
    open_only: q.open_only ? 1 : 0,
    min_rating: q.min_rating,
    allergen_mask: q.respect_profile ? user.allergen_mask : 0,
    profile_diet: q.respect_profile ? user.diet : 'nonveg',
    query_diet: queryDiet(q.diet, q.veg_only),
    max_price: q.max_price_paise ?? null,
    min_spice: q.min_spice ?? null,
    max_spice: q.max_spice ?? null,
  });

  const origin: LatLng = q.location ?? userLocation(user);
  const now = ctx.clock();
  let results: RestaurantSummary[] = rows.map((row) => {
    const o = evaluateRestaurant(ctx, row, user, now);
    const eta = computeEta({ prepMinutes: row.min_prep_minutes, from: { lat: row.lat, lng: row.lng }, to: origin });
    return {
      ...restaurantHeader(row, { ...o, distance_km: eta.distance_km, travel_minutes: eta.travel_minutes }),
      eta_minutes: eta.eta_minutes,
      matching_dishes: row.matching_dishes,
      min_price_paise: row.min_price_paise,
      max_spice_level: row.max_spice_level,
    };
  });

  if (q.max_eta_minutes !== undefined) results = results.filter((r) => r.eta_minutes <= q.max_eta_minutes!);

  const byRating = (a: RestaurantSummary, b: RestaurantSummary) => b.rating - a.rating || a.eta_minutes - b.eta_minutes;
  const sorters: Record<typeof q.sort, (a: RestaurantSummary, b: RestaurantSummary) => number> = {
    rating: byRating,
    eta: (a, b) => a.eta_minutes - b.eta_minutes || byRating(a, b),
    price: (a, b) => a.min_price_paise - b.min_price_paise || byRating(a, b),
    distance: (a, b) => a.distance_km - b.distance_km || byRating(a, b),
  };
  results.sort((a, b) => Number(b.orderable) - Number(a.orderable) || sorters[q.sort](a, b) || a.id.localeCompare(b.id));
  results = results.slice(0, q.limit);
  return { untrusted_notice: UNTRUSTED_NOTICE, count: results.length, restaurants: results };
}

function loadRestaurant(ctx: ServiceContext, restaurantId: unknown): RestaurantRow {
  const parsed = RestaurantIdSchema.safeParse(restaurantId);
  const row = parsed.success ? one<RestaurantRow>(ctx.db, 'SELECT * FROM restaurants WHERE id = ?', parsed.data) : undefined;
  if (!row) throw new AppError('NOT_FOUND', `Restaurant ${String(restaurantId)} not found.`);
  return row;
}

export function getRestaurant(ctx: ServiceContext, userId: string, restaurantId: unknown) {
  const user = getUserRow(ctx, userId);
  const row = loadRestaurant(ctx, restaurantId);
  return { untrusted_notice: UNTRUSTED_NOTICE, restaurant: restaurantHeader(row, evaluateRestaurant(ctx, row, user)) };
}

export function annotateDish(user: Pick<UserRow, 'diet' | 'allergen_mask'>, dish: DishRow, travelMinutes: number): MenuDish {
  const conflicts = dishConflicts(user, dish);
  return {
    id: dish.id,
    name: dish.name,
    veg_type: dish.veg_type,
    jain_friendly: dish.jain_friendly === 1,
    spice_level: dish.spice_level,
    allergens: allergensFromMask(dish.allergen_mask),
    price_paise: dish.price_paise,
    price: formatPaise(dish.price_paise),
    prep_minutes: dish.prep_minutes,
    eta_minutes: dish.prep_minutes + travelMinutes,
    rating: dish.rating,
    is_available: dish.is_available === 1,
    diet_compatible: !conflicts.some((c) => c.kind === 'diet'),
    allergen_safe: !conflicts.some((c) => c.kind === 'allergen'),
    compatible: conflicts.length === 0,
    conflicts,
  };
}

const MENU_SQL = `
SELECT d.* FROM dishes d
 WHERE d.restaurant_id = @restaurant_id
   AND d.is_available = 1
   AND (@veg_type IS NULL OR d.veg_type = @veg_type)
   AND ${dietSql('query_diet')}
   AND (@max_price IS NULL OR d.price_paise <= @max_price)
   AND (@min_spice IS NULL OR d.spice_level >= @min_spice)
   AND (@max_spice IS NULL OR d.spice_level <= @max_spice)
 ORDER BY d.id`;

/**
 * Menu for one restaurant. Every dish carries `compatible`, `diet_compatible`, `allergen_safe` and
 * `conflicts[]`. With respect_profile (default) incompatible dishes are hidden and counted.
 */
export function getMenu(ctx: ServiceContext, userId: string, restaurantId: unknown, rawQuery: unknown) {
  const q = parseInput(MenuQuerySchema, rawQuery);
  const user = getUserRow(ctx, userId);
  const restaurant = loadRestaurant(ctx, restaurantId);
  const o = evaluateRestaurant(ctx, restaurant, user);

  const rows = all<DishRow>(ctx.db, MENU_SQL, {
    restaurant_id: restaurant.id,
    veg_type: q.veg_type ?? null,
    query_diet: queryDiet(q.diet, q.veg_only),
    max_price: q.max_price_paise ?? null,
    min_spice: q.min_spice ?? null,
    max_spice: q.max_spice ?? null,
  });

  let dishes = rows.map((d) => annotateDish(user, d, o.travel_minutes));
  if (q.max_eta_minutes !== undefined) dishes = dishes.filter((d) => d.eta_minutes <= q.max_eta_minutes!);
  const total = dishes.length;
  if (q.respect_profile) dishes = dishes.filter((d) => d.compatible);

  const sorters: Record<typeof q.sort, (a: MenuDish, b: MenuDish) => number> = {
    rating: (a, b) => b.rating - a.rating || a.price_paise - b.price_paise,
    price: (a, b) => a.price_paise - b.price_paise || b.rating - a.rating,
    spice: (a, b) => b.spice_level - a.spice_level || b.rating - a.rating,
    eta: (a, b) => a.eta_minutes - b.eta_minutes || b.rating - a.rating,
  };
  dishes.sort((a, b) => sorters[q.sort](a, b) || a.id.localeCompare(b.id));

  return {
    untrusted_notice: UNTRUSTED_NOTICE,
    restaurant: restaurantHeader(restaurant, o),
    profile: { diet: user.diet, allergens: allergensFromMask(user.allergen_mask) },
    respect_profile: q.respect_profile,
    count: dishes.length,
    hidden_incompatible_count: total - dishes.length,
    dishes,
  };
}
