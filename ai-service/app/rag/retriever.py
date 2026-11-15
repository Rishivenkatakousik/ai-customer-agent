from typing import Any

from langchain_core.callbacks import AsyncCallbackManagerForRetrieverRun, CallbackManagerForRetrieverRun
from langchain_core.documents import Document
from langchain_core.embeddings import Embeddings
from langchain_core.retrievers import BaseRetriever

from app.rag.embeddings import embed_query
from app.rag.vector_store import KnowledgeVectorStore


class KnowledgeRetriever(BaseRetriever):
    """LangChain retriever over the company knowledge base.

    Returns an empty list when nothing clears `min_score`. Callers must treat that
    as "we have no documentation on this" and say so, rather than answer anyway.

    Each returned Document carries `document_id`, `filename`, `page`, `chunk_index`,
    `chunk_id` and `score` in its metadata, which is what citations are built from.
    """

    store: KnowledgeVectorStore
    embeddings: Embeddings
    embedding_dim: int
    k: int = 4
    min_score: float = 0.3

    async def _aget_relevant_documents(
        self,
        query: str,
        *,
        run_manager: AsyncCallbackManagerForRetrieverRun,
        **kwargs: Any,
    ) -> list[Document]:
        k = int(kwargs.get("k") or self.k)
        query_embedding = await embed_query(self.embeddings, query, expected_dim=self.embedding_dim)
        hits = await self.store.similarity_search(query_embedding, k=k, min_score=self.min_score)
        return [
            Document(
                page_content=hit.content,
                metadata={
                    **hit.metadata,
                    "document_id": hit.document_id,
                    "chunk_id": hit.id,
                    "score": round(hit.score, 4),
                },
            )
            for hit in hits
        ]

    def _get_relevant_documents(
        self, query: str, *, run_manager: CallbackManagerForRetrieverRun, **kwargs: Any
    ) -> list[Document]:
        raise NotImplementedError("KnowledgeRetriever is async only: use `ainvoke`.")
