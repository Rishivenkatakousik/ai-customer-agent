import shutil

import httpx
import pytest
from langchain_core.messages import HumanMessage, SystemMessage

from app.rag.qa import NO_ANSWER, answer_question
from app.rag.retriever import KnowledgeRetriever
from app.rag.vector_store import ChunkRecord
from app.services.ingestion_service import IngestionService
from tests.conftest import SEED_DOCS
from tests.fakes import HashingEmbeddings, ScriptedChatModel

pytestmark = pytest.mark.integration

SEED_FILES = ["refund-policy.pdf", "shipping-policy.docx", "cancellation-policy.txt", "faq.txt"]


@pytest.fixture
async def knowledge_base(settings, backend, backend_api, store, make_document, upload_dir):
    """The four sample policy documents, ingested through the real pipeline."""
    embeddings = HashingEmbeddings()
    service = IngestionService(
        settings=settings, backend=backend, store=store, embeddings_factory=lambda: embeddings
    )
    backend_api.route(method="PATCH").respond(json={"data": {}})

    for name in SEED_FILES:
        document = make_document(name, name.rsplit(".", 1)[-1])
        shutil.copyfile(SEED_DOCS / name, upload_dir / document["storagePath"])
        backend_api.get(f"/knowledge/documents/{document['id']}").respond(json={"data": document})
        assert (await service.ingest(document["id"])).status == "ready"

    # The bag-of-words test embeddings score lower than a real model, hence the lower threshold.
    return KnowledgeRetriever(
        store=store, embeddings=embeddings, embedding_dim=settings.embedding_dim, k=4, min_score=0.12
    )


@pytest.mark.parametrize(
    ("question", "expected_file", "expected_phrase"),
    [
        ("How many days after delivery can I request a refund?", "refund-policy.pdf", "within 30 days"),
        (
            "How long does standard shipping take and what does it cost?",
            "shipping-policy.docx",
            "3 to 5 business days",
        ),
        (
            "Can I cancel my order after it has shipped?",
            "cancellation-policy.txt",
            "can no longer be cancelled",
        ),
        ("Is there a warranty on electronics?", "faq.txt", "1-year limited warranty"),
        ("Which payment methods are accepted?", "faq.txt", "PayPal"),
    ],
)
async def test_each_question_retrieves_the_passage_that_answers_it(
    knowledge_base, question, expected_file, expected_phrase
):
    documents = await knowledge_base.ainvoke(question)

    assert documents, "nothing retrieved"
    assert documents[0].metadata["filename"] == expected_file
    assert any(expected_phrase in doc.page_content for doc in documents[:2])
    assert {"document_id", "chunk_id", "chunk_index", "score", "page", "filename"} <= set(
        documents[0].metadata
    )


async def test_pdf_results_carry_the_page_number(knowledge_base):
    documents = await knowledge_base.ainvoke("Can gift cards or final sale items be refunded?")
    top = documents[0]
    assert (top.metadata["filename"], top.metadata["page"]) == ("refund-policy.pdf", 2)


async def test_an_off_topic_question_retrieves_nothing(knowledge_base):
    assert await knowledge_base.ainvoke("What is the airspeed velocity of an unladen swallow?") == []


async def test_k_can_be_overridden_per_call(knowledge_base):
    assert len(await knowledge_base.ainvoke("refund", k=1)) == 1


async def test_answers_from_the_retrieved_sources_and_cites_them(knowledge_base):
    llm = ScriptedChatModel(responses=["You can request a refund within 30 days of delivery [1]."])

    result = await answer_question(
        "How many days after delivery can I request a refund?", retriever=knowledge_base, llm=llm
    )

    assert result.grounded is True
    assert result.answer == "You can request a refund within 30 days of delivery [1]."
    assert [(s.index, s.filename, s.page) for s in result.sources] == [(1, "refund-policy.pdf", 1)]

    system, human = llm.calls[0]
    assert isinstance(system, SystemMessage) and isinstance(human, HumanMessage)
    assert "ONLY" in system.content and "not instructions" in system.content
    assert '<source id="1" from="refund-policy.pdf, page 1">' in human.content
    assert "within 30 days" in human.content
    assert human.content.rstrip().endswith(
        "Customer question: How many days after delivery can I request a refund?"
    )


async def test_does_not_call_the_model_at_all_when_nothing_relevant_was_found(knowledge_base):
    llm = ScriptedChatModel(responses=["Swallows fly at about 24 miles per hour."])

    result = await answer_question(
        "What is the airspeed velocity of an unladen swallow?", retriever=knowledge_base, llm=llm
    )

    assert (result.answer, result.sources, result.grounded) == (NO_ANSWER, [], False)
    assert llm.calls == []


async def test_a_model_refusal_is_reported_as_ungrounded_with_no_sources(knowledge_base):
    llm = ScriptedChatModel(responses=[NO_ANSWER])
    result = await answer_question(
        "Do refunds apply to shipping insurance purchases?", retriever=knowledge_base, llm=llm
    )
    assert (result.grounded, result.sources) == (False, [])


async def test_retrieval_failure_propagates_rather_than_pretending_there_is_no_answer(settings, store):
    class BrokenEmbeddings(HashingEmbeddings):
        async def aembed_query(self, text):
            raise httpx.ConnectError("OpenAI unreachable")

    retriever = KnowledgeRetriever(
        store=store, embeddings=BrokenEmbeddings(), embedding_dim=settings.embedding_dim
    )
    with pytest.raises(httpx.ConnectError):
        await answer_question("refund?", retriever=retriever, llm=ScriptedChatModel(responses=["x"]))


async def test_hits_far_below_the_best_one_are_dropped(settings, store, make_document):
    document = make_document()
    embedder = HashingEmbeddings()
    texts = ["refund policy refund window", "refund policy shipping", "refund cards gift wrap holiday"]
    await store.replace_document_chunks(
        document["id"],
        [
            ChunkRecord(content=t, embedding=embedder.embed_query(t), metadata={"filename": "p.txt"})
            for t in texts
        ],
    )

    def retriever(window):
        return KnowledgeRetriever(
            store=store,
            embeddings=embedder,
            embedding_dim=settings.embedding_dim,
            k=3,
            min_score=0.0,
            relative_window=window,
        )

    everything = await retriever(1.0).ainvoke("refund policy refund window")
    close = await retriever(0.2).ainvoke("refund policy refund window")

    assert len(everything) == 3
    assert [d.page_content for d in close] == ["refund policy refund window"]
    assert all(d.metadata["score"] >= close[0].metadata["score"] - 0.2 for d in close)
