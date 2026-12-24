/**
 * Server-side safety rules shared by catalog, cart and checkout. These run in code on every
 * mutation, independent of anything the agent or prompt says (SYSTEM_DESIGN.md §3.4, §8).
 */
import {
  allergenConflicts,
  computeEta,
  dietConflictReason,
  isOpenAt,
  type Diet,
  type DishConflict,
  type LatLng,
  type Orderability,
  type VegType,
} from '@twiggy/shared';
import type { ServiceContext } from '../context.js';
import type { RestaurantRow, UserRow } from '../db/types.js';
import { AppError } from '../http/errors.js';

export interface SafetyUser {
  diet: Diet;
  allergen_mask: number;
}

export interface SafetyDish {
  id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: number | boolean;
  allergen_mask: number;
}

export function dishConflicts(user: SafetyUser, dish: SafetyDish): DishConflict[] {
  const conflicts: DishConflict[] = [];
  const dietReason = dietConflictReason(user.diet, dish);
  if (dietReason) conflicts.push({ kind: 'diet', message: dietReason });
  const allergens = allergenConflicts(dish.allergen_mask, user.allergen_mask);
  if (allergens.length > 0) {
    conflicts.push({ kind: 'allergen', message: `Contains ${allergens.join(', ')}, which is in your allergy list.`, allergens });
  }
  return conflicts;
}

/** Hard block: throws DIET_CONFLICT or ALLERGEN_CONFLICT. The agent cannot override either. */
export function assertDishSafe(user: SafetyUser, dish: SafetyDish): void {
  const dietReason = dietConflictReason(user.diet, dish);
  if (dietReason) {
    throw new AppError('DIET_CONFLICT', `${dish.name}: ${dietReason}`, {
      dish_id: dish.id,
      dish_name: dish.name,
      veg_type: dish.veg_type,
      jain_friendly: Boolean(dish.jain_friendly),
      diet: user.diet,
    });
  }
  const allergens = allergenConflicts(dish.allergen_mask, user.allergen_mask);
  if (allergens.length > 0) {
    throw new AppError('ALLERGEN_CONFLICT', `${dish.name} contains ${allergens.join(', ')}, which is in your allergy list.`, {
      dish_id: dish.id,
      dish_name: dish.name,
      allergens,
    });
  }
}

export const userLocation = (u: Pick<UserRow, 'address_lat' | 'address_lng'>): LatLng => ({ lat: u.address_lat, lng: u.address_lng });

/** Is the restaurant orderable for this user right now? (open flag, optional hours, city, radius). */
export function evaluateRestaurant(
  ctx: ServiceContext,
  restaurant: RestaurantRow,
  user: Pick<UserRow, 'city' | 'address_lat' | 'address_lng'>,
  now: number = ctx.clock(),
): Orderability {
  const reasons: string[] = [];
  if (restaurant.is_open !== 1) reasons.push('closed');
  else if (ctx.config.enforceOpenHours && !isOpenAt(restaurant.open_hours, now)) reasons.push('outside_open_hours');
  const eta = computeEta({ prepMinutes: 0, from: { lat: restaurant.lat, lng: restaurant.lng }, to: userLocation(user) });
  if (restaurant.city !== user.city) reasons.push('other_city');
  else if (eta.distance_km > ctx.config.maxDeliveryKm) reasons.push('too_far');
  return {
    is_open: restaurant.is_open === 1,
    orderable: reasons.length === 0,
    not_orderable_reasons: reasons,
    distance_km: eta.distance_km,
    travel_minutes: eta.travel_minutes,
  };
}

/** Throws RESTAURANT_CLOSED (checked first) or NOT_SERVICEABLE. */
export function assertRestaurantOrderable(
  ctx: ServiceContext,
  restaurant: RestaurantRow,
  user: Pick<UserRow, 'city' | 'address_lat' | 'address_lng'>,
  now: number = ctx.clock(),
): Orderability {
  const o = evaluateRestaurant(ctx, restaurant, user, now);
  const base = { restaurant_id: restaurant.id, restaurant_name: restaurant.name };
  if (o.not_orderable_reasons.includes('closed')) {
    throw new AppError('RESTAURANT_CLOSED', `${restaurant.name} is closed and cannot take orders.`, { ...base, reason: 'closed' });
  }
  if (o.not_orderable_reasons.includes('outside_open_hours')) {
    throw new AppError('RESTAURANT_CLOSED', `${restaurant.name} is outside its opening hours (${restaurant.open_hours}).`, {
      ...base,
      reason: 'outside_open_hours',
      open_hours: restaurant.open_hours,
    });
  }
  if (!o.orderable) {
    throw new AppError('NOT_SERVICEABLE', `${restaurant.name} does not deliver to your address.`, {
      ...base,
      reasons: o.not_orderable_reasons,
      restaurant_city: restaurant.city,
      user_city: user.city,
      distance_km: o.distance_km,
      max_delivery_km: ctx.config.maxDeliveryKm,
    });
  }
  return o;
}
