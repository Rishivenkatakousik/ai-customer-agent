"""Where the workflow goes next. Pure functions of the state, so each rule is easy to test."""

from collections.abc import Callable

from langchain_core.messages import AIMessage

from app.agents.state import AgentState, Intent

CLASSIFY = "classify_intent"
RETRIEVE = "retrieve_knowledge"
ORDER_LOOKUP = "order_lookup"
SHIPMENT_LOOKUP = "shipment_lookup"
REFUND_LOOKUP = "refund_lookup"
CHECK_ELIGIBILITY = "check_eligibility"
HUMAN_APPROVAL = "human_approval"
EXECUTE_ACTION = "execute_action"
SUPPORT_AGENT = "support_agent"
SUPPORT_TOOLS = "support_tools"
ESCALATE = "escalate"
RESPOND = "generate_response"

#: After this many frustrated messages in a row, a person takes over whatever the topic.
FRUSTRATION_LIMIT = 2

_BY_INTENT = {
    Intent.FAQ: RETRIEVE,
    Intent.ORDER_TRACKING: ORDER_LOOKUP,
    Intent.ORDER_CANCELLATION: ORDER_LOOKUP,
    Intent.REFUND_STATUS: REFUND_LOOKUP,
    Intent.PRODUCT_INFORMATION: SUPPORT_AGENT,
    Intent.GENERAL_SUPPORT: SUPPORT_AGENT,
    Intent.HUMAN_ESCALATION: ESCALATE,
}


def after_classification(state: AgentState) -> str:
    if state.get("error"):
        return RESPOND
    if (
        state.get("intent") == Intent.HUMAN_ESCALATION
        or state.get("frustration_streak", 0) >= FRUSTRATION_LIMIT
    ):
        return ESCALATE
    if state.get("clarification"):
        return RESPOND  # ask first, act once we know what they want
    return _BY_INTENT.get(state.get("intent"), SUPPORT_AGENT)  # type: ignore[arg-type]


def after_order_lookup(state: AgentState) -> str:
    if "order" not in state.get("facts", {}):
        return RESPOND  # not found, or we still need to ask which order
    return CHECK_ELIGIBILITY if state.get("intent") == Intent.ORDER_CANCELLATION else SHIPMENT_LOOKUP


def after_eligibility(state: AgentState) -> str:
    check = state.get("facts", {}).get("cancellation_check", {})
    return HUMAN_APPROVAL if check.get("ok") and check.get("eligible") is True else RESPOND


def after_approval(state: AgentState) -> str:
    """The only edge into execute_action. Cancelling requires an explicit, recorded yes."""
    approval = state.get("approval") or {}
    return EXECUTE_ACTION if approval.get("approved") is True else RESPOND


def after_support_agent(max_steps: int) -> Callable[[AgentState], str]:
    def route(state: AgentState) -> str:
        scratchpad = state.get("scratchpad", [])
        last = scratchpad[-1] if scratchpad else None
        wants_tools = isinstance(last, AIMessage) and bool(last.tool_calls)
        # Out of rounds: answer with what has been gathered rather than loop forever.
        return SUPPORT_TOOLS if wants_tools and state.get("planner_steps", 0) <= max_steps else RESPOND

    return route
