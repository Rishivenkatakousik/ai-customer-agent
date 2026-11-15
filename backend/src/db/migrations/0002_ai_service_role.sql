-- Restricted role for the Python AI service.
--
-- It can read/write knowledge_chunks (ingestion + retrieval) and owns whatever it
-- creates in the `langgraph` schema (LangGraph checkpoint tables). It has no access
-- to users, orders, refunds, tickets or any other business table: those go through
-- the backend's /internal/v1 API.
--
-- The role is created without a password. `npm run db:migrate` enables login and
-- sets the password from AI_SERVICE_DB_PASSWORD, so no secret lives in this file.

CREATE SCHEMA IF NOT EXISTS langgraph;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ai_service') THEN
    CREATE ROLE ai_service NOLOGIN;
  END IF;
  -- Unqualified names resolve to langgraph first, so the checkpointer's tables land there.
  EXECUTE format('ALTER ROLE ai_service IN DATABASE %I SET search_path = langgraph, public', current_database());
END
$$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO ai_service;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON TABLE knowledge_chunks TO ai_service;
--> statement-breakpoint
GRANT USAGE, CREATE ON SCHEMA langgraph TO ai_service;
