# Twiggy Genie

Order food by saying what you want. "Something spicy and vegetarian under ₹300, no peanuts" becomes a set of real dishes, a cart, a bill to check and a tracked order. Nothing is ever ordered until you confirm it.

The same ordering service is available to Claude Desktop, Cursor and other AI assistants through an MCP server with eight tools.

| Chat | Confirmation | Tracking (mobile) |
|---|---|---|
| ![Chat with dish cards](docs/screenshots/chat-desktop.png) | ![Order confirmation](docs/screenshots/confirm-desktop.png) | ![Order tracking](docs/screenshots/tracking-mobile.png) |

More screens are in [docs/screenshots](docs/screenshots). For the design and its reasons, see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Live app

- Web app: https://twiggy-genie-api-tw0z.onrender.com
- MCP server: `https://twiggy-genie-api-tw0z.onrender.com/mcp`
- Health check: https://twiggy-genie-api-tw0z.onrender.com/health

It runs on a free plan that sleeps when idle, so the first request can take a minute.

## Status

- **Works and is tested locally:** web app, REST API, MCP server, Genie with the built-in rules engine, order simulator, group orders.
- **Written but not tested against the live service:** Genie on the Claude API. It has been tested only against a mock of that API, because no API key was available.
- **Deployed on Render with a Neon database.** The live app uses the rules engine. See [Deployment](#deployment).

## Features

- Chat ordering in English and common Hinglish phrases, with live progress and dish cards
- Diet (veg, non-veg, Jain, eggetarian), allergy and budget checks on every path
- A bill to approve before each order, and a second approval above ₹2,000
- Live order tracking (delivery is simulated) and cancellation until the kitchen starts
- Restaurant and dish search with filters
- Preferences you can see, save and delete, and suggestions based on time of day and past orders
- Group orders, where each person's dishes are checked against their own diet and allergies
- Voice input and read-aloud, in browsers that support them
- MCP access for other AI assistants

## Stack

React 19, Vite, TypeScript, Tailwind CSS, Zustand · Node.js 22, Express 5, Prisma 7, PostgreSQL · MCP TypeScript SDK (Streamable HTTP) · Claude API · Vitest, Playwright

```
shared/       schemas, food safety rules, distance and ETA
backend/      REST API, commerce service, auth, simulator
mcp-server/   the eight MCP tools
agent/        Genie: state machine, guardrails, model providers
frontend/     web app
prisma/       schema, migration, dataset import
data/         supplied dataset (120 restaurants, 3,000 dishes, 40 intents)
tests/        unit, integration, MCP, agent, scenario and browser tests
```

## Run it locally

You need Node.js 22.12 or newer. You do not need Docker or a PostgreSQL install, because `npm run db` starts a real PostgreSQL from an npm package.

```bash
npm install
cp .env.example .env
```

Fill in `JWT_SECRET` and `STATE_ENCRYPTION_KEY` in `.env`. Run this once for each:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Start the database and leave it running:

```bash
npm run db
```

In a second terminal, create the tables, import the dataset and start the app:

```bash
npm run setup
npm run dev
```

Open http://localhost:5173. The API and MCP server run on port 4000.

To use your own PostgreSQL instead, set `DATABASE_URL` and skip `npm run db`.

**Dataset import.** `npm run db:seed` loads `data/*.json`. It is safe to repeat: it updates existing rows and creates no duplicates.

**Production build.** `npm run build && npm start` serves the API and the web app together on port 4000.

### Turn on Claude

Genie uses a built-in rules engine until you set an API key. The rules engine has the same tools and safety checks but understands a narrower range of phrasing.

1. Create a key in the [Claude Console](https://platform.claude.com/) and set `ANTHROPIC_API_KEY` in `.env`.
2. Restart the backend. `GET /health` should report `"genie":"anthropic"`.

The default model is `claude-opus-5-6`, which requires 30-day data retention on your Anthropic organization. If a request is declined by the model's safety system, the API's fallback setting retries it on another Claude model. Change the model with `ANTHROPIC_MODEL`.

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | none, required | PostgreSQL connection string |
| `JWT_SECRET` | none, required | Signs login tokens. At least 32 characters |
| `STATE_ENCRYPTION_KEY` | none, required | Encrypts pending confirmations. At least 32 characters |
| `CORS_ORIGINS` | `http://localhost:5173` | Allowed web origins, comma-separated |
| `PUBLIC_URL` | `http://localhost:4000` | Backend address shown in MCP instructions. On Render it is detected |
| `ANTHROPIC_API_KEY` | empty | Enables Claude |
| `ANTHROPIC_MODEL`, `ANTHROPIC_EFFORT` | `claude-opus-5-6`, `low` | Model and effort |
| `GENIE_PROVIDER` | `auto` | `auto`, `anthropic` or `rules` |
| `HIGH_VALUE_LIMIT` | `2000` | Orders above this need a second approval |
| `CONFIRMATION_TTL_SECONDS` | `600` | How long a confirmation is valid |
| `DELIVERY_FEE`, `TAX_PERCENT` | `0`, `0` | The dataset has no fees |
| `OPENING_HOURS` | `enforce` | `ignore` checks only the `is_open` field |
| `SIM_STAGE_SECONDS` | `25,25,40,45` | Seconds in each delivery stage |
| `RATE_LIMIT_PER_MINUTE` | `300` | API and MCP limit |
| `EVAL_TOKEN_ENABLED` | `true` | Turns the integration token endpoint on or off |
| `VITE_API_URL` (frontend) | empty | Backend address, when the web app is hosted separately |

## Connect an AI assistant (MCP)

The endpoint is `POST /mcp` with an `Authorization: Bearer <token>` header. Sign in to the web app, open **Profile** and choose **Create access token**. The page shows ready-made configuration. In the examples below, replace the URL and token.

**Cursor**, in `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "https://YOUR-BACKEND/mcp",
      "headers": { "Authorization": "Bearer YOUR_TOKEN" }
    }
  }
}
```

**Claude Desktop**, in `claude_desktop_config.json` (Settings → Developer → Edit Config). This uses the `mcp-remote` bridge. For a local `http://` address, add `"--allow-http"` after the URL.

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://YOUR-BACKEND/mcp", "--header", "Authorization:${TWIGGY_AUTH}"],
      "env": { "TWIGGY_AUTH": "Bearer YOUR_TOKEN" }
    }
  }
}
```

**MCP Inspector:**

```bash
npx @modelcontextprotocol/inspector@0.17.2 --cli http://localhost:4000/mcp --transport http \
  --header "Authorization: Bearer YOUR_TOKEN" --method tools/list
```

| Tool | Inputs | What it does |
|---|---|---|
| `search_restaurants` | `city`, `query`, `cuisine`, `diet`, `allergens`, `max_price`, `min_rating`, `max_eta_minutes`, `spice_level`, `max_spice_level`, `sort_by`, `include_closed`, `limit` (all optional) | Finds restaurants and dishes the user can eat |
| `get_menu` | `restaurant_id`; optional `diet`, `allergens`, `max_price`, `spice_level` | Lists one restaurant's suitable dishes |
| `add_to_cart` | `dish_id`, `quantity`; optional `replace_cart` | Adds a dish after checking it |
| `view_cart` | none | Shows items and totals |
| `preview_order` | optional `delivery_address`, `special_instructions` | Returns the bill and a `confirmation_id`. Orders nothing |
| `place_order` | `confirmation_id` | Places the order. Above ₹2,000, first returns a second confirmation |
| `track_order` | `order_id` | Shows status and expected time |
| `cancel_order` | `order_id`; optional `reason` | Cancels before preparation starts |

Failures return `isError: true` with a body such as `{"error":{"code":"CONFIRMATION_USED","message":"…"}}`.

### Integration token

For automated tests. Each call creates a separate user:

```bash
curl -X POST http://localhost:4000/api/eval/token -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanuts"],"city":"Bengaluru","budget":500}'
```

It returns `{"token":"…"}`. The token works for both `/mcp` and `/api` and lasts 7 days.

## REST API

All paths start with `/api`. Success returns `{"data": …}` and failure returns `{"error": {"code", "message"}}`. Everything except registration, login, `/eval/token` and `/meta` needs a bearer token.

| Area | Endpoints |
|---|---|
| Account | `POST /auth/register`, `/auth/login`, `/auth/logout`, `/auth/mcp-token` · `GET`, `PATCH /profile` |
| Discover | `GET /restaurants`, `/restaurants/:id`, `/restaurants/:id/menu`, `/recommendations` |
| Cart | `GET`, `DELETE /cart` · `POST /cart/items` · `PATCH`, `DELETE /cart/items/:id` · `POST /cart/preview` |
| Orders | `POST`, `GET /orders` · `GET /orders/:id` · `POST /orders/:id/cancel` · `GET /events` (live updates, SSE) |
| Genie | `GET`, `POST /conversations` · `GET`, `DELETE /conversations/:id` · `POST /conversations/:id/messages` (SSE), `/confirm`, `/decline` |
| Preferences | `GET`, `POST /preferences` · `DELETE /preferences/:id` |
| Groups | `GET`, `POST /groups` · `GET /groups/:code` · `POST /groups/:code/join`, `/items`, `/preview` · `PATCH`, `DELETE /groups/:code/items/:item` |

`GET /health` (without `/api`) reports the server, database and active Genie provider.

## Tests

```bash
npm run check   # types, then unit, agent, API and MCP tests
npm run eval    # 65 full ordering scenarios
npm run e2e     # browser journey; needs a built app running on port 4000 and Chrome installed
```

The tests start their own temporary PostgreSQL. Results from 27 December 2026, on Windows 11 with Node 22.15:

| Check | Result |
|---|---|
| Unit tests | 114 of 114 passed |
| Agent tests, including hostile-model and mock Claude API tests | 29 of 29 passed |
| API, integration and MCP tests | 63 of 63 passed |
| Scenarios, rules engine | 65 of 65 passed (the 40 dataset intents and 25 required cases) |
| Diet, allergy, budget and confirmation violations in scenarios | 0 |
| Browser journey | 11 of 11 steps, on desktop and on mobile size |
| MCP Inspector 0.17.2 | All eight tools ran successfully |
| Live site on Render | Desktop browser journey passed 11 of 11 steps; all eight MCP tools ran through MCP Inspector |

The scenarios averaged 1.63 tool calls and 165 ms per chat turn. **These scenario results are for the rules engine, not Claude.** Its rules were improved using failures found in these same scenarios, so expect lower success on phrasing it has not seen. The scenarios use a fixed lunchtime clock so that opening hours do not change the outcome. Full output is in [tests/results/scenarios-rules.json](tests/results/scenarios-rules.json).

To measure Claude, set `ANTHROPIC_API_KEY` and run `npm run eval -- --provider anthropic`. This makes paid API calls.

## Deployment

You need accounts on GitHub, [Neon](https://neon.tech) (or Supabase) and [Render](https://render.com). A Claude API key is optional.

1. **Database.** Create a PostgreSQL database and copy its direct (non-pooled) connection string, with `?sslmode=require`.
2. **App.** In Render, choose **New → Blueprint** and select the repository. [render.yaml](render.yaml) sets everything up and asks only for `DATABASE_URL`. The build creates the tables and imports the dataset. Render then serves the web app, API and MCP server from one address.
3. **Check.** Open `https://YOUR-BACKEND/health`, place a test order, and list the tools with MCP Inspector.

**Optional: Claude.** Add `ANTHROPIC_API_KEY` in Render's environment settings.

**Optional: web app on Vercel.** Import the repository, set **Root Directory** to `frontend` and `VITE_API_URL` to the Render address. Then set `CORS_ORIGINS` in Render to the Vercel address.

The live app was deployed this way. The optional Vercel setup has not been tested.

## Known limitations

- Claude, Claude Desktop, Cursor and Vercel have not been tested live.
- Voice input and location sharing were not tested with a real microphone or device location.
- Restaurants follow their opening hours in Indian time, so most refuse orders late at night. The Render configuration sets `OPENING_HOURS=ignore`, so on the live app only restaurants marked closed in the dataset refuse orders.
- Allergy checks rely on the dataset, and some listings look incomplete: 93 "Fish Fry" dishes list no allergens. Do not rely on this app for a real allergy.
- Allergens the dataset does not track are flagged as unverified, because the app cannot check them.
- Through MCP, the server cannot verify that a person approved an order. It depends on the connected assistant asking first.
- Delivery is simulated, payment is not included, and fees default to ₹0.
- Live updates work with one backend instance only.
- Group orders go to the organizer's saved address.
- `npm audit` reports 4 high-severity findings. All come from two packages used by the Prisma command-line tool (`effect` and `mysql2`), which runs migrations but is not part of the running server.
