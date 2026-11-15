"""HTTP client for the Node backend's /internal/v1 API.

This is the only way the AI service reads or changes business data. Every call
carries the shared service token; calls made for a customer also carry the
short-lived delegated token the backend issued for that chat turn, and the
backend (not this service, and not the model) decides what that customer may see.
"""

from typing import Any

import httpx
from tenacity import AsyncRetrying, retry_if_exception, stop_after_attempt, wait_exponential_jitter

from app.utils.logging import get_logger
from app.utils.request_context import get_request_id

log = get_logger(__name__)

_RETRYABLE_STATUS = {502, 503, 504}


class BackendError(Exception):
    """The backend answered with an error. `code` and `message` come from its error envelope."""

    def __init__(self, status: int, code: str, message: str, details: Any = None) -> None:
        super().__init__(f"{status} {code}: {message}")
        self.status = status
        self.code = code
        self.message = message
        self.details = details


class BackendNotFoundError(BackendError):
    """Missing, or it belongs to another customer. The backend deliberately does not say which."""


class BackendConflictError(BackendError):
    """The request is valid but the resource's current state does not allow it."""


class BackendValidationError(BackendError):
    pass


class BackendAuthError(BackendError):
    """Service token or delegated token rejected (misconfiguration or an expired token)."""


class BackendUnavailableError(BackendError):
    """Network failure, timeout or 5xx, after retries."""

    def __init__(self, message: str = "The backend is unavailable.", status: int = 503) -> None:
        super().__init__(status, "BACKEND_UNAVAILABLE", message)


_ERROR_TYPES: dict[int, type[BackendError]] = {
    400: BackendValidationError,
    401: BackendAuthError,
    403: BackendAuthError,
    404: BackendNotFoundError,
    409: BackendConflictError,
    422: BackendValidationError,
}


def _is_transient(exc: BaseException) -> bool:
    return isinstance(exc, httpx.TransportError | BackendUnavailableError)


class BackendClient:
    def __init__(
        self,
        *,
        base_url: str,
        service_token: str,
        timeout: float = 10.0,
        max_attempts: int = 3,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._max_attempts = max_attempts
        self._client = httpx.AsyncClient(
            base_url=f"{base_url.rstrip('/')}/internal/v1",
            headers={"X-Service-Token": service_token, "Accept": "application/json"},
            timeout=timeout,
            transport=transport,
        )

    async def aclose(self) -> None:
        await self._client.aclose()

    # ---- Core request ------------------------------------------------------------

    async def _request(
        self,
        method: str,
        path: str,
        *,
        user_token: str | None = None,
        params: dict[str, Any] | None = None,
        json: dict[str, Any] | None = None,
        idempotency_key: str | None = None,
    ) -> dict[str, Any]:
        headers: dict[str, str] = {}
        if user_token:
            headers["Authorization"] = f"Bearer {user_token}"
        if idempotency_key:
            headers["Idempotency-Key"] = idempotency_key
        if request_id := get_request_id():
            headers["X-Request-ID"] = request_id

        # Reads can always be repeated. A write is only repeated when it carries an
        # idempotency key, because then the backend guarantees it happens at most once.
        retry_safe = method == "GET" or idempotency_key is not None
        clean_params = {key: value for key, value in (params or {}).items() if value is not None}

        async def send() -> dict[str, Any]:
            response = await self._client.request(
                method, path, params=clean_params or None, json=json, headers=headers
            )
            return self._parse(response)

        try:
            if not retry_safe:
                return await send()
            async for attempt in AsyncRetrying(
                stop=stop_after_attempt(self._max_attempts),
                wait=wait_exponential_jitter(multiplier=0.2, max=2.0),
                retry=retry_if_exception(_is_transient),
                reraise=True,
            ):
                with attempt:
                    return await send()
        except httpx.TransportError as exc:
            log.warning("backend_unreachable", method=method, path=path, error=type(exc).__name__)
            raise BackendUnavailableError() from exc
        raise BackendUnavailableError()  # pragma: no cover - the retry loop always returns or raises

    @staticmethod
    def _parse(response: httpx.Response) -> dict[str, Any]:
        if response.status_code in _RETRYABLE_STATUS or response.status_code >= 500:
            raise BackendUnavailableError(status=response.status_code)

        try:
            body = response.json()
        except ValueError:
            body = {}

        if response.is_success:
            return body if isinstance(body, dict) else {"data": body}

        error = body.get("error", {}) if isinstance(body, dict) else {}
        error_type = _ERROR_TYPES.get(response.status_code, BackendError)
        raise error_type(
            response.status_code,
            str(error.get("code", "BACKEND_ERROR")),
            str(error.get("message", "The backend rejected the request.")),
            error.get("details"),
        )

    # ---- Orders --------------------------------------------------------------------

    async def list_orders(
        self, *, user_token: str, status: str | None = None, limit: int = 10
    ) -> list[dict[str, Any]]:
        body = await self._request(
            "GET", "/orders", user_token=user_token, params={"status": status, "limit": limit}
        )
        return body["data"]

    async def get_order(self, order_id: int, *, user_token: str) -> dict[str, Any]:
        return (await self._request("GET", f"/orders/{order_id}", user_token=user_token))["data"]

    async def get_tracking(self, order_id: int, *, user_token: str) -> dict[str, Any]:
        return (await self._request("GET", f"/orders/{order_id}/tracking", user_token=user_token))["data"]

    async def get_cancellation_eligibility(self, order_id: int, *, user_token: str) -> dict[str, Any]:
        path = f"/orders/{order_id}/cancellation-eligibility"
        return (await self._request("GET", path, user_token=user_token))["data"]

    async def cancel_order(
        self, order_id: int, *, user_token: str, reason: str, idempotency_key: str
    ) -> dict[str, Any]:
        body = await self._request(
            "POST",
            f"/orders/{order_id}/cancel",
            user_token=user_token,
            json={"reason": reason},
            idempotency_key=idempotency_key,
        )
        return body["data"]

    # ---- Refunds -------------------------------------------------------------------

    async def list_refunds(self, *, user_token: str, order_id: int | None = None) -> list[dict[str, Any]]:
        body = await self._request("GET", "/refunds", user_token=user_token, params={"orderId": order_id})
        return body["data"]

    async def get_refund(self, refund_id: int, *, user_token: str) -> dict[str, Any]:
        return (await self._request("GET", f"/refunds/{refund_id}", user_token=user_token))["data"]

    # ---- Support -------------------------------------------------------------------

    async def create_ticket(self, *, user_token: str, issue: str, priority: str = "medium") -> dict[str, Any]:
        body = await self._request(
            "POST", "/tickets", user_token=user_token, json={"issue": issue, "priority": priority}
        )
        return body["data"]

    async def escalate_conversation(
        self, conversation_id: str, *, user_token: str, reason: str
    ) -> dict[str, Any]:
        body = await self._request(
            "POST",
            f"/conversations/{conversation_id}/escalate",
            user_token=user_token,
            json={"reason": reason},
        )
        return body["data"]

    # ---- Products ------------------------------------------------------------------

    async def search_products(
        self, *, user_token: str, search: str | None = None, limit: int = 5
    ) -> list[dict[str, Any]]:
        body = await self._request(
            "GET", "/products", user_token=user_token, params={"search": search, "limit": limit}
        )
        return body["data"]

    # ---- Knowledge documents (service-level: no customer involved) -------------------

    async def get_document(self, document_id: str) -> dict[str, Any]:
        return (await self._request("GET", f"/knowledge/documents/{document_id}"))["data"]

    async def update_document_status(
        self,
        document_id: str,
        *,
        status: str,
        chunk_count: int | None = None,
        error: str | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {"status": status}
        if chunk_count is not None:
            payload["chunkCount"] = chunk_count
        if error is not None:
            payload["error"] = error[:2000]
        body = await self._request("PATCH", f"/knowledge/documents/{document_id}/status", json=payload)
        return body["data"]
