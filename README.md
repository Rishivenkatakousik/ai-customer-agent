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
| `npm run db:seed` | Reset and reload demo data |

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
| Knowledge (admin) | `POST /api/knowledge/upload`, `GET /api/knowledge/documents`, `DELETE /api/knowledge/documents/:id` |
| Admin | `GET /api/admin/conversations[/:id]`, `GET /api/admin/customers[/:id]`, `GET /api/admin/metrics`, `PATCH /api/admin/refunds/:id` |
| Internal (AI service only) | `/internal/v1/...` mirrors the order, refund, ticket and product routes, plus conversation escalation and the ingestion status callback |

Rules worth knowing:

- **Sessions** are a JWT in an httpOnly cookie (`Authorization: Bearer` also works for scripts).
- **Ownership**: a customer asking for someone else's order, refund, ticket or conversation gets the same 404 as for one that does not exist.
- **Cancel and refund requests need an `Idempotency-Key` header.** Repeating a key returns the first response instead of doing the work twice.
- **Internal routes** need the `X-Service-Token` secret, and routes that act for a customer also need a short-lived delegated token signed by the backend. The agent never gets admin rights.
- **Cancellation**: order is pending or processing, not yet with the carrier, and within `CANCELLATION_WINDOW_HOURS` (default 48). **Refunds**: delivered within `REFUND_WINDOW_DAYS` (default 30) and no refund already open.

## Status

| Milestone | Scope | State |
|---|---|---|
| M0 | Repo and infrastructure | Done |
| M1 | Node backend: schema, APIs, seed data | Done |
| M2 | Python AI service: RAG and tools | Not started |
| M3 | LangGraph agent, approval flow, streaming chat | Not started |
| M4 | Frontend | Not started |
| M5 | Production readiness, evals, deployment | Not started |
