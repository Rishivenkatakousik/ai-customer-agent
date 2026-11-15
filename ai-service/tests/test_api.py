import shutil

import httpx
import pytest

from app.main import create_app
from app.rag.qa import NO_ANSWER
from app.services.container import Services
from app.utils.errors import ConfigurationError
from tests.conftest import SEED_DOCS, SERVICE_TOKEN
from tests.fakes import HashingEmbeddings, ScriptedChatModel

pytestmark = pytest.mark.integration

AUTH = {"X-Service-Token": SERVICE_TOKEN}


@pytest.fixture
def llm() -> ScriptedChatModel:
    return ScriptedChatModel(responses=["Standard shipping takes 3 to 5 business days [1]."])


@pytest.fixture
def services(settings, pool, backend, store, llm) -> Services:
    embeddings = HashingEmbeddings()
    return Services(
        # The bag-of-words test embeddings score lower than a real model, hence the lower threshold.
        settings=settings.model_copy(update={"rag_min_score": 0.12}),
        pool=pool,
        backend=backend,
        store=store,
        embeddings_factory=lambda: embeddings,
        chat_model_factory=lambda: llm,
    )


@pytest.fixture
async def client(services):
    transport = httpx.ASGITransport(app=create_app(services=services))
    async with httpx.AsyncClient(transport=transport, base_url="http://ai.test") as client:
        yield client


@pytest.fixture
def uploaded(make_document, upload_dir, backend_api):
    """A sample document in the upload folder, known to the (mocked) backend."""

    def _upload(name: str) -> tuple[dict, list[bytes]]:
        document = make_document(name, name.rsplit(".", 1)[-1])
        shutil.copyfile(SEED_DOCS / name, upload_dir / document["storagePath"])
        reports: list[bytes] = []
        backend_api.get(f"/knowledge/documents/{document['id']}").respond(json={"data": document})
        backend_api.patch(f"/knowledge/documents/{document['id']}/status").mock(
            side_effect=lambda request: (
                reports.append(request.read()),
                httpx.Response(200, json={"data": {}}),
            )[1]
        )
        return document, reports

    return _upload


async def test_health_needs_no_credentials_and_reports_configuration(client):
    response = await client.get("/agent/health")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["database"] == "ok"
    assert body["embedding_dim_matches"] is True
    assert isinstance(body["openai_configured"], bool)
    assert "token" not in response.text.lower() and "password" not in response.text.lower()


@pytest.mark.parametrize(
    ("method", "path", "body"),
    [
        ("POST", "/agent/ingest", {"document_id": "00000000-0000-4000-8000-000000000000"}),
        ("POST", "/agent/knowledge/search", {"query": "refund"}),
        ("POST", "/agent/knowledge/ask", {"question": "refund?"}),
    ],
)
async def test_every_other_endpoint_requires_the_service_token(client, backend_api, method, path, body):
    for headers in ({}, {"X-Service-Token": "wrong"}, {"X-Service-Token": ""}):
        response = await client.request(method, path, json=body, headers=headers)
        assert response.status_code == 401
        assert response.json()["error"]["code"] == "INVALID_SERVICE_TOKEN"
    assert backend_api.calls.call_count == 0


async def test_ingest_accepts_the_job_and_processes_it_in_the_background(client, uploaded, store):
    document, reports = uploaded("shipping-policy.docx")

    response = await client.post("/agent/ingest", json={"document_id": document["id"]}, headers=AUTH)

    assert response.status_code == 202
    assert response.json() == {"document_id": document["id"], "status": "accepted"}
    # The ASGI test transport returns once background work has finished.
    chunk_count = await store.count_chunks(document["id"])
    assert chunk_count > 0
    assert reports == [
        b'{"status":"processing"}',
        f'{{"status":"ready","chunkCount":{chunk_count}}}'.encode(),
    ]


async def test_ingest_only_accepts_a_document_id(client):
    for body in (
        {"document_id": "not-a-uuid"},
        {},
        {"document_id": "00000000-0000-4000-8000-000000000000", "path": "/etc/passwd"},
    ):
        response = await client.post("/agent/ingest", json=body, headers=AUTH)
        assert response.status_code == 400, body
        assert response.json()["error"]["code"] == "VALIDATION_ERROR"


async def test_search_returns_scored_passages(client, uploaded):
    document, _ = uploaded("shipping-policy.docx")
    await client.post("/agent/ingest", json={"document_id": document["id"]}, headers=AUTH)

    response = await client.post(
        "/agent/knowledge/search",
        json={"query": "How long does standard shipping take?", "k": 2},
        headers=AUTH,
    )

    assert response.status_code == 200
    body = response.json()
    assert 1 <= len(body["results"]) <= 2
    top = body["results"][0]
    assert top["filename"] == "shipping-policy.docx"
    assert top["document_id"] == document["id"]
    assert "3 to 5 business days" in top["content"]
    assert body["min_score"] <= top["score"] <= 1

    nothing = await client.post(
        "/agent/knowledge/search", json={"query": "unladen swallow airspeed"}, headers=AUTH
    )
    assert nothing.json()["results"] == []


async def test_ask_answers_with_citations_and_admits_when_it_does_not_know(client, uploaded, llm):
    document, _ = uploaded("shipping-policy.docx")
    await client.post("/agent/ingest", json={"document_id": document["id"]}, headers=AUTH)

    answered = await client.post(
        "/agent/knowledge/ask", json={"question": "How long does standard shipping take?"}, headers=AUTH
    )
    assert answered.status_code == 200
    assert answered.json() == {
        "answer": "Standard shipping takes 3 to 5 business days [1].",
        "grounded": True,
        "sources": [
            {
                "index": 1,
                "document_id": document["id"],
                "filename": "shipping-policy.docx",
                "page": None,
                "chunk_index": 0,
            }
        ],
    }

    unknown = await client.post(
        "/agent/knowledge/ask", json={"question": "unladen swallow airspeed?"}, headers=AUTH
    )
    assert unknown.json() == {"answer": NO_ANSWER, "grounded": False, "sources": []}
    assert len(llm.calls) == 1  # the model was only consulted for the question the documents cover


async def test_reports_a_missing_openai_key_as_503_not_a_crash(settings, pool, backend, store):
    def no_key():
        raise ConfigurationError("OPENAI_API_KEY is not set on the AI service.")

    services = Services(
        settings=settings,
        pool=pool,
        backend=backend,
        store=store,
        embeddings_factory=no_key,
        chat_model_factory=no_key,
    )
    transport = httpx.ASGITransport(app=create_app(services=services))
    async with httpx.AsyncClient(transport=transport, base_url="http://ai.test") as client:
        response = await client.post("/agent/knowledge/search", json={"query": "refund"}, headers=AUTH)

    assert response.status_code == 503
    assert response.json()["error"] == {
        "code": "NOT_CONFIGURED",
        "message": "OPENAI_API_KEY is not set on the AI service.",
    }


async def test_errors_use_the_shared_envelope_and_echo_the_request_id(client):
    response = await client.get("/agent/nope", headers={"X-Request-ID": "trace-abc-12345"})
    assert response.status_code == 404
    assert response.headers["x-request-id"] == "trace-abc-12345"
    assert response.json() == {
        "error": {"code": "NOT_FOUND", "message": "Not Found"},
        "requestId": "trace-abc-12345",
    }

    generated = await client.get("/agent/health")
    assert len(generated.headers["x-request-id"]) == 36
