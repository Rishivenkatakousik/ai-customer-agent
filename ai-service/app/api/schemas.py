from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class ApiModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class IngestRequest(ApiModel):
    document_id: UUID


class IngestAccepted(BaseModel):
    document_id: UUID
    status: str = "accepted"


class SearchRequest(ApiModel):
    query: str = Field(min_length=1, max_length=1000)
    k: int | None = Field(default=None, ge=1, le=20)


class SearchHit(BaseModel):
    document_id: str
    filename: str
    page: int | None
    chunk_index: int | None
    score: float
    content: str


class SearchResponse(BaseModel):
    query: str
    min_score: float
    results: list[SearchHit]


class AskRequest(ApiModel):
    question: str = Field(min_length=1, max_length=1000)


class Citation(BaseModel):
    index: int
    document_id: str
    filename: str
    page: int | None
    chunk_index: int | None


class AskResponse(BaseModel):
    answer: str
    grounded: bool
    sources: list[Citation]


class ChatRequest(ApiModel):
    conversation_id: UUID
    message: str = Field(min_length=1, max_length=4000)


class ResumeRequest(ApiModel):
    conversation_id: UUID
    approved: bool


class ConversationState(BaseModel):
    conversation_id: str
    exists: bool
    message_count: int
    last_intent: str | None
    pending_approval: dict | None


class HealthResponse(BaseModel):
    status: str
    database: str
    openai_configured: bool
    embedding_dim_matches: bool | None
