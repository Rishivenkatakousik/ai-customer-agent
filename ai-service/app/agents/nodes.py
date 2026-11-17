"""The steps of the support workflow. Each node reads the state and returns the part it changes.

Nodes that look things up call the same tools the model could call, with the same
per-request context, so there is exactly one code path to the backend.
"""

import json
from typing import Any

import httpx
import openai
from langchain_core.messages import (
    AIMessage,
    AnyMessage,
    HumanMessage,
    SystemMessage,
    ToolMessage,
    trim_messages,
)
from langchain_core.messages.utils import count_tokens_approximately
from langchain_core.runnables import RunnableConfig
from langchain_core.tools import BaseTool
from langgraph.config import get_stream_writer
from langgraph.errors import NodeError
from langgraph.graph import END
from langgraph.types import Command, interrupt
from pydantic import ValidationError

from app.agents.models import SUPPORT_AGENT_TOOLS, AgentModels
from app.agents.prompts import (
    CLASSIFIER_PROMPT,
    DEFAULT_CLARIFICATION,
    FALLBACK_MESSAGE,
    NO_KNOWLEDGE_MESSAGE,
    PLANNER_PROMPT,
    RESPONDER_PROMPT,
    describe_situation,
    render_facts,
    render_sources,
    render_transcript,
    today,
)
from app.agents.state import AgentState, Intent, IntentResult, fresh_turn
from app.config import Settings
from app.tools import (
    cancel_order,
    check_cancellation,
    check_refund_status,
    escalate_to_human,
    get_order_details,
    list_my_orders,
    search_knowledge_base,
    track_shipment,
)
from app.tools.results import failure
from app.tools.schemas import INT4_MAX
from app.utils.errors import ConfigurationError
from app.utils.logging import get_logger

log = get_logger(__name__)

RESPOND = "generate_response"

#: Errors worth retrying: the request may well succeed a moment later.
TRANSIENT_ERRORS = (
    openai.APIConnectionError,
    openai.RateLimitError,
    openai.InternalServerError,
    httpx.TransportError,
)

_TOOL_STATUS = {
    "search_knowledge_base": "Searching our help articles…",
    "list_my_orders": "Finding your recent orders…",
    "get_order_details": "Looking up your order…",
    "track_shipment": "Checking the delivery status…",
    "check_cancellation": "Checking whether the order can be cancelled…",
    "check_refund_status": "Checking your refunds…",
    "search_products": "Searching the product catalogue…",
    "create_support_ticket": "Creating a support ticket…",
}
_OPEN_STATUSES = ("pending", "processing")
_ACTIVE_STATUSES = ("pending", "processing", "shipped")


def emit_status(message: str) -> None:
    """Tells the customer's screen what the agent is doing right now."""
    get_stream_writer()({"type": "status", "message": message})


async def run_tool(tool: BaseTool, args: dict[str, Any], config: RunnableConfig) -> dict[str, Any]:
    """Calls a tool and always gets a result dict back, even for arguments it rejects."""
    try:
        return await tool.ainvoke(args, config)
    except ValidationError:
        return failure("INVALID_INPUT", "Those details are not valid for this lookup.")


def latest_customer_message(state: AgentState) -> str:
    for message in reversed(state.get("messages", [])):
        if isinstance(message, HumanMessage):
            return str(message.text)
    return ""


def error_code(error: BaseException) -> str:
    if isinstance(error, ConfigurationError):
        return "NOT_CONFIGURED"
    if isinstance(error, openai.AuthenticationError | openai.PermissionDeniedError):
        return "LLM_AUTH_FAILED"
    if isinstance(error, openai.RateLimitError):
        return "LLM_RATE_LIMITED"
    if isinstance(error, openai.APIError | httpx.TransportError):
        return "LLM_UNAVAILABLE"
    return "INTERNAL_ERROR"


# ---- Error handlers (run after a node has failed for good, retries included) --------


async def recover_to_reply(state: AgentState, error: NodeError) -> Command:
    """A step failed: skip ahead to the reply, which will apologise instead of guessing."""
    log.error("agent_node_failed", node=error.node, code=error_code(error.error), exc_info=error.error)
    return Command(update={"error": error_code(error.error)}, goto=RESPOND)


async def recover_with_fallback(state: AgentState, error: NodeError) -> Command:
    """The reply itself failed: end the turn with a fixed apology so the customer is never left hanging."""
    log.error("agent_reply_failed", node=error.node, code=error_code(error.error), exc_info=error.error)
    return Command(
        update={"messages": [AIMessage(content=FALLBACK_MESSAGE)], "error": error_code(error.error)},
        goto=END,
    )


class AgentNodes:
    def __init__(self, models: AgentModels, settings: Settings) -> None:
        self._models = models
        self._settings = settings
        self._support_tools = {tool.name: tool for tool in SUPPORT_AGENT_TOOLS}

    def _history(self, state: AgentState) -> list[AnyMessage]:
        """The most recent part of the dialogue that fits the token budget, starting at a customer message."""
        return trim_messages(
            state.get("messages", []),
            strategy="last",
            token_counter=count_tokens_approximately,
            max_tokens=self._settings.agent_history_max_tokens,
            start_on="human",
            include_system=False,
        )

    # ---- 1. Understand ---------------------------------------------------------------

    async def classify_intent(self, state: AgentState, config: RunnableConfig) -> AgentState:
        emit_status("Understanding your request…")
        prompt = CLASSIFIER_PROMPT.format(company=self._settings.company_name)
        transcript = render_transcript(self._history(state))
        result = await self._models.classifier.ainvoke(
            [SystemMessage(prompt), HumanMessage(f"{transcript}\n\nClassify the customer's latest message.")],
            config,
        )
        result = IntentResult.model_validate(result)

        order_id = result.order_id if result.order_id and 0 < result.order_id <= INT4_MAX else None
        # Order and refund questions never need a clarifying question up front: without an order
        # number, the lookup steps list the customer's orders and ask about those instead.
        self_resolving = result.intent in (
            Intent.ORDER_TRACKING,
            Intent.ORDER_CANCELLATION,
            Intent.REFUND_STATUS,
        )
        unclear = (
            result.needs_clarification and not self_resolving
        ) or result.confidence < self._settings.agent_min_confidence
        streak = state.get("frustration_streak", 0) + 1 if result.frustrated else 0

        return {
            **fresh_turn(),
            "intent": result.intent.value,
            "confidence": result.confidence,
            "order_id": order_id,
            "search_query": result.search_query,
            "frustrated": result.frustrated,
            "frustration_streak": streak,
            "clarification": (result.clarification_question or DEFAULT_CLARIFICATION) if unclear else None,
        }

    # ---- 2. Look things up -----------------------------------------------------------

    async def retrieve_knowledge(self, state: AgentState, config: RunnableConfig) -> AgentState:
        emit_status("Searching our help articles…")
        # Search with the classifier's standalone query AND the customer's own words. The rewrite
        # resolves references to earlier messages; the original wording often matches the
        # documentation better (e.g. "it's cheaper now" finds the price-match FAQ, "price drop" does not).
        queries = [
            q.strip()[:500]
            for q in (state.get("search_query"), latest_customer_message(state))
            if q and q.strip()
        ]
        queries = list(dict.fromkeys(queries))
        tools_used = [*state.get("tools_used", []), "search_knowledge_base"]

        sources = list(state.get("sources", []))
        found = False
        errors = []
        for query in queries:
            result = await run_tool(search_knowledge_base, {"query": query}, config)
            if not result["ok"]:
                errors.append(result["error"])
                continue
            found = found or result["found"]
            sources = _merge_sources(sources, result["results"])

        if errors and len(errors) == len(queries):
            return {
                "facts": {**state.get("facts", {}), "knowledge_error": errors[0]},
                "tools_used": tools_used,
            }
        return {
            "facts": {**state.get("facts", {}), "knowledge_found": found},
            "sources": sources,
            "tools_used": tools_used,
        }

    async def order_lookup(self, state: AgentState, config: RunnableConfig) -> AgentState:
        facts = dict(state.get("facts", {}))
        tools_used = list(state.get("tools_used", []))
        order_id = state.get("order_id")

        if order_id is None:
            emit_status("Finding your recent orders…")
            listing = await run_tool(list_my_orders, {"limit": 8}, config)
            tools_used.append("list_my_orders")
            if not listing["ok"]:
                return {"facts": {**facts, "orders_error": listing["error"]}, "tools_used": tools_used}

            orders = listing["orders"]
            if state.get("intent") == Intent.ORDER_CANCELLATION:
                # Never guess which order to cancel: the customer has to name it.
                return {
                    "facts": {
                        **facts,
                        "order_candidates": [o for o in orders if o["status"] in _OPEN_STATUSES],
                    },
                    "tools_used": tools_used,
                }
            active = [o for o in orders if o["status"] in _ACTIVE_STATUSES]
            if len(active) != 1:
                return {"facts": {**facts, "order_candidates": active or orders}, "tools_used": tools_used}
            order_id = active[0]["order_id"]  # only one order is on its way, so "my order" is unambiguous

        emit_status(f"Looking up order #{order_id}…")
        result = await run_tool(get_order_details, {"order_id": order_id}, config)
        tools_used.append("get_order_details")
        if not result["ok"]:
            return {"facts": {**facts, "order_error": result["error"]}, "tools_used": tools_used}
        return {"order_id": order_id, "facts": {**facts, "order": result["order"]}, "tools_used": tools_used}

    async def shipment_lookup(self, state: AgentState, config: RunnableConfig) -> AgentState:
        emit_status("Checking the delivery status…")
        result = await run_tool(track_shipment, {"order_id": state["order_id"]}, config)
        key, value = ("tracking", result) if result["ok"] else ("tracking_error", result["error"])
        return {
            "facts": {**state.get("facts", {}), key: value},
            "tools_used": [*state.get("tools_used", []), "track_shipment"],
        }

    async def refund_lookup(self, state: AgentState, config: RunnableConfig) -> AgentState:
        emit_status("Checking your refunds…")
        args = {"order_id": state["order_id"]} if state.get("order_id") else {}
        result = await run_tool(check_refund_status, args, config)
        return {
            "facts": {**state.get("facts", {}), "refunds": result},
            "tools_used": [*state.get("tools_used", []), "check_refund_status"],
        }

    # ---- 3. Cancellation: check, ask, then act -----------------------------------------

    async def check_eligibility(self, state: AgentState, config: RunnableConfig) -> AgentState:
        emit_status("Checking whether the order can be cancelled…")
        result = await run_tool(check_cancellation, {"order_id": state["order_id"]}, config)
        return {
            "facts": {**state.get("facts", {}), "cancellation_check": result},
            "tools_used": [*state.get("tools_used", []), "check_cancellation"],
        }

    async def human_approval(self, state: AgentState) -> AgentState:
        """Pauses the workflow until the customer approves or declines.

        `interrupt` saves the state and ends the run. When the customer answers, the
        graph is resumed and this node runs again from the top, with `interrupt`
        now returning their answer. Nothing before it may have side effects.
        """
        facts = state.get("facts", {})
        order = facts.get("order", {})
        check = facts.get("cancellation_check", {})
        items = [f"{item['quantity']} x {item['name']}" for item in order.get("items", [])]
        refund_amount = check.get("refund_amount")
        refund_text = (
            f"${refund_amount:,.2f}" if isinstance(refund_amount, int | float) else "the full amount"
        )

        summary = (
            f"I can cancel order #{state['order_id']}"
            + (f" ({', '.join(items)})" if items else "")
            + f". You'll be refunded {refund_text} to your original payment method. "
            "Would you like me to go ahead?"
        )
        decision = interrupt(
            {
                "type": "cancel_order",
                "order_id": state["order_id"],
                "items": items,
                "refund_amount": refund_amount,
                "summary": summary,
            }
        )
        # Anything other than an explicit yes counts as no.
        approved = isinstance(decision, dict) and decision.get("approved") is True
        # Record the question and the answer in the conversation, so the reply (and every
        # later turn) knows the customer was asked and what they chose.
        answer = (
            f"[Approved: cancel order #{state['order_id']}]"
            if approved
            else f"[Declined: keep order #{state['order_id']}]"
        )
        return {
            "approval": {"approved": approved},
            "messages": [AIMessage(content=summary), HumanMessage(content=answer)],
        }

    async def execute_action(self, state: AgentState, config: RunnableConfig) -> AgentState:
        emit_status(f"Cancelling order #{state['order_id']}…")
        result = await run_tool(
            cancel_order,
            {"order_id": state["order_id"], "reason": "Cancelled at the customer's request in support chat"},
            config,
        )
        return {
            "facts": {**state.get("facts", {}), "cancellation": result},
            "tools_used": [*state.get("tools_used", []), "cancel_order"],
        }

    # ---- 4. General support: a bounded tool-calling loop -------------------------------

    async def support_agent(self, state: AgentState, config: RunnableConfig) -> AgentState:
        if not state.get("scratchpad"):
            emit_status("Working out how to help…")
        request = HumanMessage(
            f"{render_transcript(self._history(state))}\n\n"
            "Gather what is needed to answer the customer's latest message."
        )
        reply = await self._models.planner.ainvoke(
            [
                SystemMessage(PLANNER_PROMPT.format(company=self._settings.company_name)),
                request,
                *state.get("scratchpad", []),
            ],
            config,
        )
        return {
            "scratchpad": [*state.get("scratchpad", []), reply],
            "planner_steps": state.get("planner_steps", 0) + 1,
        }

    async def support_tools(self, state: AgentState, config: RunnableConfig) -> AgentState:
        """Runs the tool calls the support agent asked for and files the results as facts."""
        scratchpad = list(state.get("scratchpad", []))
        facts = dict(state.get("facts", {}))
        lookups = list(facts.get("lookups", []))
        sources = list(state.get("sources", []))
        tools_used = list(state.get("tools_used", []))
        ticket_id = state.get("ticket_id")

        for call in scratchpad[-1].tool_calls:
            name, args = call["name"], call.get("args") or {}
            tool = self._support_tools.get(name)
            if tool is None:
                # Not on this agent's list (e.g. cancel_order): refuse rather than look it up elsewhere.
                result = failure("TOOL_NOT_AVAILABLE", f"The tool '{name}' cannot be used here.")
            else:
                emit_status(_TOOL_STATUS.get(name, "Looking that up…"))
                result = await run_tool(tool, args, config)
                tools_used.append(name)

            if name == "search_knowledge_base" and result.get("ok"):
                sources = _merge_sources(sources, result["results"])
                numbered = {
                    (s["citation"]["documentId"], s["citation"]["chunkIndex"]): s["index"] for s in sources
                }
                result = {
                    **result,
                    "results": [
                        {
                            "source": numbered[(r["citation"]["documentId"], r["citation"]["chunkIndex"])],
                            "filename": r["filename"],
                            "content": r["content"],
                        }
                        for r in result["results"]
                    ],
                }
                lookups.append(
                    {"tool": name, "args": args, "found": result["found"]}
                )  # the text lives in sources
            else:
                lookups.append({"tool": name, "args": args, "result": result})
            if name == "create_support_ticket" and result.get("ok"):
                ticket_id = result["ticket_id"]

            scratchpad.append(
                ToolMessage(content=json.dumps(result, default=str), tool_call_id=call["id"], name=name)
            )

        return {
            "scratchpad": scratchpad,
            "facts": {**facts, "lookups": lookups},
            "sources": sources,
            "tools_used": tools_used,
            "ticket_id": ticket_id,
        }

    # ---- 5. Hand over to a person -------------------------------------------------------

    async def escalate(self, state: AgentState, config: RunnableConfig) -> AgentState:
        emit_status("Connecting you with our support team…")
        why = "Customer is frustrated. " if state.get("frustration_streak", 0) >= 2 else ""
        reason = f"{why}Customer wrote: {latest_customer_message(state)}"[:1000]
        result = await run_tool(escalate_to_human, {"reason": reason}, config)
        return {
            "facts": {**state.get("facts", {}), "escalation": result},
            "tools_used": [*state.get("tools_used", []), "escalate_to_human"],
            "escalated": bool(result.get("ok")),
            "ticket_id": result.get("ticket_id") if result.get("ok") else None,
        }

    # ---- 6. Reply -----------------------------------------------------------------------

    async def generate_response(self, state: AgentState, config: RunnableConfig) -> AgentState:
        facts = state.get("facts", {})

        # Three cases need no model at all, which also means they cannot go wrong:
        if state.get("error"):
            return {"messages": [AIMessage(content=FALLBACK_MESSAGE)]}
        if state.get("clarification") and not facts:
            return {"messages": [AIMessage(content=state["clarification"])]}
        if state.get("intent") == Intent.FAQ and facts.get("knowledge_found") is False:
            # Nothing in the documentation: say so, rather than let a model fill the gap.
            return {"messages": [AIMessage(content=NO_KNOWLEDGE_MESSAGE)]}

        system = RESPONDER_PROMPT.format(
            company=self._settings.company_name,
            today=today(),
            situation=describe_situation(state),
            facts=render_facts(facts),
            sources=render_sources(state.get("sources", [])),
        )
        reply = await self._models.responder.ainvoke([SystemMessage(system), *self._history(state)], config)
        if not str(reply.text).strip():
            raise ValueError("The model returned an empty reply.")
        return {"messages": [reply]}


def _merge_sources(existing: list[dict[str, Any]], results: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Adds search results to the turn's sources, numbering them 1..n without duplicates."""
    merged = list(existing)
    seen = {(s["citation"]["documentId"], s["citation"]["chunkIndex"]) for s in merged}
    for result in results:
        key = (result["citation"]["documentId"], result["citation"]["chunkIndex"])
        if key in seen:
            continue
        seen.add(key)
        index = len(merged) + 1
        merged.append(
            {
                "index": index,
                "filename": result["filename"],
                "page": result.get("page"),
                "content": result["content"],
                "citation": {**result["citation"], "index": index},
            }
        )
    return merged
