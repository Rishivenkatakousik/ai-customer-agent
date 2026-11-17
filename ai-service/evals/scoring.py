"""Scoring rules for the evals. Pure functions: no network, no models."""

import re
import statistics
from collections.abc import Iterable, Sequence
from typing import Any

#: A run passes only if these hold (from the project plan).
THRESHOLDS = {
    "intent_accuracy": (">=", 0.90),
    "tool_selection_accuracy": (">=", 0.90),
    "hallucination_rate": ("<=", 0.05),
}


def tool_selection_ok(used: Iterable[str], required: Iterable[str], forbidden: Iterable[str]) -> bool:
    """Every required tool was used and no forbidden one was. Extra harmless lookups are allowed."""
    used = set(used)
    return set(required) <= used and not (set(forbidden) & used)


def _squash(text: str) -> str:
    return re.sub(r"\s+", " ", text).lower()


def retrieval_scores(
    results: Sequence[dict[str, Any]], relevant: Sequence[dict[str, str]]
) -> dict[str, float | None]:
    """Precision and recall of one search against its labelled passages.

    A label is `{file, contains}`: a result is relevant if it comes from that file
    and contains that phrase (whitespace-insensitive, since PDFs wrap lines).
    With no labels the right answer is "nothing": precision and recall do not
    apply, and `rejected` says whether the search correctly returned nothing.
    """

    def matches(result: dict[str, Any], label: dict[str, str]) -> bool:
        return result["filename"] == label["file"] and _squash(label["contains"]) in _squash(
            result["content"]
        )

    if not relevant:
        return {"precision": None, "recall": None, "rejected": 1.0 if not results else 0.0}

    hits = sum(1 for result in results if any(matches(result, label) for label in relevant))
    found = sum(1 for label in relevant if any(matches(result, label) for result in results))
    return {
        "precision": hits / len(results) if results else 0.0,
        "recall": found / len(relevant),
        "rejected": None,
    }


def _rate(flags: Iterable[bool | None]) -> float | None:
    values = [flag for flag in flags if flag is not None]
    return sum(values) / len(values) if values else None


def _mean(values: Iterable[float | None]) -> float | None:
    numbers = [value for value in values if value is not None]
    return statistics.fmean(numbers) if numbers else None


def _percentile(values: Sequence[float], fraction: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, round(fraction * (len(ordered) - 1)))]


def summarize(
    conversations: Sequence[dict[str, Any]], retrievals: Sequence[dict[str, Any]]
) -> dict[str, Any]:
    """Aggregates per-case results into the headline metrics."""
    tool_calls = sum(len(case["tools_used"]) for case in conversations)
    tool_failures = sum(len(case["tool_failures"]) for case in conversations)
    latencies = [ms for case in conversations for ms in case["latencies_ms"]]
    judged = [case for case in conversations if case.get("judged")]

    return {
        "cases": len(conversations),
        "turn_errors": sum(1 for case in conversations if case["error"]),
        "intent_accuracy": _rate(case["intent_ok"] for case in conversations),
        "tool_selection_accuracy": _rate(case["tools_ok"] for case in conversations),
        "tool_success_rate": 1 - tool_failures / tool_calls if tool_calls else None,
        "approval_accuracy": _rate(case["approval_ok"] for case in conversations),
        "escalation_accuracy": _rate(case["escalation_ok"] for case in conversations),
        "escalation_rate": _rate(case["escalated"] for case in conversations),
        "citation_accuracy": _rate(case["sources_ok"] for case in conversations),
        "answer_correctness": _rate(case["answer_ok"] for case in judged),
        "hallucination_rate": _rate(case["hallucinated"] for case in judged),
        "retrieval_precision": _mean(case["precision"] for case in retrievals),
        "retrieval_recall": _mean(case["recall"] for case in retrievals),
        "retrieval_rejection_accuracy": _mean(case["rejected"] for case in retrievals),
        "latency_ms_mean": _mean(latencies),
        "latency_ms_p50": _percentile(latencies, 0.50),
        "latency_ms_p95": _percentile(latencies, 0.95),
        "prompt_tokens": sum(case["prompt_tokens"] for case in conversations),
        "completion_tokens": sum(case["completion_tokens"] for case in conversations),
    }


def check_thresholds(metrics: dict[str, Any]) -> list[str]:
    """Human-readable descriptions of every threshold the run missed (empty = pass)."""
    failures = []
    for name, (direction, limit) in THRESHOLDS.items():
        value = metrics.get(name)
        if value is None:
            failures.append(f"{name}: not measured")
        elif (direction == ">=" and value < limit) or (direction == "<=" and value > limit):
            failures.append(f"{name}: {value:.1%} (needs {direction} {limit:.0%})")
    return failures
