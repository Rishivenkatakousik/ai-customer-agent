-- Must run before the schema migration: knowledge_chunks.embedding is a vector column.
CREATE EXTENSION IF NOT EXISTS vector;
