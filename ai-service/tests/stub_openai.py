"""A small stand-in for the OpenAI API, for tests that must not call (or pay for) the real one.

It speaks enough of the HTTP API for the service's real client code to run unchanged:

    POST /v1/embeddings          deterministic bag-of-words vectors
    POST /v1/chat/completions    rule-based replies, streamed when asked to

Point the AI service at it with OPENAI_BASE_URL=http://<host>:<port>/v1 and any API key.

    uv run uvicorn tests.stub_openai:app --port 9099

Which of the three model roles a request is for is told apart the same way the
real API would see it: a JSON schema response format is the classifier, a request
with tools is the support planner, anything else is the reply writer.

Self-contained on purpose (no imports from the app), so it can run in its own container.
"""

import hashlib
import json
import math
import re
import time
from collections.abc import Iterator
from typing import Any

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, StreamingResponse

app = FastAPI(title="OpenAI stub")

_STOPWORDS = frozenset(
    "a an and are as at be by can do does for from has have how i if in is it its my of on or our "
    "that the their them they this to was we what when where which who will with you your".split()
)

# ---------------------------------------------------------------------------
# Embeddings
# ---------------------------------------------------------------------------

_encoding = None


def _to_text(item: Any) -> str:
    """The client may send text, or token ids it produced with tiktoken."""
    if isinstance(item, str):
        return item
    global _encoding
    if _encoding is None:
        import tiktoken

        _encoding = tiktoken.get_encoding("cl100k_base")
    return _encoding.decode(item)


def embed(text: str, dim: int) -> list[float]:
    """Texts that share words get similar vectors, so retrieval behaves sensibly in tests."""
    vector = [0.0] * dim
    for token in re.findall(r"[a-z0-9]+", text.lower()):
        if token in _STOPWORDS:
            continue
        token = token.rstrip("s")
        vector[int.from_bytes(hashlib.md5(token.encode()).digest()[:4], "big") % dim] += 1.0
    norm = math.sqrt(sum(v * v for v in vector)) or 1.0
    return [v / norm for v in vector]


@app.post("/v1/embeddings")
async def embeddings(request: Request) -> JSONResponse:
    body = await request.json()
    raw = body["input"]
    # One string, one token list, or a list of either.
    inputs = [raw] if isinstance(raw, str) or (raw and isinstance(raw[0], int)) else raw
    dim = int(body.get("dimensions") or 1536)
    data = [
        {"object": "embedding", "index": i, "embedding": embed(_to_text(item), dim)}
        for i, item in enumerate(inputs)
    ]
    return JSONResponse(
        {
            "object": "list",
            "model": body.get("model", "stub-embedding"),
            "data": data,
            "usage": {"prompt_tokens": 8 * len(data), "total_tokens": 8 * len(data)},
        }
    )


# ---------------------------------------------------------------------------
# Chat: the three roles
# ---------------------------------------------------------------------------


def _text_of(message: dict[str, Any]) -> str:
    content = message.get("content") or ""
    if isinstance(content, list):
        return " ".join(part.get("text", "") for part in content if isinstance(part, dict))
    return str(content)


def _latest_customer_line(messages: list[dict[str, Any]]) -> str:
    """Classifier and planner prompts carry the dialogue as 'Customer: ...' lines."""
    for message in reversed(messages):
        lines = [line for line in _text_of(message).split("\n") if line.startswith("Customer:")]
        if lines:
            return lines[-1][len("Customer:") :].strip()
    return ""


def classify(messages: list[dict[str, Any]]) -> dict[str, Any]:
    text = _latest_customer_line(messages)
    low = text.lower()
    order = re.search(r"\b(\d{4})\b", text)

    frustrated = any(w in low for w in ("ridiculous", "useless", "unacceptable", "furious"))
    vague = low.strip(" ?!.") in ("help", "hi there i need help", "it doesn't work")
    if any(w in low for w in ("human", "a person", "real person", "charged twice", "manager")):
        intent = "HUMAN_ESCALATION"
    elif "cancel" in low and "policy" not in low:
        intent = "ORDER_CANCELLATION"
    elif "refund" in low and (order or "my refund" in low) and "policy" not in low:
        intent = "REFUND_STATUS"
    elif any(w in low for w in ("where is", "track", "arrive", "delivery status")):
        intent = "ORDER_TRACKING"
    elif any(w in low for w in ("policy", "how long", "shipping", "warranty", "payment method", "refund")):
        intent = "FAQ"
    elif any(w in low for w in ("price", "in stock", "feature", "aerobuds", "monitor", "product")):
        intent = "PRODUCT_INFORMATION"
    else:
        intent = "GENERAL_SUPPORT"

    return {
        "intent": intent,
        "confidence": 0.3 if vague else 0.93,
        "order_id": int(order.group(1)) if order else None,
        "search_query": text if intent == "FAQ" else None,
        "frustrated": frustrated,
        "needs_clarification": vague,
        "clarification_question": "Sure, what do you need help with?" if vague else None,
    }


def plan(messages: list[dict[str, Any]], tools: list[dict[str, Any]]) -> dict[str, Any]:
    """Returns an assistant message: one tool call for a recognisable request, otherwise DONE."""
    if any(message.get("role") == "tool" for message in messages):
        return {"role": "assistant", "content": "DONE"}  # one round of lookups is enough here

    low = _latest_customer_line(messages).lower()
    available = {tool["function"]["name"] for tool in tools}
    call: tuple[str, dict[str, Any]] | None = None
    if "ticket" in low and "create_support_ticket" in available:
        call = (
            "create_support_ticket",
            {"issue": _latest_customer_line(messages)[:500], "priority": "medium"},
        )
    elif (
        any(w in low for w in ("price", "in stock", "feature", "aerobuds", "monitor"))
        and "search_products" in available
    ):
        keyword = "AeroBuds" if "aerobuds" in low else "monitor" if "monitor" in low else low.split()[-1]
        call = ("search_products", {"query": keyword})

    if call is None:
        return {"role": "assistant", "content": "DONE"}
    return {
        "role": "assistant",
        "content": None,
        "tool_calls": [
            {
                "id": "call_stub_1",
                "type": "function",
                "function": {"name": call[0], "arguments": json.dumps(call[1])},
            }
        ],
    }


def reply(messages: list[dict[str, Any]]) -> str:
    """A reply built from what the workflow told the writer, so tests can assert on the outcome."""
    system = _text_of(messages[0])
    notes = ""
    if "What happened this turn\n" in system:
        notes = system.split("What happened this turn\n")[1].split("\n\n<facts>")[0]
    notes = " ".join(line.removeprefix("- ") for line in notes.split("\n")).strip()
    citation = " [1]" if '<source id="1"' in system else ""
    return f"[stub reply]{citation} {notes}"[:600]


# ---------------------------------------------------------------------------
# Chat: the wire format
# ---------------------------------------------------------------------------


def _usage(messages: list[dict[str, Any]], completion: str) -> dict[str, int]:
    prompt = sum(len(_text_of(m)) for m in messages) // 4 + 1
    output = len(completion) // 4 + 1
    return {"prompt_tokens": prompt, "completion_tokens": output, "total_tokens": prompt + output}


def _completion(body: dict[str, Any], message: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": "chatcmpl-stub",
        "object": "chat.completion",
        "created": int(time.time()),
        "model": body.get("model", "stub-chat"),
        "choices": [
            {
                "index": 0,
                "message": message,
                "finish_reason": "tool_calls" if message.get("tool_calls") else "stop",
                "logprobs": None,
            }
        ],
        "usage": _usage(body["messages"], json.dumps(message)),
    }


def _stream(body: dict[str, Any], message: dict[str, Any]) -> Iterator[str]:
    base = {
        "id": "chatcmpl-stub",
        "object": "chat.completion.chunk",
        "created": int(time.time()),
        "model": body.get("model"),
    }

    def chunk(delta: dict[str, Any], finish: str | None = None) -> str:
        return (
            "data: "
            + json.dumps({**base, "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]})
            + "\n\n"
        )

    yield chunk({"role": "assistant", "content": ""})
    if message.get("tool_calls"):
        yield chunk({"tool_calls": [{"index": i, **call} for i, call in enumerate(message["tool_calls"])]})
        yield chunk({}, "tool_calls")
    else:
        for piece in re.findall(r"\S+\s*", message.get("content") or ""):
            yield chunk({"content": piece})
        yield chunk({}, "stop")
    if (body.get("stream_options") or {}).get("include_usage"):
        yield (
            "data: "
            + json.dumps({**base, "choices": [], "usage": _usage(body["messages"], json.dumps(message))})
            + "\n\n"
        )
    yield "data: [DONE]\n\n"


@app.post("/v1/chat/completions")
async def chat_completions(request: Request):
    body = await request.json()
    messages = body["messages"]

    if (body.get("response_format") or {}).get("type") == "json_schema":
        message = {"role": "assistant", "content": json.dumps(classify(messages))}
    elif body.get("tools"):
        message = plan(messages, body["tools"])
    else:
        message = {"role": "assistant", "content": reply(messages)}

    if body.get("stream"):
        return StreamingResponse(_stream(body, message), media_type="text/event-stream")
    return JSONResponse(_completion(body, message))


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}
