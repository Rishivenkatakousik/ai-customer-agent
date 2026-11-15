import json

import httpx
import pytest
from langchain_core.documents import Document
from langchain_core.retrievers import BaseRetriever
from pydantic import Field, ValidationError

from app.tools import (
    ALL_TOOLS,
    CONSEQUENTIAL_TOOLS,
    READ_ONLY_TOOLS,
    cancel_order,
    check_cancellation,
    check_refund_status,
    create_support_ticket,
    escalate_to_human,
    get_order_details,
    list_my_orders,
    search_knowledge_base,
    search_products,
    track_shipment,
)
from app.tools.context import ToolContext, tool_config

CONVERSATION_ID = "7f8c1f0e-1f0a-4d0e-9a55-0d6c2f9a1b11"


class StaticRetriever(BaseRetriever):
    documents: list[Document] = Field(default_factory=list)
    queries: list[str] = Field(default_factory=list)

    def _get_relevant_documents(self, query, *, run_manager):
        raise NotImplementedError

    async def _aget_relevant_documents(self, query, *, run_manager):
        self.queries.append(query)
        return self.documents


@pytest.fixture
def retriever() -> StaticRetriever:
    return StaticRetriever()


@pytest.fixture
def config(backend, retriever):
    context = ToolContext(
        backend=backend, retriever=retriever, user_token="alice-token", conversation_id=CONVERSATION_ID
    )
    return tool_config(context)


ORDER = {
    "id": 1004,
    "userId": 2,
    "status": "shipped",
    "totalAmount": 99.99,
    "shippingAddress": "1 Main St",
    "createdAt": "2026-11-11T10:00:00.000Z",
    "updatedAt": "2026-11-12T10:00:00.000Z",
    "items": [{"productId": 11, "name": "VaultDrive 1TB Portable SSD", "quantity": 1, "unitPrice": 99.99}],
    "shipment": {
        "carrier": "UPS",
        "trackingNumber": "1Z999",
        "status": "in_transit",
        "estimatedDelivery": "2026-11-17T00:00:00.000Z",
        "events": [],
    },
}


def not_found(what: str = "Order") -> httpx.Response:
    return httpx.Response(404, json={"error": {"code": "NOT_FOUND", "message": f"{what} not found"}})


class TestWhatTheModelCanControl:
    def test_no_tool_lets_the_model_choose_whose_data_it_touches(self):
        for tool in ALL_TOOLS:
            fields = set(tool.tool_call_schema.model_json_schema().get("properties", {}))
            assert fields.isdisjoint(
                {"config", "user_id", "user_token", "customer_id", "conversation_id", "email"}
            ), tool.name

    def test_cancel_order_is_kept_away_from_free_form_tool_calling(self):
        assert [tool.name for tool in CONSEQUENTIAL_TOOLS] == ["cancel_order"]
        assert "cancel_order" not in {tool.name for tool in READ_ONLY_TOOLS}

    def test_every_tool_explains_itself_to_the_model(self):
        for tool in ALL_TOOLS:
            assert len(tool.description) > 60, tool.name

    @pytest.mark.parametrize(
        ("tool", "args"),
        [
            (get_order_details, {"order_id": "abc"}),
            (get_order_details, {"order_id": 0}),
            (get_order_details, {"order_id": -4}),
            (get_order_details, {"order_id": 99999999999}),
            (get_order_details, {"order_id": 1004, "user_id": 7}),  # smuggled extra argument
            (list_my_orders, {"status": "lost"}),
            (list_my_orders, {"limit": 500}),
            (create_support_ticket, {"issue": "hm"}),
            (create_support_ticket, {"issue": "A real problem", "priority": "critical"}),
            (search_knowledge_base, {"query": ""}),
        ],
    )
    async def test_invalid_arguments_are_rejected_before_any_backend_call(
        self, tool, args, config, backend_api
    ):
        with pytest.raises(ValidationError):
            await tool.ainvoke(args, config)
        assert backend_api.calls.call_count == 0

    async def test_tools_refuse_to_run_without_a_context(self):
        with pytest.raises(RuntimeError, match="ToolContext"):
            await get_order_details.ainvoke({"order_id": 1004})


class TestOrderTools:
    async def test_get_order_details_uses_the_customers_token_and_trims_the_payload(
        self, config, backend_api
    ):
        route = backend_api.get("/orders/1004").respond(json={"data": ORDER})

        result = await get_order_details.ainvoke({"order_id": 1004}, config)

        assert route.calls.last.request.headers["authorization"] == "Bearer alice-token"
        assert result["ok"] is True
        assert result["order"]["items"] == [
            {"name": "VaultDrive 1TB Portable SSD", "quantity": 1, "unit_price": 99.99}
        ]
        assert result["order"]["shipment"]["tracking_number"] == "1Z999"
        assert "userId" not in json.dumps(result)

    async def test_an_order_that_is_missing_or_someone_elses_is_reported_the_same_way(
        self, config, backend_api
    ):
        backend_api.get("/orders/1011").mock(return_value=not_found())

        result = await get_order_details.ainvoke({"order_id": 1011}, config)

        assert result["ok"] is False
        assert result["error"]["code"] == "NOT_FOUND"
        assert "this customer's account" in result["error"]["message"]

    async def test_list_my_orders(self, config, backend_api):
        route = backend_api.get("/orders").respond(json={"data": [ORDER], "pagination": {"total": 1}})

        result = await list_my_orders.ainvoke({"status": "shipped", "limit": 3}, config)

        assert route.calls.last.request.url.query == b"status=shipped&limit=3"
        assert (result["count"], result["orders"][0]["order_id"]) == (1, 1004)

    async def test_check_cancellation_reports_eligibility_without_changing_anything(
        self, config, backend_api
    ):
        backend_api.get("/orders/1004/cancellation-eligibility").respond(
            json={
                "data": {
                    "orderId": 1004,
                    "orderStatus": "shipped",
                    "eligible": False,
                    "code": "ALREADY_SHIPPED",
                    "reason": "This order has already shipped.",
                    "refundAmount": None,
                    "cancellableUntil": None,
                }
            }
        )

        result = await check_cancellation.ainvoke({"order_id": 1004}, config)

        assert result == {
            "ok": True,
            "order_id": 1004,
            "order_status": "shipped",
            "eligible": False,
            "reason_code": "ALREADY_SHIPPED",
            "reason": "This order has already shipped.",
            "refund_amount": None,
            "cancellable_until": None,
        }
        assert [call.request.method for call in backend_api.calls] == ["GET"]

    async def test_cancel_order_uses_a_key_that_is_stable_for_the_conversation_and_order(
        self, config, backend_api
    ):
        route = backend_api.post("/orders/1001/cancel").respond(
            json={
                "data": {
                    "order": {"id": 1001, "status": "cancelled"},
                    "refund": {"id": 5021, "amount": 109, "status": "approved"},
                }
            }
        )

        first = await cancel_order.ainvoke({"order_id": 1001, "reason": "Ordered by mistake"}, config)
        await cancel_order.ainvoke({"order_id": 1001}, config)

        assert first == {
            "ok": True,
            "order_id": 1001,
            "status": "cancelled",
            "refund": {"refund_id": 5021, "amount": 109, "status": "approved"},
        }
        keys = [call.request.headers["idempotency-key"] for call in route.calls]
        assert keys == [f"{CONVERSATION_ID}:1001:cancel"] * 2
        assert json.loads(route.calls[0].request.read()) == {"reason": "Ordered by mistake"}

    async def test_cancel_order_relays_the_backends_refusal(self, config, backend_api):
        backend_api.post("/orders/1004/cancel").mock(
            return_value=httpx.Response(
                409,
                json={
                    "error": {
                        "code": "ORDER_NOT_CANCELLABLE",
                        "message": "This order has already shipped and can no longer be cancelled.",
                        "details": {"code": "ALREADY_SHIPPED"},
                    }
                },
            )
        )

        result = await cancel_order.ainvoke({"order_id": 1004}, config)

        assert result == {
            "ok": False,
            "error": {
                "code": "ORDER_NOT_CANCELLABLE",
                "message": "This order has already shipped and can no longer be cancelled.",
                "retryable": False,
                "reason_code": "ALREADY_SHIPPED",
            },
        }

    async def test_backend_outage_becomes_a_retryable_error_not_an_exception(self, config, backend_api):
        backend_api.get("/orders/1004").mock(return_value=httpx.Response(503))

        result = await get_order_details.ainvoke({"order_id": 1004}, config)

        assert result["error"] == {
            "code": "SERVICE_UNAVAILABLE",
            "message": "Our order system is temporarily unavailable. Please try again in a moment.",
            "retryable": True,
        }


class TestShippingAndRefundTools:
    async def test_track_shipment_returns_the_summary_and_latest_events(self, config, backend_api):
        events = [
            {
                "status": "in_transit",
                "description": f"Scan {n}",
                "location": "Memphis, TN",
                "timestamp": f"2026-11-1{n}T10:00:00.000Z",
            }
            for n in range(6)
        ]
        backend_api.get("/orders/1004/tracking").respond(
            json={
                "data": {
                    "orderId": 1004,
                    "orderStatus": "shipped",
                    "summary": "The order is in transit with UPS.",
                    "shipment": {
                        **ORDER["shipment"],
                        "shippedAt": None,
                        "deliveredAt": None,
                        "events": events,
                    },
                }
            }
        )

        result = await track_shipment.ainvoke({"order_id": 1004}, config)

        assert result["summary"] == "The order is in transit with UPS."
        assert [event["description"] for event in result["shipment"]["recent_events"]] == [
            "Scan 2",
            "Scan 3",
            "Scan 4",
            "Scan 5",
        ]

    async def test_track_shipment_for_an_order_that_has_not_shipped(self, config, backend_api):
        backend_api.get("/orders/1001/tracking").respond(
            json={
                "data": {
                    "orderId": 1001,
                    "orderStatus": "pending",
                    "summary": "It has not shipped yet.",
                    "shipment": None,
                }
            }
        )
        assert (await track_shipment.ainvoke({"order_id": 1001}, config))["shipment"] is None

    async def test_check_refund_status_by_order_by_refund_and_when_there_are_none(self, config, backend_api):
        refund = {
            "id": 5003,
            "orderId": 1010,
            "userId": 2,
            "amount": 493.98,
            "reason": "Does not work with my laptop",
            "status": "pending",
            "createdAt": "2026-11-13T00:00:00.000Z",
            "updatedAt": "2026-11-13T00:00:00.000Z",
        }
        by_order = backend_api.get("/refunds", params={"orderId": 1010}).respond(json={"data": [refund]})
        backend_api.get("/refunds/5003").respond(json={"data": refund})
        backend_api.get("/refunds", params={"orderId": 1006}).respond(json={"data": []})
        backend_api.get("/refunds/9999").mock(return_value=not_found("Refund"))

        found = await check_refund_status.ainvoke({"order_id": 1010}, config)
        assert by_order.called
        assert found["refunds"] == [
            {
                "refund_id": 5003,
                "order_id": 1010,
                "amount": 493.98,
                "status": "pending",
                "reason": "Does not work with my laptop",
                "requested_at": "2026-11-13T00:00:00.000Z",
                "last_updated_at": "2026-11-13T00:00:00.000Z",
            }
        ]

        assert (await check_refund_status.ainvoke({"refund_id": 5003}, config))["refunds"][0][
            "refund_id"
        ] == 5003

        none = await check_refund_status.ainvoke({"order_id": 1006}, config)
        assert (none["ok"], none["found"], none["message"]) == (
            True,
            False,
            "There are no refund requests for order #1006 on this account.",
        )

        assert (await check_refund_status.ainvoke({"refund_id": 9999}, config))["error"][
            "code"
        ] == "NOT_FOUND"


class TestSupportTools:
    async def test_create_support_ticket(self, config, backend_api):
        route = backend_api.post("/tickets").respond(
            201, json={"data": {"id": 3017, "priority": "high", "status": "open"}}
        )

        result = await create_support_ticket.ainvoke(
            {"issue": "Charged twice for order 1006", "priority": "high"}, config
        )

        assert result == {"ok": True, "ticket_id": 3017, "priority": "high", "status": "open"}
        assert json.loads(route.calls.last.request.read()) == {
            "issue": "Charged twice for order 1006",
            "priority": "high",
        }

    async def test_escalate_to_human_opens_a_high_priority_ticket_and_flags_the_conversation(
        self, config, backend_api
    ):
        ticket = backend_api.post("/tickets").respond(
            201, json={"data": {"id": 3018, "priority": "high", "status": "open"}}
        )
        escalate = backend_api.post(f"/conversations/{CONVERSATION_ID}/escalate").respond(
            json={"data": {"id": CONVERSATION_ID, "status": "escalated"}}
        )

        result = await escalate_to_human.ainvoke(
            {"reason": "Customer asked for a person about a billing dispute"}, config
        )

        assert result == {
            "ok": True,
            "escalated": True,
            "ticket_id": 3018,
            "conversation_status": "escalated",
        }
        assert json.loads(ticket.calls.last.request.read())["priority"] == "high"
        assert escalate.calls.last.request.headers["authorization"] == "Bearer alice-token"


class TestKnowledgeAndProductTools:
    async def test_search_knowledge_base_returns_numbered_citable_passages(self, config, retriever):
        retriever.documents = [
            Document(
                page_content="Refunds are accepted within 30 days of delivery.",
                metadata={
                    "document_id": "d1",
                    "filename": "refund-policy.pdf",
                    "page": 1,
                    "chunk_index": 0,
                    "score": 0.71,
                },
            ),
            Document(
                page_content="Refunds are paid within 5 to 7 business days.",
                metadata={
                    "document_id": "d1",
                    "filename": "refund-policy.pdf",
                    "page": 1,
                    "chunk_index": 1,
                    "score": 0.64,
                },
            ),
        ]

        result = await search_knowledge_base.ainvoke({"query": "  how long do refunds take?  "}, config)

        assert retriever.queries == ["how long do refunds take?"]
        assert result["found"] is True
        assert [(r["source"], r["filename"], r["page"]) for r in result["results"]] == [
            (1, "refund-policy.pdf", 1),
            (2, "refund-policy.pdf", 1),
        ]
        assert result["results"][0]["citation"] == {
            "index": 1,
            "documentId": "d1",
            "filename": "refund-policy.pdf",
            "page": 1,
            "chunkIndex": 0,
        }

    async def test_search_knowledge_base_says_so_when_nothing_is_relevant(self, config):
        result = await search_knowledge_base.ainvoke({"query": "do you sell bicycles"}, config)
        assert result == {
            "ok": True,
            "found": False,
            "results": [],
            "message": "No relevant documentation was found for this question.",
        }

    async def test_search_products(self, config, backend_api):
        route = backend_api.get("/products").respond(
            json={
                "data": [
                    {
                        "id": 1,
                        "name": "AeroBuds Pro Wireless Earbuds",
                        "category": "audio",
                        "price": 129.99,
                        "description": "ANC earbuds",
                        "stock": 0,
                        "createdAt": "x",
                    }
                ]
            }
        )

        result = await search_products.ainvoke({"query": "AeroBuds"}, config)

        assert route.calls.last.request.url.query == b"search=AeroBuds&limit=5"
        assert result["products"] == [
            {
                "product_id": 1,
                "name": "AeroBuds Pro Wireless Earbuds",
                "category": "audio",
                "price": 129.99,
                "description": "ANC earbuds",
                "in_stock": False,
            }
        ]
