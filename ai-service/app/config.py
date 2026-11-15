"""Service settings. Everything configurable is read here, once, from the environment."""

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

SERVICE_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = SERVICE_ROOT.parent


class Settings(BaseSettings):
    # ai-service/.env wins over the repo-root .env; real environment variables win over both.
    model_config = SettingsConfigDict(
        env_file=(REPO_ROOT / ".env", SERVICE_ROOT / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_env: Literal["development", "test", "production"] = "development"
    log_level: str = "INFO"
    ai_service_port: int = 8000

    # --- Postgres (restricted `ai_service` role: knowledge_chunks + the langgraph schema only)
    ai_database_url: str
    db_pool_max_size: int = Field(default=5, ge=1, le=50)

    # --- Node backend (owner of all business data)
    backend_url: str = "http://localhost:4000"
    service_token: SecretStr = Field(min_length=32)
    backend_timeout_seconds: float = Field(default=10.0, gt=0)

    # --- OpenAI: the only LLM and embedding provider
    openai_api_key: SecretStr | None = None
    openai_chat_model: str = "gpt-4.1-mini"
    openai_classifier_model: str = "gpt-4.1-mini"
    openai_embedding_model: str = "text-embedding-3-small"
    # Must match the vector(N) column on knowledge_chunks (backend/src/db/schema.ts).
    embedding_dim: int = Field(default=1536, gt=0)
    openai_timeout_seconds: float = Field(default=30.0, gt=0)
    openai_max_retries: int = Field(default=2, ge=0)

    # --- Knowledge base / RAG
    upload_dir: Path = Path("./uploads")
    rag_chunk_size: int = Field(default=800, ge=100, le=8000)
    rag_chunk_overlap: int = Field(default=120, ge=0)
    rag_top_k: int = Field(default=4, ge=1, le=20)
    # Chunks scoring below this cosine similarity are treated as "not relevant".
    rag_min_score: float = Field(default=0.3, ge=0, le=1)
    embedding_batch_size: int = Field(default=64, ge=1, le=2048)
    max_concurrent_ingestions: int = Field(default=2, ge=1, le=16)

    # --- Agent
    company_name: str = "Brightcart"
    # How much recent conversation the models see (older turns stay stored but are not sent).
    agent_history_max_tokens: int = Field(default=3000, ge=500, le=50_000)
    # Below this classifier confidence the agent asks a clarifying question instead of acting.
    agent_min_confidence: float = Field(default=0.5, ge=0, le=1)
    # Tool-calling rounds allowed for general questions before the agent must answer.
    agent_max_planner_steps: int = Field(default=3, ge=1, le=10)
    # Attempts per model call (transient OpenAI errors only), then a fallback reply is used.
    agent_llm_max_attempts: int = Field(default=3, ge=1, le=6)
    agent_recursion_limit: int = Field(default=30, ge=10, le=100)

    @field_validator("openai_api_key", mode="before")
    @classmethod
    def _blank_key_is_missing(cls, value: object) -> object:
        return None if isinstance(value, str) and not value.strip() else value

    @field_validator("upload_dir", mode="after")
    @classmethod
    def _resolve_upload_dir(cls, value: Path) -> Path:
        # A relative UPLOAD_DIR is resolved from the repo root, exactly as the backend
        # does, so both services use the same folder wherever each one is started.
        return (value if value.is_absolute() else REPO_ROOT / value).resolve()

    @property
    def is_production(self) -> bool:
        return self.app_env == "production"

    @property
    def openai_configured(self) -> bool:
        return self.openai_api_key is not None


@lru_cache
def get_settings() -> Settings:
    return Settings()  # type: ignore[call-arg]  # values come from the environment
