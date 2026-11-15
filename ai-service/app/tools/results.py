"""Tool results are plain dicts: `{"ok": True, ...}` or `{"ok": False, "error": {...}}`.

Tools do not raise for expected failures (unknown order, order already shipped,
backend down). They return a structured error, so the agent can explain what
happened instead of the turn crashing or the model inventing an outcome.
"""

from typing import Any

from app.services.backend_client import (
    BackendAuthError,
    BackendConflictError,
    BackendError,
    BackendNotFoundError,
    BackendUnavailableError,
    BackendValidationError,
)


def success(**data: Any) -> dict[str, Any]:
    return {"ok": True, **data}


def failure(code: str, message: str, *, retryable: bool = False, **extra: Any) -> dict[str, Any]:
    return {"ok": False, "error": {"code": code, "message": message, "retryable": retryable, **extra}}


def failure_from(error: BackendError, *, not_found: str = "That record was not found.") -> dict[str, Any]:
    """Maps a backend error to a result the agent can relay without leaking internals."""
    if isinstance(error, BackendNotFoundError):
        return failure("NOT_FOUND", not_found)
    if isinstance(error, BackendConflictError):
        # Conflict messages are written by the backend for customers ("This order has already shipped...").
        reason = error.details.get("code") if isinstance(error.details, dict) else None
        return failure(error.code, error.message, **({"reason_code": reason} if reason else {}))
    if isinstance(error, BackendValidationError):
        return failure("INVALID_INPUT", "The request was not valid. Check the details and try again.")
    if isinstance(error, BackendAuthError):
        return failure(
            "SESSION_EXPIRED",
            "The secure session for this request is no longer valid. "
            "Ask the customer to send their message again.",
        )
    if isinstance(error, BackendUnavailableError):
        return failure(
            "SERVICE_UNAVAILABLE",
            "Our order system is temporarily unavailable. Please try again in a moment.",
            retryable=True,
        )
    return failure("BACKEND_ERROR", "The request could not be completed.")
