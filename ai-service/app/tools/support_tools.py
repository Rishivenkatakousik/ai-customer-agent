from typing import Any, Literal

from langchain_core.runnables import RunnableConfig
from langchain_core.tools import tool
from pydantic import Field

from app.services.backend_client import BackendError
from app.tools.context import get_tool_context
from app.tools.results import failure_from, success
from app.tools.schemas import StrictArgs


class CreateTicketArgs(StrictArgs):
    issue: str = Field(
        min_length=5,
        max_length=2000,
        description="A clear summary of the problem, including order numbers and what the customer wants.",
    )
    priority: Literal["low", "medium", "high", "urgent"] = Field(
        default="medium", description="How urgent it is. Use high or urgent only for serious problems."
    )


@tool("create_support_ticket", args_schema=CreateTicketArgs)
async def create_support_ticket(
    issue: str, config: RunnableConfig, priority: str = "medium"
) -> dict[str, Any]:
    """Create a support ticket so the human support team follows up on a problem.

    Use when the issue cannot be resolved in this chat (damaged item, billing dispute,
    address change, anything needing a person) but the customer is not asking to talk
    to someone right now. Give the customer the returned ticket number.
    """
    context = get_tool_context(config)
    try:
        ticket = await context.backend.create_ticket(
            user_token=context.user_token, issue=issue, priority=priority
        )
    except BackendError as error:
        return failure_from(error)
    return success(ticket_id=ticket["id"], priority=ticket["priority"], status=ticket["status"])


class EscalateArgs(StrictArgs):
    reason: str = Field(
        min_length=5,
        max_length=1000,
        description="Why this needs a human: what the customer asked for and what was already tried.",
    )


@tool("escalate_to_human", args_schema=EscalateArgs)
async def escalate_to_human(reason: str, config: RunnableConfig) -> dict[str, Any]:
    """Hand the conversation over to a human support representative.

    Use when the customer asks for a person, is clearly frustrated, or the problem is
    too complex or sensitive to handle here. Opens a high-priority ticket and marks the
    conversation as escalated. Tell the customer a representative will follow up.
    """
    context = get_tool_context(config)
    try:
        ticket = await context.backend.create_ticket(
            user_token=context.user_token, issue=f"Escalated from chat: {reason}", priority="high"
        )
        conversation_status = None
        if context.conversation_id:
            conversation = await context.backend.escalate_conversation(
                context.conversation_id, user_token=context.user_token, reason=reason
            )
            conversation_status = conversation["status"]
    except BackendError as error:
        return failure_from(error)
    return success(escalated=True, ticket_id=ticket["id"], conversation_status=conversation_status)
