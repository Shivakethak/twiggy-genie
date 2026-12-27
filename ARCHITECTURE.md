# Architecture

Twiggy Genie takes a food order from a plain sentence to a tracked delivery. Three kinds of client use it: the web app, the Genie chat agent, and external MCP clients such as Claude Desktop. The main design rule is that **all three go through one commerce service**, so none of them has a path that skips a safety check.

## System overview

```mermaid
flowchart LR
  Web["Web app<br/>React, Vercel"] -->|"REST + SSE<br/>/api"| API
  Ext["Claude Desktop, Cursor,<br/>MCP Inspector"] -->|"Streamable HTTP<br/>/mcp"| MCP
  subgraph Backend["Backend process (Render)"]
    API["REST routes"] --> Genie["Genie orchestrator"]
    API --> Commerce
    MCP["MCP server<br/>8 tools"] --> Commerce["Commerce service<br/>all rules live here"]
    Genie --> Exec["Tool executor<br/>+ approval checks"] --> Commerce
    Sim["Order simulator"] --> Commerce
  end
  Genie <-->|"messages, tool calls"| Claude["Gemini or Claude API"]
  Commerce --> DB[("PostgreSQL<br/>Neon / Supabase")]
```

| Package | Role | Depends on |
|---|---|---|
| `shared` | Zod schemas, types, diet and allergy rules, distance and ETA, the `CommerceOperations` interface | nothing internal |
| `mcp-server` | Registers the eight tools and serves Streamable HTTP | `shared` |
| `agent` | Conversation state, intent extraction, tool execution, model providers | `shared` |
| `backend` | Database access, authentication, commerce service, REST. Wires the others together | all of the above |
| `frontend` | Web app | `shared` |

`agent` and `mcp-server` see only the `CommerceOperations` interface. They cannot import the database.

## Backend

- `services/commerce.ts` is the only code that changes carts, confirmations and orders.
- `services/catalog.ts` handles search, menus, opening hours and ETA.
- Every write runs in a transaction that first locks the user row, then the cart row. Parallel requests from one user therefore run one after another.
- Money is stored as whole rupees, matching the dataset.
- ETA is `prep_minutes` plus travel time. Travel is straight-line distance × 1.3 at 25 km/h. If the user shared no location, the city centre is used and the UI says so.

### Data model

```mermaid
erDiagram
  USER ||--o{ AUTH_SESSION : "signs in with"
  USER ||--o{ CART : owns
  USER ||--o{ ORDER : places
  USER ||--o{ CONVERSATION : has
  USER ||--o{ USER_PREFERENCE : saves
  USER ||--o{ AUDIT_LOG : generates
  RESTAURANT ||--o{ DISH : serves
  RESTAURANT ||--o{ OPENING_SCHEDULE : "opens on"
  CART ||--o{ CART_ITEM : contains
  DISH ||--o{ CART_ITEM : "added as"
  USER ||--o{ CART_ITEM : "eats (owner_id)"
  CART ||--o{ ORDER_CONFIRMATION : "previewed by"
  ORDER_CONFIRMATION |o--o| ORDER : authorises
  ORDER ||--|{ ORDER_ITEM : contains
  ORDER ||--|{ ORDER_STATUS_HISTORY : records
  CONVERSATION ||--o{ MESSAGE : contains
  GROUP_SESSION ||--|| CART : shares
  GROUP_SESSION ||--|{ GROUP_PARTICIPANT : includes
```

- A partial unique index allows only one active personal cart per user.
- `cart_items.owner_id` records who eats each dish. A group order checks every dish against its own eater's diet and allergies.
- `order_confirmations.confirmation_token_hash` holds a SHA-256 hash. The raw id is never stored in that table.

## MCP request lifecycle

```mermaid
sequenceDiagram
  participant C as MCP client
  participant R as /mcp router
  participant A as Auth
  participant T as Tool handler
  participant S as Commerce service
  C->>R: POST tools/call + Bearer token
  R->>A: verify signature, expiry, session row
  alt token missing, invalid or revoked
    A-->>C: 401 + WWW-Authenticate
  else valid
    A-->>R: user id
    R->>T: new server instance bound to that user
    T->>T: validate input with Zod
    T->>S: operation(user id from token, input)
    S-->>T: result or typed error
    T-->>C: structuredContent, or isError with a code
  end
```

The server is stateless: each POST builds a server for one authenticated user and closes it when the response ends. There is no shared session to leak between users. No tool accepts a user id.

## Genie: one chat turn

```mermaid
sequenceDiagram
  participant U as User
  participant G as Orchestrator
  participant P as Provider (Gemini, Claude or rules)
  participant X as Tool executor
  participant S as Commerce service
  U->>G: message
  G->>G: drop dead confirmations, extract limits, detect approval
  opt model provider, when needed
    G->>P: structured intent extraction
    P-->>G: extra detail, merged under the user's own words
  end
  loop up to 14 steps
    G->>P: next step, given the tool results
    P-->>G: text, tool calls
    G->>X: run each call in order
    X->>X: apply diet, allergy, budget, approval checks
    X->>S: allowed calls only
    S-->>U: tool activity and cards, streamed as SSE
  end
  G->>G: save message and state
```

**Providers.** `LlmProvider` runs a streaming tool loop on Gemini or any OpenAI-compatible API, and is what the live app uses. If the service fails before the turn has run a tool or shown text, the rules engine answers that turn instead. It never switches halfway, because repeating cart changes would be unsafe. `AnthropicProvider` runs a streaming tool loop on the Claude API. `RulesProvider` is a deterministic planner that needs no API key and understands common English and Hinglish requests. All three use the same executor, tools and state machine, so the safety properties do not depend on which one is active.

**What the model can and cannot do.** It chooses searches, picks dishes and writes the reply. It cannot:

- loosen a diet, drop an allergy or invent a budget. A number the model extracts counts only if the user typed it;
- add a dish it has not seen in this chat;
- change the cart when the user only asked to look;
- see a confirmation id. Genie's `place_order` takes no arguments;
- use a delivery address the user did not type or save.

### State machine

```mermaid
stateDiagram-v2
  [*] --> IDLE
  IDLE --> SEARCHING: search
  SEARCHING --> SELECTING: dishes shown
  SELECTING --> CART_MODIFICATION: cart changed
  CART_MODIFICATION --> PREVIEW_PENDING: preview requested
  PREVIEW_PENDING --> AWAITING_CONFIRMATION: preview ready
  PREVIEW_PENDING --> CART_MODIFICATION: preview failed
  AWAITING_CONFIRMATION --> AWAITING_CONFIRMATION: second check above ₹2,000
  AWAITING_CONFIRMATION --> CART_MODIFICATION: declined, expired or cart edited
  AWAITING_CONFIRMATION --> ORDER_PLACED: approved
  ORDER_PLACED --> TRACKING: status asked
  TRACKING --> SEARCHING: new request
```

The diagram shows the main path. Searching, editing the cart and tracking are allowed from any state; `ORDER_PLACED` is reachable only from `AWAITING_CONFIRMATION`. Only the orchestrator fires transitions.

## Confirmation id lifecycle

```mermaid
stateDiagram-v2
  [*] --> Issued: preview_order
  Issued --> Used: place_order
  Issued --> Expired: 10 minutes pass
  Issued --> Voided: cart or profile changed, or newer preview
  Issued --> Voided: price, availability or opening changed
  Used --> Order: total up to ₹2,000, or stage 2
  Used --> Stage2: total above ₹2,000 at stage 1
  Stage2 --> Order: second approval
  Order --> [*]
  Expired --> [*]
  Voided --> [*]
```

1. `preview_order` creates 256 random bits, returns them once and stores only the hash. The row is bound to the user, cart, cart version, address, total and a hash of the full snapshot.
2. `place_order` re-checks everything against live data: opening, availability, diet, allergies, price and snapshot.
3. A conditional update marks the row used. Only one of several simultaneous requests can succeed.
4. Above ₹2,000 the first call places nothing. It returns `additional_confirmation_required` with a new stage 2 id, which needs its own approval.

In chat, the pending id is kept encrypted (AES-256-GCM) in conversation state. It is used only if a later user message is an explicit approval, or if the user presses Confirm. The check is deterministic code, not a model decision.

**Limit of this design for external clients:** an MCP client receives the confirmation id directly, and the server cannot see whether a person approved it there. The tool descriptions instruct the client to ask first, and the id still enforces binding, expiry, single use and the second step.

## Authentication

- Passwords are hashed with bcrypt (cost 11). Login does the same work for unknown emails, so timing does not reveal accounts.
- Tokens are HS256 JWTs that carry a session id. Every request also checks the session row, so logout takes effect immediately.
- Lifetimes: web 7 days, MCP 30 days, integration 7 days.
- Only a web session can create MCP tokens. A leaked connector token cannot mint more.
- `POST /api/eval/token` creates an isolated user on each call. Turn it off with `EVAL_TOKEN_ENABLED=false`.

## Security and guardrails

| Risk | Protection |
|---|---|
| Prompt injection in restaurant text | Suspicious descriptions are flagged on import and withheld. Genie's model never receives any description |
| Acting as another user | The user id comes only from the verified token. Another user's order or confirmation looks the same as one that does not exist |
| Ordering without consent | Preview, then an explicit approval in a later turn, then a single-use id |
| Unsafe food | Diet and allergens are checked in search, on add, at preview and at placement |
| Missing allergen data | An unknown allergen field is never treated as safe. Allergens the dataset does not track are reported as unverified |
| Overspending | Limits set in chat block the preview. Profile budgets show a warning |
| Replay and races | Row locks, cart versions and an atomic single-use update |
| Abuse | Rate limits on login, chat, API and MCP; body size limits; Helmet headers and a strict CSP |
| Secrets in logs | Request logs contain method, path and status only |

Allergy checks can only be as accurate as the dataset. Some listings look incomplete: 93 "Fish Fry" dishes list no allergens. The UI therefore says "Doesn't list peanut", not "peanut-free".

## Orders after placement

```mermaid
stateDiagram-v2
  [*] --> PLACED
  PLACED --> ACCEPTED
  ACCEPTED --> PREPARING
  PREPARING --> OUT_FOR_DELIVERY
  OUT_FOR_DELIVERY --> DELIVERED
  PLACED --> CANCELLED
  ACCEPTED --> CANCELLED
  DELIVERED --> [*]
  CANCELLED --> [*]
```

A simulator moves orders forward. Its due times are stored in PostgreSQL, so a restart resumes where it stopped. Changes reach the browser over SSE. The UI labels delivery as simulated.

## Trade-offs

| Decision | Why | Cost |
|---|---|---|
| One backend process for REST, MCP and Genie | Guarantees shared rules; one thing to deploy | They cannot scale separately yet |
| Stateless MCP | No session leaks; survives restarts | No server-initiated messages |
| Rules engine as well as a model | Works through quota limits and without a key; tests are free and repeatable | Narrower language understanding, and a second planner to maintain |
| Session lookup on every request | Real logout | One extra query per request |
| One restaurant per cart | Matches one delivery per order | Mixed orders need two carts in sequence |
| In-process live events | No Redis needed | Only one backend instance is supported |
| Opening hours enforced in IST | Closed means closed | Most restaurants refuse orders late at night. `OPENING_HOURS=ignore` checks only `is_open` |
| Delivery fee and tax default to ₹0 | The dataset has neither, and invented fees would be fabricated data | Set `DELIVERY_FEE` and `TAX_PERCENT` for real use |
