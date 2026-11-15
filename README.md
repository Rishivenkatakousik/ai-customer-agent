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
```

Check that pgvector is available:

```bash
docker compose exec postgres sh -c \
  'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT name, default_version FROM pg_available_extensions WHERE name = '"'"'vector'"'"'"'
```

Stop the stack with `docker compose down` (add `-v` to also delete the database and Redis data).

## Status

| Milestone | Scope | State |
|---|---|---|
| M0 | Repo and infrastructure | Done |
| M1 | Node backend: schema, APIs, seed data | Not started |
| M2 | Python AI service: RAG and tools | Not started |
| M3 | LangGraph agent, approval flow, streaming chat | Not started |
| M4 | Frontend | Not started |
| M5 | Production readiness, evals, deployment | Not started |
