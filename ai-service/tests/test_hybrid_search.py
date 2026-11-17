import math

import pytest
from langchain_core.embeddings import Embeddings

from app.rag.retriever import KnowledgeRetriever
from app.rag.vector_store import ChunkRecord, keyword_query

DIM = 1536


def unit(*weights: float) -> list[float]:
    """A vector with the given leading components, normalised (cosine = dot product)."""
    vector = [0.0] * DIM
    for i, weight in enumerate(weights):
        vector[i] = weight
    norm = math.sqrt(sum(v * v for v in vector))
    return [v / norm for v in vector]


QUERY = unit(1, 0)
# By meaning (cosine to QUERY): general refund text 1.00, returns text 0.98, price match 0.71.
GENERAL = ChunkRecord(
    "Refunds are issued to your original payment method.", unit(1, 0), {"filename": "refund.pdf"}
)
RETURNS = ChunkRecord(
    "Returned items must be in their original condition.", unit(1, 0.2), {"filename": "refund.pdf"}
)
PRICE_MATCH = ChunkRecord(
    "Price match: if Brightcart lowers the price within 14 days, we refund the difference.",
    unit(1, 1),
    {"filename": "faq.txt"},
)


@pytest.fixture
async def chunks(store, make_document):
    document = make_document()
    await store.replace_document_chunks(document["id"], [GENERAL, RETURNS, PRICE_MATCH])
    return document


def test_keyword_query_lets_only_words_through():
    assert (
        keyword_query("It's cheaper now?! Price-match & (refund) | !x")
        == "it | s | cheaper | now | price | match | refund | x"
    )
    assert keyword_query("  ?!  ") == ""
    assert keyword_query("refund refund REFUND") == "refund"


async def test_vector_search_alone_misses_a_passage_that_shares_the_questions_words(store, chunks):
    hits = await store.similarity_search(QUERY, k=2)
    assert [hit.content for hit in hits] == [GENERAL.content, RETURNS.content]


async def test_hybrid_search_brings_it_to_the_top(store, chunks):
    hits = await store.hybrid_search(QUERY, "will you match a lower price?", k=2)

    assert [hit.content for hit in hits] == [PRICE_MATCH.content, GENERAL.content]
    # `score` stays the cosine similarity, so thresholds keep their meaning.
    assert hits[0].score == pytest.approx(math.sqrt(0.5), abs=1e-6)


async def test_a_word_in_common_is_not_enough_when_the_meaning_is_far_off(store, chunks):
    hits = await store.hybrid_search(QUERY, "price match", k=3, min_score=0.8)
    assert PRICE_MATCH.content not in [hit.content for hit in hits]


@pytest.mark.parametrize("text", ["", "the it and", "?!", "x" * 5000, "a:b & c | !d <-> e"])
async def test_odd_query_text_falls_back_to_vector_ranking_without_errors(store, chunks, text):
    hits = await store.hybrid_search(QUERY, text, k=2)
    assert [hit.content for hit in hits] == [GENERAL.content, RETURNS.content]


async def test_the_retriever_uses_hybrid_search_when_enabled(settings, store, chunks):
    class FixedEmbeddings(Embeddings):
        def embed_documents(self, texts):
            return [QUERY for _ in texts]

        def embed_query(self, text):
            return QUERY

    def retriever(hybrid: bool) -> KnowledgeRetriever:
        return KnowledgeRetriever(
            store=store,
            embeddings=FixedEmbeddings(),
            embedding_dim=DIM,
            k=2,
            min_score=0.3,
            relative_window=0.5,
            hybrid=hybrid,
        )

    vector_only = await retriever(False).ainvoke("will you match a lower price?")
    hybrid = await retriever(True).ainvoke("will you match a lower price?")

    assert "faq.txt" not in [doc.metadata["filename"] for doc in vector_only]
    assert [doc.metadata["filename"] for doc in hybrid] == ["faq.txt", "refund.pdf"]


async def test_the_restricted_service_role_can_read_the_search_column(pool, chunks):
    async with pool.connection() as conn:
        row = await (
            await conn.execute(
                "SELECT count(*) FROM knowledge_chunks WHERE content_search @@ to_tsquery('english', 'price')"
            )
        ).fetchone()
    assert row[0] >= 1
