"""Vector storage on the `knowledge_chunks` table.

The table belongs to the backend's Drizzle schema (one place for migrations). This
service connects as the restricted `ai_service` role, which may only SELECT, INSERT
and DELETE on this one table. That is why this is a thin SQL layer rather than
LangChain's PGVector store, which insists on creating and owning its own tables.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from pgvector import Vector
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from psycopg_pool import AsyncConnectionPool


@dataclass(frozen=True, slots=True)
class ChunkRecord:
    content: str
    embedding: Sequence[float]
    metadata: dict[str, Any]


@dataclass(frozen=True, slots=True)
class ScoredChunk:
    id: str
    document_id: str
    content: str
    metadata: dict[str, Any]
    #: Cosine similarity to the query, 1.0 = identical direction.
    score: float


class KnowledgeVectorStore:
    def __init__(self, pool: AsyncConnectionPool) -> None:
        self._pool = pool

    async def replace_document_chunks(self, document_id: str | UUID, chunks: Sequence[ChunkRecord]) -> int:
        """Stores a document's chunks, replacing any it already had.

        Runs in one transaction, so searches see either the old set or the new set,
        never a half-written document, and re-ingesting is safe to repeat.
        """
        async with self._pool.connection() as conn, conn.transaction(), conn.cursor() as cur:
            await cur.execute("DELETE FROM knowledge_chunks WHERE document_id = %s", (document_id,))
            if chunks:
                await cur.executemany(
                    """
                    INSERT INTO knowledge_chunks (document_id, content, embedding, metadata)
                    VALUES (%s, %s, %s, %s)
                    """,
                    [
                        (document_id, chunk.content, Vector(list(chunk.embedding)), Jsonb(chunk.metadata))
                        for chunk in chunks
                    ],
                )
        return len(chunks)

    async def delete_document_chunks(self, document_id: str | UUID) -> int:
        async with self._pool.connection() as conn:
            cursor = await conn.execute("DELETE FROM knowledge_chunks WHERE document_id = %s", (document_id,))
            return cursor.rowcount

    async def count_chunks(self, document_id: str | UUID | None = None) -> int:
        query = "SELECT count(*) FROM knowledge_chunks"
        params: tuple = ()
        if document_id is not None:
            query += " WHERE document_id = %s"
            params = (document_id,)
        async with self._pool.connection() as conn:
            row = await (await conn.execute(query, params)).fetchone()
            return int(row[0]) if row else 0

    async def similarity_search(
        self,
        query_embedding: Sequence[float],
        *,
        k: int,
        min_score: float = 0.0,
    ) -> list[ScoredChunk]:
        """The `k` nearest chunks by cosine similarity, best first, dropping any below `min_score`."""
        vector = Vector(list(query_embedding))
        async with self._pool.connection() as conn, conn.cursor(row_factory=dict_row) as cur:
            # ORDER BY the distance operator + LIMIT is the shape the HNSW index accelerates.
            await cur.execute(
                """
                SELECT id, document_id, content, metadata, 1 - (embedding <=> %(query)s) AS score
                FROM knowledge_chunks
                ORDER BY embedding <=> %(query)s
                LIMIT %(k)s
                """,
                {"query": vector, "k": k},
            )
            rows = await cur.fetchall()

        return [
            ScoredChunk(
                id=str(row["id"]),
                document_id=str(row["document_id"]),
                content=row["content"],
                metadata=row["metadata"] or {},
                score=float(row["score"]),
            )
            for row in rows
            if float(row["score"]) >= min_score
        ]

    async def column_dimension(self) -> int | None:
        """The N in the table's vector(N) column, to detect a mismatch with EMBEDDING_DIM."""
        async with self._pool.connection() as conn:
            row = await (
                await conn.execute(
                    """
                    SELECT atttypmod FROM pg_attribute
                    WHERE attrelid = to_regclass('public.knowledge_chunks') AND attname = 'embedding'
                    """
                )
            ).fetchone()
            return int(row[0]) if row and row[0] and row[0] > 0 else None
