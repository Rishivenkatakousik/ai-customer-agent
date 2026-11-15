"""Start the service:  uv run python -m app"""

import uvicorn

from app.config import get_settings


def main() -> None:
    settings = get_settings()
    uvicorn.run(
        "app.main:app",
        # Loopback only outside production: the service trusts the backend, not the network.
        host="0.0.0.0" if settings.is_production else "127.0.0.1",
        port=settings.ai_service_port,
        reload=settings.app_env == "development",
        log_level=settings.log_level.lower(),
    )


if __name__ == "__main__":
    main()
