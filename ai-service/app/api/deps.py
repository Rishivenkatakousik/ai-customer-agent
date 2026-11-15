from typing import Annotated

from fastapi import Depends, Header, HTTPException, Request, status

from app.services.container import Services
from app.utils.security import tokens_match


def get_services(request: Request) -> Services:
    return request.app.state.services


ServicesDep = Annotated[Services, Depends(get_services)]


def require_service_token(
    services: ServicesDep,
    x_service_token: Annotated[str | None, Header()] = None,
) -> None:
    """Only the Node backend may call the AI service; it proves itself with the shared secret."""
    if not tokens_match(x_service_token, services.settings.service_token.get_secret_value()):
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED,
            detail={"code": "INVALID_SERVICE_TOKEN", "message": "Invalid service credentials"},
        )
