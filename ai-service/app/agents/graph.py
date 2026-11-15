"""Assembles the support workflow.

    START -> classify_intent
      FAQ                  -> retrieve_knowledge ---------------------------------> generate_response
      ORDER_TRACKING       -> order_lookup -> shipment_lookup --------------------> generate_response
      ORDER_CANCELLATION   -> order_lookup -> check_eligibility
                                 eligible -> human_approval (pauses for the customer)
                                               approved -> execute_action --------> generate_response
                                               declined --------------------------> generate_response
                                 not eligible ------------------------------------> generate_response
      REFUND_STATUS        -> refund_lookup --------------------------------------> generate_response
      PRODUCT_INFORMATION,
      GENERAL_SUPPORT      -> support_agent <-> support_tools (bounded loop) -----> generate_response
      HUMAN_ESCALATION,
      repeated frustration -> escalate -------------------------------------------> generate_response
    generate_response -> END

Every path ends in generate_response. `execute_action` (the only step that changes
an order) has exactly one way in: through human_approval with an explicit yes.
"""

from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.graph import END, START, StateGraph
from langgraph.graph.state import CompiledStateGraph
from langgraph.types import RetryPolicy

from app.agents import routing as r
from app.agents.models import AgentModels
from app.agents.nodes import TRANSIENT_ERRORS, AgentNodes, recover_to_reply, recover_with_fallback
from app.agents.state import AgentState
from app.config import Settings


def build_graph(
    models: AgentModels,
    settings: Settings,
    checkpointer: BaseCheckpointSaver | None = None,
) -> CompiledStateGraph:
    nodes = AgentNodes(models, settings)
    graph = StateGraph(AgentState)

    # Model calls are retried on transient OpenAI errors. If a node still fails, its
    # error handler takes over, so a turn always ends with a reply to the customer.
    llm_retry = RetryPolicy(
        max_attempts=settings.agent_llm_max_attempts,
        initial_interval=0.5,
        backoff_factor=2.0,
        max_interval=8.0,
        retry_on=TRANSIENT_ERRORS,
    )

    graph.add_node(r.CLASSIFY, nodes.classify_intent, retry_policy=llm_retry, error_handler=recover_to_reply)
    graph.add_node(
        r.SUPPORT_AGENT, nodes.support_agent, retry_policy=llm_retry, error_handler=recover_to_reply
    )
    graph.add_node(
        r.RESPOND, nodes.generate_response, retry_policy=llm_retry, error_handler=recover_with_fallback
    )

    # Lookups and actions go through tools, which already retry safely and report
    # failures as data. The handler only catches the unexpected.
    for name, node in (
        (r.RETRIEVE, nodes.retrieve_knowledge),
        (r.ORDER_LOOKUP, nodes.order_lookup),
        (r.SHIPMENT_LOOKUP, nodes.shipment_lookup),
        (r.REFUND_LOOKUP, nodes.refund_lookup),
        (r.CHECK_ELIGIBILITY, nodes.check_eligibility),
        (r.EXECUTE_ACTION, nodes.execute_action),
        (r.SUPPORT_TOOLS, nodes.support_tools),
        (r.ESCALATE, nodes.escalate),
    ):
        graph.add_node(name, node, error_handler=recover_to_reply)

    # No error handler here: this node pauses the run on purpose.
    graph.add_node(r.HUMAN_APPROVAL, nodes.human_approval)

    graph.add_edge(START, r.CLASSIFY)
    graph.add_conditional_edges(
        r.CLASSIFY,
        r.after_classification,
        [r.RETRIEVE, r.ORDER_LOOKUP, r.REFUND_LOOKUP, r.SUPPORT_AGENT, r.ESCALATE, r.RESPOND],
    )
    graph.add_conditional_edges(
        r.ORDER_LOOKUP, r.after_order_lookup, [r.SHIPMENT_LOOKUP, r.CHECK_ELIGIBILITY, r.RESPOND]
    )
    graph.add_conditional_edges(r.CHECK_ELIGIBILITY, r.after_eligibility, [r.HUMAN_APPROVAL, r.RESPOND])
    graph.add_conditional_edges(r.HUMAN_APPROVAL, r.after_approval, [r.EXECUTE_ACTION, r.RESPOND])
    graph.add_conditional_edges(
        r.SUPPORT_AGENT, r.after_support_agent(settings.agent_max_planner_steps), [r.SUPPORT_TOOLS, r.RESPOND]
    )
    graph.add_edge(r.SUPPORT_TOOLS, r.SUPPORT_AGENT)
    for name in (r.RETRIEVE, r.SHIPMENT_LOOKUP, r.REFUND_LOOKUP, r.EXECUTE_ACTION, r.ESCALATE):
        graph.add_edge(name, r.RESPOND)
    graph.add_edge(r.RESPOND, END)

    return graph.compile(checkpointer=checkpointer)
