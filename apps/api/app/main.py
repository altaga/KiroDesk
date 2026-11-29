"""FastAPI entrypoint for the KiroDesk edge node API."""

from __future__ import annotations

import uuid
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from app.chat.routes import router as approvals_router
from app.config import get_settings
from app.edge.routes import router as edge_router
from app.kiro.kiro_login import router as kiro_auth_router
from app.kiro.routes import router as kiro_router, verify_operator_bearer
from app.kiro.types import KiroEngineError
from app.router.routes import router as router_api_router


MAX_REQUEST_BODY_BYTES = 262_144


def _error_envelope(
    request: Request,
    *,
    code: str,
    message: str,
    status_code: int,
    field: str | None = None,
    retryable: bool = False,
) -> JSONResponse:
    request_id = getattr(request.state, "request_id", "")
    headers: dict[str, str] = {
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
    }
    if request_id:
        headers["X-Request-Id"] = request_id
    return JSONResponse(
        status_code=status_code,
        headers=headers,
        content={
            "ok": False,
            "error": {
                "code": code,
                "message": message,
                "field": field,
                "retryable": retryable,
            },
            "meta": {"request_id": request_id},
        },
    )


def create_app() -> FastAPI:
    """Create and configure the KiroDesk FastAPI application."""
    app = FastAPI(title="KiroDesk Edge API", version="0.1.0")

    @app.middleware("http")
    async def request_context_and_auth_middleware(request: Request, call_next: Any) -> Any:
        incoming_id = request.headers.get("x-request-id", "").strip()
        request_id = incoming_id if incoming_id and len(incoming_id) <= 64 else uuid.uuid4().hex
        request.state.request_id = request_id

        # Enforce Authenticate -> Authorize -> Validate before body/query parsing on protected APIs.
        if request.url.path.startswith("/api/"):
            settings_provider = app.dependency_overrides.get(get_settings, get_settings)
            settings = settings_provider()
            try:
                verify_operator_bearer(request.headers.get("authorization"), settings)
            except KiroEngineError as exc:
                return _error_envelope(
                    request,
                    code=exc.code,
                    message=exc.message,
                    status_code=exc.status_code,
                    field=exc.field,
                    retryable=exc.retryable,
                )

        raw_length = request.headers.get("content-length")
        if raw_length is not None:
            try:
                content_length = int(raw_length)
            except ValueError:
                return _error_envelope(
                    request,
                    code="INVALID_CONTENT_LENGTH",
                    message="Invalid Content-Length header.",
                    status_code=400,
                    field="content-length",
                )
            if content_length < 0:
                return _error_envelope(
                    request,
                    code="INVALID_CONTENT_LENGTH",
                    message="Invalid Content-Length header.",
                    status_code=400,
                    field="content-length",
                )
            if content_length > MAX_REQUEST_BODY_BYTES:
                return _error_envelope(
                    request,
                    code="PAYLOAD_TOO_LARGE",
                    message="Request body exceeds maximum allowed size.",
                    status_code=413,
                )

        response = await call_next(request)
        response.headers["X-Request-Id"] = request_id
        response.headers["X-Content-Type-Options"] = "nosniff"
        if request.url.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.exception_handler(KiroEngineError)
    async def handle_kiro_error(request: Request, exc: KiroEngineError) -> JSONResponse:
        return _error_envelope(
            request,
            code=exc.code,
            message=exc.message,
            status_code=exc.status_code,
            field=exc.field,
            retryable=exc.retryable,
        )

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
        first_err = exc.errors()[0] if exc.errors() else {}
        loc = first_err.get("loc") or ()
        field = ".".join(str(part) for part in loc if part not in {"body", "query", "path"}) or None
        return _error_envelope(
            request,
            code="VALIDATION_ERROR",
            message="Invalid request payload or query parameters.",
            status_code=422,
            field=field,
            retryable=False,
        )

    @app.exception_handler(HTTPException)
    async def handle_http_exception(request: Request, exc: HTTPException) -> JSONResponse:
        return _error_envelope(
            request,
            code=f"HTTP_{exc.status_code}",
            message=str(exc.detail) if isinstance(exc.detail, str) else "Request failed.",
            status_code=exc.status_code,
        )

    @app.exception_handler(Exception)
    async def handle_unexpected_error(request: Request, _exc: Exception) -> JSONResponse:
        return _error_envelope(
            request,
            code="INTERNAL_ERROR",
            message="An internal error occurred.",
            status_code=500,
            retryable=True,
        )

    @app.get("/health")
    def health(request: Request) -> dict[str, Any]:
        return {
            "ok": True,
            "data": {"status": "ok", "service": "kirodesk-api"},
            "meta": {"request_id": request.state.request_id},
        }

    app.include_router(kiro_auth_router)
    app.include_router(kiro_router)
    app.include_router(router_api_router)
    app.include_router(approvals_router)
    app.include_router(edge_router)
    return app


app = create_app()
