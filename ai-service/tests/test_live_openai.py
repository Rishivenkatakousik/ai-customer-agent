"""Checks against the real OpenAI API. Skipped by default (they cost money and need a key).

uv run pytest -m live
"""

import shutil

import pytest

from app import llm
from app.rag.qa import NO_ANSWER, answer_question
from app.rag.retriever import KnowledgeRetriever
from app.services.ingestion_service import IngestionService
from tests.conftest import SEED_DOCS

pytestmark = [pytest.mark.live, pytest.mark.integration]


@pytest.fixture(scope="module", autouse=True)
def _needs_key(settings):
    if not settings.openai_configured:
        pytest.skip("OPENAI_API_KEY is not set")


async def test_the_embedding_model_returns_vectors_of_the_configured_size(settings):
    vector = await llm.get_embeddings(settings).aembed_query("refund policy")
    assert len(vector) == settings.embedding_dim


async def test_rag_end_to_end_on_the_sample_policies(
    settings, backend, backend_api, store, make_document, upload_dir
):
    embeddings = llm.get_embeddings(settings)
    service = IngestionService(
        settings=settings, backend=backend, store=store, embeddings_factory=lambda: embeddings
    )
    backend_api.route(method="PATCH").respond(json={"data": {}})
    for name in ["refund-policy.pdf", "shipping-policy.docx", "cancellation-policy.txt", "faq.txt"]:
        document = make_document(name, name.rsplit(".", 1)[-1])
        shutil.copyfile(SEED_DOCS / name, upload_dir / document["storagePath"])
        backend_api.get(f"/knowledge/documents/{document['id']}").respond(json={"data": document})
        assert (await service.ingest(document["id"])).status == "ready"

    retriever = KnowledgeRetriever(
        store=store,
        embeddings=embeddings,
        embedding_dim=settings.embedding_dim,
        k=settings.rag_top_k,
        min_score=settings.rag_min_score,
    )
    chat = llm.get_chat_model("chat", settings=settings, temperature=0)

    refund = await answer_question("How long do I have to ask for a refund?", retriever=retriever, llm=chat)
    assert refund.grounded and "30" in refund.answer
    assert refund.sources and refund.sources[0].filename == "refund-policy.pdf"

    off_topic = await answer_question("Who won the 1998 football World Cup?", retriever=retriever, llm=chat)
    assert off_topic.answer == NO_ANSWER and not off_topic.grounded
