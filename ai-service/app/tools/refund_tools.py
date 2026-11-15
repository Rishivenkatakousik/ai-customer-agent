from typing import Any

from langchain_core.runnables import RunnableConfig
from langchain_core.tools import tool
from pydantic import Field

from app.services.backend_client import BackendError
from app.tools.context import get_tool_context
from app.tools.results import failure_from, success
from app.tools.schemas import INT4_MAX, StrictArgs


def _refund_view(refund: dict[str, Any]) -> dict[str, Any]:
    return {
        "refund_id": refund["id"],
        "order_id": refund["orderId"],
        "amount": refund["amount"],
        "status": refund["status"],
        "reason": refund["reason"],
        "requested_at": refund["createdAt"],
        "last_updated_at": refund["updatedAt"],
    }


class RefundStatusArgs(StrictArgs):
    order_id: int | None = Field(
        default=None, gt=0, le=INT4_MAX, description="Order number to look up refunds for."
    )
    refund_id: int | None = Field(
        default=None, gt=0, le=INT4_MAX, description="Refund request number, if the customer has one."
    )


@tool("check_refund_status", args_schema=RefundStatusArgs)
async def check_refund_status(
    config: RunnableConfig, order_id: int | None = None, refund_id: int | None = None
) -> dict[str, Any]:
    """Look up the customer's refund requests and their status.

    Pass `refund_id` or `order_id` to narrow it down, or neither to list all of the
    customer's refunds. Statuses: pending (awaiting review), approved (will be paid),
    rejected, processed (money sent). Report only what is returned; never estimate dates.
    """
    context = get_tool_context(config)
    try:
        if refund_id is not None:
            refunds = [await context.backend.get_refund(refund_id, user_token=context.user_token)]
        else:
            refunds = await context.backend.list_refunds(user_token=context.user_token, order_id=order_id)
    except BackendError as error:
        return failure_from(
            error, not_found="No refund with that number was found on this customer's account."
        )

    if not refunds:
        scope = f" for order #{order_id}" if order_id else ""
        return success(
            found=False, refunds=[], message=f"There are no refund requests{scope} on this account."
        )
    return success(found=True, refunds=[_refund_view(refund) for refund in refunds])
