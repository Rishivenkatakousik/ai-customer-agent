"""The service's real OpenAI client code (structured output, tool calls, streaming, embeddings)
run over HTTP against a local stub of the OpenAI API. No stand-in model objects here:
this is the code path production uses, minus OpenAI itself."""

import socket
import threading
import time

import httpx
import pytest
import uvicorn
from langgraph.checkpoint.memory import InMemorySaver
from pydantic import SecretStr

from app import llm
from app.agents.graph import build_graph
from app.agents.models import build_openai_models
from app.agents.runner import AgentRunner
from app.agents.state import Intent, IntentResult
from tests.agent_helpers import CONVERSATION, USER_TOKEN, StaticRetriever, data, order, passage
from tests.stub_openai import app as stub_app


@pytest.fixture(scope="module")
def openai_stub() -> str:
    """Runs the stub on a free local port for the duration of this module."""
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(stub_app, host="127.0.0.1", port=port, log_level="warning"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    for _ in range(100):
        try:
            httpx.get(f"http://127.0.0.1:{port}/health", timeout=0.2)
            break
        except httpx.TransportError:
            time.sleep(0.05)
    yield f"http://127.0.0.1:{port}/v1"
    server.should_exit = True
    thread.join(timeout=5)


@pytest.fixture
def stub_settings(settings, openai_stub):
    return settings.model_copy(
        update={"openai_api_key": SecretStr("sk-stub"), "openai_base_url": openai_stub}
    )


async def test_embeddings_have_the_configured_size_and_reflect_word_overlap(stub_settings):
    embeddings = llm.get_embeddings(stub_settings)
    refund, shipping = await embeddings.aembed_documents(
        ["Refunds are accepted within 30 days.", "Standard shipping takes 3 to 5 days."]
    )
    query = await embeddings.aembed_query("how many days for a refund")

    assert len(refund) == len(query) == stub_settings.embedding_dim

    def similarity(a, b):
        return sum(x * y for x, y in zip(a, b, strict=True))

    assert similarity(query, refund) > similarity(query, shipping)


async def test_the_classifier_returns_a_validated_intent_result(stub_settings):
    models = build_openai_models(stub_settings)
    result = await models.classifier.ainvoke(
        "<conversation>\nCustomer: Please cancel order 1001\n</conversation>"
    )

    assert isinstance(result, IntentResult)
    assert (result.intent, result.order_id) == (Intent.ORDER_CANCELLATION, 1001)


async def test_a_full_turn_with_tool_calls_and_a_streamed_reply(stub_settings, backend, backend_api):
    products = backend_api.get("/products").mock(
        return_value=data(
            [
                {
                    "id": 1,
                    "name": "AeroBuds Pro",
                    "category": "audio",
                    "price": 129.99,
                    "description": "ANC earbuds",
                    "stock": 3,
                    "createdAt": "x",
                }
            ]
        )
    )
    runner = AgentRunner(
        build_graph(build_openai_models(stub_settings), stub_settings, InMemorySaver()),
        settings=stub_settings,
        backend=backend,
        retriever_factory=StaticRetriever,
    )

    events = [
        e
        async for e in await runner.send_message(
            CONVERSATION, "What is the price of the AeroBuds?", USER_TOKEN
        )
    ]

    done = events[-1].data
    assert events[-1].type == "done" and done["error"] is None
    assert done["intent"] == "PRODUCT_INFORMATION"
    # The planner's tool call was parsed from the wire format and executed against the backend.
    assert done["tools_used"] == ["search_products"]
    assert products.calls.last.request.url.query == b"search=AeroBuds&limit=5"
    # The reply was streamed in pieces and token usage was reported for the whole turn.
    tokens = [e.data["text"] for e in events if e.type == "token"]
    assert len(tokens) > 3 and "".join(tokens) == done["message"]
    assert done["message"].startswith("[stub reply]")
    assert done["usage"]["prompt_tokens"] > 0 and done["usage"]["completion_tokens"] > 0


async def test_a_policy_answer_is_cited(stub_settings, backend):
    retriever = StaticRetriever(documents=[passage("You can request a refund within 30 days of delivery.")])
    runner = AgentRunner(
        build_graph(build_openai_models(stub_settings), stub_settings, InMemorySaver()),
        settings=stub_settings,
        backend=backend,
        retriever_factory=lambda: retriever,
    )

    events = [
        e async for e in await runner.send_message(CONVERSATION, "What is your refund policy?", USER_TOKEN)
    ]

    done = events[-1].data
    assert done["intent"] == "FAQ"
    assert [s["filename"] for s in done["sources"]] == ["refund-policy.pdf"]


async def test_cancellation_still_pauses_for_approval(stub_settings, backend, backend_api):
    backend_api.get("/orders/1001").mock(return_value=data(order(1001)))
    backend_api.get("/orders/1001/cancellation-eligibility").mock(
        return_value=data(
            {
                "orderId": 1001,
                "orderStatus": "pending",
                "eligible": True,
                "code": "ELIGIBLE",
                "reason": "ok",
                "refundAmount": 109,
                "cancellableUntil": None,
            }
        )
    )
    runner = AgentRunner(
        build_graph(build_openai_models(stub_settings), stub_settings, InMemorySaver()),
        settings=stub_settings,
        backend=backend,
        retriever_factory=StaticRetriever,
    )

    events = [
        e async for e in await runner.send_message(CONVERSATION, "Please cancel order 1001", USER_TOKEN)
    ]

    assert [e.type for e in events][-2:] == ["interrupt", "done"]
    assert events[-1].data["awaiting_approval"] is True
