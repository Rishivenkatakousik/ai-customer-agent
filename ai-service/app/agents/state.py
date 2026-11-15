"""What the agent remembers: the graph state and the classifier's output schema.

Everything in the state is plain JSON-like data (messages, dicts, lists, numbers),
because the whole state is checkpointed to PostgreSQL after every step.
"""

from enum import StrEnum
from typing import Annotated, Any, TypedDict

from langchain_core.messages import AnyMessage
from langgraph.graph.message import add_messages
from pydantic import BaseModel, ConfigDict, Field


class Intent(StrEnum):
    FAQ = "FAQ"
    ORDER_TRACKING = "ORDER_TRACKING"
    ORDER_CANCELLATION = "ORDER_CANCELLATION"
    REFUND_STATUS = "REFUND_STATUS"
    PRODUCT_INFORMATION = "PRODUCT_INFORMATION"
    GENERAL_SUPPORT = "GENERAL_SUPPORT"
    HUMAN_ESCALATION = "HUMAN_ESCALATION"


class IntentResult(BaseModel):
    """Structured output of the classifier. Every field is required (nullable where
    optional), which is what OpenAI's strict structured outputs expect."""

    model_config = ConfigDict(extra="forbid")

    intent: Intent = Field(description="The single best intent for the customer's latest message.")
    confidence: float = Field(ge=0, le=1, description="How sure you are about the intent, from 0 to 1.")
    order_id: int | None = Field(
        description=(
            "The order number the latest message is about: digits the customer wrote, or the order "
            "already being discussed when they say 'it' or 'that order'. Null if none. Never invent one."
        )
    )
    search_query: str | None = Field(
        description=(
            "For policy or how-to questions: a short standalone search query for the documentation, "
            "with references to earlier messages resolved. Null otherwise."
        )
    )
    frustrated: bool = Field(description="True if the customer sounds angry, upset or fed up.")
    needs_clarification: bool = Field(
        description=(
            "True only if the message is too vague to tell what the customer wants. A missing order "
            "number alone is NOT a reason: the system asks for that itself."
        )
    )
    clarification_question: str | None = Field(
        description="One short, friendly question to ask when needs_clarification is true. Null otherwise."
    )


class AgentState(TypedDict, total=False):
    # ---- Conversation memory: kept across turns ---------------------------------
    #: The dialogue as the customer saw it: their messages and the assistant's replies.
    messages: Annotated[list[AnyMessage], add_messages]
    #: Consecutive turns in which the customer sounded frustrated.
    frustration_streak: int

    # ---- Working memory: reset at the start of every turn (see `fresh_turn`) ------
    intent: str | None
    confidence: float | None
    order_id: int | None
    search_query: str | None
    frustrated: bool
    #: A question to put to the customer instead of acting.
    clarification: str | None
    #: Everything looked up this turn, keyed by what it is ("order", "tracking", ...).
    #: The reply may only state what is in here or in `sources`.
    facts: dict[str, Any]
    #: Knowledge-base passages, numbered for citation.
    sources: list[dict[str, Any]]
    tools_used: list[str]
    #: The tool-calling exchange of the general-support agent (not shown to the customer).
    scratchpad: list[AnyMessage]
    planner_steps: int
    #: The customer's answer to an approval request: {"approved": bool}.
    approval: dict[str, Any] | None
    escalated: bool
    ticket_id: int | None
    #: Set when a step failed for good; the reply then becomes a fixed apology.
    error: str | None


def fresh_turn() -> AgentState:
    """Working-memory values for a new turn. Conversation memory is left untouched."""
    return {
        "intent": None,
        "confidence": None,
        "order_id": None,
        "search_query": None,
        "frustrated": False,
        "clarification": None,
        "facts": {},
        "sources": [],
        "tools_used": [],
        "scratchpad": [],
        "planner_steps": 0,
        "approval": None,
        "escalated": False,
        "ticket_id": None,
        "error": None,
    }
