import os

import pytest

from app.utils.tracing import configure_tracing


@pytest.fixture(autouse=True)
def _restore_env(monkeypatch):
    for name in ("LANGSMITH_TRACING", "LANGSMITH_API_KEY", "LANGSMITH_PROJECT"):
        monkeypatch.delenv(name, raising=False)


def test_tracing_is_off_unless_asked_for_even_if_the_shell_says_otherwise(settings, monkeypatch):
    monkeypatch.setenv("LANGSMITH_TRACING", "true")
    off = settings.model_copy(update={"langsmith_tracing": False, "langsmith_api_key": None})

    assert configure_tracing(off) is False
    assert os.environ["LANGSMITH_TRACING"] == "false"


def test_tracing_needs_a_key(settings):
    no_key = settings.model_copy(update={"langsmith_tracing": True, "langsmith_api_key": None})
    assert configure_tracing(no_key) is False
    assert os.environ["LANGSMITH_TRACING"] == "false"


def test_tracing_exports_what_langchain_reads(settings):
    from pydantic import SecretStr

    on = settings.model_copy(
        update={
            "langsmith_tracing": True,
            "langsmith_api_key": SecretStr("ls-key"),
            "langsmith_project": "support-dev",
        }
    )
    assert configure_tracing(on) is True
    assert (
        os.environ["LANGSMITH_TRACING"],
        os.environ["LANGSMITH_API_KEY"],
        os.environ["LANGSMITH_PROJECT"],
    ) == (
        "true",
        "ls-key",
        "support-dev",
    )
