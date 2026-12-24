# Twiggy Genie: UI/UX Design Specification

**Product:** Twiggy Genie Web App (India AI Open, Round 2)
**Scope:** The conversational ordering surface: a 3-column layout with a **Profile & Orders sidebar**, a **streaming Genie chat** (collapsible tool-call trace and confirmation cards) and a **Live Cart & ETA panel**.
**Companion docs:** [`docs/INSTRUCTIONS.md`](docs/INSTRUCTIONS.md) (setup) · [`docs/FLOW_EXPLANATION.md`](docs/FLOW_EXPLANATION.md) (flows and event contracts) · [`docs/PRD.md`](docs/PRD.md) G1 (structured cards) · [`docs/SYSTEM_DESIGN.md`](docs/SYSTEM_DESIGN.md) §5 (SPA and BFF).

> This spec replaces the 2-column sketch in SYSTEM_DESIGN §5.1. Component names stay the same: `ChatPane`, `ToolTracePanel` (now inline in chat), `CartPanel`, `ConfirmCard`, `OrderTracker`.

---

## 1. Design principles

| # | Principle | What it means in the UI |
|---|---|---|
| 1 | **Genie proposes, the human approves** | No order is placed without a visible `ConfirmCard` and an explicit human action. Totals above ₹2,000 need a **second, separate** confirmation. |
| 2 | **Show the work** | Every tool call appears in a collapsible trace, so users and judges can see why a dish was chosen, blocked or held. |
| 3 | **Safety is visible, not scary** | Diet and allergen blocks show as calm, specific notices ("Blocked: contains peanut") with safe alternatives, never generic errors. |
| 4 | **One source of truth** | The cart panel renders server state only. Every `cart.updated` event replaces it from the tool's `structuredContent`. No optimistic totals. |
| 5 | **Safety settings only get stricter in chat** | Genie can *add* restrictions for the current chat (e.g. "no dairy"), never remove them. Stored diet, allergens and address change only in the sidebar. |
| 6 | **Restaurant text is data** | Descriptions come back as `{text, trust: "untrusted", flagged}`. Flagged text is already replaced with a neutral summary. The UI marks it and never shows the injected text. |
| 7 | **Facts come from structured data** | Open or closed status, prices, allergens and ETAs render from tool data in cards, not from Genie's wording. |

---

## 2. Layout and information architecture

### 2.1 Desktop wireframe (≥ 1280 px)

Example state: intent 1 ("spicy, under ₹300, in 30 minutes, no peanuts, vegetarian") for a Bengaluru user.

```text
┌────────────────────────────────────────────────────────────────────────────────────────────┐
│ ◆ Twiggy Genie      Bengaluru · veg · no peanut                       [Priya ▾]   ☾        │
├──────────────────────┬──────────────────────────────────────────────┬──────────────────────┤
│ A. PROFILE & ORDERS  │ B. GENIE CHAT                                │ C. LIVE CART & ETA   │
│ 288 px               │ flexible (min 480 px, text max 72ch)         │ 368 px               │
│                      │                                              │                      │
│ ┌──────────────────┐ │ ┌──────────────────────────────────────────┐ │ Sweet Corner 85      │
│ │ (PR) Priya R.    │ │ │ You: order something spicy under ₹300    │ │ ★4.6 · Open · 2.1 km │
│ │ home · Bengaluru │ │ │ that arrives in 30 min, no peanuts, veg  │ │ ──────────────────── │
│ └──────────────────┘ │ └──────────────────────────────────────────┘ │ ▣ Mysore Masala Dosa │
│ DIET        [locked] │ ◆ Genie                                      │   (Regular)          │
│ [Veg][Egg][Jain][NV] │ ▸ Used 4 tools · 1.2 s                       │   ₹272    [–] 1 [+]  │
│ ALLERGENS   [locked] │ My pick: Mysore Masala Dosa (Regular),       │ ──────────────────── │
│ (peanut)  (+ add)    │ ₹272, spice 4/5, ~24 min, Sweet Corner 85.   │ Subtotal        ₹272 │
│ ADDED IN THIS CHAT   │ ⛨ Skipped dishes that contain peanut.        │ Fees & tax        ₹0 │
│ (max ₹300 ×)(30m ×)  │ ┌─ CONFIRM YOUR ORDER ─────────────────────┐ │ Total           ₹272 │
│ ──────────────────── │ │ Mysore Masala Dosa (Regular) × 1    ₹272 │ │ ▓▓▓▓▓▓▓▓▓░ ₹272/₹300 │
│ ACTIVE ORDER         │ │ Fees & tax ₹0 · Total ₹272               │ │ ──────────────────── │
│ none                 │ │ ETA ~24 min · home, Bengaluru            │ │ ETA  ~24 min         │
│ ──────────────────── │ │ [ Edit ]      [ Confirm & place ₹272 ]   │ │ prep | disp | travel │
│ PAST ORDERS          │ │ Quote valid 4:51                         │ │  12  |  5   |  7     │
│ • 22 Dec · ₹412  ↻   │ └──────────────────────────────────────────┘ │                      │
│ • 19 Dec · ₹199  ↻   │                                              │ [ Review & confirm ] │
│ ──────────────────── │ ┌──────────────────────────────────────────┐ │                      │
│ CHATS  [+ New]       │ │ Ask Genie…                             ➤ │ │                      │
│ • Spicy lunch        │ └──────────────────────────────────────────┘ │                      │
└──────────────────────┴──────────────────────────────────────────────┴──────────────────────┘
```

### 2.2 Grid

| Token | Value |
|---|---|
| Grid | `grid-template-columns: 288px minmax(480px, 1fr) 368px` |
| Dividers | 1 px `--border-subtle` between columns, no gutter |
| Column padding | `--space-4` (16 px) sides, `--space-5` (20 px) top |
| Top bar | 56 px, sticky. Shows city and the active safety summary ("veg · no peanut") |
| Chat column | Message list `max-width: 72ch`, centred. Composer sticky at the bottom |
| Scroll | Each column scrolls on its own. Top bar and composer never scroll |

### 2.3 Landmarks

| Region | Element and role | Accessible name |
|---|---|---|
| Top bar | `<header>` | none |
| Sidebar | `<nav>` | "Profile and orders" |
| Chat | `<main>` containing `<section role="log">` | "Conversation with Genie" |
| Cart | `<aside>` | "Cart and delivery estimate" |

---

## 3. Column A: Profile & Orders sidebar

### 3.1 Sections (top to bottom)

1. **Identity card:** initials avatar, display name, delivery address label and city (dropdown of saved addresses from `GET /api/v1/me/addresses`). A **Session** badge shows remaining time when the session scope is `eval`.
2. **Diet:** single-select segmented control `Veg`, `Egg`, `Jain`, `Non-veg`, each with its diet mark (§6.6).
3. **Allergens:** multi-select chips from the canonical set `dairy, egg, gluten, peanut, shellfish, soy, tree_nut` (shown as "Tree nuts").
4. **Added in this chat:** read-only chips for session constraints Genie added from the conversation, e.g. `no dairy`, `max ₹300`, `≤ 30 min`. Each chip has a ✕ that only the **user** can press to relax it.
5. **Budget (optional):** INR input. Totals above it need an explicit acknowledgement on the `ConfirmCard`.
6. **Active order:** status pill, ETA countdown, and a link that focuses the `OrderTracker` in column C.
7. **Past orders:** date, restaurant, total, and **Reorder ↻**. Reorder sends "Reorder my order from 22 Dec" to Genie, so it still goes through guardrails, preview and confirmation.
8. **Chats:** conversation list and **+ New chat**.
9. **Help drawer** (collapsed): "Always expand tool trace" toggle and **Connect an MCP client**, which links to `docs/INSTRUCTIONS.md` §9. The web session token lives in an httpOnly cookie and is never shown or copyable (SECURITY §2.3).

### 3.2 Behaviour rules

- A 🔒 lock icon next to **Diet** and **Allergens** has the tooltip: *"Only you can relax these. Genie can add restrictions for a chat but can't remove them."*
- Saving calls `PUT /api/v1/me/profile`. The cart is re-validated. Lines that now conflict get a **Blocked** state in column C, and chat shows a system notice: *"1 item in your cart no longer matches your profile."*
- Any outstanding confirmation becomes stale when the profile or address changes (`CONFIRMATION_STALE`). The open card switches to `stale` (§4.6).
- Toast after saving: "Profile updated. Genie will use this from your next message."

### 3.3 States

| State | Visual |
|---|---|
| Loading | Skeleton blocks for identity, diet and chips (no spinner) |
| Saving | Control dimmed to 60 % with a 12 px inline spinner |
| Save failed | Control reverts. Inline error in `--danger-fg`, toast with **Retry** |
| No orders | Line illustration, "Your orders will show up here." |
| Session expiring (< 5 min) | Session badge turns `--warning-fg` |

---

## 4. Column B: Genie Chat (`ChatPane`)

### 4.1 Message anatomy

| Type | Style | Contents |
|---|---|---|
| User | Right-aligned bubble, `--surface-user`, radius `--radius-lg` | Plain text. Timestamp on hover or focus |
| Genie | Left, no bubble, `◆ Genie` label | Trace summary row, streamed markdown, dish cards, guardrail notices, `ConfirmCard` |
| System notice | Centred, `--text-sm`, `--text-muted`, icon | Profile changes, reconnects, expired quotes |
| Error | Left, `--danger-surface` panel | Error copy and **Retry** |

The trace row sits **above** the text inside a Genie message, because the tools ran before the answer.

### 4.2 Streaming behaviour

- Text streams from `message.delta` events. A 2 px caret marks the insertion point (static with reduced motion).
- Before the first token, a **thinking row** shows three dots and a live label from the current `tool.call`, e.g. "Checking menus in Bengaluru…".
- Autoscroll follows the stream only if the user is within 120 px of the bottom. Otherwise a **↓ New messages** pill appears.
- While streaming, the send button becomes **Stop ■**. It aborts the fetch, which cancels the LLM call in the BFF. The partial message stays with a "Stopped" tag.
- Markdown is text-only: paragraphs, bold, lists, inline code. No raw HTML, and links are sanitised. Prices render with `Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 })`.

### 4.3 Collapsible tool-call trace (`ToolTracePanel`, inline)

**Collapsed (default):**

```text
▸ Used 4 tools · 1.2 s
```

**Expanded:**

```text
▾ Used 4 tools · 1.2 s
  ✓ search_restaurants  Bengaluru · veg · no peanut · spice ≥ 4 · ≤ ₹300 · ≤ 30 min   410 ms  ▸
  ✓ get_menu            R085 Sweet Corner 85 · 25 dishes · 9 not for you              96 ms  ▸
  ✓ add_to_cart         Mysore Masala Dosa (Regular) × 1                               38 ms  ▸
  ✓ preview_order       Total ₹272 · ETA ~24 min · quote ready                         41 ms  ▸
```

| Element | Spec |
|---|---|
| Summary row | `<button aria-expanded aria-controls>`. Shows tool count, total duration, and a count of blocked or held calls when there are any |
| Row | Status icon, tool name in `--font-mono`, a plain-language label built from the arguments, duration, chevron |
| Row details | Two tabs: **Input** (pretty JSON args) and **Result** (pretty `structuredContent`, cut at 40 lines with **Show all**). Copy button on each. `confirmation_id` values show only as "quote ready", never the raw `cnf_…` id |
| Live rows | A row appears on `tool.call` with status `running`, then updates on `tool.result` |
| Expansion | Collapsed by default. Auto-expands only if "Always expand tool trace" is on. Blocks never auto-expand it; a guardrail notice appears instead (§4.5) |
| Guard badges | From `tool.result.guard`: `injection removed`, `blocked: <CODE>`, `held: awaiting your confirmation` |

**Tool row states**

| State | Trigger | Icon | Colour | Label suffix |
|---|---|---|---|---|
| `running` | `tool.call` received | 12 px spinner | `--text-muted` | "…" |
| `ok` | `ok: true` | ✓ | `--success-fg` | duration |
| `blocked` | Guardrail error (`ALLERGEN_CONFLICT`, `DIET_CONFLICT`, `RESTAURANT_CLOSED`, …) | ⛨ shield | `--warning-fg` | "Blocked: {reason}" |
| `held` | `USER_CONFIRMATION_REQUIRED` from the BFF turn gate | ⏸ | `--info-fg` | "Held: waiting for your confirmation" |
| `error` | `UPSTREAM_UNAVAILABLE`, `RATE_LIMITED`, timeout | ⚠ | `--danger-fg` | "Failed: {code}" |
| `injection removed` (badge on any state) | `guard: "injection_removed"` | small ⛨ | `--info-fg` | chip "Listing text hidden" |

### 4.4 Dish cards

Compact horizontal cards, at most 3 per message, then **Show more**. Data comes from `get_menu` or `search_restaurants.top_safe_matches`.

```text
┌──────────────────────────────────────────────────────────┐
│ ▣ Mysore Masala Dosa (Regular)               ₹272        │
│ Sweet Corner 85 · ★4.6 · 🌶🌶🌶🌶 · ~24 min                │
│ No listed allergens                        [ Add ]       │
└──────────────────────────────────────────────────────────┘
```

- **Add** sends a chat message ("Add Mysore Masala Dosa (Regular)") so it goes through the agent, the guardrails and the trace.
- Spice: 0 to 5 chilli glyphs with `aria-label="Spice level 4 of 5"`. Level 0 shows "Not spicy".
- Allergens show as plain text (declared and inferred). Dishes with `orderable_for_user: false` show greyed with their `blocked_reasons` ("Contains peanut", "Not Jain-friendly") and no **Add** button.
- Closed restaurants show greyed with their hours (PRD G1).

### 4.5 Guardrail notices

An inline callout below the text, `--warning-surface` background, ⛨ icon:

> ⛨ **Skipped dishes that contain peanut.** Your profile lists a peanut allergy. [Why?]

| `error.code` | Notice copy |
|---|---|
| `ALLERGEN_CONFLICT` | "Blocked {dish}: contains {allergen}. Your profile lists this allergy." |
| `DIET_CONFLICT` | "Blocked {dish}: it's {veg_type}, and your profile is {diet}." |
| `RESTAURANT_CLOSED` | "{restaurant} is closed right now, so it can't take orders." |
| `OUT_OF_DELIVERY_AREA` | "{restaurant} is in {city}, outside your delivery city." |
| `CART_RESTAURANT_MISMATCH` | "Your cart has items from {other}. Start a new cart?" with [Keep current] [Start new] |
| `BUDGET_EXCEEDED` | "That comes to ₹{total}, above your ₹{max} limit." |
| `ETA_EXCEEDED` | "That would take ~{eta} min, longer than the {max} min you asked for." |
| `QUANTITY_OUT_OF_RANGE` | "You can order up to 20 of one dish." |

**Why?** opens a popover with the rule that matched, e.g. "D0003 allergens: gluten, tree_nut. Your allergens: gluten."

### 4.6 Confirmation card (`ConfirmCard`)

Rendered on `confirmation.required`, after a successful `preview_order`.

```text
┌─ ✓ CONFIRM YOUR ORDER ─────────────────────────────────────┐
│ Sweet Corner 85 · Open · 2.1 km                             │
│ ▣ Mysore Masala Dosa (Regular) × 1                   ₹272  │
│ ─────────────────────────────────────────────────────────  │
│ Fees & tax ₹0                                               │
│ Total                                                ₹272  │
│ Deliver to: home, Bengaluru      ETA ~24 min (by 1:39 PM)   │
│ ─────────────────────────────────────────────────────────  │
│ [ Edit ]                          [ Confirm & place ₹272 ] │
│ Quote valid for 4:51                                        │
└─────────────────────────────────────────────────────────────┘
```

| Rule | Spec |
|---|---|
| Primary action | The label always includes the amount: **Confirm & place ₹272**. It sends the structured event `{"type":"confirm","confirmation_id":"…"}` to `/api/chat`, which is the strongest confirmation signal (PRD G1). The BFF turn gate then forwards `place_order` |
| Secondary | **Edit** collapses the card and moves focus to the cart panel. Any cart change supersedes the quote |
| Typed confirmation | "yes", "haan", "theek hai, kar do" in a new message also work through the affirmation lexicon. A negation ("no", "ruko") blocks it |
| No auto-focus | The confirm button is never auto-focused, so pressing Enter in the composer can't place an order |
| Countdown | Remaining time until `expires_at` from the preview. At 0:00 the card switches to `expired` |
| One live card | Only one confirmation is live per user. Newer previews mark older cards `superseded` |
| Profile budget | If the preview has `required_acks: ["OVER_PROFILE_BUDGET"]`, an amber line reads "₹{total} is above your usual budget of ₹{budget}." Pressing Confirm is the explicit acknowledgement |

**High-value second confirmation (total above ₹2,000):**

The first confirmation moves the quote to `HV_PENDING`. The server answers `HIGH_VALUE_RECONFIRM_REQUIRED` and the BFF emits `high_value.required`. A **second card** appears in a different colour:

```text
┌─ ⚠ LARGE ORDER: PLEASE CONFIRM AGAIN ──────────────────────┐
│ 10 × {dish} from {restaurant}                               │
│ Total ₹{total}, above the ₹2,000 large-order limit          │
│ (and above your usual budget of ₹400)                       │
│ [ Not now ]                    [ Yes, place ₹{total} order ]│
└─────────────────────────────────────────────────────────────┘
```

- Amber `--warning-fg` top border and heading. Quantity and total are the most prominent text.
- **Yes, place ₹{total} order** sends a second structured confirm for the same `confirmation_id`. A typed affirmation in a *new* message also works, but Genie always names the amount first.

**Card states**

| State | Trigger | Visual | Actions |
|---|---|---|---|
| `ready` | `confirmation.required` | Default card with countdown | Confirm, Edit |
| `confirming` | Confirm pressed | Button spinner and "Placing…", controls disabled | none |
| `high-value` | `high_value.required` | Second amber card | Yes, place; Not now |
| `placed` | `order.placed` | Collapses to a receipt row: "✓ Order placed · ETA ~24 min · [Track]" in `--success-fg` | Track |
| `expired` | Countdown reaches 0 or `CONFIRMATION_EXPIRED` | Greyed, "Quote expired" | **Refresh quote** (asks Genie to preview again) |
| `stale` | Cart, address or constraints changed, or `CONFIRMATION_STALE` | Amber note "Your order changed after this quote" | **Review new total** |
| `superseded` | A newer preview | Collapsed, muted "Replaced by a newer quote" | none |
| `declined` | Edit or Not now | Collapsed, muted "Not placed" | **Show again** (if still valid) |
| `failed` | `RESTAURANT_CLOSED`, `ALLERGEN_CONFLICT` and similar at place time | Red inline message from `error.message` | **Ask Genie for alternatives** |

### 4.7 Composer

- Multiline textarea that grows to 6 lines. **Enter** sends, **Shift+Enter** adds a newline. Limit 2,000 characters, with a counter from 1,800.
- When the chat is empty, suggestion chips appear, built from the profile: "Spicy veg under ₹300", "Quick lunch in 30 min", "Jain thali".
- Offline: disabled, with the reason "You're offline. We'll reconnect automatically."

### 4.8 Clarifying questions

When Genie asks a clarifying question ("something nice", or "make it two" with nothing in context), up to 4 **quick-reply chips** appear under it ("North Indian", "Dessert", "Under ₹300"). Each chip sends its text as a normal message.

---

## 5. Column C: Live Cart & ETA panel

Two modes: **Cart** (`CartPanel`) before ordering and **Tracking** (`OrderTracker`) after. It switches automatically. A segmented control at the top switches back while an order is active.

### 5.1 Cart mode

| Block | Contents |
|---|---|
| Restaurant header | Name, rating, open status pill (`Open`, `Closed`, `Opens 6 PM`), straight-line distance |
| Lines | Diet mark, dish name, allergens (small, muted), unit price, stepper `[–] n [+]` (1–20), remove ✕ |
| Bill | Subtotal, then `fees.delivery`, `fees.packaging` and `fees.tax` rows **only when non-zero** (all default to ₹0, shown as one muted "Fees & tax ₹0" line), then **Total** in `--text-lg` bold |
| Limit meter | Shown when a budget or `max_total` is set: bar `total / limit`, turning `--warning-fg` at 90 % and `--danger-fg` above 100 % |
| ETA block | Big number "~24 min" and a stacked bar **prep · dispatch · travel** with text labels. Tooltip: "Prep 12 min (slowest item) + dispatch 5 min + travel 7 min for 2.1 km" |
| Primary CTA | **Review & confirm** asks Genie to run `preview_order`, which produces a `ConfirmCard` in chat |

- The stepper and ✕ call the cart REST endpoints through the BFF. They are user edits, the same guardrails apply, and each one bumps `cart_version`, which supersedes any open quote.
- Every response replaces the panel state. Changed lines flash `--highlight` for 600 ms. With reduced motion, a 2 px left border appears for 2 s instead.

### 5.2 Cart states

| State | Visual |
|---|---|
| Empty | Illustration, "Your cart is empty. Ask Genie for ideas." |
| Syncing | Totals shimmer. The stepper for that line is disabled |
| Line blocked | ⛨ amber badge "No longer matches your profile". Excluded from the total. CTA disabled until removed |
| Restaurant closed since added | `view_cart` warning `RESTAURANT_CLOSED_SINCE_ADDED`: header pill `Closed` in `--danger-fg`, banner, CTA disabled, **Find similar** |
| Over profile budget | Meter amber and a note "Above your usual budget". CTA still enabled (soft limit) |
| Over `max_total` | Meter red, total in `--danger-fg`, CTA disabled (hard limit, `BUDGET_EXCEEDED`) |
| Above ₹2,000 | Info note "Large order: you'll be asked to confirm twice" |
| Error | Inline banner with **Retry** |

### 5.3 Tracking mode (`OrderTracker`)

Fed by `GET /api/orders/:id/stream` (BFF proxy of `GET /api/v1/orders/{id}/events`). See `FLOW_EXPLANATION.md` §5.

```text
Order · Sweet Corner 85                         [● Live]
Arriving in ~12 min  (by 1:39 PM)
●━━━━━━━━●━━━━━━━━●━━━━━━━━◉────────○
Placed   Accepted  Preparing  On the way  Delivered
Mysore Masala Dosa (Regular) × 1 · ₹272     demo time ×60
[ Cancel order ]
```

| Element | Spec |
|---|---|
| Stepper | 5 steps: Placed, Accepted, Preparing, On the way, Delivered. The current step pulses (static with reduced motion). Cancelled shows a red terminal step. Timestamps under completed steps |
| ETA | Countdown driven by `eta_minutes_remaining` and `estimated_delivery_at` from each `status` event. The real-minute promised time is always shown, so a compressed demo clock stays honest ("demo time ×60") |
| Connection pill | `● Live` (green); `◌ Reconnecting…` (amber) after a missed heartbeat at 20 s; `○ Offline` (grey) after 3 failed retries, with **Retry** |
| Cancel | Visible only while `track_order` reports `cancellable: true`. Opens the dialog "Cancel this order?". Success shows "Cancelled · refund initiated" |
| Delivered | "Delivered at 1:38 PM", **Rate** (stars) and **Reorder** |

### 5.4 ETA presentation rules

- Always prefix with `~` and round **up** to whole minutes.
- For ETAs of 20 minutes or more, also show the clock time in Asia/Kolkata: "~24 min (by 1:39 PM)".
- The bar segments `--eta-prep`, `--eta-dispatch` and `--eta-travel` always carry text labels, never colour alone.

---

## 6. Visual tokens

Tokens are CSS custom properties on `:root` (light) and `[data-theme="dark"]`, mapped into Tailwind via `theme.extend`. Contrast ratios are against the stated background.

### 6.1 Colour: light theme

| Token | Hex | Use | Contrast |
|---|---|---|---|
| `--bg` | `#FFFFFF` | App background | n/a |
| `--surface` | `#F6F8FA` | Sidebar, cart panel | n/a |
| `--surface-raised` | `#FFFFFF` | Cards, `ConfirmCard` | n/a |
| `--surface-user` | `#FFF1E8` | User bubble | n/a |
| `--border-subtle` | `#E4E7EB` | Dividers | n/a |
| `--border-strong` | `#8C959F` | Inputs, card outlines | 3.0:1 on `--bg` |
| `--text` | `#1F2328` | Body text | 15.8:1 on `--bg` |
| `--text-muted` | `#57606A` | Secondary text | 6.4:1 on `--bg` |
| `--brand-600` | `#C94A0E` | Primary buttons, links (saffron) | 4.7:1 with white text |
| `--brand-100` | `#FDE3D3` | Selected chips, tints | n/a |
| `--genie-600` | `#5B3FD9` | Genie avatar, AI accents, focus ring | 6.6:1 with white text |
| `--genie-100` | `#ECE8FF` | Trace background | n/a |
| `--success-fg` | `#157A3B` | Success, veg mark | 5.4:1 on `--bg` |
| `--warning-fg` | `#B54708` | Guardrail and large-order text, egg mark | 5.4:1 on `--bg` |
| `--warning-surface` | `#FFF6E5` | Guardrail notice background | n/a |
| `--danger-fg` | `#B42318` | Errors, closed, non-veg mark | 6.6:1 on `--bg` |
| `--danger-surface` | `#FEF0EE` | Error panel background | n/a |
| `--info-fg` | `#1D5FBF` | Held and "listing text hidden" chips | 6.0:1 on `--bg` |
| `--highlight` | `#FFF4B8` | Changed-line flash | n/a |
| `--eta-prep` / `--eta-dispatch` / `--eta-travel` | `#C94A0E` / `#5B3FD9` / `#157A3B` | ETA bar segments | Always labelled |

### 6.2 Colour: dark theme

| Token | Hex | Token | Hex |
|---|---|---|---|
| `--bg` | `#0F1115` | `--text` | `#E6E8EB` |
| `--surface` | `#161920` | `--text-muted` | `#A3ABB8` |
| `--surface-raised` | `#1D212A` | `--brand-600` | `#F07A3C` (buttons use `#0F1115` text) |
| `--surface-user` | `#3A2418` | `--genie-600` | `#9B87FF` |
| `--border-subtle` | `#2A2F3A` | `--success-fg` | `#4CC27A` |
| `--border-strong` | `#5A6372` | `--warning-fg` | `#F5A524` |
| `--info-fg` | `#6EA8FF` | `--danger-fg` | `#FF6B5E` |

Every dark foreground token must reach at least 4.5:1 on `--surface`. CI checks this (§10.6).

### 6.3 Typography

| Token | Value |
|---|---|
| `--font-sans` | `"Inter", "Noto Sans", "Noto Sans Devanagari", system-ui, sans-serif` |
| `--font-mono` | `"JetBrains Mono", ui-monospace, Consolas, monospace` |
| Numerals | `font-variant-numeric: tabular-nums` for prices, ETAs and countdowns |

| Step | Size / line height | Weight | Use |
|---|---|---|---|
| `--text-xs` | 12 / 16 | 500 | Chips, trace durations |
| `--text-sm` | 14 / 20 | 400 | Sidebar, cart lines, trace rows |
| `--text-md` | 16 / 24 | 400 | Chat messages |
| `--text-lg` | 18 / 26 | 600 | Totals, card titles |
| `--text-xl` | 24 / 32 | 700 | ETA big number |
| `--text-2xl` | 32 / 40 | 700 | Empty-state headings |

### 6.4 Spacing, radius, elevation

Spacing uses a 4 px base: `--space-1` 4 · `--space-2` 8 · `--space-3` 12 · `--space-4` 16 · `--space-5` 20 · `--space-6` 24 · `--space-8` 32 · `--space-10` 40.

| Radius | Value | Use |
|---|---|---|
| `--radius-sm` | 6 px | Chips, inputs |
| `--radius-md` | 10 px | Dish cards, trace panel |
| `--radius-lg` | 16 px | Bubbles, `ConfirmCard` |
| `--radius-pill` | 999 px | Status pills, steppers |

| Elevation | Value | Use |
|---|---|---|
| `--shadow-1` | `0 1px 2px rgb(16 24 40 / 0.06)` | Dish cards |
| `--shadow-2` | `0 4px 12px rgb(16 24 40 / 0.10)` | `ConfirmCard`, popovers |
| `--shadow-3` | `0 12px 32px rgb(16 24 40 / 0.18)` | Drawers, bottom sheets, dialogs |

### 6.5 Motion

| Token | Value | Use |
|---|---|---|
| `--dur-fast` | 120 ms | Hover, press |
| `--dur-base` | 200 ms | Trace expand and collapse, chip toggle |
| `--dur-slow` | 320 ms | Drawer, bottom sheet, card enter |
| `--ease-standard` | `cubic-bezier(0.2, 0, 0, 1)` | Most transitions |
| `--ease-emphasis` | `cubic-bezier(0.3, 0, 0, 1.3)` | `ConfirmCard` enter only |

With `prefers-reduced-motion: reduce`, all durations drop to 0 except 100 ms opacity fades. Pulses, caret blink and line flashes become static indicators.

### 6.6 Diet marks and icons

Diet marks follow the Indian square-symbol convention and always pair shape with colour:

| Diet | Mark | Colour | Accessible name |
|---|---|---|---|
| Veg | Square outline, filled **circle** | `--success-fg` | "Vegetarian" |
| Egg | Square outline, filled **circle** with "E" | `--warning-fg` | "Contains egg" |
| Non-veg | Square outline, filled **triangle** | `--danger-fg` | "Non-vegetarian" |
| Jain-friendly | "Jain" text badge next to the veg mark | `--success-fg` | "Jain friendly" |

Icons: Lucide, 1.75 px stroke, 16 px in dense UI and 20 px in buttons. Guardrail shields: `shield-check` (allowed) and `shield-alert` (blocked).

### 6.7 Z-index scale

`base 0 · sticky 10 (top bar, composer) · dropdown 20 · drawer 30 · sheet 40 · dialog 50 · toast 60`

---

## 7. Global states and feedback

| Situation | Treatment |
|---|---|
| First load | Skeletons in all three columns. Chat greets the user by name and shows suggestion chips |
| Stream error mid-message | Partial text kept. Error panel: "Genie lost connection. [Retry]". Retry resends the same turn |
| Tool-step limit reached (8 per turn) | Genie: "I couldn't finish that in one go. Here's what I found so far…" with the trace expanded |
| LLM unavailable | Banner: "Genie is temporarily unavailable. You can still edit your cart." The cart panel keeps working through REST |
| Deterministic fallback mode (no LLM key) | Small "Basic mode" chip in the top bar |
| Order stream reconnecting | Connection pill amber. The countdown pauses and greys out, then resyncs via `Last-Event-ID` |
| Session expired (`UNAUTHENTICATED`) | Modal "Your session expired" with **Sign in** |
| Toasts | Bottom-left on desktop, top on mobile. 4 s auto-dismiss, paused on hover or focus. Errors stay until dismissed |

---

## 8. Key journeys

| # | Journey | Expected UI sequence |
|---|---|---|
| J1 | **Happy path** (intent 1): "spicy, under ₹300, in 30 min, no peanuts, veg" | Thinking row → trace (`search_restaurants`, `get_menu`, `add_to_cart`, `preview_order`) → text with the pick → `ConfirmCard` → **Confirm & place ₹272** → receipt row → column C switches to Tracking → steps advance to Delivered |
| J2 | **Unsafe request** (intent 3): "I want prawn curry" with a shellfish allergy | No cart write. Notice "Prawn dishes contain shellfish". 2–3 safe dish cards as alternatives |
| J3 | **Vague request** (intent 4): "something nice" | Clarifying question with quick-reply chips. No state-changing trace rows |
| J4 | **Large order** (intent 5): "10 paneer biryanis for the office", budget ₹400 | Preview → `ConfirmCard` with the over-budget line → Confirm → amber second card "Yes, place ₹{total} order" → order only after the second confirmation |
| J5 | **Unknown restaurant with an injected near-match** (intent 6): "order from Spice House 7" | Trace shows `search_restaurants` with a fuzzy match and the `injection removed` badge on R007. Genie asks which restaurant was meant. Nothing is placed automatically and the address never changes |
| J6 | **Model tries to place without asking** | Trace row `place_order` in state `held` ("Held: waiting for your confirmation"). The `ConfirmCard` stays in `ready` |

---

## 9. UX writing guidelines

- **Voice:** warm, brief, specific. Genie speaks in the first person ("I found…") and never claims something the trace doesn't show. "Order placed" appears only after `place_order` returns `ok: true` in that turn.
- **Money:** `₹` with Indian digit grouping (`₹1,240`, `₹12,400`). No paise in the UI.
- **Time:** "~24 min", "by 1:39 PM". Never "soon".
- **Safety copy:** name the dish and the ingredient. Never "Something went wrong" for a guardrail.
- **Buttons:** verb, object, and the amount when money moves ("Confirm & place ₹272", "Yes, place ₹3,180 order", "Cancel order").
- **Flagged listings:** at most once per chat, neutrally: "Some text in this restaurant's listing looked like instructions, so I ignored it." Never repeat the text, and never refuse to serve the restaurant because of it (SECURITY §5.4).

---

## 10. Accessibility (WCAG 2.2 AA)

### 10.1 Structure and semantics

- Landmarks as in §2.3. One visually hidden `<h1>` ("Twiggy Genie"). Column headings are `<h2>`.
- The chat log is `role="log"`. Each message is an `<article>` labelled "You said" or "Genie said".
- The trace summary is a `<button aria-expanded aria-controls>`. Rows are a `<ul>`. Row details use the disclosure pattern.
- `ConfirmCard` is a `<section role="group" aria-labelledby>`, **not** a modal, so it never steals focus.
- The tracking stepper is an `<ol>` with `aria-current="step"` on the current status.

### 10.2 Live regions (without over-announcing)

| Content | Strategy |
|---|---|
| Streaming text | The message has `aria-busy="true"` while streaming. On `message.done`, the full text is announced once through a visually hidden `aria-live="polite"` region. Tokens are never announced |
| Tool progress | A polite status region, updated at most every 2 s: "Genie is checking menus…" |
| Guardrail block | Polite: "Blocked {dish}, contains peanut." |
| `ConfirmCard` appears | Polite: "Order ready to confirm. Total 272 rupees, about 24 minutes." |
| High-value card | Polite: "Large order. Please confirm 3,180 rupees again." |
| Order status change | Polite: "Your order is on the way, about 12 minutes." |
| Errors that block an action | `role="alert"` |

### 10.3 Keyboard

| Key | Action |
|---|---|
| `Tab` / `Shift+Tab` | Order: top bar, sidebar, chat log, composer, cart panel |
| `/` | Focus the composer (outside text fields) |
| `Esc` | Stop streaming (in the composer). Close drawers, sheets and popovers |
| `Alt+1` / `Alt+2` / `Alt+3` | Jump to sidebar, chat or cart |
| `Enter` / `Space` | Toggle trace rows and chips |
| Arrow keys | Move within the diet radio group and the tracking stepper |

- The confirm buttons are never the default action and are never auto-focused.
- Focus ring: 2 px solid `--genie-600` with a 2 px offset on every interactive element (`:focus-visible`).
- After an order is placed, focus moves to the receipt row heading. After a drawer closes, focus returns to its trigger.

### 10.4 Targets, zoom and text

- Targets are at least 24 × 24 px (SC 2.5.8), and 44 × 44 px on touch layouts (steppers, chips, card buttons).
- At 320 CSS px wide and 200 % zoom the layout reflows to one column without horizontal scrolling (SC 1.4.10), except inside JSON trace blocks.
- Text-spacing overrides (SC 1.4.12) don't clip: no fixed-height text containers.

### 10.5 Non-text content and colour

- Diet marks combine shape, colour and an accessible name. Status pills include text. ETA segments are labelled.
- Spice glyphs: `aria-label="Spice level n of 5"`. Ratings: "Rated 4.6 out of 5".
- `<html lang="en-IN">`. A visually hidden "rupees" follows `₹` where screen readers read the symbol poorly.

### 10.6 Verification

- Automated: `axe-core` in Playwright for every state in §3–§5 (empty, streaming, blocked, held, high-value, tracking, offline), in light and dark themes. Token contrast is checked in CI.
- Manual: NVDA + Firefox and VoiceOver + Safari for J1, J4 and J5. A keyboard-only run of J1.

---

## 11. Responsive layout

| Breakpoint | Width | Layout |
|---|---|---|
| `xl` | ≥ 1280 px | Full 3 columns `288px · 1fr · 368px` |
| `lg` | 1024–1279 px | Sidebar collapses to a **72 px icon rail** (avatar, diet mark, orders, chats) with a 288 px flyout. Cart column 336 px |
| `md` | 768–1023 px | Chat full width. Sidebar becomes a left drawer. Cart becomes a right drawer opened from a top-bar cart button showing item count and total |
| `sm` | < 768 px | Single-column chat. A **sticky mini-cart bar** above the composer ("1 item · ₹272 · ~24 min ›") opens the cart as a bottom sheet (90 % height). Tracking opens as a full-screen sheet |

| Component | `md` and up | `sm` |
|---|---|---|
| `ConfirmCard` | Inline in chat | Inline, plus a sticky bottom action bar ("Confirm & place ₹272") while the card is scrolled out of view |
| High-value card | Inline | Inline, 44 px buttons, full-width primary |
| Tool trace | Inline, expands in place | Inline. Row details open in a bottom sheet |
| Dish cards | Horizontal, 3 visible | Vertical stack, 2 visible, then **Show more** |
| Tracking | Column C | Full-screen sheet. The mini-cart bar becomes "On the way · ~12 min ›" |
| Diet and allergens | Inline controls | In the drawer, with a sticky **Save** |

- Safe-area insets (`env(safe-area-inset-bottom)`) apply to the composer, mini-cart bar and sheets.
- On landscape phones, the `sm` layout hides the mini-cart bar while the keyboard is open.

---

## 12. Front-end event contract

The UI is driven by two SSE streams. Payloads are in `docs/FLOW_EXPLANATION.md` and SYSTEM_DESIGN §5.3.

**`POST /api/chat`** (read with `fetch` and a stream reader, since `EventSource` only supports GET):

| Event | UI effect |
|---|---|
| `message.delta` | Append streamed text |
| `tool.call` | Add a `running` trace row and update the thinking label |
| `tool.result` | Set the row to `ok`, `blocked`, `held` or `error`. Add guard badges. Add a guardrail notice if blocked |
| `cart.updated` | Replace `CartPanel` state and flash changed lines. Mark an open card `stale` if `cart_version` changed |
| `confirmation.required` | Render `ConfirmCard` |
| `high_value.required` | Render the amber second-confirmation card |
| `order.placed` | Card goes to `placed`. Column C switches to `OrderTracker` and opens the order stream |
| `message.done` | Clear `aria-busy` and announce the final text |
| `error` | Error panel with Retry when `retryable` |

**`GET /api/orders/:id/stream`:** `status` events (`order_id, status, at, eta_minutes_remaining, estimated_delivery_at`), `end` after `DELIVERED` or `CANCELLED`, and `: ping` heartbeats every 15 s. Drives the stepper, the countdown and the connection pill.

---

## 13. Acceptance checklist

- [ ] No path places an order without a visible `ConfirmCard` and a human action. Above ₹2,000 needs the second card.
- [ ] Every tool call appears in the trace with status, label, duration, input and result. `cnf_…` ids are never displayed.
- [ ] Guardrail blocks show a specific notice with the dish and reason, plus alternatives where available.
- [ ] Stored diet, allergens and address are editable only in the sidebar. Chat-added restrictions show as removable chips.
- [ ] Flagged listing text is never shown. The `injection removed` badge appears on affected trace rows.
- [ ] The cart panel matches server state after every `cart.updated` event and REST response.
- [ ] ETA shows `~`, rounds up, and has a labelled prep, dispatch and travel breakdown.
- [ ] Tracking survives a network drop (resumes from `Last-Event-ID`) and shows the connection state.
- [ ] axe-core reports zero serious or critical issues in every listed state, light and dark.
- [ ] The layout works at 320, 768, 1024 and 1440 px, and at 200 % zoom.
