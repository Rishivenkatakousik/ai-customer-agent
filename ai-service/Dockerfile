# syntax=docker/dockerfile:1

FROM python:3.13.18-slim AS base
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
WORKDIR /app/ai-service

# Resolve and install the locked production dependencies into a virtualenv.
FROM base AS build
COPY --from=ghcr.io/astral-sh/uv:0.13.9 /uv /bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never
COPY pyproject.toml uv.lock .python-version ./
RUN uv sync --frozen --no-dev --no-install-project

FROM base AS app
ENV APP_ENV=production PATH="/app/ai-service/.venv/bin:$PATH"
RUN useradd --system --uid 10001 --create-home app
COPY --from=build /app/ai-service/.venv ./.venv
COPY app ./app
USER app

# A stand-in for the OpenAI API, used only by the end-to-end test stack.
FROM app AS stub
COPY tests/__init__.py tests/stub_openai.py ./tests/
EXPOSE 9099
HEALTHCHECK --interval=5s --timeout=3s --retries=10 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:9099/health', timeout=2).status == 200 else 1)"
CMD ["uvicorn", "tests.stub_openai:app", "--host", "0.0.0.0", "--port", "9099", "--log-level", "warning"]

# The service itself (kept last so it is the default build target).
FROM app AS runtime
EXPOSE 8000
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=6 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/agent/health', timeout=2).status == 200 else 1)"
CMD ["python", "-m", "app"]
