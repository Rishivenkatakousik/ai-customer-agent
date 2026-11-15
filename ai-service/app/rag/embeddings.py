"""Embedding helpers on top of whatever `Embeddings` object app.llm provides."""

from itertools import batched

from langchain_core.embeddings import Embeddings

from app.utils.errors import ConfigurationError


def _check_dimension(vectors: list[list[float]], expected_dim: int) -> None:
    for vector in vectors:
        if len(vector) != expected_dim:
            raise ConfigurationError(
                f"The embedding model returned {len(vector)}-dimensional vectors but the database "
                f"column holds {expected_dim}. Check OPENAI_EMBEDDING_MODEL and EMBEDDING_DIM."
            )


async def embed_texts(
    embeddings: Embeddings,
    texts: list[str],
    *,
    batch_size: int,
    expected_dim: int,
) -> list[list[float]]:
    """Embeds texts in batches, keeping input order."""
    vectors: list[list[float]] = []
    for batch in batched(texts, batch_size, strict=False):
        vectors.extend(await embeddings.aembed_documents(list(batch)))
    _check_dimension(vectors, expected_dim)
    return vectors


async def embed_query(embeddings: Embeddings, query: str, *, expected_dim: int) -> list[float]:
    vector = await embeddings.aembed_query(query)
    _check_dimension([vector], expected_dim)
    return vector
