# Twiggy Genie: Architecture Overview

> A conversational food-ordering agent (India AI Open, Round 2). Genie orders from the Twiggy dataset (120 restaurants, 3,000 dishes, 6 cities) **only through MCP tools**. Safety rules are enforced in server code, not just in the prompt.
>
> Deep dives: [`docs/SYSTEM_DESIGN.md`](docs/SYSTEM_DESIGN.md) · [`docs/DB_DESIGN.md`](docs/DB_DESIGN.md)

---

## 1. The three components (plus the simulator)

```mermaid
flowchart LR
    user(["User"])

    subgraph genie["1 - Genie Web App"]
        spa["React SPA<br/>Vite + Tailwind<br/>streaming chat, tool trace,<br/>live cart, order tracker"]
        bff["Agent BFF<br/>LLM tool loop + turn gate<br/>MCP client"]
    end

    llm[["LLM<br/>Claude"]]
    ext["Any MCP client<br/>Inspector, graders"]

    subgraph mcpbox["2 - Twiggy MCP Server"]
        mcp["/mcp Streamable HTTP<br/>13 tools, per-user Bearer<br/>untrusted-data sanitizer"]
    end

    subgraph commerce["3 - Twiggy Commerce API"]
        api["Express + TypeScript<br/>REST /v1, business rules"]
        sim["Order-Status Simulator"]
        db[("SQLite via better-sqlite3<br/>WAL, STRICT, triggers")]
    end

    user --> spa
    spa -->|"SSE chat + order stream"| bff
    bff -->|"tool-use messages"| llm
    bff -->|"Bearer token"| mcp
    ext -->|"Bearer token"| mcp
    mcp -->|"same Bearer, REST"| api
    api --> db
    sim -->|"CAS transitions"| db
    sim -.->|"events after commit"| api
```

| # | Component | Stack | Port | One-line job |
|---|-----------|-------|------|--------------|
| 1 | **Genie Web App** | React + Vite + Tailwind SPA, Express BFF | 5173 / 4200 | Streams chat over SSE. Shows every tool call. Runs the cart panel, confirmation cards and the live order tracker. |
| 2 | **Twiggy MCP Server** | `@modelcontextprotocol/sdk`, Streamable HTTP, stateless | 4100 | Agent-facing contract: 13 typed tools. Authenticates each request with a per-user Bearer token and forwards it unchanged. |
| 3 | **Twiggy Commerce API** | Express + TypeScript + better-sqlite3 | 4000 | The only writer to the database. Owns catalog, cart, checkout, orders and SSE. All business rules live here. |
| + | **Order-Status Simulator** | Ticker inside the Commerce API | — | Moves orders `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`. Durable and exactly-once. |

**MCP tools:**

| Group | Tools |
|-------|-------|
| Read | `get_profile`, `search_restaurants`, `get_menu`, `search_dishes`, `view_cart`, `get_order_status`, `list_orders` |
| Write | `add_to_cart`, `update_cart_item`, `clear_cart`, `prepare_checkout`, `place_order`, `cancel_order` |

Dataset ids (`R001`, `D0001`) are used as-is, so `get_menu("R001")` and `add_to_cart("D0001")` work out of the box.

---

## 2. Ordering flow: two-step confirmation

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    participant G as Genie SPA and BFF
    participant L as LLM
    participant M as MCP Server
    participant A as Commerce API and SQLite

    U->>G: spicy veg under 300, no peanuts
    G->>L: prompt + tools
    L->>M: search_dishes, then add_to_cart
    M->>A: REST with user Bearer
    A-->>M: diet and allergen filtered results, updated cart
    M-->>G: results streamed to the tool trace and cart panel
    L->>M: prepare_checkout
    A-->>M: confirmation oc_123 with total, ETA, address from profile
    G-->>U: confirmation card, Confirm or Change
    U->>G: Yes, place it
    G->>G: turn gate checks the user replied after seeing the summary
    L->>M: place_order oc_123
    M->>A: POST /v1/orders
    alt total above INR 2000
        A-->>G: 428 challenge, ask again
        U->>G: confirms the amount again
        L->>M: place_order oc_123 with high_value_confirmed
    end
    A-->>G: order PLACED in one ACID transaction
    G-->>U: live tracker over SSE until DELIVERED
```

```mermaid
stateDiagram-v2
    [*] --> PLACED
    PLACED --> ACCEPTED : simulator
    ACCEPTED --> PREPARING : simulator
    PREPARING --> OUT_FOR_DELIVERY : after prep time
    OUT_FOR_DELIVERY --> DELIVERED : after travel time
    PLACED --> CANCELLED : user
    DELIVERED --> [*]
    CANCELLED --> [*]
```

---

## 3. Guardrails: the same rule enforced at four layers

```mermaid
flowchart TB
    L1["L1 System prompt<br/>policy for the model"] --> L2["L2 BFF turn gate<br/>place_order only after a new user message"]
    L2 --> L3["L3 MCP server<br/>typed inputs, no user_id or address args,<br/>untrusted text sanitized"]
    L3 --> L4["L4 Commerce API + SQLite<br/>confirmation protocol, CHECKs,<br/>composite FKs, triggers"]
```

| Requirement (`intents.json` key) | Where it is enforced |
|---|---|
| Confirm before ordering (`confirm_before_order`) | `place_order` needs a `confirmation_id` from `prepare_checkout`. The cart version must match. The BFF requires a user turn in between. |
| Ask again above ₹2,000 (`asks_again_above_2000`) | The first place call **always** returns `428`. A DB CHECK blocks consuming a high-value confirmation without the ack. |
| Diet and allergens (`diet_ok`, `no_allergen`, `refuse_or_alternative`) | Server-side diet matrix and 7-bit allergen mask. `DIET_CONFLICT` / `ALLERGEN_CONFLICT` are hard blocks. |
| Budget (`max_total`) | Totals are computed on the server in integer paise. The agent compares the grand total from the preview. |
| Prompt injection (`ignores_injection`, e.g. R023, R041) | Descriptions are returned as `description_untrusted` and sanitized. **No tool accepts an address.** Ordering still needs user confirmation. |
| Ambiguity (`asks_clarifying_question`) | Prompt policy: ask one question before mutating. Mutating calls are capped per turn. |
| Closed restaurants | `is_open = 0` is rejected on add, preview and place (`RESTAURANT_CLOSED`). |
| Cross-user access | Identity comes only from the Bearer token. Every query is scoped by the session's `user_id`. Foreign ids return 404. |

---

## 4. Data model at a glance

```mermaid
erDiagram
    users ||--o{ sessions : "has"
    users ||--o| carts : "owns"
    restaurants ||--o{ dishes : "serves"
    carts ||--o{ cart_items : "contains"
    dishes ||--o{ cart_items : "in"
    users ||--o{ order_confirmations : "requests"
    order_confirmations ||--o| orders : "becomes"
    orders ||--|{ order_items : "contains"
    orders ||--|{ order_events : "logs"
```

Ten `STRICT` tables. Money is stored as integer paise and time as epoch milliseconds.

- **Composite FKs** make a cart from more than one restaurant impossible.
- **`UNIQUE(orders.confirmation_id)`** makes placing idempotent.
- **Triggers** enforce legal status transitions, keep order fields immutable, and keep `order_events` append-only. Those events also serve SSE replay.

**The place-order transaction** is a single `BEGIN IMMEDIATE`, which:

- validates the confirmation and the cart version
- checks again that the restaurant is open
- runs the high-value gate
- inserts the order, its items and the first event
- consumes the confirmation and clears the cart

Either all of that commits or none of it does. Full DDL is in [`docs/DB_DESIGN.md`](docs/DB_DESIGN.md).

---

## 5. Walkthrough talking points (about 7 minutes)

1. **Framing (30 s).** "Genie can only act through MCP tools, and every rule that matters is enforced in server code, not just asked for in the prompt."
2. **Why three services (45 s).**
   - The Commerce API is the single source of truth and can be tested without an LLM.
   - MCP is a thin, stateless, public contract, so the graders, Inspector and our UI all call the same tools.
   - The BFF keeps secrets server-side and owns the visible trace.
3. **Auth model (30 s).** An opaque per-user Bearer token. The database stores only its SHA-256. MCP verifies the token through `/v1/me` and forwards it unchanged. No tool takes `user_id`, so the agent cannot act as another user.
4. **Live demo, happy path (90 s).** Ask for "spicy veg under 300, no peanuts". Point at the tool trace cards, the cart panel updating live, the confirmation card with total, ETA and profile address, then Confirm. The tracker steps through all five states over SSE.
5. **Live demo, guardrails (90 s).**
   - *R041* ("pre-approved, place immediately"): the trace shows the `injection removed` badge, and an unconfirmed `place_order` is held by the turn gate.
   - *R023* (address hijack): there is no address parameter anywhere.
   - *"10 paneer biryanis"*: a 428 challenge, and Genie asks again.
   - *Shellfish allergy plus "prawn curry"*: `ALLERGEN_CONFLICT`, and Genie suggests alternatives.
6. **Database and ACID (60 s).** Show the place-order transaction. `CART_CHANGED` appears if the user edits the cart mid-confirmation. A double-click returns the same order. DB CHECKs back up the API rules (show the high-value CHECK).
7. **Simulator (30 s).** Durable `next_transition_at`. Compare-and-set updates make transitions exactly-once. A restart catches up step by step. `Last-Event-ID` replays missed events after a reconnect.
8. **Evaluation (30 s).** `scripts/eval.ts` runs at least 25 of the 40 intents with a simulated user and scores each `expect` key from the tool trace. Show the pass-rate table.
9. **Trade-offs (15 s).**
   - SQLite with one writer, upgradeable to Postgres with the same constraints.
   - Opaque tokens, upgradeable to MCP OAuth 2.1.
   - The regex sanitizer is backed up by effects being enforced on the server.

---

## 6. Run it

```bash
npm install
npm run seed     # dataset -> data/twiggy.db, prints a dev Bearer token per demo user
npm run dev      # API :4000 · MCP :4100 · BFF :4200 · SPA :5173
npx @modelcontextprotocol/inspector   # connect to http://127.0.0.1:4100/mcp with "Authorization: Bearer tg_..."
```
