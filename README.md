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

## AI service (`ai-service/`)

```
ai-service/
├── app/
│   ├── main.py          builds the FastAPI app
│   ├── config.py        settings from the environment
│   ├── llm.py           the only place OpenAI chat and embedding models are created
│   ├── api/             HTTP routes, request/response schemas, error envelope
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
| `POST /agent/ingest` | Start processing an uploaded document (called by the backend) |
| `POST /agent/knowledge/search` | Raw retrieval for a query, with scores |
| `POST /agent/knowledge/ask` | Answer a question from the knowledge base only, with citations |

Everything except health requires the `X-Service-Token` header. The service is meant to be reachable by the backend only.

How a document becomes searchable:

1. An admin uploads a file to `POST /api/knowledge/upload` (backend). It is stored in `UPLOAD_DIR` and recorded as `pending`.
2. The backend calls `POST /agent/ingest` with the document id.
3. The AI service reads the file, splits it into chunks, embeds them with OpenAI and writes them to `knowledge_chunks`, reporting `processing`, then `ready` or `failed` back to the backend.
4. If it fails (for example the AI service was down), fix the cause and call `POST /api/knowledge/documents/:id/reprocess`.

The agent's tools (`app/tools/`): `search_knowledge_base`, `list_my_orders`, `get_order_details`, `track_shipment`, `check_cancellation`, `check_refund_status`, `search_products`, `create_support_ticket`, `escalate_to_human` and `cancel_order`. The customer's identity is never a tool argument: it comes from the delegated token the backend issues per chat turn.

## Status

| Milestone | Scope | State |
|---|---|---|
| M0 | Repo and infrastructure | Done |
| M1 | Node backend: schema, APIs, seed data | Done |
| M2 | Python AI service: RAG and tools | Done |
| M3 | LangGraph agent, approval flow, streaming chat | Not started |
| M4 | Frontend | Not started |
| M5 | Production readiness, evals, deployment | Not started |
