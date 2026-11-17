import json

import httpx
import pytest
from langgraph.checkpoint.memory import InMemorySaver

from app.agents.models import AgentModels
from app.agents.state import Intent
from app.main import create_app
from app.services.container import Services
from app.utils.errors import ConfigurationError
from tests.agent_helpers import CONVERSATION, USER_TOKEN, data, eligibility, order
from tests.conftest import SERVICE_TOKEN
from tests.fakes import HashingEmbeddings, ScriptedChatModel, ScriptedClassifier, classified

pytestmark = pytest.mark.integration  # uses the service's real database pool for health/retrieval

HEADERS = {"X-Service-Token": SERVICE_TOKEN, "Authorization": f"Bearer {USER_TOKEN}"}


def parse_sse(body: str) -> list[tuple[str, dict]]:
    events = []
    for block in body.strip().split("\n\n"):
        fields = dict(line.split(": ", 1) for line in block.split("\n"))
        events.append((fields["event"], json.loads(fields["data"])))
    return events


def make_services(
    settings,
    pool,
    backend,
    store,
    *,
    classify,
    respond=("Here is your answer.",),
    checkpointer=None,
    models=None,
):
    classifier = ScriptedClassifier(classify)
    default_models = AgentModels(
        classifier=classifier.as_runnable(),
        planner=ScriptedChatModel(responses=["DONE"]),
        responder=ScriptedChatModel(responses=list(respond)),
    )
    saver = checkpointer or InMemorySaver()

    async def checkpointer_factory():
        return saver

    embeddings = HashingEmbeddings()
    return Services(
        settings=settings,
        pool=pool,
        backend=backend,
        store=store,
        embeddings_factory=lambda: embeddings,
        chat_model_factory=lambda: default_models.responder,
        agent_models_factory=models or (lambda: default_models),
        checkpointer_factory=checkpointer_factory,
    )


def client_for(services: Services) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=create_app(services=services)), base_url="http://ai.test"
    )


async def test_chat_streams_server_sent_events(settings, pool, backend, store):
    services = make_services(
        settings,
        pool,
        backend,
        store,
        classify=[classified(Intent.GENERAL_SUPPORT)],
        respond=["Hello! How can I help?"],
    )
    async with client_for(services) as client:
        response = await client.post(
            "/agent/chat", json={"conversation_id": CONVERSATION, "message": "hi"}, headers=HEADERS
        )

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    assert response.headers["cache-control"] == "no-cache, no-transform"

    events = parse_sse(response.text)
    assert [name for name, _ in events] == ["status", "status", "token", "done"]
    assert events[0][1] == {"message": "Understanding your request…"}
    assert events[2][1] == {"text": "Hello! How can I help?"}
    done = events[-1][1]
    assert done["conversation_id"] == CONVERSATION
    assert done["message"] == "Hello! How can I help?"
    assert done["awaiting_approval"] is False
    assert set(done) == {
        "conversation_id",
        "message",
        "awaiting_approval",
        "interrupt",
        "intent",
        "confidence",
        "tools_used",
        "tool_failures",
        "sources",
        "escalated",
        "ticket_id",
        "usage",
        "latency_ms",
        "error",
    }


async def test_approval_round_trip_over_http(settings, pool, backend, store, backend_api):
    backend_api.get("/orders/1001").mock(return_value=data(order(1001)))
    backend_api.get("/orders/1001/cancellation-eligibility").mock(return_value=data(eligibility(1001)))
    cancel = backend_api.post("/orders/1001/cancel").mock(
        return_value=data(
            {
                "order": {"id": 1001, "status": "cancelled"},
                "refund": {"id": 5021, "amount": 109, "status": "approved"},
            }
        )
    )
    services = make_services(
        settings,
        pool,
        backend,
        store,
        classify=[classified(Intent.ORDER_CANCELLATION, order_id=1001)],
        respond=["Order #1001 is cancelled."],
    )

    async with client_for(services) as client:
        nothing_yet = await client.post(
            "/agent/resume", json={"conversation_id": CONVERSATION, "approved": True}, headers=HEADERS
        )
        assert nothing_yet.status_code == 409
        assert nothing_yet.json()["error"]["code"] == "NO_PENDING_APPROVAL"

        asked = parse_sse(
            (
                await client.post(
                    "/agent/chat",
                    json={"conversation_id": CONVERSATION, "message": "cancel order 1001"},
                    headers=HEADERS,
                )
            ).text
        )
        assert [name for name, _ in asked][-2:] == ["interrupt", "done"]
        assert asked[-2][1]["order_id"] == 1001
        assert asked[-1][1]["awaiting_approval"] is True
        assert not cancel.called

        state = await client.get(f"/agent/conversations/{CONVERSATION}", headers=HEADERS)
        assert state.status_code == 200
        assert state.json()["pending_approval"]["summary"].startswith("I can cancel order #1001")

        resumed = parse_sse(
            (
                await client.post(
                    "/agent/resume", json={"conversation_id": CONVERSATION, "approved": True}, headers=HEADERS
                )
            ).text
        )
        assert [name for name, _ in resumed] == ["status", "token", "done"]
        assert resumed[-1][1]["message"] == "Order #1001 is cancelled."
        assert cancel.call_count == 1
        # The token the backend receives is the one from this HTTP request's Authorization header.
        assert cancel.calls.last.request.headers["authorization"] == f"Bearer {USER_TOKEN}"

        assert (await client.get(f"/agent/conversations/{CONVERSATION}", headers=HEADERS)).json()[
            "pending_approval"
        ] is None


@pytest.mark.parametrize(
    ("headers", "code"),
    [
        ({}, "INVALID_SERVICE_TOKEN"),
        ({"Authorization": f"Bearer {USER_TOKEN}"}, "INVALID_SERVICE_TOKEN"),
        ({"X-Service-Token": "wrong", "Authorization": f"Bearer {USER_TOKEN}"}, "INVALID_SERVICE_TOKEN"),
        ({"X-Service-Token": SERVICE_TOKEN}, "DELEGATION_REQUIRED"),
        ({"X-Service-Token": SERVICE_TOKEN, "Authorization": "Basic abc"}, "DELEGATION_REQUIRED"),
        ({"X-Service-Token": SERVICE_TOKEN, "Authorization": "Bearer "}, "DELEGATION_REQUIRED"),
    ],
)
async def test_chat_and_resume_need_both_credentials(settings, pool, backend, store, headers, code):
    classifier_never_called = [AssertionError("the agent must not run")]
    services = make_services(settings, pool, backend, store, classify=classifier_never_called)
    async with client_for(services) as client:
        for path, body in (
            ("/agent/chat", {"conversation_id": CONVERSATION, "message": "hi"}),
            ("/agent/resume", {"conversation_id": CONVERSATION, "approved": True}),
        ):
            response = await client.post(path, json=body, headers=headers)
            assert response.status_code == 401
            assert response.json()["error"]["code"] == code


@pytest.mark.parametrize(
    "body",
    [
        {"conversation_id": "not-a-uuid", "message": "hi"},
        {"conversation_id": CONVERSATION, "message": ""},
        {"conversation_id": CONVERSATION, "message": "x" * 4001},
        {"conversation_id": CONVERSATION},
        {"conversation_id": CONVERSATION, "message": "hi", "user_id": 7},
    ],
)
async def test_chat_input_is_validated_before_anything_runs(settings, pool, backend, store, body):
    services = make_services(
        settings, pool, backend, store, classify=[AssertionError("the agent must not run")]
    )
    async with client_for(services) as client:
        response = await client.post("/agent/chat", json=body, headers=HEADERS)
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"


async def test_a_missing_openai_key_is_a_clear_503_not_a_broken_stream(settings, pool, backend, store):
    def no_key():
        raise ConfigurationError("OPENAI_API_KEY is not set on the AI service.")

    services = make_services(settings, pool, backend, store, classify=[], models=no_key)
    async with client_for(services) as client:
        response = await client.post(
            "/agent/chat", json={"conversation_id": CONVERSATION, "message": "hi"}, headers=HEADERS
        )
        assert response.status_code == 503
        assert response.json()["error"] == {
            "code": "NOT_CONFIGURED",
            "message": "OPENAI_API_KEY is not set on the AI service.",
        }
        # Health still answers, so the cause is easy to find.
        assert (await client.get("/agent/health")).status_code == 200
