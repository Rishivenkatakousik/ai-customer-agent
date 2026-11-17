"""Builds and holds the long-lived objects the service shares across requests."""

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from functools import cached_property

from langchain_core.embeddings import Embeddings
from langchain_core.language_models import BaseChatModel
from langgraph.checkpoint.base import BaseCheckpointSaver
from psycopg_pool import AsyncConnectionPool

from app import llm
from app.agents.graph import build_graph
from app.agents.models import AgentModels, build_openai_models
from app.agents.runner import AgentRunner
from app.config import Settings
from app.rag.retriever import KnowledgeRetriever
from app.rag.vector_store import KnowledgeVectorStore
from app.services.backend_client import BackendClient
from app.services.checkpointer import create_postgres_checkpointer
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
    #: The agent's models and checkpoint store. Defaults: OpenAI and PostgreSQL.
    agent_models_factory: Callable[[], AgentModels] | None = None
    checkpointer_factory: Callable[[], Awaitable[BaseCheckpointSaver]] | None = None

    _runner: AgentRunner | None = field(default=None, init=False, repr=False)
    _runner_lock: asyncio.Lock = field(default_factory=asyncio.Lock, init=False, repr=False)
    _checkpoint_pool: AsyncConnectionPool | None = field(default=None, init=False, repr=False)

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
            relative_window=self.settings.rag_relative_window,
            hybrid=self.settings.rag_hybrid,
        )

    @cached_property
    def ingestion(self) -> IngestionService:
        return IngestionService(
            settings=self.settings,
            backend=self.backend,
            store=self.store,
            embeddings_factory=lambda: self.embeddings,
        )

    async def get_runner(self) -> AgentRunner:
        """The agent, built on first use.

        Building it needs the OpenAI key and the checkpoint tables. Doing that lazily
        means the service still starts (and serves health and a clear error) when
        either is missing, and simply works once they are in place.
        """
        async with self._runner_lock:
            if self._runner is None:
                models = (self.agent_models_factory or (lambda: build_openai_models(self.settings)))()
                if self.checkpointer_factory is not None:
                    checkpointer = await self.checkpointer_factory()
                else:
                    checkpointer, self._checkpoint_pool = await create_postgres_checkpointer(self.settings)
                self._runner = AgentRunner(
                    build_graph(models, self.settings, checkpointer),
                    settings=self.settings,
                    backend=self.backend,
                    retriever_factory=lambda: self.retriever,
                )
            return self._runner

    async def close(self) -> None:
        await self.backend.aclose()
        if self._checkpoint_pool is not None:
            await self._checkpoint_pool.close()
        await self.pool.close()
