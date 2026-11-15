import pytest
from langchain_core.messages import AIMessage

from app.agents import routing as r
from app.agents.state import Intent
from tests.fakes import tool_call


@pytest.mark.parametrize(
    ("intent", "expected"),
    [
        (Intent.FAQ, r.RETRIEVE),
        (Intent.ORDER_TRACKING, r.ORDER_LOOKUP),
        (Intent.ORDER_CANCELLATION, r.ORDER_LOOKUP),
        (Intent.REFUND_STATUS, r.REFUND_LOOKUP),
        (Intent.PRODUCT_INFORMATION, r.SUPPORT_AGENT),
        (Intent.GENERAL_SUPPORT, r.SUPPORT_AGENT),
        (Intent.HUMAN_ESCALATION, r.ESCALATE),
    ],
)
def test_each_intent_has_its_own_first_step(intent, expected):
    assert r.after_classification({"intent": intent.value}) == expected


def test_a_failed_classification_goes_straight_to_the_reply():
    assert r.after_classification({"intent": None, "error": "LLM_UNAVAILABLE"}) == r.RESPOND


def test_an_unclear_message_is_answered_with_a_question_before_anything_is_looked_up():
    state = {"intent": Intent.ORDER_CANCELLATION.value, "clarification": "Which order do you mean?"}
    assert r.after_classification(state) == r.RESPOND


def test_repeated_frustration_goes_to_a_person_whatever_the_topic():
    assert r.after_classification({"intent": Intent.FAQ.value, "frustration_streak": 1}) == r.RETRIEVE
    assert r.after_classification({"intent": Intent.FAQ.value, "frustration_streak": 2}) == r.ESCALATE
    # ...and a request for a human is never held up by a clarifying question.
    asked = {"intent": Intent.HUMAN_ESCALATION.value, "clarification": "Could you say more?"}
    assert r.after_classification(asked) == r.ESCALATE


def test_order_lookup_continues_only_when_an_order_was_found():
    found = {"facts": {"order": {"order_id": 1001}}}
    assert r.after_order_lookup({**found, "intent": Intent.ORDER_TRACKING.value}) == r.SHIPMENT_LOOKUP
    assert r.after_order_lookup({**found, "intent": Intent.ORDER_CANCELLATION.value}) == r.CHECK_ELIGIBILITY
    assert (
        r.after_order_lookup(
            {"facts": {"order_error": {"code": "NOT_FOUND"}}, "intent": Intent.ORDER_CANCELLATION.value}
        )
        == r.RESPOND
    )
    assert (
        r.after_order_lookup({"facts": {"order_candidates": []}, "intent": Intent.ORDER_TRACKING.value})
        == r.RESPOND
    )


@pytest.mark.parametrize(
    ("check", "expected"),
    [
        ({"ok": True, "eligible": True}, r.HUMAN_APPROVAL),
        ({"ok": True, "eligible": False}, r.RESPOND),
        ({"ok": False, "error": {"code": "SERVICE_UNAVAILABLE"}}, r.RESPOND),
        ({"ok": True}, r.RESPOND),  # no verdict is not a yes
        ({}, r.RESPOND),
    ],
)
def test_approval_is_only_requested_for_an_order_confirmed_eligible(check, expected):
    assert r.after_eligibility({"facts": {"cancellation_check": check}}) == expected


@pytest.mark.parametrize(
    ("approval", "expected"),
    [
        ({"approved": True}, r.EXECUTE_ACTION),
        ({"approved": False}, r.RESPOND),
        ({"approved": "true"}, r.RESPOND),
        ({"approved": 1}, r.RESPOND),
        ({}, r.RESPOND),
        (None, r.RESPOND),
    ],
)
def test_only_an_explicit_true_leads_to_the_cancellation_step(approval, expected):
    assert r.after_approval({"approval": approval}) == expected


def test_the_support_agent_loop_runs_tools_until_it_is_done_or_out_of_rounds():
    route = r.after_support_agent(max_steps=3)
    wants_tool = [tool_call("search_products", query="monitor")]

    assert route({"scratchpad": wants_tool, "planner_steps": 1}) == r.SUPPORT_TOOLS
    assert route({"scratchpad": wants_tool, "planner_steps": 3}) == r.SUPPORT_TOOLS
    assert route({"scratchpad": wants_tool, "planner_steps": 4}) == r.RESPOND
    assert route({"scratchpad": [AIMessage(content="DONE")], "planner_steps": 1}) == r.RESPOND
    assert route({"scratchpad": [], "planner_steps": 0}) == r.RESPOND
