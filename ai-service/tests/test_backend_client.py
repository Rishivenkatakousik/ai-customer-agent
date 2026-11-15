import httpx
import pytest

from app.services.backend_client import (
    BackendAuthError,
    BackendConflictError,
    BackendNotFoundError,
    BackendUnavailableError,
    BackendValidationError,
)
from app.utils.request_context import set_request_id
from tests.conftest import SERVICE_TOKEN


def error(status: int, code: str, message: str, details=None) -> httpx.Response:
    body = {"error": {"code": code, "message": message, **({"details": details} if details else {})}}
    return httpx.Response(status, json=body)


async def test_sends_service_token_delegated_token_and_request_id(backend, backend_api):
    route = backend_api.get("/orders/1004").respond(json={"data": {"id": 1004, "status": "shipped"}})
    set_request_id("trace-abc-12345")

    order = await backend.get_order(1004, user_token="delegated-jwt")

    assert order == {"id": 1004, "status": "shipped"}
    headers = route.calls.last.request.headers
    assert headers["x-service-token"] == SERVICE_TOKEN
    assert headers["authorization"] == "Bearer delegated-jwt"
    assert headers["x-request-id"] == "trace-abc-12345"


async def test_service_level_calls_send_no_user_token(backend, backend_api):
    route = backend_api.patch("/knowledge/documents/doc-1/status").respond(json={"data": {"id": "doc-1"}})

    await backend.update_document_status("doc-1", status="ready", chunk_count=7)

    request = route.calls.last.request
    assert "authorization" not in request.headers
    assert request.read() == b'{"status":"ready","chunkCount":7}'


async def test_omits_unset_query_parameters(backend, backend_api):
    route = backend_api.get("/refunds").respond(json={"data": []})
    await backend.list_refunds(user_token="t")
    assert route.calls.last.request.url.query == b""

    await backend.list_refunds(user_token="t", order_id=1007)
    assert route.calls.last.request.url.query == b"orderId=1007"


@pytest.mark.parametrize(
    ("status", "expected"),
    [
        (400, BackendValidationError),
        (401, BackendAuthError),
        (404, BackendNotFoundError),
        (409, BackendConflictError),
    ],
)
async def test_maps_error_responses_to_typed_errors(backend, backend_api, status, expected):
    backend_api.get("/orders/1").mock(
        return_value=error(status, "SOME_CODE", "Something happened", {"code": "X"})
    )

    with pytest.raises(expected) as caught:
        await backend.get_order(1, user_token="t")

    assert (caught.value.status, caught.value.code, caught.value.message) == (
        status,
        "SOME_CODE",
        "Something happened",
    )
    assert caught.value.details == {"code": "X"}


async def test_reads_are_retried_through_transient_failures(backend, backend_api):
    route = backend_api.get("/orders/1").mock(
        side_effect=[
            httpx.ConnectError("refused"),
            httpx.Response(503),
            httpx.Response(200, json={"data": {"id": 1}}),
        ]
    )
    assert await backend.get_order(1, user_token="t") == {"id": 1}
    assert route.call_count == 3


async def test_gives_up_after_three_attempts(backend, backend_api):
    route = backend_api.get("/orders/1").mock(return_value=httpx.Response(503))
    with pytest.raises(BackendUnavailableError):
        await backend.get_order(1, user_token="t")
    assert route.call_count == 3


async def test_client_errors_are_never_retried(backend, backend_api):
    route = backend_api.get("/orders/1").mock(return_value=error(404, "NOT_FOUND", "Order not found"))
    with pytest.raises(BackendNotFoundError):
        await backend.get_order(1, user_token="t")
    assert route.call_count == 1


async def test_a_write_without_an_idempotency_key_is_sent_exactly_once(backend, backend_api):
    route = backend_api.post("/tickets").mock(side_effect=httpx.ReadTimeout("timed out"))
    with pytest.raises(BackendUnavailableError):
        await backend.create_ticket(user_token="t", issue="Parcel arrived damaged")
    assert route.call_count == 1  # retrying could have opened a second ticket


async def test_a_write_with_an_idempotency_key_is_retried_with_the_same_key(backend, backend_api):
    result = {"data": {"order": {"id": 1001, "status": "cancelled"}, "refund": {"id": 5021}}}
    route = backend_api.post("/orders/1001/cancel").mock(
        side_effect=[httpx.ReadTimeout("timed out"), httpx.Response(200, json=result)]
    )

    assert await backend.cancel_order(
        1001, user_token="t", reason="Changed my mind", idempotency_key="conv-1:1001:cancel"
    )

    assert route.call_count == 2
    assert {call.request.headers["idempotency-key"] for call in route.calls} == {"conv-1:1001:cancel"}
