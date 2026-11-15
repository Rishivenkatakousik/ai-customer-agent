from typing import Any

from langchain_core.runnables import RunnableConfig
from langchain_core.tools import tool

from app.services.backend_client import BackendError
from app.tools.context import get_tool_context
from app.tools.order_tools import ORDER_NOT_FOUND
from app.tools.results import failure_from, success
from app.tools.schemas import OrderIdArgs

_RECENT_EVENTS = 4


@tool("track_shipment", args_schema=OrderIdArgs)
async def track_shipment(order_id: int, config: RunnableConfig) -> dict[str, Any]:
    """Get the delivery status of an order: where it is, the carrier, tracking number and expected date.

    Use for "where is my order?" and "when will it arrive?". `summary` is a ready-made
    one-sentence answer; `shipment` is null if the order has not been handed to a carrier yet.
    """
    context = get_tool_context(config)
    try:
        tracking = await context.backend.get_tracking(order_id, user_token=context.user_token)
    except BackendError as error:
        return failure_from(error, not_found=ORDER_NOT_FOUND)

    shipment = tracking.get("shipment")
    return success(
        order_id=tracking["orderId"],
        order_status=tracking["orderStatus"],
        summary=tracking["summary"],
        shipment=(
            {
                "carrier": shipment["carrier"],
                "tracking_number": shipment["trackingNumber"],
                "status": shipment["status"],
                "estimated_delivery": shipment.get("estimatedDelivery"),
                "shipped_at": shipment.get("shippedAt"),
                "delivered_at": shipment.get("deliveredAt"),
                "recent_events": [
                    {
                        "time": event["timestamp"],
                        "description": event["description"],
                        "location": event.get("location"),
                    }
                    for event in shipment.get("events", [])[-_RECENT_EVENTS:]
                ],
            }
            if shipment
            else None
        ),
    )
