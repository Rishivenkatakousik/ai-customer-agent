"""Optional LangSmith tracing of agent runs."""

import os

from app.config import Settings
from app.utils.logging import get_logger

log = get_logger(__name__)


def configure_tracing(settings: Settings) -> bool:
    """Turns LangSmith tracing on or off for this process. Returns whether it is on.

    LangChain reads these from the process environment, while our settings come from
    .env files, so they are copied across here. Tracing is switched off explicitly
    when not requested, so a stray variable in the shell cannot enable it by accident.
    """
    enabled = settings.langsmith_tracing and settings.langsmith_api_key is not None
    if settings.langsmith_tracing and not enabled:
        log.warning("langsmith_tracing_requested_without_api_key")

    os.environ["LANGSMITH_TRACING"] = "true" if enabled else "false"
    if enabled:
        os.environ["LANGSMITH_API_KEY"] = settings.langsmith_api_key.get_secret_value()  # type: ignore[union-attr]
        os.environ["LANGSMITH_PROJECT"] = settings.langsmith_project
        log.info("langsmith_tracing_enabled", project=settings.langsmith_project)
    return enabled
