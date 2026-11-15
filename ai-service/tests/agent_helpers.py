"""Shared scaffolding for agent tests: a graph wired to scripted models and a mocked backend."""

import json
from dataclasses import dataclass, field
from typing import Any

import httpx
from langchain_core.documents import Document
from langchain_core.retrievers import BaseRetriever
from langgraph.checkpoint.memory import InMemorySaver
from pydantic import Field

from app.agents.graph import build_graph
from app.agents.models import AgentModels
from app.agents.runner import AgentEvent, AgentRunner
from tests.fakes import ScriptedChatModel, ScriptedClassifier

CONVERSATION = "7f8c1f0e-1f0a-4d0e-9a55-0d6c2f9a1b11"
USER_TOKEN = "alice-delegated-token"


class StaticRetriever(BaseRetriever):
    documents: list[Document] = Field(default_factory=list)
    queries: list[str] = Field(default_factory=list)

    def _get_relevant_documents(self, query, *, run_manager):
        raise NotImplementedError

    async def _aget_relevant_documents(self, query, *, run_manager):
        self.queries.append(query)
        return self.documents


def passage(
    text: str, *, filename: str = "refund-policy.pdf", page: int | None = 1, chunk_index: int = 0
) -> Document:
    return Document(
        page_content=text,
        metadata={
            "document_id": "doc-1",
            "filename": filename,
            "page": page,
            "chunk_index": chunk_index,
            "score": 0.7,
        },
    )


@dataclass
class Turn:
    """Everything one turn produced, in a form that is easy to assert on."""

    events: list[AgentEvent]

    def of(self, kind: str) -> list[dict[str, Any]]:
        return [event.data for event in self.events if event.type == kind]

    @property
    def done(self) -> dict[str, Any]:
        (result,) = self.of("done")
        return result

    @property
    def message(self) -> str:
        return self.done["message"]

    @property
    def statuses(self) -> list[str]:
        return [status["message"] for status in self.of("status")]

    @property
    def streamed(self) -> str:
        return "".join(token["text"] for token in self.of("token"))

    @property
    def interrupt(self) -> dict[str, Any]:
        (payload,) = self.of("interrupt")
        return payload


@dataclass
class Agent:
    runner: AgentRunner
    classifier: ScriptedClassifier
    planner: ScriptedChatModel
    responder: ScriptedChatModel
    retriever: StaticRetriever
    checkpointer: Any
    conversation: str = CONVERSATION
    turns: list[Turn] = field(default_factory=list)

    async def say(self, text: str, *, conversation: str | None = None) -> Turn:
        stream = await self.runner.send_message(conversation or self.conversation, text, USER_TOKEN)
        return self._record([event async for event in stream])

    async def decide(self, approved: bool, *, conversation: str | None = None) -> Turn:
        stream = await self.runner.send_approval(conversation or self.conversation, approved, USER_TOKEN)
        return self._record([event async for event in stream])

    def _record(self, events: list[AgentEvent]) -> Turn:
        self.turns.append(Turn(events))
        return self.turns[-1]


def make_agent(
    settings,
    backend,
    *,
    classify: list,
    respond: list | None = None,
    plan: list | None = None,
    documents: list[Document] | None = None,
    checkpointer=None,
) -> Agent:
    classifier = ScriptedClassifier(classify)
    planner = ScriptedChatModel(responses=plan or ["DONE"])
    responder = ScriptedChatModel(responses=respond or ["Here is your answer."])
    retriever = StaticRetriever(documents=documents or [])
    checkpointer = checkpointer or InMemorySaver()
    models = AgentModels(classifier=classifier.as_runnable(), planner=planner, responder=responder)
    runner = AgentRunner(
        build_graph(models, settings, checkpointer),
        settings=settings,
        backend=backend,
        retriever_factory=lambda: retriever,
    )
    return Agent(runner, classifier, planner, responder, retriever, checkpointer)


def facts_in(prompt: str) -> dict[str, Any]:
    """The looked-up facts the reply writer was given, parsed back out of its prompt."""
    block = prompt.split("\n<facts>\n")[1].split("\n</facts>")[0]
    return {} if block == "(none)" else json.loads(block)


# ---- Canned backend data ------------------------------------------------------------


def order(
    order_id: int = 1001,
    status: str = "pending",
    total: float = 109.0,
    item: str = "StudioCast USB Microphone",
) -> dict:
    return {
        "id": order_id,
        "userId": 2,
        "status": status,
        "totalAmount": total,
        "shippingAddress": "1 Main St, Springfield, IL 62701",
        "createdAt": "2026-11-15T08:00:00.000Z",
        "updatedAt": "2026-11-15T08:00:00.000Z",
        "items": [{"productId": 5, "name": item, "quantity": 1, "unitPrice": total}],
        "shipment": None,
    }


def eligibility(
    order_id: int = 1001,
    *,
    eligible: bool = True,
    code: str = "ELIGIBLE",
    reason: str = "",
    amount: float = 109.0,
) -> dict:
    return {
        "orderId": order_id,
        "orderStatus": "pending" if eligible else "shipped",
        "eligible": eligible,
        "code": code,
        "reason": reason or "This order has not shipped yet and can be cancelled for a full refund.",
        "refundAmount": amount if eligible else None,
        "cancellableUntil": "2026-11-17T08:00:00.000Z" if eligible else None,
    }


def data(payload: Any, status: int = 200) -> httpx.Response:
    return httpx.Response(status, json={"data": payload})


def not_found(what: str = "Order") -> httpx.Response:
    return httpx.Response(404, json={"error": {"code": "NOT_FOUND", "message": f"{what} not found"}})
