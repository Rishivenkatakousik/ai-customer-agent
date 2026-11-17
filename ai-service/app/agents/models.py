"""The three model roles the agent uses, and how they are built from OpenAI models."""

from dataclasses import dataclass

from langchain_core.runnables import Runnable

from app import llm
from app.agents.state import IntentResult
from app.config import Settings
from app.tools import READ_ONLY_TOOLS, create_support_ticket

#: What the general-support agent may call on its own: lookups, plus opening a ticket.
#: cancel_order and escalate_to_human are deliberately absent. The workflow itself
#: runs those, the first only after the customer's explicit approval.
SUPPORT_AGENT_TOOLS = [*READ_ONLY_TOOLS, create_support_ticket]


@dataclass(frozen=True, slots=True)
class AgentModels:
    """Injected into the graph so tests can swap in scripted stand-ins."""

    #: messages -> IntentResult
    classifier: Runnable
    #: messages -> AIMessage, with SUPPORT_AGENT_TOOLS bound
    planner: Runnable
    #: messages -> AIMessage (the customer-facing reply, streamed)
    responder: Runnable


def build_openai_models(settings: Settings) -> AgentModels:
    # max_retries=0: the graph's retry policy retries failed nodes, so the client must not also retry.
    classifier = llm.get_chat_model("classifier", settings=settings, max_retries=0)
    planner = llm.get_chat_model("chat", settings=settings, temperature=0, max_retries=0)
    # streaming=True is what makes the reply reach the customer token by token: without it
    # the OpenAI client waits for the whole completion, even inside a streaming graph run.
    responder = llm.get_chat_model("chat", settings=settings, max_retries=0, streaming=True)
    return AgentModels(
        classifier=classifier.with_structured_output(IntentResult, method="json_schema", strict=True),
        planner=planner.bind_tools(SUPPORT_AGENT_TOOLS),
        responder=responder,
    )
