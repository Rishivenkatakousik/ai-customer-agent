"""What a tool knows about the request it is running in.

The context travels in LangChain's RunnableConfig, never in the tool's arguments.
The model fills in arguments, so anything placed there is something a prompt
injection could change. The customer's identity is therefore not an argument: it
is the delegated token the backend issued, and the backend enforces what it allows.
"""

from dataclasses import dataclass

from langchain_core.retrievers import BaseRetriever
from langchain_core.runnables import RunnableConfig

from app.services.backend_client import BackendClient

TOOL_CONTEXT_KEY = "tool_context"


@dataclass(frozen=True, slots=True)
class ToolContext:
    backend: BackendClient
    retriever: BaseRetriever
    #: Short-lived token from the backend identifying the customer for this chat turn.
    user_token: str
    conversation_id: str | None = None


def tool_config(context: ToolContext, **configurable) -> RunnableConfig:
    """The config to pass when invoking tools (or a graph that invokes them)."""
    return {"configurable": {TOOL_CONTEXT_KEY: context, **configurable}}


def get_tool_context(config: RunnableConfig | None) -> ToolContext:
    context = (config or {}).get("configurable", {}).get(TOOL_CONTEXT_KEY)
    if not isinstance(context, ToolContext):
        raise RuntimeError("Tool was invoked without a ToolContext; build the config with tool_config().")
    return context
