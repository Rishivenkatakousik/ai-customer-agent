# AI Customer Support Agent

A full-stack customer support platform where an AI agent answers shoppers from company policy documents, looks up their orders, shipments and refunds, cancels an order **only after the customer explicitly approves**, and hands the conversation to a human when it should.

Three services and a database, all in one Docker Compose stack:

- **Customers** chat with the agent, track orders, request refunds and open support tickets.
- **Admins** review every conversation, manage tickets, approve refunds, maintain the knowledge base and watch agent metrics.
- **The agent** is a LangGraph workflow that can only act through the backend's internal API, with a short-lived token that names the customer it is acting for.

## Contents

1. [Features](#features)
2. [Tech stack](#tech-stack)
3. [Architecture](#architecture)
4. [Security](#security)
5. [Getting started (local development)](#getting-started-local-development)
6. [Project structure](#project-structure)
7. [API reference](#api-reference)

---

## Features

### Customers

- **Streaming chat** with the agent. Status lines show what it is doing ("Looking up order #1004…"), replies stream in token by token, and policy answers carry numbered citations `[1]` that link to the source passages.
- **Orders**: list and filter orders, view a tracking timeline, cancel an eligible order, and request a refund for a delivered one.
- **Approval card**: a cancellation pauses the chat until the customer clicks *Yes, cancel it* or *No, keep it*. The state survives a page reload or a server restart.
- **Support tickets**: open one from the dialog or ask the agent; the agent can also escalate.
- **Dashboard** with recent orders, open tickets and conversations.

### Admins

- **Overview**: counts and the list of escalated conversations.
- **Conversations**: full transcripts with, for every agent reply, the intent, tools called, sources, token counts and latency.
- **Tickets**: change status and priority inline; resolving a linked ticket returns the conversation to the agent.
- **Customers**: customer detail with order and refund history; approve or decline pending refunds.
- **Knowledge base**: upload PDF, DOCX or TXT files, watch processing status, reprocess or delete documents.
- **Agent performance**: metrics charts with a date range and a table view.

### What the agent can and cannot do

| The agent can | The agent cannot |
|---|---|
| Answer policy and FAQ questions from the knowledge base, with citations | Invent policy. If the documents do not cover a question, it says so |
| Look up the signed-in customer's orders, shipments, refunds and products | See another customer's data. Identity is never a tool argument |
| Check whether an order can be cancelled and explain why not | Cancel without an explicit yes from the customer |
| Create a support ticket and escalate the conversation to a human | Issue refunds (it can only report refund status) |
| Ask a clarifying question when a request is unclear | Act when its confidence in the intent is low |

---

## Tech stack

| Layer | Technology | Role |
|---|---|---|
| Frontend | Next.js 16 (App Router, Cache Components), React 19, TypeScript, Tailwind CSS 4, shadcn/ui on Base UI, TanStack Query, Recharts | Customer and admin web app |
| Backend | Node.js 24, Express 5, TypeScript, Drizzle ORM, Zod, pino, argon2, jsonwebtoken, helmet, express-rate-limit | Authentication, all business data, validation, business rules |
| AI service | Python 3.13, FastAPI, LangGraph, LangChain (`langchain-openai`, `langchain-text-splitters`), psycopg, pgvector, structlog | Intent classification, retrieval (RAG), tool execution, agent workflow |
| LLM provider | OpenAI only: `gpt-4.1-mini` (chat and classifier), `text-embedding-3-small` (embeddings), `gpt-4.1` (eval grader) | Language and embeddings |
| Database | PostgreSQL 16 with pgvector and full-text search | Business data, vectors, agent checkpoints, chunk search |
| Cache | Redis 7 | Rate-limit counters |
| Reverse proxy | Caddy 2 | HTTPS (automatic Let's Encrypt), routing, blocks `/internal/*` |
| Containers | Docker, Docker Compose | Local infrastructure and the production stack |
| Quality | Vitest, pytest, Playwright, ESLint, ruff, GitHub Actions | Tests, linting, end-to-end checks, CI |

---

## Architecture

```mermaid
flowchart LR
    Browser -->|HTTPS| Caddy
    Caddy -->|/api/*| Backend
    Caddy -->|everything else| Frontend
    Caddy -.->|/internal/* → 404| X((blocked))
    Frontend -->|/api/* proxied| Backend
    Backend -->|/internal/v1 + service token| AI["AI service<br/>(FastAPI + LangGraph)"]
    AI -->|internal business APIs<br/>service token + delegated token| Backend
    Backend --> PG[("PostgreSQL 16<br/>+ pgvector")]
    Backend --> Redis[("Redis 7")]
    AI --> PG
    AI -->|embeddings, chat| OpenAI["OpenAI API"]
```

### Services

| Service | Owns | Does not do |
|---|---|---|
| `frontend/` | The customer and admin UI. Renders data it fetches from the backend | Authorise anything. `proxy.ts` only decides where to redirect people |
| `backend/` | Users and sessions, products, orders, refunds, tickets, conversations, the knowledge-document record, audit data. Every mutation and every ownership check | Call OpenAI |
| `ai-service/` | The agent: intent classification, retrieval, tool calls, the LangGraph checkpoints, document chunking and embedding | Read business tables directly. It has no database access to them |
| PostgreSQL | Everything persistent. Schemas: `public` (business data, `knowledge_chunks`), `langgraph` (agent checkpoints) | |
| Redis | Rate-limit counters | Any business state |

**Data ownership rule:** the backend is the only writer of business data. The AI service reaches it through `/internal/v1`, which mirrors the order, refund, ticket and product routes. The database role used by the AI service is restricted to `knowledge_chunks` (select, insert, delete) and the `langgraph` schema. See [Security](#security).

### One chat turn

1. The browser posts a message to `POST /api/chat`. The backend checks the session and the conversation's ownership, stores the user message, and mints a **delegation token** naming the customer and conversation (valid for `DELEGATION_JWT_TTL_SECONDS`, default 300).
2. The backend forwards the message to the AI service with the service token and the delegation token. The AI service runs the LangGraph workflow.
3. Each tool call is an HTTP request back to `/internal/v1`, carrying both tokens. The backend re-checks the customer's rights on every call.
4. Progress and tokens are streamed as server-sent events, through the backend and the frontend proxy, to the browser.
5. The finished reply, its citations and any approval request are stored. Only the reply, citations and approval request reach the customer; the agent's internal metadata stays with the admin views.

### Agent workflow

```mermaid
flowchart TD
    START((start)) --> CLASSIFY

    CLASSIFY["<b>classify_intent</b><br/>one structured model call"]
    CLASSIFY -->|error| RESPOND
    CLASSIFY -->|clarification needed| RESPOND
    CLASSIFY -->|HUMAN_ESCALATION or 2+ frustrated messages| ESCALATE
    CLASSIFY -->|FAQ| RETRIEVE
    CLASSIFY -->|ORDER_TRACKING or ORDER_CANCELLATION| ORDER
    CLASSIFY -->|REFUND_STATUS| REFUND
    CLASSIFY -->|PRODUCT_INFORMATION or GENERAL_SUPPORT| SUPPORT

    subgraph Knowledge["Policy questions"]
        RETRIEVE["<b>retrieve_knowledge</b><br/>hybrid search: vector + full-text"]
    end

    subgraph Orders["Orders"]
        ORDER["<b>order_lookup</b>"]
        ORDER -->|order not found or unclear| RESPOND
        ORDER -->|tracking| SHIPMENT["<b>shipment_lookup</b>"]
        ORDER -->|cancellation| ELIGIBLE["<b>check_eligibility</b>"]
        ELIGIBLE -->|not eligible| RESPOND
        ELIGIBLE -->|eligible| APPROVAL
        APPROVAL{{"<b>human_approval</b><br/>run pauses for the customer"}}
        APPROVAL -->|declined| RESPOND
        APPROVAL -->|approved| CANCEL["<b>execute_action</b><br/>cancel order"]
    end

    REFUND["<b>refund_lookup</b><br/>status only, never issues refunds"]

    subgraph Support["General support"]
        SUPPORT["<b>support_agent</b>"]
        SUPPORT -->|wants a tool| TOOLS["<b>support_tools</b>"]
        TOOLS --> SUPPORT
        SUPPORT -->|no tool call, or step limit reached| RESPOND
    end

    ESCALATE["<b>escalate</b><br/>creates a ticket, stops AI replies"]

    RETRIEVE --> RESPOND
    SHIPMENT --> RESPOND
    REFUND --> RESPOND
    CANCEL --> RESPOND
    ESCALATE --> RESPOND
    RESPOND["<b>generate_response</b><br/>grounded reply, citations"] --> END((end))

    classDef write fill:#fde2e2,stroke:#b42318,color:#000
    classDef gate fill:#fff4d6,stroke:#b54708,color:#000
    class CANCEL write
    class APPROVAL gate
```

**Reading the diagram**

- Every path ends in `generate_response`, so a turn always produces a reply.
- `execute_action` (the only step that changes an order) can be reached only through `human_approval`, with an explicit yes. The general-support agent never gets the cancel tool.
- Any step that fails hands over to an error handler, which still produces a reply. Model calls are retried first.
- Support tool use is bounded by `AGENT_MAX_PLANNER_STEPS` (default 3 rounds).

- **One model call classifies** the message (intent, order number, search query, frustration) with OpenAI structured outputs. Low-confidence results (below `AGENT_MIN_CONFIDENCE`, default 0.5) get a clarifying question instead of an action.
- **Cancellation is gated.** `execute_action` is reachable only through `human_approval`, which pauses the run with a LangGraph interrupt. The general-support agent is never given the cancel tool.
- **Checkpoints** are written to PostgreSQL (`langgraph` schema) after every step, keyed by conversation id. This is the agent's memory across turns and why a pending approval survives a restart.
- **Grounded replies.** The reply writer may use only what was looked up this turn and the retrieved passages. A policy question with no matching documentation returns "I don't have that information" without calling a model.
- **Failures end in a reply, not a hang.** Transient model errors are retried (`AGENT_LLM_MAX_ATTEMPTS`). If a step still fails, the customer gets a fixed apology and the conversation continues normally afterwards.
- **Escalation stops the AI.** Once a conversation is `escalated`, further messages are stored for the support team and answered with a fixed note. Resolving the linked ticket hands the conversation back.

The agent's tools (`ai-service/app/tools/`): `search_knowledge_base`, `list_my_orders`, `get_order_details`, `track_shipment`, `check_cancellation`, `check_refund_status`, `search_products`, `create_support_ticket`, `escalate_to_human`, `cancel_order` (approval-gated, see above).

### Knowledge base ingestion

1. An admin uploads a file to `POST /api/knowledge/upload`. The backend checks the extension and MIME type, stores the file in `UPLOAD_DIR` under a random name, and records the document as `pending`.
2. The backend calls the AI service's `POST /agent/ingest` with the document id.
3. The AI service extracts the text, splits it (`RAG_CHUNK_SIZE`, `RAG_CHUNK_OVERLAP`), embeds the chunks with OpenAI, and writes them to `knowledge_chunks`. It reports `processing`, then `ready` or `failed` to the backend.
4. If processing failed (for example, the AI service was down), fix the cause and call `POST /api/knowledge/documents/:id/reprocess`.

### Retrieval

Policy search is **hybrid**: vector similarity (pgvector, cosine) and Postgres full-text search, merged with reciprocal rank fusion. A passage that shares the question's exact words can surface even when its embedding scores lower. Results must clear a minimum similarity (`RAG_MIN_SCORE`, default 0.3), so off-topic questions return nothing. The full-text column is generated and indexed by Postgres. Turn hybrid search off with `RAG_HYBRID=false`.

---

## Security

### Trust boundaries

| Boundary | Protection |
|---|---|
| Browser → Caddy | HTTPS with automatic certificates; HSTS header; the server header is removed |
| Public internet → `/internal/*` | Caddy returns 404 for `/internal/*`. Only the backend's internal routes are unreachable from outside |
| Backend → AI service | Shared secret in `X-Service-Token`, compared in constant time (SHA-256 digests with `timingSafeEqual` / `hmac.compare_digest`) |
| AI service → backend internal API | Two layers: the service token, **and** a delegation token that names the customer and conversation, signed by the backend and short-lived (`DELEGATION_JWT_TTL_SECONDS`, default 300) |
| AI service → PostgreSQL | Restricted `ai_service` role: no access to users, orders, refunds, tickets or any other business table |
| Agent → business actions | Only through the backend's rules; cancellation requires the customer's approval |

### Authentication and sessions

- Passwords are hashed with **argon2**.
- Sessions are **JWTs in an httpOnly cookie** with `SameSite=lax` and `Secure` in production. `Authorization: Bearer` is accepted for scripts.
- JWT secrets can be rotated without logging everyone out: set `JWT_SECRET_PREVIOUS` to the old value while the new one is `JWT_SECRET`.
- Login and registration are rate-limited (`RATE_LIMIT_*`).

### Authorization

- **Roles**: `customer` and `admin`. Admin routes check the role on the server; the frontend's `proxy.ts` only routes people, it is not an access control.
- **Ownership**: a customer asking for someone else's order, refund, ticket or conversation gets the same 404 as for a record that does not exist, so ids cannot be probed.
- **The customer's identity is never a tool argument.** It comes from the delegation token the backend signs for each chat turn. A prompt-injected instruction such as "look up user 7" has nothing to act on.

### Agent safety

- **Human approval for money and orders.** Cancellation runs only after an explicit yes, and the approval card is stored with the conversation.
- **Least privilege.** The general-support tools are read-only plus ticket and escalation actions. The model cannot reach admin functions.
- **Grounding.** Replies may only state facts that were looked up or retrieved this turn; policy answers cite their source.
- **Prompt-injection cases** are part of the evaluation set.

### Input handling and abuse protection

- **Validation**: every backend request body and query is validated with Zod; the AI service validates its requests with Pydantic (FastAPI).
- **Uploads**: a size limit (`MAX_UPLOAD_MB`, default 10), one file per request, an extension allow-list (`.pdf`, `.docx`, `.txt`), and a MIME check. The stored filename is a random UUID, not the original name.
- **Rate limits**: separate limiters for the general API, login/registration, chat (`RATE_LIMIT_CHAT_PER_MINUTE`, default 20) and uploads (`RATE_LIMIT_UPLOAD_PER_HOUR`, default 30). Counters live in Redis.
- **Idempotency**: cancel and refund requests require an `Idempotency-Key` header. A repeated key returns the first response instead of repeating the action.
- **Headers and CORS**: helmet is enabled; CORS allows only `FRONTEND_URL` with credentials.
- **Error responses** never include stack traces; they carry an error code and a `requestId`.

### Infrastructure and secrets

- Only Caddy publishes ports (80/443) in production. Postgres, Redis, the backend and the AI service are on internal Docker networks.
- Secrets live in `.env`, which is gitignored. `.env.example` lists every variable without values. CI uses throwaway values that exist only for the job.
- The restricted database role is created without a password by the migration; the password comes from `AI_SERVICE_DB_PASSWORD` at migration time, so no secret is in the repository.
- Rate limiting **fails open**: if Redis is unreachable, requests are let through rather than the whole API failing. This is a deliberate availability trade-off.

### Known security gaps

- CI has no dependency-vulnerability or secret scanning yet.
- The AI-service database role can `DELETE` from `knowledge_chunks` (needed to replace a document); no row-level restriction applies.
- Admin accounts are created with `npm run user:create-admin`; there is no in-app admin invitation flow.
- The production deployment (EC2) is documented but has not been performed, so the production hardening checklist in [`docs/deploy-ec2.md`](docs/deploy-ec2.md) is untested.

---

## Getting started (local development)

### Prerequisites

- Docker with Compose v2
- Node.js 24 and npm
- Python 3.13 and [uv](https://docs.astral.sh/uv/)
- An OpenAI API key (needed for chat and document embedding)

### Steps

```bash
cp .env.example .env         # set JWT_SECRET, DELEGATION_JWT_SECRET, SERVICE_TOKEN, AI_SERVICE_DB_PASSWORD
                             # (openssl rand -hex 32) and OPENAI_API_KEY
docker compose up -d         # PostgreSQL (pgvector) and Redis
docker compose ps            # both should show "healthy"

cd backend
npm install
npm run db:migrate           # schema, pgvector, the restricted ai_service role
npm run db:seed              # demo shop: 21 users, 30 products, 100 orders (replaces existing data)
npm run dev                  # http://localhost:4000

# second terminal
cd ai-service
uv sync                      # Python 3.13 dependencies into .venv
uv run python -m app         # http://localhost:8000

cd ../backend
npm run db:seed:knowledge    # uploads seed/knowledge/* and waits until each is "ready"

# third terminal
cd frontend
npm install
cp .env.example .env.local   # BACKEND_URL defaults to http://localhost:4000
npm run dev                  # http://localhost:3000
```

Stop the infrastructure with `docker compose down`. Add `-v` to delete the database and Redis data too.

### Demo accounts

| Role | Email | Password |
|---|---|---|
| Admin | `admin@example.com` | `Admin1234!` |
| Customer | `demo@example.com` | `Demo1234!` |

Customers land on `/dashboard`, admins on `/admin`. Any other seeded customer uses `Password123!`; find their email on the admin Customers page.

The demo customer owns orders **#1001–#1010**, one for each situation the agent must handle:

| Order | Situation | Expected |
|---|---|---|
| 1001 | Pending, placed 2 h ago | Can be cancelled |
| 1002 | Processing, placed 20 h ago | Can be cancelled |
| 1003 | Processing, placed 5 days ago | Cancel refused: window expired |
| 1004 | Shipped, in transit | Tracking shows; cancel refused |
| 1006 | Delivered | Refund button shows |
| 1007 | Delivered, refund processed | Refund shown as processed |
| 1009 | Cancelled | Refund approved |
| 1010 | Delivered, refund pending | Admin can approve it |

Cancelling 1001 or 1002 changes data. To reset, run `npm run db:seed` in `backend/`.

---

## Project structure

```
customer-support-agent/
├── backend/            Express API, Drizzle schema and migrations, tests
├── ai-service/         FastAPI + LangGraph agent, RAG, evals, tests
├── frontend/           Next.js customer and admin app
├── e2e/                Playwright end-to-end tests and the stack scripts
├── seed/knowledge/     sample policy documents loaded by the seed
├── docs/               deployment guide (EC2)
├── .github/workflows/  CI
├── docker-compose.yml        local infrastructure: PostgreSQL + Redis
├── docker-compose.prod.yml   full production stack
├── docker-compose.e2e.yml    overrides used by the end-to-end stack
├── Caddyfile           HTTPS and routing for the production stack
└── .env.example        every configuration variable, documented
```

Inside the services:

| Path | Contents |
|---|---|
| `backend/src/routes/` | One thin HTTP router per resource |
| `backend/src/services/` | Business logic and ownership checks |
| `backend/src/validators/` | Zod schemas for every request |
| `backend/src/middleware/` | Auth, roles, internal auth, rate limits, idempotency, uploads, errors |
| `backend/src/db/` | Drizzle schema, migrations, seed data, connection |
| `ai-service/app/agents/` | LangGraph state, nodes, routing, prompts, graph, runner |
| `ai-service/app/rag/` | Ingestion, embeddings, vector store, retriever, grounded QA |
| `ai-service/app/tools/` | The agent's tools, one file per area |
| `ai-service/app/llm.py` | The only place OpenAI models are created |
| `ai-service/evals/` | Evaluation dataset, runner and scoring |
| `frontend/app/` | Routes: `(auth)/`, `(customer)/`, `admin/`. Each page renders one component |
| `frontend/components/` | Feature components, layout, shared states, shadcn/ui primitives |
| `frontend/services/` | One module per backend resource |
| `frontend/proxy.ts` | Route guard that sends people to the right area |

To add a backend resource: a table in `db/schema.ts`, a validator, a service, a router, and one line in `routes/index.ts`.

---

## API reference

All responses are JSON: `{ "data": ... }`; lists add `"pagination"`. Errors are `{ "error": { "code", "message", "details?" }, "requestId" }`.

| Area | Routes |
|---|---|
| Auth | `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me` |
| Products | `GET /api/products`, `GET /api/products/:id` |
| Orders | `GET /api/orders`, `GET /api/orders/:id`, `GET /api/orders/:id/tracking`, `GET /api/orders/:id/cancellation-eligibility`, `POST /api/orders/:id/cancel` (idempotent) |
| Refunds | `GET /api/refunds`, `GET /api/refunds/:id`, `POST /api/refunds` (idempotent) |
| Tickets | `POST /api/tickets`, `GET /api/tickets`, `GET /api/tickets/:id`, `PATCH /api/tickets/:id` (admin) |
| Chat | `POST /api/chat`, `POST /api/chat/:id/resume` (both stream server-sent events) |
| Conversations | `GET /api/conversations`, `GET /api/conversations/:id/messages` |
| Knowledge (admin) | `POST /api/knowledge/upload`, `GET /api/knowledge/documents`, `POST /api/knowledge/documents/:id/reprocess`, `DELETE /api/knowledge/documents/:id` |
| Admin | `GET /api/admin/conversations[/:id]`, `GET /api/admin/customers[/:id]`, `GET /api/admin/metrics`, `PATCH /api/admin/refunds/:id` |
| Internal (AI service only) | `/internal/v1/...`: the order, refund, ticket and product routes, conversation escalation, and the ingestion status callback |

AI service endpoints (all except health need `X-Service-Token`; chat endpoints also need the delegation token as `Authorization: Bearer`):

| Endpoint | Purpose |
|---|---|
| `GET /agent/health` | Liveness, database reachability, whether the OpenAI key is set |
| `POST /agent/chat` | Run the agent on a message; streams events |
| `POST /agent/resume` | Continue a turn waiting for the customer's approval |
| `GET /agent/conversations/{id}` | What the agent holds for a conversation, including a pending approval |
| `POST /agent/ingest` | Process an uploaded document (called by the backend) |
| `POST /agent/knowledge/search` | Raw retrieval with scores |
| `POST /agent/knowledge/ask` | Answer from the knowledge base only, with citations |

### Chat stream events

`POST /api/chat` with `{ "message": "...", "conversationId"?: "<uuid>" }`, and `POST /api/chat/:id/resume` with `{ "approved": true | false }`. Both respond with `text/event-stream`:

| Event | Data | Meaning |
|---|---|---|
| `conversation` | `conversationId`, `title`, `status`, `userMessageId` | Always first |
| `status` | `message` | What the agent is doing |
| `token` | `text` | Part of the reply; append the pieces |
| `interrupt` | `messageId`, `type`, `order_id`, `items`, `refund_amount`, `summary` | The agent needs the customer's approval |
| `done` | `messageId`, `message`, `sources`, `awaitingApproval`, `conversationStatus`, `ticketId` | Turn complete; `message` is the full reply |
| `error` | `code`, `message` | Sent instead of `done` if the assistant could not answer |

Requests that can be refused (unknown conversation, invalid body, approval still pending) get a normal JSON error before streaming starts. While an approval is pending, new messages get `409 APPROVAL_PENDING`.

```bash
curl -N -X POST localhost:4000/api/chat -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"message":"Where is order 1004?"}'
```
