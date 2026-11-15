"""Runs a knowledge document through load -> split -> embed -> store, reporting progress to the backend."""

import asyncio
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

import anyio
import openai
from langchain_core.embeddings import Embeddings
from psycopg import errors as pg_errors

from app.config import Settings
from app.rag.embeddings import embed_texts
from app.rag.ingestion import load_and_split
from app.rag.vector_store import ChunkRecord, KnowledgeVectorStore
from app.services.backend_client import BackendClient, BackendError, BackendNotFoundError
from app.utils.errors import ConfigurationError, IngestionError
from app.utils.logging import get_logger

log = get_logger(__name__)


@dataclass(frozen=True, slots=True)
class IngestionResult:
    document_id: str
    status: str  # "ready" | "failed" | "skipped"
    chunk_count: int = 0
    error: str | None = None


def _describe_failure(exc: Exception) -> str:
    """A message that is safe and useful to show an admin. Internals stay in the logs."""
    if isinstance(exc, IngestionError | ConfigurationError):
        return str(exc)
    if isinstance(exc, openai.AuthenticationError):
        return "OpenAI rejected the API key. Check OPENAI_API_KEY on the AI service."
    if isinstance(exc, openai.RateLimitError):
        return "OpenAI rate limit or quota was exceeded. Try again later."
    if isinstance(exc, openai.APIError):
        return "The embedding request to OpenAI failed. Try again later."
    return "An unexpected error occurred while processing the document."


class IngestionService:
    def __init__(
        self,
        *,
        settings: Settings,
        backend: BackendClient,
        store: KnowledgeVectorStore,
        embeddings_factory: Callable[[], Embeddings],
    ) -> None:
        self._settings = settings
        self._backend = backend
        self._store = store
        # A factory, not an instance: the service must start (and report a clear error
        # on the document) even when the OpenAI key has not been configured yet.
        self._embeddings_factory = embeddings_factory
        self._slots = asyncio.Semaphore(settings.max_concurrent_ingestions)

    def _resolve_path(self, storage_path: str) -> Path:
        # Only ever a file directly inside UPLOAD_DIR, whatever the stored value says.
        return self._settings.upload_dir / Path(storage_path).name

    async def _report(self, document_id: str, status: str, **fields) -> None:
        try:
            await self._backend.update_document_status(document_id, status=status, **fields)
        except BackendNotFoundError:
            log.info("document_gone_before_status_update", document_id=document_id, status=status)
        except BackendError as exc:
            log.error("status_update_failed", document_id=document_id, status=status, error=str(exc))

    async def ingest(self, document_id: str) -> IngestionResult:
        """Never raises: the outcome is reported to the backend and returned."""
        async with self._slots:
            try:
                document = await self._backend.get_document(document_id)
            except BackendNotFoundError:
                log.info("document_not_found", document_id=document_id)
                return IngestionResult(document_id, "skipped", error="Document no longer exists.")
            except BackendError as exc:
                log.error("document_lookup_failed", document_id=document_id, error=str(exc))
                return IngestionResult(document_id, "failed", error="Could not load document details.")

            await self._report(document_id, "processing")
            try:
                chunk_count = await self._process(document)
            except pg_errors.ForeignKeyViolation:
                # The document was deleted while we were embedding it. Nothing to store or report.
                log.info("document_deleted_during_ingestion", document_id=document_id)
                return IngestionResult(document_id, "skipped", error="Document was deleted.")
            except Exception as exc:
                message = _describe_failure(exc)
                expected = isinstance(exc, IngestionError | ConfigurationError)
                log.warning("ingestion_failed", document_id=document_id, error=message, exc_info=not expected)
                await self._report(document_id, "failed", error=message)
                return IngestionResult(document_id, "failed", error=message)

            await self._report(document_id, "ready", chunk_count=chunk_count)
            log.info("ingestion_complete", document_id=document_id, chunks=chunk_count)
            return IngestionResult(document_id, "ready", chunk_count=chunk_count)

    async def _process(self, document: dict) -> int:
        settings = self._settings
        document_id = str(document["id"])

        # File parsing is CPU-bound and blocking, so it runs off the event loop.
        chunks = await anyio.to_thread.run_sync(
            lambda: load_and_split(
                self._resolve_path(document["storagePath"]),
                document["documentType"],
                chunk_size=settings.rag_chunk_size,
                chunk_overlap=settings.rag_chunk_overlap,
                base_metadata={"filename": document["filename"]},
            )
        )

        vectors = await embed_texts(
            self._embeddings_factory(),
            [chunk.page_content for chunk in chunks],
            batch_size=settings.embedding_batch_size,
            expected_dim=settings.embedding_dim,
        )
        records = [
            ChunkRecord(content=chunk.page_content, embedding=vector, metadata=chunk.metadata)
            for chunk, vector in zip(chunks, vectors, strict=True)
        ]
        return await self._store.replace_document_chunks(document_id, records)
