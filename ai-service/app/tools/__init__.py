"""The agent's tools, grouped by how much trust they need.

READ_ONLY_TOOLS  look things up; safe to give to a free-form tool-calling model.
SUPPORT_TOOLS    create tickets / hand over to a human; low risk, still reversible by staff.
CONSEQUENTIAL_TOOLS  change the customer's orders or money. These are never bound to
                 a free-form model: the workflow runs them only after explicit approval.
"""

from langchain_core.tools import BaseTool

from app.tools.knowledge_tools import search_knowledge_base
from app.tools.order_tools import cancel_order, check_cancellation, get_order_details, list_my_orders
from app.tools.product_tools import search_products
from app.tools.refund_tools import check_refund_status
from app.tools.shipping_tools import track_shipment
from app.tools.support_tools import create_support_ticket, escalate_to_human

READ_ONLY_TOOLS: list[BaseTool] = [
    search_knowledge_base,
    list_my_orders,
    get_order_details,
    track_shipment,
    check_cancellation,
    check_refund_status,
    search_products,
]
SUPPORT_TOOLS: list[BaseTool] = [create_support_ticket, escalate_to_human]
CONSEQUENTIAL_TOOLS: list[BaseTool] = [cancel_order]
ALL_TOOLS: list[BaseTool] = [*READ_ONLY_TOOLS, *SUPPORT_TOOLS, *CONSEQUENTIAL_TOOLS]

__all__ = [
    "ALL_TOOLS",
    "CONSEQUENTIAL_TOOLS",
    "READ_ONLY_TOOLS",
    "SUPPORT_TOOLS",
    "cancel_order",
    "check_cancellation",
    "check_refund_status",
    "create_support_ticket",
    "escalate_to_human",
    "get_order_details",
    "list_my_orders",
    "search_knowledge_base",
    "search_products",
    "track_shipment",
]
