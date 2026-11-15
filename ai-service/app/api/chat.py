import json
from collections.abc import AsyncIterator
from uuid import UUID

from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse

from app.agents.runner import AgentEvent
from app.api.deps import ServicesDep, UserTokenDep, require_service_token
from app.api.schemas import ChatRequest, ConversationState, ResumeRequest

router = APIRouter(tags=["chat"], dependencies=[Depends(require_service_token)])


async def _server_sent_events(events: AsyncIterator[AgentEvent]) -> AsyncIterator[str]:
    async for event in events:
        yield f"event: {event.type}\ndata: {json.dumps(event.data, default=str, ensure_ascii=False)}\n\n"


def _stream(events: AsyncIterator[AgentEvent]) -> StreamingResponse:
    return StreamingResponse(
        _server_sent_events(events),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )


@router.post("/chat")
async def chat(body: ChatRequest, services: ServicesDep, user_token: UserTokenDep) -> StreamingResponse:
    """Runs the agent on a customer message and streams what happens as server-sent events.

    Events: `status`, `token`, then either `interrupt` + `done` (waiting for the
    customer's approval) or just `done`. `error` replaces `done` if the turn could not run.
    Problems found before the stream starts (bad input, missing OpenAI key, a turn
    already running) are ordinary JSON error responses.
    """
    runner = await services.get_runner()
    return _stream(await runner.send_message(str(body.conversation_id), body.message, user_token))


@router.post("/resume")
async def resume(body: ResumeRequest, services: ServicesDep, user_token: UserTokenDep) -> StreamingResponse:
    """Continues a turn that is waiting for the customer to approve or decline an action."""
    runner = await services.get_runner()
    return _stream(await runner.send_approval(str(body.conversation_id), body.approved, user_token))


@router.get("/conversations/{conversation_id}", response_model=ConversationState)
async def conversation_state(conversation_id: UUID, services: ServicesDep) -> ConversationState:
    """What the agent holds for a conversation, including any approval it is waiting for."""
    runner = await services.get_runner()
    return ConversationState(**await runner.describe(str(conversation_id)))
