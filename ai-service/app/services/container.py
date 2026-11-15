"""Builds and holds the long-lived objects the service shares across requests."""

from collections.abc import Callable
from dataclasses import dataclass
from functools import cached_property

from langchain_core.embeddings import Embeddings
from langchain_core.language_models import BaseChatModel
from psycopg_pool import AsyncConnectionPool

from app import llm
from app.config import Settings
from app.rag.retriever import KnowledgeRetriever
from app.rag.vector_store import KnowledgeVectorStore
from app.services.backend_client import BackendClient
from app.services.database import create_pool
from app.services.ingestion_service import IngestionService


@dataclass
class Services:
    settings: Settings
    pool: AsyncConnectionPool
    backend: BackendClient
    store: KnowledgeVectorStore
    #: Created on first use, so the service starts without an OpenAI key and fails
    #: with a clear error only where the key is actually needed. Tests pass fakes.
    embeddings_factory: Callable[[], Embeddings]
    chat_model_factory: Callable[[], BaseChatModel]

    @classmethod
    async def create(cls, settings: Settings) -> "Services":
        pool = create_pool(settings)
        # Do not block startup on the database: /agent/health reports whether it is reachable.
        await pool.open(wait=False)
        return cls(
            settings=settings,
            pool=pool,
            backend=BackendClient(
                base_url=settings.backend_url,
                service_token=settings.service_token.get_secret_value(),
                timeout=settings.backend_timeout_seconds,
            ),
            store=KnowledgeVectorStore(pool),
            embeddings_factory=lambda: llm.get_embeddings(settings),
            chat_model_factory=lambda: llm.get_chat_model("chat", settings=settings),
        )

    @cached_property
    def embeddings(self) -> Embeddings:
        return self.embeddings_factory()

    @cached_property
    def chat_model(self) -> BaseChatModel:
        return self.chat_model_factory()

    @property
    def retriever(self) -> KnowledgeRetriever:
        return KnowledgeRetriever(
            store=self.store,
            embeddings=self.embeddings,
            embedding_dim=self.settings.embedding_dim,
            k=self.settings.rag_top_k,
            min_score=self.settings.rag_min_score,
        )

    @cached_property
    def ingestion(self) -> IngestionService:
        return IngestionService(
            settings=self.settings,
            backend=self.backend,
            store=self.store,
            embeddings_factory=lambda: self.embeddings,
        )

    async def close(self) -> None:
        await self.backend.aclose()
        await self.pool.close()
