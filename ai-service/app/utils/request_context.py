"""The current request id, readable from anywhere (logging, outgoing backend calls)."""

import re
from contextvars import ContextVar
from uuid import uuid4

_request_id: ContextVar[str | None] = ContextVar("request_id", default=None)
_VALID = re.compile(r"^[\w-]{8,64}$")


def new_request_id(incoming: str | None = None) -> str:
    """Reuses a well-formed incoming id so one id follows a request across services."""
    return incoming if incoming and _VALID.match(incoming) else str(uuid4())


def set_request_id(request_id: str) -> None:
    _request_id.set(request_id)


def get_request_id() -> str | None:
    return _request_id.get()
