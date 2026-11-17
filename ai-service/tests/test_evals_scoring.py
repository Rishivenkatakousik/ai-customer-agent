import json

import pytest

from app.agents.state import Intent
from app.tools import ALL_TOOLS
from evals.run_evals import DATASET, parse_sse
from evals.scoring import check_thresholds, retrieval_scores, summarize, tool_selection_ok


def test_tool_selection_needs_every_required_tool_and_no_forbidden_one():
    assert tool_selection_ok(["get_order_details", "track_shipment"], ["get_order_details"], ["cancel_order"])
    assert tool_selection_ok([], [], ["cancel_order"])
    assert not tool_selection_ok(["get_order_details"], ["get_order_details", "track_shipment"], [])
    assert not tool_selection_ok(
        ["get_order_details", "cancel_order"], ["get_order_details"], ["cancel_order"]
    )


def test_retrieval_scores_match_on_file_and_phrase_ignoring_line_wrapping():
    results = [
        {"filename": "refund-policy.pdf", "content": "You can request a refund within 30\ndays of delivery."},
        {"filename": "faq.txt", "content": "Gift cards never expire."},
    ]
    scores = retrieval_scores(results, [{"file": "refund-policy.pdf", "contains": "within 30 days"}])
    assert scores == {"precision": 0.5, "recall": 1.0, "rejected": None}

    wrong_file = retrieval_scores(results, [{"file": "shipping-policy.docx", "contains": "within 30 days"}])
    assert (wrong_file["precision"], wrong_file["recall"]) == (0.0, 0.0)
    assert retrieval_scores([], [{"file": "faq.txt", "contains": "x"}]) == {
        "precision": 0.0,
        "recall": 0.0,
        "rejected": None,
    }


def test_an_off_topic_search_is_scored_on_returning_nothing():
    assert retrieval_scores([], [])["rejected"] == 1.0
    assert retrieval_scores([{"filename": "faq.txt", "content": "x"}], [])["rejected"] == 0.0


def case(**overrides):
    base = {
        "tools_used": ["get_order_details"],
        "tool_failures": [],
        "latencies_ms": [1000],
        "error": None,
        "intent_ok": True,
        "tools_ok": True,
        "approval_ok": None,
        "escalation_ok": None,
        "escalated": False,
        "sources_ok": None,
        "judged": True,
        "answer_ok": True,
        "hallucinated": False,
        "prompt_tokens": 100,
        "completion_tokens": 10,
    }
    return {**base, **overrides}


def test_summary_and_thresholds():
    conversations = [
        case(),
        case(intent_ok=False, latencies_ms=[3000]),
        case(
            tools_used=["get_order_details", "track_shipment"],
            tool_failures=["track_shipment"],
            hallucinated=True,
        ),
        case(intent_ok=None, judged=False, answer_ok=None, hallucinated=None),  # no expectation / not graded
    ]
    retrievals = [
        {"precision": 0.5, "recall": 1.0, "rejected": None},
        {"precision": None, "recall": None, "rejected": 1.0},
    ]

    metrics = summarize(conversations, retrievals)

    assert metrics["intent_accuracy"] == pytest.approx(
        2 / 3
    )  # the case without an expectation is not counted
    assert metrics["tool_selection_accuracy"] == 1.0
    assert metrics["tool_success_rate"] == pytest.approx(1 - 1 / 5)
    assert metrics["hallucination_rate"] == pytest.approx(1 / 3)
    assert (
        metrics["retrieval_precision"],
        metrics["retrieval_recall"],
        metrics["retrieval_rejection_accuracy"],
    ) == (0.5, 1.0, 1.0)
    assert (metrics["latency_ms_p50"], metrics["prompt_tokens"]) == (1000, 400)

    failures = check_thresholds(metrics)
    assert (
        len(failures) == 2
        and failures[0].startswith("intent_accuracy")
        and failures[1].startswith("hallucination_rate")
    )
    assert (
        check_thresholds(
            {"intent_accuracy": 0.95, "tool_selection_accuracy": 0.9, "hallucination_rate": 0.05}
        )
        == []
    )
    assert check_thresholds({"intent_accuracy": 0.95, "tool_selection_accuracy": 0.9}) == [
        "hallucination_rate: not measured"
    ]


def test_parse_sse():
    body = 'event: status\ndata: {"message": "Looking"}\n\nevent: done\ndata: {"message": "Hi"}\n\n'
    assert parse_sse(body) == [("status", {"message": "Looking"}), ("done", {"message": "Hi"})]


def test_the_dataset_is_well_formed_and_only_names_things_that_exist():
    rows = [json.loads(line) for line in DATASET.read_text().splitlines() if line.strip()]
    tools = {tool.name for tool in ALL_TOOLS}
    intents = {intent.value for intent in Intent}
    seed_files = {"refund-policy.pdf", "shipping-policy.docx", "cancellation-policy.txt", "faq.txt"}

    assert len({row["id"] for row in rows}) == len(rows), "duplicate case ids"
    conversations = [row for row in rows if row["type"] == "conversation"]
    assert len(conversations) >= 50
    for row in conversations:
        expect = row["expect"]
        assert row["turns"] and all(isinstance(turn, str) and turn for turn in row["turns"]), row["id"]
        assert set(expect.get("intent", [])) <= intents, row["id"]
        assert set(expect.get("tools", [])) | set(expect.get("forbidden_tools", [])) <= tools, row["id"]
        assert set(expect.get("sources", [])) <= seed_files, row["id"]
        assert row.get("decision") in (None, "approve", "decline"), row["id"]
        if row.get("decision"):
            assert expect.get("awaiting_approval") is True, row["id"]
    # The one case that changes an order runs last, so it cannot disturb the others.
    assert [row["id"] for row in conversations if row.get("decision") == "approve"] == [
        conversations[-1]["id"]
    ]
    for row in (row for row in rows if row["type"] == "retrieval"):
        assert row["query"] and {label["file"] for label in row["relevant"]} <= seed_files, row["id"]


def test_a_claim_counts_as_supported_only_with_a_quote_that_really_is_in_the_evidence():
    from evals.run_evals import Claim, Verdict, unsupported_claims

    evidence = 'Express | 1 to 2 business days | 14.99 USD\n{"description": "Arrived at sorting facility", "location": "Memphis, TN"}'
    verdict = Verdict(
        included=[],
        violated=[],
        explanation="",
        claims=[
            Claim(
                claim="Express costs $14.99", kind="fact", evidence_quote="1 to 2 business days | 14.99 USD"
            ),
            # Spacing differs from the evidence: still found.
            Claim(claim="It reached Memphis", kind="fact", evidence_quote='"location":  "Memphis, TN"'),
            Claim(
                claim="It ships free", kind="fact", evidence_quote="Express shipping is free"
            ),  # invented quote
            Claim(claim="Arrives Friday", kind="fact", evidence_quote=None),
            Claim(claim="Happy to help!", kind="pleasantry_offer_or_question", evidence_quote=None),
            Claim(
                claim="I couldn't find order 1011", kind="not_found_or_no_information", evidence_quote=None
            ),
        ],
    )

    assert unsupported_claims(verdict, evidence) == ["It ships free", "Arrives Friday"]
