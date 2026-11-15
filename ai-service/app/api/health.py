from fastapi import APIRouter

from app.api.deps import ServicesDep
from app.api.schemas import HealthResponse
from app.utils.logging import get_logger

router = APIRouter(tags=["health"])
log = get_logger(__name__)


@router.get("/health", response_model=HealthResponse)
async def health(services: ServicesDep) -> HealthResponse:
    """Liveness plus the things most likely to be misconfigured. No secrets, no auth."""
    database = "ok"
    dim_matches: bool | None = None
    try:
        column_dim = await services.store.column_dimension()
        dim_matches = column_dim == services.settings.embedding_dim if column_dim else None
    except Exception as exc:
        log.warning("health_database_check_failed", error=type(exc).__name__)
        database = "unavailable"

    healthy = database == "ok" and dim_matches is not False
    return HealthResponse(
        status="ok" if healthy else "degraded",
        database=database,
        openai_configured=services.settings.openai_configured,
        embedding_dim_matches=dim_matches,
    )
