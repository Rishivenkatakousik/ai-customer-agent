from contextlib import asynccontextmanager

from fastapi import FastAPI, Request

from app.api import chat, health, knowledge
from app.api.errors import register_error_handlers
from app.config import Settings, get_settings
from app.services.container import Services
from app.utils.logging import configure_logging, get_logger
from app.utils.request_context import new_request_id, set_request_id
from app.utils.tracing import configure_tracing

log = get_logger(__name__)


def create_app(*, settings: Settings | None = None, services: Services | None = None) -> FastAPI:
    """Builds the app. Tests pass their own `services` (fakes, test database)."""
    settings = settings or (services.settings if services else get_settings())
    configure_logging(settings.log_level, json_logs=settings.is_production)
    configure_tracing(settings)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        if services is None:
            app.state.services = await Services.create(settings)
        log.info("ai_service_started", env=settings.app_env, openai_configured=settings.openai_configured)
        try:
            yield
        finally:
            if services is None:  # only close what this app created
                await app.state.services.close()

    app = FastAPI(
        title="Customer Support AI Service",
        version="0.1.0",
        lifespan=lifespan,
        # Interactive docs are a development convenience; this service is never public.
        docs_url=None if settings.is_production else "/docs",
        redoc_url=None,
        openapi_url=None if settings.is_production else "/openapi.json",
    )

    @app.middleware("http")
    async def request_id(request: Request, call_next):
        # One id per request, shared with the backend so a chat turn can be traced end to end.
        current = new_request_id(request.headers.get("x-request-id"))
        set_request_id(current)
        response = await call_next(request)
        response.headers["X-Request-ID"] = current
        return response

    if services is not None:
        app.state.services = services
    register_error_handlers(app)
    app.include_router(health.router, prefix="/agent")
    app.include_router(knowledge.router, prefix="/agent")
    app.include_router(chat.router, prefix="/agent")
    return app


app = create_app()
