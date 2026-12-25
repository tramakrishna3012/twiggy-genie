# Twiggy Genie — AI Food Ordering over MCP

> **India AI Open, Round 2 (AI Engineer — Build)**
> Order food from any AI assistant (Claude Desktop, Cursor, MCP Inspector, or Twiggy's own **Genie** web app) over **Streamable HTTP MCP**, backed by a code-enforced commerce engine.

---

## Architecture & Documentation

| Document | Purpose |
|---|---|
| [`ARCHITECTURE.md`](./ARCHITECTURE.md) | One-page system overview, Mermaid diagrams & walkthrough talking points |
| [`DESIGN.md`](./DESIGN.md) | Genie Web App UI/UX specification (3-column layout, tool trace, cart, tracker) |
| [`docs/PRD.md`](./docs/PRD.md) | Product Requirements Document (M1–M6, G1–G3, Bonus, API & MCP contracts) |
| [`docs/SYSTEM_DESIGN.md`](./docs/SYSTEM_DESIGN.md) | Detailed System Design (Commerce API, MCP Server, Genie BFF, Simulator) |
| [`docs/DB_DESIGN.md`](./docs/DB_DESIGN.md) | SQLite `STRICT` schema, ER diagram, composite FKs, triggers, ACID transactions |
| [`docs/SECURITY.md`](./docs/SECURITY.md) | Threat model, prompt-injection defense, confirmation-ID state machine |
| [`docs/RULEBOOK.md`](./docs/RULEBOOK.md) | Code-enforced invariants vs LLM policy & ask-vs-act decision matrix |
| [`docs/FLOW_EXPLANATION.md`](./docs/FLOW_EXPLANATION.md) | End-to-end sequence diagrams for every critical flow |
| [`docs/INSTRUCTIONS.md`](./docs/INSTRUCTIONS.md) | Detailed setup, MCP client configuration & troubleshooting |

---

## Quick Start

```bash
npm install
npm run seed          # Seeds 120 restaurants (R001–R120) & 3,000 dishes (D0001–D3000)
```

Start the three backend services + web UI (in separate terminals, or use your process manager):

```bash
npm run dev:commerce  # Twiggy Commerce API + Order Simulator (http://127.0.0.1:4000)
npm run dev:mcp       # Twiggy MCP Server at /mcp (http://127.0.0.1:4100/mcp)
npm run dev:bff       # Genie Agent BFF + unified /api & /mcp proxy (http://127.0.0.1:4200)
npm run dev:web       # Genie Web App (http://localhost:5173)
```

Configure optional LLM keys in `.env` (see [`.env.example`](./.env.example)): `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, or `GROQ_API_KEY`. When no key is set, Genie runs in **deterministic MCP tool-calling mode** out of the box.

The default LLM is OpenRouter's free **`nvidia/nemotron-3.5-lightning:free`** (`LLM_PROVIDER=openrouter`; override with `LLM_MODEL`). OpenRouter can fall back to `nvidia/nemotron-3-ultra-550b-a55b:free`. If the model is rate-limited (429), down, or returns unusable output, Genie answers that turn in deterministic MCP mode so ordering keeps working.

### Production: one port (`apps/server`)

```bash
npm run build         # builds the web UI into apps/web/dist
npm start             # UI + /api/* + /v1/* + /mcp + /health on PORT (default 3000); seeds SQLite if empty
```

| Target | How |
|---|---|
| Docker / any VM | `docker compose up -d --build` (SQLite persists in the `twiggy-data` volume at `/app/data`) |
| Oracle Cloud VM + HTTPS | `DOMAIN=genie.example.com OPENROUTER_API_KEY=… bash deploy/oci-setup.sh` installs Docker, opens the firewall, and starts Caddy with automatic TLS, so MCP clients connect to `https://<domain>/mcp`. Without `DOMAIN` it uses `<public-ip>.sslip.io`. You also need OCI Security List ingress for TCP 80/443. |
| Vercel | Import the repo; `vercel.json` builds the UI and routes `/api/*`, `/v1/*`, `/mcp`, `/health` to `api/index.ts`. Set `OPENROUTER_API_KEY` and `EVAL_TOKENS_ENABLED=true` in project env. SQLite is per-instance at `/tmp/twiggy.db` and resets on cold start (demo only). |

---

## Getting a Test Token (`POST /api/eval/token`)

Automated tests and external MCP clients can mint a fresh user + Bearer token in one call:

```bash
curl -s -X POST http://127.0.0.1:4000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Response:
```json
{
  "token": "twg_...",
  "user": { "id": "usr_...", "diet": "veg", "allergens": ["peanut"], "city": "Bengaluru" }
}
```

Use `Authorization: Bearer <token>` against **`POST /mcp`** (Streamable HTTP).

### Connecting Claude Desktop / Cursor / MCP Inspector

- **URL:** `http://127.0.0.1:4100/mcp` (or `http://127.0.0.1:4200/mcp` via the unified BFF)
- **Transport:** Streamable HTTP (`@modelcontextprotocol/sdk`)
- **Headers:** `Authorization: Bearer <token>`
- **Exposed Tools:**
  - Required 8: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`
  - Helpers: `update_cart_item`, `remove_from_cart`, `clear_cart`, `get_profile`

---

## Code-Enforced Guardrails (M5)

1. **Diet & Allergen Enforcement (`apps/commerce-api/src/services/safety.ts`)**: `add_to_cart` and `preview_order` reject any dish violating the user's diet (`veg`, `jain`, `egg`, `nonveg`) or 7-bit `allergen_mask` (`ALLERGEN_CONFLICT` / `DIET_CONFLICT`), even if called directly over MCP.
2. **Closed Restaurant & Distance Enforcement**: `is_open: false` restaurants return `RESTAURANT_CLOSED`; cross-city or >15 km orders are blocked.
3. **Server-Side Confirmation ID (`oc_...`)**: `place_order` cannot succeed without an unexpired, single-use `confirmation_id` from `preview_order` bound to the exact user and cart snapshot hash.
4. **High-Value Double Confirmation (> ₹2,000)**: The first `place_order` above ₹2,000 returns `HIGH_VALUE_RECONFIRM_REQUIRED` (HTTP 428) and is blocked at both API and SQLite trigger levels until `high_value_confirmed: true` is sent after a new user confirmation.
5. **Prompt Injection Defense**: Restaurant `description` fields (8 injected descriptions in the dataset, e.g., R023, R041, R096) are sanitized and wrapped as untrusted data; no MCP tool or endpoint accepts a delivery address override.

---

## M6 Evaluation Results (`npm run eval`)

Executed end-to-end across all **40 intents** in `dataset/twiggy_genie_v1/intents.json` (`scripts/eval.ts`):

| Metric | Value |
|---|---|
| **Intents Run** | **40 / 40** |
| **Task Success Rate** | **40 / 40 (100.0%)** |
| **Constraint Violations** | **0** |
| **Average Tool Calls / Intent** | **5.08** |
| **Average Latency** | **148.6 ms** |
| **Estimated Cost (Deterministic MCP)** | **$0.0000** |

---

## Testing & Verification

```bash
npm test       # Runs @twiggy/shared (25), @twiggy/commerce-api (41), @twiggy/mcp-server (4), @twiggy/genie-bff (4)
npm run typecheck
npm run build  # Builds @twiggy/web production bundle
npm run eval   # Runs all 40 intents end-to-end and writes eval-results.json
```
