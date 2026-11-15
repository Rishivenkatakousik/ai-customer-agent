"""The agent's state really is stored in PostgreSQL, under the restricted role, and survives a restart."""

from uuid import uuid4

import pytest

from app.agents.runner import NoPendingApprovalError
from app.agents.state import Intent
from app.services.checkpointer import create_postgres_checkpointer
from tests.agent_helpers import USER_TOKEN, data, eligibility, make_agent, order
from tests.fakes import classified

pytestmark = pytest.mark.integration


@pytest.fixture
async def postgres_checkpointer(settings, owner_db):
    saver, pool = await create_postgres_checkpointer(settings)
    yield saver
    await pool.close()


async def test_checkpoint_tables_live_in_the_langgraph_schema(postgres_checkpointer, owner_db):
    rows = owner_db.execute(
        "SELECT table_schema, table_name FROM information_schema.tables WHERE table_name LIKE 'checkpoint%' ORDER BY 2"
    ).fetchall()
    assert rows, "the checkpointer created no tables"
    assert {schema for schema, _ in rows} == {"langgraph"}
    assert {"checkpoints", "checkpoint_writes", "checkpoint_blobs"} <= {name for _, name in rows}


async def test_a_pending_approval_survives_a_restart_of_the_service(settings, backend, backend_api, owner_db):
    conversation = str(uuid4())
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

    # --- First "process": the customer asks, the agent pauses for approval, then the service stops.
    saver, pool = await create_postgres_checkpointer(settings)
    before = make_agent(
        settings, backend, classify=[classified(Intent.ORDER_CANCELLATION, order_id=1001)], checkpointer=saver
    )
    asked = await before.say("cancel order 1001", conversation=conversation)
    assert asked.done["awaiting_approval"] is True
    await pool.close()

    # --- Second "process": brand new objects, same database.
    saver, pool = await create_postgres_checkpointer(settings)
    try:
        after = make_agent(
            settings,
            backend,
            classify=[AssertionError("must not classify again")],
            respond=["Order #1001 is cancelled."],
            checkpointer=saver,
        )

        described = await after.runner.describe(conversation)
        assert described["pending_approval"]["order_id"] == 1001
        assert described["message_count"] == 1

        resumed = await after.decide(approved=True, conversation=conversation)

        assert resumed.message == "Order #1001 is cancelled."
        assert cancel.call_count == 1
        assert cancel.calls.last.request.headers["idempotency-key"] == f"{conversation}:1001:cancel"
        with pytest.raises(NoPendingApprovalError):
            await after.decide(approved=True, conversation=conversation)

        # Nothing that identifies the customer's session was persisted.
        stored = owner_db.execute(
            """
            SELECT string_agg(c.checkpoint::text || c.metadata::text, '') || coalesce(
                     (SELECT string_agg(encode(w.blob, 'escape'), '') FROM langgraph.checkpoint_writes w WHERE w.thread_id = %(id)s), '')
            FROM langgraph.checkpoints c WHERE c.thread_id = %(id)s
            """,
            {"id": conversation},
        ).fetchone()[0]
        assert stored and USER_TOKEN not in stored
    finally:
        await saver.adelete_thread(conversation)
        await pool.close()


async def test_memory_carries_across_turns_in_postgres(settings, backend, postgres_checkpointer):
    conversation = str(uuid4())
    agent = make_agent(
        settings,
        backend,
        classify=[classified(Intent.GENERAL_SUPPORT)],
        respond=["Hello!", "You said hello."],
        checkpointer=postgres_checkpointer,
    )
    try:
        await agent.say("hello", conversation=conversation)
        await agent.say("what did i just say?", conversation=conversation)

        assert "Customer: hello" in agent.classifier.prompts[1]
        assert (await agent.runner.describe(conversation))["message_count"] == 4
    finally:
        await postgres_checkpointer.adelete_thread(conversation)
