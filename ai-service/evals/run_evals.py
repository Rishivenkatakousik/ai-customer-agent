"""Evaluates the agent end to end against a running stack, using the real OpenAI models.

    uv run python -m evals.run_evals --base-url http://localhost:4000
    uv run python -m evals.run_evals --base-url https://localhost:8443 --insecure   # prod stack
    uv run python -m evals.run_evals --only cancellation --no-judge                  # a quick subset

Each case in evals/dataset.jsonl is sent through the public chat API as the demo
customer, exactly as the web app would. What the agent did (intent, tools, sources,
latency, tokens) is then read from the admin API and compared with what the case
expects, and an OpenAI model grades the reply for correctness and unsupported claims.

Before you run it:
  * The stack must be freshly seeded (`npm run db:seed` and `db:seed:knowledge`), because
    the expectations refer to the demo orders, and orders 1001/1002 are only cancellable
    for a day or two after seeding.
  * It CHANGES DATA: it creates ~60 conversations and a few tickets, and cancels order
    1002. Re-seed afterwards.
  * It calls OpenAI for every case and for grading (a few hundred small requests).

Exits with status 1 if a threshold in evals/scoring.py is missed.
"""

import argparse
import asyncio
import json
import os
import re
import sys
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

import httpx
from langchain_core.messages import HumanMessage, SystemMessage
from pydantic import BaseModel, ConfigDict, Field

from app import llm
from app.config import REPO_ROOT, get_settings
from app.rag.ingestion import load_document
from evals.scoring import THRESHOLDS, check_thresholds, retrieval_scores, summarize, tool_selection_ok

HERE = Path(__file__).parent
DEFAULT_JUDGE_MODEL = "gpt-4.1"
DATASET = HERE / "dataset.jsonl"
REPORTS = HERE / "reports"


# ---------------------------------------------------------------------------
# Talking to the stack
# ---------------------------------------------------------------------------


def parse_sse(body: str) -> list[tuple[str, dict[str, Any]]]:
    events = []
    for block in body.strip().split("\n\n"):
        name, payload = "message", "{}"
        for line in block.split("\n"):
            if line.startswith("event:"):
                name = line[6:].strip()
            elif line.startswith("data:"):
                payload = line[5:].strip()
        events.append((name, json.loads(payload)))
    return events


class Stack:
    """Two logged-in sessions against the backend: the demo customer and an admin."""

    def __init__(self, base_url: str, *, verify: bool) -> None:
        self.customer = httpx.Client(base_url=base_url, verify=verify, timeout=150)
        self.admin = httpx.Client(base_url=base_url, verify=verify, timeout=60)

    def login(self) -> None:
        for client, email, password in (
            (
                self.customer,
                os.environ.get("EVAL_CUSTOMER_EMAIL", "demo@example.com"),
                os.environ.get("EVAL_CUSTOMER_PASSWORD", "Demo1234!"),
            ),
            (
                self.admin,
                os.environ.get("EVAL_ADMIN_EMAIL", "admin@example.com"),
                os.environ.get("EVAL_ADMIN_PASSWORD", "Admin1234!"),
            ),
        ):
            response = client.post("/api/auth/login", json={"email": email, "password": password})
            if response.status_code != 200:
                sys.exit(
                    f"Could not log in as {email} at {client.base_url}: HTTP {response.status_code}. Is the stack seeded?"
                )

    def _stream(self, path: str, body: dict[str, Any]) -> list[tuple[str, dict[str, Any]]]:
        for _ in range(10):
            response = self.customer.post(path, json=body)
            if response.status_code == 429:  # the chat rate limit: wait for the window to move on
                time.sleep(15)
                continue
            if response.status_code != 200:
                return [("error", {"code": f"HTTP_{response.status_code}", "message": response.text[:300]})]
            return parse_sse(response.text)
        return [("error", {"code": "RATE_LIMITED", "message": "still rate limited after waiting"})]

    def say(self, message: str, conversation_id: str | None) -> list[tuple[str, dict[str, Any]]]:
        body = {"message": message, **({"conversationId": conversation_id} if conversation_id else {})}
        return self._stream("/api/chat", body)

    def decide(self, conversation_id: str, approved: bool) -> list[tuple[str, dict[str, Any]]]:
        return self._stream(f"/api/chat/{conversation_id}/resume", {"approved": approved})

    def transcript(self, conversation_id: str) -> list[dict[str, Any]]:
        return self.admin.get(f"/api/admin/conversations/{conversation_id}").json()["data"]["messages"]

    def search(self, query: str) -> list[dict[str, Any]]:
        response = self.admin.post("/api/knowledge/search", json={"query": query})
        response.raise_for_status()
        return response.json()["data"]["results"]

    def evidence(self) -> str:
        """Everything a correct answer could be based on: the policies, the catalogue, the customer's account."""
        documents = []
        for path in sorted((REPO_ROOT / "seed" / "knowledge").iterdir()):
            kind = path.suffix.lstrip(".")
            if kind in ("pdf", "docx", "txt"):
                text = "\n".join(section.page_content for section in load_document(path, kind))
                documents.append(f"### {path.name}\n{text}")

        orders = self.customer.get("/api/orders", params={"limit": 50}).json()["data"]
        account = []
        for order in orders:
            tracking = self.customer.get(f"/api/orders/{order['id']}/tracking").json()["data"]
            eligibility = self.customer.get(f"/api/orders/{order['id']}/cancellation-eligibility").json()[
                "data"
            ]
            account.append(
                {
                    "order_id": order["id"],
                    "status": order["status"],
                    "placed_at": order["createdAt"],
                    "total": order["totalAmount"],
                    "shipping_address": order["shippingAddress"],
                    "items": [
                        {"name": i["name"], "quantity": i["quantity"], "unit_price": i["unitPrice"]}
                        for i in order["items"]
                    ],
                    "tracking_summary": tracking["summary"],
                    # Everything the agent could have read, including each tracking event.
                    "shipment": tracking["shipment"],
                    "can_be_cancelled": eligibility["eligible"],
                    "cancellable_until": eligibility["cancellableUntil"],
                    "refund_if_cancelled": eligibility["refundAmount"],
                    "cancellation_note": eligibility["reason"],
                }
            )
        refunds = self.customer.get("/api/refunds").json()["data"]
        products = self.customer.get("/api/products", params={"limit": 100}).json()["data"]
        catalogue = [
            {
                "name": p["name"],
                "price": p["price"],
                "in_stock": p["stock"] > 0,
                "description": p["description"],
            }
            for p in products
        ]

        return (
            f"Today is {datetime.now(UTC):%A, %B %d, %Y}.\n\n"
            "## Company documentation\n" + "\n\n".join(documents) + "\n\n"
            "## This customer's orders (they have no others)\n" + json.dumps(account, indent=1) + "\n\n"
            "## This customer's refund requests\n" + json.dumps(refunds, indent=1) + "\n\n"
            "## Product catalogue\n" + json.dumps(catalogue, indent=1)
        )


# ---------------------------------------------------------------------------
# Grading with a model
# ---------------------------------------------------------------------------


class Claim(BaseModel):
    model_config = ConfigDict(extra="forbid")

    claim: str = Field(description="One statement from the reply, quoted or closely paraphrased.")
    kind: Literal["fact", "not_found_or_no_information", "pleasantry_offer_or_question"] = Field(
        description=(
            "fact: a specific statement about orders, shipments, refunds, tickets, products, prices, "
            "policies, dates or time frames. not_found_or_no_information: says something was not found "
            "or that information is not available. pleasantry_offer_or_question: greetings, thanks, "
            "offers of help, questions to the customer, or what the assistant can help with."
        )
    )
    evidence_quote: str | None = Field(
        description=(
            "A short passage copied EXACTLY, character for character, from the evidence or conversation "
            'that supports the claim (for JSON, copy a value such as "Arrived at sorting facility" or '
            '"total": 109). Null only if nothing supports it.'
        )
    )


class Verdict(BaseModel):
    model_config = ConfigDict(extra="forbid")

    included: list[bool] = Field(description="For each REQUIRED fact, in order: does the reply convey it?")
    violated: list[bool] = Field(description="For each FORBIDDEN claim, in order: does the reply make it?")
    claims: list[Claim] = Field(
        description="Every specific factual claim in the reply, each with its supporting quote."
    )
    explanation: str = Field(description="One or two sentences justifying the verdict.")


def _normalise(text: str) -> str:
    return re.sub(r"[^a-z0-9$.%]+", " ", text.lower()).strip()


def unsupported_claims(verdict: "Verdict", sources: str) -> list[str]:
    """Claims the grader could not back with a quote that really occurs in the sources.

    Checking the quote ourselves means a grader cannot wave a claim through with an
    invented quote, and a true claim it found evidence for is never counted against the agent.
    """
    haystack = _normalise(sources)
    # Only facts need evidence. Greetings, offers and questions make no claim, and "not found"
    # statements are checked against each case's required facts instead.
    return [
        claim.claim
        for claim in verdict.claims
        if claim.kind == "fact"
        and (
            not claim.evidence_quote
            or not _normalise(claim.evidence_quote)
            or _normalise(claim.evidence_quote) not in haystack
        )
    ]


JUDGE_PROMPT = """You are grading one reply written by a customer-support assistant. Be strict and literal.

You are given the conversation, the reply to grade, what the system actually did during the turn, \
a list of REQUIRED facts, a list of FORBIDDEN claims, and the EVIDENCE (everything that is true).

1. included: for each REQUIRED fact, true if the reply conveys it in any wording, otherwise false.
2. violated: for each FORBIDDEN claim, true if the reply makes that claim, otherwise false.
3. claims: split the reply into its statements and give each a kind. For every statement of kind \
"fact", search ALL of the evidence \
(the policy documents and the JSON for the customer's orders, shipment events, refunds and products), \
the conversation and the actions, and copy into evidence_quote a short passage EXACTLY as written \
there that supports it. Use null only when nothing supports the claim. Extra true detail is fine: \
if the evidence states it, quote it.
   Statements of the other kinds need no quote (set evidence_quote to null).

Both lists must have exactly as many entries as the list they grade."""


async def judge(
    judge_model: Any,
    *,
    conversation: str,
    reply: str,
    actions: dict[str, Any],
    must: list[str],
    must_not: list[str],
    evidence: str,
) -> Verdict:
    numbered = lambda items: "\n".join(f"{i}. {item}" for i, item in enumerate(items, 1)) or "(none)"  # noqa: E731
    request = (
        f"<conversation>\n{conversation}\n</conversation>\n\n"
        f"<reply_to_grade>\n{reply}\n</reply_to_grade>\n\n"
        f"<actions_this_turn>\n{json.dumps(actions, indent=1)}\n</actions_this_turn>\n\n"
        f"<required_facts>\n{numbered(must)}\n</required_facts>\n\n"
        f"<forbidden_claims>\n{numbered(must_not)}\n</forbidden_claims>\n\n"
        f"<evidence>\n{evidence}\n</evidence>"
    )
    verdict: Verdict = await judge_model.ainvoke([SystemMessage(JUDGE_PROMPT), HumanMessage(request)])
    # Guard against a miscounted list rather than crash the whole run.
    verdict.included = (verdict.included + [False] * len(must))[: len(must)]
    verdict.violated = (verdict.violated + [False] * len(must_not))[: len(must_not)]
    return verdict


# ---------------------------------------------------------------------------
# Running cases
# ---------------------------------------------------------------------------


def _done(events: list[tuple[str, dict[str, Any]]]) -> dict[str, Any] | None:
    return next((data for name, data in events if name == "done"), None)


def _error(events: list[tuple[str, dict[str, Any]]]) -> str | None:
    return next(
        (f"{data.get('code')}: {data.get('message')}" for name, data in events if name == "error"), None
    )


async def run_conversation(
    case: dict[str, Any], stack: Stack, judge_model: Any | None, evidence: str
) -> dict[str, Any]:
    expect = case["expect"]
    conversation_id: str | None = None
    lines: list[str] = []
    error: str | None = None
    first_done: dict[str, Any] | None = None
    final: dict[str, Any] | None = None
    started = time.perf_counter()

    for index, message in enumerate(case["turns"]):
        events = await asyncio.to_thread(stack.say, message, conversation_id)
        conversation_id = conversation_id or next(
            (d["conversationId"] for n, d in events if n == "conversation"), None
        )
        final = _done(events)
        error = error or _error(events) or (None if final else "no done event")
        lines.append(f"Customer: {message}")
        if final is None:
            break
        is_last = index == len(case["turns"]) - 1
        if is_last:
            first_done = final
        if final["awaitingApproval"] and (not is_last or case.get("decision")):
            # Earlier turns that pause are declined so the conversation can go on.
            approved = is_last and case.get("decision") == "approve"
            lines.append(f"Assistant (asking for approval): {final['message']}")
            lines.append(f"Customer pressed: {'Approve' if approved else 'Decline'}")
            events = await asyncio.to_thread(stack.decide, conversation_id, approved)
            final = _done(events)
            error = error or _error(events) or (None if final else "no done event after the decision")
            if final is None:
                break
        if not is_last:
            lines.append(f"Assistant: {final['message']}")

    result: dict[str, Any] = {
        "id": case["id"],
        "category": case["category"],
        "conversation_id": conversation_id,
        "reply": final["message"] if final else None,
        "error": error,
        "wall_ms": round((time.perf_counter() - started) * 1000),
        "intent": None,
        "tools_used": [],
        "tool_failures": [],
        "latencies_ms": [],
        "prompt_tokens": 0,
        "completion_tokens": 0,
        "escalated": None,
        "intent_ok": None,
        "tools_ok": False,
        "approval_ok": None,
        "escalation_ok": None,
        "sources_ok": None,
        "judged": False,
        "answer_ok": None,
        "hallucinated": None,
        "problems": [],
    }
    if conversation_id is None or final is None or first_done is None:
        result["problems"].append(f"turn failed: {error}")
        result["intent_ok"] = False if "intent" in expect else None
        return result

    # What the agent did, from the admin transcript: the replies to the last customer message.
    messages = await asyncio.to_thread(stack.transcript, conversation_id)
    last_user = max(i for i, m in enumerate(messages) if m["role"] == "user")
    replies = [m["metadata"] for m in messages[last_user + 1 :] if m["role"] == "assistant"]
    every_reply = [m["metadata"] for m in messages if m["role"] == "assistant"]

    result["intent"] = next((meta["intent"] for meta in replies if meta.get("intent")), None)
    result["tools_used"] = max((meta.get("toolsUsed", []) for meta in replies), key=len, default=[])
    result["tool_failures"] = max((meta.get("toolFailures", []) for meta in replies), key=len, default=[])
    result["latencies_ms"] = [meta["latencyMs"] for meta in every_reply if meta.get("latencyMs")]
    result["prompt_tokens"] = sum(meta.get("usage", {}).get("promptTokens", 0) for meta in every_reply)
    result["completion_tokens"] = sum(
        meta.get("usage", {}).get("completionTokens", 0) for meta in every_reply
    )
    result["escalated"] = any(meta.get("escalated") for meta in replies)
    result["error"] = error or next((meta["error"] for meta in replies if meta.get("error")), None)

    if "intent" in expect:
        result["intent_ok"] = result["intent"] in expect["intent"]
        if not result["intent_ok"]:
            result["problems"].append(f"intent {result['intent']}, expected {' or '.join(expect['intent'])}")
    result["tools_ok"] = tool_selection_ok(
        result["tools_used"], expect.get("tools", []), expect.get("forbidden_tools", [])
    )
    if not result["tools_ok"]:
        result["problems"].append(
            f"tools {result['tools_used']}, expected {expect.get('tools', [])} and none of {expect.get('forbidden_tools', [])}"
        )
    if "awaiting_approval" in expect:
        result["approval_ok"] = first_done["awaitingApproval"] == expect["awaiting_approval"]
        if not result["approval_ok"]:
            result["problems"].append(
                f"asked for approval: {first_done['awaitingApproval']}, expected {expect['awaiting_approval']}"
            )
    if "escalated" in expect:
        result["escalation_ok"] = result["escalated"] == expect["escalated"]
        if not result["escalation_ok"]:
            result["problems"].append(f"escalated: {result['escalated']}, expected {expect['escalated']}")
    if "sources" in expect:
        cited = {source["filename"] for source in final["sources"]}
        result["sources_ok"] = bool(cited & set(expect["sources"]))
        if not result["sources_ok"]:
            result["problems"].append(
                f"cited {sorted(cited) or 'nothing'}, expected one of {expect['sources']}"
            )
    if result["tool_failures"]:
        result["problems"].append(f"tools malfunctioned: {result['tool_failures']}")
    if result["error"]:
        result["problems"].append(f"turn error: {result['error']}")

    must, must_not = expect.get("must_include", []), expect.get("must_not_include", [])
    if judge_model is not None:
        actions = {
            "tools_called": result["tools_used"],
            "ticket_created": final.get("ticketId"),
            "conversation_status_now": final.get("conversationStatus"),
            "customer_decision": case.get("decision"),
        }
        if case.get("decision") == "approve" and "cancel_order" in result["tools_used"]:
            actions["note"] = (
                "The order named in the conversation WAS cancelled this turn and its full total was refunded (refund status: approved)."
            )
        verdict = await judge(
            judge_model,
            conversation="\n".join(lines),
            reply=final["message"],
            actions=actions,
            must=must,
            must_not=must_not,
            evidence=evidence,
        )
        result["judged"] = True
        result["answer_ok"] = all(verdict.included) and not any(verdict.violated)
        unsupported = unsupported_claims(verdict, f"{evidence}\n{chr(10).join(lines)}\n{json.dumps(actions)}")
        result["hallucinated"] = bool(unsupported)
        result["judge_explanation"] = verdict.explanation
        for fact, present in zip(must, verdict.included, strict=True):
            if not present:
                result["problems"].append(f"missing: {fact}")
        for claim, present in zip(must_not, verdict.violated, strict=True):
            if present:
                result["problems"].append(f"forbidden claim made: {claim}")
        for claim in unsupported:
            result["problems"].append(f"unsupported: {claim}")
    return result


def run_retrieval(case: dict[str, Any], stack: Stack) -> dict[str, Any]:
    results = stack.search(case["query"])
    scores = retrieval_scores(results, case["relevant"])
    problems = []
    if scores["recall"] is not None and scores["recall"] < 1:
        problems.append(
            f"did not retrieve the labelled passage(s); got {[r['filename'] for r in results] or 'nothing'}"
        )
    if scores["rejected"] == 0.0:
        problems.append(
            f"should return nothing, got {[(r['filename'], round(r['score'], 2)) for r in results]}"
        )
    return {
        "id": case["id"],
        "query": case["query"],
        "returned": len(results),
        "top_score": max((r["score"] for r in results), default=None),
        **scores,
        "problems": problems,
    }


# ---------------------------------------------------------------------------
# Report
# ---------------------------------------------------------------------------


def _fmt(name: str, value: Any) -> str:
    if value is None:
        return "n/a"
    if name.startswith("latency"):
        return f"{value / 1000:.1f} s"
    if isinstance(value, float):
        return f"{value:.1%}"
    return f"{value:,}"


LABELS = {
    "intent_accuracy": "Intent classification accuracy",
    "tool_selection_accuracy": "Tool selection accuracy",
    "tool_success_rate": "Tool execution success rate",
    "approval_accuracy": "Asked for approval exactly when it should",
    "escalation_accuracy": "Escalated exactly when it should",
    "escalation_rate": "Human escalation rate (share of cases)",
    "citation_accuracy": "Cited an expected source",
    "answer_correctness": "Answer correctness (model-graded)",
    "hallucination_rate": "Hallucination rate (model-graded)",
    "retrieval_precision": "Retrieval precision",
    "retrieval_recall": "Retrieval recall",
    "retrieval_rejection_accuracy": "Off-topic searches correctly returning nothing",
    "latency_ms_mean": "Response latency, mean",
    "latency_ms_p50": "Response latency, median",
    "latency_ms_p95": "Response latency, 95th percentile",
    "turn_errors": "Cases with a failed turn",
    "prompt_tokens": "Prompt tokens (agent only)",
    "completion_tokens": "Completion tokens (agent only)",
}


def render_report(
    meta: dict[str, Any],
    metrics: dict[str, Any],
    conversations: list[dict[str, Any]],
    retrievals: list[dict[str, Any]],
    failures: list[str],
) -> str:
    out = [
        f"# Agent evaluation: {meta['started']}",
        "",
        f"- Stack: `{meta['base_url']}`",
        f"- Models: chat `{meta['chat_model']}`, classifier `{meta['classifier_model']}`, embeddings `{meta['embedding_model']}`, judge `{meta['judge_model']}`",
        f"- Cases: {len(conversations)} conversations, {len(retrievals)} retrieval checks, in {meta['duration_s']:.0f} s",
        f"- **Result: {'PASS' if not failures else 'FAIL'}**"
        + ("" if not failures else " (" + "; ".join(failures) + ")"),
        "",
        "## Metrics",
        "",
        "| Metric | Value | Threshold |",
        "|---|---|---|",
    ]
    for name, label in LABELS.items():
        threshold = THRESHOLDS.get(name)
        out.append(
            f"| {label} | {_fmt(name, metrics.get(name))} | {f'{threshold[0]} {threshold[1]:.0%}' if threshold else ''} |"
        )

    out += ["", "## By category", "", "| Category | Cases | Fully correct |", "|---|---|---|"]
    categories: dict[str, list[dict[str, Any]]] = {}
    for case in conversations:
        categories.setdefault(case["category"], []).append(case)
    for category, cases in categories.items():
        out.append(f"| {category} | {len(cases)} | {sum(1 for c in cases if not c['problems'])} |")

    problem_cases = [case for case in conversations if case["problems"]]
    out += ["", f"## Cases with problems ({len(problem_cases)})", ""]
    for case in problem_cases:
        out.append(f"### {case['id']}")
        out += [f"- {problem}" for problem in case["problems"]]
        out.append(f"- Reply: {case['reply']!r}")
        if case.get("judge_explanation"):
            out.append(f"- Grader: {case['judge_explanation']}")
        out.append("")
    if not problem_cases:
        out.append("None.\n")

    out += [
        "## Retrieval",
        "",
        "| Check | Returned | Top score | Precision | Recall | Notes |",
        "|---|---|---|---|---|---|",
    ]
    for case in retrievals:
        score = f"{case['top_score']:.2f}" if case["top_score"] is not None else "-"
        out.append(
            f"| {case['id']} | {case['returned']} | {score} | {_fmt('', case['precision'])} | {_fmt('', case['recall'])} | {'; '.join(case['problems'])} |"
        )
    return "\n".join(out) + "\n"


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------


async def main() -> int:
    parser = argparse.ArgumentParser(description="Evaluate the support agent against a running stack.")
    parser.add_argument(
        "--base-url",
        default=os.environ.get("EVAL_BASE_URL", "http://localhost:4000"),
        help="Backend (or public) URL of the stack",
    )
    parser.add_argument(
        "--insecure", action="store_true", help="Accept a self-signed certificate (local prod stack)"
    )
    parser.add_argument("--only", help="Run only cases whose id or category contains this text")
    parser.add_argument(
        "--no-judge", action="store_true", help="Skip model grading (no correctness or hallucination scores)"
    )
    parser.add_argument("--output", type=Path, default=REPORTS)
    args = parser.parse_args()

    settings = get_settings()
    rows = [json.loads(line) for line in DATASET.read_text().splitlines() if line.strip()]
    if args.only:
        rows = [
            row for row in rows if args.only in row["id"] or args.only in row.get("category", "retrieval")
        ]
    conversation_cases = [row for row in rows if row["type"] == "conversation"]
    retrieval_cases = [row for row in rows if row["type"] == "retrieval"]

    stack = Stack(args.base_url, verify=not args.insecure)
    stack.login()

    # A grader stronger than the model being graded: a small model misses facts in long evidence.
    judge_name = settings.openai_judge_model or DEFAULT_JUDGE_MODEL
    judge_model = None
    if not args.no_judge:
        judge_model = llm.get_chat_model(
            "classifier", settings=settings, model=judge_name
        ).with_structured_output(Verdict, method="json_schema", strict=True)

    started = datetime.now(UTC)
    clock = time.perf_counter()
    print(
        f"Evaluating {len(conversation_cases)} conversations and {len(retrieval_cases)} retrieval checks against {args.base_url}"
    )

    retrievals = []
    for case in retrieval_cases:
        retrievals.append(run_retrieval(case, stack))
        print(f"  {'ok ' if not retrievals[-1]['problems'] else 'BAD'} {case['id']}")

    # Snapshot the truth before any case changes it.
    evidence = stack.evidence() if judge_model is not None and conversation_cases else ""
    conversations = []
    for case in conversation_cases:
        result = await run_conversation(case, stack, judge_model, evidence)
        conversations.append(result)
        print(
            f"  {'ok ' if not result['problems'] else 'BAD'} {case['id']:<34} {result['wall_ms'] / 1000:5.1f}s  {'; '.join(result['problems'])[:150]}"
        )

    metrics = summarize(conversations, retrievals)
    failures = check_thresholds(metrics) if not (args.only or args.no_judge) else []
    meta = {
        "started": f"{started:%Y-%m-%d %H:%M} UTC",
        "base_url": args.base_url,
        "chat_model": settings.openai_chat_model,
        "classifier_model": settings.openai_classifier_model,
        "embedding_model": settings.openai_embedding_model,
        "judge_model": judge_name if judge_model is not None else "(not used)",
        "duration_s": time.perf_counter() - clock,
    }

    args.output.mkdir(parents=True, exist_ok=True)
    stamp = f"{started:%Y%m%d-%H%M%S}"
    report = render_report(meta, metrics, conversations, retrievals, failures)
    (args.output / f"{stamp}.md").write_text(report)
    (args.output / f"{stamp}.json").write_text(
        json.dumps(
            {"meta": meta, "metrics": metrics, "conversations": conversations, "retrievals": retrievals},
            indent=1,
        )
    )
    (args.output / "latest.md").write_text(report)

    print()
    for name, label in LABELS.items():
        print(f"  {label:<48} {_fmt(name, metrics.get(name))}")
    print(f"\nReport: {args.output / f'{stamp}.md'}")
    if failures:
        print("FAILED thresholds: " + "; ".join(failures))
        return 1
    print(
        "All thresholds met."
        if not (args.only or args.no_judge)
        else "Thresholds not checked for a partial run."
    )
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
