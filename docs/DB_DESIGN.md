# Twiggy Genie: Database Design

> Store: a single SQLite file (`data/twiggy.db`) owned by the **Twiggy Commerce API** and opened through `better-sqlite3`.
> Companion docs: [`SYSTEM_DESIGN.md`](./SYSTEM_DESIGN.md), [`../ARCHITECTURE.md`](../ARCHITECTURE.md).

---

## 1. Design principles

| # | Principle | How the schema applies it |
|---|-----------|---------------------------|
| 1 | **Dataset ids stay as they are** | `restaurants.id` = `R001`..`R120` and `dishes.id` = `D0001`..`D3000`, enforced with `GLOB` checks. The graders' tests call `get_menu(R001)` and `add_to_cart(D0001)`. |
| 2 | **The database enforces the rules too** | `CHECK` constraints, composite foreign keys, partial unique indexes and triggers enforce the business rules, so a bug in the API cannot write an invalid row. |
| 3 | **Integer money** | All amounts are `INTEGER` paise (₹1 = 100 paise), so there is no floating-point drift. The dataset `price` in rupees is multiplied by 100 when seeded. |
| 4 | **Integer time** | All timestamps are `INTEGER` Unix epoch **milliseconds** (UTC). This makes the simulator's `next_transition_at <= now` checks and duration sums simple. |
| 5 | **Orders keep their own copy** | Orders copy the prices, dish names, totals, ETA and delivery address at confirmation time. Later catalog changes never rewrite order history. |
| 6 | **Append-only audit** | `order_events` can only be inserted into, and only by triggers. It is the source of truth for the order tracker and for SSE replay. |
| 7 | **`STRICT` tables** | Column types are enforced (SQLite ≥ 3.37). JSON columns are checked with `json_valid` and `json_type`. |
| 8 | **Untrusted text is stored as-is** | `restaurants.description` contains prompt injections (e.g. R023, R041). It is stored verbatim and only ever **rendered as data** (see SYSTEM_DESIGN §8). |

**Dataset facts checked against the files:** 120 restaurants, 9 with `is_open: false`. `open_hours` is either `10:00-23:00` or `18:00-02:00` (the second crosses midnight). 3,000 dishes, priced ₹92–₹706, with `prep_minutes` 10–30. `spice_level` actually ranges **0–5**: 430 dishes have 0, although the README says 1–5, so the CHECK allows 0. There are 7 allergens.

**Runtime requirement:** SQLite ≥ 3.38 (STRICT, generated columns, built-in JSON). `better-sqlite3` ≥ 11 bundles a newer SQLite. The API checks `select sqlite_version()` at boot and refuses to start if the version is too old.

---

## 2. Entity-relationship diagram

```mermaid
erDiagram
    users ||--o{ sessions : "authenticates"
    users ||--o| carts : "owns"
    restaurants ||--o{ dishes : "serves"
    restaurants |o--o{ carts : "scopes"
    carts ||--o{ cart_items : "contains"
    dishes ||--o{ cart_items : "added as"
    users ||--o{ order_confirmations : "requests"
    carts ||--o{ order_confirmations : "snapshotted by"
    restaurants ||--o{ order_confirmations : "quoted for"
    order_confirmations ||--o| orders : "consumed by"
    users ||--o{ orders : "places"
    restaurants ||--o{ orders : "fulfils"
    orders ||--|{ order_items : "contains"
    dishes ||--o{ order_items : "ordered as"
    orders ||--|{ order_events : "logs"

    users {
        TEXT id PK "usr_ULID"
        TEXT email UK "NOCASE"
        TEXT display_name
        TEXT password_hash "scrypt"
        TEXT diet "veg egg jain nonveg"
        TEXT allergens_json "JSON array"
        INTEGER allergen_mask "7-bit mask"
        TEXT city "one of 6 cities"
        TEXT address_line
        REAL address_lat
        REAL address_lng
        INTEGER created_at "epoch ms"
        INTEGER updated_at "epoch ms"
    }
    sessions {
        TEXT id PK "ses_ULID"
        TEXT user_id FK
        BLOB token_hash UK "sha256 of bearer"
        TEXT client "web mcp eval cli"
        INTEGER created_at
        INTEGER expires_at
        INTEGER last_used_at
        INTEGER revoked_at
    }
    restaurants {
        TEXT id PK "R001 to R120"
        TEXT name
        TEXT city
        TEXT cuisine
        TEXT description "UNTRUSTED text"
        REAL lat
        REAL lng
        REAL rating
        TEXT open_hours "HH:MM-HH:MM"
        INTEGER is_open "0 or 1"
        INTEGER price_band "1 to 4"
        INTEGER opens_min "generated"
        INTEGER closes_min "generated"
        INTEGER updated_at
    }
    dishes {
        TEXT id PK "D0001 to D3000"
        TEXT restaurant_id FK
        TEXT name
        TEXT veg_type "veg egg nonveg"
        INTEGER jain_friendly "0 or 1"
        INTEGER spice_level "0 to 5"
        TEXT allergens_json "JSON array"
        INTEGER allergen_mask "7-bit mask"
        INTEGER price_paise
        INTEGER prep_minutes
        REAL rating
        INTEGER is_available "0 or 1"
    }
    carts {
        TEXT id PK "cart_ULID"
        TEXT user_id FK, UK "one cart per user"
        TEXT restaurant_id FK "NULL when empty"
        INTEGER version "bumped by triggers"
        INTEGER created_at
        INTEGER updated_at
    }
    cart_items {
        TEXT cart_id PK, FK
        TEXT dish_id PK, FK
        TEXT restaurant_id FK "composite FK guard"
        INTEGER quantity "1 to 20"
        INTEGER unit_price_paise
        INTEGER added_at
        INTEGER updated_at
    }
    order_confirmations {
        TEXT id PK "oc_ULID"
        TEXT user_id FK
        TEXT cart_id FK
        INTEGER cart_version "staleness check"
        TEXT restaurant_id FK
        TEXT items_json "priced snapshot"
        INTEGER subtotal_paise
        INTEGER delivery_fee_paise
        INTEGER tax_paise
        INTEGER total_paise
        INTEGER prep_minutes
        INTEGER travel_minutes
        INTEGER eta_minutes
        REAL distance_km
        TEXT delivery_address_line
        REAL delivery_lat
        REAL delivery_lng
        INTEGER requires_high_value_ack "total above INR 2000"
        INTEGER high_value_challenged_at
        INTEGER high_value_ack_at
        TEXT status "PENDING CONSUMED EXPIRED SUPERSEDED"
        INTEGER created_at
        INTEGER expires_at
        INTEGER consumed_at
    }
    orders {
        TEXT id PK "ord_ULID"
        TEXT user_id FK
        TEXT restaurant_id FK
        TEXT confirmation_id FK, UK "idempotency key"
        TEXT status "lifecycle state"
        TEXT last_actor "user simulator system"
        INTEGER subtotal_paise
        INTEGER delivery_fee_paise
        INTEGER tax_paise
        INTEGER total_paise
        INTEGER prep_minutes
        INTEGER travel_minutes
        INTEGER eta_minutes
        TEXT delivery_address_line
        REAL delivery_lat
        REAL delivery_lng
        INTEGER placed_at
        INTEGER promised_at
        INTEGER next_transition_at "NULL when terminal"
        INTEGER updated_at
        INTEGER delivered_at
        INTEGER cancelled_at
        TEXT cancel_reason
    }
    order_items {
        TEXT order_id PK, FK
        INTEGER line_no PK
        TEXT restaurant_id FK "composite FK guard"
        TEXT dish_id FK
        TEXT dish_name "snapshot"
        TEXT veg_type "snapshot"
        INTEGER unit_price_paise "snapshot"
        INTEGER quantity
        INTEGER line_total_paise "generated"
    }
    order_events {
        INTEGER id PK "AUTOINCREMENT, SSE event id"
        TEXT order_id FK
        TEXT from_status "NULL on creation"
        TEXT to_status
        TEXT actor
        INTEGER created_at
    }
```

### 2.1 Relationship notes

- **User ↔ Cart (1 : 0..1).** Each user gets one cart, created the first time they add something (`carts.user_id UNIQUE`). The cart is cleared after an order is placed, not deleted.
- **Cart ↔ Restaurant (single-restaurant cart).** `carts.restaurant_id` is `NULL` when the cart is empty. Two composite foreign keys on `cart_items` make sure every item comes from the cart's restaurant: `(cart_id, restaurant_id) → carts(id, restaurant_id)` and `(dish_id, restaurant_id) → dishes(id, restaurant_id)`. Changing a non-empty cart's restaurant is therefore impossible: the FK rejects the parent-key update until the items are deleted.
- **Confirmation ↔ Order (1 : 0..1).** `orders.confirmation_id` is `UNIQUE`, so one confirmation can produce at most one order. That makes the confirmation id the **idempotency key**: retries and double-clicks return the same order.
- **Order ↔ Items/Events.** `order_items` uses the same composite-FK pattern against `orders(id, restaurant_id)`. `order_events` rows are written only by triggers on `orders`.

---

## 3. Domain encodings

### 3.1 Allergen bitmask

The dataset has 7 allergens. Each one is stored in two forms: `allergens_json` for display and `allergen_mask` for fast filtering in SQL.

| Allergen | Bit | Value |
|----------|-----|-------|
| dairy | 0 | 1 |
| egg | 1 | 2 |
| gluten | 2 | 4 |
| peanut | 3 | 8 |
| shellfish | 4 | 16 |
| soy | 5 | 32 |
| tree_nut | 6 | 64 |

A dish is safe for a user when `(dishes.allergen_mask & users.allergen_mask) = 0`.

### 3.2 Diet compatibility matrix

| User `diet` | Allowed dishes (SQL predicate) |
|-------------|--------------------------------|
| `veg` | `veg_type = 'veg'` |
| `egg` (eggetarian) | `veg_type IN ('veg','egg')` |
| `jain` | `veg_type = 'veg' AND jain_friendly = 1` |
| `nonveg` | all dishes |

### 3.3 Order lifecycle

`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`, plus `PLACED → CANCELLED` when the user cancels. The `trg_orders_status_guard` trigger enforces these transitions (§4.9).

### 3.4 Pricing and ETA (computed in TypeScript, stored on confirmation and order)

```
subtotal     = Σ unit_price_paise × quantity
delivery_fee = DELIVERY_FEE_PAISE                     (default 3000 = ₹30)
tax          = round(subtotal × GST_PCT / 100)        (default 5 %)
total        = subtotal + delivery_fee + tax          (CHECK-enforced)
distance_km  = haversine(restaurant.lat/lng, user.address_lat/lng)
travel_min   = ceil(distance_km × 1.3 / 20 km·h⁻¹ × 60)
prep_min     = max(prep_minutes of cart dishes)
eta_minutes  = prep_min + travel_min                  (CHECK-enforced)
high value   = total_paise > 200000  (₹2,000)         (CHECK-enforced)
```

Distance is computed in TypeScript, so the design does not depend on SQLite being compiled with math functions.

---

## 4. Exact SQLite DDL

The API runs this DDL as migration `001_init.sql` inside one transaction, then sets `PRAGMA user_version = 1`.

<!-- DDL:BEGIN -->
```sql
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
```
<!-- DDL:END -->

### 4.11 Index rationale

| Index | Serves |
|-------|--------|
| `ix_sessions_user`, `UNIQUE(token_hash)` | Bearer lookup on every request: `WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?`. Revoking all of a user's sessions. |
| `ix_sessions_expiry` (partial) | Nightly sweep of expired sessions. |
| `ix_restaurants_city_open` | `search_restaurants(city, open_now)` sorted by rating. |
| `ix_restaurants_city_cuisine` | Cuisine filter within a city. |
| `ix_dishes_menu` | `get_menu(R001)` with diet filter and price sort. |
| `ix_dishes_diet_price` | Cross-restaurant `search_dishes` with `veg`/`jain` and `max_price`. |
| `ix_cart_items_*`, `ix_order_items_*` | Child-side indexes for the composite foreign keys. Without them, every parent-key check is a full scan. |
| `ux_confirmations_one_pending` (partial unique) | Invariant: at most one live checkout per user. |
| `ix_confirmations_expiry` (partial) | Expiry sweeper only scans `PENDING` rows. |
| `ix_orders_user_placed` | "My orders", newest first. |
| `ix_orders_sim_due` (partial) | Simulator tick: `WHERE next_transition_at <= ?`. Only live orders are indexed, so it stays tiny. |
| `ix_order_events_order` | Tracker timeline and SSE replay `WHERE order_id = ? AND id > :lastEventId`. |

With 120 restaurants and 3,000 dishes the whole catalog fits in the page cache. The indexes matter for correctness (FK checks) and for keeping p95 query time under 2 ms, not for scale.

---

## 5. Connection configuration

Run once per connection at boot (`apps/commerce-api/src/db/connection.ts`):

```ts
import Database from 'better-sqlite3';

export const db = new Database(process.env.DB_PATH ?? 'data/twiggy.db');
db.pragma('journal_mode = WAL');      // readers never block the single writer
db.pragma('synchronous = FULL');      // committed orders survive power loss
db.pragma('foreign_keys = ON');       // OFF by default in SQLite and set per connection
db.pragma('busy_timeout = 5000');     // wait for the write lock instead of failing with SQLITE_BUSY
db.pragma('temp_store = MEMORY');
db.pragma('cache_size = -16000');     // ~16 MB page cache

const [{ v }] = db.prepare('select sqlite_version() as v').all() as { v: string }[];
// assert v >= 3.38.0, otherwise exit(1)
```

- **One process, one connection.** `better-sqlite3` is synchronous, and the Commerce API (with the simulator in the same process) uses one connection. In-process writes are therefore serialized by Node's event loop, and WAL lets the SSE readers run alongside them.
- **Prepared statements** are created once at startup and reused. All SQL is parameterized, and SQL is never built by string concatenation from user or LLM input.

---

## 6. ACID transaction boundaries

### 6.1 How each ACID property is met

| Property | Mechanism |
|----------|-----------|
| **Atomicity** | Each business operation is one `db.transaction(fn)`. If `fn` throws, better-sqlite3 issues `ROLLBACK`, so no partial order or half-cleared cart can exist. |
| **Consistency** | CHECKs, composite FKs, the partial unique index and triggers (T1–T6) are checked inside the transaction. A violation aborts the whole unit. |
| **Isolation** | SQLite allows one writer at a time, which makes writes serializable. Write transactions use **`.immediate()`** (`BEGIN IMMEDIATE`) to take the write lock up front, which avoids deadlocks from upgrading a read lock. WAL readers see a consistent snapshot. |
| **Durability** | WAL with `synchronous = FULL`: a transaction that returned has been fsynced. Online backups use `db.backup()`. |

### 6.2 Rules for every transaction

1. **Synchronous bodies only.** The function passed to `db.transaction()` must never `await`. better-sqlite3 commits when the function returns, so any work after an `await` would run outside the transaction. HTTP, LLM and SSE I/O happen **before** or **after** the transaction, never inside it.
2. **Publish after commit.** Events go to the in-process `EventBus` (SSE) only after the transaction function has returned. A rolled-back write can never be announced.
3. **Scope every write to the user.** Every `UPDATE`/`DELETE` includes `AND user_id = @userId`, using the `userId` from the authenticated session and never from request input.
4. **Use compare-and-set for state changes.** Status updates include `WHERE status = @expected`. If `changes === 0`, the caller lost a race and gets `409`, or the simulator silently skips.
5. **Return, don't throw, when state must persist.** If an error response also needs a committed write (high-value challenge, expiry marking), the function **returns** a typed result. Every other error **throws**, which rolls back everything.

### 6.3 Transaction catalog

| # | Operation (API → tx) | Mode | Statements, in order | Invariants guarded | On failure |
|---|----------------------|------|----------------------|--------------------|------------|
| TX1 | **Login** `POST /v1/auth/login` | IMMEDIATE | verify scrypt (outside tx) → `INSERT sessions` | token hash unique | 401, nothing written |
| TX2 | **Add to cart** `POST /v1/cart/items` | IMMEDIATE | `SELECT` user, dish, restaurant → validate open, diet, allergen, city, radius → upsert `carts` → if restaurant differs and `replace_cart`: `DELETE cart_items`, then `UPDATE carts.restaurant_id` → `INSERT … ON CONFLICT(cart_id,dish_id) DO UPDATE SET quantity = quantity + excluded.quantity` | single-restaurant (composite FK), qty 1..20, version bump (T1) | throws, full rollback (409/422) |
| TX3 | **Update / remove / clear cart** | IMMEDIATE | `UPDATE`/`DELETE cart_items` → if the cart is now empty: `UPDATE carts SET restaurant_id = NULL` | FK parent-key rule, version bump | rollback |
| TX4 | **Prepare checkout** `POST /v1/checkout/preview` | IMMEDIATE | read cart, items and current prices → validate open and serviceable → compute totals and ETA (pure TS) → `UPDATE order_confirmations SET status='SUPERSEDED' WHERE user_id=? AND status='PENDING'` → `INSERT order_confirmations` (`cart_version` = current `carts.version`, TTL 10 min) | one PENDING per user (partial unique), total and eta arithmetic CHECKs, high-value flag CHECK | rollback |
| TX5 | **Place order** `POST /v1/orders` | IMMEDIATE | see §6.4 | exactly one order per confirmation, cart unchanged, restaurant open, high-value double confirmation, snapshot integrity | throws → rollback · or returns challenge (committed) |
| TX6 | **Simulator advance** (per order, per tick) | IMMEDIATE | `UPDATE orders SET status=@to, last_actor='simulator', next_transition_at=@next, updated_at=@now, delivered_at=… WHERE id=@id AND status=@from AND next_transition_at <= @now` → T3 validates → T5 inserts `order_events` → `SELECT` new event id | legal transition, each state once (`UNIQUE(order_id,to_status)`), terminal ⇔ `next_transition_at IS NULL` | `changes=0` → skip silently. Constraint error → log and alert. |
| TX7 | **Cancel order** `POST /v1/orders/:id/cancel` | IMMEDIATE | `UPDATE orders SET status='CANCELLED', last_actor='user', cancelled_at=@now, cancel_reason=@r, next_transition_at=NULL, updated_at=@now WHERE id=@id AND user_id=@uid AND status='PLACED'` | only from PLACED (T3 + CAS) | `changes=0` → 409 `ORDER_NOT_CANCELLABLE` |
| TX8 | **Expiry sweeper** (every 30 s) | IMMEDIATE | `UPDATE order_confirmations SET status='EXPIRED' WHERE status='PENDING' AND expires_at <= @now` | — | retried on next tick |
| TX9 | **Seed** `npm run seed` | IMMEDIATE (one tx) | upsert 120 restaurants → upsert 3,000 dishes (`ON CONFLICT(id) DO UPDATE`) → upsert demo users | all CHECKs and FKs validate the dataset | any bad row aborts the whole seed |

### 6.4 TX5 in detail: place order (the critical section)

```ts
type PlaceResult =
  | { kind: 'placed'; order: OrderRow; eventId: number; replayed: boolean }
  | { kind: 'high_value_challenge'; totalPaise: number; confirmationId: string };

export const placeOrderTx = db.transaction(
  (userId: string, confirmationId: string, highValueConfirmed: boolean, now: number): PlaceResult => {
    // 1. Idempotent replay: confirmation_id is UNIQUE on orders.
    const existing = q.orderByConfirmation.get({ confirmationId, userId });
    if (existing) return { kind: 'placed', order: existing, eventId: q.lastEventId.get(existing.id), replayed: true };

    // 2. Load the confirmation. Only the owner's PENDING, unexpired confirmation qualifies.
    const oc = q.confirmationForUser.get({ confirmationId, userId });
    if (!oc)                     throw new AppError('CONFIRMATION_NOT_FOUND', 404);
    if (oc.status !== 'PENDING') throw new AppError('CONFIRMATION_NOT_PENDING', 409);
    if (oc.expires_at <= now)    throw new AppError('CONFIRMATION_EXPIRED', 410);   // sweeper marks it

    // 3. Fail if the cart changed after the user saw the summary.
    const cart = q.cartForUser.get({ userId });
    if (!cart || cart.version !== oc.cart_version) throw new AppError('CART_CHANGED', 409);

    // 4. Check again whether the restaurant is open (it may have closed since the preview).
    const r = q.restaurant.get({ id: oc.restaurant_id });
    if (!r || r.is_open !== 1) throw new AppError('RESTAURANT_CLOSED', 409);

    // 5. High-value double confirmation (total above Rs 2000).
    if (oc.requires_high_value_ack === 1) {
      if (oc.high_value_challenged_at === null) {
        q.markChallenged.run({ id: oc.id, now });              // committed on return
        return { kind: 'high_value_challenge', totalPaise: oc.total_paise, confirmationId: oc.id };
      }
      if (!highValueConfirmed) {
        return { kind: 'high_value_challenge', totalPaise: oc.total_paise, confirmationId: oc.id };
      }
      q.markAcked.run({ id: oc.id, now });
    }

    // 6. Create the order from the confirmation snapshot. T2 and T5 run here.
    const orderId = newId('ord');
    q.insertOrder.run({ ...fromConfirmation(oc), id: orderId, userId, now,
                        promisedAt: now + oc.eta_minutes * 60_000,
                        nextTransitionAt: now + dwellMs('PLACED') });
    JSON.parse(oc.items_json).forEach((it: SnapshotItem, i: number) =>
      q.insertOrderItem.run({ orderId, lineNo: i + 1, restaurantId: oc.restaurant_id, ...it }));

    // 7. Consume the confirmation and clear the cart (T1 bumps the version).
    q.consumeConfirmation.run({ id: oc.id, now });              // CHECK: high-value requires ack
    q.deleteCartItems.run({ cartId: cart.id });
    q.resetCartRestaurant.run({ cartId: cart.id });

    const order = q.orderById.get({ id: orderId });
    return { kind: 'placed', order, eventId: q.lastEventId.get(orderId), replayed: false };
  },
);

// Caller: synchronous tx, then side effects after commit.
const result = placeOrderTx.immediate(auth.userId, body.confirmation_id, !!body.high_value_confirmed, Date.now());
if (result.kind === 'placed' && !result.replayed) {
  eventBus.publish(`order:${result.order.id}`, { id: result.eventId, status: 'PLACED' });
}
```

**What this guarantees:** after `COMMIT`, either all of the following are true or none are:

- one `orders` row exists in `PLACED`
- its `order_items` rows exist
- one `order_events` row for `NULL → PLACED` exists
- the confirmation is `CONSUMED`
- the cart is empty

A crash anywhere before `COMMIT` leaves the cart and confirmation exactly as they were, and the client can retry with the same `confirmation_id`.

### 6.5 Concurrency scenarios

| Scenario | Outcome |
|----------|---------|
| Double-click "Confirm" (two POSTs) | Serialized by the write lock. The second call takes the idempotent-replay branch and returns the same order (`replayed: true`). |
| User edits the cart in the UI while the agent is confirming | T1 bumps `version`, place returns `CART_CHANGED`, and the agent re-runs `prepare_checkout` and shows a new summary. |
| Two simulator ticks overlap (e.g. after a restart) | CAS `WHERE status=@from` plus `UNIQUE(order_id,to_status)`: exactly one transition wins, and the other sees `changes=0`. |
| User cancels while the simulator advances PLACED → ACCEPTED | Whichever commits first wins. The loser sees `changes=0`: either a 409 to the user or a skip in the simulator. |
| Restaurant flips `is_open=0` between preview and place | Step 4 returns `RESTAURANT_CLOSED`. No order is created. |
| Confirmation expires mid-conversation | `CONFIRMATION_EXPIRED` (410). The agent prepares a fresh summary and asks again. |

---

## 7. Representative queries

```sql
-- Profile-safe menu for get_menu(R001); :diet / :mask come from the session user.
SELECT d.id, d.name, d.veg_type, d.jain_friendly, d.spice_level, d.allergens_json,
       d.price_paise, d.prep_minutes, d.rating
FROM dishes d
WHERE d.restaurant_id = :restaurant_id
  AND d.is_available = 1
  AND (d.allergen_mask & :user_allergen_mask) = 0
  AND CASE :diet
        WHEN 'veg'    THEN d.veg_type = 'veg'
        WHEN 'egg'    THEN d.veg_type IN ('veg','egg')
        WHEN 'jain'   THEN d.veg_type = 'veg' AND d.jain_friendly = 1
        ELSE 1
      END
ORDER BY d.rating DESC, d.price_paise ASC;

-- Cross-restaurant dish search (ETA filtering/sorting finishes in TS after haversine).
SELECT d.*, r.name AS restaurant_name, r.lat, r.lng, r.is_open
FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
WHERE r.city = :city
  AND (:open_only = 0 OR r.is_open = 1)
  AND (d.allergen_mask & :exclude_mask) = 0
  AND d.price_paise <= :max_price_paise
  AND d.spice_level >= :min_spice
  AND (d.name LIKE '%' || :q || '%' OR r.cuisine LIKE '%' || :q || '%')
LIMIT 200;

-- Simulator work queue (uses ix_orders_sim_due).
SELECT id, status, prep_minutes, travel_minutes
FROM orders
WHERE next_transition_at IS NOT NULL AND next_transition_at <= :now
ORDER BY next_transition_at
LIMIT 200;

-- SSE replay after reconnect (Last-Event-ID).
SELECT id, from_status, to_status, actor, created_at
FROM order_events
WHERE order_id = :order_id AND id > :last_event_id
ORDER BY id;
```

---

## 8. Seeding, migrations, and operations

- **Seed mapping.** `is_open: true/false` becomes `1/0`. `price` becomes `price_paise = price × 100`. `allergens` becomes `allergens_json = JSON.stringify(list)` and `allergen_mask = OR of bits`. Records are validated with zod first, then inserted with upserts in **one** transaction (TX9) so the seed can be re-run safely.
- **Demo users.** One per city, with profiles taken from `intents.json` (for example veg + peanut in Bengaluru, jain in Mumbai, nonveg + shellfish in Chennai). `npm run seed` prints a dev bearer token for each user, so the MCP server can be tested directly.
- **Migrations.** Forward-only files `migrations/NNN_*.sql`, applied in a transaction and tracked with `PRAGMA user_version`.
- **Backups.** `db.backup('backups/twiggy-<ts>.db')`, an online and consistent copy.
- **Retention.** Orders, order_items and order_events are kept forever (append-only). Expired sessions and `EXPIRED`/`SUPERSEDED` confirmations older than 7 days are purged by a nightly job. Confirmations linked to an order are kept, because of the FK.
- **Tests.** Each integration test opens `new Database(':memory:')`, applies `001_init.sql` and seeds a fixture subset that includes R001, D0001, a closed restaurant and R023/R041.
