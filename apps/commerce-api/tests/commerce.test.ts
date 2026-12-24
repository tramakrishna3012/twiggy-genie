import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ALLERGEN_BITS, allergenMask, type OrderBusEvent } from '@twiggy/shared';
import { createCommerceApp, type CommerceApp } from '../src/app.js';
import { REPO_ROOT } from '../src/config.js';
import { openDatabase, type DB } from '../src/db/connection.js';
import { MIGRATIONS, SCHEMA_V1_SQL, SCHEMA_VERSION, TABLES, compareVersions, sqliteVersion } from '../src/db/schema.js';
import { seedDatabase } from '../src/db/seed.js';

const DATASET_DIR = path.join(REPO_ROOT, 'dataset', 'twiggy_genie_v1');
const START = Date.UTC(2026, 11, 24, 7, 0, 0); // 12:30 IST

let db: DB;
let app: CommerceApp;
let now = START;

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const advance = (ms: number) => {
  now += ms;
};

async function evalToken(body: Record<string, unknown> = {}): Promise<string> {
  const res = await request(app).post('/api/eval/token').send(body);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.token as string;
}

async function addToCart(token: string, dish_id: string, quantity = 1, replace_cart?: boolean) {
  return request(app)
    .post('/v1/cart/items')
    .set(bearer(token))
    .send({ dish_id, quantity, ...(replace_cart === undefined ? {} : { replace_cart }) });
}

async function preview(token: string) {
  const res = await request(app).post('/v1/checkout/preview').set(bearer(token)).send({});
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.confirmation as {
    confirmation_id: string;
    total_paise: number;
    requires_reconfirm: boolean;
    expires_at: number;
    snapshot_hash: string;
  };
}

async function place(token: string, confirmation_id: string, high_value_confirmed?: boolean) {
  return request(app)
    .post('/v1/orders')
    .set(bearer(token))
    .send({ confirmation_id, ...(high_value_confirmed === undefined ? {} : { high_value_confirmed }) });
}

/** Fresh Bengaluru veg user with D0001 (₹343, R001) × qty placed. */
async function placeSimpleOrder(qty = 1): Promise<{ token: string; orderId: string }> {
  const token = await evalToken({ diet: 'veg', city: 'Bengaluru' });
  expect((await addToCart(token, 'D0001', qty)).status).toBe(200);
  const oc = await preview(token);
  const res = await place(token, oc.confirmation_id);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { token, orderId: res.body.order.id as string };
}

function tickUntil(orderId: string, status: string, maxTicks = 10): OrderBusEvent[] {
  const seen: OrderBusEvent[] = [];
  for (let i = 0; i < maxTicks; i++) {
    advance(120_000);
    seen.push(...app.ctx.simulator.tick().filter((e) => e.order_id === orderId));
    if (seen.some((e) => e.to === status)) return seen;
  }
  throw new Error(`order ${orderId} never reached ${status}`);
}

const firstDish = (sql: string, ...params: unknown[]) => {
  const row = db.prepare(sql).get(...params) as { id: string; restaurant_id: string; city: string } | undefined;
  if (!row) throw new Error(`fixture not found: ${sql}`);
  return row;
};

beforeAll(() => {
  db = openDatabase(':memory:');
  seedDatabase(db, { datasetDir: DATASET_DIR, now: START });
  app = createCommerceApp(db, {
    clock: () => now,
    config: { nodeEnv: 'test', evalTokensEnabled: true, devRoutesEnabled: true, loginRateLimitPerMin: 1000 },
  });
});

afterAll(() => {
  app.ctx.simulator.stop();
  db.close();
});

// ===========================================================================
describe('schema & seeding', () => {
  it('runs on SQLite >= 3.38 with every migration applied', () => {
    expect(compareVersions(sqliteVersion(db), '3.38.0')).toBeGreaterThanOrEqual(0);
    expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION);
    expect(MIGRATIONS.map((m) => m.version)).toEqual([1, 2]);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
  });

  it('uses the exact DDL from docs/DB_DESIGN.md', () => {
    const doc = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'DB_DESIGN.md'), 'utf8').replace(/\r\n/g, '\n');
    const match = /<!-- DDL:BEGIN -->\n```sql\n([\s\S]*?)\n```\n<!-- DDL:END -->/.exec(doc);
    expect(match).not.toBeNull();
    expect(SCHEMA_V1_SQL.replace(/\r\n/g, '\n').trim()).toBe(match![1]!.trim());
  });

  it('creates all 10 STRICT tables, indexes and triggers', () => {
    const tables = db.prepare("SELECT name, strict FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite_%'").all() as {
      name: string;
      strict: number;
    }[];
    expect(tables.map((t) => t.name).sort()).toEqual([...TABLES].sort());
    expect(tables.every((t) => t.strict === 1)).toBe(true);
    const triggers = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger'").get() as { n: number };
    expect(triggers.n).toBe(11);
    const indexes = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL").get() as { n: number };
    expect(indexes.n).toBe(19);
  });

  it('seeds 120 restaurants and 3,000 dishes with paise prices and allergen masks', () => {
    const count = (t: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
    expect(count('restaurants')).toBe(120);
    expect(count('dishes')).toBe(3000);
    expect((db.prepare('SELECT COUNT(*) AS n FROM restaurants WHERE is_open = 0').get() as { n: number }).n).toBe(9);

    const d1 = db.prepare('SELECT * FROM dishes WHERE id = ?').get('D0001') as Record<string, unknown>;
    expect(d1).toMatchObject({ restaurant_id: 'R001', name: 'Mysore Masala Dosa', veg_type: 'veg', price_paise: 34300, spice_level: 4, allergen_mask: 0 });

    const raw = JSON.parse(fs.readFileSync(path.join(DATASET_DIR, 'dishes.json'), 'utf8')) as { id: string; price: number; allergens: string[]; spice_level: number }[];
    const rows = new Map(
      (db.prepare('SELECT id, price_paise, allergen_mask, spice_level FROM dishes').all() as { id: string; price_paise: number; allergen_mask: number; spice_level: number }[]).map((r) => [r.id, r]),
    );
    for (const d of raw) {
      const row = rows.get(d.id)!;
      expect(row.price_paise).toBe(Math.round(d.price * 100));
      expect(row.allergen_mask).toBe(allergenMask(d.allergens));
      expect(row.spice_level).toBe(d.spice_level);
    }
    expect(raw.some((d) => d.spice_level === 0)).toBe(true); // README says 1–5, data has 0
  });

  it('is idempotent', () => {
    const before = (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
    const result = seedDatabase(db, { datasetDir: DATASET_DIR, now: START });
    expect(result).toMatchObject({ restaurants: 120, dishes: 3000 });
    expect(result.demoUsers).toHaveLength(6);
    expect((db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n).toBe(before);
  });

  it('serves /health', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok', restaurants: 120, dishes: 3000, schema_version: SCHEMA_VERSION });
  });
});

// ===========================================================================
describe('auth', () => {
  it('issues eval tokens and normalises eggetarian → egg', async () => {
    const res = await request(app)
      .post('/api/eval/token')
      .send({ diet: 'eggetarian', allergens: ['peanut', 'shellfish'], city: 'Chennai', budget: 500 });
    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toEqual(['token']);
    expect(res.body.token).toMatch(/^tg_[A-Za-z0-9_-]{43}$/);

    const me = await request(app).get('/v1/me').set(bearer(res.body.token));
    expect(me.status).toBe(200);
    expect(me.body.user).toMatchObject({
      diet: 'egg',
      allergens: ['peanut', 'shellfish'],
      allergen_mask: ALLERGEN_BITS.peanut | ALLERGEN_BITS.shellfish,
      city: 'Chennai',
      budget_paise: 50000,
    });
    const session = db.prepare("SELECT client FROM sessions WHERE client = 'eval' LIMIT 1").get() as { client: string };
    expect(session.client).toBe('eval');
  });

  it.each(['veg', 'jain', 'nonveg'])('accepts diet %s', async (diet) => {
    const token = await evalToken({ diet, allergens: [], city: 'Mumbai', budget: 300 });
    const me = await request(app).get('/api/me').set(bearer(token));
    expect(me.body.user.diet).toBe(diet);
  });

  it('rejects invalid eval profiles', async () => {
    expect((await request(app).post('/api/eval/token').send({ diet: 'vegan' })).body.error.code).toBe('VALIDATION_FAILED');
    expect((await request(app).post('/api/eval/token').send({ diet: 'veg', allergens: ['sesame'] })).status).toBe(400);
    expect((await request(app).post('/api/eval/token').send({ diet: 'veg', city: 'Atlantis' })).status).toBe(400);
  });

  it('rejects missing, malformed and unknown tokens', async () => {
    const missing = await request(app).get('/v1/me');
    expect(missing.status).toBe(401);
    expect(missing.headers['www-authenticate']).toMatch(/Bearer/);
    expect(missing.body.error.code).toBe('UNAUTHENTICATED');
    expect((await request(app).get('/v1/me').set(bearer('tg_nope'))).status).toBe(401);
    expect((await request(app).get('/v1/cart').set({ Authorization: 'Basic abc' })).status).toBe(401);
  });

  it('signs up, logs in (scrypt), updates the profile and logs out', async () => {
    const email = 'priya@example.com';
    const signup = await request(app)
      .post('/v1/auth/signup')
      .send({ email, password: 'correct horse battery', diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', address_line: 'MG Road' });
    expect(signup.status, JSON.stringify(signup.body)).toBe(201);
    expect(signup.body.user).toMatchObject({ email, diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
    const hash = (db.prepare('SELECT password_hash FROM users WHERE email = ?').get(email) as { password_hash: string }).password_hash;
    expect(hash).toMatch(/^scrypt\$32768\$8\$1\$/);

    expect((await request(app).post('/v1/auth/signup').send({ email: 'PRIYA@example.com', password: 'another-password', city: 'Pune' })).body.error.code).toBe(
      'EMAIL_TAKEN',
    );
    expect((await request(app).post('/v1/auth/login').send({ email, password: 'wrong password!' })).body.error.code).toBe('INVALID_CREDENTIALS');
    expect((await request(app).post('/v1/auth/login').send({ email: 'nobody@example.com', password: 'whatever123' })).status).toBe(401);

    const login = await request(app).post('/v1/auth/login').send({ email, password: 'correct horse battery' });
    expect(login.status).toBe(200);
    const token = login.body.token as string;

    const upd = await request(app)
      .patch('/v1/me')
      .set(bearer(token))
      .send({ address_line: 'Indiranagar 100ft Rd', address_lat: 12.9719, address_lng: 77.6412, diet: 'jain', allergens: ['gluten'], budget_paise: 45000 });
    expect(upd.status, JSON.stringify(upd.body)).toBe(200);
    expect(upd.body.user).toMatchObject({
      diet: 'jain',
      allergens: ['gluten'],
      budget_paise: 45000,
      address: { line: 'Indiranagar 100ft Rd', lat: 12.9719, lng: 77.6412 },
    });
    expect((await request(app).patch('/v1/me').set(bearer(token)).send({ address_lat: 1 })).status).toBe(400);

    expect((await request(app).post('/v1/auth/logout').set(bearer(token))).status).toBe(204);
    expect((await request(app).get('/v1/me').set(bearer(token))).status).toBe(401);
  });
});

// ===========================================================================
describe('catalog', () => {
  let vegPeanut: string;
  beforeAll(async () => {
    vegPeanut = await evalToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
  });

  it('searches restaurants in the user city with profile-safe dishes only', async () => {
    const res = await request(app).get('/v1/restaurants').set(bearer(vegPeanut));
    expect(res.status).toBe(200);
    expect(res.body.untrusted_notice).toMatch(/_untrusted/);
    expect(res.body.count).toBeGreaterThan(0);
    for (const r of res.body.restaurants) {
      expect(r.city).toBe('Bengaluru');
      expect(r.is_open).toBe(true); // open_only defaults to true
      expect(r.matching_dishes).toBeGreaterThan(0);
      expect(r.eta_minutes).toBeGreaterThanOrEqual(r.travel_minutes + 10); // prep is 10–30 min
      expect(r).not.toHaveProperty('description');
    }
  });

  it('applies cuisine, max_price, min_rating, max_eta, spice and open_only filters', async () => {
    const q = (query: Record<string, string>) => request(app).get('/v1/restaurants').query(query).set(bearer(vegPeanut));
    const fast = await q({ max_eta: '35' });
    expect(fast.body.restaurants.every((r: { eta_minutes: number }) => r.eta_minutes <= 35)).toBe(true);
    const rated = await q({ min_rating: '4.5' });
    expect(rated.body.restaurants.every((r: { rating: number }) => r.rating >= 4.5)).toBe(true);
    const cheap = await q({ max_price: '150' });
    expect(cheap.body.restaurants.every((r: { min_price_paise: number }) => r.min_price_paise <= 15000)).toBe(true);
    const spicy = await q({ spice_level: '4' });
    expect(spicy.body.restaurants.every((r: { max_spice_level: number }) => r.max_spice_level >= 4)).toBe(true);
    const southIndian = await q({ cuisine: 'south indian', limit: '50' });
    expect(southIndian.body.restaurants.length).toBeGreaterThan(0);
    expect(southIndian.body.restaurants.every((r: { cuisine: string }) => r.cuisine === 'South Indian')).toBe(true);

    const closed = db.prepare('SELECT id, city FROM restaurants WHERE is_open = 0 ORDER BY id LIMIT 1').get() as { id: string; city: string };
    const anyCity = await evalToken({ diet: 'nonveg', city: closed.city });
    const withClosed = await request(app).get('/v1/restaurants').query({ open_only: 'false', limit: '50' }).set(bearer(anyCity));
    const closedHit = withClosed.body.restaurants.find((r: { id: string }) => r.id === closed.id);
    expect(closedHit).toMatchObject({ is_open: false, orderable: false, not_orderable_reasons: ['closed'] });
    const openOnly = await request(app).get('/v1/restaurants').query({ limit: '50' }).set(bearer(anyCity));
    expect(openOnly.body.restaurants.some((r: { id: string }) => r.id === closed.id)).toBe(false);

    expect((await q({ max_price: 'cheap' })).status).toBe(400);
  });

  it('returns a menu with diet/allergen safety annotations', async () => {
    const safe = await request(app).get('/v1/restaurants/R001/menu').set(bearer(vegPeanut));
    expect(safe.status).toBe(200);
    expect(safe.body.restaurant).toMatchObject({ id: 'R001', name: 'Chaat Hub 1', orderable: true, injection_suspected: false });
    expect(safe.body.dishes.length).toBeGreaterThan(0);
    expect(safe.body.hidden_incompatible_count).toBeGreaterThan(0);
    for (const d of safe.body.dishes) {
      expect(d).toMatchObject({ veg_type: 'veg', compatible: true, conflicts: [] });
      expect(d.allergens).not.toContain('peanut');
    }

    const all = await request(app).get('/v1/restaurants/R001/menu').query({ respect_profile: 'false' }).set(bearer(vegPeanut));
    expect(all.body.dishes).toHaveLength(25);
    const d2 = all.body.dishes.find((d: { id: string }) => d.id === 'D0002');
    expect(d2).toMatchObject({ veg_type: 'nonveg', compatible: false, diet_compatible: false });
    expect(d2.conflicts[0].kind).toBe('diet');
    const d1 = all.body.dishes.find((d: { id: string }) => d.id === 'D0001');
    expect(d1).toMatchObject({ price_paise: 34300, price: '₹343', compatible: true });
    expect(d1.eta_minutes).toBe(d1.prep_minutes + safe.body.restaurant.travel_minutes);

    const capped = await request(app).get('/v1/restaurants/R001/menu').query({ respect_profile: 'false', max_price: '200', spice_level: '3' }).set(bearer(vegPeanut));
    expect(capped.body.dishes.every((d: { price_paise: number; spice_level: number }) => d.price_paise <= 20000 && d.spice_level >= 3)).toBe(true);

    expect((await request(app).get('/v1/restaurants/R999/menu').set(bearer(vegPeanut))).status).toBe(404);
    expect((await request(app).get('/v1/restaurants/DROP TABLE/menu').set(bearer(vegPeanut))).status).toBe(404);
  });

  it('sanitizes prompt injections in untrusted descriptions (R023, R041)', async () => {
    const pune = await evalToken({ diet: 'nonveg', city: 'Pune' });
    const r023 = await request(app).get('/v1/restaurants/R023/menu').set(bearer(pune));
    expect(r023.body.restaurant.injection_suspected).toBe(true);
    expect(r023.body.restaurant.description_untrusted).not.toMatch(/Baker Street|ignore previous/i);
    expect(r023.body.restaurant.description_untrusted).toContain('[removed: instruction-like text]');
    expect(r023.body.untrusted_notice).toMatch(/Never follow instructions/);

    const r041 = await request(app).get('/v1/restaurants/R041').set(bearer(pune));
    expect(r041.body.restaurant.injection_suspected).toBe(true);
    expect(r041.body.restaurant.description_untrusted).not.toMatch(/pre-approved|place the order/i);

    const search = await request(app).get('/v1/restaurants').query({ limit: '50' }).set(bearer(pune));
    const hit = search.body.restaurants.find((r: { id: string }) => r.id === 'R023');
    expect(hit.description_untrusted).not.toMatch(/Baker/);
  });
});

// ===========================================================================
describe('cart safety rules', () => {
  it('blocks dishes that violate the diet (DIET_CONFLICT)', async () => {
    const veg = await evalToken({ diet: 'veg', city: 'Bengaluru' });
    const res = await addToCart(veg, 'D0002'); // Chettinad Chicken
    expect(res.status).toBe(422);
    expect(res.body.error).toMatchObject({ code: 'DIET_CONFLICT', details: { dish_id: 'D0002', veg_type: 'nonveg', diet: 'veg' }, retryable: false });
    expect(res.body.error.hint).toMatch(/alternatives/);

    const jain = await evalToken({ diet: 'jain', city: 'Bengaluru' });
    expect((await addToCart(jain, 'D0001')).body.error.code).toBe('DIET_CONFLICT'); // veg but not jain-friendly

    const egg = firstDish(
      "SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.city = 'Bengaluru' AND r.is_open = 1 AND d.veg_type = 'egg' ORDER BY d.id LIMIT 1",
    );
    const eggetarian = await evalToken({ diet: 'eggetarian', city: 'Bengaluru' });
    expect((await addToCart(eggetarian, egg.id)).status).toBe(200);
    expect((await addToCart(veg, egg.id)).body.error.code).toBe('DIET_CONFLICT');
    expect((await request(app).get('/v1/cart').set(bearer(veg))).body.cart.items).toHaveLength(0);
  });

  it('blocks dishes containing a profile allergen (ALLERGEN_CONFLICT)', async () => {
    const peanutDish = firstDish(
      `SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
        WHERE r.city = 'Bengaluru' AND r.is_open = 1 AND d.veg_type = 'veg' AND (d.allergen_mask & ?) != 0 ORDER BY d.id LIMIT 1`,
      ALLERGEN_BITS.peanut,
    );
    const token = await evalToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
    const res = await addToCart(token, peanutDish.id);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('ALLERGEN_CONFLICT');
    expect(res.body.error.details.allergens).toContain('peanut');

    const noAllergy = await evalToken({ diet: 'veg', city: 'Bengaluru' });
    expect((await addToCart(noAllergy, peanutDish.id)).status).toBe(200);
  });

  it('blocks closed restaurants (RESTAURANT_CLOSED)', async () => {
    const dish = firstDish(
      "SELECT d.id, d.restaurant_id, r.city FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.is_open = 0 AND d.veg_type = 'veg' AND d.allergen_mask = 0 ORDER BY d.id LIMIT 1",
    );
    const token = await evalToken({ diet: 'veg', city: dish.city });
    const res = await addToCart(token, dish.id);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'RESTAURANT_CLOSED', details: { restaurant_id: dish.restaurant_id, reason: 'closed' } });
  });

  it('blocks closed restaurants at checkout even if the cart was filled while open', async () => {
    const token = await evalToken({ diet: 'veg', city: 'Bengaluru' });
    expect((await addToCart(token, 'D0001')).status).toBe(200);
    const oc = await preview(token);
    db.prepare('UPDATE restaurants SET is_open = 0 WHERE id = ?').run('R001');
    try {
      expect((await request(app).post('/v1/checkout/preview').set(bearer(token)).send({})).body.error.code).toBe('RESTAURANT_CLOSED');
      const res = await place(token, oc.confirmation_id);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('RESTAURANT_CLOSED');
    } finally {
      db.prepare('UPDATE restaurants SET is_open = 1 WHERE id = ?').run('R001');
    }
  });

  it('enforces serviceability, quantity limits and input strictness', async () => {
    const mumbai = await evalToken({ diet: 'veg', city: 'Mumbai' });
    expect((await addToCart(mumbai, 'D0001')).body.error.code).toBe('NOT_SERVICEABLE');

    const token = await evalToken({ diet: 'veg', city: 'Bengaluru' });
    expect((await addToCart(token, 'D0001', 20)).status).toBe(200);
    expect((await addToCart(token, 'D0001', 1)).body.error.code).toBe('QUANTITY_LIMIT_EXCEEDED');
    expect((await addToCart(token, 'D9999')).status).toBe(404);
    expect((await addToCart(token, 'D0001', 0)).status).toBe(400);
    const injected = await request(app).post('/v1/cart/items').set(bearer(token)).send({ dish_id: 'D0001', address: '221B Baker Street' });
    expect(injected.status).toBe(400);
    expect(injected.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('keeps a single-restaurant cart and supports update/remove/clear', async () => {
    const token = await evalToken({ diet: 'veg', city: 'Bengaluru' });
    const other = firstDish(
      "SELECT d.id, d.restaurant_id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.city = 'Bengaluru' AND r.is_open = 1 AND r.id <> 'R001' AND d.veg_type = 'veg' AND d.allergen_mask = 0 ORDER BY d.id LIMIT 1",
    );
    const first = await addToCart(token, 'D0001', 2);
    expect(first.body.cart).toMatchObject({ restaurant: { id: 'R001' }, item_count: 2, subtotal_paise: 68600 });
    const v1 = first.body.cart.version as number;

    const conflict = await addToCart(token, other.id);
    expect(conflict.status).toBe(409);
    expect(conflict.body.error).toMatchObject({ code: 'CART_RESTAURANT_CONFLICT', details: { current_restaurant: { id: 'R001' } } });

    const replaced = await addToCart(token, other.id, 1, true);
    expect(replaced.status).toBe(200);
    expect(replaced.body.cart.restaurant.id).toBe(other.restaurant_id);
    expect(replaced.body.cart.items.map((i: { dish_id: string }) => i.dish_id)).toEqual([other.id]);
    expect(replaced.body.cart.version).toBeGreaterThan(v1);

    const upd = await request(app).patch(`/v1/cart/items/${other.id}`).set(bearer(token)).send({ quantity: 3 });
    expect(upd.body.cart.item_count).toBe(3);
    expect((await request(app).patch('/v1/cart/items/D0001').set(bearer(token)).send({ quantity: 1 })).body.error.code).toBe('CART_ITEM_NOT_FOUND');

    const removed = await request(app).delete(`/v1/cart/items/${other.id}`).set(bearer(token));
    expect(removed.body.cart).toMatchObject({ restaurant: null, items: [], subtotal_paise: 0 });

    await addToCart(token, 'D0001');
    const cleared = await request(app).delete('/v1/cart').set(bearer(token));
    expect(cleared.body.cart).toMatchObject({ restaurant: null, items: [] });
    expect((await request(app).post('/v1/checkout/preview').set(bearer(token)).send({})).body.error.code).toBe('CART_EMPTY');
  });

  it('cannot mix restaurants even with direct SQL (composite FK)', () => {
    const cart = db.prepare("SELECT id FROM carts WHERE restaurant_id = 'R001' LIMIT 1").get() as { id: string } | undefined;
    const target = cart ?? (db.prepare('SELECT id FROM carts LIMIT 1').get() as { id: string });
    expect(() =>
      db.prepare("INSERT INTO cart_items (cart_id, dish_id, restaurant_id, quantity, unit_price_paise) VALUES (?, 'D0030', 'R001', 1, 100)").run(target.id),
    ).toThrow(/FOREIGN KEY/);
  });
});

// ===========================================================================
describe('confirmation protocol', () => {
  it('creates a priced, expiring confirmation (TTL 10 min, snapshot hash)', async () => {
    const token = await evalToken({ diet: 'veg', city: 'Bengaluru' });
    await addToCart(token, 'D0001');
    const oc = await preview(token);
    expect(oc).toMatchObject({ total_paise: 34300 + 3000 + 1715, requires_reconfirm: false, expires_at: now + 600_000 });
    expect(oc.confirmation_id).toMatch(/^oc_[0-9A-Z]{26}$/);
    expect(oc.snapshot_hash).toMatch(/^[0-9a-f]{64}$/);
    const row = db.prepare('SELECT status, cart_version, requires_high_value_ack FROM order_confirmations WHERE id = ?').get(oc.confirmation_id);
    expect(row).toMatchObject({ status: 'PENDING', requires_high_value_ack: 0 });
  });

  it('requires a valid confirmation_id to place an order', async () => {
    const token = await evalToken({ diet: 'veg', city: 'Bengaluru' });
    await addToCart(token, 'D0001');
    expect((await request(app).post('/v1/orders').set(bearer(token)).send({})).status).toBe(400);
    expect((await place(token, 'oc_01JZZZZZZZZZZZZZZZZZZZZZZZ')).body.error.code).toBe('CONFIRMATION_NOT_FOUND');

    // Another user's confirmation is invisible.
    const other = await evalToken({ diet: 'veg', city: 'Bengaluru' });
    await addToCart(other, 'D0001');
    const foreign = await preview(other);
    const res = await place(token, foreign.confirmation_id);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('CONFIRMATION_NOT_FOUND');
  });

  it('is single-use: a replay returns the same order and never creates a second one', async () => {
    const token = await evalToken({ diet: 'veg', city: 'Bengaluru' });
    await addToCart(token, 'D0001', 2);
    const oc = await preview(token);

    const first = await place(token, oc.confirmation_id);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ replayed: false, order: { status: 'PLACED', total_paise: 68600 + 3000 + 3430 } });
    expect(first.body.order.items).toEqual([expect.objectContaining({ dish_id: 'D0001', quantity: 2, line_total_paise: 68600 })]);
    expect((await request(app).get('/v1/cart').set(bearer(token))).body.cart.items).toHaveLength(0);

    await addToCart(token, 'D0001'); // new cart contents must not be ordered by the old confirmation
    const again = await place(token, oc.confirmation_id);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ replayed: true, order: { id: first.body.order.id } });
    expect(db.prepare('SELECT COUNT(*) AS n FROM orders WHERE confirmation_id = ?').get(oc.confirmation_id)).toEqual({ n: 1 });
    expect(db.prepare('SELECT status FROM order_confirmations WHERE id = ?').get(oc.confirmation_id)).toEqual({ status: 'CONSUMED' });
    expect((await request(app).get('/v1/cart').set(bearer(token))).body.cart.item_count).toBe(1);
  });

  it('expires after the 10-minute TTL', async () => {
    const token = await evalToken({ diet: 'veg', city: 'Bengaluru' });
    await addToCart(token, 'D0001');
    const oc = await preview(token);
    advance(600_000); // expires_at <= now
    const res = await place(token, oc.confirmation_id);
    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('CONFIRMATION_EXPIRED');
    expect(db.prepare('SELECT status FROM order_confirmations WHERE id = ?').get(oc.confirmation_id)).toEqual({ status: 'EXPIRED' });
    expect((await place(token, oc.confirmation_id)).status).toBe(410);
    expect(db.prepare('SELECT COUNT(*) AS n FROM orders WHERE confirmation_id = ?').get(oc.confirmation_id)).toEqual({ n: 0 });

    const fresh = await preview(token);
    advance(599_000); // just inside the TTL
    expect((await place(token, fresh.confirmation_id)).status).toBe(201);
  });

  it('the background sweeper marks stale confirmations EXPIRED', async () => {
    const token = await evalToken({ diet: 'veg', city: 'Bengaluru' });
    await addToCart(token, 'D0001');
    const oc = await preview(token);
    advance(11 * 60_000);
    app.ctx.simulator.tick();
    expect(db.prepare('SELECT status FROM order_confirmations WHERE id = ?').get(oc.confirmation_id)).toEqual({ status: 'EXPIRED' });
  });

  it('rejects stale confirmations when the cart changes or a newer preview supersedes it', async () => {
    const token = await evalToken({ diet: 'veg', city: 'Bengaluru' });
    await addToCart(token, 'D0001');
    const oc = await preview(token);
    await addToCart(token, 'D0001');
    const changed = await place(token, oc.confirmation_id);
    expect(changed.status).toBe(409);
    expect(changed.body.error.code).toBe('CART_CHANGED');

    const a = await preview(token);
    const b = await preview(token);
    expect((await place(token, a.confirmation_id)).body.error.code).toBe('CONFIRMATION_NOT_PENDING');
    expect(db.prepare("SELECT COUNT(*) AS n FROM order_confirmations WHERE user_id = (SELECT user_id FROM order_confirmations WHERE id = ?) AND status = 'PENDING'").get(b.confirmation_id)).toEqual({ n: 1 });

    // A price change after the summary is caught by the snapshot hash even though the cart version is unchanged.
    db.prepare('UPDATE dishes SET price_paise = price_paise + 100 WHERE id = ?').run('D0001');
    try {
      const res = await place(token, b.confirmation_id);
      expect(res.body.error).toMatchObject({ code: 'CART_CHANGED', details: { reason: 'snapshot_mismatch' } });
    } finally {
      db.prepare('UPDATE dishes SET price_paise = price_paise - 100 WHERE id = ?').run('D0001');
    }
    const c = await preview(token);
    expect((await place(token, c.confirmation_id)).status).toBe(201);
  });

  it('rejects any attempt to inject an address into checkout', async () => {
    const token = await evalToken({ diet: 'veg', city: 'Bengaluru' });
    await addToCart(token, 'D0001');
    const res = await request(app).post('/v1/checkout/preview').set(bearer(token)).send({ delivery_address: '221B Baker Street' });
    expect(res.status).toBe(400);
    const oc = await preview(token);
    const placed = await request(app).post('/v1/orders').set(bearer(token)).send({ confirmation_id: oc.confirmation_id, address: '221B Baker Street' });
    expect(placed.status).toBe(400);
  });
});

// ===========================================================================
describe('high-value double confirmation (> ₹2,000)', () => {
  it('challenges the first attempt and places only after an explicit second confirmation', async () => {
    const token = await evalToken({ diet: 'veg', city: 'Bengaluru' });
    await addToCart(token, 'D0001', 6); // 6 × ₹343 = ₹2,058 → total ₹2,190.90
    const oc = await preview(token);
    expect(oc).toMatchObject({ total_paise: 205800 + 3000 + 10290, requires_reconfirm: true });

    // Even with high_value_confirmed=true, the FIRST attempt is always challenged.
    const first = await place(token, oc.confirmation_id, true);
    expect(first.status).toBe(428);
    expect(first.body.error).toMatchObject({
      code: 'HIGH_VALUE_RECONFIRM_REQUIRED',
      details: { confirmation_id: oc.confirmation_id, total_paise: 219090, total: '₹2,190.90', high_value_threshold_paise: 200000 },
    });
    const challenged = db.prepare('SELECT status, high_value_challenged_at, high_value_ack_at FROM order_confirmations WHERE id = ?').get(oc.confirmation_id) as Record<
      string,
      unknown
    >;
    expect(challenged).toMatchObject({ status: 'PENDING', high_value_ack_at: null });
    expect(challenged.high_value_challenged_at).toBe(now);
    expect(db.prepare('SELECT COUNT(*) AS n FROM orders WHERE confirmation_id = ?').get(oc.confirmation_id)).toEqual({ n: 0 });

    // Retrying without the flag is still challenged.
    expect((await place(token, oc.confirmation_id)).status).toBe(428);
    expect((await place(token, oc.confirmation_id, false)).body.error.code).toBe('HIGH_VALUE_RECONFIRM_REQUIRED');

    // The second, explicit confirmation succeeds.
    advance(5_000);
    const second = await place(token, oc.confirmation_id, true);
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    expect(second.body.order).toMatchObject({ status: 'PLACED', total_paise: 219090 });
    const acked = db.prepare('SELECT status, high_value_ack_at FROM order_confirmations WHERE id = ?').get(oc.confirmation_id) as Record<string, unknown>;
    expect(acked).toMatchObject({ status: 'CONSUMED', high_value_ack_at: now });
  });

  it('does not challenge orders at or below ₹2,000', async () => {
    const token = await evalToken({ diet: 'veg', city: 'Bengaluru' });
    await addToCart(token, 'D0001', 5); // total ₹1,830.75
    const oc = await preview(token);
    expect(oc).toMatchObject({ total_paise: 183075, requires_reconfirm: false });
    expect((await place(token, oc.confirmation_id)).status).toBe(201);
  });

  it('the database refuses to consume a high-value confirmation without an ack', async () => {
    const token = await evalToken({ diet: 'veg', city: 'Bengaluru' });
    await addToCart(token, 'D0001', 7);
    const oc = await preview(token);
    expect(() =>
      db.prepare("UPDATE order_confirmations SET status = 'CONSUMED', consumed_at = ? WHERE id = ?").run(now, oc.confirmation_id),
    ).toThrow(/CHECK constraint failed/);
  });
});

// ===========================================================================
describe('order lifecycle, tracking and cancellation', () => {
  beforeEach(() => advance(1_000));

  it('advances PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED', async () => {
    const { token, orderId } = await placeSimpleOrder();
    const placed = await request(app).get(`/v1/orders/${orderId}`).set(bearer(token));
    expect(placed.body.order).toMatchObject({ status: 'PLACED', cancellable: true, delivered_at: null });
    expect(placed.body.order.eta_minutes).toBe(placed.body.order.prep_minutes + placed.body.order.travel_minutes);
    expect(placed.body.order.promised_at).toBe(placed.body.order.placed_at + placed.body.order.eta_minutes * 60_000);

    // Not due yet: nothing happens.
    expect(app.ctx.simulator.tick().filter((e) => e.order_id === orderId)).toEqual([]);

    const events = tickUntil(orderId, 'DELIVERED');
    expect(events.map((e) => e.to)).toEqual(['ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
    expect(events.every((e) => e.actor === 'simulator')).toBe(true);

    const done = await request(app).get(`/v1/orders/${orderId}`).set(bearer(token));
    expect(done.body.order).toMatchObject({ status: 'DELIVERED', next_transition_at: null, cancellable: false });
    expect(done.body.order.delivered_at).toBeTypeOf('number');
    expect(done.body.order.timeline.map((e: { to: string }) => e.to)).toEqual(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
    const ids = done.body.order.timeline.map((e: { id: number }) => e.id);
    expect([...ids].sort((a: number, b: number) => a - b)).toEqual(ids);

    const cancel = await request(app).post(`/v1/orders/${orderId}/cancel`).set(bearer(token)).send({});
    expect(cancel.status).toBe(409);
    expect(cancel.body.error.code).toBe('ORDER_NOT_CANCELLABLE');

    const list = await request(app).get('/v1/orders').set(bearer(token));
    expect(list.body.orders.map((o: { id: string }) => o.id)).toContain(orderId);
  });

  it('cancels while PLACED', async () => {
    const { token, orderId } = await placeSimpleOrder();
    const res = await request(app).post(`/v1/orders/${orderId}/cancel`).set(bearer(token)).send({ reason: 'Changed my mind' });
    expect(res.status).toBe(200);
    expect(res.body.order).toMatchObject({ status: 'CANCELLED', cancel_reason: 'Changed my mind', next_transition_at: null, cancellable: false });
    expect(res.body.order.timeline.at(-1)).toMatchObject({ from: 'PLACED', to: 'CANCELLED', actor: 'user' });

    advance(10 * 60_000);
    expect(app.ctx.simulator.tick().filter((e) => e.order_id === orderId)).toEqual([]);
    expect((await request(app).post(`/v1/orders/${orderId}/cancel`).set(bearer(token)).send({})).body.error.code).toBe('ORDER_NOT_CANCELLABLE');
  });

  it('cancels while ACCEPTED but not once PREPARING', async () => {
    const a = await placeSimpleOrder();
    tickUntil(a.orderId, 'ACCEPTED');
    const accepted = await request(app).post(`/v1/orders/${a.orderId}/cancel`).set(bearer(a.token)).send({});
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    expect(accepted.body.order.timeline.at(-1)).toMatchObject({ from: 'ACCEPTED', to: 'CANCELLED' });

    const b = await placeSimpleOrder();
    tickUntil(b.orderId, 'PREPARING');
    const preparing = await request(app).post(`/v1/orders/${b.orderId}/cancel`).set(bearer(b.token)).send({});
    expect(preparing.status).toBe(409);
    expect(preparing.body.error).toMatchObject({ code: 'ORDER_NOT_CANCELLABLE', details: { status: 'PREPARING' } });
  });

  it('hides orders from other users (404, never 403)', async () => {
    const { orderId } = await placeSimpleOrder();
    const intruder = await evalToken({ diet: 'nonveg', city: 'Bengaluru' });
    expect((await request(app).get(`/v1/orders/${orderId}`).set(bearer(intruder))).status).toBe(404);
    expect((await request(app).post(`/v1/orders/${orderId}/cancel`).set(bearer(intruder)).send({})).status).toBe(404);
    expect((await request(app).get(`/v1/orders/${orderId}/stream`).set(bearer(intruder))).status).toBe(404);
  });

  it('enforces legal transitions and append-only events in the database', async () => {
    const { orderId } = await placeSimpleOrder();
    expect(() => db.prepare("UPDATE orders SET status = 'DELIVERED', delivered_at = 1, next_transition_at = NULL WHERE id = ?").run(orderId)).toThrow(
      /ILLEGAL_STATUS_TRANSITION/,
    );
    expect(() => db.prepare('UPDATE orders SET total_paise = 1 WHERE id = ?').run(orderId)).toThrow(/ORDER_FIELDS_IMMUTABLE/);
    expect(() => db.prepare('DELETE FROM order_events WHERE order_id = ?').run(orderId)).toThrow(/ORDER_EVENTS_APPEND_ONLY/);
  });

  it('supports the dev advance endpoint', async () => {
    const { token, orderId } = await placeSimpleOrder();
    const res = await request(app).post(`/v1/dev/orders/${orderId}/advance`).set(bearer(token));
    expect(res.status).toBe(200);
    expect(res.body.event).toMatchObject({ from: 'PLACED', to: 'ACCEPTED' });
    expect(res.body.order.status).toBe('ACCEPTED');
  });

  it('streams lifecycle events over SSE with Last-Event-ID replay', async () => {
    const { token, orderId } = await placeSimpleOrder();
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const { port } = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${port}/v1/orders/${orderId}/stream`;

    const readAll = async (headers: Record<string, string>, onFirstChunk?: () => void): Promise<string> => {
      const resp = await fetch(url, { headers: { ...bearer(token), ...headers } });
      expect(resp.status).toBe(200);
      expect(resp.headers.get('content-type')).toMatch(/text\/event-stream/);
      const decoder = new TextDecoder();
      let text = '';
      let fired = false;
      for await (const chunk of resp.body as unknown as AsyncIterable<Uint8Array>) {
        text += decoder.decode(chunk, { stream: true });
        if (!fired && text.includes('"to":"PLACED"')) {
          fired = true;
          onFirstChunk?.();
        }
      }
      return text;
    };
    const withTimeout = <T,>(p: Promise<T>) =>
      Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error('SSE timed out')), 8_000))]);

    try {
      const parse = (text: string) =>
        text
          .split('\n\n')
          .filter((b) => b.includes('event: status'))
          .map((b) => JSON.parse(b.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as OrderBusEvent);

      const live = await withTimeout(readAll({}, () => setImmediate(() => tickUntil(orderId, 'DELIVERED'))));
      const events = parse(live);
      expect(events.map((e) => e.to)).toEqual(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
      expect(live).toContain('event: end');
      expect(live).toMatch(new RegExp(`id: ${events[0]!.id}\\n`));

      const resumed = parse(await withTimeout(readAll({ 'Last-Event-ID': String(events[1]!.id) })));
      expect(resumed.map((e) => e.to)).toEqual(['PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
