"""The single place where OpenAI models are created.

Model names, credentials, timeouts and retries all come from settings, so a model
can be swapped (within OpenAI) by changing an environment variable and nothing else.
No other module should construct ChatOpenAI or OpenAIEmbeddings directly.
"""

from typing import Literal

from langchain_openai import ChatOpenAI, OpenAIEmbeddings

from app.config import Settings, get_settings
from app.utils.errors import ConfigurationError

ModelPurpose = Literal["chat", "classifier"]

#: Passed explicitly: the OpenAI SDK otherwise reads OPENAI_BASE_URL from the process
#: environment, and an empty value there (as docker compose sets) breaks every request.
OPENAI_API_URL = "https://api.openai.com/v1"


def _api_key(settings: Settings):
    if settings.openai_api_key is None:
        raise ConfigurationError("OPENAI_API_KEY is not set on the AI service.")
    return settings.openai_api_key


def get_chat_model(
    purpose: ModelPurpose = "chat",
    *,
    settings: Settings | None = None,
    temperature: float | None = None,
    streaming: bool = False,
    max_retries: int | None = None,
    model: str | None = None,
) -> ChatOpenAI:
    """`chat` writes customer-facing replies; `classifier` does routing and extraction.

    Pass `max_retries=0` when something else (e.g. a LangGraph retry policy) already
    retries the call, so failures are not retried in two places.
    """
    settings = settings or get_settings()
    model = model or (
        settings.openai_classifier_model if purpose == "classifier" else settings.openai_chat_model
    )
    if temperature is None:
        temperature = 0.0 if purpose == "classifier" else 0.2

    return ChatOpenAI(
        model=model,
        api_key=_api_key(settings),
        base_url=settings.openai_base_url or OPENAI_API_URL,
        temperature=temperature,
        timeout=settings.openai_timeout_seconds,
        max_retries=settings.openai_max_retries if max_retries is None else max_retries,
        streaming=streaming,
        stream_usage=True,  # token counts are reported even when the reply is streamed
    )


def get_embeddings(settings: Settings | None = None) -> OpenAIEmbeddings:
    settings = settings or get_settings()
    return OpenAIEmbeddings(
        model=settings.openai_embedding_model,
        api_key=_api_key(settings),
        base_url=settings.openai_base_url or OPENAI_API_URL,
        dimensions=settings.embedding_dim,
        chunk_size=settings.embedding_batch_size,
        timeout=settings.openai_timeout_seconds,
        max_retries=settings.openai_max_retries,
    )
