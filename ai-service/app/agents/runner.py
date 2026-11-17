"""Runs one turn of the agent and turns what happens into a stream of events.

Events, in the order a client sees them:
    status     {"message": "Looking up order #1004…"}      zero or more, as steps start
    token      {"text": "..."}                              the reply, piece by piece
    interrupt  {"type": "cancel_order", "summary", ...}     the agent is waiting for approval
    done       the final result (see `_result`)              always last on success
    error      {"code", "message"}                           instead of done, if the turn could not run
"""

import re
import time
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass
from typing import Any

from langchain_core.callbacks import UsageMetadataCallbackHandler
from langchain_core.messages import AIMessage, AIMessageChunk, HumanMessage
from langchain_core.retrievers import BaseRetriever
from langchain_core.runnables import RunnableConfig
from langgraph.graph.state import CompiledStateGraph
from langgraph.types import Command

from app.agents.prompts import FALLBACK_MESSAGE
from app.agents.routing import RESPOND
from app.config import Settings
from app.services.backend_client import BackendClient
from app.tools.context import TOOL_CONTEXT_KEY, ToolContext
from app.utils.logging import get_logger

log = get_logger(__name__)

_CITATION = re.compile(r"\[(\d+)\]")
#: A reservation older than this belongs to a request that died without cleaning up.
_RESERVATION_SECONDS = 180.0


#: Tool outcomes that are a normal answer ("no such order", "already shipped"), not a malfunction.
_EXPECTED_ERRORS = frozenset(
    {"NOT_FOUND", "ORDER_NOT_CANCELLABLE", "ORDER_NOT_REFUNDABLE", "REFUND_ALREADY_EXISTS"}
)

#: Where each lookup step files its result or error in `facts`, and the tool behind it.
_ERROR_FACTS = {
    "order_error": "get_order_details",
    "orders_error": "list_my_orders",
    "tracking_error": "track_shipment",
    "knowledge_error": "search_knowledge_base",
}
_RESULT_FACTS = {
    "cancellation_check": "check_cancellation",
    "cancellation": "cancel_order",
    "refunds": "check_refund_status",
    "escalation": "escalate_to_human",
}


def tool_failures(facts: dict[str, Any]) -> list[str]:
    """Names of tools that malfunctioned this turn (backend down, bad arguments, ...).

    A tool that worked and reported bad news ("order not found", "cannot be
    cancelled") is not a failure. Used for the tool success rate in metrics and evals.
    """

    def broke(error: Any) -> bool:
        return isinstance(error, dict) and error.get("code") not in _EXPECTED_ERRORS

    failed = [tool for key, tool in _ERROR_FACTS.items() if key in facts and broke(facts[key])]
    for key, tool in _RESULT_FACTS.items():
        result = facts.get(key)
        if isinstance(result, dict) and result.get("ok") is False and broke(result.get("error")):
            failed.append(tool)
    for lookup in facts.get("lookups", []):
        result = lookup.get("result")
        if isinstance(result, dict) and result.get("ok") is False and broke(result.get("error")):
            failed.append(lookup["tool"])
    return failed


@dataclass(frozen=True, slots=True)
class AgentEvent:
    type: str
    data: dict[str, Any]


class ConversationBusyError(Exception):
    """Another turn is already running for this conversation."""


class NoPendingApprovalError(Exception):
    """There is no approval request waiting in this conversation."""


class AgentRunner:
    def __init__(
        self,
        graph: CompiledStateGraph,
        *,
        settings: Settings,
        backend: BackendClient,
        retriever_factory: Callable[[], BaseRetriever],
    ) -> None:
        self._graph = graph
        self._settings = settings
        self._backend = backend
        self._retriever_factory = retriever_factory
        self._busy: dict[str, float] = {}

    # ---- One turn at a time per conversation ------------------------------------------

    def _reserve(self, conversation_id: str) -> None:
        # Two turns on one thread would race on the checkpointed state. (In-process only:
        # running several service instances needs a shared lock.)
        now = time.monotonic()
        if self._busy.get(conversation_id, 0.0) > now:
            raise ConversationBusyError(conversation_id)
        self._busy[conversation_id] = now + _RESERVATION_SECONDS

    def _release(self, conversation_id: str) -> None:
        self._busy.pop(conversation_id, None)

    # ---- Config -------------------------------------------------------------------------

    @staticmethod
    def _thread(conversation_id: str) -> RunnableConfig:
        return {"configurable": {"thread_id": conversation_id}}

    def _run_config(
        self, conversation_id: str, user_token: str, usage: UsageMetadataCallbackHandler
    ) -> RunnableConfig:
        # The customer's token rides inside the ToolContext object on purpose: plain string
        # values in `configurable` are copied into checkpoint metadata and traces; objects are not.
        context = ToolContext(
            backend=self._backend,
            retriever=self._retriever_factory(),
            user_token=user_token,
            conversation_id=conversation_id,
        )
        return {
            "configurable": {"thread_id": conversation_id, TOOL_CONTEXT_KEY: context},
            "callbacks": [usage],
            "recursion_limit": self._settings.agent_recursion_limit,
        }

    # ---- Public API ---------------------------------------------------------------------

    async def send_message(
        self, conversation_id: str, text: str, user_token: str
    ) -> AsyncIterator[AgentEvent]:
        """Starts a turn for a new customer message and returns its event stream.

        If an approval request was still waiting, the new message replaces it: the
        pending action is dropped, which is always the safe direction.
        """
        self._reserve(conversation_id)
        try:
            config = self._run_config(conversation_id, user_token, usage := UsageMetadataCallbackHandler())
        except BaseException:
            self._release(conversation_id)
            raise
        return self._stream({"messages": [HumanMessage(content=text)]}, conversation_id, config, usage)

    async def send_approval(
        self, conversation_id: str, approved: bool, user_token: str
    ) -> AsyncIterator[AgentEvent]:
        """Resumes a turn that is paused at an approval request."""
        self._reserve(conversation_id)
        try:
            snapshot = await self._graph.aget_state(self._thread(conversation_id))
            if not snapshot.interrupts:
                raise NoPendingApprovalError(conversation_id)
            config = self._run_config(conversation_id, user_token, usage := UsageMetadataCallbackHandler())
        except BaseException:
            self._release(conversation_id)
            raise
        return self._stream(Command(resume={"approved": approved}), conversation_id, config, usage)

    async def describe(self, conversation_id: str) -> dict[str, Any]:
        """What the agent currently holds for a conversation (used to restore a pending approval)."""
        snapshot = await self._graph.aget_state(self._thread(conversation_id))
        values = snapshot.values or {}
        pending = snapshot.interrupts[0].value if snapshot.interrupts else None
        return {
            "conversation_id": conversation_id,
            "exists": bool(values),
            "message_count": len(values.get("messages", [])),
            "last_intent": values.get("intent"),
            "pending_approval": pending,
        }

    # ---- Streaming ----------------------------------------------------------------------

    async def _stream(
        self,
        graph_input: dict[str, Any] | Command,
        conversation_id: str,
        config: RunnableConfig,
        usage: UsageMetadataCallbackHandler,
    ) -> AsyncIterator[AgentEvent]:
        started = time.perf_counter()
        streamed: list[str] = []
        try:
            try:
                async for mode, chunk in self._graph.astream(
                    graph_input, config, stream_mode=["custom", "messages"]
                ):
                    if mode == "custom":
                        if isinstance(chunk, dict) and chunk.get("type") == "status":
                            yield AgentEvent("status", {"message": chunk["message"]})
                        continue
                    message, metadata = chunk
                    # Only the reply node's text is the customer's answer. Classifier and
                    # planner output passes through here too and must not be shown.
                    if metadata.get("langgraph_node") != RESPOND or not isinstance(
                        message, AIMessage | AIMessageChunk
                    ):
                        continue
                    if text := str(message.text):
                        streamed.append(text)
                        yield AgentEvent("token", {"text": text})

                snapshot = await self._graph.aget_state(self._thread(conversation_id))
            except Exception:
                # The graph absorbs model and tool failures itself; reaching this means
                # something underneath it broke (typically the checkpoint database).
                log.exception("agent_turn_failed", conversation_id=conversation_id)
                yield AgentEvent("error", {"code": "AGENT_UNAVAILABLE", "message": FALLBACK_MESSAGE})
                return

            result = self._result(conversation_id, snapshot, usage, started)
            if result["awaiting_approval"]:
                yield AgentEvent("interrupt", result["interrupt"])
            elif "".join(streamed) != result["message"]:
                # The reply did not come out of the model stream (e.g. the fixed fallback).
                yield AgentEvent("token", {"text": result["message"], "replace": bool(streamed)})
            yield AgentEvent("done", result)
        finally:
            self._release(conversation_id)

    def _result(
        self,
        conversation_id: str,
        snapshot: Any,
        usage: UsageMetadataCallbackHandler,
        started: float,
    ) -> dict[str, Any]:
        values = snapshot.values or {}
        pending = snapshot.interrupts[0].value if snapshot.interrupts else None

        if pending is not None:
            message = str(pending.get("summary", ""))
        else:
            replies = [m for m in values.get("messages", []) if isinstance(m, AIMessage)]
            message = str(replies[-1].text) if replies else FALLBACK_MESSAGE

        cited = {int(number) for number in _CITATION.findall(message)}
        totals = usage.usage_metadata.values()
        return {
            "conversation_id": conversation_id,
            "message": message,
            "awaiting_approval": pending is not None,
            "interrupt": pending,
            "intent": values.get("intent"),
            "confidence": values.get("confidence"),
            "tools_used": values.get("tools_used", []),
            "tool_failures": tool_failures(values.get("facts") or {}),
            # Only the passages the reply actually cites.
            "sources": [s["citation"] for s in values.get("sources", []) if s["index"] in cited],
            "escalated": bool(values.get("escalated")),
            "ticket_id": values.get("ticket_id"),
            "usage": {
                "prompt_tokens": sum(u.get("input_tokens", 0) for u in totals),
                "completion_tokens": sum(u.get("output_tokens", 0) for u in totals),
            },
            "latency_ms": round((time.perf_counter() - started) * 1000),
            "error": values.get("error"),
        }
