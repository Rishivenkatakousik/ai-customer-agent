from typing import Any

from langchain_core.runnables import RunnableConfig
from langchain_core.tools import tool
from pydantic import Field

from app.services.backend_client import BackendError
from app.tools.context import get_tool_context
from app.tools.results import failure_from, success
from app.tools.schemas import StrictArgs


class SearchProductsArgs(StrictArgs):
    query: str = Field(
        min_length=2,
        max_length=100,
        description="Product name or keyword, e.g. 'AeroBuds' or 'monitor'. Keep it short.",
    )
    limit: int = Field(default=5, ge=1, le=10)


@tool("search_products", args_schema=SearchProductsArgs)
async def search_products(query: str, config: RunnableConfig, limit: int = 5) -> dict[str, Any]:
    """Search the product catalogue by name or keyword for price, description and availability.

    Use for questions about a product's features, price or whether it is in stock.
    """
    context = get_tool_context(config)
    try:
        products = await context.backend.search_products(
            user_token=context.user_token, search=query, limit=limit
        )
    except BackendError as error:
        return failure_from(error)

    if not products:
        return success(found=False, products=[], message=f"No products matched '{query}'.")
    return success(
        found=True,
        products=[
            {
                "product_id": product["id"],
                "name": product["name"],
                "category": product["category"],
                "price": product["price"],
                "description": product["description"],
                "in_stock": product["stock"] > 0,
            }
            for product in products
        ],
    )
