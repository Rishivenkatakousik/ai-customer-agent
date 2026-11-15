"""Error responses use the same envelope as the Node backend:
`{"error": {"code", "message", "details?"}, "requestId"}`."""

import openai
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.agents.runner import ConversationBusyError, NoPendingApprovalError
from app.utils.errors import ConfigurationError
from app.utils.logging import get_logger
from app.utils.request_context import get_request_id

log = get_logger(__name__)


def _envelope(status: int, code: str, message: str, details: object = None) -> JSONResponse:
    error: dict[str, object] = {"code": code, "message": message}
    if details is not None:
        error["details"] = details
    return JSONResponse(status_code=status, content={"error": error, "requestId": get_request_id()})


def register_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(StarletteHTTPException)
    async def http_error(_request: Request, exc: StarletteHTTPException) -> JSONResponse:
        if isinstance(exc.detail, dict) and "code" in exc.detail:
            return _envelope(exc.status_code, str(exc.detail["code"]), str(exc.detail.get("message", "")))
        code = "NOT_FOUND" if exc.status_code == 404 else "HTTP_ERROR"
        return _envelope(exc.status_code, code, str(exc.detail))

    @app.exception_handler(RequestValidationError)
    async def validation_error(_request: Request, exc: RequestValidationError) -> JSONResponse:
        details = [
            {"path": ".".join(str(part) for part in error["loc"] if part != "body"), "message": error["msg"]}
            for error in exc.errors()
        ]
        return _envelope(400, "VALIDATION_ERROR", "Request validation failed", details)

    @app.exception_handler(ConfigurationError)
    async def not_configured(_request: Request, exc: ConfigurationError) -> JSONResponse:
        return _envelope(503, "NOT_CONFIGURED", str(exc))

    @app.exception_handler(ConversationBusyError)
    async def busy(_request: Request, _exc: ConversationBusyError) -> JSONResponse:
        return _envelope(
            409, "CONVERSATION_BUSY", "A reply is already being generated for this conversation."
        )

    @app.exception_handler(NoPendingApprovalError)
    async def nothing_pending(_request: Request, _exc: NoPendingApprovalError) -> JSONResponse:
        return _envelope(
            409, "NO_PENDING_APPROVAL", "There is nothing waiting for approval in this conversation."
        )

    @app.exception_handler(openai.APIError)
    async def openai_error(_request: Request, exc: openai.APIError) -> JSONResponse:
        log.warning("openai_request_failed", error=type(exc).__name__)
        return _envelope(502, "LLM_PROVIDER_ERROR", "The request to OpenAI failed. Please try again.")

    @app.exception_handler(Exception)
    async def unexpected(_request: Request, exc: Exception) -> JSONResponse:
        log.error("unhandled_error", exc_info=exc)
        return _envelope(500, "INTERNAL_ERROR", "Something went wrong on our side. Please try again.")
