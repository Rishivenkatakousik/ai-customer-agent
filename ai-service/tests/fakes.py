"""Stand-ins for OpenAI, so tests are fast, free and deterministic."""

import hashlib
import math
import re
from collections.abc import Sequence
from typing import Any

from langchain_core.embeddings import Embeddings
from langchain_core.language_models import BaseChatModel
from langchain_core.messages import AIMessage, BaseMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from langchain_core.runnables import RunnableLambda
from pydantic import Field

from app.agents.state import Intent, IntentResult

_STOPWORDS = frozenset(
    "a an and are as at be by can do does for from has have how i if in is it its my of on or our "
    "that the their them they this to was we what when where which who will with you your".split()
)


class HashingEmbeddings(Embeddings):
    """Bag-of-words vectors: texts sharing words get a high cosine similarity.

    Nothing like a real embedding model semantically, but it makes retrieval tests
    meaningful: the chunk about refunds really is the nearest one to a refund question.
    """

    def __init__(self, dim: int = 1536) -> None:
        self.dim = dim
        self.calls: list[list[str]] = []

    def _embed(self, text: str) -> list[float]:
        vector = [0.0] * self.dim
        for token in re.findall(r"[a-z0-9]+", text.lower()):
            if token in _STOPWORDS:
                continue
            token = token.rstrip("s")  # crude stemming: refund/refunds
            index = int.from_bytes(hashlib.md5(token.encode()).digest()[:4], "big") % self.dim
            vector[index] += 1.0
        norm = math.sqrt(sum(value * value for value in vector)) or 1.0
        return [value / norm for value in vector]

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        self.calls.append(list(texts))
        return [self._embed(text) for text in texts]

    def embed_query(self, text: str) -> list[float]:
        return self._embed(text)

    async def aembed_documents(self, texts: list[str]) -> list[list[float]]:
        return self.embed_documents(texts)

    async def aembed_query(self, text: str) -> list[float]:
        return self.embed_query(text)


class ScriptedChatModel(BaseChatModel):
    """Returns the given replies in order and records every prompt it was sent.

    A reply can be text, a ready-made AIMessage (e.g. one carrying tool calls), or an
    exception to raise. The last entry repeats once the script runs out.
    """

    responses: list[Any]
    calls: list[list[BaseMessage]] = Field(default_factory=list)

    @property
    def _llm_type(self) -> str:
        return "scripted"

    def _generate(self, messages, stop=None, run_manager=None, **kwargs) -> ChatResult:
        self.calls.append(list(messages))
        reply = self.responses[min(len(self.calls), len(self.responses)) - 1]
        if isinstance(reply, BaseException):
            raise reply
        message = reply if isinstance(reply, AIMessage) else AIMessage(content=reply)
        return ChatResult(generations=[ChatGeneration(message=message.model_copy())])

    @property
    def last_system_prompt(self) -> str:
        return str(self.calls[-1][0].content)


def classified(
    intent: Intent | str,
    *,
    confidence: float = 0.95,
    order_id: int | None = None,
    search_query: str | None = None,
    frustrated: bool = False,
    needs_clarification: bool = False,
    clarification_question: str | None = None,
) -> IntentResult:
    return IntentResult(
        intent=Intent(intent),
        confidence=confidence,
        order_id=order_id,
        search_query=search_query,
        frustrated=frustrated,
        needs_clarification=needs_clarification,
        clarification_question=clarification_question,
    )


class ScriptedClassifier:
    """Stands in for the structured-output classifier: hands back the scripted results in order."""

    def __init__(self, results: Sequence[IntentResult | BaseException]) -> None:
        self.results = list(results)
        self.prompts: list[str] = []

    def _next(self, messages: list[BaseMessage]) -> IntentResult:
        self.prompts.append(str(messages[-1].content))
        result = self.results[min(len(self.prompts), len(self.results)) - 1]
        if isinstance(result, BaseException):
            raise result
        return result

    def as_runnable(self) -> RunnableLambda:
        return RunnableLambda(self._next)


def tool_call(name: str, call_id: str = "call_1", **args: Any) -> AIMessage:
    """What a model returns when it wants a tool run."""
    return AIMessage(
        content="", tool_calls=[{"name": name, "args": args, "id": call_id, "type": "tool_call"}]
    )
