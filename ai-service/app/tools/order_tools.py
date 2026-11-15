from typing import Any, Literal
from uuid import uuid4

from langchain_core.runnables import RunnableConfig
from langchain_core.tools import tool
from pydantic import Field

from app.services.backend_client import BackendError
from app.tools.context import get_tool_context
from app.tools.results import failure_from, success
from app.tools.schemas import OrderIdArgs, StrictArgs

ORDER_NOT_FOUND = (
    "No order with that number was found on this customer's account. "
    "Ask them to double-check the order number."
)


def _order_summary(order: dict[str, Any]) -> dict[str, Any]:
    return {
        "order_id": order["id"],
        "status": order["status"],
        "placed_at": order["createdAt"],
        "total": order["totalAmount"],
        "items": [
            {"name": item["name"], "quantity": item["quantity"], "unit_price": item["unitPrice"]}
            for item in order.get("items", [])
        ],
    }


class ListOrdersArgs(StrictArgs):
    status: Literal["pending", "processing", "shipped", "delivered", "cancelled"] | None = Field(
        default=None, description="Only return orders with this status. Omit for all orders."
    )
    limit: int = Field(default=5, ge=1, le=20, description="How many recent orders to return.")


@tool("list_my_orders", args_schema=ListOrdersArgs)
async def list_my_orders(config: RunnableConfig, status: str | None = None, limit: int = 5) -> dict[str, Any]:
    """List the customer's most recent orders (newest first) with their items and status.

    Use this when the customer refers to an order without giving its number
    ("my last order", "the headphones I bought") so you can identify which one they mean.
    """
    context = get_tool_context(config)
    try:
        orders = await context.backend.list_orders(user_token=context.user_token, status=status, limit=limit)
    except BackendError as error:
        return failure_from(error)
    return success(count=len(orders), orders=[_order_summary(order) for order in orders])


@tool("get_order_details", args_schema=OrderIdArgs)
async def get_order_details(order_id: int, config: RunnableConfig) -> dict[str, Any]:
    """Get one order's status, items, total, shipping address and shipment summary.

    Use for questions about what was ordered, how much it cost or the order's current state.
    """
    context = get_tool_context(config)
    try:
        order = await context.backend.get_order(order_id, user_token=context.user_token)
    except BackendError as error:
        return failure_from(error, not_found=ORDER_NOT_FOUND)

    shipment = order.get("shipment")
    return success(
        order={
            **_order_summary(order),
            "shipping_address": order.get("shippingAddress"),
            "shipment": (
                {
                    "carrier": shipment["carrier"],
                    "tracking_number": shipment["trackingNumber"],
                    "status": shipment["status"],
                    "estimated_delivery": shipment.get("estimatedDelivery"),
                }
                if shipment
                else None
            ),
        }
    )


@tool("check_cancellation", args_schema=OrderIdArgs)
async def check_cancellation(order_id: int, config: RunnableConfig) -> dict[str, Any]:
    """Check whether an order can still be cancelled, and why or why not.

    Always call this before offering to cancel. It does NOT cancel anything.
    Returns `eligible`, a customer-friendly `reason`, and the `refund_amount` if eligible.
    """
    context = get_tool_context(config)
    try:
        result = await context.backend.get_cancellation_eligibility(order_id, user_token=context.user_token)
    except BackendError as error:
        return failure_from(error, not_found=ORDER_NOT_FOUND)
    return success(
        order_id=result["orderId"],
        order_status=result["orderStatus"],
        eligible=result["eligible"],
        reason_code=result["code"],
        reason=result["reason"],
        refund_amount=result.get("refundAmount"),
        cancellable_until=result.get("cancellableUntil"),
    )


class CancelOrderArgs(OrderIdArgs):
    reason: str = Field(
        default="Cancelled at customer request",
        min_length=1,
        max_length=500,
        description="Why the customer is cancelling, in their words if they gave a reason.",
    )


@tool("cancel_order", args_schema=CancelOrderArgs)
async def cancel_order(
    order_id: int, config: RunnableConfig, reason: str = "Cancelled at customer request"
) -> dict[str, Any]:
    """Cancel an order and start its refund. This changes the customer's order and cannot be undone.

    Only run after the customer has explicitly approved cancelling this specific order.
    """
    context = get_tool_context(config)
    # Same conversation + same order = same key, so a retry (network blip, resumed
    # workflow, double click on "Approve") can never cancel or refund twice.
    scope = context.conversation_id or f"adhoc-{uuid4()}"
    try:
        result = await context.backend.cancel_order(
            order_id,
            user_token=context.user_token,
            reason=reason,
            idempotency_key=f"{scope}:{order_id}:cancel",
        )
    except BackendError as error:
        return failure_from(error, not_found=ORDER_NOT_FOUND)

    refund = result["refund"]
    return success(
        order_id=result["order"]["id"],
        status=result["order"]["status"],
        refund={"refund_id": refund["id"], "amount": refund["amount"], "status": refund["status"]},
    )
