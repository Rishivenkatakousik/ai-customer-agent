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


async def test_the_real_classifier_and_reply_writer_work_inside_the_agent(settings, backend):
    """Structured output, tool binding and streaming against the real models (no backend data needed)."""
    from langgraph.checkpoint.memory import InMemorySaver

    from app.agents.graph import build_graph
    from app.agents.models import build_openai_models
    from app.agents.runner import AgentRunner
    from app.agents.state import Intent
    from tests.agent_helpers import CONVERSATION, USER_TOKEN, StaticRetriever, passage

    models = build_openai_models(settings)

    async def intent_of(text: str) -> str:
        result = await models.classifier.ainvoke(f"<conversation>\nCustomer: {text}\n</conversation>")
        return result.intent

    assert await intent_of("What is your refund policy?") == Intent.FAQ
    assert await intent_of("Where is my order 1004?") == Intent.ORDER_TRACKING
    assert await intent_of("Please cancel order 1001") == Intent.ORDER_CANCELLATION
    assert await intent_of("I was charged twice, let me talk to a person") == Intent.HUMAN_ESCALATION

    retriever = StaticRetriever(documents=[passage("You can request a refund within 30 days of delivery.")])
    runner = AgentRunner(
        build_graph(models, settings, InMemorySaver()),
        settings=settings,
        backend=backend,
        retriever_factory=lambda: retriever,
    )
    events = [
        e
        async for e in await runner.send_message(
            CONVERSATION, "How long do I have to ask for a refund?", USER_TOKEN
        )
    ]

    done = events[-1].data
    assert events[-1].type == "done" and done["error"] is None
    assert done["intent"] == "FAQ" and "30" in done["message"] and "[1]" in done["message"]
    assert done["usage"]["prompt_tokens"] > 0
    assert sum(1 for e in events if e.type == "token") > 1  # the reply was streamed
