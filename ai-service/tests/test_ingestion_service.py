import json
import shutil

import httpx
import openai
import pytest

from app.services.ingestion_service import IngestionService
from app.utils.errors import ConfigurationError
from tests.conftest import SEED_DOCS
from tests.fakes import HashingEmbeddings

pytestmark = pytest.mark.integration


@pytest.fixture
def embeddings() -> HashingEmbeddings:
    return HashingEmbeddings()


@pytest.fixture
def service(settings, backend, store, embeddings) -> IngestionService:
    return IngestionService(
        settings=settings, backend=backend, store=store, embeddings_factory=lambda: embeddings
    )


@pytest.fixture
def register(make_document, upload_dir, backend_api):
    """Puts a file in the upload folder, registers it, and stubs the backend routes for it."""

    def _register(source_name: str, *, content: bytes | None = None) -> tuple[dict, list[dict]]:
        kind = source_name.rsplit(".", 1)[-1]
        document = make_document(source_name, kind)
        target = upload_dir / document["storagePath"]
        if content is None:
            shutil.copyfile(SEED_DOCS / source_name, target)
        else:
            target.write_bytes(content)

        reports: list[dict] = []

        def record_status(request: httpx.Request) -> httpx.Response:
            reports.append(json.loads(request.read()))
            return httpx.Response(200, json={"data": {"id": document["id"]}})

        backend_api.get(f"/knowledge/documents/{document['id']}").respond(json={"data": document})
        backend_api.patch(f"/knowledge/documents/{document['id']}/status").mock(side_effect=record_status)
        return document, reports

    return _register


@pytest.mark.parametrize(
    ("name", "phrase", "expects_pages"),
    [
        ("refund-policy.pdf", "within 30 days", True),
        ("shipping-policy.docx", "3 to 5 business days", False),
        ("cancellation-policy.txt", "within 48 hours", False),
    ],
)
async def test_ingests_each_supported_file_type(service, store, register, pool, name, phrase, expects_pages):
    document, reports = register(name)

    result = await service.ingest(document["id"])

    assert result.status == "ready"
    assert result.chunk_count == await store.count_chunks(document["id"]) > 0
    assert reports == [{"status": "processing"}, {"status": "ready", "chunkCount": result.chunk_count}]

    async with pool.connection() as conn:
        rows = await (
            await conn.execute(
                "SELECT content, metadata FROM knowledge_chunks WHERE document_id = %s ORDER BY (metadata->>'chunk_index')::int",
                (document["id"],),
            )
        ).fetchall()
    assert any(phrase in content for content, _ in rows)
    assert [meta["chunk_index"] for _, meta in rows] == list(range(len(rows)))
    assert {meta["filename"] for _, meta in rows} == {name}
    assert all((meta["page"] is not None) == expects_pages for _, meta in rows)


async def test_embeds_in_batches_of_the_configured_size(settings, backend, store, register, embeddings):
    small_batches = settings.model_copy(
        update={"embedding_batch_size": 2, "rag_chunk_size": 300, "rag_chunk_overlap": 40}
    )
    service = IngestionService(
        settings=small_batches, backend=backend, store=store, embeddings_factory=lambda: embeddings
    )
    document, _ = register("faq.txt")

    result = await service.ingest(document["id"])

    assert result.chunk_count > 4
    assert all(len(batch) <= 2 for batch in embeddings.calls)
    assert sum(len(batch) for batch in embeddings.calls) == result.chunk_count


async def test_reingesting_replaces_chunks_instead_of_duplicating_them(service, store, register):
    document, _ = register("faq.txt")
    first = await service.ingest(document["id"])
    second = await service.ingest(document["id"])
    assert first.chunk_count == second.chunk_count == await store.count_chunks(document["id"])


async def test_an_unreadable_file_is_reported_as_failed_with_a_helpful_message(service, store, register):
    document, reports = register("scan.pdf", content=b"%PDF-1.7 not a real pdf")

    result = await service.ingest(document["id"])

    assert result.status == "failed"
    assert reports == [
        {"status": "processing"},
        {"status": "failed", "error": "The PDF could not be read. It may be corrupted."},
    ]
    assert await store.count_chunks(document["id"]) == 0


async def test_a_failed_reingest_keeps_the_chunks_from_the_last_good_run(
    service, store, register, upload_dir
):
    document, reports = register("faq.txt")
    good = await service.ingest(document["id"])

    (upload_dir / document["storagePath"]).write_bytes(b"   ")
    assert (await service.ingest(document["id"])).status == "failed"

    assert reports[-1] == {
        "status": "failed",
        "error": "No readable text was found in the document. Scanned or image-only files are not supported.",
    }
    assert await store.count_chunks(document["id"]) == good.chunk_count


async def test_a_missing_openai_key_fails_the_document_with_a_clear_message(
    settings, backend, store, register
):
    def no_key():
        raise ConfigurationError("OPENAI_API_KEY is not set on the AI service.")

    service = IngestionService(settings=settings, backend=backend, store=store, embeddings_factory=no_key)
    document, reports = register("faq.txt")

    assert (await service.ingest(document["id"])).status == "failed"
    assert reports[-1] == {"status": "failed", "error": "OPENAI_API_KEY is not set on the AI service."}


async def test_openai_errors_are_translated_and_internals_are_not_leaked(settings, backend, store, register):
    class RejectingEmbeddings(HashingEmbeddings):
        async def aembed_documents(self, texts):
            response = httpx.Response(
                401, request=httpx.Request("POST", "https://api.openai.com/v1/embeddings")
            )
            raise openai.AuthenticationError(
                "Incorrect API key provided: sk-secret", response=response, body=None
            )

    service = IngestionService(
        settings=settings, backend=backend, store=store, embeddings_factory=RejectingEmbeddings
    )
    document, reports = register("faq.txt")

    result = await service.ingest(document["id"])

    assert result.error == "OpenAI rejected the API key. Check OPENAI_API_KEY on the AI service."
    assert "sk-secret" not in json.dumps(reports)


async def test_a_document_the_backend_does_not_know_is_skipped_quietly(service, backend_api):
    missing = "00000000-0000-4000-8000-000000000000"
    backend_api.get(f"/knowledge/documents/{missing}").mock(
        return_value=httpx.Response(
            404, json={"error": {"code": "NOT_FOUND", "message": "Document not found"}}
        )
    )
    result = await service.ingest(missing)
    assert result.status == "skipped"
    assert [call.request.method for call in backend_api.calls] == ["GET"]


async def test_a_stored_path_cannot_escape_the_upload_folder(
    service, make_document, backend_api, upload_dir, tmp_path
):
    secret = tmp_path / "secret.txt"
    secret.write_text("TOP SECRET CONTENT that must never be indexed")
    document = make_document(
        "evil.txt", "txt", storage_path=str(secret)
    )  # an absolute path outside UPLOAD_DIR
    reports: list[dict] = []
    backend_api.get(f"/knowledge/documents/{document['id']}").respond(json={"data": document})
    backend_api.patch(f"/knowledge/documents/{document['id']}/status").mock(
        side_effect=lambda request: (
            reports.append(json.loads(request.read())),
            httpx.Response(200, json={"data": {}}),
        )[1]
    )

    result = await service.ingest(document["id"])

    assert result.status == "failed"
    assert reports[-1]["error"] == "The uploaded file is no longer available on the server."


async def test_deleting_the_document_mid_ingestion_does_not_crash(
    settings, backend, store, register, owner_db
):
    document, reports = register("faq.txt")

    class DeletesDocumentWhileEmbedding(HashingEmbeddings):
        async def aembed_documents(self, texts):
            owner_db.execute("DELETE FROM knowledge_documents WHERE id = %s", (document["id"],))
            return await super().aembed_documents(texts)

    service = IngestionService(
        settings=settings, backend=backend, store=store, embeddings_factory=DeletesDocumentWhileEmbedding
    )

    result = await service.ingest(document["id"])

    assert result.status == "skipped"
    assert reports == [{"status": "processing"}]
