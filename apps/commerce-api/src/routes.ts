/**
 * REST surface (SYSTEM_DESIGN.md §3.3). Mounted at both /v1 and /api.
 * Every user-scoped handler takes the user id from the authenticated session, never from input.
 */
import { Router } from 'express';
import type { ServiceContext } from './context.js';
import { AppError } from './http/errors.js';
import { rateLimit } from './http/middleware.js';
import { orderStream } from './http/sse.js';
import {
  authOf,
  getProfile,
  issueEvalToken,
  login,
  requireUser,
  revokeSession,
  signup,
  updateProfile,
} from './services/auth.js';
import { addToCart, clearCart, removeFromCart, updateCartItem, viewCart } from './services/cart.js';
import { getMenu, getRestaurant, searchRestaurants } from './services/catalog.js';
import { cancelOrder, getOwnedOrderRow, getOrderView, listOrders, placeOrder, previewOrder, trackOrder } from './services/orders.js';
import type { OrderSimulator } from './services/simulator.js';

export function buildRouter(ctx: ServiceContext, simulator: OrderSimulator): Router {
  const r = Router();
  const auth = requireUser(ctx);
  const loginLimiter = rateLimit({ windowMs: 60_000, max: ctx.config.loginRateLimitPerMin });

  // ---- Auth & profile -------------------------------------------------------
  r.post('/auth/signup', loginLimiter, async (req, res) => {
    res.status(201).json(await signup(ctx, req.body));
  });
  r.post('/auth/login', loginLimiter, async (req, res) => {
    res.json(await login(ctx, req.body));
  });
  r.post('/auth/logout', auth, (_req, res) => {
    const { userId, sessionId } = authOf(res);
    revokeSession(ctx, sessionId, userId);
    res.status(204).end();
  });
  r.get(['/me', '/profile'], auth, (_req, res) => {
    res.json({ user: getProfile(ctx, authOf(res).userId) });
  });
  r.patch(['/me', '/profile'], auth, (req, res) => {
    res.json({ user: updateProfile(ctx, authOf(res).userId, req.body) });
  });
  r.put(['/me', '/profile'], auth, (req, res) => {
    res.json({ user: updateProfile(ctx, authOf(res).userId, req.body) });
  });

  // ---- Eval / dev tokens ----------------------------------------------------
  const evalToken = (req: { body: unknown }, res: { json: (b: unknown) => void }) => {
    if (!ctx.config.evalTokensEnabled) throw new AppError('NOT_FOUND');
    res.json(issueEvalToken(ctx, req.body));
  };
  r.post('/eval/token', evalToken);
  r.post('/dev/tokens', evalToken);

  // ---- Catalog --------------------------------------------------------------
  r.get('/restaurants', auth, (req, res) => {
    res.json(searchRestaurants(ctx, authOf(res).userId, req.query));
  });
  r.get('/restaurants/:id', auth, (req, res) => {
    res.json(getRestaurant(ctx, authOf(res).userId, req.params.id));
  });
  r.get('/restaurants/:id/menu', auth, (req, res) => {
    res.json(getMenu(ctx, authOf(res).userId, req.params.id, req.query));
  });

  // ---- Cart -----------------------------------------------------------------
  r.get('/cart', auth, (_req, res) => {
    res.json({ cart: viewCart(ctx, authOf(res).userId) });
  });
  r.post('/cart/items', auth, (req, res) => {
    res.json({ cart: addToCart(ctx, authOf(res).userId, req.body) });
  });
  r.patch('/cart/items/:dish_id', auth, (req, res) => {
    res.json({ cart: updateCartItem(ctx, authOf(res).userId, req.params.dish_id, req.body) });
  });
  r.delete('/cart/items/:dish_id', auth, (req, res) => {
    res.json({ cart: removeFromCart(ctx, authOf(res).userId, req.params.dish_id) });
  });
  r.delete('/cart', auth, (_req, res) => {
    res.json({ cart: clearCart(ctx, authOf(res).userId) });
  });

  // ---- Checkout & orders ----------------------------------------------------
  r.post(['/checkout/preview', '/orders/preview'], auth, (req, res) => {
    res.status(201).json(previewOrder(ctx, authOf(res).userId, req.body ?? {}));
  });
  r.post('/orders', auth, (req, res) => {
    const result = placeOrder(ctx, authOf(res).userId, req.body);
    res.status(result.replayed ? 200 : 201).json(result);
  });
  r.get('/orders', auth, (req, res) => {
    res.json(listOrders(ctx, authOf(res).userId, req.query));
  });
  r.get('/orders/:id', auth, (req, res) => {
    res.json(trackOrder(ctx, authOf(res).userId, req.params.id));
  });
  r.get(['/orders/:id/stream', '/orders/:id/events'], auth, orderStream(ctx));
  r.post('/orders/:id/cancel', auth, (req, res) => {
    res.json(cancelOrder(ctx, authOf(res).userId, req.params.id, req.body ?? {}));
  });

  // ---- Dev only -------------------------------------------------------------
  if (ctx.config.devRoutesEnabled) {
    r.post('/dev/orders/:id/advance', auth, (req, res) => {
      const { userId } = authOf(res);
      const order = getOwnedOrderRow(ctx, userId, req.params.id);
      const event = simulator.advanceOrder(order.id);
      res.json({ event, order: getOrderView(ctx, userId, order.id) });
    });
  }

  return r;
}
