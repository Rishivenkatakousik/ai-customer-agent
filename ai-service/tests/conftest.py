"""Test setup.

Environment overrides happen at import time, before any `app.*` module is loaded,
so settings can never point at the development database or upload folder.

Integration tests use the "<database>_test" database that the backend's migrations
create. Prepare it once with:  docker compose up -d && (cd backend && npm run db:migrate:test)
"""

import os
import shutil
import tempfile
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit
from uuid import uuid4

import psycopg
import pytest
import respx
from dotenv import dotenv_values

REPO_ROOT = Path(__file__).resolve().parents[2]
SEED_DOCS = REPO_ROOT / "seed" / "knowledge"

_file_env = {**dotenv_values(REPO_ROOT / ".env"), **dotenv_values(REPO_ROOT / "ai-service" / ".env")}
_env = {**_file_env, **os.environ}


def _test_database(url: str) -> str:
    parts = urlsplit(url)
    name = parts.path.lstrip("/")
    return urlunsplit(parts._replace(path=f"/{name if name.endswith('_test') else name + '_test'}"))


AI_TEST_URL = _test_database(
    _env.get("AI_DATABASE_URL") or "postgresql://ai_service:x@localhost:5432/support"
)
OWNER_TEST_URL = _test_database(
    _env.get("DATABASE_URL") or "postgresql://support_app:x@localhost:5432/support"
)
UPLOAD_DIR = Path(tempfile.mkdtemp(prefix="support-ai-test-uploads-"))
BACKEND_URL = "http://backend.test"
SERVICE_TOKEN = _env.get("SERVICE_TOKEN") or "test-service-token-" + "x" * 32

os.environ.update(
    APP_ENV="test",
    LOG_LEVEL="WARNING",
    AI_DATABASE_URL=AI_TEST_URL,
    UPLOAD_DIR=str(UPLOAD_DIR),
    BACKEND_URL=BACKEND_URL,
    SERVICE_TOKEN=SERVICE_TOKEN,
)

from app.config import Settings, get_settings  # noqa: E402
from app.rag.vector_store import KnowledgeVectorStore  # noqa: E402
from app.services.backend_client import BackendClient  # noqa: E402
from app.services.database import create_pool  # noqa: E402

_DB_HELP = (
    "The Postgres test database is not ready. Run:\n"
    "  docker compose up -d\n"
    "  (cd backend && npm run db:migrate:test)"
)


def pytest_sessionfinish(session, exitstatus):
    shutil.rmtree(UPLOAD_DIR, ignore_errors=True)


@pytest.fixture(scope="session")
def settings() -> Settings:
    return get_settings()


@pytest.fixture
def upload_dir() -> Path:
    return UPLOAD_DIR


# ---- Database -----------------------------------------------------------------


@pytest.fixture(scope="session")
def owner_db():
    """Connection as the schema owner, for what the AI role is not allowed to do
    itself (creating and deleting knowledge_documents rows)."""
    try:
        conn = psycopg.connect(OWNER_TEST_URL, autocommit=True, connect_timeout=5)
    except psycopg.OperationalError as exc:
        pytest.fail(f"{_DB_HELP}\n({exc})", pytrace=False)

    assert conn.info.dbname.endswith("_test"), "refusing to run tests against a non-test database"
    if conn.execute("SELECT to_regclass('public.knowledge_chunks')").fetchone()[0] is None:
        conn.close()
        pytest.fail(_DB_HELP, pytrace=False)

    conn.execute("DELETE FROM knowledge_documents")  # chunks go with them (FK cascade)
    yield conn
    conn.execute("DELETE FROM knowledge_documents")
    conn.close()


@pytest.fixture(scope="session")
async def pool(owner_db, settings):
    """The service's own pool: connects as the restricted `ai_service` role."""
    pool = create_pool(settings)
    await pool.open(wait=True, timeout=10)
    yield pool
    await pool.close()


@pytest.fixture
def store(pool) -> KnowledgeVectorStore:
    return KnowledgeVectorStore(pool)


@pytest.fixture
def make_document(owner_db):
    """Creates knowledge_documents rows (as the backend would) and removes them after the test."""
    created: list[str] = []

    def create(
        filename: str = "policy.txt", document_type: str = "txt", storage_path: str | None = None
    ) -> dict:
        document_id = str(uuid4())
        storage_path = storage_path or f"{document_id}.{document_type}"
        owner_db.execute(
            """
            INSERT INTO knowledge_documents (id, filename, document_type, mime_type, storage_path, size_bytes)
            VALUES (%s, %s, %s, 'application/octet-stream', %s, 1)
            """,
            (document_id, filename, document_type, storage_path),
        )
        created.append(document_id)
        return {
            "id": document_id,
            "filename": filename,
            "documentType": document_type,
            "storagePath": storage_path,
        }

    yield create
    if created:
        owner_db.execute("DELETE FROM knowledge_documents WHERE id = ANY(%s::uuid[])", (created,))


# ---- Backend (HTTP mocked) -------------------------------------------------------


@pytest.fixture
def backend_api():
    """Routes for the Node backend's internal API. Any call a test did not expect fails it."""
    with respx.mock(base_url=f"{BACKEND_URL}/internal/v1", assert_all_called=False) as router:
        yield router


@pytest.fixture
async def backend(backend_api):
    client = BackendClient(base_url=BACKEND_URL, service_token=SERVICE_TOKEN)
    yield client
    await client.aclose()
