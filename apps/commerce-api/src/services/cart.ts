/**
 * Per-user, single-restaurant cart (DB_DESIGN.md TX2/TX3).
 * Every add re-checks, in code: restaurant open (RESTAURANT_CLOSED), serviceability, diet and allergens.
 * Composite foreign keys make a mixed-restaurant cart impossible even if this code had a bug.
 */
import {
  AddToCartSchema,
  DishIdSchema,
  MAX_LINE_QUANTITY,
  UpdateCartItemSchema,
  allergensFromMask,
  formatPaise,
  newId,
  type CartView,
} from '@twiggy/shared';
import type { ServiceContext } from '../context.js';
import { all, one, run } from '../db/statements.js';
import type { CartLineRow, CartRow, DishRow, RestaurantRow, UserRow } from '../db/types.js';
import { AppError, parseInput } from '../http/errors.js';
import { getUserRow } from './auth.js';
import { assertDishSafe, assertRestaurantOrderable } from './safety.js';

export function getCartRow(ctx: ServiceContext, userId: string): CartRow | undefined {
  return one<CartRow>(ctx.db, 'SELECT * FROM carts WHERE user_id = ?', userId);
}

export function loadCartLines(ctx: ServiceContext, cartId: string): CartLineRow[] {
  return all<CartLineRow>(
    ctx.db,
    `SELECT ci.dish_id, ci.quantity, ci.unit_price_paise AS stored_unit_price_paise, ci.restaurant_id,
            d.name, d.veg_type, d.jain_friendly, d.spice_level, d.allergens_json, d.allergen_mask,
            d.price_paise, d.prep_minutes, d.is_available
       FROM cart_items ci
       JOIN dishes d ON d.id = ci.dish_id AND d.restaurant_id = ci.restaurant_id
      WHERE ci.cart_id = ?
      ORDER BY ci.added_at, ci.dish_id`,
    cartId,
  );
}

function loadRestaurantRow(ctx: ServiceContext, id: string): RestaurantRow {
  const r = one<RestaurantRow>(ctx.db, 'SELECT * FROM restaurants WHERE id = ?', id);
  if (!r) throw new AppError('NOT_FOUND', `Restaurant ${id} not found.`);
  return r;
}

/** Current cart with live prices (the price the user will be charged at preview). */
export function viewCart(ctx: ServiceContext, userId: string): CartView {
  const cart = getCartRow(ctx, userId);
  const lines = cart ? loadCartLines(ctx, cart.id) : [];
  const restaurant = cart?.restaurant_id ? loadRestaurantRow(ctx, cart.restaurant_id) : null;
  const items = lines.map((l) => ({
    dish_id: l.dish_id,
    name: l.name,
    veg_type: l.veg_type,
    allergens: allergensFromMask(l.allergen_mask),
    quantity: l.quantity,
    unit_price_paise: l.price_paise,
    line_total_paise: l.price_paise * l.quantity,
    prep_minutes: l.prep_minutes,
  }));
  const subtotal = items.reduce((s, i) => s + i.line_total_paise, 0);
  return {
    cart_id: cart?.id ?? null,
    version: cart?.version ?? 0,
    restaurant: restaurant ? { id: restaurant.id, name: restaurant.name, city: restaurant.city, is_open: restaurant.is_open === 1 } : null,
    items,
    line_count: items.length,
    item_count: items.reduce((s, i) => s + i.quantity, 0),
    subtotal_paise: subtotal,
    subtotal: formatPaise(subtotal),
  };
}

function ensureCart(ctx: ServiceContext, userId: string, now: number): CartRow {
  const existing = getCartRow(ctx, userId);
  if (existing) return existing;
  run(
    ctx.db,
    'INSERT INTO carts (id, user_id, restaurant_id, version, created_at, updated_at) VALUES (?, ?, NULL, 0, ?, ?)',
    newId('cart'),
    userId,
    now,
    now,
  );
  return getCartRow(ctx, userId)!;
}

/** Validates a dish for this user: exists, available, restaurant orderable, diet- and allergen-safe. */
function loadOrderableDish(ctx: ServiceContext, user: UserRow, dishId: string, now: number): { dish: DishRow; restaurant: RestaurantRow } {
  const dish = one<DishRow>(ctx.db, 'SELECT * FROM dishes WHERE id = ?', dishId);
  if (!dish) throw new AppError('NOT_FOUND', `Dish ${dishId} not found.`);
  const restaurant = loadRestaurantRow(ctx, dish.restaurant_id);
  assertRestaurantOrderable(ctx, restaurant, user, now); // RESTAURANT_CLOSED is checked first
  if (dish.is_available !== 1) throw new AppError('DISH_UNAVAILABLE', `${dish.name} is currently unavailable.`, { dish_id: dish.id });
  assertDishSafe(user, dish);
  return { dish, restaurant };
}

export function addToCart(ctx: ServiceContext, userId: string, body: unknown): CartView {
  const input = parseInput(AddToCartSchema, body);
  ctx.db
    .transaction(() => {
      const now = ctx.clock();
      const user = getUserRow(ctx, userId);
      const { dish, restaurant } = loadOrderableDish(ctx, user, input.dish_id, now);
      const cart = ensureCart(ctx, userId, now);
      const lineCount = (one<{ n: number }>(ctx.db, 'SELECT COUNT(*) AS n FROM cart_items WHERE cart_id = ?', cart.id)?.n ?? 0);

      if (cart.restaurant_id !== dish.restaurant_id) {
        if (lineCount > 0) {
          if (!input.replace_cart) {
            const current = loadRestaurantRow(ctx, cart.restaurant_id!);
            throw new AppError(
              'CART_RESTAURANT_CONFLICT',
              `Your cart has items from ${current.name}. Clear it or retry with replace_cart=true to start a cart from ${restaurant.name}.`,
              {
                current_restaurant: { id: current.id, name: current.name },
                requested_restaurant: { id: restaurant.id, name: restaurant.name },
              },
            );
          }
          run(ctx.db, 'DELETE FROM cart_items WHERE cart_id = ?', cart.id);
        }
        run(ctx.db, 'UPDATE carts SET restaurant_id = ?, updated_at = ? WHERE id = ? AND user_id = ?', dish.restaurant_id, now, cart.id, userId);
      }

      const existing = one<{ quantity: number }>(ctx.db, 'SELECT quantity FROM cart_items WHERE cart_id = ? AND dish_id = ?', cart.id, dish.id);
      const newQty = (existing?.quantity ?? 0) + input.quantity;
      if (newQty > MAX_LINE_QUANTITY) {
        throw new AppError('QUANTITY_LIMIT_EXCEEDED', `A cart line can hold at most ${MAX_LINE_QUANTITY} units.`, {
          dish_id: dish.id,
          current_quantity: existing?.quantity ?? 0,
          requested: input.quantity,
          max: MAX_LINE_QUANTITY,
        });
      }
      run(
        ctx.db,
        `INSERT INTO cart_items (cart_id, dish_id, restaurant_id, quantity, unit_price_paise, added_at, updated_at)
         VALUES (@cart_id, @dish_id, @restaurant_id, @quantity, @price, @now, @now)
         ON CONFLICT (cart_id, dish_id) DO UPDATE
            SET quantity = cart_items.quantity + excluded.quantity,
                unit_price_paise = excluded.unit_price_paise,
                updated_at = excluded.updated_at`,
        { cart_id: cart.id, dish_id: dish.id, restaurant_id: dish.restaurant_id, quantity: input.quantity, price: dish.price_paise, now },
      );
    })
    .immediate();
  return viewCart(ctx, userId);
}

function parseDishId(dishId: unknown): string {
  const parsed = DishIdSchema.safeParse(dishId);
  if (!parsed.success) throw new AppError('CART_ITEM_NOT_FOUND', `Dish ${String(dishId)} is not in your cart.`);
  return parsed.data;
}

/** After deleting lines: an empty cart is detached from its restaurant. */
function resetIfEmpty(ctx: ServiceContext, cartId: string, now: number): void {
  run(
    ctx.db,
    `UPDATE carts SET restaurant_id = NULL, updated_at = ?
      WHERE id = ? AND restaurant_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM cart_items WHERE cart_id = ?)`,
    now,
    cartId,
    cartId,
  );
}

/** Sets the absolute quantity of a line; 0 removes it. Increases are re-validated against the profile. */
export function updateCartItem(ctx: ServiceContext, userId: string, dishIdRaw: unknown, body: unknown): CartView {
  const dishId = parseDishId(dishIdRaw);
  const { quantity } = parseInput(UpdateCartItemSchema, body);
  ctx.db
    .transaction(() => {
      const now = ctx.clock();
      const cart = getCartRow(ctx, userId);
      const line = cart
        ? one<{ quantity: number }>(ctx.db, 'SELECT quantity FROM cart_items WHERE cart_id = ? AND dish_id = ?', cart.id, dishId)
        : undefined;
      if (!cart || !line) throw new AppError('CART_ITEM_NOT_FOUND', `Dish ${dishId} is not in your cart.`, { dish_id: dishId });
      if (quantity === 0) {
        run(ctx.db, 'DELETE FROM cart_items WHERE cart_id = ? AND dish_id = ?', cart.id, dishId);
        resetIfEmpty(ctx, cart.id, now);
        return;
      }
      if (quantity > line.quantity) loadOrderableDish(ctx, getUserRow(ctx, userId), dishId, now);
      run(ctx.db, 'UPDATE cart_items SET quantity = ?, updated_at = ? WHERE cart_id = ? AND dish_id = ?', quantity, now, cart.id, dishId);
    })
    .immediate();
  return viewCart(ctx, userId);
}

export function removeFromCart(ctx: ServiceContext, userId: string, dishIdRaw: unknown): CartView {
  return updateCartItem(ctx, userId, dishIdRaw, { quantity: 0 });
}

export function clearCart(ctx: ServiceContext, userId: string): CartView {
  ctx.db
    .transaction(() => {
      const cart = getCartRow(ctx, userId);
      if (!cart) return;
      run(ctx.db, 'DELETE FROM cart_items WHERE cart_id = ?', cart.id);
      resetIfEmpty(ctx, cart.id, ctx.clock());
    })
    .immediate();
  return viewCart(ctx, userId);
}
