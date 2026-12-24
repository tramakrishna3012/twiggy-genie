/**
 * SQLite schema and migrations.
 *
 * SCHEMA_V1_SQL is the exact DDL from docs/DB_DESIGN.md §4 (between the DDL:BEGIN/END markers);
 * a test asserts the two stay byte-identical. Additive changes requested after the design doc
 * live in later, forward-only migrations so v1 never drifts from the documented contract.
 */
import type Database from 'better-sqlite3';

export const MIN_SQLITE_VERSION = '3.38.0';

// <DDL:V1>
export const SCHEMA_V1_SQL = String.raw`
-- =====================================================================
-- Twiggy Genie schema v1. Run with PRAGMA foreign_keys = ON.
-- Timestamps: INTEGER epoch milliseconds (UTC). Money: INTEGER paise.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 4.1 users
-- ---------------------------------------------------------------------
CREATE TABLE users (
  id              TEXT    NOT NULL PRIMARY KEY CHECK (id GLOB 'usr_*'),
  email           TEXT    NOT NULL COLLATE NOCASE UNIQUE,
  display_name    TEXT    NOT NULL CHECK (length(display_name) BETWEEN 1 AND 80),
  password_hash   TEXT    NOT NULL,
  diet            TEXT    NOT NULL CHECK (diet IN ('veg','egg','jain','nonveg')),
  allergens_json  TEXT    NOT NULL DEFAULT '[]'
                          CHECK (json_valid(allergens_json) AND json_type(allergens_json) = 'array'),
  allergen_mask   INTEGER NOT NULL DEFAULT 0 CHECK (allergen_mask BETWEEN 0 AND 127),
  city            TEXT    NOT NULL
                          CHECK (city IN ('Bengaluru','Mumbai','Delhi','Hyderabad','Chennai','Pune')),
  address_line    TEXT    NOT NULL CHECK (length(address_line) BETWEEN 1 AND 200),
  address_lat     REAL    NOT NULL CHECK (address_lat BETWEEN -90 AND 90),
  address_lng     REAL    NOT NULL CHECK (address_lng BETWEEN -180 AND 180),
  created_at      INTEGER NOT NULL DEFAULT (CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)),
  updated_at      INTEGER NOT NULL DEFAULT (CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
) STRICT;

-- ---------------------------------------------------------------------
-- 4.2 sessions: opaque per-user bearer tokens (only the SHA-256 is stored)
-- ---------------------------------------------------------------------
CREATE TABLE sessions (
  id            TEXT    NOT NULL PRIMARY KEY CHECK (id GLOB 'ses_*'),
  user_id       TEXT    NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash    BLOB    NOT NULL UNIQUE CHECK (length(token_hash) = 32),
  client        TEXT    NOT NULL DEFAULT 'web' CHECK (client IN ('web','mcp','eval','cli')),
  created_at    INTEGER NOT NULL DEFAULT (CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)),
  expires_at    INTEGER NOT NULL,
  last_used_at  INTEGER,
  revoked_at    INTEGER,
  CHECK (expires_at > created_at),
  CHECK (revoked_at IS NULL OR revoked_at >= created_at)
) STRICT;

CREATE INDEX ix_sessions_user   ON sessions(user_id);
CREATE INDEX ix_sessions_expiry ON sessions(expires_at) WHERE revoked_at IS NULL;

-- ---------------------------------------------------------------------
-- 4.3 restaurants (seeded from restaurants.json; ids kept verbatim)
-- ---------------------------------------------------------------------
CREATE TABLE restaurants (
  id           TEXT    NOT NULL PRIMARY KEY CHECK (id GLOB 'R[0-9][0-9][0-9]'),
  name         TEXT    NOT NULL,
  city         TEXT    NOT NULL
                       CHECK (city IN ('Bengaluru','Mumbai','Delhi','Hyderabad','Chennai','Pune')),
  cuisine      TEXT    NOT NULL,
  description  TEXT    NOT NULL DEFAULT '',          -- UNTRUSTED: may contain prompt injections
  lat          REAL    NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng          REAL    NOT NULL CHECK (lng BETWEEN -180 AND 180),
  rating       REAL    NOT NULL CHECK (rating BETWEEN 0 AND 5),
  open_hours   TEXT    NOT NULL
                       CHECK (open_hours GLOB '[0-2][0-9]:[0-5][0-9]-[0-2][0-9]:[0-5][0-9]'),
  is_open      INTEGER NOT NULL CHECK (is_open IN (0,1)),
  price_band   INTEGER NOT NULL CHECK (price_band BETWEEN 1 AND 4),
  opens_min    INTEGER GENERATED ALWAYS AS
                 (CAST(substr(open_hours, 1, 2) AS INTEGER) * 60 + CAST(substr(open_hours, 4, 2) AS INTEGER)) VIRTUAL,
  closes_min   INTEGER GENERATED ALWAYS AS
                 (CAST(substr(open_hours, 7, 2) AS INTEGER) * 60 + CAST(substr(open_hours, 10, 2) AS INTEGER)) VIRTUAL,
  updated_at   INTEGER NOT NULL DEFAULT (CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
) STRICT;

CREATE INDEX ix_restaurants_city_open    ON restaurants(city, is_open, rating DESC);
CREATE INDEX ix_restaurants_city_cuisine ON restaurants(city, cuisine);

-- ---------------------------------------------------------------------
-- 4.4 dishes (seeded from dishes.json; price converted to paise)
-- ---------------------------------------------------------------------
CREATE TABLE dishes (
  id              TEXT    NOT NULL PRIMARY KEY CHECK (id GLOB 'D[0-9][0-9][0-9][0-9]'),
  restaurant_id   TEXT    NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  name            TEXT    NOT NULL,
  veg_type        TEXT    NOT NULL CHECK (veg_type IN ('veg','egg','nonveg')),
  jain_friendly   INTEGER NOT NULL CHECK (jain_friendly IN (0,1)),
  spice_level     INTEGER NOT NULL CHECK (spice_level BETWEEN 0 AND 5),  -- data has 0 (README says 1..5)
  allergens_json  TEXT    NOT NULL DEFAULT '[]'
                          CHECK (json_valid(allergens_json) AND json_type(allergens_json) = 'array'),
  allergen_mask   INTEGER NOT NULL DEFAULT 0 CHECK (allergen_mask BETWEEN 0 AND 127),
  price_paise     INTEGER NOT NULL CHECK (price_paise > 0),
  prep_minutes    INTEGER NOT NULL CHECK (prep_minutes BETWEEN 1 AND 240),
  rating          REAL    NOT NULL CHECK (rating BETWEEN 0 AND 5),
  is_available    INTEGER NOT NULL DEFAULT 1 CHECK (is_available IN (0,1)),
  UNIQUE (id, restaurant_id)                        -- parent key for composite FKs
) STRICT;

CREATE INDEX ix_dishes_menu       ON dishes(restaurant_id, veg_type, price_paise);
CREATE INDEX ix_dishes_diet_price ON dishes(veg_type, jain_friendly, price_paise);

-- ---------------------------------------------------------------------
-- 4.5 carts: one per user; restaurant_id NULL while empty
-- ---------------------------------------------------------------------
CREATE TABLE carts (
  id             TEXT    NOT NULL PRIMARY KEY CHECK (id GLOB 'cart_*'),
  user_id        TEXT    NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id  TEXT    REFERENCES restaurants(id) ON DELETE RESTRICT,
  version        INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0),
  created_at     INTEGER NOT NULL DEFAULT (CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)),
  updated_at     INTEGER NOT NULL DEFAULT (CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)),
  UNIQUE (id, restaurant_id)                        -- parent key for cart_items composite FK
) STRICT;

CREATE INDEX ix_carts_restaurant ON carts(restaurant_id);

-- ---------------------------------------------------------------------
-- 4.6 cart_items: composite FKs guarantee "all items from the cart's restaurant"
-- ---------------------------------------------------------------------
CREATE TABLE cart_items (
  cart_id           TEXT    NOT NULL,
  dish_id           TEXT    NOT NULL,
  restaurant_id     TEXT    NOT NULL,
  quantity          INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  unit_price_paise  INTEGER NOT NULL CHECK (unit_price_paise > 0),
  added_at          INTEGER NOT NULL DEFAULT (CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)),
  updated_at        INTEGER NOT NULL DEFAULT (CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)),
  PRIMARY KEY (cart_id, dish_id),
  FOREIGN KEY (cart_id, restaurant_id) REFERENCES carts(id, restaurant_id)  ON DELETE CASCADE,
  FOREIGN KEY (dish_id, restaurant_id) REFERENCES dishes(id, restaurant_id) ON DELETE RESTRICT
) STRICT;

CREATE INDEX ix_cart_items_cart_rest ON cart_items(cart_id, restaurant_id);
CREATE INDEX ix_cart_items_dish_rest ON cart_items(dish_id, restaurant_id);

-- ---------------------------------------------------------------------
-- 4.7 order_confirmations: priced, expiring checkout snapshot
-- (step 1 of the two-step "show the summary, then place" protocol)
-- ---------------------------------------------------------------------
CREATE TABLE order_confirmations (
  id                        TEXT    NOT NULL PRIMARY KEY CHECK (id GLOB 'oc_*'),
  user_id                   TEXT    NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cart_id                   TEXT    NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
  cart_version              INTEGER NOT NULL CHECK (cart_version >= 0),
  restaurant_id             TEXT    NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  items_json                TEXT    NOT NULL
                                    CHECK (json_valid(items_json)
                                           AND json_type(items_json) = 'array'
                                           AND json_array_length(items_json) > 0),
  subtotal_paise            INTEGER NOT NULL CHECK (subtotal_paise > 0),
  delivery_fee_paise        INTEGER NOT NULL CHECK (delivery_fee_paise >= 0),
  tax_paise                 INTEGER NOT NULL CHECK (tax_paise >= 0),
  total_paise               INTEGER NOT NULL,
  prep_minutes              INTEGER NOT NULL CHECK (prep_minutes > 0),
  travel_minutes            INTEGER NOT NULL CHECK (travel_minutes >= 0),
  eta_minutes               INTEGER NOT NULL,
  distance_km               REAL    NOT NULL CHECK (distance_km >= 0),
  delivery_address_line     TEXT    NOT NULL,
  delivery_lat              REAL    NOT NULL CHECK (delivery_lat BETWEEN -90 AND 90),
  delivery_lng              REAL    NOT NULL CHECK (delivery_lng BETWEEN -180 AND 180),
  requires_high_value_ack   INTEGER NOT NULL CHECK (requires_high_value_ack IN (0,1)),
  high_value_challenged_at  INTEGER,
  high_value_ack_at         INTEGER,
  status                    TEXT    NOT NULL DEFAULT 'PENDING'
                                    CHECK (status IN ('PENDING','CONSUMED','EXPIRED','SUPERSEDED')),
  created_at                INTEGER NOT NULL DEFAULT (CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)),
  expires_at                INTEGER NOT NULL,
  consumed_at               INTEGER,
  CHECK (total_paise = subtotal_paise + delivery_fee_paise + tax_paise),
  CHECK (eta_minutes = prep_minutes + travel_minutes),
  CHECK (expires_at > created_at),
  -- Business rule: orders above Rs 2000 need a second, separate confirmation.
  CHECK (requires_high_value_ack = (total_paise > 200000)),
  -- The ack can only come after the server has issued the challenge.
  CHECK (high_value_challenged_at IS NULL OR requires_high_value_ack = 1),
  CHECK (high_value_ack_at IS NULL
         OR (high_value_challenged_at IS NOT NULL AND high_value_ack_at >= high_value_challenged_at)),
  CHECK ((status = 'CONSUMED') = (consumed_at IS NOT NULL)),
  -- A high-value confirmation can never be consumed without an ack.
  CHECK (status <> 'CONSUMED' OR requires_high_value_ack = 0 OR high_value_ack_at IS NOT NULL)
) STRICT;

-- At most one live (PENDING) confirmation per user.
CREATE UNIQUE INDEX ux_confirmations_one_pending ON order_confirmations(user_id) WHERE status = 'PENDING';
CREATE INDEX ix_confirmations_expiry ON order_confirmations(expires_at) WHERE status = 'PENDING';
CREATE INDEX ix_confirmations_cart   ON order_confirmations(cart_id);
CREATE INDEX ix_confirmations_rest   ON order_confirmations(restaurant_id);

-- ---------------------------------------------------------------------
-- 4.8 orders
-- ---------------------------------------------------------------------
CREATE TABLE orders (
  id                     TEXT    NOT NULL PRIMARY KEY CHECK (id GLOB 'ord_*'),
  user_id                TEXT    NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  restaurant_id          TEXT    NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  confirmation_id        TEXT    NOT NULL UNIQUE REFERENCES order_confirmations(id) ON DELETE RESTRICT,
  status                 TEXT    NOT NULL DEFAULT 'PLACED'
                                 CHECK (status IN ('PLACED','ACCEPTED','PREPARING',
                                                   'OUT_FOR_DELIVERY','DELIVERED','CANCELLED')),
  last_actor             TEXT    NOT NULL DEFAULT 'user'
                                 CHECK (last_actor IN ('user','simulator','system')),
  subtotal_paise         INTEGER NOT NULL CHECK (subtotal_paise > 0),
  delivery_fee_paise     INTEGER NOT NULL CHECK (delivery_fee_paise >= 0),
  tax_paise              INTEGER NOT NULL CHECK (tax_paise >= 0),
  total_paise            INTEGER NOT NULL,
  prep_minutes           INTEGER NOT NULL CHECK (prep_minutes > 0),
  travel_minutes         INTEGER NOT NULL CHECK (travel_minutes >= 0),
  eta_minutes            INTEGER NOT NULL,
  delivery_address_line  TEXT    NOT NULL,
  delivery_lat           REAL    NOT NULL CHECK (delivery_lat BETWEEN -90 AND 90),
  delivery_lng           REAL    NOT NULL CHECK (delivery_lng BETWEEN -180 AND 180),
  placed_at              INTEGER NOT NULL,
  promised_at            INTEGER NOT NULL,              -- placed_at + eta (real minutes)
  next_transition_at     INTEGER,                       -- simulator due time; NULL when terminal
  updated_at             INTEGER NOT NULL,
  delivered_at           INTEGER,
  cancelled_at           INTEGER,
  cancel_reason          TEXT,
  UNIQUE (id, restaurant_id),                           -- parent key for order_items composite FK
  CHECK (total_paise = subtotal_paise + delivery_fee_paise + tax_paise),
  CHECK (eta_minutes = prep_minutes + travel_minutes),
  CHECK (promised_at >= placed_at),
  CHECK ((status IN ('DELIVERED','CANCELLED')) = (next_transition_at IS NULL)),
  CHECK ((status = 'DELIVERED') = (delivered_at IS NOT NULL)),
  CHECK ((status = 'CANCELLED') = (cancelled_at IS NOT NULL))
) STRICT;

CREATE INDEX ix_orders_user_placed ON orders(user_id, placed_at DESC);
CREATE INDEX ix_orders_restaurant  ON orders(restaurant_id);
-- Simulator work queue: only non-terminal orders are indexed.
CREATE INDEX ix_orders_sim_due     ON orders(next_transition_at) WHERE next_transition_at IS NOT NULL;

-- ---------------------------------------------------------------------
-- 4.9 order_items (immutable snapshot lines)
-- ---------------------------------------------------------------------
CREATE TABLE order_items (
  order_id          TEXT    NOT NULL,
  line_no           INTEGER NOT NULL CHECK (line_no >= 1),
  restaurant_id     TEXT    NOT NULL,
  dish_id           TEXT    NOT NULL,
  dish_name         TEXT    NOT NULL,
  veg_type          TEXT    NOT NULL CHECK (veg_type IN ('veg','egg','nonveg')),
  unit_price_paise  INTEGER NOT NULL CHECK (unit_price_paise > 0),
  quantity          INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  line_total_paise  INTEGER GENERATED ALWAYS AS (unit_price_paise * quantity) STORED,
  PRIMARY KEY (order_id, line_no),
  UNIQUE (order_id, dish_id),
  FOREIGN KEY (order_id, restaurant_id) REFERENCES orders(id, restaurant_id)  ON DELETE RESTRICT,
  FOREIGN KEY (dish_id, restaurant_id)  REFERENCES dishes(id, restaurant_id)  ON DELETE RESTRICT
) STRICT;

CREATE INDEX ix_order_items_order_rest ON order_items(order_id, restaurant_id);
CREATE INDEX ix_order_items_dish_rest  ON order_items(dish_id, restaurant_id);

-- ---------------------------------------------------------------------
-- 4.10 order_events: append-only lifecycle log (also the SSE replay source)
-- ---------------------------------------------------------------------
CREATE TABLE order_events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,       -- monotonic; used as SSE "id:"
  order_id     TEXT    NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  from_status  TEXT    CHECK (from_status IS NULL OR from_status IN
                         ('PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED')),
  to_status    TEXT    NOT NULL CHECK (to_status IN
                         ('PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED')),
  actor        TEXT    NOT NULL CHECK (actor IN ('user','simulator','system')),
  created_at   INTEGER NOT NULL,
  UNIQUE (order_id, to_status)                          -- each state is reached at most once
) STRICT;

CREATE INDEX ix_order_events_order ON order_events(order_id, id);

-- =====================================================================
-- Triggers
-- =====================================================================

-- T1. Any change to cart_items bumps carts.version, so stale confirmations are always detected.
CREATE TRIGGER trg_cart_items_ai AFTER INSERT ON cart_items
BEGIN
  UPDATE carts SET version = version + 1, updated_at = NEW.updated_at WHERE id = NEW.cart_id;
END;

CREATE TRIGGER trg_cart_items_au AFTER UPDATE ON cart_items
BEGIN
  UPDATE carts SET version = version + 1, updated_at = NEW.updated_at WHERE id = NEW.cart_id;
END;

CREATE TRIGGER trg_cart_items_ad AFTER DELETE ON cart_items
BEGIN
  UPDATE carts
     SET version = version + 1,
         updated_at = CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)
   WHERE id = OLD.cart_id;
END;

-- T2. New orders always start in PLACED.
CREATE TRIGGER trg_orders_insert_guard BEFORE INSERT ON orders
FOR EACH ROW WHEN NEW.status <> 'PLACED'
BEGIN
  SELECT RAISE(ABORT, 'ORDER_MUST_START_PLACED');
END;

-- T3. Only legal lifecycle transitions are allowed.
CREATE TRIGGER trg_orders_status_guard BEFORE UPDATE OF status ON orders
FOR EACH ROW WHEN NEW.status <> OLD.status AND NOT (
       (OLD.status = 'PLACED'           AND NEW.status IN ('ACCEPTED','CANCELLED'))
    OR (OLD.status = 'ACCEPTED'         AND NEW.status = 'PREPARING')
    OR (OLD.status = 'PREPARING'        AND NEW.status = 'OUT_FOR_DELIVERY')
    OR (OLD.status = 'OUT_FOR_DELIVERY' AND NEW.status = 'DELIVERED')
)
BEGIN
  SELECT RAISE(ABORT, 'ILLEGAL_STATUS_TRANSITION');
END;

-- T4. Money, ownership and identity fields of an order never change after insert.
CREATE TRIGGER trg_orders_immutable
BEFORE UPDATE OF user_id, restaurant_id, confirmation_id, subtotal_paise, delivery_fee_paise,
                 tax_paise, total_paise, delivery_address_line, delivery_lat, delivery_lng, placed_at
ON orders
BEGIN
  SELECT RAISE(ABORT, 'ORDER_FIELDS_IMMUTABLE');
END;

-- T5. Every order state is logged in the same transaction as the state change.
CREATE TRIGGER trg_orders_event_on_insert AFTER INSERT ON orders
BEGIN
  INSERT INTO order_events (order_id, from_status, to_status, actor, created_at)
  VALUES (NEW.id, NULL, NEW.status, NEW.last_actor, NEW.placed_at);
END;

CREATE TRIGGER trg_orders_event_on_status AFTER UPDATE OF status ON orders
FOR EACH ROW WHEN NEW.status <> OLD.status
BEGIN
  INSERT INTO order_events (order_id, from_status, to_status, actor, created_at)
  VALUES (NEW.id, OLD.status, NEW.status, NEW.last_actor, NEW.updated_at);
END;

-- T6. order_items and order_events are immutable / append-only.
CREATE TRIGGER trg_order_items_no_update BEFORE UPDATE ON order_items
BEGIN
  SELECT RAISE(ABORT, 'ORDER_ITEMS_IMMUTABLE');
END;

CREATE TRIGGER trg_order_events_no_update BEFORE UPDATE ON order_events
BEGIN
  SELECT RAISE(ABORT, 'ORDER_EVENTS_APPEND_ONLY');
END;

CREATE TRIGGER trg_order_events_no_delete BEFORE DELETE ON order_events
BEGIN
  SELECT RAISE(ABORT, 'ORDER_EVENTS_APPEND_ONLY');
END;
`;
// </DDL:V1>

/**
 * Migration 002 (product requirements beyond the v1 design doc):
 *  1. users.budget_paise: optional per-user budget captured by profile and /api/eval/token.
 *  2. Cancellation is allowed from PLACED *and* ACCEPTED (the kitchen has not started cooking yet),
 *     so the status-guard trigger gains the ACCEPTED → CANCELLED edge. All other transitions are unchanged.
 */
export const SCHEMA_V2_SQL = String.raw`
ALTER TABLE users ADD COLUMN budget_paise INTEGER CHECK (budget_paise IS NULL OR budget_paise > 0);

DROP TRIGGER trg_orders_status_guard;

CREATE TRIGGER trg_orders_status_guard BEFORE UPDATE OF status ON orders
FOR EACH ROW WHEN NEW.status <> OLD.status AND NOT (
       (OLD.status = 'PLACED'           AND NEW.status IN ('ACCEPTED','CANCELLED'))
    OR (OLD.status = 'ACCEPTED'         AND NEW.status IN ('PREPARING','CANCELLED'))
    OR (OLD.status = 'PREPARING'        AND NEW.status = 'OUT_FOR_DELIVERY')
    OR (OLD.status = 'OUT_FOR_DELIVERY' AND NEW.status = 'DELIVERED')
)
BEGIN
  SELECT RAISE(ABORT, 'ILLEGAL_STATUS_TRANSITION');
END;
`;

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: readonly Migration[] = [
  { version: 1, name: '001_init', sql: SCHEMA_V1_SQL },
  { version: 2, name: '002_budget_and_accepted_cancel', sql: SCHEMA_V2_SQL },
];

export const SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]!.version;

export const TABLES = [
  'users',
  'sessions',
  'restaurants',
  'dishes',
  'carts',
  'cart_items',
  'order_confirmations',
  'orders',
  'order_items',
  'order_events',
] as const;

/** -1 / 0 / 1 comparison of dotted version strings. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

export function sqliteVersion(db: Database.Database): string {
  return (db.prepare('SELECT sqlite_version() AS v').get() as { v: string }).v;
}

/** STRICT tables, generated columns and built-in JSON need SQLite ≥ 3.38. Refuse to start otherwise. */
export function assertSqliteVersion(db: Database.Database, min: string = MIN_SQLITE_VERSION): string {
  const v = sqliteVersion(db);
  if (compareVersions(v, min) < 0) {
    throw new Error(`SQLite ${v} is too old: Twiggy requires SQLite >= ${min} (STRICT tables, generated columns, JSON).`);
  }
  return v;
}

/** Applies pending migrations, each in its own IMMEDIATE transaction, tracked by PRAGMA user_version. */
export function migrate(db: Database.Database): number {
  assertSqliteVersion(db);
  let current = db.pragma('user_version', { simple: true }) as number;
  for (const m of MIGRATIONS) {
    if (m.version <= current) continue;
    db.transaction(() => {
      db.exec(m.sql);
      db.pragma(`user_version = ${m.version}`);
    }).immediate();
    current = m.version;
  }
  return current;
}
