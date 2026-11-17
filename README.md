# AI Customer Support Agent

A full-stack AI customer support platform: the agent answers from company documents (RAG), looks up orders, shipments and refunds through backend APIs, cancels orders only after the customer approves, and escalates to a human when it should.

- `idea.md` — the project brief
- `plan.md` — the implementation plan (milestones M0–M5)

## Architecture

```
Next.js (frontend) → Node/Express API (backend) → Python FastAPI + LangGraph (ai-service)
                            ↑                                │
                            └──── internal business APIs ────┘
                            ↓
                  PostgreSQL + pgvector, Redis
```

| Part | Stack | Owns |
|---|---|---|
| `frontend/` | Next.js, TypeScript, Tailwind, shadcn/ui | Customer chat, orders, tickets, admin dashboard |
| `backend/` | Node.js, Express, Drizzle ORM | Auth, all business data and mutations, validation |
| `ai-service/` | Python, FastAPI, LangChain, LangGraph | Intent classification, RAG, tools, agent workflow |
| Infra | PostgreSQL 16 + pgvector, Redis 7 | Data, vectors, checkpoints, rate limiting |

OpenAI is the only LLM and embedding provider. The AI service has no direct access to business tables; it calls the Node backend's internal APIs.

## Prerequisites

- Docker (with Compose v2)
- Node.js 20+ and npm (from Milestone 1)
- Python 3.12+ and [uv](https://docs.astral.sh/uv/) (from Milestone 2)
- An OpenAI API key (from Milestone 2)

## Getting started

```bash
cp .env.example .env        # then set the secrets (openssl rand -hex 32) and OPENAI_API_KEY
docker compose up -d        # postgres (pgvector) + redis
docker compose ps           # both should show "healthy"

cd backend
npm install
npm run db:migrate          # create tables, pgvector, and the restricted ai_service role
npm run db:seed             # demo shop: 21 users, 30 products, 100 orders (replaces existing data)
npm run dev                 # http://localhost:4000
```

In a second terminal, start the AI service and load the sample policy documents:

```bash
cd ai-service
uv sync                     # installs Python 3.13 dependencies into .venv
uv run python -m app        # http://localhost:8000  (needs OPENAI_API_KEY in .env to embed documents)

cd ../backend
npm run db:seed:knowledge   # uploads seed/knowledge/* and waits until each is "ready"
```

Demo logins created by the seed:

| Role | Email | Password |
|---|---|---|
| Admin | `admin@example.com` | `Admin1234!` |
| Customer | `demo@example.com` | `Demo1234!` |

The demo customer owns orders #1001 to #1010, one for each situation the agent has to handle (cancellable, past the cancellation window, in transit, delivered, refunded, and so on).

Stop the infrastructure with `docker compose down` (add `-v` to also delete the database and Redis data).

## Backend (`backend/`)

```
backend/
├── src/
│   ├── server.ts        starts the HTTP listener, graceful shutdown
│   ├── app.ts           builds the Express app (used by server.ts and by tests)
│   ├── config/          environment parsing and validation
│   ├── db/              Drizzle schema, migrations, seed, connection
│   ├── routes/          thin HTTP handlers, one file per resource
│   ├── services/        business logic and ownership checks
│   ├── middleware/      auth, roles, internal auth, rate limits, idempotency, uploads, errors
│   ├── validators/      zod schemas for every request
│   ├── utils/           errors, JWT, passwords, logging, Redis
│   └── types/           shared types
└── tests/               API tests (run against a separate `<db>_test` database)
```

To add a resource: a schema table in `db/schema.ts`, a validator, a service, a router, and one line in `routes/index.ts`.

| Command | What it does |
|---|---|
| `npm run dev` | Start with reload |
| `npm test` | Run the test suite (needs `docker compose up -d`) |
| `npm run typecheck` | Type-check without building |
| `npm run build` / `npm start` | Compile to `dist/` and run it |
| `npm run db:generate` | Create a migration after editing `db/schema.ts` |
| `npm run db:migrate` | Apply migrations |
| `npm run db:migrate:test` | Prepare the test database (the AI service's tests use it too) |
| `npm run db:seed` | Reset and reload demo data |
| `npm run db:seed:knowledge` | Load the sample policy documents (add `-- --force` to replace them) |

### API

All responses are JSON: `{ "data": ... }`, lists add `"pagination"`, errors are `{ "error": { "code", "message", "details?" }, "requestId" }`.

| Area | Routes |
|---|---|
| Auth | `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me` |
| Products | `GET /api/products`, `GET /api/products/:id` |
| Orders | `GET /api/orders`, `GET /api/orders/:id`, `GET /api/orders/:id/tracking`, `GET /api/orders/:id/cancellation-eligibility`, `POST /api/orders/:id/cancel` |
| Refunds | `GET /api/refunds`, `GET /api/refunds/:id`, `POST /api/refunds` |
| Tickets | `POST /api/tickets`, `GET /api/tickets`, `GET /api/tickets/:id`, `PATCH /api/tickets/:id` (admin) |
| Chat | `POST /api/chat`, `POST /api/chat/:id/resume` (both stream server-sent events, see below) |
| Conversations | `GET /api/conversations`, `GET /api/conversations/:id/messages` |
| Knowledge (admin) | `POST /api/knowledge/upload`, `GET /api/knowledge/documents`, `POST /api/knowledge/documents/:id/reprocess`, `DELETE /api/knowledge/documents/:id` |
| Admin | `GET /api/admin/conversations[/:id]`, `GET /api/admin/customers[/:id]`, `GET /api/admin/metrics`, `PATCH /api/admin/refunds/:id` |
| Internal (AI service only) | `/internal/v1/...` mirrors the order, refund, ticket and product routes, plus conversation escalation and the ingestion status callback |

Rules worth knowing:

- **Sessions** are a JWT in an httpOnly cookie (`Authorization: Bearer` also works for scripts).
- **Ownership**: a customer asking for someone else's order, refund, ticket or conversation gets the same 404 as for one that does not exist.
- **Cancel and refund requests need an `Idempotency-Key` header.** Repeating a key returns the first response instead of doing the work twice.
- **Internal routes** need the `X-Service-Token` secret, and routes that act for a customer also need a short-lived delegated token signed by the backend. The agent never gets admin rights.
- **Cancellation**: order is pending or processing, not yet with the carrier, and within `CANCELLATION_WINDOW_HOURS` (default 48). **Refunds**: delivered within `REFUND_WINDOW_DAYS` (default 30) and no refund already open.

### Chat

`POST /api/chat` with `{ "message": "...", "conversationId"?: "<uuid>" }` sends a message (omit `conversationId` to start a conversation). `POST /api/chat/:id/resume` with `{ "approved": true | false }` answers an approval request. Both respond with `text/event-stream`:

| Event | Data | Meaning |
|---|---|---|
| `conversation` | `conversationId`, `title`, `status`, `userMessageId` | Always first |
| `status` | `message` | What the agent is doing ("Looking up order #1004…") |
| `token` | `text` | The reply as it is written; append the pieces |
| `interrupt` | `messageId`, `type`, `order_id`, `items`, `refund_amount`, `summary` | The agent needs the customer's approval |
| `done` | `messageId`, `message`, `sources`, `awaitingApproval`, `conversationStatus`, `ticketId` | The turn is complete; `message` is the full reply |
| `error` | `code`, `message` | Sent instead of `done` if the assistant could not answer |

```bash
curl -N -X POST localhost:4000/api/chat -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"message":"Where is order 1004?"}'
```

- Requests that can be refused (unknown conversation, invalid body, an approval still pending) get a normal JSON error before any streaming starts.
- While an approval is pending (`awaiting_approval`) new messages are refused with `409 APPROVAL_PENDING`; the customer has to approve or decline first.
- Once a conversation is `escalated`, the AI stops replying in it. Further messages are stored for the support team and answered with a fixed note. Resolving the ticket hands the conversation back.
- Each reply is stored with how it was produced (intent, tools, sources, token counts, latency) for the admin views. Customers only ever receive the reply, its citations and any approval request.

## AI service (`ai-service/`)

```
ai-service/
├── app/
│   ├── main.py          builds the FastAPI app
│   ├── config.py        settings from the environment
│   ├── llm.py           the only place OpenAI chat and embedding models are created
│   ├── api/             HTTP routes, request/response schemas, error envelope
│   ├── agents/          the LangGraph workflow: state, nodes, routing, prompts, graph, runner
│   ├── rag/             ingestion (load + split), embeddings, vector store, retriever, grounded QA
│   ├── tools/           the agent's tools, one file per area
│   ├── services/        backend client, ingestion pipeline, database pool, shared-object container
│   └── utils/           logging, request ids, errors
├── scripts/             build_seed_docs.py (regenerates seed/knowledge)
├── tests/
├── pyproject.toml       dependencies (managed with uv; requirements.txt is exported from it)
└── requirements.txt
```

| Command | What it does |
|---|---|
| `uv run python -m app` | Start with reload |
| `uv run pytest` | Run the tests (needs `docker compose up -d` and `npm run db:migrate:test` in `backend/`) |
| `uv run pytest -m live` | Also run the checks that call the real OpenAI API |
| `uv run ruff check . && uv run ruff format .` | Lint and format |

| Endpoint | Purpose |
|---|---|
| `GET /agent/health` | Liveness, database reachability, whether the OpenAI key is set |
| `POST /agent/chat` | Run the agent on a customer message; streams `status`, `token`, `interrupt`, `done` events |
| `POST /agent/resume` | Continue a turn that is waiting for the customer's approval |
| `GET /agent/conversations/{id}` | What the agent holds for a conversation, including a pending approval |
| `POST /agent/ingest` | Start processing an uploaded document (called by the backend) |
| `POST /agent/knowledge/search` | Raw retrieval for a query, with scores |
| `POST /agent/knowledge/ask` | Answer a question from the knowledge base only, with citations |

Everything except health requires the `X-Service-Token` header, and the chat endpoints also need the customer's delegated token as `Authorization: Bearer`. The service is meant to be reachable by the backend only.

### The agent

```
START -> classify_intent
  FAQ                   -> retrieve_knowledge ------------------------------> generate_response
  ORDER_TRACKING        -> order_lookup -> shipment_lookup -----------------> generate_response
  ORDER_CANCELLATION    -> order_lookup -> check_eligibility
                             eligible -> human_approval (pauses for the customer)
                                           approved -> execute_action ------> generate_response
                                           declined ------------------------> generate_response
                             not eligible ----------------------------------> generate_response
  REFUND_STATUS         -> refund_lookup -----------------------------------> generate_response
  PRODUCT_INFORMATION,
  GENERAL_SUPPORT       -> support_agent <-> support_tools (max 3 rounds) --> generate_response
  HUMAN_ESCALATION,
  repeated frustration  -> escalate ----------------------------------------> generate_response
generate_response -> END
```

- **One model call classifies** the message (intent, order number, search query, frustration) using OpenAI structured outputs. Unclear or low-confidence messages get a clarifying question instead of an action.
- **Cancelling needs an explicit yes.** `execute_action` can only be reached through `human_approval`, which pauses the run with a LangGraph interrupt. The general-support agent is never given the cancel tool.
- **State is checkpointed to PostgreSQL** (schema `langgraph`) after every step, keyed by conversation id. That is the agent's memory across turns, and it is why a pending approval survives a restart.
- **Replies are grounded.** The reply writer may only use what was looked up this turn and the retrieved passages, and cites passages as `[1]`. A policy question with no matching documentation is answered "I don't have that information" without calling a model.
- **Failures end in a reply, not a hang.** Model calls are retried on transient errors; if a step still fails, the customer gets a fixed apology and the conversation carries on normally afterwards.
- **Hybrid retrieval.** Policy search combines vector similarity with Postgres full-text search, merged by reciprocal rank fusion (it combines the two rankings, not raw scores). A passage sharing the question's exact words can surface even when its embedding scores lower. Results still need a minimum cosine similarity, so off-topic questions return nothing. The full-text column is generated by Postgres and indexed. Turn it off with `RAG_HYBRID=false`.
- **The customer's token is never stored.** It travels inside an object in the run config, which LangGraph does not write to checkpoints.

How a document becomes searchable:

1. An admin uploads a file to `POST /api/knowledge/upload` (backend). It is stored in `UPLOAD_DIR` and recorded as `pending`.
2. The backend calls `POST /agent/ingest` with the document id.
3. The AI service reads the file, splits it into chunks, embeds them with OpenAI and writes them to `knowledge_chunks`, reporting `processing`, then `ready` or `failed` back to the backend.
4. If it fails (for example the AI service was down), fix the cause and call `POST /api/knowledge/documents/:id/reprocess`.

The agent's tools (`app/tools/`): `search_knowledge_base`, `list_my_orders`, `get_order_details`, `track_shipment`, `check_cancellation`, `check_refund_status`, `search_products`, `create_support_ticket`, `escalate_to_human` and `cancel_order`. The customer's identity is never a tool argument: it comes from the delegated token the backend issues per chat turn.

## Frontend (`frontend/`)

Next.js 16 (App Router, Cache Components) with TypeScript, Tailwind CSS 4, shadcn/ui on Base UI, TanStack Query and Recharts.

```bash
cd frontend
npm install
cp .env.example .env.local   # BACKEND_URL, defaults to http://localhost:4000
npm run dev                  # http://localhost:3000 (backend and AI service must be running)
```

Sign in with the demo accounts from `npm run db:seed` (see above). Customers land on `/dashboard`, admins on `/admin`.

| Area | Pages |
|---|---|
| Customer | `/dashboard`, `/chat` and `/chat/[id]` (streaming chat, citations, approve/decline card, escalation notice), `/orders`, `/orders/[id]` (tracking timeline, cancel, request refund), `/tickets` |
| Admin | `/admin` (overview), `/admin/conversations[/id]` (transcripts with intent, tools, latency, tokens), `/admin/tickets`, `/admin/customers[/id]` (incl. refund review), `/admin/knowledge` (upload, processing status, reprocess, delete), `/admin/metrics` |

How it fits together:

- **One origin.** The browser only calls the frontend's own `/api/*`, which `next.config.ts` forwards to the backend, so the httpOnly session cookie just works. Chat responses stream through the same proxy.
- **`proxy.ts`** redirects signed-out visitors to `/login` and keeps each role in its own area. It only reads the cookie to decide where to send people; the backend authorises every request.
- **Pages are thin server files** (title + one client component). Data is fetched in the browser with TanStack Query through `services/*`, so no page reads cookies on the server. Pages whose URL has an `[id]` stream in behind `<Suspense>`, as Cache Components requires.
- **Chat** (`hooks/use-chat.ts`) reads the server-sent events, shows the agent's status line while it works, appends tokens as they arrive, and moves the finished turn into the query cache. A pending approval survives a page reload.

```
frontend/
├── app/                 routes: (auth)/, (customer)/, admin/; each page.tsx renders one component
├── components/
│   ├── chat/  orders/  tickets/  dashboard/  admin/  auth/   feature components
│   ├── layout/          app shell (sidebar, mobile menu, user menu), navigation
│   ├── shared/          status badges, empty/error states, pagination, stat cards
│   ├── providers/       TanStack Query (incl. session-expiry redirect), tooltips, toasts
│   └── ui/              shadcn/ui components
├── hooks/               use-chat, use-current-user, use-debounced-value
├── lib/                 api-client, query-keys, format
├── services/            one module per backend resource
├── types/api.ts         response shapes
└── proxy.ts             route guard
```

| Command | What it does |
|---|---|
| `npm run dev` | Start with hot reload |
| `npm run build` / `npm start` | Production build and serve |
| `npm run lint` | ESLint |
| `npm run typecheck` | Generate route types and type-check |

## Production, testing and operations (Milestone 5)

### Running the production stack

Everything runs in containers behind Caddy, which serves HTTPS:

```bash
docker compose -f docker-compose.prod.yml up -d --build --wait             # migrations run first, automatically
docker compose -f docker-compose.prod.yml --profile seed run --rm seed     # optional: demo data + sample policies
```

Only Caddy publishes ports (80/443). The backend's `/internal` API, the AI service, Postgres and Redis are reachable only inside the stack, and Caddy answers 404 for `/internal/*`. To try it locally next to the dev setup, use other ports: `HTTP_PORT=8080 HTTPS_PORT=8443 PUBLIC_URL=https://localhost:8443`, then open https://localhost:8443.

Deploying to AWS EC2, backups and secret rotation: **[docs/deploy-ec2.md](docs/deploy-ec2.md)**.

### Tests

| Suite | Command | What it covers |
|---|---|---|
| Backend | `cd backend && npm test` | API, auth, ownership, idempotency, rate limits, chat proxy (99 tests) |
| AI service | `cd ai-service && uv run pytest` | Ingestion, retrieval, tools, the agent graph, real OpenAI client code against a local stub (218 tests) |
| Live OpenAI | `cd ai-service && uv run pytest -m live` | Embeddings, cited answers, the classifier and streaming against the real API (costs a little) |
| End to end | `cd e2e && npm install && npx playwright install chromium && npm run all` | Builds the production images, starts the stack with a stub in place of OpenAI, runs 15 API tests and a browser test (chat + approval), then removes the stack |

The end-to-end stack uses ports 8080/8443 and its own Docker project, so it can run alongside your dev setup.

### Evaluations (`ai-service/evals/`)

`dataset.jsonl` holds 59 conversation cases (the scenarios from the brief plus variants, multi-turn and prompt-injection attempts) and 14 retrieval checks. The runner sends each case through the public chat API as the demo customer, reads what the agent did from the admin API, and has an OpenAI model grade the reply against the evidence.

```bash
# Against a freshly seeded stack. It changes data (cancels order 1002); reseed afterwards.
cd ai-service && uv run python -m evals.run_evals --base-url https://localhost:8443 --insecure
uv run python -m evals.run_evals --only cancellation --no-judge     # a quick subset, no grading
```

Reports go to `ai-service/evals/reports/` (Markdown and JSON). The run fails if intent accuracy < 90%, tool selection < 90% or the hallucination rate > 5%.

Last complete run (gpt-4.1-mini agent, gpt-4.1 grader):

| Metric | Result |
|---|---|
| Intent accuracy | 100% |
| Tool selection accuracy | 100% |
| Tool execution success | 100% |
| Asked for approval exactly when it should | 100% |
| Escalated exactly when it should | 100% |
| Cited an expected source | 100% |
| Answer correctness (graded) | 100% |
| Retrieval precision / recall | 63% / 92% |
| Response time, median / 95th percentile | 2.5 s / 4.4 s |

The hallucination rate is not yet trustworthy. In that run the grader counted greetings, questions and "order not found" statements as unsupported claims. The grader now classifies each statement and requires a quote it can check against the evidence, but that version has not completed a run yet. That run also had one retrieval miss: "price drop after purchase" style queries ranked the price-match FAQ below refund-policy passages. Hybrid search (below) was added to address it; it is tested, but has not yet been re-measured with real embeddings.

### Continuous integration

`.github/workflows/ci.yml` runs on every push to `main` and every pull request:

- **backend**: typecheck, build and tests, against a Postgres service.
- **ai-service**: lint, format check and tests (no OpenAI calls).
- **frontend**: lint, typecheck and build.
- **e2e**: builds the production images and runs the end-to-end suite.

No secrets are needed. Live OpenAI tests and evals are run by hand.

### Observability and security

- **Logs.** JSON logs from the backend (pino) and the AI service (structlog). `X-Request-ID` follows a request from the browser through the backend and the AI service and back, and error responses include it as `requestId`.
- **Per-turn records.** Every assistant turn records its intent, tools, malfunctioning tools, sources, tokens and latency. These feed the admin **Agent performance** page.
- **Tracing.** Optional LangSmith tracing: `LANGSMITH_TRACING=true` plus `LANGSMITH_API_KEY`. It is off by default because it sends conversations to LangSmith.
- **Access control.** Sessions are httpOnly, Secure (in production), SameSite cookies, and session secrets rotate with `JWT_SECRET_PREVIOUS`. Rate limits on the API, login, chat and uploads are configurable via `RATE_LIMIT_*`. helmet and strict CORS are on.
- **AI service isolation.** It only talks to the backend with a shared service token plus a short-lived per-customer token. Its database role can touch `knowledge_chunks` and its own checkpoint schema only. Cancelling an order always needs the customer's explicit approval.
- **Admin accounts** for a real deployment: `npm run user:create-admin` (see the deploy guide).

## Status


| Milestone | Scope | State |
|---|---|---|
| M0 | Repo and infrastructure | Done |
| M1 | Node backend: schema, APIs, seed data | Done |
| M2 | Python AI service: RAG and tools | Done |
| M3 | LangGraph agent, approval flow, streaming chat | Done |
| M4 | Frontend | Done |
| M5 | Production readiness, evals, deployment | Done (EC2 deployment documented, not performed) |
