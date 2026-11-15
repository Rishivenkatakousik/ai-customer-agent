import psycopg
import pytest

from app.rag.vector_store import ChunkRecord
from tests.fakes import HashingEmbeddings

pytestmark = pytest.mark.integration

embedder = HashingEmbeddings()


def record(text: str, **metadata) -> ChunkRecord:
    return ChunkRecord(content=text, embedding=embedder.embed_query(text), metadata=metadata)


async def test_the_database_column_matches_the_configured_dimension(store, settings):
    assert await store.column_dimension() == settings.embedding_dim == 1536


async def test_stores_chunks_and_finds_the_nearest_ones_first(store, make_document):
    document = make_document("policies.txt")
    await store.replace_document_chunks(
        document["id"],
        [
            record(
                "Refunds are accepted within 30 days of delivery.", filename="policies.txt", chunk_index=0
            ),
            record("Standard shipping takes 3 to 5 business days.", filename="policies.txt", chunk_index=1),
            record("Electronics have a one year limited warranty.", filename="policies.txt", chunk_index=2),
        ],
    )

    hits = await store.similarity_search(embedder.embed_query("how many days does shipping take"), k=3)

    assert hits[0].metadata["chunk_index"] == 1
    assert hits[0].content == "Standard shipping takes 3 to 5 business days."
    assert hits[0].document_id == document["id"]
    assert [hit.score for hit in hits] == sorted((hit.score for hit in hits), reverse=True)
    assert 0 < hits[0].score <= 1


async def test_min_score_drops_irrelevant_chunks_and_k_limits_the_count(store, make_document):
    document = make_document()
    await store.replace_document_chunks(
        document["id"], [record(f"Shipping fact number {n} about delivery times.") for n in range(6)]
    )

    assert len(await store.similarity_search(embedder.embed_query("shipping delivery"), k=4)) == 4
    unrelated = embedder.embed_query("quantum chromodynamics lecture")
    assert await store.similarity_search(unrelated, k=4, min_score=0.1) == []


async def test_identical_text_scores_one(store, make_document):
    document = make_document()
    text = "Gift cards never expire."
    await store.replace_document_chunks(document["id"], [record(text)])
    (hit,) = await store.similarity_search(embedder.embed_query(text), k=1)
    assert hit.score == pytest.approx(1.0, abs=1e-6)


async def test_replacing_a_documents_chunks_leaves_no_old_ones_behind(store, make_document):
    document, other = make_document("a.txt"), make_document("b.txt")
    await store.replace_document_chunks(
        document["id"], [record("old one"), record("old two"), record("old three")]
    )
    await store.replace_document_chunks(other["id"], [record("untouched")])

    assert await store.replace_document_chunks(document["id"], [record("new one")]) == 1

    assert await store.count_chunks(document["id"]) == 1
    assert await store.count_chunks(other["id"]) == 1


async def test_a_failed_replace_keeps_the_previous_chunks(store, make_document):
    document = make_document()
    await store.replace_document_chunks(document["id"], [record("keep me")])

    wrong_size = ChunkRecord(content="bad", embedding=[0.1, 0.2, 0.3], metadata={})
    with pytest.raises(psycopg.errors.DataException):
        await store.replace_document_chunks(document["id"], [record("new"), wrong_size])

    assert await store.count_chunks(document["id"]) == 1  # the delete was rolled back too


async def test_chunks_disappear_when_the_backend_deletes_the_document(store, make_document, owner_db):
    document = make_document()
    await store.replace_document_chunks(document["id"], [record("soon gone")])

    owner_db.execute("DELETE FROM knowledge_documents WHERE id = %s", (document["id"],))

    assert await store.count_chunks(document["id"]) == 0


async def test_chunks_cannot_be_stored_for_a_document_that_does_not_exist(store):
    with pytest.raises(psycopg.errors.ForeignKeyViolation):
        await store.replace_document_chunks("00000000-0000-4000-8000-000000000000", [record("orphan")])


class TestTheServiceRoleIsRestricted:
    """The AI service's database login can reach knowledge_chunks and nothing else."""

    @pytest.mark.parametrize(
        "table", ["users", "orders", "refund_requests", "support_tickets", "knowledge_documents"]
    )
    async def test_cannot_read_business_tables(self, pool, table):
        async with pool.connection() as conn:
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                await conn.execute(f"SELECT 1 FROM {table} LIMIT 1")
            await conn.rollback()

    async def test_cannot_change_the_schema_or_rewrite_chunks(self, pool):
        async with pool.connection() as conn:
            for statement in (
                "CREATE TABLE public.sneaky (id int)",
                "UPDATE knowledge_chunks SET content = 'tampered'",
                "TRUNCATE knowledge_chunks",
            ):
                with pytest.raises(psycopg.errors.InsufficientPrivilege):
                    await conn.execute(statement)
                await conn.rollback()
