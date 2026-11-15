# AI Customer Support Agent
## Complete Project Documentation & Implementation Blueprint

**Project Type:** Full-Stack AI Application  
**Difficulty:** Intermediate to Advanced  
**AI Framework:** LangChain + LangGraph  
**LLM Provider:** OpenAI (Strictly)  
**Frontend:** Next.js + TypeScript  
**Application Backend:** Node.js + TypeScript  
**AI Backend:** Python + FastAPI  
**ORM:** Drizzle ORM  
**Database:** PostgreSQL  
**Estimated Timeline:** 2–3 weeks

---

# 1. Project Overview

Build an intelligent AI-powered customer support platform that understands customer queries, retrieves company information, accesses customer data, executes permitted operations, and escalates complicated issues to human support representatives.

Unlike traditional chatbots that only generate text responses, this application will function as an AI agent capable of performing customer support operations through tools and APIs.

### Core Objectives

- Build a conversational AI support agent.
- Implement Retrieval-Augmented Generation (RAG).
- Integrate backend APIs as AI tools.
- Implement intelligent intent classification.
- Use LangGraph for workflow orchestration.
- Maintain conversation history and context.
- Implement human-in-the-loop approval.
- Build customer-facing chat and admin interfaces.
- Implement monitoring and evaluation.

# 2. Strict OpenAI Integration

All AI and embedding operations must use OpenAI.

No alternative LLM or embedding providers will be integrated.

### OpenAI Components

| Requirement | Technology |
|---|---|
| Chat and response generation | OpenAI GPT models |
| Intent classification | OpenAI GPT models |
| Embeddings | OpenAI text-embedding-3-small / large |
| Tool calling | OpenAI Function Calling |
| Structured outputs | OpenAI Structured Outputs |
| Agent reasoning | OpenAI GPT models through LangChain |
| RAG generation | OpenAI GPT models |

### Integration

Python:
- `langchain-openai`
- `ChatOpenAI`
- `OpenAIEmbeddings`

Use the official OpenAI API through LangChain integrations.

Keep the model name and API configuration centralized so models can be changed within the OpenAI ecosystem without rewriting application logic.

# 3. Functional Modules

## Module 1: Knowledge-Based Customer Support

- Upload PDF, DOCX, and TXT documents.
- Extract and process document content.
- Split documents into chunks.
- Generate OpenAI embeddings.
- Store vectors in PostgreSQL using pgvector.
- Retrieve relevant information.
- Generate answers with source citations.
- Handle queries with insufficient supporting information.

Technology: LangChain, OpenAI Embeddings, pgvector, PostgreSQL.

## Module 2: Tool-Based Customer Operations

The agent should interact with application APIs.

| Tool | Responsibility |
|---|---|
| search_knowledge_base | Retrieve company policies |
| get_order_details | Fetch order information |
| track_shipment | Check delivery status |
| check_cancellation | Verify cancellation eligibility |
| cancel_order | Cancel eligible orders |
| check_refund_status | Retrieve refund information |
| create_support_ticket | Create support tickets |
| escalate_to_human | Transfer to human support |

All tools should call validated backend APIs rather than directly accessing database records.

## Module 3: Conversation Management

- Maintain conversation history.
- Remember previous messages.
- Maintain customer context.
- Support multiple conversations.
- Detect frustrated customers.
- Create support tickets.
- Escalate complicated queries.
- Resume interrupted workflows.

Technology: LangGraph State, Checkpointing, PostgreSQL.

## Module 4: Admin Dashboard

- View customer conversations.
- View unresolved tickets.
- Monitor AI-generated responses.
- Review escalated conversations.
- Track ticket resolution statistics.
- Manage knowledge-base documents.
- View customer information.
- Monitor agent performance.

# 4. Updated Technology Stack

| Layer | Technology |
|---|---|
| Frontend | Next.js, React, TypeScript |
| Styling | Tailwind CSS, Shadcn UI |
| Application Backend | Node.js, TypeScript |
| API Framework | Express.js |
| AI Backend | Python, FastAPI |
| AI Framework | LangChain |
| Agent Orchestration | LangGraph |
| LLM Provider | OpenAI exclusively |
| Embeddings | OpenAI Embeddings |
| ORM | Drizzle ORM |
| Database | PostgreSQL |
| Vector Search | pgvector |
| Conversation Persistence | PostgreSQL + LangGraph Checkpointer |
| Caching | Redis |
| Deployment | Docker, AWS EC2 |

# 5. System Architecture

The application will use a two-service backend architecture.

### Service 1: Node.js Application Backend

Responsibilities:

- Authentication and authorization.
- Customer management.
- Product management.
- Order management.
- Refund and cancellation APIs.
- Support ticket management.
- Database operations using Drizzle ORM.
- Knowledge-base document metadata.
- API validation and business logic.

### Service 2: Python AI Agent Backend

Responsibilities:

- LangChain integration.
- OpenAI API integration.
- Intent classification.
- RAG retrieval.
- Tool definitions.
- LangGraph workflow execution.
- Conversation state management.
- Human-in-the-loop workflows.
- AI response generation.

### Service Communication

Next.js → Node.js API → Python AI Agent → Node.js Business APIs → PostgreSQL.

The Python agent invokes business operations through authenticated internal Node.js APIs.

The Node.js backend remains the owner of business data and database mutations.

The AI service should not have unrestricted database write access.

# 6. LangGraph Agent Workflow

### Intent Categories

- FAQ
- ORDER_TRACKING
- ORDER_CANCELLATION
- REFUND_STATUS
- PRODUCT_INFORMATION
- GENERAL_SUPPORT
- HUMAN_ESCALATION

### Suggested Graph Nodes

| Node | Responsibility |
|---|---|
| classify_intent | Identify customer intent |
| retrieve_knowledge | Retrieve relevant documents |
| order_lookup | Fetch order details |
| shipment_lookup | Retrieve shipment status |
| check_eligibility | Verify cancellation/refund eligibility |
| human_approval | Request explicit approval |
| execute_action | Perform validated operation |
| create_ticket | Create support ticket |
| escalate | Transfer to human support |
| generate_response | Generate final response |

### Workflow

START → Intent Classification

- FAQ → RAG Retrieval
- Order Tracking → Order Tool
- Cancellation → Eligibility Check → Human Approval → Cancellation Tool
- Refund → Refund Status Tool
- Complex Issue → Human Escalation

All successful paths eventually reach response generation and END.

### Important LangGraph Concepts

- StateGraph
- Nodes and edges
- Conditional routing
- State management
- Checkpointing
- Interrupts
- Resume execution
- Error handling
- Retry mechanisms

Start with one agent and multiple tools. Add specialized agents only when necessary.

# 7. Database Design

Use PostgreSQL with Drizzle ORM.

### Core Tables

**Users**
- id
- name
- email
- password_hash
- role
- created_at

**Products**
- id
- name
- description
- price
- stock

**Orders**
- id
- user_id
- status
- total_amount
- created_at

**OrderItems**
- id
- order_id
- product_id
- quantity

**Conversations**
- id
- user_id
- status
- created_at

**Messages**
- id
- conversation_id
- role
- content
- created_at

**SupportTickets**
- id
- user_id
- conversation_id
- issue
- priority
- status
- created_at

**RefundRequests**
- id
- order_id
- user_id
- amount
- reason
- status
- created_at

**KnowledgeDocuments**
- id
- filename
- document_type
- processing_status
- created_at

**KnowledgeChunks**
- id
- document_id
- content
- embedding
- metadata

Use Drizzle ORM for schema definitions, migrations, queries, and database operations.

Use PostgreSQL's pgvector extension for embedding storage and similarity search. Define the vector column through a supported Drizzle custom type or SQL migration where necessary.

# 8. API Design

## Node.js Application APIs

### Authentication
- POST /api/auth/register
- POST /api/auth/login
- GET /api/auth/me

### Products
- GET /api/products
- GET /api/products/:id

### Orders
- GET /api/orders
- GET /api/orders/:id
- GET /api/orders/:id/tracking
- GET /api/orders/:id/cancellation-eligibility
- POST /api/orders/:id/cancel

### Refunds
- GET /api/refunds/:id
- POST /api/refunds

### Support
- POST /api/tickets
- GET /api/tickets
- GET /api/tickets/:id
- PATCH /api/tickets/:id

### Conversations
- GET /api/conversations
- GET /api/conversations/:id/messages

### Knowledge Base
- POST /api/knowledge/upload
- GET /api/knowledge/documents
- DELETE /api/knowledge/documents/:id

## Python AI Service APIs

- POST /agent/chat
- POST /agent/resume
- GET /agent/conversations/:id
- GET /agent/health

The Node.js backend should authenticate users and forward verified identity and conversation context to the AI service.

# 9. Project Folder Structure

```text
ai-customer-support-agent/
│
├── frontend/
│   ├── app/
│   │   ├── login/
│   │   ├── dashboard/
│   │   ├── chat/
│   │   ├── orders/
│   │   ├── tickets/
│   │   └── admin/
│   ├── components/
│   ├── hooks/
│   ├── lib/
│   ├── services/
│   └── types/
│
├── backend/
│   ├── src/
│   │   ├── server.ts
│   │   ├── config/
│   │   ├── db/
│   │   │   ├── index.ts
│   │   │   ├── schema.ts
│   │   │   └── migrations/
│   │   ├── routes/
│   │   │   ├── auth.ts
│   │   │   ├── orders.ts
│   │   │   ├── products.ts
│   │   │   ├── tickets.ts
│   │   │   ├── chat.ts
│   │   │   └── knowledge.ts
│   │   ├── services/
│   │   ├── middleware/
│   │   ├── validators/
│   │   └── utils/
│   ├── drizzle.config.ts
│   ├── package.json
│   └── tsconfig.json
│
├── ai-service/
│   ├── app/
│   │   ├── main.py
│   │   ├── config.py
│   │   ├── agents/
│   │   │   ├── graph.py
│   │   │   ├── state.py
│   │   │   ├── nodes.py
│   │   │   ├── routing.py
│   │   │   └── prompts.py
│   │   ├── tools/
│   │   │   ├── order_tools.py
│   │   │   ├── refund_tools.py
│   │   │   ├── shipping_tools.py
│   │   │   ├── support_tools.py
│   │   │   └── knowledge_tools.py
│   │   ├── rag/
│   │   │   ├── ingestion.py
│   │   │   ├── embeddings.py
│   │   │   ├── retriever.py
│   │   │   └── vector_store.py
│   │   ├── services/
│   │   └── utils/
│   ├── tests/
│   └── requirements.txt
│
├── docker-compose.yml
├── .env.example
└── README.md
```

# 10. Development Phases

## Phase 1: Backend Foundation
Estimated: 2–3 days.

- Set up Next.js and Node.js.
- Configure PostgreSQL.
- Install and configure Drizzle ORM.
- Create database schemas and migrations.
- Implement authentication.
- Create customer and product APIs.
- Implement order-related APIs.
- Insert dummy e-commerce data.

Deliverable: Working application backend with simulated e-commerce data.

## Phase 2: LangChain and OpenAI Integration
Estimated: 2–3 days.

- Set up Python FastAPI.
- Install LangChain and langchain-openai.
- Configure OpenAI API credentials.
- Integrate an OpenAI chat model.
- Implement document ingestion.
- Generate OpenAI embeddings.
- Configure pgvector retrieval.
- Implement RAG.
- Create customer support tools.
- Connect Python tools to internal Node.js APIs.

Deliverable: AI service capable of answering questions and accessing business APIs.

## Phase 3: LangGraph Agent
Estimated: 3–4 days.

- Define agent state.
- Implement intent classification.
- Create graph nodes.
- Configure conditional routing.
- Connect tools and RAG.
- Implement conversation memory.
- Add checkpointing.
- Implement human approval.
- Add error handling and retries.

Deliverable: Stateful AI customer support agent.

## Phase 4: Frontend Development
Estimated: 3–4 days.

- Build customer chat interface.
- Implement streaming responses.
- Display conversation history.
- Build order management pages.
- Create support ticket interface.
- Build admin dashboard.
- Display agent execution status.

Deliverable: Complete full-stack customer support application.

## Phase 5: Production Readiness
Estimated: 3–4 days.

- Implement logging and observability.
- Track OpenAI token usage.
- Monitor response latency.
- Implement API rate limiting.
- Add authentication and security checks.
- Write unit and integration tests.
- Evaluate tool selection and answer accuracy.
- Dockerize the application.
- Deploy using AWS EC2.

Deliverable: Tested and deployed AI customer support platform.

# 11. Security and Reliability

- JWT-based authentication.
- Server-side authorization.
- Customer ownership verification.
- Strict tool argument validation.
- Explicit approval for consequential operations.
- Idempotency for cancellations and refunds.
- Prompt-injection protection.
- API rate limiting.
- Audit logs.
- Restricted internal service communication.
- No unrestricted database access for the AI service.
- No invented order, delivery, or refund information.

# 12. Testing and Evaluation

Test scenarios:

| Scenario | Expected Behaviour |
|---|---|
| Ask refund policy | Retrieve company documentation |
| Ask order status | Invoke order tool |
| Request another customer's order | Deny access |
| Request cancellation | Check eligibility |
| Approve cancellation | Execute validated operation |
| Reject cancellation | Do not execute |
| Ask unrelated question | Handle or redirect |
| Report complicated issue | Escalate to human |
| Provide invalid order ID | Return appropriate error |
| Ask ambiguous question | Request clarification |

### Evaluation Metrics

- Intent classification accuracy.
- Tool selection accuracy.
- Tool execution success rate.
- Retrieval precision and recall.
- Answer correctness.
- Hallucination rate.
- Average response latency.
- Human escalation rate.
- Customer issue resolution rate.

# 13. Future Enhancements

- Multiple specialized AI agents.
- Voice-based support.
- Multilingual conversations.
- Sentiment analysis.
- Proactive delivery notifications.
- Email and WhatsApp integration.
- Advanced hybrid RAG.
- Reranking.
- Human-agent collaboration.
- Real shipping API integration.
- Payment gateway integration.
- Advanced AI analytics.

# 14. Learning Resources

- LangChain Tools: https://docs.langchain.com/oss/python/langchain/tools
- LangChain Agents: https://docs.langchain.com/oss/python/langchain/agents
- LangGraph: https://docs.langchain.com/oss/python/langgraph/overview
- LangGraph Interrupts: https://docs.langchain.com/oss/python/langgraph/interrupts
- OpenAI API Documentation: https://platform.openai.com/docs
- Drizzle ORM: https://orm.drizzle.team/docs/overview
- Drizzle PostgreSQL: https://orm.drizzle.team/docs/get-started-postgresql
- FastAPI: https://fastapi.tiangolo.com/
- Next.js: https://nextjs.org/docs
- pgvector: https://github.com/pgvector/pgvector

# 15. Final Project Outcome

A full-stack AI customer support platform capable of:

1. Understanding customer queries.
2. Retrieving relevant company information.
3. Interacting with business APIs.
4. Tracking customer orders.
5. Handling cancellation and refund workflows.
6. Maintaining conversation context.
7. Requesting approval before consequential operations.
8. Escalating complicated issues to human representatives.
9. Monitoring AI performance and evaluating responses.

**Architecture Principle:**

- Next.js handles the user interface.
- Node.js handles application APIs and business logic.
- Drizzle ORM handles PostgreSQL interactions.
- Python handles AI orchestration.
- LangChain provides LLM and tool integrations.
- LangGraph manages stateful agent workflows.
- OpenAI exclusively powers all LLM and embedding functionality.

**Primary Learning Outcome:** Progress from building a basic RAG chatbot to engineering a stateful, tool-using, production-oriented AI agent using OpenAI, LangChain, LangGraph, and Drizzle ORM.