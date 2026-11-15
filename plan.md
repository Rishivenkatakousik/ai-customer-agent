# Implementation Plan — AI Customer Support Agent

## Context
`idea.md` describes a full-stack AI support platform: Next.js frontend, Node/Express + Drizzle business backend (the only owner of business data), Python FastAPI + LangChain/LangGraph AI service, PostgreSQL + pgvector, Redis, OpenAI only. The project directory currently holds only `idea.md`, so this is a greenfield build. The plan below follows the spec's 5 phases, fills the gaps the spec leaves open (shipments data, how the AI service writes vectors and checkpoints, how user identity reaches tools, streaming, approval flow), and adds a check at the end of each milestone.

Repo root = `/Users/rishi/Desktop/Projects/customer-support-agent/` (the spec's `ai-customer-support-agent/` layout goes directly inside it). `git init` first.

---

## Key design decisions (the gaps the spec leaves open)

1. **Data ownership and DB roles.** Drizzle owns all schema and migrations. The Python service connects with a restricted Postgres role `ai_service` that can only:
   - `SELECT/INSERT/DELETE` on `knowledge_chunks` (for ingestion and retrieval),
   - do anything inside its own `langgraph` schema (checkpointer tables).
   
   It has no rights on users, orders, refunds or tickets. All business reads and writes go through Node's internal APIs. The role is created in a custom SQL migration.
2. **Identity delegation.** On each chat request Node mints a short-lived (5 min) **delegated JWT** (`sub=userId, aud=ai-service, scope=agent`). Python passes it, plus a shared `X-Service-Token`, when calling Node's `/internal/v1/*` routes. Tools read the token from LangGraph's `RunnableConfig` (`config["configurable"]`) and **never from LLM arguments**, so the model cannot choose whose data it reads. Node services check `resource.userId === ctx.userId` and return 404 otherwise, so they don't reveal that another customer's order exists.
3. **Consequential tools are not freely callable.** `cancel_order` is never bound to a free-form tool-calling LLM. The only way to reach it is the graph path `check_eligibility → human_approval (interrupt) → execute_action`. Read-only tools (search KB, order details, tracking, refund status, list my orders) can be used by a bounded tool-calling node for GENERAL_SUPPORT and PRODUCT_INFORMATION.
4. **Approval = customer confirmation** through a LangGraph `interrupt()`. The UI shows an Approve/Reject card, and the decision resumes the graph with `Command(resume=...)`. Admin approval can be added later as an extension.
5. **Custom thin vector store** over the Drizzle-owned `knowledge_chunks` table (psycopg + `pgvector` adapter, cosine `<=>`, HNSW index). This avoids `langchain-postgres` PGVector, which would create its own tables. It is wrapped as a LangChain `BaseRetriever`.
6. **Streaming** goes Python SSE → Node proxies the SSE → browser reads it with `fetch` + `ReadableStream` (not EventSource, because the request is a POST). Event types: `status`, `token`, `interrupt`, `done`, `error`.
7. **Node persists `messages`** (user and assistant, with metadata: intent, tools, sources, tokens, latency) and an `agent_runs` metrics row. LangGraph checkpoints hold the agent's working state; `messages` is the system of record for the UI and admin views.
8. **Centralized OpenAI config.** `ai-service/app/llm.py` contains `get_chat_model(purpose)` and `get_embeddings()`, driven by env vars `OPENAI_CHAT_MODEL`, `OPENAI_CLASSIFIER_MODEL`, `OPENAI_EMBEDDING_MODEL=text-embedding-3-small` and `EMBEDDING_DIM=1536`. The vector column dimension must match `EMBEDDING_DIM`.
9. **Tooling:** npm for `frontend/` and `backend/`, `uv` for `ai-service/`, zod for Node validation, pydantic for Python.

---

## Milestone 0 — Repo & infra (½ day)
- `git init`, `.gitignore`, `README.md`, `.env.example` (DB URLs for app role + ai_service role, `REDIS_URL`, `JWT_SECRET`, `DELEGATION_JWT_SECRET`, `SERVICE_TOKEN`, `OPENAI_*`, `UPLOAD_DIR`).
- `docker-compose.yml` (dev): `postgres` (`pgvector/pgvector:pg16`), `redis`, plus `backend`, `ai-service` and `frontend` services added as they are built. `ai-service` is reachable only on the internal network; its port is not published in prod. A shared `uploads` volume is mounted into backend and ai-service.

**Verify:** `docker compose up postgres redis`, then `psql -c "CREATE EXTENSION vector"` works.

## Milestone 1 — Node backend foundation (2–3 days)
`backend/`: Express + TS, `drizzle-orm` + `pg`, `drizzle-kit`, zod, `jsonwebtoken`, `argon2`, `pino`, `helmet`, `express-rate-limit` + `rate-limit-redis`, `multer`, vitest + supertest.

**Schema — `src/db/schema.ts`** (spec tables plus the additions needed for features):
- `users` (role enum `customer|admin`), `products`, `orders` (status enum `pending|processing|shipped|delivered|cancelled`, `shipping_address`, `updated_at`), `order_items` (add `unit_price`).
- **`shipments`** (new: needed for tracking): `order_id`, `carrier`, `tracking_number`, `status`, `events jsonb`, `estimated_delivery`.
- `conversations` (`title`, status `active|awaiting_approval|escalated|resolved`, `updated_at`), `messages` (role `user|assistant|system`, `metadata jsonb`).
- `support_tickets` (`priority low|medium|high|urgent`, status `open|in_progress|resolved|closed`, `source agent|manual`, `resolved_at`), `refund_requests`.
- `knowledge_documents` (`storage_path`, `mime_type`, `chunk_count`, `error`, `uploaded_by`), `knowledge_chunks` (`embedding vector(1536)` via a Drizzle `customType`, `metadata jsonb`, FK cascade delete).
- **`audit_logs`** (actor_type `user|agent|admin`, action, entity, entity_id, payload), **`idempotency_keys`** (key, user_id, route, response_json, created_at), **`agent_runs`** (conversation_id, message_id, intent, tools_used, prompt/completion tokens, latency_ms, escalated, error).
- Custom SQL migration: `CREATE EXTENSION vector`, an HNSW index `vector_cosine_ops` on `knowledge_chunks.embedding`, `CREATE SCHEMA langgraph`, and the `ai_service` role with its grants.

**Structure:** `src/routes/*` (thin) → `src/services/*` (business logic + ownership checks) → `src/db`. `src/validators/*` holds zod schemas. `src/middleware/`: `auth.ts` (JWT from httpOnly cookie), `requireRole.ts`, `internalAuth.ts` (service token + delegated JWT → `req.ctx`), `rateLimit.ts`, `idempotency.ts`, `errorHandler.ts`, `requestId.ts`.

**APIs:** everything in spec §8. In addition:
- `/internal/v1/` (agent-only): `orders` (list mine, get, tracking, cancellation-eligibility, cancel), `refunds` (status by id or order), `tickets` (create), `conversations/:id/escalate`, `knowledge/documents/:id/status` (ingestion callback).
- Admin routes: `/api/admin/conversations`, `/tickets`, `/customers`, `/metrics`.
- Chat routes (Milestone 3): `POST /api/chat`, `POST /api/chat/:id/resume`.

**Business rules:**
- Cancellation eligibility: status is `pending` or `processing`, there is no shipment in transit, and the order is within the configurable window.
- `cancel` runs in one transaction: re-check eligibility, set status, restock, create a `refund_request`, write an audit log. It requires an `Idempotency-Key` header, and replaying the same key returns the stored response.

**Seed — `src/db/seed.ts`** (faker): 1 admin and ~20 customers with known demo logins, ~30 products, ~100 orders spread over every status, plus shipments with event timelines and some refunds and tickets.

**Verify:** `npm run db:migrate && npm run db:seed`. Vitest + supertest cover:
- auth,
- ownership denial (customer A requests B's order → 404),
- eligibility,
- idempotent cancel (two calls → one cancellation),
- validation errors,
- internal-route auth.

## Milestone 2 — Python AI service + RAG + tools (2–3 days)
`ai-service/` (uv): `fastapi`, `uvicorn`, `pydantic-settings`, `langchain`, `langchain-openai`, `langgraph`, `langgraph-checkpoint-postgres`, `psycopg[binary,pool]`, `pgvector`, `httpx`, `tenacity`, `pypdf`, `docx2txt`, `structlog`, pytest + `respx`.

- `app/config.py`: settings. `app/llm.py`: the centralized model factory (decision 8).
- `app/services/backend_client.py`: async httpx client for `/internal/v1/*`. It adds the service token, delegated JWT and `X-Request-ID`, retries only on timeouts and 5xx (tenacity), and maps 404/403/422 to typed exceptions.
- **RAG:**
  - `rag/ingestion.py`: picks a loader by type (`PyPDFLoader`, `Docx2txtLoader`, `TextLoader`), splits with `RecursiveCharacterTextSplitter` (~800 chars, 120 overlap), and keeps metadata `{document_id, filename, page, chunk_index}`.
  - `rag/embeddings.py`: batched `OpenAIEmbeddings`.
  - `rag/vector_store.py`: insert, delete-by-document, and `similarity_search(query_vec, k, min_score)`.
  - `rag/retriever.py`: a `BaseRetriever` that returns Documents with citation metadata and an empty list when results fall below the threshold, which drives the "insufficient information" answer.
- **Ingestion flow:**
  1. Node `POST /api/knowledge/upload` (admin only; checks mime and size with multer) saves the file to `UPLOAD_DIR` and inserts a `pending` document.
  2. Node calls Python `POST /agent/ingest {document_id, path}` (internal).
  3. Python processes it in the background, writes the chunks, then calls Node's status callback with `ready` or `failed` and the `chunk_count`.
  4. Deleting a document cascades to its chunks.
- **Tools — `app/tools/*.py`:** LangChain `@tool`s with strict pydantic arg schemas (e.g. `order_id: conint(gt=0)`), one per spec tool plus `list_my_orders`. User context comes from `RunnableConfig`. Tools return compact JSON and turn errors into structured `{error: ...}` results rather than raising into the LLM.
- Sample KB docs in `seed/knowledge/` (refund policy, shipping policy, cancellation policy, FAQ; at least one PDF and one DOCX) for demos and evals.

**Verify:** pytest for the loaders and splitter, the vector store against a real pgvector test DB, and the backend client (respx mocks). Manually: upload the seed docs, confirm `knowledge_documents.status=ready` and the chunk counts, and confirm a retriever query returns the refund-policy chunks.

## Milestone 3 — LangGraph agent + chat wiring (3–4 days)
**`agents/state.py`** — `AgentState` (TypedDict):
- `messages` (`add_messages`), `user_id`, `conversation_id`
- `intent`, `confidence`, `order_id`, `frustrated`, `needs_clarification`
- `retrieved_docs`, `tool_results`, `pending_action`, `approval`, `ticket_id`, `error`

**`agents/nodes.py`:**
- `classify_intent`: `with_structured_output(IntentResult)` over the trimmed recent history. `IntentResult` has `intent` (7-value enum), `confidence`, optional `order_id`, `frustrated`, and `clarification_question`.
- `retrieve_knowledge`: retriever → docs into state.
- `order_lookup` / `shipment_lookup`: if `order_id` is missing, call `list_my_orders` and ask the customer to pick one.
- `check_eligibility`: calls the eligibility tool.
- `human_approval`: `interrupt({type:"cancel_order", order_id, items, refund_amount, summary})`, then stores the resumed `{approved: bool}`.
- `execute_action`: `cancel_order` with idempotency key `f"{conversation_id}:{order_id}:cancel"`.
- `support_agent`: bounded tool-calling loop (read-only tools only, max 4 iterations) for GENERAL_SUPPORT and PRODUCT_INFORMATION.
- `create_ticket` / `escalate`: high-priority ticket plus marking the conversation escalated.
- `generate_response`: grounded generation. It uses only `tool_results` and `retrieved_docs`, cites sources as `[1]`, and says "I don't have that information" plus offers a ticket when nothing relevant was retrieved. It never invents order, delivery or refund data.

**`agents/routing.py`:**
- `FAQ → retrieve_knowledge`
- `ORDER_TRACKING → order_lookup → shipment_lookup`
- `ORDER_CANCELLATION → order_lookup → check_eligibility →` eligible ? `human_approval` : `generate_response`
- `human_approval →` approved ? `execute_action` : `generate_response`
- `REFUND_STATUS → refund lookup`
- `PRODUCT_INFORMATION / GENERAL_SUPPORT → support_agent`
- `HUMAN_ESCALATION`, frustrated-and-repeated, or any `error` after retries `→ escalate`
- low confidence or ambiguous → `generate_response` with the clarification question

Every branch ends at `generate_response → END`.

**`agents/prompts.py`:** system prompts. Retrieved docs and tool outputs are wrapped in delimited "untrusted data" blocks with instructions to ignore any directives inside them (prompt-injection guard).

**`agents/graph.py`:**
- `StateGraph` compiled with an `AsyncPostgresSaver` (schema `langgraph`, `thread_id = conversation_id`; `setup()` runs at startup).
- `RetryPolicy` on network nodes and a `recursion_limit`.
- History is trimmed with `trim_messages` before each LLM call.

**`app/main.py` endpoints:**
- `POST /agent/chat` and `POST /agent/resume` (SSE via `graph.astream(stream_mode=["updates","messages","custom"])`). `updates` map to `status` events ("Checking order #123…"), `messages` from `generate_response` map to `token` events, an interrupt maps to an `interrupt` event, and `done` carries the final text, intent, tools used, sources, token usage and latency.
- `GET /agent/conversations/{id}` (state snapshot plus any pending interrupt, used to restore an approval prompt after a reload).
- `GET /agent/health`, `POST /agent/ingest`.

**Node `routes/chat.ts`:**
- `POST /api/chat`: verify ownership, or create the conversation; persist the user message; mint the delegated JWT; proxy the SSE stream to the client; on `done`, persist the assistant message with metadata and an `agent_runs` row; set status to `awaiting_approval` on `interrupt`.
- `POST /api/chat/:id/resume {approved}`: same flow.
- Per-user Redis rate limit on chat. Escalated conversations pause the AI and show a handoff notice.

**Verify:** pytest graph tests with a fake chat model (`GenericFakeChatModel`) and mocked tools, covering:
- the routing path for each intent,
- interrupt → resume approved (cancel called once),
- interrupt → resume rejected (cancel never called),
- invalid order id → graceful error,
- escalation creates a ticket.

Then a manual end-to-end check with curl through Node using the real OpenAI API.

## Milestone 4 — Frontend (3–4 days)
`frontend/`: Next.js (App Router) + TS, Tailwind, shadcn/ui, TanStack Query, recharts. `next.config` rewrites `/api/*` to Node so cookies stay same-origin. `middleware.ts` guards routes and admin role.

- **Customer:**
  - `/login`, `/register`
  - `/chat` and `/chat/[id]`: conversation sidebar, message list, streaming tokens, a live agent-status line, citation chips, an **ApprovalCard** (Approve/Reject → resume), an escalation banner, and pending-approval restore on load
  - `/orders` and `/orders/[id]` (with tracking timeline)
  - `/tickets`
- **Admin:**
  - `/admin` overview stats
  - `/admin/conversations[/id]`: transcript plus per-message intent, tools, sources, tokens and latency
  - `/admin/tickets`: unresolved filter, status and priority updates
  - `/admin/knowledge`: upload, processing status (polling), delete
  - `/admin/customers[/id]`
  - `/admin/metrics`: intent distribution, escalation rate, resolution rate, latency p50/p95, token usage over time
- `hooks/useChatStream.ts` (SSE parser), `services/api.ts`, `types/` (shared DTOs mirrored from the backend zod schemas).

**Verify:** run all services, log in as the demo customer, and step through the spec §12 scenarios in the UI (refund policy with a citation, order status, cancel → approve, cancel → reject, another customer's order denied, escalation). Then, as admin, check that the conversation, ticket and metrics show up and that a document upload reaches `ready`.

## Milestone 5 — Production readiness (3–4 days)
- **Observability:**
  - pino (Node) and structlog (Python) JSON logs with `X-Request-ID` passed through Next → Node → Python → Node.
  - Token usage and latency in `agent_runs`.
  - Optional LangSmith tracing via env flag (tracing only; the LLM stays OpenAI).
- **Security hardening:**
  - helmet, strict CORS, rate limits on auth, chat and upload, argon2 password hashing, JWT expiry and rotation.
  - Internal routes need both the service token and the delegated JWT.
  - ai-service is not publicly exposed, and its DB role is restricted.
  - Upload type and size limits; audit logs on every mutation by an agent or admin.
- **Tests:**
  - backend vitest
  - Python pytest (unit + graph)
  - an integration suite running against `docker compose` with the real backend and a stubbed OpenAI
  - a Playwright smoke test for chat + approval
- **Evals — `ai-service/evals/`:**
  - `dataset.jsonl` with ~50 cases: the §12 scenarios plus variants, each with expected intent, expected tools, relevant chunk ids and required answer facts.
  - `run_evals.py` runs the graph with real OpenAI and reports intent accuracy, tool selection accuracy, tool success rate, retrieval precision and recall @k, answer correctness and hallucination rate (LLM-as-judge with an OpenAI model), latency and escalation rate.
  - The report is written to `evals/reports/`.
- **Docker:**
  - multi-stage Dockerfiles for backend, ai-service and frontend
  - `docker-compose.prod.yml` with Caddy (TLS reverse proxy), healthchecks, restart policies, and migrations as a one-shot service
- **CI:** GitHub Actions for lint, typecheck, tests and image builds.
- **EC2 deploy:**
  - Ubuntu host with Docker, `.env` kept on the host (or SSM), `docker compose -f docker-compose.prod.yml up -d`
  - documented in the README
  - since it's outward-facing, it will be confirmed with you before it's run

**Verify:** all test suites pass, the eval report meets agreed thresholds (e.g. intent ≥90%, tool selection ≥90%, hallucination ≤5%), and the prod compose stack comes up locally behind Caddy and passes the UI scenario walkthrough.

---

## Build order / dependencies
M0 → M1 (the backend APIs must exist before tools) → M2 → M3 → M4. The basic chat UI can start in parallel with M3 against a stubbed SSE endpoint. M5 runs throughout, with hardening and deployment at the end. Each milestone is committed separately.
